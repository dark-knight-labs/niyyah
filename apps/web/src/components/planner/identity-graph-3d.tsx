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
  Sparkles,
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
  PARTICLE_COUNT_DESKTOP,
  PARTICLE_COUNT_MOBILE,
  PARTICLE_LINK_DIST,
  createParticleField,
  buildIdentityGraph,
  clamp,
  edgeKey,
  hasCustomSupportPrefs,
  hitTestNode,
  loadSupportPrefs,
  orbitPositionAt,
  placeLabelRect,
  projectPoint3D,
  projectXYZInto,
  roleNodeId,
  saveSupportPrefs,
  sortByDepthDesc,
  stepParticleField,
  type Camera3D,
  type GraphNode3D,
  type HitTarget,
  type LabelRect,
  type SupportEdge,
  type SupportGraphPrefs,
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
  fontSans: string;
  fontSerif: string;
}

/** Max hairline links stored per frame (preallocated). */
const MAX_LINKS = PARTICLE_COUNT_DESKTOP * 6;
/** Alpha buckets so proximity links batch into a handful of strokes per frame. */
const LINK_BUCKETS = 6;
/** World-space reach of the faint tethers that stitch each node into the ambient mesh. */
const TETHER_DIST = 1.25;
const MAX_TETHERS_PER_NODE = 4;

/** Resolve any CSS color expression (including `var(...)`) using a hidden DOM probe element. */
function resolveCssColor(probe: HTMLElement, expr: string): string {
  probe.style.color = "";
  probe.style.color = expr;
  return getComputedStyle(probe).color;
}

