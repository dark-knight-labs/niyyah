"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { useEffect, useRef, useState } from "react";
import { formatMinutes } from "@/lib/routine";
import { vaultApi } from "@/lib/vault-api";
import type { ItemData } from "@/lib/vault-types";
import type { Undo } from "@/components/desk/undo-toast";

const QUIET_BTN = "mono min-h-8 border border-[var(--control-border)] px-2.5 text-[var(--foreground)] hover:bg-[var(--muted)] disabled:opacity-40";
/** The one filled action: ink fill, paper text (no QUIET_BTN text colour to fight with). */
const PRIMARY_BTN = "mono min-h-8 border border-[var(--foreground)] bg-[var(--foreground)] px-2.5 text-[var(--background)] disabled:opacity-40";
const SHEET = "fixed left-1/2 top-[10vh] z-50 max-h-[80vh] w-[min(36rem,calc(100vw-1.5rem))] -translate-x-1/2 overflow-y-auto border border-[var(--control-border)] bg-[var(--surface)] px-5 pb-5 pt-4 text-[var(--foreground)] shadow-xl outline-none";
const OVERLAY = "fixed inset-0 z-40 bg-[color-mix(in_srgb,var(--background)_60%,transparent)]";
const DISSOLVE_MS = 300;

/** A text field has the key (the sheet's own keys stay out of it). */
function inField(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName));
}

export type SweepMove = "tomorrow" | "week" | "archive";

export interface Tomorrow { fajr: number | null; firstBlock: { label: string; start: number } | null }

/**
 * The Evening / Weekly Sweep (Shift+A): 1. harvest today's finished items into the Archive in one go (a paper-stack dissolve),
 * 2. zero-guilt triage of what is still open ([1] Tomorrow, [w] This week, [a] Archive), 3. a Clean Slate with tomorrow's Fajr and
 * first block. Every step has the desk's 5 s Undo, inside the sheet (the button, or Cmd/Ctrl+Z); a refused write shows here too.
 * `data-shortcut-help` keeps the app's global keys (?, g p, c) out while it is open.
 */
