#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use relay_desktop_host::{Backend, Config, FolderPicker, Hooks, UpdateHandler};
use sha2::{Digest, Sha256};
use tauri_plugin_updater::UpdaterExt;
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{
    Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};

#[derive(Clone, Serialize)]
struct Status {
    phase: String,
    message: String,
    detail: String,
    project: String,
}
#[derive(Serialize, Deserialize)]
struct Preferences {
    project: PathBuf,
    #[serde(default)]
    port: u16,
}
struct Desktop {
    status: Mutex<Status>,
    stopping: AtomicBool,
    running: AtomicBool,
    data: PathBuf,
    resources: PathBuf,
    origin: Arc<Mutex<Option<tauri::Url>>>,
    quiet_check: bool,
    /// Whether this run may update itself: an installed (release) build, or a test feed was named.
    updatable: bool,
    /// The update found by the last check, with its verified installer once downloaded.
    update: Mutex<Option<FoundUpdate>>,
    /// Set by the backend's "install" request; the supervisor stops the backend, then installs.
    install: AtomicBool,
}

struct FoundUpdate {
    update: tauri_plugin_updater::Update,
    installer: Option<Vec<u8>>,
}

/// Written by the backend just before it asks for an installation (app-update.mjs).
#[derive(Deserialize)]
struct PendingUpdate {
    from: String,
    to: String,
    #[serde(default)]
    backup: Option<String>,
    #[serde(default)]
    installer: Option<KeptInstaller>,
    #[serde(default)]
    restored: bool,
}
#[derive(Deserialize)]
struct KeptInstaller {
    file: String,
    sha256: String,
}
#[derive(Serialize)]
struct Recovery {
    from: String,
    to: String,
    backup: bool,
    installer: bool,
    restored: bool,
}

impl Desktop {
    fn status(&self, phase: &str, message: &str, detail: &str) {
        let mut s = self.status.lock().unwrap();
        s.phase = phase.into();
        s.message = message.into();
        s.detail = detail.into();
        eprintln!(
            "RELAY_DESKTOP_STATUS {}",
            serde_json::to_string(&*s).unwrap()
        );
    }
}

fn local_shell(window: &WebviewWindow) -> Result<(), String> {
    let url = window.url().map_err(|e| e.to_string())?;
    if trusted_shell(window.label(), &url) {
        Ok(())
    } else {
        Err("Desktop setup is available only in the local setup window.".into())
    }
}

fn trusted_shell(label: &str, url: &tauri::Url) -> bool {
    label == "setup"
        && url.username().is_empty()
        && url.password().is_none()
        && url.port().is_none()
        && ((url.scheme() == "tauri" && url.host_str() == Some("localhost"))
            || (url.scheme() == "http" && url.host_str() == Some("tauri.localhost")))
}

#[tauri::command]
fn desktop_status(
    window: WebviewWindow,
    state: tauri::State<Arc<Desktop>>,
) -> Result<Status, String> {
    local_shell(&window)?;
    Ok(state.status.lock().unwrap().clone())
}

#[tauri::command]
async fn choose_project(
    window: WebviewWindow,
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<Desktop>>,
) -> Result<(), String> {
    local_shell(&window)?;
    if state.running.load(Ordering::SeqCst) {
        return Err("Relay is already starting or running.".into());
    }
    let folder = tauri::async_runtime::spawn_blocking(move || {
        rfd::FileDialog::new()
            .set_parent(&window)
            .set_title("Choose your Relay project folder")
            .pick_folder()
    })
    .await
    .map_err(|e| e.to_string())?;
    if let Some(project) = folder {
        let project = dunce::canonicalize(project).map_err(|e| e.to_string())?;
        if project.starts_with(&state.resources)
            || Some(project.as_path()) == state.resources.parent()
        {
            return Err("Choose your project, outside Relay's application resources.".into());
        }
        state.status.lock().unwrap().project = project.to_string_lossy().into_owned();
        start_backend(app, state.inner().clone());
    }
    Ok(())
}

#[tauri::command]
fn retry_backend(
    window: WebviewWindow,
    app: tauri::AppHandle,
    state: tauri::State<Arc<Desktop>>,
) -> Result<(), String> {
    local_shell(&window)?;
    start_backend(app, state.inner().clone());
    Ok(())
}

