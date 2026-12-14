/**
 * B-184: Zero-dependency 3D perspective engine & Mission/Vision-driven support-flow graph
 * for Super Objective per Identity.
 *
 * Pure TypeScript math & layout helpers — no WebGL, no external 3D libs, no raw color literals.
 */
import type { CompassData, RoleData } from "@/lib/compass-api";
import { roleAccentColor, streamTelemetry, type StreamTelemetry } from "@/lib/onething";
import type { StreamMeta } from "@/lib/streams";
import type { PipelineStreamData, QuarterStreamData } from "@/lib/vault-types";

export const NORTH_STAR_ID = "north-star";
export const SUPPORT_LINKS_STORAGE_KEY = "niyyah.identityGraph.links.v1";

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface Vec2 {
  x: number;
  y: number;
}

export interface Camera3D {
  /** Horizontal orbit rotation around the vertical Y axis (radians). */
  yaw: number;
  /** Vertical elevation tilt looking down onto the constellation plane (radians). */
  pitch: number;
  /** Zoom multiplier (0.65..1.9). */
  zoom: number;
  /** Camera distance from world origin along the view axis. */
  distance: number;
}

export const DEFAULT_CAMERA: Camera3D = {
  yaw: 0.22,
  pitch: 0.34,
  zoom: 1,
  distance: 5.6,
};

export const MIN_PITCH = 0.08;
export const MAX_PITCH = 1.05;
export const MIN_ZOOM = 0.68;
export const MAX_ZOOM = 1.85;

export interface ProjectedPoint {
  x: number;
  y: number;
  depth: number;
  /** Perspective factor (~0.75..1.35) used to scale node radii and stroke widths smoothly with depth. */
  scale: number;
  visible: boolean;
}

export type IdentityArchetype =
  | "soul"
  | "body"
  | "builder"
  | "distribution"
  | "family"
  | "finance"
  | "custom";

export interface GraphNode3D {
  id: string;
  kind: "north-star" | "identity";
  /** World-space 3D coordinates (Y-down: negative Y is higher toward the apex). */
  pos: Vec3;
  /** Base screen radius in CSS pixels at neutral depth (BIG, bold sculptural spheres). */
  baseRadius: number;
  label: string;
  objective: string;
  subtitle: string;
  /** CSS variable reference (e.g. `var(--stream-emerald)` or `var(--accent)`). */
  colorVar: string;
  stepNumber?: string;
  role?: RoleData;
  archetype?: IdentityArchetype;
  streamLabel?: string;
  telemetry?: StreamTelemetry | null;
}

export interface SupportEdge {
  id: string;
  fromId: string;
  toId: string;
  reason: string;
  kind: "peer" | "north-star";
  source: "inferred" | "custom";
  edited?: boolean;
}

export interface CustomSupportLink {
  id: string;
  fromId: string;
  toId: string;
  reason: string;
}

export interface SupportGraphPrefs {
  added: CustomSupportLink[];
  /** Custom reason overrides for inferred edges, keyed by `${fromId}->${toId}`. */
  edited: Record<string, string>;
  /** Hidden inferred edges, keyed by `${fromId}->${toId}`. */
  removed: string[];
}

export const EMPTY_SUPPORT_PREFS: SupportGraphPrefs = {
  added: [],
  edited: {},
  removed: [],
};

export function roleNodeId(roleId: number): string {
  return `role:${roleId}`;
}

export function edgeKey(fromId: string, toId: string): string {
  return `${fromId}->${toId}`;
}

export function clamp(value: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, value));
}

/** Rotate a 3D world point by camera yaw (around Y) and elevation pitch (around X, looking down). */
export function rotatePoint3D(p: Vec3, yaw: number, pitch: number): Vec3 {
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const x1 = p.x * cy - p.z * sy;
  const z1 = p.x * sy + p.z * cy;
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  // Y-down screen convention: positive pitch tips foreground (+z) lower (+y) and apex (-y) higher.
  const y2 = p.y * cp + z1 * sp;
  const z2 = -p.y * sp + z1 * cp;
  return { x: x1, y: y2, z: z2 };
}