/** Borderless text with a soft background-colored knockout halo so it stays legible over hairlines. */
function drawHaloText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  ink: string,
  halo: string,
): void {
  ctx.strokeStyle = halo;
  ctx.lineWidth = 3.5;
  ctx.strokeText(text, x, y);
  ctx.fillStyle = ink;
  ctx.fillText(text, x, y);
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
  const parallaxRef = useRef<{ yaw: number; pitch: number }>({ yaw: 0, pitch: 0 });
  const parallaxTargetRef = useRef<{ yaw: number; pitch: number }>({ yaw: 0, pitch: 0 });
  const simTimeRef = useRef(0);
  const orbitSpeedScaleRef = useRef(1);
  const canvasHoveredRef = useRef(false);
  const paletteRef = useRef<CanvasPalette | null>(null);
  const hitsRef = useRef<(HitTarget & { pillRect?: LabelRect })[]>([]);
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
      fontSans: style.getPropertyValue("--font-sans").trim() || "system-ui, sans-serif",
      fontSerif: style.getPropertyValue("--font-serif").trim() || "Georgia, serif",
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

    // Preallocated ambient particle field + scratch buffers (reused every frame).
    const particles = createParticleField(PARTICLE_COUNT_DESKTOP);
    const particleScreen = new Float32Array(PARTICLE_COUNT_DESKTOP * 4);
    const particleVisible = new Uint8Array(PARTICLE_COUNT_DESKTOP);
    const linkA = new Uint16Array(MAX_LINKS);
    const linkB = new Uint16Array(MAX_LINKS);
    const linkBucket = new Uint8Array(MAX_LINKS);
    const drawCam: Camera3D = { ...DEFAULT_CAMERA };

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

      // Draw camera = orbit camera + gentle pointer parallax (data-yaw/pitch keep reporting the orbit camera).
      const baseCam = cameraRef.current;
      const par = parallaxRef.current;
      drawCam.yaw = baseCam.yaw + par.yaw;
      drawCam.pitch = clamp(baseCam.pitch + par.pitch, MIN_PITCH, MAX_PITCH);
      drawCam.zoom = baseCam.zoom;
      drawCam.distance = baseCam.distance;
      const cam = drawCam;

      const simTime = simTimeRef.current;
      const currentNodes = nodesRef.current;
      const currentEdges = edgesRef.current;
      const focusId = hoveredRef.current ?? selectedRef.current;
      const compactScreen = width < 560;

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

      // 1. Flat paper/ink surface.
      ctx.fillStyle = pal.background;
      ctx.fillRect(0, 0, width, height);

      // 2. Ambient particle field: project into preallocated buffers (zero per-frame allocations).
      const count = compactScreen ? PARTICLE_COUNT_MOBILE : PARTICLE_COUNT_DESKTOP;
      const pos = particles.positions;
      for (let i = 0; i < count; i++) {
        particleVisible[i] = projectXYZInto(
          particleScreen,
          i * 4,
          pos[i * 3],
          pos[i * 3 + 1],
          pos[i * 3 + 2],
          cam,
          width,
          height,
        )
          ? 1
          : 0;
      }

      // 2a. Straight hairline proximity links, alpha fading with 3D distance (batched into alpha buckets).
      const maxD2 = PARTICLE_LINK_DIST * PARTICLE_LINK_DIST;
      let linkCount = 0;
      for (let i = 0; i < count && linkCount < MAX_LINKS; i++) {
        if (!particleVisible[i]) continue;
        const ix = pos[i * 3];
        const iy = pos[i * 3 + 1];
        const iz = pos[i * 3 + 2];
        for (let j = i + 1; j < count && linkCount < MAX_LINKS; j++) {
          if (!particleVisible[j]) continue;
          const dx = ix - pos[j * 3];
          const dy = iy - pos[j * 3 + 1];
          const dz = iz - pos[j * 3 + 2];
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 >= maxD2) continue;
          const fade = 1 - Math.sqrt(d2) / PARTICLE_LINK_DIST;
          linkA[linkCount] = i;
          linkB[linkCount] = j;
          linkBucket[linkCount] = Math.min(LINK_BUCKETS - 1, Math.floor(fade * LINK_BUCKETS));
          linkCount++;
        }
      }
      ctx.strokeStyle = pal.foreground;
      ctx.lineWidth = 0.7;
      for (let b = 0; b < LINK_BUCKETS; b++) {
        ctx.globalAlpha = ((b + 0.5) / LINK_BUCKETS) * 0.13;
        ctx.beginPath();
        for (let l = 0; l < linkCount; l++) {
          if (linkBucket[l] !== b) continue;
          const a = linkA[l] * 4;
          const c = linkB[l] * 4;
          ctx.moveTo(particleScreen[a], particleScreen[a + 1]);
          ctx.lineTo(particleScreen[c], particleScreen[c + 1]);
        }
        ctx.stroke();
      }

      // 2b. Fine monochrome points (near points slightly stronger than far ones).
      ctx.fillStyle = pal.foreground;
      for (let pass = 0; pass < 2; pass++) {
        ctx.globalAlpha = pass === 0 ? 0.34 : 0.62;
        ctx.beginPath();
        for (let i = 0; i < count; i++) {
          if (!particleVisible[i]) continue;
          const s = particleScreen[i * 4 + 3];
          if ((s >= 1) !== (pass === 1)) continue;
          const px = particleScreen[i * 4];
          const py = particleScreen[i * 4 + 1];
          const r = clamp(1.05 * s, 0.6, 1.7);
          ctx.moveTo(px + r, py);
          ctx.arc(px, py, r, 0, Math.PI * 2);
        }
        ctx.fill();
      }
      ctx.globalAlpha = 1;

      // 3. Project constellation nodes at their live slow-orbit 3D positions.
      const projectedNodes = currentNodes
        .map((node) => {
          const livePos = node.orbit ? orbitPositionAt(node.orbit, simTime) : node.pos;
          const proj = projectPoint3D(livePos, cam, width, height);
          const isStar = node.kind === "north-star";
          const isActiveRole = node.activityStatus === "active";
          const radius = isStar
            ? clamp(8 * proj.scale, 6.5, 9.5)
            : isActiveRole
              ? clamp(5.5 * proj.scale, 4.5, 7)
              : clamp(4.5 * proj.scale, 3.8, 5.6);
          return { node, livePos, ...proj, radius };
        })
        .filter((item) => item.visible);
      const nodeById = new Map(projectedNodes.map((n) => [n.node.id, n]));

      // 3a. Faint tethers stitching each node into the ambient mesh.
      ctx.strokeStyle = pal.foreground;
      ctx.lineWidth = 0.6;
      ctx.globalAlpha = 0.08;
      ctx.beginPath();
      const tetherD2 = TETHER_DIST * TETHER_DIST;
      for (const item of projectedNodes) {
        let tethers = 0;
        for (let i = 0; i < count && tethers < MAX_TETHERS_PER_NODE; i++) {
          if (!particleVisible[i]) continue;
          const dx = pos[i * 3] - item.livePos.x;
          const dy = pos[i * 3 + 1] - item.livePos.y;
          const dz = pos[i * 3 + 2] - item.livePos.z;
          if (dx * dx + dy * dy + dz * dz >= tetherD2) continue;
          const px = particleScreen[i * 4];
          const py = particleScreen[i * 4 + 1];
          const len = Math.hypot(px - item.x, py - item.y);
          const trim = item.radius + (item.node.kind === "north-star" ? 9 : 3);
          if (len <= trim) continue;
          ctx.moveTo(item.x + ((px - item.x) / len) * trim, item.y + ((py - item.y) / len) * trim);
          ctx.lineTo(px, py);
          tethers++;
        }
      }
      ctx.stroke();
      ctx.globalAlpha = 1;

      // 4. Razor-straight support edges trimmed at each dot (never curved).
      interface EdgeLabelCandidate {
        text: string;
        x: number;
        y: number;
      }
      const edgeLabels: EdgeLabelCandidate[] = [];
      const drawableEdges = currentEdges.flatMap((edge) => {
        const from = nodeById.get(edge.fromId);
        const to = nodeById.get(edge.toId);
        if (!from || !to) return [];
        return [{ edge, from, to, depth: (from.depth + to.depth) / 2 }];
      });

      for (const { edge, from, to } of sortByDepthDesc(drawableEdges)) {
        const dx = to.x - from.x;
        const dy = to.y - from.y;
        const len = Math.hypot(dx, dy);
        const startTrim = from.radius + 6;
        const endTrim = to.radius + 6;
        if (len <= startTrim + endTrim + 2) continue;
        const ux = dx / len;
        const uy = dy / len;
        const sx = from.x + ux * startTrim;
        const sy = from.y + uy * startTrim;
        const ex = to.x - ux * endTrim;
        const ey = to.y - uy * endTrim;

        const isOutgoing = focusId !== null && edge.fromId === focusId;
        const isIncoming = focusId !== null && edge.toId === focusId;
        const isHighlighted = isOutgoing || isIncoming;
        const isDimmed = focusId !== null && !isHighlighted;
        const fromQuiet = from.node.kind === "identity" && from.node.activityStatus !== "active";

        ctx.save();
        ctx.strokeStyle = pal.foreground;
        ctx.fillStyle = pal.foreground;
        ctx.lineCap = "round";
        if (isHighlighted) {
          ctx.globalAlpha = 0.84;
          ctx.lineWidth = 1.25;
        } else {
          ctx.globalAlpha = fromQuiet ? 0.1 : 0.18;
          ctx.lineWidth = 0.85;
          if (fromQuiet) ctx.setLineDash([3, 4]);
          if (isDimmed) ctx.globalAlpha *= 0.45;
        }
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(ex, ey);
        ctx.stroke();
        ctx.setLineDash([]);

        if (isHighlighted) {
          const head = 5.5;
          const half = head * 0.55;
          ctx.beginPath();
          ctx.moveTo(ex, ey);
          ctx.lineTo(ex - ux * head - uy * half, ey - uy * head + ux * half);
          ctx.lineTo(ex - ux * head + uy * half, ey - uy * head - ux * half);
          ctx.closePath();
          ctx.fill();
          edgeLabels.push({
            text: `${isOutgoing ? "→ " : "← "}${edge.reason}`,
            x: (sx + ex) / 2,
            y: (sy + ey) / 2,
          });
        }
        ctx.restore();
      }

      // 5. Constellation dots (painter's order, far to near).
      const sortedNodes = sortByDepthDesc(projectedNodes);
      for (const item of sortedNodes) {
        const { node, x, y, radius } = item;
        const isFocus = node.id === selectedRef.current || node.id === hoveredRef.current;
        const isDimmed = focusId !== null && !spotlightNodes.has(node.id);
        ctx.save();
        ctx.globalAlpha = isDimmed ? 0.32 : 1;
        if (node.kind === "north-star") {
          ctx.fillStyle = pal.foreground;
          ctx.beginPath();
          ctx.arc(x, y, radius, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = pal.foreground;
          ctx.globalAlpha *= isFocus ? 0.7 : 0.32;
          ctx.lineWidth = 0.9;
          ctx.beginPath();
          ctx.arc(x, y, radius + 7, 0, Math.PI * 2);
          ctx.stroke();
        } else if (node.activityStatus === "active") {
          ctx.fillStyle = pal.foreground;
          ctx.beginPath();
          ctx.arc(x, y, radius, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.fillStyle = pal.background;
          ctx.strokeStyle = pal.foreground;
          ctx.lineWidth = 1.3;
          ctx.beginPath();
          ctx.arc(x, y, radius, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
        if (isFocus && node.kind !== "north-star") {
          ctx.strokeStyle = pal.foreground;
          ctx.globalAlpha = 0.7;
          ctx.lineWidth = 0.9;
          ctx.beginPath();
          ctx.arc(x, y, radius + 5, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.restore();
      }

      // 6. Clean outside editorial labels with collision avoidance (North Star, then focus, then near-to-far).
      const chromeRects: LabelRect[] = [
        { x: 0, y: 0, w: width, h: 40 },
        { x: 0, y: Math.max(0, height - 34), w: width, h: 34 },
      ];
      const dotRects: LabelRect[] = projectedNodes.map((n) => ({
        x: n.x - n.radius - 4,
        y: n.y - n.radius - 4,
        w: (n.radius + 4) * 2,
        h: (n.radius + 4) * 2,
      }));
      const placedRects: LabelRect[] = [];
      const labelRectById = new Map<string, LabelRect>();
      const rectsOverlap = (a: LabelRect, b: LabelRect) =>
        a.x < b.x + b.w + 4 && a.x + a.w + 4 > b.x && a.y < b.y + b.h + 3 && a.y + a.h + 3 > b.y;

      const labelOrder = [...projectedNodes].sort((a, b) => {
        const rank = (n: (typeof projectedNodes)[number]) =>
          n.node.kind === "north-star" ? 0 : n.node.id === focusId ? 1 : 2;
        return rank(a) - rank(b) || a.depth - b.depth;
      });

      for (const item of labelOrder) {
        const { node, x, y, radius } = item;
        const isFocus = node.id === focusId;
        const isDimmed = focusId !== null && !spotlightNodes.has(node.id);
        const blockers = [...placedRects, ...dotRects, ...chromeRects];
        ctx.save();
        ctx.globalAlpha = isDimmed ? 0.4 : 1;
        ctx.lineJoin = "round";
        ctx.textBaseline = "top";

        if (node.kind === "north-star") {
          const titleSize = compactScreen ? 13 : 15;
          ctx.font = `600 ${titleSize}px ${pal.fontSerif}`;
          const lines = wrapTextLines(ctx, node.objective, compactScreen ? 190 : 280, 2);
          const lh = titleSize * 1.22;
          const arFont = `500 ${compactScreen ? 11 : 12}px ${pal.fontSans}`;
          let w = lines.reduce((m, l) => Math.max(m, ctx.measureText(l).width), 0);
          let arW = 0;
          if (node.objectiveAr) {
            ctx.font = arFont;
            arW = ctx.measureText(node.objectiveAr).width;
            w = Math.max(w, arW);
          }
          const h = lines.length * lh + (node.objectiveAr ? 16 : 0);
          const gap = radius + 14;
          const rect = placeLabelRect(
            [
              { x: x - w / 2, y: y + gap, w, h },
              { x: x - w / 2, y: y - gap - h, w, h },
              { x: x + gap, y: y - h / 2, w, h },
              { x: x - gap - w, y: y - h / 2, w, h },
            ],
            blockers,
            width,
            height,
            8,
          );
          ctx.textAlign = "center";
          const cx = rect.x + rect.w / 2;
          ctx.font = `600 ${titleSize}px ${pal.fontSerif}`;
          lines.forEach((line, idx) => drawHaloText(ctx, line, cx, rect.y + idx * lh, pal.foreground, pal.background));
          if (node.objectiveAr) {
            ctx.font = arFont;
            drawHaloText(ctx, node.objectiveAr, cx, rect.y + lines.length * lh + 3, pal.mutedForeground, pal.background);
          }
          placedRects.push(rect);
          labelRectById.set(node.id, rect);
          ctx.restore();
          continue;
        }

        const isActiveRole = node.activityStatus === "active";
        const nameFont = `${isActiveRole ? 600 : 500} ${compactScreen ? 10.5 : 12}px ${pal.fontSans}`;
        ctx.font = nameFont;
        const name = wrapTextLines(ctx, node.label, compactScreen ? 104 : 156, 1)[0] ?? node.label;
        let w = ctx.measureText(name).width;
        const objFont = `400 ${compactScreen ? 10 : 11}px ${pal.fontSerif}`;
        let objective = "";
        if (isFocus && node.objective) {
          ctx.font = objFont;
          objective = wrapTextLines(ctx, node.objective, compactScreen ? 170 : 230, 1)[0] ?? "";
          w = Math.max(w, ctx.measureText(objective).width);
        }
        const h = (compactScreen ? 13 : 15) + (objective ? 14 : 0);
        const off = radius + 8;
        const candidates: LabelRect[] = [
          { x: x + off, y: y - 8, w, h },
          { x: x - off - w, y: y - 8, w, h },
          { x: x - w / 2, y: y + radius + 6, w, h },
          { x: x - w / 2, y: y - radius - 6 - h, w, h },
          { x: x + off, y: y - h - 4, w, h },
          { x: x - off - w, y: y + 4, w, h },
        ];
        const rect = placeLabelRect(candidates, blockers, width, height, 8);
        const clear = !blockers.some((r) => rectsOverlap(rect, r));
        if (clear || isFocus || !compactScreen) {
          ctx.textAlign = "left";
          ctx.font = nameFont;
          drawHaloText(
            ctx,
            name,
            rect.x,
            rect.y,
            isActiveRole || isFocus ? pal.foreground : pal.mutedForeground,
            pal.background,
          );
          if (objective) {
            ctx.font = objFont;
            drawHaloText(ctx, objective, rect.x, rect.y + (compactScreen ? 14 : 16), pal.mutedForeground, pal.background);
          }
          placedRects.push(rect);
          labelRectById.set(node.id, rect);
        }
        ctx.restore();
      }

      // 6b. Borderless midpoint reason labels on highlighted support edges.
      const maxEdgeLabels = compactScreen ? 3 : 6;
      let drawnEdgeLabels = 0;
      for (const lbl of edgeLabels) {
        if (drawnEdgeLabels >= maxEdgeLabels) break;
        ctx.save();
        ctx.font = `500 ${compactScreen ? 9.5 : 10.5}px ${pal.fontSans}`;
        const shown = wrapTextLines(ctx, lbl.text, compactScreen ? 130 : 180, 1)[0] ?? lbl.text;
        const w = ctx.measureText(shown).width;
        const h = 13;
        const base: LabelRect = { x: lbl.x - w / 2, y: lbl.y - h / 2, w, h };
        const blockers = [...placedRects, ...dotRects, ...chromeRects];
        const rect = placeLabelRect(
          [base, { ...base, y: base.y - 14 }, { ...base, y: base.y + 14 }, { ...base, y: base.y - 28 }, { ...base, y: base.y + 28 }],
          blockers,
          width,
          height,
          8,
        );
        if (!blockers.some((r) => rectsOverlap(rect, r))) {
          ctx.textAlign = "left";
          ctx.textBaseline = "top";
          ctx.lineJoin = "round";
          ctx.globalAlpha = 0.92;
          drawHaloText(ctx, shown, rect.x, rect.y, pal.foreground, pal.background);
          placedRects.push(rect);
          drawnEdgeLabels++;
        }
        ctx.restore();
      }

      // Generous hit targets: small dots stay effortless to click/tap.
      hitsRef.current = sortedNodes.map((n) => ({
        id: n.node.id,
        x: n.x,
        y: n.y,
        radius: Math.max(20, n.radius + 14),
        depth: n.depth,
        pillRect: labelRectById.get(n.node.id),
      }));

      frameCountRef.current += 1;
      canvas.dataset.frames = String(frameCountRef.current);
      canvas.dataset.yaw = baseCam.yaw.toFixed(3);
      canvas.dataset.pitch = baseCam.pitch.toFixed(3);
      canvas.dataset.zoom = baseCam.zoom.toFixed(2);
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

      // Gently slow/pause counter-orbiting motion while hovering canvas, selecting a body, dragging, or paused.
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

      // Gentle ambient drift (frozen when paused or reduced motion).
      if (!reduced && !pausedRef.current) {
        stepParticleField(particles, dt * 60);
      }

      // Smooth pointer parallax layered atop the orbit camera.
      const par = parallaxRef.current;
      const parTgt = parallaxTargetRef.current;
      if (reduced) {
        par.yaw = 0;
        par.pitch = 0;
      } else {
        const parBlend = 1 - Math.exp(-3.2 * dt);
        par.yaw += (parTgt.yaw - par.yaw) * parBlend;
        par.pitch += (parTgt.pitch - par.pitch) * parBlend;
      }
      const parallaxSettling =
        !reduced && (Math.abs(parTgt.yaw - par.yaw) > 0.0005 || Math.abs(parTgt.pitch - par.pitch) > 0.0005);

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
        !reduced &&
        (!pausedRef.current || cameraSettling || dragging || orbitSpeedScaleRef.current > 0 || parallaxSettling);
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
      const sphereHit = hitTestNode(hitsRef.current, x, y, 0);
      if (sphereHit) return sphereHit.id;
      const pillHit = [...hitsRef.current]
        .sort((a, b) => a.depth - b.depth)
        .find(
          (h) =>
            h.pillRect &&
            x >= h.pillRect.x &&
            x <= h.pillRect.x + h.pillRect.w &&
            y >= h.pillRect.y &&
            y <= h.pillRect.y + h.pillRect.h,
        );
      return pillHit?.id ?? null;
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
            const box = canvas.getBoundingClientRect();
            if (box.width > 0 && box.height > 0) {
              const nx = ((e.clientX - box.left) / box.width) * 2 - 1;
              const ny = -(((e.clientY - box.top) / box.height) * 2 - 1);
              parallaxTargetRef.current = { yaw: nx * 0.22, pitch: -ny * 0.14 };
              if (!raf) invalidate();
            }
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
        parallaxTargetRef.current = { yaw: 0, pitch: 0 };
        if (!dragging && hoveredRef.current !== null) setHoveredId(null);
        invalidate();
      },
      opt,
    );
    canvas.addEventListener(
      "wheel",
      (e) => {
        // Only intercept pinch/ctrl-zoom so normal page scrolling down to the ONE Thing Matrix stays effortless.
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

  // Floating camera control handlers.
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
      {/* Hidden CSS variable color-mix probe element (zero raw hex/rgb literals anywhere) */}
      <span ref={probeRef} aria-hidden="true" className="pointer-events-none fixed opacity-0" />

      {/* Interactive HiDPI 3D Perspective Canvas Stage */}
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

        {/* Top-left subtle orientation caption */}
        <div className="pointer-events-none absolute left-3 top-3 flex max-w-[calc(100%-10.5rem)] items-center gap-1.5 rounded-full border border-[var(--border)] bg-[color-mix(in_srgb,var(--surface)_88%,transparent)] px-2.5 py-1 backdrop-blur-[2px]">
          <Sparkles size={11} className="shrink-0 text-[var(--muted-foreground)]" aria-hidden="true" />
          <span className="mono truncate text-[10px] text-[var(--muted-foreground)]">
            <span className="hidden sm:inline">Click a dot to trace support flows</span>
            <span className="sm:hidden">Tap a dot</span>
          </span>
        </div>

        {/* Top-right compact floating 3D camera controls */}
        <div
          role="group"
          aria-label="3D graph controls"
          className="absolute right-3 top-3 flex items-center overflow-hidden rounded-lg border border-[var(--control-border)] bg-[color-mix(in_srgb,var(--surface)_92%,transparent)] backdrop-blur-[2px]"
        >
          <button
            type="button"
            onClick={() => adjustZoom(1.16)}
            aria-label="Zoom in"
            title="Zoom in"
            className="grid h-7 w-7 place-items-center border-r border-[var(--border)] text-[var(--foreground)] transition-colors hover:bg-[var(--muted)]"
          >
            <Plus size={13} aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => adjustZoom(1 / 1.16)}
            aria-label="Zoom out"
            title="Zoom out"
            className="grid h-7 w-7 place-items-center border-r border-[var(--border)] text-[var(--foreground)] transition-colors hover:bg-[var(--muted)]"
          >
            <Minus size={13} aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={resetCamera}
            aria-label="Reset 3D view"
            title="Reset 3D view"
            className="grid h-7 w-7 place-items-center border-r border-[var(--border)] text-[var(--foreground)] transition-colors hover:bg-[var(--muted)]"
          >
            <RotateCcw size={12} aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-pressed={!orbitPaused}
            aria-label={orbitPaused ? "Resume orbit" : "Pause orbit"}
            title={orbitPaused ? "Resume gentle 3D orbit" : "Pause 3D orbit"}
            onClick={() => setOrbitPaused((p) => !p)}
            className="mono inline-flex h-7 items-center gap-1 px-2 text-[10px] text-[var(--foreground)] transition-colors hover:bg-[var(--muted)]"
          >
            {orbitPaused ? <Play size={11} aria-hidden="true" /> : <Pause size={11} aria-hidden="true" />}
            <span className="hidden sm:inline">{orbitPaused ? "Orbit" : "Pause"}</span>
          </button>
        </div>

        {/* Bottom-left compact astronomical legend (Active vs Quiet orbit · Feeds North Star) */}
        <div
          data-testid="orrery-legend"
          aria-label="Constellation legend"
          className="mono pointer-events-none absolute bottom-2.5 left-3 flex max-w-[calc(100%-1.5rem)] items-center gap-1.5 whitespace-nowrap text-[9.5px] text-[var(--muted-foreground)]"
        >
          <span className="text-[var(--foreground)]">● Active</span>
          <span aria-hidden="true">·</span>
          <span>○ Quiet</span>
          <span aria-hidden="true">·</span>
          <span>— Support</span>
          <span className="hidden sm:inline" aria-hidden="true">·</span>
          <span className="hidden sm:inline">Drag to orbit</span>
        </div>
      </div>

      {/* Inline Selected-Node Support Flow Drawer */}
      {selectedNode && (
        <div
          data-testid="identity-support-drawer"
          role="region"
          aria-label={`Support flows for ${selectedNode.label}`}
          className="rounded-xl border border-[var(--border)] bg-[color-mix(in_srgb,var(--background)_70%,var(--surface))] p-3.5"
          style={{ borderLeftWidth: "3px", borderLeftColor: selectedNode.colorVar }}
        >
          <div className="flex flex-wrap items-start justify-between gap-2.5">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                {selectedNode.stepNumber && (
                  <span
                    className="mono rounded-full border px-2 py-0.5 text-[10px] font-semibold tabular-nums"
                    style={{
                      color: selectedNode.colorVar,
                      borderColor: `color-mix(in srgb, ${selectedNode.colorVar} 46%, var(--border))`,
                    }}
                  >
                    {selectedNode.stepNumber}
                  </span>
                )}
                <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: selectedNode.colorVar }} aria-hidden="true" />
                <span className="text-small font-semibold text-[var(--foreground)]">{selectedNode.label}</span>
                {selectedNode.streamLabel && (
                  <span className="mono rounded-full border border-[var(--border)] bg-[var(--surface)] px-2 py-0.5 text-[10px] text-[var(--muted-foreground)]">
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
                  {selectedNode.activityStatus === "active" ? (
                    <span
                      className="h-2 w-2 shrink-0 rounded-full"
                      style={{ background: selectedNode.colorVar }}
                      aria-hidden="true"
                    />
                  ) : (
                    <span
                      className="h-2 w-2 shrink-0 rounded-full border border-dashed"
                      style={{ borderColor: selectedNode.colorVar }}
                      aria-hidden="true"
                    />
                  )}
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
                          className="inline-flex items-center gap-1.5 font-semibold text-[var(--foreground)] hover:text-[var(--accent)] hover:underline"
                        >
                          <span className="h-2 w-2 rounded-full" style={{ background: src.colorVar }} aria-hidden="true" />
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
                        className="mono inline-flex items-center gap-1 text-[10px] text-[var(--accent)] hover:underline"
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
                          className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5"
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
                                <ArrowRight size={11} className="shrink-0 text-[var(--accent)]" aria-hidden="true" />
                                <button
                                  type="button"
                                  onClick={() => setSelectedId(target.id)}
                                  className="inline-flex items-center gap-1 font-semibold text-[var(--foreground)] hover:text-[var(--accent)] hover:underline"
                                >
                                  <span
                                    className="h-2 w-2 shrink-0 rounded-full"
                                    style={{ background: target.colorVar }}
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
                    className="mt-2 grid gap-2 rounded-lg border border-dashed border-[var(--control-border)] bg-[var(--surface)] p-2.5"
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
                          className="flex flex-wrap items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-xs"
                        >
                          <button
                            type="button"
                            onClick={() => setSelectedId(src.id)}
                            className="inline-flex items-center gap-1.5 font-semibold text-[var(--foreground)] hover:text-[var(--accent)] hover:underline"
                          >
                            <span
                              className="h-2 w-2 shrink-0 rounded-full"
                              style={{ background: src.colorVar }}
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
                  ? "border-[var(--foreground)] bg-[var(--background)]"
                  : "border-[var(--border)] bg-[color-mix(in_srgb,var(--background)_58%,var(--surface))] hover:border-[var(--rule)] hover:bg-[var(--background)]"
              }`}
              style={{ borderLeftWidth: "3px", borderLeftColor: accent }}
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
                            className="mono text-[10px] font-semibold tabular-nums"
                            style={{ color: accent }}
                          >
                            {String(idx + 1).padStart(2, "0")}
                          </span>
                          <span
                            className="h-2 w-2 shrink-0 rounded-full"
                            style={
                              telemetry && (telemetry.nowCount > 0 || telemetry.nextCount > 0 || telemetry.goalsDone > 0)
                                ? { background: accent }
                                : { border: `1.5px solid ${accent}` }
                            }
                            aria-hidden="true"
                          />
                          <span className="truncate text-small font-semibold text-[var(--foreground)] group-hover:text-[var(--accent)]">
                            {role.name}
                          </span>
                          {linked && (
                            <span
                              className="mono inline-flex shrink-0 items-center rounded-full border px-1.5 py-0.5 text-[9px]"
                              style={{
                                color: linked.color,
                                borderColor: `color-mix(in srgb, ${linked.color} 40%, var(--border))`,
                                background: `color-mix(in srgb, ${linked.color} 8%, var(--surface))`,
                              }}
                            >
                              {linked.label}
                            </span>
                          )}
                        </div>
                        <span
                          data-identity-objective
                          className={`mt-1 block break-words font-serif text-[0.98rem] font-medium leading-snug transition-colors group-hover:text-[var(--accent)] ${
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
