"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Archive, ArrowRight, CalendarRange, Moon, Star, Sun, Trash2 } from "lucide-react";
import { QuickCaptureBar } from "@/components/desk/quick-capture-bar";
import { UndoToast, useUndo } from "@/components/desk/undo-toast";
import { Checkbox } from "@/components/routine/checkbox";
import { HabitsPanel } from "@/components/routine/habits-panel";
import { NowCard } from "@/components/routine/now-card";
import { RoutineRing } from "@/components/routine/routine-ring";
import { TopBar } from "@/components/routine/top-bar";
import { CAPTURED_EVENT, useDeskFocus } from "@/hooks/use-desk-focus";
import { useBlocks } from "@/lib/blocks";
import { countdown, isEvening, Move, MOVE_LABEL, movePatch, nextPrayer, restoreBody, restoreFollowUp, sortToday, splitDesk } from "@/lib/desk";
import { type CaptureStream, dayLabel, formatEstimate, hhmm, readEstimate } from "@/lib/quick-capture";
import { formatMinutes, type ResolvedDay, type VaultScheduleData } from "@/lib/routine";
import { colorVar } from "@/lib/streams";
import { openNowItems } from "@/lib/this-week";
import { vaultApi } from "@/lib/vault-api";
import type { HabitsData, ItemData, PipelinesData, QuarterData, VaultDayData, VaultEvent, VaultLogEntry, VaultObjectivesData } from "@/lib/vault-types";

type Drawer = "week" | "log" | "votes";
const DRAWERS: { id: Drawer; key: string; label: string }[] = [
  { id: "week", key: "w", label: "This week & streams" },
  { id: "log", key: "l", label: "Log & habits" },
  { id: "votes", key: "v", label: "Evening votes" },
];

/** True where a plain key must not act: a text field, a menu, an open dialog or the "?" sheet. */
function typing(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName) || !!el.closest("[role=menu], [role=dialog], [data-shortcut-help]"));
}

const ICON_BTN = "grid h-7 w-7 place-items-center text-[var(--muted-foreground)] hover:bg-[var(--muted)] hover:text-[var(--foreground)] focus-visible:text-[var(--foreground)]";
const QUIET_BTN = "mono min-h-8 border border-[var(--control-border)] px-2.5 text-[var(--foreground)] hover:bg-[var(--muted)] disabled:opacity-40";

export interface FocusDeskProps {
  schedule: VaultScheduleData;
  day: ResolvedDay;
  dayKey: string;
  nowMin: number;
  dateLabel: string;
  events?: VaultEvent[];
  today: VaultDayData | null;
  onToday: (d: VaultDayData | null) => void;
  habits: HabitsData | null;
  habitsState: "loading" | "error" | "ready";
  onHabits: (h: HabitsData) => void;
  currentBlock?: string;
  quarter: QuarterData | null;
  pipelines: PipelinesData | null;
  objectives: VaultObjectivesData | null;
  /** The plan changed (an item moved in or out of a pipeline): reload it. */
  onPlanChanged: () => void;
  /** `d`: open the full calendar. */
  onCalendar: () => void;
}

/**
 * The Overview's Quiet Focus Desk: one capture line, the day's clock on the left, one elevated focus item, today's committed list with the
 * rollover of earlier unfinished items, and three drawers (This week, Log & habits, Evening votes) that stay shut until asked for.
 * Linear-speed keys (j/k, x, e, f, t, 1, w, s, Backspace, Cmd/Ctrl+Z) act on the picked row; see lib/shortcuts.ts "Focus desk".
 */
