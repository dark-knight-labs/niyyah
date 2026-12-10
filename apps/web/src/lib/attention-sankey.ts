import { computePrayerMinutes, dayTypeFor, noonInTz, resolveTime, type VaultScheduleData } from "@/lib/routine";
import { addDays } from "@/lib/week";
import type { QuarterData, VisualsData } from "@/lib/vault-types";

type Stream = string | null;
export interface Allocation {
  block: string;
  stream: Stream;
  minutes: number;
  day: string;
}
export interface FlowNode {
  key: string;
  label: string;
  minutes: number;
  stream?: Stream;
  color: string;
  tasks: number;
  checks: number;
  stars: number;
}
export interface Ribbon {
  from: string;
  to: string;
  minutes: number;
}
export interface Flow {
  left: FlowNode[];
  right: FlowNode[];
  ribbons: Ribbon[];
  total: number;
  basis: string;
  unresolved: number;
}

function weeklySlots(schedule: VaultScheduleData | null, start: string) {
  const slots: Allocation[] = [];
  let unresolved = 0;
  for (let i = 0; schedule && i < 7; i++) {
    const day = addDays(start, i),
      date = noonInTz(day, schedule.meta.tz);
    const type = dayTypeFor(date, schedule.meta.tz, schedule.meta.weekend_days ?? ["fri", "sat"]);
    const rows = schedule.days[type]?.length ? schedule.days[type] : (schedule.days.weekday ?? []);
    let anchors: Record<string, number> = {};
    if (schedule.meta.lat != null && schedule.meta.lon != null) {
      try {
        const { prayers, sunrise } = computePrayerMinutes(schedule.meta, date);
        anchors = { ...prayers, sunrise };
      } catch {
        /* Fixed clock slots remain usable when a prayer anchor cannot resolve. */
      }
    }
    for (const row of rows) {
      try {
        const from = resolveTime(row.start, anchors),
          to = resolveTime(row.end, anchors);
        if (!Number.isFinite(from + to)) {
          unresolved++;
          continue;
        }
        slots.push({ day, block: row.block, stream: row.stream ?? null, minutes: to > from ? to - from : to + 1440 - from });
      } catch {
        unresolved++;
      }
    }
  }
  return { slots, unresolved };
}

export function attentionFlow(data: VisualsData, quarter: QuarterData, schedule: VaultScheduleData | null): Flow {
  const { slots, unresolved } = weeklySlots(schedule, data.start);
  const hasSchedule = !!schedule && Object.values(schedule.days).some((rows) => rows.length > 0);
  const basis = hasSchedule ? "Weekly routine" : "Weekly commitments";
  const meta = new Map(quarter.streams.map((s) => [s.stream, s]));
  const name = (s: Stream) => (s ? (meta.get(s)?.name ?? s) : "General");
  const color = (s?: Stream) => (s && meta.has(s) ? `var(--stream-${meta.get(s)!.color}, var(--accent))` : "var(--accent)");
  const left = new Map<string, FlowNode>(),
    right = new Map<string, FlowNode>();
  function node(side: Map<string, FlowNode>, key: string, label: string, stream?: Stream) {
    let n = side.get(key);
    if (!n) {
      n = { key, label, stream, color: color(stream), minutes: 0, tasks: 0, checks: 0, stars: 0 };
      side.set(key, n);
    }
    return n;
  }
  const output = (s: Stream) => node(right, JSON.stringify(["output", s]), name(s), s);
  for (const w of data.wins.filter((w) => w.day >= data.start && w.day <= data.today)) {
    const n = output(w.stream);
    n.minutes += w.minutes;
    n.tasks += w.tasks;
  }
  // A vote/check is evidence, without an observed duration. Attribute a block to a stream
  // only when every slot that day has the same owner. Keep ambiguous signals under General.
  function owner(day: string, block: string) {
    const owners = new Set(slots.filter((s) => s.day === day && s.block === block).map((s) => s.stream));
    return owners.size === 1 ? [...owners][0] : null;
  }
  for (const c of data.checks) output(c.stream ?? owner(c.day, c.block)).checks++;
  for (const v of data.votes) output(owner(v.day, v.block)).stars += v.stars;

  const allocations = new Map<Stream, Map<string, number>>();
  function allocate(stream: Stream, source: FlowNode, minutes: number) {
    const bySource = allocations.get(stream) ?? new Map<string, number>();
    bySource.set(source.key, (bySource.get(source.key) ?? 0) + minutes);
    allocations.set(stream, bySource);
    source.minutes += minutes;
  }
  if (hasSchedule) {
    for (const s of slots) allocate(s.stream, node(left, JSON.stringify(["block", s.block]), s.block), s.minutes);
  } else {
    for (const i of data.items.filter(
      (i) =>
        i.target_week === data.week ||
        i.focus_week === data.week ||
        i.lane === "now" ||
        (i.day && i.day >= data.start && i.day <= data.end),
    ))
      allocate(i.stream, node(left, JSON.stringify(["commit", i.stream]), name(i.stream), i.stream), i.est_minutes ?? 30);
    for (const o of data.objectives)
      allocate(o.stream, node(left, JSON.stringify(["commit", o.stream]), name(o.stream), o.stream), 30);
  }

  const links = new Map<string, Ribbon>();
  const link = (from: string, to: string, minutes: number) => {
    if (!minutes) return;
    const key = JSON.stringify([from, to]),
      prev = links.get(key);
    if (prev) prev.minutes += minutes;
    else links.set(key, { from, to, minutes });
  };
  for (const stream of new Set([...allocations.keys(), ...[...right.values()].map((n) => n.stream ?? null)])) {
    const target = output(stream),
      sources = allocations.get(stream) ?? new Map();
    const planned = [...sources.values()].reduce((a, b) => a + b, 0);
    const matched = Math.min(planned, target.minutes);
    // Proportional integer minutes; cumulative rounding preserves totals on both sides.
    let used = 0,
      covered = 0;
    for (const [from, minutes] of sources) {
      used += minutes;
      const next = Math.round((matched * used) / planned),
        share = next - covered;
      covered = next;
      link(from, target.key, share);
      if (minutes > share) {
        const drift = node(right, "drift", "Unallocated / Drift");
        drift.minutes += minutes - share;
        link(from, drift.key, minutes - share);
      }
    }
    if (target.minutes > matched) {
      const extra = node(left, "extra", "Unplanned output");
      extra.minutes += target.minutes - matched;
      link(extra.key, target.key, target.minutes - matched);
    }
  }
  return {
    left: [...left.values()],
    right: [...right.values()].filter((n) => n.minutes || n.checks || n.stars),
    ribbons: [...links.values()],
    total: [...left.values()].reduce((n, s) => n + s.minutes, 0),
    basis,
    unresolved,
  };
}
