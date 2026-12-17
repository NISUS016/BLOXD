use bloxd_core::context::{compile_multi_node_context, compile_node_context};
use bloxd_core::drift::{
    check_git_drift as core_check_git_drift, export_drift_sync_prompt as core_export_drift_sync,
    mark_nodes_synced as core_mark_nodes_synced,
};
use bloxd_core::{
    auto_place_missing_nodes, cancel_task as core_cancel_task,
    check_implementation as core_check_implementation,
    clear_agent_activity as core_clear_agent_activity,
    clear_completed_tasks as core_clear_completed_tasks, compile_task_prompt,
    compute_project_checklists, enqueue_task as core_enqueue_task, init_or_open_project,
    load_agent_state, load_graph, load_graph_with_retry, load_layout, load_queue,
    read_moodboard_asset_data_url, read_node_spec as core_read_node_spec,
    save_graph as core_save_graph, save_layout as core_save_layout, save_moodboard_asset,
    write_node_spec as core_write_node_spec, AgentState, DriftReport, Graph, ImplCheckReport,
    Layout, NodeKind, ProjectSnapshot, ProjectWatcher, QueuedTask, TaskQueue, WatchKind,
};
use serde::Serialize;
use specta_typescript::Typescript;
use std::collections::HashMap;
use std::fs;
use std::io::{BufRead, BufReader};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, State};
use tauri_specta::{collect_commands, Builder};

#[derive(Clone, Serialize, specta::Type)]
pub struct CliJobEvent {
    pub run_id: String,
    pub label: String,
    pub node_ids: Vec<String>,
    pub status: String,
    pub elapsed_ms: u64,
    pub last_line: Option<String>,
    pub error: Option<String>,
}

pub struct CliJobControl {
    pub pid: u32,
    pub cancelled: Arc<AtomicBool>,
}

pub struct AppState {
    pub project_dir: Mutex<Option<PathBuf>>,
    pub initial_project: Mutex<Option<String>>,
    pub watcher: Mutex<Option<ProjectWatcher>>,
    pub last_internal_write: Arc<Mutex<Option<Instant>>>,
    pub cli_jobs: Arc<Mutex<HashMap<String, CliJobControl>>>,
}

impl Default for AppState {
    fn default() -> Self {
        Self {
            project_dir: Mutex::new(None),
            initial_project: Mutex::new(None),
            watcher: Mutex::new(None),
            last_internal_write: Arc::new(Mutex::new(None)),
            cli_jobs: Arc::new(Mutex::new(HashMap::new())),
        }
    }
}

fn strip_ansi_codes(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\x1b' {
            if matches!(chars.peek(), Some('[')) {
                chars.next();
                while let Some(nc) = chars.next() {
                    if nc.is_ascii_alphabetic() {
                        break;
                    }
                }
            }
        } else if !c.is_control() || c == ' ' || c == '\t' {
            out.push(c);
        }
    }
    out.trim().to_string()
}

fn spawn_pipe_tail<R: std::io::Read + Send + 'static>(
    reader: R,
    last_line: Arc<Mutex<Option<String>>>,
) {
    thread::spawn(move || {
        let buf = BufReader::new(reader);
        for line in buf.lines().map_while(Result::ok) {
            let cleaned = strip_ansi_codes(&line);
            if !cleaned.is_empty() {
                if let Ok(mut guard) = last_line.lock() {
                    *guard = Some(cleaned);
                }
            }
        }
    });
}

#[tauri::command]
#[specta::specta]
fn get_initial_project(state: State<'_, AppState>) -> Result<Option<String>, String> {
    let mut guard = state
        .initial_project
        .lock()
        .map_err(|_| "failed to lock initial project state".to_string())?;
    Ok(guard.take())
}

fn current_project_dir(state: &State<'_, AppState>) -> Result<PathBuf, String> {
    let guard = state
        .project_dir
        .lock()
        .map_err(|_| "failed to lock project state".to_string())?;
    guard
        .clone()
        .ok_or_else(|| "no project is currently open".to_string())
}