/** Project a 3D world point to 2D canvas coordinates with perspective scaling and depth. */
export function projectPoint3D(
  point: Vec3,
  camera: Camera3D,
  width: number,
  height: number,
): ProjectedPoint {
  if (width <= 0 || height <= 0) {
    return { x: 0, y: 0, depth: camera.distance, scale: 1, visible: false };
  }
  const rotated = rotatePoint3D(point, camera.yaw, camera.pitch);
  const depth = camera.distance - rotated.z;
  if (depth < 0.6) {
    return { x: width / 2, y: height / 2, depth, scale: 0, visible: false };
  }
  const persp = camera.distance / depth;
  // Wide desktop screens spread horizontally cleanly while keeping compact viewports centered and unclipped.
  const baseScale = Math.min(width / (width < 560 ? 4.15 : 4.45), height / 2.65) * camera.zoom;
  const xStretch = clamp(width / Math.max(height, 1) / 1.95, 1.0, 1.42);
  const cx = width / 2;
  const cy = height * 0.44;
  return {
    x: cx + rotated.x * baseScale * xStretch * persp,
    y: cy + rotated.y * baseScale * persp,
    depth,
    scale: persp * clamp(camera.zoom, 0.78, 1.45),
    visible: true,
  };
}

/** Painter's-algorithm depth sort: farthest items first (largest depth -> smallest depth). */
export function sortByDepthDesc<T extends { depth: number }>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => b.depth - a.depth);
}

/** Compute a graceful 3D quadratic Bezier control point so peer and upward arcs separate cleanly in 3D. */
export function computeArcControlPoint(
  from: Vec3,
  to: Vec3,
  kind: "peer" | "north-star",
  bowSign = 1,
): Vec3 {
  const mx = (from.x + to.x) / 2;
  const my = (from.y + to.y) / 2;
  const mz = (from.z + to.z) / 2;

  if (kind === "north-star") {
    // Sweeps slightly outward and arched upward into the North Star apex like a cathedral vault.
    const radialLen = Math.hypot(from.x, from.z) || 1;
    const outX = (from.x / radialLen) * 0.34;
    const outZ = (from.z / radialLen) * 0.34;
    return {
      x: mx + outX,
      y: my - 0.24,
      z: mz + outZ,
    };
  }

  const dx = to.x - from.x;
  const dz = to.z - from.z;
  const chord = Math.hypot(dx, dz) || 1;
  // Perpendicular vector in the XZ plane for horizontal bow, plus radial outward lift.
  const px = (-dz / chord) * 0.32 * bowSign;
  const pz = (dx / chord) * 0.32 * bowSign;
  const radialLen = Math.hypot(mx, mz) || 1;
  const outward = 0.24 * bowSign;
  return {
    x: mx + px + (mx / radialLen) * outward,
    y: my - 0.22 - (bowSign < 0 ? 0.14 : 0),
    z: mz + pz + (mz / radialLen) * outward,
  };
}

/** Evaluate a point on a 3D quadratic Bezier curve at parameter t in [0, 1]. */
export function evalBezier3D(from: Vec3, control: Vec3, to: Vec3, t: number): Vec3 {
  const u = 1 - t;
  return {
    x: u * u * from.x + 2 * u * t * control.x + t * t * to.x,
    y: u * u * from.y + 2 * u * t * control.y + t * t * to.y,
    z: u * u * from.z + 2 * u * t * control.z + t * t * to.z,
  };
}

/** Sample a 3D quadratic Bezier curve into `steps + 1` points. */
export function sampleBezier3D(from: Vec3, control: Vec3, to: Vec3, steps = 24): Vec3[] {
  const count = Math.max(2, steps);
  const out: Vec3[] = [];
  for (let i = 0; i <= count; i++) {
    out.push(evalBezier3D(from, control, to, i / count));
  }
  return out;
}

export interface HitTarget {
  id: string;
  x: number;
  y: number;
  radius: number;
  depth: number;
}

/** Hit-test projected 3D nodes nearest-first (smallest depth wins overlap). */
export function hitTestNode(
  targets: readonly HitTarget[],
  pointerX: number,
  pointerY: number,
  extraPadding = 6,
): HitTarget | null {
  const frontToBack = [...targets].sort((a, b) => a.depth - b.depth);
  for (const target of frontToBack) {
    if (Math.hypot(pointerX - target.x, pointerY - target.y) <= target.radius + extraPadding) {
      return target;
    }
  }
  return null;
}

