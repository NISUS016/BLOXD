pub mod agents_md;
pub mod context;
pub mod drift;
pub mod impl_check;
pub mod model;
pub mod presence;
pub mod queue;
pub mod storage;
pub mod watcher;

pub use impl_check::check_implementation;
pub use model::{
    ChecklistProgress, DriftReport, Edge, EdgeKind, EdgeRoute, Graph, ImplCheckReport,
    LabelOffset, Layout, Node, NodeImplStatus, NodeKind, NodeLayout, Point2D, ProjectSnapshot,
    Status, Viewport,
};
pub use presence::{
    clear_agent_activity, ensure_bloxd_gitignore, load_agent_state, log_activity,
    save_agent_state, set_active_focus, ActivityEntry, AgentState,
};
pub use queue::{
    cancel_task, claim_task, clear_completed_tasks, compile_task_prompt, complete_task,
    enqueue_task, get_next_pending_task, load_queue, save_queue, QueuedTask, TaskQueue,
    TaskStatus,
};
pub use storage::{
    accept_all_proposals, accept_edge_proposal, accept_node_proposal, auto_place_missing_nodes,
    compute_project_checklists, init_or_open_project, load_graph, load_layout,
    parse_checklist_progress, promote_coded_nodes, read_moodboard_asset_data_url, read_node_spec,
    reject_all_proposals, reject_edge_proposal, reject_node_proposal, save_graph, save_layout,
    save_moodboard_asset, write_node_spec, BloxdError,
};
pub use watcher::{load_graph_with_retry, ProjectWatcher, WatchKind};
