"use client";

import { Fragment, useEffect, useState } from "react";
import { Plus } from "lucide-react";
import { PageSlot } from "@/components/page-slot";
import { Checkbox } from "@/components/routine/checkbox";
import { LaneBoard, LaneHandlers, Sel, noteKey } from "@/components/planner/lane-board";
import { StreamGoals, link, pill } from "@/components/planner/stream-goals";
import { ItemCard, NoteCard } from "@/components/planner/work-card";
import { GoalCard } from "@/components/planner/goal-card";
import { goalQuarters, selKey } from "@/lib/goal-ops";
import { OneThingMatrix } from "@/components/planner/onething-matrix";
import { quarterWindow } from "@/lib/onething-matrix";
import {
  COLUMNS, Column, Layout, ProductFilter, boardColumns, dominoFirst, goalProgress, matchesProduct, ordered, productCounts, productOf,
  productSections, quickAdd, somedayNotes,
} from "@/lib/onething";
import { isOpenBlocker } from "@/lib/plan-model";
import { GoalRef, LabelFilter, columnOf, goalIndex, isLate, labelOf, monthText, monthsOfQuarter, quarterText } from "@/lib/plan-v2";
import { laterGoal } from "@/lib/plan-assembly";
import { nextQuarter, quarterTabs, tabLabel } from "@/lib/plan-v3";
import { StreamMeta } from "@/lib/streams";
import { vaultApi } from "@/lib/vault-api";
import { NotebookEntryData, NotebooksData, PipelineItemData, PipelinesData, ProductData, QuarterData } from "@/lib/vault-types";

type Run = (action: () => Promise<unknown>) => Promise<boolean>;

/** A task that was just added from the capture line: its column opens in that stream so the new row is not behind "+N more". */
export interface Reveal { stream: string; column: Column; product?: string | null; seq: number }

const LAYOUT_KEY = "niyyah-plan-layout";
/** The detail panel: sticky beside the sections from lg up, a right sheet over them below. */
const PANEL = "grid min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-4 border-[var(--border)] bg-[var(--surface)] p-4 "
  + "max-lg:fixed max-lg:bottom-0 max-lg:right-0 max-lg:top-11 max-lg:z-40 max-lg:w-[min(92vw,420px)] max-lg:overflow-y-auto max-lg:border-l max-lg:shadow-xl "
  + "lg:sticky lg:top-11 lg:max-h-[calc(100dvh-2.75rem)] lg:self-start lg:overflow-y-auto lg:border-l";
const sel_ = "mono min-h-8 min-w-0 max-w-full rounded-md border border-[var(--rule)] bg-[var(--background)] px-1.5 text-[var(--foreground)]";

interface Props {
  streams: StreamMeta[];
  quarter: QuarterData;
  pipelines: PipelinesData;
  notebooks: NotebooksData | null;
  today: string;
  tz?: string;
  /** The stream the page is narrowed to (also steers the capture bar), or null for all. */
  block: string | null;
  onBlock: (id: string | null) => void;
  /** The stream editor, when it is open. */
  editor: React.ReactNode;
  onEdit: (id: string) => void;
  onAddBlock: () => void;
  busy: boolean;
  run: Run;
  message: string;
  reveal?: Reveal | null;
  /** A banner domino click: select this item. */
  pick?: { stream: string; line: number; seq: number } | null;
  /** N: write a new task into this column (the page points the capture line there). */
  onAdd: (column: Column) => void;
  /** Turn a task into a habit (the task is deleted). */
  makeHabit: (stream: string, item: PipelineItemData) => Promise<number | null>;
  /** Convert a pipeline task into an open blocker and delete the task; returns the new blocker key. */
  makeBlocker: (stream: string, item: PipelineItemData) => Promise<string | null>;
  /** Convert a notebook blocker into a pipeline task and remove the blocker; returns the new task id. */
  blockerToTask: (stream: string, entry: NotebookEntryData, lane?: "now" | "next" | "backlog") => Promise<number | null>;
  /** The ONE Thing Matrix (default) or the stream cards. */
  mode?: "matrix" | "cards";
}

