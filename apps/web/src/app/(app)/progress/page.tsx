"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LensPicker, VisualStudio } from "@/components/visuals/visual-studio";
import { CAPTURED_EVENT } from "@/hooks/use-desk-focus";
import { HabitWeeks } from "@/components/progress/habit-weeks";
import { WeeklyReport } from "@/components/progress/weekly-report";
import { DayDock } from "@/components/progress/day-dock";
import { StripChart } from "@/components/progress/strip-chart";
import { useAuth } from "@/hooks/use-auth";
import { useNow } from "@/hooks/use-now";
import { useBlocks } from "@/lib/blocks";
import { DayMap, GOOD_DAY_PCT, RANGES, Range, dayStreak, lastDays, logged, stats } from "@/lib/progress";
import { latestRhythm, periodDelta } from "@/lib/rhythm";
import { calendarPrefs } from "@/lib/calendar-prefs";
import { dateInTz } from "@/lib/routine";
import type { VaultScheduleData } from "@/lib/routine";
import { vaultApi } from "@/lib/vault-api";
import { resolveModeColor } from "@/lib/vault-constants";
import type { ProgressSummaryData } from "@/lib/vault-types";

const RANGE_KEY = "niyyah-progress-range";
const YEAR = 365;

/** Progress: every logged day on one time axis (stars per block, mode), with a range picker and the picked day's detail. */
export default function ProgressPage() {
  const { user } = useAuth(false);
  const [schedule, setSchedule] = useState<VaultScheduleData | null>(null);
  // An account without a schedule (GET /schedule is a 404) keeps the defaults: its zone and Sunday. The page never waits on this.
  useEffect(() => { vaultApi.schedule().then(setSchedule).catch(() => setSchedule(null)); }, []);
  const { tz, weekStart } = calendarPrefs(schedule, user?.timezone);
  return <Progress schedule={schedule} tz={tz} weekStart={weekStart} />;
}

