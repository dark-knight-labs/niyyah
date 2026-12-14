"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Check,
  Minus,
  Pause,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import type { CompassData, RoleChange, RoleData } from "@/lib/compass-api";
import {
  DEFAULT_CAMERA,
  EMPTY_SUPPORT_PREFS,
  MAX_PITCH,
  MAX_ZOOM,
  MIN_PITCH,
  MIN_ZOOM,
  NORTH_STAR_ID,
  buildIdentityGraph,
  clamp,
  computeArcControlPoint,
  edgeKey,
  hasCustomSupportPrefs,
  hitTestNode,
  loadSupportPrefs,
  orbitPositionAt,
  placeLabelRect,
  projectPoint3D,
  roleNodeId,
  sampleBezier3D,
  sampleOrbitTrack3D,
  saveSupportPrefs,
  sortByDepthDesc,
  type Camera3D,
  type GraphNode3D,
  type HitTarget,
  type LabelRect,
  type SupportEdge,
  type SupportGraphPrefs,
  type Vec3,
} from "@/lib/identity-graph-3d";
import { roleAccentColor, streamTelemetry } from "@/lib/onething";
import type { StreamMeta } from "@/lib/streams";
import type { PipelinesData, QuarterData } from "@/lib/vault-types";
import {
  IdentityEditForm,
  IdentityTelemetry,
  InlineConfirm,
  bannerField,
  bannerIconBtn,
  bannerQuietBtn,
  bannerSaveBtn,
} from "@/components/planner/identity-controls";

interface Props {
  roles: RoleData[];
  quarter: QuarterData;
  pipelines: PipelinesData;
  compass: CompassData | null;
  streams: StreamMeta[];
  busy: boolean;
  onSaveRole: (roleId: number, patch: RoleChange) => Promise<boolean>;
  onDeleteRole: (roleId: number) => Promise<boolean>;
  onMoveRole: (roleId: number, direction: "up" | "down") => Promise<boolean>;
}

interface CanvasPalette {
  background: string;
  surface: string;
  foreground: string;
  mutedForeground: string;
  border: string;
  fontSans: string;
  fontSerif: string;
  fontMono: string;
}

/** Deterministic ambient monochrome 3D particle field inspired by alamin.rocks HeroParticleField & ConnectingDotsGraph. */
const AMBIENT_PARTICLES: readonly { pos: Vec3; drift: Vec3; r: number }[] = (() => {
  const out: { pos: Vec3; drift: Vec3; r: number }[] = [];
  let seed = 18741;
  const next = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < 40; i++) {
    const x = (next() - 0.5) * 6.8;
    const y = (next() - 0.5) * 3.4;
    const z = (next() - 0.5) * 5.2;
    out.push({
      pos: { x, y, z },
      drift: {
        x: (next() - 0.5) * 0.04,
        y: (next() - 0.5) * 0.025,
        z: (next() - 0.5) * 0.04,
      },
      r: next() > 0.68 ? 1.6 : 1.1,
    });
  }
  return out;
})();

/** Resolve any CSS color variable using a hidden DOM probe element (zero raw color literals). */
function resolveCssColor(probe: HTMLElement, expr: string): string {
  probe.style.color = "";
  probe.style.color = expr;
  return getComputedStyle(probe).color;
}

/** Wrap text cleanly into at most `maxLines` fitting within `maxWidth`, ellipsizing the final line if needed. */
function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  const clean = text.trim();
  if (!clean) return [];
  const words = clean.split(/\s+/);
  const lines: string[] = [];
  let current = "";

  const ellipsize = (value: string): string => {
    if (ctx.measureText(value).width <= maxWidth) return value;
    const chars = Array.from(value);
    let lo = 0;
    let hi = chars.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (ctx.measureText(chars.slice(0, mid).join("") + "…").width <= maxWidth) lo = mid;
      else hi = mid - 1;
    }
    return chars.slice(0, Math.max(1, lo)).join("") + "…";
  };

  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else if (!current) {
      if (lines.length === maxLines - 1) {
        lines.push(ellipsize(word));
        return lines;
      }
      lines.push(ellipsize(word));
    } else {
      if (lines.length === maxLines - 1) {
        const rest = [current, ...words.slice(i)].join(" ");
        lines.push(ellipsize(rest));
        return lines;
      }
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(ellipsize(current));
  return lines.slice(0, maxLines);
}

/** Paint clean borderless text with a subtle background knockout stroke so thin hairlines never obscure letters. */
function drawPlainText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  fill: string,
  halo: string,
): void {
  ctx.lineJoin = "round";
  ctx.lineWidth = 3;
  ctx.strokeStyle = halo;
  ctx.strokeText(text, x, y);
  ctx.fillStyle = fill;
  ctx.fillText(text, x, y);
}

