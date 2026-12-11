"use client";

import * as Dialog from "@radix-ui/react-dialog";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Archive, ArrowRight, CalendarClock, CalendarRange, ChevronDown, ChevronUp, Clock, ClockPlus, ExternalLink, Hourglass, Moon, Star, Timer } from "lucide-react";
import { CapacityVessel } from "@/components/desk/capacity-vessel";
import { SweepSheet, type Tomorrow } from "@/components/desk/desk-sheets";
import { QuickCaptureBar } from "@/components/desk/quick-capture-bar";
import { UndoToast, useUndo } from "@/components/desk/undo-toast";
import { Checkbox } from "@/components/routine/checkbox";
import { DayPreview } from "@/components/routine/day-preview";
import { ThisWeek } from "@/components/routine/this-week";
import { TopBar } from "@/components/routine/top-bar";
import { VisualStudio } from "@/components/visuals/visual-studio";
import { CAPTURED_EVENT, useDeskFocus } from "@/hooks/use-desk-focus";
import { useLiveTimer } from "@/hooks/use-live-timer";
import { useBlocks } from "@/lib/blocks";
import { calendarPrefs } from "@/lib/calendar-prefs";
import { itemMinutes, nextFreeSlot, reliefCandidates, vessel } from "@/lib/capacity";
import { formatDeadline, formatTrackedDuration, linkHost, liveTrackedSeconds, safeHttpUrl } from "@/lib/capture-meta";
import { countdown, dueBadge, isEvening, Move, MOVE_LABEL, movePatch, nextUp, slotPhase, sortToday, splitDesk, timeboxPatch } from "@/lib/desk";
import { addDays, type CaptureStream, dayLabel, formatEstimate, hhmm, readEstimate } from "@/lib/quick-capture";
import { formatMinutes, noonInTz, resolveDay, type ResolvedDay, type VaultScheduleData } from "@/lib/routine";
import { isTimed } from "@/lib/items";
import { colorVar } from "@/lib/streams";
import { vaultApi } from "@/lib/vault-api";
import type { ItemData, ItemPatch, PipelineItemData, PipelinesData, QuarterData, VaultDayData, VaultEvent, VaultGoal, VaultObjectivesData } from "@/lib/vault-types";
import { weekLabel } from "@/lib/weekly";

/** True where a plain key must not act: a text field, a menu, an open dialog or the "?" sheet. */
function typing(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName) || !!el.closest("[role=menu], [role=dialog], [data-shortcut-help]"));
}

const ICON_BTN = "grid h-7 w-7 place-items-center text-[var(--muted-foreground)] hover:bg-[var(--muted)] hover:text-[var(--foreground)] focus-visible:text-[var(--foreground)]";
const QUIET_BTN = "mono min-h-8 border border-[var(--control-border)] px-2.5 text-[var(--foreground)] hover:bg-[var(--muted)] disabled:opacity-40";

export interface FocusDeskProps {
  schedule: VaultScheduleData;
  day: ResolvedDay;
  dayKey: string;
  nowMin: number;
  dateLabel: string;
  events?: VaultEvent[];
  today: VaultDayData | null;
  onToday: (d: VaultDayData | null) => void;
  quarter: QuarterData | null;
  pipelines: PipelinesData | null;
  objectives: VaultObjectivesData | null;
  goals: VaultGoal[] | null;
  onTickGoal: (id: string, done: boolean) => Promise<unknown>;
  /** The plan changed (an item moved in or out of a pipeline): reload it. */
  onPlanChanged: () => void;
  /** `d`: open the dedicated Calendar page. */
  onCalendar: () => void;
}

/**
 * Ultra-Clean Focus Tab (/):
 * - Left slim calm rail: 24h Prayer Ring (DayPreview) + one Next (prayer or block, the nearer) + Mode/Stars + This Week moved forward.
 * - Main serene Focus sheet: Date + quiet Sweep/Orbit/Stash links, 1-line Quick Capture, quiet 1-line overdue link to /stash,
 *   Capacity Vessel, Active Focus Card, and Today's clean task list with Linear-speed triage & 5-second Undo.
 * - Zero bottom drawer clutter (Overdue, Archive, Daily Log & Evening Votes live on /stash; Habits live on /habits).
 */