fn mark_internal_write(state: &State<'_, AppState>) {
    if let Ok(mut guard) = state.last_internal_write.lock() {
        *guard = Some(Instant::now());
    }
}

#[tauri::command]
#[specta::specta]
fn open_project(
    path: String,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<ProjectSnapshot, String> {
    let dir = PathBuf::from(&path);
    let snapshot = init_or_open_project(&dir).map_err(|e| e.to_string())?;

    {
        let mut dir_guard = state
            .project_dir
            .lock()
            .map_err(|_| "failed to lock project state".to_string())?;
        *dir_guard = Some(dir.clone());
    }

    // Stop any previous watcher before starting a new one.
    {
        let mut watcher_guard = state
            .watcher
            .lock()
            .map_err(|_| "failed to lock watcher state".to_string())?;
        *watcher_guard = None;

        let watch_dir = dir.clone();
        let last_write = Arc::clone(&state.last_internal_write);
        let app_handle = app.clone();

        let watcher = ProjectWatcher::start_typed(&dir, move |kind| match kind {
            WatchKind::Graph => {
                if let Ok(guard) = last_write.lock() {
                    if let Some(t) = *guard {
                        if t.elapsed() < Duration::from_millis(1200) {
                            return;
                        }
                    }
                }

                if let Ok(graph) = load_graph_with_retry(&watch_dir) {
                    let mut layout = load_layout(&watch_dir).unwrap_or_default();
                    if auto_place_missing_nodes(&graph, &mut layout) {
                        let _ = core_save_layout(&watch_dir, &layout);
                    }
                    let checklists = compute_project_checklists(&watch_dir, &graph);
                    let payload = ProjectSnapshot {
                        project_path: watch_dir.to_string_lossy().into_owned(),
                        graph,
                        layout,
                        checklists,
                    };
                    let _ = app_handle.emit("bloxd://graph-updated", payload);
                }
            }
            WatchKind::AgentState => {
                if let Ok(agent_state) = load_agent_state(&watch_dir) {
                    let _ = app_handle.emit("bloxd://agent-state-updated", agent_state);
                }
            }
            WatchKind::Queue => {
                if let Ok(queue) = load_queue(&watch_dir) {
                    let _ = app_handle.emit("bloxd://queue-updated", queue);
                }
            }
        })
        .map_err(|e| e.to_string())?;

        *watcher_guard = Some(watcher);
    }

    Ok(snapshot)
}

#[tauri::command]
#[specta::specta]
fn save_graph(graph: Graph, state: State<'_, AppState>) -> Result<(), String> {
    let dir = current_project_dir(&state)?;
    mark_internal_write(&state);
    let res = core_save_graph(&dir, &graph).map_err(|e| e.to_string());
    mark_internal_write(&state);
    res
}

#[tauri::command]
#[specta::specta]
fn save_layout(layout: Layout, state: State<'_, AppState>) -> Result<(), String> {
    let dir = current_project_dir(&state)?;
    core_save_layout(&dir, &layout).map_err(|e| e.to_string())
}

#[tauri::command]
#[specta::specta]
fn read_node_spec(node_id: String, state: State<'_, AppState>) -> Result<String, String> {
    let dir = current_project_dir(&state)?;
    core_read_node_spec(&dir, &node_id).map_err(|e| e.to_string())
}

#[tauri::command]
#[specta::specta]
fn write_node_spec(
    node_id: String,
    content: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    let dir = current_project_dir(&state)?;
    mark_internal_write(&state);
    let res = core_write_node_spec(&dir, &node_id, &content).map_err(|e| e.to_string());
    mark_internal_write(&state);
    res
}

#[tauri::command]
#[specta::specta]
fn export_node_context(node_id: String, state: State<'_, AppState>) -> Result<String, String> {
    let dir = current_project_dir(&state)?;
    let graph = load_graph(&dir).map_err(|e| e.to_string())?;
    compile_node_context(&dir, &graph, &node_id).map_err(|e| e.to_string())
}

#[tauri::command]
#[specta::specta]
fn export_multi_node_context(
    node_ids: Vec<String>,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let dir = current_project_dir(&state)?;
    let graph = load_graph(&dir).map_err(|e| e.to_string())?;
    compile_multi_node_context(&dir, &graph, &node_ids).map_err(|e| e.to_string())
}

#[tauri::command]
#[specta::specta]
fn check_git_drift(state: State<'_, AppState>) -> Result<DriftReport, String> {
    let dir = current_project_dir(&state)?;
    let graph = load_graph(&dir).map_err(|e| e.to_string())?;
    Ok(core_check_git_drift(&dir, &graph))
}

#[tauri::command]
#[specta::specta]
fn check_implementation(state: State<'_, AppState>) -> Result<ImplCheckReport, String> {
    let dir = current_project_dir(&state)?;
    let graph = load_graph(&dir).map_err(|e| e.to_string())?;
    Ok(core_check_implementation(&dir, &graph))
}

#[tauri::command]
#[specta::specta]
fn mark_nodes_synced(
    node_ids: Vec<String>,
    state: State<'_, AppState>,
) -> Result<Option<String>, String> {
    let dir = current_project_dir(&state)?;
    let mut graph = load_graph(&dir).map_err(|e| e.to_string())?;
    mark_internal_write(&state);
    let res = core_mark_nodes_synced(&dir, &mut graph, &node_ids).map_err(|e| e.to_string());
    mark_internal_write(&state);
    res
}

#[tauri::command]
#[specta::specta]
fn export_drift_sync_prompt(
    node_ids: Vec<String>,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let dir = current_project_dir(&state)?;
    let graph = load_graph(&dir).map_err(|e| e.to_string())?;
    core_export_drift_sync(&dir, &graph, &node_ids).map_err(|e| e.to_string())
}

#[tauri::command]
#[specta::specta]
fn get_agent_state(state: State<'_, AppState>) -> Result<AgentState, String> {
    let dir = current_project_dir(&state)?;
    load_agent_state(&dir).map_err(|e| e.to_string())
}

#[tauri::command]
#[specta::specta]
fn clear_agent_activity(state: State<'_, AppState>) -> Result<AgentState, String> {
    let dir = current_project_dir(&state)?;
    core_clear_agent_activity(&dir).map_err(|e| e.to_string())
}

#[tauri::command]
#[specta::specta]
fn get_task_queue(state: State<'_, AppState>) -> Result<TaskQueue, String> {
    let dir = current_project_dir(&state)?;
    load_queue(&dir).map_err(|e| e.to_string())
}

#[tauri::command]
#[specta::specta]
fn enqueue_task(
    node_ids: Vec<String>,
    prompt: String,
    state: State<'_, AppState>,
) -> Result<QueuedTask, String> {
    let dir = current_project_dir(&state)?;
    core_enqueue_task(&dir, node_ids, &prompt).map_err(|e| e.to_string())
}

#[tauri::command]
#[specta::specta]
fn cancel_task(task_id: String, state: State<'_, AppState>) -> Result<TaskQueue, String> {
    let dir = current_project_dir(&state)?;
    core_cancel_task(&dir, &task_id).map_err(|e| e.to_string())
}

#[tauri::command]
#[specta::specta]
fn clear_completed_tasks(state: State<'_, AppState>) -> Result<TaskQueue, String> {
    let dir = current_project_dir(&state)?;
    core_clear_completed_tasks(&dir).map_err(|e| e.to_string())
}

#[tauri::command]
#[specta::specta]
fn dispatch_cli_task(
    command_template: String,
    node_ids: Vec<String>,
    extra_prompt: String,
    job_label: Option<String>,
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let dir = current_project_dir(&state)?;
    let graph = load_graph(&dir).map_err(|e| e.to_string())?;
    let mut compiled =
        compile_task_prompt(&dir, &graph, &node_ids, &extra_prompt).map_err(|e| e.to_string())?;
    compiled.push_str(
        "\n## Execution Mode\n\
         - If the `bloxd` MCP server is available in this CLI, use `propose_node` / `propose_edge` / `set_active_focus` / `log_activity` (and `claim_task` / `complete_task` if a Queued Task ID is specified).\n\
         - When implementing staged or planned nodes, update `linked_files`, check off `- [x]` tasks in `.bloxd/specs/*.md`, and set `status` to `done` (via `update_status` or `.bloxd/graph.yaml`) once implemented.\n\
         - Otherwise, read `.bloxd/AGENTS.md` and update `.bloxd/graph.yaml` (nodes: `id`, `title`, `kind`, `parent_id`, `status`, `proposed: true`, `proposal_note`, `linked_files`, `spec_file`; edges: `id`, `source`, `target`, `label`, `kind: data_flow|dependency|sequence|triggers`, `proposed: true` — use `source`/`target`, NOT `from`/`to`; never modify `.bloxd/layout.json`) and `.bloxd/specs/*.md` directly, opening any `.bloxd/assets/*` image paths as needed.\n",
    );

    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let run_id = format!("cli-{millis}");
    let prompt_path = std::env::temp_dir().join(format!("bloxd-task-{millis}.md"));
    fs::write(&prompt_path, compiled.as_bytes()).map_err(|e| e.to_string())?;

    let project_str = dir.to_string_lossy().into_owned();
    let prompt_str = prompt_path.to_string_lossy().into_owned();
    let expanded = command_template
        .replace("{{project_dir}}", &project_str)
        .replace("{{prompt_file}}", &prompt_str);

    let trimmed_cmd = expanded.trim_start().to_ascii_lowercase();
    let is_detached_terminal =
        trimmed_cmd.starts_with("wt.exe") || trimmed_cmd.starts_with("wt ");

    #[cfg(target_os = "windows")]
    let mut child = {
        use std::os::windows::process::CommandExt;
        let mut cmd = Command::new("cmd");
        cmd.raw_arg(format!("/C {expanded}"))
            .current_dir(&dir)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if !trimmed_cmd.starts_with("cmd ") {
            cmd.creation_flags(0x0800_0000);
        }
        cmd.spawn()
            .map_err(|e| format!("failed to launch CLI task: {e}"))?
    };

    #[cfg(not(target_os = "windows"))]
    let mut child = Command::new("sh")
        .args(["-c", &expanded])
        .current_dir(&dir)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("failed to launch CLI task: {e}"))?;

    let label = job_label
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            if node_ids.is_empty() {
                "Running AI CLI task".to_string()
            } else if node_ids.len() == 1 {
                format!("AI working on {}", node_ids[0])
            } else {
                format!("AI working on {} nodes", node_ids.len())
            }
        });

    let last_line: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
    if let Some(out) = child.stdout.take() {
        spawn_pipe_tail(out, Arc::clone(&last_line));
    }
    if let Some(err) = child.stderr.take() {
        spawn_pipe_tail(err, Arc::clone(&last_line));
    }

    let cancelled = Arc::new(AtomicBool::new(false));
    let pid = child.id();
    if let Ok(mut jobs) = state.cli_jobs.lock() {
        jobs.insert(
            run_id.clone(),
            CliJobControl {
                pid,
                cancelled: Arc::clone(&cancelled),
            },
        );
    }

    let jobs_map = Arc::clone(&state.cli_jobs);
    let initial_evt = CliJobEvent {
        run_id: run_id.clone(),
        label: label.clone(),
        node_ids: node_ids.clone(),
        status: "running".to_string(),
        elapsed_ms: 0,
        last_line: Some("Starting AI CLI…".to_string()),
        error: None,
    };
    let _ = app.emit("bloxd://cli-job-updated", initial_evt);

    let run_id_bg = run_id.clone();
    thread::spawn(move || {
        let started = Instant::now();
        let mut last_emitted_sec = 0u64;
        let mut last_emitted_line: Option<String> = None;

        loop {
            match child.try_wait() {
                Ok(Some(exit_status)) => {
                    if let Ok(mut jobs) = jobs_map.lock() {
                        jobs.remove(&run_id_bg);
                    }
                    if !is_detached_terminal {
                        let _ = fs::remove_file(&prompt_path);
                    }
                    let was_cancelled = cancelled.load(Ordering::Relaxed);
                    let final_line = last_line.lock().ok().and_then(|g| g.clone());
                    let status_str = if was_cancelled {
                        "cancelled"
                    } else if exit_status.success() {
                        "done"
                    } else {
                        "error"
                    };
                    let err_msg = if status_str == "error" {
                        Some(
                            final_line
                                .clone()
                                .unwrap_or_else(|| format!("CLI exited with {exit_status}")),
                        )
                    } else {
                        None
                    };
                    let _ = app.emit(
                        "bloxd://cli-job-updated",
                        CliJobEvent {
                            run_id: run_id_bg,
                            label,
                            node_ids,
                            status: status_str.to_string(),
                            elapsed_ms: started.elapsed().as_millis() as u64,
                            last_line: final_line,
                            error: err_msg,
                        },
                    );
                    break;
                }
                Ok(None) => {
                    let cur_sec = started.elapsed().as_secs();
                    let cur_line = last_line.lock().ok().and_then(|g| g.clone());
                    if cur_sec > last_emitted_sec || cur_line != last_emitted_line {
                        last_emitted_sec = cur_sec;
                        last_emitted_line = cur_line.clone();
                        let _ = app.emit(
                            "bloxd://cli-job-updated",
                            CliJobEvent {
                                run_id: run_id_bg.clone(),
                                label: label.clone(),
                                node_ids: node_ids.clone(),
                                status: "running".to_string(),
                                elapsed_ms: started.elapsed().as_millis() as u64,
                                last_line: cur_line,
                                error: None,
                            },
                        );
                    }
                    thread::sleep(Duration::from_millis(250));
                }
                Err(e) => {
                    if let Ok(mut jobs) = jobs_map.lock() {
                        jobs.remove(&run_id_bg);
                    }
                    if !is_detached_terminal {
                        let _ = fs::remove_file(&prompt_path);
                    }
                    let _ = app.emit(
                        "bloxd://cli-job-updated",
                        CliJobEvent {
                            run_id: run_id_bg,
                            label,
                            node_ids,
                            status: "error".to_string(),
                            elapsed_ms: started.elapsed().as_millis() as u64,
                            last_line: None,
                            error: Some(e.to_string()),
                        },
                    );
                    break;
                }
            }
        }
    });

    Ok(run_id)
}

