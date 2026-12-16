use crate::context::{compile_multi_node_context, compile_node_context};
use crate::model::Graph;
use crate::presence::{log_activity, set_active_focus};
use crate::storage::{atomic_write, bloxd_dir, BloxdError};
use serde::{Deserialize, Serialize};
use specta::Type;
use std::fs;
use std::path::Path;

const QUEUE_FILE: &str = "queue.yaml";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum TaskStatus {
    Pending,
    Claimed,
    Done,
}

impl Default for TaskStatus {
    fn default() -> Self {
        Self::Pending
    }
}

/// Task dispatched from the desktop canvas to MCP agents or CLI runners in `.bloxd/queue.yaml`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct QueuedTask {
    pub id: String,
    #[serde(default)]
    pub node_ids: Vec<String>,
    #[serde(default)]
    pub prompt: String,
    #[serde(default)]
    pub status: TaskStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub claimed_by: Option<String>,
    pub created_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub claimed_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub completed_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result_summary: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct TaskQueue {
    pub version: u32,
    #[serde(default)]
    pub tasks: Vec<QueuedTask>,
}

impl Default for TaskQueue {
    fn default() -> Self {
        Self {
            version: 1,
            tasks: Vec::new(),
        }
    }
}

fn now_rfc3339() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

fn generate_task_id(existing: &[QueuedTask]) -> String {
    let millis = chrono::Utc::now().timestamp_millis();
    let base = format!("task-{millis}");
    if existing.iter().all(|t| t.id != base) {
        return base;
    }
    let mut idx = 2;
    while existing.iter().any(|t| t.id == format!("{base}-{idx}")) {
        idx += 1;
    }
    format!("{base}-{idx}")
}

/// Loads `.bloxd/queue.yaml`, returning an empty queue if absent.
pub fn load_queue(project_dir: &Path) -> Result<TaskQueue, BloxdError> {
    let path = bloxd_dir(project_dir).join(QUEUE_FILE);
    match fs::read_to_string(path) {
        Ok(raw) => Ok(serde_yaml::from_str(&raw)?),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(TaskQueue::default()),
        Err(e) => Err(BloxdError::Io(e)),
    }
}

/// Atomically writes `.bloxd/queue.yaml`.
pub fn save_queue(project_dir: &Path, queue: &TaskQueue) -> Result<(), BloxdError> {
    let yaml = serde_yaml::to_string(queue)?;
    atomic_write(&bloxd_dir(project_dir).join(QUEUE_FILE), yaml.as_bytes())
}

/// Appends a new `Pending` task to `.bloxd/queue.yaml`.
pub fn enqueue_task(
    project_dir: &Path,
    node_ids: Vec<String>,
    prompt: &str,
) -> Result<QueuedTask, BloxdError> {
    let mut queue = load_queue(project_dir)?;
    let task = QueuedTask {
        id: generate_task_id(&queue.tasks),
        node_ids,
        prompt: prompt.trim().to_string(),
        status: TaskStatus::Pending,
        claimed_by: None,
        created_at: now_rfc3339(),
        claimed_at: None,
        completed_at: None,
        result_summary: None,
    };
    queue.tasks.push(task.clone());
    save_queue(project_dir, &queue)?;
    Ok(task)
}

/// Cancels/removes a task from `.bloxd/queue.yaml`.
pub fn cancel_task(project_dir: &Path, task_id: &str) -> Result<TaskQueue, BloxdError> {
    let mut queue = load_queue(project_dir)?;
    let before = queue.tasks.len();
    queue.tasks.retain(|t| t.id != task_id);
    if queue.tasks.len() == before {
        return Err(BloxdError::NotFound(format!("task '{task_id}' not found")));
    }
    save_queue(project_dir, &queue)?;
    Ok(queue)
}

