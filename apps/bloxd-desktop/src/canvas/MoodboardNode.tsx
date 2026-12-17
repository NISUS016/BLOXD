import { memo, useEffect, useRef, useState } from "react";
import { Handle, NodeProps, NodeResizer, Position } from "@xyflow/react";
import { BloxdNode as BloxdNodeModel, commands } from "../bindings";
import { useProjectStore } from "../store/useProjectStore";

export interface MoodboardFlowNodeData extends Record<string, unknown> {
  model: BloxdNodeModel;
  activeAgent?: { agent: string; message?: string | null } | null;
  cliWorking?: string | null;
  onResizeNode?: (
    nodeId: string,
    rect: { x: number; y: number; width: number; height: number }
  ) => void;
}

const STICKY_THEMES: Record<
  string,
  { shell: string; border: string; swatch: string; label: string }
> = {
  amber: {
    shell: "bg-amber-950/65 text-amber-50",
    border: "border-amber-400/50",
    swatch: "bg-amber-400",
    label: "Amber",
  },
  sky: {
    shell: "bg-sky-950/65 text-sky-50",
    border: "border-sky-400/50",
    swatch: "bg-sky-400",
    label: "Sky",
  },
  emerald: {
    shell: "bg-emerald-950/65 text-emerald-50",
    border: "border-emerald-400/50",
    swatch: "bg-emerald-400",
    label: "Emerald",
  },
  rose: {
    shell: "bg-rose-950/65 text-rose-50",
    border: "border-rose-400/50",
    swatch: "bg-rose-400",
    label: "Rose",
  },
  violet: {
    shell: "bg-violet-950/65 text-violet-50",
    border: "border-violet-400/50",
    swatch: "bg-violet-400",
    label: "Violet",
  },
};

const HANDLE_CLASS =
  "!h-2 !w-2 !border !border-slate-900 !bg-slate-400/80 transition hover:!scale-125 hover:!bg-blue-400";

