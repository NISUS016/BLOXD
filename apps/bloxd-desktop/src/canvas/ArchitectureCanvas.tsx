import { RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  applyNodeChanges,
  Background,
  BackgroundVariant,
  Connection,
  ConnectionMode,
  ControlButton,
  Controls,
  Edge,
  getBezierPath,
  MarkerType,
  MiniMap,
  Node,
  NodeChange,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  Viewport,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";

import { BloxdNode as BloxdNodeModel, EdgeKind, Status } from "../bindings";
import { ActivityFeed, isFocusRecent } from "../components/ActivityFeed";
import { RadialIcons } from "../components/RadialIcons";
import { RadialMenu, RadialMenuItem } from "../components/RadialMenu";
import { useProjectStore, WireStyle } from "../store/useProjectStore";
import { BloxdEdge } from "./BloxdEdge";
import {
  BloxdFlowNodeData,
  BloxdNode,
  ExternalEdgeRef,
} from "./BloxdNode";
import { MoodboardFlowNodeData, MoodboardNode } from "./MoodboardNode";
import { computeUnifiedContainerSizes } from "./layout";

const nodeTypes = { bloxd: BloxdNode, moodboard: MoodboardNode };
const edgeTypes = { bloxd: BloxdEdge };

function topologicalSortNodes(nodes: BloxdNodeModel[]): BloxdNodeModel[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const depthCache = new Map<string, number>();

  const getDepth = (id: string, visiting = new Set<string>()): number => {
    if (depthCache.has(id)) return depthCache.get(id)!;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    const node = byId.get(id);
    const d =
      node?.parent_id && byId.has(node.parent_id)
        ? 1 + getDepth(node.parent_id, visiting)
        : 0;
    depthCache.set(id, d);
    return d;
  };

  return [...nodes].sort((a, b) => getDepth(a.id) - getDepth(b.id));
}

type RadialContextState =
  | { kind: "pane"; x: number; y: number; flowPos: { x: number; y: number } }
  | { kind: "node"; x: number; y: number; nodeId: string }
  | { kind: "selection"; x: number; y: number; nodeIds: string[] }
  | { kind: "edge"; x: number; y: number; edgeId: string };

interface EdgeLabelEditState {
  edgeId: string;
  x: number;
  y: number;
  value: string;
}

const STATUS_CYCLE: Status[] = ["planned", "in_progress", "blocked", "done"];
const EDGE_KIND_CYCLE: EdgeKind[] = ["dependency", "data_flow", "sequence", "triggers"];
const STICKY_COLOR_CYCLE = ["amber", "sky", "emerald", "rose", "violet"];

type BloxdCursorMode =
  | "grabbing"
  | "crosshair"
  | "ew-resize"
  | "ns-resize"
  | "nwse-resize"
  | "nesw-resize"
  | "move"
  | null;

function setActiveBodyCursor(cursor: BloxdCursorMode) {
  if (typeof document === "undefined") return;
  if (cursor) {
    document.body.dataset.bloxdCursor = cursor;
  } else {
    delete document.body.dataset.bloxdCursor;
  }
}

function PlacementOverlay({
  containerRef,
}: {
  containerRef: RefObject<HTMLDivElement | null>;
}) {
  const {
    placementMode,
    placementCursor,
    snapToGrid,
    viewMode,
    currentParentId,
    addNode,
    addStickyNode,
    cancelPlacement,
    setInlineEditNodeId,
  } = useProjectStore();
  const { screenToFlowPosition, flowToScreenPosition, getZoom } = useReactFlow();
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(
    placementCursor
  );

  useEffect(() => {
    setCursor(placementCursor);
  }, [placementCursor, placementMode]);

  useEffect(() => {
    if (!placementMode) return;
    const onMove = (e: MouseEvent) => {
      setCursor({ x: e.clientX, y: e.clientY });
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        cancelPlacement();
      }
    };
    window.addEventListener("mousemove", onMove, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("mousemove", onMove, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [placementMode, cancelPlacement]);

  if (!placementMode) return null;

  const width = placementMode === "sticky" ? 240 : 260;
  const height = placementMode === "sticky" ? 168 : 136;

  const computeSnappedPos = (clientX: number, clientY: number) => {
    const flowPt = screenToFlowPosition({ x: clientX, y: clientY });
    const rawX = flowPt.x - width / 2;
    const rawY = flowPt.y - height / 2;
    return snapToGrid
      ? { x: Math.round(rawX / 20) * 20, y: Math.round(rawY / 20) * 20 }
      : { x: Math.round(rawX), y: Math.round(rawY) };
  };

  let ghost: { left: number; top: number; zoom: number; fx: number; fy: number } | null =
    null;
  if (cursor && containerRef.current) {
    const rect = containerRef.current.getBoundingClientRect();
    if (cursor.y >= rect.top - 12 && cursor.x >= rect.left - 12) {
      const { x: fx, y: fy } = computeSnappedPos(cursor.x, cursor.y);
      const screenOrigin = flowToScreenPosition({ x: fx, y: fy });
      const zoom = getZoom() || 1;
      ghost = {
        left: screenOrigin.x - rect.left,
        top: screenOrigin.y - rect.top,
        zoom,
        fx,
        fy,
      };
    }
  }

  return (
    <div
      className="absolute inset-0 z-40 cursor-crosshair overflow-hidden"
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        cancelPlacement();
      }}
      onMouseDown={(e) => {
        if (e.button === 2) {
          e.preventDefault();
          cancelPlacement();
          return;
        }
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        const pos = computeSnappedPos(e.clientX, e.clientY);
        if (placementMode === "sticky") {
          const created = addStickyNode(pos);
          cancelPlacement();
          if (created) setInlineEditNodeId(created.id);
        } else {
          const created = addNode({
            title: "New Module",
            kind: "module",
            parentId: viewMode === "nested" ? currentParentId : null,
            pos,
          });
          cancelPlacement();
          if (created) setInlineEditNodeId(created.id);
        }
      }}
    >
      <div className="pointer-events-none absolute left-1/2 top-3 flex -translate-x-1/2 items-center gap-2 rounded-full border border-blue-500/45 bg-slate-900/90 px-3.5 py-1 text-[11px] font-medium text-slate-200 shadow-xl backdrop-blur-md">
        <span
          className={`h-2 w-2 rounded-full ${
            placementMode === "sticky" ? "bg-amber-400" : "bg-blue-400"
          }`}
        />
        <span>
          Click canvas to place{" "}
          {placementMode === "sticky" ? "Sticky Note" : "Node"} & edit inline
        </span>
        <span className="text-slate-500">· Right-click / Esc to cancel</span>
      </div>

      {ghost && (
        <div
          style={{
            left: ghost.left,
            top: ghost.top,
            width: width * ghost.zoom,
            height: height * ghost.zoom,
          }}
          className="pointer-events-none absolute"
        >
          <div
            style={{
              width,
              height,
              transform: `scale(${ghost.zoom})`,
              transformOrigin: "top left",
            }}
            className={`flex flex-col justify-between rounded-xl border-2 border-dashed p-3 shadow-2xl backdrop-blur-sm ${
              placementMode === "sticky"
                ? "border-amber-400/80 bg-amber-950/70 text-amber-100"
                : "border-blue-400/85 bg-slate-900/80 text-slate-100"
            }`}
          >
            <div className="flex items-center justify-between">
              <span
                className={`rounded px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wider ${
                  placementMode === "sticky"
                    ? "bg-amber-500/20 text-amber-200"
                    : "bg-blue-500/20 text-blue-200"
                }`}
              >
                {placementMode === "sticky" ? "sticky" : "module"}
              </span>
              <span className="font-mono text-[10px] text-slate-400">
                {ghost.fx}, {ghost.fy}
              </span>
            </div>
            <div className="text-xs font-semibold opacity-90">
              {placementMode === "sticky"
                ? "Click to drop sticky & type…"
                : "Click to place node & edit…"}
            </div>
            <div className="h-2 w-3/4 rounded bg-white/10" />
          </div>
        </div>
      )}
    </div>
  );
}

function CanvasInner() {
  const {
    graph,
    layout,
    checklists,
    drift,
    agentState,
    activeCliJobs,
    undoStack,
    selectedNodeIds,
    currentParentId,
    viewMode,
    wireStyle,
    layoutDirection,
    snapToGrid,
    setCurrentParentId,
    setViewMode,
    setWireStyle,
    toggleSnapToGrid,
    autoLayoutCurrentLayer,
    ascendLayer,
    undo,
    jumpToNode,
    setSelection,
    openInspector,
    copyNodeContext,
    copySelectedContext,
    enqueueNodesTask,
    runNodesInCli,
    cancelCliJob,
    startPlacement,
    crystallizeMoodboard,
    addImageNode,
    updateNode,
    duplicateNode,
    deleteNode,
    deleteNodes,
    addEdge,
    updateEdge,
    deleteEdge,
    updateEdgeLabelOffset,
    acceptNodeProposal,
    rejectNodeProposal,
    acceptEdgeProposal,
    rejectEdgeProposal,
    acceptAllProposals,
    rejectAllProposals,
    updateNodeLayout,
    updateViewport,
    ensureLayerLayout,
    ensureUnifiedMissingNodes,
    showToast,
  } = useProjectStore();

  const { setViewport, fitView, setCenter, screenToFlowPosition } = useReactFlow();
  const [rfNodes, setRfNodes] = useState<Node[]>([]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [radialMenu, setRadialMenu] = useState<RadialContextState | null>(null);
  const [edgeLabelEdit, setEdgeLabelEdit] = useState<EdgeLabelEditState | null>(null);
  const [shiftHeld, setShiftHeld] = useState(false);
  const [presenceTick, setPresenceTick] = useState(0);
  const lastRestoredLayerRef = useRef<string | null>(null);
  const canvasContainerRef = useRef<HTMLDivElement | null>(null);
  const leftPanePressRef = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const rightPressRef = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const middlePressRef = useRef<{ x: number; y: number; moved: boolean } | null>(null);

  useEffect(() => {
    const clearGestures = () => {
      leftPanePressRef.current = null;
      middlePressRef.current = null;
      setActiveBodyCursor(null);
    };
    const clearRight = () => {
      // Clear cursor lock right away; keep rightPressRef.moved readable until after contextmenu tick
      setActiveBodyCursor(null);
      setTimeout(() => {
        rightPressRef.current = null;
      }, 0);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Shift") setShiftHeld(true);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === "Shift") setShiftHeld(false);
    };
    const onBlur = () => {
      setShiftHeld(false);
      clearGestures();
      rightPressRef.current = null;
    };

    window.addEventListener("mouseup", clearGestures, true);
    window.addEventListener("pointerup", clearRight, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("mouseup", clearGestures, true);
      window.removeEventListener("pointerup", clearRight, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", onBlur);
      setActiveBodyCursor(null);
    };
  }, []);

  useEffect(() => {
    const timer = setInterval(() => setPresenceTick((t) => t + 1), 30_000);
    return () => clearInterval(timer);
  }, []);

  const activeAgentFocus = useMemo(() => {
    void presenceTick;
    if (
      agentState?.active_agent &&
      agentState?.active_node_id &&
      isFocusRecent(agentState.updated_at)
    ) {
      return {
        nodeId: agentState.active_node_id,
        agent: agentState.active_agent,
        message: agentState.active_message,
      };
    }
    return null;
  }, [agentState, presenceTick]);

  const cliNodeWorkKey = useMemo(() => {
    const entries = Object.values(activeCliJobs).map((j) => `${j.run_id}:${j.node_ids.join(",")}`);
    entries.sort();
    return entries.join("|");
  }, [activeCliJobs]);

  const cliNodeWorkMap = useMemo(() => {
    void cliNodeWorkKey;
    const map = new Map<string, string>();
    for (const job of Object.values(useProjectStore.getState().activeCliJobs)) {
      for (const nid of job.node_ids) {
        if (!map.has(nid)) {
          map.set(nid, job.label);
        }
      }
    }
    return map;
  }, [cliNodeWorkKey]);

  const handleImageFile = useCallback(
    async (file: File, dropClientPos?: { x: number; y: number }) => {
      const mime = file.type.toLowerCase();
      const nameExt = file.name.split(".").pop()?.toLowerCase() ?? "";
      const ext =
        mime.includes("jpeg") || mime.includes("jpg") || nameExt === "jpg" || nameExt === "jpeg"
          ? "jpg"
          : mime.includes("webp") || nameExt === "webp"
          ? "webp"
          : mime.includes("gif") || nameExt === "gif"
          ? "gif"
          : "png";

      let flowPos: { x: number; y: number } | undefined;
      if (dropClientPos) {
        flowPos = screenToFlowPosition(dropClientPos);
      } else if (canvasContainerRef.current) {
        const rect = canvasContainerRef.current.getBoundingClientRect();
        flowPos = screenToFlowPosition({
          x: rect.left + rect.width / 2 - 140,
          y: rect.top + rect.height / 2 - 105,
        });
      }

      const buf = await file.arrayBuffer();
      const baseTitle = file.name ? file.name.replace(/\.[^.]+$/, "") : "Clipboard Image";
      await addImageNode(Array.from(new Uint8Array(buf)), ext, baseTitle || "Image", flowPos);
    },
    [addImageNode, screenToFlowPosition]
  );

  // Ctrl+V clipboard image paste (guarded by !isTyping so inputs & sticky editors paste text normally)
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (!graph) return;
      const target = e.target as HTMLElement | null;
      const isTyping =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.tagName === "SELECT" ||
        target?.isContentEditable;
      if (isTyping) return;

      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of Array.from(items)) {
        if (item.type.startsWith("image/")) {
          const file = item.getAsFile();
          if (file) {
            e.preventDefault();
            void handleImageFile(file);
            break;
          }
        }
      }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [graph, handleImageFile]);

  const layerKey =
    viewMode === "unified" ? "unified" : currentParentId ?? "root";

  const handleOpenLayer = useCallback(
    (nodeId: string) => {
      if (viewMode !== "nested") return;
      const nodeLayout = layout?.nodes[nodeId];
      if (nodeLayout) {
        const cx = nodeLayout.x + nodeLayout.width / 2;
        const cy = nodeLayout.y + nodeLayout.height / 2;
        setCenter(cx, cy, { zoom: 1.5, duration: 200 });
      }
      setTimeout(() => {
        setCurrentParentId(nodeId);
      }, 160);
    },
    [layout, setCenter, setCurrentParentId, viewMode]
  );

  // Ensure any newly opened layer with no saved layout.json positions gets ELK auto-layout
  const layoutNodesMap = layout?.nodes;
  const layoutUnifiedNodesMap = layout?.unified_nodes;

  useEffect(() => {
    if (!graph || !layoutNodesMap) return;
    if (viewMode === "nested") {
      ensureLayerLayout(currentParentId);
    } else {
      const parentKeys = new Set<string | null>([null]);
      for (const n of graph.nodes) {
        parentKeys.add(n.parent_id ?? null);
      }
      for (const key of parentKeys) {
        ensureLayerLayout(key);
      }
    }
  }, [graph, layoutNodesMap, currentParentId, viewMode, ensureLayerLayout]);

  // Child counts per node for progress badges
  const childStats = useMemo(() => {
    const stats = new Map<string, { total: number; done: number }>();
    if (!graph) return stats;
    for (const n of graph.nodes) {
      if (n.parent_id) {
        const entry = stats.get(n.parent_id) ?? { total: 0, done: 0 };
        entry.total += 1;
        if (n.status === "done") entry.done += 1;
        stats.set(n.parent_id, entry);
      }
    }
    return stats;
  }, [graph]);

  // Build React Flow nodes whenever graph, node rects, viewMode, or currentParentId change
  // (intentionally omits layout.viewports so panning/zooming never resets node selection)
  useEffect(() => {
    if (!graph || !layoutNodesMap) {
      setRfNodes([]);
      return;
    }

    const applyWithPreservedSelection = (nextNodes: Node[]) => {
      setRfNodes((prev) => {
        const selectedSet = new Set(
          prev.filter((p) => p.selected).map((p) => p.id)
        );
        for (const sid of useProjectStore.getState().selectedNodeIds) {
          selectedSet.add(sid);
        }
        return nextNodes.map((n) =>
          selectedSet.has(n.id) ? { ...n, selected: true } : n
        );
      });
    };

    if (viewMode === "nested") {
      const visible = graph.nodes.filter(
        (n) => (n.parent_id ?? null) === currentParentId
      );
      const visibleIds = new Set(visible.map((n) => n.id));
      const byId = new Map(graph.nodes.map((n) => [n.id, n]));

      const nextNodes: Node[] = visible.map((n, index) => {
        const saved = layoutNodesMap[n.id];
        const stats = childStats.get(n.id) ?? { total: 0, done: 0 };

        const externalIn: ExternalEdgeRef[] = [];
        const externalOut: ExternalEdgeRef[] = [];

        for (const e of graph.edges) {
          if (e.target === n.id && !visibleIds.has(e.source)) {
            const src = byId.get(e.source);
            if (src) {
              externalIn.push({
                edgeId: e.id,
                nodeId: src.id,
                title: src.title,
                label: e.label,
                parentId: src.parent_id,
              });
            }
          } else if (e.source === n.id && !visibleIds.has(e.target)) {
            const dst = byId.get(e.target);
            if (dst) {
              externalOut.push({
                edgeId: e.id,
                nodeId: dst.id,
                title: dst.title,
                label: e.label,
                parentId: dst.parent_id,
              });
            }
          }
        }

        const isMoodboard = n.kind === "sticky" || n.kind === "image";
        const agentBadge =
          activeAgentFocus?.nodeId === n.id
            ? { agent: activeAgentFocus.agent, message: activeAgentFocus.message }
            : null;

        if (isMoodboard) {
          return {
            id: n.id,
            type: "moodboard",
            zIndex: 8,
            position: saved
              ? { x: saved.x, y: saved.y }
              : { x: 80 + (index % 3) * 280, y: 80 + Math.floor(index / 3) * 180 },
            style: {
              width: saved?.width ?? 240,
              height: saved?.height ?? 170,
            },
            data: {
              model: n,
              activeAgent: agentBadge,
              cliWorking: cliNodeWorkMap.get(n.id) ?? null,
              onResizeNode: (id, rect) => updateNodeLayout(id, rect),
            } satisfies MoodboardFlowNodeData,
          };
        }

        return {
          id: n.id,
          type: "bloxd",
          zIndex: 8,
          position: saved
            ? { x: saved.x, y: saved.y }
            : { x: 80 + (index % 3) * 280, y: 80 + Math.floor(index / 3) * 150 },
          style: {
            width: saved?.width ?? 260,
            height: saved?.height ?? 136,
          },
          data: {
            model: n,
            childCount: stats.total,
            doneCount: stats.done,
            checklist: checklists[n.id],
            driftCount: drift?.drifted?.[n.id]?.length ?? 0,
            activeAgent: agentBadge,
            cliWorking: cliNodeWorkMap.get(n.id) ?? null,
            externalIn,
            externalOut,
            onOpenLayer: handleOpenLayer,
            onJumpToNode: jumpToNode,
            onResizeNode: (id, rect) => updateNodeLayout(id, rect),
            onAcceptProposal: acceptNodeProposal,
            onRejectProposal: rejectNodeProposal,
          } satisfies BloxdFlowNodeData,
        };
      });
      applyWithPreservedSelection(nextNodes);
    } else {
      const ordered = topologicalSortNodes(graph.nodes);
      const hasChildren = new Set(
        graph.nodes.map((n) => n.parent_id).filter(Boolean) as string[]
      );
      const effectiveUnifiedNodes: Record<string, typeof layoutNodesMap[string]> = {
        ...layoutNodesMap,
        ...(layoutUnifiedNodesMap ?? {}),
      };
      const containerSizes = computeUnifiedContainerSizes(
        graph.nodes,
        effectiveUnifiedNodes
      );

      const nextNodes: Node[] = ordered.map((n, index) => {
        const saved = effectiveUnifiedNodes[n.id];
        const stats = childStats.get(n.id) ?? { total: 0, done: 0 };
        const isContainer = hasChildren.has(n.id);
        const size = containerSizes[n.id] ?? {
          width: saved?.width ?? 240,
          height: saved?.height ?? 110,
        };
        const isMoodboard = n.kind === "sticky" || n.kind === "image";
        const agentBadge =
          activeAgentFocus?.nodeId === n.id
            ? { agent: activeAgentFocus.agent, message: activeAgentFocus.message }
            : null;

        if (isMoodboard) {
          return {
            id: n.id,
            type: "moodboard",
            parentId: n.parent_id ?? undefined,
            extent: n.parent_id ? "parent" : undefined,
            zIndex: 8,
            position: saved
              ? { x: saved.x, y: saved.y }
              : { x: 60 + (index % 3) * 280, y: 70 + Math.floor(index / 3) * 180 },
            style: {
              width: saved?.width ?? 240,
              height: saved?.height ?? 170,
            },
            data: {
              model: n,
              activeAgent: agentBadge,
              cliWorking: cliNodeWorkMap.get(n.id) ?? null,
              onResizeNode: (id, rect) => updateNodeLayout(id, rect),
            } satisfies MoodboardFlowNodeData,
          };
        }

        return {
          id: n.id,
          type: "bloxd",
          parentId: n.parent_id ?? undefined,
          extent: n.parent_id ? "parent" : undefined,
          zIndex: isContainer ? 0 : 8,
          position: saved
            ? { x: saved.x, y: saved.y }
            : { x: 60 + (index % 3) * 280, y: 70 + Math.floor(index / 3) * 160 },
          style: {
            width: size.width,
            height: size.height,
          },
          data: {
            model: n,
            childCount: stats.total,
            doneCount: stats.done,
            checklist: checklists[n.id],
            driftCount: drift?.drifted?.[n.id]?.length ?? 0,
            isGroupContainer: isContainer,
            activeAgent: agentBadge,
            cliWorking: cliNodeWorkMap.get(n.id) ?? null,
            onResizeNode: (id, rect) => updateNodeLayout(id, rect),
            onAcceptProposal: acceptNodeProposal,
            onRejectProposal: rejectNodeProposal,
          } satisfies BloxdFlowNodeData,
        };
      });
      applyWithPreservedSelection(nextNodes);
    }
  }, [graph, layoutNodesMap, layoutUnifiedNodesMap, checklists, drift, activeAgentFocus, cliNodeWorkMap, currentParentId, viewMode, childStats, handleOpenLayer, jumpToNode, updateNodeLayout, acceptNodeProposal, rejectNodeProposal]);

  // Restore saved viewport when switching layers or projects
  useEffect(() => {
    if (!graph || !layout) return;
    if (lastRestoredLayerRef.current === `${graph.project}:${layerKey}`) return;
    lastRestoredLayerRef.current = `${graph.project}:${layerKey}`;

    const savedVp = layout.viewports[layerKey];
    requestAnimationFrame(() => {
      if (savedVp) {
        setViewport(savedVp, { duration: 220 });
      } else {
        fitView({ padding: 0.25, duration: 220 });
      }
    });
  }, [graph, layout, layerKey, setViewport, fitView]);

  // In Unified mode: run full ELK once only when unified_nodes is completely empty;
  // otherwise place newly added/proposed nodes incrementally without disturbing manual tweaks.
  const lastUnifiedLayoutProjectRef = useRef<string | null>(null);
  useEffect(() => {
    if (!graph || !layoutNodesMap || viewMode !== "unified") return;
    const unifiedNodes = layoutUnifiedNodesMap ?? {};
    const unifiedCount = Object.keys(unifiedNodes).length;
    const hasAllNodes = graph.nodes.every((n) => Boolean(unifiedNodes[n.id]));
    if (hasAllNodes) return;

    if (unifiedCount > 0) {
      ensureUnifiedMissingNodes();
      return;
    }

    const key = `${graph.project}:${graph.nodes.length}`;
    if (lastUnifiedLayoutProjectRef.current === key) return;
    lastUnifiedLayoutProjectRef.current = key;
    useProjectStore.getState().autoLayoutCurrentLayer();
  }, [graph, layoutNodesMap, layoutUnifiedNodesMap, viewMode, ensureUnifiedMissingNodes]);

  const rfEdges: Edge[] = useMemo(() => {
    if (!graph) return [];
    const visibleIds = new Set(rfNodes.map((n) => n.id));
    const rfNodeMap = new Map(rfNodes.map((n) => [n.id, n]));
    const absPosCache = new Map<string, { x: number; y: number }>();
    const getAbsPos = (id: string, seen = new Set<string>()): { x: number; y: number } => {
      if (absPosCache.has(id)) return absPosCache.get(id)!;
      const n = rfNodeMap.get(id);
      if (!n || seen.has(id)) return { x: 0, y: 0 };
      seen.add(id);
      const parentAbs = n.parentId ? getAbsPos(n.parentId, seen) : { x: 0, y: 0 };
      const abs = { x: parentAbs.x + n.position.x, y: parentAbs.y + n.position.y };
      absPosCache.set(id, abs);
      return abs;
    };

    interface Rect {
      x: number;
      y: number;
      w: number;
      h: number;
    }

    const nodeRects = new Map<
      string,
      { cx: number; cy: number; x: number; y: number; width: number; height: number; isContainer: boolean }
    >();
    for (const n of rfNodes) {
      const w = (n.style?.width as number | undefined) ?? 260;
      const h = (n.style?.height as number | undefined) ?? 136;
      const abs = getAbsPos(n.id);
      const isContainer = Boolean((n.data as { isGroupContainer?: boolean } | undefined)?.isGroupContainer);
      nodeRects.set(n.id, {
        cx: abs.x + w / 2,
        cy: abs.y + h / 2,
        x: abs.x,
        y: abs.y,
        width: w,
        height: h,
        isContainer,
      });
    }

    const nodeById = new Map(graph.nodes.map((n) => [n.id, n]));
    const isDescendantOf = (nodeId: string, ancestorId: string): boolean => {
      let cur = nodeById.get(nodeId)?.parent_id;
      const seen = new Set<string>();
      while (cur && !seen.has(cur)) {
        if (cur === ancestorId) return true;
        seen.add(cur);
        cur = nodeById.get(cur)?.parent_id;
      }
      return false;
    };

    const handleCoords = (
      nodeId: string,
      handle: string
    ): { x: number; y: number; pos: Position } => {
      const r = nodeRects.get(nodeId);
      if (!r) return { x: 0, y: 0, pos: Position.Right };
      switch (handle) {
        case "top":
          return { x: r.cx, y: r.y, pos: Position.Top };
        case "bottom":
          return { x: r.cx, y: r.y + r.height, pos: Position.Bottom };
        case "left":
          return { x: r.x, y: r.cy, pos: Position.Left };
        default:
          return { x: r.x + r.width, y: r.cy, pos: Position.Right };
      }
    };

    const overlapArea = (a: Rect, b: Rect, pad = 0): number => {
      const ox = Math.max(0, Math.min(a.x + a.w + pad, b.x + b.w) - Math.max(a.x - pad, b.x));
      const oy = Math.max(0, Math.min(a.y + a.h + pad, b.y + b.h) - Math.max(a.y - pad, b.y));
      return ox * oy;
    };

    const segIntersectsRect = (ax: number, ay: number, bx: number, by: number, r: Rect): boolean => {
      const minX = Math.min(ax, bx);
      const maxX = Math.max(ax, bx);
      const minY = Math.min(ay, by);
      const maxY = Math.max(ay, by);
      if (maxX < r.x || minX > r.x + r.w || maxY < r.y || minY > r.y + r.h) return false;
      const steps = 10;
      for (let i = 1; i < steps; i++) {
        const t = i / steps;
        const px = ax + (bx - ax) * t;
        const py = ay + (by - ay) * t;
        if (px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h) {
          return true;
        }
      }
      return false;
    };

    // Smart handle selection: chooses top/bottom for bidirectional return edges by testing open whitespace
    const pickHandles = (
      sourceId: string,
      targetId: string,
      hasReverse: boolean,
      isReverseSecond: boolean
    ): { sourceHandle: string; targetHandle: string; curveOffset: number } => {
      const s = nodeRects.get(sourceId);
      const t = nodeRects.get(targetId);
      if (!s || !t) {
        return { sourceHandle: "right", targetHandle: "left", curveOffset: 0 };
      }
      const dx = t.cx - s.cx;
      const dy = t.cy - s.cy;

      // Count how many unrelated cards occupy a probe band around [s, t]
      const bandScore = (band: Rect): number => {
        let hits = 0;
        for (const [obsId, box] of nodeRects.entries()) {
          if (obsId === sourceId || obsId === targetId) continue;
          const r = box.isContainer
            ? isDescendantOf(sourceId, obsId) || isDescendantOf(targetId, obsId)
              ? { x: box.x, y: box.y, w: box.width, h: 108 }
              : { x: box.x, y: box.y, w: box.width, h: box.height }
            : { x: box.x, y: box.y, w: box.width, h: box.height };
          hits += overlapArea(band, r, 0);
        }
        return hits;
      };

      if (Math.abs(dx) >= Math.abs(dy)) {
        if (!hasReverse) {
          return dx >= 0
            ? { sourceHandle: "right", targetHandle: "left", curveOffset: 0 }
            : { sourceHandle: "left", targetHandle: "right", curveOffset: 0 };
        }
        if (!isReverseSecond) {
          return dx >= 0
            ? { sourceHandle: "right", targetHandle: "left", curveOffset: 0 }
            : { sourceHandle: "left", targetHandle: "right", curveOffset: 0 };
        }
        const spanX = Math.min(s.x, t.x);
        const spanW = Math.max(s.x + s.width, t.x + t.width) - spanX;
        const topHits = bandScore({ x: spanX, y: Math.min(s.y, t.y) - 90, w: spanW, h: 80 });
        const botHits = bandScore({ x: spanX, y: Math.max(s.y + s.height, t.y + t.height) + 10, w: spanW, h: 80 });
        return topHits <= botHits
          ? { sourceHandle: "top", targetHandle: "top", curveOffset: -1 }
          : { sourceHandle: "bottom", targetHandle: "bottom", curveOffset: 1 };
      }

      if (!hasReverse) {
        return dy >= 0
          ? { sourceHandle: "bottom", targetHandle: "top", curveOffset: 0 }
          : { sourceHandle: "top", targetHandle: "bottom", curveOffset: 0 };
      }
      if (!isReverseSecond) {
        return dy >= 0
          ? { sourceHandle: "bottom", targetHandle: "top", curveOffset: 0 }
          : { sourceHandle: "top", targetHandle: "bottom", curveOffset: 0 };
      }
      const spanY = Math.min(s.y, t.y);
      const spanH = Math.max(s.y + s.height, t.y + t.height) - spanY;
      const rightHits = bandScore({ x: Math.max(s.x + s.width, t.x + t.width) + 10, y: spanY, w: 180, h: spanH });
      const leftHits = bandScore({ x: Math.min(s.x, t.x) - 190, y: spanY, w: 180, h: spanH });
      return rightHits <= leftHits
        ? { sourceHandle: "right", targetHandle: "right", curveOffset: 1 }
        : { sourceHandle: "left", targetHandle: "left", curveOffset: -1 };
    };

    const inProgressIds = new Set(
      graph.nodes.filter((n) => n.status === "in_progress").map((n) => n.id)
    );

    const KIND_EDGE_COLORS: Record<string, string> = {
      data_flow: "#22d3ee",
      triggers: "#a78bfa",
      sequence: "#34d399",
      dependency: "#60a5fa",
    };

    const ROLLUP_PALETTE = [
      "#38bdf8",
      "#c084fc",
      "#34d399",
      "#fb7185",
      "#fbbf24",
      "#818cf8",
    ];

    interface PendingEdgeSpec {
      id: string;
      source: string;
      target: string;
      sourceHandle: string;
      targetHandle: string;
      staggeredOffset: number;
      label?: string;
      animated?: boolean;
      color: string;
      strokeWidth: number;
      strokeDasharray?: string;
      proposed?: boolean;
      proposalNote?: string | null;
    }

    const activeEdgeLabels =
      viewMode === "unified" ? layout?.unified_edge_labels : layout?.edge_labels;
    const activeEdgeRoutes =
      viewMode === "unified" ? layout?.unified_edge_routes : layout?.edge_routes;

    const pendingSpecs: PendingEdgeSpec[] = [];
    const rawDirect = graph.edges.filter(
      (e) => visibleIds.has(e.source) && visibleIds.has(e.target)
    );
    const directPairSet = new Set(rawDirect.map((e) => `${e.source}->${e.target}`));
    const corridorCounts = new Map<string, number>();

    for (const e of rawDirect) {
      const isActive =
        inProgressIds.has(e.source) || inProgressIds.has(e.target);
      const hasReverse = directPairSet.has(`${e.target}->${e.source}`);
      const isReverseSecond = hasReverse && e.source > e.target;
      const storedRoute = activeEdgeRoutes?.[e.id];
      const { sourceHandle, targetHandle, curveOffset } = storedRoute
        ? {
            sourceHandle: storedRoute.source_side,
            targetHandle: storedRoute.target_side,
            curveOffset: 0,
          }
        : pickHandles(e.source, e.target, hasReverse, isReverseSecond);
      const corridorKey = `${[e.source, e.target].sort().join("|")}:${sourceHandle}:${targetHandle}`;
      const seenCount = corridorCounts.get(corridorKey) ?? 0;
      corridorCounts.set(corridorKey, seenCount + 1);
      const staggeredOffset = storedRoute
        ? 0
        : curveOffset +
          (seenCount === 0
            ? 0
            : (seenCount % 2 === 1 ? 1 : -1) * Math.ceil(seenCount / 2) * 1.1);
      const color = isActive
        ? "#f59e0b"
        : KIND_EDGE_COLORS[e.kind] ?? "#60a5fa";

      pendingSpecs.push({
        id: e.id,
        source: e.source,
        target: e.target,
        sourceHandle,
        targetHandle,
        staggeredOffset,
        label: e.label ?? undefined,
        animated: isActive,
        color,
        strokeWidth: isActive ? 2.2 : 1.85,
        proposed: e.proposed,
        proposalNote: e.proposal_note,
      });
    }

    if (viewMode === "nested") {
      const byId = new Map(graph.nodes.map((n) => [n.id, n]));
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

      const rolledUp = new Map<
        string,
        { source: string; target: string; labels: string[]; kinds: string[] }
      >();

      for (const e of graph.edges) {
        const srcVis = findVisibleAncestor(e.source);
        const dstVis = findVisibleAncestor(e.target);
        if (!srcVis || !dstVis || srcVis === dstVis) continue;
        const pairKey = `${srcVis}->${dstVis}`;
        if (directPairSet.has(pairKey)) continue;

        const entry = rolledUp.get(pairKey) ?? {
          source: srcVis,
          target: dstVis,
          labels: [],
          kinds: [],
        };
        if (e.label) entry.labels.push(e.label);
        entry.kinds.push(e.kind);
        rolledUp.set(pairKey, entry);
      }

      let idx = 0;
      for (const [pairKey, info] of rolledUp.entries()) {
        const routeId = `rollup-${pairKey}`;
        const reverseKey = `${info.target}->${info.source}`;
        const hasReverse = rolledUp.has(reverseKey) || directPairSet.has(reverseKey);
        const isReverseSecond = hasReverse && info.source > info.target;
        const storedRoute = activeEdgeRoutes?.[routeId];
        const { sourceHandle, targetHandle, curveOffset } = storedRoute
          ? {
              sourceHandle: storedRoute.source_side,
              targetHandle: storedRoute.target_side,
              curveOffset: 0,
            }
          : pickHandles(info.source, info.target, hasReverse, isReverseSecond);
        const color = ROLLUP_PALETTE[idx % ROLLUP_PALETTE.length];
        idx++;

        pendingSpecs.push({
          id: routeId,
          source: info.source,
          target: info.target,
          sourceHandle,
          targetHandle,
          staggeredOffset: curveOffset,
          label:
            info.labels.length === 1
              ? info.labels[0]
              : `${info.labels.length || 1} links`,
          color,
          strokeWidth: 1.75,
          strokeDasharray: "5 4",
        });
      }
    }

    // Dynamic Multi-Obstacle + Label-Pill Collision Solver across ALL edges without a stored ELK route
    const placedLabelRects: Rect[] = [];
    const solvedByEdgeId = new Map<string, { x: number; y: number }>();

    // First reserve labels for edges that already have stored ELK routes or manual label offsets
    const fallbackSpecs: PendingEdgeSpec[] = [];
    for (const spec of pendingSpecs) {
      const storedRoute = activeEdgeRoutes?.[spec.id];
      const saved = activeEdgeLabels?.[spec.id];
      const pillW = spec.label
        ? Math.min(206, Math.round(Math.min(34, spec.label.length) * 6.3 + 22))
        : 24;
      const pillH = spec.label ? 26 : 16;

      if (saved) {
        const sPt = handleCoords(spec.source, spec.sourceHandle);
        const tPt = handleCoords(spec.target, spec.targetHandle);
        const [, bezX, bezY] = getBezierPath({
          sourceX: sPt.x,
          sourceY: sPt.y,
          sourcePosition: sPt.pos,
          targetX: tPt.x,
          targetY: tPt.y,
          targetPosition: tPt.pos,
          curvature: 0.25 + Math.abs(spec.staggeredOffset) * 0.14,
        });
        const cx = bezX + saved.x;
        const cy = bezY + saved.y;
        if (spec.label) {
          placedLabelRects.push({ x: cx - pillW / 2, y: cy - pillH / 2, w: pillW, h: pillH });
        }
        solvedByEdgeId.set(spec.id, saved);
        continue;
      }

      if (storedRoute) {
        if (spec.label && storedRoute.label_pos) {
          placedLabelRects.push({
            x: storedRoute.label_pos.x - pillW / 2,
            y: storedRoute.label_pos.y - pillH / 2,
            w: pillW,
            h: pillH,
          });
        }
        continue;
      }

      fallbackSpecs.push(spec);
    }

    // Sort invalidated/dynamic edges shortest-first so tight pairs claim direct corridors first
    const sortedSpecs = [...fallbackSpecs].sort((a, b) => {
      const sa = nodeRects.get(a.source);
      const ta = nodeRects.get(a.target);
      const sb = nodeRects.get(b.source);
      const tb = nodeRects.get(b.target);
      const da = sa && ta ? Math.hypot(ta.cx - sa.cx, ta.cy - sa.cy) : 0;
      const db = sb && tb ? Math.hypot(tb.cx - sb.cx, tb.cy - sb.cy) : 0;
      return da - db;
    });

    for (const spec of sortedSpecs) {
      const sPt = handleCoords(spec.source, spec.sourceHandle);
      const tPt = handleCoords(spec.target, spec.targetHandle);
      const [, bezX, bezY] = getBezierPath({
        sourceX: sPt.x,
        sourceY: sPt.y,
        sourcePosition: sPt.pos,
        targetX: tPt.x,
        targetY: tPt.y,
        targetPosition: tPt.pos,
        curvature: 0.25 + Math.abs(spec.staggeredOffset) * 0.14,
      });

      const pillW = spec.label
        ? Math.min(206, Math.round(Math.min(34, spec.label.length) * 6.3 + 22))
        : 24;
      const pillH = spec.label ? 26 : 16;

      // Compute natural anchor (same-side edges always bow OUTWARD, never inward into cards)
      let anchorX = bezX;
      let anchorY = bezY;
      if (spec.sourceHandle === spec.targetHandle) {
        if (spec.sourceHandle === "top") {
          const sBox = nodeRects.get(spec.source);
          const tBox = nodeRects.get(spec.target);
          anchorX = (sPt.x + tPt.x) * 0.5;
          anchorY = Math.min(sBox?.y ?? sPt.y, tBox?.y ?? tPt.y) - 46;
        } else if (spec.sourceHandle === "bottom") {
          const sBox = nodeRects.get(spec.source);
          const tBox = nodeRects.get(spec.target);
          anchorX = (sPt.x + tPt.x) * 0.5;
          anchorY =
            Math.max(
              (sBox?.y ?? sPt.y) + (sBox?.height ?? 0),
              (tBox?.y ?? tPt.y) + (tBox?.height ?? 0)
            ) + 46;
        } else if (spec.sourceHandle === "left") {
          const sBox = nodeRects.get(spec.source);
          const tBox = nodeRects.get(spec.target);
          anchorX = Math.min(sBox?.x ?? sPt.x, tBox?.x ?? tPt.x) - Math.max(96, pillW / 2 + 24);
          anchorY = (sPt.y + tPt.y) * 0.5;
        } else {
          const sBox = nodeRects.get(spec.source);
          const tBox = nodeRects.get(spec.target);
          anchorX =
            Math.max(
              (sBox?.x ?? sPt.x) + (sBox?.width ?? 0),
              (tBox?.x ?? tPt.x) + (tBox?.width ?? 0)
            ) + Math.max(96, pillW / 2 + 24);
          anchorY = (sPt.y + tPt.y) * 0.5;
        }
      } else if (spec.staggeredOffset !== 0) {
        const dx = tPt.x - sPt.x;
        const dy = tPt.y - sPt.y;
        const len = Math.hypot(dx, dy) || 1;
        const nx = -dy / len;
        const ny = dx / len;
        anchorX += nx * spec.staggeredOffset * 38;
        anchorY += ny * spec.staggeredOffset * 38;
      }

      // Build obstacle list tailored to this edge
      const pillObstacles: { rect: Rect; isEndpoint: boolean }[] = [];
      const wireObstacles: Rect[] = [];

      for (const [obsId, box] of nodeRects.entries()) {
        const isEnd = obsId === spec.source || obsId === spec.target;
        if (box.isContainer) {
          const srcIn = isDescendantOf(spec.source, obsId);
          const dstIn = isDescendantOf(spec.target, obsId);
          // Container top header band is ALWAYS forbidden for label pills
          pillObstacles.push({
            rect: { x: box.x, y: box.y, w: box.width, h: 108 },
            isEndpoint: isEnd,
          });
          if (!isEnd && !srcIn && !dstIn) {
            const full = { x: box.x, y: box.y, w: box.width, h: box.height };
            pillObstacles.push({ rect: full, isEndpoint: false });
            wireObstacles.push(full);
          } else if (!isEnd) {
            wireObstacles.push({ x: box.x, y: box.y, w: box.width, h: 104 });
          }
        } else {
          const full = { x: box.x, y: box.y, w: box.width, h: box.height };
          pillObstacles.push({ rect: full, isEndpoint: isEnd });
          if (!isEnd) wireObstacles.push(full);
        }
      }

      const candidates: { x: number; y: number }[] = [{ x: anchorX, y: anchorY }];
      // Slide along the chord t in [0.25 .. 0.75]
      for (const t of [0.5, 0.38, 0.62, 0.28, 0.72]) {
        const lx = sPt.x + (tPt.x - sPt.x) * t;
        const ly = sPt.y + (tPt.y - sPt.y) * t;
        candidates.push({ x: lx, y: ly });
        for (const dy of [-36, 36, -72, 72, -110, 110, -150, 150]) {
          candidates.push({ x: lx, y: ly + dy });
        }
        for (const dx of [-44, 44, -90, 90, -140, 140]) {
          candidates.push({ x: lx + dx, y: ly });
        }
      }
      // Escape just outside any obstacle blocking the anchor
      const anchorRect: Rect = {
        x: anchorX - pillW / 2,
        y: anchorY - pillH / 2,
        w: pillW,
        h: pillH,
      };
      for (const { rect: obs } of pillObstacles) {
        if (overlapArea(anchorRect, obs, 24) > 0) {
          const marginY = pillH / 2 + 18;
          const marginX = pillW / 2 + 20;
          candidates.push(
            { x: anchorX, y: obs.y - marginY },
            { x: anchorX, y: obs.y + obs.h + marginY },
            { x: obs.x - marginX, y: anchorY },
            { x: obs.x + obs.w + marginX, y: anchorY },
            { x: obs.x - marginX, y: obs.y - marginY },
            { x: obs.x + obs.w + marginX, y: obs.y - marginY }
          );
        }
      }
      // Ring offsets around already-placed label pills
      for (const pr of placedLabelRects) {
        if (overlapArea(anchorRect, pr, 20) > 0) {
          candidates.push(
            { x: anchorX, y: pr.y - pillH - 8 },
            { x: anchorX, y: pr.y + pr.h + pillH + 8 },
            { x: pr.x - pillW / 2 - 14, y: anchorY },
            { x: pr.x + pr.w + pillW / 2 + 14, y: anchorY }
          );
        }
      }

      let bestX = anchorX;
      let bestY = anchorY;
      let bestCost = Number.POSITIVE_INFINITY;

      for (const cand of candidates) {
        const pr: Rect = {
          x: cand.x - pillW / 2,
          y: cand.y - pillH / 2,
          w: pillW,
          h: pillH,
        };
        let cost = Math.hypot(cand.x - anchorX, cand.y - anchorY) * 0.4;

        for (const { rect: obs, isEndpoint } of pillObstacles) {
          const area = overlapArea(pr, obs, isEndpoint ? 6 : 12);
          if (area > 0) {
            cost += 120_000 + area * 10;
          }
        }

        for (const placed of placedLabelRects) {
          const area = overlapArea(pr, placed, 10);
          if (area > 0) {
            cost += 60_000 + area * 8;
          }
        }

        // Penalize wire segments cutting through unrelated intermediate cards
        for (const obs of wireObstacles) {
          if (segIntersectsRect(sPt.x, sPt.y, cand.x, cand.y, obs)) cost += 1_500;
          if (segIntersectsRect(cand.x, cand.y, tPt.x, tPt.y, obs)) cost += 1_500;
        }

        if (cost < bestCost) {
          bestCost = cost;
          bestX = cand.x;
          bestY = cand.y;
        }
      }

      if (spec.label) {
        placedLabelRects.push({
          x: bestX - pillW / 2,
          y: bestY - pillH / 2,
          w: pillW,
          h: pillH,
        });
      }

      solvedByEdgeId.set(spec.id, {
        x: Math.round(bestX - bezX),
        y: Math.round(bestY - bezY),
      });
    }

    return pendingSpecs.map((spec) => ({
      id: spec.id,
      source: spec.source,
      target: spec.target,
      sourceHandle: spec.sourceHandle,
      targetHandle: spec.targetHandle,
      type: "bloxd",
      label: spec.label,
      animated: spec.animated,
      data: {
        curveOffset: spec.staggeredOffset,
        bypassOffset: solvedByEdgeId.get(spec.id),
        labelOffset: activeEdgeLabels?.[spec.id],
        elkRoute: activeEdgeRoutes?.[spec.id],
        proposed: spec.proposed,
        proposalNote: spec.proposalNote,
      },
      style: {
        stroke: spec.color,
        strokeWidth: spec.strokeWidth,
        ...(spec.strokeDasharray ? { strokeDasharray: spec.strokeDasharray } : {}),
      },
      markerEnd: {
        type: MarkerType.ArrowClosed,
        color: spec.color,
      },
    }));
  }, [graph, rfNodes, viewMode, layout?.edge_labels, layout?.unified_edge_labels, layout?.edge_routes, layout?.unified_edge_routes]);

  const onNodesChange = useCallback((changes: NodeChange[]) => {
    setRfNodes((nds) => applyNodeChanges(changes, nds));
  }, []);

  const onNodeDragStop = useCallback(
    (_: unknown, node: Node) => {
      updateNodeLayout(node.id, {
        x: Math.round(node.position.x),
        y: Math.round(node.position.y),
      });
    },
    [updateNodeLayout]
  );

  const onConnect = useCallback(
    (connection: Connection) => {
      if (!connection.source || !connection.target) return;
      addEdge({
        source: connection.source,
        target: connection.target,
      });
    },
    [addEdge]
  );

  const onMoveEnd = useCallback(
    (_: unknown, viewport: Viewport) => {
      updateViewport(layerKey, viewport);
    },
    [layerKey, updateViewport]
  );

  const onSelectionChange = useCallback(
    ({ nodes, edges }: { nodes: Node[]; edges: Edge[] }) => {
      const ids = nodes.map((n) => n.id);
      setSelection(ids[0] ?? null, edges[0]?.id ?? null, ids);
    },
    [setSelection]
  );

  const handleClipboardPasteFromMenu = useCallback(
    async (clientPos: { x: number; y: number }) => {
      try {
        if (!navigator.clipboard?.read) {
          showToast("Press Ctrl+V on canvas to paste an image", "info");
          return;
        }
        const clipItems = await navigator.clipboard.read();
        for (const clip of clipItems) {
          const imgType = clip.types.find((t) => t.startsWith("image/"));
          if (imgType) {
            const blob = await clip.getType(imgType);
            const ext = imgType.split("/")[1] || "png";
            const file = new File([blob], `clipboard.${ext}`, { type: imgType });
            await handleImageFile(file, clientPos);
            return;
          }
        }
        showToast("No image found in clipboard", "info");
      } catch {
        showToast("Use Ctrl+V to paste a copied image", "info");
      }
    },
    [handleImageFile, showToast]
  );

  const shouldOpenContextMenu = useCallback((target: EventTarget | null) => {
    const el = target as HTMLElement | null;
    if (
      el &&
      (el.tagName === "INPUT" ||
        el.tagName === "TEXTAREA" ||
        el.tagName === "SELECT" ||
        el.isContentEditable)
    ) {
      return false;
    }
    return !rightPressRef.current?.moved;
  }, []);

  const onPaneContextMenu = useCallback(
    (e: MouseEvent | React.MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      e.preventDefault();
      if (rightPressRef.current?.moved) return;
      const raw = screenToFlowPosition({ x: e.clientX, y: e.clientY });
      const flowPos = snapToGrid
        ? { x: Math.round(raw.x / 20) * 20, y: Math.round(raw.y / 20) * 20 }
        : { x: Math.round(raw.x), y: Math.round(raw.y) };
      setEdgeLabelEdit(null);
      setRadialMenu({ kind: "pane", x: e.clientX, y: e.clientY, flowPos });
    },
    [screenToFlowPosition, snapToGrid]
  );

  const onNodeContextMenu = useCallback(
    (e: React.MouseEvent, node: Node) => {
      if (!shouldOpenContextMenu(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      setEdgeLabelEdit(null);
      if (selectedNodeIds.length >= 2 && selectedNodeIds.includes(node.id)) {
        setRadialMenu({
          kind: "selection",
          x: e.clientX,
          y: e.clientY,
          nodeIds: selectedNodeIds,
        });
        return;
      }
      setSelection(node.id, null, [node.id]);
      setRadialMenu({ kind: "node", x: e.clientX, y: e.clientY, nodeId: node.id });
    },
    [selectedNodeIds, setSelection, shouldOpenContextMenu]
  );

  const onSelectionContextMenu = useCallback(
    (e: React.MouseEvent, nodes: Node[]) => {
      if (!shouldOpenContextMenu(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      const ids = nodes.map((n) => n.id);
      if (ids.length < 2) return;
      setEdgeLabelEdit(null);
      setRadialMenu({ kind: "selection", x: e.clientX, y: e.clientY, nodeIds: ids });
    },
    [shouldOpenContextMenu]
  );

  const onEdgeContextMenu = useCallback(
    (e: React.MouseEvent, edge: Edge) => {
      if (!shouldOpenContextMenu(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      setSelection(null, edge.id, []);
      setEdgeLabelEdit(null);
      setRadialMenu({ kind: "edge", x: e.clientX, y: e.clientY, edgeId: edge.id });
    },
    [setSelection, shouldOpenContextMenu]
  );

  const radialDescriptor = useMemo<{
    title: string;
    subtitle?: string;
    items: RadialMenuItem[];
  } | null>(() => {
    if (!radialMenu || !graph) return null;

    if (radialMenu.kind === "pane") {
      const items: RadialMenuItem[] = [
        {
          id: "add-node",
          label: "+ Node",
          icon: RadialIcons.plus,
          tone: "primary",
          onSelect: (pos) =>
            startPlacement("node", pos ?? { x: radialMenu.x, y: radialMenu.y }),
        },
        {
          id: "add-sticky",
          label: "+ Sticky",
          icon: RadialIcons.sticky,
          tone: "warning",
          onSelect: (pos) =>
            startPlacement("sticky", pos ?? { x: radialMenu.x, y: radialMenu.y }),
        },
        {
          id: "auto-layout",
          label: "Auto Layout",
          sublabel: layoutDirection,
          icon: RadialIcons.layout,
          onSelect: () => void autoLayoutCurrentLayer(layoutDirection),
        },
        {
          id: "fit-view",
          label: "Fit View",
          icon: RadialIcons.fit,
          onSelect: () => void fitView({ padding: 0.2, duration: 250 }),
        },
        {
          id: "toggle-snap",
          label: "Snap",
          sublabel: snapToGrid ? "ON" : "OFF",
          icon: RadialIcons.grid,
          tone: snapToGrid ? "primary" : "default",
          onSelect: () => toggleSnapToGrid(),
        },
        {
          id: "paste-image",
          label: "Paste Img",
          icon: RadialIcons.image,
          onSelect: () =>
            void handleClipboardPasteFromMenu({ x: radialMenu.x, y: radialMenu.y }),
        },
      ];

      if (viewMode === "nested" && currentParentId) {
        items.push({
          id: "ascend",
          label: "Ascend",
          icon: RadialIcons.arrowUp,
          onSelect: () => ascendLayer(),
        });
      } else {
        items.push({
          id: "toggle-view",
          label: viewMode === "nested" ? "Unified" : "Nested",
          icon: RadialIcons.layer,
          onSelect: () => setViewMode(viewMode === "nested" ? "unified" : "nested"),
        });
      }

      if (undoStack.length > 0) {
        items.push({
          id: "undo",
          label: "Undo",
          icon: RadialIcons.undo,
          onSelect: () => undo(),
        });
      }

      return {
        title: "Canvas",
        subtitle: `${radialMenu.flowPos.x}, ${radialMenu.flowPos.y}`,
        items,
      };
    }

    if (radialMenu.kind === "selection") {
      const ids = radialMenu.nodeIds;
      const hasMood = graph.nodes.some(
        (n) => ids.includes(n.id) && (n.kind === "sticky" || n.kind === "image")
      );
      const items: RadialMenuItem[] = [
        {
          id: "copy-slice",
          label: "Copy Slice",
          icon: RadialIcons.copy,
          tone: "primary",
          onSelect: () => void copySelectedContext(),
        },
        {
          id: "queue-slice",
          label: "Queue Slice",
          icon: RadialIcons.queue,
          onSelect: () =>
            void enqueueNodesTask(
              ids,
              `Implement feature slice (${ids.join(", ")})`
            ),
        },
        {
          id: "run-cli",
          label: "Run CLI",
          icon: RadialIcons.terminal,
          tone: "success",
          onSelect: () => void runNodesInCli(ids),
        },
        hasMood
          ? {
              id: "crystallize",
              label: "Crystallize",
              icon: RadialIcons.sparkle,
              tone: "accent",
              onSelect: () => void crystallizeMoodboard("cli"),
            }
          : {
              id: "auto-layout",
              label: "Auto Layout",
              icon: RadialIcons.layout,
              onSelect: () => void autoLayoutCurrentLayer(layoutDirection),
            },
        {
          id: "clear-sel",
          label: "Deselect",
          icon: RadialIcons.close,
          onSelect: () => setSelection(null, null, []),
        },
        {
          id: "delete-sel",
          label: `Delete (${ids.length})`,
          icon: RadialIcons.trash,
          tone: "danger",
          onSelect: () => deleteNodes(ids),
        },
      ];
      return {
        title: "Selection",
        subtitle: `${ids.length} nodes`,
        items,
      };
    }

    if (radialMenu.kind === "node") {
      const n = graph.nodes.find((item) => item.id === radialMenu.nodeId);
      if (!n) return null;

      if (n.proposed) {
        return {
          title: "Proposed",
          subtitle: n.title,
          items: [
            {
              id: "accept",
              label: "Accept",
              icon: RadialIcons.check,
              tone: "success",
              onSelect: () => acceptNodeProposal(n.id),
            },
            {
              id: "inspect",
              label: "Inspect",
              icon: RadialIcons.inspect,
              tone: "primary",
              onSelect: () => openInspector(n.id),
            },
            {
              id: "copy-ctx",
              label: "Copy Ctx",
              icon: RadialIcons.copy,
              onSelect: () => void copyNodeContext(n.id),
            },
            {
              id: "queue",
              label: "Queue",
              icon: RadialIcons.queue,
              onSelect: () =>
                void enqueueNodesTask([n.id], `Review & implement "${n.title}" (${n.id})`),
            },
            {
              id: "run-cli",
              label: "Run CLI",
              icon: RadialIcons.terminal,
              onSelect: () => void runNodesInCli([n.id]),
            },
            {
              id: "reject",
              label: "Reject",
              icon: RadialIcons.close,
              tone: "danger",
              onSelect: () => rejectNodeProposal(n.id),
            },
          ],
        };
      }

      if (n.kind === "sticky" || n.kind === "image") {
        const curColor = n.sticky_color ?? "amber";
        const nextColor =
          STICKY_COLOR_CYCLE[
            (STICKY_COLOR_CYCLE.indexOf(curColor) + 1) % STICKY_COLOR_CYCLE.length
          ];
        return {
          title: n.kind,
          subtitle: n.title,
          items: [
            {
              id: "inspect",
              label: "Inspect",
              icon: RadialIcons.inspect,
              tone: "primary",
              onSelect: () => openInspector(n.id),
            },
            n.kind === "sticky"
              ? {
                  id: "cycle-color",
                  label: "Color",
                  sublabel: nextColor,
                  icon: RadialIcons.sparkle,
                  tone: "warning",
                  onSelect: () => updateNode(n.id, { sticky_color: nextColor }),
                }
              : {
                  id: "copy-ctx",
                  label: "Copy Ctx",
                  icon: RadialIcons.copy,
                  onSelect: () => void copyNodeContext(n.id),
                },
            {
              id: "crystallize",
              label: "Crystallize",
              icon: RadialIcons.sparkle,
              tone: "accent",
              onSelect: () => void crystallizeMoodboard("cli"),
            },
            {
              id: "queue",
              label: "Queue",
              icon: RadialIcons.queue,
              onSelect: () =>
                void enqueueNodesTask([n.id], `Crystallize/implement "${n.title}" (${n.id})`),
            },
            {
              id: "duplicate",
              label: "Duplicate",
              icon: RadialIcons.duplicate,
              onSelect: () => duplicateNode(n.id),
            },
            {
              id: "delete",
              label: "Delete",
              icon: RadialIcons.trash,
              tone: "danger",
              onSelect: () => deleteNode(n.id),
            },
          ],
        };
      }

      const nextStatus =
        STATUS_CYCLE[(STATUS_CYCLE.indexOf(n.status) + 1) % STATUS_CYCLE.length];
      const hasKids = (childStats.get(n.id)?.total ?? 0) > 0;
      return {
        title: n.kind.replace("_", " "),
        subtitle: n.title,
        items: [
          {
            id: "inspect",
            label: "Inspect",
            icon: RadialIcons.inspect,
            tone: "primary",
            onSelect: () => openInspector(n.id),
          },
          {
            id: "cycle-status",
            label: "Status",
            sublabel: nextStatus.replace("_", " "),
            icon: RadialIcons.status,
            onSelect: () => updateNode(n.id, { status: nextStatus }),
          },
          {
            id: "open-layer",
            label: hasKids ? "Open Layer" : "Enter Layer",
            icon: RadialIcons.layer,
            onSelect: () => {
              if (viewMode !== "nested") {
                setViewMode("nested");
                setCurrentParentId(n.id);
              } else {
                handleOpenLayer(n.id);
              }
            },
          },
          {
            id: "copy-ctx",
            label: "Copy Ctx",
            icon: RadialIcons.copy,
            onSelect: () => void copyNodeContext(n.id),
          },
          {
            id: "queue",
            label: "Queue",
            icon: RadialIcons.queue,
            onSelect: () =>
              void enqueueNodesTask([n.id], `Implement "${n.title}" (${n.id})`),
          },
          {
            id: "run-cli",
            label: "Run CLI",
            icon: RadialIcons.terminal,
            tone: "success",
            onSelect: () => void runNodesInCli([n.id]),
          },
          {
            id: "duplicate",
            label: "Duplicate",
            icon: RadialIcons.duplicate,
            onSelect: () => duplicateNode(n.id),
          },
          {
            id: "delete",
            label: "Delete",
            icon: RadialIcons.trash,
            tone: "danger",
            onSelect: () => deleteNode(n.id),
          },
        ],
      };
    }

    // radialMenu.kind === "edge"
    const eModel = graph.edges.find((item) => item.id === radialMenu.edgeId);
    if (!eModel) {
      if (radialMenu.edgeId.startsWith("rollup-")) {
        const [srcId, dstId] = radialMenu.edgeId.slice("rollup-".length).split("->");
        return {
          title: "Roll-up",
          subtitle: `${srcId} → ${dstId}`,
          items: [
            {
              id: "to-source",
              label: "Source",
              icon: RadialIcons.arrowLeft,
              onSelect: () => jumpToNode(srcId),
            },
            {
              id: "to-target",
              label: "Target",
              icon: RadialIcons.arrowRight,
              onSelect: () => jumpToNode(dstId),
            },
            {
              id: "reset-label",
              label: "Reset Pos",
              icon: RadialIcons.layout,
              onSelect: () => updateEdgeLabelOffset(radialMenu.edgeId, null),
            },
            {
              id: "unified",
              label: "Unified View",
              icon: RadialIcons.layer,
              tone: "primary",
              onSelect: () => setViewMode("unified"),
            },
          ],
        };
      }
      return null;
    }

    if (eModel.proposed) {
      return {
        title: "Proposed",
        subtitle: eModel.label ?? `${eModel.source} → ${eModel.target}`,
        items: [
          {
            id: "accept-edge",
            label: "Accept",
            icon: RadialIcons.check,
            tone: "success",
            onSelect: () => acceptEdgeProposal(eModel.id),
          },
          {
            id: "to-source",
            label: "Source",
            icon: RadialIcons.arrowLeft,
            onSelect: () => jumpToNode(eModel.source),
          },
          {
            id: "to-target",
            label: "Target",
            icon: RadialIcons.arrowRight,
            onSelect: () => jumpToNode(eModel.target),
          },
          {
            id: "reject-edge",
            label: "Reject",
            icon: RadialIcons.close,
            tone: "danger",
            onSelect: () => rejectEdgeProposal(eModel.id),
          },
        ],
      };
    }

    const nextKind =
      EDGE_KIND_CYCLE[(EDGE_KIND_CYCLE.indexOf(eModel.kind) + 1) % EDGE_KIND_CYCLE.length];
    return {
      title: eModel.kind.replace("_", " "),
      subtitle: eModel.label ?? `${eModel.source} → ${eModel.target}`,
      items: [
        {
          id: "edit-label",
          label: "Edit Label",
          icon: RadialIcons.inspect,
          tone: "primary",
          onSelect: () =>
            setEdgeLabelEdit({
              edgeId: eModel.id,
              x: radialMenu.x,
              y: radialMenu.y,
              value: eModel.label ?? "",
            }),
        },
        {
          id: "cycle-kind",
          label: "Kind",
          sublabel: nextKind.replace("_", " "),
          icon: RadialIcons.status,
          onSelect: () => updateEdge(eModel.id, { kind: nextKind }),
        },
        {
          id: "reset-label",
          label: "Reset Pos",
          icon: RadialIcons.layout,
          onSelect: () => updateEdgeLabelOffset(eModel.id, null),
        },
        {
          id: "to-source",
          label: "Source",
          icon: RadialIcons.arrowLeft,
          onSelect: () => jumpToNode(eModel.source),
        },
        {
          id: "to-target",
          label: "Target",
          icon: RadialIcons.arrowRight,
          onSelect: () => jumpToNode(eModel.target),
        },
        {
          id: "delete-edge",
          label: "Delete",
          icon: RadialIcons.trash,
          tone: "danger",
          onSelect: () => deleteEdge(eModel.id),
        },
      ],
    };
  }, [
    radialMenu,
    graph,
    layoutDirection,
    snapToGrid,
    viewMode,
    currentParentId,
    undoStack.length,
    childStats,
    startPlacement,
    autoLayoutCurrentLayer,
    fitView,
    toggleSnapToGrid,
    handleClipboardPasteFromMenu,
    ascendLayer,
    setViewMode,
    undo,
    copySelectedContext,
    enqueueNodesTask,
    runNodesInCli,
    crystallizeMoodboard,
    setSelection,
    deleteNodes,
    acceptNodeProposal,
    openInspector,
    copyNodeContext,
    rejectNodeProposal,
    updateNode,
    duplicateNode,
    deleteNode,
    setCurrentParentId,
    handleOpenLayer,
    jumpToNode,
    updateEdgeLabelOffset,
    acceptEdgeProposal,
    rejectEdgeProposal,
    updateEdge,
    deleteEdge,
  ]);

  if (!graph) return null;

  const proposalCount =
    graph.nodes.filter((n) => n.proposed).length +
    graph.edges.filter((e) => e.proposed).length;

  return (
    <div
      ref={canvasContainerRef}
      onMouseDownCapture={(e) => {
        const target = e.target as HTMLElement | null;
        if (e.button === 0) {
          const resizeCtrl = target?.closest(".react-flow__resize-control") as HTMLElement | null;
          if (resizeCtrl) {
            const c = getComputedStyle(resizeCtrl).cursor;
            if (
              c === "ew-resize" ||
              c === "ns-resize" ||
              c === "nwse-resize" ||
              c === "nesw-resize"
            ) {
              setActiveBodyCursor(c);
            }
            return;
          }
          if (
            target?.closest(".react-flow__pane") &&
            !target?.closest(
              ".react-flow__node, .react-flow__edge, .react-flow__controls, .react-flow__minimap, .react-flow__panel, .nodrag, button, input, textarea, select"
            )
          ) {
            leftPanePressRef.current = { x: e.clientX, y: e.clientY, moved: false };
          }
        } else if (e.button === 2) {
          rightPressRef.current = { x: e.clientX, y: e.clientY, moved: false };
        } else if (e.button === 1) {
          middlePressRef.current = { x: e.clientX, y: e.clientY, moved: false };
          if (!target?.closest("input, textarea, select, option")) {
            e.preventDefault();
          }
        }
      }}
      onMouseMoveCapture={(e) => {
        if (leftPanePressRef.current && !leftPanePressRef.current.moved) {
          if (
            Math.hypot(e.clientX - leftPanePressRef.current.x, e.clientY - leftPanePressRef.current.y) > 3
          ) {
            leftPanePressRef.current.moved = true;
            setActiveBodyCursor("crosshair");
          }
        }
        if (rightPressRef.current && !rightPressRef.current.moved) {
          if (
            Math.hypot(e.clientX - rightPressRef.current.x, e.clientY - rightPressRef.current.y) > 6
          ) {
            rightPressRef.current.moved = true;
            setActiveBodyCursor("grabbing");
          }
        }
        if (middlePressRef.current && !middlePressRef.current.moved) {
          if (
            Math.hypot(e.clientX - middlePressRef.current.x, e.clientY - middlePressRef.current.y) > 4
          ) {
            middlePressRef.current.moved = true;
            setActiveBodyCursor("grabbing");
          }
        }
      }}
      onAuxClickCapture={(e) => {
        if (e.button === 1) {
          e.preventDefault();
        }
      }}
      onDragOver={(e) => {
        if (e.dataTransfer?.types?.includes("Files")) {
          e.preventDefault();
        }
      }}
      onDrop={(e) => {
        const files = e.dataTransfer?.files;
        if (!files || files.length === 0) return;
        for (const file of Array.from(files)) {
          if (file.type.startsWith("image/") || /\.(png|jpe?g|webp|gif)$/i.test(file.name)) {
            e.preventDefault();
            void handleImageFile(file, { x: e.clientX, y: e.clientY });
          }
        }
      }}
      className={`relative h-full w-full flex-1 bg-slate-950 ${
        shiftHeld ? "bloxd-shift-held" : ""
      }`}
    >
      {Object.values(activeCliJobs).length > 0 && (
        <div
          className={`pointer-events-auto absolute left-1/2 z-30 flex max-w-[min(92vw,680px)] -translate-x-1/2 flex-col gap-1.5 ${
            proposalCount > 0 ? "top-12" : "top-3"
          }`}
        >
          {Object.values(activeCliJobs).map((job) => (
            <div
              key={job.run_id}
              className="flex items-center gap-2.5 rounded-full border border-sky-400/50 bg-slate-900/95 px-3.5 py-1.5 text-xs shadow-2xl backdrop-blur-md"
            >
              <span className="h-2.5 w-2.5 shrink-0 animate-spin rounded-full border-2 border-sky-400 border-t-transparent" />
              <span className="shrink-0 font-medium text-sky-200">{job.label}</span>
              <span className="shrink-0 font-mono text-[10px] text-slate-400">
                {Math.floor(job.elapsed_ms / 1000)}s
              </span>
              {job.last_line && (
                <span className="min-w-0 truncate text-[11px] text-slate-300">
                  {job.last_line}
                </span>
              )}
              <button
                type="button"
                onClick={() => void cancelCliJob(job.run_id)}
                className="ml-1 shrink-0 cursor-pointer rounded-full border border-rose-500/40 bg-rose-950/60 px-2.5 py-0.5 text-[10px] font-medium text-rose-200 transition hover:bg-rose-900/80"
              >
                Stop
              </button>
            </div>
          ))}
        </div>
      )}
      {proposalCount > 0 && (
        <div className="pointer-events-auto absolute left-1/2 top-3 z-30 flex -translate-x-1/2 items-center gap-2.5 rounded-full border border-sky-400/50 bg-slate-900/95 px-3.5 py-1.5 text-xs shadow-2xl backdrop-blur-md">
          <span className="font-medium text-sky-200">
            {proposalCount} proposal{proposalCount === 1 ? "" : "s"}
          </span>
          <span className="h-3.5 w-px bg-slate-700" />
          <button
            type="button"
            onClick={() => acceptAllProposals()}
            className="cursor-pointer rounded-full bg-emerald-600/90 px-2.5 py-0.5 text-[11px] font-medium text-white transition hover:bg-emerald-500"
          >
            Accept All
          </button>
          <button
            type="button"
            onClick={() => rejectAllProposals()}
            className="cursor-pointer rounded-full border border-rose-500/40 bg-rose-950/60 px-2.5 py-0.5 text-[11px] font-medium text-rose-200 transition hover:bg-rose-900/80"
          >
            Reject All
          </button>
        </div>
      )}
      <ReactFlow
        nodes={rfNodes}
        edges={rfEdges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodesChange={onNodesChange}
        onNodeDragStart={() => {
          setRadialMenu(null);
          setActiveBodyCursor("grabbing");
        }}
        onNodeDragStop={(ev, node) => {
          setActiveBodyCursor(null);
          onNodeDragStop(ev, node);
        }}
        onNodeDoubleClick={(_, node) => openInspector(node.id)}
        onPaneClick={() => {
          setRadialMenu(null);
          setEdgeLabelEdit(null);
        }}
        onPaneContextMenu={onPaneContextMenu}
        onNodeContextMenu={onNodeContextMenu}
        onSelectionContextMenu={onSelectionContextMenu}
        onEdgeContextMenu={onEdgeContextMenu}
        onConnectStart={() => setActiveBodyCursor("crosshair")}
        onConnectEnd={() => setActiveBodyCursor(null)}
        onConnect={onConnect}
        onSelectionStart={() => setActiveBodyCursor("crosshair")}
        onSelectionEnd={() => setActiveBodyCursor(null)}
        onMoveStart={() => {
          setRadialMenu(null);
          setEdgeLabelEdit(null);
        }}
        onMoveEnd={onMoveEnd}
        onDelete={({ nodes: deletedNodes, edges: deletedEdges }) => {
          if (deletedNodes.length > 0) {
            deleteNodes(deletedNodes.map((n) => n.id));
          }
          for (const e of deletedEdges) {
            if (!e.id.startsWith("rollup-")) {
              deleteEdge(e.id);
            }
          }
        }}
        onSelectionChange={onSelectionChange}
        connectionMode={ConnectionMode.Loose}
        elevateNodesOnSelect={false}
        minZoom={0.04}
        maxZoom={6}
        panOnDrag={[1, 2]}
        selectionOnDrag
        selectionKeyCode="Shift"
        multiSelectionKeyCode="Shift"
        snapToGrid={snapToGrid}
        snapGrid={[20, 20]}
        deleteKeyCode={["Delete"]}
        colorMode="dark"
        proOptions={{ hideAttribution: true }}
      >
        <Background
          variant={BackgroundVariant.Dots}
          gap={20}
          size={1}
          color="#334155"
        />
        <Controls className="!border-slate-800 !bg-slate-900 !text-slate-200">
          <ControlButton
            onClick={() => setSettingsOpen((v) => !v)}
            title="Canvas & Wire Settings"
          >
            ⚙
          </ControlButton>
        </Controls>
        {settingsOpen && (
          <div className="pointer-events-auto absolute bottom-4 left-14 z-50 w-64 rounded-xl border border-slate-700 bg-slate-900/95 p-3 shadow-2xl backdrop-blur-md">
            <div className="mb-2.5 flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-100">
                Canvas Settings
              </span>
              <button
                type="button"
                onClick={() => setSettingsOpen(false)}
                className="cursor-pointer text-xs text-slate-400 hover:text-slate-200"
              >
                ✕
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <div className="mb-1.5 font-medium text-slate-300">
                  Wire Routing Style
                </div>
                <div className="space-y-1">
                  {(
                    [
                      { id: "ortho", label: "90° Rounded (Default)" },
                      { id: "circuit", label: "45° Circuit (PCB)" },
                      { id: "bezier", label: "Smooth Bézier" },
                    ] as { id: WireStyle; label: string }[]
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setWireStyle(opt.id)}
                      className={`flex w-full cursor-pointer items-center justify-between rounded-md border px-2.5 py-1.5 text-left transition ${
                        wireStyle === opt.id
                          ? "border-blue-500/60 bg-blue-500/15 text-blue-200"
                          : "border-slate-800 bg-slate-950/60 text-slate-400 hover:border-slate-700 hover:text-slate-200"
                      }`}
                    >
                      <span>{opt.label}</span>
                      {wireStyle === opt.id && (
                        <span className="text-[10px] text-blue-400">✓</span>
                      )}
                    </button>
                  ))}
                </div>
              </div>

              <label className="flex cursor-pointer items-center justify-between border-t border-slate-800 pt-2.5 text-slate-300">
                <span>Snap to 20px Grid</span>
                <input
                  type="checkbox"
                  checked={snapToGrid}
                  onChange={toggleSnapToGrid}
                  className="accent-blue-500"
                />
              </label>
            </div>
          </div>
        )}
        <MiniMap
          pannable
          zoomable
          nodeColor="#3b82f6"
          maskColor="rgba(2, 6, 23, 0.7)"
          className="!border !border-slate-800 !bg-slate-900"
        />
      </ReactFlow>

      {selectedNodeIds.length >= 2 && (
        <div className="pointer-events-auto absolute bottom-5 left-1/2 z-30 flex -translate-x-1/2 items-center gap-2 rounded-full border border-blue-500/40 bg-slate-900/95 px-4 py-1.5 text-xs shadow-2xl backdrop-blur-md">
          <span className="font-medium text-slate-200">
            {selectedNodeIds.length} selected
          </span>
          <button
            type="button"
            onClick={() => copySelectedContext()}
            className="cursor-pointer rounded-full bg-blue-600 px-3 py-1 text-xs font-medium text-white transition hover:bg-blue-500"
          >
            Copy Slice (Ctrl+Shift+C)
          </button>
          <button
            type="button"
            onClick={() =>
              enqueueNodesTask(
                selectedNodeIds,
                `Implement feature slice (${selectedNodeIds.join(", ")})`
              )
            }
            className="cursor-pointer rounded-full border border-sky-500/40 bg-sky-500/15 px-3 py-1 text-xs font-medium text-sky-200 transition hover:bg-sky-500/30"
          >
            Queue Slice
          </button>
          <button
            type="button"
            onClick={() => runNodesInCli(selectedNodeIds)}
            className="cursor-pointer rounded-full border border-emerald-500/40 bg-emerald-500/15 px-3 py-1 text-xs font-medium text-emerald-200 transition hover:bg-emerald-500/30"
          >
            Run in CLI
          </button>
        </div>
      )}

      <ActivityFeed />

      <PlacementOverlay containerRef={canvasContainerRef} />

      {radialMenu && radialDescriptor && (
        <RadialMenu
          open={Boolean(radialMenu)}
          x={radialMenu.x}
          y={radialMenu.y}
          containerWidth={window.innerWidth}
          containerHeight={window.innerHeight}
          title={radialDescriptor.title}
          subtitle={radialDescriptor.subtitle}
          items={radialDescriptor.items}
          onClose={() => setRadialMenu(null)}
        />
      )}

      {edgeLabelEdit && (
        <div
          style={{
            left: Math.min(Math.max(edgeLabelEdit.x, 140), window.innerWidth - 140),
            top: Math.min(Math.max(edgeLabelEdit.y, 70), window.innerHeight - 70),
          }}
          className="fixed z-50 w-64 -translate-x-1/2 -translate-y-1/2 rounded-xl border border-blue-500/50 bg-slate-900/95 p-2.5 shadow-2xl backdrop-blur-md"
        >
          <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Edge Label
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              updateEdge(edgeLabelEdit.edgeId, {
                label: edgeLabelEdit.value.trim() || null,
              });
              setEdgeLabelEdit(null);
            }}
            className="flex items-center gap-1.5"
          >
            <input
              autoFocus
              type="text"
              value={edgeLabelEdit.value}
              onChange={(e) =>
                setEdgeLabelEdit((prev) =>
                  prev ? { ...prev, value: e.target.value } : null
                )
              }
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.stopPropagation();
                  setEdgeLabelEdit(null);
                }
              }}
              placeholder="e.g. sends JWT token..."
              className="min-w-0 flex-1 rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-xs text-slate-100 outline-none focus:border-blue-500"
            />
            <button
              type="submit"
              className="cursor-pointer rounded-md bg-blue-600 px-2 py-1 text-[11px] font-medium text-white hover:bg-blue-500"
            >
              Save
            </button>
          </form>
        </div>
      )}

      {rfNodes.length === 0 && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div className="pointer-events-auto rounded-xl border border-dashed border-slate-700 bg-slate-900/80 px-6 py-5 text-center backdrop-blur-sm">
            <p className="text-sm font-medium text-slate-200">
              {currentParentId
                ? `Layer "${currentParentId}" has no child nodes yet`
                : "This layer has no nodes yet"}
            </p>
            <p className="mt-1 text-xs text-slate-400">
              Add a node to start mapping your architecture (or right-click anywhere).
            </p>
            <button
              type="button"
              onClick={(e) =>
                startPlacement("node", { x: e.clientX, y: e.clientY })
              }
              className="mt-3 cursor-pointer rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-500"
            >
              + Add Node
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function ArchitectureCanvas() {
  return (
    <ReactFlowProvider>
      <CanvasInner />
    </ReactFlowProvider>
  );
}