export function IdentityGraph3D({
  roles,
  quarter,
  pipelines,
  compass,
  streams,
  busy,
  onSaveRole,
  onDeleteRole,
  onMoveRole,
}: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const probeRef = useRef<HTMLSpanElement | null>(null);

  const [prefs, setPrefs] = useState<SupportGraphPrefs>(() => loadSupportPrefs());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [orbitPaused, setOrbitPaused] = useState<boolean>(() =>
    typeof window !== "undefined" ? window.matchMedia("(prefers-reduced-motion: reduce)").matches : false,
  );
  const [editingRoleId, setEditingRoleId] = useState<number | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [drawerConfirmDelete, setDrawerConfirmDelete] = useState(false);
  const [addingLink, setAddingLink] = useState(false);
  const [newLinkTarget, setNewLinkTarget] = useState("");
  const [newLinkReason, setNewLinkReason] = useState("");
  const [editingEdgeId, setEditingEdgeId] = useState<string | null>(null);
  const [editingEdgeReason, setEditingEdgeReason] = useState("");

  const { nodes, edges } = useMemo(
    () => buildIdentityGraph({ roles, quarter, compass, streams, pipelines, prefs }),
    [roles, quarter, compass, streams, pipelines, prefs],
  );

  // Keep selection valid if an identity was deleted.
  const activeSelectedId = useMemo(
    () => (selectedId && nodes.some((n) => n.id === selectedId) ? selectedId : null),
    [nodes, selectedId],
  );

  const updatePrefs = useCallback((updater: (prev: SupportGraphPrefs) => SupportGraphPrefs) => {
    setPrefs((prev) => {
      const next = updater(prev);
      saveSupportPrefs(next);
      return next;
    });
  }, []);

  // Mutable animation & pointer refs so 60fps canvas draws trigger zero React re-renders.
  const cameraRef = useRef<Camera3D>({ ...DEFAULT_CAMERA });
  const targetCameraRef = useRef<Camera3D>({ ...DEFAULT_CAMERA });
  const velocityRef = useRef<{ yaw: number; pitch: number }>({ yaw: 0, pitch: 0 });
  const simTimeRef = useRef(0);
  const orbitSpeedScaleRef = useRef(1);
  const canvasHoveredRef = useRef(false);
  const paletteRef = useRef<CanvasPalette | null>(null);
  const hitsRef = useRef<(HitTarget & { labelRect?: LabelRect })[]>([]);
  const frameCountRef = useRef(0);
  const selectedRef = useRef<string | null>(activeSelectedId);
  const hoveredRef = useRef<string | null>(hoveredId);
  const pausedRef = useRef(orbitPaused);
  const nodesRef = useRef(nodes);
  const edgesRef = useRef(edges);
  const invalidateRef = useRef<() => void>(() => {});

  useEffect(() => {
    selectedRef.current = activeSelectedId;
    invalidateRef.current();
  }, [activeSelectedId]);

  useEffect(() => {
    hoveredRef.current = hoveredId;
    invalidateRef.current();
  }, [hoveredId]);

  useEffect(() => {
    pausedRef.current = orbitPaused;
    invalidateRef.current();
  }, [orbitPaused]);

  useEffect(() => {
    nodesRef.current = nodes;
    edgesRef.current = edges;
    invalidateRef.current();
  }, [nodes, edges]);

  const resolvePalette = useCallback((): CanvasPalette | null => {
    const container = containerRef.current;
    const probe = probeRef.current;
    if (!container || !probe) return null;

    const style = getComputedStyle(container);
    const css = (expr: string) => resolveCssColor(probe, expr);

    const palette: CanvasPalette = {
      background: css("var(--background)"),
      surface: css("var(--surface)"),
      foreground: css("var(--foreground)"),
      mutedForeground: css("var(--muted-foreground)"),
      border: css("var(--border)"),
      fontSans: style.getPropertyValue("--font-sans").trim() || "system-ui, sans-serif",
      fontSerif: style.getPropertyValue("--font-serif").trim() || "Georgia, serif",
      fontMono: style.getPropertyValue("--font-mono").trim() || "ui-monospace, monospace",
    };

    paletteRef.current = palette;
    return palette;
  }, []);

  // Main HiDPI 3D Canvas lifecycle: resize, theme mutation observer, pointer drag/orbit, animation loop.
  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let width = container.clientWidth;
    let height = container.clientHeight;
    let visible = true;
    let raf = 0;
    let lastTs = 0;
    let dragging = false;
    let pointerDragged = false;
    let activePointerId: number | null = null;
    let downPos = { x: 0, y: 0 };
    let prevPos = { x: 0, y: 0 };
    let prevTs = 0;
    let releaseVyaw = 0;
    let releaseVpitch = 0;

    const reduceQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    const schemeQuery = window.matchMedia("(prefers-color-scheme: dark)");

    const stopLoop = () => {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      canvas.dataset.animating = "false";
    };

    const paint = () => {
      const pal = paletteRef.current ?? resolvePalette();
      if (!pal || width <= 0 || height <= 0) return;

      const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
      const pw = Math.round(width * dpr);
      const ph = Math.round(height * dpr);
      if (canvas.width !== pw || canvas.height !== ph) {
        canvas.width = pw;
        canvas.height = ph;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const cam = cameraRef.current;
      const simTime = simTimeRef.current;
      const currentNodes = nodesRef.current;
      const currentEdges = edgesRef.current;
      const focusId = hoveredRef.current ?? selectedRef.current;
      const compactScreen = width < 560;
      const radiusFactor = compactScreen ? 0.68 : 1;

      const spotlightNodes = new Set<string>();
      if (focusId) {
        spotlightNodes.add(focusId);
        for (const e of currentEdges) {
          if (e.fromId === focusId || e.toId === focusId) {
            spotlightNodes.add(e.fromId);
            spotlightNodes.add(e.toId);
          }
        }
      }

      // 1. Clean pure monochrome backdrop (zero gradients).
      ctx.fillStyle = pal.background;
      ctx.fillRect(0, 0, width, height);

      // 1b. Subtle alamin.rocks-style ambient monochrome particle constellation + faint hairlines.
      const projectedParticles: { x: number; y: number; r: number }[] = [];
      for (const p of AMBIENT_PARTICLES) {
        const pt = projectPoint3D(
          {
            x: p.pos.x + Math.sin(simTime * 0.22 + p.pos.z) * p.drift.x * 6,
            y: p.pos.y + Math.cos(simTime * 0.18 + p.pos.x) * p.drift.y * 6,
            z: p.pos.z + Math.sin(simTime * 0.2 + p.pos.y) * p.drift.z * 6,
          },
          cam,
          width,
          height,
        );
        if (!pt.visible || pt.x < -20 || pt.x > width + 20 || pt.y < -20 || pt.y > height + 20) continue;
        projectedParticles.push({ x: pt.x, y: pt.y, r: p.r });
      }

      ctx.save();
      ctx.strokeStyle = pal.foreground;
      ctx.lineWidth = 0.75;
      ctx.globalAlpha = 0.06;
      const maxLinkDist = compactScreen ? 74 : 108;
      const maxLinkDistSq = maxLinkDist * maxLinkDist;
      ctx.beginPath();
      for (let i = 0; i < projectedParticles.length; i++) {
        const a = projectedParticles[i];
        for (let j = i + 1; j < projectedParticles.length; j++) {
          const b = projectedParticles[j];
          const dx = a.x - b.x;
          const dy = a.y - b.y;
          if (dx * dx + dy * dy < maxLinkDistSq) {
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
          }
        }
      }
      ctx.stroke();

      ctx.fillStyle = pal.foreground;
      ctx.globalAlpha = 0.1;
      for (const p of projectedParticles) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();

      // 2. Thin hairline monochrome elliptical orbit rings (solid for active, dashed for quiet).
      for (const node of currentNodes) {
        if (!node.orbit) continue;
        const isDoing = node.activityStatus === "active";
        const isActiveTrack = node.id === selectedRef.current || node.id === hoveredRef.current;
        const isDimmedTrack = focusId !== null && !spotlightNodes.has(node.id);
        const track3D = sampleOrbitTrack3D(node.orbit, 96);

        ctx.save();
        ctx.strokeStyle = pal.foreground;
        ctx.lineWidth = isActiveTrack ? 1.25 : 0.9;
        ctx.globalAlpha = isDimmedTrack
          ? 0.05
          : isActiveTrack
            ? 0.42
            : isDoing
              ? 0.14
              : 0.1;
        if (!isDoing) ctx.setLineDash([4, 5]);

        ctx.beginPath();
        let started = false;
        for (const p3 of track3D) {
          const p2 = projectPoint3D(p3, cam, width, height);
          if (!p2.visible) {
            started = false;
            continue;
          }
          if (started) ctx.lineTo(p2.x, p2.y);
          else ctx.moveTo(p2.x, p2.y);
          started = true;
        }
        ctx.stroke();
        ctx.restore();
      }

      // Project all celestial bodies at their live counter-orbiting 3D positions.
      const projectedNodes = currentNodes
        .map((node) => {
          const livePos = node.orbit ? orbitPositionAt(node.orbit, simTime) : node.pos;
          const proj = projectPoint3D(livePos, cam, width, height);
          const radius = clamp(
            node.baseRadius * radiusFactor * clamp(proj.scale, 0.8, 1.22),
            node.kind === "north-star" ? 36 : 24,
            node.kind === "north-star" ? 58 : 46,
          );
          return { node, livePos, ...proj, radius };
        })
        .filter((item) => item.visible);

      const nodeById = new Map(projectedNodes.map((n) => [n.node.id, n]));
      const bidirectionalPairs = new Set<string>();
      for (const e of currentEdges) {
        if (currentEdges.some((other) => other.fromId === e.toId && other.toId === e.fromId)) {
          bidirectionalPairs.add(edgeKey(e.fromId, e.toId));
        }
      }

      // 3. Whisper-quiet monochrome support lines (brightening cleanly with labels ONLY on hover/click).
      interface EdgeLabelCandidate {
        edge: SupportEdge;
        x: number;
        y: number;
        depth: number;
        prefix: string;
      }
      const edgeLabels: EdgeLabelCandidate[] = [];

      const drawableEdges = currentEdges.flatMap((edge) => {
        const from = nodeById.get(edge.fromId);
        const to = nodeById.get(edge.toId);
        if (!from || !to) return [];
        const isBi = bidirectionalPairs.has(edgeKey(edge.fromId, edge.toId));
        const bowSign = isBi ? (edge.fromId < edge.toId ? 1 : -1) : 1;
        const control = computeArcControlPoint(from.livePos, to.livePos, edge.kind, bowSign);
        const points3D = sampleBezier3D(from.livePos, control, to.livePos, 24);
        const points2D = points3D
          .map((p) => projectPoint3D(p, cam, width, height))
          .filter((p) => p.visible);
        if (points2D.length < 4) return [];
        const midPt = points2D[Math.floor(points2D.length / 2)];
        return [{ edge, from, to, points2D, midPt, depth: midPt.depth }];
      });

      const sortedEdges = sortByDepthDesc(drawableEdges);

      for (const item of sortedEdges) {
        const { edge, from, to, points2D, midPt } = item;
        const isOutgoing = focusId !== null && edge.fromId === focusId;
        const isIncoming = focusId !== null && edge.toId === focusId;
        const isHighlighted = isOutgoing || isIncoming;
        const isDimmed = focusId !== null && !isHighlighted;
        const fromDoing = from.node.activityStatus === "active";

        const startTrim = from.radius + 4;
        const endTrim = to.radius + 6;
        let startIdx = 0;
        while (
          startIdx < points2D.length - 2 &&
          Math.hypot(points2D[startIdx].x - from.x, points2D[startIdx].y - from.y) < startTrim
        ) {
          startIdx++;
        }
        let endIdx = points2D.length - 1;
        while (
          endIdx > startIdx + 1 &&
          Math.hypot(points2D[endIdx].x - to.x, points2D[endIdx].y - to.y) < endTrim
        ) {
          endIdx--;
        }
        const trimmed = points2D.slice(startIdx, endIdx + 1);
        if (trimmed.length < 2) continue;

        ctx.save();
        ctx.strokeStyle = pal.foreground;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";

        if (isHighlighted) {
          ctx.globalAlpha = 0.84;
          ctx.lineWidth = 1.4;
          if (!fromDoing && edge.kind === "north-star") ctx.setLineDash([4, 4]);
        } else if (isDimmed) {
          ctx.globalAlpha = 0.04;
          ctx.lineWidth = 0.75;
        } else {
          ctx.globalAlpha = fromDoing ? 0.13 : 0.08;
          ctx.lineWidth = 0.9;
          if (!fromDoing) ctx.setLineDash([3, 5]);
        }

        ctx.beginPath();
        ctx.moveTo(trimmed[0].x, trimmed[0].y);
        for (let i = 1; i < trimmed.length; i++) {
          ctx.lineTo(trimmed[i].x, trimmed[i].y);
        }
        ctx.stroke();
        ctx.setLineDash([]);

        // Show clean minimal directional arrowhead only when focused/highlighted.
        if (isHighlighted) {
          const lastPt = trimmed[trimmed.length - 1];
          const prevPt = trimmed[trimmed.length - 2];
          const angle = Math.atan2(lastPt.y - prevPt.y, lastPt.x - prevPt.x);
          const headLen = 7.5;
          const headHalf = 3.8;
          ctx.fillStyle = pal.foreground;
          ctx.globalAlpha = 0.9;
          ctx.beginPath();
          ctx.moveTo(lastPt.x + Math.cos(angle) * 1.5, lastPt.y + Math.sin(angle) * 1.5);
          ctx.lineTo(
            lastPt.x - Math.cos(angle) * headLen - Math.sin(angle) * headHalf,
            lastPt.y - Math.sin(angle) * headLen + Math.cos(angle) * headHalf,
          );
          ctx.lineTo(
            lastPt.x - Math.cos(angle) * headLen + Math.sin(angle) * headHalf,
            lastPt.y - Math.sin(angle) * headLen - Math.cos(angle) * headHalf,
          );
          ctx.closePath();
          ctx.fill();

          edgeLabels.push({
            edge,
            x: midPt.x,
            y: midPt.y,
            depth: midPt.depth,
            prefix: isOutgoing ? "→ " : "← ",
          });
        }
        ctx.restore();
      }

      // 4. Plain, clean monochrome celestial bodies + borderless plain Super Objective labels.
      const sortedNodes = sortByDepthDesc(projectedNodes);
      const placedRects: LabelRect[] = [];
      const nextHits: (HitTarget & { labelRect?: LabelRect })[] = [];

      const bodyRects: LabelRect[] = [
        ...sortedNodes.map((n) => ({
          x: n.x - n.radius - 4,
          y: n.y - n.radius - 4,
          w: (n.radius + 4) * 2,
          h: (n.radius + 4) * 2,
        })),
        { x: Math.max(0, width - 132), y: 0, w: 132, h: 36 },
        { x: 0, y: Math.max(0, height - 28), w: 170, h: 28 },
      ];
      const rectsOverlap = (a: LabelRect, b: LabelRect) =>
        a.x < b.x + b.w + 4 &&
        a.x + a.w + 4 > b.x &&
        a.y < b.y + b.h + 4 &&
        a.y + a.h + 4 > b.y;

      interface DeferredLabel {
        text: string;
        isActive: boolean;
        alpha: number;
        rect: LabelRect;
        font: string;
      }
      const deferredLabels: DeferredLabel[] = [];

      for (const item of sortedNodes) {
        const { node, x, y, radius, depth } = item;
        const isNorthStar = node.kind === "north-star";
        const isDoing = isNorthStar || node.activityStatus === "active";
        const isActive = node.id === selectedRef.current || node.id === hoveredRef.current;
        const isDimmed = focusId !== null && !spotlightNodes.has(node.id);
        const alpha = isDimmed ? 0.24 : 1;

        ctx.save();
        ctx.globalAlpha = alpha;

        // Subtle alamin.rocks Sphere3D wireframe meridian ellipses behind the central North Star.
        if (isNorthStar) {
          ctx.save();
          ctx.translate(x, y);
          ctx.strokeStyle = pal.foreground;
          ctx.lineWidth = 0.9;
          const wireR = radius + 14;
          ctx.globalAlpha = alpha * 0.1;
          ctx.beginPath();
          ctx.arc(0, 0, wireR, 0, Math.PI * 2);
          ctx.stroke();

          ctx.globalAlpha = alpha * 0.08;
          ctx.beginPath();
          ctx.ellipse(0, 0, wireR, wireR * 0.34, 0, 0, Math.PI * 2);
          ctx.stroke();
          ctx.beginPath();
          ctx.ellipse(0, 0, wireR * 0.34, wireR, 0, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }

        // Single clean thin focus ring when hovered or selected.
        if (isActive) {
          ctx.save();
          ctx.strokeStyle = pal.foreground;
          ctx.lineWidth = 1.25;
          ctx.globalAlpha = alpha * 0.72;
          ctx.beginPath();
          ctx.arc(x, y, radius + 5.5, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }

        // Plain monochrome circle:
        // - North Star & Active ("what I do"): solid --foreground disk with --background text inside
        // - Quiet ("what I don't"): hollow --background disk with 1.5px --foreground outline & --foreground text inside
        ctx.fillStyle = isDoing ? pal.foreground : pal.background;
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, Math.PI * 2);
        ctx.fill();

        ctx.strokeStyle = pal.foreground;
        ctx.lineWidth = isActive ? 2 : 1.5;
        ctx.stroke();

        // Clean centered typography inside the circle.
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        let northStarTruncated = false;

        if (isNorthStar) {
          const hasAr = Boolean(node.objectiveAr);
          const titleFontSize = compactScreen ? 9.5 : radius >= 50 ? 12 : 10.8;
          ctx.fillStyle = pal.background;
          ctx.font = `600 ${titleFontSize}px ${pal.fontSerif}`;
          const titleLines = wrapTextLines(ctx, node.objective, radius * 1.66, 2);
          northStarTruncated = titleLines.some((line) => line.endsWith("…"));
          const titleLh = titleFontSize * 1.2;
          const titleCenterY = hasAr ? y - radius * 0.12 : y;
          const titleStartY = titleCenterY - ((titleLines.length - 1) * titleLh) / 2;
          titleLines.forEach((line, idx) => {
            ctx.fillText(line, x, titleStartY + idx * titleLh);
          });

          if (hasAr && node.objectiveAr) {
            ctx.save();
            ctx.fillStyle = pal.background;
            ctx.globalAlpha = alpha * 0.85;
            ctx.font = `500 ${compactScreen ? 9 : 11}px ${pal.fontSans}`;
            ctx.fillText(node.objectiveAr, x, y + radius * 0.42);
            ctx.restore();
          }
        } else {
          // Orbiting Identity node: ONLY the Identity name centered inside the circle.
          const nameFontSize = compactScreen ? 10 : radius >= 38 ? 12.5 : 11.2;
          ctx.fillStyle = isDoing ? pal.background : pal.foreground;
          ctx.font = `600 ${nameFontSize}px ${pal.fontSans}`;
          const nameLines = wrapTextLines(ctx, node.label, radius * 1.66, 2);
          const lh = nameFontSize * 1.18;
          const startY = y - ((nameLines.length - 1) * lh) / 2;
          nameLines.forEach((line, idx) => {
            ctx.fillText(line, x, startY + idx * lh);
          });
        }

        // Plain, borderless single-line Super Objective text under each orbiting Identity (or North Star if truncated).
        const showLabel = !isNorthStar || northStarTruncated;
        let hitLabelRect: LabelRect | undefined;
        if (showLabel && node.objective.trim()) {
          const maxLabelW = compactScreen ? 128 : 196;
          const font = `400 ${compactScreen ? 10.5 : 11.5}px ${pal.fontSans}`;
          ctx.font = font;
          const text = wrapTextLines(ctx, node.objective, maxLabelW, 1)[0] ?? "";
          if (text) {
            const tw = ctx.measureText(text).width;
            const lw = Math.min(maxLabelW, tw + 6);
            const lh = compactScreen ? 15 : 17;
            const gap = compactScreen ? 6 : 8;
            const candidates: LabelRect[] = [
              { x: x - lw / 2, y: y + radius + gap, w: lw, h: lh },
              { x: x - lw / 2, y: y - radius - gap - lh, w: lw, h: lh },
              { x: x + radius + 8, y: y - lh / 2, w: lw, h: lh },
              { x: x - radius - 8 - lw, y: y - lh / 2, w: lw, h: lh },
            ];
            const rect = placeLabelRect(candidates, [...placedRects, ...bodyRects], width, height, 8);
            const clear = ![...placedRects, ...bodyRects].some((r) => rectsOverlap(rect, r));
            if (!compactScreen || clear || isActive) {
              placedRects.push(rect);
              deferredLabels.push({ text, isActive, alpha, rect, font });
              hitLabelRect = rect;
            }
          }
        }

        ctx.restore();
        nextHits.push({ id: node.id, x, y, radius, depth, labelRect: hitLabelRect });
      }

      // 4b. Paint plain borderless Super Objective labels above bodies.
      for (const lbl of deferredLabels) {
        ctx.save();
        ctx.globalAlpha = lbl.alpha;
        ctx.font = lbl.font;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        drawPlainText(
          ctx,
          lbl.text,
          lbl.rect.x + lbl.rect.w / 2,
          lbl.rect.y + lbl.rect.h / 2,
          lbl.isActive ? pal.foreground : pal.mutedForeground,
          pal.background,
        );
        ctx.restore();
      }

      hitsRef.current = nextHits;

      // 5. Plain borderless support reason labels ONLY when hovering or clicking a node.
      if (focusId && edgeLabels.length > 0) {
        const sortedLabels = [...edgeLabels].sort((a, b) => a.depth - b.depth);
        const maxEdgeLabels = compactScreen ? 4 : 7;
        let drawn = 0;

        for (const lbl of sortedLabels) {
          if (drawn >= maxEdgeLabels) break;
          const text = `${lbl.prefix}${lbl.edge.reason}`;
          ctx.font = `500 ${compactScreen ? 9.5 : 10.5}px ${pal.fontSans}`;
          const maxW = compactScreen ? 136 : 186;
          const shown = wrapTextLines(ctx, text, maxW, 1)[0] ?? text;
          const tw = ctx.measureText(shown).width;
          const lw = Math.min(maxW, tw + 8);
          const lh = 16;
          const candidate: LabelRect = {
            x: clamp(lbl.x - lw / 2, 8, Math.max(8, width - lw - 8)),
            y: clamp(lbl.y - lh / 2, 8, Math.max(8, height - lh - 8)),
            w: lw,
            h: lh,
          };
          const blockers = [...placedRects, ...bodyRects];
          let finalRect: LabelRect | null = blockers.some((r) => rectsOverlap(candidate, r)) ? null : candidate;
          if (!finalRect) {
            const tries: LabelRect[] = [
              { ...candidate, y: candidate.y - 20 },
              { ...candidate, y: candidate.y + 20 },
              { ...candidate, y: candidate.y - 38 },
              { ...candidate, y: candidate.y + 38 },
              { ...candidate, x: candidate.x + 44 },
              { ...candidate, x: candidate.x - 44 },
            ];
            const picked = placeLabelRect(tries, blockers, width, height, 8);
            if (!blockers.some((r) => rectsOverlap(picked, r))) {
              finalRect = picked;
            }
          }
          if (!finalRect) continue;
          placedRects.push(finalRect);
          drawn++;

          ctx.save();
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          drawPlainText(
            ctx,
            shown,
            finalRect.x + finalRect.w / 2,
            finalRect.y + finalRect.h / 2,
            pal.foreground,
            pal.background,
          );
          ctx.restore();
        }
      }

      frameCountRef.current += 1;
      canvas.dataset.frames = String(frameCountRef.current);
      canvas.dataset.yaw = cam.yaw.toFixed(3);
      canvas.dataset.pitch = cam.pitch.toFixed(3);
      canvas.dataset.zoom = cam.zoom.toFixed(2);
      canvas.dataset.simTime = simTime.toFixed(2);
      canvas.dataset.nodeCount = String(currentNodes.length);
      canvas.dataset.edgeCount = String(currentEdges.length);
    };

    const tick = (now: number) => {
      if (!visible || document.hidden || width <= 0 || height <= 0) {
        stopLoop();
        return;
      }
      const dt = Math.min(0.05, lastTs ? (now - lastTs) / 1000 : 1 / 60);
      lastTs = now;

      const cam = cameraRef.current;
      const tgt = targetCameraRef.current;
      const vel = velocityRef.current;
      const reduced = reduceQuery.matches;

      if (!dragging) {
        if (!reduced) {
          tgt.yaw += vel.yaw * dt;
          tgt.pitch = clamp(tgt.pitch + vel.pitch * dt, MIN_PITCH, MAX_PITCH);
          vel.yaw *= Math.exp(-6.5 * dt);
          vel.pitch *= Math.exp(-6.5 * dt);
        } else {
          vel.yaw = 0;
          vel.pitch = 0;
        }
      }

      const shouldOrbit =
        !reduced &&
        !pausedRef.current &&
        !dragging &&
        !selectedRef.current &&
        !hoveredRef.current &&
        !canvasHoveredRef.current &&
        nodesRef.current.length > 1;
      const targetSpeed = shouldOrbit ? 1 : 0;
      const speedBlend = reduced ? 1 : 1 - Math.exp(-8 * dt);
      orbitSpeedScaleRef.current += (targetSpeed - orbitSpeedScaleRef.current) * speedBlend;
      if (orbitSpeedScaleRef.current < 0.004 && targetSpeed === 0) {
        orbitSpeedScaleRef.current = 0;
      }
      if (orbitSpeedScaleRef.current > 0) {
        simTimeRef.current += dt * orbitSpeedScaleRef.current;
      }

      const blend = reduced ? 1 : 1 - Math.exp(-12 * dt);
      cam.yaw += (tgt.yaw - cam.yaw) * blend;
      cam.pitch += (tgt.pitch - cam.pitch) * blend;
      cam.zoom += (tgt.zoom - cam.zoom) * blend;

      const cameraSettling =
        Math.abs(tgt.yaw - cam.yaw) > 0.0005 ||
        Math.abs(tgt.pitch - cam.pitch) > 0.0005 ||
        Math.abs(tgt.zoom - cam.zoom) > 0.001 ||
        Math.abs(vel.yaw) + Math.abs(vel.pitch) > 0.003;

      paint();

      const keepAnimating =
        !reduced && (!pausedRef.current || cameraSettling || dragging || orbitSpeedScaleRef.current > 0);
      if (keepAnimating) {
        canvas.dataset.animating = "true";
        raf = requestAnimationFrame(tick);
      } else {
        stopLoop();
      }
    };

    const invalidate = () => {
      stopLoop();
      lastTs = 0;
      if (visible && !document.hidden && width > 0 && height > 0) {
        tick(performance.now());
      }
    };
    invalidateRef.current = invalidate;

    const refreshTheme = () => {
      resolvePalette();
      invalidate();
    };

    const findHit = (clientX: number, clientY: number): string | null => {
      const box = canvas.getBoundingClientRect();
      const x = clientX - box.left;
      const y = clientY - box.top;
      const sphereHit = hitTestNode(hitsRef.current, x, y, 6);
      if (sphereHit) return sphereHit.id;
      const labelHit = [...hitsRef.current]
        .sort((a, b) => a.depth - b.depth)
        .find(
          (h) =>
            h.labelRect &&
            x >= h.labelRect.x &&
            x <= h.labelRect.x + h.labelRect.w &&
            y >= h.labelRect.y &&
            y <= h.labelRect.y + h.labelRect.h,
        );
      return labelHit?.id ?? null;
    };

    const abort = new AbortController();
    const opt = { signal: abort.signal };

    canvas.addEventListener(
      "pointerdown",
      (e) => {
        if (e.button !== 0) return;
        activePointerId = e.pointerId;
        dragging = true;
        pointerDragged = false;
        downPos = { x: e.clientX, y: e.clientY };
        prevPos = { x: e.clientX, y: e.clientY };
        prevTs = e.timeStamp;
        releaseVyaw = 0;
        releaseVpitch = 0;
        velocityRef.current = { yaw: 0, pitch: 0 };
        if (e.pointerType !== "touch") {
          try {
            canvas.setPointerCapture(e.pointerId);
          } catch {
            /* ignore synthetic event capture failures */
          }
        }
        invalidate();
      },
      opt,
    );

    canvas.addEventListener(
      "pointermove",
      (e) => {
        if (!dragging || e.pointerId !== activePointerId) {
          if (e.pointerType === "mouse") {
            const hit = findHit(e.clientX, e.clientY);
            canvas.style.cursor = hit ? "pointer" : "grab";
            if (hit !== hoveredRef.current) {
              setHoveredId(hit);
            }
          }
          return;
        }
        if (e.pointerType === "mouse" && (e.buttons & 1) === 0) {
          dragging = false;
          activePointerId = null;
          canvas.style.cursor = "grab";
          return;
        }
        const totalMove = Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y);
        if (!pointerDragged && totalMove < 4) return;
        pointerDragged = true;
        canvas.style.cursor = "grabbing";

        const dx = (e.clientX - prevPos.x) * 0.0085;
        const dy = (e.clientY - prevPos.y) * 0.0065;
        const dt = Math.max(0.016, (e.timeStamp - prevTs) / 1000);
        prevPos = { x: e.clientX, y: e.clientY };
        prevTs = e.timeStamp;

        targetCameraRef.current.yaw += dx;
        targetCameraRef.current.pitch = clamp(targetCameraRef.current.pitch + dy, MIN_PITCH, MAX_PITCH);
        cameraRef.current.yaw = targetCameraRef.current.yaw;
        cameraRef.current.pitch = targetCameraRef.current.pitch;
        releaseVyaw = clamp(dx / dt, -3.5, 3.5);
        releaseVpitch = clamp(dy / dt, -2.0, 2.0);
        if (!raf) invalidate();
      },
      opt,
    );

    const endDrag = (e: PointerEvent, canceled: boolean) => {
      if (!dragging || e.pointerId !== activePointerId) return;
      dragging = false;
      activePointerId = null;
      canvas.style.cursor = "grab";
      if (!canceled && !pointerDragged) {
        const hit = findHit(e.clientX, e.clientY);
        setSelectedId((prev) => (hit === null ? null : prev === hit ? null : hit));
      } else if (!canceled && e.timeStamp - prevTs < 100 && !reduceQuery.matches) {
        velocityRef.current = { yaw: releaseVyaw * 0.45, pitch: releaseVpitch * 0.45 };
      }
      invalidate();
    };

    canvas.addEventListener("pointerup", (e) => endDrag(e, false), opt);
    canvas.addEventListener("pointercancel", (e) => endDrag(e, true), opt);
    canvas.addEventListener(
      "pointerenter",
      (e) => {
        if (e.pointerType === "mouse") {
          canvasHoveredRef.current = true;
          invalidate();
        }
      },
      opt,
    );
    canvas.addEventListener(
      "pointerleave",
      () => {
        canvasHoveredRef.current = false;
        if (!dragging && hoveredRef.current !== null) setHoveredId(null);
        invalidate();
      },
      opt,
    );
    canvas.addEventListener(
      "wheel",
      (e) => {
        if (!e.ctrlKey && !e.metaKey) return;
        e.preventDefault();
        const factor = Math.exp(-clamp(e.deltaY, -160, 160) * 0.0025);
        targetCameraRef.current.zoom = clamp(targetCameraRef.current.zoom * factor, MIN_ZOOM, MAX_ZOOM);
        invalidate();
      },
      { ...opt, passive: false },
    );

    const resizeObserver = new ResizeObserver(([entry]) => {
      width = entry.contentRect.width;
      height = entry.contentRect.height;
      invalidate();
    });
    resizeObserver.observe(container);

    const intersectionObserver = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      invalidate();
    });
    intersectionObserver.observe(canvas);

    const mutationObserver = new MutationObserver(refreshTheme);
    mutationObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-theme", "data-skin", "style"],
    });

    document.addEventListener("visibilitychange", invalidate, opt);
    reduceQuery.addEventListener("change", invalidate, opt);
    schemeQuery.addEventListener("change", refreshTheme, opt);

    refreshTheme();

    return () => {
      stopLoop();
      abort.abort();
      resizeObserver.disconnect();
      intersectionObserver.disconnect();
      mutationObserver.disconnect();
    };
  }, [resolvePalette]);

  // Minimal corner camera controls.
  const adjustZoom = (factor: number) => {
    targetCameraRef.current.zoom = clamp(targetCameraRef.current.zoom * factor, MIN_ZOOM, MAX_ZOOM);
    invalidateRef.current();
  };

  const resetCamera = () => {
    velocityRef.current = { yaw: 0, pitch: 0 };
    targetCameraRef.current = { ...DEFAULT_CAMERA };
    simTimeRef.current = 0;
    setSelectedId(null);
    invalidateRef.current();
  };

  const selectedNode: GraphNode3D | null = useMemo(
    () => (activeSelectedId ? nodes.find((n) => n.id === activeSelectedId) ?? null : null),
    [activeSelectedId, nodes],
  );

  const selectedRoleIndex = useMemo(
    () => (selectedNode?.role ? roles.findIndex((r) => r.id === selectedNode.role!.id) : -1),
    [roles, selectedNode],
  );

  const outgoingEdges = useMemo(
    () => (activeSelectedId ? edges.filter((e) => e.fromId === activeSelectedId) : []),
    [activeSelectedId, edges],
  );

  const incomingEdges = useMemo(
    () => (activeSelectedId ? edges.filter((e) => e.toId === activeSelectedId) : []),
    [activeSelectedId, edges],
  );

  const nodeLookup = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);

  // Available target options when adding a new outgoing support link from the selected Identity.
  const availableTargets = useMemo(() => {
    if (!activeSelectedId || activeSelectedId === NORTH_STAR_ID) return [];
    const existingTargets = new Set(outgoingEdges.map((e) => e.toId));
    return nodes.filter((n) => n.id !== activeSelectedId && !existingTargets.has(n.id));
  }, [activeSelectedId, nodes, outgoingEdges]);

  const handleAddSupportLink = () => {
    if (!activeSelectedId) return;
    const targetId = newLinkTarget || availableTargets[0]?.id;
    const cleanReason = newLinkReason.trim();
    if (!targetId || !cleanReason) return;
    const key = edgeKey(activeSelectedId, targetId);
    updatePrefs((prev) => ({
      added: [
        ...prev.added.filter((a) => edgeKey(a.fromId, a.toId) !== key),
        { id: `custom:${key}:${Date.now()}`, fromId: activeSelectedId, toId: targetId, reason: cleanReason },
      ],
      edited: prev.edited,
      removed: prev.removed.filter((k) => k !== key),
    }));
    setNewLinkReason("");
    setNewLinkTarget("");
    setAddingLink(false);
  };

  const handleEditEdgeSave = (edge: SupportEdge) => {
    const clean = editingEdgeReason.trim();
    if (!clean) return;
    const key = edgeKey(edge.fromId, edge.toId);
    if (edge.source === "custom") {
      updatePrefs((prev) => ({
        ...prev,
        added: prev.added.map((a) => (a.id === edge.id ? { ...a, reason: clean } : a)),
      }));
    } else {
      updatePrefs((prev) => ({
        ...prev,
        edited: { ...prev.edited, [key]: clean },
      }));
    }
    setEditingEdgeId(null);
    setEditingEdgeReason("");
  };

  const handleRemoveEdge = (edge: SupportEdge) => {
    const key = edgeKey(edge.fromId, edge.toId);
    if (edge.source === "custom") {
      updatePrefs((prev) => ({
        ...prev,
        added: prev.added.filter((a) => a.id !== edge.id),
      }));
    } else {
      updatePrefs((prev) => ({
        ...prev,
        removed: prev.removed.includes(key) ? prev.removed : [...prev.removed, key],
      }));
    }
    if (editingEdgeId === edge.id) setEditingEdgeId(null);
  };

  const customDirty = hasCustomSupportPrefs(prefs);

  return (
    <div className="mt-3 grid gap-3" data-testid="identity-graph-3d">
      {/* Hidden CSS variable probe element (zero raw hex/rgb literals anywhere) */}
      <span ref={probeRef} aria-hidden="true" className="pointer-events-none fixed opacity-0" />

      {/* Interactive HiDPI Monochrome 3D Canvas Stage */}
      <div
        ref={containerRef}
        className="relative h-[390px] w-full overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--background)] sm:h-[450px] lg:h-[470px]"
      >
        <canvas
          ref={canvasRef}
          data-testid="identity-graph-3d-canvas"
          role="img"
          aria-label="Interactive 3D Super Objective per Identity support graph"
          className="block h-full w-full touch-none select-none cursor-grab"
        />

        {/* Top-right minimal borderless corner controls */}
        <div
          role="group"
          aria-label="3D graph controls"
          className="absolute right-2.5 top-2.5 flex items-center gap-0.5"
        >
          <button
            type="button"
            onClick={() => adjustZoom(1.16)}
            aria-label="Zoom in"
            title="Zoom in"
            className="grid h-7 w-7 place-items-center rounded text-[var(--muted-foreground)] transition-colors hover:bg-[var(--muted)] hover:text-[var(--foreground)]"
          >
            <Plus size={13} aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => adjustZoom(1 / 1.16)}
            aria-label="Zoom out"
            title="Zoom out"
            className="grid h-7 w-7 place-items-center rounded text-[var(--muted-foreground)] transition-colors hover:bg-[var(--muted)] hover:text-[var(--foreground)]"
          >
            <Minus size={13} aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={resetCamera}
            aria-label="Reset 3D view"
            title="Reset 3D view"
            className="grid h-7 w-7 place-items-center rounded text-[var(--muted-foreground)] transition-colors hover:bg-[var(--muted)] hover:text-[var(--foreground)]"
          >
            <RotateCcw size={12} aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-pressed={!orbitPaused}
            aria-label={orbitPaused ? "Resume orbit" : "Pause orbit"}
            title={orbitPaused ? "Resume gentle 3D orbit" : "Pause 3D orbit"}
            onClick={() => setOrbitPaused((p) => !p)}
            className="grid h-7 w-7 place-items-center rounded text-[var(--muted-foreground)] transition-colors hover:bg-[var(--muted)] hover:text-[var(--foreground)]"
          >
            {orbitPaused ? <Play size={11} aria-hidden="true" /> : <Pause size={11} aria-hidden="true" />}
          </button>
        </div>

        {/* Bottom-left ultra-minimal borderless monochrome legend */}
        <div
          data-testid="orrery-legend"
          aria-label="Orrery orbit legend"
          className="pointer-events-none absolute bottom-2.5 left-3 flex items-center gap-2 mono text-[10px] text-[var(--muted-foreground)]"
        >
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-full bg-[var(--foreground)]" aria-hidden="true" />
            <span>active</span>
          </span>
          <span aria-hidden="true">·</span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-full border border-[var(--foreground)]" aria-hidden="true" />
            <span>quiet</span>
          </span>
        </div>
      </div>

      {/* Inline Selected-Node Support Flow Drawer */}
      {selectedNode && (
        <div
          data-testid="identity-support-drawer"
          role="region"
          aria-label={`Support flows for ${selectedNode.label}`}
          className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3.5"
        >
          <div className="flex flex-wrap items-start justify-between gap-2.5">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`h-2.5 w-2.5 shrink-0 rounded-full ${
                    selectedNode.kind === "north-star" || selectedNode.activityStatus === "active"
                      ? "bg-[var(--foreground)]"
                      : "border border-[var(--foreground)]"
                  }`}
                  aria-hidden="true"
                />
                <span className="text-small font-semibold text-[var(--foreground)]">{selectedNode.label}</span>
                {selectedNode.streamLabel && (
                  <span className="mono rounded-full border border-[var(--border)] bg-[var(--background)] px-2 py-0.5 text-[10px] text-[var(--muted-foreground)]">
                    {selectedNode.streamLabel}
                  </span>
                )}
              </div>
              <p className="mt-1 font-serif text-[1.06rem] font-medium leading-snug text-[var(--foreground)]">
                {selectedNode.objective}
              </p>
              {selectedNode.kind === "identity" && selectedNode.activitySummary && (
                <p
                  data-testid="identity-alignment-status"
                  className="mono mt-1.5 inline-flex items-center gap-1.5 text-[10px] text-[var(--muted-foreground)]"
                >
                  <span
                    className={`h-2 w-2 shrink-0 rounded-full ${
                      selectedNode.activityStatus === "active"
                        ? "bg-[var(--foreground)]"
                        : "border border-[var(--foreground)]"
                    }`}
                    aria-hidden="true"
                  />
                  <span className={selectedNode.activityStatus === "active" ? "font-semibold text-[var(--foreground)]" : ""}>
                    {selectedNode.activitySummary}
                  </span>
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1">
              {selectedNode.role && (
                <>
                  {drawerConfirmDelete ? (
                    <InlineConfirm
                      label="Delete?"
                      busy={busy}
                      onConfirm={() => {
                        const rid = selectedNode.role!.id;
                        void onDeleteRole(rid).then((ok) => {
                          if (ok) {
                            setDrawerConfirmDelete(false);
                            setSelectedId(null);
                          }
                        });
                      }}
                      onCancel={() => setDrawerConfirmDelete(false)}
                    />
                  ) : (
                    <>
                      <button
                        type="button"
                        disabled={selectedRoleIndex <= 0 || busy}
                        onClick={() => void onMoveRole(selectedNode.role!.id, "up")}
                        aria-label={`Drawer move ${selectedNode.role.name} up`}
                        title="Move up"
                        className={bannerIconBtn}
                      >
                        <ArrowUp size={13} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        disabled={selectedRoleIndex < 0 || selectedRoleIndex >= roles.length - 1 || busy}
                        onClick={() => void onMoveRole(selectedNode.role!.id, "down")}
                        aria-label={`Drawer move ${selectedNode.role.name} down`}
                        title="Move down"
                        className={bannerIconBtn}
                      >
                        <ArrowDown size={13} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setEditingRoleId(selectedNode.role!.id)}
                        aria-label={`Drawer edit ${selectedNode.role.name}`}
                        title={`Edit ${selectedNode.role.name}`}
                        className={bannerIconBtn}
                      >
                        <Pencil size={13} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setDrawerConfirmDelete(true)}
                        aria-label={`Drawer delete ${selectedNode.role.name}`}
                        title={`Delete ${selectedNode.role.name}`}
                        className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-[var(--muted-foreground)] transition-colors hover:bg-[var(--muted)] hover:text-[var(--destructive)] disabled:opacity-30"
                      >
                        <Trash2 size={13} aria-hidden="true" />
                      </button>
                    </>
                  )}
                </>
              )}
              <button
                type="button"
                onClick={() => {
                  setSelectedId(null);
                  setDrawerConfirmDelete(false);
                  setAddingLink(false);
                  setEditingEdgeId(null);
                }}
                aria-label="Close support flow drawer"
                title="Close"
                className={bannerIconBtn}
              >
                <X size={14} aria-hidden="true" />
              </button>
            </div>
          </div>

          {selectedNode.kind === "north-star" ? (
            <div className="mt-3 grid gap-3 border-t border-[var(--border)] pt-3 sm:grid-cols-2">
              <div className="min-w-0">
                <p className="mono text-[10px] text-[var(--muted-foreground)]">Mission & Vision anchor</p>
                <p className="mt-1 text-small leading-relaxed text-[var(--foreground)]">
                  {compass?.mission?.trim() || "Add your Mission above to tailor how every Identity supports your North Star."}
                </p>
                {compass?.vision?.trim() && (
                  <p className="mt-1.5 text-xs leading-relaxed text-[var(--muted-foreground)]">
                    Vision{compass.vision_horizon ? ` (${compass.vision_horizon})` : ""}: {compass.vision}
                  </p>
                )}
              </div>
              <div className="min-w-0 sm:border-l sm:border-[var(--border)] sm:pl-4">
                <p className="mono text-[10px] text-[var(--muted-foreground)]">
                  ← Supported by ({incomingEdges.length})
                </p>
                <ul className="mt-1.5 grid gap-1.5">
                  {incomingEdges.map((edge) => {
                    const src = nodeLookup.get(edge.fromId);
                    if (!src) return null;
                    return (
                      <li key={edge.id} className="flex flex-wrap items-center gap-1.5 text-xs">
                        <button
                          type="button"
                          onClick={() => setSelectedId(src.id)}
                          className="inline-flex items-center gap-1.5 font-semibold text-[var(--foreground)] hover:underline"
                        >
                          <span
                            className={`h-2 w-2 rounded-full ${
                              src.activityStatus === "active"
                                ? "bg-[var(--foreground)]"
                                : "border border-[var(--foreground)]"
                            }`}
                            aria-hidden="true"
                          />
                          {src.label}
                        </button>
                        <span className="text-[var(--muted-foreground)]">— {edge.reason}</span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            </div>
          ) : (
            <div className="mt-3 grid gap-4 border-t border-[var(--border)] pt-3 sm:grid-cols-2">
              {/* Outgoing Feeds -> column */}
              <div className="min-w-0">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="mono text-[10px] font-semibold text-[var(--foreground)]">
                    Feeds → ({outgoingEdges.length})
                  </p>
                  <div className="flex items-center gap-2">
                    {availableTargets.length > 0 && !addingLink && (
                      <button
                        type="button"
                        onClick={() => {
                          setAddingLink(true);
                          setNewLinkTarget(availableTargets[0]?.id ?? "");
                          setNewLinkReason("");
                        }}
                        className="mono inline-flex items-center gap-1 text-[10px] text-[var(--foreground)] hover:underline"
                      >
                        <Plus size={11} aria-hidden="true" />
                        Add support link
                      </button>
                    )}
                    {customDirty && (
                      <button
                        type="button"
                        onClick={() => {
                          updatePrefs(() => EMPTY_SUPPORT_PREFS);
                          setAddingLink(false);
                          setEditingEdgeId(null);
                        }}
                        className="mono text-[10px] text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:underline"
                      >
                        Reset defaults
                      </button>
                    )}
                  </div>
                </div>

                {outgoingEdges.length === 0 ? (
                  <p className="mt-1.5 text-xs italic text-[var(--muted-foreground)]">
                    No outgoing support links yet.
                  </p>
                ) : (
                  <ul className="mt-1.5 grid gap-1.5" aria-label="Outgoing support flows">
                    {outgoingEdges.map((edge) => {
                      const target = nodeLookup.get(edge.toId);
                      if (!target) return null;
                      const isEditing = editingEdgeId === edge.id;
                      return (
                        <li
                          key={edge.id}
                          data-support-edge={`${edge.fromId}->${edge.toId}`}
                          className="rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-1.5"
                        >
                          {isEditing ? (
                            <form
                              className="flex flex-wrap items-center gap-1.5"
                              onSubmit={(e) => {
                                e.preventDefault();
                                handleEditEdgeSave(edge);
                              }}
                              onKeyDown={(e) => e.key === "Escape" && setEditingEdgeId(null)}
                            >
                              <input
                                autoFocus
                                maxLength={100}
                                value={editingEdgeReason}
                                aria-label={`Edit support reason to ${target.label}`}
                                onChange={(e) => setEditingEdgeReason(e.target.value)}
                                className={`${bannerField} flex-1 py-1 text-xs`}
                              />
                              <button
                                type="submit"
                                disabled={!editingEdgeReason.trim()}
                                aria-label="Save support reason"
                                className="grid h-7 w-7 place-items-center rounded-md bg-[var(--foreground)] text-[var(--background)] disabled:opacity-40"
                              >
                                <Check size={12} aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingEdgeId(null)}
                                aria-label="Cancel edit support reason"
                                className={bannerIconBtn}
                              >
                                <X size={12} aria-hidden="true" />
                              </button>
                            </form>
                          ) : (
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs">
                                <ArrowRight size={11} className="shrink-0 text-[var(--muted-foreground)]" aria-hidden="true" />
                                <button
                                  type="button"
                                  onClick={() => setSelectedId(target.id)}
                                  className="inline-flex items-center gap-1 font-semibold text-[var(--foreground)] hover:underline"
                                >
                                  <span
                                    className={`h-2 w-2 shrink-0 rounded-full ${
                                      target.kind === "north-star" || target.activityStatus === "active"
                                        ? "bg-[var(--foreground)]"
                                        : "border border-[var(--foreground)]"
                                    }`}
                                    aria-hidden="true"
                                  />
                                  {target.label}
                                </button>
                                <span className="text-[var(--muted-foreground)]">· {edge.reason}</span>
                              </div>
                              <span className="flex shrink-0 items-center gap-0.5">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingEdgeId(edge.id);
                                    setEditingEdgeReason(edge.reason);
                                  }}
                                  aria-label={`Edit support link to ${target.label}`}
                                  title="Edit support reason"
                                  className="grid h-6 w-6 place-items-center rounded text-[var(--muted-foreground)] hover:bg-[var(--muted)] hover:text-[var(--foreground)]"
                                >
                                  <Pencil size={11} aria-hidden="true" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleRemoveEdge(edge)}
                                  aria-label={`Remove support link to ${target.label}`}
                                  title="Remove support link"
                                  className="grid h-6 w-6 place-items-center rounded text-[var(--muted-foreground)] hover:bg-[var(--muted)] hover:text-[var(--destructive)]"
                                >
                                  <X size={12} aria-hidden="true" />
                                </button>
                              </span>
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}

                {addingLink && availableTargets.length > 0 && (
                  <form
                    className="mt-2 grid gap-2 rounded-lg border border-dashed border-[var(--control-border)] bg-[var(--background)] p-2.5"
                    onSubmit={(e) => {
                      e.preventDefault();
                      handleAddSupportLink();
                    }}
                    onKeyDown={(e) => e.key === "Escape" && setAddingLink(false)}
                  >
                    <div className="grid gap-2 sm:grid-cols-[minmax(0,0.85fr)_minmax(0,1.25fr)]">
                      <select
                        value={newLinkTarget || availableTargets[0]?.id || ""}
                        aria-label="Support target"
                        onChange={(e) => setNewLinkTarget(e.target.value)}
                        className={`${bannerField} text-xs`}
                      >
                        {availableTargets.map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.kind === "north-star" ? "North Star (Mission & Vision)" : t.label}
                          </option>
                        ))}
                      </select>
                      <input
                        autoFocus
                        maxLength={100}
                        value={newLinkReason}
                        aria-label="Support reason"
                        placeholder="How it feeds & supports…"
                        onChange={(e) => setNewLinkReason(e.target.value)}
                        className={`${bannerField} text-xs`}
                      />
                    </div>
                    <div className="flex items-center gap-2">
                      <button type="submit" disabled={!newLinkReason.trim()} className={bannerSaveBtn}>
                        Add link
                      </button>
                      <button type="button" onClick={() => setAddingLink(false)} className={bannerQuietBtn}>
                        Cancel
                      </button>
                    </div>
                  </form>
                )}
              </div>

              {/* Incoming <- Supported by column */}
              <div className="min-w-0 sm:border-l sm:border-[var(--border)] sm:pl-4">
                <p className="mono text-[10px] font-semibold text-[var(--foreground)]">
                  ← Supported by ({incomingEdges.length})
                </p>
                {incomingEdges.length === 0 ? (
                  <p className="mt-1.5 text-xs italic text-[var(--muted-foreground)]">
                    Select another Identity to add an incoming support flow.
                  </p>
                ) : (
                  <ul className="mt-1.5 grid gap-1.5" aria-label="Incoming support flows">
                    {incomingEdges.map((edge) => {
                      const src = nodeLookup.get(edge.fromId);
                      if (!src) return null;
                      return (
                        <li
                          key={edge.id}
                          className="flex flex-wrap items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 py-1.5 text-xs"
                        >
                          <button
                            type="button"
                            onClick={() => setSelectedId(src.id)}
                            className="inline-flex items-center gap-1.5 font-semibold text-[var(--foreground)] hover:underline"
                          >
                            <span
                              className={`h-2 w-2 shrink-0 rounded-full ${
                                src.activityStatus === "active"
                                  ? "bg-[var(--foreground)]"
                                  : "border border-[var(--foreground)]"
                              }`}
                              aria-hidden="true"
                            />
                            {src.label}
                          </button>
                          <span className="text-[var(--muted-foreground)]">· {edge.reason}</span>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Accessible Keyboard-Navigable Identity Nodes Dock (1 card per Identity; preserves direct inline CRUD) */}
      <ol
        aria-label="Ordered identity super objectives"
        className={`grid gap-2 ${
          roles.length === 1
            ? "grid-cols-1"
            : roles.length === 2
              ? "grid-cols-1 sm:grid-cols-2"
              : roles.length === 3
                ? "grid-cols-1 sm:grid-cols-3"
                : "grid-cols-1 sm:grid-cols-2 xl:grid-cols-4"
        }`}
      >
        {roles.map((role, idx) => {
          const nid = roleNodeId(role.id);
          const linked = streams.find((s) => s.id === role.stream);
          const accent = roleAccentColor(role.color, linked?.color);
          const telemetry = streamTelemetry(role.stream, quarter, pipelines);
          const isDoing = Boolean(
            telemetry && (telemetry.nowCount > 0 || telemetry.nextCount > 0 || telemetry.goalsDone > 0),
          );
          const isSelected = activeSelectedId === nid;
          const isEditing = editingRoleId === role.id;
          const feedsCount = edges.filter((e) => e.fromId === nid).length;
          const supportedCount = edges.filter((e) => e.toId === nid).length;
          const objective = role.one_thing?.trim() || "";

          return (
            <li
              key={role.id}
              data-identity={role.id}
              data-identity-order={idx + 1}
              className={`min-w-0 rounded-xl border transition-colors ${
                isEditing ? "col-span-full" : ""
              } ${
                isSelected
                  ? "border-[var(--foreground)] bg-[var(--surface)]"
                  : "border-[var(--border)] bg-[var(--background)] hover:border-[var(--rule)]"
              }`}
            >
              {isEditing ? (
                <IdentityEditForm
                  role={role}
                  streams={streams}
                  busy={busy}
                  onSave={(patch) => onSaveRole(role.id, patch)}
                  onCancel={() => setEditingRoleId(null)}
                />
              ) : (
                <div className="flex h-full flex-col justify-between gap-2 px-3 py-2.5">
                  <div className="min-w-0">
                    <div className="flex items-start justify-between gap-1.5">
                      <button
                        type="button"
                        aria-pressed={isSelected}
                        onClick={() => {
                          setSelectedId((prev) => (prev === nid ? null : nid));
                          setDrawerConfirmDelete(false);
                          setAddingLink(false);
                          setEditingEdgeId(null);
                        }}
                        className="group min-w-0 flex-1 text-left"
                      >
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`h-2 w-2 shrink-0 rounded-full ${
                              isDoing
                                ? "bg-[var(--foreground)]"
                                : "border border-[var(--foreground)]"
                            }`}
                            aria-hidden="true"
                          />
                          <span className="truncate text-small font-semibold text-[var(--foreground)] group-hover:underline">
                            {role.name}
                          </span>
                          {linked && (
                            <span className="mono inline-flex shrink-0 items-center rounded-full border border-[var(--border)] px-1.5 py-0.5 text-[9px] text-[var(--muted-foreground)]">
                              {linked.label}
                            </span>
                          )}
                        </div>
                        <span
                          data-identity-objective
                          className={`mt-1 block break-words font-serif text-[0.98rem] font-medium leading-snug ${
                            objective ? "text-[var(--foreground)]" : "italic text-[var(--muted-foreground)]"
                          }`}
                        >
                          {objective || "Set a Super Objective"}
                        </span>
                      </button>

                      <div className="flex shrink-0 items-center gap-0.5">
                        {confirmDeleteId === role.id ? (
                          <InlineConfirm
                            label="Delete?"
                            busy={busy}
                            onConfirm={() =>
                              void onDeleteRole(role.id).then((ok) => {
                                if (ok) {
                                  setConfirmDeleteId(null);
                                  if (selectedId === nid) setSelectedId(null);
                                }
                              })
                            }
                            onCancel={() => setConfirmDeleteId(null)}
                          />
                        ) : (
                          <>
                            <button
                              type="button"
                              disabled={idx === 0 || busy}
                              onClick={() => void onMoveRole(role.id, "up")}
                              aria-label={`Move ${role.name} up`}
                              title="Move up"
                              className="grid h-6 w-6 place-items-center rounded text-[var(--muted-foreground)] hover:bg-[var(--muted)] hover:text-[var(--foreground)] disabled:opacity-30"
                            >
                              <ArrowUp size={12} aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              disabled={idx === roles.length - 1 || busy}
                              onClick={() => void onMoveRole(role.id, "down")}
                              aria-label={`Move ${role.name} down`}
                              title="Move down"
                              className="grid h-6 w-6 place-items-center rounded text-[var(--muted-foreground)] hover:bg-[var(--muted)] hover:text-[var(--foreground)] disabled:opacity-30"
                            >
                              <ArrowDown size={12} aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => {
                                setConfirmDeleteId(null);
                                setEditingRoleId(role.id);
                              }}
                              aria-label={`Edit Super Objective of ${role.name}`}
                              title={`Edit ${role.name}`}
                              className="grid h-6 w-6 place-items-center rounded text-[var(--muted-foreground)] hover:bg-[var(--muted)] hover:text-[var(--foreground)] disabled:opacity-30"
                            >
                              <Pencil size={12} aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => setConfirmDeleteId(role.id)}
                              aria-label={`Delete ${role.name}`}
                              title={`Delete ${role.name}`}
                              className="grid h-6 w-6 place-items-center rounded text-[var(--muted-foreground)] hover:bg-[var(--muted)] hover:text-[var(--destructive)] disabled:opacity-30"
                            >
                              <Trash2 size={12} aria-hidden="true" />
                            </button>
                          </>
                        )}
                      </div>
                    </div>

                    {role.eventually?.trim() && (
                      <p className="mt-1 truncate text-xs text-[var(--muted-foreground)]">
                        Eventually · {role.eventually}
                      </p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                    {linked && telemetry ? (
                      <IdentityTelemetry stream={linked} telemetry={telemetry} accent={accent} compact />
                    ) : (
                      <span className="mono text-[9.5px] text-[var(--muted-foreground)]">
                        {feedsCount} feeds → · ← {supportedCount} support
                      </span>
                    )}
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
