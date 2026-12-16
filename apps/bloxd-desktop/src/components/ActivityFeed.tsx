import { useState } from "react";
import { useProjectStore } from "../store/useProjectStore";

function formatShortTime(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return "";
  return dt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function isFocusRecent(updatedAt?: string | null): boolean {
  if (!updatedAt) return false;
  const ts = Date.parse(updatedAt);
  if (Number.isNaN(ts)) return false;
  return Date.now() - ts < 5 * 60 * 1000;
}

export function ActivityFeed() {
  const { agentState, clearActivity, jumpToNode } = useProjectStore();
  const [open, setOpen] = useState(false);

  const entries = agentState?.recent_activity ?? [];
  const activeAgent =
    agentState?.active_agent &&
    agentState?.active_node_id &&
    isFocusRecent(agentState.updated_at)
      ? {
          agent: agentState.active_agent,
          nodeId: agentState.active_node_id,
          message: agentState.active_message,
        }
      : null;

  return (
    <div className="pointer-events-auto absolute bottom-[174px] right-4 z-30 flex flex-col items-end gap-1.5">
      {open && (
        <div className="w-80 overflow-hidden rounded-xl border border-slate-700 bg-slate-900/95 shadow-2xl backdrop-blur-md">
          <div className="flex items-center justify-between border-b border-slate-800 px-3 py-2">
            <span className="text-xs font-semibold text-slate-100">
              Agent Activity
            </span>
            <div className="flex items-center gap-2">
              {entries.length > 0 && (
                <button
                  type="button"
                  onClick={() => clearActivity()}
                  className="cursor-pointer text-[10px] text-slate-400 hover:text-slate-200"
                >
                  Clear
                </button>
              )}
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="cursor-pointer text-xs text-slate-400 hover:text-slate-200"
              >
                ✕
              </button>
            </div>
          </div>

          {activeAgent && (
            <button
              type="button"
              onClick={() => jumpToNode(activeAgent.nodeId)}
              className="flex w-full cursor-pointer items-center gap-2 border-b border-emerald-500/20 bg-emerald-950/40 px-3 py-1.5 text-left text-[11px] text-emerald-200 transition hover:bg-emerald-950/70"
            >
              <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-emerald-400" />
              <div className="min-w-0 flex-1">
                <div className="truncate font-semibold">
                  {activeAgent.agent} → {activeAgent.nodeId}
                </div>
                {activeAgent.message && (
                  <div className="truncate text-[10px] text-emerald-300/80">
                    {activeAgent.message}
                  </div>
                )}
              </div>
            </button>
          )}

          <div className="max-h-56 overflow-y-auto p-2">
            {entries.length === 0 ? (
              <div className="px-2 py-4 text-center text-[11px] text-slate-500">
                No agent activity yet.
              </div>
            ) : (
              <div className="space-y-1.5">
                {entries.map((entry, idx) => (
                  <div
                    key={`${entry.timestamp}-${idx}`}
                    className="rounded-md border border-slate-800 bg-slate-950/70 px-2.5 py-1.5 text-[11px]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono font-semibold text-sky-300">
                        {entry.agent}
                      </span>
                      <span className="text-[10px] text-slate-500">
                        {formatShortTime(entry.timestamp)}
                      </span>
                    </div>
                    <p className="mt-0.5 text-slate-300">{entry.summary}</p>
                    {entry.node_id && (
                      <button
                        type="button"
                        onClick={() => jumpToNode(entry.node_id!)}
                        className="mt-1 cursor-pointer font-mono text-[10px] text-blue-400 hover:underline"
                      >
                        Jump to {entry.node_id} →
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium shadow-lg backdrop-blur-md transition ${
          activeAgent
            ? "border-emerald-500/60 bg-emerald-950/90 text-emerald-200 hover:bg-emerald-900"
            : "border-slate-700 bg-slate-900/95 text-slate-300 hover:border-slate-600 hover:text-white"
        }`}
      >
        <span
          className={`h-2 w-2 rounded-full ${
            activeAgent ? "animate-pulse bg-emerald-400" : "bg-slate-500"
          }`}
        />
        <span>
          {activeAgent
            ? `${activeAgent.agent}: ${activeAgent.nodeId}`
            : `Activity (${entries.length})`}
        </span>
      </button>
    </div>
  );
}