export interface LabelRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Choose the first candidate label rectangle that fits inside viewport bounds without colliding with placed rects. */
export function placeLabelRect(
  candidates: readonly LabelRect[],
  placed: readonly LabelRect[],
  width: number,
  height: number,
  margin = 8,
): LabelRect {
  const clampRect = (r: LabelRect): LabelRect => ({
    x: clamp(r.x, margin, Math.max(margin, width - r.w - margin)),
    y: clamp(r.y, margin, Math.max(margin, height - r.h - margin)),
    w: r.w,
    h: r.h,
  });

  const overlaps = (a: LabelRect, b: LabelRect) =>
    a.x < b.x + b.w + 6 &&
    a.x + a.w + 6 > b.x &&
    a.y < b.y + b.h + 5 &&
    a.y + a.h + 5 > b.y;

  let best = clampRect(candidates[0]);
  let bestScore = Number.POSITIVE_INFINITY;

  for (const raw of candidates) {
    const r = clampRect(raw);
    const hits = placed.reduce((acc, p) => acc + (overlaps(r, p) ? 1 : 0), 0);
    if (hits === 0) return r;
    if (hits < bestScore) {
      bestScore = hits;
      best = r;
    }
  }
  return best;
}

/** Classify an identity into a semantic archetype from its name, Super Objective, eventually, domain, and stream. */
export function classifyIdentityArchetype(role: Pick<RoleData, "name" | "one_thing" | "eventually" | "domain" | "stream">): IdentityArchetype {
  const text = `${role.name} ${role.one_thing ?? ""} ${role.eventually ?? ""} ${role.domain ?? ""} ${role.stream ?? ""}`;
  if (/\b(soul|muslim|faith|deen|islam|iman|allah|hajj|quran|prayer|salah|spirit|worship|sincer|akhira|tawakkul)\b/i.test(text)) {
    return "soul";
  }
  if (/\b(family|guardian|father|mother|parent|husband|wife|home|house|fnf|steward|children|kids|legacy|brother|sister|kin)\b/i.test(text)) {
    return "family";
  }
  if (/\b(body|athlete|health|fitness|strength|sleep|run|gym|train|endurance|vitality|energy|recovery|nutrition|sport)\b/i.test(text)) {
    return "body";
  }
  if (/\b(distribut|writ|media|content|podcast|host|speak|author|publish|voice|communit|brand|audience|teach|mentor|educat)\b/i.test(text)) {
    return "distribution";
  }
  if (/\b(wealth|financ|debt|invest|asset|capital|money|generos|sadaq|charity)\b/i.test(text)) {
    return "finance";
  }
  if (/\b(builder|tech|engineer|product|studio|founder|ceo|business|craft|dev|software|kahf|merchant|shop|store|commerce|operator|maker|architect|system|work|career|ship|launch)\b/i.test(text)) {
    return "builder";
  }
  return "custom";
}

interface MissionSignals {
  faith: boolean;
  family: boolean;
  craft: boolean;
  health: boolean;
  impact: boolean;
  freedom: boolean;
}

function extractMissionSignals(mission: string, vision: string): MissionSignals {
  const corpus = `${mission} ${vision}`;
  return {
    faith: /\b(allah|sincer|faith|deen|barakah|satisfaction|pray|worship|purpose)\b/i.test(corpus),
    family: /\b(family|home|legacy|generation|steward|guided|close|parent|child)\b/i.test(corpus),
    craft: /\b(build|craft|studio|compound|excellence|decade|product|ship|ownership|enduring)\b/i.test(corpus),
    health: /\b(health|body|recover|injury|wisdom|calm|stamina|longevity|energy)\b/i.test(corpus),
    impact: /\b(impact|voice|share|serve|community|teach|reach|spread|world)\b/i.test(corpus),
    freedom: /\b(zero|debt|freedom|sustain|independent|asset|wealth)\b/i.test(corpus),
  };
}

