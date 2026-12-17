import { create } from "zustand";
import {
  AgentState,
  BloxdEdge,
  BloxdNode,
  ChecklistProgress,
  CliJobEvent,
  commands,
  DetectedCli,
  DriftReport,
  EdgeKind,
  EdgeRoute,
  Graph,
  ImplCheckReport,
  Layout,
  NodeKind,
  NodeLayout,
  ProjectSnapshot,
  QueuedTask,
  TaskQueue,
  Viewport,
} from "../bindings";
import {
  computeElkLayout,
  computeElkHierarchicalLayout,
  computeFallbackGridLayout,
  computeUnifiedContainerSizes,
  LayoutDirection,
} from "../canvas/layout";

export type ViewMode = "nested" | "unified" | "graph" | "proposals";

export function isMainVisibleNode(n: BloxdNode): boolean {
  return !n.proposed && !n.staged;
}

function buildLayerEdgesForElk(
  nodes: BloxdNode[],
  edges: BloxdEdge[],
  visibleIds: Set<string>
): BloxdEdge[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const findVisibleAncestor = (id: string): string | null => {
    let cur: string | undefined | null = id;
    const seen = new Set<string>();
    while (cur && !seen.has(cur)) {
      if (visibleIds.has(cur)) return cur;
      seen.add(cur);
      cur = byId.get(cur)?.parent_id;
    }
    return null;
  };

  const directEdgesInLayer = edges.filter(
    (e) => visibleIds.has(e.source) && visibleIds.has(e.target)
  );
  const directPairSet = new Set(
    directEdgesInLayer.map((e) => `${e.source}->${e.target}`)
  );
  const rolledBuckets = new Map<
    string,
    { source: string; target: string; labels: string[]; kind: EdgeKind }
  >();

  for (const e of edges) {
    const src = findVisibleAncestor(e.source);
    const dst = findVisibleAncestor(e.target);
    if (!src || !dst || src === dst) continue;
    const pk = `${src}->${dst}`;
    if (directPairSet.has(pk)) continue;
    const entry = rolledBuckets.get(pk) ?? {
      source: src,
      target: dst,
      labels: [],
      kind: e.kind,
    };
    if (e.label) entry.labels.push(e.label);
    rolledBuckets.set(pk, entry);
  }

  const rolledEdgesForElk: BloxdEdge[] = [...rolledBuckets.entries()].map(
    ([pk, info]) => ({
      id: `rollup-${pk}`,
      source: info.source,
      target: info.target,
      label:
        info.labels.length === 1
          ? info.labels[0]
          : `${info.labels.length || 1} links`,
      kind: info.kind,
    })
  );

  return [...directEdgesInLayer, ...rolledEdgesForElk];
}

function detectAffectedMainParents(
  prevGraph: Graph,
  nextGraph: Graph
): Set<string | null> {
  const affected = new Set<string | null>();
  const prevMain = new Map(
    prevGraph.nodes.filter(isMainVisibleNode).map((n) => [n.id, n])
  );
  const nextMain = new Map(
    nextGraph.nodes.filter(isMainVisibleNode).map((n) => [n.id, n])
  );

  for (const [id, nextNode] of nextMain) {
    const prevNode = prevMain.get(id);
    if (!prevNode) {
      affected.add(nextNode.parent_id ?? null);
    } else if ((prevNode.parent_id ?? null) !== (nextNode.parent_id ?? null)) {
      affected.add(prevNode.parent_id ?? null);
      affected.add(nextNode.parent_id ?? null);
    }
  }
  for (const [id, prevNode] of prevMain) {
    if (!nextMain.has(id)) {
      affected.add(prevNode.parent_id ?? null);
    }
  }

  const prevMainEdgeKeys = new Map(
    prevGraph.edges
      .filter((e) => prevMain.has(e.source) && prevMain.has(e.target))
      .map((e) => [e.id, `${e.source}->${e.target}`])
  );
  const nextMainEdgeKeys = new Map(
    nextGraph.edges
      .filter((e) => nextMain.has(e.source) && nextMain.has(e.target))
      .map((e) => [e.id, `${e.source}->${e.target}`])
  );

  for (const e of nextGraph.edges) {
    const src = nextMain.get(e.source);
    const dst = nextMain.get(e.target);
    if (src && dst && prevMainEdgeKeys.get(e.id) !== `${e.source}->${e.target}`) {
      affected.add(src.parent_id ?? null);
      affected.add(dst.parent_id ?? null);
    }
  }
  for (const e of prevGraph.edges) {
    const src = prevMain.get(e.source);
    const dst = prevMain.get(e.target);
    if (src && dst && nextMainEdgeKeys.get(e.id) !== `${e.source}->${e.target}`) {
      affected.add(src.parent_id ?? null);
      affected.add(dst.parent_id ?? null);
    }
  }

  return affected;
}
export type WireStyle = "ortho" | "circuit" | "bezier";
export type SaveStatus = "saved" | "unsaved" | "saving" | "error" | "synced";
export type PlacementKind = "node" | "sticky";

const WIRE_STYLE_KEY = "bloxd.wireStyle";
const CLI_TEMPLATE_KEY = "bloxd.cliCommandTemplate";
const LEGACY_CLI_DEFAULTS = new Set([
  'wt.exe -d "{{project_dir}}" cmd /k claude "Read {{prompt_file}} and implement it"',
  'wt.exe -d "{{project_dir}}" cmd /k agy --mode auto -i "Read {{prompt_file}} and execute it"',
  'agy -p --mode auto "Read {{prompt_file}} and execute it"',
  'opencode run --auto -f "{{prompt_file}}" "Follow the instructions in the attached prompt file."',
]);

export const CLI_PRESETS = [
  {
    id: "opencode",
    label: "OpenCode",
    binary: "opencode",
    template:
      'opencode run --standalone --auto --archived -f "{{prompt_file}}" "Follow the instructions in the attached prompt file."',
  },
  {
    id: "opencode-deepseek-free",
    label: "OpenCode (DeepSeek v4.1 Free)",
    binary: "opencode",
    template:
      'opencode run --standalone --auto --archived -m opencode/deepseek-v4.1-flash-free -f "{{prompt_file}}" "Follow the instructions in the attached prompt file."',
  },
  {
    id: "agy-headless",
    label: "Antigravity CLI",
    binary: "agy",
    template: 'agy --mode=auto -p="Read {{prompt_file}} and execute it"',
  },
  {
    id: "agy-terminal",
    label: "Antigravity (Terminal)",
    binary: "agy",
    template:
      'wt.exe -d "{{project_dir}}" cmd /k agy --mode=auto -i="Read {{prompt_file}} and execute it"',
  },
  {
    id: "claude",
    label: "Claude Code",
    binary: "claude",
    template: 'claude -p "Read {{prompt_file}} and execute it"',
  },
  {
    id: "codex",
    label: "Codex CLI",
    binary: "codex",
    template: 'codex exec "Read {{prompt_file}} and execute it"',
  },
  {
    id: "gemini",
    label: "Gemini CLI",
    binary: "gemini",
    template: 'gemini -p "Read {{prompt_file}} and execute it"',
  },
  {
    id: "aider",
    label: "Aider",
    binary: "aider",
    template: 'wt.exe -d "{{project_dir}}" cmd /k aider --message-file "{{prompt_file}}"',
  },
] as const;

const DEFAULT_CLI_TEMPLATE = CLI_PRESETS[0].template;

function hasSavedUserCliTemplate(): boolean {
  try {
    const saved = localStorage.getItem(CLI_TEMPLATE_KEY);
    return Boolean(saved && saved.trim() && !LEGACY_CLI_DEFAULTS.has(saved));
  } catch {
    return false;
  }
}

function loadInitialCliTemplate(): string {
  try {
    const saved = localStorage.getItem(CLI_TEMPLATE_KEY);
    if (saved && saved.trim() && !LEGACY_CLI_DEFAULTS.has(saved)) {
      return saved;
    }
  } catch {
    // ignore
  }
  return DEFAULT_CLI_TEMPLATE;
}

function findUninstalledPresetMatch(
  template: string,
  detectedClis: DetectedCli[]
): DetectedCli | null {
  if (detectedClis.length === 0) return null;
  const normalized = template.trim();
  const match = detectedClis.find((cli) => cli.template.trim() === normalized);
  if (match && !match.installed) {
    return match;
  }
  return null;
}

function loadInitialWireStyle(): WireStyle {
  try {
    const saved = localStorage.getItem(WIRE_STYLE_KEY);
    if (saved === "ortho" || saved === "circuit" || saved === "bezier") {
      return saved;
    }
  } catch {
    // ignore storage errors
  }
  return "ortho";
}

export interface ToastState {
  message: string;
  kind: "info" | "success" | "error";
}

interface AddNodeInput {
  title: string;
  kind: NodeKind;
  summary?: string;
  parentId?: string | null;
  pos?: { x: number; y: number };
}

interface AddEdgeInput {
  source: string;
  target: string;
  label?: string | null;
  kind?: EdgeKind;
}

interface HistoryEntry {
  graph: Graph;
  layout: Layout;
}

const MAX_UNDO_HISTORY = 50;

interface ProjectState {
  projectPath: string | null;
  graph: Graph | null;
  layout: Layout | null;
  currentParentId: string | null;
  layerHistory: (string | null)[];
  historyIndex: number;
  undoStack: HistoryEntry[];
  redoStack: HistoryEntry[];
  viewMode: ViewMode;
  wireStyle: WireStyle;
  layoutDirection: LayoutDirection;
  snapToGrid: boolean;
  selectedNodeId: string | null;
  selectedNodeIds: string[];
  selectedEdgeId: string | null;
  inspectedNodeId: string | null;
  placementMode: PlacementKind | null;
  placementCursor: { x: number; y: number } | null;
  inlineEditNodeId: string | null;
  checklists: Record<string, ChecklistProgress>;
  drift: DriftReport | null;
  implReport: ImplCheckReport | null;
  agentState: AgentState | null;
  taskQueue: TaskQueue | null;
  activeCliJobs: Record<string, CliJobEvent>;
  detectedClis: DetectedCli[];
  cliCommandTemplate: string;
  loading: boolean;
  saving: boolean;
  saveStatus: SaveStatus;
  lastSavedAt: string | null;
  saveError: string | null;
  error: string | null;
  toast: ToastState | null;