function Progress({ tz, weekStart, schedule }: { tz: string; weekStart: number; schedule: VaultScheduleData | null }) {
  const [lens,setLens] = useState<"Rhythm"|"3D Orbit"|"Attention Flow"|"Backlog Treemap">("Rhythm");
  const blocks = useBlocks();
  const today = dateInTz(useNow(3_600_000), tz);
  const [map, setMap] = useState<DayMap>(new Map());
  const [summary, setSummary] = useState<ProgressSummaryData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [range, setRange] = useState<Range>(30);
  const [picked, setPicked] = useState<string | null>(null);

  useEffect(() => {
    try {
      const saved = Number(localStorage.getItem(RANGE_KEY));
      // eslint-disable-next-line react-hooks/set-state-in-effect
      if (RANGES.some(([r]) => r === saved)) setRange(saved as Range);
    } catch { /* default range */ }
  }, []);

  // One read for the whole page (days, rhythm, alignment, wins) instead of a request per month.
  const load = useCallback(async () => {
    setError(null);
    try {
      const data = await vaultApi.progressSummary(YEAR);
      setMap(new Map(data.days.map((d) => [d.date, d])));
      setSummary(data);
    } catch (err) {
      setError(err instanceof Error && err.message ? `Could not load progress: ${err.message}` : "Could not load progress. The API may be unreachable.");
    }
    setLoading(false);
  }, []);
  const prevDayRef = useRef<{ tz: string; today: string } | null>(null);
  useEffect(() => {
    const prev = prevDayRef.current;
    prevDayRef.current = { tz, today };
    // Fetch on initial mount or when the day rolls over within the same zone (not during initial fallback-UTC -> user-tz hydration).
    if (!prev || (prev.tz === tz && prev.today !== today)) void load();
  }, [tz, today, load]);
  useEffect(() => {
    window.addEventListener(CAPTURED_EVENT, load);
    return () => window.removeEventListener(CAPTURED_EVENT, load);
  }, [load]);

  const year = useMemo(() => lastDays(today, YEAR), [today]);
  const dates = useMemo(() => year.slice(-range), [year, range]);
  const selected = picked && dates.includes(picked) ? picked : today;
  const s = useMemo(() => stats(map, dates), [map, dates]);
  const streak = useMemo(() => dayStreak(map, year), [map, year]);
  const modes = useMemo(() => {
    const c: Record<string, number> = {};
    logged(map, dates).forEach((d) => { c[d.mode] = (c[d.mode] ?? 0) + 1; });
    return Object.entries(c).sort((a, b) => b[1] - a[1]);
  }, [map, dates]);
  const chartBlocks = blocks.list
    .filter((b) => b.counts_for_stars && (!b.archived || dates.some((d) => map.get(d)?.blocks[b.key] !== undefined)))
    .map((b) => ({ key: b.key, label: b.label, color: blocks.color(b.key) }));
  const todayDay = map.get(today);
  const rhythm = useMemo(() => new Map((summary?.rhythm ?? []).map((r) => [r.date, r])), [summary]);
  const alignment = useMemo(() => new Map((summary?.alignment ?? []).map((a) => [a.date, a])), [summary]);
  const wins = useMemo(() => new Map((summary?.wins ?? []).map((w) => [w.date, w])), [summary]);
  const rhythmNow = summary ? latestRhythm(summary.rhythm, selected) : null;
  const idx = dates.indexOf(selected);

  function pickRange(r: Range) {
    setRange(r);
    try { localStorage.setItem(RANGE_KEY, String(r)); } catch { /* still applies for this visit */ }
  }

  if (loading) return <div className="flex h-64 items-center justify-center"><div className="h-6 w-6 animate-spin rounded-full border-2 border-[var(--accent)] border-t-transparent" /></div>;

  const stat = (name: string, value: string, extra?: string) => (
    <span className="font-mono text-xs font-medium text-[var(--muted-foreground)]">{name} <b className="font-medium text-[var(--foreground)]">{value}</b>{extra}</span>
  );

  return (
    <div className="w-full">
      {error && <p role="alert" className="mb-3 rounded-xl border border-[var(--destructive)] bg-[var(--surface)] px-4 py-2 text-xs text-[var(--destructive)]">{error}</p>}
      <header className="mb-3.5 flex flex-wrap items-end justify-between gap-x-5 gap-y-2">
        <div>
          <p className="flex items-center gap-2 text-micro font-bold uppercase tracking-[0.09em] text-[var(--muted-foreground)]">
            <span className="pulse-dot h-[7px] w-[7px] rounded-none" style={{ background: todayDay ? resolveModeColor(todayDay.mode) : "var(--accent)" }} aria-hidden="true" />
            {todayDay ? `Today ${todayDay.total}/${todayDay.possible} · ${todayDay.pct}%` : "Today not logged yet"}
          </p>
          <h1 className="mt-0.5 font-serif text-[1.75rem] font-medium leading-tight">Progress</h1>
          <p className="text-sm text-[var(--muted-foreground)]">Every logged day: blocks, stars and modes. Pick a range, then a day for the detail.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Range">
          {RANGES.map(([r, label]) => (
            <button key={r} type="button" onClick={() => pickRange(r)} aria-pressed={range === r}
              className="min-h-8 rounded-lg border border-[var(--border)] px-3 text-xs font-semibold text-[var(--muted-foreground)] aria-pressed:border-[var(--foreground)] aria-pressed:bg-[var(--foreground)] aria-pressed:text-[var(--background)]">{label}</button>
          ))}
        </div>
      </header>

      <div className="mb-4 flex flex-wrap gap-x-6 gap-y-1.5 border-y border-[var(--border)] py-2">
        {rhythmNow !== null && stat("rhythm 14d", `${Math.round(rhythmNow * 100)}%`)}
        {stat("consistency", `${s.consistency}%`)}
        {stat("avg completion", `${s.pct}%`)}
        {stat("day streak", `${streak.cur}d`, ` (best ${streak.best}d)`)}
        {stat("stars", String(s.stars))}
        {stat("logged", `${s.n}/${dates.length}`)}
      </div>

      <LensPicker choices={["Rhythm","3D Orbit","Attention Flow","Backlog Treemap"] as const} value={lens} onChange={setLens} label="Visuals Studio"/>
      {lens !== "Rhythm" ? <VisualStudio lens={lens==="3D Orbit"?"Orbit":lens==="Backlog Treemap"?"Treemap":"Attention Flow"} schedule={schedule} today={today}/> : <>
      <StripChart map={map} dates={dates} blocks={chartBlocks} selected={selected} onSelect={setPicked} rhythm={summary ? rhythm : undefined} alignment={summary ? alignment : undefined}
        delta={summary ? periodDelta(summary.rhythm, selected).delta : null} />

      {modes.length > 0 && (
        <p className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-micro font-medium text-[var(--muted-foreground)]">
          <span className="font-sans font-bold uppercase tracking-[0.09em]">Modes</span>
          {modes.map(([m, c]) => <span key={m} className="inline-flex items-center gap-1.5"><i className="h-1.5 w-1.5 rounded-none" style={{ background: resolveModeColor(m) }} aria-hidden="true" />{m} <b className="font-medium text-[var(--foreground)]">{c}</b></span>)}
        </p>
      )}

      <DayDock date={selected} day={map.get(selected)} isToday={selected === today} wins={wins.get(selected)}
        canPrev={idx > 0} canNext={idx >= 0 && idx < dates.length - 1}
        onStep={(by) => setPicked(dates[Math.max(0, Math.min(dates.length - 1, idx + by))])} onToday={() => setPicked(null)} />
      <WeeklyReport today={today} weekStart={weekStart} />
      <HabitWeeks />
      <p className="mt-3 text-xs text-[var(--muted-foreground)]">A good day is {GOOD_DAY_PCT}% or more of the possible stars. Consistency is the share of logged days that were good. Rhythm is the 14-day average of each day&apos;s stars against its possible: off and minimal days are rest and never break it; the band marks 70 to 100%. Intentional is the share of finished items that served a stream.</p>
      </>}
    </div>
  );
}
