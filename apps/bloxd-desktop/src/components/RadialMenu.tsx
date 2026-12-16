import { ReactNode, useEffect, useState } from "react";

export type RadialTone =
  | "default"
  | "primary"
  | "success"
  | "warning"
  | "danger"
  | "accent";

export interface RadialMenuItem {
  id: string;
  label: string;
  sublabel?: string;
  icon: ReactNode;
  tone?: RadialTone;
  disabled?: boolean;
  onSelect: (clientPos?: { x: number; y: number }) => void;
}

interface RadialMenuProps {
  open: boolean;
  x: number;
  y: number;
  containerWidth: number;
  containerHeight: number;
  title: string;
  subtitle?: string;
  items: RadialMenuItem[];
  onClose: () => void;
}

const TONE_CLASSES: Record<
  RadialTone,
  { idle: string; hover: string; wedge: string }
> = {
  default: {
    idle: "border-slate-700/90 bg-slate-900/95 text-slate-200",
    hover: "border-slate-500 bg-slate-800 text-white shadow-slate-900/60",
    wedge: "rgba(148, 163, 184, 0.14)",
  },
  primary: {
    idle: "border-blue-500/45 bg-slate-900/95 text-blue-200",
    hover: "border-blue-400 bg-blue-600/30 text-white shadow-blue-500/20",
    wedge: "rgba(59, 130, 246, 0.18)",
  },
  success: {
    idle: "border-emerald-500/45 bg-slate-900/95 text-emerald-200",
    hover: "border-emerald-400 bg-emerald-600/30 text-white shadow-emerald-500/20",
    wedge: "rgba(16, 185, 129, 0.18)",
  },
  warning: {
    idle: "border-amber-500/45 bg-slate-900/95 text-amber-200",
    hover: "border-amber-400 bg-amber-500/25 text-white shadow-amber-500/20",
    wedge: "rgba(245, 158, 11, 0.18)",
  },
  danger: {
    idle: "border-rose-500/45 bg-slate-900/95 text-rose-300",
    hover: "border-rose-400 bg-rose-600/35 text-white shadow-rose-500/25",
    wedge: "rgba(244, 63, 94, 0.22)",
  },
  accent: {
    idle: "border-violet-500/45 bg-slate-900/95 text-violet-200",
    hover: "border-violet-400 bg-violet-600/30 text-white shadow-violet-500/20",
    wedge: "rgba(139, 92, 246, 0.20)",
  },
};

function describeWedgePath(
  cx: number,
  cy: number,
  rInner: number,
  rOuter: number,
  startAngle: number,
  endAngle: number
): string {
  const x1 = cx + Math.cos(startAngle) * rOuter;
  const y1 = cy + Math.sin(startAngle) * rOuter;
  const x2 = cx + Math.cos(endAngle) * rOuter;
  const y2 = cy + Math.sin(endAngle) * rOuter;
  const x3 = cx + Math.cos(endAngle) * rInner;
  const y3 = cy + Math.sin(endAngle) * rInner;
  const x4 = cx + Math.cos(startAngle) * rInner;
  const y4 = cy + Math.sin(startAngle) * rInner;
  const largeArc = endAngle - startAngle > Math.PI ? 1 : 0;

  return [
    `M ${x1.toFixed(1)} ${y1.toFixed(1)}`,
    `A ${rOuter} ${rOuter} 0 ${largeArc} 1 ${x2.toFixed(1)} ${y2.toFixed(1)}`,
    `L ${x3.toFixed(1)} ${y3.toFixed(1)}`,
    `A ${rInner} ${rInner} 0 ${largeArc} 0 ${x4.toFixed(1)} ${y4.toFixed(1)}`,
    "Z",
  ].join(" ");
}

