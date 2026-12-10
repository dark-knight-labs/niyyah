"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { useEffect, useRef, useState } from "react";
import { formatMinutes } from "@/lib/routine";
import { vaultApi } from "@/lib/vault-api";
import type { ItemData } from "@/lib/vault-types";

const QUIET_BTN = "mono min-h-8 border border-[var(--control-border)] px-2.5 text-[var(--foreground)] hover:bg-[var(--muted)] disabled:opacity-40";
/** The one filled action: ink fill, paper text (no QUIET_BTN text colour to fight with). */
const PRIMARY_BTN = "mono min-h-8 border border-[var(--foreground)] bg-[var(--foreground)] px-2.5 text-[var(--background)] disabled:opacity-40";
const SHEET = "fixed left-1/2 top-[10vh] z-50 max-h-[80vh] w-[min(36rem,calc(100vw-1.5rem))] -translate-x-1/2 overflow-y-auto border border-[var(--control-border)] bg-[var(--surface)] px-5 pb-5 pt-4 text-[var(--foreground)] shadow-xl outline-none";
const OVERLAY = "fixed inset-0 z-40 bg-[color-mix(in_srgb,var(--background)_60%,transparent)]";
const DISSOLVE_MS = 300;

export type SweepMove = "tomorrow" | "week" | "archive";

export interface Tomorrow { fajr: number | null; firstBlock: { label: string; start: number } | null }

/**
 * The Evening / Weekly Sweep (Shift+A): 1. harvest today's finished items into the Archive in one go (a paper-stack dissolve),
 * 2. zero-guilt triage of what is still open ([1] Tomorrow, [w] This week, [a] Archive), 3. a Clean Slate with tomorrow's Fajr and
 * first block. Every step has the desk's 5 s Undo.
 */