  openProject: (path: string) => Promise<void>;
  flushSave: () => Promise<void>;
  applyExternalSnapshot: (snapshot: ProjectSnapshot) => void;
  applyExternalAgentState: (state: AgentState) => void;
  applyExternalQueue: (queue: TaskQueue) => void;
  applyCliJobEvent: (event: CliJobEvent) => void;
  cancelCliJob: (runId: string) => Promise<void>;
  refreshDetectedClis: () => Promise<void>;
  clearActivity: () => Promise<void>;
  setCliCommandTemplate: (tpl: string) => void;
  enqueueNodesTask: (nodeIds: string[], prompt: string) => Promise<void>;
  cancelQueuedTask: (taskId: string) => Promise<void>;
  clearDoneTasks: () => Promise<void>;
  runNodesInCli: (nodeIds: string[], extraPrompt?: string) => Promise<void>;
  runQueuedTaskInCli: (task: QueuedTask) => Promise<void>;
  addStickyNode: (pos?: { x: number; y: number }) => BloxdNode | null;
  addImageNode: (
    bytes: number[],
    ext: string,
    title?: string,
    pos?: { x: number; y: number }
  ) => Promise<BloxdNode | null>;
  crystallizeMoodboard: (
    mode: "cli" | "copy" | "queue",
    targetNodeIds?: string[]
  ) => Promise<void>;
  startPlacement: (mode: PlacementKind, cursor?: { x: number; y: number }) => void;
  cancelPlacement: () => void;
  setInlineEditNodeId: (nodeId: string | null) => void;
  setCurrentParentId: (parentId: string | null) => void;
  goBackLayer: () => void;
  goForwardLayer: () => void;
  ascendLayer: () => void;
  jumpToNode: (nodeId: string) => void;
  undo: () => void;
  redo: () => void;
  setViewMode: (mode: ViewMode) => void;
  setWireStyle: (style: WireStyle) => void;
  setLayoutDirection: (dir: LayoutDirection) => void;
  toggleSnapToGrid: () => void;
  setSelection: (nodeId: string | null, edgeId: string | null, nodeIds?: string[]) => void;
  openInspector: (nodeId: string | null) => void;
  updateSpecChecklist: (nodeId: string, specText: string) => void;
  checkDrift: () => Promise<void>;
  checkImplementation: () => Promise<void>;
  verifyImplementationInCli: (nodeIds?: string[]) => Promise<void>;
  markSynced: (nodeIds: string[]) => Promise<void>;
  copyDriftSyncPrompt: (nodeIds: string[]) => Promise<void>;
  copySelectedContext: () => Promise<void>;
  showToast: (message: string, kind?: "info" | "success" | "error") => void;
  clearToast: () => void;

  addNode: (input: AddNodeInput) => BloxdNode | null;
  duplicateNode: (id: string) => BloxdNode | null;
  updateNode: (id: string, patch: Partial<BloxdNode>) => void;
  deleteNode: (id: string) => void;
  deleteNodes: (ids: string[]) => void;

  addEdge: (input: AddEdgeInput) => BloxdEdge | null;
  updateEdge: (id: string, patch: Partial<BloxdEdge>) => void;
  deleteEdge: (id: string) => void;

  acceptNodeProposal: (id: string) => void;
  rejectNodeProposal: (id: string) => void;
  acceptEdgeProposal: (id: string) => void;
  rejectEdgeProposal: (id: string) => void;
  acceptAllProposals: () => void;
  rejectAllProposals: () => void;
  promoteNodeToMain: (id: string) => void;
  promoteCodedNodes: () => number;
  stageNodeToProposals: (id: string) => void;

  updateNodeLayout: (id: string, patch: Partial<NodeLayout>) => void;
  updateEdgeLabelOffset: (edgeId: string, offset: { x: number; y: number } | null) => void;
  updateViewport: (layerKey: string, viewport: Viewport) => void;
  autoLayoutCurrentLayer: (direction?: LayoutDirection) => Promise<void>;
  autoLayoutMainLayers: (parentIds: (string | null)[], includeUnified?: boolean) => Promise<void>;
  ensureLayerLayout: (parentId: string | null) => void;
  ensureUnifiedMissingNodes: () => void;
  copyNodeContext: (nodeId: string) => Promise<void>;
}

let graphSaveTimer: ReturnType<typeof setTimeout> | null = null;
let layoutSaveTimer: ReturnType<typeof setTimeout> | null = null;
let syncedFlashTimer: ReturnType<typeof setTimeout> | null = null;
let toastTimer: ReturnType<typeof setTimeout> | null = null;
let pendingGraphSave = false;
let pendingLayoutSave = false;
let inFlightSaves = 0;
let autoLayoutGen = 0;

function slugifyId(title: string, existingIds: Set<string>): string {
  const base =
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "node";
  if (!existingIds.has(base)) return base;
  let i = 2;
  while (existingIds.has(`${base}-${i}`)) i++;
  return `${base}-${i}`;
}

function findFreeSlot(
  siblings: BloxdNode[],
  layout: Layout
): { x: number; y: number } {
  const cols = 3;
  const idx = siblings.length;
  const col = idx % cols;
  const row = Math.floor(idx / cols);
  let x = 80 + col * 300;
  let y = 80 + row * 170;

  const occupied = siblings
    .map((n) => layout.nodes[n.id])
    .filter((l): l is NodeLayout => Boolean(l));

  while (
    occupied.some(
      (l) => Math.abs(l.x - x) < 250 && Math.abs(l.y - y) < 130
    )
  ) {
    x += 40;
    y += 40;
  }
  return { x, y };
}

function collectDescendants(nodes: BloxdNode[], rootId: string): Set<string> {
  const toDelete = new Set<string>([rootId]);
  let added = true;
  while (added) {
    added = false;
    for (const n of nodes) {
      if (n.parent_id && toDelete.has(n.parent_id) && !toDelete.has(n.id)) {
        toDelete.add(n.id);
        added = true;
      }
    }
  }
  return toDelete;
}

/**
 * Removes stored ELK edge routes connected to a moved/resized node (and optionally its descendants)
 * so only affected edges fall back cleanly to dynamic handle + bypass routing.
 */
function invalidateRoutesForNode(
  routes: Record<string, EdgeRoute> | undefined,
  graph: Graph,
  nodeId: string,
  includeDescendants: boolean
): Record<string, EdgeRoute> {
  if (!routes) return {};
  const affected = includeDescendants
    ? collectDescendants(graph.nodes, nodeId)
    : new Set<string>([nodeId]);
  const next = { ...routes };

  for (const e of graph.edges) {
    if (affected.has(e.source) || affected.has(e.target)) {
      delete next[e.id];
    }
  }
  for (const routeId of Object.keys(next)) {
    if (routeId.startsWith("rollup-")) {
      const [src, dst] = routeId.slice("rollup-".length).split("->");
      if (affected.has(src) || affected.has(dst)) {
        delete next[routeId];
      }
    }
  }
  return next;
}

function pruneLayoutForRemoved(
  layout: Layout,
  removedNodeIds: Set<string>,
  removedEdgeIds: Set<string>
): Layout {
  const nextNodes = { ...layout.nodes };
  const nextUnifiedNodes = layout.unified_nodes ? { ...layout.unified_nodes } : undefined;
  for (const nid of removedNodeIds) {
    delete nextNodes[nid];
    if (nextUnifiedNodes) delete nextUnifiedNodes[nid];
  }

  const pruneEdgeMap = <T,>(map: Record<string, T> | undefined): Record<string, T> | undefined => {
    if (!map) return undefined;
    const next = { ...map };
    for (const eid of removedEdgeIds) delete next[eid];
    for (const k of Object.keys(next)) {
      if (k.startsWith("rollup-")) {
        const [s, t] = k.slice("rollup-".length).split("->");
        if (removedNodeIds.has(s) || removedNodeIds.has(t)) delete next[k];
      }
    }
    return next;
  };

  return {
    ...layout,
    nodes: nextNodes,
    unified_nodes: nextUnifiedNodes,
    edge_labels: pruneEdgeMap(layout.edge_labels),
    unified_edge_labels: pruneEdgeMap(layout.unified_edge_labels),
    edge_routes: pruneEdgeMap(layout.edge_routes),
    unified_edge_routes: pruneEdgeMap(layout.unified_edge_routes),
  };
}

