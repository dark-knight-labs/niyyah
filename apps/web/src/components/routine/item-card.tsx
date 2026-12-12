"use client";

import Link from "next/link";
import { Archive, Clock, Copy, ExternalLink, Star, Timer, X } from "lucide-react";
import { useState } from "react";
import { Checklist } from "@/components/planner/checklist";
import { Pick } from "@/components/planner/pick";
import { NotesField, TitleField, label } from "@/components/planner/work-card";
import { meetingName } from "@/components/routine/calendar-parts";
import type { Items } from "@/hooks/use-items";
import { useLiveTimer } from "@/hooks/use-live-timer";
import { formatDeadline, formatTrackedDuration, linkHost, liveTrackedSeconds, safeHttpUrl } from "@/lib/capture-meta";
import { isTimed, subtaskStat } from "@/lib/items";
import { formatDuration } from "@/lib/ring";
import { vaultApi } from "@/lib/vault-api";
import { formatMinutes } from "@/lib/routine";
import { StreamMeta } from "@/lib/streams";
import type { ChecklistLine, ItemData, ItemFields, ItemStatus } from "@/lib/vault-types";
import { fmtDay } from "@/lib/week";

interface Props {
  item: ItemData;
  streams: StreamMeta[];
  items: Pick<Items, "patch" | "annotate" | "move" | "refetch" | "problem">;
  /** User's schedule timezone so deadlines match Focus Desk. */
  tz?: string;
  defaultDay?: string;
  pinned: boolean;
  onPin: () => void;
  onClose: () => void;
  /** After any saved change (the planner reads tasks too). */
  onChanged?: () => void;
  /** An own item was moved to another day: the card follows it there. */
  onMoved?: (day: string) => void;
  /** Move an own item to another day with parent Undo support. */
  onMoveDay?: (item: ItemData, fromDay: string, toDay: string) => Promise<void> | void;
  /** Archive an own item (with parent Undo support; preserves Task.id & Mac DeviceCapture client_id). */
  onArchive?: (item: ItemData) => Promise<void> | void;
  /** Duplicate an own item. */
  onDuplicate?: (item: ItemData) => Promise<void> | void;
  /** One column (a narrow side panel or popover) instead of two side by side from md up. */
  stacked?: boolean;
}

const action = "mono inline-flex min-h-8 items-center gap-1.5 border border-[var(--control-border)] px-2.5 text-[var(--foreground)] hover:bg-[var(--muted)] disabled:opacity-45";
const seg = "mono min-h-7 px-2.5 text-[var(--muted-foreground)] hover:text-[var(--foreground)] aria-pressed:bg-[var(--foreground)] aria-pressed:text-[var(--background)]";
const STATUSES: { value: ItemStatus; label: string }[] = [{ value: "open", label: "Open" }, { value: "done", label: "Done" }, { value: "skipped", label: "Skipped" }];
const toMin = (hhmm: string) => (/^\d{2}:\d{2}$/.test(hhmm) ? Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3)) : null);
const hhmm = (min: number) => formatMinutes(Math.min(1439, Math.max(0, min)));
const cleanTag = (raw: string) => raw.trim().replace(/^#/, "").toLowerCase().replace(/[^\w-]/g, "");

/** A segmented row of choices, one pressed. */
function Segments<T extends string | number>({ value, options, label: name, onChange }: { value: T; options: { value: T; label: string; aria?: string }[]; label: string; onChange: (v: T) => void }) {
  return (
    <span role="group" aria-label={name} className="inline-flex w-fit border border-[var(--control-border)]">
      {options.map((o) => (
        <button key={String(o.value)} type="button" aria-pressed={o.value === value} aria-label={o.aria} onClick={() => o.value !== value && onChange(o.value)} className={seg}>{o.label}</button>
      ))}
    </span>
  );
}

/** Start and end of a timed own item; a change saves when the field is left and the range makes sense. */
function TimeRange({ start, end, onSave }: { start: number; end: number; onSave: (start: number, end: number) => void }) {
  const [from, setFrom] = useState(hhmm(start));
  const [to, setTo] = useState(hhmm(end));
  const commit = () => {
    const s = toMin(from);
    const e = toMin(to);
    if (s === null || e === null || e <= s) { setFrom(hhmm(start)); setTo(hhmm(end)); return; }
    if (s !== start || e !== end) onSave(s, e);
  };
  const field = "mono min-h-7 border border-[var(--control-border)] bg-[var(--background)] px-1.5 text-[var(--foreground)]";
  return (
    <span className="inline-flex items-center gap-1.5" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) commit(); }}>
      <input type="time" value={from} onChange={(e) => setFrom(e.target.value)} onKeyDown={(e) => e.key === "Enter" && commit()} aria-label="Start time" className={field} />
      <span className="text-[var(--muted-foreground)]">–</span>
      <input type="time" value={to} onChange={(e) => setTo(e.target.value)} onKeyDown={(e) => e.key === "Enter" && commit()} aria-label="End time" className={field} />
    </span>
  );
}

