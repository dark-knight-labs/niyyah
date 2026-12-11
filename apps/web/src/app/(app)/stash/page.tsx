"use client";

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Archive, BookOpen, CalendarRange, Check, Clock, Moon, Pencil, Plus, Sun, Trash2, X } from "lucide-react";
import { ArchiveVault, SweepSheet } from "@/components/desk/desk-sheets";
import { tomorrowStart } from "@/components/desk/focus-desk";
import { UndoToast, useUndo } from "@/components/desk/undo-toast";
import { Notice, PageTitle, Spinner } from "@/components/planner/page-title";
import { TopBar } from "@/components/routine/top-bar";
import { useAuth } from "@/hooks/use-auth";
import { useNow } from "@/hooks/use-now";
import { useBlocks } from "@/lib/blocks";
import { calendarPrefs } from "@/lib/calendar-prefs";
import { chunkIds, dueBadge, isEvening, Move, MOVE_LABEL, movePatch, splitDesk } from "@/lib/desk";
import { suggestedStars } from "@/lib/habit";
import { addDays, dayLabel } from "@/lib/quick-capture";
import { currentBlock } from "@/lib/ring";
import { dateInTz, formatMinutes, hasLocation, nowMinutes, resolveDay, type VaultScheduleData } from "@/lib/routine";
import { colorVar } from "@/lib/streams";
import { resolveTz } from "@/lib/timezone";
import { vaultApi } from "@/lib/vault-api";
import type { HabitsData, ItemData, QuarterData, VaultDayData, VaultLogEntry } from "@/lib/vault-types";
import { weekLabel } from "@/lib/weekly";

type StashTab = "overdue" | "archive" | "reflection";

const BACK_DAYS = 6;
const QUIET_BTN = "mono inline-flex min-h-8 items-center gap-1 border border-[var(--control-border)] px-2.5 text-[var(--foreground)] hover:bg-[var(--muted)] disabled:opacity-40";

function shiftDay(day: string, back: number): string {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - back);
  return d.toISOString().slice(0, 10);
}

function parseTab(raw: string | null): StashTab {
  if (raw === "archive") return "archive";
  if (raw === "reflection" || raw === "votes" || raw === "log") return "reflection";
  return "overdue";
}