export const useProjectStore = create<ProjectState>((set, get) => {
  const clearSyncedFlash = () => {
    if (syncedFlashTimer) {
      clearTimeout(syncedFlashTimer);
      syncedFlashTimer = null;
    }
  };

  const commitSaveGraphNow = async () => {
    const g = get().graph;
    if (!g) return;
    inFlightSaves += 1;
    set({ saving: true, saveStatus: "saving", saveError: null });
    try {
      await commands.saveGraph(g);
      inFlightSaves = Math.max(0, inFlightSaves - 1);
      const stillPending = pendingGraphSave || pendingLayoutSave || inFlightSaves > 0;
      set({
        saving: inFlightSaves > 0,
        saveStatus: stillPending ? (inFlightSaves > 0 ? "saving" : "unsaved") : "saved",
        lastSavedAt: stillPending ? get().lastSavedAt : new Date().toLocaleTimeString(),
        saveError: null,
        error: null,
      });
    } catch (err) {
      inFlightSaves = Math.max(0, inFlightSaves - 1);
      const msg = err instanceof Error ? err.message : String(err);
      set({
        saving: inFlightSaves > 0,
        saveStatus: "error",
        saveError: msg,
        error: msg,
      });
    }
  };

  const commitSaveLayoutNow = async () => {
    const l = get().layout;
    if (!l) return;
    inFlightSaves += 1;
    set({ saving: true, saveStatus: "saving", saveError: null });
    try {
      await commands.saveLayout(l);
      inFlightSaves = Math.max(0, inFlightSaves - 1);
      const stillPending = pendingGraphSave || pendingLayoutSave || inFlightSaves > 0;
      set({
        saving: inFlightSaves > 0,
        saveStatus: stillPending ? (inFlightSaves > 0 ? "saving" : "unsaved") : "saved",
        lastSavedAt: stillPending ? get().lastSavedAt : new Date().toLocaleTimeString(),
        saveError: null,
        error: null,
      });
    } catch (err) {
      inFlightSaves = Math.max(0, inFlightSaves - 1);
      const msg = err instanceof Error ? err.message : String(err);
      set({
        saving: inFlightSaves > 0,
        saveStatus: "error",
        saveError: msg,
        error: msg,
      });
    }
  };

  const scheduleSaveGraph = () => {
    clearSyncedFlash();
    if (graphSaveTimer) clearTimeout(graphSaveTimer);
    pendingGraphSave = true;
    set({ saving: true, saveStatus: "unsaved", saveError: null });
    graphSaveTimer = setTimeout(() => {
      graphSaveTimer = null;
      pendingGraphSave = false;
      void commitSaveGraphNow();
    }, 350);
  };

  const scheduleSaveLayout = () => {
    clearSyncedFlash();
    if (layoutSaveTimer) clearTimeout(layoutSaveTimer);
    pendingLayoutSave = true;
    set({ saving: true, saveStatus: "unsaved", saveError: null });
    layoutSaveTimer = setTimeout(() => {
      layoutSaveTimer = null;
      pendingLayoutSave = false;
      void commitSaveLayoutNow();
    }, 350);
  };

  const triggerToast = (
    message: string,
    kind: "info" | "success" | "error" = "info"
  ) => {
    if (toastTimer) clearTimeout(toastTimer);
    set({ toast: { message, kind } });
    toastTimer = setTimeout(() => {
      set({ toast: null });
    }, 2600);
  };

  return {
    projectPath: null,
    graph: null,
    layout: null,
    currentParentId: null,
    layerHistory: [null],
    historyIndex: 0,
    undoStack: [],
    redoStack: [],
    viewMode: "nested",
    wireStyle: loadInitialWireStyle(),
    layoutDirection: "LR",
    snapToGrid: true,
    selectedNodeId: null,
    selectedNodeIds: [],
    selectedEdgeId: null,
    inspectedNodeId: null,
    placementMode: null,
    placementCursor: null,
    inlineEditNodeId: null,
    checklists: {},
    drift: null,
    implReport: null,
    agentState: null,
    taskQueue: null,
    activeCliJobs: {},
    detectedClis: CLI_PRESETS.map((p) => ({
      id: p.id,
      label: p.label,
      binary: p.binary,
      installed: false,
      path: null,
      template: p.template,
    })),
    cliCommandTemplate: loadInitialCliTemplate(),
    loading: false,
    saving: false,
    saveStatus: "saved",
    lastSavedAt: null,
    saveError: null,
    error: null,
    toast: null,

    showToast: triggerToast,
    clearToast: () => set({ toast: null }),

    flushSave: async () => {
      const { graph, layout, saveStatus } = get();
      if (!graph) return;
      clearSyncedFlash();
      const hadGraphTimer = Boolean(graphSaveTimer || pendingGraphSave);
      const hadLayoutTimer = Boolean(layoutSaveTimer || pendingLayoutSave);
      if (graphSaveTimer) {
        clearTimeout(graphSaveTimer);
        graphSaveTimer = null;
      }
      if (layoutSaveTimer) {
        clearTimeout(layoutSaveTimer);
        layoutSaveTimer = null;
      }
      pendingGraphSave = false;
      pendingLayoutSave = false;

      const jobs: Promise<void>[] = [];
      if (hadGraphTimer || saveStatus === "unsaved" || saveStatus === "error") {
        jobs.push(commitSaveGraphNow());
      }
      if (layout && (hadLayoutTimer || saveStatus === "unsaved" || saveStatus === "error")) {
        jobs.push(commitSaveLayoutNow());
      }
      if (jobs.length === 0) {
        jobs.push(commitSaveGraphNow());
        if (layout) jobs.push(commitSaveLayoutNow());
      }
      await Promise.all(jobs);
      if (get().saveStatus === "saved") {
        triggerToast("Saved graph & layout to .bloxd/", "success");
      } else if (get().saveError) {
        triggerToast(`Save failed: ${get().saveError}`, "error");
      }
    },

    openProject: async (path: string) => {
      set({ loading: true, error: null });
      try {
        const snapshot: ProjectSnapshot = await commands.openProject(path);
        const [agentState, taskQueue] = await Promise.all([
          commands.getAgentState().catch(() => null),
          commands.getTaskQueue().catch(() => null),
        ]);
        set({
          projectPath: snapshot.project_path,
          graph: snapshot.graph,
          layout: snapshot.layout,
          checklists: snapshot.checklists ?? {},
          drift: null,
          implReport: null,
          agentState,
          taskQueue,
          currentParentId: null,
          layerHistory: [null],
          historyIndex: 0,
          undoStack: [],
          redoStack: [],
          selectedNodeId: null,
          selectedNodeIds: [],
          selectedEdgeId: null,
          inspectedNodeId: null,
          loading: false,
          saving: false,
          saveStatus: "saved",
          lastSavedAt: new Date().toLocaleTimeString(),
          saveError: null,
        });
        get().checkDrift();
        void get().checkImplementation();
        void get().refreshDetectedClis();
      } catch (err) {
        set({
          loading: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    },

    applyExternalSnapshot: (snapshot) => {
      if (pendingGraphSave || inFlightSaves > 0) {
        // Skip stale disk reload while local mutations are pending or flushing to disk.
        return;
      }
      const {
        graph: prevGraph,
        layout: prevLayout,
        undoStack,
        currentParentId,
        selectedNodeId,
        selectedNodeIds,
      } = get();

      let autoPromoted = 0;
      const normalizedNodes = snapshot.graph.nodes.map((n) => {
        if (n.staged && n.status === "done") {
          autoPromoted += 1;
          return { ...n, staged: false };
        }
        return n;
      });
      const nextGraph: Graph =
        autoPromoted > 0 ? { ...snapshot.graph, nodes: normalizedNodes } : snapshot.graph;

      const affectedMainParents = prevGraph
        ? detectAffectedMainParents(prevGraph, nextGraph)
        : new Set<string | null>();

      const nextUndo =
        prevGraph && prevLayout && affectedMainParents.size > 0
          ? [
              ...undoStack,
              { graph: structuredClone(prevGraph), layout: structuredClone(prevLayout) },
            ].slice(-MAX_UNDO_HISTORY)
          : undoStack;

      const nodeIds = new Set(nextGraph.nodes.map((n) => n.id));
      clearSyncedFlash();
      set({
        graph: nextGraph,
        layout: snapshot.layout,
        checklists: snapshot.checklists ?? {},
        undoStack: nextUndo,
        currentParentId:
          currentParentId && nodeIds.has(currentParentId)
            ? currentParentId
            : null,
        selectedNodeId:
          selectedNodeId && nodeIds.has(selectedNodeId) ? selectedNodeId : null,
        selectedNodeIds: selectedNodeIds.filter((id) => nodeIds.has(id)),
        saveStatus: "synced",
        lastSavedAt: new Date().toLocaleTimeString(),
        saveError: null,
      });
      if (autoPromoted > 0) {
        scheduleSaveGraph();
      }
      syncedFlashTimer = setTimeout(() => {
        syncedFlashTimer = null;
        if (get().saveStatus === "synced") {
          set({ saveStatus: "saved" });
        }
      }, 3000);
      get().checkDrift();
      void get().checkImplementation();

      if (affectedMainParents.size > 0) {
        void get().autoLayoutMainLayers([...affectedMainParents], true);
      }

      const prevProposalCount = prevGraph
        ? prevGraph.nodes.filter((n) => n.proposed || n.staged).length
        : 0;
      const nextProposalCount = nextGraph.nodes.filter(
        (n) => n.proposed || n.staged
      ).length;

      if (autoPromoted > 0) {
        triggerToast(
          `Auto-promoted ${autoPromoted} coded node(s) to Main & updated layout`,
          "success"
        );
      } else if (affectedMainParents.size > 0) {
        triggerToast("Synced .bloxd/ & updated layout automatically", "info");
      } else if (nextProposalCount > prevProposalCount) {
        triggerToast(
          `Synced ${nextProposalCount} item(s) in Proposals tab`,
          "info"
        );
      } else {
        triggerToast("Synced .bloxd/ changes from disk", "info");
      }
    },

    applyExternalAgentState: (agentState) => set({ agentState }),
    applyExternalQueue: (taskQueue) => set({ taskQueue }),

    applyCliJobEvent: (event) => {
      if (event.status === "running") {
        set((s) => ({
          activeCliJobs: { ...s.activeCliJobs, [event.run_id]: event },
        }));
        return;
      }
      set((s) => {
        const next = { ...s.activeCliJobs };
        delete next[event.run_id];
        return { activeCliJobs: next };
      });
      if (event.status === "done") {
        triggerToast(`${event.label} finished`, "success");
      } else if (event.status === "cancelled") {
        triggerToast(`Stopped: ${event.label}`, "info");
      } else if (event.status === "error") {
        triggerToast(
          event.error ? `CLI error: ${event.error}` : `${event.label} failed`,
          "error"
        );
      }
    },

    cancelCliJob: async (runId) => {
      try {
        await commands.cancelCliTask(runId);
      } catch (err) {
        triggerToast(
          err instanceof Error ? err.message : "Failed to stop CLI job",
          "error"
        );
      }
    },

    refreshDetectedClis: async () => {
      try {
        const clis = await commands.detectAvailableClis();
        const currentTemplate = get().cliCommandTemplate;
        const currentPreset = clis.find((c) => c.template === currentTemplate);
        const shouldAutoSelect =
          !hasSavedUserCliTemplate() || (currentPreset && !currentPreset.installed);
        const firstInstalled = clis.find((c) => c.installed);

        set({
          detectedClis: clis,
          ...(shouldAutoSelect && firstInstalled
            ? { cliCommandTemplate: firstInstalled.template }
            : {}),
        });
      } catch {
        // Ignore detection errors when outside Tauri runtime.
      }
    },

    clearActivity: async () => {
      try {
        const next = await commands.clearAgentActivity();
        set({ agentState: next });
      } catch (err) {
        triggerToast(
          err instanceof Error ? err.message : "Failed to clear activity",
          "error"
        );
      }
    },

    setCliCommandTemplate: (tpl) => {
      try {
        localStorage.setItem(CLI_TEMPLATE_KEY, tpl);
      } catch {
        // ignore
      }
      set({ cliCommandTemplate: tpl });
    },

    enqueueNodesTask: async (nodeIds, prompt) => {
      try {
        await commands.enqueueTask(nodeIds, prompt);
        const queue = await commands.getTaskQueue();
        set({ taskQueue: queue });
        triggerToast("Queued task in .bloxd/queue.yaml", "success");
      } catch (err) {
        triggerToast(
          err instanceof Error ? err.message : "Failed to queue task",
          "error"
        );
      }
    },

    cancelQueuedTask: async (taskId) => {
      try {
        const queue = await commands.cancelTask(taskId);
        set({ taskQueue: queue });
      } catch (err) {
        triggerToast(
          err instanceof Error ? err.message : "Failed to cancel task",
          "error"
        );
      }
    },

    clearDoneTasks: async () => {
      try {
        const queue = await commands.clearCompletedTasks();
        set({ taskQueue: queue });
      } catch (err) {
        triggerToast(
          err instanceof Error ? err.message : "Failed to clear completed tasks",
          "error"
        );
      }
    },

    runNodesInCli: async (nodeIds, extraPrompt = "") => {
      try {
        const { cliCommandTemplate: tpl, detectedClis } = get();
        const missing = findUninstalledPresetMatch(tpl, detectedClis);
        if (missing) {
          triggerToast(
            `${missing.label} (${missing.binary}) was not found on PATH — pick an installed runner or Queue for MCP Agent`,
            "error"
          );
          return;
        }
        const jobLabel =
          nodeIds.length === 1
            ? `Running AI on ${nodeIds[0]}`
            : nodeIds.length > 1
            ? `Running AI on ${nodeIds.length} nodes`
            : "Running AI task";
        await commands.dispatchCliTask(tpl, nodeIds, extraPrompt, jobLabel);
        triggerToast("Started background AI CLI task", "info");
      } catch (err) {
        triggerToast(
          err instanceof Error ? err.message : "Failed to launch CLI task",
          "error"
        );
      }
    },

    runQueuedTaskInCli: async (task) => {
      try {
        const { cliCommandTemplate: tpl, detectedClis } = get();
        const missing = findUninstalledPresetMatch(tpl, detectedClis);
        if (missing) {
          triggerToast(
            `${missing.label} (${missing.binary}) was not found on PATH — pick an installed runner or run from your IDE MCP chat`,
            "error"
          );
          return;
        }
        const prompt = [
          `Queued Task ID: ${task.id}`,
          `If using the bloxd MCP server, first call \`claim_task\` with \`task_id: "${task.id}"\`, execute the instructions below, and finish by calling \`complete_task\` with \`task_id: "${task.id}"\`.`,
          "",
          task.prompt,
        ].join("\n");
        await commands.dispatchCliTask(
          tpl,
          task.node_ids,
          prompt,
          `Running queued task (${task.id})`
        );
        triggerToast(`Started task "${task.id}" in background`, "info");
      } catch (err) {
        triggerToast(
          err instanceof Error ? err.message : "Failed to launch queued task",
          "error"
        );
      }
    },

    addStickyNode: (pos) => {
      const { graph, layout, currentParentId, viewMode, undoStack } = get();
      if (!graph || !layout) return null;
      const nextUndo = [
        ...undoStack,
        { graph: structuredClone(graph), layout: structuredClone(layout) },
      ].slice(-MAX_UNDO_HISTORY);

      const resolvedParent = viewMode === "nested" ? currentParentId : null;
      const existingIds = new Set(graph.nodes.map((n) => n.id));
      const id = slugifyId("sticky-note", existingIds);
      const newNode: BloxdNode = {
        id,
        title: "Note",
        kind: "sticky",
        parent_id: resolvedParent,
        status: "planned",
        summary: "",
        linked_files: [],
        spec_file: null,
        sticky_color: "amber",
      };

      const siblings = graph.nodes.filter(
        (n) => (n.parent_id ?? null) === resolvedParent
      );
      const slot = pos ?? findFreeSlot(siblings, layout);
      const rect = { x: Math.round(slot.x), y: Math.round(slot.y), width: 240, height: 168 };

      set({
        graph: {
          ...graph,
          updated_at: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
          nodes: [...graph.nodes, newNode],
        },
        layout: {
          ...layout,
          nodes: { ...layout.nodes, [id]: rect },
          ...(layout.unified_nodes && Object.keys(layout.unified_nodes).length > 0
            ? { unified_nodes: { ...layout.unified_nodes, [id]: rect } }
            : {}),
        },
        undoStack: nextUndo,
        redoStack: [],
        selectedNodeId: id,
      });
      scheduleSaveGraph();
      scheduleSaveLayout();
      return newNode;
    },

    addImageNode: async (bytes, ext, title = "Reference Image", pos) => {
      const { graph, layout, currentParentId, viewMode, undoStack } = get();
      if (!graph || !layout) return null;
      try {
        const assetPath = await commands.saveMoodboardAsset(bytes, ext);
        const cur = get();
        if (!cur.graph || !cur.layout) return null;
        const nextUndo = [
          ...undoStack,
          { graph: structuredClone(cur.graph), layout: structuredClone(cur.layout) },
        ].slice(-MAX_UNDO_HISTORY);

        const resolvedParent = viewMode === "nested" ? currentParentId : null;
        const existingIds = new Set(cur.graph.nodes.map((n) => n.id));
        const id = slugifyId(title, existingIds);
        const newNode: BloxdNode = {
          id,
          title,
          kind: "image",
          parent_id: resolvedParent,
          status: "planned",
          summary: "",
          linked_files: [],
          spec_file: null,
          asset_path: assetPath,
        };

        const siblings = cur.graph.nodes.filter(
          (n) => (n.parent_id ?? null) === resolvedParent
        );
        const slot = pos ?? findFreeSlot(siblings, cur.layout);
        const rect = { x: Math.round(slot.x), y: Math.round(slot.y), width: 280, height: 210 };

        set({
          graph: {
            ...cur.graph,
            updated_at: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
            nodes: [...cur.graph.nodes, newNode],
          },
          layout: {
            ...cur.layout,
            nodes: { ...cur.layout.nodes, [id]: rect },
            ...(cur.layout.unified_nodes &&
            Object.keys(cur.layout.unified_nodes).length > 0
              ? { unified_nodes: { ...cur.layout.unified_nodes, [id]: rect } }
              : {}),
          },
          undoStack: nextUndo,
          redoStack: [],
          selectedNodeId: id,
        });
        scheduleSaveGraph();
        scheduleSaveLayout();
        triggerToast(`Saved moodboard image (${assetPath})`, "success");
        return newNode;
      } catch (err) {
        triggerToast(
          err instanceof Error ? err.message : "Failed to save moodboard image",
          "error"
        );
        return null;
      }
    },

    crystallizeMoodboard: async (mode, targetNodeIds) => {
      const {
        graph,
        currentParentId,
        viewMode,
        cliCommandTemplate,
        detectedClis,
        selectedNodeId,
        selectedNodeIds,
      } = get();
      if (!graph) return;

      const scopeParent = viewMode === "nested" ? currentParentId : null;
      const candidateSelection =
        targetNodeIds && targetNodeIds.length > 0
          ? targetNodeIds
          : selectedNodeIds.length > 0
          ? selectedNodeIds
          : selectedNodeId
          ? [selectedNodeId]
          : [];

      const moodNodeSet = new Set(
        graph.nodes
          .filter((n) => n.kind === "sticky" || n.kind === "image")
          .map((n) => n.id)
      );
      const explicitMoodIds = candidateSelection.filter((id) => moodNodeSet.has(id));
      const moodIds =
        explicitMoodIds.length > 0
          ? explicitMoodIds
          : graph.nodes
              .filter(
                (n) =>
                  (n.kind === "sticky" || n.kind === "image") &&
                  (scopeParent === null || n.parent_id === scopeParent)
              )
              .map((n) => n.id);

      try {
        if (mode === "cli") {
          const missing = findUninstalledPresetMatch(cliCommandTemplate, detectedClis);
          if (missing) {
            triggerToast(
              `${missing.label} (${missing.binary}) was not found on PATH — pick an installed AI Runner or Queue for MCP Agent`,
              "error"
            );
            return;
          }
        }

        const prompt = await commands.exportCrystallizePrompt(
          scopeParent,
          explicitMoodIds.length > 0 ? explicitMoodIds : null
        );

        if (mode === "cli") {
          const activeCli = detectedClis.find(
            (c) => c.template.trim() === cliCommandTemplate.trim()
          );
          const runnerName = activeCli ? activeCli.label : "Custom CLI";
          await commands.dispatchCliTask(
            cliCommandTemplate,
            moodIds,
            prompt,
            explicitMoodIds.length === 1
              ? `Crystallizing sticky via ${runnerName}…`
              : `Crystallizing ${moodIds.length} moodboard item(s) via ${runnerName}…`
          );
          triggerToast(`Crystallizing via ${runnerName} in background…`, "info");
        } else if (mode === "copy") {
          await navigator.clipboard.writeText(prompt);
          triggerToast("Copied Crystallize Moodboard prompt", "success");
        } else {
          await commands.enqueueTask(moodIds, prompt);
          const queue = await commands.getTaskQueue();
          set({ taskQueue: queue });
          triggerToast("Queued Crystallize Moodboard task", "success");
        }
      } catch (err) {
        triggerToast(
          err instanceof Error ? err.message : "Failed to crystallize moodboard",
          "error"
        );
      }
    },

    startPlacement: (mode, cursor) => {
      const cur = get().placementMode;
      if (cur === mode) {
        set({ placementMode: null, placementCursor: null });
        return;
      }
      set({
        placementMode: mode,
        placementCursor: cursor ?? null,
        inlineEditNodeId: null,
      });
    },

    cancelPlacement: () => set({ placementMode: null, placementCursor: null }),

    setInlineEditNodeId: (inlineEditNodeId) => set({ inlineEditNodeId }),

    setCurrentParentId: (parentId) => {
      const { layerHistory, historyIndex } = get();
      if (layerHistory[historyIndex] === parentId) {
        set({
          currentParentId: parentId,
          selectedNodeId: null,
          selectedEdgeId: null,
          inspectedNodeId: null,
        });
        return;
      }
      const nextHistory = [...layerHistory.slice(0, historyIndex + 1), parentId];
      set({
        currentParentId: parentId,
        layerHistory: nextHistory,
        historyIndex: nextHistory.length - 1,
        selectedNodeId: null,
        selectedEdgeId: null,
        inspectedNodeId: null,
      });
    },

    goBackLayer: () => {
      const { layerHistory, historyIndex } = get();
      if (historyIndex <= 0) return;
      const nextIndex = historyIndex - 1;
      set({
        viewMode: "nested",
        historyIndex: nextIndex,
        currentParentId: layerHistory[nextIndex],
        selectedNodeId: null,
        selectedEdgeId: null,
        inspectedNodeId: null,
      });
    },

    goForwardLayer: () => {
      const { layerHistory, historyIndex } = get();
      if (historyIndex >= layerHistory.length - 1) return;
      const nextIndex = historyIndex + 1;
      set({
        viewMode: "nested",
        historyIndex: nextIndex,
        currentParentId: layerHistory[nextIndex],
        selectedNodeId: null,
        selectedEdgeId: null,
        inspectedNodeId: null,
      });
    },

    ascendLayer: () => {
      const { graph, currentParentId, viewMode } = get();
      if (!graph || viewMode !== "nested" || currentParentId === null) return;
      const current = graph.nodes.find((n) => n.id === currentParentId);
      get().setCurrentParentId(current?.parent_id ?? null);
    },

    jumpToNode: (nodeId) => {
      const { graph } = get();
      if (!graph) return;
      const target = graph.nodes.find((n) => n.id === nodeId);
      if (!target) return;
      if (target.proposed || target.staged) {
        set({
          viewMode: "proposals",
          selectedNodeId: target.id,
          selectedNodeIds: [target.id],
          selectedEdgeId: null,
        });
        return;
      }
      const targetParent = target.parent_id ?? null;
      get().setCurrentParentId(targetParent);
      set({
        viewMode: "nested",
        selectedNodeId: target.id,
        selectedNodeIds: [target.id],
        selectedEdgeId: null,
      });
    },

    undo: () => {
      const { graph, layout, undoStack, redoStack } = get();
      if (!graph || !layout || undoStack.length === 0) return;
      const previous = undoStack[undoStack.length - 1];
      const nextUndo = undoStack.slice(0, -1);
      const nextRedo = [
        ...redoStack,
        { graph: structuredClone(graph), layout: structuredClone(layout) },
      ].slice(-MAX_UNDO_HISTORY);

      set({
        graph: previous.graph,
        layout: previous.layout,
        undoStack: nextUndo,
        redoStack: nextRedo,
      });
      scheduleSaveGraph();
      scheduleSaveLayout();
      triggerToast("Undid last change", "info");
    },

    redo: () => {
      const { graph, layout, undoStack, redoStack } = get();
      if (!graph || !layout || redoStack.length === 0) return;
      const next = redoStack[redoStack.length - 1];
      const nextRedo = redoStack.slice(0, -1);
      const nextUndo = [
        ...undoStack,
        { graph: structuredClone(graph), layout: structuredClone(layout) },
      ].slice(-MAX_UNDO_HISTORY);

      set({
        graph: next.graph,
        layout: next.layout,
        undoStack: nextUndo,
        redoStack: nextRedo,
      });
      scheduleSaveGraph();
      scheduleSaveLayout();
      triggerToast("Redid change", "info");
    },

    setViewMode: (viewMode) =>
      set({
        viewMode,
        selectedNodeId: null,
        selectedEdgeId: null,
        placementMode: null,
        placementCursor: null,
        inlineEditNodeId: null,
      }),

    setWireStyle: (wireStyle) => {
      try {
        localStorage.setItem(WIRE_STYLE_KEY, wireStyle);
      } catch {
        // ignore
      }
      set({ wireStyle });
    },

    setLayoutDirection: (layoutDirection) => set({ layoutDirection }),

    toggleSnapToGrid: () => set((s) => ({ snapToGrid: !s.snapToGrid })),

    setSelection: (selectedNodeId, selectedEdgeId, nodeIds) =>
      set({
        selectedNodeId,
        selectedNodeIds: nodeIds ?? (selectedNodeId ? [selectedNodeId] : []),
        selectedEdgeId,
      }),

    openInspector: (inspectedNodeId) =>
      set({
        inspectedNodeId,
        selectedNodeId: inspectedNodeId,
        selectedNodeIds: inspectedNodeId ? [inspectedNodeId] : [],
        selectedEdgeId: null,
      }),

    updateSpecChecklist: (nodeId, specText) => {
      let done = 0;
      let total = 0;
      for (const line of specText.split(/\r?\n/)) {
        const t = line.trimStart();
        const body = t.startsWith("- ") ? t.slice(2) : t.startsWith("* ") ? t.slice(2) : null;
        if (!body) continue;
        if (body.startsWith("[ ] ") || body === "[ ]") {
          total += 1;
        } else if (
          body.startsWith("[x] ") ||
          body.startsWith("[X] ") ||
          body === "[x]" ||
          body === "[X]"
        ) {
          total += 1;
          done += 1;
        }
      }
      set((s) => {
        const next = { ...s.checklists };
        if (total > 0) {
          next[nodeId] = { done, total };
        } else {
          delete next[nodeId];
        }
        return { checklists: next };
      });
    },

    checkDrift: async () => {
      if (!get().projectPath) return;
      try {
        const drift = await commands.checkGitDrift();
        set({ drift });
      } catch {
        // ignore if project not open
      }
    },

    checkImplementation: async () => {
      if (!get().projectPath) return;
      try {
        const implReport = await commands.checkImplementation();
        set({ implReport });
      } catch {
        // ignore if project not open
      }
    },

    verifyImplementationInCli: async (nodeIds) => {
      const { graph, cliCommandTemplate, detectedClis } = get();
      if (!graph) return;
      const missing = findUninstalledPresetMatch(cliCommandTemplate, detectedClis);
      if (missing) {
        triggerToast(
          `${missing.label} (${missing.binary}) was not found on PATH — pick an installed runner in Crystallize / Queue`,
          "error"
        );
        return;
      }
      const targetIds =
        nodeIds && nodeIds.length > 0
          ? nodeIds
          : graph.nodes
              .filter((n) => n.proposed || n.staged || n.status === "planned")
              .map((n) => n.id);
      if (targetIds.length === 0) {
        triggerToast("No proposed or staged nodes to verify", "info");
        return;
      }
      const extraPrompt = [
        "Audit actual source code implementation in the repository for these staged/planned bloxd nodes:",
        ...targetIds.map((id) => `- \`${id}\``),
        "",
        "For each node:",
        "1. Inspect the repository source files & tests to verify what is already built vs missing.",
        "2. Populate `linked_files` accurately in `.bloxd/graph.yaml` (or via MCP `upsert_node` / `update_status`).",
        "3. Update checkboxes (`- [x]` / `- [ ]`) in `.bloxd/specs/<id>.md` to reflect real implemented code.",
        '4. Set `status` to `"done"` (if completely implemented), `"in_progress"` (if partially implemented), or `"planned"` (if uncoded).',
        "Do NOT modify source code — audit and update `.bloxd/` metadata only.",
      ].join("\n");

      try {
        await commands.dispatchCliTask(
          cliCommandTemplate,
          targetIds,
          extraPrompt,
          `Checking implementation for ${targetIds.length} node(s)…`
        );
        triggerToast(
          `Checking code implementation for ${targetIds.length} node(s)…`,
          "info"
        );
      } catch (err) {
        triggerToast(
          err instanceof Error ? err.message : "Failed to run implementation check",
          "error"
        );
      }
    },

    markSynced: async (nodeIds) => {
      try {
        await commands.markNodesSynced(nodeIds);
        await get().checkDrift();
        triggerToast(
          nodeIds.length === 0 ? "Marked all nodes synced" : `Marked ${nodeIds.length} node(s) synced`,
          "success"
        );
      } catch (err) {
        triggerToast(
          err instanceof Error ? err.message : "Failed to mark synced",
          "error"
        );
      }
    },

    copyDriftSyncPrompt: async (nodeIds) => {
      try {
        const prompt = await commands.exportDriftSyncPrompt(nodeIds);
        await navigator.clipboard.writeText(prompt);
        triggerToast("Copied drift sync prompt to clipboard", "success");
      } catch (err) {
        triggerToast(
          err instanceof Error ? err.message : "Failed to export drift sync prompt",
          "error"
        );
      }
    },

    copySelectedContext: async () => {
      const { selectedNodeIds, selectedNodeId } = get();
      const ids =
        selectedNodeIds.length > 0
          ? selectedNodeIds
          : selectedNodeId
          ? [selectedNodeId]
          : [];
      if (ids.length === 0) return;
      try {
        if (ids.length === 1) {
          const markdown = await commands.exportNodeContext(ids[0]);
          await navigator.clipboard.writeText(markdown);
          triggerToast(`Copied scoped context for "${ids[0]}"`, "success");
        } else {
          const markdown = await commands.exportMultiNodeContext(ids);
          await navigator.clipboard.writeText(markdown);
          triggerToast(`Copied slice context for ${ids.length} nodes`, "success");
        }
      } catch (err) {
        triggerToast(
          err instanceof Error ? err.message : "Failed to export context",
          "error"
        );
      }
    },

    addNode: ({ title, kind, summary = "", parentId, pos }) => {
      const { graph, layout, currentParentId, viewMode, undoStack } = get();
      if (!graph || !layout) return null;
      const nextUndo = [
        ...undoStack,
        { graph: structuredClone(graph), layout: structuredClone(layout) },
      ].slice(-MAX_UNDO_HISTORY);

      const resolvedParent =
        viewMode === "proposals"
          ? parentId ?? null
          : parentId !== undefined
          ? parentId
          : currentParentId;
      const existingIds = new Set(graph.nodes.map((n) => n.id));
      const id = slugifyId(title, existingIds);

      const newNode: BloxdNode = {
        id,
        title: title.trim() || id,
        kind,
        parent_id: resolvedParent,
        status: "planned",
        summary: summary.trim(),
        linked_files: [],
        spec_file: `specs/${id}.md`,
        ...(viewMode === "proposals" ? { staged: true } : {}),
      };

      const siblings = graph.nodes.filter(
        (n) => (n.parent_id ?? null) === resolvedParent
      );
      const slot =
        pos && viewMode !== "unified"
          ? { x: Math.round(pos.x), y: Math.round(pos.y) }
          : findFreeSlot(siblings, layout);
      const unifiedSlot =
        layout.unified_nodes && Object.keys(layout.unified_nodes).length > 0
          ? pos && viewMode === "unified"
            ? { x: Math.round(pos.x), y: Math.round(pos.y) }
            : findFreeSlot(siblings, { ...layout, nodes: layout.unified_nodes })
          : null;

      const nextGraph: Graph = {
        ...graph,
        updated_at: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
        nodes: [...graph.nodes, newNode],
      };

      const nextNodeRect = {
        x: slot.x,
        y: slot.y,
        width: 260,
        height: 136,
      };
      const nextLayout: Layout = {
        ...layout,
        nodes: {
          ...layout.nodes,
          [id]: nextNodeRect,
        },
        ...(unifiedSlot
          ? {
              unified_nodes: {
                ...layout.unified_nodes,
                [id]: {
                  x: unifiedSlot.x,
                  y: unifiedSlot.y,
                  width: 260,
                  height: 136,
                },
              },
            }
          : {}),
      };

      set({
        graph: nextGraph,
        layout: nextLayout,
        undoStack: nextUndo,
        redoStack: [],
        selectedNodeId: id,
        selectedNodeIds: [id],
        selectedEdgeId: null,
      });
      scheduleSaveGraph();
      scheduleSaveLayout();
      return newNode;
    },

    duplicateNode: (id) => {
      const { graph, layout, undoStack } = get();
      if (!graph || !layout) return null;
      const orig = graph.nodes.find((n) => n.id === id);
      if (!orig) return null;

      const nextUndo = [
        ...undoStack,
        { graph: structuredClone(graph), layout: structuredClone(layout) },
      ].slice(-MAX_UNDO_HISTORY);

      const existingIds = new Set(graph.nodes.map((n) => n.id));
      const newId = slugifyId(`${orig.title} copy`, existingIds);
      const copyNode: BloxdNode = {
        ...structuredClone(orig),
        id: newId,
        title: `${orig.title} (Copy)`,
        spec_file: orig.kind === "sticky" || orig.kind === "image" ? null : `specs/${newId}.md`,
      };

      const origRect = layout.nodes[id] ?? { x: 100, y: 100, width: 260, height: 136 };
      const copyRect = {
        ...origRect,
        x: origRect.x + 40,
        y: origRect.y + 40,
      };
      const origUnified = layout.unified_nodes?.[id];

      set({
        graph: {
          ...graph,
          updated_at: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
          nodes: [...graph.nodes, copyNode],
        },
        layout: {
          ...layout,
          nodes: { ...layout.nodes, [newId]: copyRect },
          ...(layout.unified_nodes && origUnified
            ? {
                unified_nodes: {
                  ...layout.unified_nodes,
                  [newId]: { ...origUnified, x: origUnified.x + 40, y: origUnified.y + 40 },
                },
              }
            : {}),
        },
        undoStack: nextUndo,
        redoStack: [],
        selectedNodeId: newId,
        selectedNodeIds: [newId],
        selectedEdgeId: null,
      });
      scheduleSaveGraph();
      scheduleSaveLayout();
      triggerToast(`Duplicated "${orig.title}"`, "success");
      return copyNode;
    },

    updateNode: (id, patch) => {
      const { graph, layout, undoStack } = get();
      if (!graph || !layout) return;
      const target = graph.nodes.find((n) => n.id === id);
      if (!target) return;

      const effectivePatch: Partial<BloxdNode> = { ...patch };
      const autoGraduating =
        target.staged &&
        patch.status === "done" &&
        patch.staged === undefined;
      if (autoGraduating) {
        effectivePatch.staged = false;
      }

      const nextUndo = [
        ...undoStack,
        { graph: structuredClone(graph), layout: structuredClone(layout) },
      ].slice(-MAX_UNDO_HISTORY);
      const nextGraph: Graph = {
        ...graph,
        updated_at: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
        nodes: graph.nodes.map((n) =>
          n.id === id ? { ...n, ...effectivePatch } : n
        ),
      };
      set({ graph: nextGraph, undoStack: nextUndo, redoStack: [] });
      scheduleSaveGraph();

      if (autoGraduating) {
        void get().autoLayoutMainLayers([target.parent_id ?? null], true);
        triggerToast(`Promoted "${target.title}" to Main`, "success");
      }
      if (patch.linked_files !== undefined || patch.status !== undefined) {
        void get().checkImplementation();
      }
    },

    deleteNode: (id) => {
      get().deleteNodes([id]);
    },

    deleteNodes: (ids) => {
      const { graph, layout, currentParentId, selectedNodeId, selectedNodeIds, inspectedNodeId, undoStack } = get();
      if (!graph || !layout || ids.length === 0) return;
      const nextUndo = [
        ...undoStack,
        { graph: structuredClone(graph), layout: structuredClone(layout) },
      ].slice(-MAX_UNDO_HISTORY);

      const toDelete = new Set<string>();
      for (const id of ids) {
        for (const d of collectDescendants(graph.nodes, id)) {
          toDelete.add(d);
        }
      }
      const removedEdgeIds = new Set(
        graph.edges
          .filter((e) => toDelete.has(e.source) || toDelete.has(e.target))
          .map((e) => e.id)
      );
      const nextNodes = graph.nodes.filter((n) => !toDelete.has(n.id));
      const nextEdges = graph.edges.filter((e) => !removedEdgeIds.has(e.id));

      const nextLayout = pruneLayoutForRemoved(layout, toDelete, removedEdgeIds);
      const nextParent =
        currentParentId && toDelete.has(currentParentId)
          ? null
          : currentParentId;

      set({
        graph: {
          ...graph,
          updated_at: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
          nodes: nextNodes,
          edges: nextEdges,
        },
        layout: nextLayout,
        undoStack: nextUndo,
        redoStack: [],
        currentParentId: nextParent,
        selectedNodeId:
          selectedNodeId && toDelete.has(selectedNodeId)
            ? null
            : selectedNodeId,
        selectedNodeIds: selectedNodeIds.filter((sid) => !toDelete.has(sid)),
        inspectedNodeId:
          inspectedNodeId && toDelete.has(inspectedNodeId)
            ? null
            : inspectedNodeId,
      });
      scheduleSaveGraph();
      scheduleSaveLayout();
    },

    addEdge: ({ source, target, label = null, kind = "dependency" }) => {
      const { graph, layout, undoStack } = get();
      if (!graph || !layout || source === target) return null;

      const duplicate = graph.edges.some(
        (e) => e.source === source && e.target === target
      );
      if (duplicate) return null;

      const nextUndo = [
        ...undoStack,
        { graph: structuredClone(graph), layout: structuredClone(layout) },
      ].slice(-MAX_UNDO_HISTORY);
      const existingIds = new Set(graph.edges.map((e) => e.id));
      const id = slugifyId(`e-${source}-${target}`, existingIds);
      const newEdge: BloxdEdge = { id, source, target, label, kind };

      set({
        graph: {
          ...graph,
          updated_at: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
          edges: [...graph.edges, newEdge],
        },
        undoStack: nextUndo,
        redoStack: [],
      });
      scheduleSaveGraph();
      return newEdge;
    },

    updateEdge: (id, patch) => {
      const { graph, layout, undoStack } = get();
      if (!graph || !layout) return;
      const nextUndo = [
        ...undoStack,
        { graph: structuredClone(graph), layout: structuredClone(layout) },
      ].slice(-MAX_UNDO_HISTORY);
      set({
        graph: {
          ...graph,
          updated_at: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
          edges: graph.edges.map((e) => (e.id === id ? { ...e, ...patch } : e)),
        },
        undoStack: nextUndo,
        redoStack: [],
      });
      scheduleSaveGraph();
    },

    deleteEdge: (id) => {
      const { graph, layout, selectedEdgeId, undoStack } = get();
      if (!graph || !layout) return;
      if (!graph.edges.some((e) => e.id === id)) return;
      const nextUndo = [
        ...undoStack,
        { graph: structuredClone(graph), layout: structuredClone(layout) },
      ].slice(-MAX_UNDO_HISTORY);
      const nextEdgeLabels = { ...(layout.edge_labels ?? {}) };
      const nextUnifiedLabels = { ...(layout.unified_edge_labels ?? {}) };
      const nextEdgeRoutes = { ...(layout.edge_routes ?? {}) };
      const nextUnifiedRoutes = { ...(layout.unified_edge_routes ?? {}) };
      delete nextEdgeLabels[id];
      delete nextUnifiedLabels[id];
      delete nextEdgeRoutes[id];
      delete nextUnifiedRoutes[id];

      set({
        graph: {
          ...graph,
          updated_at: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
          edges: graph.edges.filter((e) => e.id !== id),
        },
        layout: {
          ...layout,
          edge_labels: nextEdgeLabels,
          unified_edge_labels: nextUnifiedLabels,
          edge_routes: nextEdgeRoutes,
          unified_edge_routes: nextUnifiedRoutes,
        },
        undoStack: nextUndo,
        redoStack: [],
        selectedEdgeId: selectedEdgeId === id ? null : selectedEdgeId,
      });
      scheduleSaveGraph();
      scheduleSaveLayout();
    },

    acceptNodeProposal: (id) => {
      const { graph, layout, undoStack } = get();
      if (!graph || !layout) return;
      const target = graph.nodes.find((n) => n.id === id && n.proposed);
      if (!target) return;
      const nextUndo = [
        ...undoStack,
        { graph: structuredClone(graph), layout: structuredClone(layout) },
      ].slice(-MAX_UNDO_HISTORY);
      const goesToMain = target.status === "done";
      set({
        graph: {
          ...graph,
          updated_at: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
          nodes: graph.nodes.map((n) =>
            n.id === id
              ? {
                  ...n,
                  proposed: false,
                  staged: !goesToMain,
                  proposal_note: null,
                }
              : n
          ),
        },
        undoStack: nextUndo,
        redoStack: [],
      });
      scheduleSaveGraph();
      void get().checkImplementation();
      if (goesToMain) {
        void get().autoLayoutMainLayers([target.parent_id ?? null], true);
        triggerToast(`Accepted "${target.title}" onto Main`, "success");
      } else {
        triggerToast(
          `Accepted "${target.title}" into Staging (stays in Proposals until coded)`,
          "success"
        );
      }
    },

    rejectNodeProposal: (id) => {
      const { graph, layout, undoStack, selectedNodeId, inspectedNodeId } = get();
      if (!graph || !layout) return;
      if (!graph.nodes.some((n) => n.id === id && n.proposed)) return;
      const nextUndo = [
        ...undoStack,
        { graph: structuredClone(graph), layout: structuredClone(layout) },
      ].slice(-MAX_UNDO_HISTORY);

      const toDelete = collectDescendants(graph.nodes, id);
      const removedEdgeIds = new Set(
        graph.edges
          .filter((e) => toDelete.has(e.source) || toDelete.has(e.target))
          .map((e) => e.id)
      );
      const nextLayout = pruneLayoutForRemoved(layout, toDelete, removedEdgeIds);
      set({
        graph: {
          ...graph,
          updated_at: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
          nodes: graph.nodes.filter((n) => !toDelete.has(n.id)),
          edges: graph.edges.filter((e) => !removedEdgeIds.has(e.id)),
        },
        layout: nextLayout,
        undoStack: nextUndo,
        redoStack: [],
        selectedNodeId: selectedNodeId && toDelete.has(selectedNodeId) ? null : selectedNodeId,
        inspectedNodeId: inspectedNodeId && toDelete.has(inspectedNodeId) ? null : inspectedNodeId,
      });
      scheduleSaveGraph();
      scheduleSaveLayout();
      triggerToast(`Rejected node "${id}"`, "info");
    },

    acceptEdgeProposal: (id) => {
      const { graph, layout, undoStack } = get();
      if (!graph || !layout) return;
      if (!graph.edges.some((e) => e.id === id && e.proposed)) return;
      const nextUndo = [
        ...undoStack,
        { graph: structuredClone(graph), layout: structuredClone(layout) },
      ].slice(-MAX_UNDO_HISTORY);
      set({
        graph: {
          ...graph,
          updated_at: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
          edges: graph.edges.map((e) =>
            e.id === id ? { ...e, proposed: false, proposal_note: null } : e
          ),
        },
        undoStack: nextUndo,
        redoStack: [],
      });
      scheduleSaveGraph();
      triggerToast("Accepted proposed edge", "success");
    },

    rejectEdgeProposal: (id) => {
      const { graph, layout, undoStack, selectedEdgeId } = get();
      if (!graph || !layout) return;
      if (!graph.edges.some((e) => e.id === id && e.proposed)) return;
      const nextUndo = [
        ...undoStack,
        { graph: structuredClone(graph), layout: structuredClone(layout) },
      ].slice(-MAX_UNDO_HISTORY);
      const nextLayout = pruneLayoutForRemoved(layout, new Set(), new Set([id]));
      set({
        graph: {
          ...graph,
          updated_at: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
          edges: graph.edges.filter((e) => e.id !== id),
        },
        layout: nextLayout,
        undoStack: nextUndo,
        redoStack: [],
        selectedEdgeId: selectedEdgeId === id ? null : selectedEdgeId,
      });
      scheduleSaveGraph();
      scheduleSaveLayout();
      triggerToast("Rejected proposed edge", "info");
    },

    acceptAllProposals: () => {
      const { graph, layout, undoStack } = get();
      if (!graph || !layout) return;
      const proposedNodes = graph.nodes.filter((n) => n.proposed);
      const count =
        proposedNodes.length + graph.edges.filter((e) => e.proposed).length;
      if (count === 0) return;
      const promotedParents = proposedNodes
        .filter((n) => n.status === "done")
        .map((n) => n.parent_id ?? null);
      const nextUndo = [
        ...undoStack,
        { graph: structuredClone(graph), layout: structuredClone(layout) },
      ].slice(-MAX_UNDO_HISTORY);
      set({
        graph: {
          ...graph,
          updated_at: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
          nodes: graph.nodes.map((n) =>
            n.proposed
              ? {
                  ...n,
                  proposed: false,
                  staged: n.status !== "done",
                  proposal_note: null,
                }
              : n
          ),
          edges: graph.edges.map((e) =>
            e.proposed ? { ...e, proposed: false, proposal_note: null } : e
          ),
        },
        undoStack: nextUndo,
        redoStack: [],
      });
      scheduleSaveGraph();
      void get().checkImplementation();
      if (promotedParents.length > 0) {
        void get().autoLayoutMainLayers(promotedParents, true);
      }
      triggerToast(`Accepted ${count} proposal(s) into Staging`, "success");
    },

    promoteNodeToMain: (id) => {
      const { graph, layout, undoStack } = get();
      if (!graph || !layout) return;
      const target = graph.nodes.find((n) => n.id === id && (n.staged || n.proposed));
      if (!target) return;
      const nextUndo = [
        ...undoStack,
        { graph: structuredClone(graph), layout: structuredClone(layout) },
      ].slice(-MAX_UNDO_HISTORY);
      set({
        graph: {
          ...graph,
          updated_at: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
          nodes: graph.nodes.map((n) =>
            n.id === id
              ? { ...n, proposed: false, staged: false, proposal_note: null }
              : n
          ),
        },
        undoStack: nextUndo,
        redoStack: [],
      });
      scheduleSaveGraph();
      void get().checkImplementation();
      void get().autoLayoutMainLayers([target.parent_id ?? null], true);
      triggerToast(`Promoted "${target.title}" to Main canvas`, "success");
    },

    promoteCodedNodes: () => {
      const { graph, layout, implReport, undoStack } = get();
      if (!graph || !layout) return 0;
      const readyNodes = graph.nodes.filter(
        (n) =>
          n.staged &&
          !n.proposed &&
          (n.status === "done" || Boolean(implReport?.nodes[n.id]?.ready_to_promote))
      );
      if (readyNodes.length === 0) {
        triggerToast("No staged nodes are ready (100% or done) yet", "info");
        return 0;
      }
      const readyIds = new Set(readyNodes.map((n) => n.id));
      const nextUndo = [
        ...undoStack,
        { graph: structuredClone(graph), layout: structuredClone(layout) },
      ].slice(-MAX_UNDO_HISTORY);
      set({
        graph: {
          ...graph,
          updated_at: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
          nodes: graph.nodes.map((n) =>
            readyIds.has(n.id)
              ? { ...n, proposed: false, proposal_note: null, staged: false, status: "done" }
              : n
          ),
        },
        undoStack: nextUndo,
        redoStack: [],
      });
      scheduleSaveGraph();
      void get().checkImplementation();
      void get().autoLayoutMainLayers(
        readyNodes.map((n) => n.parent_id ?? null),
        true
      );
      triggerToast(`Promoted ${readyNodes.length} coded node(s) to Main`, "success");
      return readyNodes.length;
    },

    stageNodeToProposals: (id) => {
      const { graph, layout, undoStack, currentParentId } = get();
      if (!graph || !layout) return;
      const target = graph.nodes.find((n) => n.id === id);
      if (
        !target ||
        target.staged ||
        target.proposed ||
        target.kind === "sticky" ||
        target.kind === "image"
      ) {
        return;
      }
      const nextUndo = [
        ...undoStack,
        { graph: structuredClone(graph), layout: structuredClone(layout) },
      ].slice(-MAX_UNDO_HISTORY);
      const resetParent =
        currentParentId === id ||
        (currentParentId !== null &&
          collectDescendants(graph.nodes, id).has(currentParentId));
      set({
        graph: {
          ...graph,
          updated_at: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
          nodes: graph.nodes.map((n) =>
            n.id === id ? { ...n, staged: true } : n
          ),
        },
        ...(resetParent ? { currentParentId: null } : {}),
        undoStack: nextUndo,
        redoStack: [],
      });
      scheduleSaveGraph();
      void get().checkImplementation();
      void get().autoLayoutMainLayers([target.parent_id ?? null], true);
      triggerToast(`Moved "${target.title}" to Proposals Staging`, "info");
    },

    rejectAllProposals: () => {
      const { graph, layout, undoStack, selectedNodeId, inspectedNodeId, selectedEdgeId } = get();
      if (!graph || !layout) return;
      const proposedRoots = graph.nodes.filter((n) => n.proposed).map((n) => n.id);
      const toDelete = new Set<string>();
      for (const pid of proposedRoots) {
        for (const did of collectDescendants(graph.nodes, pid)) {
          toDelete.add(did);
        }
      }
      const removedEdgeIds = new Set(
        graph.edges
          .filter((e) => e.proposed || toDelete.has(e.source) || toDelete.has(e.target))
          .map((e) => e.id)
      );
      const count = toDelete.size + graph.edges.filter((e) => e.proposed).length;
      if (count === 0) return;

      const nextUndo = [
        ...undoStack,
        { graph: structuredClone(graph), layout: structuredClone(layout) },
      ].slice(-MAX_UNDO_HISTORY);
      const nextLayout = pruneLayoutForRemoved(layout, toDelete, removedEdgeIds);
      set({
        graph: {
          ...graph,
          updated_at: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
          nodes: graph.nodes.filter((n) => !toDelete.has(n.id)),
          edges: graph.edges.filter((e) => !removedEdgeIds.has(e.id)),
        },
        layout: nextLayout,
        undoStack: nextUndo,
        redoStack: [],
        selectedNodeId: selectedNodeId && toDelete.has(selectedNodeId) ? null : selectedNodeId,
        inspectedNodeId: inspectedNodeId && toDelete.has(inspectedNodeId) ? null : inspectedNodeId,
        selectedEdgeId: selectedEdgeId && removedEdgeIds.has(selectedEdgeId) ? null : selectedEdgeId,
      });
      scheduleSaveGraph();
      scheduleSaveLayout();
      triggerToast(`Rejected ${count} proposal(s)`, "info");
    },

    updateNodeLayout: (id, patch) => {
      const { graph, layout, viewMode, undoStack } = get();
      if (!graph || !layout) return;
      const isUnified = viewMode === "unified";
      const activeNodes = isUnified
        ? { ...layout.nodes, ...(layout.unified_nodes ?? {}) }
        : layout.nodes;

      const current = activeNodes[id] ?? {
        x: 100,
        y: 100,
        width: 260,
        height: 136,
      };
      if (
        (patch.x === undefined || patch.x === current.x) &&
        (patch.y === undefined || patch.y === current.y) &&
        (patch.width === undefined || patch.width === current.width) &&
        (patch.height === undefined || patch.height === current.height)
      ) {
        return;
      }
      const nextUndo = [
        ...undoStack,
        { graph: structuredClone(graph), layout: structuredClone(layout) },
      ].slice(-MAX_UNDO_HISTORY);

      const updatedEntry = { ...current, ...patch };
      if (isUnified) {
        const nextRoutes = invalidateRoutesForNode(
          layout.unified_edge_routes,
          graph,
          id,
          true
        );
        set({
          layout: {
            ...layout,
            unified_nodes: {
              ...activeNodes,
              [id]: updatedEntry,
            },
            unified_edge_routes: nextRoutes,
          },
          undoStack: nextUndo,
          redoStack: [],
        });
      } else {
        const nextRoutes = invalidateRoutesForNode(
          layout.edge_routes,
          graph,
          id,
          false
        );
        set({
          layout: {
            ...layout,
            nodes: {
              ...layout.nodes,
              [id]: updatedEntry,
            },
            edge_routes: nextRoutes,
          },
          undoStack: nextUndo,
          redoStack: [],
        });
      }
      scheduleSaveLayout();
    },

    updateEdgeLabelOffset: (edgeId, offset) => {
      const { layout, viewMode } = get();
      if (!layout) return;
      const isUnified = viewMode === "unified";
      const nextLabels = {
        ...((isUnified ? layout.unified_edge_labels : layout.edge_labels) ?? {}),
      };
      if (offset === null) {
        delete nextLabels[edgeId];
      } else {
        nextLabels[edgeId] = {
          x: Math.round(offset.x),
          y: Math.round(offset.y),
        };
      }
      set({
        layout: {
          ...layout,
          ...(isUnified
            ? { unified_edge_labels: nextLabels }
            : { edge_labels: nextLabels }),
        },
      });
      scheduleSaveLayout();
    },

    updateViewport: (layerKey, viewport) => {
      const { layout } = get();
      if (!layout) return;
      const prev = layout.viewports[layerKey];
      if (
        prev &&
        Math.abs(prev.x - viewport.x) < 0.5 &&
        Math.abs(prev.y - viewport.y) < 0.5 &&
        Math.abs(prev.zoom - viewport.zoom) < 0.005
      ) {
        return;
      }
      set({
        layout: {
          ...layout,
          viewports: {
            ...layout.viewports,
            [layerKey]: viewport,
          },
        },
      });
      scheduleSaveLayout();
    },

    autoLayoutMainLayers: async (parentIds, includeUnified = true) => {
      const { graph, layout, layoutDirection, viewMode, undoStack } = get();
      if (!graph || !layout) return;

      const myGen = ++autoLayoutGen;
      const initialUndoLen = undoStack.length;
      const initialUpdatedAt = graph.updated_at;

      const mainNodes = graph.nodes.filter(isMainVisibleNode);
      const mainIds = new Set(mainNodes.map((n) => n.id));
      const mainEdges = graph.edges.filter(
        (e) => mainIds.has(e.source) && mainIds.has(e.target)
      );

      const computedNodePositions: Record<string, { x: number; y: number }> = {};
      const computedRoutes: Record<string, EdgeRoute> = {};
      const clearedRouteIds = new Set<string>();
      const clearedVisibleIds = new Set<string>();

      const uniqueParents = [...new Set(parentIds.map((p) => p ?? null))];
      for (const pid of uniqueParents) {
        const layerNodes = mainNodes.filter(
          (n) => (n.parent_id ?? null) === pid
        );
        if (layerNodes.length === 0) continue;

        const visibleIds = new Set(layerNodes.map((n) => n.id));
        const layoutEdges = buildLayerEdgesForElk(mainNodes, mainEdges, visibleIds);

        const seedLayout: Record<string, NodeLayout> = { ...layout.nodes };
        for (const [id, pos] of Object.entries(computedNodePositions)) {
          const prev = seedLayout[id] ?? { x: pos.x, y: pos.y, width: 260, height: 136 };
          seedLayout[id] = { ...prev, x: pos.x, y: pos.y };
        }

        try {
          const elkResult = await computeElkLayout(
            layerNodes,
            layoutEdges,
            layoutDirection,
            seedLayout,
            pid === null ? 60 : 112
          );
          for (const vid of visibleIds) clearedVisibleIds.add(vid);
          for (const e of layoutEdges) clearedRouteIds.add(e.id);
          for (const [id, pos] of Object.entries(elkResult.nodePositions)) {
            computedNodePositions[id] = pos;
          }
          for (const [eid, route] of Object.entries(elkResult.edgeRoutes)) {
            computedRoutes[eid] = route;
          }
        } catch {
          const positions = computeFallbackGridLayout(
            layerNodes,
            layoutDirection,
            pid === null ? 60 : 112,
            undefined,
            seedLayout
          );
          for (const [id, pos] of Object.entries(positions)) {
            computedNodePositions[id] = pos;
          }
        }
      }

      if (myGen !== autoLayoutGen) return;

      let nextUnifiedNodes: Record<string, NodeLayout> | undefined;
      let nextUnifiedRoutes: Record<string, EdgeRoute> | undefined;

      const hasUnified =
        (layout.unified_nodes && Object.keys(layout.unified_nodes).length > 0) ||
        viewMode === "unified";

      if (includeUnified && hasUnified) {
        const seeded: Record<string, NodeLayout> = {
          ...layout.nodes,
          ...(layout.unified_nodes ?? {}),
        };
        for (const [id, pos] of Object.entries(computedNodePositions)) {
          const prev = seeded[id] ?? { x: pos.x, y: pos.y, width: 260, height: 136 };
          seeded[id] = { ...prev, x: pos.x, y: pos.y };
        }
        try {
          const elkResult = await computeElkHierarchicalLayout(
            mainNodes,
            mainEdges,
            layoutDirection,
            seeded
          );
          for (const [id, pos] of Object.entries(elkResult.nodePositions)) {
            const prev = seeded[id] ?? {
              x: pos.x,
              y: pos.y,
              width: 260,
              height: 136,
            };
            seeded[id] = { ...prev, x: pos.x, y: pos.y };
          }
          nextUnifiedNodes = seeded;
          nextUnifiedRoutes = elkResult.edgeRoutes;
        } catch {
          nextUnifiedNodes = seeded;
        }
      }

      // Discard if superseded by another layout, an undo/redo, or another graph mutation
      const stateNow = get();
      if (
        myGen !== autoLayoutGen ||
        !stateNow.layout ||
        stateNow.undoStack.length !== initialUndoLen ||
        stateNow.graph?.updated_at !== initialUpdatedAt
      ) {
        return;
      }

      const freshLayout = stateNow.layout;
      const mergedNodes = { ...freshLayout.nodes };
      for (const [id, pos] of Object.entries(computedNodePositions)) {
        const prev = mergedNodes[id] ?? {
          x: pos.x,
          y: pos.y,
          width: 260,
          height: 136,
        };
        mergedNodes[id] = { ...prev, x: pos.x, y: pos.y };
      }

      const mergedRoutes = { ...(freshLayout.edge_routes ?? {}) };
      const mergedLabels = { ...(freshLayout.edge_labels ?? {}) };
      for (const eid of clearedRouteIds) {
        delete mergedRoutes[eid];
        delete mergedLabels[eid];
      }
      for (const k of Object.keys(mergedRoutes)) {
        if (k.startsWith("rollup-")) {
          const [s, t] = k.slice("rollup-".length).split("->");
          if (clearedVisibleIds.has(s) && clearedVisibleIds.has(t)) {
            delete mergedRoutes[k];
          }
        }
      }
      for (const k of Object.keys(mergedLabels)) {
        if (k.startsWith("rollup-")) {
          const [s, t] = k.slice("rollup-".length).split("->");
          if (clearedVisibleIds.has(s) && clearedVisibleIds.has(t)) {
            delete mergedLabels[k];
          }
        }
      }
      for (const [eid, route] of Object.entries(computedRoutes)) {
        mergedRoutes[eid] = route;
      }

      const mergedUnifiedNodes =
        nextUnifiedNodes !== undefined
          ? { ...(freshLayout.unified_nodes ?? {}), ...nextUnifiedNodes }
          : undefined;
      const mergedUnifiedLabels =
        nextUnifiedRoutes !== undefined
          ? Object.fromEntries(
              Object.entries(freshLayout.unified_edge_labels ?? {}).filter(
                ([eid]) => !(eid in nextUnifiedRoutes!)
              )
            )
          : undefined;

      set({
        layout: {
          ...freshLayout,
          nodes: mergedNodes,
          edge_routes: mergedRoutes,
          edge_labels: mergedLabels,
          ...(mergedUnifiedNodes !== undefined
            ? { unified_nodes: mergedUnifiedNodes }
            : {}),
          ...(nextUnifiedRoutes !== undefined
            ? { unified_edge_routes: nextUnifiedRoutes }
            : {}),
          ...(mergedUnifiedLabels !== undefined
            ? { unified_edge_labels: mergedUnifiedLabels }
            : {}),
        },
      });
      scheduleSaveLayout();
    },

    autoLayoutCurrentLayer: async (direction) => {
      const { graph, layout, currentParentId, viewMode, layoutDirection, undoStack } =
        get();
      if (!graph || !layout) return;

      const dir = direction ?? layoutDirection;
      if (viewMode === "proposals") {
        set({ layoutDirection: dir });
        triggerToast(`Proposals auto-layout set to ${dir}`, "info");
        return;
      }

      const mainNodes = graph.nodes.filter(isMainVisibleNode);
      const mainIds = new Set(mainNodes.map((n) => n.id));
      const mainEdges = graph.edges.filter(
        (e) => mainIds.has(e.source) && mainIds.has(e.target)
      );

      const nextUndo = [
        ...undoStack,
        { graph: structuredClone(graph), layout: structuredClone(layout) },
      ].slice(-MAX_UNDO_HISTORY);

      if (viewMode === "nested") {
        const layerNodes = mainNodes.filter(
          (n) => (n.parent_id ?? null) === currentParentId
        );
        if (layerNodes.length === 0) return;

        const nextNodesLayout = { ...layout.nodes };
        const visibleIds = new Set(layerNodes.map((n) => n.id));
        const layoutEdges = buildLayerEdgesForElk(mainNodes, mainEdges, visibleIds);

        // Clear routes & label overrides only for the current Nested layer
        const layerEdgeIds = new Set(layoutEdges.map((e) => e.id));
        const nextEdgeRoutes = { ...(layout.edge_routes ?? {}) };
        const nextEdgeLabels = { ...(layout.edge_labels ?? {}) };
        for (const eid of layerEdgeIds) {
          delete nextEdgeRoutes[eid];
          delete nextEdgeLabels[eid];
        }
        for (const k of Object.keys(nextEdgeRoutes)) {
          if (k.startsWith("rollup-")) {
            const [s, t] = k.slice("rollup-".length).split("->");
            if (visibleIds.has(s) && visibleIds.has(t)) delete nextEdgeRoutes[k];
          }
        }

        try {
          const elkResult = await computeElkLayout(
            layerNodes,
            layoutEdges,
            dir,
            nextNodesLayout
          );
          for (const [id, pos] of Object.entries(elkResult.nodePositions)) {
            const prev = nextNodesLayout[id] ?? {
              x: pos.x,
              y: pos.y,
              width: 260,
              height: 136,
            };
            nextNodesLayout[id] = { ...prev, x: pos.x, y: pos.y };
          }
          for (const [eid, route] of Object.entries(elkResult.edgeRoutes)) {
            nextEdgeRoutes[eid] = route;
          }
        } catch (err) {
          console.warn("ELK layout failed, falling back to grid:", err);
          const positions = computeFallbackGridLayout(
            layerNodes,
            dir,
            60,
            undefined,
            nextNodesLayout
          );
          for (const [id, pos] of Object.entries(positions)) {
            const prev = nextNodesLayout[id] ?? {
              x: pos.x,
              y: pos.y,
              width: 260,
              height: 136,
            };
            nextNodesLayout[id] = { ...prev, x: pos.x, y: pos.y };
          }
        }

        set({
          layoutDirection: dir,
          layout: {
            ...layout,
            nodes: nextNodesLayout,
            edge_labels: nextEdgeLabels,
            edge_routes: nextEdgeRoutes,
          },
          undoStack: nextUndo,
          redoStack: [],
        });
      } else {
        // Unified mode: isolate positions, routes, and labels cleanly from Nested mode
        const nextUnifiedNodes = {
          ...layout.nodes,
          ...(layout.unified_nodes ?? {}),
        };
        let nextUnifiedRoutes: Record<string, EdgeRoute> = {};

        try {
          const elkResult = await computeElkHierarchicalLayout(
            mainNodes,
            mainEdges,
            dir,
            nextUnifiedNodes
          );
          for (const [id, pos] of Object.entries(elkResult.nodePositions)) {
            const prev = nextUnifiedNodes[id] ?? {
              x: pos.x,
              y: pos.y,
              width: 260,
              height: 136,
            };
            nextUnifiedNodes[id] = { ...prev, x: pos.x, y: pos.y };
          }
          nextUnifiedRoutes = elkResult.edgeRoutes;
        } catch (err) {
          console.warn("ELK hierarchical layout failed, falling back:", err);
          const byId = new Map(mainNodes.map((n) => [n.id, n]));
          const depthOf = (id: string, seen = new Set<string>()): number => {
            if (seen.has(id)) return 0;
            seen.add(id);
            const n = byId.get(id);
            return n?.parent_id && byId.has(n.parent_id)
              ? 1 + depthOf(n.parent_id, seen)
              : 0;
          };
          const groupsByParent = new Map<string | null, BloxdNode[]>();
          for (const n of mainNodes) {
            const key = n.parent_id ?? null;
            const list = groupsByParent.get(key) ?? [];
            list.push(n);
            groupsByParent.set(key, list);
          }
          const parentKeys = [...groupsByParent.keys()].sort((a, b) => {
            const da = a === null ? -1 : depthOf(a);
            const db = b === null ? -1 : depthOf(b);
            return db - da;
          });
          for (const parentKey of parentKeys) {
            const layerNodes = groupsByParent.get(parentKey) ?? [];
            const containerSizes =
              parentKey === null
                ? computeUnifiedContainerSizes(mainNodes, nextUnifiedNodes)
                : undefined;
            const positions = computeFallbackGridLayout(
              layerNodes,
              dir,
              parentKey === null ? 50 : 112,
              containerSizes,
              nextUnifiedNodes
            );
            for (const [id, pos] of Object.entries(positions)) {
              const prev = nextUnifiedNodes[id] ?? {
                x: pos.x,
                y: pos.y,
                width: 260,
                height: 136,
              };
              nextUnifiedNodes[id] = { ...prev, x: pos.x, y: pos.y };
            }
          }
        }

        set({
          layoutDirection: dir,
          layout: {
            ...layout,
            unified_nodes: nextUnifiedNodes,
            unified_edge_labels: {},
            unified_edge_routes: nextUnifiedRoutes,
          },
          undoStack: nextUndo,
          redoStack: [],
        });
      }

      scheduleSaveLayout();
      triggerToast(`Auto-layout applied (${dir})`, "info");
    },

    ensureLayerLayout: (parentId) => {
      const { graph, layout, layoutDirection } = get();
      if (!graph || !layout) return;

      const mainNodes = graph.nodes.filter(isMainVisibleNode);
      const mainIds = new Set(mainNodes.map((n) => n.id));
      const mainEdges = graph.edges.filter(
        (e) => mainIds.has(e.source) && mainIds.has(e.target)
      );
      const layerNodes = mainNodes.filter(
        (n) => (n.parent_id ?? null) === parentId
      );
      if (layerNodes.length === 0) return;

      const missing = layerNodes.filter((n) => !layout.nodes[n.id]);
      if (missing.length === 0) return;

      const nextNodesLayout = { ...layout.nodes };
      const positions = computeFallbackGridLayout(
        layerNodes,
        layoutDirection,
        parentId === null ? 60 : 112,
        undefined,
        nextNodesLayout
      );
      for (const n of missing) {
        const pos = positions[n.id];
        if (pos) {
          nextNodesLayout[n.id] = {
            x: pos.x,
            y: pos.y,
            width: 260,
            height: 136,
          };
        }
      }

      set({
        layout: {
          ...layout,
          nodes: nextNodesLayout,
        },
      });
      scheduleSaveLayout();

      const visibleIds = new Set(layerNodes.map((n) => n.id));
      const layoutEdges = buildLayerEdgesForElk(mainNodes, mainEdges, visibleIds);
      computeElkLayout(
        layerNodes,
        layoutEdges,
        layoutDirection,
        nextNodesLayout,
        parentId === null ? 60 : 112
      )
        .then((elkResult) => {
          const curLayout = get().layout;
          if (!curLayout) return;
          const refined = { ...curLayout.nodes };
          const refinedRoutes = { ...(curLayout.edge_routes ?? {}) };
          for (const [id, pos] of Object.entries(elkResult.nodePositions)) {
            const prev = refined[id] ?? { x: pos.x, y: pos.y, width: 260, height: 136 };
            refined[id] = { ...prev, x: pos.x, y: pos.y };
          }
          for (const [eid, route] of Object.entries(elkResult.edgeRoutes)) {
            refinedRoutes[eid] = route;
          }
          set({
            layout: { ...curLayout, nodes: refined, edge_routes: refinedRoutes },
          });
          scheduleSaveLayout();
        })
        .catch(() => {
          // Keep grid fallback
        });
    },

    ensureUnifiedMissingNodes: () => {
      const { graph, layout } = get();
      if (!graph || !layout) return;
      const existing = layout.unified_nodes ?? {};
      const mainNodes = graph.nodes.filter(isMainVisibleNode);
      const missing = mainNodes.filter((n) => !existing[n.id]);
      if (missing.length === 0) return;

      void get().autoLayoutMainLayers([], true);
    },

    copyNodeContext: async (nodeId) => {
      try {
        const markdown = await commands.exportNodeContext(nodeId);
        await navigator.clipboard.writeText(markdown);
        triggerToast(`Copied scoped context for "${nodeId}"`, "success");
      } catch (err) {
        triggerToast(
          err instanceof Error ? err.message : "Failed to export context",
          "error"
        );
      }
    },
  };
});
