//! Windows backend lifetime management, independent of the future Tauri window.
#![cfg(windows)]

mod job;
mod persistent;

use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, BufRead, BufReader, Write},
    os::windows::process::CommandExt,
    path::PathBuf,
    process::{Child, ChildStdin, Command, ExitStatus, Stdio},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, Instant},
};

pub type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

/// Shows a native folder dialog for the backend: the chosen folder, or None when cancelled.
/// Called on its own thread, so it may block for as long as the dialog is open.
pub type FolderPicker =
    Arc<dyn Fn() -> std::result::Result<Option<PathBuf>, String> + Send + Sync>;

#[derive(Deserialize)]
struct FolderRequest {
    id: String,
}

/// Answers the backend's application-update requests ("check", "download", "install").
/// The second argument reports progress while the request runs. Called on its own thread.
pub type UpdateHandler = Arc<
    dyn Fn(&str, &(dyn Fn(serde_json::Value) + Send + Sync)) -> std::result::Result<serde_json::Value, String>
        + Send
        + Sync,
>;

#[derive(Deserialize)]
struct UpdateRequest {
    id: String,
    action: String,
}

/// What the host offers the backend beyond process supervision.
#[derive(Clone, Default)]
pub struct Hooks {
    pub folder_picker: Option<FolderPicker>,
    /// Present only in an installed app that can update itself.
    pub updater: Option<UpdateHandler>,
    /// The installed application version, passed to the backend when `updater` is present.
    pub app_version: Option<String>,
}

#[derive(Clone, Debug)]
pub struct Config {
    pub node: PathBuf,
    pub app_root: PathBuf,
    pub data_dir: PathBuf,
    pub project_dir: PathBuf,
    /// Zero lets the OS select an unused loopback port, without a probe/bind race.
    pub port: u16,
}

impl Config {
    pub fn validate(&mut self) -> Result<()> {
        for value in [
            &self.node,
            &self.app_root,
            &self.data_dir,
            &self.project_dir,
        ] {
            if !value.is_absolute() {
                return Err("Desktop paths must be absolute.".into());
            }
        }
        // Node's module loader rejects verbatim drive prefixes from std::fs::canonicalize.
        // Keep normal Win32 spelling where equivalent (including spaces and Unicode).
        self.node = dunce::canonicalize(&self.node)?;
        self.app_root = dunce::canonicalize(&self.app_root)?;
        self.project_dir = dunce::canonicalize(&self.project_dir)?;
        if !self.node.is_file()
            || !self.project_dir.is_dir()
            || !self.app_root.join("server.mjs").is_file()
            || !self.app_root.join("desktop/bootstrap.mjs").is_file()
        {
            return Err(
                "Choose an existing Node executable, Relay source folder and project folder."
                    .into(),
            );
        }
        fs::create_dir_all(&self.data_dir)?;
        self.data_dir = dunce::canonicalize(&self.data_dir)?;
        if dunce::canonicalize(self.app_root.join(".relay"))
            .ok()
            .as_ref()
            == Some(&self.data_dir)
        {
            return Err("This prototype requires a separate data folder; do not use the live .relay folder.".into());
        }
        Ok(())
    }

