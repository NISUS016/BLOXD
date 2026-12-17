/// Returns the default `.bloxd/AGENTS.md` instructions for coding agents.
pub fn generate_agents_md() -> &'static str {
    r#"# bloxd Project Map Instructions

This repository uses `.bloxd/` to maintain its architecture and task plan.
- Read `.bloxd/graph.yaml` for the high-level system structure, nested layers, and node statuses.
- Read `.bloxd/specs/<node-id>.md` before implementing or modifying a component.
- Update a node's `status` (`planned` | `in_progress` | `blocked` | `done`) and `linked_files` in `.bloxd/graph.yaml` at milestones or after completing a task.
- Use `propose_node` / `propose_edge` when suggesting new components or refactors for user approval (kept separated in the `Proposals` tab as `proposed: true`, then `staged: true` once accepted until `status` is `done`).
- Use `set_active_focus` / `log_activity` (backed by gitignored `.bloxd/.agent-state.json`) to show live presence in the desktop canvas, and check `.bloxd/queue.yaml` via `get_next_task` -> `claim_task` -> `complete_task` when pulling queued work.
- Moodboard brainstorming items (`kind: sticky` or `kind: image` with `asset_path` under `.bloxd/assets/`) can be synthesized into Ghost-Node proposals via `crystallize_moodboard`.
- Canonical `.bloxd/graph.yaml` fields when editing YAML directly (without MCP):
  - Nodes: `id`, `title`, `kind` (`system` | `service` | `module` | `flow_step` | `task` | `note`), `parent_id`, `status` (`planned` | `in_progress` | `blocked` | `done`), `summary`, `linked_files`, `spec_file`, `proposed`, `proposal_note`.
  - Edges: `id` (`e-<source>-<target>`), `source`, `target`, `label`, `kind` (`data_flow` | `dependency` | `sequence` | `triggers`), `proposed`, `proposal_note` (do NOT use `from`/`to` or `uses`).
- NEVER modify `.bloxd/layout.json`.
"#
}
