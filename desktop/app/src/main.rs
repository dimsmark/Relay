#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use relay_desktop_host::{Backend, Config, FolderPicker};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::PathBuf,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::Duration,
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
    let picker = folder_picker(app);
    loop {
        let mut backend = match Backend::start_hosted(&config, &state.stopping, Some(picker.clone())) {
            Ok(backend) => backend,
            Err(_)
                if config.port != 0 && restarts == 0 && !state.stopping.load(Ordering::SeqCst) =>
            {
                // The remembered port may now belong to another program. Never contact it.
                config.port = 0;
                Backend::start_hosted(&config, &state.stopping, Some(picker.clone()))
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
            if state.stopping.load(Ordering::SeqCst) {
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
        .invoke_handler(tauri::generate_handler![desktop_status, choose_project, retry_backend])
        .setup(|app| {
            let data = std::env::var_os("RELAY_DATA_DIR").map(PathBuf::from)
                .or_else(||std::env::var_os("LOCALAPPDATA").map(|p|PathBuf::from(p).join("Relay")))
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