/** Curated support phrases for how one Identity archetype feeds and strengthens another. */
const PEER_SUPPORT_RULES: Record<IdentityArchetype, Partial<Record<IdentityArchetype, string>>> = {
  soul: {
    family: "anchors sincerity & stewardship",
    builder: "purifies intent & resilience",
    body: "grounds discipline & gratitude",
    distribution: "keeps message truthful",
    finance: "guides ethical wealth",
  },
  body: {
    builder: "sustains stamina & focus",
    family: "preserves energy & presence",
    distribution: "fuels steady output",
    soul: "supports focus in worship",
    finance: "protects long-term vitality",
  },
  builder: {
    family: "provides security & ownership",
    distribution: "creates proof worth sharing",
    finance: "compounds equity & freedom",
    soul: "funds generosity & freedom",
    body: "funds recovery & rhythm",
  },
  distribution: {
    builder: "amplifies reach & demand",
    family: "models voice & leadership",
    finance: "expands opportunity flow",
    soul: "spreads beneficial knowledge",
  },
  family: {
    soul: "deepens purpose & gratitude",
    builder: "grounds why we build",
    body: "motivates lifelong vitality",
    finance: "stewards generational stability",
  },
  finance: {
    family: "protects calm at home",
    builder: "buys runway for craft",
    soul: "enables lasting generosity",
    body: "invests in health longevity",
  },
  custom: {},
};

const SEQUENTIAL_FALLBACK_REASONS = [
  "fuels next objective",
  "compounds momentum",
  "reinforces daily rhythm",
  "strengthens execution",
  "anchors long-term focus",
];

function northStarReasonFor(archetype: IdentityArchetype, signals: MissionSignals): string {
  switch (archetype) {
    case "soul":
      return signals.faith ? "anchors sincerity to mission" : "grounds clarity of purpose";
    case "body":
      return signals.health ? "sustains decades of longevity" : "powers daily vitality";
    case "builder":
      return signals.craft || signals.freedom
        ? "compounds enduring assets"
        : "turns vision into shipped craft";
    case "distribution":
      return signals.impact ? "spreads mission & impact" : "amplifies message & reach";
    case "family":
      return signals.family ? "fulfills generational vision" : "grounds stewardship at home";
    case "finance":
      return signals.freedom ? "secures zero-debt freedom" : "sustains long-term independence";
    default:
      return signals.faith || signals.craft ? "feeds overarching mission" : "advances North Star";
  }
}

/**
 * Infer directed support flows showing:
 * 1) How each Identity feeds & supports other Identities (forming a connected flywheel), and
 * 2) How every Identity feeds upward into the central North Star (Mission & Vision).
 */
export function inferSupportLinks(
  roles: readonly RoleData[],
  mission = "",
  vision = "",
): SupportEdge[] {
  if (roles.length === 0) return [];

  const signals = extractMissionSignals(mission, vision);
  const archetypes = new Map<number, IdentityArchetype>(
    roles.map((r) => [r.id, classifyIdentityArchetype(r)]),
  );

  const edges: SupportEdge[] = [];
  const seen = new Set<string>();
  const outCount = new Map<string, number>();
  const inCount = new Map<string, number>();

  const addPeer = (fromRole: RoleData, toRole: RoleData, reason: string) => {
    if (fromRole.id === toRole.id) return;
    const fromId = roleNodeId(fromRole.id);
    const toId = roleNodeId(toRole.id);
    const key = edgeKey(fromId, toId);
    if (seen.has(key)) return;
    seen.add(key);
    outCount.set(fromId, (outCount.get(fromId) ?? 0) + 1);
    inCount.set(toId, (inCount.get(toId) ?? 0) + 1);
    edges.push({
      id: `inferred:${key}`,
      fromId,
      toId,
      reason,
      kind: "peer",
      source: "inferred",
    });
  };

  // 1. Semantic archetype support flows (at most 2 outgoing peer edges per role to avoid visual hairballs).
  if (roles.length >= 2) {
    for (const src of roles) {
      const srcType = archetypes.get(src.id)!;
      const rules = PEER_SUPPORT_RULES[srcType];
      const priorityTargets = Object.keys(rules) as IdentityArchetype[];
      let addedForSrc = 0;

      for (const targetType of priorityTargets) {
        if (addedForSrc >= 2) break;
        const target = roles.find(
          (candidate) =>
            candidate.id !== src.id &&
            archetypes.get(candidate.id) === targetType &&
            !seen.has(edgeKey(roleNodeId(src.id), roleNodeId(candidate.id))),
        );
        if (target) {
          addPeer(src, target, rules[targetType]!);
          addedForSrc++;
        }
      }

      // If two distinct roles share the same archetype (e.g. Builder & Merchant), let them compound each other.
      if (addedForSrc === 0 && srcType === "builder") {
        const siblingBuilder = roles.find(
          (candidate) => candidate.id !== src.id && archetypes.get(candidate.id) === "builder",
        );
        if (siblingBuilder) {
          addPeer(src, siblingBuilder, "compounds shared craft & leverage");
        }
      }
    }

    // 2. Flywheel guarantee: every identity gives AND receives support (including custom identities).
    for (let i = 0; i < roles.length; i++) {
      const current = roles[i];
      const curId = roleNodeId(current.id);
      if ((outCount.get(curId) ?? 0) === 0) {
        const next = roles[(i + 1) % roles.length];
        const nextType = archetypes.get(next.id)!;
        const curType = archetypes.get(current.id)!;
        const semantic = PEER_SUPPORT_RULES[curType]?.[nextType];
        addPeer(
          current,
          next,
          semantic ?? SEQUENTIAL_FALLBACK_REASONS[i % SEQUENTIAL_FALLBACK_REASONS.length],
        );
      }
    }

    for (let i = 0; i < roles.length; i++) {
      const current = roles[i];
      const curId = roleNodeId(current.id);
      if ((inCount.get(curId) ?? 0) === 0) {
        const prev = roles[(i - 1 + roles.length) % roles.length];
        const prevType = archetypes.get(prev.id)!;
        const curType = archetypes.get(current.id)!;
        const semantic = PEER_SUPPORT_RULES[prevType]?.[curType];
        addPeer(
          prev,
          current,
          semantic ?? SEQUENTIAL_FALLBACK_REASONS[(i + 2) % SEQUENTIAL_FALLBACK_REASONS.length],
        );
      }
    }
  }

  // 3. Every Identity feeds upward into the central North Star Apex (Mission & Vision).
  for (const role of roles) {
    const fromId = roleNodeId(role.id);
    const key = edgeKey(fromId, NORTH_STAR_ID);
    const archetype = archetypes.get(role.id)!;
    edges.push({
      id: `inferred:${key}`,
      fromId,
      toId: NORTH_STAR_ID,
      reason: northStarReasonFor(archetype, signals),
      kind: "north-star",
      source: "inferred",
    });
  }

  return edges;
}

