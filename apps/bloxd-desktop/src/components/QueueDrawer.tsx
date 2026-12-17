import { useState } from "react";
import { TaskStatus } from "../bindings";
import { useProjectStore } from "../store/useProjectStore";

const STATUS_BADGE: Record<TaskStatus, string> = {
  pending: "border-slate-600 bg-slate-800 text-slate-300",
  claimed: "border-amber-500/50 bg-amber-500/20 text-amber-300",
  done: "border-emerald-500/50 bg-emerald-500/20 text-emerald-300",
};

export function QueueDrawer({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const {
    taskQueue,
    detectedClis,
    cliCommandTemplate,
    setCliCommandTemplate,
    cancelQueuedTask,
    clearDoneTasks,
    runQueuedTaskInCli,
    jumpToNode,
  } = useProjectStore();

  const [showCliConfig, setShowCliConfig] = useState(false);

  if (!open) return null;

  const tasks = [...(taskQueue?.tasks ?? [])].reverse();
  const doneCount = tasks.filter((t) => t.status === "done").length;

  return (
    <div className="absolute right-4 top-14 z-50 w-96 rounded-xl border border-slate-700 bg-slate-900/95 p-3 shadow-2xl backdrop-blur-md">
      <div className="mb-2.5 flex items-center justify-between">
        <span className="text-xs font-semibold text-slate-100">
          Agent Task Queue
        </span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowCliConfig((v) => !v)}
            className="cursor-pointer rounded border border-slate-700 bg-slate-800 px-2 py-0.5 text-[10px] text-slate-300 hover:bg-slate-700"
          >
            CLI Runner
          </button>
          {doneCount > 0 && (
            <button
              type="button"
              onClick={() => clearDoneTasks()}
              className="cursor-pointer text-[10px] text-slate-400 hover:text-slate-200"
            >
              Clear Done
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="cursor-pointer text-xs text-slate-400 hover:text-slate-200"
          >
            ✕
          </button>
        </div>
      </div>

      {showCliConfig && (
        <div className="mb-3 space-y-2 rounded-lg border border-slate-800 bg-slate-950/80 p-2.5 text-[11px]">
          <div className="flex flex-wrap gap-1">
            {detectedClis.map((preset) => {
              const active = cliCommandTemplate.trim() === preset.template.trim();
              return (
                <button
                  key={preset.id}
                  type="button"
                  title={
                    preset.installed
                      ? `Detected: ${preset.path ?? preset.binary}`
                      : `${preset.binary} not found on PATH`
                  }
                  onClick={() => setCliCommandTemplate(preset.template)}
                  className={`inline-flex cursor-pointer items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-medium transition ${
                    active
                      ? "border-blue-500/60 bg-blue-500/20 text-blue-200"
                      : preset.installed
                      ? "border-slate-700 bg-slate-900 text-slate-200 hover:border-slate-600"
                      : "border-slate-800/80 bg-slate-950 text-slate-500 hover:border-slate-700 hover:text-slate-300"
                  }`}
                >
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      preset.installed ? "bg-emerald-400" : "bg-slate-600"
                    }`}
                  />
                  {preset.label}
                </button>
              );
            })}
          </div>
          <div>
            <div className="mb-1 font-medium text-slate-300">
              CLI Command Template
            </div>
            <input
              type="text"
              value={cliCommandTemplate}
              onChange={(e) => setCliCommandTemplate(e.target.value)}
              className="w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-[10px] text-slate-100 outline-none focus:border-blue-500"
            />
          </div>
          <p className="text-[10px] leading-snug text-slate-500">
            Vars: <code>{"{{project_dir}}"}</code>, <code>{"{{prompt_file}}"}</code>. CLIs with{" "}
            <code>bloxd-mcp</code> registered get live focus & proposals; others still sync via{" "}
            <code>.bloxd/AGENTS.md</code>.
          </p>
        </div>
      )}

      <div className="max-h-80 space-y-2 overflow-y-auto">
        {tasks.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-800 px-3 py-5 text-center text-xs text-slate-500">
            Queue is empty. Select a node or slice and click{" "}
            <span className="text-slate-300">Queue Task</span>.
          </div>
        ) : (
          tasks.map((task) => (
            <div
              key={task.id}
              className="rounded-lg border border-slate-800 bg-slate-950/75 p-2.5 text-xs"
            >
              <div className="flex items-center justify-between gap-2">
                <span
                  className={`rounded border px-1.5 py-0.5 font-mono text-[9px] uppercase ${
                    STATUS_BADGE[task.status]
                  }`}
                >
                  {task.status}
                </span>
                <div className="flex items-center gap-2">
                  {task.claimed_by && (
                    <span className="font-mono text-[10px] text-amber-300">
                      @{task.claimed_by}
                    </span>
                  )}
                  {task.status === "pending" && (
                    <>
                      <button
                        type="button"
                        onClick={() => void runQueuedTaskInCli(task)}
                        title="Launch this queued task immediately in the configured CLI"
                        className="cursor-pointer rounded border border-emerald-500/40 bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300 hover:bg-emerald-500/25"
                      >
                        Run in CLI
                      </button>
                      <button
                        type="button"
                        onClick={() => cancelQueuedTask(task.id)}
                        className="cursor-pointer text-[10px] text-slate-400 hover:text-rose-300"
                      >
                        Cancel
                      </button>
                    </>
                  )}
                </div>
              </div>

              {task.node_ids.length > 0 && (
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {task.node_ids.map((nid) => (
                    <button
                      key={nid}
                      type="button"
                      onClick={() => {
                        jumpToNode(nid);
                        onClose();
                      }}
                      className="cursor-pointer rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-blue-300 hover:bg-slate-700"
                    >
                      {nid}
                    </button>
                  ))}
                </div>
              )}

              {task.prompt && (
                <p className="mt-1.5 text-[11px] text-slate-200">
                  {task.prompt}
                </p>
              )}

              {task.result_summary && (
                <p className="mt-1 rounded bg-emerald-950/40 px-2 py-1 text-[10px] text-emerald-300">
                  {task.result_summary}
                </p>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