function StashContent() {
  const params = useSearchParams();
  const { user } = useAuth(true);
  const blocks = useBlocks();
  const now = useNow(30_000);
  const undo = useUndo();

  const [tab, setTab] = useState<StashTab>(() => parseTab(params.get("tab")));
  useEffect(() => {
    const q = params.get("tab");
    if (q) setTab(parseTab(q));
  }, [params]);

  const [loading, setLoading] = useState(true);
  const [owner, setOwner] = useState(false);
  const [schedule, setSchedule] = useState<VaultScheduleData | null>(null);
  const [quarter, setQuarter] = useState<QuarterData | null>(null);
  const [items, setItems] = useState<ItemData[]>([]);
  const [todayData, setTodayData] = useState<VaultDayData | null>(null);
  const [habits, setHabits] = useState<HabitsData | null>(null);
  const [archiveTotal, setArchiveTotal] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sweepOpen, setSweepOpen] = useState(false);

  // Reflection day stepper (0 = today, up to 6 days back)
  const [back, setBack] = useState(0);
  const [pastDay, setPastDay] = useState<{ day: string; data: VaultDayData | null } | null>(null);
  const [logState, setLogState] = useState<{ day: string; entries: VaultLogEntry[]; error: string | null } | null>(null);
  const [logLoading, setLogLoading] = useState(false);
  const [newLog, setNewLog] = useState("");
  const [busyVote, setBusyVote] = useState(false);
  const [busyLog, setBusyLog] = useState(false);
  const [editLog, setEditLog] = useState<{ day: string; index: number; hash: string } | null>(null);
  const [editLogText, setEditLogText] = useState("");

  const nowMs = now.getTime();
  const tz = resolveTz(schedule?.meta.tz, user?.timezone);
  const { weekStart, tz: prefsTz } = calendarPrefs(schedule);
  const dayKey = useMemo(() => dateInTz(new Date(nowMs), tz), [nowMs, tz]);
  const week = useMemo(() => weekLabel(dayKey, weekStart), [dayKey, weekStart]);
  const viewDay = useMemo(() => shiftDay(dayKey, back), [dayKey, back]);
  const isToday = back === 0;
  const activeDayData = isToday
    ? (todayData?.date === dayKey ? todayData : null)
    : (pastDay?.day === viewDay ? pastDay.data : null);
  const logFresh = !logLoading && logState?.day === viewDay;
  const visibleLogEntries = logState?.day === viewDay ? logState.entries : null;
  const visibleLogError = logState?.day === viewDay ? logState.error : null;

  const knownBlocks = useMemo(() => new Set(blocks.list.map((b) => b.key)), [blocks.list]);
  const resolvedToday = useMemo(() => {
    if (!schedule || !hasLocation(schedule.meta)) return null;
    try { return resolveDay(schedule, new Date(nowMs), knownBlocks); } catch { return null; }
  }, [schedule, nowMs, knownBlocks]);
  const nowMin = nowMinutes(new Date(nowMs), tz);
  const curBlock = resolvedToday ? currentBlock(resolvedToday, nowMin) : undefined;

  const streams = useMemo(
    () => (quarter?.streams ?? []).filter((s) => s.status !== "archived").map((s) => ({ id: s.stream, label: s.name })),
    [quarter],
  );
  const streamById = useMemo(() => new Map((quarter?.streams ?? []).map((s) => [s.stream, s])), [quarter]);

  const seq = useRef(0);
  const logSeq = useRef(0);
  const voteSeq = useRef(0);
  const weekReqRef = useRef(0);
  const todayReqRef = useRef(0);
  const viewDayRef = useRef(viewDay);
  const dayKeyRef = useRef(dayKey);
  useEffect(() => {
    viewDayRef.current = viewDay;
    dayKeyRef.current = dayKey;
  }, [viewDay, dayKey]);

  const loadItems = useCallback(async () => {
    if (!owner) return;
    const mine = ++seq.current;
    try {
      const res = await vaultApi.items(dayKey, dayKey, dayKey, week);
      if (mine === seq.current) setItems(res.items);
    } catch (err) {
      if (mine === seq.current) setError(err instanceof Error ? err.message : "Could not load items");
    }
  }, [owner, dayKey, week]);

  const loadLog = useCallback(async (targetDay?: string) => {
    if (!owner) return;
    const dayToLoad = targetDay ?? viewDay;
    const mine = ++logSeq.current;
    setLogLoading(true);
    try {
      const list = await vaultApi.log(dayToLoad);
      if (mine === logSeq.current && dayToLoad === viewDayRef.current) {
        setLogState({ day: dayToLoad, entries: list, error: null });
        setLogLoading(false);
      }
    } catch (err) {
      if (mine === logSeq.current && dayToLoad === viewDayRef.current) {
        setLogState({
          day: dayToLoad,
          entries: [],
          error: err instanceof Error && err.message ? err.message : "Could not load daily log",
        });
        setLogLoading(false);
      }
    }
  }, [owner, viewDay]);

  const stepReflectionDay = useCallback((nextBack: number) => {
    const clamped = Math.max(0, Math.min(BACK_DAYS, nextBack));
    setBack(clamped);
    setEditLog(null);
    setEditLogText("");
    setLogState(null);
    setPastDay(null);
  }, []);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const access = await vaultApi.editAccess();
        if (!live) return;
        setOwner(access.allowed);
        if (!access.allowed) return;
        const [sc, q, td, hb, ar] = await Promise.allSettled([
          vaultApi.schedule(),
          vaultApi.quarter(),
          vaultApi.today(),
          vaultApi.habits(),
          vaultApi.archive("", undefined, 1, 0),
        ]);
        if (!live) return;
        if (sc.status === "fulfilled") setSchedule(sc.value);
        if (q.status === "fulfilled") setQuarter(q.value);
        if (td.status === "fulfilled") setTodayData(td.value);
        if (hb.status === "fulfilled") setHabits(hb.value);
        if (ar.status === "fulfilled") setArchiveTotal(ar.value.total);
      } catch (err) {
        if (live) setError(err instanceof Error ? err.message : "Could not reach the API.");
      } finally {
        if (live) setLoading(false);
      }
    })();
    return () => { live = false; };
  }, []);

  useEffect(() => { void loadItems(); }, [loadItems]);
  // Refresh log (and clear any stale day's edit state, including across midnight rollovers) whenever viewDay changes.
  useEffect(() => {
    setEditLog(null);
    setEditLogText("");
    void loadLog(viewDay);
  }, [loadLog, viewDay]);

  // Refresh todayData across midnight rollovers without overwriting a newer vote save.
  useEffect(() => {
    if (!owner) return;
    const mine = ++todayReqRef.current;
    vaultApi.today().then((td) => {
      if (mine === todayReqRef.current && td.date === dayKeyRef.current) setTodayData(td);
    }).catch(() => {});
  }, [owner, dayKey]);

  useEffect(() => {
    if (back === 0 || !owner) return;
    const targetDay = viewDay;
    const mine = ++weekReqRef.current;
    vaultApi.week().then((w) => {
      if (mine === weekReqRef.current && targetDay === viewDayRef.current) {
        setPastDay({ day: targetDay, data: w.days.find((d) => d.date === targetDay) ?? null });
      }
    }).catch(() => {
      if (mine === weekReqRef.current && targetDay === viewDayRef.current) {
        setPastDay({ day: targetDay, data: null });
      }
    });
  }, [back, viewDay, owner]);

  // Ctrl/Cmd+Z undo inside Stash
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName))) return;
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "z" && undo.active) {
        e.preventDefault();
        void undo.run();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [undo]);

  const split = useMemo(() => splitDesk(items, dayKey), [items, dayKey]);
  const overdue = split.overdue;
  const openToday = useMemo(() => split.today.filter((i) => i.status === "open"), [split.today]);
  const doneToday = useMemo(() => split.today.filter((i) => i.done), [split.today]);

  const moveOverdue = useCallback(
    async (targets: ItemData[], m: Move) => {
      const plans = targets.flatMap((item) => {
        const plan = movePatch(item, m, dayKey, week);
        return plan && (m !== "someday" || item.stream) ? [{ item, plan }] : [];
      });
      if (!plans.length) return false;
      const ids = new Set(plans.map((p) => p.item.id));
      setError(null);
      seq.current++;
      setItems((cur) =>
        m === "today"
          ? cur.map((i) => (ids.has(i.id) ? { ...i, day: dayKey, scheduled_on: dayKey } : i))
          : cur.filter((i) => !ids.has(i.id)),
      );
      const results = await Promise.allSettled(plans.map((p) => vaultApi.patchItem(p.item.id!, p.plan.patch)));
      const ok = plans.filter((_, n) => results[n].status === "fulfilled");
      const bad = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
      if (bad) setError(bad.reason instanceof Error ? bad.reason.message : "Could not save");
      if (ok.length) {
        undo.show(
          ok.length === 1 ? `${MOVE_LABEL[m]}: ${ok[0].item.title}` : `${MOVE_LABEL[m]}: ${ok.length} items`,
          async () => {
            try {
              const reverted = await Promise.allSettled(ok.map((x) => vaultApi.patchItem(x.item.id!, x.plan.undo)));
              const failed = reverted.find((r): r is PromiseRejectedResult => r.status === "rejected");
              if (failed) throw failed.reason;
            } finally {
              await loadItems();
            }
          },
        );
      }
      void loadItems();
      return ok.length > 0;
    },
    [dayKey, week, undo, loadItems],
  );

  const archiveItems = useCallback(
    async (targets: ItemData[]) => {
      const usable = targets.filter((i) => i.id !== null);
      if (!usable.length) return false;
      const ids = usable.map((i) => i.id!);
      const drop = new Set(ids);
      setError(null);
      seq.current++;
      setItems((cur) => cur.filter((i) => !drop.has(i.id!)));
      const archivedIds: number[] = [];
      try {
        for (const slice of chunkIds(ids)) {
          await vaultApi.batchItems("archive", slice);
          archivedIds.push(...slice);
        }
        setArchiveTotal((n) => (n !== null ? n + archivedIds.length : n));
        undo.show(
          archivedIds.length === 1 ? `Archived: ${usable[0].title}` : `Archived: ${archivedIds.length} items`,
          async () => {
            try {
              for (const slice of chunkIds(archivedIds)) {
                await vaultApi.batchItems("restore", slice);
              }
              setArchiveTotal((n) => (n !== null ? Math.max(0, n - archivedIds.length) : n));
            } finally {
              await loadItems();
            }
          },
        );
        void loadItems();
        return true;
      } catch (err) {
        const msg = err instanceof Error && err.message ? err.message : "Could not archive";
        if (archivedIds.length > 0) {
          setArchiveTotal((n) => (n !== null ? n + archivedIds.length : n));
          const doneIds = [...archivedIds];
          undo.show(
            doneIds.length === 1 ? `Archived 1 of ${ids.length} items` : `Archived ${doneIds.length} of ${ids.length} items`,
            async () => {
              try {
                for (const slice of chunkIds(doneIds)) {
                  await vaultApi.batchItems("restore", slice);
                }
                setArchiveTotal((n) => (n !== null ? Math.max(0, n - doneIds.length) : n));
              } finally {
                await loadItems();
              }
            },
          );
          setError(`Archived ${doneIds.length} of ${ids.length} items; remaining failed: ${msg}`);
        } else {
          setError(msg);
        }
        void loadItems();
        return archivedIds.length > 0;
      }
    },
    [undo, loadItems],
  );

  async function voteBlock(block: string, stars: number) {
    const targetDay = viewDay;
    const wasToday = isToday;
    const mine = ++voteSeq.current;
    // Invalidate any in-flight GET /vault/week or /vault/today so stale reads can never clobber newly saved stars.
    weekReqRef.current++;
    if (wasToday) todayReqRef.current++;
    setBusyVote(true);
    setError(null);
    try {
      const saved = (await vaultApi.setVote(targetDay, block, stars)).day;
      weekReqRef.current++;
      if (wasToday) {
        todayReqRef.current++;
        if (!saved || saved.date === dayKeyRef.current) setTodayData(saved);
      } else if (targetDay === viewDayRef.current && mine === voteSeq.current) {
        setPastDay({ day: targetDay, data: saved });
      }
    } catch (err) {
      if (targetDay === viewDayRef.current) setError(err instanceof Error ? err.message : "Could not save vote");
    } finally {
      if (mine === voteSeq.current) setBusyVote(false);
    }
  }

  async function addLogNote(e: React.FormEvent) {
    e.preventDefault();
    const clean = newLog.trim();
    if (!clean || busyLog) return;
    const targetDay = viewDay;
    setBusyLog(true);
    setError(null);
    try {
      const section = curBlock ? blocks.label(curBlock.block) : "Note";
      const span = curBlock ? `${formatMinutes(curBlock.startMin)}-${formatMinutes(curBlock.endMin % 1440)}` : "day";
      await vaultApi.addNote(targetDay, section, span, clean);
      setNewLog("");
      if (targetDay === viewDayRef.current) await loadLog(targetDay);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add log entry");
    } finally {
      setBusyLog(false);
    }
  }

  async function saveLogEdit(entry: VaultLogEntry) {
    const active = editLog;
    const loadedDay = logState?.day;
    const targetDay = viewDay;
    const clean = editLogText.trim();
    setEditLog(null);
    if (!logFresh || busyLog || loadedDay !== targetDay) return;
    if (!active || active.day !== targetDay || active.index !== entry.index || active.hash !== entry.hash) return;
    if (!clean || clean === entry.text) return;
    setBusyLog(true);
    setError(null);
    try {
      await vaultApi.editLog(targetDay, entry, clean);
      if (targetDay === viewDayRef.current) await loadLog(targetDay);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update log entry");
    } finally {
      setBusyLog(false);
    }
  }

  async function deleteLogEntry(entry: VaultLogEntry) {
    const loadedDay = logState?.day;
    const targetDay = viewDay;
    if (!logFresh || busyLog || loadedDay !== targetDay) return;
    setBusyLog(true);
    setError(null);
    try {
      await vaultApi.removeLog(targetDay, entry);
      if (targetDay === viewDayRef.current) await loadLog(targetDay);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not remove log entry");
    } finally {
      setBusyLog(false);
    }
  }

  const countedBlocks = blocks.forDay(activeDayData?.blocks).filter((b) => b.counts_for_stars);
  const voteHabits = useMemo(() => {
    const live = (habits?.habits ?? []).filter((h) => h.stage !== "retired");
    return isToday ? live : live.map((h) => ({ ...h, today: h.days[viewDay] ?? null }));
  }, [habits, isToday, viewDay]);

  const evening = isEvening(resolvedToday, nowMin);
  const uncast = evening && countedBlocks.length > 0 && Object.keys(todayData?.blocks ?? {}).length === 0;
  const dateLabel = new Intl.DateTimeFormat("en-GB", { timeZone: tz, weekday: "short", day: "numeric", month: "short" }).format(new Date(nowMs));
  const tomorrow = useMemo(
    () => (schedule ? tomorrowStart(schedule, addDays(dayKey, 1), prefsTz, knownBlocks, blocks.list) : { fajr: null, firstBlock: null }),
    [schedule, dayKey, prefsTz, knownBlocks, blocks.list],
  );

  if (loading) return <Spinner />;
  if (!owner) return <Notice>Sign in to view your Stash.</Notice>;

  return (
    <div className="mx-auto w-full max-w-[68rem]" data-testid="stash-page">
      <PageTitle
        eyebrow={`Stash · ${overdue.length} overdue${archiveTotal !== null ? ` · ${archiveTotal} archived` : ""}`}
        title="Stash"
        sub="Everything tucked off Focus so Today stays calm: overdue carryover, the searchable Archive vault, and your end-of-day log & evening votes."
      />

      {/* Segmented Stash tabs */}
      <div
        role="tablist"
        aria-label="Stash sections"
        data-testid="stash-tabs"
        className="mb-6 flex flex-wrap gap-1 border-b border-[var(--border)]"
      >
        <button
          type="button"
          role="tab"
          aria-selected={tab === "overdue"}
          data-testid="stash-tab-overdue"
          onClick={() => setTab("overdue")}
          className={`mono inline-flex min-h-10 items-center gap-2 px-3.5 ${
            tab === "overdue"
              ? "text-[var(--foreground)] shadow-[inset_0_-2px_0_var(--accent)]"
              : "text-[var(--muted-foreground)] hover:bg-[var(--muted)] hover:text-[var(--foreground)]"
          }`}
        >
          <Clock size={13} aria-hidden="true" />
          <span>Overdue &amp; Carryover</span>
          {overdue.length > 0 && (
            <span className="border border-[var(--control-border)] bg-[var(--surface)] px-1.5 py-px font-mono text-[10px] tabular-nums text-[var(--foreground)]">
              {overdue.length}
            </span>
          )}
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={tab === "archive"}
          data-testid="stash-tab-archive"
          onClick={() => setTab("archive")}
          className={`mono inline-flex min-h-10 items-center gap-2 px-3.5 ${
            tab === "archive"
              ? "text-[var(--foreground)] shadow-[inset_0_-2px_0_var(--accent)]"
              : "text-[var(--muted-foreground)] hover:bg-[var(--muted)] hover:text-[var(--foreground)]"
          }`}
        >
          <Archive size={13} aria-hidden="true" />
          <span>Archived Vault</span>
          {archiveTotal !== null && (
            <span className="font-mono text-[10px] tabular-nums text-[var(--muted-foreground)]">{archiveTotal}</span>
          )}
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={tab === "reflection"}
          data-testid="stash-tab-reflection"
          onClick={() => setTab("reflection")}
          className={`mono inline-flex min-h-10 items-center gap-2 px-3.5 ${
            tab === "reflection"
              ? "text-[var(--foreground)] shadow-[inset_0_-2px_0_var(--accent)]"
              : "text-[var(--muted-foreground)] hover:bg-[var(--muted)] hover:text-[var(--foreground)]"
          }`}
        >
          <BookOpen size={13} aria-hidden="true" />
          <span>Daily Log &amp; Evening Votes</span>
          {uncast && <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]" title="Not voted yet today" />}
        </button>
      </div>

      {error && (
        <p role="alert" className="mb-4 border-l-2 border-[var(--destructive)] pl-3 text-small text-[var(--destructive)]">
          {error}
        </p>
      )}

      {/* TAB 1: Overdue & Carryover */}
      {tab === "overdue" && (
        <section role="tabpanel" aria-label="Overdue & Carryover" data-testid="stash-overdue" className="border border-[var(--border)] bg-[var(--surface)] p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] pb-3">
            <div>
              <h2 className="font-serif text-lg leading-tight text-[var(--foreground)]">
                {overdue.length > 0 ? `${overdue.length} unfinished from earlier` : "No overdue carryover"}
              </h2>
              <p className="mt-0.5 text-xs text-[var(--muted-foreground)]">
                Pull back onto Today, park in This Week, skip, or archive — every action has 5-second Undo.
              </p>
            </div>
            {overdue.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                <button type="button" className={QUIET_BTN} onClick={() => void moveOverdue(overdue, "today")} aria-label="All to Today">
                  <Sun size={12} aria-hidden="true" />All → Today
                </button>
                <button type="button" className={QUIET_BTN} onClick={() => void moveOverdue(overdue, "week")} aria-label="All to This week">
                  <CalendarRange size={12} aria-hidden="true" />All → This Week
                </button>
                <button type="button" className={QUIET_BTN} onClick={() => void archiveItems(overdue)} aria-label="Archive all overdue">
                  <Archive size={12} aria-hidden="true" />Archive all
                </button>
              </div>
            )}
          </div>

          {overdue.length === 0 ? (
            <p className="py-8 text-center text-small text-[var(--muted-foreground)]">
              All caught up — nothing left open from earlier days.
            </p>
          ) : (
            <ul className="grid">
              {overdue.map((item) => {
                const s = item.stream ? streamById.get(item.stream) : undefined;
                const due = dueBadge(item, dayKey);
                return (
                  <li
                    key={item.id}
                    data-rollover-row={item.id}
                    className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-[var(--border)] py-2.5 last:border-b-0"
                  >
                    <span className="flex min-w-0 flex-1 items-center gap-2">
                      {s && <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: colorVar(s.color) }} aria-hidden="true" />}
                      <span className="min-w-0 flex-1 break-words text-small text-[var(--foreground)]">{item.title}</span>
                    </span>
                    <span className="font-mono text-micro tabular-nums text-[var(--muted-foreground)]">
                      {item.scheduled_on ? dayLabel(item.scheduled_on, dayKey) : ""}
                      {due && (
                        <span data-testid="item-due" data-overdue={due.overdue ? "true" : undefined} title={due.title}
                          className={due.overdue ? "font-semibold text-[var(--destructive)]" : undefined}>
                          {item.scheduled_on ? " · " : ""}{due.label}
                        </span>
                      )}
                      {!item.scheduled_on && !due && item.day ? dayLabel(item.day, dayKey) : ""}
                      {(item.rollover_count ?? 0) > 0 ? ` · ↻${item.rollover_count}` : ""}
                    </span>
                    <span className="flex flex-wrap gap-1">
                      <button type="button" className={`${QUIET_BTN} min-h-7 px-2`} onClick={() => void moveOverdue([item], "today")} aria-label={`Today: ${item.title}`}>
                        → Today
                      </button>
                      <button type="button" className={`${QUIET_BTN} min-h-7 px-2`} onClick={() => void moveOverdue([item], "week")} aria-label={`This week: ${item.title}`}>
                        → This Week
                      </button>
                      <button type="button" className={`${QUIET_BTN} min-h-7 px-2`} onClick={() => void moveOverdue([item], "skip")} aria-label={`Skip: ${item.title}`}>
                        Skip
                      </button>
                      <button type="button" className={`${QUIET_BTN} min-h-7 px-2`} onClick={() => void archiveItems([item])} aria-label={`Archive: ${item.title}`}>
                        Archive
                      </button>
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}

      {/* TAB 2: Archived Vault */}
      {tab === "archive" && (
        <section role="tabpanel" aria-label="Archived Vault" data-testid="stash-archive" className="border border-[var(--border)] bg-[var(--surface)] p-4">
          <ArchiveVault
            active
            streams={streams}
            today={dayKey}
            week={week}
            onTotal={setArchiveTotal}
            onChanged={() => void loadItems()}
          />
        </section>
      )}

      {/* TAB 3: Daily Log & Evening Votes */}
      {tab === "reflection" && (
        <section role="tabpanel" aria-label="Daily Log & Evening Votes" data-testid="stash-reflection" className="grid gap-5">
          {/* Top reflection header bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 border border-[var(--border)] bg-[var(--surface)] px-4 py-2.5">
            <div className="flex flex-wrap items-center gap-4">
              <span className="mono flex items-center gap-2 tabular-nums text-[var(--muted-foreground)]">
                <button
                  type="button"
                  aria-label="Previous day"
                  disabled={back >= BACK_DAYS}
                  onClick={() => stepReflectionDay(back + 1)}
                  className="px-1.5 hover:text-[var(--foreground)] disabled:opacity-30"
                >
                  ‹
                </button>
                <span className="text-[var(--foreground)]">{isToday ? "Today" : viewDay}</span>
                <button
                  type="button"
                  aria-label="Next day"
                  disabled={isToday}
                  onClick={() => stepReflectionDay(back - 1)}
                  className="px-1.5 hover:text-[var(--foreground)] disabled:opacity-30"
                >
                  ›
                </button>
              </span>
              {isToday && (
                <TopBar look="row" dateLabel={dateLabel} city={schedule?.meta.city ?? null} editDay={dayKey} today={todayData} onSaved={setTodayData} />
              )}
            </div>
            <button
              type="button"
              data-testid="stash-sweep-btn"
              onClick={() => setSweepOpen(true)}
              className="mono inline-flex min-h-8 items-center gap-1.5 border border-[var(--foreground)] bg-[var(--foreground)] px-3 text-[var(--background)] hover:opacity-90"
            >
              <Moon size={13} aria-hidden="true" />
              <span>Evening Sweep</span>
            </button>
          </div>

          <div className="grid gap-5 lg:grid-cols-2">
            {/* Evening Votes (0-3 stars per counted block, including stale vote keys) */}
            <section aria-label="Evening votes" data-testid="stash-votes" className="border border-[var(--border)] bg-[var(--surface)]">
              <div className="flex h-10 items-center justify-between border-b border-[var(--border)] px-4">
                <h2 className="mono text-[var(--foreground)]">Evening votes</h2>
                <span className="font-mono text-micro tabular-nums text-[var(--muted-foreground)]">
                  {activeDayData ? `${activeDayData.total} / ${activeDayData.possible} ★` : "0–3 ★ per block"}
                </span>
              </div>
              {countedBlocks.length === 0 ? (
                <p className="px-4 py-4 text-small text-[var(--muted-foreground)]">No blocks count for stars. Configure them in Settings.</p>
              ) : (
                <div>
                  {countedBlocks.map((b) => {
                    const color = blocks.color(b.key);
                    const stars = activeDayData?.blocks[b.key] ?? 0;
                    const blockHabits = voteHabits.filter((h) => h.block === b.key);
                    const suggested = blockHabits.length > 0 ? suggestedStars(blockHabits) : null;
                    return (
                      <div key={b.key} className="flex min-h-12 flex-wrap items-center gap-x-3 border-b border-[var(--border)] px-4 py-1.5 last:border-b-0">
                        <span className="h-2.5 w-2.5 shrink-0" style={{ background: color }} aria-hidden="true" />
                        <span className="mono min-w-0 flex-1 truncate text-[var(--foreground)]">{b.label}</span>
                        <span role="group" aria-label={`${b.label} vote`} className="mono flex items-center gap-2 text-[var(--muted-foreground)]">
                          <span className="tabular-nums">{stars} of 3 stars</span>
                          {suggested !== null && suggested !== stars && (
                            <button
                              type="button"
                              disabled={busyVote}
                              onClick={() => void voteBlock(b.key, suggested)}
                              className="border border-[var(--control-border)] px-2 py-0.5 text-[var(--accent)] hover:bg-[var(--muted)] disabled:opacity-40"
                            >
                              Set {suggested}
                            </button>
                          )}
                          <span className="flex">
                            {[1, 2, 3].map((n) => (
                              <button
                                key={n}
                                type="button"
                                disabled={busyVote}
                                aria-pressed={stars === n}
                                aria-label={`${b.label} ${n} ${n === 1 ? "star" : "stars"}`}
                                onClick={() => void voteBlock(b.key, stars === n ? 0 : n)}
                                className="group grid h-9 w-8 place-items-center disabled:opacity-60"
                              >
                                <span
                                  className={`grid h-6 w-6 place-items-center border text-micro font-semibold transition-colors ${
                                    stars === n
                                      ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                      : "border-[var(--control-border)] bg-[var(--background)] text-[var(--muted-foreground)] group-hover:bg-[var(--muted)] group-hover:text-[var(--foreground)]"
                                  }`}
                                >
                                  {n}
                                </span>
                              </button>
                            ))}
                          </span>
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Daily Log */}
            <section aria-label="Daily log" data-testid="stash-log" className="border border-[var(--border)] bg-[var(--surface)]">
              <div className="flex h-10 items-center justify-between border-b border-[var(--border)] px-4">
                <h2 className="mono text-[var(--foreground)]">Daily log</h2>
                <span className="font-mono text-micro tabular-nums text-[var(--muted-foreground)]">
                  {visibleLogEntries ? `${visibleLogEntries.length} ${visibleLogEntries.length === 1 ? "entry" : "entries"}` : ""}
                </span>
              </div>

              <div className="p-4">
                {isToday && (
                  <form onSubmit={addLogNote} className="mb-3 flex items-center gap-2 border-b border-[var(--control-border)] pb-2">
                    <Plus size={13} aria-hidden="true" className="shrink-0 text-[var(--muted-foreground)]" />
                    <input
                      value={newLog}
                      maxLength={500}
                      disabled={busyLog}
                      onChange={(e) => setNewLog(e.target.value)}
                      placeholder="Log a reflection, win, or note…"
                      aria-label="Add a daily log entry"
                      className="min-w-0 flex-1 border-0 bg-transparent py-1 text-small text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] outline-none"
                    />
                    <button
                      type="submit"
                      disabled={busyLog || !newLog.trim()}
                      className={`${QUIET_BTN} min-h-7 px-2`}
                    >
                      Log
                    </button>
                  </form>
                )}

                {visibleLogError && (
                  <p role="alert" data-testid="stash-log-error" className="mb-3 border-l-2 border-[var(--destructive)] pl-2.5 text-xs text-[var(--destructive)]">
                    {visibleLogError}
                  </p>
                )}

                {visibleLogEntries === null ? (
                  <p role="status" className="text-small text-[var(--muted-foreground)]">Loading log…</p>
                ) : visibleLogEntries.length === 0 ? (
                  !visibleLogError && <p className="py-4 text-small text-[var(--muted-foreground)]">Nothing logged for {isToday ? "today" : viewDay} yet.</p>
                ) : (
                  <ul className="grid">
                    {visibleLogEntries.map((entry) => {
                      const isEditing = logFresh && editLog?.day === viewDay && editLog.index === entry.index && editLog.hash === entry.hash;
                      return (
                      <li key={`${viewDay}-${entry.index}-${entry.hash}`} className="group flex items-start gap-2 border-b border-[var(--border)] py-2 text-small last:border-b-0">
                        {isEditing ? (
                          <div className="flex min-w-0 flex-1 items-center gap-1.5">
                            <input
                              autoFocus
                              value={editLogText}
                              onChange={(e) => setEditLogText(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") { e.preventDefault(); void saveLogEdit(entry); }
                                if (e.key === "Escape") { e.preventDefault(); setEditLog(null); }
                              }}
                              aria-label="Edit log entry"
                              className="min-w-0 flex-1 border-b border-[var(--control-border)] bg-transparent py-0.5 text-small outline-none"
                            />
                            <button type="button" disabled={!logFresh || busyLog} aria-label="Save log entry" onClick={() => void saveLogEdit(entry)} className="grid h-7 w-7 place-items-center text-[var(--accent)] hover:bg-[var(--muted)] disabled:opacity-40">
                              <Check size={14} aria-hidden="true" />
                            </button>
                            <button type="button" aria-label="Cancel edit" onClick={() => setEditLog(null)} className="grid h-7 w-7 place-items-center text-[var(--muted-foreground)] hover:bg-[var(--muted)]">
                              <X size={14} aria-hidden="true" />
                            </button>
                          </div>
                        ) : (
                          <>
                            <span className="min-w-0 flex-1 break-words text-[var(--foreground)]">{entry.text}</span>
                            <span className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 max-md:opacity-100">
                              <button
                                type="button"
                                disabled={!logFresh || busyLog}
                                aria-label="Edit log entry"
                                onClick={() => { if (!logFresh) return; setEditLog({ day: viewDay, index: entry.index, hash: entry.hash }); setEditLogText(entry.text); }}
                                className="grid h-7 w-7 place-items-center text-[var(--muted-foreground)] hover:bg-[var(--muted)] hover:text-[var(--foreground)] disabled:opacity-40"
                              >
                                <Pencil size={13} aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                disabled={!logFresh || busyLog}
                                aria-label="Remove log entry"
                                onClick={() => void deleteLogEntry(entry)}
                                className="grid h-7 w-7 place-items-center text-[var(--muted-foreground)] hover:bg-[var(--muted)] hover:text-[var(--destructive)] disabled:opacity-40"
                              >
                                <Trash2 size={13} aria-hidden="true" />
                              </button>
                            </span>
                          </>
                        )}
                      </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </section>
          </div>
        </section>
      )}

      <SweepSheet
        open={sweepOpen}
        onOpenChange={setSweepOpen}
        done={doneToday}
        openItems={openToday}
        tomorrow={tomorrow}
        undo={undo}
        error={error}
        onArchiveDone={() => archiveItems(doneToday)}
        onTriage={(item, m) => (m === "archive" ? archiveItems([item]) : moveOverdue([item], m === "week" ? "week" : "tomorrow"))}
      />

      {!sweepOpen && <UndoToast undo={undo} />}
    </div>
  );
}

export default function StashPage() {
  return (
    <Suspense fallback={<Spinner />}>
      <StashContent />
    </Suspense>
  );
}
