"use client";

import { FormEvent, KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, ExternalLink, Pencil, Plus, Trash2 } from "lucide-react";
import { Notice } from "@/components/planner/page-title";
import { Pick } from "@/components/planner/pick";
import { Checkbox } from "@/components/routine/checkbox";
import { StreamMeta, colorVar } from "@/lib/streams";
import { vaultApi } from "@/lib/vault-api";
import { ItemPatch, WeeklyLogData, WeeklyLogEntry } from "@/lib/vault-types";
import {
  Draft, applyAdd, applyPatch, applyRemove, createBody, dayAllowed, doneText, draftOf, draftProblem, editBody, emptyDraft, groupByDay,
  isEmptyPatch, tickBody, trackedText,
} from "@/lib/weekly-log";
import { fmtDay } from "@/lib/week";

const field = "mono h-8 min-w-0 border border-[var(--rule)] bg-[var(--background)] px-2 text-[var(--foreground)] outline-none focus:border-[var(--accent)]";
const smallBtn = "mono inline-flex h-8 items-center gap-1.5 border border-[var(--rule)] px-2.5 text-[var(--muted-foreground)] hover:bg-[var(--muted)] hover:text-[var(--foreground)] disabled:cursor-not-allowed disabled:opacity-40";
const UNFILED = "";

/** Weekly log: per stream how many tasks were finished this week, and each day's tasks under the stream they belong to.
 *  A task sits on the day it was finished, or (still open) the day it is for. Captures from the menu-bar app land here.
 *  Every day of the shown week (empty ones, past and future, and the Unfiled group) can add, edit, move, finish and delete entries;
 *  a change shows at once and is rolled back, with the server's reason, when the server refuses it. */
