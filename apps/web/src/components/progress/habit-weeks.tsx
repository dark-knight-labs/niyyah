"use client";

import { type CSSProperties, type ReactNode, useEffect, useState } from "react";
import { STAGE_LABEL } from "@/lib/habit";
import { useBlocks } from "@/lib/blocks";
import { vaultApi } from "@/lib/vault-api";
import type { HabitData, HabitsData } from "@/lib/vault-types";

/** The legend in words every skin can keep (PO-4): the fill is the skin's accent, so it never names a colour. */
export const WEEKS_LEGEND = "Days checked per week. Filled: reached the gate · tinted: some days · outlined: none · faint: before the habit began.";

/** The day after a week of `start` ends. */
const weekEnd = (start: string) => {
  const d = new Date(`${start}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 6);
  return d.toISOString().slice(0, 10);
};

/** A week box's state against the habit's gate; an empty week that ended before the habit began is not a miss. */
export const weekGate = (h: Pick<HabitData, "gate_pct" | "started_on">, w: HabitData["weeks"][number]): "met" | "some" | "none" | "before" =>
  w.pct >= h.gate_pct ? "met" : w.count > 0 ? "some" : weekEnd(w.start) < h.started_on ? "before" : "none";

const CELL: Record<ReturnType<typeof weekGate>, string> = {
  met: "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]",
  some: "border-[var(--warn)] bg-[var(--warn-light)] text-[var(--warn)]",
  none: "border-[var(--rule)] text-[var(--muted-foreground)]",
  before: "border-dotted border-[var(--rule)] text-transparent opacity-50",
};

/** One habit's last 12 weeks: a box per week with the days checked, filled when the week reached the gate. */
export function WeekCells({ h }: { h: HabitData }) {
  return (
    <div className="grid grid-cols-12 gap-[3px]" role="list" aria-label={`${h.name}, last 12 weeks`}>
      {h.weeks.map((w) => {
        const gate = weekGate(h, w);
        return (
          <div key={w.start} role="listitem" data-week-gate={gate}
            title={gate === "before" ? `Week of ${w.start}: before the habit began` : `Week of ${w.start}: ${w.count} of ${h.per_week} day${h.per_week === 1 ? "" : "s"}${gate === "met" ? " · reached the gate" : ""}${w.current ? " · this week" : ""}`}
            className={`mono grid h-6 place-items-center border tabular-nums ${w.current ? "border-dashed" : ""} ${CELL[gate]}`}>{gate === "before" ? "" : w.count}</div>
        );
      })}
    </div>
  );
}

/** Rows of habits with their 12 weeks and a right-hand column the page fills (the stage on Progress; streaks and the gate on Habits). */
export function HabitWeeksTable({ habits, label, title, tail, tailWidth = "5.5rem" }: {
  habits: HabitData[]; label: string; title: ReactNode; tail: (h: HabitData) => ReactNode; tailWidth?: string;
}) {
  const blocks = useBlocks();
  return (
    <section aria-label={label} className="border border-[var(--border)] bg-[var(--surface)]">
      <h2 className="mono flex min-h-11 flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-[var(--border)] px-4 py-2 text-[var(--muted-foreground)]">
        <span>{title}</span><span className="text-xs font-normal normal-case tracking-normal max-sm:hidden" data-testid="habit-weeks-legend">{WEEKS_LEGEND}</span>
      </h2>
      {habits.map((h) => (
        <div key={h.id} data-habit-weeks={h.id} className="grid items-center gap-x-4 gap-y-1.5 border-b border-[var(--border)] px-4 py-2.5 last:border-b-0 md:grid-cols-[minmax(0,14rem)_minmax(0,1fr)_var(--tail)]"
          style={{ "--tail": tailWidth } as CSSProperties}>
          <span className="flex min-w-0 items-center gap-2 text-small font-medium">
            <span className="h-2 w-2 shrink-0" style={{ background: blocks.color(h.block) }} aria-hidden="true" />
            <span className="truncate">{h.name}</span>
          </span>
          <WeekCells h={h} />
          {tail(h)}
        </div>
      ))}
    </section>
  );
}

/** Progress: every live habit's last 12 weeks with its stage. */
export function HabitWeeks() {
  const [data, setData] = useState<HabitsData | null>(null);
  useEffect(() => { vaultApi.habits().then(setData).catch(() => setData(null)); }, []);
  const habits = data?.habits.filter((h) => h.stage !== "retired") ?? [];
  if (habits.length === 0) return null;
  return (
    <div className="mt-6">
      <HabitWeeksTable habits={habits} label="Habits" title="Habits · last 12 weeks"
        tail={(h) => <span className="mono text-right text-[var(--muted-foreground)]">{STAGE_LABEL[h.stage]}</span>} />
    </div>
  );
}
