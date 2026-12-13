"use client";

import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { CalendarClock, Clock, ClockPlus, ExternalLink, MoreHorizontal, Timer } from "lucide-react";
import { useRef, useState } from "react";
import { Checkbox } from "@/components/routine/checkbox";
import { formatDeadline, formatTrackedDuration, linkHost, liveTrackedSeconds, safeHttpUrl } from "@/lib/capture-meta";
import { dueBadge, slotPhase, type Move } from "@/lib/desk";
import { isTimed } from "@/lib/items";
import { dayLabel, formatEstimate, hhmm, readEstimate } from "@/lib/quick-capture";
import { colorVar } from "@/lib/streams";
import type { ItemData } from "@/lib/vault-types";

const ICON_BTN = "grid h-6 w-6 place-items-center text-[var(--muted-foreground)] hover:bg-[var(--background)] hover:text-[var(--foreground)]";

export function Pips({ item, stream, today, nowMs, liveTick, tz }: { item: ItemData; stream?: { name: string; color: string }; today: string; nowMs: number; liveTick: boolean; tz: string }) {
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
    <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono text-[0.6875rem] leading-tight text-[var(--muted-foreground)]">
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

export function EditTitle({ item, onDone, onCancel, big = false }: { item: ItemData; onDone: (item: ItemData, text: string) => void; onCancel: () => void; big?: boolean }) {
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
      className={`min-w-0 flex-1 border-0 border-b border-[var(--control-border)] bg-transparent outline-none ${big ? "text-sm font-semibold leading-snug" : "py-0 text-small leading-snug"}`}
    />
  );
}

export function Row({
  item,
  domino,
  onToday,
  onInspect,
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
  domino: boolean;
  onToday: boolean;
  onInspect: () => void;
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
  const actions: [string, () => void][] = [["Inspect", onInspect], ["Rename", onEdit]];
  if (!done) actions.push([focused ? "Clear focus" : "Focus", onFocus], ["Move up", () => onReorder(-1)],
    ["Move down", () => onReorder(1)], ["Tomorrow", () => onMove("tomorrow")],
    ["This week", () => onMove("week")], ["Someday", () => onMove("someday")]);
  actions.push(["Archive", onArchive]);
  const slot = onToday ? slotPhase(item, nowMin) : null;
  return (
    <li
      id={`desk-row-${item.id}`}
      data-on-today={onToday}
      data-week-bucket={item.target_week && !item.scheduled_on ? item.id : undefined}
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
      className={`group relative flex items-start gap-2 border-b border-[var(--border)] px-3.5 py-1.5 last:border-b-0 ${selected || picked ? "bg-[var(--muted)] shadow-[inset_2px_0_0_var(--accent)]" : "hover:bg-[var(--muted)]"} ${picked ? "outline outline-1 -outline-offset-1 outline-[var(--accent)]" : ""} ${slot === "past" && !selected && !picked ? "opacity-60 transition-opacity hover:opacity-100 focus-within:opacity-100 motion-reduce:transition-none" : ""} ${slot === "now" ? "before:absolute before:inset-y-1 before:left-0 before:w-0.5 before:bg-[var(--accent)]" : ""}`}
    >
      <span className="pt-[0.1875rem]">
        <Checkbox checked={item.done} label={`Done: ${item.title}`} onChange={onToggle} />
      </span>
      <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-0.5">
        {editing
          ? <EditTitle item={item} onDone={onRename} onCancel={onCancelEdit} />
          : <p onDoubleClick={onEdit} className={`min-w-0 break-words text-small leading-snug ${done ? "text-[var(--muted-foreground)] line-through" : "text-[var(--foreground)]"}`}>{domino && <span className="mr-1 text-[var(--accent)]" aria-label="Small domino">★</span>}{item.title}{item.status === "skipped" ? " (skipped)" : ""}</p>}
        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5"><span className="border border-[var(--border)] bg-[var(--background)] px-1 py-px font-mono text-[0.6875rem] uppercase leading-tight tracking-[0.06em] text-[var(--muted-foreground)]">{onToday ? "Today" : item.scheduled_on ? dayLabel(item.scheduled_on, today) : item.lane === "now" ? "Now" : "This week"}</span><Pips item={item} today={today} nowMs={nowMs} liveTick={liveTick} tz={tz} /></div>
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        {!done && !onToday && <button type="button" className="mono min-h-6 px-1 text-[var(--accent)] hover:underline" aria-label={`Today: ${item.title}`} onClick={e => { e.stopPropagation(); onMove("today"); }}>→ Today</button>}
        {!done && !isTimed(item) && <button type="button" className={ICON_BTN} data-timebox={item.id} aria-label={`Timebox: ${item.title}`} title="Timebox (Shift+T)" onClick={e => { e.stopPropagation(); onTimebox(); }}><ClockPlus size={13} /></button>}
        <DropdownMenu.Root><DropdownMenu.Trigger asChild>
          <button type="button" className={ICON_BTN} aria-label={`Actions: ${item.title}`} onClick={e => e.stopPropagation()}><MoreHorizontal size={14} /></button>
        </DropdownMenu.Trigger><DropdownMenu.Portal><DropdownMenu.Content align="end" sideOffset={3} className="z-40 min-w-36 border border-[var(--control-border)] bg-[var(--surface)] p-1 text-small shadow-lg">
          {actions.map(([label, action]) => <DropdownMenu.Item key={label} onSelect={action}
            className="cursor-pointer px-2 py-1.5 outline-none data-[highlighted]:bg-[var(--muted)]">{label}</DropdownMenu.Item>)}
        </DropdownMenu.Content></DropdownMenu.Portal></DropdownMenu.Root>
      </div>
    </li>
  );
}
