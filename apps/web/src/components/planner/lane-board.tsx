"use client";

import { useState } from "react";
import { Plus } from "lucide-react";
import { Checkbox } from "@/components/routine/checkbox";
import { useLiveTimer } from "@/hooks/use-live-timer";
import { formatDeadline, formatTrackedDuration, linkHost, liveTrackedSeconds, safeHttpUrl } from "@/lib/capture-meta";
import { COLUMNS, productOf, type Column } from "@/lib/onething";
import { isOpenBlocker, waitingOn } from "@/lib/plan-model";
import { CAPS, GoalRef, capped, isLate, labelOf, monthText, quarterText, sinceWeek, weekText } from "@/lib/plan-v2";
import { StreamMeta } from "@/lib/streams";
import { NotebookEntryData, PipelineItemData, ProductData } from "@/lib/vault-types";

/** What the Plan's side inspector shows: an item, a notebook entry, or a quarter goal (PO-OWNER-1). */
export type Sel = { kind: "item"; stream: string; line: number } | { kind: "note"; stream: string; key: string } | { kind: "goal"; stream: string; quarter: string; id: string } | null;
export const noteKey = (e: NotebookEntryData) => e.id ?? `${e.line}:${e.hash}`;

const HEAD: Record<Column, { label: string; hint: (week: string) => string }> = {
  now: { label: "Now", hint: (w) => `this week · ${weekText(w)}` },
  next: { label: "Next", hint: () => "prioritized" },
  someday: { label: "Someday", hint: () => "ideas, notes, blockers" },
};
const act = "mono inline-flex min-h-6 items-center rounded-full px-1.5 text-[var(--muted-foreground)] hover:bg-[var(--muted)] hover:text-[var(--foreground)] disabled:opacity-40";
const chip = "mono inline-flex max-w-[12rem] items-center truncate rounded px-1.5 py-px";

/** The board's handlers, shared by every column of a stream (or of one product inside it). */
export interface LaneHandlers {
  busy: boolean;
  week: string;
  today: string;
  /** The current quarter: a goal of another quarter names its quarter. */
  quarter: string;
  tz?: string;
  sel: Sel;
  onSelect: (sel: Sel) => void;
  done: (item: PipelineItemData) => void;
  move: (item: PipelineItemData, column: Column) => void;
  today_: (item: PipelineItemData) => void;
  domino: ((item: PipelineItemData) => void) | null;
  label: (item: PipelineItemData, month: string) => void;
  reorder: (item: PipelineItemData, neighbour: PipelineItemData, direction: "up" | "down") => void;
  add: (column: Column, text: string) => Promise<boolean>;
  blockerToTask?: (entry: NotebookEntryData, lane?: "now" | "next" | "backlog") => void;
  taskToBlocker?: (item: PipelineItemData) => void;
}

/** Link, deadline and tracked time (live while the Mac timer runs) of a captured task, in one quiet mono line. */
export function CaptureLine({ item, tz }: { item: PipelineItemData; tz?: string }) {
  const { nowMs, liveTick } = useLiveTimer(!!item.timer_started_at, !!item.deadline_at);
  const href = safeHttpUrl(item.link);
  const due = formatDeadline(item.deadline_at, nowMs, tz);
  const tracked = liveTrackedSeconds(item.tracked_seconds, item.timer_started_at, nowMs);
  const time = tracked.running ? formatTrackedDuration(tracked.seconds, liveTick) : formatTrackedDuration(tracked.seconds);
  if (!href && !due && !time) return null;
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5" data-capture-meta>
      {href && <a href={href} target="_blank" rel="noopener noreferrer" className="mono truncate text-[var(--accent)] hover:underline" onClick={(e) => e.stopPropagation()}>↗ {linkHost(href)}</a>}
      {due && <span className={`mono ${due.overdue ? "text-[var(--destructive)]" : "text-[var(--muted-foreground)]"}`} title={due.title}>{due.label}</span>}
      {time && (
        <span className={`mono inline-flex items-center gap-1 tabular-nums ${tracked.running ? "text-[var(--accent)]" : "text-[var(--muted-foreground)]"}`} data-live={tracked.running || undefined}>
          {tracked.running && <span className="pulse-dot h-1.5 w-1.5 rounded-full bg-[var(--accent)]" aria-hidden="true" />}
          {time}{tracked.running ? " live" : ""}
        </span>
      )}
    </span>
  );
}