#[tauri::command]
#[specta::specta]
fn cancel_cli_task(run_id: String, state: State<'_, AppState>) -> Result<(), String> {
    let pid_opt = {
        let jobs = state
            .cli_jobs
            .lock()
            .map_err(|_| "failed to lock CLI jobs".to_string())?;
        jobs.get(&run_id).map(|ctrl| {
            ctrl.cancelled.store(true, Ordering::Relaxed);
            ctrl.pid
        })
    };

    if let Some(pid) = pid_opt {
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            let _ = Command::new("taskkill")
                .args(["/F", "/T", "/PID", &pid.to_string()])
                .creation_flags(0x0800_0000)
                .status();
        }
        #[cfg(not(target_os = "windows"))]
        {
            let _ = Command::new("kill")
                .args(["-TERM", &pid.to_string()])
                .status();
        }
    }
    Ok(())
}

#[tauri::command]
#[specta::specta]
fn save_moodboard_asset_cmd(
    bytes: Vec<u8>,
    ext: String,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let dir = current_project_dir(&state)?;
    save_moodboard_asset(&dir, &bytes, &ext).map_err(|e| e.to_string())
}

#[tauri::command]
#[specta::specta]
fn read_moodboard_asset_cmd(
    asset_path: String,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let dir = current_project_dir(&state)?;
    read_moodboard_asset_data_url(&dir, &asset_path).map_err(|e| e.to_string())
}

