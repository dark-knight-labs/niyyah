"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { usePlanner } from "@/hooks/use-planner";
import { useBlocks } from "@/lib/blocks";
import { countsToday, gateLabel } from "@/lib/habit";
import { HabitBoard } from "@/components/planner/habit-board";
import { Notice, PageTitle, Spinner } from "@/components/planner/page-title";
import { vaultApi } from "@/lib/vault-api";
import type { HabitData, HabitLevel, HabitsData } from "@/lib/vault-types";

const BACK_DAYS = 6;

function shiftDay(day: string, back: number): string {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - back);
  return d.toISOString().slice(0, 10);
}

/**
 * Today's Habit Check-In Strip at the top of /habits:
 * 1-click Done / Min check-in with daily progress counter, hairline progress meter,
 * block grouping, and 6-day lookback — directly synced with the Installing / On Rails / Watching board below.
 */
function TodayCheckInStrip({
  data,
  busy,
  runHabits,
}: {
  data: HabitsData;
  busy: boolean;
  runHabits: (action: () => Promise<HabitsData>) => Promise<boolean>;
}) {
  const blocks = useBlocks();
  const [back, setBack] = useState(0);
  const day = shiftDay(data.today, back);
  const isToday = back === 0;
  const live = data.habits
    .filter((h) => h.stage !== "retired")
    .map((h) => (isToday ? h : { ...h, today: h.days[day] ?? null }));

  const groups = [...blocks.list.map((b) => b.key), ...live.map((h) => h.block)]
    .filter((k, i, all) => all.indexOf(k) === i)
    .map((key) => ({ key, habits: live.filter((h) => h.block === key) }))
    .filter((g) => g.habits.length > 0);

  const due = live.filter(countsToday);
  const doneCount = due.filter((h) => h.today !== null).length;
  const pct = due.length > 0 ? Math.round((100 * doneCount) / due.length) : 0;

  const check = (h: HabitData, level: HabitLevel | null) =>
    void runHabits(() => vaultApi.checkHabit(h.id, day, level));

  return (
    <section
      aria-label="Today's check-in"
      data-testid="habits-today-strip"
      className="mb-6 border border-[var(--border)] bg-[var(--surface)]"
    >
      <div className="relative flex min-h-11 flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] px-4 py-2">
        <div className="flex items-center gap-3">
          <h2 className="mono text-[var(--foreground)]">Today&apos;s check-in</h2>
          <span className="font-mono text-xs tabular-nums text-[var(--muted-foreground)]" data-testid="habits-progress-count">
            {doneCount} of {due.length}
          </span>
        </div>
        <span className="mono flex items-center gap-2 tabular-nums text-[var(--muted-foreground)]">
          <button
            type="button"
            aria-label="Previous day"
            disabled={back >= BACK_DAYS}
            onClick={() => setBack((b) => Math.min(BACK_DAYS, b + 1))}
            className="px-1.5 hover:text-[var(--foreground)] disabled:opacity-30"
          >
            ‹
          </button>
          <span className="text-[var(--foreground)]">{isToday ? "Today" : day}</span>
          <button
            type="button"
            aria-label="Next day"
            disabled={isToday}
            onClick={() => setBack((b) => Math.max(0, b - 1))}
            className="px-1.5 hover:text-[var(--foreground)] disabled:opacity-30"
          >
            ›
          </button>
        </span>
        <span className="pointer-events-none absolute inset-x-0 bottom-0 h-[2px] bg-[var(--muted)]" aria-hidden="true">
          <span
            className="absolute inset-y-0 left-0 bg-[var(--accent)] transition-[width] duration-300 motion-reduce:transition-none"
            style={{ width: `${pct}%` }}
          />
        </span>
      </div>

      {live.length === 0 ? (
        <p className="px-4 py-4 text-small text-[var(--muted-foreground)]">
          No active habits yet. Capture a new one on <Link href="/plan" className="underline">Plan</Link>.
        </p>
      ) : (
        <div>
          {groups.map(({ key, habits }) => {
            const color = blocks.color(key);
            return (
              <div key={key} className="border-b border-[var(--border)] last:border-b-0">
                <div className="flex min-h-8 items-center gap-2 bg-[var(--muted)] px-4">
                  <span className="h-2 w-2 shrink-0" style={{ background: color }} aria-hidden="true" />
                  <span className="mono text-[var(--foreground)]">{blocks.label(key)}</span>
                </div>
                {habits.map((h) => {
                  const off = !countsToday(h);
                  return (
                    <div
                      key={h.id}
                      data-habit-checkin={h.id}
                      className="flex min-h-11 items-center gap-3 border-t border-[var(--border)] px-4 first:border-t-0"
                    >
                      <button
                        type="button"
                        disabled={busy}
                        aria-pressed={h.today === "done"}
                        aria-label={h.today === "done" ? `Uncheck ${h.name}` : `Check ${h.name}`}
                        onClick={() => check(h, h.today === "done" ? null : "done")}
                        className="grid h-6 w-6 shrink-0 place-items-center"
                      >
                        <span
                          className={`grid h-4 w-4 place-items-center border text-micro leading-none ${
                            h.today === "done"
                              ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                              : h.today === "min"
                                ? "border-[var(--warn)] bg-[var(--warn-light)] text-[var(--foreground)]"
                                : "border-[var(--control-border)] bg-[var(--surface)]"
                          }`}
                        >
                          {h.today === "done" ? "✓" : h.today === "min" ? "–" : ""}
                        </span>
                      </button>

                      <div className={`min-w-0 flex-1 text-small ${h.today ? "text-[var(--muted-foreground)] line-through" : ""}`}>
                        <span className="font-medium">{h.name}</span>
                        {(h.anchor || h.minimum || h.per_week < 7) && (
                          <span className="block text-xs text-[var(--muted-foreground)] no-underline">
                            {[h.anchor, h.per_week < 7 ? `${h.per_week} a week` : "", h.minimum ? `min: ${h.minimum}` : ""]
                              .filter(Boolean)
                              .join(" · ")}
                          </span>
                        )}
                      </div>

                      {h.stage === "installing" && (
                        <span className="mono hidden border border-[var(--accent)] px-1.5 py-0.5 text-[var(--accent)] sm:inline">
                          {gateLabel(h)}
                        </span>
                      )}
                      {h.tripwire === "fired" && (
                        <span className="mono border border-[var(--destructive)] px-1.5 py-0.5 text-[var(--destructive)]">
                          Tripwire
                        </span>
                      )}
                      {!h.today && h.minimum && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => check(h, "min")}
                          title="Count the minimum version"
                          aria-label={`Min: ${h.name}`}
                          className="mono border border-[var(--control-border)] px-1.5 py-0.5 text-[var(--muted-foreground)] hover:border-[var(--warn)] hover:text-[var(--warn)] disabled:opacity-40"
                        >
                          Min
                        </button>
                      )}
                      <span className="mono w-10 text-right tabular-nums text-[var(--muted-foreground)]">
                        {off ? "rest" : h.streak ? `${h.streak}d` : "·"}
                      </span>
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

/**
 * Habits (/habits): the ONE dedicated home for all Habits —
 * Today's Habit Check-In Strip right at the top, followed by the Installing / On Rails / Watching board.
 */
export default function HabitsPage() {
  const { loading, owner, streams } = usePlanner();
  const [habits, setHabits] = useState<HabitsData | null>(null);
  const [habitPick, setHabitPick] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (owner) vaultApi.habits().then(setHabits).catch(() => setProblem("Could not load the habits."));
  }, [owner]);

  /** Habit writes answer with the whole habit list, so both the check-in strip and board stay in sync. */
  async function runHabits(action: () => Promise<HabitsData>): Promise<boolean> {
    setProblem(null);
    setBusy(true);
    try {
      setHabits(await action());
      return true;
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "Could not save");
      return false;
    } finally {
      setBusy(false);
    }
  }

  if (loading) return <Spinner />;
  if (!owner) return <Notice>Sign in to view your habits.</Notice>;

  const live = habits?.habits.filter((h) => h.stage !== "retired") ?? [];
  const installing = live.filter((h) => h.stage === "installing").length;
  const rails = live.filter((h) => h.stage === "rails").length;
  const due = live.filter(countsToday);
  const doneToday = due.filter((h) => h.today !== null).length;

  return (
    <div className="mx-auto w-full max-w-[68rem]">
      <PageTitle
        eyebrow={`Habits · ${doneToday}/${due.length} today · ${installing} installing · ${rails} on rails`}
        title="Habits"
        sub={
          <>
            Check off today&apos;s habits above or manage Installing, On Rails, and Watching below. Capture a new habit on{" "}
            <Link href="/plan" className="underline">Plan</Link>.
          </>
        }
      />
      {problem && (
        <p role="alert" className="mb-4 border border-[var(--destructive)] px-4 py-2 text-xs text-[var(--destructive)]">
          {problem}
        </p>
      )}
      {habits ? (
        <>
          <TodayCheckInStrip data={habits} busy={busy} runHabits={runHabits} />
          <section id="habits-board" aria-label="Habits" className="border border-[var(--border)] bg-[var(--surface)]">
            <HabitBoard data={habits} streams={streams} busy={busy} runHabits={runHabits} picked={habitPick} onPick={setHabitPick} />
          </section>
        </>
      ) : !problem && <Spinner />}
    </div>
  );
}