/** Editable validated http(s) link field for own tasks. Empty clears link; invalid shows inline alert and refuses save. */
function LinkField({ value, onSave }: { value: string | null | undefined; onSave: (link: string | null) => void }) {
  const initial = value ?? "";
  const [text, setText] = useState(initial);
  const [err, setErr] = useState<string | null>(null);
  const validSaved = safeHttpUrl(value);

  const commit = () => {
    const trimmed = text.trim();
    if (!trimmed) {
      setErr(null);
      if (initial) onSave(null);
      return;
    }
    const clean = safeHttpUrl(trimmed);
    if (!clean) {
      setErr("Link must start with http:// or https://.");
      return;
    }
    setErr(null);
    if (clean !== initial) onSave(clean);
  };

  return (
    <div className="grid gap-1">
      <div className="flex items-center gap-1.5">
        <input
          type="url"
          value={text}
          maxLength={2048}
          placeholder="https://…"
          aria-label="Link"
          onChange={(e) => { setText(e.target.value); if (err) setErr(null); }}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); commit(); } }}
          onBlur={commit}
          className="min-h-7 min-w-0 flex-1 border border-[var(--control-border)] bg-[var(--background)] px-2 font-mono text-xs text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:border-[var(--accent)] focus:outline-none"
        />
        {validSaved && (
          <a
            href={validSaved}
            target="_blank"
            rel="noopener noreferrer"
            data-testid="inspector-link"
            title={validSaved}
            className="mono inline-flex min-h-7 shrink-0 items-center gap-1 border border-[var(--control-border)] px-2 text-xs text-[var(--accent)] hover:bg-[var(--muted)]"
          >
            <ExternalLink size={11} aria-hidden="true" />
            <span className="max-w-[7rem] truncate normal-case">{linkHost(validSaved)}</span>
          </a>
        )}
      </div>
      {err && <p role="alert" className="text-xs text-[var(--destructive)]">{err}</p>}
    </div>
  );
}

/**
 * The details card of any item, own task or calendar event: status, weight, stream, tags, sub-tasks and notes for both.
 * An own item also has its title, day, time, link, capture metadata, Duplicate, Archive and Delete; a calendar item's title and time stay its calendar's.
 */
