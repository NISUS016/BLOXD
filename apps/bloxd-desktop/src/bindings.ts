import { invoke } from "@tauri-apps/api/core";

export type NodeKind =
  | "system"
  | "service"
  | "module"
  | "flow_step"
  | "task"
  | "note"
  | "sticky"
  | "image";
export type Status = "planned" | "in_progress" | "blocked" | "done";
export type EdgeKind = "data_flow" | "dependency" | "sequence" | "triggers";
export type TaskStatus = "pending" | "claimed" | "done";

export interface BloxdNode {
  id: string;
  title: string;
  kind: NodeKind;
  parent_id: string | null;
  status: Status;
  summary: string;
  linked_files: string[];
  spec_file: string | null;
  constraints?: string[];
  synced_commit?: string | null;
  proposed?: boolean;
  staged?: boolean;
  proposal_note?: string | null;
  asset_path?: string | null;
  sticky_color?: string | null;
}

export interface BloxdEdge {
  id: string;
  source: string;
  target: string;
  label: string | null;
  kind: EdgeKind;
  proposed?: boolean;
  proposal_note?: string | null;
}

export interface Graph {
  version: number;
  project: string;
  updated_at: string;
  last_synced_commit?: string | null;
  nodes: BloxdNode[];
  edges: BloxdEdge[];
}

export interface NodeLayout {
  x: number;
  y: number;
  width: number;
  height: number;
  color?: string | null;
}

export interface Viewport {
  x: number;
  y: number;
  zoom: number;
}

export interface LabelOffset {
  x: number;
  y: number;
}

export interface Point2D {
  x: number;
  y: number;
}

export type HandleSide = "top" | "bottom" | "left" | "right";

export interface EdgeRoute {
  points: Point2D[];
  label_pos?: Point2D | null;
  source_side: HandleSide;
  target_side: HandleSide;
}

export interface Layout {
  version: number;
  nodes: Record<string, NodeLayout>;
  unified_nodes?: Record<string, NodeLayout>;
  viewports: Record<string, Viewport>;
  edge_labels?: Record<string, LabelOffset>;
  unified_edge_labels?: Record<string, LabelOffset>;
  edge_routes?: Record<string, EdgeRoute>;
  unified_edge_routes?: Record<string, EdgeRoute>;
}

export interface ChecklistProgress {
  done: number;
  total: number;
}

export interface DriftReport {
  head_commit: string | null;
  is_git_repo: boolean;
  drifted: Record<string, string[]>;
}

export interface NodeImplStatus {
  node_id: string;
  percent: number;
  matched_files: string[];
  missing_patterns: string[];
  loc: number;
  checklist_done: number;
  checklist_total: number;
  ready_to_promote: boolean;
}

export interface ImplCheckReport {
  nodes: Record<string, NodeImplStatus>;
}

export interface ActivityEntry {
  timestamp: string;
  agent: string;
  node_id?: string | null;
  summary: string;
}

export interface AgentState {
  active_agent?: string | null;
  active_node_id?: string | null;
  active_message?: string | null;
  updated_at?: string | null;
  recent_activity: ActivityEntry[];
}

export interface QueuedTask {
  id: string;
  node_ids: string[];
  prompt: string;
  status: TaskStatus;
  claimed_by?: string | null;
  created_at: string;
  claimed_at?: string | null;
  completed_at?: string | null;
  result_summary?: string | null;
}

export interface TaskQueue {
  version: number;
  tasks: QueuedTask[];
}

export interface ProjectSnapshot {
  project_path: string;
  graph: Graph;
  layout: Layout;
  checklists: Record<string, ChecklistProgress>;
}

export interface CliJobEvent {
  run_id: string;
  label: string;
  node_ids: string[];
  status: "running" | "done" | "error" | "cancelled";
  elapsed_ms: number;
  last_line?: string | null;
  error?: string | null;
}

export interface DetectedCli {
  id: string;
  label: string;
  binary: string;
  installed: boolean;
  path?: string | null;
  template: string;
}

export const commands = {
  async getInitialProject(): Promise<string | null> {
    return invoke<string | null>("get_initial_project");
  },
  async openProject(path: string): Promise<ProjectSnapshot> {
    return invoke<ProjectSnapshot>("open_project", { path });
  },
  async saveGraph(graph: Graph): Promise<void> {
    return invoke<void>("save_graph", { graph });
  },
  async saveLayout(layout: Layout): Promise<void> {
    return invoke<void>("save_layout", { layout });
  },
  async readNodeSpec(nodeId: string): Promise<string> {
    return invoke<string>("read_node_spec", { nodeId });
  },
  async writeNodeSpec(nodeId: string, content: string): Promise<void> {
    return invoke<void>("write_node_spec", { nodeId, content });
  },
  async exportNodeContext(nodeId: string): Promise<string> {
    return invoke<string>("export_node_context", { nodeId });
  },
  async exportMultiNodeContext(nodeIds: string[]): Promise<string> {
    return invoke<string>("export_multi_node_context", { nodeIds });
  },
  async checkGitDrift(): Promise<DriftReport> {
    return invoke<DriftReport>("check_git_drift");
  },
  async checkImplementation(): Promise<ImplCheckReport> {
    return invoke<ImplCheckReport>("check_implementation");
  },
  async markNodesSynced(nodeIds: string[]): Promise<string | null> {
    return invoke<string | null>("mark_nodes_synced", { nodeIds });
  },
  async exportDriftSyncPrompt(nodeIds: string[]): Promise<string> {
    return invoke<string>("export_drift_sync_prompt", { nodeIds });
  },
  async getAgentState(): Promise<AgentState> {
    return invoke<AgentState>("get_agent_state");
  },
  async clearAgentActivity(): Promise<AgentState> {
    return invoke<AgentState>("clear_agent_activity");
  },
  async getTaskQueue(): Promise<TaskQueue> {
    return invoke<TaskQueue>("get_task_queue");
  },
  async enqueueTask(nodeIds: string[], prompt: string): Promise<QueuedTask> {
    return invoke<QueuedTask>("enqueue_task", { nodeIds, prompt });
  },
  async cancelTask(taskId: string): Promise<TaskQueue> {
    return invoke<TaskQueue>("cancel_task", { taskId });
  },
  async clearCompletedTasks(): Promise<TaskQueue> {
    return invoke<TaskQueue>("clear_completed_tasks");
  },
  async dispatchCliTask(
    commandTemplate: string,
    nodeIds: string[],
    extraPrompt: string,
    jobLabel?: string | null
  ): Promise<string> {
    return invoke<string>("dispatch_cli_task", {
      commandTemplate,
      nodeIds,
      extraPrompt,
      jobLabel: jobLabel ?? null,
    });
  },
  async cancelCliTask(runId: string): Promise<void> {
    return invoke<void>("cancel_cli_task", { runId });
  },
  async detectAvailableClis(): Promise<DetectedCli[]> {
    return invoke<DetectedCli[]>("detect_available_clis");
  },
  async saveMoodboardAsset(bytes: number[], ext: string): Promise<string> {
    return invoke<string>("save_moodboard_asset_cmd", { bytes, ext });
  },
  async readMoodboardAsset(assetPath: string): Promise<string> {
    return invoke<string>("read_moodboard_asset_cmd", { assetPath });
  },
  async exportCrystallizePrompt(
    parentId?: string | null,
    nodeIds?: string[] | null
  ): Promise<string> {
    return invoke<string>("export_crystallize_prompt", {
      parentId: parentId ?? null,
      nodeIds: nodeIds ?? null,
    });
  },
};
