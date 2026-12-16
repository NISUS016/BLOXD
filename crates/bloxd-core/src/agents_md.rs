/// Returns the default `.bloxd/AGENTS.md` instructions for coding agents.
pub fn generate_agents_md() -> &'static str {
    r#"# bloxd Project Map Instructions

This repository uses `.bloxd/` to maintain its architecture and task plan.
- Read `.bloxd/graph.yaml` for the high-level system structure, nested layers, and node statuses.
- Read `.bloxd/specs/<node-id>.md` before implementing or modifying a component.
- Update a node's `status` (`planned` | `in_progress` | `blocked` | `done`) and `linked_files` in `.bloxd/graph.yaml` at milestones or after completing a task.
- Use `propose_node` / `propose_edge` when suggesting new components or refactors for user approval (keeps `proposed: true` until accepted).
- Use `set_active_focus` / `log_activity` (backed by gitignored `.bloxd/.agent-state.json`) to show live presence in the desktop canvas, and check `.bloxd/queue.yaml` via `get_next_task` -> `claim_task` -> `complete_task` when pulling queued work.
- Moodboard brainstorming items (`kind: sticky` or `kind: image` with `asset_path` under `.bloxd/assets/`) can be synthesized into Ghost-Node proposals via `crystallize_moodboard`.
- NEVER modify `.bloxd/layout.json`.
"#
}
