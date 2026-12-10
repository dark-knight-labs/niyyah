"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ApiError } from "@/lib/api-client";
import { useBlocks } from "@/lib/blocks";
import { isAuthenticated } from "@/lib/auth";
import { vaultApi } from "@/lib/vault-api";
import { GoogleStatusData, QuarterData, VaultGoalsData, PipelinesData, VaultObjectivesData, VaultDayData, VaultEventsData, HabitsData } from "@/lib/vault-types";
import { dateInTz, hasLocation, nowMinutes, resolveDay, VaultScheduleData } from "@/lib/routine";
import { useAuth } from "@/hooks/use-auth";
import { useNow } from "@/hooks/use-now";
import { resolveTz } from "@/lib/timezone";
import { currentBlock } from "@/lib/ring";
import { TopBar } from "@/components/routine/top-bar";
import { DayPreview } from "@/components/routine/day-preview";
import { ThisWeek } from "@/components/routine/this-week";
import { HabitsPanel } from "@/components/routine/habits-panel";
import { useWeek } from "@/components/routine/week-calendar";
import { CalendarView } from "@/components/calendar/calendar-view";
import { FocusDesk } from "@/components/desk/focus-desk";
import { PageSlot } from "@/components/page-slot";
import { useHotkeys } from "@/hooks/use-hotkeys";
import { CAPTURED_EVENT } from "@/hooks/use-desk-focus";
import { usePref } from "@/hooks/use-pref";
import { DESK_MODE_KEY, DESK_MODES, type DeskMode } from "@/lib/desk";
import { toMeta } from "@/lib/streams";

const REFRESH_MS = 60_000;

/** Focus (the quiet desk, the default) or Calendar (the full multi-view calendar): one click, `d` on the desk, `f` back from the calendar. */
function DeskModeSwitch({ mode, onMode }: { mode: DeskMode; onMode: (m: DeskMode) => void }) {
  return (
    <div role="group" aria-label="Overview mode" data-testid="desk-mode" className="flex h-full items-stretch">
      {DESK_MODES.map((m) => (
        <button key={m} type="button" aria-pressed={mode === m} onClick={() => onMode(m)} title={m === "focus" ? "Focus desk (f)" : "Full calendar (d)"}
          aria-label={m === "focus" ? "Show Focus desk" : "Show full Calendar"}
          className="mono flex min-h-9 items-center px-3 text-[var(--muted-foreground)] hover:text-[var(--foreground)] aria-pressed:text-[var(--foreground)] aria-pressed:shadow-[inset_0_-2px_0_var(--accent)]">
          {m === "focus" ? "Focus" : "Calendar"}
        </button>
      ))}
    </div>
  );
}

