#[cfg(windows)]
fn main() {
    if let Err(error) = run() {
        eprintln!("Relay desktop host: {error}");
        std::process::exit(1);
    }
}

#[cfg(not(windows))]
fn main() {
    eprintln!("The Relay desktop host prototype currently supports Windows only.");
    std::process::exit(1);
}

#[cfg(windows)]
fn run() -> relay_desktop_host::Result<()> {
    use relay_desktop_host::{Backend, Config};
    use std::{
        io::{self, BufRead, Write},
        path::PathBuf,
        sync::{
            Arc,
            atomic::{AtomicBool, Ordering},
        },
        thread,
        time::Duration,
    };
    let mut args = std::env::args_os().skip(1);
    let mut values = std::collections::HashMap::new();
    while let Some(key) = args.next() {
        if key == "--help" {
            println!(
                "relay-desktop-host --node ABSOLUTE_NODE_EXE --app-root RELAY_SOURCE --data-dir SEPARATE_DATA_FOLDER --project-dir PROJECT [--port PORT]\nDevelopment host only. Prints its URL as JSON. Send stop on stdin or press Ctrl+C to close. EOF also closes it."
            );
            return Ok(());
        }
        if ![
            "--node",
            "--app-root",
            "--data-dir",
            "--project-dir",
            "--port",
        ]
        .iter()
        .any(|k| key == *k)
        {
            return Err(format!("Unknown option: {}", key.to_string_lossy()).into());
        }
        let value = args.next().ok_or("Missing option value")?;
        if values.insert(key, value).is_some() {
            return Err("Duplicate option".into());
        }
    }
    let required = |name: &str| -> relay_desktop_host::Result<PathBuf> {
        values
            .get(std::ffi::OsStr::new(name))
            .map(PathBuf::from)
            .ok_or_else(|| format!("Missing {name}; see --help").into())
    };
    let mut config = Config {
        node: required("--node")?,
        app_root: required("--app-root")?,
        data_dir: required("--data-dir")?,
        project_dir: required("--project-dir")?,
        port: values
            .get(std::ffi::OsStr::new("--port"))
            .map(|v| v.to_string_lossy().parse())
            .transpose()?
            .unwrap_or(0),
    };
    config.validate()?;
    let _lock = config.lock()?;
    let stopping = Arc::new(AtomicBool::new(false));
    let signal = stopping.clone();
    ctrlc::set_handler(move || {
        signal.store(true, Ordering::SeqCst);
    })?;
    let input_stop = stopping.clone();
    thread::spawn(move || {
        for line in io::stdin().lock().lines() {
            if !matches!(line, Ok(ref line) if line.trim() != "stop") {
                break;
            }
        }
        input_stop.store(true, Ordering::SeqCst);
    });
    // This development host has no window. For checks, RELAY_DESKTOP_TEST_FOLDER stands in for the
    // folder dialog: its value is the chosen folder, and an empty value means Cancel.
    let picker: Option<relay_desktop_host::FolderPicker> =
        std::env::var_os("RELAY_DESKTOP_TEST_FOLDER").map(|value| {
            Arc::new(move || Ok((!value.is_empty()).then(|| PathBuf::from(&value))))
                as relay_desktop_host::FolderPicker
        });
    let mut restarts = 0;
    loop {
        if stopping.load(Ordering::SeqCst) {
            return Ok(());
        }
        let mut backend = match Backend::start_hosted(&config, &stopping, picker.clone()) {
            Ok(backend) => backend,
            Err(_) if stopping.load(Ordering::SeqCst) => return Ok(()),
            Err(error) => return Err(error),
        };
        // Keep the window's URL stable across an intentional in-app restart.
        config.port = backend.ready.port;
        println!(
            "{}",
            serde_json::json!({"event":"ready", "backend":backend.ready})
        );
        io::stdout().flush()?;
        loop {
            if backend.close_requested() {
                stopping.store(true, Ordering::SeqCst);
            }
            if stopping.load(Ordering::SeqCst) {
                backend.stop();
                return Ok(());
            }
            if let Some(status) = backend.status()? {
                backend.stop();
                if status.code() == Some(75) && restarts < 20 {
                    restarts += 1;
                    break;
                }
                if status.success() {
                    return Ok(());
                }
                return Err(
                    format!("Backend exited ({status}); no automatic crash restart.").into(),
                );
            }
            thread::sleep(Duration::from_millis(50));
        }
    }
}
