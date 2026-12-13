"use client";

import * as Dialog from "@radix-ui/react-dialog";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Moon } from "lucide-react";
import { CapacityVessel } from "@/components/desk/capacity-vessel";
import { SweepSheet } from "@/components/desk/desk-sheets";
import { QuickCaptureBar } from "@/components/desk/quick-capture-bar";
import { UndoToast, useUndo } from "@/components/desk/undo-toast";
import { Checkbox } from "@/components/routine/checkbox";
import { DayPreview } from "@/components/routine/day-preview";
import { GoalsSummary } from "./goals-summary";
import { WeeklyAgenda } from "./weekly-agenda";
import { TodaySchedule, FocusInspector, type Inspection } from "./today-schedule";
import { loadFocus } from "./load-focus";
import { tomorrowStart } from "@/components/desk/focus-desk";
import { focusAgenda } from "@/lib/focus-agenda";
import { TopBar } from "@/components/routine/top-bar";
import { VisualStudio } from "@/components/visuals/visual-studio";
import { CAPTURED_EVENT, useDeskFocus } from "@/hooks/use-desk-focus";
import { useLiveTimer } from "@/hooks/use-live-timer";
import { useBlocks } from "@/lib/blocks";
import { calendarPrefs } from "@/lib/calendar-prefs";
import { itemMinutes, nextFreeSlot, reliefCandidates, vessel } from "@/lib/capacity";
import { Pips, Row, EditTitle } from "./agenda-row";
import { countdown, isEvening, Move, MOVE_LABEL, movePatch, nextUp, sortToday, splitDesk, timeboxPatch } from "@/lib/desk";
import { addDays, type CaptureStream, dayLabel } from "@/lib/quick-capture";
import { formatMinutes, type ResolvedDay, type VaultScheduleData } from "@/lib/routine";
import { isTimed, itemRef, withFields } from "@/lib/items";
import { toMeta } from "@/lib/streams";
import { vaultApi } from "@/lib/vault-api";
import type { ItemData, ItemPatch, PipelinesData, QuarterData, VaultDayData, VaultEvent, VaultGoal, VaultObjectivesData } from "@/lib/vault-types";
import { weekDates, weekLabel } from "@/lib/weekly";

/** True where a plain key must not act: a text field, a menu, an open dialog or the "?" sheet. */
function typing(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName) || !!el.closest("[role=menu], [role=dialog], [data-shortcut-help]"));
}

const QUIET_BTN = "mono min-h-7 border border-[var(--control-border)] px-2 text-[var(--foreground)] hover:bg-[var(--background)] disabled:opacity-40";

