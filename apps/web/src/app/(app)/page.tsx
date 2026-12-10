"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ApiError } from "@/lib/api-client";
import { useBlocks } from "@/lib/blocks";
import { isAuthenticated } from "@/lib/auth";
import { vaultApi } from "@/lib/vault-api";
import type { PipelinesData, QuarterData, VaultDayData, VaultEventsData, VaultGoalsData, VaultObjectivesData } from "@/lib/vault-types";
import { buildPublicPreviewSchedule, dateInTz, hasLocation, nowMinutes, resolveDay, VaultScheduleData } from "@/lib/routine";
import { useAuth } from "@/hooks/use-auth";
import { useNow } from "@/hooks/use-now";
import { resolveTz } from "@/lib/timezone";
import { TopBar } from "@/components/routine/top-bar";
import { DayPreview } from "@/components/routine/day-preview";
import { FocusDesk } from "@/components/desk/focus-desk";

const REFRESH_MS = 60_000;
const EMPTY_KNOWN: ReadonlySet<string> = new Set();

/**
 * Focus (/): the ultra-clean daily execution home page for signed-in owners (Prayer Ring + This Week left rail,
 * serene Today capture, Capacity Vessel & task list). Signed-out visitors see the public 24-hour clock preview.
 * Full calendar now lives on /calendar; Habits on /habits; Overdue/Archive/Log/Votes on /stash.
 */
