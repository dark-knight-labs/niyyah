"use client";

import { Moon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useBlocks } from "@/lib/blocks";
import { CalDay, itemState, pieces, prayerMarks, TEXT_STATE_CLASS, timedItems, tint } from "@/lib/calendar";
import {
  computeOverlapColumns,
  countItemsInSpan,
  createTimeAxis,
  DEFAULT_SNAP_MIN,
  DEFAULT_ZOOM_PX,
  detectDaySleepSpans,
  formatSpanLabel,
  hiddenBySleepSpan,
  placePrayerChips,
  smartScrollTop,
  normalizeSlotRange,
  snapMinutes,
  ZOOM_LEVELS,
} from "@/lib/calendar-layout";
import { itemRef, subtaskStat } from "@/lib/items";
import { formatMinutes } from "@/lib/routine";
import type { StreamMeta } from "@/lib/streams";
import type { ItemData } from "@/lib/vault-types";
import { AllDayStrip, ItemHandlers, itemAttrs, labelOf, StatusBox } from "@/components/calendar/item-bits";
import type { PopoverAnchor } from "@/components/calendar/grid-popovers";

const pad2 = (n: number) => String(n).padStart(2, "0");

interface DrawState {
  pointerId: number;
  from: number;
  to: number;
}

interface ResizeState {
  pointerId: number;
  item: ItemData;
  ref: string;
  startMin: number;
  endMin: number;
}

/**
 * Full-page Day Grid:
 * - Collapsible 26px sleep strips with item counts and 1-click expand
 * - Zoomable px/hour scale + Ctrl/Cmd+wheel zoom
 * - Click or drag empty slot to open anchored Create Event Popover
 * - Click item to open anchored Event Inspector Popover
 * - Drag item vertically or drag its bottom resize handle to reschedule (with Undo)
 * - Auto-scrolls to current time (or Fajr / first active block) on mount
 */
