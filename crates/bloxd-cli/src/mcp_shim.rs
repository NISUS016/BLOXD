use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{SystemTime, UNIX_EPOCH};

fn exe_filename() -> &'static str {
    if cfg!(windows) {
        "bloxd.exe"
    } else {
        "bloxd"
    }
}

fn default_repo_root() -> Option<PathBuf> {
    if let Some(custom) = env::var_os("BLOXD_HOME") {
        let p = PathBuf::from(custom);
        if p.exists() {
            return Some(p);
        }
    }
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .and_then(|p| p.parent())
        .map(Path::to_path_buf)
}

fn pick_source_binary() -> Option<PathBuf> {
    let exe_name = exe_filename();
    let mut workspace_candidates: Vec<PathBuf> = Vec::new();

    if let Some(root) = default_repo_root() {
        workspace_candidates.push(root.join("target").join("release").join(exe_name));
        workspace_candidates.push(root.join("target").join("debug").join(exe_name));
    }

    // Always select the most recently compiled workspace binary (release or debug).
    let newest_workspace = workspace_candidates
        .into_iter()
        .filter(|p| p.is_file())
        .max_by_key(|p| {
            fs::metadata(p)
                .and_then(|m| m.modified())
                .unwrap_or(SystemTime::UNIX_EPOCH)
        });
    if newest_workspace.is_some() {
        return newest_workspace;
    }

    // Fallback to sibling `bloxd` executable next to `bloxd-mcp` (e.g. ~/.cargo/bin).
    if let Ok(cur) = env::current_exe() {
        if let Some(dir) = cur.parent() {
            let sibling = dir.join(exe_name);
            if sibling.is_file() {
                return Some(sibling);
            }
        }
    }

    None
}

fn shadow_dir() -> PathBuf {
    if let Some(local_app_data) = env::var_os("LOCALAPPDATA") {
        return PathBuf::from(local_app_data).join("bloxd").join("mcp-live");
    }
    env::temp_dir().join("bloxd-mcp-live")
}

fn prune_stale_shadows(dir: &Path) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
            if name.starts_with("bloxd-") {
                let _ = fs::remove_file(&path);
            }
        }
    }
}

fn main() {
    let Some(src) = pick_source_binary() else {
        eprintln!(
            "[bloxd-mcp] Could not find compiled bloxd binary. Run: cargo build --release -p bloxd-cli --bin bloxd"
        );
        std::process::exit(1);
    };

    let dir = shadow_dir();
    if let Err(e) = fs::create_dir_all(&dir) {
        eprintln!(
            "[bloxd-mcp] Failed to create shadow directory {}: {e}",
            dir.display()
        );
        std::process::exit(1);
    }

    prune_stale_shadows(&dir);

    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let ext = if cfg!(windows) { ".exe" } else { "" };
    let shadow_exe = dir.join(format!("bloxd-{}-{}{}", std::process::id(), stamp, ext));

    if let Err(e) = fs::copy(&src, &shadow_exe) {
        eprintln!(
            "[bloxd-mcp] Failed to shadow-copy {} to {}: {e}",
            src.display(),
            shadow_exe.display()
        );
        std::process::exit(1);
    }

    let status = Command::new(&shadow_exe)
        .args(env::args_os().skip(1))
        .stdin(Stdio::inherit())
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit())
        .status();

    let _ = fs::remove_file(&shadow_exe);

    match status {
        Ok(s) => std::process::exit(s.code().unwrap_or(1)),
        Err(e) => {
            eprintln!("[bloxd-mcp] Failed to run {}: {e}", shadow_exe.display());
            std::process::exit(1);
        }
    }
}
