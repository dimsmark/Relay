//! Explicit user applications are launched by the host, outside the backend job.
//! Normal agents cannot opt their descendants out of job ownership.
use serde::Deserialize;
use std::{
    os::windows::process::CommandExt,
    path::PathBuf,
    process::{Command, Stdio},
    thread,
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Request {
    id: String,
    file: PathBuf,
    args: Vec<String>,
    cwd: PathBuf,
}

pub(crate) fn launch(json: &str) -> serde_json::Value {
    let request: Request = match serde_json::from_str(json) {
        Ok(value) => value,
        Err(_) => return serde_json::json!({"id":"", "error":"Invalid application request."}),
    };
    if request.id.len() > 64
        || !request.file.is_absolute()
        || !request.file.is_file()
        || request
            .file
            .extension()
            .is_none_or(|ext| !ext.eq_ignore_ascii_case("exe"))
        || !request.cwd.is_absolute()
        || !request.cwd.is_dir()
        || request.args.len() > 32
        || request
            .args
            .iter()
            .any(|arg| arg.len() > 8192 || arg.contains('\0'))
    {
        return serde_json::json!({"id":request.id, "error":"Choose an existing executable and project folder."});
    }
    // No shell parsing or breakaway flag; this host was never assigned to the backend job.
    match Command::new(&request.file)
        .args(&request.args)
        .current_dir(&request.cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
        .creation_flags(0x08000000)
        .spawn()
    {
        Ok(mut child) => {
            let pid = child.id();
            thread::spawn(move || {
                let _ = child.wait();
            });
            serde_json::json!({"id":request.id,"pid":pid})
        }
        Err(_) => serde_json::json!({"id":request.id,"error":"Application could not start."}),
    }
}