export const MoodboardNode = memo(function MoodboardNode({
  data,
  selected,
}: NodeProps) {
  const { model, activeAgent, cliWorking, onResizeNode } = data as MoodboardFlowNodeData;
  const updateNode = useProjectStore((s) => s.updateNode);
  const deleteNode = useProjectStore((s) => s.deleteNode);
  const isInlineFocusTarget = useProjectStore((s) => s.inlineEditNodeId === model.id);
  const setInlineEditNodeId = useProjectStore((s) => s.setInlineEditNodeId);

  const [noteDraft, setNoteDraft] = useState(model.summary);
  const [titleDraft, setTitleDraft] = useState(model.title);
  const [dataUrl, setDataUrl] = useState<string | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const noteTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (!isInlineFocusTarget) return;
    const raf = requestAnimationFrame(() => {
      titleInputRef.current?.focus();
      titleInputRef.current?.select();
      setInlineEditNodeId(null);
    });
    return () => cancelAnimationFrame(raf);
  }, [isInlineFocusTarget, setInlineEditNodeId]);

  useEffect(() => {
    setNoteDraft(model.summary);
  }, [model.summary]);

  useEffect(() => {
    setTitleDraft(model.title);
  }, [model.title]);

  useEffect(() => {
    if (model.kind !== "image" || !model.asset_path) {
      setDataUrl(null);
      return;
    }
    let cancelled = false;
    setLoadErr(null);
    commands
      .readMoodboardAsset(model.asset_path)
      .then((url) => {
        if (!cancelled) setDataUrl(url);
      })
      .catch((err) => {
        if (!cancelled) {
          setLoadErr(err instanceof Error ? err.message : "Failed to load asset");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [model.kind, model.asset_path]);

  const theme = STICKY_THEMES[model.sticky_color ?? "amber"] ?? STICKY_THEMES.amber;

  return (
    <div className="group relative h-full w-full">
      <NodeResizer
        minWidth={180}
        minHeight={120}
        isVisible={selected}
        lineClassName="!border-blue-500/60"
        handleClassName="!h-2.5 !w-2.5 !rounded-xs !border !border-slate-950 !bg-blue-400"
        onResizeEnd={(_, params) =>
          onResizeNode?.(model.id, {
            x: Math.round(params.x),
            y: Math.round(params.y),
            width: Math.round(params.width),
            height: Math.round(params.height),
          })
        }
      />

      <Handle id="top" type="source" position={Position.Top} className={HANDLE_CLASS} />
      <Handle id="right" type="source" position={Position.Right} className={HANDLE_CLASS} />
      <Handle id="bottom" type="source" position={Position.Bottom} className={HANDLE_CLASS} />
      <Handle id="left" type="source" position={Position.Left} className={HANDLE_CLASS} />

      <div
        className={`relative flex h-full w-full flex-col overflow-hidden rounded-xl border p-2.5 shadow-lg backdrop-blur-sm transition ${
          model.kind === "sticky"
            ? `${theme.shell} ${theme.border}`
            : "border-slate-700 bg-slate-900/90 text-slate-100"
        } ${selected ? "ring-2 ring-blue-500" : ""} ${
          activeAgent
            ? "ring-2 ring-emerald-400/70"
            : cliWorking
            ? "ring-2 ring-sky-400/70"
            : ""
        }`}
      >
        <div className="mb-1.5 flex shrink-0 items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="rounded bg-black/25 px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-wider text-slate-300">
              {model.kind}
            </span>
            {(activeAgent || cliWorking) && (
              <span
                title={
                  activeAgent
                    ? `${activeAgent.agent}: ${activeAgent.message ?? "active"}`
                    : cliWorking ?? "Background AI working"
                }
                className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[9px] font-medium ${
                  activeAgent
                    ? "bg-emerald-500/20 text-emerald-300"
                    : "bg-sky-500/20 text-sky-300"
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 animate-pulse rounded-full ${
                    activeAgent ? "bg-emerald-400" : "bg-sky-400"
                  }`}
                />
                {activeAgent ? activeAgent.agent : "AI working"}
              </span>
            )}
          </div>

          <div
            className="nodrag nopan flex shrink-0 items-center gap-1"
            onPointerDown={(e) => e.stopPropagation()}
          >
            {model.kind === "sticky" &&
              Object.entries(STICKY_THEMES).map(([colorKey, cfg]) => (
                <button
                  key={colorKey}
                  type="button"
                  title={cfg.label}
                  onClick={() => updateNode(model.id, { sticky_color: colorKey })}
                  className={`h-2.5 w-2.5 cursor-pointer rounded-full ${cfg.swatch} ${
                    (model.sticky_color ?? "amber") === colorKey
                      ? "ring-2 ring-white ring-offset-1 ring-offset-slate-950"
                      : "opacity-60 hover:opacity-100"
                  }`}
                />
              ))}
            <button
              type="button"
              onClick={() => deleteNode(model.id)}
              title="Delete moodboard item"
              className="ml-1 cursor-pointer rounded px-1 text-[11px] text-slate-400 opacity-60 transition hover:bg-black/30 hover:text-rose-300 hover:opacity-100"
            >
              ✕
            </button>
          </div>
        </div>

        <input
          ref={titleInputRef}
          type="text"
          value={titleDraft}
          onPointerDown={(e) => e.stopPropagation()}
          onChange={(e) => setTitleDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              if (titleDraft.trim() && titleDraft !== model.title) {
                updateNode(model.id, { title: titleDraft.trim() });
              }
              if (model.kind === "sticky") {
                noteTextareaRef.current?.focus();
              } else {
                e.currentTarget.blur();
              }
            } else if (e.key === "Escape") {
              e.currentTarget.blur();
            }
          }}
          onBlur={() => {
            if (titleDraft.trim() && titleDraft !== model.title) {
              updateNode(model.id, { title: titleDraft.trim() });
            }
          }}
          className="nodrag nopan mb-1 w-full shrink-0 rounded bg-transparent px-1 py-0.5 text-xs font-semibold outline-none focus:bg-black/25"
        />

        {model.kind === "sticky" ? (
          <textarea
            ref={noteTextareaRef}
            value={noteDraft}
            placeholder="Write rough ideas, flows, or notes…"
            onPointerDown={(e) => e.stopPropagation()}
            onChange={(e) => setNoteDraft(e.target.value)}
            onBlur={() => {
              if (noteDraft !== model.summary) {
                updateNode(model.id, { summary: noteDraft });
              }
            }}
            className="nodrag nopan min-h-0 w-full flex-1 resize-none rounded bg-black/15 p-1.5 text-xs leading-snug text-slate-100 placeholder-slate-400/70 outline-none focus:bg-black/30"
          />
        ) : (
          <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded bg-slate-950/70">
            {loadErr ? (
              <span className="px-2 text-center text-[11px] text-rose-300">
                {loadErr}
              </span>
            ) : dataUrl ? (
              <img
                src={dataUrl}
                alt={model.title}
                draggable={false}
                className="h-full w-full object-contain"
              />
            ) : (
              <span className="text-[11px] text-slate-500">Loading image…</span>
            )}
          </div>
        )}
      </div>
    </div>
  );
});
