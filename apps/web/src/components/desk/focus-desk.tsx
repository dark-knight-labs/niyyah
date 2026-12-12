import type { Tomorrow } from "@/components/desk/desk-sheets";
import { noonInTz, resolveDay, type VaultScheduleData } from "@/lib/routine";

/** Tomorrow's Fajr and its first block after Fajr, for the Clean Slate. Nulls when the schedule cannot say. */
export function tomorrowStart(schedule: VaultScheduleData, iso: string, tz: string, known: ReadonlySet<string>, list: { key: string; label: string }[]): Tomorrow {
  try {
    const day = resolveDay(schedule, noonInTz(iso, tz), known);
    const fajr = day.prayers.fajr ?? null;
    const first = [...day.blocks].sort((a, b) => a.startMin - b.startMin).find((b) => fajr === null || b.startMin >= fajr) ?? null;
    return { fajr, firstBlock: first ? { label: list.find((b) => b.key === first.block)?.label ?? first.block, start: first.startMin % 1440 } : null };
  } catch {
    return { fajr: null, firstBlock: null };
  }
}