export function WeeklyLog({ reloadKey, streams, today }: { reloadKey?: unknown; streams: StreamMeta[]; today: string }) {
  const [week, setWeek] = useState<string | undefined>(undefined);
  const [log, setLog] = useState<WeeklyLogData | null>(null);
  const [failed, setFailed] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState<string | null>(null); // the day whose add form is open
  const [editing, setEditing] = useState<number | null>(null);
  const [confirming, setConfirming] = useState<number | null>(null);
  const tempId = useRef(0);

  const load = useCallback(async (w?: string) => {
    try {
      setLog(await vaultApi.weeklyLog(w));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => { void load(week); }, [load, week, reloadKey]);

  const options = useMemo(() => {
    const live = streams.filter((s) => s.status !== "archived").map((s) => ({ value: s.id, label: s.label }));
    return [{ value: UNFILED, label: "Unfiled" }, ...live];
  }, [streams]);

  /** Show `change` now, send `call`, and put the log back (with the server's reason) when it fails; on success take the server's version. */
  async function mutate(change: (l: WeeklyLogData) => WeeklyLogData, call: () => Promise<unknown>): Promise<boolean> {
    const before = log;
    if (!before || busy) return false;
    setBusy(true);
    setProblem(null);
    setLog(change(before));
    try {
      await call();
      await load(week);
      return true;
    } catch (err) {
      setLog(before);
      setProblem(err instanceof Error && err.message ? err.message : "That change could not be saved.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function add(day: string, d: Draft) {
    const entry: WeeklyLogEntry = { id: --tempId.current, text: d.text.trim(), stream: d.stream || null, done: false, on: "captured", link: d.link.trim() || null,
      tracked_seconds: d.minutes ? Number(d.minutes) * 60 : 0, deadline_at: createBody(d).deadline_at ?? null };
    const ok = await mutate((l) => applyAdd(l, day, entry), () => vaultApi.addItem(createBody(d)));
    if (ok) setAdding(null);
    return ok;
  }

  async function save(entry: WeeklyLogEntry, from: Draft, to: Draft) {
    const patch = editBody(entry, from, to);
    if (isEmptyPatch(patch)) { setEditing(null); return true; }
    const ok = await mutate((l) => applyPatch(l, entry.id, patch), () => vaultApi.patchItem(entry.id, patch));
    if (ok) setEditing(null);
    return ok;
  }

  const tick = (entry: WeeklyLogEntry, day: string) => {
    const patch: ItemPatch = tickBody(entry, day, today);
    return mutate((l) => applyPatch(l, entry.id, patch), () => vaultApi.patchItem(entry.id, patch));
  };

  async function remove(entry: WeeklyLogEntry) {
    setConfirming(null);
    await mutate((l) => applyRemove(l, entry.id), () => vaultApi.removeItem(entry.id));
  }

  if (failed) return <div className="p-4"><Notice>The weekly log could not be loaded.</Notice></div>;
  if (!log) return <p className="mono p-4 text-[var(--muted-foreground)]">Loading…</p>;
  const days = groupByDay(log);

  return (
    <div data-testid="weekly-log">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-[var(--border)] px-4 py-2.5">
        <button type="button" aria-label="Previous week" disabled={log.prev_week === null} onClick={() => { if (log.prev_week) setWeek(log.prev_week); }} className="grid h-8 w-8 place-items-center border border-[var(--rule)] hover:bg-[var(--muted)] disabled:cursor-not-allowed disabled:opacity-40"><ChevronLeft size={14} /></button>
        <p className="mono tabular-nums" aria-live="polite">{log.week} · {fmtDay(log.start, { day: "numeric", month: "short" })} to {fmtDay(log.end, { day: "numeric", month: "short" })}</p>
        <button type="button" aria-label="Next week" disabled={log.next_week === null} onClick={() => { if (log.next_week) setWeek(log.next_week); }} className="grid h-8 w-8 place-items-center border border-[var(--rule)] hover:bg-[var(--muted)] disabled:cursor-not-allowed disabled:opacity-40"><ChevronRight size={14} /></button>
        {week !== undefined && <button type="button" onClick={() => setWeek(undefined)} className="mono text-[var(--accent)] hover:underline">This week</button>}
      </div>
      {log.streams.length === 0 ? (
        <p className="px-4 py-3 text-sm text-[var(--muted-foreground)]">Nothing logged this week.</p>
      ) : (
        <ul className="flex flex-wrap gap-x-6 gap-y-1 border-b border-[var(--border)] px-4 py-3" aria-label="Finished per stream">
          {log.streams.map((s) => (
            <li key={s.stream ?? "unfiled"} className="flex items-center gap-2 text-sm">
              <span className="h-2 w-2 shrink-0" style={{ background: colorVar(s.color) }} aria-hidden="true" />
              <span className="font-medium">{s.name}</span>
              <span className="mono tabular-nums text-[var(--muted-foreground)]">{doneText(s)}</span>
            </li>
          ))}
        </ul>
      )}
      {problem && <p role="alert" className="border-b border-[var(--destructive)] px-4 py-2 text-xs text-[var(--destructive)]">{problem}</p>}
      <ol className="divide-y divide-[var(--border)]">
        {days.map((d) => {
          const open = dayAllowed(d.day, today);
          return (
            <li key={d.day} data-day={d.day} className="grid min-w-0 gap-x-6 gap-y-1 px-4 py-2.5 sm:grid-cols-[7rem_minmax(0,1fr)]">
              <div className="flex items-start justify-between gap-2 sm:block">
                <p className="mono text-[var(--muted-foreground)]">{fmtDay(d.day, { weekday: "short", day: "numeric", month: "short" })}</p>
                <button type="button" disabled={busy || !open} aria-label={`Add an entry on ${fmtDay(d.day, { weekday: "long", day: "numeric", month: "long" })}`}
                  title={open ? "Add an entry" : "A task can be added from 7 days back to a year ahead"} onClick={() => { setEditing(null); setAdding(adding === d.day ? null : d.day); }}
                  className={`${smallBtn} mt-1 h-7 px-2`}><Plus size={12} aria-hidden="true" />Add</button>
              </div>
              <div className="grid min-w-0 gap-2">
                {adding === d.day && (
                  <EntryForm key={`add-${d.day}`} initial={emptyDraft(d.day)} days={log.days.map((x) => x.day)} options={options} busy={busy} submit="Add" label="New entry"
                    onCancel={() => setAdding(null)} onSubmit={(draft) => add(d.day, draft)} lockDay />
                )}
                {d.count === 0 && adding !== d.day && <p className="text-sm text-[var(--muted-foreground)]">·</p>}
                {d.groups.map((g) => (
                  <div key={g.stream.stream ?? "unfiled"} className="min-w-0">
                    <p className="mono flex items-center gap-2"><span className="h-2 w-2" style={{ background: colorVar(g.stream.color) }} aria-hidden="true" />{g.stream.name}</p>
                    <ul className="mt-0.5 min-w-0">
                      {g.entries.map((e) => editing === e.id ? (
                        <li key={e.id}>
                          <EntryForm initial={draftOf(e, d.day)} days={log.days.filter((x) => x.day === d.day || dayAllowed(x.day, today) || e.done).map((x) => x.day)}
                            options={withCurrent(options, e.stream, g.stream.name)} busy={busy} submit="Save" label={`Edit ${e.text}`}
                            onCancel={() => setEditing(null)} onSubmit={(draft) => save(e, draftOf(e, d.day), draft)} />
                        </li>
                      ) : (
                        <li key={e.id} className="group flex max-w-full items-start gap-1">
                          <Checkbox checked={e.done} disabled={busy} label={`${e.done ? "Reopen" : "Finish"} ${e.text}`} onChange={() => void tick(e, d.day)} />
                          <span className="sr-only">{e.done ? "Finished: " : "Open: "}</span>
                          <div className={`min-w-0 flex-1 overflow-x-auto whitespace-nowrap text-sm ${e.done ? "text-[var(--muted-foreground)] line-through" : ""}`}>
                            {e.text}
                            {e.tracked_seconds > 0 && <span className="mono ml-2 text-[var(--muted-foreground)]">{trackedText(e.tracked_seconds)}</span>}
                          </div>
                          {e.link && <a href={e.link} target="_blank" rel="noopener noreferrer" aria-label={`Open the link of ${e.text}`} className={`${smallBtn} w-8 justify-center px-0`}><ExternalLink size={13} aria-hidden="true" /></a>}
                          {confirming === e.id ? (
                            <>
                              <button type="button" disabled={busy} onClick={() => void remove(e)} className={`${smallBtn} border-[var(--destructive)] text-[var(--destructive)]`}>Delete “{e.text.length > 24 ? `${e.text.slice(0, 24)}…` : e.text}”</button>
                              <button type="button" onClick={() => setConfirming(null)} className={smallBtn}>Keep</button>
                            </>
                          ) : (
                            <>
                              <button type="button" disabled={busy} aria-label={`Edit ${e.text}`} onClick={() => { setAdding(null); setEditing(e.id); }} className={`${smallBtn} w-8 justify-center px-0`}><Pencil size={13} aria-hidden="true" /></button>
                              <button type="button" disabled={busy} aria-label={`Delete ${e.text}`} onClick={() => setConfirming(e.id)} className={`${smallBtn} w-8 justify-center px-0`}><Trash2 size={13} aria-hidden="true" /></button>
                            </>
                          )}
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** The stream list with the entry's own stream kept in it, even when it is archived (so a rename does not silently refile it). */
function withCurrent(options: { value: string; label: string }[], stream: string | null, name: string) {
  return stream && !options.some((o) => o.value === stream) ? [...options, { value: stream, label: `${name} (archived)` }] : options;
}

/** One form for a new entry and for editing one: text, stream, optional link, deadline and minutes, and the day it sits on. Enter saves, Escape cancels. */
function EntryForm({ initial, days, options, busy, submit, label, onCancel, onSubmit, lockDay = false }: {
  initial: Draft; days: string[]; options: { value: string; label: string }[]; busy: boolean; submit: string; label: string;
  onCancel: () => void; onSubmit: (draft: Draft) => Promise<boolean>; lockDay?: boolean;
}) {
  const [draft, setDraft] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => { first.current?.focus(); }, []);
  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));

  async function go(event: FormEvent) {
    event.preventDefault();
    const bad = draftProblem(draft);
    setError(bad);
    if (!bad) await onSubmit(draft);
  }
  const escape = (event: KeyboardEvent) => { if (event.key === "Escape") { event.stopPropagation(); onCancel(); } };

  return (
    <form onSubmit={(e) => void go(e)} onKeyDown={escape} aria-label={label} className="grid min-w-0 gap-2 border border-[var(--rule)] bg-[var(--background)] p-2">
      <div className="grid min-w-0 gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
        <input ref={first} aria-label="Text" value={draft.text} maxLength={300} onChange={(e) => set({ text: e.target.value })} placeholder="What is it" className={`${field} w-full`} />
        <Pick value={draft.stream} options={options} onChange={(v) => set({ stream: v })} label="Stream" />
      </div>
      <div className="grid min-w-0 gap-2 sm:grid-cols-4">
        <input aria-label="Link" type="url" inputMode="url" value={draft.link} onChange={(e) => set({ link: e.target.value })} placeholder="https://…" className={field} />
        <input aria-label="Deadline" type="datetime-local" value={draft.deadline} onChange={(e) => set({ deadline: e.target.value })} className={field} />
        <input aria-label="Minutes spent" inputMode="numeric" value={draft.minutes} onChange={(e) => set({ minutes: e.target.value })} placeholder="minutes" className={field} />
        {lockDay ? <span className="mono flex h-8 items-center text-[var(--muted-foreground)]">{fmtDay(draft.day, { weekday: "short", day: "numeric", month: "short" })}</span>
          : <Pick value={draft.day} options={days.map((d) => ({ value: d, label: fmtDay(d, { weekday: "short", day: "numeric", month: "short" }) }))} onChange={(v) => set({ day: v })} label="Day" />}
      </div>
      {error && <p role="alert" className="text-xs text-[var(--destructive)]">{error}</p>}
      <div className="flex gap-2">
        <button type="submit" disabled={busy} className={`${smallBtn} border-[var(--accent)] text-[var(--accent)]`}>{submit}</button>
        <button type="button" onClick={onCancel} className={smallBtn}>Cancel</button>
      </div>
    </form>
  );
}
