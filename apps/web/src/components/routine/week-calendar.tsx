"use client";

import { AlignLeft, ChevronDown, ListChecks, Moon, Plus, Star } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useItems } from "@/hooks/use-items";
import {
  computeOverlapColumns,
  countItemsInSpan,
  createTimeAxis,
  DEFAULT_SNAP_MIN,
  DEFAULT_ZOOM_PX,
  detectWeekSleepSpans,
  formatSpanLabel,
  hiddenBySleepSpan,
  smartScrollTop,
  normalizeSlotRange,
  snapMinutes,
  ZOOM_LEVELS,
} from "@/lib/calendar-layout";
import { planCalendarDayMove } from "@/lib/desk";
import { isTimed, itemRef, subtaskStat } from "@/lib/items";
import { formatMinutes } from "@/lib/routine";
import { StreamMeta } from "@/lib/streams";
import { vaultApi } from "@/lib/vault-api";
import { GoogleStatusData, ItemData } from "@/lib/vault-types";
import { addDays, DEFAULT_WEEK_START, fmtDay, startOfWeek, weekDays } from "@/lib/week";
import { ItemCard } from "@/components/routine/item-card";
import type { PopoverAnchor } from "@/components/calendar/grid-popovers";

/** Width of a day's all-day list when it opens under its cell. */
const LIST_PX = 272;
const MICRO = "text-micro font-medium text-[var(--muted-foreground)]";

/** A day's calendar events and own items (tasks), each list all day first, then by start. */
export interface DayData { events: ItemData[]; tasks: ItemData[]; }
/** A block's stretch of a day column, with its colour and whether it is sleep (greyed and hatched: keep clear). */
export interface WeekBand { block: string; name: string; from: number; to: number; colour: string; sleep: boolean; }
/** A prayer's place in a day column. */
export interface WeekPrayer { name: string; label: string; min: number; }

const pad2 = (n: number) => String(n).padStart(2, "0");
const hhmm = (min: number) => formatMinutes(Math.min(1439, Math.max(0, min)));

/** What a pin is stored under: a Google event by its id, any other event by title, day and start, a task by day and text (as before items). */
const eventPin = (day: string, e: ItemData) => `e:${e.event_id ?? `${e.title}|${day}|${e.start_min ?? "all"}`}`;
const taskPin = (day: string, t: ItemData) => `t:${day}|${t.title}`;
export const pinOf = (i: ItemData) => (i.kind === "task" ? taskPin(i.day as string, i) : eventPin(i.day as string, i));

export function useCalendarPins() {
  const [pins, setPins] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    vaultApi.pins().then((p) => live && setPins(p)).catch(() => {});
    return () => { live = false; };
  }, []);

  return {
    pins,
    setPins,
    /** Mark an event or task important (or clear it); shows at once and settles on what the server says. */
    togglePin: (key: string) => {
      const pinned = !pins.includes(key);
      setPins(pinned ? [...pins, key] : pins.filter((k) => k !== key));
      vaultApi.setPin(key, pinned).then(setPins).catch(() => setPins(pins));
    },
  };
}

/** The configured week around `today`, its items per day (one read of /vault/items), the picked item and the paging that changes it. */
export function useWeek(today: string | null, refreshKey: number, weekStart = DEFAULT_WEEK_START) {
  const [start, setStart] = useState<string | null>(null);
  const pins = useCalendarPins();
  const [picked, setPicked] = useState<string | null>(null);
  const [showDone, setShowDone] = useState(false);
  const first = start ?? (today ? startOfWeek(today, weekStart) : null);
  const thisWeek = today ? startOfWeek(today, weekStart) : null;
  const days = useMemo(() => (first ? weekDays(`${first}/${addDays(first, 6)}`) : []), [first]);
  const items = useItems(days, refreshKey);
  const { byDay } = items;
  const data = useMemo(
    () =>
      Object.fromEntries(
        days.map((day) => {
          const list = byDay[day] ?? [];
          return [day, { events: list.filter((i) => i.kind === "event"), tasks: list.filter((i) => i.kind === "task") }];
        }),
      ) as Record<string, DayData>,
    [days, byDay],
  );
  /** The picked item, found again in what is shown now (an edit replaces it). */
  const selected = picked ? days.flatMap((d) => byDay[d] ?? []).find((i) => itemRef(i) === picked) ?? null : null;

  return {
    days,
    data,
    items,
    errors: items.errors,
    today,
    picked,
    setPicked,
    selected,
    showDone,
    setShowDone,
    isThisWeek: first === thisWeek,
    ...pins,
    go: (n: number) => { setPicked(null); setStart(addDays(first as string, 7 * n)); },
    goToday: () => { setPicked(null); setStart(null); },
    /** Show the week that holds `iso` (the picked item stays when it is already this week). */
    show: (iso: string) => {
      if (startOfWeek(iso, weekStart) === first) return;
      setPicked(null);
      setStart(startOfWeek(iso, weekStart) === thisWeek ? null : startOfWeek(iso, weekStart));
    },
    /** Read the week's items again, in the background. */
    reload: items.refetch,
  };
}
export type Week = ReturnType<typeof useWeek>;

const STREAM_SELECT = "min-h-6 min-w-0 max-w-[45%] border border-[var(--control-border)] bg-[var(--background)] px-0.5 text-micro text-[var(--muted-foreground)]";

/** The stream choice for a task: "No stream" or one of the quarter's streams. */
function StreamSelect({ value, streams, onChange, label }: { value: string | null; streams: StreamMeta[]; onChange: (stream: string | null) => void; label: string }) {
  return (
    <select value={value ?? ""} aria-label={label} title="Stream" onChange={(e) => onChange(e.target.value || null)} className={STREAM_SELECT}>
      <option value="">No stream</option>
      {streams.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
    </select>
  );
}

/** A new task: text plus the stream it belongs to. Enter adds, Esc cancels; leaving the whole row adds what was typed. */
function AddTask({ day, streams, onDone }: { day: string; streams: StreamMeta[]; onDone: (text: string | null, stream: string | null) => void }) {
  const [text, setText] = useState("");
  const [stream, setStream] = useState<string | null>(null);
  const finished = useRef(false);
  const finish = (value: string | null) => { if (!finished.current) { finished.current = true; onDone(value, stream); } };
  return (
    <div className="flex items-center gap-0.5" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) finish(text.trim() || null); }}>
      <input
        autoFocus
        value={text}
        maxLength={300}
        placeholder="New task"
        aria-label={`New task for ${day}`}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter" && text.trim()) finish(text.trim()); if (e.key === "Escape") finish(null); }}
        className="min-h-6 w-full min-w-0 flex-1 border border-[var(--accent)] bg-[var(--background)] px-1 text-xs placeholder:text-[var(--muted-foreground)]"
      />
      {streams.length > 0 && <StreamSelect value={stream} streams={streams} onChange={setStream} label="Stream for the new task" />}
    </div>
  );
}