/// The update feed is fixed in the app's configuration. RELAY_UPDATE_FEED may replace it for tests:
/// HTTPS anywhere, or plain HTTP on this computer only. Downloads must still carry a signature
/// made with Relay's update key, so a different feed cannot supply a different program.
fn allowed_feed(value: &str) -> Result<tauri::Url, String> {
    let url: tauri::Url = value
        .parse()
        .map_err(|_| "RELAY_UPDATE_FEED is not a valid address.".to_string())?;
    let plain = url.username().is_empty() && url.password().is_none();
    if plain
        && (url.scheme() == "https" || (url.scheme() == "http" && url.host_str() == Some("127.0.0.1")))
    {
        Ok(url)
    } else {
        Err("RELAY_UPDATE_FEED must use https, or http://127.0.0.1 for a local test feed.".into())
    }
}

/// A recovery file named by the pending-update record. Only its file name is used, it must match
/// the expected pattern, and it must be a regular file directly inside `folder`.
fn recovery_file(folder: &Path, named: &str, prefix: &str, suffix: &str) -> Option<PathBuf> {
    let name = Path::new(named).file_name()?.to_str()?;
    if !name.starts_with(prefix) || !name.ends_with(suffix) || name.len() > 120 {
        return None;
    }
    let file = folder.join(name);
    fs::symlink_metadata(&file)
        .ok()
        .filter(|m| m.file_type().is_file())
        .map(|_| file)
}

fn pending_update(data: &Path) -> Option<PendingUpdate> {
    serde_json::from_slice(&fs::read(data.join("update-pending.json")).ok()?).ok()
}
fn pending_backup(data: &Path, pending: &PendingUpdate) -> Option<PathBuf> {
    recovery_file(data, pending.backup.as_deref()?, "relay.sqlite.before-update-", "")
}
fn pending_installer(data: &Path, pending: &PendingUpdate) -> Option<(PathBuf, String)> {
    let kept = pending.installer.as_ref()?;
    recovery_file(&data.join("updates"), &kept.file, "Relay-Desktop_", "-setup.exe")
        .map(|file| (file, kept.sha256.to_lowercase()))
}

/// Offered on the failure screen only: the app was updated and its workspace then failed to start.
#[tauri::command]
fn update_recovery(
    window: WebviewWindow,
    state: tauri::State<Arc<Desktop>>,
) -> Result<Option<Recovery>, String> {
    local_shell(&window)?;
    if state.status.lock().unwrap().phase != "error" {
        return Ok(None);
    }
    Ok(pending_update(&state.data).map(|pending| Recovery {
        backup: pending_backup(&state.data, &pending).is_some(),
        installer: pending_installer(&state.data, &pending).is_some(),
        restored: pending.restored,
        from: pending.from,
        to: pending.to,
    }))
}

/// Puts back the database copy made just before the update. The current database is kept beside it.
fn restore_database(data: &Path, backup: &Path, stamp: u128) -> Result<(), String> {
    let live = data.join("relay.sqlite");
    let staged = data.join(format!("relay.sqlite.restore-{stamp}"));
    let aside = |suffix: &str| data.join(format!("relay.sqlite.failed-update-{stamp}{suffix}"));
    // Copy first. A failed copy must not disturb the live database or its journals.
    let mut output = fs::OpenOptions::new().write(true).create_new(true).open(&staged)
        .map_err(|e| format!("Could not prepare database restoration: {e}"))?;
    let copied = fs::File::open(backup).and_then(|mut input| std::io::copy(&mut input, &mut output))
        .and_then(|_| output.sync_all());
    drop(output);
    if let Err(e) = copied {
        let _ = fs::remove_file(&staged);
        return Err(format!("Could not copy the backup; the current database is unchanged: {e}"));
    }
    let mut moved = Vec::new();
    let result = (|| -> std::io::Result<()> {
        for suffix in ["", "-wal", "-shm"] {
            let source = data.join(format!("relay.sqlite{suffix}"));
            if source.exists() {
                if aside(suffix).exists() { return Err(std::io::Error::other("Recovery destination already exists")); }
                fs::rename(&source, aside(suffix))?;
                moved.push(suffix);
            }
        }
        fs::rename(&staged, &live)
    })();
    if let Err(e) = result {
        let mut failures = Vec::new();
        for suffix in moved.into_iter().rev() {
            if let Err(error) = fs::rename(aside(suffix), data.join(format!("relay.sqlite{suffix}"))) {
                failures.push(format!("{suffix}: {error}"));
            }
        }
        let _ = fs::remove_file(&staged);
        return Err(format!("Database restoration stopped: {e}. {}", if failures.is_empty() {
            "The original database and journals are back in place.".into()
        } else { format!("Some originals remain in failed-update-{stamp} files: {}", failures.join(", ")) }));
    }
    Ok(())
}

