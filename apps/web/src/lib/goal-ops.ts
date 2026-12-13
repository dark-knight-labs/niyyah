/**
 * Pure edits of a stream's quarter goal lines (PO-OWNER-1), shared by the Goal Inspector and the Matrix/Cards row controls.
 * Every edit keeps each line's id, text, done and product; the caller writes the result with `vaultApi.setPlanGoals`.
 */
import { nextQuarter } from "@/lib/plan-v3";
import type { ChecklistItemData, ChecklistLine } from "@/lib/vault-types";

/** The lines as sent back to the API: id, text, done, and the product only when there is one. */
export function asLines(list: readonly ChecklistItemData[]): ChecklistLine[] {
  return list.map((l) => ({ id: l.id, text: l.text, done: l.done, ...(l.product ? { product: l.product } : {}) }));
}

/** The goal one step up or down in its quarter, or null when it is already at that end (or not there). */
export function reorderGoal(lines: readonly ChecklistLine[], id: string, direction: "up" | "down"): ChecklistLine[] | null {
  const at = lines.findIndex((l) => l.id === id);
  const to = direction === "up" ? at - 1 : at + 1;
  if (at < 0 || to < 0 || to >= lines.length) return null;
  const next = [...lines];
  [next[at], next[to]] = [next[to], next[at]];
  return next;
}

/** Two goals trade places (a Matrix product row moves a goal past its visible neighbour, which may not be adjacent in the quarter). */
export function swapGoals(lines: readonly ChecklistLine[], a: string, b: string): ChecklistLine[] | null {
  const i = lines.findIndex((l) => l.id === a), j = lines.findIndex((l) => l.id === b);
  if (i < 0 || j < 0 || i === j) return null;
  const next = [...lines];
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}

/** One goal changed in place (text, done or product); a null product makes it stream-level. */
export function patchGoal(lines: readonly ChecklistLine[], id: string, change: { text?: string; done?: boolean; product?: string | null }): ChecklistLine[] {
  return lines.map((l) => {
    if (l.id !== id) return l;
    const { product, ...rest } = { ...l, ...change };
    return { ...rest, ...(product ? { product } : {}) };
  });
}

export const removeGoal = (lines: readonly ChecklistLine[], id: string): ChecklistLine[] => lines.filter((l) => l.id !== id);

/**
 * Move a goal from one quarter's lines to the end of another's, the same line (id, text, done, product). Null when the goal is not
 * in `from` or the quarters are the same. Write `to` first, then `from`, so a failed second write leaves a copy, never a loss.
 */
export function moveGoal(from: readonly ChecklistLine[], to: readonly ChecklistLine[], id: string): { from: ChecklistLine[]; to: ChecklistLine[] } | null {
  const line = from.find((l) => l.id === id);
  if (!line || from === to) return null;
  return { from: removeGoal(from, id), to: [...to.filter((l) => l.id !== id), line] };
}

/** The quarters a goal can move to: the current one and the next `ahead` (default 3), plus any later quarter already in use, in order. */
export function goalQuarters(current: string, listed: readonly string[] = [], ahead = 3): string[] {
  const out = [current];
  for (let k = 0; k < ahead; k++) out.push(nextQuarter(out[out.length - 1]));
  return [...new Set([...out, ...listed.filter((q) => q >= current)])].sort();
}

/** The "YYYY-MM" months a milestone can be set to from the Goal Inspector: the goal's quarter (or, for this quarter, from this month)
 * and the 12 months after this one, no duplicates, in order. */
export function goalMonths(thisMonth: string, goalQuarter: string): string[] {
  const add = (m: string, k: number) => {
    const n = Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7)) - 1 + k;
    return `${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, "0")}`;
  };
  const first = `${goalQuarter.slice(0, 4)}-${String((Number(goalQuarter.slice(-1)) - 1) * 3 + 1).padStart(2, "0")}`;
  const ofQuarter = [0, 1, 2].map((k) => add(first, k)).filter((m) => m >= thisMonth);
  const rolling = Array.from({ length: 12 }, (_, k) => add(thisMonth, k));
  return [...new Set([...ofQuarter, ...rolling])].sort();
}

/** The React key of a selection: a new key remounts the inspector, so no draft of the last selection survives a switch. */
export function selKey(sel: { kind: "item"; stream: string; line: number } | { kind: "note"; stream: string; key: string } | { kind: "goal"; stream: string; quarter: string; id: string } | null): string {
  if (!sel) return "none";
  if (sel.kind === "item") return `item:${sel.stream}:${sel.line}`;
  if (sel.kind === "note") return `note:${sel.stream}:${sel.key}`;
  return `goal:${sel.stream}:${sel.quarter}:${sel.id}`;
}
