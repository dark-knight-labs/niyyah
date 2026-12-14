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
  buildIdentityGraph,
  clamp,
  computeArcControlPoint,
  edgeKey,
  hasCustomSupportPrefs,
  hitTestNode,
  loadSupportPrefs,
  orbitPointAtAngle,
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
} from "@/lib/identity-graph-3d";
import { IDENTITY_COLORS, roleAccentColor, streamTelemetry } from "@/lib/onething";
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

interface BodyColors {
  mid: string;
  /** Solid matte fill for North Star & Active ("doing") planetary bodies. */
  activeFill: string;
  activeInk: string;
  activeInnerRing: string;
  /** Dignified hollow/outline surface for Quiet ("not active yet") planetary bodies. */
  quietFill: string;
  quietFillActive: string;
  quietRim: string;
  quietOrbitTrack: string;
  rim: string;
  innerRing: string;
  saturnRing: string;
  pillBorder: string;
  stepInk: string;
  ink: string;
}

interface CanvasPalette {
  isDark: boolean;
  background: string;
  surface: string;
  muted: string;
  foreground: string;
  mutedForeground: string;
  border: string;
  rule: string;
  accent: string;
  accentFg: string;
  gridLine: string;
  gridTick: string;
  starDot: string;
  ringSoft: string;
  ringAccent: string;
  pillBg: string;
  edgePillBg: string;
  fontSans: string;
  fontSerif: string;
  fontMono: string;
  bodies: Map<string, BodyColors>;
}

/** Deterministic flat star-chart coordinate dots & fiducial crosses (zero glow, pure star-chart plate). */
const STAR_CHART_MARKS: readonly { u: number; v: number; kind: "dot" | "cross"; size: number }[] = (() => {
  const marks: { u: number; v: number; kind: "dot" | "cross"; size: number }[] = [];
  let seed = 18641;
  const next = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let i = 0; i < 42; i++) {
    const u = 0.04 + next() * 0.92;
    const v = 0.13 + next() * 0.82;
    // Keep central North Star zone clear of background clutter.
    if (Math.hypot(u - 0.5, v - 0.49) < 0.16) continue;
    const kind = i % 7 === 0 ? "cross" : "dot";
    const size = kind === "cross" ? 3 : next() > 0.65 ? 1.5 : 1;
    marks.push({ u, v, kind, size });
  }
  return marks;
})();

/** Deterministic 0..1 animation phase from string id so directional pulses glide organically. */
function hashPhase(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) {
    h = (h * 31 + id.charCodeAt(i)) >>> 0;
  }
  return (h % 997) / 997;
}

/** Measure perceptual luminance (0..1) of any resolved CSS color via a 1x1 canvas pixel readback (zero raw color literals). */
function colorLuminance(probeCtx: CanvasRenderingContext2D | null, cssColor: string): number {
  if (!probeCtx || !cssColor) return 0.5;
  try {
    probeCtx.clearRect(0, 0, 1, 1);
    probeCtx.fillStyle = cssColor;
    probeCtx.fillRect(0, 0, 1, 1);
    const data = probeCtx.getImageData(0, 0, 1, 1).data;
    return (0.299 * data[0] + 0.587 * data[1] + 0.114 * data[2]) / 255;
  } catch {
    return 0.5;
  }
}

