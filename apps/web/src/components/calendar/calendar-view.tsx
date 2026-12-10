"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useHotkeys } from "@/hooks/use-hotkeys";
import { usePref } from "@/hooks/use-pref";
import { useBlocks } from "@/lib/blocks";
import {
  blockColours,
  CalDay,
  dayBands,
  prayerMarks,
  resolveIso,
  RING_VARIANTS,
  RingVariant,
  SHADE_MODES,
  ShadeMode,
  tagCounts,
  VIEW_IDS,
  ViewId,
  viewName,
  VIEWS,
} from "@/lib/calendar";
import {
  CAL_COLLAPSE_SLEEP_KEY,
  CAL_ZOOM_KEY,
  DEFAULT_ZOOM_PX,
  parseCollapseSleep,
  parseZoom,
  stepZoom,
} from "@/lib/calendar-layout";
import { calendarPrefs } from "@/lib/calendar-prefs";
import { restoreBody } from "@/lib/desk";
import { isTimed, itemRef } from "@/lib/items";
import { formatMinutes, VaultScheduleData } from "@/lib/routine";
import { StreamMeta } from "@/lib/streams";
import { vaultApi } from "@/lib/vault-api";
import type { GoogleStatusData, ItemData } from "@/lib/vault-types";
import { addDays, fmtDay } from "@/lib/week";
import { QuickAdd } from "@/components/routine/calendar-parts";
import { Week, WeekBand, WeekCalendar } from "@/components/routine/week-calendar";
import { CalendarBar, rangeLabel } from "@/components/calendar/calendar-toolbar";
import { CreateEventPopover, type PopoverAnchor } from "@/components/calendar/grid-popovers";
import { ItemHandlers } from "@/components/calendar/item-bits";
import { ItemPanel } from "@/components/calendar/item-panel";
import { DayGrid } from "@/components/calendar/day-grid";
import { DayAgenda } from "@/components/calendar/day-agenda";
import { DayRibbon } from "@/components/calendar/day-ribbon";
import { DayRing } from "@/components/calendar/day-ring";
import { WeekAgenda } from "@/components/calendar/week-agenda";
import { WeekStrips } from "@/components/calendar/week-strips";
import { WeekBlocks } from "@/components/calendar/week-blocks";
import { UndoToast, useUndo } from "@/components/desk/undo-toast";

const NO_BANDS: WeekBand[] = [];

const VIEW_KEY = "niy-calendar-view";
const RING_KEY = "niy-calendar-ring";
const SHADE_KEY = "niy-calendar-shade";

interface CreateDraft {
  mode: "top-bar" | "grid";
  day: string;
  startMin?: number | null;
  endMin?: number | null;
  allDay?: boolean;
  anchor: PopoverAnchor | null;
}

/**
 * Full-page distraction-free Google Calendar canvas for /calendar:
 * - Single sticky top bar with Today, prev/next, range, inline Quick Create + "+ Create", Day/Week/Ring/Agenda, Sleep toggle, Zoom -/+
 * - Edge-to-edge scrollable grid (Week Grid & Day Grid with 26px collapsible sleep strips & zoom scaling)
 * - Anchored Create Event Popover (top-bar "+ Create" and grid click/drag)
 * - Anchored Event Inspector Popover with inline edit, Duplicate, Archive, Delete + 5-second Undo toast (Cmd+Z)
 */