#[derive(Clone, Serialize, specta::Type)]
pub struct DetectedCli {
    pub id: String,
    pub label: String,
    pub binary: String,
    pub installed: bool,
    pub path: Option<String>,
    pub template: String,
}

fn find_binary_on_path(binary: &str) -> Option<String> {
    let candidate = std::path::Path::new(binary);
    if candidate.components().count() > 1 && candidate.is_file() {
        return Some(candidate.to_string_lossy().to_string());
    }

    let path_var = std::env::var_os("PATH")?;
    #[cfg(target_os = "windows")]
    let exts: Vec<String> = {
        let allowed = [".com", ".exe", ".bat", ".cmd"];
        let raw = std::env::var("PATHEXT").unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".to_string());
        let parsed: Vec<String> = raw
            .split(';')
            .map(|e| e.trim().to_ascii_lowercase())
            .filter(|e| allowed.contains(&e.as_str()))
            .collect();
        if parsed.is_empty() {
            vec![".exe".to_string(), ".cmd".to_string(), ".bat".to_string()]
        } else {
            parsed
        }
    };

    for dir in std::env::split_paths(&path_var) {
        if dir.as_os_str().is_empty() {
            continue;
        }
        #[cfg(target_os = "windows")]
        {
            if std::path::Path::new(binary).extension().is_some() {
                let p = dir.join(binary);
                if p.is_file() {
                    return Some(p.to_string_lossy().to_string());
                }
            } else {
                for ext in &exts {
                    let p = dir.join(format!("{binary}{ext}"));
                    if p.is_file() {
                        return Some(p.to_string_lossy().to_string());
                    }
                }
                let p = dir.join(binary);
                if p.is_file() {
                    return Some(p.to_string_lossy().to_string());
                }
            }
        }
        #[cfg(not(target_os = "windows"))]
        {
            let p = dir.join(binary);
            if p.is_file() {
                return Some(p.to_string_lossy().to_string());
            }
        }
    }
    None
}