/** Resolve any CSS color expression (including `var(...)` and `color-mix(...)`) using a hidden DOM probe element. */
function resolveCssColor(probe: HTMLElement, expr: string): string {
  probe.style.color = "";
  probe.style.color = expr;
  return getComputedStyle(probe).color;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
): void {
  const r = Math.min(radius, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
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

/** Draw a crisp geometric 4-point North Star emblem inside the central apex orb. */
function drawNorthStarEmblem(ctx: CanvasRenderingContext2D, cx: number, cy: number, size: number, fill: string): void {
  ctx.save();
  ctx.fillStyle = fill;
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const angle = (i * Math.PI) / 4 - Math.PI / 2;
    const r = i % 2 === 0 ? size : size * 0.34;
    const px = cx + Math.cos(angle) * r;
    const py = cy + Math.sin(angle) * r;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fill();
  ctx.restore();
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
  const lumCanvasRef = useRef<CanvasRenderingContext2D | null>(null);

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

    if (!lumCanvasRef.current) {
      const off = document.createElement("canvas");
      off.width = 1;
      off.height = 1;
      lumCanvasRef.current = off.getContext("2d", { willReadFrequently: true });
    }
    const lumCtx = lumCanvasRef.current;
    const style = getComputedStyle(container);
    const css = (expr: string) => resolveCssColor(probe, expr);

    const background = css("var(--background)");
    const surface = css("var(--surface)");
    const muted = css("var(--muted)");
    const foreground = css("var(--foreground)");
    const mutedForeground = css("var(--muted-foreground)");
    const border = css("var(--border)");
    const rule = css("var(--rule)");
    const accent = css("var(--accent)");
    const accentFg = css("var(--accent-fg)");
    const isDark = colorLuminance(lumCtx, surface) < 0.45;

    const buildBodyColors = (colorVar: string): BodyColors => {
      const mid = css(colorVar);
      const isNorthStar = colorVar === "var(--accent)";
      const activeFill = isNorthStar
        ? mid
        : css(`color-mix(in srgb, ${colorVar} ${isDark ? 82 : 88}%, var(--surface))`);
      const activeLum = colorLuminance(lumCtx, activeFill);
      const useDarkInkOnActive = activeLum > 0.5;
      const activeInk = isNorthStar
        ? accentFg
        : useDarkInkOnActive
          ? isDark
            ? background
            : foreground
          : isDark
            ? foreground
            : surface;
      const activeInkVar = isNorthStar
        ? "var(--accent-fg)"
        : useDarkInkOnActive
          ? isDark
            ? "var(--background)"
            : "var(--foreground)"
          : isDark
            ? "var(--foreground)"
            : "var(--surface)";
      const activeInnerRing = css(`color-mix(in srgb, ${activeInkVar} ${isDark ? 34 : 30}%, transparent)`);
      const quietFill = css(`color-mix(in srgb, ${colorVar} ${isDark ? 7 : 5}%, var(--background))`);
      const quietFillActive = css(`color-mix(in srgb, ${colorVar} ${isDark ? 16 : 11}%, var(--surface))`);
      const quietRim = css(`color-mix(in srgb, ${colorVar} ${isDark ? 68 : 62}%, var(--rule))`);
      const quietOrbitTrack = css(`color-mix(in srgb, ${colorVar} ${isDark ? 36 : 32}%, var(--rule))`);
      const rim = isNorthStar
        ? css("color-mix(in srgb, var(--accent) 80%, var(--foreground))")
        : mid;
      const innerRing = css(`color-mix(in srgb, ${colorVar} ${isDark ? 36 : 28}%, transparent)`);
      const saturnRing = css(`color-mix(in srgb, ${colorVar} ${isDark ? 70 : 62}%, var(--border))`);
      const pillBorder = css(`color-mix(in srgb, ${colorVar} ${isDark ? 56 : 48}%, var(--border))`);
      const stepInk = isDark
        ? mid
        : css(`color-mix(in srgb, ${colorVar} 82%, var(--foreground))`);
      const ink = isNorthStar ? accentFg : foreground;
      return {
        mid,
        activeFill,
        activeInk,
        activeInnerRing,
        quietFill,
        quietFillActive,
        quietRim,
        quietOrbitTrack,
        rim,
        innerRing,
        saturnRing,
        pillBorder,
        stepInk,
        ink,
      };
    };

    const bodies = new Map<string, BodyColors>();
    const colorVars = new Set<string>(["var(--accent)", ...IDENTITY_COLORS.map((k) => `var(--stream-${k})`)]);
    for (const node of nodesRef.current) colorVars.add(node.colorVar);
    for (const cv of colorVars) bodies.set(cv, buildBodyColors(cv));

    const palette: CanvasPalette = {
      isDark,
      background,
      surface,
      muted,
      foreground,
      mutedForeground,
      border,
      rule,
      accent,
      accentFg,
      gridLine: css(`color-mix(in srgb, var(--rule) ${isDark ? 44 : 48}%, transparent)`),
      gridTick: css(`color-mix(in srgb, var(--muted-foreground) ${isDark ? 48 : 44}%, transparent)`),
      starDot: css(`color-mix(in srgb, var(--muted-foreground) ${isDark ? 36 : 30}%, transparent)`),
      ringSoft: css(`color-mix(in srgb, var(--rule) ${isDark ? 52 : 58}%, transparent)`),
      ringAccent: css(`color-mix(in srgb, var(--accent) ${isDark ? 50 : 40}%, transparent)`),
      pillBg: css(`color-mix(in srgb, var(--surface) ${isDark ? 94 : 96}%, transparent)`),
      edgePillBg: css(`color-mix(in srgb, var(--surface) ${isDark ? 92 : 95}%, transparent)`),
      fontSans: style.getPropertyValue("--font-sans").trim() || "system-ui, sans-serif",
      fontSerif: style.getPropertyValue("--font-serif").trim() || "Georgia, serif",
      fontMono: style.getPropertyValue("--font-mono").trim() || "ui-monospace, monospace",
      bodies,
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

    const paint = (now: number) => {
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
      const radiusFactor = compactScreen ? 0.66 : 1;

      // Precompute connected node set for spotlight mode.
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

      // 1. Clean flat star-chart plate backdrop (zero gradients, zero radial washes).
      ctx.fillStyle = pal.background;
      ctx.fillRect(0, 0, width, height);

      // Subtle flat celestial star & fiducial coordinate marks.
      ctx.save();
      ctx.fillStyle = pal.starDot;
      ctx.strokeStyle = pal.starDot;
      ctx.lineWidth = 0.75;
      for (const mark of STAR_CHART_MARKS) {
        const mx = mark.u * width;
        const my = mark.v * height;
        if (mark.kind === "dot") {
          ctx.fillRect(mx - mark.size / 2, my - mark.size / 2, mark.size, mark.size);
        } else {
          ctx.beginPath();
          ctx.moveTo(mx - mark.size, my);
          ctx.lineTo(mx + mark.size, my);
          ctx.moveTo(mx, my - mark.size);
          ctx.lineTo(mx, my + mark.size);
          ctx.stroke();
        }
      }
      ctx.restore();

      // 2. Crisp 3D Polar / Ecliptic Reference Grid on the y = 0 ecliptic plane + cardinal ticks (0°/90°/180°/270°).
      const eclipticRadii = [0.92, 1.5, 2.08];
      for (let rIdx = 0; rIdx < eclipticRadii.length; rIdx++) {
        const r = eclipticRadii[rIdx];
        ctx.save();
        ctx.strokeStyle = pal.gridLine;
        ctx.lineWidth = 0.75;
        if (rIdx === eclipticRadii.length - 1) ctx.setLineDash([3, 5]);
        ctx.beginPath();
        let started = false;
        for (let i = 0; i <= 96; i++) {
          const a = (i / 96) * Math.PI * 2;
          const pt = projectPoint3D({ x: Math.cos(a) * r, y: 0, z: Math.sin(a) * r }, cam, width, height);
          if (!pt.visible) {
            started = false;
            continue;
          }
          if (started) ctx.lineTo(pt.x, pt.y);
          else ctx.moveTo(pt.x, pt.y);
          started = true;
        }
        ctx.stroke();
        ctx.restore();
      }

      // Subtle ecliptic cardinal crosshair axes & 0°/90°/180°/270° ticks.
      const outerRefR = 2.08;
      const cardinalAxes: readonly { angle: number; label: string }[] = [
        { angle: 0, label: "0°" },
        { angle: Math.PI / 2, label: "90°" },
        { angle: Math.PI, label: "180°" },
        { angle: (Math.PI * 3) / 2, label: "270°" },
      ];
      ctx.save();
      ctx.strokeStyle = pal.gridLine;
      ctx.lineWidth = 0.75;
      for (const pair of [
        [0, Math.PI],
        [Math.PI / 2, (Math.PI * 3) / 2],
      ] as const) {
        const pA = projectPoint3D({ x: Math.cos(pair[0]) * outerRefR, y: 0, z: Math.sin(pair[0]) * outerRefR }, cam, width, height);
        const pB = projectPoint3D({ x: Math.cos(pair[1]) * outerRefR, y: 0, z: Math.sin(pair[1]) * outerRefR }, cam, width, height);
        if (pA.visible && pB.visible) {
          ctx.beginPath();
          ctx.moveTo(pA.x, pA.y);
          ctx.lineTo(pB.x, pB.y);
          ctx.stroke();
        }
      }
      ctx.strokeStyle = pal.gridTick;
      ctx.fillStyle = pal.gridTick;
      ctx.font = `500 8.5px ${pal.fontMono}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      for (const axis of cardinalAxes) {
        const innerTick = projectPoint3D({ x: Math.cos(axis.angle) * (outerRefR - 0.08), y: 0, z: Math.sin(axis.angle) * (outerRefR - 0.08) }, cam, width, height);
        const outerTick = projectPoint3D({ x: Math.cos(axis.angle) * (outerRefR + 0.08), y: 0, z: Math.sin(axis.angle) * (outerRefR + 0.08) }, cam, width, height);
        if (innerTick.visible && outerTick.visible) {
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(innerTick.x, innerTick.y);
          ctx.lineTo(outerTick.x, outerTick.y);
          ctx.stroke();
        }
        if (!compactScreen) {
          const lblPt = projectPoint3D({ x: Math.cos(axis.angle) * (outerRefR + 0.2), y: 0, z: Math.sin(axis.angle) * (outerRefR + 0.2) }, cam, width, height);
          if (lblPt.visible && lblPt.x > 16 && lblPt.x < width - 16 && lblPt.y > 42 && lblPt.y < height - 14) {
            ctx.fillText(axis.label, lblPt.x, lblPt.y);
          }
        }
      }
      ctx.restore();

      // 2b. Draw each Identity's distinct 3D inclined elliptical orbital track:
      // Active ("what I do") -> crisp SOLID track; Quiet ("what I don't") -> delicate DASHED track.
      for (const node of currentNodes) {
        if (!node.orbit) continue;
        const bodyColors = pal.bodies.get(node.colorVar) ?? pal.bodies.get("var(--accent)")!;
        const isDoing = node.activityStatus === "active";
        const isActiveTrack = node.id === selectedRef.current || node.id === hoveredRef.current;
        const isDimmedTrack = focusId !== null && !spotlightNodes.has(node.id);
        const track3D = sampleOrbitTrack3D(node.orbit, 96);

        ctx.save();
        ctx.strokeStyle = isActiveTrack || isDoing ? bodyColors.mid : bodyColors.quietOrbitTrack;
        ctx.lineWidth = isActiveTrack ? (isDoing ? 1.8 : 1.4) : isDoing ? 1.35 : 0.95;
        ctx.globalAlpha = isDimmedTrack
          ? 0.16
          : isActiveTrack
            ? 0.94
            : isDoing
              ? pal.isDark ? 0.84 : 0.8
              : pal.isDark ? 0.56 : 0.62;
        if (!isDoing) {
          ctx.setLineDash([5, 5]);
        }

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
        ctx.setLineDash([]);

        // Orbital apsis node ticks (periapsis 0 and apoapsis π): solid dot on Active orbits, open ring on Quiet orbits.
        for (const nodeAngle of [0, Math.PI]) {
          const np = projectPoint3D(orbitPointAtAngle(node.orbit, nodeAngle), cam, width, height);
          if (!np.visible) continue;
          ctx.beginPath();
          ctx.arc(np.x, np.y, isActiveTrack ? 2.5 : isDoing ? 2.1 : 1.9, 0, Math.PI * 2);
          if (isDoing) {
            ctx.fillStyle = bodyColors.mid;
            ctx.fill();
          } else {
            ctx.fillStyle = pal.background;
            ctx.fill();
            ctx.strokeStyle = isActiveTrack ? bodyColors.mid : bodyColors.quietRim;
            ctx.lineWidth = 1;
            ctx.stroke();
          }
        }

        // Crisp directional chevron slightly ahead of the body along its track showing counter-orbiting motion (+1/-1).
        const currentAnomaly = node.orbit.initialPhase + node.orbit.direction * node.orbit.angularSpeed * simTime;
        const leadA = currentAnomaly + node.orbit.direction * 0.34;
        const tailA = leadA - node.orbit.direction * 0.09;
        const leadP = projectPoint3D(orbitPointAtAngle(node.orbit, leadA), cam, width, height);
        const tailP = projectPoint3D(orbitPointAtAngle(node.orbit, tailA), cam, width, height);
        if (leadP.visible && tailP.visible) {
          const dirAngle = Math.atan2(leadP.y - tailP.y, leadP.x - tailP.x);
          const chevLen = isActiveTrack ? 6.5 : isDoing ? 5.8 : 4.8;
          ctx.strokeStyle = isActiveTrack || isDoing ? bodyColors.mid : bodyColors.quietRim;
          ctx.lineWidth = isActiveTrack ? 1.55 : isDoing ? 1.3 : 1;
          ctx.beginPath();
          ctx.moveTo(
            leadP.x - Math.cos(dirAngle - 0.55) * chevLen,
            leadP.y - Math.sin(dirAngle - 0.55) * chevLen,
          );
          ctx.lineTo(leadP.x, leadP.y);
          ctx.lineTo(
            leadP.x - Math.cos(dirAngle + 0.55) * chevLen,
            leadP.y - Math.sin(dirAngle + 0.55) * chevLen,
          );
          ctx.stroke();
        }
        ctx.restore();
      }

      // Project all bodies at their live counter-orbiting 3D positions.
      const projectedNodes = currentNodes
        .map((node) => {
          const livePos = node.orbit ? orbitPositionAt(node.orbit, simTime) : node.pos;
          const proj = projectPoint3D(livePos, cam, width, height);
          const radius = clamp(
            node.baseRadius * radiusFactor * clamp(proj.scale, 0.78, 1.24),
            node.kind === "north-star" ? 34 : 24,
            node.kind === "north-star" ? 58 : 48,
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

      // 3. Draw Dynamic 3D Curved Support Arcs + Flat Arrowheads + Clean Solid Traveling Pips (zero gradients, zero glow).
      interface EdgeLabelCandidate {
        edge: SupportEdge;
        x: number;
        y: number;
        depth: number;
        color: string;
        prefix: string;
        highlighted: boolean;
      }
      const edgeLabels: EdgeLabelCandidate[] = [];

      const drawableEdges = currentEdges
        .flatMap((edge) => {
          const from = nodeById.get(edge.fromId);
          const to = nodeById.get(edge.toId);
          if (!from || !to) return [];
          const isBi = bidirectionalPairs.has(edgeKey(edge.fromId, edge.toId));
          const bowSign = isBi ? (edge.fromId < edge.toId ? 1 : -1) : 1;
          const control = computeArcControlPoint(from.livePos, to.livePos, edge.kind, bowSign);
          const points3D = sampleBezier3D(from.livePos, control, to.livePos, 26);
          const points2D = points3D
            .map((p) => projectPoint3D(p, cam, width, height))
            .filter((p) => p.visible);
          if (points2D.length < 4) return [];
          const midPt = points2D[Math.floor(points2D.length / 2)];
          return [{ edge, from, to, points2D, midPt, depth: midPt.depth }];
        });

      const sortedEdges = sortByDepthDesc(drawableEdges);
      const shouldPulse = !reduceQuery.matches && !pausedRef.current;

      for (const item of sortedEdges) {
        const { edge, from, to, points2D, midPt } = item;
        const isOutgoing = focusId !== null && edge.fromId === focusId;
        const isIncoming = focusId !== null && edge.toId === focusId;
        const isHighlighted = isOutgoing || isIncoming;
        const isDimmed = focusId !== null && !isHighlighted;

        const fromColors = pal.bodies.get(from.node.colorVar) ?? pal.bodies.get("var(--accent)")!;
        const toColors = pal.bodies.get(to.node.colorVar) ?? pal.bodies.get("var(--accent)")!;
        const fromDoing = from.node.activityStatus === "active";

        // Trim curve cleanly to the outer edge of source and target celestial bodies.
        const startTrim = from.radius + (from.node.kind === "north-star" ? 15 : 6);
        const endTrim = to.radius + (to.node.kind === "north-star" ? 18 : 10);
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

        const lastPt = trimmed[trimmed.length - 1];
        const prevPt = trimmed[trimmed.length - 2];

        ctx.save();
        ctx.strokeStyle = fromDoing || isHighlighted ? fromColors.mid : fromColors.quietRim;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";

        if (isHighlighted) {
          ctx.globalAlpha = 0.94;
          ctx.lineWidth = edge.kind === "north-star" ? (fromDoing ? 2.6 : 2.0) : 2.4;
          if (!fromDoing && edge.kind === "north-star") ctx.setLineDash([5, 4]);
        } else if (isDimmed) {
          ctx.globalAlpha = 0.12;
          ctx.lineWidth = 1;
        } else if (edge.kind === "north-star") {
          // Clear visual distinction: Active ("what I do") pulls into the North Star with a crisp SOLID vector;
          // Quiet ("what I don't") keeps a calm, dignified DASHED inward vector.
          if (fromDoing) {
            ctx.globalAlpha = pal.isDark ? 0.88 : 0.84;
            ctx.lineWidth = 2.15;
          } else {
            ctx.globalAlpha = pal.isDark ? 0.42 : 0.38;
            ctx.lineWidth = 1.15;
            ctx.setLineDash([4, 5]);
          }
        } else {
          // Peer support arcs
          ctx.globalAlpha = fromDoing ? (pal.isDark ? 0.68 : 0.62) : (pal.isDark ? 0.36 : 0.34);
          ctx.lineWidth = fromDoing ? 1.65 : 1.15;
          if (!fromDoing) ctx.setLineDash([4, 4]);
        }

        ctx.beginPath();
        ctx.moveTo(trimmed[0].x, trimmed[0].y);
        for (let i = 1; i < trimmed.length; i++) {
          ctx.lineTo(trimmed[i].x, trimmed[i].y);
        }
        ctx.stroke();
        ctx.setLineDash([]);

        // Clean flat directional arrowhead pointing smoothly into the target body.
        const angle = Math.atan2(lastPt.y - prevPt.y, lastPt.x - prevPt.x);
        const headLen = isHighlighted
          ? 10
          : edge.kind === "north-star"
            ? fromDoing ? 9 : 6.5
            : fromDoing ? 8 : 6.5;
        const headHalf = headLen * 0.54;
        ctx.fillStyle = isHighlighted || fromDoing ? fromColors.mid : edge.kind === "north-star" ? fromColors.quietRim : toColors.quietRim;
        ctx.globalAlpha = isDimmed
          ? 0.14
          : isHighlighted
            ? 0.96
            : fromDoing
              ? 0.9
              : 0.48;
        ctx.beginPath();
        ctx.moveTo(lastPt.x + Math.cos(angle) * 2, lastPt.y + Math.sin(angle) * 2);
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

        // Crisp flat solid traveling pips along active / highlighted support arcs (zero glow, zero halo!).
        if (shouldPulse && !isDimmed && (fromDoing || isHighlighted)) {
          const duration = edge.kind === "peer" ? 3200 : 3600;
          const phase = hashPhase(edge.id);
          const pipCount = isHighlighted ? 2 : 1;
          for (let p = 0; p < pipCount; p++) {
            const t = (now / duration + phase + p * 0.5) % 1;
            const fIdx = t * (trimmed.length - 1);
            const lo = Math.floor(fIdx);
            const hi = Math.min(trimmed.length - 1, lo + 1);
            const frac = fIdx - lo;
            const px = trimmed[lo].x + (trimmed[hi].x - trimmed[lo].x) * frac;
            const py = trimmed[lo].y + (trimmed[hi].y - trimmed[lo].y) * frac;
            const envelope = Math.sin(Math.PI * t);
            if (envelope < 0.08) continue;
            const rPip = isHighlighted ? 3.2 : edge.kind === "north-star" ? 2.8 : 2.4;

            ctx.globalAlpha = Math.min(1, envelope * 1.4) * (isHighlighted ? 0.98 : 0.88);
            ctx.fillStyle = fromColors.mid;
            ctx.strokeStyle = pal.background;
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.arc(px, py, rPip, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
          }
        }
        ctx.restore();

        if (isHighlighted || (!focusId && ((edge.kind === "north-star" && fromDoing) || (edge.kind === "peer" && fromDoing)))) {
          edgeLabels.push({
            edge,
            x: midPt.x,
            y: midPt.y,
            depth: midPt.depth,
            color: fromColors.mid,
            prefix: isOutgoing ? "→ " : isIncoming ? "← " : "→ ",
            highlighted: isHighlighted,
          });
        }
      }

      // 4. Painter's-algorithm Flat Matte Planetary Bodies + Central North Star + Super Objective Pills.
      const sortedNodes = sortByDepthDesc(projectedNodes);
      const placedRects: LabelRect[] = [];
      const nextHits: (HitTarget & { pillRect?: LabelRect })[] = [];

      // Reserve celestial body bounding boxes + top controls bar + bottom legend strip so NO pill overlaps them.
      const bodyRects: LabelRect[] = [
        ...sortedNodes.map((n) => ({
          x: n.x - n.radius - (n.node.kind === "north-star" ? 12 : 5),
          y: n.y - n.radius - (n.node.kind === "north-star" ? 12 : 5),
          w: (n.radius + (n.node.kind === "north-star" ? 12 : 5)) * 2,
          h: (n.radius + (n.node.kind === "north-star" ? 12 : 5)) * 2,
        })),
        { x: 0, y: 0, w: width, h: 40 },
        { x: 0, y: Math.max(0, height - 34), w: width, h: 34 },
      ];
      const rectsOverlap = (a: LabelRect, b: LabelRect) =>
        a.x < b.x + b.w + 4 &&
        a.x + a.w + 4 > b.x &&
        a.y < b.y + b.h + 4 &&
        a.y + a.h + 4 > b.y;
      interface DeferredPill {
        node: GraphNode3D;
        colors: BodyColors;
        isActive: boolean;
        alpha: number;
        rect: LabelRect;
        objFont: string;
        objLines: string[];
        lineHeight: number;
        metaText: string;
      }
      const deferredPills: DeferredPill[] = [];

      for (const item of sortedNodes) {
        const { node, x, y, radius, depth } = item;
        const colors = pal.bodies.get(node.colorVar) ?? pal.bodies.get("var(--accent)")!;
        const isDoing = node.kind === "north-star" || node.activityStatus === "active";
        const isActive = node.id === selectedRef.current || node.id === hoveredRef.current;
        const isDimmed = focusId !== null && !spotlightNodes.has(node.id);
        const alpha = isDimmed ? 0.28 : 1;
        const hasPlanetaryRing = node.kind === "identity" && (Boolean(node.streamLabel) || isActive);
        const planetRingTilt = (node.orbit?.inclination ?? -0.24) * 0.9;

        ctx.save();
        ctx.globalAlpha = alpha;

        // Back half of tilted Saturn-like planetary hairline ring (drawn behind the disk).
        if (hasPlanetaryRing) {
          ctx.save();
          ctx.translate(x, y);
          ctx.rotate(planetRingTilt);
          ctx.strokeStyle = isActive || isDoing ? colors.mid : colors.saturnRing;
          ctx.lineWidth = isActive ? 1.4 : isDoing ? 1.2 : 0.95;
          if (!isDoing && !isActive) ctx.setLineDash([4, 3]);
          ctx.beginPath();
          ctx.ellipse(0, 0, radius * 1.48, radius * 0.34, 0, Math.PI, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }

        // Central North Star: refined double concentric astrolabe rings + 4-point compass ticks.
        if (node.kind === "north-star") {
          ctx.save();
          ctx.strokeStyle = colors.rim;
          ctx.lineWidth = 1.1;
          ctx.beginPath();
          ctx.arc(x, y, radius + 6, 0, Math.PI * 2);
          ctx.stroke();

          ctx.strokeStyle = pal.ringAccent;
          ctx.lineWidth = 0.9;
          ctx.beginPath();
          ctx.arc(x, y, radius + 12.5, 0, Math.PI * 2);
          ctx.stroke();

          // Delicate 4-point astrolabe/compass ticks at 0°/90°/180°/270° + subtle 45° minor ticks.
          ctx.strokeStyle = colors.rim;
          for (let i = 0; i < 8; i++) {
            const a = (i * Math.PI) / 4;
            const isMajor = i % 2 === 0;
            const r0 = radius + (isMajor ? 8 : 10);
            const r1 = radius + (isMajor ? 18.5 : 15);
            ctx.lineWidth = isMajor ? 1.25 : 0.85;
            ctx.beginPath();
            ctx.moveTo(x + Math.cos(a) * r0, y + Math.sin(a) * r0);
            ctx.lineTo(x + Math.cos(a) * r1, y + Math.sin(a) * r1);
            ctx.stroke();
          }
          ctx.restore();
        }

        // Crisp circular quarter-goal progress arc around stream-linked identity bodies.
        if (node.kind === "identity" && node.telemetry && node.telemetry.goalsTotal > 0) {
          const progR = radius + 5.5;
          ctx.save();
          ctx.lineWidth = 1.6;
          ctx.strokeStyle = pal.ringSoft;
          ctx.beginPath();
          ctx.arc(x, y, progR, 0, Math.PI * 2);
          ctx.stroke();

          const sweep = (clamp(node.telemetry.goalsPct, 0, 100) / 100) * Math.PI * 2;
          if (sweep > 0.02) {
            ctx.lineWidth = 2.6;
            ctx.lineCap = "round";
            ctx.strokeStyle = colors.mid;
            ctx.beginPath();
            ctx.arc(x, y, progR, -Math.PI / 2, -Math.PI / 2 + sweep);
            ctx.stroke();
          }
          ctx.restore();
        }

        // Active selection / hover crisp outer astrolabe reticle ring.
        if (isActive) {
          const selR =
            node.kind === "north-star"
              ? radius + 17.5
              : radius + (node.telemetry?.goalsTotal ? 10.5 : 6.5);
          ctx.save();
          ctx.strokeStyle = pal.foreground;
          ctx.lineWidth = 1.75;
          ctx.beginPath();
          ctx.arc(x, y, selR, 0, Math.PI * 2);
          ctx.stroke();
          for (let i = 0; i < 4; i++) {
            const a = (i * Math.PI) / 2;
            ctx.beginPath();
            ctx.moveTo(x + Math.cos(a) * (selR - 2.5), y + Math.sin(a) * (selR - 2.5));
            ctx.lineTo(x + Math.cos(a) * (selR + 3.5), y + Math.sin(a) * (selR + 3.5));
            ctx.stroke();
          }
          ctx.restore();
        }

        // Crisp FLAT celestial disk (zero gradients, zero glossy speculars, zero shadows!):
        // - North Star & Active ("what I do") -> full-saturation matte solid disk
        // - Quiet ("what I don't") -> dignified hollow/outline matte disk
        ctx.fillStyle = isDoing
          ? colors.activeFill
          : isActive
            ? colors.quietFillActive
            : colors.quietFill;
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, Math.PI * 2);
        ctx.fill();

        // Crisp outer hairline rim (solid bold rim for Active, calm lighter rim for Quiet).
        ctx.strokeStyle = isDoing ? colors.rim : isActive ? colors.mid : colors.quietRim;
        ctx.lineWidth = isActive ? 2 : isDoing ? 1.65 : 1.35;
        ctx.stroke();

        // Delicate inner concentric astronomical plate hairline (solid for Active/Star, subtle dashed for Quiet).
        ctx.save();
        ctx.strokeStyle = isDoing ? colors.activeInnerRing : colors.innerRing;
        ctx.lineWidth = 0.75;
        if (!isDoing) ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.arc(x, y, Math.max(8, radius - 4), 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();

        // Front half of tilted Saturn-like planetary hairline ring (drawn OVER the disk for crisp 3D depth).
        if (hasPlanetaryRing) {
          ctx.save();
          ctx.translate(x, y);
          ctx.rotate(planetRingTilt);
          ctx.strokeStyle = isActive || isDoing ? colors.mid : colors.saturnRing;
          ctx.lineWidth = isActive ? 1.5 : isDoing ? 1.3 : 1;
          if (!isDoing && !isActive) ctx.setLineDash([4, 3]);
          ctx.beginPath();
          ctx.ellipse(0, 0, radius * 1.48, radius * 0.34, 0, 0, Math.PI);
          ctx.stroke();
          ctx.restore();
        }

        // High-contrast crisp typography centered inside each celestial body.
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        let northStarTruncated = false;

        if (node.kind === "north-star") {
          const hasAr = Boolean(node.objectiveAr);
          drawNorthStarEmblem(
            ctx,
            x,
            y - radius * (hasAr ? 0.62 : 0.56),
            clamp(radius * 0.14, 5, 7.5),
            colors.activeInk,
          );

          ctx.save();
          ctx.fillStyle = colors.activeInk;
          ctx.globalAlpha = alpha * 0.78;
          ctx.font = `600 ${compactScreen ? 6.8 : 7.8}px ${pal.fontMono}`;
          ctx.fillText("NORTH STAR", x, y - radius * (hasAr ? 0.34 : 0.28));
          ctx.restore();

          const titleFontSize = compactScreen ? 9 : radius >= 50 ? 11.8 : 10.5;
          ctx.fillStyle = colors.activeInk;
          ctx.font = `600 ${titleFontSize}px ${pal.fontSerif}`;
          const titleLines = wrapTextLines(ctx, node.objective, radius * 1.66, 2);
          northStarTruncated = titleLines.some((line) => line.endsWith("…"));
          const titleLh = titleFontSize * 1.18;
          const titleCenterY = hasAr ? y + radius * 0.06 : y + radius * 0.14;
          const titleStartY = titleCenterY - ((titleLines.length - 1) * titleLh) / 2;
          titleLines.forEach((line, idx) => {
            ctx.fillText(line, x, titleStartY + idx * titleLh);
          });

          if (hasAr && node.objectiveAr) {
            ctx.save();
            ctx.fillStyle = colors.activeInk;
            ctx.globalAlpha = alpha * 0.88;
            ctx.font = `500 ${compactScreen ? 8.5 : 10.5}px ${pal.fontSans}`;
            ctx.fillText(node.objectiveAr, x, y + radius * 0.56);
            ctx.restore();
          }
        } else {
          // Step number near top + high-contrast Identity name centered inside the disk.
          const stepY = y - radius * 0.42;
          ctx.save();
          ctx.fillStyle = isDoing ? colors.activeInk : colors.stepInk;
          if (isDoing) ctx.globalAlpha = alpha * 0.84;
          ctx.font = `600 ${compactScreen ? 8 : 9.5}px ${pal.fontMono}`;
          ctx.fillText(node.stepNumber ?? "", x, stepY);
          ctx.restore();

          const nameFontSize = compactScreen ? 9.5 : radius >= 38 ? 12.5 : 11;
          ctx.fillStyle = isDoing ? colors.activeInk : colors.ink;
          ctx.font = `600 ${nameFontSize}px ${pal.fontSans}`;
          const nameLines = wrapTextLines(ctx, node.label, radius * 1.66, 2);
          const lh = nameFontSize * 1.18;
          const startY = y + 4.5 - ((nameLines.length - 1) * lh) / 2;
          nameLines.forEach((line, idx) => {
            ctx.fillText(line, x, startY + idx * lh);
          });

          // Crisp bordered live goal fraction badge perched cleanly at the upper-right shoulder when linked.
          if (node.telemetry && node.telemetry.goalsTotal > 0) {
            const fracText = `${node.telemetry.goalsDone}/${node.telemetry.goalsTotal}`;
            ctx.font = `600 9px ${pal.fontMono}`;
            const fw = ctx.measureText(fracText).width + 10;
            const fh = 16;
            const fx = x + radius * 0.76 - fw / 2;
            const fy = y - radius * 0.84 - fh / 2;
            ctx.save();
            ctx.fillStyle = pal.surface;
            ctx.strokeStyle = isDoing ? colors.mid : colors.quietRim;
            ctx.lineWidth = 1.25;
            drawRoundedRect(ctx, fx, fy, fw, fh, 8);
            ctx.fill();
            ctx.stroke();
            ctx.fillStyle = pal.foreground;
            ctx.fillText(fracText, fx + fw / 2, fy + fh / 2 + 0.5);
            ctx.restore();
          }
        }

        // Compute Super Objective pill placement (North Star already displays its full focal title inside the star;
        // only attach a floating North Star pill if the title was truncated inside the disk).
        const showPill = node.kind !== "north-star" || northStarTruncated;
        let hitPillRect: LabelRect | undefined;
        if (showPill) {
          const maxPillW = node.kind === "north-star"
            ? compactScreen ? 184 : 268
            : compactScreen ? 114 : 182;
          const objFont = node.kind === "north-star"
            ? `600 ${compactScreen ? 11 : 13}px ${pal.fontSerif}`
            : `500 ${compactScreen ? 10 : 12}px ${pal.fontSerif}`;
          ctx.font = objFont;
          const objLines = wrapTextLines(ctx, node.objective, maxPillW - 18, compactScreen ? 1 : 2);
          const textW = objLines.reduce((m, l) => Math.max(m, ctx.measureText(l).width), 0);

          const metaText = !compactScreen && node.kind === "identity"
            ? node.activityStatus === "active"
              ? node.activitySummary?.toUpperCase() ?? ""
              : node.streamLabel
                ? `${node.streamLabel.toUpperCase()} · QUIET`
                : "QUIET ORBIT"
            : "";
          let metaW = 0;
          if (metaText) {
            ctx.font = `600 8px ${pal.fontMono}`;
            metaW = ctx.measureText(metaText).width;
          }

          const pillW = Math.min(maxPillW, Math.max(textW, metaW) + 20);
          const lineHeight = node.kind === "north-star" ? (compactScreen ? 14 : 16) : compactScreen ? 13 : 14.5;
          const pillH = (compactScreen ? 9 : 11) + objLines.length * lineHeight + (metaText ? 12 : 0);

          const gap = node.kind === "north-star" ? (compactScreen ? 14 : 18) : compactScreen ? 7 : 10;
          const candidates: LabelRect[] = [
            { x: x - pillW / 2, y: y + radius + gap, w: pillW, h: pillH },
            { x: x - pillW / 2, y: y - radius - gap - pillH, w: pillW, h: pillH },
            { x: x + radius + 12, y: y - pillH / 2, w: pillW, h: pillH },
            { x: x - radius - 12 - pillW, y: y - pillH / 2, w: pillW, h: pillH },
          ];
          const rect = placeLabelRect(candidates, [...placedRects, ...bodyRects], width, height, 8);
          const pillClear = ![...placedRects, ...bodyRects].some((r) => rectsOverlap(rect, r));
          if (!compactScreen || pillClear || node.kind === "north-star" || isActive) {
            placedRects.push(rect);
            deferredPills.push({ node, colors, isActive, alpha, rect, objFont, objLines, lineHeight, metaText });
            hitPillRect = rect;
          }
        }

        ctx.restore();

        nextHits.push({ id: node.id, x, y, radius, depth, pillRect: hitPillRect });
      }

      // 4b. Draw crisp bordered Super Objective pills cleanly above all celestial bodies.
      for (const pill of deferredPills) {
        ctx.save();
        ctx.globalAlpha = pill.alpha;
        ctx.fillStyle = pal.pillBg;
        ctx.strokeStyle = pill.isActive ? pill.colors.mid : pill.colors.pillBorder;
        ctx.lineWidth = pill.isActive ? 1.75 : 1.15;
        drawRoundedRect(ctx, pill.rect.x, pill.rect.y, pill.rect.w, pill.rect.h, 7);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = pill.colors.mid;
        drawRoundedRect(ctx, pill.rect.x + 1, pill.rect.y + 4, 2.5, pill.rect.h - 8, 1.5);
        ctx.fill();

        ctx.fillStyle = pal.foreground;
        ctx.textAlign = "left";
        ctx.textBaseline = "top";
        ctx.font = pill.objFont;
        pill.objLines.forEach((line, idx) => {
          ctx.fillText(line, pill.rect.x + 10, pill.rect.y + (compactScreen ? 4.5 : 6) + idx * pill.lineHeight);
        });
        if (pill.metaText) {
          ctx.fillStyle = pill.node.activityStatus === "active" ? pill.colors.stepInk : pal.mutedForeground;
          ctx.font = `600 8px ${pal.fontMono}`;
          ctx.fillText(pill.metaText, pill.rect.x + 10, pill.rect.y + 7 + pill.objLines.length * pill.lineHeight);
        }
        ctx.restore();
      }

      hitsRef.current = nextHits;

      // 5. Directed Support Reason Labels along active or primary peer-to-peer arcs (zero overlap!).
      const sortedLabels = [...edgeLabels].sort((a, b) => {
        if (a.highlighted !== b.highlighted) return a.highlighted ? -1 : 1;
        return a.depth - b.depth;
      });
      const maxEdgeLabels = focusId ? 8 : compactScreen ? 2 : 3;
      let drawnEdgeLabels = 0;

      for (const lbl of sortedLabels) {
        if (drawnEdgeLabels >= maxEdgeLabels) break;
        const text = `${lbl.prefix}${lbl.edge.reason}`;
        ctx.font = `${lbl.highlighted ? 600 : 500} ${compactScreen ? 9.5 : 10.5}px ${pal.fontSans}`;
        const maxW = compactScreen ? 132 : 176;
        const lines = wrapTextLines(ctx, text, maxW - 14, 1);
        const shown = lines[0] ?? text;
        const tw = ctx.measureText(shown).width;
        const pwRect = Math.min(maxW, tw + 16);
        const phRect = 20;
        const candidate: LabelRect = {
          x: clamp(lbl.x - pwRect / 2, 8, Math.max(8, width - pwRect - 8)),
          y: clamp(lbl.y - phRect / 2, 8, Math.max(8, height - phRect - 8)),
          w: pwRect,
          h: phRect,
        };
        const blockers = [...placedRects, ...bodyRects];
        const collides = blockers.some((r) => rectsOverlap(candidate, r));
        let finalRect: LabelRect | null = collides ? null : candidate;
        if (collides && lbl.highlighted) {
          const tries: LabelRect[] = [
            { ...candidate, y: candidate.y - 26 },
            { ...candidate, y: candidate.y + 26 },
            { ...candidate, y: candidate.y - 46 },
            { ...candidate, y: candidate.y + 46 },
            { ...candidate, x: candidate.x + 48 },
            { ...candidate, x: candidate.x - 48 },
            { ...candidate, x: candidate.x + 56, y: candidate.y - 26 },
            { ...candidate, x: candidate.x - 56, y: candidate.y + 26 },
          ];
          const picked = placeLabelRect(tries, blockers, width, height, 8);
          if (!blockers.some((r) => rectsOverlap(picked, r))) {
            finalRect = picked;
          }
        }
        if (!finalRect) continue;
        placedRects.push(finalRect);
        drawnEdgeLabels++;

        ctx.save();
        ctx.fillStyle = pal.edgePillBg;
        ctx.strokeStyle = lbl.highlighted ? lbl.color : pal.border;
        ctx.lineWidth = lbl.highlighted ? 1.35 : 1;
        drawRoundedRect(ctx, finalRect.x, finalRect.y, finalRect.w, finalRect.h, 10);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = lbl.highlighted ? pal.foreground : pal.mutedForeground;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(shown, finalRect.x + finalRect.w / 2, finalRect.y + finalRect.h / 2 + 0.5);
        ctx.restore();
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

      const blend = reduced ? 1 : 1 - Math.exp(-12 * dt);
      cam.yaw += (tgt.yaw - cam.yaw) * blend;
      cam.pitch += (tgt.pitch - cam.pitch) * blend;
      cam.zoom += (tgt.zoom - cam.zoom) * blend;

      const cameraSettling =
        Math.abs(tgt.yaw - cam.yaw) > 0.0005 ||
        Math.abs(tgt.pitch - cam.pitch) > 0.0005 ||
        Math.abs(tgt.zoom - cam.zoom) > 0.001 ||
        Math.abs(vel.yaw) + Math.abs(vel.pitch) > 0.003;

      paint(now);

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
          <Sparkles size={11} className="shrink-0 text-[var(--accent)]" aria-hidden="true" />
          <span className="mono truncate text-[10px] text-[var(--muted-foreground)]">
            <span className="hidden sm:inline">Drag to orbit 3D · Click a body to trace support flows</span>
            <span className="sm:hidden">3D · Tap body</span>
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
          aria-label="Orrery orbit legend"
          className="pointer-events-none absolute bottom-2.5 left-3 flex max-w-[calc(100%-1.5rem)] items-center gap-2 rounded-full border border-[var(--border)] bg-[color-mix(in_srgb,var(--surface)_92%,transparent)] px-2.5 py-1"
        >
          <span className="mono inline-flex items-center gap-1 text-[9.5px] text-[var(--foreground)]">
            <span className="h-2 w-2 rounded-full bg-[var(--accent)]" aria-hidden="true" />
            <span>Active work</span>
          </span>
          <span className="text-[10px] text-[var(--muted-foreground)]" aria-hidden="true">·</span>
          <span className="mono inline-flex items-center gap-1 text-[9.5px] text-[var(--muted-foreground)]">
            <span className="h-2 w-2 rounded-full border border-dashed border-[var(--muted-foreground)]" aria-hidden="true" />
            <span>Quiet orbit</span>
          </span>
          <span className="hidden text-[10px] text-[var(--muted-foreground)] sm:inline" aria-hidden="true">·</span>
          <span className="mono hidden items-center gap-1 text-[9.5px] text-[var(--muted-foreground)] sm:inline-flex">
            <span aria-hidden="true">→</span>
            <span>Feeds North Star</span>
          </span>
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