export function FocusDesk(p: FocusDeskProps) {
  const { dayKey } = p;
  const router = useRouter();
  const blocks = useBlocks();
  const [items, setItems] = useState<ItemData[] | null>(null);
  const [weekItems, setWeekItems] = useState<ItemData[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sel, setSel] = useState<number | null>(null);
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set());
  const [editing, setEditing] = useState<number | null>(null);
  const [sheet, setSheet] = useState<"sweep" | "orbit" | null>(null);
  const [zen, setZen] = useState(false);
  const [relief, setRelief] = useState(false);
  const [hoverId, setHoverId] = useState<number | null>(null);
  /** A calm one-line note (PO-6: no free slot left); not an error, gone after 5 s. */
  const [notice, setNotice] = useState<string | null>(null);
  const [focusId, setFocusId] = useDeskFocus(dayKey);
  const undo = useUndo();
  const root = useRef<HTMLDivElement>(null);
  const prefs = calendarPrefs(p.schedule);
  const week = weekLabel(dayKey, prefs.weekStart);

  const knownBlocks = useMemo(() => new Set(blocks.list.map((b) => b.key)), [blocks.list]);
  const streams: CaptureStream[] = useMemo(
    () => (p.quarter?.streams ?? []).filter((s) => s.status !== "archived").map((s) => ({ id: s.stream, label: s.name })),
    [p.quarter],
  );
  const streamInfo = useMemo(() => new Map((p.quarter?.streams ?? []).map((s) => [s.stream, s])), [p.quarter]);

  const seq = useRef(0);
  const load = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const data = await vaultApi.items(dayKey, dayKey, dayKey, week);
      if (mine === seq.current) {
        setItems(data.items);
        setWeekItems(data.week_items ?? []);
        setLoadError(null);
      }
    } catch (err) {
      if (mine === seq.current) setLoadError(err instanceof Error && err.message ? err.message : "Could not load today's items");
    }
  }, [dayKey, week]);

  useEffect(() => {
    void load();
    const id = setInterval(() => void load(), 60_000);
    const onCaptured = () => { void load(); p.onPlanChanged(); };
    window.addEventListener(CAPTURED_EVENT, onCaptured);
    return () => { clearInterval(id); window.removeEventListener(CAPTURED_EVENT, onCaptured); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- onPlanChanged is a fresh closure each render; listener needs latest load
  }, [load]);

  const split = useMemo(() => splitDesk(items ?? [], dayKey), [items, dayKey]);
  const focusItem = split.today.find((i) => i.id === focusId && i.status === "open") ?? null;
  const list = useMemo(() => sortToday(split.today, focusItem?.id ?? null), [split.today, focusItem]);
  const rows = useMemo(() => [...(focusItem ? [focusItem] : []), ...list], [focusItem, list]);
  const openToday = useMemo(() => rows.filter((i) => i.status === "open"), [rows]);
  const doneToday = useMemo(() => split.today.filter((i) => i.done), [split.today]);
  const openCount = openToday.length;
  const doneCount = doneToday.length;
  const selected = rows.find((r) => r.id === sel) ?? null;
  const v = useMemo(
    () => vessel(openToday, { day: p.day, nowMin: p.nowMin, mode: p.today?.mode, events: p.events }),
    [openToday, p.day, p.nowMin, p.today?.mode, p.events],
  );
  const reliefOn = relief && v.over > 0;
  const reliefIds = useMemo(() => new Set(reliefOn ? reliefCandidates(openToday, v) : []), [reliefOn, openToday, v]);

  const act = useCallback(
    async (optimistic: (list: ItemData[]) => ItemData[], write: () => Promise<unknown>, undoLabel?: string, revert?: () => Promise<unknown>) => {
      setError(null);
      seq.current++;
      setItems((cur) => (cur ? optimistic(cur) : cur));
      let ok = false;
      try {
        await write();
        ok = true;
        if (undoLabel && revert) {
          undo.show(undoLabel, async () => {
            try { await revert(); } finally { await load(); p.onPlanChanged(); }
          });
        }
      } catch (err) {
        setError(err instanceof Error && err.message ? err.message : "Could not save");
      } finally {
        void load();
      }
      return ok;
    },
    [load, undo, p],
  );

  const toggleDone = useCallback(
    (item: ItemData) => {
      const next = item.status === "open" ? "done" : "open";
      const row = root.current?.querySelector(`[data-desk-row="${item.id}"]`);
      if (row && next === "done") {
        row.classList.remove("niy-flash");
        void (row as HTMLElement).offsetWidth;
        row.classList.add("niy-flash");
      }
      void act(
        (l) => l.map((i) => (i.id === item.id ? { ...i, status: next, done: next === "done" } : i)),
        () => vaultApi.patchItem(item.id!, { status: next }),
        next === "done" ? `Done: ${item.title}` : `Reopened: ${item.title}`,
        () => vaultApi.patchItem(item.id!, { status: item.status }),
      );
    },
    [act],
  );

  const move = useCallback(
    async (item: ItemData, m: Move) => {
      const plan = movePatch(item, m, dayKey, week);
      if (!plan) return false;
      if (m === "someday" && !item.stream) {
        setError(`${MOVE_LABEL[m]} needs a stream: give “${item.title}” a stream first (it stays on today).`);
        return false;
      }
      return act(
        (l) => l.filter((i) => i.id !== item.id || m === "today"),
        async () => {
          await vaultApi.patchItem(item.id!, plan.patch);
          if (m === "week" || m === "someday" || item.lane) p.onPlanChanged();
        },
        `${MOVE_LABEL[m]}: ${item.title}`,
        () => vaultApi.patchItem(item.id!, plan.undo),
      );
    },
    [act, dayKey, week, p],
  );

  // PO-6: today's timed tasks hold time like events do: they block a slot and show on the rail ring.
  const timedTasks = useMemo(() => rows.filter((i) => i.status === "open" && isTimed(i)), [rows]);
  const ringEvents = useMemo<VaultEvent[]>(
    () => [...(p.events ?? []), ...timedTasks.map((i) => ({ title: i.title, calendar: "Niyyah", color: "var(--accent)", all_day: false, location: null, start_min: i.start_min, end_min: i.end_min }))],
    [p.events, timedTasks],
  );
  useEffect(() => {
    if (!notice) return;
    const id = setTimeout(() => setNotice(null), 5000);
    return () => clearTimeout(id);
  }, [notice]);

  /** PO-6 timebox (Shift+T, the row's clock): an open untimed row goes into the next free slot today for its estimate; Undo takes the time off. */
  const timebox = useCallback(
    async (item: ItemData) => {
      if (item.status !== "open" || isTimed(item)) return false;
      const need = itemMinutes(item);
      const slot = nextFreeSlot(p.day, p.nowMin, [...(p.events ?? []), ...timedTasks.filter((i) => i.id !== item.id)], need);
      const plan = slot && timeboxPatch(item, slot, dayKey);
      if (!slot || !plan) {
        setNotice(`No free slot left today for ${need} min: “${item.title}” stays untimed.`);
        return false;
      }
      setNotice(null);
      return act(
        (l) => l.map((i) => (i.id === item.id ? { ...i, scheduled_on: dayKey, start_min: slot.start_min, end_min: slot.end_min, all_day: false } : i)),
        () => vaultApi.patchItem(item.id!, plan.patch),
        `Timeboxed ${formatMinutes(slot.start_min)}–${formatMinutes(slot.end_min)}: ${item.title}`,
        () => vaultApi.patchItem(item.id!, plan.undo),
      );
    },
    [act, dayKey, p.day, p.nowMin, p.events, timedTasks],
  );

  const archive = useCallback(
    async (item: ItemData) => {
      const wasFocus = focusId === item.id;
      if (wasFocus) setFocusId(null);
      const ok = await act(
        (l) => l.filter((i) => i.id !== item.id),
        () => vaultApi.patchItem(item.id!, { archived: true }),
        `Archived: ${item.title}`,
        async () => {
          await vaultApi.patchItem(item.id!, { archived: false });
          if (wasFocus) setFocusId(item.id);
        },
      );
      if (!ok && wasFocus) setFocusId(item.id);
      return ok;
    },
    [act, focusId, setFocusId],
  );

  const rename = useCallback(
    (item: ItemData, text: string) => {
      setEditing(null);
      const clean = text.trim();
      if (!clean || clean === item.title) return;
      void act(
        (l) => l.map((i) => (i.id === item.id ? { ...i, title: clean } : i)),
        () => vaultApi.patchItem(item.id!, { text: clean }),
        `Renamed: ${clean}`,
        () => vaultApi.patchItem(item.id!, { text: item.title }),
      );
    },
    [act],
  );

  const toggleFocus = useCallback(
    (item: ItemData) => {
      if (focusId === item.id) {
        setFocusId(null);
        setZen(false);
      } else if (item.status === "open") {
        setFocusId(item.id);
      }
    },
    [focusId, setFocusId],
  );

  const reorder = useCallback(
    (item: ItemData, by: -1 | 1) => {
      const order = list.filter((i) => i.status === "open");
      const at = order.findIndex((i) => i.id === item.id);
      const to = at + by;
      if (at < 0 || to < 0 || to >= order.length) return;
      const before = order.map((i) => i.id!);
      const next = [...before];
      [next[at], next[to]] = [next[to], next[at]];
      const pos = new Map(next.map((id, n) => [id, n]));
      void act(
        (l) => l.map((i) => (pos.has(i.id!) ? { ...i, day_position: pos.get(i.id!)! } : i)),
        () => vaultApi.reorderItems(next),
        `Moved ${by < 0 ? "up" : "down"}: ${item.title}`,
        () => vaultApi.reorderItems(before),
      );
    },
    [act, list],
  );

  const batch = useCallback(
    async (action: "archive" | "move_week" | "done", targets: ItemData[]) => {
      const usable = targets.filter((i) => i.id !== null && (action === "archive" || i.status === "open"));
      if (!usable.length) return false;
      const ids = usable.map((i) => i.id!);
      const drop = new Set(ids);
      const undos =
        action === "archive"
          ? null
          : usable.map((i) => ({ id: i.id!, patch: action === "done" ? { status: i.status } : movePatch(i, "week", dayKey, week)?.undo ?? null }));
      const lostFocus = focusId !== null && drop.has(focusId) ? focusId : null;
      if (lostFocus !== null) setFocusId(null);
      const label = { archive: "Archived", move_week: "This week", done: "Done" }[action];
      const ok = await act(
        (l) => (action === "done" ? l.map((i) => (drop.has(i.id!) ? { ...i, status: "done", done: true } : i)) : l.filter((i) => !drop.has(i.id!))),
        async () => {
          await vaultApi.batchItems(action, ids, action === "move_week" ? { target_week: week } : {});
          p.onPlanChanged();
        },
        ids.length === 1 ? `${label}: ${usable[0].title}` : `${label}: ${ids.length} items`,
        async () => {
          if (!undos) await vaultApi.batchItems("restore", ids);
          else {
            const back = await Promise.allSettled(undos.filter((u) => u.patch).map((u) => vaultApi.patchItem(u.id, u.patch!)));
            const bad = back.find((r): r is PromiseRejectedResult => r.status === "rejected");
            if (bad) throw bad.reason;
          }
          if (lostFocus !== null) setFocusId(lostFocus);
        },
      );
      if (ok) setPicked(new Set());
      else if (lostFocus !== null) setFocusId(lostFocus);
      return ok;
    },
    [act, dayKey, week, focusId, setFocusId, p],
  );

  const togglePick = useCallback((id: number) => setPicked((cur) => {
    const next = new Set(cur);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  }), []);

  const openStashArchive = useCallback(() => router.push("/stash?tab=archive"), [router]);

  // Bubble-phase keys so the layout's g-chords always claim their second key first.
  const latest = useRef({ rows, selected, toggleDone, move, timebox, archive, reorder, toggleFocus, onCalendar: p.onCalendar, openStashArchive, zen, undo, picked, sheet });
  useEffect(() => {
    latest.current = { rows, selected, toggleDone, move, timebox, archive, reorder, toggleFocus, onCalendar: p.onCalendar, openStashArchive, zen, undo, picked, sheet };
  });
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const L = latest.current;
      if (L.sheet) return;
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "z" && !e.shiftKey) {
        if (typing(e.target) || !L.undo.active) return;
        e.preventDefault();
        void L.undo.run();
        return;
      }
      if (e.altKey && !e.metaKey && !e.ctrlKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
        if (typing(e.target) || e.defaultPrevented || !L.selected || L.selected.status !== "open") return;
        e.preventDefault();
        L.reorder(L.selected, e.key === "ArrowUp" ? -1 : 1);
        return;
      }
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || typing(e.target) || e.isComposing) return;
      const onButton = (e.target as HTMLElement | null)?.closest?.("button, a, [role=button]");
      const step = (d: number) => {
        if (!L.rows.length) return;
        const at = L.selected ? L.rows.findIndex((r) => r.id === L.selected!.id) : -1;
        const next = L.rows[Math.max(0, Math.min(L.rows.length - 1, at < 0 ? (d > 0 ? 0 : L.rows.length - 1) : at + d))];
        setSel(next.id);
        root.current?.querySelector(`[data-desk-row="${next.id}"]`)?.scrollIntoView({ block: "nearest" });
      };
      const it = L.selected;
      const open = it?.status === "open";
      const handled = (() => {
        if (e.shiftKey && (e.key === "A" || e.key === "a")) { setSheet("sweep"); return true; }
        if (e.shiftKey && (e.key === "T" || e.key === "t")) { if (it) { if (open) void L.timebox(it); return true; } return false; }
        // Archive (never hard-delete) from Focus Desk so Task.id and Mac DeviceCapture client_id stay intact across Undo.
        if (e.shiftKey && (e.key === "Backspace" || e.key === "Delete")) { if (it) { void L.archive(it); return true; } return false; }
        switch (e.key) {
          case "o": setSheet("orbit"); return true;
          case "j": case "ArrowDown": step(1); return true;
          case "k": case "ArrowUp": step(-1); return true;
          case "x": if (it) { L.toggleDone(it); return true; } return false;
          case " ": if (it && !onButton) { L.toggleDone(it); return true; } return false;
          case "e": if (it) { setEditing(it.id); return true; } return false;
          case "Enter": if (it && !onButton) { setEditing(it.id); return true; } return false;
          case "f": if (it) { if (open) L.toggleFocus(it); return true; } return false;
          case "t": if (it) { if (open) void L.move(it, "today"); return true; } return false;
          case "1": if (it) { if (open) void L.move(it, "tomorrow"); return true; } return false;
          case "s": if (it) { if (open) void L.move(it, "someday"); return true; } return false;
          case "w": if (it) { if (open) void L.move(it, "week"); return true; } return false;
          case "a": if (it) { void L.archive(it); return true; } L.openStashArchive(); return true;
          case "Backspace": case "Delete": if (it) { void L.archive(it); return true; } return false;
          case "d": L.onCalendar(); return true;
          case "n": document.getElementById("desk-capture")?.focus(); return true;
          case "Escape":
            if (L.zen) { setZen(false); return true; }
            if (L.picked.size) { setPicked(new Set()); return true; }
            if (L.selected) { setSel(null); return true; }
            return false;
          default: return false;
        }
      })();
      if (handled) e.preventDefault();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const next = nextUp(p.day, p.nowMin);
  const voteBlocks = blocks.list.filter((b) => b.counts_for_stars && !b.archived);
  const evening = isEvening(p.day, p.nowMin);
  const uncast = evening && voteBlocks.length > 0 && Object.keys(p.today?.blocks ?? {}).length === 0;
  const dim = zen && focusItem
    ? "opacity-25 transition-opacity duration-300 motion-reduce:transition-none hover:opacity-100 focus-within:opacity-100"
    : "transition-opacity duration-300 motion-reduce:transition-none";
  const longDate = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" }).format(new Date(`${dayKey}T00:00:00Z`));
  const tomorrow = useMemo(
    () => tomorrowStart(p.schedule, addDays(dayKey, 1), prefs.tz, knownBlocks, blocks.list),
    [p.schedule, dayKey, prefs.tz, knownBlocks, blocks.list],
  );
  const pickedRows = rows.filter((r) => picked.has(r.id!));
  const todayIdSet = useMemo(() => new Set(split.today.map((i) => i.id!).filter((id) => id !== null)), [split.today]);
  const overdueCount = split.overdue.length;
  const hasRunningTimer = useMemo(() => rows.some((r) => Boolean(r.timer_started_at)), [rows]);
  const hasDeadlines = useMemo(() => rows.some((r) => Boolean(r.deadline_at)), [rows]);
  const { nowMs: timerNowMs, liveTick } = useLiveTimer(hasRunningTimer, hasDeadlines);

  return (
    <div ref={root} data-desk="" data-zen={zen && focusItem ? "on" : "off"} className="mx-auto w-full max-w-[74rem]">
      <div className="grid gap-x-10 gap-y-8 lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]">
        {/* Left slim calm rail: full DayPreview clock (stepper, ring + fullscreen, NowCard), one Next, Mode/Stars, and This Week moved forward. */}
        <aside aria-label="Today's clock and this week" className={`order-2 space-y-4 lg:order-1 ${dim}`} data-zen-dim="">
          <div className="mx-auto w-full max-w-[18rem] lg:max-w-none">
            <DayPreview schedule={p.schedule} known={knownBlocks} today={dayKey} todayDay={p.day} nowMin={p.nowMin} todayEvents={ringEvents} canEdit hideNext />
            {/* One NEXT (PO-3): the nearer of the next prayer and the next block; the Now card under the ring shows none. */}
            {next && (
              <p className="mt-3 flex items-baseline justify-between gap-2 border-t border-[var(--border)] pt-2 text-small" data-testid="next-up" data-next-kind={next.kind}>
                <span className="mono text-[var(--muted-foreground)]">Next</span>
                <span className="min-w-0 truncate"><b className="font-semibold">{next.kind === "block" ? blocks.label(next.name) : next.name}</b> <span className="font-mono tabular-nums">{formatMinutes(next.at)}</span></span>
                <span className="font-mono text-xs tabular-nums text-[var(--muted-foreground)]">{countdown(next.inMin)}</span>
              </p>
            )}
            <div className="mt-2">
              <TopBar look="row" dateLabel={p.dateLabel} city={p.schedule.meta.city} editDay={dayKey} today={p.today} onSaved={p.onToday} />
            </div>
          </div>

          <ThisWeek
            quarter={p.quarter}
            objectives={p.objectives}
            pipelines={p.pipelines}
            goals={p.goals}
            weekLabel={week}
            weekItems={weekItems}
            todayIds={todayIdSet}
            onAddWeekly={async (text) => {
              await vaultApi.addItem({ text, target_week: week });
              await load();
            }}
            onPullWeekly={(item) => void move(item, "today")}
            onPullNow={(task: PipelineItemData) => {
              void (async () => {
                // Resolve the item's true scheduled_on (never fabricate day from label_date, which may come from due_on/start_on).
                let source = weekItems.find((i) => i.id === task.line) ?? items?.find((i) => i.id === task.line) ?? null;
                if (!source && task.label_date) {
                  try {
                    const res = await vaultApi.items(task.label_date, task.label_date);
                    source = res.items.find((i) => i.kind === "task" && i.id === task.line) ?? null;
                  } catch {
                    source = null;
                  }
                }
                let revertPatch: ItemPatch | null = null;
                if (source?.scheduled_on) {
                  const prevTimed = !source.all_day && source.start_min !== null && source.end_min !== null
                    ? { start_min: source.start_min, end_min: source.end_min }
                    : {};
                  revertPatch = { lane: "now", day: source.scheduled_on, ...prevTimed };
                } else if (!task.label_date || (source && !source.due_on && !source.start_on)) {
                  revertPatch = { lane: "now" };
                }
                await act(
                  (l) => l,
                  async () => { await vaultApi.patchItem(task.line, { day: dayKey }); p.onPlanChanged(); },
                  revertPatch ? `Today: ${task.text}` : undefined,
                  revertPatch ? async () => { await vaultApi.patchItem(task.line, revertPatch); } : undefined,
                );
              })();
            }}
            onChanged={() => { void load(); p.onPlanChanged(); }}
            onTick={p.onTickGoal}
          />
        </aside>

        {/* Main serene Focus sheet: zero clutter! */}
        <section className="order-1 min-w-0 lg:order-2" aria-label="Focus desk">
          <div className={dim} data-zen-dim="">
            <div className="eyebrow mb-1 flex flex-wrap items-center gap-x-3 gap-y-1">
              <span>{dayLabel(dayKey, dayKey)} · {openCount} open{doneCount ? ` · ${doneCount} done` : ""}</span>
              <span className="ml-auto flex flex-wrap items-center gap-x-3 gap-y-1">
                <button
                  type="button"
                  onClick={() => setSheet("sweep")}
                  data-testid="sweep-trigger"
                  className="mono text-[var(--muted-foreground)] underline-offset-4 hover:text-[var(--foreground)] hover:underline"
                >
                  Sweep <kbd className="opacity-80">⇧A</kbd>
                </button>
                <button
                  type="button"
                  onClick={() => setSheet("orbit")}
                  data-orbit-trigger=""
                  className="mono text-[var(--muted-foreground)] underline-offset-4 hover:text-[var(--foreground)] hover:underline"
                >
                  Orbit <kbd className="opacity-80">o</kbd>
                </button>
                <Link
                  href="/stash"
                  data-testid="stash-link"
                  className="mono inline-flex items-center gap-1 text-[var(--muted-foreground)] underline-offset-4 hover:text-[var(--foreground)] hover:underline"
                >
                  <span>Stash{overdueCount > 0 ? ` (${overdueCount})` : ""}</span>
                  {uncast && <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]" title="Evening votes waiting in Stash" data-testid="votes-hint" />}
                </Link>
              </span>
            </div>

            <h1 className="heading-elegant mb-4 text-display">{longDate}</h1>
            <QuickCaptureBar streams={streams} today={dayKey} weekStart={prefs.weekStart} inputId="desk-capture" />
          </div>

          {notice && (
            <p role="status" data-testid="timebox-notice" className="mt-3 border-l-2 border-[var(--control-border)] pl-3 text-small text-[var(--muted-foreground)]">
              {notice}
            </p>
          )}
          {(error || loadError) && (
            <p role="alert" className="mt-3 border-l-2 border-[var(--destructive)] pl-3 text-small text-[var(--destructive)]">
              {error ?? loadError}
            </p>
          )}

          {/* Active Focus Card (elevated via `f`) */}
          {focusItem && (
            <section
              id={`desk-row-${focusItem.id}`}
              aria-label="Focus"
              data-testid="focus-card"
              data-desk-row={focusItem.id}
              data-check-row=""
              onClick={(e) => { if (e.shiftKey) togglePick(focusItem.id!); else setSel(focusItem.id); }}
              data-picked={picked.has(focusItem.id!) || undefined}
              data-relief={reliefIds.has(focusItem.id!) || undefined}
              onMouseEnter={() => setHoverId(focusItem.id)}
              onMouseLeave={() => setHoverId(null)}
              className={`mt-7 border border-[var(--control-border)] bg-[var(--surface)] px-5 py-4 shadow-[inset_3px_0_0_var(--accent)] ${sel === focusItem.id || picked.has(focusItem.id!) ? "outline outline-2 outline-offset-2 outline-[var(--focus,var(--accent))]" : ""}`}
            >
              <div className="flex items-center justify-between gap-3">
                <span className="eyebrow">Focus</span>
                <span className="flex items-center gap-1.5">
                  <button
                    type="button"
                    aria-pressed={zen}
                    onClick={(e) => { e.stopPropagation(); setZen((z) => !z); }}
                    title="Zen: dim everything else"
                    className={`${QUIET_BTN} inline-flex items-center gap-1.5 aria-pressed:bg-[var(--foreground)] aria-pressed:text-[var(--background)]`}
                  >
                    <Moon size={13} aria-hidden="true" />Zen
                  </button>
                  <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); toggleFocus(focusItem); }}
                    className={QUIET_BTN}
                    aria-label="Clear focus"
                  >
                    Clear
                  </button>
                </span>
              </div>
              <div className="mt-3 flex items-start gap-3">
                <span className="pt-1.5">
                  <Checkbox checked={focusItem.done} label={`Done: ${focusItem.title}`} onChange={() => toggleDone(focusItem)} />
                </span>
                {editing === focusItem.id
                  ? <EditTitle item={focusItem} onDone={rename} onCancel={() => setEditing(null)} big />
                  : <p className="min-w-0 flex-1 break-words font-serif text-[1.5rem] leading-tight" onDoubleClick={() => setEditing(focusItem.id)}>{focusItem.title}</p>}
              </div>
              <div className="mt-2 pl-7">
                <Pips item={focusItem} stream={focusItem.stream ? streamInfo.get(focusItem.stream) : undefined} today={dayKey} nowMs={timerNowMs} liveTick={liveTick} tz={prefs.tz} />
              </div>
            </section>
          )}

          <div className={dim} data-zen-dim="">
            {/* Tiny quiet 1-line link when overdue items exist — the full rollover desk lives on /stash! */}
            {overdueCount > 0 && (
              <div data-testid="overdue-hint" className="mt-5 flex items-center justify-between border-y border-[var(--border)] py-1.5 text-small">
                <span className="text-[var(--muted-foreground)]">
                  <b className="font-mono font-semibold text-[var(--foreground)]">{overdueCount}</b> overdue from earlier
                </span>
                <Link href="/stash?tab=overdue" className="mono text-[var(--accent)] underline-offset-4 hover:underline">
                  Stash →
                </Link>
              </div>
            )}

            {/* Razor-thin Daily Capacity Vessel */}
            {items !== null && <CapacityVessel v={v} hoverId={hoverId} relief={reliefOn} onRelief={() => setRelief((r) => !r)} />}
            {reliefOn && (
              <p className="mt-1 text-micro text-[var(--muted-foreground)]" data-testid="relief-hint">
                Relief: the marked rows are the lightest. Press <kbd className="mono">w</kbd> or <kbd className="mono">1</kbd> on one to make room.
              </p>
            )}

            {pickedRows.length > 0 && (
              <div role="toolbar" aria-label="Selected items" data-testid="batch-bar" className="mt-4 flex flex-wrap items-center gap-1.5 border border-[var(--control-border)] bg-[var(--surface)] px-3 py-2">
                <span className="mono mr-auto text-[var(--foreground)]">{pickedRows.length} selected</span>
                <button type="button" className={QUIET_BTN} onClick={() => void batch("archive", pickedRows)}>Archive</button>
                <button type="button" className={QUIET_BTN} onClick={() => void batch("move_week", pickedRows)}>This week</button>
                <button type="button" className={QUIET_BTN} onClick={() => void batch("done", pickedRows)}>Done</button>
                <button type="button" className={`${QUIET_BTN} text-[var(--muted-foreground)]`} onClick={() => setPicked(new Set())} aria-label="Clear selection">Clear</button>
              </div>
            )}

            {/* Today's Clean Task List */}
            <section aria-label="Today" className="mt-4">
              {items === null && !loadError && <p role="status" className="text-small text-[var(--muted-foreground)]">Loading today…</p>}
              {items !== null && list.length === 0 && !focusItem && (
                <p className="py-8 text-small text-[var(--muted-foreground)]">
                  Nothing committed for today. Capture above, or pull something in from This week on the left.
                </p>
              )}
              <ul
                role="listbox"
                aria-label="Today's items"
                aria-multiselectable="true"
                aria-activedescendant={sel !== null ? `desk-row-${sel}` : undefined}
                className="grid"
              >
                {list.map((item) => (
                  <Row
                    key={item.id}
                    item={item}
                    selected={sel === item.id}
                    picked={picked.has(item.id!)}
                    relief={reliefIds.has(item.id!)}
                    editing={editing === item.id}
                    focused={focusId === item.id}
                    today={dayKey}
                    nowMin={p.nowMin}
                    nowMs={timerNowMs}
                    liveTick={liveTick}
                    tz={prefs.tz}
                    stream={item.stream ? streamInfo.get(item.stream) : undefined}
                    onSelect={(multi) => { if (multi) togglePick(item.id!); else setSel(item.id); }}
                    onHover={(on) => setHoverId(on ? item.id : null)}
                    onToggle={() => toggleDone(item)}
                    onEdit={() => setEditing(item.id)}
                    onRename={rename}
                    onCancelEdit={() => setEditing(null)}
                    onFocus={() => toggleFocus(item)}
                    onMove={(m) => void move(item, m)}
                    onTimebox={() => void timebox(item)}
                    onArchive={() => void archive(item)}
                    onReorder={(by) => reorder(item, by)}
                  />
                ))}
              </ul>
            </section>
          </div>
        </section>
      </div>

      <Dialog.Root open={sheet === "orbit"} onOpenChange={(open) => setSheet(open ? "orbit" : null)}>
        <Dialog.Portal>
          <Dialog.Overlay className="vis-overlay" />
          <Dialog.Content
            className="vis-dialog"
            aria-describedby={undefined}
            data-shortcut-help=""
            onOpenAutoFocus={(e) => { e.preventDefault(); (e.currentTarget as HTMLElement).focus(); }}
            onEscapeKeyDown={(e) => {
              const canvas = document.querySelector<HTMLCanvasElement>(".vis-dialog canvas");
              if (canvas?.dataset.selected === "true") { e.preventDefault(); canvas.dispatchEvent(new Event("orbit-clear")); }
            }}
            onCloseAutoFocus={(e) => { e.preventDefault(); root.current?.querySelector<HTMLButtonElement>("[data-orbit-trigger]")?.focus(); }}
          >
            <Dialog.Title className="sr-only">Niyyah Orbit</Dialog.Title>
            <Dialog.Close className="vis-close" aria-label="Close orbit">Close ×</Dialog.Close>
            <VisualStudio lens="Orbit" quarter={p.quarter} schedule={p.schedule} today={dayKey} autoFocus />
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>

      <SweepSheet
        open={sheet === "sweep"}
        onOpenChange={(o) => setSheet(o ? "sweep" : null)}
        done={doneToday}
        openItems={openToday}
        tomorrow={tomorrow}
        undo={undo}
        error={error}
        onArchiveDone={() => batch("archive", doneToday)}
        onTriage={(item, m) => (m === "archive" ? archive(item) : move(item, m === "week" ? "week" : "tomorrow"))}
      />

      {sheet !== "sweep" && <UndoToast undo={undo} />}
    </div>
  );
}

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

