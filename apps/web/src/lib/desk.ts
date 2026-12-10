/** The Overview's Quiet Focus Desk: pure rules for today's list, the rollover, undo bodies and the prayer strip. */
import { addDays } from "@/lib/quick-capture";
import type { ResolvedDay } from "@/lib/routine";
import type { ItemCreate, ItemData, ItemPatch } from "@/lib/vault-types";

export const DESK_MODE_KEY = "niy-desk-mode";
export const DESK_MODES = ["focus", "calendar"] as const;
export type DeskMode = (typeof DESK_MODES)[number];

/** Today's own items and the unfinished ones from earlier days (an item shows once: a task due today but scheduled earlier is overdue). */
export function splitDesk(items: readonly ItemData[], today: string): { today: ItemData[]; overdue: ItemData[] } {
  const own = items.filter((i) => i.kind === "task" && i.id !== null);
  const overdue = own.filter((i) => i.day !== null && i.day < today && !i.done && i.status === "open" && (i.scheduled_on ?? i.day) < today);
  const seen = new Set(overdue.map((i) => i.id));
  const todays = own.filter((i) => i.day === today && !seen.has(i.id));
  return { today: dedupe(todays), overdue: dedupe(overdue) };
}

function dedupe(list: ItemData[]): ItemData[] {
  const seen = new Set<number>();
  return list.filter((i) => (seen.has(i.id!) ? false : (seen.add(i.id!), true)));
}

/** Open before finished; then timed by start, then heavier first, then as the server listed them. The focus item is left out (it sits above). */
export function sortToday(list: readonly ItemData[], focusId: number | null): ItemData[] {
  return list
    .map((item, n) => ({ item, n }))
    .filter(({ item }) => item.id !== focusId)
    .sort((a, b) => Number(a.item.status !== "open") - Number(b.item.status !== "open")
      || Number(a.item.start_min === null) - Number(b.item.start_min === null)
      || (a.item.start_min ?? 0) - (b.item.start_min ?? 0)
      || b.item.weight - a.item.weight
      || a.n - b.n)
    .map(({ item }) => item);
}

/** The POST body that brings a deleted item back as it was: text, stream, tags, notes, sub-tasks, weight, status, its day and time or its lane. */
export function restoreBody(item: ItemData): ItemCreate {
  const base: ItemCreate = {
    text: item.title,
    ...(item.stream ? { stream: item.stream } : {}),
    ...(item.products.length ? { products: item.products } : {}),
    ...(item.weight ? { weight: item.weight } : {}),
    ...(item.description ? { description: item.description } : {}),
    ...(item.checklist.length ? { checklist: item.checklist.map((l) => ({ text: l.text, done: l.done })) } : {}),
    ...(item.status === "done" || (item.status === "skipped" && !item.lane) ? { status: item.status } : {}),
  };
  const day = item.scheduled_on ?? item.day;
  if (!day && item.lane && item.lane !== "done") return { ...base, lane: item.lane };
  const timed = item.start_min !== null && item.end_min !== null && !item.all_day;
  return { ...base, day: day ?? undefined, ...(timed ? { start_min: item.start_min!, end_min: item.end_min! } : {}) };
}

export type Move = "today" | "tomorrow" | "week" | "someday" | "skip";

export const MOVE_LABEL: Record<Move, string> = { today: "Today", tomorrow: "Tomorrow", week: "This week", someday: "Someday", skip: "Skip" };

/** The PATCH a triage move sends, and the PATCH that undoes it (from the item as it was). Null when the move does not apply. */
export function movePatch(item: ItemData, move: Move, today: string): { patch: ItemPatch; undo: ItemPatch } | null {
  const from = item.scheduled_on ?? item.day;
  const back: ItemPatch = item.lane && !from ? { lane: item.lane as "now" | "next" | "backlog" } : item.lane ? { day: from! } : { lane: null, day: from! };
  switch (move) {
    case "today":
    case "tomorrow": {
      const day = move === "today" ? today : addDays(today, 1);
      if (from === day) return null;
      return { patch: { day }, undo: item.lane && !from ? back : { day: from! } };
    }
    case "week":
    case "someday": {
      const lane = move === "week" ? "now" : "backlog";
      if (item.lane === lane && !from) return null;
      return { patch: { lane }, undo: back };
    }
    case "skip":
      // A pipeline item cannot be skipped: it goes to Someday instead.
      return item.lane ? { patch: { lane: "backlog" }, undo: back } : { patch: { status: "skipped" }, undo: { status: item.status } };
  }
}

/** The next prayer after now (tomorrow's Fajr after Isha), with minutes to go. */
export function nextPrayer(day: ResolvedDay, nowMin: number): { name: string; at: number; inMin: number } | null {
  const list = Object.entries(day.prayers).map(([name, at]) => ({ name, at })).sort((a, b) => a.at - b.at);
  if (!list.length) return null;
  const next = list.find((p) => p.at > nowMin) ?? { ...list[0], at: list[0].at + 1440 };
  return { name: next.name[0].toUpperCase() + next.name.slice(1), at: next.at % 1440, inMin: next.at - nowMin };
}

/** "in 1h 05m" / "in 12m". */
export function countdown(min: number): string {
  const h = Math.floor(min / 60), m = min % 60;
  return h ? `in ${h}h ${String(m).padStart(2, "0")}m` : `in ${m}m`;
}

/** Evening: from Maghrib (or 18:00 when the schedule has none) until midnight, when the day's votes are due. */
export function isEvening(day: ResolvedDay | null, nowMin: number): boolean {
  const from = (day?.prayers as Record<string, number> | undefined)?.maghrib ?? 18 * 60;
  return nowMin >= from;
}
