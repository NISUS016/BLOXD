use crate::storage::{atomic_write, bloxd_dir, BloxdError};
use serde::{Deserialize, Serialize};
use specta::Type;
use std::fs;
use std::path::Path;

const AGENT_STATE_FILE: &str = ".agent-state.json";
const MAX_ACTIVITY_ENTRIES: usize = 30;

/// Single logged agent action stored inside `.bloxd/.agent-state.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct ActivityEntry {
    pub timestamp: String,
    pub agent: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub node_id: Option<String>,
    pub summary: String,
}

/// Ephemeral agent focus & recent activity state (gitignored under `.bloxd/.agent-state.json`).
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize, Type)]
pub struct AgentState {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_agent: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_node_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_message: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub recent_activity: Vec<ActivityEntry>,
}

fn now_rfc3339() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
}

/// Ensures `.bloxd/.gitignore` exists and ignores `.agent-state.json` so heartbeats never dirty Git.
pub fn ensure_bloxd_gitignore(project_dir: &Path) -> Result<(), BloxdError> {
    let gitignore_path = bloxd_dir(project_dir).join(".gitignore");
    let existing = match fs::read_to_string(&gitignore_path) {
        Ok(s) => s,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(e) => return Err(BloxdError::Io(e)),
    };
    if existing.lines().any(|l| l.trim() == AGENT_STATE_FILE) {
        return Ok(());
    }
    let mut updated = existing;
    if !updated.is_empty() && !updated.ends_with('\n') {
        updated.push('\n');
    }
    updated.push_str(AGENT_STATE_FILE);
    updated.push('\n');
    atomic_write(&gitignore_path, updated.as_bytes())
}

/// Loads `.bloxd/.agent-state.json`, returning default empty state if absent.
pub fn load_agent_state(project_dir: &Path) -> Result<AgentState, BloxdError> {
    let path = bloxd_dir(project_dir).join(AGENT_STATE_FILE);
    match fs::read_to_string(path) {
        Ok(raw) => Ok(serde_json::from_str(&raw)?),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(AgentState::default()),
        Err(e) => Err(BloxdError::Io(e)),
    }
}

/// Atomically persists `.bloxd/.agent-state.json`.
pub fn save_agent_state(project_dir: &Path, state: &AgentState) -> Result<(), BloxdError> {
    ensure_bloxd_gitignore(project_dir)?;
    let json = serde_json::to_string_pretty(state)?;
    atomic_write(&bloxd_dir(project_dir).join(AGENT_STATE_FILE), json.as_bytes())
}

/// Sets or clears active agent focus on a node. Passing `node_id = None` clears active focus.
pub fn set_active_focus(
    project_dir: &Path,
    agent_name: &str,
    node_id: Option<String>,
    message: Option<String>,
) -> Result<AgentState, BloxdError> {
    let mut state = load_agent_state(project_dir)?;
    let clean_node = node_id.filter(|s| !s.trim().is_empty());
    if let Some(nid) = clean_node {
        state.active_agent = Some(agent_name.to_string());
        state.active_node_id = Some(nid);
        state.active_message = message.filter(|m| !m.trim().is_empty());
        state.updated_at = Some(now_rfc3339());
    } else {
        state.active_agent = None;
        state.active_node_id = None;
        state.active_message = None;
        state.updated_at = Some(now_rfc3339());
    }
    save_agent_state(project_dir, &state)?;
    Ok(state)
}

/// Prepends an action entry to `.bloxd/.agent-state.json` (capped at 30 recent items).
pub fn log_activity(
    project_dir: &Path,
    agent_name: &str,
    node_id: Option<String>,
    summary: &str,
) -> Result<AgentState, BloxdError> {
    let mut state = load_agent_state(project_dir)?;
    state.recent_activity.insert(
        0,
        ActivityEntry {
            timestamp: now_rfc3339(),
            agent: agent_name.to_string(),
            node_id: node_id.filter(|s| !s.trim().is_empty()),
            summary: summary.trim().to_string(),
        },
    );
    state.recent_activity.truncate(MAX_ACTIVITY_ENTRIES);
    state.updated_at = Some(now_rfc3339());
    save_agent_state(project_dir, &state)?;
    Ok(state)
}

/// Clears recent activity history while preserving current state structure.
pub fn clear_agent_activity(project_dir: &Path) -> Result<AgentState, BloxdError> {
    let mut state = load_agent_state(project_dir)?;
    state.recent_activity.clear();
    save_agent_state(project_dir, &state)?;
    Ok(state)
}