export function CalendarView({
  week,
  schedule,
  today,
  nowMin,
  streams,
  google,
  onChanged,
  onEventsChanged,
}: {
  week: Week;
  schedule: VaultScheduleData;
  today: string;
  nowMin: number;
  streams: StreamMeta[];
  google: GoogleStatusData | null;
  onChanged: () => void;
  onEventsChanged: () => void;
}) {
  const blocks = useBlocks();
  const undo = useUndo();

  const [stored, setStored] = usePref<ViewId>(VIEW_KEY, "week-grid", VIEW_IDS);
  const [weekPicked, setWeekPicked] = useState(false);
  const [phone, setPhone] = useState(false);
  useEffect(() => {
    try {
      if (localStorage.getItem(VIEW_KEY) === null && window.matchMedia("(max-width: 767px)").matches) setPhone(true);
    } catch { /* no storage */ }
  }, []);

  const storedScope = VIEWS.find((x) => x.id === stored)!.scope;
  const view: ViewId = phone ? "day-grid" : storedScope === "week" && !weekPicked ? "week-grid" : stored;
  const setView = (v: ViewId) => {
    setPhone(false);
    setWeekPicked(VIEWS.find((x) => x.id === v)!.scope === "week");
    setStored(v);
  };

  const [variant, setVariant] = usePref<RingVariant>(RING_KEY, "A", RING_VARIANTS);
  const [shade, setShade] = usePref<ShadeMode>(SHADE_KEY, "shade", SHADE_MODES);
  const [tag, setTag] = useState<string | null>(null);
  const [focusDay, setFocusDay] = useState<string | null>(null);
  const [inspectAnchor, setInspectAnchor] = useState<PopoverAnchor | null>(null);
  const [createDraft, setCreateDraft] = useState<CreateDraft | null>(null);

  // Persisted Sleep Collapse (default ON) & Zoom (default 48px/hr)
  const [collapseSleep, setCollapseSleepState] = useState<boolean>(true);
  const [zoomPx, setZoomPxState] = useState<number>(DEFAULT_ZOOM_PX);
  useEffect(() => {
    try {
      setCollapseSleepState(parseCollapseSleep(localStorage.getItem(CAL_COLLAPSE_SLEEP_KEY)));
      setZoomPxState(parseZoom(localStorage.getItem(CAL_ZOOM_KEY)));
    } catch { /* no storage */ }
  }, []);

  const setCollapseSleep = useCallback((next: boolean | ((cur: boolean) => boolean)) => {
    setCollapseSleepState((cur) => {
      const value = typeof next === "function" ? next(cur) : next;
      try { localStorage.setItem(CAL_COLLAPSE_SLEEP_KEY, String(value)); } catch { /* ignore */ }
      return value;
    });
  }, []);

  const setZoomPx = useCallback((next: number | ((cur: number) => number)) => {
    setZoomPxState((cur) => {
      const value = typeof next === "function" ? next(cur) : next;
      try { localStorage.setItem(CAL_ZOOM_KEY, String(value)); } catch { /* ignore */ }
      return value;
    });
  }, []);

  const zoomStep = useCallback((delta: -1 | 1) => setZoomPx((cur) => stepZoom(cur, delta)), [setZoomPx]);
  const toggleSleep = useCallback(() => setCollapseSleep((cur) => !cur), [setCollapseSleep]);

  const scope = VIEWS.find((v) => v.id === view)!.scope;
  const last = useRef<{ day: ViewId }>({ day: "day-grid" });
  useEffect(() => { if (scope === "day") last.current.day = view; }, [scope, view]);
  const focus = (focusDay && week.days.includes(focusDay) ? focusDay : week.days.includes(today) ? today : week.days[0]) as string;

  const known = useMemo(() => new Set(blocks.list.map((b) => b.key)), [blocks.list]);
  const resolved = useMemo(() => Object.fromEntries(week.days.map((iso) => [iso, resolveIso(schedule, iso, known)])), [schedule, week.days, known]);
  const { byDay } = week.items;
  const days: CalDay[] = useMemo(
    () =>
      week.days.map((iso) => ({
        iso,
        day: resolved[iso] ?? null,
        items: byDay[iso] ?? [],
        today: iso === today,
        past: iso < today,
        nowMin: iso === today ? nowMin : null,
      })),
    [week.days, resolved, byDay, today, nowMin],
  );
  const colourMap = useMemo(
    () => Object.fromEntries(days.map((d) => [d.iso, d.day ? blockColours(d.day.blocks, blocks.color, shade) : []])),
    [days, blocks.color, shade],
  );
  const colours = useCallback((iso: string) => colourMap[iso] ?? [], [colourMap]);
  const tags = useMemo(() => tagCounts(days.flatMap((d) => d.items)), [days]);
  const bandMap = useMemo(
    () =>
      Object.fromEntries(
        week.days.map((iso): [string, WeekBand[]] => [
          iso,
          dayBands(schedule, iso, known).map((b) => ({
            ...b,
            colour: blocks.color(b.block),
            sleep: b.block === "sleep" || blocks.label(b.block).toLowerCase() === "sleep",
            name: blocks.label(b.block),
          })),
        ]),
      ),
    [schedule, week.days, known, blocks],
  );
  const bandsFor = useCallback((iso: string): WeekBand[] => bandMap[iso] ?? NO_BANDS, [bandMap]);
  const prayersFor = useCallback((iso: string) => (resolved[iso] ? prayerMarks(resolved[iso], null) : []), [resolved]);

  const goDay = useCallback((iso: string) => { setFocusDay(iso); week.show(iso); }, [week]);
  const rotate = (n: number) => { const i = VIEW_IDS.indexOf(view); setView(VIEW_IDS[(i + n + VIEW_IDS.length) % VIEW_IDS.length]); };
  const step = (n: number) => goDay(addDays(focus, scope === "day" ? n : 7 * n));
  const toToday = () => { setFocusDay(null); week.goToday(); };
  const openDay = (iso: string) => { goDay(iso); setView(last.current.day); };
  const focusAdd = () => document.getElementById("quick-add-title")?.focus();

  useHotkeys({
    v: () => rotate(1),
    "shift+v": () => rotate(-1),
    ArrowLeft: () => step(-1),
    ArrowRight: () => step(1),
    ",": () => step(-1),
    ".": () => step(1),
    "[": () => zoomStep(-1),
    "]": () => zoomStep(1),
    "-": () => zoomStep(-1),
    "=": () => zoomStep(1),
    z: toggleSleep,
    t: toToday,
    d: () => setView(last.current.day),
    w: () => setView("week-grid"),
    "shift+d": () => week.setShowDone(!week.showDone),
    n: focusAdd,
    "/": focusAdd,
    Escape: () => {
      if (createDraft) setCreateDraft(null);
      else week.setPicked(null);
    },
  });

  // Cmd/Ctrl+Z undo on Calendar — strictly ignores text fields so native input/textarea undo stays intact.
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

  const colourOf = useCallback(
    (i: ItemData) => (i.kind === "task" ? streams.find((s) => s.id === i.stream)?.color ?? "var(--accent)" : i.color ?? "var(--muted-foreground)"),
    [streams],
  );
  const { items, picked, setPicked } = week;

  const pickItem = useCallback(
    (item: ItemData, anchor: PopoverAnchor | null) => {
      setCreateDraft(null);
      const ref = itemRef(item);
      if (picked === ref) {
        setPicked(null);
        setInspectAnchor(null);
      } else {
        setInspectAnchor(anchor);
        setPicked(ref);
      }
    },
    [picked, setPicked],
  );

  const h: ItemHandlers = {
    picked,
    colourOf,
    onPick: (i) => pickItem(i, null),
    onToggle: (i) => {
      const prev = i.status;
      const status = i.done ? "open" : "done";
      void (i.kind === "task" ? items.patch(i, { status }) : items.annotate(i, { status })).then((ok) => {
        if (ok) {
          onChanged();
          undo.show(status === "done" ? `Done: ${i.title}` : `Reopened: ${i.title}`, async () => {
            if (i.kind === "task") await items.patch(i, { status: prev });
            else await items.annotate(i, { status: prev });
            onChanged();
          });
        }
      });
    },
    dimmed: (i) => !!tag && !i.products.includes(tag),
  };

  const archiveTask = useCallback(
    async (item: ItemData) => {
      if (item.kind !== "task" || item.id === null) return;
      const id = item.id;
      const ok = await items.patch(item, { archived: true });
      if (ok) {
        week.reload();
        onChanged();
        undo.show(`Archived: ${item.title}`, async () => {
          await vaultApi.patchItem(id, { archived: false });
          week.reload();
          onChanged();
        });
      }
    },
    [items, week, onChanged, undo],
  );

  const duplicateTask = useCallback(
    async (item: ItemData) => {
      if (item.kind !== "task") return;
      const { timer_started_at: _omitTimer, tracked_seconds: _omitTracked, ...body } = restoreBody(item);
      void _omitTimer;
      void _omitTracked;
      const ok = await items.create({ ...body, day: item.day ?? focus });
      if (ok) {
        onChanged();
        onEventsChanged();
      }
    },
    [items, focus, onChanged, onEventsChanged],
  );

  const moveTaskDay = useCallback(
    async (item: ItemData, fromDay: string, toDay: string) => {
      if (item.kind !== "task" || !fromDay || !toDay || fromDay === toDay) return;
      const ok = await items.move(item, fromDay, toDay);
      if (ok) {
        onChanged();
        undo.show(`Moved: ${item.title}`, async () => {
          await items.move({ ...item, day: toDay, scheduled_on: toDay }, toDay, fromDay);
          week.reload();
          onChanged();
        });
      }
    },
    [items, week, onChanged, undo],
  );

  const googleEventDeleted = useCallback(
    (item: ItemData) => {
      if (item.kind !== "event" || !item.day || !isTimed(item)) return;
      const day = item.day;
      const start = formatMinutes(item.start_min as number);
      const end = formatMinutes(Math.min(1439, item.end_min as number));
      const title = item.title;
      const location = item.location ?? null;
      undo.show(`Deleted Google event: ${title}`, async () => {
        await vaultApi.addEvent(day, { title, start, end, location });
        week.reload();
        onEventsChanged();
      });
    },
    [undo, week, onEventsChanged],
  );

  const moveDayGridItem = useCallback(
    (item: ItemData, startMin: number, endMin: number) => {
      const day = item.day ?? focus;
      if (item.kind === "task") {
        const prevStart = item.start_min;
        const prevEnd = item.end_min;
        void items.patch(item, { day, start_min: startMin, end_min: endMin }).then((ok) => {
          if (ok) {
            onChanged();
            undo.show(`Moved: ${item.title}`, async () => {
              await items.patch(item, { day, start_min: prevStart, end_min: prevEnd });
              onChanged();
            });
          }
        });
      } else if (item.event_id) {
        const evId = item.event_id;
        const prevStart = item.start_min;
        const prevEnd = item.end_min;
        void vaultApi
          .moveEvent(evId, { day, start: formatMinutes(startMin), end: formatMinutes(Math.min(1439, endMin)) })
          .then(() => {
            items.setProblem(null);
            week.reload();
            onEventsChanged();
            if (prevStart !== null && prevEnd !== null) {
              undo.show(`Moved: ${item.title}`, async () => {
                await vaultApi.moveEvent(evId, { day, start: formatMinutes(prevStart), end: formatMinutes(Math.min(1439, prevEnd)) });
                week.reload();
                onEventsChanged();
              });
            }
          })
          .catch((err: unknown) => {
            items.setProblem(err instanceof Error && err.message ? err.message : "Could not move Google event.");
            week.reload();
          });
      }
    },
    [focus, items, week, onChanged, onEventsChanged, undo],
  );

  const resizeDayGridItem = useCallback(
    (item: ItemData, endMin: number) => {
      if (!isTimed(item)) return;
      moveDayGridItem(item, item.start_min as number, endMin);
    },
    [moveDayGridItem],
  );

  if (!days.length) return null;
  const cd = days.find((d) => d.iso === focus) ?? days[0];
  const doneCount = days.reduce((n, d) => n + d.items.filter((i) => i.kind === "task" && i.done).length, 0);
  const range = scope === "day" ? fmtDay(focus, { weekday: "short", day: "numeric", month: "short" }) : rangeLabel(days[0].iso, days[6].iso);
  const rangeLong = scope === "day" ? fmtDay(focus, { weekday: "long", day: "numeric", month: "long", year: "numeric" }) : `${range} ${fmtDay(days[6].iso, { year: "numeric" })}`;
  const added = () => { week.reload(); onEventsChanged(); onChanged(); };

  const gridViews = view === "week-grid" || view === "day-grid";

  return (
    <div className="flex min-h-0 w-full flex-1 flex-col">
      <CalendarBar
        scope={scope}
        onScope={(s) => setView(s === "week" ? "week-grid" : last.current.day)}
        view={view}
        onView={setView}
        onStep={step}
        onToday={toToday}
        atToday={scope === "day" ? focus === today && week.isThisWeek : week.isThisWeek}
        range={range}
        rangeLong={rangeLong}
        tags={tags}
        tag={tag}
        onTag={setTag}
        showDone={week.showDone}
        onShowDone={week.setShowDone}
        doneCount={doneCount}
        variant={variant}
        onVariant={setVariant}
        showsRing={view === "day-ring"}
        shade={shade}
        onShade={setShade}
        collapseSleep={collapseSleep}
        onToggleSleep={toggleSleep}
        zoomPx={zoomPx}
        onZoomChange={setZoomPx}
        onZoomStep={zoomStep}
        onOpenCreate={(anchor) => {
          setPicked(null);
          setCreateDraft({ mode: "top-bar", day: focus, anchor });
        }}
        errors={week.errors}
        google={google}
        quickAdd={
          <QuickAdd
            floating
            focus={focus}
            today={today}
            days={week.days}
            connected={!!google?.connected}
            streams={streams}
            onCreate={items.create}
            onAdded={added}
          />
        }
      />

      {items.problem && !week.selected && (
        <p role="alert" className="border-b border-[var(--destructive)] bg-[var(--surface)] px-4 py-1.5 text-xs text-[var(--destructive)]">
          {items.problem}
        </p>
      )}

      <section
        aria-label={viewName(view)}
        data-cal-view={view}
        className={gridViews ? "flex min-h-0 flex-1 flex-col" : "min-h-0 flex-1 overflow-auto px-4 py-3 sm:px-6"}
      >
        {view === "day-grid" && (
          <DayGrid
            cd={cd}
            colours={colours(cd.iso)}
            h={h}
            bands={bandsFor(cd.iso)}
            streams={streams}
            zoomPx={zoomPx}
            collapseSleep={collapseSleep}
            onToggleSleep={toggleSleep}
            onZoomStep={zoomStep}
            onPickAnchor={(item, anchor) => pickItem(item, anchor)}
            onCreateSlot={({ day, startMin, endMin, anchor }) => {
              setPicked(null);
              setCreateDraft({ mode: "grid", day, startMin, endMin, allDay: false, anchor });
            }}
            onMoveItem={moveDayGridItem}
            onResizeItem={resizeDayGridItem}
          />
        )}
        {view === "day-agenda" && <DayAgenda cd={cd} colours={colours(cd.iso)} h={h} />}
        {view === "day-ribbon" && <DayRibbon cd={cd} colours={colours(cd.iso)} h={h} />}
        {view === "day-ring" && <DayRing cd={cd} variant={variant} colours={colours(cd.iso)} h={h} />}
        {view === "week-grid" && (
          <WeekCalendar
            week={week}
            streams={streams}
            nowMin={nowMin}
            status={google}
            bandsFor={bandsFor}
            prayersFor={prayersFor}
            card={false}
            dimmed={h.dimmed}
            zoomPx={zoomPx}
            collapseSleep={collapseSleep}
            onToggleSleep={toggleSleep}
            onZoomStep={zoomStep}
            onChanged={onChanged}
            onEventsChanged={onEventsChanged}
            onOpenDay={openDay}
            onPickAnchor={pickItem}
            onCreateSlot={({ day, startMin, endMin, anchor }) => {
              setPicked(null);
              setCreateDraft({ mode: "grid", day, startMin, endMin, allDay: false, anchor });
            }}
            onMovedWithUndo={(label, revert) => undo.show(label, revert)}
          />
        )}
        {view === "week-agenda" && <WeekAgenda days={days} colours={colours} h={h} onOpenDay={openDay} />}
        {view === "week-strips" && <WeekStrips days={days} colours={colours} h={h} onOpenDay={openDay} />}
        {view === "week-blocks" && <WeekBlocks days={days} colours={colours} />}
      </section>

      {createDraft && (
        <CreateEventPopover
          key={`${createDraft.mode}-${createDraft.day}-${createDraft.startMin ?? "d"}-${createDraft.endMin ?? "d"}`}
          mode={createDraft.mode}
          anchor={createDraft.anchor}
          initialDay={createDraft.day}
          initialStartMin={createDraft.startMin}
          initialEndMin={createDraft.endMin}
          initialAllDay={createDraft.allDay}
          streams={streams}
          connected={!!google?.connected}
          onCreateTask={items.create}
          onCreated={() => added()}
          onClose={() => setCreateDraft(null)}
        />
      )}

      <ItemPanel
        week={week}
        streams={streams}
        tz={calendarPrefs(schedule).tz}
        anchor={inspectAnchor}
        onChanged={onChanged}
        onArchive={archiveTask}
        onDuplicate={duplicateTask}
        onMoveDay={moveTaskDay}
        onGoogleDeleted={googleEventDeleted}
      />

      <UndoToast undo={undo} />
    </div>
  );
}
