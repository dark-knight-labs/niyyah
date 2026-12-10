"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { VisualStudio } from "@/components/visuals/visual-studio";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Archive, ArrowRight, CalendarRange, ChevronDown, ChevronUp, Hourglass, Moon, Star, Sun } from "lucide-react";
import { CapacityVessel } from "@/components/desk/capacity-vessel";
import { ArchiveSheet, SweepSheet, type Tomorrow } from "@/components/desk/desk-sheets";
import { cellItem, DominoMatrix, matrixStreams } from "@/components/desk/domino-matrix";
import { QuickCaptureBar } from "@/components/desk/quick-capture-bar";
import { UndoToast, useUndo } from "@/components/desk/undo-toast";
import { Checkbox } from "@/components/routine/checkbox";
import { HabitsPanel } from "@/components/routine/habits-panel";
import { NowCard } from "@/components/routine/now-card";
import { RoutineRing } from "@/components/routine/routine-ring";
import { TopBar } from "@/components/routine/top-bar";
import { CAPTURED_EVENT, useDeskFocus } from "@/hooks/use-desk-focus";
import { useBlocks } from "@/lib/blocks";
import { calendarPrefs } from "@/lib/calendar-prefs";
import { reliefCandidates, vessel } from "@/lib/capacity";
import { countdown, isEvening, Move, MOVE_LABEL, movePatch, nextPrayer, restoreBody, restoreFollowUp, sortToday, splitDesk } from "@/lib/desk";
import { buildMatrix, type MatrixRow } from "@/lib/domino-matrix";
import { addDays, type CaptureStream, dayLabel, formatEstimate, hhmm, readEstimate } from "@/lib/quick-capture";
import { formatMinutes, noonInTz, resolveDay, type ResolvedDay, type VaultScheduleData } from "@/lib/routine";
import { colorVar } from "@/lib/streams";
import { openNowItems } from "@/lib/this-week";
import { vaultApi } from "@/lib/vault-api";
import type { HabitsData, ItemData, PipelinesData, QuarterData, VaultDayData, VaultEvent, VaultLogEntry, VaultObjectivesData } from "@/lib/vault-types";
import { weekDates, weekLabel } from "@/lib/weekly";

type Drawer = "week" | "log" | "votes";
const DRAWERS: { id: Drawer; key: string; label: string }[] = [
  { id: "week", key: "w", label: "This week & streams" },
  { id: "log", key: "l", label: "Log & habits" },
  { id: "votes", key: "v", label: "Evening votes" },
];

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
  habits: HabitsData | null;
  habitsState: "loading" | "error" | "ready";
  onHabits: (h: HabitsData) => void;
  currentBlock?: string;
  quarter: QuarterData | null;
  pipelines: PipelinesData | null;
  objectives: VaultObjectivesData | null;
  /** The plan changed (an item moved in or out of a pipeline): reload it. */
  onPlanChanged: () => void;
  /** `d`: open the full calendar. */
  onCalendar: () => void;
}

/**
 * The Overview's Quiet Focus Desk: one capture line, the day's clock on the left, one elevated focus item, the capacity vessel, today's
 * committed list with the rollover of earlier unfinished items, and drawers (This week, Log & habits, Evening votes) that stay shut until
 * asked for, plus the Sweep (Shift+A) and the Archive (a with nothing picked). Linear-speed keys (j/k, x, e, f, t, 1, w, s, a, Alt+↑/↓,
 * Backspace, Shift+Backspace, Cmd/Ctrl+Z) act on the picked row; Shift+Click picks several for the batch bar. See lib/shortcuts.ts.
 */
