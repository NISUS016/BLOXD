/// Universal repository-mapping prompt for AI coding agents.
pub const MAP_REPO_PROMPT: &str = r#"Map this repository into `.bloxd/` using bloxd's nested architecture format:

1. Scan the repository structure (crates, apps, services, packages, and key modules).
2. Create root nodes (`parent_id: null`, `kind: system` or `service`) for top-level subsystems.
3. Create child module/task nodes (`parent_id: <root-id>`, `kind: module` or `task`) for important components inside each subsystem.
4. Add directed 1-hop `edges` (`data_flow`, `dependency`, `sequence`, `triggers`) between modules—including cross-layer edges where subsystems interact.
5. Set accurate `status` (`planned` | `in_progress` | `blocked` | `done`), `linked_files`, and concise `specs/<node-id>.md` files.
6. If using the `bloxd` MCP server, call `upsert_node` and `upsert_edge`. If editing files directly, follow `.bloxd/AGENTS.md` and NEVER modify `.bloxd/layout.json`."#;

/// Prompt guiding AI coding agents to synthesize moodboard sticky notes & images into Ghost-Node proposals.
pub const CRYSTALLIZE_MOODBOARD_PROMPT: &str = r#"Synthesize the brainstorming moodboard items in `.bloxd/` into structured Ghost-Node architecture proposals:

1. Call `get_graph` and locate all nodes with `kind: "sticky"` or `kind: "image"` (focus on the active layer if one is specified).
2. Read the text/summaries of `sticky` nodes and inspect any `image` nodes by opening their `.bloxd/<asset_path>` files (multimodal image paths are relative to `.bloxd/`).
3. Do NOT delete or modify the original `sticky` or `image` moodboard items.
4. Translate the brainstormed ideas, flows, and UI/system references into clean architectural nodes and relationships using `propose_node` (`kind`: `system` | `service` | `module` | `flow_step` | `task`, plus concise `summary`, `constraints`, `spec_markdown`, and `proposal_note`) and `propose_edge`.
5. Use `set_active_focus` and `log_activity` while working so the user sees live progress on the canvas, leaving every proposed node/edge with `proposed: true` for user approval."#;