#[tauri::command]
fn restore_update_backup(
    window: WebviewWindow,
    state: tauri::State<Arc<Desktop>>,
) -> Result<String, String> {
    local_shell(&window)?;
    if state.running.load(Ordering::SeqCst) {
        return Err("Relay is starting or running. Wait for it to stop first.".into());
    }
    let pending = pending_update(&state.data).ok_or("There is no interrupted update to recover from.")?;
    let backup = pending_backup(&state.data, &pending).ok_or("The pre-update database backup is missing.")?;
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    restore_database(&state.data, &backup, stamp)?;
    // Remember it, so the screen can say the backup is already in place.
    let record = state.data.join("update-pending.json");
    if let Some(mut value) = fs::read(&record)
        .ok()
        .and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok())
        && let Some(object) = value.as_object_mut()
    {
        object.insert("restored".into(), true.into());
        let _ = fs::write(&record, serde_json::to_vec_pretty(&value).unwrap_or_default());
    }
    Ok(format!(
        "Restored the database from before the update. The newer one is kept as relay.sqlite.failed-update-{stamp}."
    ))
}

/// Runs the kept installer of the version that was installed before the update, then closes.
#[tauri::command]
fn reinstall_previous(
    window: WebviewWindow,
    app: tauri::AppHandle,
    state: tauri::State<Arc<Desktop>>,
) -> Result<(), String> {
    local_shell(&window)?;
    if state.running.load(Ordering::SeqCst) {
        return Err("Relay is starting or running. Wait for it to stop first.".into());
    }
    let pending = pending_update(&state.data).ok_or("There is no interrupted update to recover from.")?;
    let (file, expected) = pending_installer(&state.data, &pending)
        .ok_or("The previous version's installer is not on this computer.")?;
    // The installer was signature-checked when it was downloaded; make sure it is still that file.
    let bytes = fs::read(&file).map_err(|e| e.to_string())?;
    let actual: String = Sha256::digest(&bytes).iter().map(|b| format!("{b:02x}")).collect();
    if actual != expected {
        return Err("The kept installer has changed since it was downloaded, so Relay will not run it.".into());
    }
    drop(bytes);
    // /P shows only a progress bar; /R reopens Relay when the installer finishes.
    std::process::Command::new(&file)
        .args(["/P", "/R"])
        .spawn()
        .map_err(|e| format!("The installer could not be started: {e}"))?;
    state.stopping.store(true, Ordering::SeqCst);
    app.exit(0);
    Ok(())
}

