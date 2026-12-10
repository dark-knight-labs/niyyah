import { addDays } from "@/lib/week";
import type { QuarterData, QuarterStreamData, VisualItem, VisualsData } from "@/lib/vault-types";

export interface Point3 {
  x: number;
  y: number;
  z: number;
}
export interface OrbitNode extends Point3 {
  id: string;
  label: string;
  kind: "sun" | "stream" | "general" | "task" | "domino";
  objectiveId?: number;
  parent?: string;
  stream?: QuarterStreamData;
  item?: VisualItem;
  done?: boolean;
  wins?: number;
  cold?: boolean;
  blockers?: string[];
  domino?: string;
  /** A Mac timer is running on this task (or on one of the stream's tasks). */
  live?: boolean;
  /** Hours tracked on the stream's open tasks plus its finished ones this fortnight: drawn as mass. */
  mass?: number;
}

/** Hours of tracked time on open tasks plus finished actual minutes beyond their estimate-only wins. */
export function streamMass(items: VisualItem[], wins: VisualsData["wins"], stream: string): number {
  const open = items.filter((t) => t.stream === stream).reduce((n, t) => n + (t.tracked_seconds ?? 0), 0) / 3600;
  const done = wins.filter((w) => w.stream === stream).reduce((n, w) => n + (w.actual_minutes ?? w.minutes), 0) / 60;
  return Math.round((open + done) * 10) / 10;
}
/** Node radius grows gently with mass (square root, capped), so one heavy stream never swallows the plate. */
export const massRadius = (base: number, mass = 0) => base + Math.min(6, Math.sqrt(Math.max(0, mass)) * 1.5);
export const ORBIT_LIMIT = 35;
export const TILT = (22 * Math.PI) / 180;
export const angleAt = (index: number, count: number) => (2 * Math.PI * index) / count;
export const orbitRadius = (wins: number, cold: boolean) => (cold ? 1.08 : 0.88 - 0.18 * Math.min(1, wins / 8));

export function buildOrbit(data: VisualsData, quarter: QuarterData): OrbitNode[] {
  const nodes: OrbitNode[] = [{ id: "sun", kind: "sun", label: quarter.objective || "Quarter objective", x: 0, y: 0, z: 0 }];
  const inWeek = (t: VisualItem) =>
    t.status === "open" &&
    (t.lane === "now" ||
      t.target_week === data.week ||
      [t.scheduled_on, t.due_on, t.start_on].some((d) => d && d >= data.start && d <= data.end));
  const general = data.items.filter((t) => !t.stream && inWeek(t));
  const streams = quarter.streams
    .filter((s) => s.status !== "archived" && s.status !== "paused")
    .slice(0, ORBIT_LIMIT - 1 - Number(general.length > 0));
  const groups = streams.map((stream, i) => {
    const wins = data.wins.filter((w) => w.stream === stream.stream);
    const wonObjective = data.objectives.find((o) => o.stream === stream.stream && o.done);
    const count = wins.reduce((n, w) => n + w.tasks, wonObjective ? 1 : 0);
    const cold = !wonObjective && !wins.some((w) => w.day > addDays(data.today, -10));
    const a = angleAt(i, streams.length);
    const radius = orbitRadius(count, cold);
    const items = data.items.filter((t) => t.stream === stream.stream);
    const objective = data.objectives.find((o) => o.stream === stream.stream);
    const domino = items.find((t) => t.focus_week === data.week);
    const live = items.some((t) => !!t.timer_started_at);
    const star: OrbitNode = {
      id: JSON.stringify(["stream", stream.stream]),
      kind: "stream",
      label: stream.name,
      stream,
      parent: "sun",
      wins: count,
      cold,
      domino: domino?.title ?? objective?.title,
      live,
      mass: streamMass(items, data.wins, stream.stream),
      blockers: [
        ...data.blockers.filter((b) => b.stream === stream.stream).map((b) => b.title),
        ...items.filter((t) => !t.done && t.blocked_by.length).map((t) => t.title),
      ],
      x: radius * Math.cos(a),
      z: radius * Math.sin(a),
      y: 0,
    };
    nodes.push(star);
    const satellites: OrbitNode[] = [];
    function satellite(id: string, label: string, kind: OrbitNode["kind"], done: boolean, item?: VisualItem) {
      const index = satellites.length;
      const b = a + 0.9 + index * 2.39996;
      const r = 0.22 + 0.03 * Math.sqrt(index);
      satellites.push({
        id,
        label,
        kind,
        done,
        stream,
        item,
        live: !!item?.timer_started_at,
        parent: star.id,
        x: star.x + r * Math.cos(b),
        z: star.z + r * Math.sin(b),
        y: 0.12 * Math.sin(b + 0.8),
      });
    }
    if (domino) satellite("task:" + domino.id, domino.title, "domino", domino.done, domino);
    else if (objective) {
      satellite("objective:" + objective.id, objective.title, "domino", objective.done);
      satellites[0].objectiveId = objective.id;
    }
    for (const t of items.filter((t) => t !== domino && inWeek(t)).sort((a, b) => b.weight - a.weight || a.id - b.id))
      satellite("task:" + t.id, t.title, "task", false, t);
    return satellites;
  });
  if (general.length) {
    // The unfiled branch has its own fixed axis, independent of quarter stream angles.
    const parent: OrbitNode = { id: "general", kind: "general", label: "General", parent: "sun", x: 0, y: -0.58, z: -0.4 };
    nodes.push(parent);
    groups.push(
      general.slice(0, ORBIT_LIMIT).map((item, i) => {
        const a = i * 2.39996;
        return {
          id: "task:" + item.id,
          kind: "task",
          label: item.title,
          item,
          live: !!item.timer_started_at,
          parent: parent.id,
          x: parent.x + 0.25 * Math.cos(a),
          y: parent.y + 0.1 * Math.sin(a),
          z: parent.z + 0.22 * Math.sin(a),
        };
      }),
    );
  }
  // Round-robin keeps one large stream from consuming every satellite slot.
  for (let i = 0; nodes.length < ORBIT_LIMIT && groups.some((g) => i < g.length); i++)
    for (const group of groups) if (group[i] && nodes.length < ORBIT_LIMIT) nodes.push(group[i]);
  return nodes;
}