/** Overview, the home page: the Quiet Focus Desk by default (capture, clock, focus, today, rollover, drawers), or the full calendar with the day's clock, lists, habits and votes. */
export default function OverviewPage() {
  const { user } = useAuth(false);
  const blocks = useBlocks();
  const [schedule, setSchedule] = useState<VaultScheduleData | null>(null);
  const [today, setToday] = useState<VaultDayData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [canEdit, setCanEdit] = useState(false);
  const [events, setEvents] = useState<VaultEventsData | null>(null);
  const [google, setGoogle] = useState<GoogleStatusData | null>(null);
  // Back from Google's consent screen: say how it went (a spinner renders first, so no hydration mismatch).
  const [calendarNote] = useState<string | null>(() => {
    const result = typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("calendar");
    if (!result) return null;
    return result === "connected" ? "Google Calendar connected." : "Could not connect Google Calendar. Try again.";
  });
  const [goals, setGoals] = useState<VaultGoalsData | null>(null);
  const [quarter, setQuarter] = useState<QuarterData | null>(null);
  const [pipelines, setPipelines] = useState<PipelinesData | null>(null);
  const [objectives, setObjectives] = useState<VaultObjectivesData | null>(null);
  const [habits, setHabits] = useState<HabitsData | null>(null);
  const [habitsFailed, setHabitsFailed] = useState(false);
  const [calendarKey, setCalendarKey] = useState(0);
  /** The left sidebar (clock, now, this week); hidden, the calendar takes the full width. */
  const [sidebar, setSidebar] = useState(true);
  const now = useNow(30_000);
  const dayToday = schedule ? dateInTz(now, resolveTz(schedule.meta.tz, user?.timezone)) : null;
  const streams = useMemo(() => quarter?.streams.map(toMeta) ?? [], [quarter]);
  const [mode, setMode] = usePref<DeskMode>(DESK_MODE_KEY, "focus", DESK_MODES);
  // The week grid is only read while the calendar is shown; the desk reads today's items itself.
  const week = useWeek(canEdit && mode === "calendar" ? dayToday : null, calendarKey, schedule?.meta.week_start);
  useHotkeys(mode === "calendar" ? { f: () => setMode("focus") } : {});

  const load = useCallback(() => {
    vaultApi
      .schedule()
      .then((s) => {
        setSchedule(s);
        setError(null);
      })
      .catch((err: unknown) => {
        setError(
          err instanceof Error && (err as ApiError).status === 404
            ? "Set up your schedule in Settings."
            : "Could not load the schedule — the API may be unreachable.",
        );
      })
      .finally(() => setLoading(false));

    // Mode is private decoration: only fetched with a session. 404 just means
    // no day logged yet.
    if (isAuthenticated()) {
      vaultApi.today().then(setToday).catch(() => setToday(null));
      vaultApi.editAccess().then((a) => setCanEdit(a.allowed)).catch(() => setCanEdit(false));
    }
  }, []);

  useEffect(() => {
    load();
    const id = setInterval(load, REFRESH_MS);
    return () => clearInterval(id);
  }, [load]);

  const knownBlocks = useMemo(() => new Set(blocks.list.map((b) => b.key)), [blocks.list]);
  const needsLocation = !!schedule && !hasLocation(schedule.meta);
  const resolved = useMemo(() => {
    if (!schedule || needsLocation) return null;
    try {
      return { day: resolveDay(schedule, now, knownBlocks), failure: null };
    } catch (err) {
      return { day: null, failure: (err as Error).message };
    }
  }, [schedule, needsLocation, now, knownBlocks]);

  // Tasks and weekly objectives are private note text: only the owner's session can read them.
  const dayKey = schedule ? dateInTz(now, resolveTz(schedule.meta.tz, user?.timezone)) : null;
  // The calendar (today's events, Google status, the week grid) is slow, since it reads outside calendars; the rest is local and fast.
  // Edits to a pipeline, goal or task reload only the planner, so they never repeat the calendar fetch.
  const loadPlanner = useCallback(() => {
    if (!canEdit || !dayKey) return;
    vaultApi.goals().then(setGoals).catch(() => setGoals(null));
    vaultApi.quarter().then(setQuarter).catch(() => setQuarter(null));
    vaultApi.pipelines().then(setPipelines).catch(() => setPipelines(null));
    vaultApi.objectives().then(setObjectives).catch(() => setObjectives(null));
    vaultApi.habits().then((h) => { setHabits(h); setHabitsFailed(false); }).catch(() => { setHabits(null); setHabitsFailed(true); });
    vaultApi.today().then(setToday).catch(() => setToday(null));
  }, [canEdit, dayKey]);
  const loadToday = useCallback(() => {
    if (!canEdit || !dayKey) return;
    vaultApi.events(dayKey).then(setEvents).catch(() => setEvents(null));
  }, [canEdit, dayKey]);
  const loadCalendar = useCallback(() => {
    if (!canEdit || !dayKey) return;
    loadToday();
    setCalendarKey((k) => k + 1);
    vaultApi.googleStatus().then(setGoogle).catch(() => setGoogle(null));
  }, [canEdit, dayKey, loadToday]);
  const loadPrivate = useCallback(() => { loadPlanner(); loadCalendar(); }, [loadPlanner, loadCalendar]);

  // A quick capture (c / Cmd+K) while the calendar is shown: the week grid, today's events and the plan show it at once.
  // (The Focus desk listens itself and reloads its list and the plan.)
  useEffect(() => {
    if (mode !== "calendar") return;
    const onCaptured = () => { loadPlanner(); loadToday(); setCalendarKey((k) => k + 1); };
    window.addEventListener(CAPTURED_EVENT, onCaptured);
    return () => window.removeEventListener(CAPTURED_EVENT, onCaptured);
  }, [mode, loadPlanner, loadToday]);

  // Drop the ?calendar= param so a reload does not repeat the note.
  useEffect(() => {
    if (new URLSearchParams(window.location.search).has("calendar")) window.history.replaceState(null, "", window.location.pathname);
  }, []);

  useEffect(() => {
    loadPrivate();
    const id = setInterval(loadPrivate, REFRESH_MS);
    return () => clearInterval(id);
  }, [loadPrivate]);

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="w-6 h-6 border-2 border-[var(--accent)] border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  const problems = [
    ...(error ? [error] : []),
    ...(schedule?.errors ?? []),
    ...(resolved?.failure ? [resolved.failure] : []),
    ...(resolved?.day?.warnings ?? []),
  ];

  const tz = resolveTz(schedule?.meta.tz, user?.timezone);
  const dateLabel = schedule
    ? new Intl.DateTimeFormat("en-GB", { timeZone: tz, weekday: "short", day: "numeric", month: "short" }).format(now)
    : "";
  const day = resolved?.day ?? null;
  const nowMin = schedule ? nowMinutes(now, tz) : 0;
  const block = day ? currentBlock(day, nowMin) : undefined;
  const owner = canEdit && !!dayKey && !!day;
  return (
    <div className="w-full">
      {problems.length > 0 && (
        <div className="mb-4 space-y-0.5 border border-[var(--destructive)] bg-[var(--surface)] px-4 py-2 text-xs text-[var(--destructive)]">
          {problems.map((p) => (
            <p key={p}>{p}</p>
          ))}
        </div>
      )}
      {calendarNote && <p role="status" className="mb-4 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-xs">{calendarNote}</p>}
      {needsLocation && (
        <div className="mx-auto max-w-xl rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6 text-center">
          <h2 className="font-serif text-xl">Set your location</h2>
          <p className="mt-2 text-sm text-[var(--muted-foreground)]">Prayer times anchor your clock. Add your city and calculation method in Settings.</p>
          <Link href="/settings" className="mt-4 inline-block rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--accent-fg)]">Open Settings</Link>
        </div>
      )}
      {schedule && day && (
        <>
          {!owner && <TopBar dateLabel={dateLabel} city={schedule.meta.city} editDay={null} today={today} onSaved={setToday} />}
          {owner && mode === "focus" ? (
            <>
              <PageSlot><DeskModeSwitch mode={mode} onMode={setMode} /></PageSlot>
              <FocusDesk schedule={schedule} day={day} dayKey={dayKey!} nowMin={nowMin} dateLabel={dateLabel} events={events?.events} today={today} onToday={setToday}
                habits={habits} habitsState={habits ? "ready" : habitsFailed ? "error" : "loading"} onHabits={setHabits} currentBlock={block?.block}
                quarter={quarter} pipelines={pipelines} objectives={objectives} onPlanChanged={loadPlanner} onCalendar={() => setMode("calendar")} />
            </>
          ) : owner ? (
            <>
              <div className={`mb-5 grid gap-4 md:items-start ${sidebar ? "xl:grid-cols-[minmax(0,min(27rem,23.1%))_minmax(0,1fr)]" : ""}`}>
                <div className={`mx-auto w-full max-w-lg xl:max-w-none ${sidebar ? "" : "hidden"}`}>
                  <DayPreview schedule={schedule} known={knownBlocks} today={dayKey} todayDay={day} nowMin={nowMin} todayEvents={events?.events} canEdit />
                  {/* Mode and stars under the clock; while the sidebar is hidden they move into the calendar bar (barExtra). */}
                  <div className="mt-2"><TopBar look="row" dateLabel={dateLabel} city={schedule.meta.city} editDay={dayKey} today={today} onSaved={setToday} /></div>
                  <div className="mt-4"><ThisWeek quarter={quarter} objectives={objectives} pipelines={pipelines} week={week} goals={goals?.items ?? null} onChanged={() => { loadPlanner(); setCalendarKey((k) => k + 1); }} onTick={async (id, done) => setGoals(await vaultApi.tickGoalItem(id, done))} /></div>
                </div>
                <section aria-label="Calendar" className="min-w-0">
                  <CalendarView week={week} schedule={schedule} today={dayKey} nowMin={nowMin} streams={streams} google={google}
                    sidebar={sidebar} onSidebar={() => setSidebar((v) => !v)} onChanged={loadPlanner} onEventsChanged={loadToday}
                    barExtra={<>
                      <DeskModeSwitch mode={mode} onMode={setMode} />
                      {!sidebar && <TopBar look="bar" dateLabel={dateLabel} city={schedule.meta.city} editDay={dayKey} today={today} onSaved={setToday} />}
                    </>} />
                </section>
              </div>
              <div className="mb-5"><HabitsPanel day={dayKey} current={block?.block} data={habits ?? { today: dayKey, installing_limit: 0, habits: [] }} today={today} onData={setHabits} onVoted={setToday} habitsState={habits ? "ready" : habitsFailed ? "error" : "loading"} /></div>
            </>
          ) : (
            <div className="mx-auto max-w-xl">
              <DayPreview schedule={schedule} known={knownBlocks} today={dayKey!} todayDay={day} nowMin={nowMin} canEdit={false} />
            </div>
          )}
        </>
      )}
    </div>
  );
}
