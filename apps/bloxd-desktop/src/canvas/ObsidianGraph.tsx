import { useEffect, useRef, useState } from "react";
import {
  forceCenter,
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
  Simulation,
  SimulationLinkDatum,
  SimulationNodeDatum,
} from "d3-force";
import { BloxdNode, NodeKind, Status } from "../bindings";
import { isMainVisibleNode, useProjectStore } from "../store/useProjectStore";

interface SimNode extends SimulationNodeDatum {
  id: string;
  model: BloxdNode;
  radius: number;
  degree: number;
}

interface SimLink extends SimulationLinkDatum<SimNode> {
  isHierarchy: boolean;
  label?: string | null;
}

type ColorMode = "status" | "kind";

const STATUS_COLORS: Record<Status, string> = {
  planned: "#94a3b8",
  in_progress: "#f59e0b",
  blocked: "#f43f5e",
  done: "#10b981",
};

const KIND_COLORS: Record<NodeKind, string> = {
  system: "#3b82f6",
  service: "#8b5cf6",
  module: "#06b6d4",
  flow_step: "#ec4899",
  task: "#f59e0b",
  note: "#64748b",
  sticky: "#fbbf24",
  image: "#38bdf8",
};

export function ObsidianGraph() {
  const { graph, selectedNodeId, setSelection, openInspector } = useProjectStore();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const [colorMode, setColorMode] = useState<ColorMode>("status");
  const [showHierarchy, setShowHierarchy] = useState(true);
  const [gravity, setGravity] = useState(0.08);
  const [timelapseProgress, setTimelapseProgress] = useState<{
    current: number;
    total: number;
  } | null>(null);
  const [canvasCursor, setCanvasCursor] = useState<"grab" | "grabbing" | "pointer">("grab");

  const simRef = useRef<Simulation<SimNode, SimLink> | null>(null);
  const nodesRef = useRef<SimNode[]>([]);
  const linksRef = useRef<SimLink[]>([]);
  const neighborsRef = useRef<Map<string, Set<string>>>(new Map());
  const cameraRef = useRef({ x: 0, y: 0, k: 1 });
  const hoveredIdRef = useRef<string | null>(null);
  const dragNodeRef = useRef<SimNode | null>(null);
  const isPanningRef = useRef(false);
  const dragMovedRef = useRef(false);
  const lastPointerRef = useRef({ x: 0, y: 0 });
  const colorModeRef = useRef<ColorMode>(colorMode);
  const selectedIdRef = useRef<string | null>(selectedNodeId);
  const gravityRef = useRef<number>(gravity);
  const revealedIdsRef = useRef<Set<string> | null>(null);
  const timelapseTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  colorModeRef.current = colorMode;
  selectedIdRef.current = selectedNodeId;
  gravityRef.current = gravity;

  const stopTimelapse = () => {
    if (timelapseTimerRef.current) {
      clearInterval(timelapseTimerRef.current);
      timelapseTimerRef.current = null;
    }
    revealedIdsRef.current = null;
    setTimelapseProgress(null);
  };

  const triggerTimelapse = () => {
    const sim = simRef.current;
    if (!sim || nodesRef.current.length === 0) return;

    stopTimelapse();

    // Order nodes chronologically for timelapse: root hubs first (highest degree), then children
    const ordered = [...nodesRef.current].sort((a, b) => {
      const aRoot = a.model.parent_id ? 1 : 0;
      const bRoot = b.model.parent_id ? 1 : 0;
      if (aRoot !== bRoot) return aRoot - bRoot;
      return b.degree - a.degree;
    });

    const nodeById = new Map(nodesRef.current.map((n) => [n.id, n]));
    const revealed = new Set<string>([ordered[0].id]);
    ordered[0].x = 0;
    ordered[0].y = 0;
    ordered[0].vx = 0;
    ordered[0].vy = 0;
    revealedIdsRef.current = revealed;
    setTimelapseProgress({ current: 1, total: ordered.length });
    sim.alpha(0.6).restart();

    let idx = 1;
    timelapseTimerRef.current = setInterval(() => {
      if (idx >= ordered.length) {
        stopTimelapse();
        return;
      }
      const next = ordered[idx];
      const parent = next.model.parent_id
        ? nodeById.get(next.model.parent_id)
        : null;
      const angle = idx * 2.39996; // golden angle spread
      next.x = (parent?.x ?? 0) + Math.cos(angle) * 36;
      next.y = (parent?.y ?? 0) + Math.sin(angle) * 36;
      next.vx = Math.cos(angle) * 1.8;
      next.vy = Math.sin(angle) * 1.8;

      revealed.add(next.id);
      idx += 1;
      setTimelapseProgress({ current: idx, total: ordered.length });
      sim.alpha(0.45).restart();
    }, 220);
  };

  useEffect(() => {
    return () => {
      if (timelapseTimerRef.current) clearInterval(timelapseTimerRef.current);
    };
  }, []);

  // Build / reconcile force simulation whenever graph or showHierarchy changes
  useEffect(() => {
    if (!graph) return;

    const prevPos = new Map<string, { x: number; y: number; vx?: number; vy?: number }>();
    for (const n of nodesRef.current) {
      if (n.x !== undefined && n.y !== undefined) {
        prevPos.set(n.id, { x: n.x, y: n.y, vx: n.vx, vy: n.vy });
      }
    }

    const mainNodes = graph.nodes.filter(isMainVisibleNode);
    const mainIds = new Set(mainNodes.map((n) => n.id));
    const mainEdges = graph.edges.filter(
      (e) => mainIds.has(e.source) && mainIds.has(e.target)
    );

    const degreeMap = new Map<string, number>();
    for (const e of mainEdges) {
      degreeMap.set(e.source, (degreeMap.get(e.source) ?? 0) + 1);
      degreeMap.set(e.target, (degreeMap.get(e.target) ?? 0) + 1);
    }
    for (const n of mainNodes) {
      if (n.parent_id && mainIds.has(n.parent_id)) {
        degreeMap.set(n.parent_id, (degreeMap.get(n.parent_id) ?? 0) + 1);
      }
    }

    const simNodes: SimNode[] = mainNodes.map((n, idx) => {
      const degree = degreeMap.get(n.id) ?? 0;
      const old = prevPos.get(n.id);
      const angle = (idx / Math.max(1, mainNodes.length)) * Math.PI * 2;
      return {
        id: n.id,
        model: n,
        degree,
        radius: 7 + Math.min(12, degree * 1.4),
        x: old?.x ?? Math.cos(angle) * 20,
        y: old?.y ?? Math.sin(angle) * 20,
        vx: old?.vx ?? 0,
        vy: old?.vy ?? 0,
      };
    });

    const nodeIds = new Set(simNodes.map((n) => n.id));
    const simLinks: SimLink[] = [];
    const neighborMap = new Map<string, Set<string>>();
    const addNeighbor = (a: string, b: string) => {
      if (!neighborMap.has(a)) neighborMap.set(a, new Set());
      if (!neighborMap.has(b)) neighborMap.set(b, new Set());
      neighborMap.get(a)!.add(b);
      neighborMap.get(b)!.add(a);
    };

    for (const e of mainEdges) {
      if (nodeIds.has(e.source) && nodeIds.has(e.target)) {
        simLinks.push({
          source: e.source,
          target: e.target,
          isHierarchy: false,
          label: e.label,
        });
        addNeighbor(e.source, e.target);
      }
    }

    if (showHierarchy) {
      for (const n of mainNodes) {
        if (n.parent_id && nodeIds.has(n.parent_id)) {
          simLinks.push({
            source: n.parent_id,
            target: n.id,
            isHierarchy: true,
          });
          addNeighbor(n.parent_id, n.id);
        }
      }
    }

    nodesRef.current = simNodes;
    linksRef.current = simLinks;
    neighborsRef.current = neighborMap;

    simRef.current?.stop();
    const sim = forceSimulation<SimNode>(simNodes)
      .force(
        "link",
        forceLink<SimNode, SimLink>(simLinks)
          .id((d) => d.id)
          .distance((d) => (d.isHierarchy ? 75 : 120))
          .strength((d) => (d.isHierarchy ? 0.55 : 0.35))
      )
      .force("charge", forceManyBody<SimNode>().strength(-260))
      .force("x", forceX<SimNode>(0).strength(gravityRef.current))
      .force("y", forceY<SimNode>(0).strength(gravityRef.current))
      .force("center", forceCenter(0, 0))
      .force(
        "collide",
        forceCollide<SimNode>().radius((d) => d.radius + 14)
      )
      .alphaDecay(0.018);

    simRef.current = sim;
    return () => {
      sim.stop();
    };
  }, [graph, showHierarchy]);

  // Live-update gravity strength when slider moves
  useEffect(() => {
    const sim = simRef.current;
    if (!sim) return;
    sim.force("x", forceX<SimNode>(0).strength(gravity));
    sim.force("y", forceY<SimNode>(0).strength(gravity));
    sim.alpha(0.35).restart();
  }, [gravity]);

  // High-DPI canvas resize + animation render loop
  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    let width = container.clientWidth;
    let height = container.clientHeight;

    const resize = () => {
      if (!canvas || !container) return;
      width = container.clientWidth;
      height = container.clientHeight;
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.max(1, Math.floor(width * dpr));
      canvas.height = Math.max(1, Math.floor(height * dpr));
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
    };

    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(container);

    let rafId = 0;
    const draw = () => {
      const ctx = canvas.getContext("2d");
      if (ctx) {
        const dpr = window.devicePixelRatio || 1;
        const cam = cameraRef.current;
        const hoveredId = hoveredIdRef.current;
        const selectedId = selectedIdRef.current;
        const focusId = hoveredId ?? selectedId;
        const focusNeighbors = focusId ? neighborsRef.current.get(focusId) : null;
        const revealed = revealedIdsRef.current;

        ctx.save();
        ctx.scale(dpr, dpr);
        ctx.fillStyle = "#020617";
        ctx.fillRect(0, 0, width, height);

        ctx.translate(width / 2 + cam.x, height / 2 + cam.y);
        ctx.scale(cam.k, cam.k);

        // Draw links
        for (const link of linksRef.current) {
          const s = link.source as SimNode;
          const t = link.target as SimNode;
          if (s.x === undefined || s.y === undefined || t.x === undefined || t.y === undefined) {
            continue;
          }
          if (revealed && (!revealed.has(s.id) || !revealed.has(t.id))) {
            continue;
          }

          const isConnectedToFocus =
            focusId !== null && (s.id === focusId || t.id === focusId);

          ctx.save();
          if (focusId && !isConnectedToFocus) {
            ctx.globalAlpha = 0.1;
          } else {
            ctx.globalAlpha = link.isHierarchy ? 0.45 : 0.7;
          }

          if (link.isHierarchy) {
            ctx.setLineDash([4 / cam.k, 4 / cam.k]);
            ctx.strokeStyle = "#475569";
            ctx.lineWidth = 1 / cam.k;
          } else {
            ctx.setLineDash([]);
            ctx.strokeStyle = isConnectedToFocus ? "#60a5fa" : "#64748b";
            ctx.lineWidth = (isConnectedToFocus ? 2 : 1.25) / cam.k;
          }

          ctx.beginPath();
          ctx.moveTo(s.x, s.y);
          ctx.lineTo(t.x, t.y);
          ctx.stroke();
          ctx.restore();
        }

        // Draw nodes
        for (const n of nodesRef.current) {
          if (n.x === undefined || n.y === undefined) continue;
          if (revealed && !revealed.has(n.id)) continue;

          const isFocus = focusId === n.id;
          const isNeighbor = focusNeighbors?.has(n.id) ?? false;
          const dimmed = focusId !== null && !isFocus && !isNeighbor;

          const fill =
            colorModeRef.current === "status"
              ? STATUS_COLORS[n.model.status]
              : KIND_COLORS[n.model.kind];

          ctx.save();
          ctx.globalAlpha = dimmed ? 0.15 : 1;

          if (isFocus || selectedId === n.id) {
            ctx.beginPath();
            ctx.arc(n.x, n.y, n.radius + 5, 0, Math.PI * 2);
            ctx.fillStyle = "rgba(96, 165, 250, 0.25)";
            ctx.fill();
          }

          ctx.beginPath();
          ctx.arc(n.x, n.y, n.radius, 0, Math.PI * 2);
          ctx.fillStyle = fill;
          ctx.fill();
          ctx.lineWidth = (selectedId === n.id ? 2.5 : 1.2) / cam.k;
          ctx.strokeStyle = selectedId === n.id ? "#f8fafc" : "#0f172a";
          ctx.stroke();

          if (cam.k > 0.7 || isFocus || isNeighbor || revealed !== null) {
            const fontSize = Math.max(10, Math.min(13, 12 / Math.sqrt(cam.k)));
            ctx.font = `${isFocus ? "600" : "500"} ${fontSize}px ui-sans-serif, system-ui, sans-serif`;
            ctx.textAlign = "center";
            ctx.textBaseline = "top";
            ctx.fillStyle = dimmed ? "rgba(226, 232, 240, 0.15)" : "#e2e8f0";
            ctx.fillText(n.model.title, n.x, n.y + n.radius + 5);
          }

          ctx.restore();
        }

        ctx.restore();
      }
      rafId = requestAnimationFrame(draw);
    };

    rafId = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(rafId);
      observer.disconnect();
    };
  }, []);

  const screenToWorld = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const cam = cameraRef.current;
    const sx = clientX - rect.left - rect.width / 2 - cam.x;
    const sy = clientY - rect.top - rect.height / 2 - cam.y;
    return { x: sx / cam.k, y: sy / cam.k };
  };

  const hitTestNode = (wx: number, wy: number): SimNode | null => {
    const revealed = revealedIdsRef.current;
    for (let i = nodesRef.current.length - 1; i >= 0; i--) {
      const n = nodesRef.current[i];
      if (n.x === undefined || n.y === undefined) continue;
      if (revealed && !revealed.has(n.id)) continue;
      const dx = wx - n.x;
      const dy = wy - n.y;
      if (dx * dx + dy * dy <= (n.radius + 6) * (n.radius + 6)) {
        return n;
      }
    }
    return null;
  };

  return (
    <div ref={containerRef} className="relative h-full w-full flex-1 bg-slate-950">
      <canvas
        ref={canvasRef}
        style={{ cursor: canvasCursor }}
        className="block h-full w-full"
        onWheel={(e) => {
          e.preventDefault();
          const canvas = canvasRef.current;
          if (!canvas) return;
          const rect = canvas.getBoundingClientRect();
          const cam = cameraRef.current;
          const factor = e.deltaY < 0 ? 1.1 : 0.9;
          const nextK = Math.min(6, Math.max(0.05, cam.k * factor));
          const mx = e.clientX - rect.left - rect.width / 2;
          const my = e.clientY - rect.top - rect.height / 2;
          cam.x = mx - ((mx - cam.x) / cam.k) * nextK;
          cam.y = my - ((my - cam.y) / cam.k) * nextK;
          cam.k = nextK;
        }}
        onPointerDown={(e) => {
          const world = screenToWorld(e.clientX, e.clientY);
          const hit = hitTestNode(world.x, world.y);
          dragMovedRef.current = false;
          lastPointerRef.current = { x: e.clientX, y: e.clientY };

          if (hit) {
            dragNodeRef.current = hit;
            hit.fx = hit.x;
            hit.fy = hit.y;
            simRef.current?.alphaTarget(0.25).restart();
          } else {
            isPanningRef.current = true;
          }
          setCanvasCursor("grabbing");
          (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          const dx = e.clientX - lastPointerRef.current.x;
          const dy = e.clientY - lastPointerRef.current.y;
          if (Math.abs(dx) > 2 || Math.abs(dy) > 2) {
            dragMovedRef.current = true;
          }
          lastPointerRef.current = { x: e.clientX, y: e.clientY };

          if (dragNodeRef.current) {
            const world = screenToWorld(e.clientX, e.clientY);
            dragNodeRef.current.fx = world.x;
            dragNodeRef.current.fy = world.y;
            return;
          }

          if (isPanningRef.current) {
            cameraRef.current.x += dx;
            cameraRef.current.y += dy;
            return;
          }

          const world = screenToWorld(e.clientX, e.clientY);
          const hit = hitTestNode(world.x, world.y);
          hoveredIdRef.current = hit?.id ?? null;
          setCanvasCursor(hit ? "pointer" : "grab");
        }}
        onPointerUp={(e) => {
          const world = screenToWorld(e.clientX, e.clientY);
          const hoverAfter = hitTestNode(world.x, world.y);
          if (dragNodeRef.current) {
            const hit = dragNodeRef.current;
            hit.fx = null;
            hit.fy = null;
            simRef.current?.alphaTarget(0);
            dragNodeRef.current = null;
            if (!dragMovedRef.current) {
              setSelection(hit.id, null);
            }
          } else if (isPanningRef.current) {
            isPanningRef.current = false;
            if (!dragMovedRef.current) {
              setSelection(null, null);
            }
          }
          setCanvasCursor(hoverAfter ? "pointer" : "grab");
          try {
            (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
          } catch {
            // ignore if not captured
          }
        }}
        onPointerLeave={() => {
          if (!dragNodeRef.current && !isPanningRef.current) {
            hoveredIdRef.current = null;
            setCanvasCursor("grab");
          }
        }}
        onDoubleClick={(e) => {
          const world = screenToWorld(e.clientX, e.clientY);
          const hit = hitTestNode(world.x, world.y);
          if (hit) {
            openInspector(hit.id);
          }
        }}
      />

      {/* Floating Graph Controls */}
      <div className="pointer-events-auto absolute left-4 top-4 flex flex-wrap items-center gap-2 rounded-lg border border-slate-800 bg-slate-900/90 px-3 py-1.5 text-xs shadow-xl backdrop-blur-sm">
        <span className="text-slate-400">Color:</span>
        <button
          type="button"
          onClick={() => setColorMode("status")}
          className={`cursor-pointer rounded px-2 py-0.5 font-medium ${
            colorMode === "status"
              ? "bg-slate-800 text-slate-100"
              : "text-slate-400 hover:text-slate-200"
          }`}
        >
          Status
        </button>
        <button
          type="button"
          onClick={() => setColorMode("kind")}
          className={`cursor-pointer rounded px-2 py-0.5 font-medium ${
            colorMode === "kind"
              ? "bg-slate-800 text-slate-100"
              : "text-slate-400 hover:text-slate-200"
          }`}
        >
          Kind
        </button>

        <span className="mx-1 h-3.5 w-px bg-slate-800" />

        <button
          type="button"
          onClick={() => setShowHierarchy((v) => !v)}
          className={`cursor-pointer rounded px-2 py-0.5 font-medium ${
            showHierarchy
              ? "bg-blue-500/15 text-blue-300"
              : "text-slate-400 hover:text-slate-200"
          }`}
        >
          Hierarchy {showHierarchy ? "On" : "Off"}
        </button>

        <span className="mx-1 h-3.5 w-px bg-slate-800" />

        <label className="flex items-center gap-2 text-slate-400">
          <span>Gravity</span>
          <input
            type="range"
            min={0.01}
            max={0.45}
            step={0.01}
            value={gravity}
            onChange={(e) => setGravity(parseFloat(e.target.value))}
            className="h-1.5 w-20 cursor-pointer accent-blue-500"
          />
          <span className="w-7 font-mono text-[10px] text-slate-300">
            {gravity.toFixed(2)}
          </span>
        </label>

        <span className="mx-1 h-3.5 w-px bg-slate-800" />

        {timelapseProgress ? (
          <button
            type="button"
            onClick={stopTimelapse}
            className="cursor-pointer rounded bg-violet-500/20 px-2 py-0.5 font-medium text-violet-300 hover:bg-violet-500/30"
          >
            Building {timelapseProgress.current}/{timelapseProgress.total} · Show All
          </button>
        ) : (
          <button
            type="button"
            onClick={triggerTimelapse}
            className="cursor-pointer rounded px-2 py-0.5 text-slate-300 hover:bg-slate-800 hover:text-slate-100"
          >
            Replay Timelapse
          </button>
        )}

        <button
          type="button"
          onClick={() => {
            cameraRef.current = { x: 0, y: 0, k: 1 };
          }}
          className="cursor-pointer rounded px-2 py-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
        >
          Reset View
        </button>
      </div>
    </div>
  );
}