export function FocusDesk(p: FocusDeskProps) {
  const { dayKey } = p;
  const [items, setItems] = useState<ItemData[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sel, setSel] = useState<number | null>(null);
  const [editing, setEditing] = useState<number | null>(null);
  const [drawer, setDrawer] = useState<Drawer | null>(null);
  const [zen, setZen] = useState(false);
  const [rollOpen, setRollOpen] = useState(true);
  const [focusId, setFocusId] = useDeskFocus(dayKey);
  const undo = useUndo();
  const root = useRef<HTMLDivElement>(null);

  const streams: CaptureStream[] = useMemo(() => (p.quarter?.streams ?? []).filter((s) => s.status !== "archived").map((s) => ({ id: s.stream, label: s.name })), [p.quarter]);
  const streamInfo = useMemo(() => new Map((p.quarter?.streams ?? []).map((s) => [s.stream, s])), [p.quarter]);

  const seq = useRef(0);
  const load = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const data = await vaultApi.items(dayKey, dayKey, dayKey);
      if (mine === seq.current) { setItems(data.items); setLoadError(null); }
    } catch (err) {
      if (mine === seq.current) setLoadError(err instanceof Error && err.message ? err.message : "Could not load today's items");
    }
  }, [dayKey]);

  useEffect(() => {
    void load();
    const id = setInterval(() => void load(), 60_000);
    const onCaptured = () => { void load(); p.onPlanChanged(); };
    window.addEventListener(CAPTURED_EVENT, onCaptured);
    return () => { clearInterval(id); window.removeEventListener(CAPTURED_EVENT, onCaptured); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- onPlanChanged is a fresh closure each render; the listener only needs the latest load
  }, [load]);

  const split = useMemo(() => splitDesk(items ?? [], dayKey), [items, dayKey]);
  const focusItem = split.today.find((i) => i.id === focusId && i.status === "open") ?? null;
  const list = useMemo(() => sortToday(split.today, focusItem?.id ?? null), [split.today, focusItem]);
  const rows = useMemo(() => [...(focusItem ? [focusItem] : []), ...list], [focusItem, list]);
  const openCount = split.today.filter((i) => i.status === "open").length;
  const doneCount = split.today.filter((i) => i.done).length;
  const selected = rows.find((r) => r.id === sel) ?? null;

  /**
   * Apply a change on screen at once, write it, then reload; on a refusal show why (the reload puts the row back). True when it saved.
   * The optimistic list wins over any read already in flight (the 60 s poll, an earlier change's reload): bumping `seq` drops their result.
   */
  const act = useCallback(async (optimistic: (list: ItemData[]) => ItemData[], write: () => Promise<unknown>, undoLabel?: string, revert?: () => Promise<unknown>) => {
    setError(null);
    seq.current++;
    setItems((cur) => (cur ? optimistic(cur) : cur));
    let ok = false;
    try {
      await write();
      ok = true;
      if (undoLabel && revert) undo.show(undoLabel, async () => { try { await revert(); } finally { await load(); p.onPlanChanged(); } });
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : "Could not save");
    } finally {
      void load();
    }
    return ok;
  }, [load, undo, p]);

  const toggleDone = useCallback((item: ItemData) => {
    const next = item.status === "open" ? "done" : "open";
    const row = root.current?.querySelector(`[data-desk-row="${item.id}"]`);
    if (row && next === "done") { row.classList.remove("niy-flash"); void (row as HTMLElement).offsetWidth; row.classList.add("niy-flash"); }
    void act((l) => l.map((i) => (i.id === item.id ? { ...i, status: next, done: next === "done" } : i)),
      () => vaultApi.patchItem(item.id!, { status: next }), next === "done" ? `Done: ${item.title}` : `Reopened: ${item.title}`,
      () => vaultApi.patchItem(item.id!, { status: item.status }));
  }, [act]);

  const move = useCallback((item: ItemData, m: Move) => {
    const plan = movePatch(item, m, dayKey);   // null for a finished row: nothing to triage
    if (!plan) return;
    if (m === "week" || m === "someday") {
      if (!item.stream) { setError(`${MOVE_LABEL[m]} needs a stream: give “${item.title}” a stream first (it stays on today).`); return; }
    }
    void act((l) => l.filter((i) => i.id !== item.id || m === "today"),
      async () => { await vaultApi.patchItem(item.id!, plan.patch); if (m === "week" || m === "someday" || item.lane) p.onPlanChanged(); },
      `${MOVE_LABEL[m]}: ${item.title}`, () => vaultApi.patchItem(item.id!, plan.undo));
  }, [act, dayKey, p]);

  const remove = useCallback(async (item: ItemData) => {
    const wasFocus = focusId === item.id;
    if (wasFocus) setFocusId(null);
    const ok = await act((l) => l.filter((i) => i.id !== item.id), () => vaultApi.removeItem(item.id!), `Deleted: ${item.title}`, async () => {
      const made = await vaultApi.addItem(restoreBody(item));
      const again = restoreFollowUp(item);   // a dated pipeline item: re-made in its lane, then back on its day and time
      if (again && made.id !== null) await vaultApi.patchItem(made.id, again);
      if (wasFocus && made.id !== null) setFocusId(made.id);
    });
    if (!ok && wasFocus) setFocusId(item.id);
  }, [act, focusId, setFocusId]);

  const rename = useCallback((item: ItemData, text: string) => {
    setEditing(null);
    const clean = text.trim();
    if (!clean || clean === item.title) return;
    void act((l) => l.map((i) => (i.id === item.id ? { ...i, title: clean } : i)), () => vaultApi.patchItem(item.id!, { text: clean }),
      `Renamed: ${clean}`, () => vaultApi.patchItem(item.id!, { text: item.title }));
  }, [act]);

  const toggleFocus = useCallback((item: ItemData) => {
    if (focusId === item.id) { setFocusId(null); setZen(false); } else if (item.status === "open") setFocusId(item.id);   // a finished row is never the focus
  }, [focusId, setFocusId]);

  const rollover = useCallback((targets: ItemData[], m: Move) => {
    const plans = targets.flatMap((item) => {
      const plan = movePatch(item, m, dayKey);
      return plan && (m === "today" || m === "skip" || item.stream) ? [{ item, plan }] : [];
    });
    if (!plans.length) { setError(`${MOVE_LABEL[m]} needs a stream on each item.`); return; }
    const left = targets.length - plans.length;   // streamless items a lane move cannot take: they stay, and the notice says so
    const ids = new Set(plans.map((x) => x.item.id));
    setError(null);
    seq.current++;
    // Today: the rows leave the rollover for today's list at once; the other moves take them off the desk.
    setItems((cur) => cur && (m === "today"
      ? cur.map((i) => (ids.has(i.id) ? { ...i, day: dayKey, scheduled_on: dayKey } : i))
      : cur.filter((i) => !ids.has(i.id))));
    void (async () => {
      const results = await Promise.allSettled(plans.map((x) => vaultApi.patchItem(x.item.id!, x.plan.patch)));
      const done = plans.filter((_, n) => results[n].status === "fulfilled");
      const failed = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
      const notes = [
        ...(failed ? [`${results.length - done.length} could not move: ${failed.reason instanceof Error && failed.reason.message ? failed.reason.message : "could not save"}`] : []),
        ...(left ? [`${left} without a stream stayed (${MOVE_LABEL[m]} needs a stream)`] : []),
      ];
      if (notes.length) setError(`${notes.join(". ")}.`);
      if (done.length) {
        undo.show(done.length === 1 ? `${MOVE_LABEL[m]}: ${done[0].item.title}` : `${MOVE_LABEL[m]}: ${done.length} items`, async () => {
          try {
            const back = await Promise.allSettled(done.map((x) => vaultApi.patchItem(x.item.id!, x.plan.undo)));
            const bad = back.find((r): r is PromiseRejectedResult => r.status === "rejected");
            if (bad) throw bad.reason;
          } finally { await load(); p.onPlanChanged(); }
        });
        p.onPlanChanged();
      }
      void load();
    })();
  }, [dayKey, load, undo, p]);

  // Keys: bubble phase, after the layout's chords (g s, g h ...) have claimed their second key; see lib/shortcuts.ts.
  const latest = useRef({ rows, selected, drawer, toggleDone, move, remove, toggleFocus, onCalendar: p.onCalendar, zen, undo });
  useEffect(() => { latest.current = { rows, selected, drawer, toggleDone, move, remove, toggleFocus, onCalendar: p.onCalendar, zen, undo }; });
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const L = latest.current;
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "z" && !e.shiftKey) {
        if (typing(e.target) || !L.undo.active) return;
        e.preventDefault();
        void L.undo.run();
        return;
      }
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || typing(e.target) || e.isComposing) return;
      const onButton = (e.target as HTMLElement | null)?.closest?.("button, a, [role=button]");
      const step = (d: number) => {
        if (!L.rows.length) return;
        const at = L.selected ? L.rows.findIndex((r) => r.id === L.selected!.id) : -1;
        const next = L.rows[Math.max(0, Math.min(L.rows.length - 1, at < 0 ? (d > 0 ? 0 : L.rows.length - 1) : at + d))];
        setSel(next.id);
        root.current?.querySelector(`[data-desk-row="${next.id}"]`)?.scrollIntoView({ block: "nearest" });
      };
      const it = L.selected;
      const open = it?.status === "open";
      const handled = (() => {
        switch (e.key) {
          case "j": case "ArrowDown": step(1); return true;
          case "k": case "ArrowUp": step(-1); return true;
          case "x": if (it) { L.toggleDone(it); return true; } return false;
          case " ": if (it && !onButton) { L.toggleDone(it); return true; } return false;
          case "e": if (it) { setEditing(it.id); return true; } return false;
          case "Enter": if (it && !onButton) { setEditing(it.id); return true; } return false;
          // Triage keys act on open rows only: a finished row is never the focus and never moves (a lane would refuse it).
          case "f": if (it) { if (open) L.toggleFocus(it); return true; } return false;
          case "t": if (it) { if (open) L.move(it, "today"); return true; } return false;
          case "1": if (it) { if (open) L.move(it, "tomorrow"); return true; } return false;
          case "s": if (it) { if (open) L.move(it, "someday"); return true; } return false;
          case "w": if (it) { if (open) L.move(it, "week"); return true; } setDrawer((d) => (d === "week" ? null : "week")); return true;
          case "l": setDrawer((d) => (d === "log" ? null : "log")); return true;
          case "v": setDrawer((d) => (d === "votes" ? null : "votes")); return true;
          case "Backspace": case "Delete": if (it) { void L.remove(it); return true; } return false;
          case "d": L.onCalendar(); return true;
          case "n": document.getElementById("desk-capture")?.focus(); return true;
          case "Escape":
            if (L.zen) { setZen(false); return true; }
            if (L.selected) { setSel(null); return true; }
            if (L.drawer) { setDrawer(null); return true; }
            return false;
          default: return false;
        }
      })();
      if (handled) e.preventDefault();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const prayer = nextPrayer(p.day, p.nowMin);
  const blocks = useBlocks();
  const voteBlocks = blocks.list.filter((b) => b.counts_for_stars && !b.archived);
  const uncast = isEvening(p.day, p.nowMin) && voteBlocks.length > 0 && Object.keys(p.today?.blocks ?? {}).length === 0;
  const dim = zen && focusItem
    ? "opacity-25 transition-opacity duration-300 motion-reduce:transition-none hover:opacity-100 focus-within:opacity-100"
    : "transition-opacity duration-300 motion-reduce:transition-none";
  const longDate = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" }).format(new Date(`${dayKey}T00:00:00Z`));

  return (
    <div ref={root} data-desk="" data-zen={zen && focusItem ? "on" : "off"} className="mx-auto w-full max-w-[72rem]">
      <div className="grid gap-x-12 gap-y-8 lg:grid-cols-[minmax(0,16rem)_minmax(0,1fr)]">
        {/* 2. Temporal strip: the day's clock, now and the next prayer, mode and stars. */}
        <aside aria-label="Today's clock" className={`order-2 lg:order-1 ${dim}`} data-zen-dim="">
          <div className="mx-auto w-full max-w-[13rem] font-clock lg:max-w-none">
            <RoutineRing day={p.day} nowMin={p.nowMin} events={p.events} />
          </div>
          <div className="font-clock"><NowCard day={p.day} nowMin={p.nowMin} /></div>
          {prayer && (
            <p className="mt-3 flex items-baseline justify-between gap-2 border-t border-[var(--border)] pt-2 text-small" data-testid="next-prayer">
              <span className="mono text-[var(--muted-foreground)]">Next</span>
              <span className="min-w-0 truncate"><b className="font-semibold">{prayer.name}</b> <span className="font-mono tabular-nums">{formatMinutes(prayer.at)}</span></span>
              <span className="font-mono text-xs tabular-nums text-[var(--muted-foreground)]">{countdown(prayer.inMin)}</span>
            </p>
          )}
          <div className="mt-2"><TopBar look="row" dateLabel={p.dateLabel} city={p.schedule.meta.city} editDay={dayKey} today={p.today} onSaved={p.onToday} /></div>
        </aside>

        <section className="order-1 min-w-0 lg:order-2" aria-label="Focus desk">
          {/* 1. The capture line, always ready. */}
          <div className={dim} data-zen-dim="">
            <p className="eyebrow mb-1">{dayLabel(dayKey, dayKey)} · {openCount} open{doneCount ? ` · ${doneCount} done` : ""}</p>
            <h1 className="heading-elegant mb-4 text-display">{longDate}</h1>
            {/* A save fires CAPTURED_EVENT, which reloads the desk (see the effect above): no onSaved, so one read per capture. */}
            <QuickCaptureBar streams={streams} today={dayKey} inputId="desk-capture" />
          </div>

          {(error || loadError) && <p role="alert" className="mt-3 border-l-2 border-[var(--destructive)] pl-3 text-small text-[var(--destructive)]">{error ?? loadError}</p>}

          {/* 3. The one elevated focus item. */}
          {focusItem && (
            <section id={`desk-row-${focusItem.id}`} aria-label="Focus" data-testid="focus-card" data-desk-row={focusItem.id} data-check-row="" onClick={() => setSel(focusItem.id)}
              className={`mt-8 border border-[var(--control-border)] bg-[var(--surface)] px-5 py-4 shadow-[inset_3px_0_0_var(--accent)] ${sel === focusItem.id ? "outline outline-2 outline-offset-2 outline-[var(--focus,var(--accent))]" : ""}`}>
              <div className="flex items-center justify-between gap-3">
                <span className="eyebrow">Focus</span>
                <span className="flex items-center gap-1.5">
                  <button type="button" aria-pressed={zen} onClick={(e) => { e.stopPropagation(); setZen((z) => !z); }} title="Zen: dim everything else"
                    className={`${QUIET_BTN} inline-flex items-center gap-1.5 aria-pressed:bg-[var(--foreground)] aria-pressed:text-[var(--background)]`}><Moon size={13} aria-hidden="true" />Zen</button>
                  <button type="button" onClick={(e) => { e.stopPropagation(); toggleFocus(focusItem); }} className={QUIET_BTN} aria-label="Clear focus">Clear</button>
                </span>
              </div>
              <div className="mt-3 flex items-start gap-3">
                <span className="pt-1.5"><Checkbox checked={focusItem.done} label={`Done: ${focusItem.title}`} onChange={() => toggleDone(focusItem)} /></span>
                {editing === focusItem.id
                  ? <EditTitle item={focusItem} onDone={rename} onCancel={() => setEditing(null)} big />
                  : <p className="min-w-0 flex-1 break-words font-serif text-[1.5rem] leading-tight" onDoubleClick={() => setEditing(focusItem.id)}>{focusItem.title}</p>}
              </div>
              <div className="mt-2 pl-7"><Pips item={focusItem} stream={focusItem.stream ? streamInfo.get(focusItem.stream) : undefined} /></div>
            </section>
          )}

          <div className={dim} data-zen-dim="">
            {/* 4a. Rollover: only when earlier days left something open. */}
            {split.overdue.length > 0 && (
              <section aria-label="Unfinished from earlier" data-testid="rollover" className="mt-8 border-y border-[var(--border)] py-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <button type="button" onClick={() => setRollOpen((o) => !o)} aria-expanded={rollOpen} className="mr-auto text-small text-[var(--foreground)] hover:underline">
                    <b className="font-semibold">{split.overdue.length}</b> unfinished from earlier
                  </button>
                  {(["today", "week", "skip"] as Move[]).map((m) => (
                    <button key={m} type="button" className={QUIET_BTN} onClick={() => rollover(split.overdue, m)} aria-label={`All to ${MOVE_LABEL[m]}`}>{m === "skip" ? "Skip all" : `All → ${MOVE_LABEL[m]}`}</button>
                  ))}
                </div>
                {rollOpen && (
                  <ul className="mt-2 grid">
                    {split.overdue.map((item) => (
                      <li key={item.id} data-rollover-row={item.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-[var(--border)] py-1.5 first:border-t-0">
                        <span className="min-w-0 flex-1 break-words text-small">{item.title}</span>
                        <span className="font-mono text-xs text-[var(--muted-foreground)]">{dayLabel(item.day!, dayKey)}</span>
                        <span className="flex gap-1">
                          {(["today", "week", "skip"] as Move[]).map((m) => (
                            <button key={m} type="button" className={`${QUIET_BTN} min-h-7 px-2`} onClick={() => rollover([item], m)} aria-label={`${MOVE_LABEL[m]}: ${item.title}`}>{MOVE_LABEL[m]}</button>
                          ))}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}

            {/* 4b. Today's committed list. */}
            <section aria-label="Today" className="mt-8">
              {items === null && !loadError && <p role="status" className="text-small text-[var(--muted-foreground)]">Loading today…</p>}
              {items !== null && list.length === 0 && !focusItem && (
                <p className="py-6 text-small text-[var(--muted-foreground)]">Nothing committed for today. Type above to add one, or pull something in from This week <kbd className="mono">w</kbd>.</p>
              )}
              <ul role="listbox" aria-label="Today's items" aria-activedescendant={sel !== null ? `desk-row-${sel}` : undefined} className="grid">
                {list.map((item) => (
                  <Row key={item.id} item={item} selected={sel === item.id} editing={editing === item.id} focused={focusId === item.id} today={dayKey}
                    stream={item.stream ? streamInfo.get(item.stream) : undefined}
                    onSelect={() => setSel(item.id)} onToggle={() => toggleDone(item)} onEdit={() => setEditing(item.id)} onRename={rename} onCancelEdit={() => setEditing(null)}
                    onFocus={() => toggleFocus(item)} onMove={(m) => move(item, m)} onDelete={() => void remove(item)} />
                ))}
              </ul>
            </section>

            {/* Drawers: a quiet hairline strip; nothing shows until one is asked for. */}
            <nav aria-label="Drawers" className="mt-10 flex flex-wrap gap-x-5 gap-y-1 border-t border-[var(--border)] pt-2">
              {DRAWERS.map((d) => (
                <button key={d.id} type="button" aria-expanded={drawer === d.id} aria-controls={`drawer-${d.id}`} onClick={() => setDrawer((cur) => (cur === d.id ? null : d.id))}
                  className="mono flex min-h-9 items-center gap-1.5 text-[var(--muted-foreground)] hover:text-[var(--foreground)] aria-expanded:text-[var(--foreground)] aria-expanded:shadow-[inset_0_-2px_0_var(--accent)]">
                  {d.label} <kbd className="font-mono text-micro opacity-80">{d.key}</kbd>
                  {d.id === "votes" && uncast && <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]" title="Not voted yet today" data-testid="votes-hint" />}
                </button>
              ))}
            </nav>
            {drawer && (
              <section id={`drawer-${drawer}`} aria-label={DRAWERS.find((d) => d.id === drawer)!.label} data-testid={`drawer-${drawer}`} className="mt-3">
                {drawer === "week" && <WeekDrawer quarter={p.quarter} pipelines={p.pipelines} objectives={p.objectives} today={dayKey} todayIds={new Set(split.today.map((i) => i.id!))}
                  onPull={(id, text, lane) => void act((l) => l, async () => { await vaultApi.patchItem(id, { day: dayKey }); p.onPlanChanged(); }, `Today: ${text}`,
                    async () => { await vaultApi.patchItem(id, { lane }); })} />}
                {drawer === "log" && <LogDrawer day={dayKey} habits={p.habits} habitsState={p.habitsState} current={p.currentBlock} today={p.today} onHabits={p.onHabits} onToday={p.onToday} />}
                {drawer === "votes" && <VotesDrawer day={dayKey} today={p.today} onToday={p.onToday} />}
              </section>
            )}
          </div>
        </section>
      </div>
      <UndoToast undo={undo} />
    </div>
  );
}

function Pips({ item, stream }: { item: ItemData; stream?: { name: string; color: string } }) {
  const est = readEstimate(item.description);
  const timed = item.start_min !== null && item.end_min !== null && !item.all_day;
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-micro text-[var(--muted-foreground)]">
      {stream && <span className="inline-flex items-center gap-1.5 normal-case"><span className="h-2 w-2 rounded-full" style={{ background: colorVar(stream.color) }} aria-hidden="true" />{stream.name}</span>}
      {item.weight > 0 && <span aria-label={`Weight ${item.weight}`} title={`Weight ${item.weight}`} className="tracking-[0.2em] text-[var(--accent)]">{"●".repeat(item.weight)}<span className="text-[var(--muted-foreground)] opacity-60">{"○".repeat(3 - item.weight)}</span></span>}
      {timed && <span>{hhmm(item.start_min!)}–{hhmm(item.end_min!)}</span>}
      {est !== null && <span>~{formatEstimate(est)}</span>}
      {item.products.map((t) => <span key={t}>#{t}</span>)}
    </span>
  );
}

function EditTitle({ item, onDone, onCancel, big = false }: { item: ItemData; onDone: (item: ItemData, text: string) => void; onCancel: () => void; big?: boolean }) {
  const [text, setText] = useState(item.title);
  const done = useRef(false);
  return (
    <input autoFocus value={text} maxLength={300} aria-label={`Edit: ${item.title}`} onChange={(e) => setText(e.target.value)}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Enter") { e.preventDefault(); done.current = true; onDone(item, text); }
        if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); done.current = true; onCancel(); }
      }}
      onBlur={() => { if (!done.current) onDone(item, text); }}
      className={`min-w-0 flex-1 border-0 border-b border-[var(--control-border)] bg-transparent outline-none ${big ? "font-serif text-[1.5rem] leading-tight" : "py-0.5 text-[0.9375rem]"}`} />
  );
}

function Row({ item, selected, editing, focused, stream, onSelect, onToggle, onEdit, onRename, onCancelEdit, onFocus, onMove, onDelete }: {
  item: ItemData; selected: boolean; editing: boolean; focused: boolean; today: string; stream?: { name: string; color: string };
  onSelect: () => void; onToggle: () => void; onEdit: () => void; onRename: (item: ItemData, text: string) => void; onCancelEdit: () => void;
  onFocus: () => void; onMove: (m: Move) => void; onDelete: () => void;
}) {
  const done = item.status !== "open";
  return (
    <li id={`desk-row-${item.id}`} role="option" aria-selected={selected} data-desk-row={item.id} data-check-row="" data-status={item.status} onClick={onSelect}
      className={`group relative flex items-start gap-3 border-b border-[var(--border)] px-2 py-2.5 ${selected ? "bg-[var(--surface)] shadow-[inset_2px_0_0_var(--accent)]" : "hover:bg-[var(--surface)]"}`}>
      <span className="pt-1"><Checkbox checked={item.done} label={`Done: ${item.title}`} onChange={onToggle} /></span>
      <div className="min-w-0 flex-1">
        {editing
          ? <EditTitle item={item} onDone={onRename} onCancel={onCancelEdit} />
          : <p onDoubleClick={onEdit} className={`break-words text-[0.9375rem] leading-snug ${done ? "text-[var(--muted-foreground)] line-through" : ""}`}>{item.title}{item.status === "skipped" ? " (skipped)" : ""}</p>}
        <div className="mt-0.5"><Pips item={item} stream={stream} /></div>
      </div>
      {!done && (
        <span className={`flex shrink-0 items-center ${selected ? "opacity-100" : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"} max-md:opacity-100`}>
          <button type="button" className={ICON_BTN} aria-label={focused ? `Clear focus: ${item.title}` : `Focus: ${item.title}`} aria-pressed={focused} title="Focus (f)" onClick={(e) => { e.stopPropagation(); onFocus(); }}><Star size={14} aria-hidden="true" /></button>
          <button type="button" className={`${ICON_BTN} max-sm:hidden`} aria-label={`Tomorrow: ${item.title}`} title="Tomorrow (1)" onClick={(e) => { e.stopPropagation(); onMove("tomorrow"); }}><ArrowRight size={14} aria-hidden="true" /></button>
          <button type="button" className={`${ICON_BTN} max-sm:hidden`} aria-label={`This week: ${item.title}`} title="This week (w)" onClick={(e) => { e.stopPropagation(); onMove("week"); }}><CalendarRange size={14} aria-hidden="true" /></button>
          <button type="button" className={`${ICON_BTN} max-sm:hidden`} aria-label={`Someday: ${item.title}`} title="Someday (s)" onClick={(e) => { e.stopPropagation(); onMove("someday"); }}><Archive size={14} aria-hidden="true" /></button>
          <button type="button" className={ICON_BTN} aria-label={`Delete: ${item.title}`} title="Delete (Backspace)" onClick={(e) => { e.stopPropagation(); onDelete(); }}><Trash2 size={14} aria-hidden="true" /></button>
        </span>
      )}
    </li>
  );
}

function WeekDrawer({ quarter, pipelines, objectives, today, todayIds, onPull }: {
  quarter: QuarterData | null; pipelines: PipelinesData | null; objectives: VaultObjectivesData | null; today: string; todayIds: ReadonlySet<number>;
  onPull: (id: number, text: string, lane: "now") => void;
}) {
  const weekly = new Map((objectives?.items ?? []).map((o) => [o.stream, o]));
  const streams = (quarter?.streams ?? []).filter((s) => s.status !== "archived");
  const shown = streams.filter((s) => weekly.get(s.stream)?.text || openNowItems(pipelines, s.stream).length);
  if (!shown.length) return <p className="text-small text-[var(--muted-foreground)]">Nothing in Now this week. Type “… this week @stream” above to add one.</p>;
  return (
    <ul className="grid gap-4">
      {shown.map((s) => {
        const o = weekly.get(s.stream);
        const now = openNowItems(pipelines, s.stream);
        return (
          <li key={s.stream}>
            <p className="flex items-center gap-2"><span className="h-2 w-2 rounded-full" style={{ background: colorVar(s.color) }} aria-hidden="true" />
              <Link href={`/plan?stream=${s.stream}`} className="mono text-[var(--foreground)] hover:underline">{s.name}</Link>
              {quarter && <span className="ml-auto font-mono text-micro text-[var(--muted-foreground)]">Wk {quarter.week_of_quarter}/{quarter.weeks_in_quarter}</span>}</p>
            {o?.text && <p className="mt-1 pl-4 text-small text-[var(--muted-foreground)]">Week goal: <span className={o.done ? "line-through" : "text-[var(--foreground)]"}>{o.text}</span></p>}
            {now.length > 0 && (
              <ul className="mt-1 grid pl-4">
                {now.map((t) => (
                  <li key={t.line} data-week-item={t.line} className="flex items-center gap-2 border-b border-[var(--border)] py-1.5 text-small last:border-b-0"
                    tabIndex={0} onKeyDown={(e) => { if (e.key === "t" && !todayIds.has(t.line)) { e.preventDefault(); e.stopPropagation(); onPull(t.line, t.text, "now"); } }}>
                    <span className="min-w-0 flex-1 break-words">{t.text}</span>
                    {todayIds.has(t.line)
                      ? <span className="mono text-[var(--muted-foreground)]">On today</span>
                      : <button type="button" className={`${QUIET_BTN} min-h-7 px-2`} aria-label={`Today: ${t.text}`} title="Pull onto today (t)" onClick={() => onPull(t.line, t.text, "now")}><Sun size={12} className="mr-1 inline" aria-hidden="true" />Today</button>}
                  </li>
                ))}
              </ul>
            )}
          </li>
        );
      })}
      <li className="text-micro text-[var(--muted-foreground)]">Pulling an item keeps it in its stream&apos;s Now; it also shows on {dayLabel(today, today).toLowerCase()}.</li>
    </ul>
  );
}

function LogDrawer({ day, habits, habitsState, current, today, onHabits, onToday }: {
  day: string; habits: HabitsData | null; habitsState: "loading" | "error" | "ready"; current?: string; today: VaultDayData | null;
  onHabits: (h: HabitsData) => void; onToday: (d: VaultDayData | null) => void;
}) {
  const [log, setLog] = useState<VaultLogEntry[] | null>(null);
  useEffect(() => {
    let live = true;
    vaultApi.log(day).then((l) => { if (live) setLog(l); }).catch(() => { if (live) setLog([]); });
    return () => { live = false; };
  }, [day]);
  return (
    <div className="grid gap-5">
      <div>
        <h3 className="eyebrow mb-1">Today&apos;s log</h3>
        {log === null ? <p role="status" className="text-small text-[var(--muted-foreground)]">Loading…</p>
          : log.length === 0 ? <p className="text-small text-[var(--muted-foreground)]">Nothing logged yet today.</p>
            : <ul className="grid">{log.map((e) => <li key={e.index} className="border-b border-[var(--border)] py-1 text-small last:border-b-0">{e.text}</li>)}</ul>}
      </div>
      <HabitsPanel day={day} current={current} data={habits ?? { today: day, installing_limit: 0, habits: [] }} today={today} onData={onHabits} onVoted={onToday} habitsState={habitsState} />
    </div>
  );
}

function VotesDrawer({ day, today, onToday }: { day: string; today: VaultDayData | null; onToday: (d: VaultDayData | null) => void }) {
  const blocks = useBlocks();
  const [error, setError] = useState<string | null>(null);
  const list = blocks.list.filter((b) => b.counts_for_stars && !b.archived);
  async function vote(block: string, stars: number) {
    setError(null);
    try { onToday((await vaultApi.setVote(day, block, stars)).day); } catch (err) { setError(err instanceof Error ? err.message : "Could not save"); }
  }
  if (!list.length) return <p className="text-small text-[var(--muted-foreground)]">No blocks count for stars. Set them in Settings.</p>;
  return (
    <div>
      <p className="mb-2 text-small text-[var(--muted-foreground)]">How did each block go today? Tap the level you have to clear it.</p>
      {error && <p role="alert" className="mb-2 text-small text-[var(--destructive)]">{error}</p>}
      <ul className="grid">
        {list.map((b) => {
          const have = today?.blocks[b.key] ?? 0;
          return (
            <li key={b.key} className="flex items-center gap-3 border-b border-[var(--border)] py-1.5 last:border-b-0">
              <span className="h-2 w-2 rounded-full" style={{ background: blocks.color(b.key) }} aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate text-small">{b.label}</span>
              <span role="group" aria-label={`Stars for ${b.label}`} className="flex">
                {[1, 2, 3].map((n) => (
                  <button key={n} type="button" aria-pressed={have >= n} aria-label={`${n} star${n > 1 ? "s" : ""} for ${b.label}`} onClick={() => void vote(b.key, have === n ? 0 : n)}
                    className="grid h-8 w-8 place-items-center text-[var(--muted-foreground)] hover:text-[var(--foreground)] aria-pressed:text-[var(--accent)]">
                    <Star size={15} aria-hidden="true" fill={have >= n ? "currentColor" : "none"} />
                  </button>
                ))}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

