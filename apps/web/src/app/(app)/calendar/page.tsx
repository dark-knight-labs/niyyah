"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ApiError } from "@/lib/api-client";
import { useBlocks } from "@/lib/blocks";
import { isAuthenticated } from "@/lib/auth";
import { vaultApi } from "@/lib/vault-api";
import type { GoogleStatusData, QuarterData } from "@/lib/vault-types";
import { dateInTz, hasLocation, nowMinutes, VaultScheduleData } from "@/lib/routine";
import { useAuth } from "@/hooks/use-auth";
import { useNow } from "@/hooks/use-now";
import { CAPTURED_EVENT } from "@/hooks/use-desk-focus";
import { resolveTz } from "@/lib/timezone";
import { toMeta } from "@/lib/streams";
import { useWeek } from "@/components/routine/week-calendar";
import { CalendarView } from "@/components/calendar/calendar-view";

const REFRESH_MS = 60_000;

/**
 * Full-page distraction-free Google Calendar experience on /calendar:
 * NO left sidebar, NO Habits panel underneath, filling calc(100vh - 44px) edge-to-edge.
 */
export default function CalendarPage() {
  const { user } = useAuth(true);
  useBlocks();
  const [schedule, setSchedule] = useState<VaultScheduleData | null>(null);
  const [quarter, setQuarter] = useState<QuarterData | null>(null);
  const [google, setGoogle] = useState<GoogleStatusData | null>(null);
  const [canEdit, setCanEdit] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [calendarKey, setCalendarKey] = useState(0);
  const [calendarNote] = useState<string | null>(() => {
    const result = typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("calendar");
    if (!result) return null;
    return result === "connected" ? "Google Calendar connected." : "Could not connect Google Calendar. Try again.";
  });

  const now = useNow(30_000);
  const tz = resolveTz(schedule?.meta.tz, user?.timezone);
  const dayKey = schedule ? dateInTz(now, tz) : null;
  const nowMin = schedule ? nowMinutes(now, tz) : 0;
  const streams = useMemo(() => (quarter?.streams ?? []).filter((s) => s.status !== "archived").map(toMeta), [quarter]);

  const week = useWeek(canEdit ? dayKey : null, calendarKey, schedule?.meta.week_start);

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

    if (isAuthenticated()) {
      vaultApi.editAccess().then((a) => setCanEdit(a.allowed)).catch(() => setCanEdit(false));
    }
  }, []);

  const loadMeta = useCallback(() => {
    if (!canEdit) return;
    vaultApi.quarter().then(setQuarter).catch(() => setQuarter(null));
    vaultApi.googleStatus().then(setGoogle).catch(() => setGoogle(null));
  }, [canEdit]);

  const reloadAll = useCallback(() => {
    loadMeta();
    setCalendarKey((k) => k + 1);
  }, [loadMeta]);

  useEffect(() => {
    load();
    const id = setInterval(load, REFRESH_MS);
    return () => clearInterval(id);
  }, [load]);

  useEffect(() => {
    loadMeta();
    const id = setInterval(loadMeta, REFRESH_MS);
    return () => clearInterval(id);
  }, [loadMeta]);

  useEffect(() => {
    const onCaptured = () => reloadAll();
    window.addEventListener(CAPTURED_EVENT, onCaptured);
    return () => window.removeEventListener(CAPTURED_EVENT, onCaptured);
  }, [reloadAll]);

  useEffect(() => {
    if (new URLSearchParams(window.location.search).has("calendar")) {
      window.history.replaceState(null, "", window.location.pathname);
    }
  }, []);

  if (loading) {
    return (
      <div className="flex flex-1 items-center justify-center">
        <div className="h-6 w-6 animate-spin rounded-full border-2 border-[var(--accent)] border-t-transparent" />
      </div>
    );
  }

  const needsLocation = !!schedule && !hasLocation(schedule.meta);

  return (
    <div className="flex min-h-0 w-full flex-1 flex-col" data-testid="calendar-page">
      {error && (
        <div className="shrink-0 border-b border-[var(--destructive)] bg-[var(--surface)] px-4 py-2 text-xs text-[var(--destructive)]">
          {error}
        </div>
      )}
      {calendarNote && (
        <p role="status" className="shrink-0 border-b border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-xs text-[var(--foreground)]">
          {calendarNote}
        </p>
      )}
      {needsLocation && (
        <div className="m-auto max-w-xl border border-[var(--border)] bg-[var(--surface)] p-6 text-center">
          <h2 className="font-serif text-xl">Set your location</h2>
          <p className="mt-2 text-sm text-[var(--muted-foreground)]">
            Prayer times anchor your calendar. Add your city and calculation method in Settings.
          </p>
          <Link href="/settings" className="mt-4 inline-block bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--accent-fg)]">
            Open Settings
          </Link>
        </div>
      )}
      {!needsLocation && schedule && dayKey && canEdit && (
        <CalendarView
          week={week}
          schedule={schedule}
          today={dayKey}
          nowMin={nowMin}
          streams={streams}
          google={google}
          onChanged={loadMeta}
          onEventsChanged={() => setCalendarKey((k) => k + 1)}
        />
      )}
      {!needsLocation && !loading && !canEdit && (
        <div className="m-auto max-w-md border border-[var(--border)] bg-[var(--surface)] p-6 text-center text-small text-[var(--muted-foreground)]">
          Sign in as the account owner to use the Calendar.
        </div>
      )}
    </div>
  );
}
