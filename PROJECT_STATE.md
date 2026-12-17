# bloxd — Master Project State

> Single source of truth for all planning chats and coding agents. Keep this file concise (~80–100 lines) and update it before committing major changes.

## 1. Vision & Core Goals

- **bloxd** (`D:\CODING PROJECTS\bloxd`) is a local, low-RAM graphical software planning and architecture canvas built to work natively with any AI coding agent (Claude Code, OpenCode, Antigravity, Cursor, or terminal agents).
- **Source of truth:** Repo-local `.bloxd/` files (`graph.yaml` + `specs/*.md` for agent-editable semantics; `layout.json` visual-only, never edited by agents; auto-generated `AGENTS.md`).
- **Sync model:** Periodic/milestone two-way sync via `.bloxd/` files and `bloxd mcp`, with live debounced GUI refresh.

## 2. Locked Stack & Non-Negotiable Constraints

- **Target OS:** Windows-first (macOS/Linux packaging deferred unless released publicly).
- **Workspace:**
  - `crates/bloxd-core` — Pure Rust `.bloxd/` schema, atomic storage (`NamedTempFile::persist`), 250 ms debounced `notify` watcher (3×50 ms Windows lock retry), Git drift engine, and scoped context compiler.
  - `crates/bloxd-cli` — Dual binary crate: `bloxd` (`init`, `open`, `prompt map`, `prompt crystallize`, `mcp` JSON-RPC 2.0 stdio server) + `bloxd-mcp` shadow-copy shim (`mcp_shim.rs`) registered in `~/.gemini/config/mcp_config.json` to prevent Windows file locks during rebuilds (`scripts/setup-mcp-dev.ps1` + Git `post-commit` hook).
  - `apps/bloxd-desktop` — Tauri v2 + `tauri-specta` typed IPC + React, TypeScript, `@xyflow/react`, `elkjs` (primary hierarchical & orthogonal layout engine), `d3-force`, Tailwind CSS, Zustand.
- **Disk & build hygiene:** `[profile.dev.package."*"] debug = 0` in root `Cargo.toml`; `apps/bloxd-desktop/pnpm-workspace.yaml` sets `allowBuilds: { esbuild: true }` for pnpm v11.
- **Intentionally deferred:** Visual/aesthetic theme overhaul ("AI vibecoded" look) is parked until core features are mature.

## 3. Shipped Capabilities

- **v0.1 – v0.1.1 (Core Canvas & Storage):** Zoomable nested layers (default) + Unified view with post-order container sizing, LR/TB auto-layout, live milestone overlay (`planned` / `in_progress` / `blocked` / `done`), node inspector + Markdown spec editor, `Ctrl+K` command palette, `Backspace` ascend, `Ctrl+Shift+C` Scoped Context Export, and `↙ N` / `↗ N` cross-layer jump pills.
- **v0.2 + UX Polish (`6c56a57`, `131e76e`, `fca7a21`):**
  - Global `bloxd` CLI + stdio MCP server (`get_graph`, `get_node`, `upsert_node`, `delete_node`, `upsert_edge`, `update_status`, `map_repo` prompt).
  - Obsidian-style HTML5 Canvas Graph view (`d3-force`, 1-hop hover highlight, Status/Kind color toggle, Hierarchy toggle, Timelapse replay, Gravity slider).
  - Bounded `BloxdNode` cards with `NodeResizer`, double-click inspector, 4-way handles, rolled-up cross-layer edges in Nested view, draggable wire-snapped labels, and 20 px Snap-to-Grid.
- **v0.3 + Layout & Routing Upgrade (`a0f736b` on `main`):**
  - `Mouse4`/`Mouse5` + `Alt+Left`/`Alt+Right` layer history navigation and 50-step `Ctrl+Z` / `Ctrl+Shift+Z` Undo/Redo stack.
  - Live Markdown checklists (`- [ ]` / `- [x]`) and constraints (ADRs) per node.
  - Multi-node / feature-slice deduplicated Context Export (`Ctrl+Shift+C`).
  - Zero-token Git Drift Detection (`Δ N` badges, `get_drifted_nodes` / `mark_synced` MCP tools, "Copy Sync Prompt").
  - Wire routing settings (`90° Rounded` default, `45° Circuit`, `Smooth Bézier`) in bottom-left React Flow Controls; uniform-height toolbar (`h-7`).