/// Checks, downloads and installs application updates for the backend. The page has no native
/// access: Settings talks to the backend, and the backend asks here over its private pipe.
fn update_handler(app: &tauri::AppHandle, state: &Arc<Desktop>) -> UpdateHandler {
    let (app, state) = (app.clone(), state.clone());
    Arc::new(move |action, progress| match action {
        "check" => {
            let mut builder = app.updater_builder();
            if let Ok(feed) = std::env::var("RELAY_UPDATE_FEED") {
                builder = builder
                    .endpoints(vec![allowed_feed(&feed)?])
                    .map_err(|e| e.to_string())?;
            }
            let tray = app.clone();
            let updater = builder
                .timeout(Duration::from_secs(30))
                // The installer replaces this process; do not leave a dead icon behind.
                .on_before_exit(move || {
                    let _ = tray.remove_tray_by_id("relay");
                })
                .build()
                .map_err(|e| e.to_string())?;
            let found = tauri::async_runtime::block_on(updater.check()).map_err(|e| e.to_string())?;
            let current = app.package_info().version.to_string();
            let mut slot = state.update.lock().unwrap();
            let Some(update) = found else {
                *slot = None;
                return Ok(serde_json::json!({"available": false, "current": current}));
            };
            let answer = serde_json::json!({
                "available": true, "current": current, "version": update.version,
                "notes": update.body, "date": update.date.map(|d| d.unix_timestamp()),
            });
            // A repeated check keeps an installer already downloaded for the same release.
            let installer = slot
                .take()
                .filter(|known| known.update.version == update.version && known.update.signature == update.signature)
                .and_then(|known| known.installer);
            let downloaded = installer.is_some();
            *slot = Some(FoundUpdate { update, installer });
            let mut answer = answer;
            answer["downloaded"] = downloaded.into();
            Ok(answer)
        }
        "download" => {
            let mut update = state
                .update
                .lock()
                .unwrap()
                .as_ref()
                .map(|found| found.update.clone())
                .ok_or("Check for updates first.")?;
            // The check's 30-second limit would otherwise cut a large installer off mid-download.
            update.timeout = Some(Duration::from_secs(2 * 60 * 60));
            if !update.version.chars().all(|c| c.is_ascii_alphanumeric() || ".-+".contains(c)) {
                return Err("The update has an unusable version name.".into());
            }
            let (mut done, mut last) = (0u64, None::<Instant>);
            // The download is accepted only if its signature matches Relay's update key.
            let bytes = tauri::async_runtime::block_on(update.download(
                |chunk, total| {
                    done += chunk as u64;
                    if last.is_none_or(|at| at.elapsed() >= Duration::from_millis(400)) {
                        last = Some(Instant::now());
                        progress(serde_json::json!({"downloaded": done, "total": total}));
                    }
                },
                || {},
            ))
            .map_err(|e| e.to_string())?;
            // Kept in the data folder: after the next update it is the way back to this version.
            let folder = state.data.join("updates");
            let name = format!("Relay-Desktop_{}_x64-setup.exe", update.version);
            let kept = fs::create_dir_all(&folder)
                .and_then(|_| fs::write(folder.join(format!("{name}.tmp")), &bytes))
                .and_then(|_| fs::rename(folder.join(format!("{name}.tmp")), folder.join(&name)))
                .is_ok();
            let size = bytes.len();
            let mut slot = state.update.lock().unwrap();
            match slot.as_mut() {
                Some(found) if found.update.signature == update.signature => found.installer = Some(bytes),
                _ => return Err("A different update was found while this one downloaded. Check again.".into()),
            }
            Ok(serde_json::json!({"version": update.version, "bytes": size, "file": kept.then_some(name)}))
        }
        "install" => {
            let ready = state
                .update
                .lock()
                .unwrap()
                .as_ref()
                .is_some_and(|found| found.installer.is_some());
            if !ready {
                return Err("The update has not been downloaded in this run of Relay.".into());
            }
            // The supervisor stops the backend first; see start_backend.
            state.install.store(true, Ordering::SeqCst);
            Ok(serde_json::json!({"accepted": true}))
        }
        _ => Err("Unknown update request.".into()),
    })
}

fn same_backend(url: &tauri::Url, origin: &tauri::Url) -> bool {
    url.origin() == origin.origin() && url.username().is_empty() && url.password().is_none()
}

fn open_link(url: &tauri::Url) {
    // Never hand arbitrary schemes, command strings or local files to Windows.
    if matches!(url.scheme(), "https" | "http")
        && url.username().is_empty()
        && url.password().is_none()
    {
        let _ = open::that_detached(url.as_str());
    }
}

fn main_window(app: &tauri::AppHandle, state: &Desktop, url: &str) -> Result<(), String> {
    let origin: tauri::Url = url.parse::<tauri::Url>().map_err(|e| e.to_string())?;
    *state.origin.lock().unwrap() = Some(origin.clone());
    if let Some(window) = app.get_webview_window("main") {
        window.navigate(origin).map_err(|e| e.to_string())?;
        if !state.quiet_check {
            window.show().map_err(|e| e.to_string())?;
            let _ = window.set_focus();
        }
    } else {
        let allowed = state.origin.clone();
        let popups = origin.clone();
        WebviewWindowBuilder::new(app, "main", WebviewUrl::External(origin))
            .title("Relay")
            .visible(!state.quiet_check)
            .inner_size(1440.0, 960.0)
            .min_inner_size(760.0, 540.0)
            .data_directory(state.data.join("webview"))
            .disable_drag_drop_handler()
            .on_navigation(move |url| {
                allowed
                    .lock()
                    .unwrap()
                    .as_ref()
                    .is_some_and(|origin| same_backend(url, origin))
            })
            .on_new_window(move |url, _| {
                // External links open in the normal browser, without native privileges.
                // Same-origin exports/print previews also use the normal browser.
                if same_backend(&url, &popups) || matches!(url.scheme(), "https" | "http") {
                    open_link(&url);
                }
                tauri::webview::NewWindowResponse::Deny
            })
            .build()
            .map_err(|e| e.to_string())?;
    }
    if let Some(window) = app.get_webview_window("setup") {
        let _ = window.hide();
    }
    Ok(())
}