function Pips({ item, stream, today, nowMs, liveTick, tz }: { item: ItemData; stream?: { name: string; color: string }; today: string; nowMs: number; liveTick: boolean; tz: string }) {
  const est = item.est_minutes ?? readEstimate(item.description);
  const timed = item.start_min !== null && item.end_min !== null && !item.all_day;
  const safeLink = safeHttpUrl(item.link);
  const deadline = formatDeadline(item.deadline_at, nowMs, tz);
  const tracked = liveTrackedSeconds(item.tracked_seconds, item.timer_started_at, nowMs);
  const trackedText = tracked.running
    ? formatTrackedDuration(tracked.seconds, liveTick)
    : tracked.seconds > 0
      ? formatTrackedDuration(tracked.seconds, false)
      : "";
  const deadlineOverdue = Boolean(deadline?.overdue && item.status === "open");
  const due = dueBadge(item, today);
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-micro text-[var(--muted-foreground)]">
      {stream && (
        <span className="inline-flex items-center gap-1.5 normal-case">
          <span className="h-2 w-2 rounded-full" style={{ background: colorVar(stream.color) }} aria-hidden="true" />
          {stream.name}
        </span>
      )}
      {item.weight > 0 && (
        <span aria-label={`Weight ${item.weight}`} title={`Weight ${item.weight}`} className="tracking-[0.2em] text-[var(--accent)]">
          {"●".repeat(item.weight)}
          <span className="text-[var(--muted-foreground)] opacity-60">{"○".repeat(3 - item.weight)}</span>
        </span>
      )}
      {due && (
        <span
          data-testid="item-due"
          data-overdue={due.overdue ? "true" : undefined}
          title={due.title}
          className={`inline-flex items-center gap-1 tabular-nums ${due.overdue ? "font-semibold text-[var(--destructive)]" : "text-[var(--foreground)]"}`}
        >
          <CalendarClock size={11} aria-hidden="true" />
          {due.label}
        </span>
      )}
      {timed && <span>{hhmm(item.start_min!)}–{hhmm(item.end_min!)}</span>}
      {est !== null && <span>~{formatEstimate(est)}</span>}
      {deadline && (
        <span
          data-testid="item-deadline"
          data-overdue={deadlineOverdue ? "true" : undefined}
          title={`Deadline: ${deadline.title}`}
          className={`inline-flex items-center gap-1 tabular-nums ${deadlineOverdue ? "font-semibold text-[var(--destructive)]" : ""}`}
        >
          <Clock size={11} aria-hidden="true" />
          {deadline.label}
        </span>
      )}
      {trackedText && (
        <span
          data-testid="item-tracked"
          data-live-timer={tracked.running ? "true" : undefined}
          title={tracked.running ? "Live timer running" : "Tracked time"}
          className={
            tracked.running
              ? "inline-flex items-center gap-1.5 border border-[var(--accent)] bg-[var(--accent-light)] px-1.5 py-0.5 font-semibold tabular-nums text-[var(--accent)]"
              : "inline-flex items-center gap-1 tabular-nums"
          }
        >
          {tracked.running ? (
            <>
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent)] animate-pulse motion-reduce:animate-none" aria-hidden="true" />
              <span>LIVE</span>
              <span>{trackedText}</span>
            </>
          ) : (
            <>
              <Timer size={11} aria-hidden="true" />
              <span>{trackedText}</span>
            </>
          )}
        </span>
      )}
      {safeLink && (
        <a
          href={safeLink}
          target="_blank"
          rel="noopener noreferrer"
          data-testid="item-link"
          title={safeLink}
          onClick={(e) => e.stopPropagation()}
          className="inline-flex max-w-[14rem] items-center gap-1 truncate normal-case text-[var(--accent)] underline-offset-2 hover:underline"
        >
          <ExternalLink size={11} className="shrink-0" aria-hidden="true" />
          <span className="truncate">{linkHost(safeLink)}</span>
        </a>
      )}
      {(item.rollover_count ?? 0) > 0 && <span title={`Carried forward ${item.rollover_count} time${item.rollover_count === 1 ? "" : "s"}`}>↻{item.rollover_count}</span>}
      {item.products.map((t) => <span key={t}>#{t}</span>)}
    </span>
  );
}