#[tauri::command]
#[specta::specta]
fn detect_available_clis() -> Vec<DetectedCli> {
    let presets = [
        (
            "opencode",
            "OpenCode",
            "opencode",
            r#"opencode run --standalone --auto --archived -f "{{prompt_file}}" "Follow the instructions in the attached prompt file.""#,
        ),
        (
            "opencode-deepseek-free",
            "OpenCode (DeepSeek v4.1 Free)",
            "opencode",
            r#"opencode run --standalone --auto --archived -m opencode/deepseek-v4.1-flash-free -f "{{prompt_file}}" "Follow the instructions in the attached prompt file.""#,
        ),
        (
            "agy-headless",
            "Antigravity CLI",
            "agy",
            r#"agy --mode=auto -p="Read {{prompt_file}} and execute it""#,
        ),
        (
            "agy-terminal",
            "Antigravity (Terminal)",
            "agy",
            r#"wt.exe -d "{{project_dir}}" cmd /k agy --mode=auto -i="Read {{prompt_file}} and execute it""#,
        ),
        (
            "claude",
            "Claude Code",
            "claude",
            r#"claude -p "Read {{prompt_file}} and execute it""#,
        ),
        (
            "codex",
            "Codex CLI",
            "codex",
            r#"codex exec "Read {{prompt_file}} and execute it""#,
        ),
        (
            "gemini",
            "Gemini CLI",
            "gemini",
            r#"gemini -p "Read {{prompt_file}} and execute it""#,
        ),
        (
            "aider",
            "Aider",
            "aider",
            r#"wt.exe -d "{{project_dir}}" cmd /k aider --message-file "{{prompt_file}}""#,
        ),
    ];

    let mut cache: std::collections::HashMap<&str, Option<String>> =
        std::collections::HashMap::new();
    presets
        .into_iter()
        .map(|(id, label, binary, template)| {
            let path = cache
                .entry(binary)
                .or_insert_with(|| find_binary_on_path(binary))
                .clone();
            DetectedCli {
                id: id.to_string(),
                label: label.to_string(),
                binary: binary.to_string(),
                installed: path.is_some(),
                path,
                template: template.to_string(),
            }
        })
        .collect()
}