/** Merge Mission/Vision-inferred edges with user-customized links, edits, and deletions. */
export function applySupportOverrides(
  inferred: readonly SupportEdge[],
  prefs: SupportGraphPrefs,
  validNodeIds: ReadonlySet<string>,
): SupportEdge[] {
  const removed = new Set(prefs.removed);
  const result: SupportEdge[] = [];
  const presentKeys = new Set<string>();

  for (const edge of inferred) {
    const key = edgeKey(edge.fromId, edge.toId);
    if (removed.has(key)) continue;
    const editedReason = prefs.edited[key]?.trim();
    presentKeys.add(key);
    result.push({
      ...edge,
      reason: editedReason || edge.reason,
      edited: Boolean(editedReason),
    });
  }

  for (const custom of prefs.added) {
    const cleanReason = custom.reason.trim();
    if (!cleanReason || custom.fromId === custom.toId) continue;
    if (!validNodeIds.has(custom.fromId) || !validNodeIds.has(custom.toId)) continue;
    const key = edgeKey(custom.fromId, custom.toId);
    if (presentKeys.has(key)) continue;
    presentKeys.add(key);
    result.push({
      id: custom.id,
      fromId: custom.fromId,
      toId: custom.toId,
      reason: cleanReason,
      kind: custom.toId === NORTH_STAR_ID ? "north-star" : "peer",
      source: "custom",
    });
  }

  return result;
}

export function hasCustomSupportPrefs(prefs: SupportGraphPrefs): boolean {
  return (
    prefs.added.length > 0 ||
    prefs.removed.length > 0 ||
    Object.keys(prefs.edited).length > 0
  );
}

/** Read persisted custom support-link overrides from localStorage safely. */
export function loadSupportPrefs(): SupportGraphPrefs {
  if (typeof window === "undefined") return EMPTY_SUPPORT_PREFS;
  try {
    const raw = window.localStorage.getItem(SUPPORT_LINKS_STORAGE_KEY);
    if (!raw) return EMPTY_SUPPORT_PREFS;
    const parsed = JSON.parse(raw) as Partial<SupportGraphPrefs>;
    return {
      added: Array.isArray(parsed.added)
        ? parsed.added.filter(
            (x): x is CustomSupportLink =>
              Boolean(x && typeof x.id === "string" && typeof x.fromId === "string" && typeof x.toId === "string" && typeof x.reason === "string"),
          )
        : [],
      edited: parsed.edited && typeof parsed.edited === "object" ? { ...parsed.edited } : {},
      removed: Array.isArray(parsed.removed) ? parsed.removed.filter((x): x is string => typeof x === "string") : [],
    };
  } catch {
    return EMPTY_SUPPORT_PREFS;
  }
}