export function RadialMenu({
  open,
  x,
  y,
  containerWidth,
  containerHeight,
  title,
  subtitle,
  items,
  onClose,
}: RadialMenuProps) {
  const [hoveredId, setHoveredId] = useState<string | null>(null);

  useEffect(() => {
    setHoveredId(null);
  }, [open, x, y, title]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, onClose]);

  if (!open || items.length === 0) return null;

  const padX = 176;
  const padTop = 174;
  const padBottom = 140;
  const vw = containerWidth > 0 ? containerWidth : window.innerWidth;
  const vh = containerHeight > 0 ? containerHeight : window.innerHeight;
  const cx = vw > padX * 2 ? Math.min(Math.max(x, padX), vw - padX) : vw / 2;
  const cy =
    vh > padTop + padBottom
      ? Math.min(Math.max(y, padTop), vh - padBottom)
      : vh / 2;

  const count = items.length;
  const stepAngle = (Math.PI * 2) / count;
  const rx = count >= 7 ? 116 : 104;
  const ry = count >= 7 ? 96 : 88;
  const svgSize = 256;
  const svgCenter = svgSize / 2;

  return (
    <div
      className="fixed inset-0 z-50 select-none"
      onWheel={onClose}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        style={{ left: cx, top: cy }}
        className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2"
      >
        {/* Radial SVG ring & hovered sector highlight */}
        <svg
          width={svgSize}
          height={svgSize}
          viewBox={`0 0 ${svgSize} ${svgSize}`}
          className="pointer-events-none overflow-visible opacity-95"
        >
          <circle
            cx={svgCenter}
            cy={svgCenter}
            r={114}
            fill="rgba(2, 6, 23, 0.42)"
            stroke="rgba(51, 65, 85, 0.55)"
            strokeWidth={1}
          />
          <circle
            cx={svgCenter}
            cy={svgCenter}
            r={38}
            fill="none"
            stroke="rgba(71, 85, 105, 0.45)"
            strokeWidth={1}
          />

          {items.map((item, idx) => {
            const centerAngle = -Math.PI / 2 + idx * stepAngle;
            const startAngle = centerAngle - stepAngle / 2;
            const endAngle = centerAngle + stepAngle / 2;
            const tone = TONE_CLASSES[item.tone ?? "default"];
            const isHovered = hoveredId === item.id && !item.disabled;
            const spokeX2 = svgCenter + Math.cos(centerAngle) * 72;
            const spokeY2 = svgCenter + Math.sin(centerAngle) * 72;

            return (
              <g key={item.id}>
                {isHovered && (
                  <path
                    d={describeWedgePath(
                      svgCenter,
                      svgCenter,
                      39,
                      113,
                      startAngle,
                      endAngle
                    )}
                    fill={tone.wedge}
                  />
                )}
                <line
                  x1={svgCenter + Math.cos(centerAngle) * 39}
                  y1={svgCenter + Math.sin(centerAngle) * 39}
                  x2={spokeX2}
                  y2={spokeY2}
                  stroke={isHovered ? "rgba(148, 163, 184, 0.65)" : "rgba(51, 65, 85, 0.4)"}
                  strokeWidth={isHovered ? 1.5 : 1}
                  strokeDasharray={isHovered ? undefined : "2 3"}
                />
              </g>
            );
          })}
        </svg>

        {/* Center context hub (click to close) */}
        <button
          type="button"
          onClick={onClose}
          title="Close radial menu (Esc)"
          className="pointer-events-auto absolute left-1/2 top-1/2 flex h-[74px] w-[74px] -translate-x-1/2 -translate-y-1/2 cursor-pointer flex-col items-center justify-center rounded-full border border-slate-700/90 bg-slate-950/95 px-2 text-center shadow-2xl backdrop-blur-md transition hover:border-slate-500 hover:bg-slate-900"
        >
          <span className="max-w-full truncate font-mono text-[9px] font-semibold uppercase tracking-wider text-blue-400">
            {title}
          </span>
          {subtitle ? (
            <span className="mt-0.5 max-w-full truncate text-[10px] font-medium text-slate-300">
              {subtitle}
            </span>
          ) : (
            <span className="mt-0.5 text-[10px] text-slate-500">✕ Esc</span>
          )}
        </button>

        {/* Radial action nodes */}
        {items.map((item, idx) => {
          const angle = -Math.PI / 2 + idx * stepAngle;
          const ox = Math.round(Math.cos(angle) * rx);
          const oy = Math.round(Math.sin(angle) * ry);
          const tone = TONE_CLASSES[item.tone ?? "default"];
          const isHovered = hoveredId === item.id;

          return (
            <button
              key={item.id}
              type="button"
              disabled={item.disabled}
              onMouseEnter={() => setHoveredId(item.id)}
              onMouseLeave={() => setHoveredId((prev) => (prev === item.id ? null : prev))}
              onClick={(e) => {
                e.stopPropagation();
                if (item.disabled) return;
                onClose();
                item.onSelect({ x: e.clientX, y: e.clientY });
              }}
              style={{
                left: `calc(50% + ${ox}px)`,
                top: `calc(50% + ${oy}px)`,
              }}
              className={`pointer-events-auto absolute flex -translate-x-1/2 -translate-y-1/2 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-xl border px-2.5 py-1.5 text-xs font-medium shadow-xl backdrop-blur-md transition duration-100 ${
                item.disabled
                  ? "cursor-not-allowed border-slate-800 bg-slate-950/75 text-slate-600 opacity-60"
                  : isHovered
                  ? `scale-105 ${tone.hover}`
                  : tone.idle
              }`}
            >
              <span className="shrink-0 opacity-90">{item.icon}</span>
              <span>{item.label}</span>
              {item.sublabel && (
                <span className="rounded bg-black/30 px-1 py-0.5 font-mono text-[9px] text-slate-300">
                  {item.sublabel}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
