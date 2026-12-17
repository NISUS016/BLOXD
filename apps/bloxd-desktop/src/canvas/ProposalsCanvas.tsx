import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  applyNodeChanges,
  Background,
  BackgroundVariant,
  ControlButton,
  Controls,
  Edge,
  MarkerType,
  MiniMap,
  Node,
  NodeChange,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";

import { EdgeKind, EdgeRoute, NodeLayout } from "../bindings";
import { useProjectStore } from "../store/useProjectStore";
import { BloxdEdge } from "./BloxdEdge";
import { BloxdFlowNodeData, BloxdNode } from "./BloxdNode";
import { computeElkLayout, computeFallbackGridLayout } from "./layout";

const nodeTypes = { bloxd: BloxdNode };
const edgeTypes = { bloxd: BloxdEdge };

const KIND_EDGE_COLORS: Record<EdgeKind, string> = {
  data_flow: "#38bdf8",
  dependency: "#a78bfa",
  sequence: "#34d399",
  triggers: "#fbbf24",
};

function ProposalsCanvasInner() {
  const {
    graph,
    checklists,
    implReport,
    agentState,
    activeCliJobs,
    layoutDirection,
    snapToGrid,
    selectedNodeIds,
    setViewMode,
    setLayoutDirection,
    setSelection,
    openInspector,
    jumpToNode,
    acceptNodeProposal,
    rejectNodeProposal,
    rejectEdgeProposal,
    acceptAllProposals,
    rejectAllProposals,
    promoteNodeToMain,
    promoteCodedNodes,
    checkImplementation,
    verifyImplementationInCli,
    runNodesInCli,
    cancelCliJob,
    deleteNodes,
    deleteEdge,
  } = useProjectStore();

  const { fitView } = useReactFlow();
  const [rfNodes, setRfNodes] = useState<Node[]>([]);
  const [posMap, setPosMap] = useState<Record<string, NodeLayout>>({});
  const [routeMap, setRouteMap] = useState<Record<string, EdgeRoute>>({});
  const [checking, setChecking] = useState(false);
  const lastTopoKeyRef = useRef<string>("");
  const elkGenRef = useRef(0);
  const fitRafRef = useRef<number | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (fitRafRef.current !== null) {
        cancelAnimationFrame(fitRafRef.current);
      }
    };
  }, []);

  const subgraph = useMemo(() => {
    if (!graph) {
      return {
        workingNodes: [],
        anchorNodes: [],
        allNodes: [],
        edges: [],
        proposedCount: 0,
        stagedCount: 0,
        readyCount: 0,
      };
    }

    const byId = new Map(graph.nodes.map((n) => [n.id, n]));
    const workingNodes = graph.nodes.filter((n) => n.proposed || n.staged);
    const workingIds = new Set(workingNodes.map((n) => n.id));

    const relevantEdges = graph.edges.filter(
      (e) =>
        e.proposed || workingIds.has(e.source) || workingIds.has(e.target)
    );

    const anchorIds = new Set<string>();
    for (const e of relevantEdges) {
      if (!workingIds.has(e.source) && byId.has(e.source)) {
        anchorIds.add(e.source);
      }
      if (!workingIds.has(e.target) && byId.has(e.target)) {
        anchorIds.add(e.target);
      }
    }

    const anchorNodes = [...anchorIds]
      .map((id) => byId.get(id))
      .filter((n): n is NonNullable<typeof n> => Boolean(n));

    const allNodes = [...workingNodes, ...anchorNodes];
    const proposedCount =
      workingNodes.filter((n) => n.proposed).length +
      relevantEdges.filter((e) => e.proposed).length;
    const stagedCount = workingNodes.filter(
      (n) => !n.proposed && n.staged
    ).length;
    const readyCount = workingNodes.filter(
      (n) =>
        n.staged &&
        (n.status === "done" || Boolean(implReport?.nodes[n.id]?.ready_to_promote))
    ).length;

    return {
      workingNodes,
      anchorNodes,
      allNodes,
      edges: relevantEdges,
      proposedCount,
      stagedCount,
      readyCount,
    };
  }, [graph, implReport]);

  const runSubgraphElk = useCallback(async () => {
    const myGen = ++elkGenRef.current;
    if (subgraph.allNodes.length === 0) {
      setPosMap({});
      setRouteMap({});
      return;
    }

    const seedSizes: Record<string, NodeLayout> = {};
    for (const n of subgraph.allNodes) {
      seedSizes[n.id] = { x: 0, y: 0, width: 260, height: 146 };
    }

    try {
      const elkResult = await computeElkLayout(
        subgraph.allNodes,
        subgraph.edges,
        layoutDirection,
        seedSizes,
        70
      );
      if (!mountedRef.current || myGen !== elkGenRef.current) return;
      const nextPos: Record<string, NodeLayout> = {};
      for (const n of subgraph.allNodes) {
        const p = elkResult.nodePositions[n.id] ?? { x: 60, y: 70 };
        nextPos[n.id] = { x: p.x, y: p.y, width: 260, height: 146 };
      }
      setPosMap(nextPos);
      setRouteMap(elkResult.edgeRoutes);
    } catch {
      if (!mountedRef.current || myGen !== elkGenRef.current) return;
      const grid = computeFallbackGridLayout(
        subgraph.allNodes,
        layoutDirection,
        70,
        undefined,
        seedSizes
      );
      const nextPos: Record<string, NodeLayout> = {};
      for (const n of subgraph.allNodes) {
        const p = grid[n.id] ?? { x: 60, y: 70 };
        nextPos[n.id] = { x: p.x, y: p.y, width: 260, height: 146 };
      }
      setPosMap(nextPos);
      setRouteMap({});
    }

    if (fitRafRef.current !== null) cancelAnimationFrame(fitRafRef.current);
    fitRafRef.current = requestAnimationFrame(() => {
      fitRafRef.current = null;
      if (mountedRef.current) {
        fitView({ padding: 0.25, duration: 220 });
      }
    });
  }, [subgraph.allNodes, subgraph.edges, layoutDirection, fitView]);

  // Automatically re-layout whenever proposal/staged topology or direction changes
  const topoKey = useMemo(() => {
    const nIds = subgraph.allNodes.map((n) => n.id).sort().join(",");
    const eIds = subgraph.edges.map((e) => e.id).sort().join(",");
    return `${graph?.project ?? ""}:${layoutDirection}:${nIds}|${eIds}`;
  }, [graph?.project, layoutDirection, subgraph.allNodes, subgraph.edges]);

  useEffect(() => {
    if (lastTopoKeyRef.current === topoKey) return;
    lastTopoKeyRef.current = topoKey;
    void runSubgraphElk();
  }, [topoKey, runSubgraphElk]);

  useEffect(() => {
    if (!graph) return;
    void checkImplementation().catch(() => {});
  }, [graph, checkImplementation]);

  const cliNodeWorkMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const job of Object.values(activeCliJobs)) {
      for (const nid of job.node_ids) {
        map.set(nid, job.last_line || job.label);
      }
    }
    return map;
  }, [activeCliJobs]);

  useEffect(() => {
    const anchorSet = new Set(subgraph.anchorNodes.map((n) => n.id));
    const workingSet = new Set(subgraph.workingNodes.map((n) => n.id));

    const nextNodes: Node[] = subgraph.allNodes.map((n, idx) => {
      const saved = posMap[n.id];
      const isAnchor = anchorSet.has(n.id) && !workingSet.has(n.id);
      const isFocused = agentState?.active_node_id === n.id;

      return {
        id: n.id,
        type: "bloxd",
        zIndex: isAnchor ? 2 : 8,
        position: saved
          ? { x: saved.x, y: saved.y }
          : { x: 80 + (idx % 3) * 310, y: 80 + Math.floor(idx / 3) * 180 },
        style: {
          width: saved?.width ?? 260,
          height: saved?.height ?? 146,
        },
        selected: selectedNodeIds.includes(n.id),
        data: {
          model: n,
          childCount: 0,
          doneCount: 0,
          checklist: checklists[n.id],
          implStatus: implReport?.nodes[n.id],
          isAnchor,
          activeAgent: isFocused
            ? {
                agent: agentState?.active_agent ?? "Agent",
                message: agentState?.active_message,
              }
            : null,
          cliWorking: cliNodeWorkMap.get(n.id) ?? null,
          onJumpToNode: jumpToNode,
          onAcceptProposal: acceptNodeProposal,
          onRejectProposal: rejectNodeProposal,
          onPromoteStaged: promoteNodeToMain,
          onRunStagedCli: (id) =>
            void runNodesInCli(
              [id],
              `Implement staged node "${n.title}" (${id}) cleanly. Populate linked_files, check off tasks in specs/${id}.md, and update status to "done" once implemented.`
            ),
        } satisfies BloxdFlowNodeData,
      };
    });

    setRfNodes(nextNodes);
  }, [
    subgraph.allNodes,
    subgraph.anchorNodes,
    subgraph.workingNodes,
    posMap,
    checklists,
    implReport,
    agentState,
    cliNodeWorkMap,
    selectedNodeIds,
    jumpToNode,
    acceptNodeProposal,
    rejectNodeProposal,
    promoteNodeToMain,
    runNodesInCli,
  ]);

  const rfEdges: Edge[] = useMemo(() => {
    const visibleIds = new Set(rfNodes.map((n) => n.id));
    const defaultSourceHandle = layoutDirection === "TB" ? "bottom" : "right";
    const defaultTargetHandle = layoutDirection === "TB" ? "top" : "left";
    return subgraph.edges
      .filter((e) => visibleIds.has(e.source) && visibleIds.has(e.target))
      .map((e) => {
        const storedRoute = routeMap[e.id];
        const color = KIND_EDGE_COLORS[e.kind] ?? "#60a5fa";
        return {
          id: e.id,
          source: e.source,
          target: e.target,
          sourceHandle: storedRoute?.source_side ?? defaultSourceHandle,
          targetHandle: storedRoute?.target_side ?? defaultTargetHandle,
          type: "bloxd",
          label: e.label ?? undefined,
          data: {
            elkRoute: storedRoute,
            proposed: e.proposed,
            proposalNote: e.proposal_note,
          },
          style: {
            stroke: color,
            strokeWidth: 1.85,
          },
          markerEnd: {
            type: MarkerType.ArrowClosed,
            color,
          },
        };
      });
  }, [rfNodes, subgraph.edges, routeMap, layoutDirection]);

  const workingNodeIds = useMemo(
    () => new Set(subgraph.workingNodes.map((n) => n.id)),
    [subgraph.workingNodes]
  );

  const onNodesChange = useCallback(
    (changes: NodeChange[]) => {
      const filtered = changes.filter(
        (c) => c.type !== "remove" || workingNodeIds.has(c.id)
      );
      if (filtered.length > 0) {
        setRfNodes((nds) => applyNodeChanges(filtered, nds));
      }
    },
    [workingNodeIds]
  );

  const onNodeDragStop = useCallback(
    (_: unknown, node: Node) => {
      setPosMap((prev) => ({
        ...prev,
        [node.id]: {
          x: Math.round(node.position.x),
          y: Math.round(node.position.y),
          width: prev[node.id]?.width ?? 260,
          height: prev[node.id]?.height ?? 146,
        },
      }));
      setRouteMap((prev) => {
        const next = { ...prev };
        for (const e of subgraph.edges) {
          if (e.source === node.id || e.target === node.id) {
            delete next[e.id];
          }
        }
        return next;
      });
    },
    [subgraph.edges]
  );

  const handleCheckCode = async () => {
    setChecking(true);
    try {
      await checkImplementation();
    } finally {
      if (mountedRef.current) setChecking(false);
    }
  };

  const activeJobs = Object.values(activeCliJobs);

  if (!graph) return null;

  return (
    <div
      className="relative h-full w-full flex-1 bg-slate-950"
      onMouseDownCapture={(e) => {
        if (e.button === 1) e.preventDefault();
      }}
      onAuxClickCapture={(e) => {
        if (e.button === 1) {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
    >
      {/* Proposals & Staging Top Control Pill */}
      <div className="pointer-events-none absolute inset-x-0 top-3 z-30 flex flex-col items-center gap-2 px-4">
        <div className="pointer-events-auto flex flex-wrap items-center gap-2 rounded-full border border-slate-700/80 bg-slate-900/95 px-3.5 py-1.5 text-xs shadow-2xl backdrop-blur-md">
          <span className="font-medium text-sky-300">
            {subgraph.proposedCount} proposed
          </span>
          <span className="text-slate-600">·</span>
          <span className="font-medium text-violet-300">
            {subgraph.stagedCount} staged uncoded
          </span>

          {(subgraph.proposedCount > 0 || subgraph.stagedCount > 0) && (
            <>
              <span className="h-3.5 w-px bg-slate-700" />
              <button
                type="button"
                onClick={() => void handleCheckCode()}
                disabled={checking}
                title="Instant zero-token scan of linked files & spec checklists"
                className="cursor-pointer rounded-full border border-slate-700 bg-slate-800 px-2.5 py-0.5 text-[11px] font-medium text-slate-200 transition hover:bg-slate-700 disabled:opacity-50"
              >
                {checking ? "Checking…" : "Check Code %"}
              </button>
              <button
                type="button"
                onClick={() => void verifyImplementationInCli()}
                title="Run AI CLI audit to verify real source implementation & update checklists"
                className="cursor-pointer rounded-full border border-sky-500/40 bg-sky-500/15 px-2.5 py-0.5 text-[11px] font-medium text-sky-200 transition hover:bg-sky-500/30"
              >
                Deep Verify (AI)
              </button>
            </>
          )}

          {subgraph.proposedCount > 0 && (
            <>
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
            </>
          )}

          {subgraph.stagedCount > 0 && (
            <button
              type="button"
              onClick={() => promoteCodedNodes()}
              title="Promote staged nodes marked done or 100% implemented onto Main"
              className={`cursor-pointer rounded-full px-2.5 py-0.5 text-[11px] font-medium transition ${
                subgraph.readyCount > 0
                  ? "bg-emerald-600 text-white hover:bg-emerald-500"
                  : "border border-slate-700 bg-slate-800 text-slate-300 hover:bg-slate-700"
              }`}
            >
              Promote Coded ({subgraph.readyCount})
            </button>
          )}
        </div>

        {activeJobs.length > 0 && (
          <div className="pointer-events-auto flex flex-col items-center gap-1.5">
            {activeJobs.map((job) => (
              <div
                key={job.run_id}
                className="flex max-w-xl items-center gap-2.5 rounded-full border border-sky-400/50 bg-slate-900/95 px-3.5 py-1.5 text-xs shadow-2xl backdrop-blur-md"
              >
                <span className="h-2.5 w-2.5 shrink-0 animate-spin rounded-full border-2 border-sky-400 border-t-transparent" />
                <span className="shrink-0 font-medium text-sky-200">
                  {job.label}
                </span>
                <span className="shrink-0 font-mono text-[11px] text-slate-400">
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
      </div>

      {subgraph.allNodes.length === 0 && subgraph.edges.length === 0 ? (
        <div className="flex h-full items-center justify-center p-8">
          <div className="max-w-md rounded-2xl border border-slate-800 bg-slate-900/70 p-6 text-center shadow-2xl">
            <div className="mb-2 text-sm font-semibold text-slate-100">
              No Proposals or Uncoded Staged Items
            </div>
            <p className="mb-4 text-xs leading-relaxed text-slate-400">
              Your main architecture canvas stays completely untouched when AI
              agents propose ideas. Select a Sticky Note on Main and click{" "}
              <strong className="text-violet-300">Crystallize</strong> (or use{" "}
              <code className="rounded bg-slate-800 px-1 py-0.5 text-slate-200">
                propose_node
              </code>
              ) to review and build new features here before promoting them.
            </p>
            <button
              type="button"
              onClick={() => setViewMode("nested")}
              className="cursor-pointer rounded-lg bg-blue-600 px-4 py-1.5 text-xs font-medium text-white transition hover:bg-blue-500"
            >
              Back to Architecture
            </button>
          </div>
        </div>
      ) : (
        <ReactFlow
          nodes={rfNodes}
          edges={rfEdges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          onNodesChange={onNodesChange}
          onNodeDragStop={onNodeDragStop}
          onNodeDoubleClick={(_, node) => openInspector(node.id)}
          onNodeClick={(e, node) => {
            if (!e.shiftKey && !e.ctrlKey && !e.metaKey) {
              setSelection(node.id, null, [node.id]);
            }
          }}
          onSelectionChange={({ nodes, edges }) => {
            const nIds = nodes.map((n) => n.id);
            const firstNode = nIds[0] ?? null;
            const firstEdge = firstNode ? null : edges[0]?.id ?? null;
            setSelection(firstNode, firstEdge, nIds);
          }}
          onEdgeClick={(_, edge) => setSelection(null, edge.id, [])}
          onPaneClick={() => setSelection(null, null, [])}
          onDelete={({ nodes, edges }) => {
            const deletable = nodes
              .map((n) => n.id)
              .filter((id) => workingNodeIds.has(id));
            if (deletable.length > 0) {
              deleteNodes(deletable);
            }
            for (const e of edges) {
              if (e.data?.proposed) {
                rejectEdgeProposal(e.id);
              } else if (
                workingNodeIds.has(e.source) ||
                workingNodeIds.has(e.target)
              ) {
                deleteEdge(e.id);
              }
            }
          }}
          snapToGrid={snapToGrid}
          snapGrid={[20, 20]}
          elevateNodesOnSelect={false}
          panOnDrag={[1, 2]}
          selectionOnDrag
          minZoom={0.04}
          maxZoom={6}
          fitView
        >
          <Background variant={BackgroundVariant.Dots} gap={20} size={1} color="#1e293b" />
          <Controls position="bottom-left">
            <ControlButton
              onClick={() => {
                const next = layoutDirection === "LR" ? "TB" : "LR";
                setLayoutDirection(next);
              }}
              title="Toggle LR / TB proposal layout"
            >
              <span className="font-mono text-[9px] font-bold">{layoutDirection}</span>
            </ControlButton>
            <ControlButton
              onClick={() => void runSubgraphElk()}
              title="Re-layout Proposals view"
            >
              <span className="text-[11px]">↻</span>
            </ControlButton>
          </Controls>
          <MiniMap
            position="bottom-right"
            className="!border-slate-800 !bg-slate-900/90"
            nodeColor={(n) => {
              const d = n.data as BloxdFlowNodeData | undefined;
              if (d?.isAnchor) return "#334155";
              if (d?.model?.proposed) return "#38bdf8";
              return "#a78bfa";
            }}
          />
        </ReactFlow>
      )}
    </div>
  );
}

export function ProposalsCanvas() {
  return (
    <ReactFlowProvider>
      <ProposalsCanvasInner />
    </ReactFlowProvider>
  );
}
