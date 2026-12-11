"use client";

import { useEffect, useState } from "react";
import { Checkbox } from "@/components/routine/checkbox";
import { CaptureLine, Sel, noteKey } from "@/components/planner/lane-board";
import { swapGoals } from "@/lib/goal-ops";
import { extraTags, splitTags } from "@/lib/inline-tags";
import { CAPS, LabelFilter, capped, columnOf, nestedCount, weekText } from "@/lib/plan-v2";
import {
  LATER, MatrixRow, groupByMonth, matrixQuarters, matrixRows, monthTag, parseMonthPrefix, quarterTag, rowCounts, rowProducts, shownQuarters,
  somedayChoices,
} from "@/lib/onething-matrix";
import { StreamMeta } from "@/lib/streams";
import { vaultApi } from "@/lib/vault-api";
import {
  ChecklistItemData, ChecklistLine, ItemCreate, NotebookEntryData, NotebooksData, PipelineItemData, PipelinesData, ProductData, QuarterData,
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
const lab = "mono w-10 shrink-0 text-[10px] tabular-nums";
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
  return (
    <form data-cell-add className="mt-1 flex min-w-0 flex-wrap items-center gap-1.5 px-1" onSubmit={(e) => {
      e.preventDefault();
      const text = draft.trim();
      if (text && !busy) void onAdd(text).then((ok) => ok && setDraft(""));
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
  onSelect: (sel: Sel) => void;
  onEdit: (id: string) => void;
  /** Tick (or reopen) an item. */
  onDone: (stream: string, item: PipelineItemData) => void;
}

/**
 * The ONE Thing Matrix, the default Plan view, lean (B-167): Stream | Someday (quarter goals, one line each: "26'Q4 ☐ goal #tag") |
 * Next ("DEC ☐ step #tag") | Now (★ the small domino on top). Empty quarters are hidden; each cell has one quiet + that opens a
 * single-line input. A title opens the item in the side inspector.
 */
export function OneThingMatrix({ streams, quarter, pipelines, notebooks, today, tz, label, busy, run, sel, onSelect, onEdit, onDone }: Props) {
  const [allQ, setAllQ] = useState(false);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [focus, setFocus] = useState<Record<string, string | null>>({});
  const [loose, setLoose] = useState<Record<string, boolean>>({});
  const [adding, setAdding] = useState<string | null>(null);     // "<col>:<stream>:<row>" cell input, "prod:<stream>"
  const [choice, setChoice] = useState<string>(quarter.quarter); // the Someday input's quarter (or LATER)
  const [editing, setEditing] = useState<{ key: string; text: string } | null>(null);
  const [opened, setOpened] = useState<Record<string, boolean>>({});

  // Show empty quarters survives a reload; the default hides them.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read once from storage after mount (no SSR mismatch)
    try { if (localStorage.getItem(QUARTERS_KEY) === "all") setAllQ(true); } catch { /* default: active quarters only */ }
  }, []);
  function toggleQuarters() {
    setAllQ(!allQ);
    try { localStorage.setItem(QUARTERS_KEY, allQ ? "active" : "all"); } catch { /* still applies for this visit */ }
  }

  const current = quarter.quarter;
  const week = pipelines.week;
  const thisMonth = today.slice(0, 7);
  const quarters = matrixQuarters(current, pipelines.quarters);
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
  const asLines = (list: ChecklistItemData[]): ChecklistLine[] => list.map((l) => ({ id: l.id, text: l.text, done: l.done, ...(l.product ? { product: l.product } : {}) }));
  const saveGoals = (s: string, q: string, next: ChecklistLine[]) => run(() => vaultApi.setPlanGoals(s, q, next));
  const tickGoal = (s: string, q: string, g: ChecklistItemData) =>
    q === current ? run(() => vaultApi.tickStreamItem(s, "goal", g.id, !g.done)) : saveGoals(s, q, asLines(linesOf(s, q)).map((l) => (l.id === g.id ? { ...l, done: !g.done } : l)));
  const addGoal = (s: string, q: string, row: MatrixRow, text: string) => {
    const product = rowProducts(row, productsOf(s))[0];
    return saveGoals(s, q, [...asLines(linesOf(s, q)), { text, ...(product ? { product } : {}) }]);
  };
  const renameGoal = (s: string, q: string, g: ChecklistItemData, text: string) =>
    saveGoals(s, q, asLines(linesOf(s, q)).map((l) => (l.id === g.id ? { ...l, text } : l)));
  const removeGoal = (s: string, q: string, g: ChecklistItemData) => saveGoals(s, q, asLines(linesOf(s, q)).filter((l) => l.id !== g.id));
  /** ↑ / ↓ on a goal: it trades places with the goal shown next to it in this row (PO-OWNER-1). */
  const swap = (s: string, q: string, g: ChecklistItemData, other: ChecklistItemData) => {
    const next = swapGoals(asLines(linesOf(s, q)), g.id, other.id);
    return next ? saveGoals(s, q, next) : Promise.resolve(false);
  };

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
  const reorder = (s: string, item: PipelineItemData, neighbour: PipelineItemData, direction: "up" | "down") => {
    const lane = (pipeOf(s)?.items ?? []).filter((i) => columnOf(i) === columnOf(item));
    const steps = Math.abs(lane.indexOf(item) - lane.indexOf(neighbour));
    void run(async () => { for (let k = 0; k < steps; k++) await vaultApi.reorderPipelineItem(s, item, direction); });
  };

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

  function goalLine(s: StreamMeta, row: MatrixRow, q: string, g: ChecklistItemData, first: boolean) {
    const key = `${s.id}:${row.slug ?? ""}`;
    const editKey = `${key}:${g.id}`;
    const on = focus[key] === g.id;
    const n = nestedCount(pipeOf(s.id)?.items ?? [], g.id);
    const isNow = q === current;
    const tag = <span className={`${lab} ${isNow ? "font-semibold text-[var(--accent)]" : "text-[var(--muted-foreground)]"} ${first ? "" : "opacity-40"}`}>{quarterTag(q)}</span>;
    if (editing?.key === editKey) {
      return (
        <form key={g.id} className={row1} onSubmit={(e) => {
          e.preventDefault();
          const text = editing.text.trim();
          if (text && text !== g.text) void renameGoal(s.id, q, g, text).then((ok) => ok && setEditing(null));
          else setEditing(null);
        }}>
          {tag}
          <input autoFocus value={editing.text} maxLength={300} aria-label={`Goal text: ${g.text}`} onChange={(e) => setEditing({ key: editKey, text: e.target.value })}
            onKeyDown={(e) => e.key === "Escape" && setEditing(null)} className={field} />
        </form>
      );
    }
    const shown = row.goals[q] ?? [];
    const up = shown[shown.indexOf(g) - 1], down = shown[shown.indexOf(g) + 1];
    const picked = sel?.kind === "goal" && sel.stream === s.id && sel.id === g.id;
    return (
      <div key={g.id} data-goal={g.id} data-picked={picked || undefined}
        className={`${row1} ${on ? "bg-[var(--accent-light)] shadow-[inset_2px_0_0_var(--accent)]" : "hover:bg-[var(--surface)]"} ${picked ? picked1 : ""}`}>
        {tag}
        <Checkbox checked={g.done} disabled={busy} label={`Goal reached: ${g.text}`} onChange={() => void tickGoal(s.id, q, g)} />
        <button type="button" title="Open the goal" onClick={() => onSelect({ kind: "goal", stream: s.id, quarter: q, id: g.id })}
          className={`line-clamp-2 min-w-0 flex-1 text-left text-small leading-snug [overflow-wrap:anywhere] hover:text-[var(--accent)] ${g.done ? "text-[var(--muted-foreground)] line-through" : ""}`}>
          <span className="sr-only">{g.text}</span><span aria-hidden="true"><TagText text={g.text} /></span>
        </button>
        {n.total > 0 && <span className="mono shrink-0 text-[10px] tabular-nums text-[var(--muted-foreground)]" title="tasks done / nested">{n.done}/{n.total}</span>}
        {on && <span className="mono shrink-0 text-[10px] text-[var(--accent)]" aria-hidden="true">◎</span>}
        <span className={ops}>
          <button type="button" aria-pressed={on} className={op} aria-label="Focus nested work" title="Show only the Next and Now work nested under this goal"
            onClick={() => setFocus({ ...focus, [key]: on ? null : g.id })}>◎</button>
          {up && <button type="button" disabled={busy} className={op} aria-label={`Move goal up: ${g.text}`} onClick={() => void swap(s.id, q, g, up)}>↑</button>}
          {down && <button type="button" disabled={busy} className={op} aria-label={`Move goal down: ${g.text}`} onClick={() => void swap(s.id, q, g, down)}>↓</button>}
          <button type="button" disabled={busy} className={op} aria-label={`To Next: ${g.text}`} title={`A ${monthTag(thisMonth)} milestone nested under this goal`}
            onClick={() => void addTo(s.id, row, "next", g.text, { month: thisMonth, goal: g.id })}>→ Next</button>
          <button type="button" disabled={busy} className={op} aria-label={`Edit goal: ${g.text}`} onClick={() => setEditing({ key: editKey, text: g.text })}>✎</button>
          <button type="button" disabled={busy} className={op} aria-label={`Remove goal: ${g.text}`} onClick={() => void removeGoal(s.id, q, g)}>×</button>
        </span>
      </div>
    );
  }

  function noteLine(s: StreamMeta, e: NotebookEntryData) {
    const key = noteKey(e);
    const blocker = e.kind === "blocker" && !!e.open;
    const picked = sel?.kind === "note" && sel.stream === s.id && sel.key === key;
    return (
      <div key={`n-${key}`} data-note={key} className={`${row1} ${blocker ? "bg-[var(--warn-light)]" : ""} ${picked ? picked1 : ""}`}>
        <span className={`${lab} ${blocker ? "text-[var(--destructive)]" : "text-[var(--muted-foreground)]"}`}>{blocker ? "⚠" : e.kind}</span>
        <button type="button" onClick={() => onSelect({ kind: "note", stream: s.id, key })} className="min-w-0 flex-1 truncate text-left text-xs leading-snug hover:text-[var(--accent)]">{e.title}</button>
      </div>
    );
  }

  function somedayCell(s: StreamMeta, row: MatrixRow) {
    const rowKey = `${s.id}:${row.slug}`;
    const open = !row.name || !collapsed[rowKey];
    const c = rowCounts(row);
    const addKey = `someday:${s.id}:${row.slug ?? ""}`;
    const moreKey = `more:${addKey}`;
    const later: (PipelineItemData | NotebookEntryData)[] = [...row.someday, ...row.notes];
    const { shown, more } = capped(later, CAPS.someday, !!opened[moreKey]);
    const firstGoal = quarters.map((q) => (row.goals[q] ?? [])[0]).find(Boolean);
    const openAdd = (q: string) => { setChoice(q); setAdding(addKey); };
    return (
      <td className="group/cell relative min-w-0 border-r border-[var(--rule)] px-2 py-1.5 align-top max-md:border-r-0">
        {row.name && (
          <div className="flex items-center gap-2 pr-6">
            <button type="button" aria-expanded={open} aria-label={`${row.name} in ${s.label}`} onClick={() => setCollapsed({ ...collapsed, [rowKey]: open })}
              className="mono inline-flex items-center gap-1 text-[10px] font-bold tracking-[0.06em] text-[var(--foreground)] hover:text-[var(--accent)]">
              <span aria-hidden="true">{open ? "▾" : "▸"}</span>{row.name}
            </button>
            <span className="mono text-[10px] text-[var(--muted-foreground)]" data-row-counts>{c.goals} goal{c.goals === 1 ? "" : "s"} · {c.next} next · {c.now} now</span>
          </div>
        )}
        {open ? (
          <div className={`grid pr-5 ${row.name ? "ml-1 border-l border-[var(--rule)] pl-1.5" : ""}`}>
            {shownQuarters(row, quarters, allQ).map((q) => {
              const goals = row.goals[q] ?? [];
              return (
                <div key={q} data-quarter={q}>
                  {goals.map((g, n) => goalLine(s, row, q, g, n === 0))}
                  {!goals.length && (
                    <button type="button" disabled={busy} onClick={() => openAdd(q)} aria-label={`Add a ${quarterTag(q)} goal in ${where(s, row)}`}
                      className={`${row1} w-full text-left text-[var(--muted-foreground)] opacity-60 hover:opacity-100`}>
                      <span className={lab}>{quarterTag(q)}</span><span className="text-[10px]">·</span>
                    </button>
                  )}
                </div>
              );
            })}
            {row.blockers.map((e) => noteLine(s, e))}
            {shown.map((x) => {
              if ("kind" in x) return noteLine(s, x);
              const on = isPicked(s, x.line);
              return (
                <div key={x.line} data-task={x.line} data-stream={s.id} data-check-row data-picked={on || undefined} className={`${row1} hover:bg-[var(--surface)] ${on ? picked1 : ""}`}>
                  <span className={`${lab} text-[var(--muted-foreground)] opacity-70`}>later</span>
                  <Checkbox checked={false} disabled={busy} label={`Done: ${x.text}`} onChange={() => onDone(s.id, x)} />
                  {title(s, row, x, "text-xs")}
                  <span className={ops}><button type="button" disabled={busy} className={op} aria-label={`To Next: ${x.text}`} onClick={() => toNext(s.id, x)}>→ Next</button></span>
                </div>
              );
            })}
            {more > 0 && <button type="button" className="mono px-1 text-left text-[10px] text-[var(--accent)] hover:underline" onClick={() => setOpened({ ...opened, [moreKey]: true })}>+{more} more</button>}
          </div>
        ) : (
          <p className="mono truncate pl-4 text-[10px] text-[var(--muted-foreground)]">{firstGoal ? firstGoal.text : "no goals yet · expand"}</p>
        )}
        {open && adding === addKey && (
          <LineAdd label={`New Someday in ${where(s, row)}`} busy={busy} onClose={() => setAdding(null)}
            placeholder={choice === LATER ? "someday, no quarter… #tag" : `a ${quarterTag(choice)} goal… #tag`}
            choices={somedayChoices(quarters).map((q) => ({ id: q, text: q === LATER ? "later" : quarterTag(q) }))} choice={choice} onChoice={setChoice}
            choiceLabel={`Quarter for the new Someday in ${where(s, row)}`}
            onAdd={(text) => (choice === LATER ? addTo(s.id, row, "backlog", text) : addGoal(s.id, choice, row, text))} />
        )}
        {open && plusFor(addKey, `Add to Someday in ${where(s, row)}`, () => setChoice(current))}
      </td>
    );
  }

  function nextCell(s: StreamMeta, row: MatrixRow) {
    const goal = focus[`${s.id}:${row.slug ?? ""}`] ?? null;
    const items = goal ? row.next.filter((i) => i.goal_ref === goal) : row.next;
    const plain = label === "all" && !goal;
    const addKey = `next:${s.id}:${row.slug ?? ""}`;
    return (
      <td data-col="next" className="group/cell relative min-w-0 border-r border-[var(--rule)] px-2 py-1.5 align-top max-md:border-r-0 max-md:border-t max-md:border-dashed">
        <span className="mono hidden text-[10px] text-[var(--muted-foreground)] max-md:block">Next</span>
        <div className="pr-5">
          {groupByMonth(items).map((g) => (
            <div key={g.month ?? "none"} data-month={g.month ?? "none"}>
              {g.items.map((item, at) => {
                const on = isPicked(s, item.line);
                const up = g.items[at - 1], down = g.items[at + 1];
                return (
                  <div key={item.line} data-task={item.line} data-stream={s.id} data-check-row data-picked={on || undefined} className={`${row1} hover:bg-[var(--surface)] ${on ? picked1 : ""}`}>
                    <span className={`${lab} text-[var(--muted-foreground)] ${at ? "opacity-40" : ""}`}>{g.month ? g.tag : "—"}</span>
                    <Checkbox checked={false} disabled={busy} label={`Done: ${item.text}`} onChange={() => onDone(s.id, item)} />
                    {title(s, row, item)}
                    {(item.timer_started_at || item.deadline_at || item.link) && <span className="shrink-0 text-[10px]"><CaptureLine item={item} tz={tz} /></span>}
                    <span className={ops}>
                      {plain && up && <button type="button" disabled={busy} className={op} aria-label={`Move up: ${item.text}`} onClick={() => reorder(s.id, item, up, "up")}>↑</button>}
                      {plain && down && <button type="button" disabled={busy} className={op} aria-label={`Move down: ${item.text}`} onClick={() => reorder(s.id, item, down, "down")}>↓</button>}
                      <button type="button" disabled={busy} className={op} aria-label={`To Someday: ${item.text}`} title="Back to Someday (Later)" onClick={() => move(s.id, item, "backlog")}>← Someday</button>
                      <button type="button" disabled={busy} className={op} aria-label={`To Now: ${item.text}`} onClick={() => move(s.id, item, "now")}>→ Now</button>
                    </span>
                  </div>
                );
              })}
            </div>
          ))}
          {items.length === 0 && adding !== addKey && <span className="mono px-1 text-[var(--muted-foreground)] opacity-40">·</span>}
        </div>
        {adding === addKey && (
          <LineAdd label={`New Next in ${where(s, row)}`} placeholder={`${monthTag(thisMonth)} - next step #tag`} busy={busy} onClose={() => setAdding(null)}
            onAdd={(raw) => { const p = parseMonthPrefix(raw, today); return addTo(s.id, row, "next", p.text, { month: p.month ?? thisMonth }); }} />
        )}
        {plusFor(addKey, `Add to Next in ${where(s, row)}`)}
      </td>
    );
  }

  function nowCell(s: StreamMeta, row: MatrixRow) {
    const goal = focus[`${s.id}:${row.slug ?? ""}`] ?? null;
    const items = goal ? row.now.filter((i) => i.goal_ref === goal) : row.now;
    const addKey = `now:${s.id}:${row.slug ?? ""}`;
    return (
      <td data-col="now" className="group/cell relative min-w-0 bg-[var(--accent-light)] px-2 py-1.5 align-top max-md:border-t max-md:border-dashed max-md:border-[var(--rule)]">
        <span className="mono hidden text-[10px] text-[var(--accent)] max-md:block">Now</span>
        <div className="pr-5">
          {items.map((item) => {
            const domino = item.focus === week;
            const on = isPicked(s, item.line);
            return (
              <div key={item.line} data-task={item.line} data-stream={s.id} data-check-row data-domino={domino || undefined} data-picked={on || undefined}
                className={`${row1} ${domino ? "bg-[var(--background)] shadow-[inset_2px_0_0_var(--accent)]" : "hover:bg-[var(--background)]"} ${on ? picked1 : ""}`}>
                <Checkbox checked={false} disabled={busy} label={`Done: ${item.text}`} onChange={() => onDone(s.id, item)} />
                {domino && <span className="mono shrink-0 text-[10px] text-[var(--accent)]" aria-label="Small domino">★</span>}
                {title(s, row, item, domino ? "font-semibold" : "")}
                {(item.timer_started_at || item.deadline_at) && <span className="shrink-0 text-[10px]"><CaptureLine item={{ ...item, link: null }} tz={tz} /></span>}
                <span className={ops}>
                  {s.weekly && !domino && <button type="button" disabled={busy} className={op} aria-label={`Make the small domino: ${item.text}`} onClick={() => void run(() => vaultApi.focusPipelineItem(s.id, item))}>★</button>}
                  <button type="button" disabled={busy} className={op} aria-label={`Back to Next: ${item.text}`} onClick={() => move(s.id, item, "next")}>← Next</button>
                  <button type="button" disabled={busy} className={op} aria-label={`To today: ${item.text}`} onClick={() => void run(() => vaultApi.patchItem(item.line, { day: today }))}>→ Today</button>
                </span>
              </div>
            );
          })}
          {items.length === 0 && adding !== addKey && <span className="mono px-1 text-[var(--muted-foreground)] opacity-40">·</span>}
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

  const th = "mono sticky top-11 z-10 border-r border-[var(--rule)] bg-[var(--surface)] px-2 py-1.5 text-left font-semibold";
  return (
    <div data-testid="plan-matrix">
      <div role="group" aria-label="Matrix options" className="flex flex-wrap items-center justify-end gap-1.5 border-b border-[var(--border)] px-3 py-1.5">
        <button type="button" aria-pressed={allQ} onClick={toggleQuarters} className={tool}
          title={allQ ? "Hide the quarters with no goals" : `Show every quarter of the stack (${quarterTag(quarters[0])}–${quarterTag(quarters[quarters.length - 1])})`}>
          {allQ ? "Active quarters only" : "Show empty quarters"}
        </button>
        {anyProducts && (
          <button type="button" onClick={() => setCollapsed(anyCollapsed ? {} : Object.fromEntries(productKeys.map((k) => [k, true])))} className={tool}>
            {anyCollapsed ? "Expand products" : "Collapse products"}
          </button>
        )}
      </div>
      <table aria-label="ONE Thing Matrix" className="w-full table-fixed border-collapse text-small max-md:block">
        <colgroup className="max-md:hidden"><col className="w-[6.5rem]" /><col className="w-[38%]" /><col /><col /></colgroup>
        <thead className="max-md:hidden">
          <tr className="border-b border-[var(--foreground)]/30 align-bottom">
            <th scope="col" className={`${th} font-medium text-[var(--muted-foreground)]`}>Stream</th>
            <th scope="col" className={th}>Someday <span className="font-normal text-[var(--muted-foreground)]">· {quarterTag(quarters[0])} → {quarterTag(quarters[quarters.length - 1])}</span></th>
            <th scope="col" className={th}>Next <span className="font-normal text-[var(--muted-foreground)]">· month</span></th>
            <th scope="col" className={`${th} border-r-0 bg-[var(--accent-light)] text-[var(--accent)]`}>Now <span className="font-normal">· ★ {weekText(week)}</span></th>
          </tr>
        </thead>
        {streams.map((s) => {
          const products = productsOf(s.id);
          const rows = matrixRows({
            products, items: pipeOf(s.id)?.items ?? [], entries: entriesOf(s.id), quarters, linesOf: (q) => linesOf(s.id, q), week, today, label, keepUnassigned: !!loose[s.id],
          });
          return (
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
          );
        })}
      </table>
    </div>
  );
}