/** The ONE Thing Plan: the Matrix (Stream | Someday | Next | Now) or a spacious card section per stream (header, quarter goals by product,
 * Now · Next · Someday); Done as its own view. */
export function PlanBoard({ streams, quarter, pipelines, notebooks, today, tz, block, onBlock, editor, onEdit, onAddBlock, busy, run, message, reveal = null, pick = null, onAdd, makeHabit, makeBlocker, blockerToTask, mode = "matrix" }: Props) {
  const [view, setView] = useState<"plan" | "done">("plan");
  const [label, setLabel] = useState<LabelFilter>("all");
  const [sel, setSel] = useState<Sel>(null);
  const [layout, setLayout] = useState<Record<string, Layout>>({});
  const [product, setProduct] = useState<Record<string, ProductFilter>>({});
  const [focus, setFocus] = useState<Record<string, string | null>>({});
  const [openQ, setOpenQ] = useState<Record<string, string>>({});
  const [extraQ, setExtraQ] = useState<string[]>([]);
  const [showProducts, setShowProducts] = useState<Record<string, boolean>>({});
  const [addCol, setAddCol] = useState<Column>("someday");
  const [seenPick, setSeenPick] = useState(0);
  if (pick && pick.seq !== seenPick) {
    setSeenPick(pick.seq);
    setSel({ kind: "item", stream: pick.stream, line: pick.line });
  }

  // The layout per stream survives a reload (Flat or By product).
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? "{}");
      // eslint-disable-next-line react-hooks/set-state-in-effect -- read once from storage after mount (no SSR mismatch)
      if (saved && typeof saved === "object") setLayout(saved);
    } catch { /* default Flat */ }
  }, []);
  function saveLayout(next: Record<string, Layout>) {
    setLayout(next);
    try { localStorage.setItem(LAYOUT_KEY, JSON.stringify(next)); } catch { /* still applies for this visit */ }
  }

  const months = monthsOfQuarter(quarter.quarter);
  const week = pipelines.week;
  const current = quarter.quarter;
  const tabs = quarterTabs(current, pipelines.quarters, extraQ);
  const pipeOf = (id: string) => pipelines.streams.find((s) => s.stream === id);
  const itemsOf = (id: string): PipelineItemData[] => pipeOf(id)?.items ?? [];
  const notesOf = (id: string): NotebookEntryData[] => notebooks?.streams.find((n) => n.stream === id)?.entries ?? [];
  const productsOf = (id: string): ProductData[] => pipeOf(id)?.products ?? [];
  const linesOf = (id: string, q: string) =>
    q === current ? quarter.streams.find((s) => s.stream === id)?.goal_checklist ?? [] : pipeOf(id)?.quarter_goals?.find((x) => x.quarter === q)?.goals ?? [];
  const goalsOf = (id: string): GoalRef[] => {
    const base = goalIndex(linesOf(id, current), current, pipeOf(id)?.ended_goals);
    const later = (pipeOf(id)?.quarter_goals ?? []).filter((x) => x.quarter > current)
      .flatMap((x) => x.goals.map((g) => ({ id: g.id, text: g.text, quarter: x.quarter, ended: false })))
      .filter((g) => !base.some((b) => b.id === g.id));
    return [...base.filter((g) => !g.ended), ...later, ...base.filter((g) => g.ended)];
  };
  const visible = streams.filter((s) => !block || s.id === block);
  const all = pipelines.streams.flatMap((s) => (!block || s.stream === block ? s.items : []));
  const doneItems = all.filter((i) => columnOf(i) === null);
  const lateN = all.filter((i) => isLate(i, today)).length;
  const anyFocus = visible.some((s) => focus[s.id]);

  const setDone = (stream: string, item: PipelineItemData) => run(() => vaultApi.movePipelineItem(stream, item, columnOf(item) === null ? "next" : "done"));

  /** The handlers one stream's boards share. */
  function handlers(s: StreamMeta): LaneHandlers {
    const prod = product[s.id] ?? "all";
    const goal = focus[s.id] ?? null;
    return {
      busy, week, today, tz, sel, quarter: current,
      onSelect: setSel,
      done: (item) => void setDone(s.id, item),
      move: (item, col) => void run(() => vaultApi.movePipelineItem(s.id, item, col === "someday" ? "backlog" : col)),
      today_: (item) => void run(() => vaultApi.patchItem(item.line, { day: today })),
      domino: s.weekly ? (item) => void run(() => vaultApi.focusPipelineItem(s.id, item)) : null,
      label: (item, month) => void run(() => vaultApi.setPipelineLabel(s.id, item, { month })),
      reorder: (item, neighbour, direction) => {
        const lane = itemsOf(s.id).filter((i) => columnOf(i) === columnOf(item));
        const steps = Math.abs(lane.indexOf(item) - lane.indexOf(neighbour));
        void run(async () => { for (let i = 0; i < steps; i++) await vaultApi.reorderPipelineItem(s.id, item, direction); });
      },
      // A new task inherits the stream, the picked product and the focused goal.
      add: (col, text) => run(async () => {
        const made = await vaultApi.addItem(quickAdd(s.id, col, prod, text, productsOf(s.id)));
        if (goal) await vaultApi.setPipelineGoal(s.id, { line: made.id, hash: "" } as PipelineItemData, goal);
      }),
      blockerToTask: (entry, lane = "next") => {
        void blockerToTask(s.id, entry, lane).then((itemId) => {
          if (itemId !== null && sel?.kind === "note" && sel.stream === s.id && sel.key === noteKey(entry)) {
            setSel({ kind: "item", stream: s.id, line: itemId });
          }
        });
      },
      taskToBlocker: (item) => {
        void makeBlocker(s.id, item).then((key) => {
          if (key !== null && sel?.kind === "item" && sel.stream === s.id && sel.line === item.line) {
            setSel({ kind: "note", stream: s.id, key });
          }
        });
      },
    };
  }

  function lanesOf(id: string): Record<Column, PipelineItemData[]> {
    return boardColumns(itemsOf(id), { products: productsOf(id), product: "all", goal: null, label: "all", today });
  }

  function streamSection(s: StreamMeta) {
    const items = itemsOf(s.id);
    const products = productsOf(s.id);
    const entries = notesOf(s.id);
    const prod = product[s.id] ?? "all";
    const goal = focus[s.id] ?? null;
    // B-178: a future quarter tab shows only when it holds an open goal (or was opened here); "+" opens the next one.
    const queuedQ = new Set(items.flatMap((i) => laterGoal(i)?.quarter ?? []));
    const shownTabs = tabs.tabs.filter((q) => q === current || q === openQ[s.id] || extraQ.includes(q) || queuedQ.has(q) || linesOf(s.id, q).some((g) => !g.done));
    const plusQ = nextQuarter(shownTabs[shownTabs.length - 1]);
    const shownQ = openQ[s.id] && tabs.tabs.includes(openQ[s.id]) ? openQ[s.id] : current;
    const lines = linesOf(s.id, shownQ);
    const progress = goalProgress(lines);
    const nowN = items.filter((i) => columnOf(i) === "now").length;
    const stuck = entries.filter(isOpenBlocker);
    const counts = productCounts(items, products);
    const mode = products.length ? layout[s.id] ?? "flat" : "flat";
    const goals = goalsOf(s.id);
    const lanes = lanesOf(s.id);
    const h = handlers(s);
    const { blockers, notes } = somedayNotes(entries);
    const plain = label === "all" && !goal && prod === "all";
    const filtered = (p: ProductFilter) => {
      const cols = boardColumns(items, { products, product: p, goal, label, today });
      // A queued quarter goal lives in the goals' Later / Backlog, not among the Someday tasks.
      return { ...cols, now: dominoFirst(cols.now, week), someday: cols.someday.filter((i) => !laterGoal(i)) };
    };
    const pills: [ProductFilter, string][] = [["all", "All"], ...ordered(products).map((p): [ProductFilter, string] => [p.slug, p.name]), ...(products.length ? [["none", "Unassigned"] as [ProductFilter, string]] : [])];

    return (
      <section key={s.id} data-block={s.id} aria-label={s.label} className="border-t border-[var(--border)] px-4 py-5 first:border-t-0 sm:px-5">
        <header className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <span className="h-3 w-3 shrink-0 rounded-full" style={{ background: s.color }} aria-hidden="true" />
          <h3 className="font-serif text-[1.3rem] font-medium leading-tight">{s.label}</h3>
          <span role="group" aria-label={`Quarter of ${s.label}`} className="flex flex-wrap gap-1">
            {shownTabs.map((q) => <button key={q} type="button" aria-pressed={shownQ === q} onClick={() => setOpenQ({ ...openQ, [s.id]: q })} className={pill}>{tabLabel(q, current)}</button>)}
            <button type="button" aria-label={`Add quarter ${quarterText(plusQ)}`} title={`Open ${quarterText(plusQ)}`}
              onClick={() => { setExtraQ([...extraQ, plusQ]); setOpenQ({ ...openQ, [s.id]: plusQ }); }} className={pill}>+</button>
          </span>
          <span className="mono inline-flex items-center gap-1.5 text-[var(--muted-foreground)]" title={`${quarterText(shownQ)} goals reached`}>
            goals <b className="font-medium tabular-nums text-[var(--foreground)]">{progress.done}/{progress.total}</b>
            <span className="relative inline-block h-1.5 w-16 overflow-hidden rounded-full bg-[var(--muted)]" aria-hidden="true">
              <span className="absolute inset-y-0 left-0 rounded-full bg-[var(--accent)]" style={{ width: `${progress.pct}%` }} />
            </span>
          </span>
          <span className={`mono ${nowN > pipelines.now_limit ? "text-[var(--warn)]" : "text-[var(--muted-foreground)]"}`} title="Now items / the Now limit">Now {nowN}/{pipelines.now_limit}</span>
          {stuck.length > 0 && (
            <button type="button" onClick={() => setSel({ kind: "note", stream: s.id, key: noteKey(stuck[0]) })} aria-label={`${stuck.length} blocked in ${s.label}`}
              className="mono rounded-full bg-[var(--warn-light)] px-2 text-[var(--destructive)] hover:underline">⚠ blocked {stuck.length}</button>
          )}
          <span className="ml-auto flex items-center gap-3">
            {products.length > 0 && (
              <span role="group" aria-label={`Layout of ${s.label}`} className="flex gap-1">
                <button type="button" aria-pressed={mode === "flat"} onClick={() => saveLayout({ ...layout, [s.id]: "flat" })} className={pill}>Flat</button>
                <button type="button" aria-pressed={mode === "product"} onClick={() => saveLayout({ ...layout, [s.id]: "product" })} className={pill}>By product</button>
              </span>
            )}
            <button type="button" onClick={() => onEdit(s.id)} aria-label={`Edit ${s.label}`} className={link}>Edit</button>
          </span>
        </header>

        {(products.length > 0 || goal) && (
          <div role="group" aria-label={`Products in ${s.label}`} className="mt-2.5 flex flex-wrap items-center gap-1.5">
            {products.length > 0 && pills.map(([slug, name]) => (
              <button key={slug} type="button" aria-pressed={prod === slug} data-product-pill={slug} onClick={() => setProduct({ ...product, [s.id]: slug })} className={pill}>
                {name} <span className="tabular-nums opacity-70">{counts[slug] ?? 0}</span>
              </button>
            ))}
            {products.length > 0 && <button type="button" className={pill} aria-label={`Add a product to ${s.label}`} onClick={() => setShowProducts({ ...showProducts, [s.id]: true })}><Plus size={11} aria-hidden="true" />Product</button>}
            {goal && <button type="button" aria-pressed="true" className={pill} onClick={() => setFocus({ ...focus, [s.id]: null })}>One goal ×</button>}
          </div>
        )}

        <div className="mt-4">
          <StreamGoals stream={s} quarter={shownQ} currentQuarter={current} lines={lines} products={products} items={items} product={prod}
            focus={goal} onFocus={(id) => setFocus({ ...focus, [s.id]: id })} showProducts={!!showProducts[s.id]} onShowProducts={(o) => setShowProducts({ ...showProducts, [s.id]: o })}
            onSelect={(id) => setSel({ kind: "goal", stream: s.id, quarter: shownQ, id })} selected={sel?.kind === "goal" && sel.stream === s.id ? sel.id : null}
            busy={busy} run={run} />
        </div>

        <div className="mt-4">
          {mode === "flat" ? (
            <LaneBoard key={`${s.id}:${reveal?.stream === s.id ? reveal.seq : 0}`} stream={s} columns={filtered(prod)} lanes={lanes} blockers={matchesProduct(null, prod) || prod === "all" ? blockers : []}
              notes={prod === "all" || prod === "none" ? notes : []} entries={entries} goals={goals} products={products} plain={plain} scope={s.id}
              openCol={reveal?.stream === s.id ? reveal.column : null} h={h} />
          ) : (
            <div className="grid gap-4">
              {productSections(products).filter((p) => matchesProduct(p.slug === "none" ? null : p.slug, prod)).map((p) => {
                const cols = filtered(p.slug);
                const pGoals = lines.filter((l) => (p.slug === "none" ? !products.some((x) => x.slug === l.product) : l.product === p.slug));
                const empty = !COLUMNS.some((c) => cols[c].length) && !pGoals.length && (p.slug !== "none" || (!blockers.length && !notes.length));
                if (empty) return null;
                return (
                  <div key={p.slug} data-product-board={p.slug} className="rounded-xl border border-[var(--border)] p-3">
                    <p className="mb-2 flex flex-wrap items-baseline gap-x-3 text-small">
                      <b className="font-semibold">{p.name}</b>
                      <span className="mono text-[var(--muted-foreground)]">goals {goalProgress(pGoals).done}/{pGoals.length}</span>
                      {pGoals.slice(0, 3).map((g) => <span key={g.id} className={`text-xs ${g.done ? "text-[var(--muted-foreground)] line-through" : "text-[var(--muted-foreground)]"}`}>◦ {g.text}</span>)}
                    </p>
                    <LaneBoard stream={s} columns={cols} lanes={lanes} blockers={p.slug === "none" ? blockers : []} notes={p.slug === "none" ? notes : []} entries={entries}
                      goals={goals} products={products} plain={plain && p.slug === "none" && !products.length} scope={`${s.id}:${p.slug}`} compact
                      h={{ ...h, add: (col, text) => run(async () => {
                        const made = await vaultApi.addItem(quickAdd(s.id, col, p.slug, text, products));
                        if (goal) await vaultApi.setPipelineGoal(s.id, { line: made.id, hash: "" } as PipelineItemData, goal);
                      }) }} />
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>
    );
  }

  // The keys of the work list: J and K move down and up the tasks on screen, X ticks, S makes the small domino, / goes to the capture bar.
  // 1 2 3 pick the first task of Now, Next, Someday; N writes a new task (capture line) in the column last pointed at.
  // This listener runs in the bubble phase on purpose: the layout's "g s" must see its second key first.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const t = e.target as HTMLElement | null;
      if (!t || e.metaKey || e.ctrlKey || e.altKey || view !== "plan") return;
      if (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName) || t.closest("[role=menu]") || t.closest("[data-shortcut-help]")) return;
      if (e.key === "/") { e.preventDefault(); document.getElementById("plan-capture")?.focus(); return; }
      if (e.key === "n") { e.preventDefault(); onAdd(addCol); return; }
      const col = ({ "1": "now", "2": "next", "3": "someday" } as Record<string, Column | undefined>)[e.key];
      if (col) {
        setAddCol(col);
        const first = document.querySelector<HTMLElement>(`[data-col="${col}"] [data-task]`);
        if (first) setSel({ kind: "item", stream: first.dataset.stream ?? "", line: Number(first.dataset.task) });
        return;
      }
      const rows = [...document.querySelectorAll<HTMLElement>("[data-task]")].map((el) => ({ stream: el.dataset.stream ?? "", line: Number(el.dataset.task) }));
      const at = sel?.kind === "item" ? rows.findIndex((r) => r.stream === sel.stream && r.line === sel.line) : -1;
      const go = (r?: { stream: string; line: number }) => r && setSel({ kind: "item", stream: r.stream, line: r.line });
      if (e.key === "j") go(rows[at + 1]);
      else if (e.key === "k") go(rows[at - 1]);
      else if (sel?.kind === "item") {
        const item = itemsOf(sel.stream).find((i) => i.line === sel.line);
        if (!item) return;
        if (e.key === "x") void setDone(sel.stream, item);
        else if (e.key === "s" && streams.find((m) => m.id === sel.stream)?.weekly) void run(() => vaultApi.focusPipelineItem(sel.stream, item));
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });

  const selected = (() => {
    if (!sel) return null;
    const meta = streams.find((s) => s.id === sel.stream);
    if (!meta) return null;
    if (sel.kind === "item") {
      const item = itemsOf(sel.stream).find((i) => i.line === sel.line);
      return item ? { meta, item, entry: null, goal: null } : null;
    }
    if (sel.kind === "goal") {
      // The quarter it was clicked in, else wherever it lives now (a move lands before the selection follows it).
      const qs = [sel.quarter, ...goalQuarters(current, pipelines.quarters).filter((q) => q !== sel.quarter)];
      for (const q of qs) {
        const goal = linesOf(sel.stream, q).find((g) => g.id === sel.id);
        if (goal) return { meta, item: null, entry: null, goal: { quarter: q, line: goal } };
      }
      return null;
    }
    const entry = notesOf(sel.stream).find((e) => noteKey(e) === sel.key);
    return entry ? { meta, item: null, entry, goal: null } : null;
  })();
  const shownKey = selected?.goal && sel ? selKey({ kind: "goal", stream: selected.meta.id, quarter: selected.goal.quarter, id: selected.goal.line.id }) : selKey(sel);

  const labelOptions: [string, string][] = [["all", "All"], ...months.map((m): [string, string] => [m, monthText(m)]), ["none", "No label"], ...(lateN || label === "late" ? [["late", `Late ${lateN}`] as [string, string]] : [])];
  const allProductMode = visible.filter((s) => productsOf(s.id).length).every((s) => layout[s.id] === "product");
  const controls = (
    <div className="flex min-w-0 items-center gap-2 max-xl:border-b max-xl:border-[var(--border)] max-xl:px-4 max-xl:py-2" data-testid="plan-controls">
      {view === "plan" ? (
        <label className="flex min-w-0 items-center gap-1 text-[var(--muted-foreground)] max-xl:flex-1">
          <span className="mono max-md:sr-only">Label</span>
          <select aria-label="Label" value={label} onChange={(e) => setLabel(e.target.value)} className={`${sel_} ${label === "late" ? "text-[var(--destructive)]" : ""}`}>
            {labelOptions.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </label>
      ) : <span className="mono text-[var(--muted-foreground)]">Done · {doneItems.length}</span>}
      <label className="flex min-w-0 items-center gap-1 text-[var(--muted-foreground)] max-xl:flex-1">
        <span className="mono max-md:sr-only">Stream</span>
        <select aria-label="Block" value={block ?? ""} onChange={(e) => onBlock(e.target.value || null)} className={sel_}>
          <option value="">All streams</option>
          {streams.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
        </select>
      </label>
      {view === "plan" && mode === "cards" && visible.some((s) => productsOf(s.id).length) && (
        <button type="button" aria-pressed={allProductMode} title="Group every stream's board by product"
          onClick={() => saveLayout(Object.fromEntries(visible.map((s) => [s.id, allProductMode ? "flat" : "product"])))} className={`${pill} min-h-8 shrink-0`}>By product</button>
      )}
      <button type="button" onClick={onAddBlock} aria-label="Add a block" title="Add a stream" className={`${pill} min-h-8 shrink-0`}><Plus size={11} aria-hidden="true" /><span className="max-xl:sr-only">Stream</span></button>
      {anyFocus && view === "plan" && mode === "cards" && <button type="button" aria-pressed="true" onClick={() => setFocus({})} className={`${pill} min-h-8 shrink-0`}>One goal ×</button>}
      <button type="button" aria-pressed={view === "done"} onClick={() => { setView(view === "done" ? "plan" : "done"); setSel(null); requestAnimationFrame(() => document.getElementById("plan-work")?.scrollIntoView({ block: "start" })); }} className={`${pill} min-h-8 shrink-0`}>
        {view === "done" ? "Back to Plan" : `Done ${doneItems.length}`}
      </button>
    </div>
  );

  return (
    <div>
      {/* PO-1: the header holds the controls only from 1280 up; at 1024 the 8 nav tabs leave the selects too little room (clipped values). */}
      <PageSlot minPx={1280}>{controls}</PageSlot>
      {editor && <div className="border-b border-[var(--border)] p-4">{editor}</div>}

      <div className={`grid ${selected ? "lg:grid-cols-[minmax(0,1fr)_23rem]" : ""}`}>
        <div className="min-w-0" data-testid="plan-scroll">
          {view === "plan" && mode === "matrix" ? (
            <OneThingMatrix streams={visible} quarter={quarter} pipelines={pipelines} notebooks={notebooks} today={today} tz={tz} label={label} busy={busy} run={run}
              sel={sel} reveal={reveal} pick={pick} onSelect={setSel} onDone={(stream, item) => void setDone(stream, item)}
              onBlockerToTask={(stream, entry, lane = "next") => {
                void blockerToTask(stream, entry, lane).then((itemId) => {
                  if (itemId !== null && sel?.kind === "note" && sel.stream === stream && sel.key === noteKey(entry)) {
                    setSel({ kind: "item", stream, line: itemId });
                  }
                });
              }}
              onTaskToBlocker={(stream, item) => {
                void makeBlocker(stream, item).then((key) => {
                  if (key !== null && sel?.kind === "item" && sel.stream === stream && sel.line === item.line) {
                    setSel({ kind: "note", stream, key });
                  }
                });
              }}
              onEdit={(id) => { onEdit(id); requestAnimationFrame(() => document.getElementById("plan-work")?.scrollIntoView({ block: "start" })); }} />
          ) : view === "plan" ? (
            <div aria-label="Streams" data-testid="plan-streams">
              {visible.map(streamSection)}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table aria-label="Done" className="w-full min-w-[40rem] table-fixed border-collapse text-small">
                <colgroup><col /><col className="w-[11rem]" /><col className="w-[30%]" /><col className="w-[7rem]" /></colgroup>
                <thead>
                  <tr className="border-b border-[var(--border)]">
                    {["Item", "Stream", "Goal", "Label"].map((h, n) => <th key={h} scope="col" className={`mono px-3 py-2 text-left font-medium text-[var(--muted-foreground)] ${n ? "border-l border-[var(--border)]" : ""}`}>{h}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {visible.flatMap((s) => itemsOf(s.id).filter((i) => columnOf(i) === null).map((i) => {
                    const g = goalsOf(s.id).find((x) => x.id === i.goal_ref);
                    const p = productsOf(s.id).find((x) => x.slug === productOf(i, productsOf(s.id)));
                    return (
                      <tr key={i.line} data-done-task={i.line} className="border-b border-[var(--border)]">
                        <td className="px-3 py-1">
                          <div className="flex items-center gap-1.5">
                            <Checkbox checked disabled={busy} label={`Reopen: ${i.text}`} onChange={() => void setDone(s.id, i)} />
                            <span className="min-w-0 text-[var(--muted-foreground)] line-through">{i.text}</span>
                          </div>
                        </td>
                        <td className="border-l border-[var(--border)] px-3 py-1"><span className="mr-1.5 inline-block h-2 w-2 rounded-full" style={{ background: s.color }} aria-hidden="true" />{s.label}{p ? <span className="text-[var(--muted-foreground)]"> · {p.name}</span> : null}</td>
                        <td className="border-l border-[var(--border)] px-3 py-1 text-[var(--muted-foreground)]">{g ? g.text : "·"}</td>
                        <td className="mono border-l border-[var(--border)] px-3 py-1 text-[var(--muted-foreground)]">{labelOf(i)?.text ?? "·"}</td>
                      </tr>
                    );
                  }))}
                  {doneItems.length === 0 && <tr><td colSpan={4} className="px-3 py-6 text-[var(--muted-foreground)]">Nothing done yet.</td></tr>}
                </tbody>
              </table>
            </div>
          )}
          <p className="mono flex flex-wrap gap-x-5 gap-y-1 border-t border-[var(--border)] px-4 py-2.5 text-[var(--muted-foreground)]">
            <span>J K move</span><span>X done</span><span>S small domino</span><span>/ capture</span><span>1 2 3 column</span><span>N new</span><span>? keys</span>
            {message && <span role="status" className="text-[var(--accent)]">{message}</span>}
          </p>
        </div>

        {selected && (
          <aside aria-label={selected.goal ? "Goal" : "Item"} aria-live="polite" className={PANEL} data-inspector={shownKey}>
            <button type="button" onClick={() => setSel(null)} className={`${link} justify-self-end max-lg:sticky max-lg:top-0 max-lg:z-10 max-lg:bg-[var(--surface)] max-lg:py-1`}>Close</button>
            {/* Keyed by the selection: a click on another goal, item or note remounts the card, so no draft of the last one stays. */}
            <Fragment key={shownKey}>
            {selected.goal ? (
              <GoalCard meta={selected.meta} goal={selected.goal.line} quarter={selected.goal.quarter} currentQuarter={current}
                quarters={quarterWindow(current)} linesOf={(q) => linesOf(selected.meta.id, q)} products={productsOf(selected.meta.id)}
                items={itemsOf(selected.meta.id)} today={today} busy={busy} run={run}
                onMoved={(q) => setSel({ kind: "goal", stream: selected.meta.id, quarter: q, id: selected.goal!.line.id })}
                onDemoted={(itemId) => setSel({ kind: "item", stream: selected.meta.id, line: itemId })}
                onOpenItem={(line) => setSel({ kind: "item", stream: selected.meta.id, line })} onDeleted={() => setSel(null)} />
            ) : selected.item ? (
              <ItemCard key={`${selected.item.line}:${selected.item.hash}`} row={{ type: "item", key: String(selected.item.line), stream: selected.meta.id, item: selected.item }} meta={selected.meta}
                months={months} goals={goalsOf(selected.meta.id).filter((g) => !g.ended || g.id === selected.item.goal_ref)}
                blockers={notesOf(selected.meta.id).filter((e) => e.kind === "blocker")} week={week} busy={busy} run={run}
                products={productsOf(selected.meta.id)}
                onMakeHabit={async (item) => { const id = await makeHabit(selected.meta.id, item); if (id !== null) setSel(null); }}
                onMakeBlocker={async (item) => { const key = await makeBlocker(selected.meta.id, item); if (key !== null) setSel({ kind: "note", stream: selected.meta.id, key }); }} />
            ) : selected.entry && (
              <NoteCard key={selected.entry.id ?? selected.entry.line} row={{ type: "note", key: String(selected.entry.line), stream: selected.meta.id, entry: selected.entry }} meta={selected.meta} busy={busy} run={run}
                onToTask={async (entry, lane) => { const id = await blockerToTask(selected.meta.id, entry, lane); if (id !== null) setSel({ kind: "item", stream: selected.meta.id, line: id }); }} />
            )}
            </Fragment>
          </aside>
        )}
      </div>
    </div>
  );
}