/** Small marks on an item: it has notes, its sub-task progress, its weight. */
function Marks({ item }: { item: ItemData }) {
  const subs = subtaskStat(item.checklist);
  if (!item.description && !subs.total && !item.weight) return null;
  return (
    <span className="ml-auto inline-flex shrink-0 items-center gap-1 font-mono text-micro tabular-nums text-[var(--muted-foreground)] no-underline">
      {item.description && <AlignLeft size={10} aria-label="Has notes" data-mark="notes" />}
      {subs.total > 0 && <span data-mark="subtasks" aria-label={`${subs.done} of ${subs.total} sub-tasks done`} className="inline-flex items-center gap-0.5"><ListChecks size={10} aria-hidden="true" />{subs.done}/{subs.total}</span>}
      {item.weight > 0 && <span data-mark="weight" aria-label={`Weight ${item.weight}`} className="tracking-[-0.1em] text-[var(--accent)]">{"•".repeat(item.weight)}</span>}
    </span>
  );
}

/** A drag in progress: a calendar event (moved through Google by `eventId`) or an own item. */
interface Drag { item: ItemData; day: string; allDay: boolean; duration: number; grab: number; }
interface Draw { pointerId: number; day: string; from: number; to: number; }
interface Resize { pointerId: number; item: ItemData; key: string; day: string; startMin: number; endMin: number; }

/**
 * Full-page Google Calendar Week Grid:
 * - Sticky day headers with plum/accent circle badge on Today
 * - Sticky collapsible All-Day row
 * - Crisp left time gutter (06:00, 07:00...) with full-hour & faint half-hour hairlines
 * - Collapsible 26px sleep strips across the week with item counts & 1-click expand
 * - Zoomable px/hour scale (Compact / Standard / Roomy / Detail) + Ctrl/Cmd+wheel zoom
 * - Click or drag any empty slot to open the anchored Create Event Popover (NEVER below the calendar!)
 * - Drag to reschedule & bottom resize handle on timed items
 */
