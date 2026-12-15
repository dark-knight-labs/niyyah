"use client";

import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Checkbox } from "@/components/routine/checkbox";
import { CaptureLine, Sel, noteKey } from "@/components/planner/lane-board";
import { AssemblyTray } from "@/components/planner/assembly-tray";
import { CompactAccordionLedger } from "@/components/planner/matrix-accordion";
import { CompactStreamLedger } from "@/components/planner/matrix-compact";
import { NestedWork } from "@/components/planner/nested-work";
import { QuarterBadgePicker } from "@/components/planner/quarter-picker";
import { QuarterSlot, QueuedGoalList } from "@/components/planner/quarter-slot";
import { usePref } from "@/hooks/use-pref";
import { asLines } from "@/lib/goal-ops";
import { extraTags, splitTags } from "@/lib/inline-tags";
import { ordered } from "@/lib/onething";
import { LabelFilter, columnOf, nestedCount, weekText } from "@/lib/plan-v2";
import { deleteWarning } from "@/lib/plan-v3";
import { demotedGoalId, pullHint, quarterSlot, shouldAutoExpandNested, splitStage, type QueuedGoal } from "@/lib/plan-assembly";
import {
  addQuarterGoal, demoteGoalToLater, moveQuarterGoal, promoteLaterToQuarter, saveWithout, shiftTask, switchQueuedGoal, tickGoal as tickGoalWrite,
} from "@/lib/plan-assembly-writes";
import {
  DEFAULT_MATRIX_VARIANT, LATER, MATRIX_DENSITY_KEY, MATRIX_VARIANTS, MATRIX_VARIANT_KEY, MatrixDensity, MatrixRow,
  MatrixVariant, doneGoals, groupByMonth, matrixQuarters, matrixRows, monthTag, parseMatrixDensity, parseMonthPrefix,
  pickRowKey, quarterTag, quarterWindow, reorderProductIds, resolveMatrixVariant, revealRowKey, rowCounts, rowProducts,
  shownQuarters, somedayChoices,
} from "@/lib/onething-matrix";
import { StreamMeta } from "@/lib/streams";
import { vaultApi } from "@/lib/vault-api";
import {
  ChecklistItemData, ItemCreate, NotebookEntryData, NotebooksData, PipelineItemData, PipelinesData, ProductData, QuarterData,
} from "@/lib/vault-types";

type Run = (action: () => Promise<unknown>) => Promise<boolean>;

/** B-167: a new key, so every device starts on the new default (empty quarters hidden). "all" = Show empty quarters. */
const QUARTERS_KEY = "niy-plan-matrix-quarters-v2";
const op = "mono inline-flex min-h-5 shrink-0 items-center px-1 text-[10px] text-[var(--muted-foreground)] hover:text-[var(--accent)] disabled:opacity-40";
/**
 * Row actions show on hover or keyboard focus, as a small bar floating just above the row's right end: they take no width and never
 * cover the title, so the title keeps the whole row and a click on it always opens it (PO-1). Hidden, the bar takes no clicks; keyboard
 * focus (not a mouse click) keeps it up.
 * Touch widths have no hover: there they sit in the row, always shown.
 */
const ops = "pointer-events-none absolute bottom-full right-0 z-20 flex shrink-0 items-center border border-[var(--rule)] bg-[var(--surface)] opacity-0 transition-opacity group-hover/row:pointer-events-auto group-hover/row:opacity-100 group-has-[:focus-visible]/row:pointer-events-auto group-has-[:focus-visible]/row:opacity-100 max-md:pointer-events-auto max-md:static max-md:border-0 max-md:bg-transparent max-md:opacity-100";
const row1 = "group/row relative flex min-h-6 min-w-0 items-center gap-1.5 px-1";
const picked1 = "outline outline-2 outline-offset-[-2px] outline-[var(--accent)]";
const lab = "mono w-14 shrink-0 text-[10px] tabular-nums";
const nextLab = "mono w-10 shrink-0 text-[10px] tabular-nums";
const field = "min-w-0 flex-1 border-0 border-b border-[var(--accent)] bg-transparent px-1 py-0.5 text-xs outline-none";
const tool = "mono inline-flex min-h-7 items-center border border-[var(--rule)] bg-[var(--surface)] px-2 text-[var(--muted-foreground)] hover:text-[var(--foreground)] aria-pressed:border-[var(--foreground)] aria-pressed:bg-[var(--foreground)] aria-pressed:text-[var(--background)]";
/** The one whisper-quiet + of a cell: faint until the cell is hovered or it has focus. */
const plus = "mono absolute right-1.5 top-1.5 grid h-5 w-5 place-items-center rounded text-[var(--muted-foreground)] opacity-25 transition-opacity hover:bg-[var(--muted)] hover:text-[var(--accent)] hover:opacity-100 focus-visible:opacity-100 group-hover/cell:opacity-70 max-md:opacity-70";

/** Text with its #tags drawn as quiet pills (any script), then any extra tags the item carries. */
export function TagText({ text, tags = [] }: { text: string; tags?: string[] }) {
  return (
    <>
      {splitTags(text).map((p, n) => (p.tag
        ? <span key={n} data-tag={p.text.slice(1)} className="mx-0.5 whitespace-nowrap rounded-sm bg-[var(--muted)] px-1 font-mono text-[10px] normal-case tracking-normal text-[var(--muted-foreground)]">{p.text}</span>
        : <span key={n}>{p.text}</span>))}
      {tags.map((t) => <span key={`x-${t}`} data-tag={t} className="ml-1 whitespace-nowrap rounded-sm bg-[var(--muted)] px-1 font-mono text-[10px] normal-case tracking-normal text-[var(--muted-foreground)]">#{t}</span>)}
    </>
  );
}

/** A single-line inline input: Enter writes it (and clears it for the next one), Escape closes it. Optional choice chips in front. */
function LineAdd({ label, placeholder, busy, onAdd, onClose, choices, choice, onChoice, choiceLabel }: {
  label: string; placeholder: string; busy: boolean; onAdd: (text: string) => Promise<boolean>; onClose: () => void;
  choices?: { id: string; text: string }[]; choice?: string; onChoice?: (id: string) => void; choiceLabel?: string;
}) {
  const [draft, setDraft] = useState("");
  const [held, setHeld] = useState(false);   // Enter while an earlier write is still saving: sent as soon as it is done
  const send = (text: string) => void onAdd(text).then((ok) => ok && setDraft(""));
  useEffect(() => {
    if (!held || busy) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- releases the held line once the earlier write has finished
    setHeld(false);
    if (draft.trim()) send(draft.trim());
  }, [held, busy]); // eslint-disable-line react-hooks/exhaustive-deps -- fires on the busy edge only
  return (
    <form data-cell-add className="mt-1 flex min-w-0 flex-wrap items-center gap-1.5 px-1" onSubmit={(e) => {
      e.preventDefault();
      const text = draft.trim();
      if (!text) return;
      if (busy) setHeld(true);
      else send(text);
    }} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } }}>
      {choices && (
        <span role="group" aria-label={choiceLabel} className="flex shrink-0 border border-[var(--rule)]">
          {choices.map((c) => (
            <button key={c.id} type="button" aria-pressed={choice === c.id} onClick={() => onChoice?.(c.id)}
              className="mono min-h-5 border-r border-[var(--rule)] px-1 text-[10px] text-[var(--muted-foreground)] last:border-r-0 hover:text-[var(--foreground)] aria-pressed:bg-[var(--foreground)] aria-pressed:text-[var(--background)]">{c.text}</button>
          ))}
        </span>
      )}
      <input autoFocus value={draft} maxLength={300} aria-label={label} placeholder={placeholder} onChange={(e) => setDraft(e.target.value)} className={field} />
    </form>
  );
}