- **v0.4 (AI ↔ App Interaction — Phases 1–4 shipped on `main` at `3cbf861`):**
  - **Phase 1 — Ghost-Node Proposals & Cleanup (`db9c93d`):** Removed `@dagrejs/dagre`; `proposed` + `proposal_note` on `Node`/`Edge`, `propose_node` & `propose_edge` MCP tools, translucent dashed Ghost-Node/Edge UI with inline ✓/✕ actions and floating `Accept All | Reject All` bar.
  - **Phase 2 — Live Agent Presence & Activity Feed (`3cbf861`):** Ephemeral `.bloxd/.agent-state.json` (gitignored via `.bloxd/.gitignore`), typed `WatchKind` watcher channels (`bloxd://agent-state-updated`), `set_active_focus` & `log_activity` MCP tools, 5-min auto-fading pulsing node badge, and collapsible `ActivityFeed`.
  - **Phase 3 — Direct Task Dispatch & Agent Queue (`3cbf861`):** `.bloxd/queue.yaml`, `get_next_task`/`claim_task`/`complete_task` MCP tools (`15` tools total), `bloxd://queue-updated` watcher event, `QueueDrawer` + temp-file Windows CLI runner, and `Queue Task` / `Run in CLI` controls.
  - **Phase 4 — Moodboard Nodes & Crystallize (`3cbf861`):** `sticky` / `image` nodes, path-safe `.bloxd/assets/` read/write (base64 `data:` URIs), `MoodboardNode` (`+ Sticky`, 5 swatches, `Ctrl+V`/drop images), and `crystallize_moodboard` MCP prompt / `bloxd prompt crystallize` / Toolbar `Crystallize` popover.
- **v0.4 UX Polish, Radial Menu, Background Multi-CLI Runner & MCP Shadow Shim (`0439e10`, `e5dede2`, + morning fixes):**
  - **Compact Toolbar & Save Indicator:** Hover title shows full project path + 1-click Copy; multi-state colored floppy SVG save indicator (`saved` / `unsaved` / `saving` / `error` / `synced`) with hover dialog + `Ctrl+S` immediate flush; unclipped `Open` button.
  - **Expanded Mouse, Placement & Cursors:** Context-aware right-click `RadialMenu` (`Pane`, `Node`, `Selection`, `Edge`), cursor-attached click-to-place ghost + inline card editing (`+ Node` / `+ Sticky` from Toolbar & Radial Menu), and action-locked cursors across canvas, handles, resizers, edges, and Graph view.
  - **Streaming Headless CLI Dispatch & Cross-CLI Compatibility:** `detect_available_clis` scans `PATH` (`OpenCode`, `Antigravity CLI`/`Terminal`, `Claude Code`, `Codex`, `Gemini`, `Aider`), streams live `bloxd://cli-job-updated` progress (`CREATE_NO_WINDOW` piped runner, floating `AI Working` pill + timer + Stop button + node pulse badge), fixes `agy --mode=auto -p="..."`, targets selected moodboard items (`N selected`), and supports both MCP and non-MCP `.bloxd/graph.yaml` writes.

## 4. Recent Fixes & Current Repo Delta

- **Latest HEAD base:** `e5dede2`, adding live-verified navigation, zoom/spacing, streaming runner, and multi-CLI Crystallize fixes (`pnpm build` — 86 modules, `cargo test --workspace` — 13 tests, `cargo build -p bloxd-desktop` passing).
- **Canvas Navigation, Layering & Zoom:** Fixed middle-mouse panning across cards/containers and stopped false Inspector opens (`onAuxClickCapture`); prevented container selection from hiding edges (`elevateNodesOnSelect={false}` + explicit z-index layers); tightened ELK spacing/label reservation (`layout.ts`); widened zoom range (`minZoom={0.04}` / `maxZoom={6}` on Canvas, `0.05..6` on Graph view).
- **Canvas State & Watcher Fixes (`0439e10`):** Split node-builder deps from `layout.viewports` + preserved selection across zoom/pan; wired React Flow `onDelete` to Zustand `deleteNodes`/`deleteEdge`; widened `lib.rs` write cooldown (`1200 ms`) + `pendingGraphSave` guard; added `crates/bloxd-cli/src/mcp_shim.rs` (`bloxd-mcp.exe`) + `scripts/setup-mcp-dev.ps1` + Git `post-commit` auto-build hook.

## 5. Active Planning Thread (Next Session Hit-List)

Remaining items to verify or schedule next (before visual/UI overhaul):
1. **Ghost-Node layout watch during Crystallize:** Keep an eye on `auto_place_missing_nodes` / parent-child layout across multi-node Ghost proposals if more edge cases show up in complex graphs.
2. **Zoom-out ceiling feedback:** Confirm whether `minZoom={0.04}` (`0.05` in Graph view) feels deep enough for large graphs.
3. **Visual & Design-System Overhaul (Parked):** Dedicated typography, surface hierarchy, and theme pass once core functionality is complete.

## 6. Long-Term Vision Parking Lot

- **Near-Realtime Code-to-Graph Sync (v0.5):** Lightweight Tree-sitter or commit-hook automation to keep modules and edges synced as code changes.
- **Visual & Design-System Overhaul (v0.5+):** Dedicated typography, surface hierarchy, and theme pass once core features are proven.
- **Public / Open-Source Release (Future):** Cross-platform builds + naming check (`bloxd.io` exists as a browser game).

## 7. Maintenance Rule for Coding Agents

Before committing and pushing any feature or bug fix, update Sections 3–4 of `PROJECT_STATE.md` (and `.bloxd/graph.yaml` / `specs/` if architecture changed) while keeping this file concise (~80–100 lines).
