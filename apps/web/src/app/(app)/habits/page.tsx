"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { usePlanner } from "@/hooks/use-planner";
import { useBlocks } from "@/lib/blocks";
import { countsToday, gateExplain, gateLabel, habitStreak, lastDays, STAGE_LABEL, targetRate } from "@/lib/habit";
import { HabitWeeksTable } from "@/components/progress/habit-weeks";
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

/** The last 7 days as dots, today last and ringed (PO-4): filled for done, tinted for the minimum, outlined when not checked. */
function DayDots({ h, today }: { h: HabitData; today: string }) {
  const days = lastDays(h, today);
  const checked = days.filter((d) => d.level !== null).length;
  return (
    <span role="img" aria-label={`${h.name}: ${checked} of the last 7 days checked`} data-day-dots={checked} className="hidden items-center gap-[3px] sm:flex">
      {days.map((d) => (
        <span key={d.day} title={`${d.day}${d.level ? `: ${d.level}` : ""}`} data-level={d.level ?? "none"}
          className={`h-2 w-2 border ${d.today ? "outline outline-1 outline-offset-1 outline-[var(--foreground)]" : ""} ${d.level === "done" ? "border-[var(--accent)] bg-[var(--accent)]" : d.level === "min" ? "border-[var(--warn)] bg-[var(--warn-light)]" : "border-[var(--control-border)]"}`} />
      ))}
    </span>
  );
}

/** "12d · best 30d" (days for a daily habit, weeks at the target for the rest). */
function streakText(h: HabitData): ReturnType<typeof habitStreak> & { text: string; title: string } {
  const s = habitStreak(h);
  const unit = s.unit === "d" ? "days in a row" : "weeks in a row at the weekly target";
  return { ...s, text: `${s.current}${s.unit} · best ${s.best}${s.unit}`, title: `Streak: ${s.current} ${unit}; best ${s.best} in the last 12 weeks` };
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
                  const streak = streakText(h);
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

                      <DayDots h={h} today={data.today} />
                      {h.stage === "installing" && (
                        <span className="mono hidden border border-[var(--accent)] px-1.5 py-0.5 text-[var(--accent)] sm:inline" title={gateExplain(h)} data-gate-label="">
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
                      <span className="mono w-10 text-right tabular-nums text-[var(--muted-foreground)]" title={streak.title} data-habit-streak="">
                        {off ? "rest" : streak.current ? `${streak.current}${streak.unit}` : "·"}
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
 * PO-4: the last 12 weeks on the Habits page itself (the grid Progress shows), with each habit's streak, its 4-week target rate and
 * where it stands against its gate, and one line that says what the gate is.
 */
function Consistency({ habits }: { habits: HabitData[] }) {
  return (
    <div className="mb-6">
      <HabitWeeksTable habits={habits} label="Habit consistency" title="Consistency · last 12 weeks" tailWidth="minmax(15rem,auto)"
        tail={(h) => {
          const streak = streakText(h);
          const rate = targetRate(h);
          return (
            <span className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-xs tabular-nums text-[var(--muted-foreground)] md:justify-end">
              <span title={streak.title} data-habit-streak="">{streak.text}</span>
              <span title="Share of the weekly target met over the last 4 finished weeks" data-habit-rate="">{rate === null ? "4-wk rate: new" : `4-wk rate: ${rate}%`}</span>
              <span title={gateExplain(h)} data-gate-label="" className={`mono ${h.stage === "installing" ? "text-[var(--accent)]" : ""}`}>
                {h.stage === "installing" ? gateLabel(h) : STAGE_LABEL[h.stage]}
              </span>
            </span>
          );
        }} />
      <p className="mt-2 text-xs text-[var(--muted-foreground)]" data-testid="habit-gate-note">
        The gate: a week counts when it reaches the habit&apos;s share of its weekly target (80% unless you set another). An Installing habit
        moves On Rails after its gate weeks in a row (8 unless set), so &ldquo;Week 3 of 8&rdquo; is three good weeks in a row. Hover a label for the habit&apos;s own numbers.
      </p>
    </div>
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
          {live.length > 0 && <Consistency habits={live} />}
          <section id="habits-board" aria-label="Habits" className="border border-[var(--border)] bg-[var(--surface)]">
            <HabitBoard data={habits} streams={streams} busy={busy} runHabits={runHabits} picked={habitPick} onPick={setHabitPick} />
          </section>
        </>
      ) : !problem && <Spinner />}
    </div>
  );
}