export function SweepSheet({ open, onOpenChange, done, openItems, tomorrow, onArchiveDone, onTriage }: {
  open: boolean; onOpenChange: (open: boolean) => void; done: ItemData[]; openItems: ItemData[]; tomorrow: Tomorrow;
  onArchiveDone: () => Promise<void>; onTriage: (item: ItemData, move: SweepMove) => Promise<void>;
}) {
  const [skipHarvest, setSkipHarvest] = useState(false);
  const [dissolving, setDissolving] = useState(false);
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { if (open) { setSkipHarvest(false); setDissolving(false); } }, [open]);   // eslint-disable-line react-hooks/set-state-in-effect -- a fresh sweep each time it opens
  const stage = done.length > 0 && !skipHarvest ? 1 : openItems.length > 0 ? 2 : 3;

  async function harvest() {
    if (busy || !done.length) return;
    setBusy(true);
    setDissolving(true);
    await new Promise((r) => setTimeout(r, DISSOLVE_MS));
    try { await onArchiveDone(); } finally { setBusy(false); setDissolving(false); }
  }
  async function triage(item: ItemData, move: SweepMove) {
    if (busy) return;
    setBusy(true);
    try { await onTriage(item, move); } finally { setBusy(false); box.current?.focus(); }
  }

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className={OVERLAY} />
        <Dialog.Content ref={box} data-testid="sweep" data-stage={stage} aria-describedby={undefined} className={SHEET} tabIndex={-1}
          onOpenAutoFocus={(e) => { e.preventDefault(); box.current?.focus(); }}
          onKeyDown={(e) => {
            if (e.metaKey || e.ctrlKey || e.altKey || (e.target as HTMLElement).tagName === "INPUT") return;
            if (stage === 1 && e.key === "Enter") { e.preventDefault(); void harvest(); }
            else if (stage === 2 && openItems[0]) {
              const m: SweepMove | null = e.key === "1" ? "tomorrow" : e.key === "w" ? "week" : e.key === "a" ? "archive" : null;
              if (m) { e.preventDefault(); void triage(openItems[0], m); }
            }
          }}>
          <div className="mb-3 flex items-center justify-between">
            <Dialog.Title className="mono text-[var(--muted-foreground)]">Sweep · {stage === 3 ? "clean slate" : `step ${stage} of 2`}</Dialog.Title>
            <Dialog.Close aria-label="Close" className="mono px-2 text-[var(--muted-foreground)] hover:text-[var(--foreground)]">×</Dialog.Close>
          </div>

          {stage === 1 && (
            <section aria-label="Harvest">
              <h2 className="font-serif text-[1.375rem] leading-tight">{done.length} finished today</h2>
              <p className="mt-1 text-small text-[var(--muted-foreground)]">Bank the wins: they leave the desk for the Archive and still count on Progress.</p>
              <ul className="mt-3 grid" data-testid="sweep-wins">
                {done.map((i, n) => (
                  <li key={i.id} className={`border-b border-[var(--border)] py-1.5 text-small line-through decoration-[var(--line-strong)] ${dissolving ? "niy-dissolve" : ""}`}
                    style={dissolving ? { animationDelay: `${Math.min(n, 6) * 40}ms` } : undefined}>{i.title}</li>
                ))}
              </ul>
              <div className="mt-4 flex flex-wrap gap-2">
                <button type="button" className={PRIMARY_BTN} disabled={busy} onClick={() => void harvest()}>
                  Archive {done.length} completed <kbd className="opacity-80">↵</kbd>
                </button>
                <button type="button" className={QUIET_BTN} onClick={() => setSkipHarvest(true)}>Keep them on the desk</button>
              </div>
            </section>
          )}

          {stage === 2 && (
            <section aria-label="Triage">
              <h2 className="font-serif text-[1.375rem] leading-tight">{openItems.length} still open</h2>
              <p className="mt-1 text-small text-[var(--muted-foreground)]">No guilt: give each a better home. Keys act on the first one.</p>
              <ul className="mt-3 grid" data-testid="sweep-open">
                {openItems.map((i) => (
                  <li key={i.id} data-sweep-row={i.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-[var(--border)] py-2">
                    <span className="min-w-0 flex-1 break-words text-small">{i.title}</span>
                    <span className="flex gap-1">
                      <button type="button" className={`${QUIET_BTN} min-h-7 px-2`} disabled={busy} onClick={() => void triage(i, "tomorrow")} aria-label={`Tomorrow: ${i.title}`}><kbd>1</kbd> Tomorrow</button>
                      <button type="button" className={`${QUIET_BTN} min-h-7 px-2`} disabled={busy} onClick={() => void triage(i, "week")} aria-label={`This week: ${i.title}`}><kbd>w</kbd> This week</button>
                      <button type="button" className={`${QUIET_BTN} min-h-7 px-2`} disabled={busy} onClick={() => void triage(i, "archive")} aria-label={`Archive: ${i.title}`}><kbd>a</kbd> Archive</button>
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {stage === 3 && (
            <section aria-label="Clean slate" data-testid="clean-slate" className="py-6 text-center">
              <p className="eyebrow">Clean slate</p>
              <h2 className="mt-2 font-serif text-[1.75rem] leading-tight">Nothing left open today.</h2>
              <p className="mt-3 text-small text-[var(--muted-foreground)]">Rest well. Tomorrow begins
                {tomorrow.fajr !== null ? <> with <b className="font-semibold text-[var(--foreground)]">Fajr</b> at <span className="font-mono tabular-nums text-[var(--foreground)]">{formatMinutes(tomorrow.fajr)}</span></> : " fresh"}
                {tomorrow.firstBlock ? <>, then <b className="font-semibold text-[var(--foreground)]">{tomorrow.firstBlock.label}</b> at <span className="font-mono tabular-nums text-[var(--foreground)]">{formatMinutes(tomorrow.firstBlock.start)}</span></> : null}.
              </p>
              <Dialog.Close className={`${QUIET_BTN} mt-5`}>Close</Dialog.Close>
            </section>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/**
 * The searchable Archive: every archived item, newest first. Search by title, filter by stream, Restore to Today or This week, or
 * delete for good (asks once more). Deleting is only here (and Shift+Backspace on the desk).
 */
export function ArchiveSheet({ open, onOpenChange, streams, today, week, onChanged }: {
  open: boolean; onOpenChange: (open: boolean) => void; streams: { id: string; label: string }[]; today: string; week: string; onChanged: () => void;
}) {
  const [q, setQ] = useState("");
  const [stream, setStream] = useState("");
  const [data, setData] = useState<{ items: ItemData[]; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<number | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!open) return;
    let live = true;
    const t = setTimeout(() => {
      vaultApi.archive(q, stream || undefined).then((d) => { if (live) { setData(d); setError(null); } })
        .catch((err) => { if (live) setError(err instanceof Error ? err.message : "Could not load the archive"); });
    }, 150);
    return () => { live = false; clearTimeout(t); };
  }, [open, q, stream, tick]);

  async function act(write: () => Promise<unknown>) {
    setError(null);
    try { await write(); setConfirm(null); setTick((n) => n + 1); onChanged(); } catch (err) { setError(err instanceof Error && err.message ? err.message : "Could not save"); }
  }
  const restore = (i: ItemData, to: "today" | "week") => act(() => vaultApi.patchItem(i.id!, to === "today" || i.lane ? { archived: false, day: today } : { archived: false, target_week: week }));

  return (
    <Dialog.Root open={open} onOpenChange={(o) => { onOpenChange(o); if (!o) setConfirm(null); }}>
      <Dialog.Portal>
        <Dialog.Overlay className={OVERLAY} />
        <Dialog.Content data-testid="archive-sheet" aria-describedby={undefined} className={SHEET}>
          <div className="mb-3 flex items-center justify-between">
            <Dialog.Title className="mono text-[var(--muted-foreground)]">Archive{data ? ` · ${data.total}` : ""}</Dialog.Title>
            <Dialog.Close aria-label="Close" className="mono px-2 text-[var(--muted-foreground)] hover:text-[var(--foreground)]">×</Dialog.Close>
          </div>
          <div className="flex flex-wrap gap-2">
            <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search archived items…" aria-label="Search the archive" maxLength={200}
              className="min-w-0 flex-1 border-0 border-b border-[var(--control-border)] bg-transparent py-1.5 text-small outline-none" />
            <select value={stream} onChange={(e) => setStream(e.target.value)} aria-label="Filter by stream"
              className="min-h-8 border border-[var(--control-border)] bg-[var(--background)] px-1.5 text-xs text-[var(--foreground)]">
              <option value="">All streams</option>
              {streams.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
            </select>
          </div>
          {error && <p role="alert" className="mt-2 text-small text-[var(--destructive)]">{error}</p>}
          {data === null ? <p role="status" className="mt-3 text-small text-[var(--muted-foreground)]">Loading…</p>
            : data.items.length === 0 ? <p className="mt-4 text-small text-[var(--muted-foreground)]">{q || stream ? "Nothing archived matches." : "Nothing archived yet. Press a on a row, or sweep the day with Shift+A."}</p>
              : (
                <ul className="mt-3 grid" data-testid="archive-list">
                  {data.items.map((i) => (
                    <li key={i.id} data-archive-row={i.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-[var(--border)] py-2">
                      <span className="min-w-0 flex-1">
                        <span className={`block break-words text-small ${i.done ? "text-[var(--muted-foreground)] line-through" : ""}`}>{i.title}</span>
                        <span className="font-mono text-micro text-[var(--muted-foreground)]">{[i.stream ? `@${streams.find((s) => s.id === i.stream)?.label ?? i.stream}` : null, i.archived_at ? `archived ${i.archived_at.slice(0, 10)}` : null].filter(Boolean).join(" · ")}</span>
                      </span>
                      <span className="flex gap-1">
                        <button type="button" className={`${QUIET_BTN} min-h-7 px-2`} onClick={() => void restore(i, "today")} aria-label={`Restore to today: ${i.title}`}>Restore → Today</button>
                        {!i.lane && <button type="button" className={`${QUIET_BTN} min-h-7 px-2`} onClick={() => void restore(i, "week")} aria-label={`Restore to this week: ${i.title}`}>→ Week</button>}
                        {confirm === i.id
                          ? <button type="button" className={`${QUIET_BTN} min-h-7 border-[var(--error)] px-2 text-[var(--error)]`} onClick={() => void act(() => vaultApi.removeItem(i.id!))} aria-label={`Confirm delete: ${i.title}`}>Delete for good</button>
                          : <button type="button" className={`${QUIET_BTN} min-h-7 px-2 text-[var(--muted-foreground)]`} onClick={() => setConfirm(i.id)} aria-label={`Delete: ${i.title}`}>Delete</button>}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