/// Brings the workspace back from the tray (or from behind other windows).
fn show_main(app: &tauri::AppHandle) {
    let state = app.state::<Arc<Desktop>>();
    if state.quiet_check {
        return;
    }
    // While starting, stopping or after a failure, the setup window is the one on screen.
    let setup = app
        .get_webview_window("setup")
        .filter(|w| w.is_visible().unwrap_or(false));
    if let Some(window) = setup.or_else(|| app.get_webview_window("main")) {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

/// Really closes Relay. Closing the main window only hides it; this is the tray's Quit.
fn quit(app: &tauri::AppHandle) {
    let state = app.state::<Arc<Desktop>>();
    if state.running.load(Ordering::SeqCst)
        && let Some(main) = app.get_webview_window("main")
        && !state.stopping.load(Ordering::SeqCst)
    {
        // The page saves drafts first, then asks the backend to close. Show the window so a
        // "stayed open because draft backup could not finish" message is not hidden in the tray.
        show_main(app);
        let _ = main.eval(CLOSE_SCRIPT);
        return;
    }
    state.stopping.store(true, Ordering::SeqCst);
    if !state.running.load(Ordering::SeqCst) {
        app.exit(0);
    }
}

const CLOSE_SCRIPT: &str = "if(window.relayDesktopClose){window.relayDesktopClose()}else{fetch('/api/desktop/state').then(r=>r.json()).then(s=>fetch('/api/desktop/close',{method:'POST',headers:{'Content-Type':'application/json','X-Relay-Token':s.token},body:'{}'}))}";

fn tray(app: &tauri::AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "Open Relay", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "Quit Relay", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &quit_item])?;
    let mut builder = TrayIconBuilder::with_id("relay")
        .tooltip("Relay")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open" => show_main(app),
            "quit" => quit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    Ok(())
}

/// The native folder dialog the backend may ask for (the Browse button in Add project).
fn folder_picker(app: &tauri::AppHandle) -> FolderPicker {
    let app = app.clone();
    Arc::new(move || {
        let mut dialog = rfd::FileDialog::new().set_title("Choose a project folder");
        if let Some(window) = app.get_webview_window("main") {
            dialog = dialog.set_parent(&window);
        }
        match dialog.pick_folder() {
            Some(folder) => dunce::canonicalize(folder)
                .map(Some)
                .map_err(|e| e.to_string()),
            None => Ok(None),
        }
    })
}

fn start_backend(app: tauri::AppHandle, state: Arc<Desktop>) {
    if state.stopping.load(Ordering::SeqCst) || state.running.swap(true, Ordering::SeqCst) {
        return;
    }
    state.status("starting", "Starting your private local workspace…", "");
    thread::spawn(move || {
        let result = supervise(&app, &state);
        state.running.store(false, Ordering::SeqCst);
        if state.stopping.load(Ordering::SeqCst) {
            app.exit(0);
            return;
        }
        if state.install.swap(false, Ordering::SeqCst) {
            // The backend has stopped. On success the installer takes over and this process exits here.
            state.status("stopping", "Installing the update. Relay will reopen shortly.", "");
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.hide();
            }
            if let Some(window) = app.get_webview_window("setup")
                && !state.quiet_check
            {
                let _ = window.show();
            }
            let found = state.update.lock().unwrap().take();
            let error = match found {
                Some(FoundUpdate { update, installer: Some(bytes) }) => update
                    .install(bytes)
                    .err()
                    .map(|e| e.to_string())
                    .unwrap_or_else(|| "The installer did not take over.".into()),
                _ => "The downloaded update is no longer available.".into(),
            };
            // The installer never started: nothing was replaced. Reopen the workspace, which reports it.
            let _ = fs::write(state.data.join("update-install-error.txt"), &error);
            start_backend(app.clone(), state.clone());
            return;
        }
        if let Err(error) = result {
            state.status("error", "Your saved conversations are still on this computer. You can try again or choose another project folder.", &error);
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.hide();
            }
            if let Some(window) = app.get_webview_window("setup")
                && !state.quiet_check
            {
                let _ = window.show();
                let _ = window.set_focus();
            }
        }
    });
}