export function ItemCard({ item, streams, items, tz, defaultDay, pinned, onPin, onClose, onChanged, onMoved, onMoveDay, onArchive, onDuplicate, stacked = false }: Props) {
  const [newTag, setNewTag] = useState("");
  const [removing, setRemoving] = useState<"ask" | "busy" | null>(null);
  const [duplicating, setDuplicating] = useState(false);
  const [gone, setGone] = useState<string | null>(null);
  const own = item.kind === "task";
  const day = item.day ?? "";
  const timed = isTimed(item);
  const tags = item.products;
  const subs = subtaskStat(item.checklist);
  const { nowMs: timerNowMs, liveTick } = useLiveTimer(own && Boolean(item.timer_started_at), own && Boolean(item.deadline_at));
  const deadline = own ? formatDeadline(item.deadline_at, timerNowMs, tz) : null;
  const tracked = own ? liveTrackedSeconds(item.tracked_seconds, item.timer_started_at, timerNowMs) : { seconds: 0, running: false };
  const trackedText = tracked.running
    ? formatTrackedDuration(tracked.seconds, liveTick)
    : tracked.seconds > 0
      ? formatTrackedDuration(tracked.seconds, false)
      : "";
  const deadlineOverdue = Boolean(deadline?.overdue && item.status === "open");
  const after = (ok: boolean) => { if (ok) onChanged?.(); };
  const save = (fields: ItemFields) => (own ? items.patch(item, fields) : items.annotate(item, fields)).then(after);
  const lines = (list: { id?: string; text: string; done?: boolean }[]): ChecklistLine[] => list.map((l) => ({ id: l.id, text: l.text, done: !!l.done }));
  const options = [{ value: "", label: "No stream" }, ...streams.map((s) => ({ value: s.id, label: s.label }))];
  const when = timed ? `${formatMinutes(item.start_min as number)}–${formatMinutes(item.end_min as number)} · ${formatDuration((item.end_min as number) - (item.start_min as number))}` : "All day";
  const ref = `${item.kind}-${item.id ?? item.key}-${day}`;

  /** Delete a Google event (the one change a calendar item allows): asks once, then removes it from Google and reads the week again. */
  async function removeGoogle() {
    if (removing !== "ask") return setRemoving("ask");
    setRemoving("busy");
    setGone(null);
    try {
      await vaultApi.removeEvent(item.event_id as string);
      onClose();
      items.refetch();
      onChanged?.();
    } catch (err) {
      setGone(err instanceof Error ? err.message : "Could not delete the event.");
      setRemoving(null);
    }
  }

  async function duplicate() {
    if (!onDuplicate || duplicating) return;
    setDuplicating(true);
    try { await onDuplicate(item); } finally { setDuplicating(false); }
  }

  function addTag() {
    const w = cleanTag(newTag);
    setNewTag("");
    if (w && !tags.includes(w)) void save({ products: [...tags, w] });
  }

  return (
    <section aria-label="Item details" data-kind={item.kind} className={`grid gap-3 border border-[var(--border)] bg-[var(--surface)] p-3 ${stacked ? "grid-cols-[minmax(0,1fr)]" : "mb-2 md:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]"}`}>
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-2">
        <p className="mono flex items-center justify-between gap-2 text-[var(--muted-foreground)]">
          <span className="min-w-0 truncate">{own ? "Task" : `Event · ${item.calendar ?? "calendar"}`} · {day ? fmtDay(day, { weekday: "short", day: "numeric", month: "short" }) : "Unscheduled"} · {when}</span>
          <button type="button" onClick={onClose} aria-label="Close details" title="Close" className="grid h-6 w-6 shrink-0 place-items-center hover:bg-[var(--muted)] hover:text-[var(--foreground)]"><X size={14} aria-hidden="true" /></button>
        </p>
        {own
          ? <TitleField key={`${ref}-${item.title}`} value={item.title} busy={false} onSave={(text) => void items.patch(item, { text }).then(after)} />
          : <h3 className="heading-elegant text-lg leading-tight">{item.title}</h3>}
        {subs.total > 0 && subs.done === subs.total && item.status === "open" && (
          <p role="status" className="flex flex-wrap items-center gap-2 border border-[var(--accent)] bg-[var(--accent-light)] px-2.5 py-1.5 text-small">
            <span className="flex-1">All sub-tasks are done.</span>
            <button type="button" onClick={() => void save({ status: "done" })} className={`${action} min-h-7 border-[var(--accent)] text-[var(--accent)]`}>Mark item done</button>
          </p>
        )}
        <Checklist key={`${ref}-subs`} label="Sub-tasks" title="Sub-tasks" items={item.checklist} placeholder="Add a sub-task, Enter"
          onToggle={(line, done) => save({ checklist: lines(item.checklist.map((l) => (l.id === line.id ? { ...l, done } : l))) })}
          onChange={(list) => save({ checklist: lines(list) })} />
        <label><span className={label}>Notes</span>
          <NotesField key={`${ref}-notes-${item.description}`} value={item.description} busy={false} rows={3} placeholder="Agenda, decisions, links. #tags you type here become tags."
            onSave={(description) => void save({ description })} />
        </label>
      </div>
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-3 text-small">
        <div>
          <span className={label}>Status</span>
          <Segments value={item.status} options={STATUSES} label="Status" onChange={(status) => void save({ status })} />
        </div>
        <div>
          <span className={label}>When</span>
          {own ? (
            <div className="grid gap-1.5">
              <input type="date" value={day} aria-label="Day" onChange={(e) => {
                const to = e.target.value;
                if (to && to !== day) {
                  onMoved?.(to);
                  if (onMoveDay) void onMoveDay(item, day, to);
                  else void items.move(item, day, to).then(after);
                }
              }}
                className="mono min-h-7 w-fit border border-[var(--control-border)] bg-[var(--background)] px-1.5 text-[var(--foreground)]" />
              <div className="flex flex-wrap items-center gap-2">
                <Segments value={timed ? "timed" : "all"} label="When" options={[{ value: "all", label: "All day" }, { value: "timed", label: "Timed" }]}
                  onChange={(v) => void (v === "all" ? items.patch(item, { start_min: null, end_min: null }) : items.patch(item, { day: day || defaultDay, start_min: 9 * 60, end_min: 10 * 60 })).then(after)} />
                {timed && <TimeRange key={`${ref}-${item.start_min}-${item.end_min}`} start={item.start_min as number} end={item.end_min as number} onSave={(s, e) => void items.patch(item, { day, start_min: s, end_min: e }).then(after)} />}
              </div>
            </div>
          ) : (
            <p data-locked="">{timed ? `${formatMinutes(item.start_min as number)}–${formatMinutes(item.end_min as number)}` : "All day"} <span className="text-[var(--muted-foreground)]">· from the {item.calendar ?? "outside"} calendar</span></p>
          )}
        </div>
        {own && (
          <div>
            <span className={label}>Link</span>
            <LinkField key={`${ref}-link-${item.link ?? ""}`} value={item.link} onSave={(link) => void items.patch(item, { link }).then(after)} />
          </div>
        )}
        {own && (deadline || trackedText) && (
          <div className="flex flex-wrap items-center gap-2 font-mono text-xs text-[var(--muted-foreground)]" data-testid="inspector-capture-meta">
            {deadline && (
              <span
                data-testid="inspector-deadline"
                data-overdue={deadlineOverdue ? "true" : undefined}
                title={`Deadline: ${deadline.title}`}
                className={`inline-flex items-center gap-1 border px-2 py-0.5 tabular-nums ${
                  deadlineOverdue
                    ? "border-[var(--destructive)] font-semibold text-[var(--destructive)]"
                    : "border-[var(--control-border)] text-[var(--foreground)]"
                }`}
              >
                <Clock size={11} aria-hidden="true" />
                {deadline.label}
              </span>
            )}
            {trackedText && (
              <span
                data-testid="inspector-tracked"
                data-live-timer={tracked.running ? "true" : undefined}
                title={tracked.running ? "Live timer running" : "Tracked time"}
                className={
                  tracked.running
                    ? "inline-flex items-center gap-1.5 border border-[var(--accent)] bg-[var(--accent-light)] px-2 py-0.5 font-semibold tabular-nums text-[var(--accent)]"
                    : "inline-flex items-center gap-1 border border-[var(--control-border)] px-2 py-0.5 tabular-nums text-[var(--foreground)]"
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
          </div>
        )}
        <div>
          <span className={label}>Weight</span>
          <Segments value={item.weight} label="Weight 0 to 3" onChange={(weight) => void save({ weight })}
            options={[0, 1, 2, 3].map((n) => ({ value: n, label: n ? "•".repeat(n) : "–", aria: `Weight ${n}` }))} />
        </div>
        {streams.length > 0 && (
          <div>
            <span className={label}>Stream</span>
            <Pick value={item.stream ?? ""} options={options} label="Stream of this item" onChange={(v) => void save({ stream: v || null })} />
          </div>
        )}
        <div>
          <span className={label}>Tags</span>
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Tags">
            {tags.map((t) => (
              <span key={t} data-tag={t} className="mono inline-flex items-center border border-[var(--control-border)] text-[var(--muted-foreground)]">
                <span className="px-1.5 py-0.5">#{t}</span>
                <button type="button" aria-label={`Remove tag ${t}`} onClick={() => void save({ products: tags.filter((x) => x !== t) })} className="px-1.5 py-0.5 hover:text-[var(--destructive)]">×</button>
              </span>
            ))}
            <input value={newTag} placeholder="+ tag" aria-label="Add a tag" maxLength={30} onChange={(e) => setNewTag(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addTag(); } }}
              className="mono w-24 border-0 border-b border-[var(--control-border)] bg-transparent py-0.5 outline-none focus:border-[var(--accent)]" />
          </div>
        </div>
        {!own && item.location && item.location !== item.meeting_url && <p className="text-[var(--muted-foreground)]">{item.location}</p>}
        <div className="flex flex-wrap gap-1.5">
          <button type="button" aria-pressed={pinned} onClick={onPin} className={`${action} ${pinned ? "text-[var(--accent)]" : ""}`}><Star size={12} aria-hidden="true" className={pinned ? "fill-[var(--accent)]" : ""} />{pinned ? "Important" : "Mark important"}</button>
          {own && onDuplicate && (
            <button type="button" disabled={duplicating} onClick={() => void duplicate()} className={action}><Copy size={12} aria-hidden="true" />Duplicate</button>
          )}
          {own && onArchive && (
            <button type="button" onClick={() => { onClose(); void onArchive(item); }} className={action}><Archive size={12} aria-hidden="true" />Archive</button>
          )}
          {own && item.id !== null && item.lane && <Link href={`/map?board=life&node=task:${item.id}`} className={`${action} text-[var(--accent)]`}>Show on map</Link>}
          {item.meeting_url && <a href={item.meeting_url} target="_blank" rel="noopener noreferrer" className={`${action} text-[var(--accent)]`}>Join {meetingName(item.meeting_url)}</a>}
          {!own && item.event_id && removing !== "ask" && (
            <button type="button" disabled={removing === "busy"} onClick={() => void removeGoogle()}
              className={`${action} border-[var(--destructive)] text-[var(--destructive)]`}>Delete Google event</button>
          )}
        </div>
        {!own && item.event_id && removing === "ask" && (
          <div role="alert" data-testid="google-delete-confirm" className="grid gap-1.5 border border-[var(--destructive)] bg-[var(--background)] p-2 text-xs">
            <p className="font-medium text-[var(--destructive)]">Delete from Google Calendar? This cannot be undone.</p>
            <div className="flex flex-wrap gap-1.5">
              <button type="button" onClick={() => void removeGoogle()} className={`${action} border-[var(--destructive)] text-[var(--destructive)]`}>Confirm delete</button>
              <button type="button" onClick={() => setRemoving(null)} className={action}>Cancel</button>
            </div>
          </div>
        )}
        {!own && <p className="text-xs text-[var(--muted-foreground)]">The {item.calendar ?? "outside"} calendar stays read-only. Status, weight, stream, tags, sub-tasks and notes are kept in Niyyah against this event.</p>}
        {gone && <p role="alert" className="text-xs text-[var(--destructive)]">{gone}</p>}
        {items.problem && <p role="alert" className="text-xs text-[var(--destructive)]">{items.problem}</p>}
      </div>
    </section>
  );
}