export interface Camera extends Point3 {
  yaw: number;
  tilt: number;
  zoom: number;
}
export const HOME: Camera = { x: 0, y: 0, z: 0, yaw: -0.18, tilt: TILT, zoom: 1 };

export function project(p: Point3, c: Camera, width: number, height: number) {
  const x = p.x - c.x,
    y = p.y - c.y,
    z = p.z - c.z;
  const side = x * Math.cos(c.yaw) - z * Math.sin(c.yaw);
  const back = z * Math.cos(c.yaw) + x * Math.sin(c.yaw);
  const depth = 4 - (back * Math.cos(c.tilt) - y * Math.sin(c.tilt));
  if (depth < 0.25 || width <= 0 || height <= 0) return null;
  const scale = (Math.min(width * 0.32, height * 0.55) * c.zoom * 4) / depth;
  return {
    x: width / 2 + side * scale,
    y: height / 2 + (y * Math.cos(c.tilt) + back * Math.sin(c.tilt)) * scale,
    depth,
    scale,
  };
}

/** Analytic critically damped spring, stable even across a suspended frame. */
export function spring(value: number, velocity: number, target: number, seconds: number) {
  const speed = 15,
    dt = Math.max(0, seconds),
    delta = value - target;
  const k = velocity + speed * delta,
    decay = Math.exp(-speed * dt);
  return { value: target + (delta + k * dt) * decay, velocity: (velocity - speed * k * dt) * decay };
}

export function frameMode(visible: boolean, width: number, height: number, reduced: boolean, moving: boolean) {
  if (!visible || width <= 0 || height <= 0) return "pause";
  return !reduced && moving ? "animate" : "draw";
}

/** A point on the curved trail from `a` to `b` (0..1): a quadratic arc bowed sideways by `bow` of the chord. */
export function trailPoint(a: { x: number; y: number }, b: { x: number; y: number }, t: number, bow = 0.18) {
  const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
  const cx = mx - (b.y - a.y) * bow, cy = my + (b.x - a.x) * bow;
  const u = 1 - t;
  return { x: u * u * a.x + 2 * u * t * cx + t * t * b.x, y: u * u * a.y + 2 * u * t * cy + t * t * b.y, cx, cy };
}

/** Place a label of width `w` near (x, y) for a node of radius r: below, above, right, left, else below; never over a placed one. */
export function placeLabel(x: number, y: number, r: number, w: number, placed: { x: number; y: number; w: number }[], bounds: number) {
  const fits = (lx: number, ly: number) => !placed.some((b) => Math.abs(ly - b.y) < 15 && lx < b.x + b.w + 6 && lx + w + 6 > b.x);
  const clampX = (v: number) => Math.max(4, Math.min(Math.max(4, bounds - w - 4), v));
  const tries = [
    { x: clampX(x - w / 2), y: y + r + 18 },
    { x: clampX(x - w / 2), y: y - r - 10 },
    { x: clampX(x + r + 8), y: y + 4 },
    { x: clampX(x - r - 8 - w), y: y + 4 },
  ];
  return tries.find((p) => fits(p.x, p.y)) ?? tries[0];
}