export default function FocusPage() {
  const { user } = useAuth(false);
  const router = useRouter();
  const blocks = useBlocks();
  const [schedule, setSchedule] = useState<VaultScheduleData | null>(null);
  const [today, setToday] = useState<VaultDayData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [signedOut, setSignedOut] = useState(false);
  const [loading, setLoading] = useState(true);
  const [canEdit, setCanEdit] = useState(false);
  const [events, setEvents] = useState<VaultEventsData | null>(null);
  const [calendarNote] = useState<string | null>(() => {
    const result = typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("calendar");
    if (!result) return null;
    return result === "connected" ? "Google Calendar connected." : "Could not connect Google Calendar. Try again.";
  });
  const [goals, setGoals] = useState<VaultGoalsData | null>(null);
  const [quarter, setQuarter] = useState<QuarterData | null>(null);
  const [pipelines, setPipelines] = useState<PipelinesData | null>(null);
  const [objectives, setObjectives] = useState<VaultObjectivesData | null>(null);
  const now = useNow(30_000);

  const load = useCallback(() => {
    vaultApi
      .schedule()
      .then((s) => {
        setSchedule(s);
        setSignedOut(false);
        setError(null);
      })
      .catch((err: unknown) => {
        const status = err instanceof Error ? (err as ApiError).status : undefined;
        if (status === 401) {
          setSignedOut(true);
          setError(null);
        } else {
          setSignedOut(false);
          setError(
            status === 404
              ? "Set up your schedule in Settings."
              : "Could not load the schedule — the API may be unreachable.",
          );
        }
      })
      .finally(() => setLoading(false));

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
  const nowMs = now.getTime();
  const tz = resolveTz(schedule?.meta.tz, user?.timezone);
  const dayKey = useMemo(() => (schedule ? dateInTz(new Date(nowMs), tz) : null), [schedule, nowMs, tz]);
  const previewDayKey = useMemo(() => dateInTz(new Date(nowMs), tz), [nowMs, tz]);
  const previewSchedule = useMemo(
    () => (signedOut && !schedule ? buildPublicPreviewSchedule(tz, new Date(`${previewDayKey}T12:00:00Z`)) : null),
    [signedOut, schedule, tz, previewDayKey],
  );
  const previewDay = useMemo(() => {
    if (!previewSchedule) return null;
    try {
      return resolveDay(previewSchedule, new Date(nowMs), EMPTY_KNOWN);
    } catch {
      return null;
    }
  }, [previewSchedule, nowMs]);
  const resolved = useMemo(() => {
    if (!schedule || needsLocation) return null;
    try {
      return { day: resolveDay(schedule, new Date(nowMs), knownBlocks), failure: null };
    } catch (err) {
      return { day: null, failure: (err as Error).message };
    }
  }, [schedule, needsLocation, nowMs, knownBlocks]);

  const loadPlanner = useCallback(() => {
    if (!canEdit || !dayKey) return;
    vaultApi.goals().then(setGoals).catch(() => setGoals(null));
    vaultApi.quarter().then(setQuarter).catch(() => setQuarter(null));
    vaultApi.pipelines().then(setPipelines).catch(() => setPipelines(null));
    vaultApi.objectives().then(setObjectives).catch(() => setObjectives(null));
    vaultApi.today().then(setToday).catch(() => setToday(null));
  }, [canEdit, dayKey]);

  const loadEvents = useCallback(() => {
    if (!canEdit || !dayKey) return;
    vaultApi.events(dayKey).then(setEvents).catch(() => setEvents(null));
  }, [canEdit, dayKey]);

  useEffect(() => {
    if (new URLSearchParams(window.location.search).has("calendar")) {
      window.history.replaceState(null, "", window.location.pathname);
    }
  }, []);

  useEffect(() => {
    loadPlanner();
    loadEvents();
    const id = setInterval(() => { loadPlanner(); loadEvents(); }, REFRESH_MS);
    return () => clearInterval(id);
  }, [loadPlanner, loadEvents]);

  if (loading) {
    return (
      <div className="flex h-64 items-center justify-center">
        <div className="h-6 w-6 animate-spin rounded-full border-2 border-[var(--accent)] border-t-transparent" />
      </div>
    );
  }

  const problems = [
    ...(error ? [error] : []),
    ...(schedule?.errors ?? []),
    ...(resolved?.failure ? [resolved.failure] : []),
    ...(resolved?.day?.warnings ?? []),
  ];

  const dateLabel = schedule
    ? new Intl.DateTimeFormat("en-GB", { timeZone: tz, weekday: "short", day: "numeric", month: "short" }).format(now)
    : "";
  const day = resolved?.day ?? null;
  const nowMin = schedule ? nowMinutes(now, tz) : 0;
  const owner = canEdit && !!dayKey && !!day;

  return (
    <div className="w-full">
      {problems.length > 0 && (
        <div className="mb-4 space-y-0.5 border border-[var(--destructive)] bg-[var(--surface)] px-4 py-2 text-xs text-[var(--destructive)]">
          {problems.map((p) => <p key={p}>{p}</p>)}
        </div>
      )}
      {calendarNote && (
        <p role="status" className="mb-4 border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-xs">
          {calendarNote}
        </p>
      )}
      {signedOut && !schedule && (
        <div className="mx-auto mt-4 grid max-w-4xl items-start gap-8 lg:grid-cols-[minmax(0,26rem)_minmax(0,1fr)]">
          {previewSchedule && previewDay && (
            <div data-testid="signed-out-clock" className="mx-auto w-full max-w-md border border-[var(--border)] bg-[var(--surface)] p-4">
              <p className="eyebrow mb-2 text-center">Sample 24-hour rhythm — sign in to personalize</p>
              <DayPreview
                schedule={previewSchedule}
                known={EMPTY_KNOWN}
                today={previewDayKey}
                todayDay={previewDay}
                nowMin={nowMinutes(now, tz)}
                canEdit={false}
              />
            </div>
          )}
          <div data-testid="signed-out-welcome" className="mx-auto w-full max-w-md border border-[var(--border)] bg-[var(--surface)] p-7 text-center lg:mt-8">
            <p className="eyebrow">Niyyah</p>
            <h1 className="heading-elegant mt-2 text-2xl">Calm planning anchored to prayer and intention.</h1>
            <p className="mt-2.5 text-small text-[var(--muted-foreground)]">
              Sign in to personalize your 24-hour prayer clock, Focus desk, and calendar.
            </p>
            <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
              <Link href="/login" className="mono inline-flex min-h-9 items-center border border-[var(--foreground)] bg-[var(--foreground)] px-4 text-[var(--background)] hover:opacity-90">
                Sign in
              </Link>
              <Link href="/register" className="mono inline-flex min-h-9 items-center border border-[var(--control-border)] px-4 text-[var(--foreground)] hover:bg-[var(--muted)]">
                Create account
              </Link>
            </div>
          </div>
        </div>
      )}
      {needsLocation && (
        <div className="mx-auto max-w-xl border border-[var(--border)] bg-[var(--surface)] p-6 text-center">
          <h2 className="font-serif text-xl">Set your location</h2>
          <p className="mt-2 text-sm text-[var(--muted-foreground)]">
            Prayer times anchor your clock. Add your city and calculation method in Settings.
          </p>
          <Link href="/settings" className="mt-4 inline-block bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--accent-fg)]">
            Open Settings
          </Link>
        </div>
      )}
      {schedule && day && (
        <>
          {!owner && <TopBar dateLabel={dateLabel} city={schedule.meta.city} editDay={null} today={today} onSaved={setToday} />}
          {owner ? (
            <FocusDesk
              schedule={schedule}
              day={day}
              dayKey={dayKey!}
              nowMin={nowMin}
              dateLabel={dateLabel}
              events={events?.events}
              today={today}
              onToday={setToday}
              quarter={quarter}
              pipelines={pipelines}
              objectives={objectives}
              goals={goals?.items ?? null}
              onTickGoal={async (id, done) => setGoals(await vaultApi.tickGoalItem(id, done))}
              onPlanChanged={loadPlanner}
              onCalendar={() => router.push("/calendar")}
            />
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
