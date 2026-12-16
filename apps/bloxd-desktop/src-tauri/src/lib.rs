use bloxd_core::context::{compile_multi_node_context, compile_node_context};
use bloxd_core::drift::{
    check_git_drift as core_check_git_drift, export_drift_sync_prompt as core_export_drift_sync,
    mark_nodes_synced as core_mark_nodes_synced,
};
use bloxd_core::{
    auto_place_missing_nodes, cancel_task as core_cancel_task,
    clear_agent_activity as core_clear_agent_activity,
    clear_completed_tasks as core_clear_completed_tasks, compile_task_prompt,
    compute_project_checklists, enqueue_task as core_enqueue_task, init_or_open_project,
    load_agent_state, load_graph, load_graph_with_retry, load_layout, load_queue,
    read_moodboard_asset_data_url, read_node_spec as core_read_node_spec,
    save_graph as core_save_graph, save_layout as core_save_layout, save_moodboard_asset,
    write_node_spec as core_write_node_spec, AgentState, DriftReport, Graph, Layout, NodeKind,
    ProjectSnapshot, ProjectWatcher, QueuedTask, TaskQueue, WatchKind,
};
use specta_typescript::Typescript;
use std::fs;
use std::path::PathBuf;
use std::process::Command;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, State};
use tauri_specta::{collect_commands, Builder};

pub struct AppState {
    pub project_dir: Mutex<Option<PathBuf>>,
    pub initial_project: Mutex<Option<String>>,
    pub watcher: Mutex<Option<ProjectWatcher>>,
    pub last_internal_write: Arc<Mutex<Option<Instant>>>,
}

impl Default for AppState {
    fn default() -> Self {
        Self {
            project_dir: Mutex::new(None),
            initial_project: Mutex::new(None),
            watcher: Mutex::new(None),
            last_internal_write: Arc::new(Mutex::new(None)),
        }
    }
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
    state: State<'_, AppState>,
) -> Result<String, String> {
    let dir = current_project_dir(&state)?;
    let graph = load_graph(&dir).map_err(|e| e.to_string())?;
    let mut compiled =
        compile_task_prompt(&dir, &graph, &node_ids, &extra_prompt).map_err(|e| e.to_string())?;
    compiled.push_str(
        "\n## Execution Mode\n\
         - If the `bloxd` MCP server is available in this CLI, use `propose_node` / `propose_edge` / `set_active_focus` / `log_activity` (and `claim_task` / `complete_task` if a Queued Task ID is specified).\n\
         - Otherwise, read `.bloxd/AGENTS.md` and update `.bloxd/graph.yaml` (using `proposed: true` on new proposals, never modifying `.bloxd/layout.json`) and `.bloxd/specs/*.md` directly, opening any `.bloxd/assets/*` image paths as needed.\n",
    );

    // Write prompt to OS temp dir so we avoid Windows CLI length limits and keep .bloxd/ & Git clean
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let prompt_path = std::env::temp_dir().join(format!("bloxd-task-{millis}.md"));
    fs::write(&prompt_path, compiled.as_bytes()).map_err(|e| e.to_string())?;

    let project_str = dir.to_string_lossy().into_owned();
    let prompt_str = prompt_path.to_string_lossy().into_owned();
    let expanded = command_template
        .replace("{{project_dir}}", &project_str)
        .replace("{{prompt_file}}", &prompt_str);

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let mut cmd = Command::new("cmd");
        cmd.raw_arg(format!("/C {expanded}")).current_dir(&dir);
        if !expanded.trim_start().to_ascii_lowercase().starts_with("cmd ") {
            cmd.creation_flags(0x0800_0000);
        }
        cmd.spawn()
            .map_err(|e| format!("failed to launch CLI task: {e}"))?;
    }

    #[cfg(not(target_os = "windows"))]
    {
        Command::new("sh")
            .args(["-c", &expanded])
            .current_dir(&dir)
            .spawn()
            .map_err(|e| format!("failed to launch CLI task: {e}"))?;
    }

    Ok(prompt_str)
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

#[tauri::command]
#[specta::specta]
fn export_crystallize_prompt(
    parent_id: Option<String>,
    state: State<'_, AppState>,
) -> Result<String, String> {
    let dir = current_project_dir(&state)?;
    let graph = load_graph(&dir).map_err(|e| e.to_string())?;
    let moodboard: Vec<_> = graph
        .nodes
        .iter()
        .filter(|n| {
            matches!(n.kind, NodeKind::Sticky | NodeKind::Image)
                && (parent_id.is_none() || n.parent_id == parent_id)
        })
        .collect();

    let mut out = String::from(
        "Synthesize the following bloxd moodboard items into Ghost-Node architecture proposals (`propose_node` / `propose_edge`, keeping `proposed: true` and leaving original moodboard nodes untouched):\n\n",
    );
    if moodboard.is_empty() {
        out.push_str("- (No sticky/image moodboard nodes in the selected scope; scan `.bloxd/graph.yaml` for any moodboard items.)\n");
    } else {
        for n in moodboard {
            out.push_str(&format!("- **{}** (`{}` / `{:?}`)", n.title, n.id, n.kind));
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
        mark_nodes_synced,
        export_drift_sync_prompt,
        get_agent_state,
        clear_agent_activity,
        get_task_queue,
        enqueue_task,
        cancel_task,
        clear_completed_tasks,
        dispatch_cli_task,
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