export function WeekCalendar({
  week,
  streams,
  nowMin,
  bandsFor,
  prayersFor,
  onChanged,
  onEventsChanged,
  onOpenDay,
  card = true,
  dimmed,
  zoomPx = DEFAULT_ZOOM_PX,
  collapseSleep = true,
  onToggleSleep,
  onZoomStep,
  onCreateSlot,
  onPickAnchor,
  onMovedWithUndo,
}: {
  week: Week;
  streams: StreamMeta[];
  nowMin: number;
  status: GoogleStatusData | null;
  bandsFor: (day: string) => WeekBand[];
  prayersFor: (day: string) => WeekPrayer[];
  onChanged: () => void;
  onEventsChanged: () => void;
  card?: boolean;
  onOpenDay?: (day: string) => void;
  dimmed?: (item: ItemData) => boolean;
  zoomPx?: number;
  collapseSleep?: boolean;
  onToggleSleep?: () => void;
  onZoomStep?: (delta: -1 | 1) => void;
  onCreateSlot?: (slot: { day: string; startMin: number; endMin: number; anchor: PopoverAnchor }) => void;
  onPickAnchor?: (item: ItemData, anchor: PopoverAnchor | null) => void;
  onMovedWithUndo?: (label: string, revert: () => Promise<void>) => void;
}) {
  const { days, data, today, items } = week;
  const { picked, setPicked } = week;
  const [draw, setDraw] = useState<Draw | null>(null);
  const [resize, setResize] = useState<Resize | null>(null);
  const drawRef = useRef<Draw | null>(null);
  const resizeRef = useRef<Resize | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [adding, setAdding] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [listDay, setListDay] = useState<string | null>(null);
  const [listPos, setListPos] = useState<{ top: number; left: number; width: number; maxHeight: number } | null>(null);
  const [listHidden, setListHidden] = useState(false);
  const cells = useRef<Record<string, HTMLDivElement | null>>({});
  const colRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const drag = useRef<Drag | null>(null);
  const scroller = useRef<HTMLDivElement>(null);

  const all = useCallback((day: string) => [...(data[day]?.events ?? []), ...(data[day]?.tasks ?? [])], [data]);

  const sleepSpans = useMemo(() => {
    if (!collapseSleep || !days.length) return [];
    return detectWeekSleepSpans(days.map((d) => bandsFor(d)));
  }, [collapseSleep, days, bandsFor]);

  const axis = useMemo(
    () => createTimeAxis({ pxPerHour: zoomPx, collapsedSpans: sleepSpans }),
    [zoomPx, sleepSpans],
  );

  // All-day list dropdown positioning
  const openDay = adding ?? listDay;
  useLayoutEffect(() => {
    if (!openDay) return;
    const place = () => {
      const r = cells.current[openDay]?.getBoundingClientRect();
      if (!r) return;
      const width = Math.max(r.width, LIST_PX);
      const left = r.left + width > window.innerWidth - 8 ? Math.max(8, r.right - width) : r.left;
      setListPos({ top: r.bottom, left, width, maxHeight: Math.max(120, Math.min(320, window.innerHeight - r.bottom - 8)) });
    };
    place();
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  }, [openDay]);

  useEffect(() => {
    if (!listDay) return;
    const away = (e: MouseEvent) => { if (!cells.current[listDay]?.contains(e.target as Node)) setListDay(null); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); setListDay(null); } };
    document.addEventListener("mousedown", away);
    window.addEventListener("keydown", esc, true);
    return () => {
      document.removeEventListener("mousedown", away);
      window.removeEventListener("keydown", esc, true);
    };
  }, [listDay]);

  // Ctrl/Cmd + wheel smooth zoom on the week grid (ignores deltaY === 0 and lets events pass at min/max bounds)
  useEffect(() => {
    const el = scroller.current;
    if (!el || !onZoomStep) return;
    let lock = 0;
    const minZoom = ZOOM_LEVELS[0].pxPerHour;
    const maxZoom = ZOOM_LEVELS[ZOOM_LEVELS.length - 1].pxPerHour;
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.deltaY === 0) return;
      const dir: -1 | 1 = e.deltaY < 0 ? 1 : -1;
      if ((dir > 0 && zoomPx >= maxZoom) || (dir < 0 && zoomPx <= minZoom)) return;
      e.preventDefault();
      const now = Date.now();
      if (now - lock < 140) return;
      lock = now;
      onZoomStep(dir);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [onZoomStep, zoomPx]);

  // PO-5: open at the earlier of an hour before now and today's first timed item (another week: its first timed item), the now
  // line kept in view; with neither, Fajr or 07:00 as before.
  const scrolled = useRef(false);
  useEffect(() => {
    if (!days.length || !scroller.current || !week.items.loaded || scrolled.current) return;
    scrolled.current = true;
    const thisWeek = !!today && days.includes(today);
    const starts = (thisWeek ? [today!] : days)
      .flatMap((d) => [...(data[d]?.events ?? []), ...(data[d]?.tasks ?? [])])
      .filter(isTimed)
      .map((i) => i.start_min as number);
    scroller.current.scrollTop = smartScrollTop(
      axis,
      { nowMin: thisWeek ? nowMin : null, firstMin: starts.length ? Math.min(...starts) : null, fallbackMin: prayersFor(days[0])[0]?.min ?? 7 * 60 },
      scroller.current.clientHeight || 720,
    );
  }, [days, today, data, nowMin, axis, prayersFor, week.items.loaded]);

  const refresh = useCallback(() => { week.reload(); onChanged(); onEventsChanged(); }, [week, onChanged, onEventsChanged]);

  async function changeEvent(action: () => Promise<unknown>) {
    setProblem(null);
    try { await action(); } catch (err) { setProblem(err instanceof Error ? err.message : "Could not save"); }
    refresh();
  }
  const changeTask = (work: Promise<boolean>) => void work.then((ok) => { if (ok) onChanged(); });

  const streamOf = (t: ItemData) => streams.find((s) => s.id === t.stream);
  const isPinned = (key: string) => week.pins.includes(key);
  const pick = (i: ItemData, el?: HTMLElement | null) => {
    const rect = el?.getBoundingClientRect();
    const anchor = rect ? { x: rect.left, y: rect.top, width: rect.width, height: rect.height } : null;
    if (onPickAnchor) {
      onPickAnchor(i, anchor);
    } else {
      const ref = itemRef(i);
      setPicked(picked === ref ? null : ref);
    }
  };

  const pinnedItems = days.flatMap((day) => [
    ...(data[day]?.events ?? []).map((e) => ({
      key: eventPin(day, e),
      label: e.title,
      when: `${fmtDay(day, { weekday: "short" })} ${isTimed(e) ? formatMinutes(e.start_min as number) : ""}`.trim(),
      pick: itemRef(e),
      over: !!today && (day < today || (day === today && isTimed(e) && (e.end_min as number) < nowMin)),
    })),
    ...(data[day]?.tasks ?? []).filter((t) => !t.done).map((t) => ({
      key: taskPin(day, t),
      label: t.title,
      when: `${fmtDay(day, { weekday: "short" })} ${isTimed(t) ? formatMinutes(t.start_min as number) : "task"}`,
      pick: itemRef(t),
      over: !!today && day < today,
    })),
  ]).filter((p) => isPinned(p.key) && !p.over);

  const minuteAt = (el: HTMLElement, clientY: number) => axis.pxToMinute(clientY - el.getBoundingClientRect().top);

  const whenText = (e: ItemData) => (isTimed(e) ? `${formatMinutes(e.start_min as number)}–${formatMinutes(e.end_min as number)}` : "All day");
  const eventTip = (day: string, e: ItemData, hint: string) =>
    [`${isPinned(eventPin(day, e)) ? "★ " : ""}${e.title}`, whenText(e), `${e.calendar}${e.location ? ` · ${e.location}` : ""}`, hint].join("\n");
  const canDrag = (i: ItemData) => i.kind === "task" || !!i.event_id;

  function startDrag(e: React.DragEvent, item: ItemData, day: string) {
    if (!canDrag(item)) return;
    const timed = isTimed(item);
    const rect = e.currentTarget.getBoundingClientRect();
    drag.current = {
      item,
      day,
      allDay: !timed,
      duration: timed ? (item.end_min as number) - (item.start_min as number) : 0,
      grab: timed ? axis.pxToMinute(e.clientY - rect.top + axis.minuteToPx(item.start_min as number)) - (item.start_min as number) : 0,
    };
    e.dataTransfer.effectAllowed = "move";
    setDragging(true);
    e.dataTransfer.setData("text/plain", item.title);
    if (listDay) setTimeout(() => setListHidden(true), 0);
  }
  const endDrag = useCallback(() => {
    drag.current = null;
    setOver(null);
    setDragging(false);
    setListHidden(false);
    setListDay(null);
  }, []);

  useEffect(() => {
    window.addEventListener("dragend", endDrag);
    return () => window.removeEventListener("dragend", endDrag);
  }, [endDrag]);

  const accepts = (allDayRow: boolean, d: Drag | null = drag.current): d is Drag => !!d && (d.item.kind === "task" || d.allDay === allDayRow);

  function dropTimed(e: React.DragEvent<HTMLDivElement>, day: string) {
    e.preventDefault();
    const d = drag.current;
    endDrag();
    if (!accepts(false, d)) return;
    const duration = d.duration || 60;
    const maxStart = Math.max(0, Math.floor((1440 - duration) / DEFAULT_SNAP_MIN) * DEFAULT_SNAP_MIN);
    const start = Math.min(maxStart, Math.max(0, snapMinutes(minuteAt(e.currentTarget, e.clientY) - d.grab)));
    const end = Math.min(1440, start + duration);
    if (d.item.kind === "task") {
      const prevDay = d.day;
      const prevStart = d.item.start_min;
      const prevEnd = d.item.end_min;
      const taskItem = d.item;
      void items.patch(taskItem, { day, start_min: start, end_min: end }).then((ok) => {
        if (ok) {
          onChanged();
          onMovedWithUndo?.(`Moved: ${taskItem.title}`, async () => {
            await items.patch({ ...taskItem, day }, { day: prevDay, start_min: prevStart, end_min: prevEnd });
            onChanged();
          });
        }
      });
      return;
    }
    const prevDay = d.day;
    const prevStart = d.item.start_min;
    const prevEnd = d.item.end_min;
    const evId = d.item.event_id as string;
    const evTitle = d.item.title;
    void changeEvent(async () => {
      await vaultApi.moveEvent(evId, { day, start: hhmm(start), end: hhmm(end) });
      if (prevStart !== null && prevEnd !== null) {
        onMovedWithUndo?.(`Moved: ${evTitle}`, async () => {
          await vaultApi.moveEvent(evId, { day: prevDay, start: hhmm(prevStart), end: hhmm(prevEnd) });
          refresh();
        });
      }
    });
  }

  function dropAllDay(e: React.DragEvent, day: string) {
    e.preventDefault();
    const d = drag.current;
    endDrag();
    if (!accepts(true, d)) return;
    if (d.item.kind === "event") {
      if (d.day !== day) {
        const evId = d.item.event_id as string;
        const prevDay = d.day;
        const evTitle = d.item.title;
        void changeEvent(async () => {
          await vaultApi.moveEvent(evId, { day });
          onMovedWithUndo?.(`Moved: ${evTitle}`, async () => {
            await vaultApi.moveEvent(evId, { day: prevDay });
            refresh();
          });
        });
      }
      return;
    }
    const task = d.item;
    const prevDay = d.day;
    const prevStart = task.start_min;
    const prevEnd = task.end_min;
    if (!d.allDay && prevDay === day) {
      void items.patch(task, { start_min: null, end_min: null }).then((ok) => {
        if (ok) {
          onChanged();
          onMovedWithUndo?.(`All day: ${task.title}`, async () => {
            await items.patch(task, { day: prevDay, start_min: prevStart, end_min: prevEnd });
            onChanged();
          });
        }
      });
      return;
    }
    if (prevDay === day) return;
    const from = taskPin(prevDay, task);
    const toPin = taskPin(day, task);
    const was = isPinned(from);
    const plan = planCalendarDayMove(task, prevDay, day);
    changeTask(
      (async () => {
        const ok = plan.strategy === "patch"
          ? await items.patch(task, { day, ...(d.allDay ? {} : { start_min: null, end_min: null }) })
          : await (async () => {
              const moved = await items.move(task, prevDay, day);
              if (moved && !d.allDay) await items.patch({ ...task, day }, { start_min: null, end_min: null });
              return moved;
            })();
        if (ok && was) await vaultApi.setPin(from, false).then(() => vaultApi.setPin(toPin, true)).then(week.setPins).catch(() => {});
        if (ok && plan.canUndo) {
          onMovedWithUndo?.(`Moved: ${task.title}`, async () => {
            if (plan.strategy === "patch") {
              await items.patch(
                { ...task, day, scheduled_on: day },
                { day: prevDay, ...(!d.allDay && prevStart !== null && prevEnd !== null ? { start_min: prevStart, end_min: prevEnd } : {}) },
              );
            } else {
              await items.move({ ...task, day, scheduled_on: day }, day, prevDay);
              if (!d.allDay && prevStart !== null && prevEnd !== null) {
                await items.patch({ ...task, day: prevDay }, { day: prevDay, start_min: prevStart, end_min: prevEnd });
              }
            }
            if (was) await vaultApi.setPin(toPin, false).then(() => vaultApi.setPin(from, true)).then(week.setPins).catch(() => {});
            onChanged();
          });
        }
        return ok;
      })(),
    );
  }

  /** Press on an empty slot and drag vertically to draw a new event; a plain click opens a 60m create popover. */
  function startDraw(e: React.PointerEvent<HTMLDivElement>, day: string) {
    if (drawRef.current || resizeRef.current) return;
    if (e.target !== e.currentTarget || e.button !== 0) return;
    const raw = minuteAt(e.currentTarget, e.clientY);
    if (axis.isCollapsedMinute(raw)) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const at = snapMinutes(raw);
    setPicked(null);
    const next: Draw = { pointerId: e.pointerId, day, from: at, to: at };
    drawRef.current = next;
    setDraw(next);
  }

  function moveDraw(e: React.PointerEvent<HTMLDivElement>) {
    const cur = drawRef.current;
    if (!cur || e.pointerId !== cur.pointerId) return;
    if (e.pointerType === "mouse" && (e.buttons & 1) === 0) {
      drawRef.current = null;
      setDraw(null);
      return;
    }
    const next = { ...cur, to: snapMinutes(minuteAt(e.currentTarget, e.clientY)) };
    drawRef.current = next;
    setDraw(next);
  }

  function cancelDraw(e: React.PointerEvent<HTMLDivElement>) {
    const cur = drawRef.current;
    if (!cur || e.pointerId !== cur.pointerId) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    drawRef.current = null;
    setDraw(null);
  }

  function endDraw(e: React.PointerEvent<HTMLDivElement>) {
    const cur = drawRef.current;
    if (!cur || e.pointerId !== cur.pointerId) return;
    drawRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    const { start, end } = normalizeSlotRange(cur.from, cur.to, DEFAULT_SNAP_MIN, 60);
    const day = cur.day;
    setDraw(null);
    const col = colRefs.current[day];
    const rect = col?.getBoundingClientRect();
    const anchor: PopoverAnchor = rect
      ? { x: rect.left, y: rect.top + axis.minuteToPx(start), width: rect.width, height: Math.max(24, axis.minuteToPx(end) - axis.minuteToPx(start)) }
      : { x: e.clientX, y: e.clientY, width: 12, height: 32 };
    onCreateSlot?.({ day, startMin: start, endMin: end, anchor });
  }

  function startResize(e: React.PointerEvent<HTMLDivElement>, item: ItemData, day: string) {
    if (drawRef.current || resizeRef.current) return;
    if (e.button !== 0 || !canDrag(item)) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    const next: Resize = {
      pointerId: e.pointerId,
      item,
      key: itemRef(item),
      day,
      startMin: item.start_min as number,
      endMin: item.end_min as number,
    };
    resizeRef.current = next;
    setResize(next);
  }

  function moveResize(e: React.PointerEvent<HTMLDivElement>) {
    const cur = resizeRef.current;
    if (!cur || e.pointerId !== cur.pointerId) return;
    e.stopPropagation();
    if (e.pointerType === "mouse" && (e.buttons & 1) === 0) {
      resizeRef.current = null;
      setResize(null);
      return;
    }
    const col = colRefs.current[cur.day];
    if (!col) return;
    const raw = snapMinutes(minuteAt(col, e.clientY));
    const nextEnd = Math.max(cur.startMin + DEFAULT_SNAP_MIN, Math.min(1440, raw));
    if (nextEnd !== cur.endMin) {
      const next = { ...cur, endMin: nextEnd };
      resizeRef.current = next;
      setResize(next);
    }
  }

  function cancelResize(e: React.PointerEvent<HTMLDivElement>) {
    const cur = resizeRef.current;
    if (!cur || e.pointerId !== cur.pointerId) return;
    e.stopPropagation();
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    resizeRef.current = null;
    setResize(null);
  }

  function endResize(e: React.PointerEvent<HTMLDivElement>) {
    const cur = resizeRef.current;
    if (!cur || e.pointerId !== cur.pointerId) return;
    e.stopPropagation();
    resizeRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    setResize(null);
    const oldEnd = cur.item.end_min as number;
    if (cur.endMin === oldEnd) return;
    if (cur.item.kind === "task") {
      void items.patch(cur.item, { day: cur.day, start_min: cur.startMin, end_min: cur.endMin }).then((ok) => {
        if (ok) {
          onChanged();
          onMovedWithUndo?.(`Resized: ${cur.item.title}`, async () => {
            await items.patch(cur.item, { day: cur.day, start_min: cur.startMin, end_min: oldEnd });
            onChanged();
          });
        }
      });
    } else if (cur.item.event_id) {
      const evId = cur.item.event_id;
      void changeEvent(async () => {
        await vaultApi.moveEvent(evId, { day: cur.day, start: hhmm(cur.startMin), end: hhmm(cur.endMin) });
        onMovedWithUndo?.(`Resized: ${cur.item.title}`, async () => {
          await vaultApi.moveEvent(evId, { day: cur.day, start: hhmm(cur.startMin), end: hhmm(oldEnd) });
          refresh();
        });
      });
    }
  }

  if (!days.length) return null;
  const sel = week.selected;
  const hasAllDay = days.some((day) =>
    (data[day]?.events ?? []).some((e) => !isTimed(e)) || (data[day]?.tasks ?? []).some((t) => !isTimed(t) && (week.showDone || !t.done)),
  );
  const stripOpen = hasAllDay || dragging || adding !== null;
  const strip = stripOpen ? "" : "!h-0 !min-h-0 !max-h-0 overflow-hidden !border-b-0 !p-0";
  const tick = (t: ItemData) => changeTask(items.patch(t, { status: t.done ? "open" : "done" }));
  const finished = (t: ItemData) => t.status !== "open";
  const dim = (i: ItemData) => ({ "data-dimmed": dimmed?.(i) ? "true" : undefined });
  const roomy = zoomPx >= 68;
  const detail = zoomPx >= 96;

  // All timed items across the week (used to badge collapsed sleep strips when an item sits inside sleep)
  const weekTimedItems = days.flatMap((d) =>
    all(d).filter((i) => isTimed(i) && (i.kind === "event" || week.showDone || !i.done)),
  );

  const eventRow = (day: string, e: ItemData, inline: boolean) => {
    const ref = itemRef(e);
    return (
      <div
        key={ref}
        role="button"
        tabIndex={0}
        data-item={ref}
        draggable={!!e.event_id}
        onDragStart={(ev) => startDrag(ev, e, day)}
        onDragEnd={endDrag}
        onClick={(ev) => pick(e, ev.currentTarget)}
        onKeyDown={(k) => k.key === "Enter" && pick(e, k.currentTarget)}
        title={eventTip(day, e, e.event_id ? "Drag to another day to move" : "Read-only calendar")}
        aria-pressed={picked === ref}
        data-dimmed={dim(e)["data-dimmed"]}
        className={`flex min-w-0 items-center gap-1 border-l-2 bg-[var(--muted)] px-1.5 text-xs font-medium ${inline ? "h-6" : "min-h-6"} ${e.event_id ? "cursor-grab" : "cursor-pointer"} ${picked === ref ? "outline outline-1 outline-[var(--foreground)]" : ""} ${finished(e) ? "text-[var(--muted-foreground)] line-through" : ""}`}
        style={{ borderColor: e.color ?? "var(--muted-foreground)" }}
      >
        {isPinned(eventPin(day, e)) && <Star size={10} aria-label="Important" className="shrink-0 fill-[var(--accent)] text-[var(--accent)]" />}
        <span className="truncate">{e.title}</span>
        <Marks item={e} />
      </div>
    );
  };

  const taskRow = (day: string, t: ItemData, inline: boolean) => {
    const ref = itemRef(t);
    return (
      <div
        key={ref}
        data-item={ref}
        draggable
        onDragStart={(ev) => startDrag(ev, t, day)}
        onDragEnd={endDrag}
        title={`${t.title}${t.products.map((tag) => ` #${tag}`).join("")}${streamOf(t) ? ` · ${streamOf(t)?.label}` : ""}${isPinned(taskPin(day, t)) ? " (important)" : ""}\nClick for details · drag to another day or a time to move`}
        data-dimmed={dim(t)["data-dimmed"]}
        className={`group/task flex min-w-0 cursor-grab border border-dashed text-xs hover:bg-[var(--muted)] ${inline ? "h-6 items-center" : "items-start"} ${picked === ref ? "border-[var(--foreground)]" : "border-[var(--border)]"}`}
      >
        <button
          type="button"
          aria-label={`${t.done ? "Not done" : "Done"}: ${t.title}`}
          aria-pressed={t.done}
          onClick={() => tick(t)}
          className="grid h-5 w-5 shrink-0 place-items-center"
        >
          <span className={`h-2.5 w-2.5 border border-[var(--control-border)] ${t.done ? "bg-[var(--accent)] border-[var(--accent)]" : ""}`} />
        </button>
        {streamOf(t) && <span aria-hidden="true" className={`h-2 w-2 shrink-0 ${inline ? "" : "mt-1.5"}`} style={{ background: streamOf(t)?.color }} />}
        <button
          type="button"
          onClick={(ev) => pick(t, ev.currentTarget)}
          aria-pressed={picked === ref}
          className={`min-w-0 flex-1 break-words pr-1 text-left ${inline ? "truncate" : "line-clamp-2 py-1"} ${finished(t) ? "text-[var(--muted-foreground)] line-through" : ""}`}
        >
          {t.title}
          {t.products.map((tag) => <span key={tag} data-tag={tag} className="mono ml-1 text-[var(--muted-foreground)] no-underline">#{tag}</span>)}
        </button>
        <span className="self-center"><Marks item={t} /></span>
        <button
          type="button"
          aria-pressed={isPinned(taskPin(day, t))}
          aria-label={`Important: ${t.title}`}
          title="Mark important"
          onClick={() => week.togglePin(taskPin(day, t))}
          className={`grid h-4 w-4 shrink-0 place-items-center self-center ${isPinned(taskPin(day, t)) ? "" : "opacity-0 focus:opacity-100 group-hover/task:opacity-100"}`}
        >
          <Star size={11} className={isPinned(taskPin(day, t)) ? "fill-[var(--accent)] text-[var(--accent)]" : "text-[var(--muted-foreground)]"} />
        </button>
      </div>
    );
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {card && sel && (
        <ItemCard
          key={itemRef(sel)}
          item={sel}
          streams={streams}
          items={items}
          pinned={isPinned(pinOf(sel))}
          onPin={() => week.togglePin(pinOf(sel))}
          onClose={() => setPicked(null)}
          onChanged={onChanged}
          onMoved={(to) => setPicked(days.includes(to) ? itemRef({ ...sel, day: to }) : null)}
        />
      )}

      {pinnedItems.length > 0 && (
        <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-[var(--border)] bg-[var(--surface)] px-3 py-1 text-small" aria-label="Important">
          <span className={`${MICRO} inline-flex items-center gap-1`}><Star size={11} aria-hidden="true" className="fill-[var(--accent)] text-[var(--accent)]" />Important</span>
          {pinnedItems.map((p) => (
            <button
              key={p.key}
              type="button"
              data-important-pill=""
              onClick={(ev) => {
                const found = days.flatMap((d) => all(d)).find((it) => itemRef(it) === p.pick);
                if (found) pick(found, ev.currentTarget);
                else setPicked(p.pick);
              }}
              title={`${p.label}\n${p.when}`}
              className="inline-flex min-h-6 max-w-[16rem] items-center gap-1.5 border border-[var(--control-border)] px-2 text-xs hover:bg-[var(--muted)]"
            >
              <span className="font-mono text-micro tabular-nums text-[var(--muted-foreground)]">{p.when}</span>
              <span className="truncate font-medium">{p.label}</span>
            </button>
          ))}
        </div>
      )}

      {(problem || (!sel && items.problem)) && (
        <p role="alert" className="shrink-0 border-b border-[var(--destructive)] bg-[var(--surface)] px-3 py-1.5 text-xs text-[var(--destructive)]">
          {problem ?? items.problem}
        </p>
      )}

      <div
        ref={scroller}
        data-testid="week-grid-scroller"
        data-zoom-px={zoomPx}
        className="min-h-0 flex-1 overflow-auto bg-[var(--background)]"
        role="grid"
        aria-label="Week schedule"
      >
        <div className="grid min-w-[44rem]" style={{ gridTemplateColumns: `3.5rem repeat(${days.length}, minmax(0, 1fr))` }}>
          {/* Sticky Google Calendar Day Headers */}
          <div className="sticky top-0 z-20 flex h-10 items-center justify-end border-b border-[var(--border)] bg-[var(--surface)] pr-2 font-mono text-[10px] uppercase text-[var(--muted-foreground)]">
            {collapseSleep ? "ACT" : "24H"}
          </div>
          {days.map((day) => {
            const isToday = day === today;
            const head = (
              <>
                <span className={`font-mono text-[11px] font-semibold uppercase tracking-[0.07em] ${isToday ? "text-[var(--accent)]" : "text-[var(--muted-foreground)]"}`}>
                  {fmtDay(day, { weekday: "short" })}
                </span>
                <span
                  data-today-badge={isToday ? "" : undefined}
                  className={isToday
                    ? "grid h-6 min-w-6 place-items-center rounded-full bg-[var(--accent)] px-1 font-mono text-xs font-semibold tabular-nums text-[var(--accent-fg)]"
                    : "font-mono text-small font-medium tabular-nums text-[var(--foreground)]"}
                >
                  {fmtDay(day, { day: "numeric" })}
                </span>
              </>
            );
            return (
              <div
                key={day}
                className={`sticky top-0 z-20 flex h-10 items-center justify-center gap-1.5 border-b border-l border-[var(--border)] px-1.5 ${isToday ? "bg-[var(--accent-light)] shadow-[inset_0_-2px_0_var(--accent)]" : "bg-[var(--surface)]"}`}
              >
                {onOpenDay ? (
                  <button
                    type="button"
                    data-open-day={day}
                    onClick={() => onOpenDay(day)}
                    aria-label={`Open ${fmtDay(day, { weekday: "long", day: "numeric", month: "long" })}`}
                    className="flex items-center gap-1.5 hover:underline"
                  >
                    {head}
                  </button>
                ) : (
                  head
                )}
              </div>
            );
          })}

          {/* Sticky All-Day Row */}
          <div className={`sticky top-10 z-20 flex items-center justify-end border-b border-[var(--border)] bg-[var(--surface)] pr-2 text-[10px] font-semibold uppercase leading-[1.1] tracking-[0.06em] text-[var(--muted-foreground)] ${strip}`}>
            <span>All<br />day</span>
          </div>
          {days.map((day) => {
            const d = data[day];
            const evs = (d?.events ?? []).filter((e) => !isTimed(e));
            const tks = (d?.tasks ?? []).filter((t) => !isTimed(t) && (week.showDone || !t.done));
            const n = evs.length + tks.length;
            const done = tks.filter((t) => t.done).length;
            const open = openDay === day;
            const dayName = fmtDay(day, { weekday: "long", day: "numeric", month: "long" });
            const count = [
              tks.length - done && `${tks.length - done} task${tks.length - done === 1 ? "" : "s"}`,
              evs.length && `${evs.length} event${evs.length === 1 ? "" : "s"}`,
              done && `${done} done`,
            ].filter(Boolean).join(" · ");
            const rows = (inline: boolean) => [...evs.map((e) => eventRow(day, e, inline)), ...tks.map((t) => taskRow(day, t, inline))];
            return (
              <div
                key={day}
                ref={(el) => { cells.current[day] = el; }}
                data-day={day}
                data-allday=""
                data-count={n}
                onDragOver={(e) => { if (accepts(true)) { e.preventDefault(); setOver(`ad:${day}`); } }}
                onDragLeave={() => setOver(null)}
                onDrop={(e) => dropAllDay(e, day)}
                onClick={(e) => { if (e.target === e.currentTarget) setAdding(day); }}
                className={`${strip} group sticky top-10 ${open ? "z-[25]" : "z-20"} flex h-7 min-w-0 cursor-cell items-center gap-0.5 border-b border-l border-[var(--border)] px-0.5 ${over === `ad:${day}` ? "bg-[var(--accent-light)]" : "bg-[var(--surface)]"}`}
              >
                {n === 1 && <div className="min-w-0 flex-1">{rows(true)}</div>}
                {n >= 2 && (
                  <button
                    type="button"
                    data-allday-count={day}
                    aria-expanded={listDay === day}
                    aria-label={`${dayName}: ${count}`}
                    onClick={() => setListDay(listDay === day ? null : day)}
                    className="flex h-6 min-w-0 flex-1 items-center justify-between gap-1 px-1 text-xs font-medium hover:bg-[var(--muted)]"
                  >
                    <span className="truncate">{count}</span>
                    <ChevronDown size={12} aria-hidden="true" className={`shrink-0 text-[var(--muted-foreground)] transition-transform ${listDay === day ? "rotate-180" : ""}`} />
                  </button>
                )}
                <button
                  type="button"
                  aria-label={`Add a task on ${dayName}`}
                  title="Add a task for this day"
                  onClick={() => { setListDay(null); setAdding(day); }}
                  className={`flex h-6 shrink-0 items-center gap-0.5 px-0.5 text-micro text-[var(--muted-foreground)] hover:text-[var(--foreground)] ${n === 0 ? "" : "w-5 justify-center"}`}
                >
                  <Plus size={11} aria-hidden="true" />
                  {n === 0 && "Task"}
                </button>
                {(n >= 2 || adding === day) && (
                  <div
                    role="list"
                    aria-label={`All day, ${dayName}`}
                    data-allday-list={day}
                    style={open && listPos ? { top: listPos.top, left: listPos.left, maxHeight: listPos.maxHeight, width: listPos.width } : undefined}
                    className={`${open && listPos ? "grid" : "hidden"} fixed z-40 content-start gap-1 overflow-y-auto border border-[var(--control-border)] bg-[var(--surface)] p-1 shadow-xl ${listHidden ? "invisible pointer-events-none" : ""}`}
                  >
                    {n >= 2 && rows(false)}
                    {adding === day && (
                      <AddTask
                        key="add"
                        day={day}
                        streams={streams}
                        onDone={(text, stream) => { setAdding(null); if (text) changeTask(items.create({ day, text, stream })); }}
                      />
                    )}
                  </div>
                )}
              </div>
            );
          })}

          {/* Time Grid Body (spans full width so collapsed sleep strips align cleanly over all 7 columns) */}
          <div
            className="relative col-span-full grid"
            style={{
              height: axis.totalHeight,
              gridTemplateColumns: `3.5rem repeat(${days.length}, minmax(0, 1fr))`,
            }}
          >
            {/* Left Time Gutter */}
            <div className="relative bg-[var(--background)]" style={{ height: axis.totalHeight }}>
              {axis.visibleHours.map((h) => {
                const top = axis.minuteToPx(h * 60);
                return (
                  <span
                    key={h}
                    data-hour-label={h}
                    className="absolute right-2 -translate-y-1.5 font-mono text-micro tabular-nums text-[var(--muted-foreground)]"
                    style={{ top }}
                  >
                    {pad2(h)}:00
                  </span>
                );
              })}
            </div>

            {/* 7 Day Columns */}
            {days.map((day) => {
              const dayTimed = all(day).filter((i) =>
                isTimed(i)
                && (i.kind === "event" || week.showDone || !i.done)
                && !hiddenBySleepSpan(i.start_min as number, i.end_min as number, axis.collapsedSpans),
              );
              const placed = computeOverlapColumns(
                dayTimed.map((item) => ({
                  item,
                  key: itemRef(item),
                  start_min: item.start_min as number,
                  end_min: item.end_min as number,
                })),
              );
              return (
                <div
                  key={day}
                  ref={(el) => { colRefs.current[day] = el; }}
                  role="gridcell"
                  data-grid-day={day}
                  aria-label={`${fmtDay(day, { weekday: "long", day: "numeric", month: "long" })}: click or drag on an empty slot to add an event`}
                  className={`relative cursor-cell border-l border-[var(--border)] ${day === today ? "bg-[color-mix(in_srgb,var(--accent-light)_45%,var(--background))]" : ""}`}
                  style={{ height: axis.totalHeight, touchAction: "pan-x pan-y" }}
                  onPointerDown={(e) => startDraw(e, day)}
                  onPointerMove={moveDraw}
                  onPointerUp={endDraw}
                  onPointerCancel={cancelDraw}
                  onLostPointerCapture={cancelDraw}
                  onDragOver={(e) => { if (accepts(false)) e.preventDefault(); }}
                  onDrop={(e) => dropTimed(e, day)}
                >
                  {/* Full-hour and faint half-hour hairlines */}
                  {axis.visibleHours.map((h) => {
                    const top = axis.minuteToPx(h * 60);
                    const hasHalf = !axis.isCollapsedMinute(h * 60 + 30);
                    return (
                      <div key={h} aria-hidden="true" data-hour-row={h} className="pointer-events-none absolute inset-x-0" style={{ top, height: zoomPx }}>
                        <div className="absolute inset-x-0 top-0 border-t border-[var(--border)]" />
                        {zoomPx >= 48 && hasHalf && (
                          <div
                            className="absolute inset-x-0 border-t border-dashed border-[color-mix(in_srgb,var(--border)_55%,transparent)]"
                            style={{ top: zoomPx / 2 }}
                          />
                        )}
                      </div>
                    );
                  })}

                  {/* Routine block bands (drawn under items, pointer-events: none, z-index: auto) */}
                  {bandsFor(day).map((b, i) => (
                    <div
                      key={`${b.block}-${i}`}
                      aria-hidden="true"
                      data-band={b.block}
                      data-band-from={b.from}
                      data-band-to={b.to}
                      data-sleep={b.sleep ? "" : undefined}
                      title={b.sleep ? "Sleep: keep clear" : b.name}
                      className={`pointer-events-none absolute inset-x-0 ${b.sleep ? "bg-[var(--muted)] opacity-75" : ""}`}
                      style={{
                        top: axis.minuteToPx(b.from),
                        height: Math.max(0, axis.minuteToPx(b.to) - axis.minuteToPx(b.from)),
                        ...(b.sleep
                          ? { backgroundImage: "repeating-linear-gradient(135deg, transparent 0 5px, var(--border) 5px 6px)" }
                          : {
                              background: `color-mix(in srgb, ${b.colour} 10%, transparent)`,
                              boxShadow: `inset 2px 0 0 color-mix(in srgb, ${b.colour} 40%, transparent)`,
                            }),
                      }}
                    />
                  ))}

                  {/* Prayer horizon lines (drawn under items, pointer-events: none, z-index: auto) */}
                  {prayersFor(day).map((p) => (
                    <div
                      key={p.name}
                      data-prayer={p.name}
                      data-min={p.min}
                      title={`${p.label} ${formatMinutes(p.min)}`}
                      className="pointer-events-none absolute inset-x-0 border-t border-dashed border-[color-mix(in_srgb,var(--foreground)_32%,transparent)]"
                      style={{ top: axis.minuteToPx(p.min) }}
                    >
                      {!axis.isCollapsedMinute(p.min) && (
                        <span
                          aria-hidden="true"
                          className="pointer-events-none absolute right-0.5 -top-[7px] bg-[var(--surface)] px-0.5 font-mono text-[10px] font-semibold uppercase leading-[13px] text-[var(--muted-foreground)]"
                        >
                          {p.label[0]}
                        </span>
                      )}
                    </div>
                  ))}

                  {/* Side-by-side timed event & task cards */}
                  {placed.map(({ item: entry, col, cols }) => {
                    const e = entry.item;
                    const key = entry.key;
                    const own = e.kind === "task";
                    const stream = own ? streamOf(e) : undefined;
                    const colour = own ? stream?.color ?? "var(--accent)" : e.color ?? "var(--muted-foreground)";
                    const isResizing = resize?.key === key && resize.day === day;
                    const startMin = e.start_min as number;
                    const endMin = isResizing ? resize.endMin : (e.end_min as number);
                    const top = axis.minuteToPx(startMin);
                    const minCardH = Math.min(20, Math.max(14, Math.round(zoomPx * 0.45)));
                    const height = Math.max(minCardH, axis.minuteToPx(endMin) - top - 2);
                    const long = endMin - startMin >= 45 || roomy;
                    const tip = own
                      ? `${e.title}\n${whenText(e)}${stream ? ` · ${stream.label}` : ""}\nClick for details · drag to move`
                      : eventTip(day, e, e.event_id ? "Drag to move" : "Read-only calendar");
                    return (
                      <div
                        key={key}
                        role="button"
                        tabIndex={0}
                        data-item={key}
                        draggable={canDrag(e)}
                        onDragStart={(ev) => startDrag(ev, e, day)}
                        onDragEnd={endDrag}
                        onPointerDown={(ev) => ev.stopPropagation()}
                        onClick={(ev) => pick(e, ev.currentTarget)}
                        onKeyDown={(k) => k.key === "Enter" && pick(e, k.currentTarget)}
                        aria-pressed={picked === key}
                        title={tip}
                        data-dimmed={dim(e)["data-dimmed"]}
                        className={`group/ev absolute overflow-hidden border-l-[3px] px-1.5 py-0.5 text-left text-xs font-medium leading-[15px] ${own ? "border border-dashed" : "border border-[var(--border)]"} ${canDrag(e) ? "cursor-grab" : "cursor-pointer"} ${picked === key ? "z-10 outline outline-2 outline-[var(--accent)]" : ""}`}
                        style={{
                          top,
                          height,
                          left: `calc(${(100 * col) / cols}% + 2px)`,
                          width: `max(12px, calc(${100 / cols}% - 4px))`,
                          borderLeftColor: colour,
                          ...(own ? { borderColor: colour } : {}),
                          background: `color-mix(in srgb, ${colour} ${own ? 9 : 15}%, var(--surface))`,
                        }}
                      >
                        <span className="flex items-center gap-1">
                          {isPinned(pinOf(e)) && <Star size={10} aria-label="Important" className="shrink-0 fill-[var(--accent)] text-[var(--accent)]" />}
                          <span className={`truncate ${finished(e) ? "text-[var(--muted-foreground)] line-through" : "text-[var(--foreground)]"}`}>{e.title}</span>
                          <Marks item={e} />
                        </span>
                        {long && (
                          <span className="block font-mono text-[10.5px] tabular-nums text-[var(--muted-foreground)]">
                            {formatMinutes(startMin)}–{formatMinutes(Math.min(1439, endMin))}
                            {roomy && stream ? ` · @${stream.label}` : ""}
                          </span>
                        )}
                        {detail && e.description && height >= 56 && (
                          <span className="mt-0.5 block truncate text-[10.5px] font-normal text-[var(--muted-foreground)]">{e.description}</span>
                        )}
                        {canDrag(e) && (height >= 32 || isResizing) && (
                          <div
                            data-resize-handle=""
                            aria-hidden="true"
                            onPointerDown={(ev) => startResize(ev, e, day)}
                            onPointerMove={moveResize}
                            onPointerUp={endResize}
                            onPointerCancel={cancelResize}
                            onLostPointerCapture={cancelResize}
                            onClick={(ev) => ev.stopPropagation()}
                            className="absolute inset-x-0 bottom-0 h-1.5 cursor-ns-resize opacity-0 transition-opacity group-hover/ev:opacity-100"
                          >
                            <span className="mx-auto mt-0.5 block h-[2px] w-6 bg-[var(--control-border)]" />
                          </div>
                        )}
                      </div>
                    );
                  })}

                  {/* Live drag-to-create ghost */}
                  {draw?.day === day && (() => {
                    const { start, end } = normalizeSlotRange(draw.from, draw.to, DEFAULT_SNAP_MIN, 60);
                    const top = axis.minuteToPx(start);
                    const height = Math.max(22, axis.minuteToPx(end) - top);
                    return (
                      <div
                        data-testid="week-draw-preview"
                        className="pointer-events-none absolute inset-x-0.5 z-10 border border-[var(--accent)] bg-[var(--accent-light)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--accent)]"
                        style={{ top, height }}
                      >
                        {formatMinutes(start)}–{formatMinutes(Math.min(1439, end))}
                      </div>
                    );
                  })()}

                  {/* Live current-time hairline + dot on Today */}
                  {day === today && !axis.isCollapsedMinute(nowMin) && (
                    <div
                      data-testid="week-now-line"
                      className="pointer-events-none absolute inset-x-0 z-10 border-t-2 border-[var(--destructive)]"
                      style={{ top: axis.minuteToPx(nowMin) }}
                    >
                      <span className="absolute -left-[4px] -top-[5px] h-2 w-2 rounded-full bg-[var(--destructive)]" />
                    </div>
                  )}
                </div>
              );
            })}

            {/* Clickable 26px collapsed sleep strips spanning the full grid width */}
            {axis.segments
              .filter((seg) => seg.kind === "collapsed")
              .map((seg) => {
                const span = { start: seg.start, end: seg.end };
                const inside = countItemsInSpan(weekTimedItems, span);
                return (
                  <button
                    key={`${seg.start}-${seg.end}`}
                    type="button"
                    data-sleep-strip={`${seg.start}-${seg.end}`}
                    onClick={() => onToggleSleep?.()}
                    style={{
                      top: seg.top,
                      height: seg.height,
                      backgroundImage: "repeating-linear-gradient(135deg, transparent 0 6px, var(--border) 6px 7px)",
                    }}
                    className="group absolute inset-x-0 z-[15] flex items-center justify-between gap-2 border-y border-[var(--border)] bg-[var(--muted)] px-3 text-left font-mono text-micro text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <Moon size={11} aria-hidden="true" />
                      <span>Sleep · {formatSpanLabel(span)}</span>
                      {inside > 0 && (
                        <span
                          data-sleep-count={inside}
                          className="border border-[var(--accent)] bg-[var(--accent-light)] px-1.5 py-px font-mono text-[10px] font-semibold text-[var(--accent)]"
                        >
                          {inside} {inside === 1 ? "item" : "items"}
                        </span>
                      )}
                    </span>
                    <span className="underline-offset-2 group-hover:underline">Show</span>
                  </button>
                );
              })}
          </div>
        </div>
      </div>
    </div>
  );
}