export function DayGrid({
  cd,
  ready = true,
  colours,
  h,
  bands,
  streams = [],
  zoomPx = DEFAULT_ZOOM_PX,
  collapseSleep = true,
  onToggleSleep,
  onZoomStep,
  onCreateSlot,
  onPickAnchor,
  onMoveItem,
  onResizeItem,
}: {
  cd: CalDay;
  /** The day's items have loaded: the first scroll waits for them so it can land on the first timed item. */
  ready?: boolean;
  colours: string[];
  h: ItemHandlers;
  /** Pre-projected day bands (including previous night's sleep) from `dayBands(schedule, iso, known)`. */
  bands?: { block: string; from: number; to: number; sleep?: boolean; name?: string }[];
  streams?: StreamMeta[];
  zoomPx?: number;
  collapseSleep?: boolean;
  onToggleSleep?: () => void;
  onZoomStep?: (delta: -1 | 1) => void;
  onCreateSlot?: (slot: { day: string; startMin: number; endMin: number; anchor: PopoverAnchor }) => void;
  onPickAnchor?: (item: ItemData, anchor: PopoverAnchor) => void;
  onMoveItem?: (item: ItemData, startMin: number, endMin: number) => void;
  onResizeItem?: (item: ItemData, endMin: number) => void;
}) {
  const blocks = useBlocks();
  const box = useRef<HTMLDivElement>(null);
  const colRef = useRef<HTMLDivElement>(null);
  const [draw, setDraw] = useState<DrawState | null>(null);
  const [resize, setResize] = useState<ResizeState | null>(null);
  const drawRef = useRef<DrawState | null>(null);
  const resizeRef = useRef<ResizeState | null>(null);
  const dragRef = useRef<{ item: ItemData; duration: number; grabMin: number } | null>(null);

  const timed = useMemo(() => timedItems(cd.items), [cd.items]);
  const prayers = useMemo(() => (cd.day ? prayerMarks(cd.day, cd.nowMin) : []), [cd.day, cd.nowMin]);

  const sleepSpans = useMemo(() => {
    if (!collapseSleep) return [];
    const source = bands ?? (cd.day
      ? pieces(cd.day.blocks).map(({ block, from, to }) => ({
          block: block.block,
          from,
          to,
          sleep: block.block === "sleep" || blocks.label(block.block).toLowerCase() === "sleep",
        }))
      : []);
    return detectDaySleepSpans(source, true);
  }, [collapseSleep, bands, cd.day, blocks]);

  const axis = useMemo(
    () => createTimeAxis({ pxPerHour: zoomPx, collapsedSpans: sleepSpans }),
    [zoomPx, sleepSpans],
  );

  const visibleTimed = useMemo(
    () => timed.filter((i) => !hiddenBySleepSpan(i.start_min as number, i.end_min as number, axis.collapsedSpans)),
    [timed, axis.collapsedSpans],
  );

  const placed = useMemo(
    () =>
      computeOverlapColumns(
        visibleTimed.map((item) => ({
          item,
          ref: itemRef(item),
          start_min: item.start_min as number,
          end_min: item.end_min as number,
        })),
      ),
    [visibleTimed],
  );

  // PO-5: open at the earlier of an hour before now and the day's first timed item (the now line kept in view); else Fajr or 08:00.
  const firstItemMin = useMemo(() => {
    const starts = visibleTimed.map((i) => i.start_min as number);
    return starts.length ? Math.min(...starts) : null;
  }, [visibleTimed]);
  const fallbackMin = cd.day?.prayers.fajr ?? 8 * 60;

  const scrolledIso = useRef<string | null>(null);
  useEffect(() => {
    const el = box.current;
    if (!el || !ready || scrolledIso.current === cd.iso) return;
    const place = () => {
      if (!el.clientHeight || scrolledIso.current === cd.iso) return;
      el.scrollTop = smartScrollTop(axis, { nowMin: cd.nowMin, firstMin: firstItemMin, fallbackMin }, el.clientHeight);
      scrolledIso.current = cd.iso;
    };
    place();
    if (scrolledIso.current === cd.iso) return;
    // A tabbed day grid acquires its viewport when the Schedule pane opens.
    const observer = new ResizeObserver(place);
    observer.observe(el);
    return () => observer.disconnect();
  }, [cd.iso, cd.nowMin, ready, axis, firstItemMin, fallbackMin]);

  // PO-5: prayer chips in the gutter, nudged off the hour labels (and each other); a label is hidden only when no spot is free.
  const chipPlan = useMemo(
    () => placePrayerChips(
      prayers.filter((p) => !axis.isCollapsedMinute(p.min)).map((p) => ({ key: p.name, at: axis.minuteToPx(p.min) })),
      axis.visibleHours.map((hr) => ({ key: hr, top: axis.minuteToPx(hr * 60) })),
    ),
    [prayers, axis],
  );

  // Ctrl/Cmd + wheel smooth zoom on the day grid (ignores deltaY === 0 and lets events pass at min/max bounds)
  useEffect(() => {
    const el = box.current;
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

  const minuteFromClientY = (clientY: number) => {
    const rect = colRef.current?.getBoundingClientRect();
    if (!rect) return 0;
    return axis.pxToMinute(clientY - rect.top);
  };

  function startDraw(e: React.PointerEvent<HTMLDivElement>) {
    if (drawRef.current || resizeRef.current) return;
    if (e.target !== e.currentTarget || e.button !== 0 || !onCreateSlot) return;
    const min = minuteFromClientY(e.clientY);
    if (axis.isCollapsedMinute(min)) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const at = snapMinutes(min);
    const next = { pointerId: e.pointerId, from: at, to: at };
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
    const next = { ...cur, to: snapMinutes(minuteFromClientY(e.clientY)) };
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
    if (!cur || e.pointerId !== cur.pointerId || !onCreateSlot) return;
    drawRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    const { start, end } = normalizeSlotRange(cur.from, cur.to, DEFAULT_SNAP_MIN, 60);
    setDraw(null);
    const rect = colRef.current?.getBoundingClientRect();
    const topPx = rect ? rect.top + axis.minuteToPx(start) : e.clientY;
    onCreateSlot({
      day: cd.iso,
      startMin: start,
      endMin: end,
      anchor: { x: e.clientX, y: topPx, width: 12, height: 32 },
    });
  }

  function startResize(e: React.PointerEvent<HTMLDivElement>, item: ItemData) {
    if (drawRef.current || resizeRef.current) return;
    if (e.button !== 0 || !onResizeItem) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    const next: ResizeState = {
      pointerId: e.pointerId,
      item,
      ref: itemRef(item),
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
    const raw = snapMinutes(minuteFromClientY(e.clientY));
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
    if (!cur || e.pointerId !== cur.pointerId || !onResizeItem) return;
    e.stopPropagation();
    resizeRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    setResize(null);
    if (cur.endMin !== (cur.item.end_min as number)) {
      onResizeItem(cur.item, cur.endMin);
    }
  }

  const canModify = (i: ItemData) => i.kind === "task" || !!i.event_id;
  const streamOf = (i: ItemData) => streams.find((s) => s.id === i.stream);
  const veil = cd.past ? axis.totalHeight : cd.nowMin !== null ? axis.minuteToPx(cd.nowMin) : 0;
  const roomy = zoomPx >= 68;
  const detail = zoomPx >= 96;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 bg-[var(--surface)] px-3">
        <AllDayStrip cd={cd} h={h} />
      </div>
      <div
        ref={box}
        data-testid="day-grid-scroller"
        data-zoom-px={zoomPx}
        className="min-h-0 flex-1 overflow-auto bg-[var(--background)]"
        role="group"
        aria-label="Day grid"
      >
        <div className="relative w-full" style={{ height: axis.totalHeight }}>
          {/* Active hour gridlines & time gutter labels */}
          {axis.visibleHours.map((hr) => {
            const top = axis.minuteToPx(hr * 60);
            const hasHalf = !axis.isCollapsedMinute(hr * 60 + 30);
            return (
              <div key={hr} aria-hidden="true" data-hour-row={hr} className="pointer-events-none absolute inset-x-0 z-[3]" style={{ top, height: zoomPx }}>
                <div className="absolute inset-x-0 top-0 border-t border-[var(--border)]" />
                {zoomPx >= 48 && hasHalf && (
                  <div
                    className="absolute left-14 right-0 border-t border-dashed border-[color-mix(in_srgb,var(--border)_55%,transparent)]"
                    style={{ top: zoomPx / 2 }}
                  />
                )}
                {!chipPlan.hidden.has(hr) && (
                  <span data-hour-label={hr} className="absolute left-0 -top-[7px] w-14 bg-[var(--background)] pr-2 text-right font-mono text-micro tabular-nums text-[var(--muted-foreground)]">
                    {pad2(hr)}:00
                  </span>
                )}
              </div>
            );
          })}

          {/* Prayer time chips in the left gutter */}
          {prayers
            .filter((p) => !axis.isCollapsedMinute(p.min))
            .map((p) => (
              <div
                key={p.name}
                aria-hidden="true"
                data-prayer-chip={p.name}
                className={`pointer-events-none absolute left-0.5 z-[9] h-[26px] w-[3.25rem] overflow-hidden border bg-[var(--surface)] text-center ${p.next ? "border-[var(--accent)]" : "border-[var(--control-border)]"}`}
                style={{ top: chipPlan.tops[p.name] }}
              >
                <b className={`block text-[10px] font-bold uppercase leading-3 tracking-[0.04em] ${p.next ? "text-[var(--accent)]" : "text-[var(--foreground)]"}`}>{p.label}</b>
                <span className="block font-mono text-[9.5px] leading-3 tabular-nums text-[var(--muted-foreground)]">{formatMinutes(p.min)}</span>
              </div>
            ))}

          {/* Interactive day column */}
          <div
            ref={colRef}
            data-day-column={cd.iso}
            className="absolute inset-y-0 left-14 right-0 cursor-cell border-l border-[var(--border)]"
            style={{ touchAction: "pan-y" }}
            onPointerDown={startDraw}
            onPointerMove={moveDraw}
            onPointerUp={endDraw}
            onPointerCancel={cancelDraw}
            onLostPointerCapture={cancelDraw}
            onDragOver={(e) => { if (dragRef.current) e.preventDefault(); }}
            onDrop={(e) => {
              e.preventDefault();
              const d = dragRef.current;
              dragRef.current = null;
              if (!d || !onMoveItem) return;
              const maxStart = Math.max(0, Math.floor((1440 - d.duration) / DEFAULT_SNAP_MIN) * DEFAULT_SNAP_MIN);
              const start = Math.min(maxStart, Math.max(0, snapMinutes(minuteFromClientY(e.clientY) - d.grabMin)));
              onMoveItem(d.item, start, Math.min(1440, start + d.duration));
            }}
          >
            {/* Routine block bands (non-sleep blocks from resolved day; sleep bands from previous-night-projected `bands`) */}
            {cd.day &&
              pieces(cd.day.blocks).map(({ index, block, from, to }) => {
                const isSleep = block.block === "sleep" || blocks.label(block.block).toLowerCase() === "sleep";
                if (bands && isSleep) return null;
                const top = axis.minuteToPx(from);
                const height = Math.max(0, axis.minuteToPx(to) - top);
                if (height <= 0) return null;
                return (
                  <div
                    key={`${index}-${from}`}
                    className="pointer-events-none absolute inset-x-0 z-[1] overflow-hidden border-t border-[var(--surface)] py-0.5 pl-3 pr-2 text-xs leading-tight"
                    style={{
                      top,
                      height,
                      background: tint(colours[index], 16),
                      boxShadow: `inset 3px 0 0 ${colours[index]}`,
                    }}
                    title={`${blocks.label(block.block)} ${formatMinutes(block.startMin)}–${formatMinutes(block.endMin)}: ${block.what}`}
                  >
                    {height >= 20 && (
                      <div className="max-w-[40%] truncate">
                        <b className="font-semibold text-[var(--foreground)]">{blocks.label(block.block)}</b>
                        {block.what && <span className="ml-1.5 text-[var(--foreground)]">{block.what}</span>}
                      </div>
                    )}
                  </div>
                );
              })}
            {bands
              ?.filter((b) => b.sleep)
              .map((b, i) => {
                const top = axis.minuteToPx(b.from);
                const height = Math.max(0, axis.minuteToPx(b.to) - top);
                if (height <= 0) return null;
                return (
                  <div
                    key={`sleep-${b.from}-${b.to}-${i}`}
                    aria-hidden="true"
                    data-band={b.block}
                    data-band-from={b.from}
                    data-band-to={b.to}
                    data-sleep=""
                    className="pointer-events-none absolute inset-x-0 z-[1] overflow-hidden border-t border-[var(--surface)] bg-[var(--muted)] py-0.5 pl-3 pr-2 text-xs leading-tight opacity-75"
                    style={{
                      top,
                      height,
                      backgroundImage: "repeating-linear-gradient(135deg, transparent 0 5px, var(--border) 5px 6px)",
                    }}
                    title={b.name ?? "Sleep"}
                  >
                    {height >= 20 && (
                      <span className="font-semibold text-[var(--muted-foreground)]">{b.name ?? "Sleep"}</span>
                    )}
                  </div>
                );
              })}

            {/* Prayer horizon hairlines */}
            {prayers
              .filter((p) => !axis.isCollapsedMinute(p.min))
              .map((p) => (
                <div key={p.name} aria-hidden="true" data-prayer={p.name} data-min={p.min}>
                  <span
                    className={`pointer-events-none absolute -left-1 z-[4] h-2 w-2 rotate-45 ${p.next ? "bg-[var(--accent)]" : "bg-[var(--foreground)]"}`}
                    style={{ top: axis.minuteToPx(p.min) - 4 }}
                  />
                  <div
                    className={`pointer-events-none absolute inset-x-0 z-[4] border-t border-dashed ${p.next ? "border-[var(--accent)]" : "border-[color-mix(in_srgb,var(--foreground)_32%,transparent)]"}`}
                    style={{ top: axis.minuteToPx(p.min) }}
                  />
                </div>
              ))}

            {/* Past veil */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 top-0 z-[2] bg-[color-mix(in_srgb,var(--surface)_35%,transparent)]"
              style={{ height: veil }}
            />

            {/* Drag-to-create selection ghost */}
            {draw && (() => {
              const { start, end } = normalizeSlotRange(draw.from, draw.to, DEFAULT_SNAP_MIN, 60);
              const top = axis.minuteToPx(start);
              const height = Math.max(22, axis.minuteToPx(end) - top);
              return (
                <div
                  data-testid="day-draw-preview"
                  className="pointer-events-none absolute inset-x-2 z-[6] border border-[var(--accent)] bg-[var(--accent-light)] px-2 py-0.5 font-mono text-micro text-[var(--accent)]"
                  style={{ top, height }}
                >
                  {formatMinutes(start)}–{formatMinutes(Math.min(1439, end))}
                </div>
              );
            })()}

            {/* Side-by-side timed event & task cards */}
            {placed.map(({ item: entry, col, cols }) => {
              const i = entry.item;
              const ref = entry.ref;
              const isResizing = resize?.ref === ref;
              const startMin = i.start_min as number;
              const endMin = isResizing ? resize.endMin : (i.end_min as number);
              const top = axis.minuteToPx(startMin) + 1;
              const minCardH = Math.min(22, Math.max(14, Math.round(zoomPx * 0.45)));
              const height = Math.max(minCardH, axis.minuteToPx(endMin) - top - 1);
              const wPct = 100 / cols;
              const state = itemState(i, cd);
              const subs = subtaskStat(i.checklist);
              const stream = i.kind === "task" ? streamOf(i) : undefined;
              const colour = h.colourOf(i);
              const editable = canModify(i);
              return (
                <div
                  key={ref}
                  role="button"
                  tabIndex={0}
                  {...itemAttrs(i, h)}
                  data-item={ref}
                  draggable={editable && !!onMoveItem}
                  onDragStart={(e) => {
                    if (!editable || !onMoveItem) return;
                    const rect = e.currentTarget.getBoundingClientRect();
                    const grabPx = e.clientY - rect.top;
                    const grabMin = axis.pxToMinute(axis.minuteToPx(startMin) + grabPx) - startMin;
                    dragRef.current = { item: i, duration: Math.max(DEFAULT_SNAP_MIN, endMin - startMin), grabMin };
                    e.dataTransfer.effectAllowed = "move";
                    e.dataTransfer.setData("text/plain", i.title);
                  }}
                  onDragEnd={() => { dragRef.current = null; }}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    const r = e.currentTarget.getBoundingClientRect();
                    if (onPickAnchor) onPickAnchor(i, { x: r.left, y: r.top, width: r.width, height: r.height });
                    else h.onPick(i);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      const r = e.currentTarget.getBoundingClientRect();
                      if (onPickAnchor) onPickAnchor(i, { x: r.left, y: r.top, width: r.width, height: r.height });
                      else h.onPick(i);
                    }
                  }}
                  aria-pressed={h.picked === ref}
                  aria-label={`Details: ${labelOf(i)}`}
                  className={`group absolute z-[5] flex flex-col overflow-hidden border border-l-[3px] border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-left text-xs leading-snug ${i.kind === "task" ? "border-dashed" : ""} ${TEXT_STATE_CLASS[state]} ${editable ? "cursor-grab" : "cursor-pointer"} ${h.picked === ref ? "z-[7] outline outline-2 outline-[var(--accent)]" : ""}`}
                  style={{
                    top,
                    height,
                    left: `calc(${col * wPct}% + 4px)`,
                    width: `max(12px, calc(${wPct}% - 8px))`,
                    borderLeftColor: colour,
                    background: `color-mix(in srgb, ${colour} ${i.kind === "task" ? 9 : 14}%, var(--surface))`,
                  }}
                >
                  <div className="flex min-w-0 items-center gap-1.5">
                    {i.status !== "open" && <StatusBox status={i.status} />}
                    <b className="min-w-0 flex-1 truncate font-semibold text-[var(--foreground)]" data-title="">
                      {i.title}
                    </b>
                    <span className="shrink-0 font-mono text-micro tabular-nums text-[var(--muted-foreground)]">
                      {formatMinutes(startMin)}–{formatMinutes(Math.min(1439, endMin))}
                    </span>
                  </div>
                  {(roomy || height >= 42) && (
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-micro text-[var(--muted-foreground)]">
                      {stream && <span>@{stream.label}</span>}
                      {subs.total > 0 && <span>{subs.done}/{subs.total} sub-tasks</span>}
                      {i.products.slice(0, 2).map((t) => <span key={t}>#{t}</span>)}
                    </div>
                  )}
                  {detail && i.description && height >= 64 && (
                    <p className="mt-0.5 line-clamp-2 text-micro text-[var(--muted-foreground)]">{i.description}</p>
                  )}
                  {editable && onResizeItem && (height >= 32 || isResizing) && (
                    <div
                      data-resize-handle=""
                      aria-hidden="true"
                      onPointerDown={(e) => startResize(e, i)}
                      onPointerMove={moveResize}
                      onPointerUp={endResize}
                      onPointerCancel={cancelResize}
                      onLostPointerCapture={cancelResize}
                      onClick={(e) => e.stopPropagation()}
                      className="absolute inset-x-0 bottom-0 h-1.5 cursor-ns-resize opacity-0 transition-opacity group-hover:opacity-100"
                    >
                      <span className="mx-auto mt-0.5 block h-[2px] w-8 bg-[var(--control-border)]" />
                    </div>
                  )}
                </div>
              );
            })}

            {/* Live current-time hairline + dot */}
            {cd.nowMin !== null && !axis.isCollapsedMinute(cd.nowMin) && (
              <div
                aria-hidden="true"
                data-testid="day-now-line"
                className="pointer-events-none absolute left-0 right-0 z-[8] border-t-2 border-[var(--accent)]"
                style={{ top: axis.minuteToPx(cd.nowMin) }}
              >
                {/* PO-5: the line stays in the day column (never through a gutter label or prayer chip); the dot sits on its edge. */}
                <span className="absolute -left-[5px] -top-[6px] h-2.5 w-2.5 rounded-full bg-[var(--accent)]" />
              </div>
            )}
          </div>

          {/* Clickable 26px collapsed sleep strips */}
          {axis.segments
            .filter((seg) => seg.kind === "collapsed")
            .map((seg) => {
              const span = { start: seg.start, end: seg.end };
              const inside = countItemsInSpan(timed, span);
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
                  className="group absolute inset-x-0 z-[9] flex items-center justify-between gap-2 border-y border-[var(--border)] bg-[var(--muted)] px-3 text-left font-mono text-micro text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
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
  );
}