#[tauri::command]
#[specta::specta]
fn export_crystallize_prompt(
    parent_id: Option<String>,
    node_ids: Option<Vec<String>>,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let dir = current_project_dir(&state)?;
    let graph = load_graph(&dir).map_err(|e| e.to_string())?;
    let target_ids: std::collections::HashSet<String> = node_ids
        .unwrap_or_default()
        .into_iter()
        .filter(|id| !id.trim().is_empty())
        .collect();
    let has_explicit_targets = !target_ids.is_empty();

    let moodboard: Vec<_> = graph
        .nodes
        .iter()
        .filter(|n| {
            matches!(n.kind, NodeKind::Sticky | NodeKind::Image)
                && if has_explicit_targets {
                    target_ids.contains(&n.id)
                } else {
                    parent_id.is_none() || n.parent_id == parent_id
                }
        })
        .collect();

    let mut out = String::from(
        "Synthesize the following bloxd moodboard items into Ghost-Node architecture proposals.\n\
If you have the `bloxd` MCP server connected, use `propose_node` / `propose_edge` (keeping `proposed: true` and leaving original moodboard nodes untouched).\n\
Otherwise, add proposed nodes (`proposed: true`, `status: planned`, `proposal_note`, `linked_files`, `spec_file`) and edges (`id`, `source`, `target`, `label`, `kind: data_flow | dependency | sequence | triggers`, `proposed: true`) directly to `.bloxd/graph.yaml` (use `source`/`target`, NOT `from`/`to`; never overwrite or delete existing nodes or moodboard items).\n\n",
    );
    if moodboard.is_empty() {
        out.push_str("- (No sticky/image moodboard nodes in the selected scope; scan `.bloxd/graph.yaml` for any moodboard items.)\n");
    } else {
        for n in moodboard {
            out.push_str(&format!(
                "- **{}** (`{}` / `{:?}`, parent: `{}`)",
                n.title,
                n.id,
                n.kind,
                n.parent_id.as_deref().unwrap_or("root")
            ));
            if !n.summary.trim().is_empty() {
                out.push_str(&format!(": {}", n.summary.trim()));
            }
            if let Some(asset) = &n.asset_path {
                out.push_str(&format!(" — image file: `.bloxd/{asset}`"));
            }
            out.push('\n');
        }
    }
    Ok(out)
}

