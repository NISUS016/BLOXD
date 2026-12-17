import { useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { SaveStatus, useProjectStore } from "../store/useProjectStore";
import { QueueDrawer } from "./QueueDrawer";

function SaveFloppyIcon({ status }: { status: SaveStatus }) {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={`h-4 w-4 ${status === "saving" ? "animate-pulse" : ""}`}
    >
      <path d="M4 3.5h9.5L16.5 6.5V16a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1Z" />
      <path d="M6.5 3.5v4h6v-4" />
      {status === "saved" ? (
        <path d="m7.2 12.6 2 2 3.8-3.8" strokeWidth={1.9} />
      ) : status === "synced" ? (
        <path d="M7 12.5h6m-2-2 2 2-2 2" strokeWidth={1.8} />
      ) : status === "error" ? (
        <path d="M10 10.6v2.8m0 2h.01" strokeWidth={2} />
      ) : (
        <rect x="6.5" y="10.5" width="7" height="4.5" rx="0.6" />
      )}
    </svg>
  );
}

interface ToolbarProps {
  onOpenAddNode: () => void;
  onOpenPalette: () => void;
}

export function Toolbar({ onOpenAddNode, onOpenPalette }: ToolbarProps) {
  const {
    projectPath,
    graph,
    drift,
    taskQueue,
    currentParentId,
    viewMode,
    layoutDirection,
    snapToGrid,
    placementMode,
    selectedNodeId,
    selectedNodeIds,
    selectedEdgeId,
    detectedClis,
    cliCommandTemplate,
    setCliCommandTemplate,
    loading,
    saveStatus,
    lastSavedAt,
    saveError,
    openProject,
    flushSave,
    setViewMode,
    setLayoutDirection,
    toggleSnapToGrid,
    autoLayoutCurrentLayer,
    startPlacement,
    crystallizeMoodboard,
    deleteNode,
    deleteEdge,
    copySelectedContext,
    checkDrift,
    markSynced,
    copyDriftSyncPrompt,
    jumpToNode,
    showToast,
  } = useProjectStore();

  const [driftOpen, setDriftOpen] = useState(false);
  const [queueOpen, setQueueOpen] = useState(false);
  const [crystallizeOpen, setCrystallizeOpen] = useState(false);
  const [pathHovered, setPathHovered] = useState(false);
  const [pathCopied, setPathCopied] = useState(false);
  const [saveHovered, setSaveHovered] = useState(false);

  useEffect(() => {
    if (!pathCopied) return;
    const t = setTimeout(() => setPathCopied(false), 1500);
    return () => clearTimeout(t);
  }, [pathCopied]);

  const handleCopyPath = async () => {
    if (!projectPath) return;
    try {
      await navigator.clipboard.writeText(projectPath);
      setPathCopied(true);
      showToast("Copied project path", "success");
    } catch {
      showToast("Failed to copy path", "error");
    }
  };

  const saveMeta: Record<
    SaveStatus,
    { label: string; desc: string; pill: string; dot: string }
  > = {
    saved: {
      label: "Saved",
      desc: lastSavedAt ? `All changes synced at ${lastSavedAt}` : "All changes synced to .bloxd/",
      pill: "border-emerald-500/40 bg-emerald-500/12 text-emerald-400 hover:bg-emerald-500/20",
      dot: "bg-emerald-400",
    },
    unsaved: {
      label: "Not Saved",
      desc: "Unsaved changes — click or press Ctrl+S to save",
      pill: "border-rose-500/55 bg-rose-500/15 text-rose-400 hover:bg-rose-500/25",
      dot: "bg-rose-400 animate-pulse",
    },
    saving: {
      label: "Saving…",
      desc: "Writing .bloxd/ changes to disk",
      pill: "border-amber-500/50 bg-amber-500/15 text-amber-300",
      dot: "bg-amber-400 animate-pulse",
    },
    error: {
      label: "Save Failed",
      desc: saveError ?? "Could not write to disk — click to retry",
      pill: "border-rose-500/80 bg-rose-500/25 text-rose-300 hover:bg-rose-500/35",
      dot: "bg-rose-500",
    },
    synced: {
      label: "Synced",
      desc: lastSavedAt
        ? `Loaded external agent update at ${lastSavedAt}`
        : "Reloaded external .bloxd/ update",
      pill: "border-sky-500/45 bg-sky-500/15 text-sky-300 hover:bg-sky-500/25",
      dot: "bg-sky-400",
    },
  };
  const currentSaveMeta = saveMeta[saveStatus];

  const driftedEntries = Object.entries(drift?.drifted ?? {});
  const driftedCount = driftedEntries.length;
  const activeQueueCount = (taskQueue?.tasks ?? []).filter(
    (t) => t.status !== "done"
  ).length;
  const hasMoodboardItems = (graph?.nodes ?? []).some(
    (n) => n.kind === "sticky" || n.kind === "image"
  );
  const moodNodeSet = new Set(
    (graph?.nodes ?? [])
      .filter((n) => n.kind === "sticky" || n.kind === "image")
      .map((n) => n.id)
  );
  const selectedCandidate =
    selectedNodeIds.length > 0
      ? selectedNodeIds
      : selectedNodeId
      ? [selectedNodeId]
      : [];
  const selectedMoodCount = selectedCandidate.filter((id) =>
    moodNodeSet.has(id)
  ).length;
  const scopeMoodCount = (graph?.nodes ?? []).filter(
    (n) =>
      (n.kind === "sticky" || n.kind === "image") &&
      (viewMode !== "nested" ||
        currentParentId === null ||
        n.parent_id === currentParentId)
  ).length;
  const activeCliPreset = detectedClis.find(
    (c) => c.template.trim() === cliCommandTemplate.trim()
  );
  const activeCliSelectValue = activeCliPreset ? activeCliPreset.id : "__custom__";

  const handleOpenFolder = async () => {
    const selected = await open({
      directory: true,
      multiple: false,
      title: "Select Project Folder for .bloxd/",
    });
    if (typeof selected === "string") {
      await openProject(selected);
    }
  };

  const handleDeleteSelected = () => {
    if (selectedNodeId) {
      deleteNode(selectedNodeId);
    } else if (selectedEdgeId) {
      deleteEdge(selectedEdgeId);
    }
  };

  const nextDirection = layoutDirection === "LR" ? "TB" : "LR";

  return (
    <header className="relative z-40 flex items-center justify-between gap-2 border-b border-slate-800 bg-slate-950 px-3 py-2">
      <div className="flex min-w-0 items-center gap-2">
        <span className="shrink-0 rounded bg-blue-500/15 px-2 py-0.5 font-mono text-sm font-semibold text-blue-400">
          bloxd
        </span>
        {graph ? (
          <>
            {/* Project title with hover path dialog & 1-click copy */}
            <div
              className="relative min-w-0"
              onMouseEnter={() => setPathHovered(true)}
              onMouseLeave={() => setPathHovered(false)}
            >
              <button
                type="button"
                onClick={() => void handleCopyPath()}
                className="flex max-w-[180px] cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-sm font-medium text-slate-200 transition hover:bg-slate-900 hover:text-white"
              >
                <span className="truncate">{graph.project}</span>
              </button>

              {pathHovered && projectPath && (
                <div className="absolute left-0 top-full z-50 w-80 max-w-[calc(100vw-2rem)] pt-1.5">
                  <div className="rounded-xl border border-slate-700/90 bg-slate-900/95 p-3 shadow-2xl backdrop-blur-md">
                    <div className="mb-1.5 flex items-center justify-between gap-2">
                      <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                        Project Directory
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleCopyPath()}
                        className={`inline-flex cursor-pointer items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium transition ${
                          pathCopied
                            ? "bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/40"
                            : "bg-slate-800 text-slate-200 hover:bg-slate-700"
                        }`}
                      >
                        {pathCopied ? "✓ Copied" : "Copy"}
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleCopyPath()}
                      title="Click to copy path"
                      className="w-full cursor-pointer break-all rounded-lg border border-slate-800 bg-slate-950/90 px-2.5 py-1.5 text-left font-mono text-[11px] text-slate-300 transition hover:border-blue-500/50 hover:text-white"
                    >
                      {projectPath}
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Save state icon with colored SVG states & hover dialogue below */}
            <div
              className="relative shrink-0"
              onMouseEnter={() => setSaveHovered(true)}
              onMouseLeave={() => setSaveHovered(false)}
            >
              <button
                type="button"
                onClick={() => void flushSave()}
                aria-label={currentSaveMeta.label}
                className={`relative inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-md border transition ${currentSaveMeta.pill}`}
              >
                <SaveFloppyIcon status={saveStatus} />
                {saveStatus === "unsaved" && (
                  <span className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-rose-500 ring-2 ring-slate-950" />
                )}
              </button>

              {saveHovered && (
                <div className="absolute left-0 top-full z-50 w-60 pt-1.5">
                  <div className="rounded-xl border border-slate-700/90 bg-slate-900/95 p-2.5 shadow-2xl backdrop-blur-md">
                    <div className="flex items-center gap-2">
                      <span className={`h-2 w-2 shrink-0 rounded-full ${currentSaveMeta.dot}`} />
                      <span className="text-xs font-semibold text-slate-100">
                        {currentSaveMeta.label}
                      </span>
                      <kbd className="ml-auto rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
                        Ctrl+S
                      </kbd>
                    </div>
                    <p className="mt-1 text-[11px] leading-snug text-slate-400">
                      {currentSaveMeta.desc}
                    </p>
                  </div>
                </div>
              )}
            </div>
          </>
        ) : (
          <span className="text-xs text-slate-400">No project opened</span>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        {graph && (
          <>
            <button
              type="button"
              onClick={onOpenPalette}
              title="Quick jump / add (Ctrl+K)"
              className="inline-flex h-7 shrink-0 cursor-pointer items-center whitespace-nowrap rounded-md border border-slate-800 bg-slate-900 px-2 text-xs text-slate-400 transition hover:border-slate-700 hover:text-slate-200"
            >
              Jump… <kbd className="ml-1 text-[10px] text-slate-500">^K</kbd>
            </button>

            <button
              type="button"
              onClick={(e) => {
                if (viewMode === "graph") {
                  onOpenAddNode();
                } else {
                  startPlacement("node", { x: e.clientX, y: e.clientY });
                }
              }}
              title={
                viewMode === "graph"
                  ? "Create a new node"
                  : placementMode === "node"
                  ? "Click canvas to place node (Esc to cancel)"
                  : "Pick up a node and click canvas to place & edit"
              }
              className={`inline-flex h-7 shrink-0 cursor-pointer items-center whitespace-nowrap rounded-md px-2.5 text-xs font-medium text-white transition ${
                placementMode === "node"
                  ? "bg-blue-500 ring-2 ring-blue-300 ring-offset-1 ring-offset-slate-950"
                  : "bg-blue-600 hover:bg-blue-500"
              }`}
            >
              {placementMode === "node" ? "Place Node…" : "+ Node"}
            </button>

            {viewMode !== "graph" && (
              <>
                <button
                  type="button"
                  onClick={(e) => startPlacement("sticky", { x: e.clientX, y: e.clientY })}
                  title={
                    placementMode === "sticky"
                      ? "Click canvas to place sticky note (Esc to cancel)"
                      : "Pick up a sticky note and click canvas to place & edit (or Ctrl+V for images)"
                  }
                  className={`inline-flex h-7 shrink-0 cursor-pointer items-center whitespace-nowrap rounded-md border px-2 text-xs font-medium transition ${
                    placementMode === "sticky"
                      ? "border-amber-300 bg-amber-500/35 text-amber-100 ring-2 ring-amber-300/70"
                      : "border-amber-500/40 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25"
                  }`}
                >
                  {placementMode === "sticky" ? "Place Sticky…" : "+ Sticky"}
                </button>

                {hasMoodboardItems && (
                  <div className="relative shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setCrystallizeOpen((v) => !v);
                        setDriftOpen(false);
                        setQueueOpen(false);
                      }}
                      title="Synthesize sticky & image moodboard nodes into Ghost-Node proposals"
                      className="inline-flex h-7 shrink-0 cursor-pointer items-center whitespace-nowrap rounded-md border border-violet-500/40 bg-violet-500/15 px-2 text-xs font-medium text-violet-200 transition hover:bg-violet-500/25"
                    >
                      Crystallize
                    </button>
                    {crystallizeOpen && (
                      <div className="absolute right-0 top-full z-50 mt-2 w-72 rounded-xl border border-slate-700 bg-slate-900/95 p-2.5 text-xs shadow-2xl backdrop-blur-md">
                        <div className="mb-2 flex items-center justify-between gap-2">
                          <span className="font-semibold text-slate-100">
                            Crystallize Moodboard
                          </span>
                          <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                            {selectedMoodCount > 0
                              ? `${selectedMoodCount} selected`
                              : `${scopeMoodCount} in view`}
                          </span>
                        </div>
                        <div className="mb-2.5">
                          <label className="mb-1 block text-[10px] font-medium text-slate-400">
                            AI CLI Runner
                          </label>
                          <select
                            value={activeCliSelectValue}
                            onChange={(e) => {
                              const picked = detectedClis.find(
                                (c) => c.id === e.target.value
                              );
                              if (picked) {
                                setCliCommandTemplate(picked.template);
                              }
                            }}
                            className="w-full cursor-pointer rounded-md border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] text-slate-100 outline-none focus:border-violet-500"
                          >
                            {detectedClis.map((cli) => (
                              <option key={cli.id} value={cli.id}>
                                {cli.installed
                                  ? `✓ ${cli.label}`
                                  : `○ ${cli.label} (not found)`}
                              </option>
                            ))}
                            {activeCliSelectValue === "__custom__" && (
                              <option value="__custom__">Custom CLI command</option>
                            )}
                          </select>
                          {activeCliPreset && !activeCliPreset.installed && (
                            <p className="mt-1 text-[10px] leading-snug text-amber-300/90">
                              <code>{activeCliPreset.binary}</code> not found on PATH — pick an installed runner or use Queue below.
                            </p>
                          )}
                        </div>
                        <div className="flex flex-col gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              crystallizeMoodboard("cli");
                              setCrystallizeOpen(false);
                            }}
                            className="cursor-pointer rounded-md bg-emerald-600 px-2.5 py-1.5 text-left font-medium text-white hover:bg-emerald-500"
                          >
                            Run in{" "}
                            {activeCliPreset ? activeCliPreset.label : "Custom CLI"}{" "}
                            Now
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              crystallizeMoodboard("queue");
                              setCrystallizeOpen(false);
                            }}
                            className="cursor-pointer rounded-md bg-violet-600 px-2.5 py-1.5 text-left font-medium text-white hover:bg-violet-500"
                          >
                            Queue for MCP Agent (Any IDE)
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              crystallizeMoodboard("copy");
                              setCrystallizeOpen(false);
                            }}
                            className="cursor-pointer rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-left text-slate-200 hover:bg-slate-700"
                          >
                            Copy Crystallize Prompt
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                <div className="inline-flex h-7 shrink-0 items-center overflow-hidden rounded-md border border-slate-800 bg-slate-900 text-xs">
                    <button
                    type="button"
                    onClick={() => autoLayoutCurrentLayer(layoutDirection)}
                    title={`Arrange nodes cleanly with ELK (${layoutDirection})`}
                    className="inline-flex h-full cursor-pointer items-center whitespace-nowrap px-2 font-medium text-slate-200 transition hover:bg-slate-800"
                  >
                    Auto-Layout
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setLayoutDirection(nextDirection);
                      autoLayoutCurrentLayer(nextDirection);
                    }}
                    title="Switch ELK layout direction (LR / TB)"
                    className="inline-flex h-full cursor-pointer items-center whitespace-nowrap border-l border-slate-800 px-1.5 font-mono text-[11px] text-slate-400 transition hover:bg-slate-800 hover:text-slate-200"
                  >
                    {layoutDirection}
                  </button>
                </div>

                <button
                  type="button"
                  onClick={toggleSnapToGrid}
                  title="Toggle 20px Snap-to-Grid"
                  className={`inline-flex h-7 shrink-0 cursor-pointer items-center whitespace-nowrap rounded-md border px-2 text-xs font-medium transition ${
                    snapToGrid
                      ? "border-blue-500/40 bg-blue-500/15 text-blue-300"
                      : "border-slate-800 bg-slate-900 text-slate-400 hover:text-slate-200"
                  }`}
                >
                  Snap
                </button>
              </>
            )}

            <button
              type="button"
              onClick={() => {
                setQueueOpen((v) => !v);
                setDriftOpen(false);
                setCrystallizeOpen(false);
              }}
              title="Open Agent Task Queue & CLI Runner Settings"
              className={`inline-flex h-7 shrink-0 cursor-pointer items-center whitespace-nowrap rounded-md border px-2 text-xs font-medium transition ${
                activeQueueCount > 0
                  ? "border-sky-500/50 bg-sky-500/15 text-sky-200 hover:bg-sky-500/25"
                  : "border-slate-800 bg-slate-900 text-slate-300 hover:border-slate-700"
              }`}
            >
              Queue ({activeQueueCount})
            </button>

            <div className="relative shrink-0">
              <button
                type="button"
                onClick={async () => {
                  await checkDrift();
                  setDriftOpen((v) => !v);
                }}
                title="Check Git drift against linked_files"
                className={`inline-flex h-7 shrink-0 cursor-pointer items-center whitespace-nowrap rounded-md border px-2 text-xs font-medium transition ${
                  driftedCount > 0
                    ? "border-amber-500/50 bg-amber-500/15 text-amber-300 hover:bg-amber-500/25"
                    : "border-slate-800 bg-slate-900 text-slate-300 hover:border-slate-700"
                }`}
              >
                {driftedCount > 0 ? `Drift Δ ${driftedCount}` : "Drift"}
              </button>

              {driftOpen && (
                <div className="absolute right-0 top-full z-50 mt-2 w-80 rounded-xl border border-slate-700 bg-slate-900/95 p-3 shadow-2xl backdrop-blur-md">
                  <div className="mb-2 flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-100">
                      Git Drift Status
                    </span>
                    <button
                      type="button"
                      onClick={() => setDriftOpen(false)}
                      className="cursor-pointer text-xs text-slate-400 hover:text-slate-200"
                    >
                      ✕
                    </button>
                  </div>

                  {!drift?.is_git_repo ? (
                    <p className="text-xs text-slate-400">
                      Not a Git repository (drift detection disabled).
                    </p>
                  ) : driftedCount === 0 ? (
                    <div className="space-y-2">
                      <p className="text-xs text-emerald-300">
                        All linked files are in sync with{" "}
                        <code className="text-[10px] text-slate-400">
                          {drift.head_commit?.slice(0, 7)}
                        </code>
                        .
                      </p>
                      <button
                        type="button"
                        onClick={() => markSynced([])}
                        className="cursor-pointer rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-700"
                      >
                        Pin Baseline to HEAD
                      </button>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      <div className="max-h-48 space-y-1.5 overflow-y-auto">
                        {driftedEntries.map(([nodeId, files]) => (
                          <div
                            key={nodeId}
                            className="rounded-md border border-slate-800 bg-slate-950/70 p-2 text-xs"
                          >
                            <div className="flex items-center justify-between">
                              <button
                                type="button"
                                onClick={() => {
                                  jumpToNode(nodeId);
                                  setDriftOpen(false);
                                }}
                                className="cursor-pointer font-mono font-semibold text-amber-300 hover:underline"
                              >
                                {nodeId}
                              </button>
                              <span className="text-[10px] text-slate-400">
                                {files.length} file(s)
                              </span>
                            </div>
                            <div className="mt-1 truncate font-mono text-[10px] text-slate-400">
                              {files.join(", ")}
                            </div>
                          </div>
                        ))}
                      </div>

                      <div className="flex items-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() =>
                            copyDriftSyncPrompt(driftedEntries.map(([id]) => id))
                          }
                          className="flex-1 cursor-pointer rounded-md bg-blue-600 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-blue-500"
                        >
                          Copy Sync Prompt
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            markSynced(driftedEntries.map(([id]) => id))
                          }
                          className="cursor-pointer rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-200 hover:bg-slate-700"
                        >
                          Mark Synced
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            {selectedNodeIds.length > 0 && (
              <button
                type="button"
                onClick={() => copySelectedContext()}
                title="Copy scoped context (Ctrl+Shift+C)"
                className="inline-flex h-7 shrink-0 cursor-pointer items-center whitespace-nowrap rounded-md border border-blue-500/40 bg-blue-950/40 px-2 text-xs font-medium text-blue-300 transition hover:bg-blue-900/60"
              >
                {selectedNodeIds.length >= 2
                  ? `Slice (${selectedNodeIds.length})`
                  : "Context"}
              </button>
            )}

            {(selectedNodeId || selectedEdgeId) && (
              <button
                type="button"
                onClick={handleDeleteSelected}
                title={`Delete selected ${selectedNodeId ? "node" : "edge"} (Del)`}
                className="inline-flex h-7 shrink-0 cursor-pointer items-center whitespace-nowrap rounded-md border border-rose-500/40 bg-rose-950/40 px-2 text-xs font-medium text-rose-300 transition hover:bg-rose-900/60"
              >
                Delete
              </button>
            )}

            <div className="inline-flex h-7 shrink-0 items-center rounded-md border border-slate-800 bg-slate-900 p-0.5 text-xs">
              <button
                type="button"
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
                onClick={() => setViewMode("graph")}
                className={`inline-flex h-full cursor-pointer items-center whitespace-nowrap rounded px-2 font-medium transition ${
                  viewMode === "graph"
                    ? "bg-slate-800 text-slate-100"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                Graph
              </button>
            </div>
          </>
        )}

        <button
          type="button"
          onClick={handleOpenFolder}
          disabled={loading}
          title="Open another project folder"
          className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md border border-slate-700 bg-slate-900 px-2.5 text-xs font-medium text-slate-200 transition hover:border-slate-600 hover:bg-slate-800 disabled:opacity-50"
        >
          <svg
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.5}
            className="h-3.5 w-3.5 text-slate-400"
          >
            <path
              strokeLinejoin="round"
              d="M2 4.2A1.2 1.2 0 0 1 3.2 3h3l1.3 1.4h5.3A1.2 1.2 0 0 1 14 5.6v6.2a1.2 1.2 0 0 1-1.2 1.2H3.2A1.2 1.2 0 0 1 2 11.8V4.2Z"
            />
          </svg>
          {loading ? "Opening…" : "Open"}
        </button>
      </div>
      <QueueDrawer open={queueOpen} onClose={() => setQueueOpen(false)} />
    </header>
  );
}