export function SweepSheet({ open, onOpenChange, done, openItems, tomorrow, onArchiveDone, onTriage, undo, error }: {
  open: boolean; onOpenChange: (open: boolean) => void; done: ItemData[]; openItems: ItemData[]; tomorrow: Tomorrow;
  onArchiveDone: () => Promise<boolean>; onTriage: (item: ItemData, move: SweepMove) => Promise<boolean>; undo: Undo; error: string | null;
}) {
  const [skipHarvest, setSkipHarvest] = useState(false);
  const [dissolving, setDissolving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { if (open) { setSkipHarvest(false); setDissolving(false); setFailed(false); } }, [open]);   // eslint-disable-line react-hooks/set-state-in-effect -- a fresh sweep each time it opens
  const stage = done.length > 0 && !skipHarvest ? 1 : openItems.length > 0 ? 2 : 3;

  async function harvest() {
    if (busy || !done.length) return;
    setBusy(true);
    setFailed(false);
    setDissolving(true);
    await new Promise((r) => setTimeout(r, DISSOLVE_MS));
    try { setFailed(!(await onArchiveDone())); } finally { setBusy(false); setDissolving(false); }
  }
  async function triage(item: ItemData, move: SweepMove) {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try { setFailed(!(await onTriage(item, move))); } finally { setBusy(false); box.current?.focus(); }
  }
  const problem = failed ? error ?? "Could not save" : null;

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className={OVERLAY} />
        <Dialog.Content ref={box} data-testid="sweep" data-stage={stage} data-shortcut-help="" aria-describedby={undefined} className={SHEET} tabIndex={-1}
          onOpenAutoFocus={(e) => { e.preventDefault(); box.current?.focus(); }}
          onKeyDown={(e) => {
            if (inField(e.target)) return;
            if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "z") {
              if (undo.active) { e.preventDefault(); void undo.run(); }
              return;
            }
            if (e.metaKey || e.ctrlKey || e.altKey) return;
            // Enter on a focused control (Keep them, ×, a row button) is that control's own click, never the harvest.
            const onControl = (e.target as HTMLElement | null)?.closest?.("button, a, [role=button], input, textarea, select");
            if (stage === 1 && e.key === "Enter" && !onControl) { e.preventDefault(); void harvest(); }
            else if (stage === 2 && openItems[0]) {
              const key = e.key.toLowerCase();   // CapsLock safe
              const m: SweepMove | null = key === "1" ? "tomorrow" : key === "w" ? "week" : key === "a" ? "archive" : null;
              if (m) { e.preventDefault(); void triage(openItems[0], m); }
            }
          }}>
          <div className="mb-3 flex items-center justify-between">
            <Dialog.Title className="mono text-[var(--muted-foreground)]">Sweep · {stage === 3 ? "clean slate" : `step ${stage} of 2`}</Dialog.Title>
            <Dialog.Close aria-label="Close" className="mono px-2 text-[var(--muted-foreground)] hover:text-[var(--foreground)]">×</Dialog.Close>
          </div>
          {problem && <p role="alert" data-testid="sweep-error" className="mb-3 border-l-2 border-[var(--destructive)] pl-3 text-small text-[var(--destructive)]">{problem}</p>}
          {(undo.label || undo.error) && (
            <div role="status" aria-live="polite" data-testid="sweep-undo" className="mb-3 flex items-center gap-3 border border-[var(--control-border)] px-3 py-1.5 text-small">
              <span className="min-w-0 flex-1 truncate">{undo.error ?? undo.label}</span>
              {undo.label && <button type="button" onClick={() => void undo.run()} className="mono shrink-0 underline-offset-4 hover:underline">Undo <kbd className="opacity-80">⌘Z</kbd></button>}
            </div>
          )}

          {stage === 1 && (
            <section aria-label="Harvest">
              <h2 className="font-serif text-[1.375rem] leading-tight">{done.length} finished today</h2>
              <p className="mt-1 text-small text-[var(--muted-foreground)]">Bank the wins: they leave the desk for the Archive and still count on Progress.</p>
              <ul className="mt-3 grid" data-testid="sweep-wins">
                {done.map((i, n) => (
                  <li key={i.id} className={`border-b border-[var(--border)] py-1.5 text-small line-through decoration-[var(--control-border)] ${dissolving ? "niy-dissolve" : ""}`}
                    style={dissolving ? { animationDelay: `${Math.min(n, 6) * 40}ms` } : undefined}>{i.title}</li>
                ))}
              </ul>
              <div className="mt-4 flex flex-wrap gap-2">
                <button type="button" className={PRIMARY_BTN} disabled={busy} onClick={() => void harvest()}>
                  Archive {done.length} completed <kbd className="opacity-80">↵</kbd>
                </button>
                <button type="button" className={QUIET_BTN} disabled={busy} onClick={() => setSkipHarvest(true)}>Keep them on the desk</button>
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

const PAGE = 50;

/**
 * Reusable searchable, stream-filterable, offset-paginated Archive Vault.
 * Rendered inline on /stash (Archived Vault tab) and inside ArchiveSheet when used as a dialog.
 */
export function ArchiveVault({
  active = true,
  streams,
  today,
  week,
  autoFocus = false,
  onChanged,
  onTotal,
  onStatus,
}: {
  active?: boolean;
  streams: { id: string; label: string }[];
  today: string;
  week: string;
  autoFocus?: boolean;
  onChanged?: () => void;
  onTotal?: (total: number) => void;
  onStatus?: (message: string) => void;
}) {
  const [q, setQ] = useState("");
  const [stream, setStream] = useState("");
  const [data, setData] = useState<{ items: ItemData[]; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadedKey, setLoadedKey] = useState("");
  const gen = useRef(0);
  const queryKey = `${q}\0${stream}`;
  const queryStale = loadedKey !== queryKey;

  useEffect(() => {
    if (!active) {
      gen.current++;
      setConfirm(null);
      setData(null);
      setLoadedKey("");
      setLoading(false);
      return;
    }
    const mine = ++gen.current;
    const forKey = `${q}\0${stream}`;
    const t = setTimeout(() => {
      setLoading(true);
      vaultApi
        .archive(q, stream || undefined, PAGE, 0)
        .then((d) => {
          if (mine === gen.current) {
            setData(d);
            setLoadedKey(forKey);
            setError(null);
            if (!q && !stream) onTotal?.(d.total);
          }
        })
        .catch((err) => {
          if (mine === gen.current) setError(err instanceof Error ? err.message : "Could not load the archive");
        })
        .finally(() => {
          if (mine === gen.current) setLoading(false);
        });
    }, 120);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- onTotal is optional callback
  }, [active, q, stream]);

  async function more() {
    if (!data || loading || busy || queryStale) return;
    const mine = gen.current;
    const forKey = queryKey;
    setLoading(true);
    try {
      const page = await vaultApi.archive(q, stream || undefined, PAGE, data.items.length);
      if (mine !== gen.current || forKey !== `${q}\0${stream}`) return;
      setData((cur) => {
        if (!cur) return cur;
        const seen = new Set(cur.items.map((i) => i.id));
        return { items: [...cur.items, ...page.items.filter((i) => !seen.has(i.id))], total: page.total };
      });
      setError(null);
    } catch (err) {
      if (mine === gen.current) setError(err instanceof Error ? err.message : "Could not load the archive");
    } finally {
      if (mine === gen.current) setLoading(false);
    }
  }

  async function act(item: ItemData, write: () => Promise<unknown>, note: string) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await write();
      setConfirm(null);
      setData((cur) => {
        if (!cur) return cur;
        const nextTotal = Math.max(0, cur.total - 1);
        if (!q && !stream) onTotal?.(nextTotal);
        return { items: cur.items.filter((i) => i.id !== item.id), total: nextTotal };
      });
      onStatus?.(note);
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : "Could not save");
    } finally {
      setBusy(false);
    }
  }

  const restore = (i: ItemData, to: "today" | "week" | "as-was" | "reopen") =>
    act(
      i,
      () =>
        vaultApi.patchItem(
          i.id!,
          to === "as-was"
            ? { archived: false }
            : to === "reopen"
              ? { archived: false, status: "open", day: today }
              : to === "today" || i.lane
                ? { archived: false, day: today }
                : { archived: false, target_week: week },
        ),
      `Restored: ${i.title}`,
    );

  return (
    <div data-testid="archive-vault">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <span className="mono text-[var(--muted-foreground)]" data-testid="archive-count">
          Archive{data ? ` · ${data.total}` : ""}
        </span>
        <div className="flex min-w-[14rem] flex-1 flex-wrap gap-2">
          <input
            autoFocus={autoFocus}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search archived items…"
            aria-label="Search the archive"
            maxLength={200}
            className="min-w-0 flex-1 border-0 border-b border-[var(--control-border)] bg-transparent py-1.5 text-small outline-none focus:border-[var(--accent)]"
          />
          <select
            value={stream}
            onChange={(e) => setStream(e.target.value)}
            aria-label="Filter by stream"
            className="min-h-8 border border-[var(--control-border)] bg-[var(--background)] px-2 text-xs text-[var(--foreground)]"
          >
            <option value="">All streams</option>
            {streams.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
          </select>
        </div>
      </div>

      {error && <p role="alert" className="mt-2 text-small text-[var(--destructive)]">{error}</p>}
      {data === null ? (
        <p role="status" className="mt-3 text-small text-[var(--muted-foreground)]">Loading…</p>
      ) : data.items.length === 0 ? (
        <p className="mt-4 text-small text-[var(--muted-foreground)]">
          {q || stream ? "Nothing archived matches." : "Nothing archived yet. Press a on a row on Focus, or run Evening Sweep."}
        </p>
      ) : (
        <ul className="mt-2 grid" data-testid="archive-list">
          {data.items.map((i) => (
            <li key={i.id} data-archive-row={i.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-[var(--border)] py-2.5">
              <span className="min-w-0 flex-1">
                <span className={`block break-words text-small ${i.done ? "text-[var(--muted-foreground)] line-through" : ""}`}>{i.title}</span>
                <span className="font-mono text-micro text-[var(--muted-foreground)]">
                  {[i.stream ? `@${streams.find((s) => s.id === i.stream)?.label ?? i.stream}` : null, i.archived_at ? `archived ${i.archived_at.slice(0, 10)}` : null]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </span>
              <span className="flex flex-wrap gap-1">
                {i.done || (i.lane && !i.day) ? (
                  <>
                    <button type="button" className={`${QUIET_BTN} min-h-7 px-2`} disabled={busy} onClick={() => void restore(i, "as-was")} aria-label={`Restore: ${i.title}`}>
                      Restore
                    </button>
                    <button
                      type="button"
                      className={`${QUIET_BTN} min-h-7 px-2`}
                      disabled={busy}
                      onClick={() => void restore(i, i.done ? "reopen" : "today")}
                      aria-label={`${i.done ? "Reopen" : "Restore"} to today: ${i.title}`}
                    >
                      {i.done ? "Reopen → Today" : "→ Today"}
                    </button>
                  </>
                ) : (
                  <>
                    <button type="button" className={`${QUIET_BTN} min-h-7 px-2`} disabled={busy} onClick={() => void restore(i, "today")} aria-label={`Restore to today: ${i.title}`}>
                      Restore → Today
                    </button>
                    {!i.lane && (
                      <button type="button" className={`${QUIET_BTN} min-h-7 px-2`} disabled={busy} onClick={() => void restore(i, "week")} aria-label={`Restore to this week: ${i.title}`}>
                        → Week
                      </button>
                    )}
                  </>
                )}
                {confirm === i.id ? (
                  <button
                    type="button"
                    className={`${QUIET_BTN} min-h-7 border-[var(--destructive)] px-2 text-[var(--destructive)]`}
                    disabled={busy}
                    onClick={() => void act(i, () => vaultApi.removeItem(i.id!), `Deleted: ${i.title}`)}
                    aria-label={`Confirm delete: ${i.title}`}
                  >
                    Delete for good
                  </button>
                ) : (
                  <button
                    type="button"
                    className={`${QUIET_BTN} min-h-7 px-2 text-[var(--muted-foreground)]`}
                    disabled={busy}
                    onClick={() => setConfirm(i.id)}
                    aria-label={`Delete: ${i.title}`}
                  >
                    Delete
                  </button>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
      {data && !queryStale && data.total > data.items.length && (
        <button type="button" className={`${QUIET_BTN} mt-3`} disabled={loading || busy || queryStale} onClick={() => void more()} data-testid="archive-more">
          Load more · {data.total - data.items.length} left
        </button>
      )}
    </div>
  );
}

/** Modal wrapper around ArchiveVault, preserved for any caller that wants a dialog. */
export function ArchiveSheet({ open, onOpenChange, streams, today, week, onChanged }: {
  open: boolean; onOpenChange: (open: boolean) => void; streams: { id: string; label: string }[]; today: string; week: string; onChanged: () => void;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className={OVERLAY} />
        <Dialog.Content data-testid="archive-sheet" data-shortcut-help="" aria-describedby={undefined} className={SHEET}>
          <div className="mb-2 flex items-center justify-between">
            <Dialog.Title className="mono text-[var(--muted-foreground)]">Archive</Dialog.Title>
            <Dialog.Close aria-label="Close" className="mono px-2 text-[var(--muted-foreground)] hover:text-[var(--foreground)]">×</Dialog.Close>
          </div>
          <ArchiveVault active={open} autoFocus streams={streams} today={today} week={week} onChanged={onChanged} />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
