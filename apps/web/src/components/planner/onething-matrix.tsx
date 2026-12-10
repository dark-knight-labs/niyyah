"use client";

import { useEffect, useState } from "react";
import { Checkbox } from "@/components/routine/checkbox";
import { CaptureLine, Sel, noteKey } from "@/components/planner/lane-board";
import { CAPS, LabelFilter, capped, columnOf, nestedCount, weekText } from "@/lib/plan-v2";
import {
  MatrixRow, groupByMonth, matrixQuarters, matrixRows, monthTag, parseMonthPrefix, quarterTag, rowCounts, rowProducts, shownQuarters,
} from "@/lib/onething-matrix";
import { StreamMeta } from "@/lib/streams";
import { vaultApi } from "@/lib/vault-api";
import {
  ChecklistItemData, ChecklistLine, ItemCreate, NotebookEntryData, NotebooksData, PipelineItemData, PipelinesData, ProductData, QuarterData,
} from "@/lib/vault-types";

type Run = (action: () => Promise<unknown>) => Promise<boolean>;

const QUARTERS_KEY = "niy-plan-matrix-quarters";
const op = "mono inline-flex min-h-6 shrink-0 items-center border border-[var(--rule)] bg-[var(--background)] px-1.5 text-[10px] text-[var(--muted-foreground)] hover:border-[var(--accent)] hover:text-[var(--accent)] disabled:opacity-40";
/** Row actions show on hover or keyboard focus (always on touch widths). */
const ops = "flex shrink-0 items-center gap-1 opacity-0 transition-opacity group-hover/row:opacity-100 group-focus-within/row:opacity-100 max-md:opacity-100";
const ghost = "mono text-left text-[11px] italic text-[var(--muted-foreground)] opacity-70 hover:text-[var(--accent)] hover:opacity-100 disabled:opacity-40";
const field = "min-w-0 flex-1 border border-dashed border-[var(--rule)] bg-transparent px-2 py-1 text-xs outline-none focus:border-solid focus:border-[var(--accent)] focus:bg-[var(--background)]";
const tool = "mono inline-flex min-h-8 items-center border border-[var(--rule)] bg-[var(--surface)] px-2.5 text-[var(--muted-foreground)] hover:text-[var(--foreground)] aria-pressed:border-[var(--foreground)] aria-pressed:bg-[var(--foreground)] aria-pressed:text-[var(--background)]";