export function FocusDesk(p: FocusDeskProps) {
  const { dayKey } = p;
  const [items, setItems] = useState<ItemData[] | null>(null);
  const [weekItems, setWeekItems] = useState<ItemData[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sel, setSel] = useState<number | null>(null);
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set());
  const [editing, setEditing] = useState<number | null>(null);
  const [drawer, setDrawer] = useState<Drawer | null>(null);
  const [sheet, setSheet] = useState<"sweep" | "archive" | "orbit" | null>(null);
  const [zen, setZen] = useState(false);
  const [rollOpen, setRollOpen] = useState(true);
  const [relief, setRelief] = useState(false);
  const [hoverId, setHoverId] = useState<number | null>(null);
  const [focusId, setFocusId] = useDeskFocus(dayKey);
  const undo = useUndo();
  const root = useRef<HTMLDivElement>(null);
  const prefs = calendarPrefs(p.schedule);
  const week = weekLabel(dayKey, prefs.weekStart);

  const streams: CaptureStream[] = useMemo(() => (p.quarter?.streams ?? []).filter((s) => s.status !== "archived").map((s) => ({ id: s.stream, label: s.name })), [p.quarter]);
  const streamInfo = useMemo(() => new Map((p.quarter?.streams ?? []).map((s) => [s.stream, s])), [p.quarter]);

  const seq = useRef(0);
  const load = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const data = await vaultApi.items(dayKey, dayKey, dayKey, week);
      if (mine === seq.current) { setItems(data.items); setWeekItems(data.week_items ?? []); setLoadError(null); }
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
    // eslint-disable-next-line react-hooks/exhaustive-deps -- onPlanChanged is a fresh closure each render; the listener only needs the latest load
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
  const v = useMemo(() => vessel(openToday, { day: p.day, nowMin: p.nowMin, mode: p.today?.mode, events: p.events }), [openToday, p.day, p.nowMin, p.today?.mode, p.events]);
  const reliefOn = relief && v.over > 0;
  const reliefIds = useMemo(() => new Set(reliefOn ? reliefCandidates(openToday, v) : []), [reliefOn, openToday, v]);

  /**
   * Apply a change on screen at once, write it, then reload; on a refusal show why (the reload puts the row back). True when it saved.
   * The optimistic list wins over any read already in flight (the 60 s poll, an earlier change's reload): bumping `seq` drops their result.
   */
  const act = useCallback(async (optimistic: (list: ItemData[]) => ItemData[], write: () => Promise<unknown>, undoLabel?: string, revert?: () => Promise<unknown>) => {
    setError(null);
    seq.current++;
    setItems((cur) => (cur ? optimistic(cur) : cur));
    let ok = false;
    try {
      await write();
      ok = true;
      if (undoLabel && revert) undo.show(undoLabel, async () => { try { await revert(); } finally { await load(); p.onPlanChanged(); } });
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : "Could not save");
    } finally {
      void load();
    }
    return ok;
  }, [load, undo, p]);

  const toggleDone = useCallback((item: ItemData) => {
    const next = item.status === "open" ? "done" : "open";
    const row = root.current?.querySelector(`[data-desk-row="${item.id}"]`);
    if (row && next === "done") { row.classList.remove("niy-flash"); void (row as HTMLElement).offsetWidth; row.classList.add("niy-flash"); }
    void act((l) => l.map((i) => (i.id === item.id ? { ...i, status: next, done: next === "done" } : i)),
      () => vaultApi.patchItem(item.id!, { status: next }), next === "done" ? `Done: ${item.title}` : `Reopened: ${item.title}`,
      () => vaultApi.patchItem(item.id!, { status: item.status }));
  }, [act]);

  const move = useCallback(async (item: ItemData, m: Move) => {
    const plan = movePatch(item, m, dayKey, week);   // null for a finished row: nothing to triage
    if (!plan) return false;
    if (m === "someday" && !item.stream) { setError(`${MOVE_LABEL[m]} needs a stream: give “${item.title}” a stream first (it stays on today).`); return false; }
    return act((l) => l.filter((i) => i.id !== item.id || m === "today"),
      async () => { await vaultApi.patchItem(item.id!, plan.patch); if (m === "week" || m === "someday" || item.lane) p.onPlanChanged(); },
      `${MOVE_LABEL[m]}: ${item.title}`, () => vaultApi.patchItem(item.id!, plan.undo));
  }, [act, dayKey, week, p]);

  const archive = useCallback(async (item: ItemData) => {
    const wasFocus = focusId === item.id;
    if (wasFocus) setFocusId(null);
    const ok = await act((l) => l.filter((i) => i.id !== item.id), () => vaultApi.patchItem(item.id!, { archived: true }), `Archived: ${item.title}`,
      async () => { await vaultApi.patchItem(item.id!, { archived: false }); if (wasFocus) setFocusId(item.id); });
    if (!ok && wasFocus) setFocusId(item.id);
    return ok;
  }, [act, focusId, setFocusId]);

  const remove = useCallback(async (item: ItemData) => {
    const wasFocus = focusId === item.id;
    if (wasFocus) setFocusId(null);
    const ok = await act((l) => l.filter((i) => i.id !== item.id), () => vaultApi.removeItem(item.id!), `Deleted: ${item.title}`, async () => {
      const made = await vaultApi.addItem(restoreBody(item));
      const again = restoreFollowUp(item);   // a dated pipeline item: re-made in its lane, then back on its day and time
      if (again && made.id !== null) await vaultApi.patchItem(made.id, again);
      if (wasFocus && made.id !== null) setFocusId(made.id);
    });
    if (!ok && wasFocus) setFocusId(item.id);
  }, [act, focusId, setFocusId]);

  const rename = useCallback((item: ItemData, text: string) => {
    setEditing(null);
    const clean = text.trim();
    if (!clean || clean === item.title) return;
    void act((l) => l.map((i) => (i.id === item.id ? { ...i, title: clean } : i)), () => vaultApi.patchItem(item.id!, { text: clean }),
      `Renamed: ${clean}`, () => vaultApi.patchItem(item.id!, { text: item.title }));
  }, [act]);

  const toggleFocus = useCallback((item: ItemData) => {
    if (focusId === item.id) { setFocusId(null); setZen(false); } else if (item.status === "open") setFocusId(item.id);   // a finished row is never the focus
  }, [focusId, setFocusId]);

  /** Alt+↑ / Alt+↓: swap an open row with its open neighbour in today's list and save the whole order. */
  const reorder = useCallback((item: ItemData, by: -1 | 1) => {
    const order = list.filter((i) => i.status === "open");
    const at = order.findIndex((i) => i.id === item.id);
    const to = at + by;
    if (at < 0 || to < 0 || to >= order.length) return;
    const before = order.map((i) => i.id!);
    const next = [...before];
    [next[at], next[to]] = [next[to], next[at]];
    const pos = new Map(next.map((id, n) => [id, n]));
    void act((l) => l.map((i) => (pos.has(i.id!) ? { ...i, day_position: pos.get(i.id!)! } : i)), () => vaultApi.reorderItems(next),
      `Moved ${by < 0 ? "up" : "down"}: ${item.title}`, () => vaultApi.reorderItems(before));
  }, [act, list]);

  /** The batch bar and the sweep: one write for many rows, one Undo for all of them. */
  const batch = useCallback(async (action: "archive" | "move_week" | "done", targets: ItemData[]) => {
    const usable = targets.filter((i) => i.id !== null && (action === "archive" || i.status === "open"));
    if (!usable.length) return false;
    const ids = usable.map((i) => i.id!);
    const drop = new Set(ids);
    const undos = action === "archive" ? null : usable.map((i) => ({ id: i.id!, patch: action === "done" ? { status: i.status } : movePatch(i, "week", dayKey, week)?.undo ?? null }));
    const lostFocus = focusId !== null && drop.has(focusId) ? focusId : null;
    if (lostFocus !== null) setFocusId(null);
    const label = { archive: "Archived", move_week: "This week", done: "Done" }[action];
    const ok = await act(
      (l) => (action === "done" ? l.map((i) => (drop.has(i.id!) ? { ...i, status: "done", done: true } : i)) : l.filter((i) => !drop.has(i.id!))),
      async () => { await vaultApi.batchItems(action, ids, action === "move_week" ? { target_week: week } : {}); p.onPlanChanged(); },
      ids.length === 1 ? `${label}: ${usable[0].title}` : `${label}: ${ids.length} items`,
      async () => {
        if (!undos) await vaultApi.batchItems("restore", ids);
        else {
          const back = await Promise.allSettled(undos.filter((u) => u.patch).map((u) => vaultApi.patchItem(u.id, u.patch!)));
          const bad = back.find((r): r is PromiseRejectedResult => r.status === "rejected");
          if (bad) throw bad.reason;
        }
        if (lostFocus !== null) setFocusId(lostFocus);   // Undo puts the focus back with the row
      });
    if (ok) setPicked(new Set());
    else if (lostFocus !== null) setFocusId(lostFocus);   // refused: the row is back, so is its focus
    return ok;
  }, [act, dayKey, week, focusId, setFocusId, p]);

  const rollover = useCallback((targets: ItemData[], m: Move) => {
    const plans = targets.flatMap((item) => {
      const plan = movePatch(item, m, dayKey, week);
      return plan && (m !== "someday" || item.stream) ? [{ item, plan }] : [];
    });
    if (!plans.length) { setError(`${MOVE_LABEL[m]} needs a stream on each item.`); return; }
    const left = targets.length - plans.length;   // streamless items a lane move cannot take: they stay, and the notice says so
    const ids = new Set(plans.map((x) => x.item.id));
    setError(null);
    seq.current++;
    // Today: the rows leave the rollover for today's list at once; the other moves take them off the desk.
    setItems((cur) => cur && (m === "today"
      ? cur.map((i) => (ids.has(i.id) ? { ...i, day: dayKey, scheduled_on: dayKey } : i))
      : cur.filter((i) => !ids.has(i.id))));
    void (async () => {
      const results = await Promise.allSettled(plans.map((x) => vaultApi.patchItem(x.item.id!, x.plan.patch)));
      const done = plans.filter((_, n) => results[n].status === "fulfilled");
      const failed = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
      const notes = [
        ...(failed ? [`${results.length - done.length} could not move: ${failed.reason instanceof Error && failed.reason.message ? failed.reason.message : "could not save"}`] : []),
        ...(left ? [`${left} without a stream stayed (${MOVE_LABEL[m]} needs a stream)`] : []),
      ];
      if (notes.length) setError(`${notes.join(". ")}.`);
      if (done.length) {
        undo.show(done.length === 1 ? `${MOVE_LABEL[m]}: ${done[0].item.title}` : `${MOVE_LABEL[m]}: ${done.length} items`, async () => {
          try {
            const back = await Promise.allSettled(done.map((x) => vaultApi.patchItem(x.item.id!, x.plan.undo)));
            const bad = back.find((r): r is PromiseRejectedResult => r.status === "rejected");
            if (bad) throw bad.reason;
          } finally { await load(); p.onPlanChanged(); }
        });
        p.onPlanChanged();
      }
      void load();
    })();
  }, [dayKey, week, load, undo, p]);

  const togglePick = useCallback((id: number) => setPicked((cur) => { const next = new Set(cur); if (next.has(id)) next.delete(id); else next.add(id); return next; }), []);

  // Keys: bubble phase, after the layout's chords (g s, g h ...) have claimed their second key; see lib/shortcuts.ts.
  const latest = useRef({ rows, selected, drawer, toggleDone, move, remove, archive, reorder, toggleFocus, onCalendar: p.onCalendar, zen, undo, picked, sheet });
  useEffect(() => { latest.current = { rows, selected, drawer, toggleDone, move, remove, archive, reorder, toggleFocus, onCalendar: p.onCalendar, zen, undo, picked, sheet }; });
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const L = latest.current;
      if (L.sheet) return;   // a sheet (Radix dialog) has the keys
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
        if (e.shiftKey && (e.key === "Backspace" || e.key === "Delete")) { if (it) { void L.remove(it); return true; } return false; }
        switch (e.key) {
          case "o": setSheet("orbit"); return true;
          case "j": case "ArrowDown": step(1); return true;
          case "k": case "ArrowUp": step(-1); return true;
          case "x": if (it) { L.toggleDone(it); return true; } return false;
          case " ": if (it && !onButton) { L.toggleDone(it); return true; } return false;
          case "e": if (it) { setEditing(it.id); return true; } return false;
          case "Enter": if (it && !onButton) { setEditing(it.id); return true; } return false;
          // Triage keys act on open rows only: a finished row is never the focus and never moves (a lane would refuse it).
          case "f": if (it) { if (open) L.toggleFocus(it); return true; } return false;
          case "t": if (it) { if (open) void L.move(it, "today"); return true; } return false;
          case "1": if (it) { if (open) void L.move(it, "tomorrow"); return true; } return false;
          case "s": if (it) { if (open) void L.move(it, "someday"); return true; } return false;
          case "w": if (it) { if (open) void L.move(it, "week"); return true; } setDrawer((d) => (d === "week" ? null : "week")); return true;
          case "a": if (it) { void L.archive(it); return true; } setSheet("archive"); return true;
          case "l": setDrawer((d) => (d === "log" ? null : "log")); return true;
          case "v": setDrawer((d) => (d === "votes" ? null : "votes")); return true;
          case "Backspace": case "Delete": if (it) { void L.archive(it); return true; } return false;
          case "d": L.onCalendar(); return true;
          case "n": document.getElementById("desk-capture")?.focus(); return true;
          case "Escape":
            if (L.zen) { setZen(false); return true; }
            if (L.picked.size) { setPicked(new Set()); return true; }
            if (L.selected) { setSel(null); return true; }
            if (L.drawer) { setDrawer(null); return true; }
            return false;
          default: return false;
        }
      })();
      if (handled) e.preventDefault();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const prayer = nextPrayer(p.day, p.nowMin);
  const blocks = useBlocks();
  const voteBlocks = blocks.list.filter((b) => b.counts_for_stars && !b.archived);
  const evening = isEvening(p.day, p.nowMin);
  const uncast = evening && voteBlocks.length > 0 && Object.keys(p.today?.blocks ?? {}).length === 0;
  const dim = zen && focusItem
    ? "opacity-25 transition-opacity duration-300 motion-reduce:transition-none hover:opacity-100 focus-within:opacity-100"
    : "transition-opacity duration-300 motion-reduce:transition-none";
  const longDate = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" }).format(new Date(`${dayKey}T00:00:00Z`));
  const tomorrow = useMemo(() => tomorrowStart(p.schedule, addDays(dayKey, 1), prefs.tz, new Set(blocks.list.map((b) => b.key)), blocks.list), [p.schedule, dayKey, prefs.tz, blocks.list]);
  const pickedRows = rows.filter((r) => picked.has(r.id!));
  const weekDays = weekDates(dayKey, prefs.weekStart);
  const matrix = buildMatrix(weekDays, weekItems, matrixStreams(p.quarter, p.objectives), p.schedule, dayKey);

  return (
    <div ref={root} data-desk="" data-zen={zen && focusItem ? "on" : "off"} className="mx-auto w-full max-w-[72rem]">
      <div className="grid gap-x-12 gap-y-8 lg:grid-cols-[minmax(0,16rem)_minmax(0,1fr)]">
        {/* 2. Temporal strip: the day's clock, now and the next prayer, mode and stars. */}
        <aside aria-label="Today's clock" className={`order-2 lg:order-1 ${dim}`} data-zen-dim="">
          <div className="mx-auto w-full max-w-[13rem] font-clock lg:max-w-none">
            <RoutineRing day={p.day} nowMin={p.nowMin} events={p.events} />
          </div>
          <div className="font-clock"><NowCard day={p.day} nowMin={p.nowMin} /></div>
          {prayer && (
            <p className="mt-3 flex items-baseline justify-between gap-2 border-t border-[var(--border)] pt-2 text-small" data-testid="next-prayer">
              <span className="mono text-[var(--muted-foreground)]">Next</span>
              <span className="min-w-0 truncate"><b className="font-semibold">{prayer.name}</b> <span className="font-mono tabular-nums">{formatMinutes(prayer.at)}</span></span>
              <span className="font-mono text-xs tabular-nums text-[var(--muted-foreground)]">{countdown(prayer.inMin)}</span>
            </p>
          )}
          <div className="mt-2"><TopBar look="row" dateLabel={p.dateLabel} city={p.schedule.meta.city} editDay={dayKey} today={p.today} onSaved={p.onToday} /></div>
        </aside>

        <section className="order-1 min-w-0 lg:order-2" aria-label="Focus desk">
          {/* 1. The capture line, always ready. */}
          <div className={dim} data-zen-dim="">
            <p className="eyebrow mb-1 flex flex-wrap items-center gap-x-3">
              <span>{dayLabel(dayKey, dayKey)} · {openCount} open{doneCount ? ` · ${doneCount} done` : ""}</span>
              {(doneCount > 0 || evening) && (
                <button type="button" onClick={() => setSheet("sweep")} data-testid="sweep-trigger"
                  className="mono text-[var(--muted-foreground)] underline-offset-4 hover:text-[var(--foreground)] hover:underline">Sweep <kbd className="opacity-80">⇧A</kbd></button>
              )}
            </p>
            <h1 className="heading-elegant mb-4 text-display">{longDate}</h1>
            {/* A save fires CAPTURED_EVENT, which reloads the desk (see the effect above): no onSaved, so one read per capture. */}
            <QuickCaptureBar streams={streams} today={dayKey} weekStart={prefs.weekStart} inputId="desk-capture" />
          </div>

          {(error || loadError) && <p role="alert" className="mt-3 border-l-2 border-[var(--destructive)] pl-3 text-small text-[var(--destructive)]">{error ?? loadError}</p>}

          {/* 3. The one elevated focus item. */}
          {focusItem && (
            <section id={`desk-row-${focusItem.id}`} aria-label="Focus" data-testid="focus-card" data-desk-row={focusItem.id} data-check-row="" onClick={(e) => { if (e.shiftKey) togglePick(focusItem.id!); else setSel(focusItem.id); }}
              data-picked={picked.has(focusItem.id!) || undefined} data-relief={reliefIds.has(focusItem.id!) || undefined}
              onMouseEnter={() => setHoverId(focusItem.id)} onMouseLeave={() => setHoverId(null)}
              className={`mt-8 border border-[var(--control-border)] bg-[var(--surface)] px-5 py-4 shadow-[inset_3px_0_0_var(--accent)] ${sel === focusItem.id || picked.has(focusItem.id!) ? "outline outline-2 outline-offset-2 outline-[var(--focus,var(--accent))]" : ""}`}>
              <div className="flex items-center justify-between gap-3">
                <span className="eyebrow">Focus</span>
                <span className="flex items-center gap-1.5">
                  <button type="button" aria-pressed={zen} onClick={(e) => { e.stopPropagation(); setZen((z) => !z); }} title="Zen: dim everything else"
                    className={`${QUIET_BTN} inline-flex items-center gap-1.5 aria-pressed:bg-[var(--foreground)] aria-pressed:text-[var(--background)]`}><Moon size={13} aria-hidden="true" />Zen</button>
                  <button type="button" onClick={(e) => { e.stopPropagation(); toggleFocus(focusItem); }} className={QUIET_BTN} aria-label="Clear focus">Clear</button>
                </span>
              </div>
              <div className="mt-3 flex items-start gap-3">
                <span className="pt-1.5"><Checkbox checked={focusItem.done} label={`Done: ${focusItem.title}`} onChange={() => toggleDone(focusItem)} /></span>
                {editing === focusItem.id
                  ? <EditTitle item={focusItem} onDone={rename} onCancel={() => setEditing(null)} big />
                  : <p className="min-w-0 flex-1 break-words font-serif text-[1.5rem] leading-tight" onDoubleClick={() => setEditing(focusItem.id)}>{focusItem.title}</p>}
              </div>
              <div className="mt-2 pl-7"><Pips item={focusItem} stream={focusItem.stream ? streamInfo.get(focusItem.stream) : undefined} /></div>
            </section>
          )}

          <div className={dim} data-zen-dim="">
            {/* 4a. Rollover: only when earlier days left something open. */}
            {split.overdue.length > 0 && (
              <section aria-label="Unfinished from earlier" data-testid="rollover" className="mt-8 border-y border-[var(--border)] py-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <button type="button" onClick={() => setRollOpen((o) => !o)} aria-expanded={rollOpen} className="mr-auto text-small text-[var(--foreground)] hover:underline">
                    <b className="font-semibold">{split.overdue.length}</b> unfinished from earlier
                  </button>
                  {(["today", "week", "skip"] as Move[]).map((m) => (
                    <button key={m} type="button" className={QUIET_BTN} onClick={() => rollover(split.overdue, m)} aria-label={`All to ${MOVE_LABEL[m]}`}>{m === "skip" ? "Skip all" : `All → ${MOVE_LABEL[m]}`}</button>
                  ))}
                </div>
                {rollOpen && (
                  <ul className="mt-2 grid">
                    {split.overdue.map((item) => (
                      <li key={item.id} data-rollover-row={item.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-[var(--border)] py-1.5 first:border-t-0">
                        <span className="min-w-0 flex-1 break-words text-small">{item.title}</span>
                        <span className="font-mono text-xs text-[var(--muted-foreground)]">{dayLabel(item.day!, dayKey)}</span>
                        <span className="flex gap-1">
                          {(["today", "week", "skip"] as Move[]).map((m) => (
                            <button key={m} type="button" className={`${QUIET_BTN} min-h-7 px-2`} onClick={() => rollover([item], m)} aria-label={`${MOVE_LABEL[m]}: ${item.title}`}>{MOVE_LABEL[m]}</button>
                          ))}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}

            {/* 4b. The capacity vessel, then today's committed list. */}
            {items !== null && <CapacityVessel v={v} hoverId={hoverId} relief={reliefOn} onRelief={() => setRelief((r) => !r)} />}
            {reliefOn && <p className="mt-1 text-micro text-[var(--muted-foreground)]" data-testid="relief-hint">Relief: the marked rows are the lightest. Press <kbd className="mono">w</kbd> or <kbd className="mono">1</kbd> on one to make room.</p>}

            {pickedRows.length > 0 && (
              <div role="toolbar" aria-label="Selected items" data-testid="batch-bar" className="mt-4 flex flex-wrap items-center gap-1.5 border border-[var(--control-border)] bg-[var(--surface)] px-3 py-2">
                <span className="mono mr-auto text-[var(--foreground)]">{pickedRows.length} selected</span>
                <button type="button" className={QUIET_BTN} onClick={() => void batch("archive", pickedRows)}>Archive</button>
                <button type="button" className={QUIET_BTN} onClick={() => void batch("move_week", pickedRows)}>This week</button>
                <button type="button" className={QUIET_BTN} onClick={() => void batch("done", pickedRows)}>Done</button>
                <button type="button" className={`${QUIET_BTN} text-[var(--muted-foreground)]`} onClick={() => setPicked(new Set())} aria-label="Clear selection">Clear</button>
              </div>
            )}

            <section aria-label="Today" className="mt-4">
              {items === null && !loadError && <p role="status" className="text-small text-[var(--muted-foreground)]">Loading today…</p>}
              {items !== null && list.length === 0 && !focusItem && (
                <p className="py-6 text-small text-[var(--muted-foreground)]">Nothing committed for today. Type above to add one, or pull something in from This week <kbd className="mono">w</kbd>.</p>
              )}
              <ul role="listbox" aria-label="Today's items" aria-multiselectable="true" aria-activedescendant={sel !== null ? `desk-row-${sel}` : undefined} className="grid">
                {list.map((item) => (
                  <Row key={item.id} item={item} selected={sel === item.id} picked={picked.has(item.id!)} relief={reliefIds.has(item.id!)} editing={editing === item.id} focused={focusId === item.id} today={dayKey}
                    stream={item.stream ? streamInfo.get(item.stream) : undefined}
                    onSelect={(multi) => { if (multi) togglePick(item.id!); else setSel(item.id); }} onHover={(on) => setHoverId(on ? item.id : null)}
                    onToggle={() => toggleDone(item)} onEdit={() => setEditing(item.id)} onRename={rename} onCancelEdit={() => setEditing(null)}
                    onFocus={() => toggleFocus(item)} onMove={(m) => void move(item, m)} onArchive={() => void archive(item)} onReorder={(by) => reorder(item, by)} />
                ))}
              </ul>
            </section>

            {/* Drawers: a quiet hairline strip; nothing shows until one is asked for. */}
            <nav aria-label="Drawers" className="mt-10 flex flex-wrap gap-x-5 gap-y-1 border-t border-[var(--border)] pt-2">
              {DRAWERS.map((d) => (
                <button key={d.id} type="button" aria-expanded={drawer === d.id} aria-controls={`drawer-${d.id}`} onClick={() => setDrawer((cur) => (cur === d.id ? null : d.id))}
                  className="mono flex min-h-9 items-center gap-1.5 text-[var(--muted-foreground)] hover:text-[var(--foreground)] aria-expanded:text-[var(--foreground)] aria-expanded:shadow-[inset_0_-2px_0_var(--accent)]">
                  {d.label} <kbd className="font-mono text-micro opacity-80">{d.key}</kbd>
                  {d.id === "votes" && uncast && <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]" title="Not voted yet today" data-testid="votes-hint" />}
                </button>
              ))}
              <button type="button" onClick={() => setSheet("orbit")} data-orbit-trigger=""
                className="mono flex min-h-9 items-center gap-1.5 text-[var(--muted-foreground)] hover:text-[var(--foreground)]">Orbit <kbd className="font-mono text-micro opacity-80">o</kbd></button>
              <button type="button" onClick={() => setSheet("archive")} data-testid="archive-trigger"
                className="mono ml-auto flex min-h-9 items-center gap-1.5 text-[var(--muted-foreground)] hover:text-[var(--foreground)]">Archive <kbd className="font-mono text-micro opacity-80">a</kbd></button>
            </nav>
            {drawer && (
              <section id={`drawer-${drawer}`} aria-label={DRAWERS.find((d) => d.id === drawer)!.label} data-testid={`drawer-${drawer}`} className="mt-3">
                {drawer === "week" && <WeekDrawer quarter={p.quarter} pipelines={p.pipelines} objectives={p.objectives} today={dayKey} week={week} todayIds={new Set(split.today.map((i) => i.id!))}
                  weekItems={weekItems} matrix={matrix} dates={weekDays}
                  onPull={(id, text, lane) => void act((l) => l, async () => { await vaultApi.patchItem(id, { day: dayKey }); p.onPlanChanged(); }, `Today: ${text}`,
                    async () => { await vaultApi.patchItem(id, { lane }); })}
                  onPullWeekly={(item) => void move(item, "today")}
                  onAddWeekly={async (text) => { await vaultApi.addItem({ text, target_week: week }); await load(); }}
                  onSchedule={async (row, day, text) => { await vaultApi.addItem(cellItem(row, day, text)); await load(); p.onPlanChanged(); }} />}
                {drawer === "log" && <LogDrawer day={dayKey} habits={p.habits} habitsState={p.habitsState} current={p.currentBlock} today={p.today} onHabits={p.onHabits} onToday={p.onToday} />}
                {drawer === "votes" && <VotesDrawer day={dayKey} today={p.today} onToday={p.onToday} />}
              </section>
            )}
          </div>
        </section>
      </div>
      <Dialog.Root open={sheet === "orbit"} onOpenChange={open => setSheet(open ? "orbit" : null)}>
        <Dialog.Portal><Dialog.Overlay className="vis-overlay"/><Dialog.Content className="vis-dialog" aria-describedby={undefined}
          data-shortcut-help="" onOpenAutoFocus={e => { e.preventDefault(); (e.currentTarget as HTMLElement).focus(); /* not the Close button: the Orbit canvas takes focus once it mounts */ }} onEscapeKeyDown={e => {
            const canvas = document.querySelector<HTMLCanvasElement>(".vis-dialog canvas");
            if (canvas?.dataset.selected === "true") { e.preventDefault(); canvas.dispatchEvent(new Event("orbit-clear")); }
          }} onCloseAutoFocus={e=>{e.preventDefault();root.current?.querySelector<HTMLButtonElement>("[data-orbit-trigger]")?.focus();}}>
          <Dialog.Title className="sr-only">Niyyah Orbit</Dialog.Title>
          <Dialog.Close className="vis-close" aria-label="Close orbit">Close ×</Dialog.Close>
          <VisualStudio lens="Orbit" quarter={p.quarter} schedule={p.schedule} today={dayKey} autoFocus/>
        </Dialog.Content></Dialog.Portal>
      </Dialog.Root>
      <SweepSheet open={sheet === "sweep"} onOpenChange={(o) => setSheet(o ? "sweep" : null)} done={doneToday} openItems={openToday} tomorrow={tomorrow}
        undo={undo} error={error}
        onArchiveDone={() => batch("archive", doneToday)}
        onTriage={(item, m) => (m === "archive" ? archive(item) : move(item, m === "week" ? "week" : "tomorrow"))} />
      <ArchiveSheet open={sheet === "archive"} onOpenChange={(o) => setSheet(o ? "archive" : null)} streams={streams} today={dayKey} week={week}
        onChanged={() => { void load(); p.onPlanChanged(); }} />
      {sheet !== "sweep" && <UndoToast undo={undo} />}{/* the Sweep shows its own Undo inside the dialog */}
    </div>
  );
}

/** Tomorrow's Fajr and its first block after Fajr, for the Clean Slate. Nulls when the schedule cannot say. */
function tomorrowStart(schedule: VaultScheduleData, iso: string, tz: string, known: ReadonlySet<string>, list: { key: string; label: string }[]): Tomorrow {
  try {
    const day = resolveDay(schedule, noonInTz(iso, tz), known);
    const fajr = day.prayers.fajr ?? null;
    const first = [...day.blocks].sort((a, b) => a.startMin - b.startMin).find((b) => fajr === null || b.startMin >= fajr) ?? null;
    return { fajr, firstBlock: first ? { label: list.find((b) => b.key === first.block)?.label ?? first.block, start: first.startMin % 1440 } : null };
  } catch {
    return { fajr: null, firstBlock: null };
  }
}

function Pips({ item, stream }: { item: ItemData; stream?: { name: string; color: string } }) {
  const est = item.est_minutes ?? readEstimate(item.description);
  const timed = item.start_min !== null && item.end_min !== null && !item.all_day;
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-micro text-[var(--muted-foreground)]">
      {stream && <span className="inline-flex items-center gap-1.5 normal-case"><span className="h-2 w-2 rounded-full" style={{ background: colorVar(stream.color) }} aria-hidden="true" />{stream.name}</span>}
      {item.weight > 0 && <span aria-label={`Weight ${item.weight}`} title={`Weight ${item.weight}`} className="tracking-[0.2em] text-[var(--accent)]">{"●".repeat(item.weight)}<span className="text-[var(--muted-foreground)] opacity-60">{"○".repeat(3 - item.weight)}</span></span>}
      {timed && <span>{hhmm(item.start_min!)}–{hhmm(item.end_min!)}</span>}
      {est !== null && <span>~{formatEstimate(est)}</span>}
      {(item.rollover_count ?? 0) > 0 && <span title={`Carried forward ${item.rollover_count} time${item.rollover_count === 1 ? "" : "s"}`}>↻{item.rollover_count}</span>}
      {item.products.map((t) => <span key={t}>#{t}</span>)}
    </span>
  );
}

function EditTitle({ item, onDone, onCancel, big = false }: { item: ItemData; onDone: (item: ItemData, text: string) => void; onCancel: () => void; big?: boolean }) {
  const [text, setText] = useState(item.title);
  const done = useRef(false);
  return (
    <input autoFocus value={text} maxLength={300} aria-label={`Edit: ${item.title}`} onChange={(e) => setText(e.target.value)}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Enter") { e.preventDefault(); done.current = true; onDone(item, text); }
        if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); done.current = true; onCancel(); }
      }}
      onBlur={() => { if (!done.current) onDone(item, text); }}
      className={`min-w-0 flex-1 border-0 border-b border-[var(--control-border)] bg-transparent outline-none ${big ? "font-serif text-[1.5rem] leading-tight" : "py-0.5 text-[0.9375rem]"}`} />
  );
}

function Row({ item, selected, picked, relief, editing, focused, stream, onSelect, onHover, onToggle, onEdit, onRename, onCancelEdit, onFocus, onMove, onArchive, onReorder }: {
  item: ItemData; selected: boolean; picked: boolean; relief: boolean; editing: boolean; focused: boolean; today: string; stream?: { name: string; color: string };
  onSelect: (multi: boolean) => void; onHover: (on: boolean) => void; onToggle: () => void; onEdit: () => void; onRename: (item: ItemData, text: string) => void; onCancelEdit: () => void;
  onFocus: () => void; onMove: (m: Move) => void; onArchive: () => void; onReorder: (by: -1 | 1) => void;
}) {
  const done = item.status !== "open";
  return (
    <li id={`desk-row-${item.id}`} role="option" aria-selected={selected || picked} data-desk-row={item.id} data-check-row="" data-status={item.status}
      data-picked={picked || undefined} data-relief={relief || undefined}
      onClick={(e) => onSelect(e.shiftKey)} onMouseEnter={() => onHover(true)} onMouseLeave={() => onHover(false)}
      className={`group relative flex items-start gap-3 border-b border-[var(--border)] px-2 py-2.5 ${selected || picked ? "bg-[var(--surface)] shadow-[inset_2px_0_0_var(--accent)]" : "hover:bg-[var(--surface)]"} ${picked ? "outline outline-1 -outline-offset-1 outline-[var(--accent)]" : ""}`}>
      <span className="pt-1"><Checkbox checked={item.done} label={`Done: ${item.title}`} onChange={onToggle} /></span>
      <div className="min-w-0 flex-1">
        {editing
          ? <EditTitle item={item} onDone={onRename} onCancel={onCancelEdit} />
          : <p onDoubleClick={onEdit} className={`break-words text-[0.9375rem] leading-snug ${done ? "text-[var(--muted-foreground)] line-through" : ""}`}>{item.title}{item.status === "skipped" ? " (skipped)" : ""}</p>}
        <div className="mt-0.5"><Pips item={item} stream={stream} /></div>
      </div>
      <span className={`flex shrink-0 items-center ${selected ? "opacity-100" : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"} max-md:opacity-100`}>
        {!done && <>
          <button type="button" className={`${ICON_BTN} max-sm:hidden`} aria-label={`Move up: ${item.title}`} title="Move up (Alt+↑)" onClick={(e) => { e.stopPropagation(); onReorder(-1); }}><ChevronUp size={14} aria-hidden="true" /></button>
          <button type="button" className={`${ICON_BTN} max-sm:hidden`} aria-label={`Move down: ${item.title}`} title="Move down (Alt+↓)" onClick={(e) => { e.stopPropagation(); onReorder(1); }}><ChevronDown size={14} aria-hidden="true" /></button>
          <button type="button" className={ICON_BTN} aria-label={focused ? `Clear focus: ${item.title}` : `Focus: ${item.title}`} aria-pressed={focused} title="Focus (f)" onClick={(e) => { e.stopPropagation(); onFocus(); }}><Star size={14} aria-hidden="true" /></button>
          <button type="button" className={`${ICON_BTN} max-sm:hidden`} aria-label={`Tomorrow: ${item.title}`} title="Tomorrow (1)" onClick={(e) => { e.stopPropagation(); onMove("tomorrow"); }}><ArrowRight size={14} aria-hidden="true" /></button>
          <button type="button" className={`${ICON_BTN} max-sm:hidden`} aria-label={`This week: ${item.title}`} title="This week (w)" onClick={(e) => { e.stopPropagation(); onMove("week"); }}><CalendarRange size={14} aria-hidden="true" /></button>
          <button type="button" className={`${ICON_BTN} max-sm:hidden`} aria-label={`Someday: ${item.title}`} title="Someday (s)" onClick={(e) => { e.stopPropagation(); onMove("someday"); }}><Hourglass size={14} aria-hidden="true" /></button>
        </>}
        <button type="button" className={ICON_BTN} aria-label={`Archive: ${item.title}`} title="Archive (a)" onClick={(e) => { e.stopPropagation(); onArchive(); }}><Archive size={14} aria-hidden="true" /></button>
      </span>
    </li>
  );
}

function WeekDrawer({ quarter, pipelines, objectives, today, week, todayIds, weekItems, matrix, dates, onPull, onPullWeekly, onAddWeekly, onSchedule }: {
  quarter: QuarterData | null; pipelines: PipelinesData | null; objectives: VaultObjectivesData | null; today: string; week: string; todayIds: ReadonlySet<number>;
  weekItems: ItemData[]; matrix: MatrixRow[]; dates: string[];
  onPull: (id: number, text: string, lane: "now") => void; onPullWeekly: (item: ItemData) => void; onAddWeekly: (text: string) => Promise<void>;
  onSchedule: (row: MatrixRow, day: string, text: string) => Promise<void>;
}) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const weekly = new Map((objectives?.items ?? []).map((o) => [o.stream, o]));
  const streams = (quarter?.streams ?? []).filter((s) => s.status !== "archived");
  const shown = streams.filter((s) => weekly.get(s.stream)?.text || openNowItems(pipelines, s.stream).length);
  const bucket = weekItems.filter((i) => i.target_week === week && !i.scheduled_on && i.status === "open" && !i.archived_at);
  const info = new Map(streams.map((s) => [s.stream, s]));
  async function add() {
    const clean = text.trim();
    if (!clean) return;
    setError(null);
    try { await onAddWeekly(clean); setText(""); } catch (err) { setError(err instanceof Error && err.message ? err.message : "Could not add it"); }
  }
  return (
    <div className="grid gap-5">
      <DominoMatrix rows={matrix} dates={dates} today={today} onSchedule={onSchedule} />

      <section aria-label="This week's bucket" data-testid="week-bucket">
        <h3 className="eyebrow mb-1 flex justify-between"><span>This week · no day yet</span><span className="text-[var(--muted-foreground)]">{week}</span></h3>
        <div className="flex items-center gap-2 border-b border-[var(--control-border)]">
          <span className="mono select-none text-[var(--muted-foreground)]" aria-hidden="true">+</span>
          <input value={text} maxLength={300} onChange={(e) => setText(e.target.value)} aria-label="Add to this week" placeholder="Add to this week…"
            onKeyDown={(e) => { if (e.nativeEvent.isComposing) return; if (e.key === "Enter") { e.preventDefault(); void add(); } if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setText(""); (e.target as HTMLInputElement).blur(); } }}
            className="min-w-0 flex-1 border-0 bg-transparent py-1.5 text-small outline-none" />
        </div>
        {error && <p role="alert" className="mt-1 text-small text-[var(--destructive)]">{error}</p>}
        {bucket.length > 0 ? (
          <ul className="mt-1 grid">
            {bucket.map((i) => {
              const s = i.stream ? info.get(i.stream) : undefined;
              return (
                <li key={i.id} data-week-bucket={i.id} tabIndex={0} className="flex items-center gap-2 border-b border-[var(--border)] py-1.5 text-small last:border-b-0"
                  onKeyDown={(e) => { if (e.key === "t") { e.preventDefault(); e.stopPropagation(); onPullWeekly(i); } }}>
                  {s && <span className="h-2 w-2 rounded-full" style={{ background: colorVar(s.color) }} aria-hidden="true" />}
                  <span className="min-w-0 flex-1 break-words">{i.title}</span>
                  {i.est_minutes ? <span className="font-mono text-micro text-[var(--muted-foreground)]">~{formatEstimate(i.est_minutes)}</span> : null}
                  <button type="button" className={`${QUIET_BTN} min-h-7 px-2`} aria-label={`Today: ${i.title}`} title="Pull onto today (t)" onClick={() => onPullWeekly(i)}><Sun size={12} className="mr-1 inline" aria-hidden="true" />Today</button>
                </li>
              );
            })}
          </ul>
        ) : <p className="mt-1 text-micro text-[var(--muted-foreground)]">Nothing waiting. Press <kbd className="mono">w</kbd> on a row, or type “… this week” above.</p>}
      </section>

      {shown.length > 0 && (
        <ul className="grid gap-4" aria-label="Streams' Now">
          {shown.map((s) => {
            const o = weekly.get(s.stream);
            const now = openNowItems(pipelines, s.stream);
            return (
              <li key={s.stream}>
                <p className="flex items-center gap-2"><span className="h-2 w-2 rounded-full" style={{ background: colorVar(s.color) }} aria-hidden="true" />
                  <Link href={`/plan?stream=${s.stream}`} className="mono text-[var(--foreground)] hover:underline">{s.name}</Link>
                  {quarter && <span className="ml-auto font-mono text-micro text-[var(--muted-foreground)]">Wk {quarter.week_of_quarter}/{quarter.weeks_in_quarter}</span>}</p>
                {o?.text && <p className="mt-1 pl-4 text-small text-[var(--muted-foreground)]">Week goal: <span className={o.done ? "line-through" : "text-[var(--foreground)]"}>{o.text}</span></p>}
                {now.length > 0 && (
                  <ul className="mt-1 grid pl-4">
                    {now.map((t) => (
                      <li key={t.line} data-week-item={t.line} className="flex items-center gap-2 border-b border-[var(--border)] py-1.5 text-small last:border-b-0"
                        tabIndex={0} onKeyDown={(e) => { if (e.key === "t" && !todayIds.has(t.line)) { e.preventDefault(); e.stopPropagation(); onPull(t.line, t.text, "now"); } }}>
                        <span className="min-w-0 flex-1 break-words">{t.text}</span>
                        {todayIds.has(t.line)
                          ? <span className="mono text-[var(--muted-foreground)]">On today</span>
                          : <button type="button" className={`${QUIET_BTN} min-h-7 px-2`} aria-label={`Today: ${t.text}`} title="Pull onto today (t)" onClick={() => onPull(t.line, t.text, "now")}><Sun size={12} className="mr-1 inline" aria-hidden="true" />Today</button>}
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
          <li className="text-micro text-[var(--muted-foreground)]">Pulling an item keeps it in its stream&apos;s Now; it also shows on {dayLabel(today, today).toLowerCase()}.</li>
        </ul>
      )}
    </div>
  );
}

function LogDrawer({ day, habits, habitsState, current, today, onHabits, onToday }: {
  day: string; habits: HabitsData | null; habitsState: "loading" | "error" | "ready"; current?: string; today: VaultDayData | null;
  onHabits: (h: HabitsData) => void; onToday: (d: VaultDayData | null) => void;
}) {
  const [log, setLog] = useState<VaultLogEntry[] | null>(null);
  useEffect(() => {
    let live = true;
    vaultApi.log(day).then((l) => { if (live) setLog(l); }).catch(() => { if (live) setLog([]); });
    return () => { live = false; };
  }, [day]);
  return (
    <div className="grid gap-5">
      <div>
        <h3 className="eyebrow mb-1">Today&apos;s log</h3>
        {log === null ? <p role="status" className="text-small text-[var(--muted-foreground)]">Loading…</p>
          : log.length === 0 ? <p className="text-small text-[var(--muted-foreground)]">Nothing logged yet today.</p>
            : <ul className="grid">{log.map((e) => <li key={e.index} className="border-b border-[var(--border)] py-1 text-small last:border-b-0">{e.text}</li>)}</ul>}
      </div>
      <HabitsPanel day={day} current={current} data={habits ?? { today: day, installing_limit: 0, habits: [] }} today={today} onData={onHabits} onVoted={onToday} habitsState={habitsState} />
    </div>
  );
}

function VotesDrawer({ day, today, onToday }: { day: string; today: VaultDayData | null; onToday: (d: VaultDayData | null) => void }) {
  const blocks = useBlocks();
  const [error, setError] = useState<string | null>(null);
  const list = blocks.list.filter((b) => b.counts_for_stars && !b.archived);
  async function vote(block: string, stars: number) {
    setError(null);
    try { onToday((await vaultApi.setVote(day, block, stars)).day); } catch (err) { setError(err instanceof Error ? err.message : "Could not save"); }
  }
  if (!list.length) return <p className="text-small text-[var(--muted-foreground)]">No blocks count for stars. Set them in Settings.</p>;
  return (
    <div>
      <p className="mb-2 text-small text-[var(--muted-foreground)]">How did each block go today? Tap the level you have to clear it.</p>
      {error && <p role="alert" className="mb-2 text-small text-[var(--destructive)]">{error}</p>}
      <ul className="grid">
        {list.map((b) => {
          const have = today?.blocks[b.key] ?? 0;
          return (
            <li key={b.key} className="flex items-center gap-3 border-b border-[var(--border)] py-1.5 last:border-b-0">
              <span className="h-2 w-2 rounded-full" style={{ background: blocks.color(b.key) }} aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate text-small">{b.label}</span>
              <span role="group" aria-label={`Stars for ${b.label}`} className="flex">
                {[1, 2, 3].map((n) => (
                  <button key={n} type="button" aria-pressed={have >= n} aria-label={`${n} star${n > 1 ? "s" : ""} for ${b.label}`} onClick={() => void vote(b.key, have === n ? 0 : n)}
                    className="grid h-8 w-8 place-items-center text-[var(--muted-foreground)] hover:text-[var(--foreground)] aria-pressed:text-[var(--accent)]">
                    <Star size={15} aria-hidden="true" fill={have >= n ? "currentColor" : "none"} />
                  </button>
                ))}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