    /// Kept by the host across backend restarts. OS releases the lock after a crash.
    pub fn lock(&self) -> Result<File> {
        let file = OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(self.data_dir.join("desktop-host.lock"))?;
        file.try_lock().map_err(|e| {
            format!("Another desktop host owns this data folder, or it cannot be locked: {e}")
        })?;
        Ok(file)
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Ready {
    pub protocol: u8,
    pub pid: u32,
    pub port: u16,
    pub url: String,
    pub boot: String,
}

pub struct Backend {
    child: Child,
    input: Arc<Mutex<ChildStdin>>,
    accepting: Arc<AtomicBool>,
    close_requested: Arc<AtomicBool>,
    job: Option<job::Job>,
    pub ready: Ready,
}

impl Backend {
    pub fn start(config: &Config) -> Result<Self> {
        Self::start_cancellable(config, &AtomicBool::new(false))
    }

    pub fn start_cancellable(config: &Config, stopping: &AtomicBool) -> Result<Self> {
        Self::start_hosted(config, stopping, None)
    }

    /// Like `start_cancellable`, and also answers the backend's folder dialog requests.
    pub fn start_hosted(
        config: &Config,
        stopping: &AtomicBool,
        folder_picker: Option<FolderPicker>,
    ) -> Result<Self> {
        Self::start_with(
            config,
            stopping,
            Hooks {
                folder_picker,
                ..Hooks::default()
            },
        )
    }

    /// Like `start_hosted`, and also answers the backend's application-update requests.
    pub fn start_with(config: &Config, stopping: &AtomicBool, hooks: Hooks) -> Result<Self> {
        let Hooks {
            folder_picker,
            updater,
            app_version,
        } = hooks;
        if stopping.load(Ordering::SeqCst) {
            return Err("Desktop startup cancelled.".into());
        }
        let job = job::Job::new()?;
        let mut command = Command::new(&config.node);
        // Never inherited: only this host decides whether the backend may offer updates.
        command.env_remove("RELAY_APP_VERSION");
        if let (Some(_), Some(version)) = (&updater, &app_version) {
            command.env("RELAY_APP_VERSION", version);
        }
        let mut child = command
            .arg(config.app_root.join("desktop/bootstrap.mjs"))
            .current_dir(&config.app_root)
            .env("RELAY_APP_ROOT", &config.app_root)
            .env("RELAY_DATA_DIR", &config.data_dir)
            .env("RELAY_INITIAL_PROJECT", &config.project_dir)
            .env("RELAY_PORT", config.port.to_string())
            .env_remove("RELAY_RESTARTING")
            .env_remove("STUDIO_WIDGET_PORT")
            // Prevent user-supplied Node preload hooks from running before job assignment.
            .env_remove("NODE_OPTIONS")
            .env_remove("NODE_PATH")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .creation_flags(0x08000000) // CREATE_NO_WINDOW
            .spawn()?;
        if let Err(error) = job.assign(&child) {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!("Could not contain Relay in a Windows Job Object: {error}").into());
        }
        // From here on all error paths close the job, kill descendants and reap the child.
        let mut backend = Self {
            ready: Ready {
                protocol: 1,
                pid: child.id(),
                port: 0,
                url: String::new(),
                boot: String::new(),
            },
            input: Arc::new(Mutex::new(
                child.stdin.take().ok_or("Missing backend stdin")?,
            )),
            accepting: Arc::new(AtomicBool::new(true)),
            close_requested: Arc::new(AtomicBool::new(false)),
            child,
            job: Some(job),
        };
        let stdout = backend
            .child
            .stdout
            .take()
            .ok_or("Missing backend stdout")?;
        let (sender, receiver) = mpsc::channel();
        let input = backend.input.clone();
        let accepting = backend.accepting.clone();
        let close_requested = backend.close_requested.clone();
        thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let Ok(line) = line else { break };
                if let Some(json) = line.strip_prefix("RELAY_DESKTOP_READY ") {
                    let _ = sender.send(serde_json::from_str::<Ready>(json));
                } else if line == "RELAY_DESKTOP_CLOSE_READY" {
                    close_requested.store(true, Ordering::SeqCst);
                } else if let Some(json) = line.strip_prefix("RELAY_DESKTOP_OPEN ") {
                    if accepting.load(Ordering::SeqCst) {
                        let response = persistent::launch(json);
                        if let Ok(mut stream) = input.lock() {
                            let _ = writeln!(stream, "RELAY_DESKTOP_OPEN_RESULT {response}");
                            let _ = stream.flush();
                        }
                    }
                } else if let Some(json) = line.strip_prefix("RELAY_DESKTOP_FOLDER ") {
                    // Only the backend this host started can ask; the page has no native access.
                    let Ok(request) = serde_json::from_str::<FolderRequest>(json) else {
                        continue;
                    };
                    if !accepting.load(Ordering::SeqCst) {
                        continue;
                    }
                    let (picker, input, accepting) =
                        (folder_picker.clone(), input.clone(), accepting.clone());
                    // The dialog blocks until the user answers; keep reading backend output meanwhile.
                    thread::spawn(move || {
                        let response = match picker.map(|pick| pick()) {
                            Some(Ok(folder)) => serde_json::json!({
                                "id": request.id,
                                "folder": folder.map(|f| f.to_string_lossy().into_owned()),
                            }),
                            Some(Err(error)) => serde_json::json!({"id": request.id, "error": error}),
                            None => serde_json::json!({
                                "id": request.id,
                                "error": "This host cannot show a folder dialog.",
                            }),
                        };
                        if accepting.load(Ordering::SeqCst)
                            && let Ok(mut stream) = input.lock()
                        {
                            let _ = writeln!(stream, "RELAY_DESKTOP_FOLDER_RESULT {response}");
                            let _ = stream.flush();
                        }
                    });
                } else if let Some(json) = line.strip_prefix("RELAY_DESKTOP_UPDATE ") {
                    let Ok(request) = serde_json::from_str::<UpdateRequest>(json) else {
                        continue;
                    };
                    if !accepting.load(Ordering::SeqCst) {
                        continue;
                    }
                    let (handler, input, accepting) =
                        (updater.clone(), input.clone(), accepting.clone());
                    // Checks and downloads take a while; keep reading backend output meanwhile.
                    thread::spawn(move || {
                        let write = |prefix: &str, value: serde_json::Value| {
                            if accepting.load(Ordering::SeqCst)
                                && let Ok(mut stream) = input.lock()
                            {
                                let _ = writeln!(stream, "{prefix} {value}");
                                let _ = stream.flush();
                            }
                        };
                        let id = request.id.clone();
                        let progress = |mut value: serde_json::Value| {
                            if let Some(object) = value.as_object_mut() {
                                object.insert("id".into(), id.clone().into());
                            }
                            write("RELAY_DESKTOP_UPDATE_PROGRESS", value);
                        };
                        let response = match handler.map(|run| run(&request.action, &progress)) {
                            Some(Ok(result)) => serde_json::json!({"id": request.id, "result": result}),
                            Some(Err(error)) => serde_json::json!({"id": request.id, "error": error}),
                            None => serde_json::json!({
                                "id": request.id,
                                "error": "This host cannot update Relay.",
                            }),
                        };
                        write("RELAY_DESKTOP_UPDATE_RESULT", response);
                    });
                } else {
                    eprintln!("{line}");
                }
            }
        });
        backend.command("start")?;
        let deadline = Instant::now() + Duration::from_secs(20);
        loop {
            if stopping.load(Ordering::SeqCst) {
                return Err("Desktop startup cancelled.".into());
            }
            if let Some(status) = backend.child.try_wait()? {
                return Err(format!("Relay exited before it was ready ({status}).").into());
            }
            match receiver.recv_timeout(Duration::from_millis(100)) {
                Ok(value) => {
                    let ready = value?;
                    if ready.protocol != 1
                        || ready.pid != backend.child.id()
                        || ready.port == 0
                        || (config.port != 0 && config.port != ready.port)
                        || ready.url != format!("http://127.0.0.1:{}", ready.port)
                    {
                        return Err("Invalid readiness message from Relay.".into());
                    }
                    backend.ready = ready;
                    return Ok(backend);
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    return Err("Relay closed its startup pipe.".into());
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {}
            }
            if Instant::now() >= deadline {
                return Err("Relay did not become ready within 20 seconds.".into());
            }
        }
    }

    fn command(&mut self, command: &str) -> io::Result<()> {
        let mut input = self
            .input
            .lock()
            .map_err(|_| io::Error::other("Backend input closed"))?;
        writeln!(input, "{command}")?;
        input.flush()
    }

    pub fn close_requested(&self) -> bool {
        self.close_requested.load(Ordering::SeqCst)
    }

    pub fn status(&mut self) -> io::Result<Option<ExitStatus>> {
        self.child.try_wait()
    }

    pub fn stop(&mut self) {
        self.accepting.store(false, Ordering::SeqCst);
        let _ = self.command("shutdown");
        let deadline = Instant::now() + Duration::from_secs(3);
        while matches!(self.child.try_wait(), Ok(None)) && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(25));
        }
        // Also removes descendants that outlived an already-exited backend.
        drop(self.job.take());
        let _ = self.child.wait();
    }
}

impl Drop for Backend {
    fn drop(&mut self) {
        if self.job.is_some() {
            self.stop();
        }
    }
}