interface Props {
  /** The streams shown (all, or the one picked). */
  streams: StreamMeta[];
  quarter: QuarterData;
  pipelines: PipelinesData;
  notebooks: NotebooksData | null;
  today: string;
  tz?: string;
  label: LabelFilter;
  busy: boolean;
  run: Run;
  sel: Sel;
  reveal?: { stream: string; column: "now" | "next" | "someday"; product?: string | null; seq: number } | null;
  pick?: { stream: string; line: number; seq: number } | null;
  onSelect: (sel: Sel) => void;
  onEdit: (id: string) => void;
  /** Tick (or reopen) an item. */
  onDone: (stream: string, item: PipelineItemData) => void;
  /** Convert a notebook blocker into a pipeline task. */
  onBlockerToTask?: (stream: string, entry: NotebookEntryData, lane?: "now" | "next" | "backlog") => void;
  /** Convert a pipeline task into an open notebook blocker. */
  onTaskToBlocker?: (stream: string, item: PipelineItemData) => void;
}

/**
 * The ONE Thing Matrix, the default Plan view, lean (B-167): Stream | Someday (quarter goals, one line each: "26'Q4 ☐ goal #tag") |
 * Next ("DEC ☐ step #tag") | Now (★ the small domino on top). Empty quarters are hidden; each cell has one quiet + that opens a
 * single-line input. A title opens the item in the side inspector.
 */