/** A dashed one-line input that writes on Enter and clears itself when the write went through. */
function CellAdd({ label, placeholder, busy, onAdd, autoFocus = false, onCancel }: {
  label: string; placeholder: string; busy: boolean; onAdd: (text: string) => Promise<boolean>; autoFocus?: boolean; onCancel?: () => void;
}) {
  const [draft, setDraft] = useState("");
  return (
    <form className="mt-1.5 flex gap-1 opacity-80 focus-within:opacity-100 hover:opacity-100" onSubmit={(e) => {
      e.preventDefault();
      const text = draft.trim();
      if (text && !busy) void onAdd(text).then((ok) => ok && setDraft(""));
    }}>
      <input value={draft} maxLength={300} aria-label={label} placeholder={placeholder} autoFocus={autoFocus} onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Escape") { setDraft(""); onCancel?.(); } }} className={field} />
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
 * The ONE Thing Matrix, the default Plan view: Stream | Someday (quarter goals 26'Q4 -> 27'Q4 per product) | Next (month milestones) |
 * Now (work on this, the small domino pinned on top). Every cell writes in place; a title opens the item in the side inspector.
 */
export function OneThingMatrix({ streams, quarter, pipelines, notebooks, today, tz, label, busy, run, sel, onSelect, onEdit, onDone }: Props) {
  const [allQ, setAllQ] = useState(true);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [focus, setFocus] = useState<Record<string, string | null>>({});
  const [loose, setLoose] = useState<Record<string, boolean>>({});
  const [adding, setAdding] = useState<string | null>(null);     // "<stream>:<row>:<quarter>" goal input, "prod:<stream>", "someday:<stream>:<row>"
  const [editing, setEditing] = useState<{ key: string; text: string } | null>(null);
  const [opened, setOpened] = useState<Record<string, boolean>>({});

  // All quarters / Active quarters survives a reload.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read once from storage after mount (no SSR mismatch)
    try { if (localStorage.getItem(QUARTERS_KEY) === "active") setAllQ(false); } catch { /* default All quarters */ }
  }, []);
  function toggleQuarters() {
    setAllQ(!allQ);
    try { localStorage.setItem(QUARTERS_KEY, allQ ? "active" : "all"); } catch { /* still applies for this visit */ }
  }

  const current = quarter.quarter;
  const week = pipelines.week;
  const thisMonth = today.slice(0, 7);
  const quarters = matrixQuarters(current, pipelines.quarters);
  const months = [0, 1, 2].map((k) => monthTag(`2000-${String(((Number(thisMonth.slice(5)) - 1 + k) % 12) + 1).padStart(2, "0")}`));
  const pipeOf = (id: string) => pipelines.streams.find((s) => s.stream === id);
  const productsOf = (id: string): ProductData[] => pipeOf(id)?.products ?? [];
  const entriesOf = (id: string): NotebookEntryData[] => notebooks?.streams.find((n) => n.stream === id)?.entries ?? [];
  const linesOf = (id: string, q: string): ChecklistItemData[] =>
    q === current ? quarter.streams.find((s) => s.stream === id)?.goal_checklist ?? [] : pipeOf(id)?.quarter_goals?.find((x) => x.quarter === q)?.goals ?? [];
  const anyProducts = streams.some((s) => productsOf(s.id).length);
  const productKeys = streams.flatMap((s) => productsOf(s.id).map((p) => `${s.id}:${p.slug}`));
  const anyCollapsed = productKeys.some((k) => collapsed[k]);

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
  function title(s: StreamMeta, item: PipelineItemData, extra = "") {
    const picked = sel?.kind === "item" && sel.stream === s.id && sel.line === item.line;
    return { picked, node: (
      <button type="button" onClick={() => onSelect({ kind: "item", stream: s.id, line: item.line })}
        className={`min-w-0 flex-1 text-left text-small leading-snug hover:text-[var(--accent)] ${extra}`}>{item.text}</button>
    ) };
  }

  function goalLine(s: StreamMeta, row: MatrixRow, q: string, g: ChecklistItemData) {
    const key = `${s.id}:${row.slug ?? ""}`;
    const editKey = `${key}:${g.id}`;
    const on = focus[key] === g.id;
    const n = nestedCount(pipeOf(s.id)?.items ?? [], g.id);
    if (editing?.key === editKey) {
      return (
        <form key={g.id} className="flex gap-1" onSubmit={(e) => {
          e.preventDefault();
          const text = editing.text.trim();
          if (text && text !== g.text) void renameGoal(s.id, q, g, text).then((ok) => ok && setEditing(null));
          else setEditing(null);
        }}>
          <input autoFocus value={editing.text} maxLength={300} aria-label={`Goal text: ${g.text}`} onChange={(e) => setEditing({ key: editKey, text: e.target.value })}
            onKeyDown={(e) => e.key === "Escape" && setEditing(null)} className={field} />
        </form>
      );
    }
    return (
      <div key={g.id} data-goal={g.id} className={`group/row flex min-h-7 items-center gap-1.5 px-1 ${on ? "bg-[var(--accent-light)] shadow-[inset_2px_0_0_var(--accent)]" : ""}`}>
        <Checkbox checked={g.done} disabled={busy} label={`Goal reached: ${g.text}`} onChange={() => void tickGoal(s.id, q, g)} />
        <button type="button" aria-pressed={on} title="Show only the Next and Now work nested under this goal" onClick={() => setFocus({ ...focus, [key]: on ? null : g.id })}
          className={`min-w-0 flex-1 text-left text-small leading-snug hover:text-[var(--accent)] ${g.done ? "text-[var(--muted-foreground)] line-through" : ""}`}>{g.text}</button>
        {n.total > 0 && <span className="mono shrink-0 tabular-nums text-[var(--muted-foreground)]" title="tasks done / nested">{n.done}/{n.total}</span>}
        <span className={ops}>
          <button type="button" disabled={busy} className={op} aria-label={`To Next: ${g.text}`} title={`A ${monthTag(thisMonth)} milestone nested under this goal`}
            onClick={() => void addTo(s.id, row, "next", g.text, { month: thisMonth, goal: g.id })}>→ Next</button>
          <button type="button" disabled={busy} className={op} aria-label={`Edit goal: ${g.text}`} onClick={() => setEditing({ key: editKey, text: g.text })}>✎</button>
          <button type="button" disabled={busy} className={op} aria-label={`Remove goal: ${g.text}`} onClick={() => void removeGoal(s.id, q, g)}>×</button>
        </span>
      </div>
    );
  }

  function quarterStack(s: StreamMeta, row: MatrixRow) {
    return (
      <div className={`grid gap-1 ${row.name ? "ml-1 border-l border-[var(--rule)] pl-3" : ""}`}>
        {shownQuarters(row, quarters, allQ).map((q) => {
          const goals = row.goals[q] ?? [];
          const key = `${s.id}:${row.slug ?? ""}:${q}`;
          const isNow = q === current;
          return (
            <div key={q} data-quarter={q} className={`flex items-start gap-2 px-1.5 py-1 hover:bg-[var(--surface)] ${isNow ? "bg-[var(--surface)]" : ""}`}>
              <span className={`mono w-12 shrink-0 pt-1 font-semibold ${isNow ? "text-[var(--accent)]" : "text-[var(--muted-foreground)]"}`}>{quarterTag(q)}</span>
              <div className="grid min-w-0 flex-1 gap-0.5">
                {goals.map((g) => goalLine(s, row, q, g))}
                {adding === key ? (
                  <CellAdd autoFocus label={`New ${quarterTag(q)} goal in ${s.label}${row.name ? ` · ${row.name}` : ""}`} placeholder={`A ${quarterTag(q)} goal…`} busy={busy}
                    onCancel={() => setAdding(null)} onAdd={(text) => addGoal(s.id, q, row, text).then((ok) => { if (ok) setAdding(null); return ok; })} />
                ) : (
                  <button type="button" disabled={busy} className={`${ghost} min-h-6`} aria-label={`Add a ${quarterTag(q)} goal in ${s.label}${row.name ? ` · ${row.name}` : ""}`}
                    onClick={() => setAdding(key)}>{goals.length ? "+ goal" : `— add ${quarterTag(q)} goal`}</button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    );
  }

  function noteLine(s: StreamMeta, e: NotebookEntryData) {
    const key = noteKey(e);
    const blocker = e.kind === "blocker" && !!e.open;
    const picked = sel?.kind === "note" && sel.stream === s.id && sel.key === key;
    return (
      <div key={`n-${key}`} data-note={key} className={`flex min-h-7 items-center gap-1.5 px-1.5 ${blocker ? "bg-[var(--warn-light)]" : ""} ${picked ? "outline outline-2 outline-offset-[-2px] outline-[var(--accent)]" : ""}`}>
        <span className={`mono shrink-0 text-[10px] ${blocker ? "text-[var(--destructive)]" : "text-[var(--muted-foreground)]"}`}>{blocker ? "⚠ blocker" : e.kind}</span>
        <button type="button" onClick={() => onSelect({ kind: "note", stream: s.id, key })} className="min-w-0 flex-1 text-left text-xs leading-snug hover:text-[var(--accent)]">{e.title}</button>
      </div>
    );
  }

  /** Someday that is not a quarter goal: open blockers (never hidden), backlog items and notes, capped, with add and → Next. */
  function somedayList(s: StreamMeta, row: MatrixRow, any: boolean) {
    const key = `someday:${s.id}:${row.slug ?? ""}`;
    const list: (PipelineItemData | NotebookEntryData)[] = [...row.someday, ...row.notes];
    const { shown, more } = capped(list, CAPS.someday, !!opened[key]);
    return (
      <div className={`mt-1.5 grid gap-0.5 ${any ? "border-t border-dashed border-[var(--rule)] pt-1.5" : ""}`} data-col="someday" data-someday={row.slug ?? ""}>
        {any && <span className="mono text-[10px] text-[var(--muted-foreground)]">Someday · backlog {row.someday.length + row.blockers.length + row.notes.length}</span>}
        {row.blockers.map((e) => noteLine(s, e))}
        {shown.map((x) => {
          if ("kind" in x) return noteLine(s, x);
          const t = title(s, x, "text-xs");
          return (
            <div key={x.line} data-task={x.line} data-stream={s.id} data-check-row data-picked={t.picked || undefined}
              className={`group/row flex min-h-7 items-center gap-1.5 px-1.5 hover:bg-[var(--surface)] ${t.picked ? "outline outline-2 outline-offset-[-2px] outline-[var(--accent)]" : ""}`}>
              <Checkbox checked={false} disabled={busy} label={`Done: ${x.text}`} onChange={() => onDone(s.id, x)} />
              {t.node}
              <span className={ops}><button type="button" disabled={busy} className={op} aria-label={`To Next: ${x.text}`} onClick={() => toNext(s.id, x)}>→ Next</button></span>
            </div>
          );
        })}
        {more > 0 && <button type="button" className="mono px-1.5 text-left text-[var(--accent)] hover:underline" onClick={() => setOpened({ ...opened, [key]: true })}>+{more} more</button>}
        {adding === key ? (
          <CellAdd autoFocus label={`New Someday in ${s.label}${row.name ? ` · ${row.name}` : ""}`} placeholder="+ someday…" busy={busy} onCancel={() => setAdding(null)}
            onAdd={(text) => addTo(s.id, row, "backlog", text)} />
        ) : (
          <button type="button" disabled={busy} className={`${ghost} min-h-6 px-1.5`} onClick={() => setAdding(key)}>+ someday…</button>
        )}
      </div>
    );
  }

  function somedayCell(s: StreamMeta, row: MatrixRow) {
    const key = `${s.id}:${row.slug}`;
    const open = !row.name || !collapsed[key];
    const c = rowCounts(row);
    const first = (row.goals[current] ?? [])[0];
    const hasSomeday = row.someday.length + row.blockers.length + row.notes.length > 0;
    return (
      <td className="min-w-0 border-r border-[var(--rule)] px-3 py-2.5 align-top max-md:border-r-0">
        {row.name && (
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <button type="button" aria-expanded={open} aria-label={`${row.name} in ${s.label}`} onClick={() => setCollapsed({ ...collapsed, [key]: open })}
              className="mono inline-flex items-center gap-1.5 font-bold tracking-[0.06em] text-[var(--foreground)] hover:text-[var(--accent)]">
              <span aria-hidden="true">{open ? "▾" : "▸"}</span>{row.name}
            </button>
            <span className="mono text-[10px] text-[var(--muted-foreground)]" data-row-counts>{c.goals} goal{c.goals === 1 ? "" : "s"} · {c.next} next · {c.now} now</span>
          </div>
        )}
        {open ? (
          <>
            {quarterStack(s, row)}
            {somedayList(s, row, hasSomeday)}
          </>
        ) : (
          <p className="mono truncate pl-4 text-[10px] text-[var(--muted-foreground)]">{first ? first.text : `${quarterTag(quarters[0])}–${quarterTag(quarters[quarters.length - 1])} goals · expand`}</p>
        )}
      </td>
    );
  }

  function nextCell(s: StreamMeta, row: MatrixRow) {
    const goal = focus[`${s.id}:${row.slug ?? ""}`] ?? null;
    const items = goal ? row.next.filter((i) => i.goal_ref === goal) : row.next;
    const plain = label === "all" && !goal;
    return (
      <td data-col="next" className="min-w-0 border-r border-[var(--rule)] px-3 py-2.5 align-top max-md:border-r-0 max-md:border-t max-md:border-dashed">
        <span className="mono mb-1 hidden text-[10px] text-[var(--muted-foreground)] max-md:block">Next</span>
        {groupByMonth(items).map((g) => (
          <div key={g.month ?? "none"} data-month={g.month ?? "none"} className="mb-2 last:mb-0">
            <p className="mono mb-0.5 font-bold text-[var(--muted-foreground)]">{g.tag} <span className="opacity-50">—</span></p>
            {g.items.map((item, at) => {
              const t = title(s, item);
              const up = g.items[at - 1], down = g.items[at + 1];
              return (
                <div key={item.line} data-task={item.line} data-stream={s.id} data-check-row data-picked={t.picked || undefined}
                  className={`group/row grid gap-0.5 border border-transparent px-1.5 py-1 hover:border-[var(--rule)] hover:bg-[var(--surface)] ${t.picked ? "outline outline-2 outline-offset-[-2px] outline-[var(--accent)]" : ""}`}>
                  <div className="flex min-h-6 items-center gap-1.5">
                    <Checkbox checked={false} disabled={busy} label={`Done: ${item.text}`} onChange={() => onDone(s.id, item)} />
                    {t.node}
                    <span className={ops}>
                      {plain && up && <button type="button" disabled={busy} className={op} aria-label={`Move up: ${item.text}`} onClick={() => reorder(s.id, item, up, "up")}>↑</button>}
                      {plain && down && <button type="button" disabled={busy} className={op} aria-label={`Move down: ${item.text}`} onClick={() => reorder(s.id, item, down, "down")}>↓</button>}
                      <button type="button" disabled={busy} className={op} aria-label={`To Now: ${item.text}`} onClick={() => move(s.id, item, "now")}>→ Now</button>
                    </span>
                  </div>
                  <div className="pl-7 text-[11px]"><CaptureLine item={item} tz={tz} /></div>
                </div>
              );
            })}
          </div>
        ))}
        {items.length === 0 && <span className="mono text-[var(--muted-foreground)] opacity-50">·</span>}
        <CellAdd label={`New Next in ${s.label}${row.name ? ` · ${row.name}` : ""}`} placeholder={`+ ${monthTag(thisMonth)} - next step…`} busy={busy}
          onAdd={(raw) => { const p = parseMonthPrefix(raw, today); return addTo(s.id, row, "next", p.text, { month: p.month ?? thisMonth }); }} />
      </td>
    );
  }

  function nowCell(s: StreamMeta, row: MatrixRow) {
    const goal = focus[`${s.id}:${row.slug ?? ""}`] ?? null;
    const items = goal ? row.now.filter((i) => i.goal_ref === goal) : row.now;
    return (
      <td data-col="now" className="min-w-0 bg-[var(--accent-light)] px-3 py-2.5 align-top max-md:border-t max-md:border-dashed max-md:border-[var(--rule)]">
        <span className="mono mb-1 hidden text-[10px] text-[var(--accent)] max-md:block">Now</span>
        {items.map((item) => {
          const domino = item.focus === week;
          const t = title(s, item, domino ? "font-semibold" : "");
          return (
            <div key={item.line} data-task={item.line} data-stream={s.id} data-check-row data-domino={domino || undefined} data-picked={t.picked || undefined}
              className={`group/row mb-1 grid gap-0.5 border px-1.5 py-1 ${domino ? "border-[var(--accent)] bg-[var(--background)] shadow-[inset_3px_0_0_var(--accent)]" : "border-transparent hover:border-[var(--rule)] hover:bg-[var(--background)]"} ${t.picked ? "outline outline-2 outline-offset-[-2px] outline-[var(--accent)]" : ""}`}>
              <div className="flex min-h-6 items-center gap-1.5">
                <Checkbox checked={false} disabled={busy} label={`Done: ${item.text}`} onChange={() => onDone(s.id, item)} />
                {domino && <span className="text-[var(--accent)]" aria-label="Small domino">★</span>}
                {t.node}
                <span className={ops}>
                  {s.weekly && !domino && <button type="button" disabled={busy} className={op} aria-label={`Make the small domino: ${item.text}`} onClick={() => void run(() => vaultApi.focusPipelineItem(s.id, item))}>★</button>}
                  <button type="button" disabled={busy} className={op} aria-label={`To today: ${item.text}`} onClick={() => void run(() => vaultApi.patchItem(item.line, { day: today }))}>→ Today</button>
                  <button type="button" disabled={busy} className={op} aria-label={`Back to Next: ${item.text}`} onClick={() => move(s.id, item, "next")}>← Next</button>
                </span>
              </div>
              <div className="pl-7 text-[11px]"><CaptureLine item={item} tz={tz} /></div>
            </div>
          );
        })}
        {items.length === 0 && <span className="mono text-[var(--muted-foreground)] opacity-50">·</span>}
        <CellAdd label={`New Now in ${s.label}${row.name ? ` · ${row.name}` : ""}`} placeholder="+ work on this now…" busy={busy} onAdd={(text) => addTo(s.id, row, "now", text)} />
      </td>
    );
  }

  function gutter(s: StreamMeta, rows: MatrixRow[], products: ProductData[]) {
    const blockers = rows.flatMap((r) => r.blockers);
    const key = `prod:${s.id}`;
    const hasLoose = rows.some((r) => r.slug === "none");
    return (
      <td rowSpan={rows.length} className="border-r border-[var(--rule)] bg-[var(--surface)] px-2.5 py-2.5 align-top max-md:border-r-0"
        style={{ borderLeft: `3px solid ${s.color}` }}>
        <div className="grid justify-items-start gap-1.5">
          <span className="mono block text-xs font-bold tracking-[0.08em]" style={{ color: s.color }}>{s.label}</span>
          {blockers.length > 0 && (
            <button type="button" onClick={() => onSelect({ kind: "note", stream: s.id, key: noteKey(blockers[0]) })} aria-label={`${blockers.length} blocked in ${s.label}`}
              className="mono bg-[var(--warn-light)] px-1.5 text-[10px] text-[var(--destructive)] hover:underline">⚠ {blockers.length}</button>
          )}
          <button type="button" onClick={() => onEdit(s.id)} aria-label={`Edit ${s.label}`} className="mono text-[10px] text-[var(--accent)] hover:underline">Edit</button>
          {adding === key ? (
            <form className="w-full" onSubmit={(e) => {
              e.preventDefault();
              const name = (new FormData(e.currentTarget).get("name") as string ?? "").trim();
              if (name) void run(() => vaultApi.addProduct(s.id, name)).then((ok) => ok && setAdding(null));
            }}>
              <input name="name" autoFocus maxLength={60} aria-label={`New product for ${s.label}`} placeholder="PRODUCT" onKeyDown={(e) => e.key === "Escape" && setAdding(null)}
                className="w-full min-w-0 border border-[var(--accent)] bg-[var(--background)] px-1 py-0.5 text-[11px] outline-none" />
            </form>
          ) : (
            <button type="button" disabled={busy} onClick={() => setAdding(key)} aria-label={`Add a product to ${s.label}`}
              className="mono border border-[var(--rule)] px-1.5 text-[10px] text-[var(--muted-foreground)] hover:border-[var(--foreground)] hover:text-[var(--foreground)]">+ prod</button>
          )}
          {products.length > 0 && !hasLoose && (
            <button type="button" onClick={() => setLoose({ ...loose, [s.id]: true })} className="mono text-left text-[10px] text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
              title="A row for goals and work that belong to the stream, not one product">+ stream-level</button>
          )}
        </div>
      </td>
    );
  }

  return (
    <div data-testid="plan-matrix">
      <div role="group" aria-label="Matrix options" className="flex flex-wrap items-center gap-2 border-b border-[var(--border)] px-4 py-2">
        <span className="mono mr-auto text-[var(--muted-foreground)]">Read left → right: quarter goals ▸ month ▸ this week</span>
        <button type="button" aria-pressed={allQ} onClick={toggleQuarters} className={tool}
          title={allQ ? "Show only the current quarter and those with goals" : "Show every quarter of the stack"}>
          {allQ ? `All quarters (${quarterTag(quarters[0])}–${quarterTag(quarters[quarters.length - 1])})` : "Active quarters"}
        </button>
        {anyProducts && (
          <button type="button" onClick={() => setCollapsed(anyCollapsed ? {} : Object.fromEntries(productKeys.map((k) => [k, true])))} className={tool}>
            {anyCollapsed ? "Expand all products" : "Collapse all products"}
          </button>
        )}
      </div>
      <table aria-label="ONE Thing Matrix" className="w-full table-fixed border-collapse text-small max-md:block">
        <colgroup className="max-md:hidden"><col className="w-[7.5rem]" /><col className="w-[38%]" /><col /><col /></colgroup>
        <thead className="max-md:hidden">
          <tr className="border-b border-[var(--foreground)]/40 bg-[var(--surface)] text-left align-bottom">
            <th scope="col" className="mono sticky top-11 z-10 border-r border-[var(--rule)] bg-[var(--surface)] px-2.5 py-2 font-medium text-[var(--muted-foreground)]">Stream</th>
            <th scope="col" className="sticky top-11 z-10 border-r border-[var(--rule)] bg-[var(--surface)] px-3 py-2 font-normal">
              <span className="flex items-baseline justify-between gap-2"><b className="mono">Someday · Quarterly goals</b>
                <span className="mono text-[var(--muted-foreground)]">{quarterTag(quarters[0])} → {quarterTag(quarters[quarters.length - 1])}</span></span>
              <span className="mono mt-0.5 block text-[10px] text-[var(--muted-foreground)]">per stream &amp; product · → Next makes a month milestone</span>
            </th>
            <th scope="col" className="sticky top-11 z-10 border-r border-[var(--rule)] bg-[var(--surface)] px-3 py-2 font-normal">
              <span className="flex items-baseline justify-between gap-2"><b className="mono">Next · Month milestones</b>
                <span className="mono text-[var(--muted-foreground)]">{months.join(" · ")}</span></span>
              <span className="mono mt-0.5 block text-[10px] text-[var(--muted-foreground)]">“JAN - step” sets the month · → Now</span>
            </th>
            <th scope="col" className="sticky top-11 z-10 bg-[var(--accent-light)] px-3 py-2 font-normal">
              <span className="flex items-baseline justify-between gap-2"><b className="mono text-[var(--accent)]">Now · Work on this</b>
                <span className="mono text-[var(--accent)]">★ {weekText(week)} domino</span></span>
              <span className="mono mt-0.5 block text-[10px] text-[var(--muted-foreground)]">this week · ★ stays on top</span>
            </th>
          </tr>
        </thead>
        {streams.map((s) => {
          const products = productsOf(s.id);
          const rows = matrixRows({
            products, items: pipeOf(s.id)?.items ?? [], entries: entriesOf(s.id), quarters, linesOf: (q) => linesOf(s.id, q), week, today, label, keepUnassigned: !!loose[s.id],
          });
          return (
            <tbody key={s.id} data-matrix-stream={s.id} aria-label={s.label} className="border-t border-[var(--foreground)]/40 max-md:block max-md:border-t-2">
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