/// Clears completed (`Done`) tasks from `.bloxd/queue.yaml`.
pub fn clear_completed_tasks(project_dir: &Path) -> Result<TaskQueue, BloxdError> {
    let mut queue = load_queue(project_dir)?;
    queue.tasks.retain(|t| t.status != TaskStatus::Done);
    save_queue(project_dir, &queue)?;
    Ok(queue)
}

/// Compiles scoped node/slice context combined with user instructions for a task or CLI runner.
pub fn compile_task_prompt(
    project_dir: &Path,
    graph: &Graph,
    node_ids: &[String],
    extra_prompt: &str,
) -> Result<String, BloxdError> {
    let valid_ids: Vec<String> = node_ids
        .iter()
        .filter(|id| graph.nodes.iter().any(|n| &n.id == *id))
        .cloned()
        .collect();

    let mut out = String::new();
    if valid_ids.len() == 1 {
        out.push_str(&compile_node_context(project_dir, graph, &valid_ids[0])?);
    } else if valid_ids.len() > 1 {
        out.push_str(&compile_multi_node_context(project_dir, graph, &valid_ids)?);
    }

    let trimmed = extra_prompt.trim();
    if !trimmed.is_empty() {
        if !out.is_empty() {
            out.push_str("\n\n");
        }
        out.push_str("## Task Instructions\n\n");
        out.push_str(trimmed);
        out.push('\n');
    }

    Ok(out)
}

/// Returns the oldest `Pending` task along with its compiled scoped prompt.
pub fn get_next_pending_task(
    project_dir: &Path,
    graph: &Graph,
) -> Result<Option<(QueuedTask, String)>, BloxdError> {
    let queue = load_queue(project_dir)?;
    let Some(task) = queue.tasks.into_iter().find(|t| t.status == TaskStatus::Pending) else {
        return Ok(None);
    };
    let compiled = compile_task_prompt(project_dir, graph, &task.node_ids, &task.prompt)?;
    Ok(Some((task, compiled)))
}

/// Claims a task (`status = Claimed`) and sets active agent focus on its first node.
pub fn claim_task(
    project_dir: &Path,
    task_id: &str,
    agent_name: &str,
) -> Result<QueuedTask, BloxdError> {
    let mut queue = load_queue(project_dir)?;
    let task = queue
        .tasks
        .iter_mut()
        .find(|t| t.id == task_id)
        .ok_or_else(|| BloxdError::NotFound(format!("task '{task_id}' not found")))?;
    task.status = TaskStatus::Claimed;
    task.claimed_by = Some(agent_name.to_string());
    task.claimed_at = Some(now_rfc3339());
    let updated = task.clone();
    save_queue(project_dir, &queue)?;

    let first_node = updated.node_ids.first().cloned();
    let focus_msg = if updated.prompt.is_empty() {
        Some(format!("Claimed {}", updated.id))
    } else {
        Some(updated.prompt.chars().take(80).collect())
    };
    let _ = set_active_focus(project_dir, agent_name, first_node, focus_msg);
    Ok(updated)
}

/// Completes a task (`status = Done`), appends activity history, and clears active focus.
pub fn complete_task(
    project_dir: &Path,
    task_id: &str,
    summary: Option<String>,
) -> Result<QueuedTask, BloxdError> {
    let mut queue = load_queue(project_dir)?;
    let task = queue
        .tasks
        .iter_mut()
        .find(|t| t.id == task_id)
        .ok_or_else(|| BloxdError::NotFound(format!("task '{task_id}' not found")))?;
    task.status = TaskStatus::Done;
    task.completed_at = Some(now_rfc3339());
    task.result_summary = summary.clone().filter(|s| !s.trim().is_empty());
    let updated = task.clone();
    save_queue(project_dir, &queue)?;

    let agent = updated.claimed_by.as_deref().unwrap_or("agent");
    let msg = summary
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| format!("Completed task {}", updated.id));
    let _ = log_activity(project_dir, agent, updated.node_ids.first().cloned(), &msg);
    let _ = set_active_focus(project_dir, agent, None, None);
    Ok(updated)
}