export interface FocusDeskProps {
  schedule: VaultScheduleData;
  day: ResolvedDay;
  dayKey: string;
  nowMin: number;
  dateLabel: string;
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

export function FocusDesk(p: FocusDeskProps) {
  const { dayKey } = p;
  const router = useRouter();
  const blocks = useBlocks();
  const [items, setItems] = useState<ItemData[] | null>(null);
  const [pane, setPane] = useState<"Agenda" | "Schedule" | "Ring">("Agenda");
  const [showDone, setShowDone] = useState(true);
  const [inspection, setInspection] = useState<Inspection | null>(null);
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

  const calendarStreams = useMemo(() => (p.quarter?.streams ?? []).filter(s => s.status !== "archived").map(toMeta), [p.quarter]);
  const nowIds = useMemo(() => new Set(p.pipelines?.streams.flatMap(s => s.items.filter(i => i.lane === "now" && !i.done).map(i => i.line))), [p.pipelines]);
  const seq = useRef(0);
  const pending = useRef(0);
  const load = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const data = await loadFocus(dayKey, week, nowIds);
      if (mine === seq.current && !pending.current) {
        setItems(data);
        setLoadError(null);
      }
    } catch (err) {
      if (mine === seq.current) setLoadError(err instanceof Error && err.message ? err.message : "Could not load today's items");
    }
  }, [dayKey, week, nowIds]);

  useEffect(() => {
    void load();
    const id = setInterval(() => void load(), 60_000);
    const onCaptured = () => { void load(); p.onPlanChanged(); };
    window.addEventListener(CAPTURED_EVENT, onCaptured);
    return () => { clearInterval(id); window.removeEventListener(CAPTURED_EVENT, onCaptured); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- onPlanChanged is a fresh closure each render; listener needs latest load
  }, [load]);

  const split = useMemo(() => splitDesk(items ?? [], dayKey), [items, dayKey]);
  const todayIds = useMemo(() => new Set(split.today.map(i => i.id)), [split.today]);
  const events = useMemo(() => (items ?? []).filter(i => i.kind === "event" && i.day === dayKey), [items, dayKey]);
  const agenda = useMemo(() => focusAgenda(items ?? [], p.quarter?.streams ?? [], p.pipelines, dayKey, week,
    weekDates(dayKey, prefs.weekStart), new Set(p.objectives?.items.filter(o => o.text).map(o => o.stream))),
    [items, p.quarter, p.pipelines, p.objectives, dayKey, week, prefs.weekStart]);
  const list = useMemo(() => agenda.flatMap(g => g.products.flatMap(product => product.entries.map(e => e.item))), [agenda]);
  const focusItem = list.find(i => i.id === focusId && i.status === "open") ?? null;
  const rows = useMemo(() => [...(focusItem ? [focusItem] : []), ...list.filter(i => i !== focusItem && (showDone || i.status === "open"))], [list, focusItem, showDone]);
  const openToday = useMemo(() => sortToday(split.today.filter(i => i.status === "open"), null), [split.today]);
  const doneToday = useMemo(() => split.today.filter((i) => i.done), [split.today]);
  const openCount = openToday.length;
  const doneCount = doneToday.length;
  const selected = rows.find((r) => r.id === sel) ?? null;
  const v = useMemo(
    () => vessel(openToday, { day: p.day, nowMin: p.nowMin, mode: p.today?.mode, events }),
    [openToday, p.day, p.nowMin, p.today?.mode, events],
  );
  const reliefOn = relief && v.over > 0;
  const reliefIds = useMemo(() => new Set(reliefOn ? reliefCandidates(openToday, v) : []), [reliefOn, openToday, v]);

  const act = useCallback(
    async (optimistic: (list: ItemData[]) => ItemData[], write: () => Promise<unknown>, undoLabel?: string, revert?: () => Promise<unknown>) => {
      setError(null);
      seq.current++;
      pending.current++;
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
        pending.current--;
        if (!pending.current) void load();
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
  const timedTasks = useMemo(() => openToday.filter(isTimed), [openToday]);
  const ringEvents = useMemo<VaultEvent[]>(
    () => [...events.map(i => ({ ...i, id: i.event_id, calendar: i.calendar ?? "Calendar", color: i.color ?? null, location: i.location ?? null })), ...timedTasks.map((i) => ({ title: i.title, calendar: "Niyyah", color: "var(--accent)", all_day: false, location: null, start_min: i.start_min, end_min: i.end_min }))],
    [events, timedTasks],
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
      const slot = nextFreeSlot(p.day, p.nowMin, [...events, ...timedTasks.filter((i) => i.id !== item.id)], need);
      const plan = slot && timeboxPatch(item, slot, dayKey);
      if (!slot || !plan) {
        setNotice(`No free slot left today for ${need} min: “${item.title}” stays untimed.`);
        return false;
      }
      setNotice(null);
      return act(
        (l) => l.map((i) => (i.id === item.id ? { ...i, day: dayKey, scheduled_on: dayKey, start_min: slot.start_min, end_min: slot.end_min, all_day: false } : i)),
        () => vaultApi.patchItem(item.id!, plan.patch),
        `Timeboxed ${formatMinutes(slot.start_min)}–${formatMinutes(slot.end_min)}: ${item.title}`,
        () => vaultApi.patchItem(item.id!, plan.undo),
      );
    },
    [act, dayKey, p.day, p.nowMin, events, timedTasks],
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
      const group = agenda.flatMap(g => g.products).find(product => product.entries.some(e => e.item.id === item.id));
      const order = group?.entries.map(e => e.item).filter(i => i.status === "open" && i.id !== focusId) ?? [];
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
    [act, agenda, focusId],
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
      if (!root.current?.querySelector<HTMLElement>("[aria-label='Focus desk']")?.getClientRects().length) return;
      if ((e.target as HTMLElement | null)?.closest("[aria-label='Today schedule']")) return;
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

  async function patchCalendarItem(item: ItemData, patch: ItemPatch) {
    const undoable = patch.start_min !== undefined || patch.day !== undefined || patch.status !== undefined;
    const back: ItemPatch = patch.status !== undefined ? { status: item.status }
      : { ...(item.scheduled_on ? { day: item.scheduled_on } : item.lane && item.lane !== "done" ? { lane: item.lane } : { target_week: item.target_week ?? null }),
          start_min: item.start_min, end_min: item.end_min };
    return act(l => l.map(i => {
      if (i.id !== item.id) return i;
      const next = withFields(i, patch);
      if (patch.text !== undefined) next.title = patch.text;
      if (patch.day) next.day = next.scheduled_on = patch.day;
      if (patch.start_min !== undefined) next.all_day = patch.start_min === null;
      return next;
    }), () => vaultApi.patchItem(item.id!, patch), undoable ? `Updated: ${item.title}` : undefined,
      () => vaultApi.patchItem(item.id!, back));
  }
  function moveSlot(item: ItemData, start: number, end: number) {
    if (item.kind === "task") {
      void patchCalendarItem(item, { day: dayKey, start_min: start, end_min: end });
    } else if (item.event_id && item.start_min !== null && item.end_min !== null) {
      const write = (s: number, e: number) => vaultApi.moveEvent(item.event_id!, { day: dayKey, start: formatMinutes(s), end: formatMinutes(Math.min(e, 1439)) });
      void act(l => l.map(i => itemRef(i) === itemRef(item) ? { ...i, start_min: start, end_min: end } : i),
        () => write(start, end), `Moved: ${item.title}`, () => write(item.start_min!, item.end_min!));
    }
  }
  function inspect(item: ItemData, anchor: Inspection["anchor"]) { setInspection({ item, anchor }); }
  const inspected = inspection && (items ?? []).find(i => itemRef(i) === itemRef(inspection.item));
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

  const overdueCount = split.overdue.length;
  const hasRunningTimer = useMemo(() => rows.some((r) => Boolean(r.timer_started_at)), [rows]);
  const hasDeadlines = useMemo(() => rows.some((r) => Boolean(r.deadline_at)), [rows]);
  const { nowMs: timerNowMs, liveTick } = useLiveTimer(hasRunningTimer, hasDeadlines);

  return (
    <div ref={root} data-desk="" data-zen={zen && focusItem ? "on" : "off"} className="mx-auto w-full max-w-[108rem]">
      <nav aria-label="Focus panes" className="mb-4 flex border-b border-[var(--border)] md:ml-[calc(16rem+1.5rem)] xl:hidden">
        {(["Agenda", "Schedule", "Ring"] as const).map(tab => <button key={tab} type="button" aria-pressed={pane === tab}
          onClick={() => { setPane(tab); setSel(null); }}
          className={`mono min-h-9 flex-1 border-b-2 border-transparent text-[var(--muted-foreground)] aria-pressed:border-[var(--accent)] aria-pressed:text-[var(--foreground)] ${tab === "Ring" ? "md:hidden" : ""}`}>{tab}</button>)}
      </nav>
      <div className="grid items-start gap-6 md:grid-cols-[16rem_minmax(0,1fr)] xl:grid-cols-[17.5rem_minmax(0,1fr)_minmax(22.5rem,30%)]">
        <aside aria-label="Today's clock" className={`min-w-0 space-y-4 md:block ${pane === "Ring" ? "block" : "hidden"} ${dim}`} data-zen-dim="">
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

          <GoalsSummary goals={p.goals} onTick={p.onTickGoal} />
        </aside>

        <section
          className={`min-w-0 border border-[var(--border)] bg-[var(--surface)] xl:block ${pane === "Schedule" ? "hidden" : pane === "Ring" ? "hidden md:block" : "block"}`}
          aria-label="Focus desk"
        >
          <div className={dim} data-zen-dim="">
            <header className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-b border-[var(--border)] px-3.5 py-2.5">
              <div className="min-w-0">
                <div className="eyebrow">
                  {dayLabel(dayKey, dayKey)} · {openCount} open · {doneCount} done
                </div>
                <h1 className="mt-0.5 text-sm font-semibold text-[var(--foreground)]">{longDate}</h1>
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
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
              </div>
            </header>

            <div className="border-b border-[var(--border)] px-3.5 py-1.5">
              <QuickCaptureBar streams={streams} today={dayKey} weekStart={prefs.weekStart} inputId="desk-capture" compact />
            </div>
          </div>

          {notice && (
            <p role="status" data-testid="timebox-notice" className="border-b border-[var(--border)] px-3.5 py-1.5 text-xs text-[var(--muted-foreground)] shadow-[inset_2px_0_0_var(--control-border)]">
              {notice}
            </p>
          )}
          {(error || loadError) && (
            <p role="alert" className="border-b border-[var(--border)] px-3.5 py-1.5 text-xs text-[var(--destructive)] shadow-[inset_2px_0_0_var(--destructive)]">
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
              className={`border-b border-[var(--border)] bg-[var(--muted)] px-3.5 py-2.5 shadow-[inset_3px_0_0_var(--accent)] ${sel === focusItem.id || picked.has(focusItem.id!) ? "outline outline-2 -outline-offset-2 outline-[var(--focus,var(--accent))]" : ""}`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="mono text-[var(--muted-foreground)]">Focus</span>
                <span className="flex items-center gap-1.5">
                  <button
                    type="button"
                    aria-pressed={zen}
                    onClick={(e) => { e.stopPropagation(); setZen((z) => !z); }}
                    title="Zen: dim everything else"
                    className={`${QUIET_BTN} inline-flex items-center gap-1.5 aria-pressed:bg-[var(--foreground)] aria-pressed:text-[var(--background)]`}
                  >
                    <Moon size={12} aria-hidden="true" />Zen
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
              <div className="mt-1.5 flex items-start gap-2.5">
                <span className="pt-0.5">
                  <Checkbox checked={focusItem.done} label={`Done: ${focusItem.title}`} onChange={() => toggleDone(focusItem)} />
                </span>
                {editing === focusItem.id
                  ? <EditTitle item={focusItem} onDone={rename} onCancel={() => setEditing(null)} big />
                  : <p className="min-w-0 flex-1 break-words text-sm font-semibold leading-snug text-[var(--foreground)]" onDoubleClick={() => setEditing(focusItem.id)}>{focusItem.title}</p>}
              </div>
              <div className="mt-1 pl-6">
                <Pips item={focusItem} stream={focusItem.stream ? streamInfo.get(focusItem.stream) : undefined} today={dayKey} nowMs={timerNowMs} liveTick={liveTick} tz={prefs.tz} />
              </div>
            </section>
          )}

          <div className={dim} data-zen-dim="">
            {/* Tiny quiet 1-line link when overdue items exist — the full rollover desk lives on /stash! */}
            {overdueCount > 0 && (
              <div data-testid="overdue-hint" className="flex items-center justify-between border-b border-[var(--border)] px-3.5 py-1.5 text-xs">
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
              <p className="border-b border-[var(--border)] px-3.5 py-1.5 text-micro text-[var(--muted-foreground)]" data-testid="relief-hint">
                Relief: the marked rows are the lightest. Press <kbd className="mono">w</kbd> or <kbd className="mono">1</kbd> on one to make room.
              </p>
            )}

            {pickedRows.length > 0 && (
              <div role="toolbar" aria-label="Selected items" data-testid="batch-bar" className="flex flex-wrap items-center gap-1.5 border-b border-[var(--border)] bg-[var(--muted)] px-3.5 py-1.5">
                <span className="mono mr-auto text-[var(--foreground)]">{pickedRows.length} selected</span>
                <button type="button" className={QUIET_BTN} onClick={() => void batch("archive", pickedRows)}>Archive</button>
                <button type="button" className={QUIET_BTN} onClick={() => void batch("move_week", pickedRows)}>This week</button>
                <button type="button" className={QUIET_BTN} onClick={() => void batch("done", pickedRows)}>Done</button>
                <button type="button" className={`${QUIET_BTN} text-[var(--muted-foreground)]`} onClick={() => setPicked(new Set())} aria-label="Clear selection">Clear</button>
              </div>
            )}

            <WeeklyAgenda groups={agenda} week={week} objectives={p.objectives} loading={items === null && !loadError}
              showDone={showDone} onShowDone={() => setShowDone(!showDone)} onChanged={p.onPlanChanged}
              onAdd={async text => { await vaultApi.addItem({ text, target_week: week }); await load(); }}
              renderRow={entry => {
                const { item } = entry;
                if (focusItem?.id === item.id) return null;
                return (
                  <Row
                    key={item.id}
                    domino={entry.domino}
                    onToday={todayIds.has(item.id)}
                    onInspect={() => inspect(item, null)}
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
                );
              }} />
          </div>
        </section>
        <section aria-label="Today schedule" className={`min-h-0 min-w-0 flex-col border border-[var(--border)] bg-[var(--surface)] h-[calc(100dvh-11.5rem)] md:sticky md:top-16 md:h-[calc(100dvh-8rem)] xl:flex xl:h-[calc(100dvh-5rem)] ${pane === "Schedule" ? "flex" : "hidden"}`}>
          <TodaySchedule cd={{ iso: dayKey, day: p.day, nowMin: p.nowMin, today: true, past: false, items: [...events, ...split.today] }}
            ready={items !== null} schedule={p.schedule} streams={calendarStreams} known={knownBlocks}
            picked={inspected ? itemRef(inspected) : null} onPick={inspect} onMove={moveSlot}
            onToggle={i => {
              if (i.kind === "task") toggleDone(i);
              else void act(l => l, () => vaultApi.annotate({ key: i.key!, title: i.title, day: dayKey, calendar: i.calendar ?? undefined, status: i.done ? "open" : "done" }),
                `Updated: ${i.title}`, () => vaultApi.annotate({ key: i.key!, status: i.status }));
            }}
            onChanged={() => { void load(); p.onPlanChanged(); }} />
        </section>
      </div>
      {inspected && inspection && <FocusInspector selection={{ ...inspection, item: inspected }} today={dayKey} tz={prefs.tz} streams={calendarStreams}
        onClose={() => setInspection(null)} onArchive={i => void archive(i)} onPatch={patchCalendarItem} onChanged={() => { void load(); p.onPlanChanged(); }} />}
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