interface Props {
  stream: StreamMeta;
  columns: Record<Column, PipelineItemData[]>;
  /** Each column's items before the filters, so Next ranks and ↑↓ keep the true lane order. */
  lanes: Record<Column, PipelineItemData[]>;
  blockers: NotebookEntryData[];
  notes: NotebookEntryData[];
  /** Every notebook entry of the stream, to tell which items wait on a blocker. */
  entries: NotebookEntryData[];
  goals: GoalRef[];
  products: ProductData[];
  /** Arrows only make sense when the shown order is the whole lane. */
  plain: boolean;
  /** Distinct per board in a stream (product sections), for the add inputs and caps. */
  scope: string;
  compact?: boolean;
  /** A column to show in full from the start (a task just landed there, last). */
  openCol?: Column | null;
  h: LaneHandlers;
}

/** One stream's (or one product's) Now · Next · Someday: the small domino first in Now, ranked Next, blockers on top of Someday. */
export function LaneBoard({ stream, columns, lanes, blockers, notes, entries, goals, products, plain, scope, compact = false, openCol = null, h }: Props) {
  const [adding, setAdding] = useState<Column | null>(null);
  const [draft, setDraft] = useState("");
  const [opened, setOpened] = useState<Record<string, boolean>>(openCol ? { [`${scope}:${openCol}`]: true } : {});
  const thisMonth = h.today.slice(0, 7);
  const productName = (slug: string | null) => products.find((p) => p.slug === slug)?.name;

  function card(item: PipelineItemData, col: Column, rank: number | null, nav?: { up?: PipelineItemData; down?: PipelineItemData }) {
    const lab = labelOf(item);
    const late = isLate(item, h.today);
    const since = sinceWeek(item, h.week);
    const blocked = waitingOn(item, entries).some((w) => w.found);
    const picked = h.sel?.kind === "item" && h.sel.stream === stream.id && h.sel.line === item.line;
    const isDomino = item.focus === h.week;
    const goal = goals.find((g) => g.id === item.goal_ref);
    const prod = productName(productOf(item, products));
    const others = COLUMNS.filter((c) => c !== col);
    return (
      <div key={item.line} data-task={item.line} data-stream={stream.id} data-check-row data-domino={isDomino || undefined} data-picked={picked || undefined}
        className={`group/card relative grid gap-0.5 rounded-lg px-2 py-1.5 transition-colors ${isDomino ? "bg-[var(--accent-light)] shadow-[inset_3px_0_0_var(--accent)]" : "hover:bg-[var(--muted)]"} ${picked ? "outline outline-2 outline-offset-[-2px] outline-[var(--accent)]" : ""}`}>
        <div className="flex min-h-7 items-center gap-1.5">
          {rank !== null && <span className="mono w-4 shrink-0 text-right tabular-nums text-[var(--muted-foreground)]">{rank + 1}</span>}
          <Checkbox checked={false} disabled={h.busy} label={`Done: ${item.text}`} onChange={() => h.done(item)} />
          <button type="button" onClick={() => h.onSelect({ kind: "item", stream: stream.id, line: item.line })}
            className={`min-w-0 flex-1 text-left text-small leading-snug hover:text-[var(--accent)] ${blocked ? "text-[var(--destructive)]" : ""} ${isDomino ? "font-semibold" : ""}`}>
            {isDomino && <span className="mr-1 text-[var(--accent)]" aria-label="Small domino">★</span>}{item.text}
          </button>
          {col === "next" && plain && (nav?.up || nav?.down) && (
            <span className="shrink-0 whitespace-nowrap">
              {nav.up && <button type="button" disabled={h.busy} aria-label={`Move up: ${item.text}`} onClick={() => h.reorder(item, nav.up!, "up")} className={act}>↑</button>}
              {nav.down && <button type="button" disabled={h.busy} aria-label={`Move down: ${item.text}`} onClick={() => h.reorder(item, nav.down!, "down")} className={act}>↓</button>}
            </span>
          )}
        </div>
        {(prod || item.goal_ref || lab || since || item.link || item.deadline_at || item.tracked_seconds || item.timer_started_at) && (
          <div className={`flex min-w-0 flex-wrap items-center gap-1.5 ${rank !== null ? "pl-12" : "pl-7"} text-[11px]`}>
            {prod && <span className={`${chip} bg-[var(--muted)] text-[var(--foreground)]`} data-product-chip>{prod}</span>}
            {goal && <span className={`${chip} ${goal.ended ? "text-[var(--warn)]" : "text-[var(--muted-foreground)]"}`} title={goal.text}>↳ {goal.text}{goal.ended ? ` · ${quarterText(goal.quarter)} ended` : goal.quarter !== h.quarter ? ` · ${quarterText(goal.quarter)}` : ""}</span>}
            {item.goal_ref && !goal && <span className={`${chip} text-[var(--warn)]`}>↳ (removed goal)</span>}
            {lab && <span data-label={lab.value} className={`${chip} border ${late ? "border-[var(--destructive)] bg-[var(--warn-light)] text-[var(--destructive)]" : "border-[var(--rule)] text-[var(--muted-foreground)]"}`}>{lab.text}</span>}
            {late && <button type="button" disabled={h.busy} className="mono text-[var(--accent)] hover:underline" aria-label={`Move to ${monthText(thisMonth)}: ${item.text}`} onClick={() => h.label(item, thisMonth)}>→ {monthText(thisMonth)}</button>}
            {col === "now" && since && <span className="mono text-[var(--muted-foreground)]">since {since}</span>}
            <CaptureLine item={item} tz={h.tz} />
          </div>
        )}
        <div className={`flex flex-wrap items-center gap-0.5 ${rank !== null ? "pl-12" : "pl-7"} ${picked ? "flex" : "max-md:flex md:hidden"}`} data-card-actions>
          {h.domino && col === "now" && !isDomino && <button type="button" disabled={h.busy} className={act} aria-label={`Make the small domino: ${item.text}`} onClick={() => h.domino!(item)}>★ Domino</button>}
          <button type="button" disabled={h.busy} className={act} aria-label={`To today: ${item.text}`} onClick={() => h.today_(item)}>→ Today</button>
          {others.map((c) => <button key={c} type="button" disabled={h.busy} className={act} aria-label={`To ${HEAD[c].label}: ${item.text}`} onClick={() => h.move(item, c)}>→ {HEAD[c].label}</button>)}
          {h.taskToBlocker && <button type="button" disabled={h.busy} className={act} aria-label={`Convert to blocker: ${item.text}`} onClick={() => h.taskToBlocker!(item)}>⚠ Blocker</button>}
        </div>
      </div>
    );
  }

  function noteLine(e: NotebookEntryData) {
    const key = noteKey(e);
    const picked = h.sel?.kind === "note" && h.sel.stream === stream.id && h.sel.key === key;
    const open = isOpenBlocker(e);
    const isBlocker = e.kind === "blocker";
    return (
      <div key={`n-${key}`} data-note={key} className={`group/note flex min-h-8 items-center gap-1.5 rounded-lg px-2 ${open ? "bg-[var(--warn-light)]" : "hover:bg-[var(--muted)]"} ${picked ? "outline outline-2 outline-offset-[-2px] outline-[var(--accent)]" : ""}`}>
        <span className={`mono shrink-0 rounded px-1 ${open ? "text-[var(--destructive)]" : "bg-[var(--muted)] text-[var(--muted-foreground)]"}`}>{open ? "⚠ blocker" : e.kind}</span>
        <button type="button" onClick={() => h.onSelect({ kind: "note", stream: stream.id, key })} className="min-w-0 flex-1 py-0.5 text-left text-small leading-snug hover:text-[var(--accent)]">{e.title}</button>
        {isBlocker && h.blockerToTask && (
          <button type="button" disabled={h.busy} className={`${act} shrink-0 ${picked ? "opacity-100" : "opacity-60 group-hover/note:opacity-100 focus-visible:opacity-100 max-md:opacity-100"}`}
            aria-label={`Convert blocker to task: ${e.title}`} title="Convert to Next task"
            onClick={() => h.blockerToTask!(e, "next")}>→ Task</button>
        )}
      </div>
    );
  }

  function body(col: Column) {
    const key = `${scope}:${col}`;
    const list = columns[col];
    const ranked = new Map(lanes[col].map((i, n) => [i.line, n]));
    const combined: (PipelineItemData | NotebookEntryData)[] = [...list, ...(col === "someday" ? notes : [])];
    const cap = compact ? Math.min(CAPS[col], 4) : CAPS[col];
    const { shown, more } = capped(combined, cap, !!opened[key]);
    return (
      <>
        {col === "someday" && blockers.map(noteLine)}
        {shown.map((x, at) => {
          if ("kind" in x) return noteLine(x);
          const prev = shown[at - 1], next = shown[at + 1];
          const up = prev && !("kind" in prev) ? prev : undefined, down = next && !("kind" in next) ? next : undefined;
          return card(x, col, col === "next" ? ranked.get(x.line) ?? at : null, { up, down });
        })}
        {shown.length === 0 && (col !== "someday" || blockers.length === 0) && <p className="px-2 py-1 text-xs text-[var(--muted-foreground)] opacity-70">·</p>}
        {more > 0 && <button type="button" className="mono px-2 text-[var(--accent)] hover:underline" onClick={() => setOpened({ ...opened, [key]: true })}>+{more} more</button>}
        {more === 0 && opened[key] && combined.length > cap && <button type="button" className="mono px-2 text-[var(--accent)] hover:underline" onClick={() => setOpened({ ...opened, [key]: false })}>less</button>}
      </>
    );
  }

  return (
    <div className={`grid gap-3 ${compact ? "lg:grid-cols-3" : "md:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)_minmax(0,1fr)]"}`} data-board={scope}>
      {COLUMNS.map((col) => {
        const n = columns[col].length + (col === "someday" ? blockers.length + notes.length : 0);
        return (
          <section key={col} data-col={col} aria-label={`${stream.label} ${HEAD[col].label}`}
            className={`min-w-0 rounded-xl border p-2 ${col === "now" ? "border-[var(--accent-light)] bg-[var(--accent-light)]/40" : "border-[var(--border)]"}`}>
            <header className="mb-1 flex items-center justify-between gap-2 px-1">
              <span className="mono text-[var(--muted-foreground)]">
                <b className={`font-semibold ${col === "now" ? "text-[var(--accent)]" : "text-[var(--foreground)]"}`}>{HEAD[col].label}</b>{" "}
                <span className="tabular-nums">{n}</span>
                {!compact && <span className="ml-1.5 font-normal max-lg:hidden">· {HEAD[col].hint(h.week)}</span>}
              </span>
              <button type="button" disabled={h.busy} aria-label={`Add to ${HEAD[col].label} in ${stream.label}`} title={`Add to ${HEAD[col].label}`}
                onClick={() => { setAdding(col); setDraft(""); }} className={`${act} border border-[var(--rule)]`}><Plus size={11} aria-hidden="true" /></button>
            </header>
            <div className="grid gap-0.5">{body(col)}</div>
            {adding === col ? (
              <form className="mt-1 flex gap-1 px-1" onSubmit={(e) => {
                e.preventDefault();
                const text = draft.trim();
                // The new task lands last: open the column so it is not behind "+N more".
                if (text) void h.add(col, text).then((ok) => { if (ok) { setDraft(""); setOpened((o) => ({ ...o, [`${scope}:${col}`]: true })); } });
              }}>
                <input autoFocus value={draft} maxLength={300} aria-label={`New ${HEAD[col].label} task in ${stream.label}`} placeholder={`Add to ${HEAD[col].label}…`} data-add-input={col}
                  onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") setAdding(null); }}
                  className="min-w-0 flex-1 rounded-md border border-[var(--accent)] bg-[var(--background)] px-2 py-1 text-small outline-none" />
                <button type="submit" disabled={h.busy || !draft.trim()} className={`${act} border border-[var(--rule)] px-2`}>Add</button>
              </form>
            ) : (
              <button type="button" disabled={h.busy} onClick={() => { setAdding(col); setDraft(""); }}
                className="mono mt-1 w-full rounded-md px-2 py-1 text-left text-[var(--muted-foreground)] hover:bg-[var(--muted)] hover:text-[var(--foreground)]">+ Add to {HEAD[col].label}</button>
            )}
          </section>
        );
      })}
    </div>
  );
}