fn supervise(app: &tauri::AppHandle, state: &Desktop) -> Result<(), String> {
    let project = PathBuf::from(&state.status.lock().unwrap().project);
    if project.starts_with(&state.resources) || Some(project.as_path()) == state.resources.parent()
    {
        return Err("Choose your project, outside Relay's application resources.".into());
    }
    let previous = fs::read(state.data.join("desktop.json"))
        .ok()
        .and_then(|b| serde_json::from_slice::<Preferences>(&b).ok());
    let mut config = Config {
        node: state.resources.join("runtime/node.exe"),
        app_root: state.resources.join("app"),
        data_dir: state.data.clone(),
        project_dir: project.clone(),
        port: previous.map(|p| p.port).unwrap_or(0),
    };
    config.validate().map_err(|e| e.to_string())?;
    let _lock = config.lock().map_err(|e| e.to_string())?;
    let mut restarts = 0;
    let hooks = Hooks {
        folder_picker: Some(folder_picker(app)),
        updater: state.updatable.then(|| update_handler(app, &app.state::<Arc<Desktop>>())),
        app_version: Some(app.package_info().version.to_string()),
    };
    loop {
        let mut backend = match Backend::start_with(&config, &state.stopping, hooks.clone()) {
            Ok(backend) => backend,
            Err(_)
                if config.port != 0 && restarts == 0 && !state.stopping.load(Ordering::SeqCst) =>
            {
                // The remembered port may now belong to another program. Never contact it.
                config.port = 0;
                Backend::start_with(&config, &state.stopping, hooks.clone())
                    .map_err(|e| e.to_string())?
            }
            Err(error) => return Err(error.to_string()),
        };
        config.port = backend.ready.port;
        // Reuse the origin on later launches so browser preferences and drafts survive.
        // A port conflict may force a new origin; the SQLite conversation data is unaffected.
        fs::write(
            state.data.join("desktop.json.tmp"),
            serde_json::to_vec_pretty(&Preferences {
                project: project.clone(),
                port: config.port,
            })
            .map_err(|e| e.to_string())?,
        )
        .map_err(|e| e.to_string())?;
        fs::rename(
            state.data.join("desktop.json.tmp"),
            state.data.join("desktop.json"),
        )
        .map_err(|e| e.to_string())?;
        if state.stopping.load(Ordering::SeqCst) {
            backend.stop();
            return Ok(());
        }
        main_window(app, state, &backend.ready.url)?;
        state.status("running", "Your workspace is open.", "");
        loop {
            if backend.close_requested() {
                state.stopping.store(true, Ordering::SeqCst);
            }
            if state.stopping.load(Ordering::SeqCst) || state.install.load(Ordering::SeqCst) {
                backend.stop();
                return Ok(());
            }
            if let Some(status) = backend.status().map_err(|e| e.to_string())? {
                backend.stop();
                if status.code() == Some(75) && restarts < 20 {
                    restarts += 1;
                    state.status("starting", "Restarting your workspace…", "");
                    break;
                }
                return Err(format!(
                    "The local backend stopped ({status}). Data folder: {}",
                    state.data.display()
                ));
            }
            thread::sleep(Duration::from_millis(50));
        }
    }
}