export function OneThingMatrix({ streams, quarter, pipelines, notebooks, today, tz, label, busy, run, sel, reveal = null, pick = null, onSelect, onEdit, onDone, onBlockerToTask, onTaskToBlocker }: Props) {
  const [storedVariant] = usePref<MatrixVariant>(MATRIX_VARIANT_KEY, DEFAULT_MATRIX_VARIANT, MATRIX_VARIANTS);
  const urlVariant = useSearchParams().get("variant");
  const variant = resolveMatrixVariant(storedVariant, urlVariant);
  const [density, setDensity] = useState<MatrixDensity>("compact");
  const [allQ, setAllQ] = useState(false);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [expandedRows, setExpandedRows] = useState<Record<string, boolean>>({});
  const [railTab, setRailTab] = useState<Record<string, string>>({});
  const [seenReveal, setSeenReveal] = useState(0);
  const [seenPick, setSeenPick] = useState(0);
  const [focus, setFocus] = useState<Record<string, string | null>>({});
  const [loose, setLoose] = useState<Record<string, boolean>>({});
  const [adding, setAdding] = useState<string | null>(null);     // "<col>:<stream>:<row>" cell input, "prod:<stream>"
  const [choice, setChoice] = useState<string>(quarter.quarter); // the Someday input's quarter (or LATER)
  const [editing, setEditing] = useState<{ key: string; text: string } | null>(null);
  const [nest, setNest] = useState<Record<string, boolean>>({});    // explicit toggle override per goal id
  const [nestAdd, setNestAdd] = useState<Record<string, boolean>>({}); // open inline nested add immediately on "+ nested"
  const [renamingProd, setRenamingProd] = useState<{ id: number; name: string } | null>(null);
  const [deletingProd, setDeletingProd] = useState<ProductData | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Persisted Matrix preferences survive a reload; defaults: compact 1-line density + empty quarters hidden.
  useEffect(() => {
    try {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- read once from storage after mount (no SSR mismatch)
      if (localStorage.getItem(QUARTERS_KEY) === "all") setAllQ(true);
      setDensity(parseMatrixDensity(localStorage.getItem(MATRIX_DENSITY_KEY)));
    } catch { /* defaults: compact + active quarters only */ }
  }, []);
  function chooseDensity(next: MatrixDensity) {
    setDensity(next);
    try { localStorage.setItem(MATRIX_DENSITY_KEY, next); } catch { /* still applies for this visit */ }
  }
  function toggleQuarters() {
    setAllQ(!allQ);
    try { localStorage.setItem(QUARTERS_KEY, allQ ? "active" : "all"); } catch { /* still applies for this visit */ }
  }

  const current = quarter.quarter;
  const week = pipelines.week;
  const thisMonth = today.slice(0, 7);
  const quarters = matrixQuarters(current, pipelines.quarters);
  const pickerQs = quarterWindow(current);
  const pipeOf = (id: string) => pipelines.streams.find((s) => s.stream === id);
  const productsOf = (id: string): ProductData[] => pipeOf(id)?.products ?? [];
  const entriesOf = (id: string): NotebookEntryData[] => notebooks?.streams.find((n) => n.stream === id)?.entries ?? [];
  const linesOf = (id: string, q: string): ChecklistItemData[] =>
    q === current ? quarter.streams.find((s) => s.stream === id)?.goal_checklist ?? [] : pipeOf(id)?.quarter_goals?.find((x) => x.quarter === q)?.goals ?? [];
  const anyProducts = streams.some((s) => productsOf(s.id).length);
  const productKeys = streams.flatMap((s) => productsOf(s.id).map((p) => `${s.id}:${p.slug}`));
  const anyCollapsed = productKeys.some((k) => collapsed[k]);
  const where = (s: StreamMeta, row: MatrixRow) => `${s.label}${row.name ? ` · ${row.name}` : ""}`;
  const isPicked = (s: StreamMeta, line: number) => sel?.kind === "item" && sel.stream === s.id && sel.line === line;

  // ---- writes -------------------------------------------------------------------------------------------------------------------
  const itemsOf = (s: string): PipelineItemData[] => pipeOf(s)?.items ?? [];
  const rowSlug = (s: string, row: MatrixRow): string | null => rowProducts(row, productsOf(s))[0] ?? null;
  const tickGoal = (s: string, q: string, g: ChecklistItemData) => run(() => tickGoalWrite(s, q, current, linesOf(s, q), g, productsOf(s), itemsOf(s)));
  /** B-178 / B-181: a new goal takes the row's quarter slot when it is free, else it waits in Backlog (said calmly, nothing refused). */
  const addGoal = (s: string, q: string, row: MatrixRow, text: string) => {
    let queued = false;
    return run(async () => { queued = (await addQuarterGoal(s, q, linesOf(s, q), text, rowSlug(s, row), productsOf(s), itemsOf(s))) === "queued"; })
      .then((ok) => { if (ok) setNotice(queued ? `${quarterTag(q)} slot active · queued in Backlog` : null); return ok; });
  };
  const renameGoal = (s: string, q: string, g: ChecklistItemData, text: string) =>
    run(() => vaultApi.setPlanGoals(s, q, asLines(linesOf(s, q)).map((l) => (l.id === g.id ? { ...l, text } : l))));
  const removeGoal = (s: string, q: string, g: ChecklistItemData) =>
    run(() => saveWithout(s, q, linesOf(s, q), g, asLines(linesOf(s, q)).filter((l) => l.id !== g.id), productsOf(s), itemsOf(s)));

  /** B-180 / B-181: switch a quarter goal to another quarter (WIP=1 aware) or demote it to plain Backlog. */
  const switchGoal = (s: string, fromQ: string, g: ChecklistItemData, target: string) => {
    if (target === LATER) {
      void run(() => demoteGoalToLater(s, fromQ, linesOf(s, fromQ), g, productsOf(s), itemsOf(s))).then((ok) => {
        if (ok) setNotice(`Moved "${g.text}" to Backlog`);
      });
      return;
    }
    let result: "active" | "queued" | "noop" = "noop";
    void run(async () => {
      result = await moveQuarterGoal(s, fromQ, target, linesOf(s, fromQ), linesOf(s, target), g, productsOf(s), itemsOf(s));
    }).then((ok) => {
      if (ok) setNotice(result === "queued" ? `${quarterTag(target)} slot active · queued in Backlog` : null);
    });
  };
  /** B-180 / B-181: promote a loose Backlog item to a quarter (active if slot free, else queued in Backlog). */
  const switchLaterItem = (s: string, row: MatrixRow, item: PipelineItemData, target: string) => {
    if (target === LATER) return;
    let result: "active" | "queued" = "active";
    void run(async () => {
      result = await promoteLaterToQuarter(s, target, linesOf(s, target), item, rowSlug(s, row), productsOf(s), itemsOf(s));
    }).then((ok) => {
      if (ok) setNotice(result === "queued" ? `${quarterTag(target)} slot active · queued in Backlog` : null);
    });
  };
  /** B-180 / B-181: move a queued Backlog goal to another quarter or demote it to plain Backlog. */
  const switchQueued = (s: string, row: MatrixRow, fromQ: string, g: QueuedGoal, target: string) => {
    let result: "active" | "queued" | "later" | "noop" = "noop";
    void run(async () => {
      result = await switchQueuedGoal(s, fromQ, target, linesOf(s, fromQ), target === LATER ? [] : linesOf(s, target), g, rowSlug(s, row), productsOf(s), itemsOf(s));
    }).then((ok) => {
      if (ok) {
        if (result === "queued") setNotice(`${quarterTag(target)} slot active · queued in Backlog`);
        else if (result === "later") setNotice(`Moved "${g.text}" to Backlog`);
        else setNotice(null);
      }
    });
  };
  /** B-180: product CRUD helpers (reorder & delete confirmation with fresh usage counts). */
  const moveProduct = (s: string, prod: ProductData, direction: "up" | "down") => {
    const ids = reorderProductIds(productsOf(s), prod.id, direction);
    if (ids) void run(() => vaultApi.reorderProducts(s, ids));
  };
  async function askDeleteProduct(s: string, prod: ProductData) {
    const fresh = (await vaultApi.products(s).catch(() => ({ products: [] }))).products.find((x) => x.id === prod.id);
    setDeletingProd(fresh ?? prod);
  }

  /** A new item of a row: its stream and product, nested under the row's focused goal (or `goal`), labelled with `month`. */
  const addTo = (s: string, row: MatrixRow, lane: ItemCreate["lane"], text: string, opts: { month?: string | null; goal?: string | null } = {}) => run(async () => {
    const products = rowProducts(row, productsOf(s));
    const made = await vaultApi.addItem({ text, lane, stream: s, ...(products.length ? { products } : {}) });
    const ref = { line: made.id, hash: "" } as PipelineItemData;
    const goal = opts.goal ?? focus[`${s}:${row.slug ?? ""}`] ?? null;
    if (goal) await vaultApi.setPipelineGoal(s, ref, goal);
    if (opts.month) await vaultApi.setPipelineLabel(s, ref, { month: opts.month });
  });
  const move = (s: string, item: PipelineItemData, lane: "now" | "next" | "backlog") => void run(() => vaultApi.movePipelineItem(s, item, lane));
  /** Someday -> Next: it gets this month's milestone unless it already has a month. */
  const toNext = (s: string, item: PipelineItemData) => void run(async () => {
    await vaultApi.movePipelineItem(s, item, "next");
    if (!item.label_month && !item.label_date) await vaultApi.setPipelineLabel(s, item, { month: thisMonth });
  });
  /** ↑ / ↓ in a Pipeline: trade places with the neighbour shown next to it (as many lane steps as lie between them). */
  const reorder = (s: string, item: PipelineItemData, neighbour: PipelineItemData) => {
    const lane = itemsOf(s).filter((i) => columnOf(i) === columnOf(item));
    void run(() => shiftTask(s, item, lane.indexOf(neighbour) - lane.indexOf(item)));
  };
  /** The WIP=1 gate of a pull into Next or Now for the row: the calm reason it is closed, or undefined when it is open. */
  const gate = (s: string, row: MatrixRow, dest: "next" | "now") => pullHint(itemsOf(s), productsOf(s), rowSlug(s, row), dest);

  // ---- cells --------------------------------------------------------------------------------------------------------------------
  function title(s: StreamMeta, row: MatrixRow, item: PipelineItemData, extra = "") {
    return (
      <button type="button" onClick={() => onSelect({ kind: "item", stream: s.id, line: item.line })}
        className={`line-clamp-2 min-w-0 flex-1 text-left text-small leading-snug [overflow-wrap:anywhere] hover:text-[var(--accent)] ${extra}`} title={item.text}>
        <span className="sr-only">{item.text}</span>
        <span aria-hidden="true"><TagText text={item.text} tags={extraTags(item.text, item.products, row.slug)} /></span>
      </button>
    );
  }

  /** The cell's quiet +; opening a cell closes any other input. */
  function plusFor(key: string, aria: string, onOpen?: () => void) {
    return (
      <button type="button" disabled={busy} aria-label={aria} title={aria} aria-expanded={adding === key} data-cell-plus
        onClick={() => { onOpen?.(); setAdding(adding === key ? null : key); }} className={plus}>+</button>
    );
  }

  /** The active goal of a quarter slot: clickable quarter/Later tag, tick, open, visible nested drawer, focus, → Next (WIP-gated), edit, remove. */
  function goalLine(s: StreamMeta, row: MatrixRow, q: string, g: ChecklistItemData) {
    const key = `${s.id}:${row.slug ?? ""}`;
    const editKey = `${key}:${g.id}`;
    const on = focus[key] === g.id;
    const n = nestedCount(itemsOf(s.id), g.id);
    const openNested = n.total - n.done;
    const isNow = q === current;
    const drawer = shouldAutoExpandNested(openNested, nest[g.id]);
    const hint = gate(s.id, row, "next");
    const tagTone = isNow ? "font-semibold text-[var(--accent)]" : "text-[var(--muted-foreground)]";
    const tagStatic = <span className={`${lab} ${tagTone}`}>{quarterTag(q)}</span>;
    const tagPicker = (
      <QuarterBadgePicker value={q} currentQuarter={current} label={quarterTag(q)} ariaLabel={`Change quarter for ${g.text}: ${quarterTag(q)}`}
        disabled={busy} className={`${lab} ${tagTone}`} onSelect={(target) => switchGoal(s.id, q, g, target)} />
    );
    if (editing?.key === editKey) {
      return (
        <form key={g.id} className={row1} onSubmit={(e) => {
          e.preventDefault();
          const text = editing.text.trim();
          if (text && text !== g.text) void renameGoal(s.id, q, g, text).then((ok) => ok && setEditing(null));
          else setEditing(null);
        }}>
          {tagStatic}
          <input autoFocus value={editing.text} maxLength={300} aria-label={`Goal text: ${g.text}`} onChange={(e) => setEditing({ key: editKey, text: e.target.value })}
            onKeyDown={(e) => e.key === "Escape" && setEditing(null)} className={field} />
        </form>
      );
    }
    const picked = sel?.kind === "goal" && sel.stream === s.id && sel.id === g.id;
    return (
      <div key={g.id}>
        <div data-goal={g.id} data-picked={picked || undefined}
          className={`${row1} max-md:flex-wrap ${on ? "bg-[var(--accent-light)] shadow-[inset_2px_0_0_var(--accent)]" : "hover:bg-[var(--surface)]"} ${picked ? picked1 : ""}`}>
          {tagPicker}
          <Checkbox checked={g.done} disabled={busy} label={`Goal reached: ${g.text}`} onChange={() => void tickGoal(s.id, q, g)} />
          <button type="button" title="Open the goal" onClick={() => onSelect({ kind: "goal", stream: s.id, quarter: q, id: g.id })}
            className={`line-clamp-2 min-w-0 flex-1 text-left text-small leading-snug [overflow-wrap:anywhere] hover:text-[var(--accent)] ${g.done ? "text-[var(--muted-foreground)] line-through" : ""}`}>
            <span className="sr-only">{g.text}</span><span aria-hidden="true"><TagText text={g.text} /></span>
          </button>
          <button type="button" aria-expanded={drawer} aria-label={`Nested work of ${g.text}: ${n.done} of ${n.total} done`}
            title={n.total ? "Nested work: collapse or expand" : "Add nested items under this goal"}
            onClick={() => {
              if (!drawer && n.total === 0) {
                setNest({ ...nest, [g.id]: true });
                setNestAdd({ ...nestAdd, [g.id]: true });
              } else {
                setNest({ ...nest, [g.id]: !drawer });
                setNestAdd({ ...nestAdd, [g.id]: false });
              }
            }}
            className={`mono inline-flex min-h-5 shrink-0 items-center gap-0.5 px-1 text-[10px] tabular-nums hover:text-[var(--accent)] ${n.total || drawer ? "text-[var(--muted-foreground)]" : "text-[var(--muted-foreground)] opacity-55 hover:opacity-100 focus-visible:opacity-100 max-md:opacity-80"}`}>
            {n.total ? <>{n.done}/{n.total}<span aria-hidden="true">{drawer ? "▾" : "▸"}</span></> : drawer ? <>nested<span aria-hidden="true">▾</span></> : "+ nested"}
          </button>
          {on && <span className="mono shrink-0 text-[10px] text-[var(--accent)]" aria-hidden="true">◎</span>}
          {/* On a phone the goal's actions take their own line, so the title keeps the row. */}
          <span className={`${ops} max-md:basis-full max-md:justify-end`}>
            <button type="button" aria-pressed={on} className={op} aria-label="Focus nested work" title="Show only the Next and Now work nested under this goal"
              onClick={() => setFocus({ ...focus, [key]: on ? null : g.id })}>◎</button>
            <button type="button" disabled={busy || !!hint} className={op} aria-label={`To Next: ${g.text}`} title={hint ?? `A ${monthTag(thisMonth)} milestone nested under this goal`}
              onClick={() => void addTo(s.id, row, "next", g.text, { month: thisMonth, goal: g.id })}>→ Next</button>
            <button type="button" disabled={busy} className={op} aria-label={`Edit goal: ${g.text}`} onClick={() => setEditing({ key: editKey, text: g.text })}>✎</button>
            <button type="button" disabled={busy} className={op} aria-label={`Remove goal: ${g.text}`} onClick={() => void removeGoal(s.id, q, g)}>×</button>
          </span>
        </div>
        {drawer && (
          <div className="mb-1 ml-3 border-l border-[var(--rule)] pl-2">
            <NestedWork stream={s.id} goal={g} products={productsOf(s.id)} items={itemsOf(s.id)} today={today} busy={busy} run={run}
              initialAdding={!!nestAdd[g.id]}
              onCancelEmpty={() => { setNest({ ...nest, [g.id]: false }); setNestAdd({ ...nestAdd, [g.id]: false }); }}
              onOpenItem={(line) => onSelect({ kind: "item", stream: s.id, line })} />
          </div>
        )}
      </div>
    );
  }

  function noteLine(s: StreamMeta, e: NotebookEntryData) {
    const key = noteKey(e);
    const blocker = e.kind === "blocker" && !!e.open;
    const isBlocker = e.kind === "blocker";
    const picked = sel?.kind === "note" && sel.stream === s.id && sel.key === key;
    return (
      <div key={`n-${key}`} data-note={key} className={`${row1} ${blocker ? "bg-[var(--warn-light)]" : ""} ${picked ? picked1 : ""}`}>
        <span className={`${lab} ${blocker ? "text-[var(--destructive)]" : "text-[var(--muted-foreground)]"}`}>{blocker ? "⚠" : e.kind}</span>
        <button type="button" onClick={() => onSelect({ kind: "note", stream: s.id, key })} className="min-w-0 flex-1 truncate text-left text-xs leading-snug hover:text-[var(--accent)]">{e.title}</button>
        {isBlocker && onBlockerToTask && (
          <span className={ops}>
            <button type="button" disabled={busy} className={op} aria-label={`Convert blocker to task: ${e.title}`} title="Convert to Next task"
              onClick={() => onBlockerToTask(s.id, e, "next")}>→ Task</button>
          </span>
        )}
      </div>
    );
  }

  /** A loose Someday task: clickable LATER badge to promote to a quarter, tick, open, → Next (WIP-gated), convert to blocker, and ↑ / ↓ inside the Pipeline. */
  function somedayLine(s: StreamMeta, row: MatrixRow, x: PipelineItemData, list: PipelineItemData[], active: boolean) {
    const on = isPicked(s, x.line);
    const hint = gate(s.id, row, "next");
    const at = list.indexOf(x), up = active ? undefined : list[at - 1], down = active ? undefined : list[at + 1];
    const demotedId = demotedGoalId(x);
    const n = demotedId ? nestedCount(itemsOf(s.id), demotedId) : { done: 0, total: 0 };
    const drawer = demotedId && n.total > 0 ? shouldAutoExpandNested(n.total - n.done, nest[demotedId]) : false;
    return (
      <div key={x.line}>
        <div data-task={x.line} data-stream={s.id} data-check-row data-stage={active ? "active" : "queued"} data-picked={on || undefined}
          className={`${row1} hover:bg-[var(--surface)] ${on ? picked1 : ""}`}>
          <QuarterBadgePicker value={LATER} currentQuarter={current} label="Backlog" ariaLabel={`Change quarter for ${x.text}: Backlog`}
            disabled={busy} className={`${lab} text-[var(--muted-foreground)] ${active ? "" : "opacity-60"}`}
            onSelect={(target) => switchLaterItem(s.id, row, x, target)} />
          <Checkbox checked={false} disabled={busy} label={`Done: ${x.text}`} onChange={() => onDone(s.id, x)} />
          {title(s, row, x, "text-xs")}
          {demotedId && n.total > 0 && (
            <button type="button" aria-expanded={drawer} aria-label={`Nested work of ${x.text}: ${n.done} of ${n.total} done`}
              onClick={() => setNest({ ...nest, [demotedId]: !drawer })}
              className="mono inline-flex min-h-5 shrink-0 items-center gap-0.5 px-1 text-[10px] tabular-nums text-[var(--muted-foreground)] hover:text-[var(--accent)]">
              {n.done}/{n.total}<span aria-hidden="true">{drawer ? "▾" : "▸"}</span>
            </button>
          )}
          <span className={ops}>
            {up && <button type="button" disabled={busy} className={op} aria-label={`Move up: ${x.text}`} onClick={() => reorder(s.id, x, up)}>↑</button>}
            {down && <button type="button" disabled={busy} className={op} aria-label={`Move down: ${x.text}`} onClick={() => reorder(s.id, x, down)}>↓</button>}
            <button type="button" disabled={busy || !!hint} className={op} aria-label={`To Next: ${x.text}`} title={hint} onClick={() => toNext(s.id, x)}>→ Next</button>
            {onTaskToBlocker && <button type="button" disabled={busy} className={op} aria-label={`Convert to blocker: ${x.text}`} title="Convert to blocker" onClick={() => onTaskToBlocker(s.id, x)}>⚠</button>}
          </span>
        </div>
        {demotedId && drawer && (
          <div className="mb-1 ml-3 border-l border-[var(--rule)] pl-2">
            <NestedWork stream={s.id} goal={{ id: demotedId, text: x.text, done: false, product: rowSlug(s.id, row) }} products={productsOf(s.id)} items={itemsOf(s.id)} today={today} busy={busy} run={run}
              onOpenItem={(line) => onSelect({ kind: "item", stream: s.id, line })} />
          </div>
        )}
      </div>
    );
  }

  function somedayCell(s: StreamMeta, row: MatrixRow) {
    const rowKey = `${s.id}:${row.slug}`;
    const open = !row.name || !collapsed[rowKey];
    const c = rowCounts(row);
    const addKey = `someday:${s.id}:${row.slug ?? ""}`;
    const stage = splitStage(row.someday);
    const done = doneGoals(row, quarters);
    const firstGoal = quarters.map((q) => (row.goals[q] ?? []).find((g) => !g.done)).find(Boolean);
    const openAdd = (q: string) => { setChoice(q); setAdding(addKey); };
    const slug = rowSlug(s.id, row);
    const orderedProds = ordered(productsOf(s.id));
    const prod = row.slug && row.slug !== "none" ? orderedProds.find((p) => p.slug === row.slug) ?? null : null;
    const prodIdx = prod ? orderedProds.findIndex((p) => p.id === prod.id) : -1;
    const visibleQs = shownQuarters(row, quarters, allQ);
    const qSlots = visibleQs.map((q) => {
      const goals = row.goals[q] ?? [];
      const lines = linesOf(s.id, q);
      const slot = quarterSlot(goals, row.queued, q);
      return { q, goals, lines, slot };
    });
    const queuedGoalCount = qSlots.reduce((n, x) => n + x.slot.queue.length, 0);
    const backlogCount = queuedGoalCount + stage.pipeline.length + row.notes.length;
    return (
      <td data-col="someday" className="group/cell relative min-w-0 border-r border-[var(--rule)] px-2 py-1.5 align-top max-md:border-r-0">
        {row.name && (
          <div className="group/prod flex flex-wrap items-center gap-x-2 gap-y-0.5 pr-6">
            {prod && renamingProd?.id === prod.id ? (
              <form className="flex min-w-0 flex-1 items-center gap-1" onSubmit={(e) => {
                e.preventDefault();
                const next = renamingProd.name.trim();
                if (next && next !== prod.name) void run(() => vaultApi.renameProduct(prod.id, next)).then((ok) => ok && setRenamingProd(null));
                else setRenamingProd(null);
              }}>
                <input autoFocus value={renamingProd.name} maxLength={60} aria-label={`New name for ${prod.name}`}
                  onChange={(e) => setRenamingProd({ id: prod.id, name: e.target.value })}
                  onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); setRenamingProd(null); } }}
                  className={field} />
                <button type="submit" disabled={busy || !renamingProd.name.trim()} className={op}>Save</button>
                <button type="button" className={op} onClick={() => setRenamingProd(null)}>Cancel</button>
              </form>
            ) : (
              <>
                <button type="button" aria-expanded={open} aria-label={`${row.name} in ${s.label}`} onClick={() => setCollapsed({ ...collapsed, [rowKey]: open })}
                  className="mono inline-flex items-center gap-1 text-[10px] font-bold tracking-[0.06em] text-[var(--foreground)] hover:text-[var(--accent)]">
                  <span aria-hidden="true">{open ? "▾" : "▸"}</span>{row.name}
                </button>
                <span className="mono text-[10px] text-[var(--muted-foreground)]" data-row-counts>{c.goals} goal{c.goals === 1 ? "" : "s"} · {c.next} next · {c.now} now</span>
                {prod && (
                  <span data-product-ops={prod.slug} className="inline-flex items-center gap-0.5 opacity-45 transition-opacity group-hover/prod:opacity-100 focus-within:opacity-100 max-md:opacity-100">
                    {prodIdx > 0 && (
                      <button type="button" disabled={busy} className={op} aria-label={`Move product up: ${prod.name}`} title="Move product up"
                        onClick={() => moveProduct(s.id, prod, "up")}>↑</button>
                    )}
                    {prodIdx >= 0 && prodIdx < orderedProds.length - 1 && (
                      <button type="button" disabled={busy} className={op} aria-label={`Move product down: ${prod.name}`} title="Move product down"
                        onClick={() => moveProduct(s.id, prod, "down")}>↓</button>
                    )}
                    <button type="button" disabled={busy} className={op} aria-label={`Rename product: ${prod.name}`} title="Rename product"
                      onClick={() => { setDeletingProd(null); setRenamingProd({ id: prod.id, name: prod.name }); }}>✎</button>
                    <button type="button" disabled={busy} className={op} aria-label={`Delete product: ${prod.name}`} title="Delete product"
                      onClick={() => { setRenamingProd(null); void askDeleteProduct(s.id, prod); }}>×</button>
                  </span>
                )}
              </>
            )}
          </div>
        )}
        {prod && deletingProd?.id === prod.id && (
          <div role="alertdialog" aria-label={`Delete ${deletingProd.name}?`} className="my-1 mr-5 grid gap-1 rounded border border-[var(--destructive)] bg-[var(--warn-light)] p-2 text-xs">
            <p>{deleteWarning(deletingProd)}</p>
            <span className="flex gap-3">
              <button type="button" disabled={busy} className="mono text-[var(--destructive)] hover:underline"
                onClick={() => void run(() => vaultApi.deleteProduct(deletingProd.id)).then((ok) => ok && setDeletingProd(null))}>Delete product</button>
              <button type="button" className="mono text-[var(--accent)] hover:underline" onClick={() => setDeletingProd(null)}>Keep</button>
            </span>
          </div>
        )}
        {open ? (
          <div className={`grid pr-5 ${row.name ? "ml-1 border-l border-[var(--rule)] pl-1.5" : ""}`}>
            {qSlots.map(({ q, goals, lines }) => (
              <QuarterSlot key={q} stream={s.id} quarter={q} product={slug} goals={goals} lines={lines} items={itemsOf(s.id)} queued={row.queued}
                busy={busy} run={run} renderGoal={(g) => goalLine(s, row, q, g)} currentQuarter={current}
                onSwitchQueued={(g, target) => switchQueued(s.id, row, q, g, target)} hideTray
                empty={(
                  <button type="button" disabled={busy} onClick={() => openAdd(q)} aria-label={`Add a ${quarterTag(q)} goal in ${where(s, row)}`}
                    className={`${row1} w-full text-left text-[var(--muted-foreground)] opacity-60 hover:opacity-100`}>
                    <span className={lab}>{quarterTag(q)}</span><span className="text-[10px]">·</span>
                  </button>
                )} />
            ))}
            {row.blockers.map((e) => noteLine(s, e))}
            {stage.active && <div data-station="someday">{somedayLine(s, row, stage.active, row.someday, true)}</div>}
            {backlogCount > 0 && (
              <div data-backlog="someday" data-pipeline="someday">
                <AssemblyTray label="Backlog" count={backlogCount} name={`Backlog of ${where(s, row)}`} flush>
                  {qSlots.map(({ q, lines, slot }) => (
                    <QueuedGoalList key={q} stream={s.id} quarter={q} product={slug} lines={lines} items={itemsOf(s.id)}
                      active={!!slot.active} queue={slot.queue} busy={busy} run={run}
                      currentQuarter={current} onSwitchQueued={(g, target) => switchQueued(s.id, row, q, g, target)} />
                  ))}
                  {stage.pipeline.map((x) => somedayLine(s, row, x, stage.pipeline, false))}
                  {row.notes.map((e) => noteLine(s, e))}
                </AssemblyTray>
              </div>
            )}
            {done.length > 0 && (
              <div data-done-goals>
                <AssemblyTray label="Done" count={done.length} name={`Done goals of ${where(s, row)}`} flush>
                  {done.map(({ quarter: q, goal: g }) => (
                    <div key={g.id} data-goal={g.id} data-done className={row1}>
                      <span className={`${lab} text-[var(--muted-foreground)]`}>{quarterTag(q)}</span>
                      <Checkbox checked disabled={busy} label={`Goal reached: ${g.text}`} onChange={() => void tickGoal(s.id, q, g)} />
                      <button type="button" title="Open the goal" onClick={() => onSelect({ kind: "goal", stream: s.id, quarter: q, id: g.id })}
                        className="min-w-0 flex-1 text-left text-xs leading-snug text-[var(--muted-foreground)] line-through [overflow-wrap:anywhere] hover:text-[var(--accent)]">{g.text}</button>
                    </div>
                  ))}
                </AssemblyTray>
              </div>
            )}
          </div>
        ) : (
          <p className="mono truncate pl-4 text-[10px] text-[var(--muted-foreground)]">{firstGoal ? firstGoal.text : "no goals yet · expand"}</p>
        )}
        {open && adding === addKey && (
          <LineAdd label={`New Someday in ${where(s, row)}`} busy={busy} onClose={() => setAdding(null)}
            placeholder={choice === LATER ? "backlog, no quarter… #tag" : `a ${quarterTag(choice)} goal… #tag`}
            choices={somedayChoices(pickerQs).map((q) => ({ id: q, text: q === LATER ? "Backlog" : quarterTag(q) }))} choice={choice} onChoice={setChoice}
            choiceLabel={`Quarter for the new Someday in ${where(s, row)}`}
            onAdd={(text) => (choice === LATER ? addTo(s.id, row, "backlog", text) : addGoal(s.id, choice, row, text))} />
        )}
        {open && plusFor(addKey, `Add to Someday in ${where(s, row)}`, () => setChoice(current))}
      </td>
    );
  }

  /** A Next item: its month tag, tick, open, ← Someday, → Now (WIP-gated), and ↑ / ↓ inside the Pipeline. */
  function nextLine(s: StreamMeta, row: MatrixRow, item: PipelineItemData, list: PipelineItemData[], active: boolean, plain: boolean) {
    const on = isPicked(s, item.line);
    const at = list.indexOf(item), up = plain && !active ? list[at - 1] : undefined, down = plain && !active ? list[at + 1] : undefined;
    const month = item.label_month ?? item.label_date?.slice(0, 7) ?? null;
    const hint = gate(s.id, row, "now");
    return (
      <div key={item.line} data-task={item.line} data-stream={s.id} data-check-row data-stage={active ? "active" : "queued"} data-picked={on || undefined}
        className={`${row1} hover:bg-[var(--surface)] ${on ? picked1 : ""}`}>
        <span className={`${nextLab} text-[var(--muted-foreground)] ${active ? "" : "opacity-60"}`}>{month ? monthTag(month) : "—"}</span>
        <Checkbox checked={false} disabled={busy} label={`Done: ${item.text}`} onChange={() => onDone(s.id, item)} />
        {title(s, row, item, active ? "" : "text-xs")}
        {(item.timer_started_at || item.deadline_at || item.link) && <span className="shrink-0 text-[10px]"><CaptureLine item={item} tz={tz} /></span>}
        <span className={ops}>
          {up && <button type="button" disabled={busy} className={op} aria-label={`Move up: ${item.text}`} onClick={() => reorder(s.id, item, up)}>↑</button>}
          {down && <button type="button" disabled={busy} className={op} aria-label={`Move down: ${item.text}`} onClick={() => reorder(s.id, item, down)}>↓</button>}
          <button type="button" disabled={busy} className={op} aria-label={`To Someday: ${item.text}`} title="Back to Someday (Backlog)" onClick={() => move(s.id, item, "backlog")}>← Someday</button>
          <button type="button" disabled={busy || !!hint} className={op} aria-label={`To Now: ${item.text}`} title={hint} onClick={() => move(s.id, item, "now")}>→ Now</button>
          {onTaskToBlocker && <button type="button" disabled={busy} className={op} aria-label={`Convert to blocker: ${item.text}`} title="Convert to blocker" onClick={() => onTaskToBlocker(s.id, item)}>⚠</button>}
        </span>
      </div>
    );
  }

  /** Next, WIP=1: the one active milestone, then the rest in a collapsed Pipeline grouped by month. */
  function nextCell(s: StreamMeta, row: MatrixRow) {
    const goal = focus[`${s.id}:${row.slug ?? ""}`] ?? null;
    const items = goal ? row.next.filter((i) => i.goal_ref === goal) : row.next;
    const plain = label === "all" && !goal;
    const addKey = `next:${s.id}:${row.slug ?? ""}`;
    const { active, pipeline } = splitStage(items);
    return (
      <td data-col="next" className="group/cell relative min-w-0 border-r border-[var(--rule)] px-2 py-1.5 align-top max-md:border-r-0 max-md:border-t max-md:border-dashed">
        <span className="mono hidden text-[10px] text-[var(--muted-foreground)] max-md:block">Next</span>
        <div className="pr-5">
          {active && <div data-station="next" data-month={active.label_month ?? active.label_date?.slice(0, 7) ?? "none"}>{nextLine(s, row, active, items, true, plain)}</div>}
          {pipeline.length > 0 && (
            <div data-backlog="next" data-pipeline="next">
              <AssemblyTray label="Backlog" count={pipeline.length} name={`Next backlog of ${where(s, row)}`} flush>
                {groupByMonth(pipeline).map((g) => (
                  <div key={g.month ?? "none"} data-month={g.month ?? "none"}>{g.items.map((item) => nextLine(s, row, item, pipeline, false, plain))}</div>
                ))}
              </AssemblyTray>
            </div>
          )}
          {!active && adding !== addKey && <span className="mono px-1 text-[var(--muted-foreground)] opacity-40">·</span>}
        </div>
        {adding === addKey && (
          <LineAdd label={`New Next in ${where(s, row)}`} placeholder={`${monthTag(thisMonth)} - next step #tag`} busy={busy} onClose={() => setAdding(null)}
            onAdd={(raw) => { const p = parseMonthPrefix(raw, today); return addTo(s.id, row, "next", p.text, { month: p.month ?? thisMonth }); }} />
        )}
        {plusFor(addKey, `Add to Next in ${where(s, row)}`)}
      </td>
    );
  }

  /** A Now item: tick, ★ the small domino, open, ← Next, → Today, and ↑ / ↓ inside the Pipeline. */
  function nowLine(s: StreamMeta, row: MatrixRow, item: PipelineItemData, list: PipelineItemData[], active: boolean) {
    const domino = item.focus === week;
    const on = isPicked(s, item.line);
    const at = list.indexOf(item), up = active ? undefined : list[at - 1], down = active ? undefined : list[at + 1];
    return (
      <div key={item.line} data-task={item.line} data-stream={s.id} data-check-row data-stage={active ? "active" : "queued"} data-domino={domino || undefined} data-picked={on || undefined}
        className={`${row1} ${domino ? "bg-[var(--background)] shadow-[inset_2px_0_0_var(--accent)]" : "hover:bg-[var(--background)]"} ${on ? picked1 : ""}`}>
        <Checkbox checked={false} disabled={busy} label={`Done: ${item.text}`} onChange={() => onDone(s.id, item)} />
        {domino && <span className="mono shrink-0 text-[10px] text-[var(--accent)]" aria-label="Small domino">★</span>}
        {title(s, row, item, domino ? "font-semibold" : active ? "" : "text-xs")}
        {(item.timer_started_at || item.deadline_at) && <span className="shrink-0 text-[10px]"><CaptureLine item={{ ...item, link: null }} tz={tz} /></span>}
        <span className={ops}>
          {up && <button type="button" disabled={busy} className={op} aria-label={`Move up: ${item.text}`} onClick={() => reorder(s.id, item, up)}>↑</button>}
          {down && <button type="button" disabled={busy} className={op} aria-label={`Move down: ${item.text}`} onClick={() => reorder(s.id, item, down)}>↓</button>}
          {s.weekly && !domino && <button type="button" disabled={busy} className={op} aria-label={`Make the small domino: ${item.text}`} onClick={() => void run(() => vaultApi.focusPipelineItem(s.id, item))}>★</button>}
          <button type="button" disabled={busy} className={op} aria-label={`Back to Next: ${item.text}`} onClick={() => move(s.id, item, "next")}>← Next</button>
          <button type="button" disabled={busy} className={op} aria-label={`To today: ${item.text}`} onClick={() => void run(() => vaultApi.patchItem(item.line, { day: today }))}>→ Today</button>
          {onTaskToBlocker && <button type="button" disabled={busy} className={op} aria-label={`Convert to blocker: ${item.text}`} title="Convert to blocker" onClick={() => onTaskToBlocker(s.id, item)}>⚠</button>}
        </span>
      </div>
    );
  }

  /** Now, WIP=1: the small domino (★) or the first item is the one active station; the rest wait in a collapsed Pipeline. */
  function nowCell(s: StreamMeta, row: MatrixRow) {
    const goal = focus[`${s.id}:${row.slug ?? ""}`] ?? null;
    const items = goal ? row.now.filter((i) => i.goal_ref === goal) : row.now;
    const addKey = `now:${s.id}:${row.slug ?? ""}`;
    const { active, pipeline } = splitStage(items);
    return (
      <td data-col="now" className="group/cell relative min-w-0 bg-[var(--accent-light)] px-2 py-1.5 align-top max-md:border-t max-md:border-dashed max-md:border-[var(--rule)]">
        <span className="mono hidden text-[10px] text-[var(--accent)] max-md:block">Now</span>
        <div className="pr-5">
          {active && <div data-station="now">{nowLine(s, row, active, items, true)}</div>}
          {pipeline.length > 0 && (
            <div data-backlog="now" data-pipeline="now">
              <AssemblyTray label="Backlog" count={pipeline.length} name={`Now backlog of ${where(s, row)}`} flush>
                {pipeline.map((item) => nowLine(s, row, item, pipeline, false))}
              </AssemblyTray>
            </div>
          )}
          {!active && adding !== addKey && <span className="mono px-1 text-[var(--muted-foreground)] opacity-40">·</span>}
        </div>
        {adding === addKey && (
          <LineAdd label={`New Now in ${where(s, row)}`} placeholder="work on this…" busy={busy} onClose={() => setAdding(null)} onAdd={(text) => addTo(s.id, row, "now", text)} />
        )}
        {plusFor(addKey, `Add to Now in ${where(s, row)}`)}
      </td>
    );
  }

  function gutter(s: StreamMeta, rows: MatrixRow[], products: ProductData[]) {
    const blockers = rows.flatMap((r) => r.blockers);
    const key = `prod:${s.id}`;
    const hasLoose = rows.some((r) => r.slug === "none");
    return (
      <td rowSpan={rows.length} className="group/cell border-r border-[var(--rule)] bg-[var(--surface)] px-2 py-1.5 align-top max-md:border-r-0"
        style={{ borderLeft: `3px solid ${s.color}` }}>
        <div className="grid justify-items-start gap-1">
          <span className="mono block text-xs font-bold tracking-[0.08em]" style={{ color: s.color }}>{s.label}</span>
          {blockers.length > 0 && (
            <button type="button" onClick={() => onSelect({ kind: "note", stream: s.id, key: noteKey(blockers[0]) })} aria-label={`${blockers.length} blocked in ${s.label}`}
              className="mono bg-[var(--warn-light)] px-1 text-[10px] text-[var(--destructive)] hover:underline">⚠ {blockers.length}</button>
          )}
          <span className="flex flex-wrap gap-x-2 opacity-60 transition-opacity group-hover/cell:opacity-100 focus-within:opacity-100 max-md:opacity-100">
            <button type="button" onClick={() => onEdit(s.id)} aria-label={`Edit ${s.label}`} className="mono text-[10px] text-[var(--accent)] hover:underline">Edit</button>
            {adding !== key && (
              <button type="button" disabled={busy} onClick={() => setAdding(key)} aria-label={`Add a product to ${s.label}`}
                className="mono text-[10px] text-[var(--muted-foreground)] hover:text-[var(--foreground)]">+ prod</button>
            )}
          </span>
          {adding === key && (
            <form className="w-full" onSubmit={(e) => {
              e.preventDefault();
              const name = (new FormData(e.currentTarget).get("name") as string ?? "").trim();
              if (name) void run(() => vaultApi.addProduct(s.id, name)).then((ok) => ok && setAdding(null));
            }}>
              <input name="name" autoFocus maxLength={60} aria-label={`New product for ${s.label}`} placeholder="PRODUCT" onKeyDown={(e) => e.key === "Escape" && setAdding(null)}
                className="w-full min-w-0 border-0 border-b border-[var(--accent)] bg-transparent px-0.5 py-0.5 text-[11px] outline-none" />
            </form>
          )}
          {products.length > 0 && !hasLoose && (
            <button type="button" onClick={() => setLoose({ ...loose, [s.id]: true })} className="mono text-left text-[10px] text-[var(--muted-foreground)] opacity-60 hover:text-[var(--foreground)] hover:opacity-100"
              title="A row for goals and work that belong to the stream, not one product">+ stream-level</button>
          )}
        </div>
      </td>
    );
  }

  const streamGroups = streams.map((s) => {
    const products = productsOf(s.id);
    const items = itemsOf(s.id);
    const rows = matrixRows({
      products, items, entries: entriesOf(s.id), quarters, linesOf: (q) => linesOf(s.id, q), week, today, label, keepUnassigned: !!loose[s.id],
    });
    return { stream: s, products, items, rows };
  });

  // Smart auto-open in compact mode: newly captured hidden items or picked dominoes inside a collapsed row open their workspace drawer.
  if (reveal && reveal.seq !== seenReveal) {
    setSeenReveal(reveal.seq);
    if (density === "compact") {
      const g = streamGroups.find((x) => x.stream.id === reveal.stream);
      const key = g ? revealRowKey(reveal.stream, reveal.column, reveal.product, g.rows) : null;
      if (key && !expandedRows[key]) setExpandedRows((prev) => ({ ...prev, [key]: true }));
    }
  }
  if (pick && pick.seq !== seenPick) {
    setSeenPick(pick.seq);
    if (density === "compact") {
      const g = streamGroups.find((x) => x.stream.id === pick.stream);
      const key = g ? pickRowKey(pick.stream, pick.line, g.products, g.items, g.rows) : null;
      if (key) {
        if (!expandedRows[key]) setExpandedRows((prev) => ({ ...prev, [key]: true }));
        const pickedItem = g?.items.find((i) => i.line === pick.line);
        if (pickedItem?.goal_ref) {
          const goalId = pickedItem.goal_ref;
          const qMatch = quarters.find((q) => linesOf(pick.stream, q).some((l) => l.id === goalId));
          if (qMatch) setRailTab((prev) => ({ ...prev, [key]: qMatch }));
          setNest((prev) => ({ ...prev, [goalId]: true }));
        }
      }
    }
  }

  const compactProps = {
    groups: streamGroups, current, week, today, thisMonth, tz, label,
    quarters, pickerQs, allQ, busy, run, sel,
    expandedRows,
    onToggleRow: (k: string, next?: boolean) => setExpandedRows((prev) => ({ ...prev, [k]: next ?? !prev[k] })),
    railTab,
    onRailTab: (k: string, tabId: string) => setRailTab((prev) => ({ ...prev, [k]: tabId })),
    focus,
    onFocus: (k: string, goalId: string | null) => setFocus((prev) => ({ ...prev, [k]: goalId })),
    adding, onAdding: setAdding,
    choice, onChoice: setChoice,
    editing, onEditing: setEditing,
    nest, onNest: (goalId: string, open: boolean) => setNest((prev) => ({ ...prev, [goalId]: open })),
    renamingProd, onRenamingProd: setRenamingProd,
    deletingProd, onDeletingProd: setDeletingProd,
    onAskDeleteProduct: (s: string, prod: ProductData) => { void askDeleteProduct(s, prod); },
    onMoveProduct: moveProduct,
    onShowStreamLevel: (s: string) => setLoose((prev) => ({ ...prev, [s]: true })),
    linesOf, rowSlug, gate,
    onSelect, onEditStream: onEdit, onDone,
    onTickGoal: tickGoal, onAddGoal: addGoal, onRenameGoal: renameGoal, onRemoveGoal: removeGoal,
    onSwitchGoal: switchGoal, onSwitchLaterItem: switchLaterItem, onSwitchQueued: switchQueued,
    onAddTo: addTo, onMove: move, onToNext: toNext, onReorder: reorder,
    onBlockerToTask, onTaskToBlocker,
  };

  const th = "mono sticky top-11 z-10 border-r border-[var(--rule)] bg-[var(--surface)] px-2 py-1.5 text-left font-semibold";
  const seg = "mono inline-flex min-h-7 items-center border-r border-[var(--rule)] px-2.5 text-[10px] tracking-[0.05em] text-[var(--muted-foreground)] last:border-r-0 hover:bg-[var(--surface)] hover:text-[var(--foreground)] aria-pressed:bg-[var(--foreground)] aria-pressed:font-semibold aria-pressed:text-[var(--background)]";
  return (
    <div data-testid="plan-matrix">
      <div role="group" aria-label="Matrix options" className="flex flex-wrap items-center justify-end gap-1.5 border-b border-[var(--border)] px-3 py-1.5">
        {notice && (
          <p role="status" className="mono mr-auto flex items-center gap-2 text-[10px] text-[var(--muted-foreground)]">
            {notice}<button type="button" aria-label="Dismiss" className="hover:text-[var(--foreground)]" onClick={() => setNotice(null)}>×</button>
          </p>
        )}
        <div role="group" aria-label="Matrix density" className="inline-flex border border-[var(--rule)] bg-[var(--background)]">
          <button type="button" aria-pressed={density === "compact"} onClick={() => chooseDensity("compact")} className={seg}>Compact 1-line</button>
          <button type="button" aria-pressed={density === "full"} onClick={() => chooseDensity("full")} className={seg}>Full expanded</button>
        </div>
        <button type="button" aria-pressed={allQ} onClick={toggleQuarters} className={tool}
          title={allQ ? "Hide the quarters with no goals" : `Show every quarter of the stack (${quarterTag(quarters[0])}–${quarterTag(quarters[quarters.length - 1])})`}>
          {allQ ? "Active quarters only" : "Show empty quarters"}
        </button>
        {density === "full" && anyProducts && (
          <button type="button" onClick={() => setCollapsed(anyCollapsed ? {} : Object.fromEntries(productKeys.map((k) => [k, true])))} className={tool}>
            {anyCollapsed ? "Expand products" : "Collapse products"}
          </button>
        )}
      </div>

      {density === "compact" ? (
        variant === "accordion" ? <CompactAccordionLedger {...compactProps} /> : <CompactStreamLedger {...compactProps} />
      ) : (
        <table aria-label="ONE Thing Matrix" data-matrix-density="full" className="w-full table-fixed border-collapse text-small max-md:block">
          <colgroup className="max-md:hidden"><col className="w-[6.5rem]" /><col className="w-[38%]" /><col /><col /></colgroup>
          <thead className="max-md:hidden">
            <tr className="border-b border-[var(--foreground)]/30 align-bottom">
              <th scope="col" className={`${th} font-medium text-[var(--muted-foreground)]`}>Stream</th>
              <th scope="col" className={th}>Someday <span className="font-normal text-[var(--muted-foreground)]">· {quarterTag(quarters[0])} → {quarterTag(quarters[quarters.length - 1])}</span></th>
              <th scope="col" className={th}>Next <span className="font-normal text-[var(--muted-foreground)]">· month</span></th>
              <th scope="col" className={`${th} border-r-0 bg-[var(--accent-light)] text-[var(--accent)]`}>Now <span className="font-normal">· ★ {weekText(week)}</span></th>
            </tr>
          </thead>
          {streamGroups.map(({ stream: s, products, rows }) => (
            <tbody key={s.id} data-matrix-stream={s.id} aria-label={s.label} className="border-t border-[var(--foreground)]/30 max-md:block max-md:border-t-2">
              {rows.map((row, n) => (
                <tr key={row.slug ?? "stream"} data-matrix-row={row.slug ?? "stream"}
                  className={`max-md:block ${n ? "border-t border-dashed border-[var(--rule)]" : ""} [&>td]:max-md:block`}>
                  {n === 0 && gutter(s, rows, products)}
                  {somedayCell(s, row)}
                  {nextCell(s, row)}
                  {nowCell(s, row)}
                </tr>
              ))}
            </tbody>
          ))}
        </table>
      )}
    </div>
  );
}
