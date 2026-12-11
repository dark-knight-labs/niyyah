"use client";

import { FormEvent, KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, ExternalLink, Pencil, Plus, Trash2 } from "lucide-react";
import { Notice } from "@/components/planner/page-title";
import { Pick } from "@/components/planner/pick";
import { PickMany } from "@/components/planner/pick-many";
import { Checkbox } from "@/components/routine/checkbox";
import { StreamMeta, colorVar } from "@/lib/streams";
import { vaultApi } from "@/lib/vault-api";
import { ItemPatch, WeeklyLogData, WeeklyLogEntry } from "@/lib/vault-types";
import {
  Draft, ProductOption, applyAdd, applyPatch, applyRemove, applyTags, bulkProblem, createBody, dayAllowed, doneText, draftOf, draftProblem, editBody,
  emptyDraft, groupByDay, isEmptyPatch, pickStream, productsOf, remainingText, runBulk, splitLines, tagHints, tickBody, trackedText, MAX_BULK_LINES,
} from "@/lib/weekly-log";
import { fmtDay } from "@/lib/week";

const field = "mono h-8 min-w-0 border border-[var(--rule)] bg-[var(--background)] px-2 text-[var(--foreground)] outline-none focus:border-[var(--accent)]";
/** PO-8: a quiet 24px icon button (row actions, the day's +): no box until hover or focus. */
const QUIET_ICON = "inline-grid h-6 w-6 place-items-center border border-transparent text-[var(--muted-foreground)] hover:border-[var(--rule)] hover:bg-[var(--muted)] hover:text-[var(--foreground)] focus-visible:border-[var(--rule)] disabled:cursor-not-allowed disabled:opacity-40";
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
  const [productList, setProductList] = useState<ProductOption[]>([]);
  const [bulk, setBulk] = useState(false); // the add form of `adding` is the several-lines one
  const [bulkSeed, setBulkSeed] = useState("");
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
  useEffect(() => { vaultApi.products().then((r) => setProductList(r.products)).catch(() => setProductList([])); }, [reloadKey]);
  const live = useMemo(() => new Set(streams.filter((s) => s.status !== "archived").map((s) => s.id)), [streams]);
  const names = useMemo(() => Object.fromEntries(streams.map((s) => [s.id, s.label])), [streams]);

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

  async function add(day: string, raw: Draft) {
    const d = applyTags(raw, productList, live);
    const entry: WeeklyLogEntry = { id: --tempId.current, text: d.text.trim(), stream: d.stream || null, products: d.products, done: false, on: "captured", link: d.link.trim() || null,
      tracked_seconds: d.minutes ? Number(d.minutes) * 60 : 0, deadline_at: createBody(d).deadline_at ?? null };
    const ok = await mutate((l) => applyAdd(l, day, entry), () => vaultApi.addItem(createBody(d)));
    if (ok) setAdding(null);
    return ok;
  }

  async function save(entry: WeeklyLogEntry, from: Draft, raw: Draft) {
    const patch = editBody(entry, from, applyTags(raw, productList, live));
    if (isEmptyPatch(patch)) { setEditing(null); return true; }
    const ok = await mutate((l) => applyPatch(l, entry.id, patch), () => vaultApi.patchItem(entry.id, { ...patch, in_log: true }));
    if (ok) setEditing(null);
    return ok;
  }

  /** Several lines at once: one create per line, each shown at once and taken back when the server refuses it. Returns the text left in the box. */
  async function addMany(day: string, lines: string[]): Promise<string> {
    const before = log;
    if (!before || busy) return lines.join("\n");
    setBusy(true);
    setProblem(null);
    const ids = lines.map(() => --tempId.current);
    let shown = before;
    lines.forEach((line, i) => { shown = applyAdd(shown, day, { id: ids[i], text: line, stream: null, products: [], done: false, on: "captured", link: null, tracked_seconds: 0 }); });
    setLog(shown);
    let n = 0;
    const result = await runBulk(lines, (line) => vaultApi.addItem({ day, text: line, in_log: true }), (_line, error) => {
      const id = ids[n++];
      if (error) setLog((l) => (l ? applyRemove(l, id) : l));
    });
    await load(week);
    if (result.failed.length) setProblem(`${result.added.length} added, ${result.failed.length} not: ${result.failed.map((f) => `“${f.line.length > 40 ? `${f.line.slice(0, 40)}…` : f.line}” (${f.error})`).join("; ")}`);
    setBusy(false);
    return remainingText(result);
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
            <li key={d.day} data-day={d.day} data-empty={d.count === 0 && adding !== d.day ? "" : undefined}
              className={`grid min-w-0 gap-x-6 gap-y-1 px-4 sm:grid-cols-[7rem_minmax(0,1fr)] ${d.count === 0 && adding !== d.day ? "py-1.5" : "py-2.5"}`}>
              {/* PO-8: the day, then one quiet + (an empty day is just this line). */}
              <div className="flex h-6 items-center justify-between gap-2 sm:justify-start">
                <p className="mono text-[var(--muted-foreground)]">{fmtDay(d.day, { weekday: "short", day: "numeric", month: "short" })}</p>
                <button type="button" disabled={busy || !open} aria-label={`Add an entry on ${fmtDay(d.day, { weekday: "long", day: "numeric", month: "long" })}`} data-day-add=""
                  title={open ? "Add an entry" : "A task can be added from 7 days back to a year ahead"} onClick={() => { setEditing(null); setBulk(false); setBulkSeed(""); setAdding(adding === d.day ? null : d.day); }}
                  className={QUIET_ICON}><Plus size={13} aria-hidden="true" /></button>
              </div>
              {(d.count > 0 || adding === d.day) && <div className="grid min-w-0 gap-2">
                {adding === d.day && (bulk ? (
                  <BulkForm key={`bulk-${d.day}`} seed={bulkSeed} busy={busy} onCancel={() => { setAdding(null); setBulk(false); }} onSingle={() => setBulk(false)}
                    onSubmit={async (lines) => { const left = await addMany(d.day, lines); if (!left) { setAdding(null); setBulk(false); } return left; }} />
                ) : (
                  <EntryForm key={`add-${d.day}`} initial={emptyDraft(d.day)} days={log.days.map((x) => x.day)} options={options} busy={busy} submit="Add" label="New entry"
                    products={productList} live={live} names={names} onCancel={() => setAdding(null)} onSubmit={(draft) => add(d.day, draft)} lockDay
                    onSeveral={(seed) => { setBulkSeed(seed); setBulk(true); }} />
                ))}
                {d.groups.map((g) => (
                  <div key={g.stream.stream ?? "unfiled"} className="min-w-0">
                    <p className="mono flex items-center gap-2"><span className="h-2 w-2" style={{ background: colorVar(g.stream.color) }} aria-hidden="true" />{g.stream.name}</p>
                    <ul className="mt-0.5 min-w-0">
                      {g.entries.map((e) => editing === e.id ? (
                        <li key={e.id}>
                          <EntryForm initial={draftOf(e, d.day)} days={log.days.filter((x) => x.day === d.day || dayAllowed(x.day, today) || e.done).map((x) => x.day)}
                            options={withCurrent(options, e.stream, g.stream.name)} products={productList} live={live} names={names} busy={busy} submit="Save" label={`Edit ${e.text}`}
                            onCancel={() => setEditing(null)} onSubmit={(draft) => save(e, draftOf(e, d.day), draft)} />
                        </li>
                      ) : (
                        <li key={e.id} data-log-entry={e.id} className="group flex min-w-0 max-w-full flex-wrap items-start gap-x-2 py-0.5">
                          {/* PO-8 rhythm: one 24px line; the checkbox centres on the first text line, the actions sit on that same line. */}
                          <span className="flex h-6 shrink-0 items-center"><Checkbox checked={e.done} disabled={busy} label={`${e.done ? "Reopen" : "Finish"} ${e.text}`} onChange={() => void tick(e, d.day)} /></span>
                          <span className="sr-only">{e.done ? "Finished: " : "Open: "}</span>
                          <div data-log-text="" className={`min-w-0 flex-1 basis-0 text-sm leading-6 [overflow-wrap:anywhere] ${e.done ? "text-[var(--muted-foreground)] line-through" : ""}`}>
                            {e.text}
                            {(e.products ?? []).map((p) => <span key={p} className="mono ml-2 inline-block max-w-full truncate border border-[var(--rule)] px-1 align-[1px] leading-4 text-[var(--muted-foreground)]" title="Product">#{p}</span>)}
                            {e.tracked_seconds > 0 && <span className="mono ml-2 whitespace-nowrap text-[var(--muted-foreground)]">{trackedText(e.tracked_seconds)}</span>}
                          </div>
                          {confirming === e.id ? (
                            <span className="flex basis-full flex-wrap justify-end gap-1.5 py-1 pl-6">
                              <button type="button" disabled={busy} onClick={() => void remove(e)} className={`${smallBtn} border-[var(--destructive)] text-[var(--destructive)]`}>Delete “{e.text.length > 24 ? `${e.text.slice(0, 24)}…` : e.text}”</button>
                              <button type="button" onClick={() => setConfirming(null)} className={smallBtn}>Keep</button>
                            </span>
                          ) : (
                            <span data-log-actions="" className="flex h-6 shrink-0 items-center gap-0.5 md:opacity-0 md:transition-opacity md:group-hover:opacity-100 md:group-focus-within:opacity-100 motion-reduce:transition-none">
                              {e.link && <a href={e.link} target="_blank" rel="noopener noreferrer" aria-label={`Open the link of ${e.text}`} className={QUIET_ICON}><ExternalLink size={13} aria-hidden="true" /></a>}
                              <button type="button" disabled={busy} aria-label={`Edit ${e.text}`} onClick={() => { setAdding(null); setEditing(e.id); }} className={QUIET_ICON}><Pencil size={13} aria-hidden="true" /></button>
                              <button type="button" disabled={busy} aria-label={`Delete ${e.text}`} onClick={() => setConfirming(e.id)} className={QUIET_ICON}><Trash2 size={13} aria-hidden="true" /></button>
                            </span>
                          )}
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>}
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
function EntryForm({ initial, days, options, products, live, names, busy, submit, label, onCancel, onSubmit, onSeveral, lockDay = false }: {
  initial: Draft; days: string[]; options: { value: string; label: string }[]; products: ProductOption[]; live: Set<string>; names: Record<string, string>;
  busy: boolean; submit: string; label: string; onCancel: () => void; onSubmit: (draft: Draft) => Promise<boolean>; onSeveral?: (seed: string) => void; lockDay?: boolean;
}) {
  const [draft, setDraft] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => { first.current?.focus(); }, []);
  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));
  const shown = applyTags(draft, products, live); // what the tags in the text will do
  const hints = tagHints(shown.text, shown.stream, products, names);
  const stream = shown.stream;
  const choices = productsOf(stream, products).map((p) => ({ value: p.slug, label: p.name }));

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
        <input ref={first} aria-label="Text" value={draft.text} maxLength={300} onChange={(e) => set({ text: e.target.value })} placeholder="What is it, #product tags work" className={`${field} w-full`}
          onPaste={(e) => { const t = e.clipboardData.getData("text"); if (onSeveral && /\r?\n/.test(t.trim())) { e.preventDefault(); onSeveral(t); } }} />
        <div className="flex min-w-0 flex-wrap gap-2">
          <Pick value={stream} options={options} onChange={(v) => setDraft((d) => pickStream(applyTags(d, products, live), v, products))} label="Stream" />
          <PickMany values={shown.products} options={choices} disabled={!stream} onChange={(v) => setDraft({ ...shown, products: v })} label="Products" />
        </div>
      </div>
      {(shown.stream !== draft.stream || shown.products.length > draft.products.length || hints.length > 0) && (
        <p className="mono text-xs text-[var(--muted-foreground)]" aria-live="polite">
          {shown.text !== draft.text && <>→ {shown.stream ? names[shown.stream] ?? shown.stream : "Unfiled"}{shown.products.length ? ` · ${shown.products.map((p) => `#${p}`).join(" ")}` : ""}. </>}
          {hints.join(" ")}
        </p>
      )}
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
        {onSeveral && <button type="button" onClick={() => onSeveral(draft.text)} className={`${smallBtn} ml-auto`}>Add several</button>}
      </div>
    </form>
  );
}

/** The several-entries form: one entry per line (list markers trimmed), no stream or product needed; they land Unfiled unless a #tag files them.
 *  Ctrl or Cmd+Enter adds, Escape cancels. Lines that fail stay in the box with the reason shown above the log; the rest are cleared. */
function BulkForm({ seed, busy, onCancel, onSingle, onSubmit }: {
  seed: string; busy: boolean; onCancel: () => void; onSingle: () => void; onSubmit: (lines: string[]) => Promise<string>;
}) {
  const [text, setText] = useState(seed);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { box.current?.focus(); }, []);
  const lines = splitLines(text);

  async function go() {
    const bad = bulkProblem(lines);
    setError(bad);
    if (bad || busy) return;
    setText(await onSubmit(lines));
  }
  const keys = (event: KeyboardEvent) => {
    if (event.key === "Escape") { event.stopPropagation(); onCancel(); }
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void go(); }
  };

  return (
    <form onSubmit={(e) => { e.preventDefault(); void go(); }} aria-label="Add several entries" className="grid min-w-0 gap-2 border border-[var(--rule)] bg-[var(--background)] p-2">
      <textarea ref={box} aria-label="Entries, one per line" value={text} rows={Math.min(10, Math.max(4, lines.length + 1))} onChange={(e) => setText(e.target.value)} onKeyDown={keys}
        placeholder={"Item-1\nItem-2\nItem-3"} className={`${field} h-auto w-full py-1.5`} />
      <p className="mono text-xs text-[var(--muted-foreground)]">{lines.length} of {MAX_BULK_LINES} lines. No stream needed: they land Unfiled; edit each after. Ctrl or Cmd+Enter adds.</p>
      {error && <p role="alert" className="text-xs text-[var(--destructive)]">{error}</p>}
      <div className="flex gap-2">
        <button type="submit" disabled={busy} className={`${smallBtn} border-[var(--accent)] text-[var(--accent)]`}>{lines.length > 1 ? `Add ${lines.length}` : "Add"}</button>
        <button type="button" onClick={onCancel} className={smallBtn}>Cancel</button>
        <button type="button" onClick={onSingle} className={`${smallBtn} ml-auto`}>One entry</button>
      </div>
    </form>
  );
}