fn main() {
    let result = tauri::Builder::default()
        // Starting Relay again brings the running one back, including from the tray.
        .plugin(tauri_plugin_single_instance::init(|app, _, _| show_main(app)))
        // No updater commands are granted to any window (capabilities stay empty); only this host calls it.
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![desktop_status, choose_project, retry_backend, update_recovery, restore_update_backup, reinstall_previous])
        .setup(|app| {
            // Alternate application identities (including installed upgrade checks) must not open the
            // production workspace after an installer relaunch loses environment overrides.
            let data_name = if app.config().identifier == "local.relay.desktop" { "Relay" }
                else { &app.config().identifier };
            let data = std::env::var_os("RELAY_DATA_DIR").map(PathBuf::from)
                .or_else(||std::env::var_os("LOCALAPPDATA").map(|p|PathBuf::from(p).join(data_name)))
                .ok_or("LOCALAPPDATA is unavailable; set RELAY_DATA_DIR to an absolute folder.")?;
            if !data.is_absolute() { return Err("RELAY_DATA_DIR must be absolute.".into()); }
            fs::create_dir_all(&data)?;
            let data = dunce::canonicalize(data)?;
            let resources = if cfg!(debug_assertions) { PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../resources") }
                else { app.path().resource_dir()?.join("resources") };
            let resources = dunce::canonicalize(resources)?;
            if resources.parent().is_some_and(|install|data.starts_with(install)) { return Err("Relay data must be outside the application installation folder.".into()); }
            if cfg!(debug_assertions) && dunce::canonicalize(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../.relay")).ok().as_ref() == Some(&data) {
                return Err("The desktop development app must not use the checkout's live .relay folder.".into());
            }
            let preferences = fs::read(data.join("desktop.json")).ok().and_then(|b|serde_json::from_slice::<Preferences>(&b).ok());
            let project = preferences.map(|p|p.project.to_string_lossy().into_owned()).unwrap_or_default();
            let state = Arc::new(Desktop {
                status: Mutex::new(Status {phase:"choose".into(), message:"Choose the project folder where your agents will work. Your conversations stay on this computer.".into(), detail:String::new(),project:project.clone()}),
                stopping:AtomicBool::new(false), running:AtomicBool::new(false), data, resources, origin:Arc::new(Mutex::new(None)),
                quiet_check: cfg!(debug_assertions) && std::env::var("RELAY_DESKTOP_QUIET_CHECK").is_ok_and(|v|v=="1"),
                updatable: !cfg!(debug_assertions) || std::env::var_os("RELAY_UPDATE_FEED").is_some(),
                update: Mutex::new(None), install: AtomicBool::new(false),
            });
            app.manage(state.clone());
            // Checks run with hidden windows and must not leave icons in the notification area.
            if !state.quiet_check { tray(app.handle())?; }
            WebviewWindowBuilder::new(app, "setup", WebviewUrl::App("index.html".into()))
                .visible(!state.quiet_check)
                .title("Relay — Welcome").inner_size(680.0, 540.0).min_inner_size(520.0, 440.0).center().build()?;
            if !project.is_empty() { start_backend(app.handle().clone(), state); }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested {api, ..} = event {
                let state = window.state::<Arc<Desktop>>();
                if window.label()=="main" && state.running.load(Ordering::SeqCst) {
                    // Closing the workspace keeps Relay and any running tasks alive in the tray.
                    // Quit Relay in the tray menu closes it. Hidden checks have no tray, so they close.
                    api.prevent_close();
                    if state.quiet_check { quit(window.app_handle()); } else { let _ = window.hide(); }
                    return;
                }
                state.stopping.store(true, Ordering::SeqCst);
                if state.running.load(Ordering::SeqCst) {
                    api.prevent_close();
                    state.status("stopping", "Stopping Relay and its agent workers…", "");
                    if let Some(main) = window.app_handle().get_webview_window("main") {let _ = main.hide();}
                    if let Some(setup) = window.app_handle().get_webview_window("setup") {let _ = setup.show();}
                } else { window.app_handle().exit(0); }
            }
        })
        .build(tauri::generate_context!());
    match result {
        Ok(app) => app.run(|app, event| {
            if let tauri::RunEvent::ExitRequested { api, .. } = event {
                let state = app.state::<Arc<Desktop>>();
                state.stopping.store(true, Ordering::SeqCst);
                if state.running.load(Ordering::SeqCst) {
                    api.prevent_exit();
                }
            }
        }),
        Err(error) => {
            rfd::MessageDialog::new()
                .set_title("Relay could not start")
                .set_description(error.to_string())
                .set_level(rfd::MessageLevel::Error)
                .show();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn native_commands_require_the_bundled_setup_origin() {
        for url in [
            "tauri://localhost/index.html",
            "http://tauri.localhost/index.html",
        ] {
            assert!(trusted_shell("setup", &url.parse().unwrap()));
            assert!(!trusted_shell("main", &url.parse().unwrap()));
        }
        for url in [
            "http://127.0.0.1:5000",
            "https://tauri.localhost/",
            "tauri://other/",
            "http://tauri.localhost:5000/",
            "https://example.com/",
        ] {
            assert!(!trusted_shell("setup", &url.parse().unwrap()));
        }
    }
    #[test]
    fn test_feed_is_https_or_this_computer() {
        for accepted in ["https://example.com/latest.json", "http://127.0.0.1:5000/latest.json"] {
            assert!(allowed_feed(accepted).is_ok(), "{accepted}");
        }
        for denied in [
            "http://example.com/latest.json",
            "http://localhost:5000/latest.json",
            "http://user@127.0.0.1:5000/latest.json",
            "file:///C:/latest.json",
            "not a url",
        ] {
            assert!(allowed_feed(denied).is_err(), "{denied}");
        }
    }
    #[test]
    fn recovery_files_stay_inside_their_folder() {
        let folder = std::env::temp_dir().join(format!("relay-recovery-test-{}", std::process::id()));
        fs::create_dir_all(folder.join("sub")).unwrap();
        fs::write(folder.join("relay.sqlite.before-update-1"), b"x").unwrap();
        fs::write(folder.join("relay.sqlite"), b"x").unwrap();
        let prefix = "relay.sqlite.before-update-";
        let inside = folder.join("relay.sqlite.before-update-1");
        assert_eq!(recovery_file(&folder, "relay.sqlite.before-update-1", prefix, ""), Some(inside.clone()));
        // A path elsewhere is reduced to its file name, which must exist here.
        assert_eq!(recovery_file(&folder, "C:/elsewhere/relay.sqlite.before-update-1", prefix, ""), Some(inside));
        for denied in ["relay.sqlite", "../relay.sqlite.before-update-2", "relay.sqlite.before-update-missing", "sub", ""] {
            assert_eq!(recovery_file(&folder, denied, prefix, ""), None, "{denied}");
        }
        fs::remove_dir_all(folder).unwrap();
    }
    #[test]
    fn recovery_moves_journals_and_rolls_back_on_move_failure() {
        let folder = std::env::temp_dir().join(format!("relay-restore-test-{}", std::process::id()));
        fs::create_dir_all(&folder).unwrap();
        let backup = folder.join("backup");
        fs::write(&backup, b"backup").unwrap();
        for suffix in ["", "-wal", "-shm"] {
            fs::write(folder.join(format!("relay.sqlite{suffix}")), format!("original{suffix}")).unwrap();
        }
        // Block the second move after the main database has already been set aside.
        fs::create_dir(folder.join("relay.sqlite.failed-update-1-wal")).unwrap();
        assert!(restore_database(&folder, &backup, 1).is_err());
        for suffix in ["", "-wal", "-shm"] {
            assert_eq!(fs::read_to_string(folder.join(format!("relay.sqlite{suffix}"))).unwrap(), format!("original{suffix}"));
        }
        restore_database(&folder, &backup, 2).unwrap();
        assert_eq!(fs::read(folder.join("relay.sqlite")).unwrap(), b"backup");
        for suffix in ["", "-wal", "-shm"] {
            assert_eq!(fs::read_to_string(folder.join(format!("relay.sqlite.failed-update-2{suffix}"))).unwrap(), format!("original{suffix}"));
        }
        assert!(!folder.join("relay.sqlite-wal").exists());
        assert!(!folder.join("relay.sqlite-shm").exists());
        fs::remove_dir_all(folder).unwrap();
    }
    #[test]
    fn navigation_is_limited_to_the_owned_origin() {
        let origin = "http://127.0.0.1:5000".parse().unwrap();
        for accepted in [
            "http://127.0.0.1:5000/",
            "http://127.0.0.1:5000/?view=studio",
        ] {
            assert!(same_backend(&accepted.parse().unwrap(), &origin));
        }
        for denied in [
            "http://127.0.0.1:5001",
            "http://localhost:5000",
            "https://example.com",
            "file:///C:/secret",
            "http://user@127.0.0.1:5000",
        ] {
            assert!(!same_backend(&denied.parse().unwrap(), &origin));
        }
    }
}
