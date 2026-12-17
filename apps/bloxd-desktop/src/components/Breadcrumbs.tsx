import { useMemo } from "react";
import { BloxdNode } from "../bindings";
import { isMainVisibleNode, useProjectStore } from "../store/useProjectStore";

export function Breadcrumbs() {
  const {
    graph,
    currentParentId,
    viewMode,
    layerHistory,
    historyIndex,
    setViewMode,
    setCurrentParentId,
    goBackLayer,
    goForwardLayer,
  } = useProjectStore();

  const { proposalCount, stagedCount } = useMemo(() => {
    if (!graph) return { proposalCount: 0, stagedCount: 0 };
    let proposed = 0;
    let staged = 0;
    for (const n of graph.nodes) {
      if (n.proposed) proposed += 1;
      else if (n.staged) staged += 1;
    }
    for (const e of graph.edges) {
      if (e.proposed) proposed += 1;
    }
    return { proposalCount: proposed, stagedCount: staged };
  }, [graph]);

  if (!graph) return null;

  const canBack = historyIndex > 0;
  const canForward = historyIndex < layerHistory.length - 1;
  const pendingTabCount = proposalCount + stagedCount;

  const historyButtons = (
    <div className="mr-2 flex shrink-0 items-center gap-0.5">
      <button
        type="button"
        onClick={goBackLayer}
        disabled={!canBack}
        aria-label="Back layer"
        title="Back (Mouse4 / Alt+Left)"
        className="cursor-pointer rounded px-1.5 py-0.5 text-xs font-semibold text-slate-300 transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-30"
      >
        ←
      </button>
      <button
        type="button"
        onClick={goForwardLayer}
        disabled={!canForward}
        aria-label="Forward layer"
        title="Forward (Mouse5 / Alt+Right)"
        className="cursor-pointer rounded px-1.5 py-0.5 text-xs font-semibold text-slate-300 transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-30"
      >
        →
      </button>
    </div>
  );

  const viewTabs = (
    <div
      role="tablist"
      aria-label="Workspace views"
      className="inline-flex h-7 shrink-0 items-center gap-0.5 rounded-md border border-slate-800 bg-slate-900 p-0.5 text-xs"
    >
      <button
        type="button"
        role="tab"
        aria-selected={viewMode === "nested"}
        onClick={() => setViewMode("nested")}
        className={`inline-flex h-full cursor-pointer items-center whitespace-nowrap rounded px-2 font-medium transition ${
          viewMode === "nested"
            ? "bg-slate-800 text-slate-100"
            : "text-slate-400 hover:text-slate-200"
        }`}
      >
        Nested
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={viewMode === "unified"}
        onClick={() => setViewMode("unified")}
        className={`inline-flex h-full cursor-pointer items-center whitespace-nowrap rounded px-2 font-medium transition ${
          viewMode === "unified"
            ? "bg-slate-800 text-slate-100"
            : "text-slate-400 hover:text-slate-200"
        }`}
      >
        Unified
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={viewMode === "graph"}
        onClick={() => setViewMode("graph")}
        className={`inline-flex h-full cursor-pointer items-center whitespace-nowrap rounded px-2 font-medium transition ${
          viewMode === "graph"
            ? "bg-slate-800 text-slate-100"
            : "text-slate-400 hover:text-slate-200"
        }`}
      >
        Graph
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={viewMode === "proposals"}
        onClick={() => setViewMode("proposals")}
        title="Isolated AI Proposals & Uncoded Staged Nodes"
        className={`inline-flex h-full cursor-pointer items-center gap-1.5 whitespace-nowrap rounded px-2 font-medium transition ${
          viewMode === "proposals"
            ? "bg-sky-500/20 text-sky-200 ring-1 ring-sky-400/40"
            : pendingTabCount > 0
            ? "text-sky-300 hover:bg-slate-800"
            : "text-slate-400 hover:text-slate-200"
        }`}
      >
        <span>Proposals</span>
        {pendingTabCount > 0 && (
          <span className="rounded-full bg-sky-500/25 px-1.5 py-0.5 font-mono text-[10px] font-semibold leading-none text-sky-200">
            {pendingTabCount}
          </span>
        )}
      </button>
    </div>
  );

  const renderLeftContent = () => {
    if (viewMode === "unified") {
      return (
        <>
          <span className="rounded bg-blue-500/15 px-2 py-0.5 font-medium text-blue-300">
            Unified Overview
          </span>
          <span className="truncate text-slate-400">
            Showing implemented &amp; active architecture across all layers
          </span>
        </>
      );
    }
    if (viewMode === "graph") {
      return (
        <>
          <span className="rounded bg-violet-500/15 px-2 py-0.5 font-medium text-violet-300">
            Graph View
          </span>
          <span className="truncate text-slate-400">
            Click a node to select · Double-click to inspect
          </span>
        </>
      );
    }
    if (viewMode === "proposals") {
      return (
        <>
          <span className="rounded bg-sky-500/15 px-2 py-0.5 font-medium text-sky-300">
            Proposals &amp; Staging
          </span>
          <span className="truncate text-slate-400">
            Isolated from Main until coded &amp; promoted
          </span>
        </>
      );
    }

    const byId = new Map<string, BloxdNode>(
      graph.nodes.filter(isMainVisibleNode).map((n) => [n.id, n])
    );
    const trail: BloxdNode[] = [];
    let cursor = currentParentId;
    const guard = new Set<string>();

    while (cursor && !guard.has(cursor)) {
      guard.add(cursor);
      const node = byId.get(cursor);
      if (!node) break;
      trail.unshift(node);
      cursor = node.parent_id;
    }

    const staleParent = currentParentId !== null && trail.length === 0;

    return (
      <>
        <button
          type="button"
          onClick={() => setCurrentParentId(null)}
          className={`cursor-pointer rounded px-1.5 py-0.5 transition ${
            currentParentId === null || staleParent
              ? "bg-slate-800 font-semibold text-slate-100"
              : "text-slate-400 hover:bg-slate-800/60 hover:text-slate-200"
          }`}
        >
          Root
        </button>

        {trail.map((node, idx) => {
          const isLast = idx === trail.length - 1;
          return (
            <div key={node.id} className="flex items-center gap-1.5">
              <span className="text-slate-600">/</span>
              <button
                type="button"
                onClick={() => setCurrentParentId(node.id)}
                className={`cursor-pointer rounded px-1.5 py-0.5 transition ${
                  isLast
                    ? "bg-slate-800 font-semibold text-slate-100"
                    : "text-slate-400 hover:bg-slate-800/60 hover:text-slate-200"
                }`}
              >
                {node.title}
              </button>
            </div>
          );
        })}
      </>
    );
  };

  return (
    <nav
      aria-label="Layer navigation and view tabs"
      className="flex items-center justify-between gap-3 border-b border-slate-800 bg-slate-900/40 px-4 py-1.5 text-xs"
    >
      <div className="flex min-w-0 items-center gap-1.5">
        {historyButtons}
        {renderLeftContent()}
      </div>
      {viewTabs}
    </nav>
  );
}