fn parse_open_arg() -> Option<String> {
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        if arg == "--open" {
            return args.next();
        }
        if let Some(rest) = arg.strip_prefix("--open=") {
            return Some(rest.to_string());
        }
    }
    None
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = Builder::<tauri::Wry>::new().commands(collect_commands![
        get_initial_project,
        open_project,
        save_graph,
        save_layout,
        read_node_spec,
        write_node_spec,
        export_node_context,
        export_multi_node_context,
        check_git_drift,
        check_implementation,
        mark_nodes_synced,
        export_drift_sync_prompt,
        get_agent_state,
        clear_agent_activity,
        get_task_queue,
        enqueue_task,
        cancel_task,
        clear_completed_tasks,
        dispatch_cli_task,
        cancel_cli_task,
        detect_available_clis,
        save_moodboard_asset_cmd,
        read_moodboard_asset_cmd,
        export_crystallize_prompt,
    ]);

    #[cfg(debug_assertions)]
    builder
        .export(Typescript::default(), "../src/bindings.generated.ts")
        .expect("Failed to export typescript bindings");

    let app_state = AppState::default();
    if let Some(open_path) = parse_open_arg() {
        if let Ok(mut guard) = app_state.initial_project.lock() {
            *guard = Some(open_path);
        }
    }

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(app_state)
        .invoke_handler(builder.invoke_handler())
        .setup(move |app| {
            builder.mount_events(app);
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
