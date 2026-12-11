import { HabitData, HabitStage } from "@/lib/vault-types";

export const STAGE_LABEL: Record<HabitStage, string> = { installing: "Installing", rails: "On rails", retired: "Retired" };

/** "Walk 20 min @after Asr, min: 5 min, 3/wk" -> name, cue, minimum and days a week; every part but the name is optional. */
export function parseHabit(line: string): { name: string; anchor: string; minimum: string; per_week: number } {
  let rest = line;
  const take = (re: RegExp) => { const m = re.exec(rest); if (m) rest = rest.replace(re, " "); return m?.[1]?.trim() ?? ""; };
  const minimum = take(/\bmin:\s*([^,]+)/i);
  const anchor = take(/@([^,]+)/);
  const weekly = take(/\b([1-7])\s*(?:x\s*)?\/\s*(?:wk|week)\b/i);
  const name = rest.replace(/\s*,\s*(?=,|$)/g, "").replace(/\s+/g, " ").replace(/[\s,]+$/, "").trim();
  return { name, anchor, minimum, per_week: weekly ? Number(weekly) : 7 };
}

/** Habits that count toward today's stars: daily ones, and weekly ones only when checked today, so a rest day costs nothing. */
export const countsToday = (h: HabitData) => h.stage !== "retired" && (h.per_week === 7 || h.today !== null);

/** 0-3 stars a block's habits suggest: all done is 3, over half (minimums count) is 2, any is 1. */
export function suggestedStars(habits: HabitData[]): number {
  const list = habits.filter(countsToday);
  if (!list.length) return 0;
  const done = list.filter((h) => h.today === "done").length;
  const shown = list.filter((h) => h.today !== null).length;
  if (done === list.length) return 3;
  if (shown > list.length / 2) return 2;
  return shown ? 1 : 0;
}

/** "Week 6 of 8" for a habit still installing. */
export const gateLabel = (h: HabitData) => `Week ${Math.min(h.gate_run, h.gate_weeks)} of ${h.gate_weeks}`;

/** The habits on rails whose tripwire is close or has fired. */
export const watching = (h: HabitData) => h.stage === "rails" && (h.tripwire === "fired" || h.tripwire === "close");

const shift = (iso: string, n: number) => {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/** The last `n` days ending `today`, oldest first, with what was checked on each (PO-4 dot strip). */
export function lastDays(h: Pick<HabitData, "days">, today: string, n = 7): { day: string; level: HabitData["today"]; today: boolean }[] {
  return Array.from({ length: n }, (_, i) => {
    const day = shift(today, i - n + 1);
    return { day, level: h.days[day] ?? null, today: day === today };
  });
}

/** The longest run of consecutive checked days in the history the API sends (the last 12 weeks). */
export function bestDayStreak(days: Record<string, unknown>): number {
  let best = 0, run = 0, prev = "";
  for (const day of Object.keys(days).sort()) {
    run = prev && shift(prev, 1) === day ? run + 1 : 1;
    best = Math.max(best, run);
    prev = day;
  }
  return best;
}

/** Weeks at the weekly target (every target day checked). The week in progress counts once met and never breaks a run. */
function weekRuns(h: Pick<HabitData, "weeks" | "per_week">): { current: number; best: number } {
  let run = 0, best = 0;
  for (const w of h.weeks) {
    if (w.count >= h.per_week) run += 1;
    else if (!w.current) run = 0;
    best = Math.max(best, run);
  }
  return { current: run, best };
}

/**
 * One streak per habit (PO-4): a daily habit counts days in a row (the API's streak, an unchecked today does not break it); a habit
 * of fewer days a week counts weeks in a row at its target, since its rest days are not misses. `best` is over the last 12 weeks.
 */
export function habitStreak(h: Pick<HabitData, "streak" | "days" | "weeks" | "per_week">): { current: number; best: number; unit: "d" | "w" } {
  if (h.per_week >= 7) return { current: h.streak, best: Math.max(h.streak, bestDayStreak(h.days)), unit: "d" };
  const { current, best } = weekRuns(h);
  return { current, best, unit: "w" };
}

/** Share of the weekly target met over the last `n` finished weeks since the habit started (a week counts up to its target); null before one. */
export function targetRate(h: Pick<HabitData, "weeks" | "per_week" | "started_on">, n = 4): number | null {
  const weeks = h.weeks.filter((w) => !w.current && shift(w.start, 6) >= h.started_on).slice(-n);
  if (!weeks.length) return null;
  return Math.round((100 * weeks.reduce((sum, w) => sum + Math.min(w.count, h.per_week), 0)) / (h.per_week * weeks.length));
}

/** The gate in words, for the "Week X of Y" label's tooltip and the consistency rows (PO-4). */
export function gateExplain(h: Pick<HabitData, "stage" | "gate_pct" | "gate_weeks" | "gate_run" | "gate_met" | "per_week" | "trip_pct" | "trip_weeks">): string {
  const target = h.per_week >= 7 ? "every day" : `${h.per_week} days a week`;
  const rule = `A week reaches the gate at ${h.gate_pct}% of the target (${target}).`;
  if (h.stage === "installing") {
    const now = `${Math.min(h.gate_run, h.gate_weeks)} of ${h.gate_weeks} weeks in a row so far`;
    return `${rule} ${h.gate_weeks} weeks in a row at the gate moves it On Rails: ${now}${h.gate_met ? ", ready to move." : "."}`;
  }
  const trip = h.trip_pct !== null && h.trip_weeks !== null ? ` Tripwire: it fires when each of the last ${h.trip_weeks} finished weeks is under ${h.trip_pct}%.` : "";
  return `${rule}${trip}`;
}