export function saveSupportPrefs(prefs: SupportGraphPrefs): void {
  if (typeof window === "undefined") return;
  try {
    if (!hasCustomSupportPrefs(prefs)) {
      window.localStorage.removeItem(SUPPORT_LINKS_STORAGE_KEY);
    } else {
      window.localStorage.setItem(SUPPORT_LINKS_STORAGE_KEY, JSON.stringify(prefs));
    }
  } catch {
    /* ignore storage quota or private-mode errors */
  }
}

/**
 * Build the complete 3D constellation graph:
 * - Central North Star Apex Orb elevated at the top center `(0, -0.76, 0)`
 * - Large Identity 3D Orbs distributed around an inclined 3D elliptic ring below the apex
 * - Directed Mission/Vision-driven support flows merged with user overrides
 */
export function buildIdentityGraph(params: {
  roles: readonly RoleData[];
  quarter: { objective: string; objective_ar?: string; streams: Pick<QuarterStreamData, "stream" | "status" | "goal_checklist">[] };
  compass: CompassData | null;
  streams: readonly Pick<StreamMeta, "id" | "label" | "color">[];
  pipelines: { streams: Pick<PipelineStreamData, "stream" | "items">[] };
  prefs?: SupportGraphPrefs;
}): { nodes: GraphNode3D[]; edges: SupportEdge[] } {
  const { roles, quarter, compass, streams, pipelines, prefs = EMPTY_SUPPORT_PREFS } = params;
  const mission = compass?.mission?.trim() ?? "";
  const vision = compass?.vision?.trim() ?? "";
  const topObjective = quarter.objective.trim() || "Your Super Objective";
  const subtitle = mission
    ? "Mission & Vision"
    : vision
      ? `Vision${compass?.vision_horizon ? ` · ${compass.vision_horizon}` : ""}`
      : "North Star · Mission & Vision";

  const nodes: GraphNode3D[] = [
    {
      id: NORTH_STAR_ID,
      kind: "north-star",
      pos: { x: 0, y: -0.76, z: 0 },
      baseRadius: 48,
      label: "North Star",
      objective: topObjective,
      subtitle,
      colorVar: "var(--accent)",
    },
  ];

  const count = roles.length;
  // Wide elliptic orbit with 26-degree phase offset keeps all 4+ BIG 3D spheres in distinct X lanes on desktop & mobile.
  const radiusX = count <= 2 ? 1.38 : count <= 4 ? 1.72 : 1.84;
  const radiusZ = count <= 2 ? 0.45 : count <= 4 ? 1.02 : 1.08;
  const ringY = 0.38;
  const startAngle = count === 2 ? 0.14 : 0.24;

  roles.forEach((role, idx) => {
    const linked = streams.find((s) => s.id === role.stream);
    const accent = roleAccentColor(role.color, linked?.color);
    const telemetry = streamTelemetry(role.stream, quarter, pipelines);
    const archetype = classifyIdentityArchetype(role);

    let pos: Vec3;
    if (count === 1) {
      pos = { x: 0, y: 0.46, z: 0.35 };
    } else {
      const angle = startAngle + (2 * Math.PI * idx) / count;
      const waveY = count >= 4 ? Math.sin(angle * 2) * 0.08 : 0;
      pos = {
        x: Math.cos(angle) * radiusX,
        y: ringY + waveY,
        z: Math.sin(angle) * radiusZ,
      };
    }

    nodes.push({
      id: roleNodeId(role.id),
      kind: "identity",
      pos,
      baseRadius: count >= 7 ? 35 : 39,
      label: role.name,
      objective: role.one_thing?.trim() || "Set a Super Objective",
      subtitle: linked ? linked.label : role.eventually?.trim() || "",
      colorVar: accent,
      stepNumber: String(idx + 1).padStart(2, "0"),
      role,
      archetype,
      streamLabel: linked?.label,
      telemetry,
    });
  });

  const validIds = new Set(nodes.map((n) => n.id));
  const inferred = inferSupportLinks(roles, mission, vision);
  const edges = applySupportOverrides(inferred, prefs, validIds);
  return { nodes, edges };
}