function EditTitle({ item, onDone, onCancel, big = false }: { item: ItemData; onDone: (item: ItemData, text: string) => void; onCancel: () => void; big?: boolean }) {
  const [text, setText] = useState(item.title);
  const done = useRef(false);
  return (
    <input
      autoFocus
      value={text}
      maxLength={300}
      aria-label={`Edit: ${item.title}`}
      onChange={(e) => setText(e.target.value)}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Enter") { e.preventDefault(); done.current = true; onDone(item, text); }
        if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); done.current = true; onCancel(); }
      }}
      onBlur={() => { if (!done.current) onDone(item, text); }}
      className={`min-w-0 flex-1 border-0 border-b border-[var(--control-border)] bg-transparent outline-none ${big ? "font-serif text-[1.5rem] leading-tight" : "py-0.5 text-[0.9375rem]"}`}
    />
  );
}

function Row({
  item,
  selected,
  picked,
  relief,
  editing,
  focused,
  today,
  nowMin,
  nowMs,
  liveTick,
  tz,
  stream,
  onSelect,
  onHover,
  onToggle,
  onEdit,
  onRename,
  onCancelEdit,
  onFocus,
  onMove,
  onTimebox,
  onArchive,
  onReorder,
}: {
  item: ItemData;
  selected: boolean;
  picked: boolean;
  relief: boolean;
  editing: boolean;
  focused: boolean;
  today: string;
  /** Minutes since midnight: a timed row whose slot has ended dims, the one in progress gets an accent rule. */
  nowMin: number;
  nowMs: number;
  liveTick: boolean;
  tz: string;
  stream?: { name: string; color: string };
  onSelect: (multi: boolean) => void;
  onHover: (on: boolean) => void;
  onToggle: () => void;
  onEdit: () => void;
  onRename: (item: ItemData, text: string) => void;
  onCancelEdit: () => void;
  onFocus: () => void;
  onMove: (m: Move) => void;
  /** PO-6: into the next free slot today (Shift+T). */
  onTimebox: () => void;
  onArchive: () => void;
  onReorder: (by: -1 | 1) => void;
}) {
  const done = item.status !== "open";
  const slot = slotPhase(item, nowMin);
  return (
    <li
      id={`desk-row-${item.id}`}
      data-slot={slot ?? undefined}
      role="option"
      aria-selected={selected || picked}
      data-desk-row={item.id}
      data-check-row=""
      data-status={item.status}
      data-picked={picked || undefined}
      data-relief={relief || undefined}
      onClick={(e) => onSelect(e.shiftKey)}
      onMouseEnter={() => onHover(true)}
      onMouseLeave={() => onHover(false)}
      className={`group relative flex items-start gap-3 border-b border-[var(--border)] px-2 py-2.5 ${selected || picked ? "bg-[var(--surface)] shadow-[inset_2px_0_0_var(--accent)]" : "hover:bg-[var(--surface)]"} ${picked ? "outline outline-1 -outline-offset-1 outline-[var(--accent)]" : ""} ${slot === "past" && !selected && !picked ? "opacity-60 transition-opacity hover:opacity-100 focus-within:opacity-100 motion-reduce:transition-none" : ""} ${slot === "now" ? "before:absolute before:inset-y-1 before:left-0 before:w-0.5 before:bg-[var(--accent)]" : ""}`}
    >
      <span className="pt-1">
        <Checkbox checked={item.done} label={`Done: ${item.title}`} onChange={onToggle} />
      </span>
      <div className="min-w-0 flex-1">
        {editing
          ? <EditTitle item={item} onDone={onRename} onCancel={onCancelEdit} />
          : <p onDoubleClick={onEdit} className={`break-words text-[0.9375rem] leading-snug ${done ? "text-[var(--muted-foreground)] line-through" : ""}`}>{item.title}{item.status === "skipped" ? " (skipped)" : ""}</p>}
        <div className="mt-0.5"><Pips item={item} stream={stream} today={today} nowMs={nowMs} liveTick={liveTick} tz={tz} /></div>
      </div>
      <span className={`flex shrink-0 items-center ${selected ? "opacity-100" : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"} max-md:opacity-100`}>
        {!done && (
          <>
            <button type="button" className={`${ICON_BTN} max-sm:hidden`} aria-label={`Move up: ${item.title}`} title="Move up (Alt+↑)" onClick={(e) => { e.stopPropagation(); onReorder(-1); }}><ChevronUp size={14} aria-hidden="true" /></button>
            <button type="button" className={`${ICON_BTN} max-sm:hidden`} aria-label={`Move down: ${item.title}`} title="Move down (Alt+↓)" onClick={(e) => { e.stopPropagation(); onReorder(1); }}><ChevronDown size={14} aria-hidden="true" /></button>
            {!isTimed(item) && (
              <button type="button" className={ICON_BTN} data-timebox={item.id} aria-label={`Timebox: ${item.title}`} title="Timebox into the next free slot today (Shift+T)" onClick={(e) => { e.stopPropagation(); onTimebox(); }}><ClockPlus size={14} aria-hidden="true" /></button>
            )}
            <button type="button" className={ICON_BTN} aria-label={focused ? `Clear focus: ${item.title}` : `Focus: ${item.title}`} aria-pressed={focused} title="Focus (f)" onClick={(e) => { e.stopPropagation(); onFocus(); }}><Star size={14} aria-hidden="true" /></button>
            <button type="button" className={`${ICON_BTN} max-sm:hidden`} aria-label={`Tomorrow: ${item.title}`} title="Tomorrow (1)" onClick={(e) => { e.stopPropagation(); onMove("tomorrow"); }}><ArrowRight size={14} aria-hidden="true" /></button>
            <button type="button" className={`${ICON_BTN} max-sm:hidden`} aria-label={`This week: ${item.title}`} title="This week (w)" onClick={(e) => { e.stopPropagation(); onMove("week"); }}><CalendarRange size={14} aria-hidden="true" /></button>
            <button type="button" className={`${ICON_BTN} max-sm:hidden`} aria-label={`Someday: ${item.title}`} title="Someday (s)" onClick={(e) => { e.stopPropagation(); onMove("someday"); }}><Hourglass size={14} aria-hidden="true" /></button>
          </>
        )}
        <button type="button" className={ICON_BTN} aria-label={`Archive: ${item.title}`} title="Archive (a)" onClick={(e) => { e.stopPropagation(); onArchive(); }}><Archive size={14} aria-hidden="true" /></button>
      </span>
    </li>
  );
}
