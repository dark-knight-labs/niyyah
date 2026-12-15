"use client";

import { useEffect, useState } from "react";
import { Checkbox } from "@/components/routine/checkbox";
import { CaptureLine, Sel, noteKey } from "@/components/planner/lane-board";
import { NestedWork } from "@/components/planner/nested-work";
import { QuarterBadgePicker } from "@/components/planner/quarter-picker";
import { QueuedGoalList } from "@/components/planner/quarter-slot";
import { quietAction } from "@/components/planner/assembly-tray";
import { extraTags, splitTags } from "@/lib/inline-tags";
import { ordered } from "@/lib/onething";
import {
  LATER, MatrixRow, defaultRailTab, doneGoals, groupByMonth, matrixRowKey, monthTag, parseMonthPrefix, primaryRowGoal,
  quarterTag, rowHiddenDepth, rowQuarterTabs, somedayChoices, streamMatrixSummary,
} from "@/lib/onething-matrix";
import { demotedGoalId, quarterSlot, shouldAutoExpandNested, splitStage, type QueuedGoal } from "@/lib/plan-assembly";
import { pullGoal } from "@/lib/plan-assembly-writes";
import { LabelFilter, nestedCount, weekText } from "@/lib/plan-v2";
import { deleteWarning } from "@/lib/plan-v3";
import { StreamMeta } from "@/lib/streams";
import { vaultApi } from "@/lib/vault-api";
import { ChecklistItemData, ItemCreate, NotebookEntryData, PipelineItemData, ProductData } from "@/lib/vault-types";

type Run = (action: () => Promise<unknown>) => Promise<boolean>;

const op = "mono inline-flex min-h-5 shrink-0 items-center px-1 text-[10px] text-[var(--muted-foreground)] hover:text-[var(--accent)] disabled:opacity-40";
const ops = "pointer-events-none absolute bottom-full right-0 z-20 flex shrink-0 items-center border border-[var(--rule)] bg-[var(--surface)] opacity-0 transition-opacity group-hover/row:pointer-events-auto group-hover/row:opacity-100 group-has-[:focus-visible]/row:pointer-events-auto group-has-[:focus-visible]/row:opacity-100 max-md:pointer-events-auto max-md:static max-md:border-0 max-md:bg-transparent max-md:opacity-100";
const picked1 = "outline outline-2 outline-offset-[-2px] outline-[var(--accent)]";
const field = "min-w-0 flex-1 border-0 border-b border-[var(--accent)] bg-transparent px-1 py-0.5 text-xs outline-none";
const tbBtn = "mono inline-flex h-[22px] shrink-0 items-center gap-1 border border-[var(--rule)] bg-[var(--surface)] px-1.5 text-[10px] text-[var(--foreground)] hover:border-[var(--control-border)] hover:bg-[var(--muted)] disabled:opacity-40";
const sgBtn = "mono inline-flex h-[21px] shrink-0 items-center border border-[var(--border)] bg-[var(--surface)] px-2 text-[9.5px] tracking-[0.03em] text-[var(--muted-foreground)] hover:border-[var(--control-border)] hover:text-[var(--foreground)] disabled:opacity-40";
const gridCols = "md:grid md:grid-cols-[8.5rem_minmax(0,1.58fr)_minmax(0,1.06fr)_minmax(0,1fr)_5.5rem] xl:grid-cols-[9.25rem_minmax(0,1.58fr)_minmax(0,1.06fr)_minmax(0,1fr)_5.75rem]";

function InlineTags({ text, tags = [] }: { text: string; tags?: string[] }) {
  return (
    <>
      {splitTags(text).map((p, n) => (p.tag
        ? <span key={n} data-tag={p.text.slice(1)} className="mx-0.5 whitespace-nowrap bg-[var(--muted)] px-1 font-mono text-[10px] normal-case tracking-normal text-[var(--muted-foreground)]">{p.text}</span>
        : <span key={n}>{p.text}</span>))}
      {tags.map((t) => <span key={`x-${t}`} data-tag={t} className="ml-1 whitespace-nowrap bg-[var(--muted)] px-1 font-mono text-[10px] normal-case tracking-normal text-[var(--muted-foreground)]">#{t}</span>)}
    </>
  );
}

/** Compact inline single-line add form with Enter submit + "+ Add" button, used in workspace backlogs and empty cells. */
function CompactAddForm({ label, placeholder, busy, onAdd, onClose, autoFocus = false }: {
  label: string; placeholder: string; busy: boolean; onAdd: (text: string) => Promise<boolean>; onClose?: () => void; autoFocus?: boolean;
}) {
  const [draft, setDraft] = useState("");
  const [held, setHeld] = useState(false);
  const send = (text: string) => void onAdd(text).then((ok) => ok && setDraft(""));
  useEffect(() => {
    if (!held || busy) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- releases the held line once the earlier write has finished
    setHeld(false);
    if (draft.trim()) send(draft.trim());
  }, [held, busy]); // eslint-disable-line react-hooks/exhaustive-deps -- fires on the busy edge only
  return (
    <form data-cell-add className="mt-1 flex min-w-0 items-stretch border border-[var(--rule)] bg-[var(--surface)]" onSubmit={(e) => {
      e.preventDefault();
      const text = draft.trim();
      if (!text) return;
      if (busy) setHeld(true);
      else send(text);
    }} onKeyDown={(e) => { if (e.key === "Escape" && onClose) { e.stopPropagation(); onClose(); } }}>
      <input autoFocus={autoFocus} value={draft} maxLength={300} aria-label={label} placeholder={placeholder}
        onChange={(e) => setDraft(e.target.value)}
        className="h-[26px] min-w-0 flex-1 border-0 bg-transparent px-2 text-xs text-[var(--foreground)] outline-none placeholder:text-[var(--muted-foreground)]/75" />
      <button type="submit" disabled={busy || !draft.trim()}
        className="mono h-[26px] shrink-0 border-l border-[var(--border)] bg-[var(--muted)] px-2 text-[10px] font-semibold text-[var(--foreground)] hover:bg-[var(--accent)] hover:text-[var(--accent-fg)] disabled:opacity-45">+ Add</button>
    </form>
  );
}

/** Inline add form with quarter/Backlog choice chips, for adding goals inside the Quarter Timeline Rail. */
function GoalChoiceAdd({ label, placeholder, busy, onAdd, onClose, choices, choice, onChoice, choiceLabel }: {
  label: string; placeholder: string; busy: boolean; onAdd: (text: string) => Promise<boolean>; onClose: () => void;
  choices: { id: string; text: string }[]; choice: string; onChoice: (id: string) => void; choiceLabel: string;
}) {
  const [draft, setDraft] = useState("");
  const [held, setHeld] = useState(false);
  const send = (text: string) => void onAdd(text).then((ok) => ok && setDraft(""));
  useEffect(() => {
    if (!held || busy) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- releases the held line once the earlier write has finished
    setHeld(false);
    if (draft.trim()) send(draft.trim());
  }, [held, busy]); // eslint-disable-line react-hooks/exhaustive-deps -- fires on the busy edge only
  return (
    <form data-cell-add className="flex min-w-0 flex-wrap items-center gap-1.5 border border-[var(--rule)] bg-[var(--surface)] px-2 py-1.5" onSubmit={(e) => {
      e.preventDefault();
      const text = draft.trim();
      if (!text) return;
      if (busy) setHeld(true);
      else send(text);
    }} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } }}>
      <span role="group" aria-label={choiceLabel} className="flex shrink-0 border border-[var(--rule)]">
        {choices.map((c) => (
          <button key={c.id} type="button" aria-pressed={choice === c.id} onClick={() => onChoice(c.id)}
            className="mono min-h-5 border-r border-[var(--rule)] px-1.5 text-[10px] text-[var(--muted-foreground)] last:border-r-0 hover:text-[var(--foreground)] aria-pressed:bg-[var(--foreground)] aria-pressed:text-[var(--background)]">{c.text}</button>
        ))}
      </span>
      <input autoFocus value={draft} maxLength={300} aria-label={label} placeholder={placeholder}
        onChange={(e) => setDraft(e.target.value)} className={field} />
      <button type="submit" disabled={busy || !draft.trim()} className={tbBtn}>+ Add</button>
      <button type="button" onClick={onClose} className={op} aria-label="Close goal input">×</button>
    </form>
  );
}

export interface CompactStreamGroup {
  stream: StreamMeta;
  products: ProductData[];
  items: PipelineItemData[];
  rows: MatrixRow[];
}

export interface CompactMatrixProps {
  groups: CompactStreamGroup[];
  current: string;
  week: string;
  today: string;
  thisMonth: string;
  tz?: string;
  label: LabelFilter;
  quarters: string[];
  pickerQs: string[];
  allQ: boolean;
  busy: boolean;
  run: Run;
  sel: Sel;
  expandedRows: Record<string, boolean>;
  onToggleRow: (rowKey: string, next?: boolean) => void;
  railTab: Record<string, string>;
  onRailTab: (rowKey: string, tabId: string) => void;
  focus: Record<string, string | null>;
  onFocus: (focusKey: string, goalId: string | null) => void;
  adding: string | null;
  onAdding: (key: string | null) => void;
  choice: string;
  onChoice: (q: string) => void;
  editing: { key: string; text: string } | null;
  onEditing: (next: { key: string; text: string } | null) => void;
  nest: Record<string, boolean>;
  onNest: (goalId: string, open: boolean) => void;
  renamingProd: { id: number; name: string } | null;
  onRenamingProd: (next: { id: number; name: string } | null) => void;
  deletingProd: ProductData | null;
  onDeletingProd: (next: ProductData | null) => void;
  onAskDeleteProduct: (streamId: string, prod: ProductData) => void;
  onMoveProduct: (streamId: string, prod: ProductData, direction: "up" | "down") => void;
  onShowStreamLevel: (streamId: string) => void;
  linesOf: (streamId: string, quarter: string) => ChecklistItemData[];
  rowSlug: (streamId: string, row: MatrixRow) => string | null;
  gate: (streamId: string, row: MatrixRow, dest: "next" | "now") => string | undefined;
  onSelect: (sel: Sel) => void;
  onEditStream: (streamId: string) => void;
  onDone: (streamId: string, item: PipelineItemData) => void;
  onTickGoal: (streamId: string, quarter: string, goal: ChecklistItemData) => Promise<boolean>;
  onAddGoal: (streamId: string, quarter: string, row: MatrixRow, text: string) => Promise<boolean>;
  onRenameGoal: (streamId: string, quarter: string, goal: ChecklistItemData, text: string) => Promise<boolean>;
  onRemoveGoal: (streamId: string, quarter: string, goal: ChecklistItemData) => Promise<boolean>;
  onSwitchGoal: (streamId: string, fromQ: string, goal: ChecklistItemData, target: string) => void;
  onSwitchLaterItem: (streamId: string, row: MatrixRow, item: PipelineItemData, target: string) => void;
  onSwitchQueued: (streamId: string, row: MatrixRow, fromQ: string, goal: QueuedGoal, target: string) => void;
  onAddTo: (streamId: string, row: MatrixRow, lane: ItemCreate["lane"], text: string, opts?: { month?: string | null; goal?: string | null }) => Promise<boolean>;
  onMove: (streamId: string, item: PipelineItemData, lane: "now" | "next" | "backlog") => void;
  onToNext: (streamId: string, item: PipelineItemData) => void;
  onReorder: (streamId: string, item: PipelineItemData, neighbour: PipelineItemData) => void;
  onBlockerToTask?: (streamId: string, entry: NotebookEntryData, lane?: "now" | "next" | "backlog") => void;
  onTaskToBlocker?: (streamId: string, item: PipelineItemData) => void;
}

/**
 * Variant D: Horizontal Stream Group Headers + Full-Width 4-Column 1-Line Ledger + 2-Pane Tabbed Quarter Timeline Workspace.
 * Zero lost functionality: every goal, nested checklist, queued WIP=1 item, Someday item, blocker, note, and product CRUD lives cleanly inside.
 */
export function CompactStreamLedger(p: CompactMatrixProps) {
  const {
    groups, current, week, today, thisMonth, tz, label, quarters, pickerQs, allQ, busy, run, sel,
    expandedRows, onToggleRow, railTab, onRailTab, focus, onFocus, adding, onAdding, choice, onChoice,
    editing, onEditing, nest, onNest, renamingProd, onRenamingProd, deletingProd, onDeletingProd,
    onAskDeleteProduct, onMoveProduct, onShowStreamLevel, linesOf, rowSlug, gate, onSelect, onEditStream,
    onDone, onTickGoal, onAddGoal, onRenameGoal, onRemoveGoal, onSwitchGoal, onSwitchLaterItem,
    onSwitchQueued, onAddTo, onMove, onToNext, onReorder, onBlockerToTask, onTaskToBlocker,
  } = p;

  const isPickedItem = (streamId: string, line: number) => sel?.kind === "item" && sel.stream === streamId && sel.line === line;
  const isPickedGoal = (streamId: string, id: string) => sel?.kind === "goal" && sel.stream === streamId && sel.id === id;
  const isPickedNote = (streamId: string, key: string) => sel?.kind === "note" && sel.stream === streamId && sel.key === key;
  const productLabel = (s: StreamMeta, row: MatrixRow) => (row.slug === "none" ? "Stream-level" : row.name ?? s.label);
  const where = (s: StreamMeta, row: MatrixRow) => `${s.label}${row.name ? ` · ${row.name}` : ""}`;

  // Top summary metrics across visible streams.
  const summaries = groups.map((g) => ({
    group: g,
    summary: streamMatrixSummary(g.rows, g.products, quarters, g.items),
  }));
  const totalProducts = summaries.reduce((n, x) => n + x.summary.productCount, 0);
  const totalOpenGoals = summaries.reduce((n, x) => n + x.summary.openGoals, 0);
  const totalNested = summaries.reduce((n, x) => n + x.summary.totalNested, 0);
  const totalBlockers = summaries.reduce((n, x) => n + x.summary.openBlockers, 0);

  function openWorkspaceTab(rKey: string, tabId?: string) {
    onToggleRow(rKey, true);
    if (tabId) onRailTab(rKey, tabId);
  }

  function openGoalAdd(s: StreamMeta, row: MatrixRow, targetQ: string) {
    const rKey = matrixRowKey(s.id, row.slug);
    onToggleRow(rKey, true);
    onChoice(targetQ);
    onAdding(`someday:${s.id}:${row.slug ?? ""}`);
  }

  function renderNestedChip(done: number, total: number, onClick: () => void, ariaLabel: string) {
    if (total <= 0) return null;
    const pct = Math.round((done / total) * 100);
    return (
      <button type="button" onClick={onClick} aria-label={ariaLabel} title={`${done} of ${total} nested items complete`}
        className="mono inline-flex shrink-0 items-center gap-1 border border-[var(--border)] bg-[var(--background)] px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-[var(--muted-foreground)] hover:border-[var(--accent)] hover:text-[var(--accent)]">
        <span className="relative inline-block h-1 w-[18px] overflow-hidden bg-[var(--border)]" aria-hidden="true">
          <span className="absolute inset-y-0 left-0 bg-[var(--accent)]" style={{ width: `${pct}%` }} />
        </span>
        {done}/{total}
      </button>
    );
  }

  function renderSomedayRow(s: StreamMeta, row: MatrixRow, x: PipelineItemData, list: PipelineItemData[], items: PipelineItemData[], products: ProductData[]) {
    const on = isPickedItem(s.id, x.line);
    const hint = gate(s.id, row, "next");
    const at = list.indexOf(x);
    const up = list[at - 1];
    const down = list[at + 1];
    const demotedId = demotedGoalId(x);
    const n = demotedId ? nestedCount(items, demotedId) : { done: 0, total: 0 };
    const drawer = demotedId && n.total > 0 ? shouldAutoExpandNested(n.total - n.done, nest[demotedId]) : false;
    return (
      <div key={x.line} className="min-w-0">
        <div data-task={x.line} data-stream={s.id} data-check-row data-picked={on || undefined}
          className={`group/row relative flex min-h-[28px] min-w-0 items-center gap-1.5 border border-[var(--border)] bg-[var(--surface)] px-2 py-1 hover:border-[var(--rule)] ${on ? picked1 : ""}`}>
          <QuarterBadgePicker value={LATER} currentQuarter={current} label="Backlog" ariaLabel={`Change quarter for ${x.text}: Backlog`}
            disabled={busy} className="shrink-0 bg-[var(--muted)] px-1 py-0.5 text-[9.5px] text-[var(--muted-foreground)]"
            onSelect={(target) => onSwitchLaterItem(s.id, row, x, target)} />
          <Checkbox checked={false} disabled={busy} label={`Done: ${x.text}`} onChange={() => onDone(s.id, x)} />
          <button type="button" onClick={() => onSelect({ kind: "item", stream: s.id, line: x.line })} title={x.text}
            className="min-w-0 flex-1 truncate text-left text-xs text-[var(--foreground)] hover:text-[var(--accent)]">
            <span className="sr-only">{x.text}</span>
            <span aria-hidden="true"><InlineTags text={x.text} tags={extraTags(x.text, x.products, row.slug)} /></span>
          </button>
          {demotedId && n.total > 0 && (
            <button type="button" aria-expanded={drawer} aria-label={`Nested work of ${x.text}: ${n.done} of ${n.total} done`}
              onClick={() => onNest(demotedId, !drawer)}
              className="mono inline-flex shrink-0 items-center gap-0.5 px-1 text-[10px] tabular-nums text-[var(--muted-foreground)] hover:text-[var(--accent)]">
              {n.done}/{n.total}<span aria-hidden="true">{drawer ? "▾" : "▸"}</span>
            </button>
          )}
          <span className={ops}>
            {up && <button type="button" disabled={busy} className={op} aria-label={`Move up: ${x.text}`} onClick={() => onReorder(s.id, x, up)}>↑</button>}
            {down && <button type="button" disabled={busy} className={op} aria-label={`Move down: ${x.text}`} onClick={() => onReorder(s.id, x, down)}>↓</button>}
            <button type="button" disabled={busy || !!hint} className={op} aria-label={`To Next: ${x.text}`} title={hint} onClick={() => onToNext(s.id, x)}>→ Next</button>
            {onTaskToBlocker && <button type="button" disabled={busy} className={op} aria-label={`Convert to blocker: ${x.text}`} title="Convert to blocker" onClick={() => onTaskToBlocker(s.id, x)}>⚠</button>}
          </span>
        </div>
        {demotedId && drawer && (
          <div className="mt-1 ml-2 border-l border-[var(--rule)] pl-2">
            <NestedWork stream={s.id} goal={{ id: demotedId, text: x.text, done: false, product: rowSlug(s.id, row) }}
              products={products} items={items} today={today} busy={busy} run={run}
              onOpenItem={(line) => onSelect({ kind: "item", stream: s.id, line })} />
          </div>
        )}
      </div>
    );
  }

  function renderQueueNextRow(s: StreamMeta, row: MatrixRow, item: PipelineItemData, list: PipelineItemData[], plain: boolean) {
    const on = isPickedItem(s.id, item.line);
    const at = list.indexOf(item);
    const up = plain ? list[at - 1] : undefined;
    const down = plain ? list[at + 1] : undefined;
    const hint = gate(s.id, row, "now");
    return (
      <div key={item.line} data-task={item.line} data-stream={s.id} data-check-row data-stage="queued" data-picked={on || undefined}
        className={`group/row relative flex min-h-[28px] min-w-0 items-center gap-1.5 border border-[var(--border)] bg-[var(--surface)] px-2 py-1 hover:border-[var(--rule)] ${on ? picked1 : ""}`}>
        <Checkbox checked={false} disabled={busy} label={`Done: ${item.text}`} onChange={() => onDone(s.id, item)} />
        <button type="button" onClick={() => onSelect({ kind: "item", stream: s.id, line: item.line })} title={item.text}
          className="min-w-0 flex-1 truncate text-left text-xs text-[var(--foreground)] hover:text-[var(--accent)]">
          <span className="sr-only">{item.text}</span>
          <span aria-hidden="true"><InlineTags text={item.text} tags={extraTags(item.text, item.products, row.slug)} /></span>
        </button>
        {(item.timer_started_at || item.deadline_at || item.link) && (
          <span className="shrink-0 text-[10px]"><CaptureLine item={item} tz={tz} /></span>
        )}
        <span className={ops}>
          {up && <button type="button" disabled={busy} className={op} aria-label={`Move up: ${item.text}`} onClick={() => onReorder(s.id, item, up)}>↑</button>}
          {down && <button type="button" disabled={busy} className={op} aria-label={`Move down: ${item.text}`} onClick={() => onReorder(s.id, item, down)}>↓</button>}
          <button type="button" disabled={busy} className={op} aria-label={`To Someday: ${item.text}`} title="Back to Someday (Backlog)" onClick={() => onMove(s.id, item, "backlog")}>← Someday</button>
          <button type="button" disabled={busy || !!hint} className={op} aria-label={`To Now: ${item.text}`} title={hint} onClick={() => onMove(s.id, item, "now")}>→ Now</button>
          {onTaskToBlocker && <button type="button" disabled={busy} className={op} aria-label={`Convert to blocker: ${item.text}`} title="Convert to blocker" onClick={() => onTaskToBlocker(s.id, item)}>⚠</button>}
        </span>
      </div>
    );
  }

  function renderQueueNowRow(s: StreamMeta, row: MatrixRow, item: PipelineItemData, list: PipelineItemData[]) {
    const domino = item.focus === week;
    const on = isPickedItem(s.id, item.line);
    const at = list.indexOf(item);
    const up = list[at - 1];
    const down = list[at + 1];
    return (
      <div key={item.line} data-task={item.line} data-stream={s.id} data-check-row data-stage="queued" data-domino={domino || undefined} data-picked={on || undefined}
        className={`group/row relative flex min-h-[28px] min-w-0 items-center gap-1.5 border border-[var(--border)] bg-[var(--surface)] px-2 py-1 hover:border-[var(--rule)] ${domino ? "border-l-2 border-l-[var(--accent)]" : ""} ${on ? picked1 : ""}`}>
        <Checkbox checked={false} disabled={busy} label={`Done: ${item.text}`} onChange={() => onDone(s.id, item)} />
        {domino && <span className="mono shrink-0 text-[11px] text-[var(--stream-amber)]" aria-label="Small domino">★</span>}
        <button type="button" onClick={() => onSelect({ kind: "item", stream: s.id, line: item.line })} title={item.text}
          className={`min-w-0 flex-1 truncate text-left text-xs text-[var(--foreground)] hover:text-[var(--accent)] ${domino ? "font-semibold" : ""}`}>
          <span className="sr-only">{item.text}</span>
          <span aria-hidden="true"><InlineTags text={item.text} tags={extraTags(item.text, item.products, row.slug)} /></span>
        </button>
        {(item.timer_started_at || item.deadline_at) && (
          <span className="shrink-0 text-[10px]"><CaptureLine item={{ ...item, link: null }} tz={tz} /></span>
        )}
        <span className={ops}>
          {up && <button type="button" disabled={busy} className={op} aria-label={`Move up: ${item.text}`} onClick={() => onReorder(s.id, item, up)}>↑</button>}
          {down && <button type="button" disabled={busy} className={op} aria-label={`Move down: ${item.text}`} onClick={() => onReorder(s.id, item, down)}>↓</button>}
          {s.weekly && !domino && <button type="button" disabled={busy} className={op} aria-label={`Make the small domino: ${item.text}`} onClick={() => void run(() => vaultApi.focusPipelineItem(s.id, item))}>★</button>}
          <button type="button" disabled={busy} className={op} aria-label={`Back to Next: ${item.text}`} onClick={() => onMove(s.id, item, "next")}>← Next</button>
          <button type="button" disabled={busy} className={op} aria-label={`To today: ${item.text}`} onClick={() => void run(() => vaultApi.patchItem(item.line, { day: today }))}>→ Today</button>
          {onTaskToBlocker && <button type="button" disabled={busy} className={op} aria-label={`Convert to blocker: ${item.text}`} title="Convert to blocker" onClick={() => onTaskToBlocker(s.id, item)}>⚠</button>}
        </span>
      </div>
    );
  }

  function renderWorkspaceDrawer(s: StreamMeta, row: MatrixRow, products: ProductData[], items: PipelineItemData[]) {
    const rKey = matrixRowKey(s.id, row.slug);
    const focusKey = `${s.id}:${row.slug ?? ""}`;
    const focusedGoal = focus[focusKey] ?? null;
    const primary = primaryRowGoal(row, quarters, current);
    const tabs = rowQuarterTabs(row, quarters, current, items, allQ);
    const activeTabId = defaultRailTab(tabs, primary.quarter, current, railTab[rKey]);
    const activeTab = tabs.find((t) => t.id === activeTabId) ?? tabs[0];
    const addGoalKey = `someday:${s.id}:${row.slug ?? ""}`;
    const slug = rowSlug(s.id, row);
    const orderedProds = ordered(products);
    const prod = row.slug && row.slug !== "none" ? orderedProds.find((x) => x.slug === row.slug) ?? null : null;
    const prodIdx = prod ? orderedProds.findIndex((x) => x.id === prod.id) : -1;
    const pLabel = productLabel(s, row);

    const nextItems = focusedGoal ? row.next.filter((i) => i.goal_ref === focusedGoal) : row.next;
    const nowItems = focusedGoal ? row.now.filter((i) => i.goal_ref === focusedGoal) : row.now;
    const nextPipeline = splitStage(nextItems).pipeline;
    const nowPipeline = splitStage(nowItems).pipeline;
    const plain = label === "all" && !focusedGoal;
    const done = doneGoals(row, quarters);

    return (
      <div data-workspace-drawer={row.slug ?? "stream"}
        className="relative grid border-t border-[var(--border)] bg-[var(--background)]/80 before:absolute before:inset-y-0 before:left-0 before:w-[3px] before:bg-[var(--accent)] lg:grid-cols-[minmax(0,58fr)_minmax(0,42fr)]">
        {/* Left Pane (~58%): Quarter Timeline Rail + Active Quarter Hero Card + Someday Loose */}
        <div className="flex min-w-0 flex-col border-[var(--rule)] lg:border-r">
          <div className="flex items-stretch justify-between gap-2 border-b border-[var(--border)] bg-[var(--muted)] px-2.5 pl-4">
            <div role="tablist" aria-label={`Quarter timeline for ${where(s, row)}`} className="flex min-w-0 items-stretch gap-0.5 overflow-x-auto">
              {tabs.map((tab) => {
                const active = tab.id === activeTabId;
                return (
                  <button key={tab.id} type="button" role="tab" aria-selected={active} data-rail-tab={tab.id}
                    onClick={() => onRailTab(rKey, tab.id)}
                    className={`mono inline-flex h-[34px] shrink-0 items-center gap-1 whitespace-nowrap border-b-2 px-2 text-[10px] tabular-nums transition-colors ${active ? "border-[var(--accent)] bg-[var(--surface)] font-bold text-[var(--accent)]" : "border-transparent text-[var(--muted-foreground)] hover:text-[var(--foreground)]"}`}>
                    <span>{tab.label}</span>
                    <span className="text-[9.5px] opacity-80">({tab.countText})</span>
                  </button>
                );
              })}
            </div>
            <div className="flex shrink-0 items-center py-1">
              <button type="button" disabled={busy}
                onClick={() => {
                  if (adding === addGoalKey) { onAdding(null); return; }
                  onChoice(activeTab?.kind === "quarter" ? activeTab.quarter : current);
                  onAdding(addGoalKey);
                }}
                aria-expanded={adding === addGoalKey} aria-label={`Add goal in ${where(s, row)}`}
                className="mono inline-flex h-[22px] items-center border border-[var(--accent)] bg-[var(--surface)] px-2 text-[10px] text-[var(--accent)] hover:bg-[var(--accent-light)] disabled:opacity-40">
                + Goal
              </button>
            </div>
          </div>

          <div className="flex min-w-0 flex-1 flex-col gap-2.5 p-3 pl-4">
            {adding === addGoalKey && (
              <GoalChoiceAdd label={`New Someday in ${where(s, row)}`} busy={busy} onClose={() => onAdding(null)}
                placeholder={choice === LATER ? "backlog, no quarter… #tag" : `a ${quarterTag(choice)} goal… #tag`}
                choices={somedayChoices(pickerQs).map((q) => ({ id: q, text: q === LATER ? "Backlog" : quarterTag(q) }))}
                choice={choice} onChoice={onChoice} choiceLabel={`Quarter for the new Someday in ${where(s, row)}`}
                onAdd={(text) => (choice === LATER
                  ? onAddTo(s.id, row, "backlog", text)
                  : onAddGoal(s.id, choice, row, text).then((ok) => {
                      if (ok) onRailTab(rKey, choice);
                      return ok;
                    }))} />
            )}

            {activeTab?.kind === "quarter" && (() => {
              const q = activeTab.quarter;
              const qLines = linesOf(s.id, q);
              const slot = quarterSlot(row.goals[q] ?? [], row.queued, q);
              const g = slot.active;
              const editKey = `${focusKey}:${g?.id ?? ""}`;
              const isFocused = !!g && focusedGoal === g.id;
              const n = g ? nestedCount(items, g.id) : { done: 0, total: 0 };
              const pct = n.total ? Math.round((n.done / n.total) * 100) : 0;
              const nextHint = gate(s.id, row, "next");
              const picked = !!g && isPickedGoal(s.id, g.id);
              return (
                <div data-quarter={q} data-slot={g ? "active" : "open"} className="flex min-w-0 flex-col gap-2">
                  {g ? (
                    <div data-goal={g.id} data-picked={picked || undefined}
                      className={`flex min-w-0 flex-col gap-2 border border-[var(--rule)] border-l-2 border-l-[var(--accent)] bg-[var(--surface)] p-2.5 ${picked ? picked1 : ""}`}>
                      {editing?.key === editKey ? (
                        <form className="flex min-w-0 items-center gap-2" onSubmit={(e) => {
                          e.preventDefault();
                          const text = editing.text.trim();
                          if (text && text !== g.text) void onRenameGoal(s.id, q, g, text).then((ok) => ok && onEditing(null));
                          else onEditing(null);
                        }}>
                          <span className={`mono shrink-0 px-1.5 py-0.5 text-[10px] font-semibold ${q === current ? "bg-[var(--accent-light)] text-[var(--accent)]" : "bg-[var(--muted)] text-[var(--muted-foreground)]"}`}>{quarterTag(q)}</span>
                          <input autoFocus value={editing.text} maxLength={300} aria-label={`Goal text: ${g.text}`}
                            onChange={(e) => onEditing({ key: editKey, text: e.target.value })}
                            onKeyDown={(e) => e.key === "Escape" && onEditing(null)} className={field} />
                          <button type="submit" disabled={busy || !editing.text.trim()} className={tbBtn}>Save</button>
                          <button type="button" onClick={() => onEditing(null)} className={op}>Cancel</button>
                        </form>
                      ) : (
                        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                          <div className="flex min-w-0 flex-1 items-center gap-1.5">
                            <QuarterBadgePicker value={q} currentQuarter={current} label={quarterTag(q)}
                              ariaLabel={`Change quarter for ${g.text}: ${quarterTag(q)}`} disabled={busy}
                              className={`px-1.5 py-0.5 text-[10px] font-semibold ${q === current ? "bg-[var(--accent-light)] text-[var(--accent)]" : "border border-[var(--border)] bg-[var(--muted)] text-[var(--muted-foreground)]"}`}
                              onSelect={(target) => onSwitchGoal(s.id, q, g, target)} />
                            <Checkbox checked={g.done} disabled={busy} label={`Goal reached: ${g.text}`} onChange={() => void onTickGoal(s.id, q, g)} />
                            <button type="button" title="Open the goal" onClick={() => onSelect({ kind: "goal", stream: s.id, quarter: q, id: g.id })}
                              className={`min-w-0 flex-1 text-left text-[13px] font-semibold leading-snug [overflow-wrap:anywhere] hover:text-[var(--accent)] ${g.done ? "text-[var(--muted-foreground)] line-through" : "text-[var(--foreground)]"}`}>
                              <span className="sr-only">{g.text}</span>
                              <span aria-hidden="true"><InlineTags text={g.text} /></span>
                            </button>
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            {n.total > 0 && (
                              <span className="mono mr-1 text-[10.5px] font-bold tabular-nums text-[var(--accent)]">{n.done}/{n.total} · {pct}%</span>
                            )}
                            <button type="button" aria-pressed={isFocused} className={`${op} ${isFocused ? "bg-[var(--accent-light)] text-[var(--accent)]" : ""}`}
                              aria-label="Focus nested work" title="Show only the Next and Now work nested under this goal"
                              onClick={() => onFocus(focusKey, isFocused ? null : g.id)}>◎</button>
                            <button type="button" disabled={busy || !!nextHint} className={op} aria-label={`To Next: ${g.text}`}
                              title={nextHint ?? `A ${monthTag(thisMonth)} milestone nested under this goal`}
                              onClick={() => void onAddTo(s.id, row, "next", g.text, { month: thisMonth, goal: g.id })}>→ Next</button>
                            <button type="button" disabled={busy} className={op} aria-label={`Edit goal: ${g.text}`}
                              onClick={() => onEditing({ key: editKey, text: g.text })}>✎</button>
                            <button type="button" disabled={busy} className={op} aria-label={`Remove goal: ${g.text}`}
                              onClick={() => void onRemoveGoal(s.id, q, g)}>×</button>
                          </div>
                        </div>
                      )}
                      {n.total > 0 && (
                        <div className="relative h-1 w-full bg-[var(--muted)]" aria-hidden="true">
                          <div className="absolute inset-y-0 left-0 bg-[var(--accent)]" style={{ width: `${pct}%` }} />
                        </div>
                      )}
                      <NestedWork stream={s.id} goal={g} products={products} items={items} today={today} busy={busy} run={run}
                        onOpenItem={(line) => onSelect({ kind: "item", stream: s.id, line })} />
                    </div>
                  ) : slot.queue.length > 0 ? (
                    <div className="flex min-w-0 flex-col gap-1.5 border border-[var(--rule)] bg-[var(--surface)] p-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="mono text-[10px] text-[var(--muted-foreground)]">{quarterTag(q)} slot open</span>
                        <button type="button" disabled={busy} className={quietAction}
                          aria-label={`Pull from Backlog into ${quarterTag(q)}: ${slot.queue[0].text}`} title={slot.queue[0].text}
                          onClick={() => void run(() => pullGoal(s.id, q, qLines, slot.queue[0], slug))}>Pull from Backlog →</button>
                      </div>
                      <QueuedGoalList stream={s.id} quarter={q} product={slug} lines={qLines} items={items}
                        active={false} queue={slot.queue} busy={busy} run={run}
                        currentQuarter={current} onSwitchQueued={(qg, target) => onSwitchQueued(s.id, row, q, qg, target)} />
                    </div>
                  ) : (
                    <div className="flex items-center justify-between gap-2 border border-dashed border-[var(--rule)] bg-[var(--surface)] px-3 py-2.5">
                      <span className="text-xs italic text-[var(--muted-foreground)]">No goal scheduled for {quarterTag(q)}.</span>
                      <button type="button" disabled={busy} onClick={() => openGoalAdd(s, row, q)}
                        className="mono border border-dashed border-[var(--accent)] px-2 py-0.5 text-[10px] text-[var(--accent)] hover:bg-[var(--accent-light)] disabled:opacity-40">
                        + {quarterTag(q)}
                      </button>
                    </div>
                  )}

                  {g && slot.queue.length > 0 && (
                    <div data-backlog="someday" className="border border-[var(--border)] bg-[var(--surface)] p-2">
                      <p className="mono mb-1 text-[9.5px] font-bold tracking-[0.07em] text-[var(--muted-foreground)]">
                        Queued in {quarterTag(q)} ({slot.queue.length})
                      </p>
                      <QueuedGoalList stream={s.id} quarter={q} product={slug} lines={qLines} items={items}
                        active queue={slot.queue} busy={busy} run={run}
                        currentQuarter={current} onSwitchQueued={(qg, target) => onSwitchQueued(s.id, row, q, qg, target)} />
                    </div>
                  )}
                </div>
              );
            })()}

            {activeTab?.kind === "queued" && (
              <div data-backlog="someday" className="flex min-w-0 flex-col gap-2">
                <p className="mono text-[9.5px] font-bold tracking-[0.07em] text-[var(--muted-foreground)]">
                  Queued goals behind WIP=1 ({activeTab.count})
                </p>
                <div className="flex flex-col gap-1 border border-[var(--border)] bg-[var(--surface)] p-2">
                  {quarters.map((q) => {
                    const qLines = linesOf(s.id, q);
                    const slot = quarterSlot(row.goals[q] ?? [], row.queued, q);
                    if (!slot.queue.length) return null;
                    return (
                      <QueuedGoalList key={q} stream={s.id} quarter={q} product={slug} lines={qLines} items={items}
                        active={!!slot.active} queue={slot.queue} busy={busy} run={run}
                        currentQuarter={current} onSwitchQueued={(qg, target) => onSwitchQueued(s.id, row, q, qg, target)} />
                    );
                  })}
                </div>
              </div>
            )}

            {activeTab?.kind === "done" && (
              <div data-done-goals className="flex min-w-0 flex-col gap-1.5">
                <p className="mono text-[9.5px] font-bold tracking-[0.07em] text-[var(--muted-foreground)]">
                  Completed goals ({done.length})
                </p>
                <div className="flex flex-col gap-1">
                  {done.map(({ quarter: q, goal: g }) => (
                    <div key={g.id} data-goal={g.id} data-done className="flex min-w-0 items-center gap-2 border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5">
                      <span className="mono shrink-0 bg-[var(--muted)] px-1.5 py-0.5 text-[10px] tabular-nums text-[var(--muted-foreground)]">{quarterTag(q)}</span>
                      <Checkbox checked disabled={busy} label={`Goal reached: ${g.text}`} onChange={() => void onTickGoal(s.id, q, g)} />
                      <button type="button" title="Open the goal" onClick={() => onSelect({ kind: "goal", stream: s.id, quarter: q, id: g.id })}
                        className="min-w-0 flex-1 truncate text-left text-xs text-[var(--muted-foreground)] line-through hover:text-[var(--accent)]">{g.text}</button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {row.someday.length > 0 && (
              <div data-col="someday" data-station="someday" className="mt-1 flex min-w-0 flex-col gap-1.5 border-t border-dashed border-[var(--rule)] pt-2.5">
                <p className="mono text-[9.5px] font-bold tracking-[0.07em] text-[var(--muted-foreground)]">
                  Someday loose <span className="font-medium opacity-75">({row.someday.length})</span>
                </p>
                <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                  {row.someday.map((x) => renderSomedayRow(s, row, x, row.someday, items, products))}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Right Pane (~42%): Backlogs & Context + Product CRUD */}
        <div className="flex min-w-0 flex-col border-t border-[var(--rule)] lg:border-t-0">
          <div className="flex min-h-[34px] items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--muted)] px-3">
            {prod && renamingProd?.id === prod.id ? (
              <form className="flex min-w-0 flex-1 items-center gap-1.5 py-1" onSubmit={(e) => {
                e.preventDefault();
                const next = renamingProd.name.trim();
                if (next && next !== prod.name) void run(() => vaultApi.renameProduct(prod.id, next)).then((ok) => ok && onRenamingProd(null));
                else onRenamingProd(null);
              }}>
                <input autoFocus value={renamingProd.name} maxLength={60} aria-label={`New name for ${prod.name}`}
                  onChange={(e) => onRenamingProd({ id: prod.id, name: e.target.value })}
                  onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onRenamingProd(null); } }}
                  className={field} />
                <button type="submit" disabled={busy || !renamingProd.name.trim()} className={tbBtn}>Save</button>
                <button type="button" className={op} onClick={() => onRenamingProd(null)}>Cancel</button>
              </form>
            ) : (
              <>
                <span className="mono min-w-0 truncate text-[10px] font-bold tracking-[0.07em] text-[var(--muted-foreground)]">
                  {pLabel} · Backlogs &amp; Context
                </span>
                <div className="flex shrink-0 items-center gap-1">
                  {focusedGoal && (
                    <button type="button" onClick={() => onFocus(focusKey, null)} title="Clear goal focus filter"
                      className="mono border border-[var(--accent)] bg-[var(--accent-light)] px-1.5 py-0.5 text-[9.5px] text-[var(--accent)]">
                      ◎ focused ×
                    </button>
                  )}
                  {prod && (
                    <span data-product-ops={prod.slug} className="inline-flex items-center gap-1">
                      {prodIdx > 0 && (
                        <button type="button" disabled={busy} className={tbBtn} aria-label={`Move product up: ${prod.name}`} title="Move product up"
                          onClick={() => onMoveProduct(s.id, prod, "up")}>↑</button>
                      )}
                      {prodIdx >= 0 && prodIdx < orderedProds.length - 1 && (
                        <button type="button" disabled={busy} className={tbBtn} aria-label={`Move product down: ${prod.name}`} title="Move product down"
                          onClick={() => onMoveProduct(s.id, prod, "down")}>↓</button>
                      )}
                      <button type="button" disabled={busy} className={tbBtn} aria-label={`Rename product: ${prod.name}`} title="Rename product"
                        onClick={() => { onDeletingProd(null); onRenamingProd({ id: prod.id, name: prod.name }); }}>✎</button>
                      <button type="button" disabled={busy} className={`${tbBtn} hover:border-[var(--destructive)] hover:text-[var(--destructive)]`}
                        aria-label={`Delete product: ${prod.name}`} title="Delete product"
                        onClick={() => { onRenamingProd(null); onAskDeleteProduct(s.id, prod); }}>×</button>
                    </span>
                  )}
                </div>
              </>
            )}
          </div>

          <div className="flex min-w-0 flex-1 flex-col gap-3 p-3">
            {prod && deletingProd?.id === prod.id && (
              <div role="alertdialog" aria-label={`Delete ${deletingProd.name}?`}
                className="grid gap-1.5 border border-[var(--destructive)] bg-[var(--warn-light)] p-2.5 text-xs">
                <p>{deleteWarning(deletingProd)}</p>
                <span className="flex gap-3">
                  <button type="button" disabled={busy} className="mono text-[var(--destructive)] hover:underline"
                    onClick={() => void run(() => vaultApi.deleteProduct(deletingProd.id)).then((ok) => ok && onDeletingProd(null))}>Delete product</button>
                  <button type="button" className="mono text-[var(--accent)] hover:underline" onClick={() => onDeletingProd(null)}>Keep</button>
                </span>
              </div>
            )}

            {row.blockers.length > 0 && (
              <div className="flex min-w-0 flex-col gap-1.5">
                <p className="mono text-[9.5px] font-bold tracking-[0.07em] text-[var(--warn)]">
                  ⚠ Blockers <span className="font-medium opacity-80">({row.blockers.length})</span>
                </p>
                {row.blockers.map((e) => {
                  const key = noteKey(e);
                  const picked = isPickedNote(s.id, key);
                  return (
                    <div key={`blk-${key}`} data-note={key}
                      className={`flex min-w-0 flex-col gap-1.5 border border-[var(--warn)]/45 border-l-2 border-l-[var(--warn)] bg-[var(--warn-light)] px-2.5 py-2 ${picked ? picked1 : ""}`}>
                      <button type="button" onClick={() => onSelect({ kind: "note", stream: s.id, key })}
                        className="text-left text-xs leading-snug text-[var(--foreground)] [overflow-wrap:anywhere] hover:text-[var(--accent)]">{e.title}</button>
                      <div className="flex items-center justify-between gap-2">
                        <span className="mono text-[9.5px] font-bold text-[var(--warn)]">Open blocker</span>
                        {onBlockerToTask && (
                          <button type="button" disabled={busy} aria-label={`Convert blocker to task: ${e.title}`} title="Convert to Next task"
                            onClick={() => onBlockerToTask(s.id, e, "next")}
                            className="mono border border-[var(--accent)] bg-[var(--surface)] px-2 py-0.5 text-[10px] text-[var(--accent)] hover:bg-[var(--accent-light)] disabled:opacity-40">
                            → Task
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {row.notes.length > 0 && (
              <div className="flex min-w-0 flex-col gap-1">
                <p className="mono text-[9.5px] font-bold tracking-[0.07em] text-[var(--muted-foreground)]">
                  Notes <span className="font-medium opacity-75">({row.notes.length})</span>
                </p>
                {row.notes.map((e) => {
                  const key = noteKey(e);
                  const picked = isPickedNote(s.id, key);
                  return (
                    <div key={`note-${key}`} data-note={key}
                      className={`group/row relative flex min-w-0 items-center gap-1.5 border border-[var(--border)] bg-[var(--surface)] px-2 py-1 ${picked ? picked1 : ""}`}>
                      <span className="mono shrink-0 text-[9.5px] text-[var(--muted-foreground)]">{e.kind}</span>
                      <button type="button" onClick={() => onSelect({ kind: "note", stream: s.id, key })}
                        className="min-w-0 flex-1 truncate text-left text-xs text-[var(--muted-foreground)] hover:text-[var(--accent)]">{e.title}</button>
                      {e.kind === "blocker" && onBlockerToTask && (
                        <span className={ops}>
                          <button type="button" disabled={busy} className={op} aria-label={`Convert blocker to task: ${e.title}`} title="Convert to Next task"
                            onClick={() => onBlockerToTask(s.id, e, "next")}>→ Task</button>
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {/* Strict minmax(0, ...) 2-column backlog split */}
            <div className="grid grid-cols-1 items-start gap-2.5 sm:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)]">
              <div data-backlog="next" className="flex min-w-0 flex-col gap-1.5">
                <p className="mono text-[9.5px] font-bold tracking-[0.07em] text-[var(--muted-foreground)]">
                  Next Backlog <span className="font-medium opacity-75">({nextPipeline.length})</span>
                </p>
                {nextPipeline.length > 0 ? (
                  <div className="flex min-w-0 flex-col gap-1">
                    {groupByMonth(nextPipeline).map((mg) => (
                      <div key={mg.month ?? "none"} data-month={mg.month ?? "none"} className="flex min-w-0 flex-col gap-1">
                        <p className="mono border-b border-dashed border-[var(--border)] pb-0.5 text-[9.5px] font-bold tracking-[0.06em] text-[var(--muted-foreground)]">
                          {mg.tag} <span className="font-medium opacity-75">({mg.items.length})</span>
                        </p>
                        {mg.items.map((item) => renderQueueNextRow(s, row, item, nextPipeline, plain))}
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-xs italic text-[var(--muted-foreground)]">No queued Next items</p>
                )}
                <CompactAddForm label={`New Next in ${where(s, row)}`} placeholder={`${monthTag(thisMonth)} - next step…`} busy={busy}
                  onAdd={(raw) => { const pm = parseMonthPrefix(raw, today); return onAddTo(s.id, row, "next", pm.text, { month: pm.month ?? thisMonth }); }} />
              </div>

              <div data-backlog="now" className="flex min-w-0 flex-col gap-1.5">
                <p className="mono text-[9.5px] font-bold tracking-[0.07em] text-[var(--muted-foreground)]">
                  Now Queue <span className="font-medium opacity-75">({nowPipeline.length})</span>
                </p>
                {nowPipeline.length > 0 ? (
                  <div className="flex min-w-0 flex-col gap-1">
                    {nowPipeline.map((item) => renderQueueNowRow(s, row, item, nowPipeline))}
                  </div>
                ) : (
                  <p className="border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-xs italic text-[var(--muted-foreground)]">No queued Now items</p>
                )}
                <CompactAddForm label={`New Now in ${where(s, row)}`} placeholder="+ Now…" busy={busy}
                  onAdd={(text) => onAddTo(s.id, row, "now", text)} />
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div data-matrix-density="compact" className="text-small">
      {/* Quiet Ledger Meta Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--background)]/60 px-3 py-1.5">
        <div className="mono flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] tabular-nums text-[var(--muted-foreground)]">
          <span>{groups.length} stream{groups.length === 1 ? "" : "s"}</span>
          {totalProducts > 0 && <><span className="opacity-45">·</span><span>{totalProducts} product{totalProducts === 1 ? "" : "s"}</span></>}
          <span className="opacity-45">·</span>
          <span>{totalOpenGoals} open goal{totalOpenGoals === 1 ? "" : "s"}</span>
          <span className="opacity-45">·</span>
          <span>{totalNested} nested</span>
          {totalBlockers > 0 && (
            <>
              <span className="opacity-45">·</span>
              <span className="font-semibold text-[var(--warn)]">⚠ {totalBlockers} blocker{totalBlockers === 1 ? "" : "s"}</span>
            </>
          )}
        </div>
        <span className="mono hidden text-[10px] tracking-[0.03em] text-[var(--muted-foreground)] opacity-80 lg:inline">
          Click [More N ▾] or product name for tabbed workspace · Hover cells for quick actions
        </span>
      </div>

      {/* Column Headers (desktop) */}
      <div className={`sticky top-11 z-10 hidden h-[30px] border-b border-[var(--rule)] bg-[var(--muted)] ${gridCols}`}>
        <div className="mono flex items-center border-r border-[var(--border)] px-3 text-[10px] font-bold tracking-[0.08em] text-[var(--muted-foreground)]">Product</div>
        <div className="mono flex items-center gap-1.5 border-r border-[var(--border)] px-2.5 text-[10px] font-bold tracking-[0.08em] text-[var(--muted-foreground)]">
          <span>Active Goal</span><span className="font-normal opacity-75">· {quarterTag(current)}</span>
        </div>
        <div className="mono flex items-center gap-1.5 border-r border-[var(--border)] px-2.5 text-[10px] font-bold tracking-[0.08em] text-[var(--muted-foreground)]">
          <span>Next</span><span className="font-normal opacity-75">· WIP 1</span>
        </div>
        <div className="mono flex items-center gap-1.5 border-r border-[var(--border)] bg-[var(--accent-light)] px-2.5 text-[10px] font-bold tracking-[0.08em] text-[var(--accent)]">
          <span>Now</span><span className="font-normal">· ★ {weekText(week)}</span>
        </div>
        <div className="mono flex items-center justify-end px-2.5 text-[10px] font-bold tracking-[0.08em] text-[var(--muted-foreground)]">Workspace</div>
      </div>

      {/* Horizontal Stream Groups */}
      {summaries.map(({ group: { stream: s, products, items, rows }, summary }, sIdx) => {
        const streamBlockers = rows.flatMap((r) => r.blockers);
        const addProdKey = `prod:${s.id}`;
        const hasLoose = rows.some((r) => r.slug === "none");
        return (
          <section key={s.id} data-matrix-stream={s.id} aria-label={s.label} className={sIdx > 0 ? "border-t border-[var(--rule)]" : ""}>
            {/* Full-width Horizontal Stream Group Header */}
            <header className="relative flex min-h-[33px] flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-[var(--rule)] bg-[var(--muted)] px-3 py-1 pl-3.5">
              <span className="absolute inset-y-0 left-0 w-[3px]" style={{ background: s.color }} aria-hidden="true" />
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <span className="h-2 w-2 shrink-0" style={{ background: s.color }} aria-hidden="true" />
                <span className="mono text-[11px] font-bold tracking-[0.09em] text-[var(--foreground)]">{s.label}</span>
                <span className="mono text-[10px] tabular-nums text-[var(--muted-foreground)]">
                  {products.length > 0 ? `${products.length} product${products.length === 1 ? "" : "s"} · ` : ""}
                  {summary.openGoals} goal{summary.openGoals === 1 ? "" : "s"}
                </span>
                {summary.openBlockers > 0 && (
                  <button type="button" onClick={() => onSelect({ kind: "note", stream: s.id, key: noteKey(streamBlockers[0]) })}
                    aria-label={`${summary.openBlockers} blocked in ${s.label}`}
                    className="mono inline-flex items-center gap-1 border border-[var(--warn)]/45 bg-[var(--warn-light)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--warn)] hover:underline">
                    ⚠ {summary.openBlockers} blocker{summary.openBlockers === 1 ? "" : "s"}
                  </button>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {adding === addProdKey ? (
                  <form className="flex items-center gap-1" onSubmit={(e) => {
                    e.preventDefault();
                    const name = (new FormData(e.currentTarget).get("name") as string ?? "").trim();
                    if (name) void run(() => vaultApi.addProduct(s.id, name)).then((ok) => ok && onAdding(null));
                  }}>
                    <input name="name" autoFocus maxLength={60} aria-label={`New product for ${s.label}`} placeholder="Product name…"
                      onKeyDown={(e) => e.key === "Escape" && onAdding(null)}
                      className="h-[22px] w-32 border border-[var(--accent)] bg-[var(--surface)] px-1.5 text-xs outline-none" />
                    <button type="submit" disabled={busy} className={sgBtn}>Add</button>
                    <button type="button" onClick={() => onAdding(null)} className={sgBtn} aria-label="Cancel new product">×</button>
                  </form>
                ) : (
                  <button type="button" disabled={busy} onClick={() => onAdding(addProdKey)} aria-label={`Add a product to ${s.label}`} className={sgBtn}>+ prod</button>
                )}
                <button type="button" onClick={() => onEditStream(s.id)} aria-label={`Edit ${s.label}`} className={sgBtn}>Edit</button>
                {products.length > 0 && !hasLoose && (
                  <button type="button" onClick={() => onShowStreamLevel(s.id)}
                    title="A row for goals and work that belong to the stream, not one product" className={sgBtn}>+ stream-level</button>
                )}
              </div>
            </header>

            {/* 1-Line Product Rows (+ Expanded 2-Pane Workspace Drawers) */}
            {rows.map((row) => {
              const rKey = matrixRowKey(s.id, row.slug);
              const focusKey = `${s.id}:${row.slug ?? ""}`;
              const isExpanded = !!expandedRows[rKey];
              const primary = primaryRowGoal(row, quarters, current);
              const depth = rowHiddenDepth(row, quarters, current, items);
              const focusedGoal = focus[focusKey] ?? null;
              const nextItems = focusedGoal ? row.next.filter((i) => i.goal_ref === focusedGoal) : row.next;
              const nowItems = focusedGoal ? row.now.filter((i) => i.goal_ref === focusedGoal) : row.now;
              const activeNext = splitStage(nextItems).active;
              const activeNow = splitStage(nowItems).active;
              const addNextKey = `compact-next:${s.id}:${row.slug ?? ""}`;
              const addNowKey = `compact-now:${s.id}:${row.slug ?? ""}`;
              const pg = primary.goal;
              const pq = primary.quarter;
              const pgEditKey = pg ? `${focusKey}:${pg.id}` : "";
              const pgEditing = !!pg && editing?.key === pgEditKey;
              const pgNested = pg ? nestedCount(items, pg.id) : { done: 0, total: 0 };
              const pgFocused = !!pg && focusedGoal === pg.id;
              const pgPicked = !!pg && isPickedGoal(s.id, pg.id);
              const nextHint = gate(s.id, row, "next");
              const nowHint = gate(s.id, row, "now");
              const pLabel = productLabel(s, row);
              const isUnassigned = row.slug === "none";
              const nextMonth = activeNext ? (activeNext.label_month ?? activeNext.label_date?.slice(0, 7) ?? null) : null;
              const nowDomino = !!activeNow && activeNow.focus === week;
              const inlineBusyRow = pgEditing || adding === addNextKey || adding === addNowKey;

              const workspaceBtn = (
                <button type="button" aria-expanded={isExpanded} data-workspace-toggle={row.slug ?? "stream"}
                  aria-label={`${isExpanded ? "Close" : "Expand"} workspace for ${where(s, row)} (${depth.total} hidden)`}
                  title={`${isExpanded ? "Close" : "Expand"} ${pLabel} (${depth.total} hidden item${depth.total === 1 ? "" : "s"})`}
                  onClick={() => onToggleRow(rKey)}
                  className={`mono inline-flex h-[24px] shrink-0 items-center gap-1 border px-2 text-[10.5px] font-semibold tabular-nums transition-colors ${
                    isExpanded
                      ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                      : depth.total > 0
                        ? "border-[var(--rule)] bg-[var(--background)] text-[var(--foreground)] hover:border-[var(--control-border)] hover:bg-[var(--surface)]"
                        : "border-transparent bg-transparent text-[var(--muted-foreground)]/60 hover:border-[var(--border)] hover:bg-[var(--surface)] hover:text-[var(--foreground)]"
                  }`}>
                  {isExpanded ? "Close ▴" : depth.total > 0 ? `More ${depth.total} ▾` : "⋯"}
                </button>
              );

              return (
                <div key={row.slug ?? "stream"} data-matrix-row={row.slug ?? "stream"} className="border-b border-[var(--border)] last:border-b-0">
                  <div className={`relative bg-[var(--surface)] transition-colors hover:bg-[var(--muted)]/35 ${gridCols} ${inlineBusyRow ? "md:min-h-[43px]" : "md:h-[43px]"} ${isExpanded ? "bg-[var(--accent-light)]/25 before:absolute before:inset-y-0 before:left-0 before:w-[3px] before:bg-[var(--accent)]" : ""}`}>
                    {/* Col 1: Product */}
                    <div className="flex min-w-0 items-center justify-between gap-2 border-b border-[var(--border)] px-3 py-2 pl-3.5 md:border-b-0 md:border-r md:py-0">
                      <button type="button" aria-expanded={isExpanded} aria-label={`${pLabel} in ${s.label}`}
                        onClick={() => onToggleRow(rKey)} title={`Toggle ${pLabel} workspace`}
                        className={`min-w-0 truncate text-left text-[13px] transition-colors hover:text-[var(--accent)] ${isUnassigned ? "font-medium italic text-[var(--muted-foreground)]" : "font-semibold text-[var(--foreground)]"}`}>
                        {pLabel}
                      </button>
                      <span className="md:hidden">{workspaceBtn}</span>
                    </div>

                    {/* Col 2: Active Goal */}
                    <div data-col="someday" className="group/row relative flex min-w-0 items-center justify-between gap-1.5 border-b border-dashed border-[var(--border)] px-2.5 py-1.5 md:border-b-0 md:border-r md:border-solid md:py-0">
                      {pg && pq ? (
                        pgEditing ? (
                          <form className="flex min-w-0 flex-1 items-center gap-1.5 py-1" onSubmit={(e) => {
                            e.preventDefault();
                            const text = editing.text.trim();
                            if (text && text !== pg.text) void onRenameGoal(s.id, pq, pg, text).then((ok) => ok && onEditing(null));
                            else onEditing(null);
                          }}>
                            <span className="mono shrink-0 bg-[var(--accent-light)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--accent)]">{quarterTag(pq)}</span>
                            <input autoFocus value={editing.text} maxLength={300} aria-label={`Goal text: ${pg.text}`}
                              onChange={(e) => onEditing({ key: pgEditKey, text: e.target.value })}
                              onKeyDown={(e) => e.key === "Escape" && onEditing(null)} className={field} />
                          </form>
                        ) : (
                          <div data-quarter={pq} data-goal={pg.id} data-picked={pgPicked || undefined}
                            className={`flex min-w-0 flex-1 items-center justify-between gap-1.5 max-md:flex-wrap ${pgFocused ? "bg-[var(--accent-light)]/50 px-1" : ""} ${pgPicked ? picked1 : ""}`}>
                            <div className="flex min-w-0 flex-1 items-center gap-1.5">
                              <QuarterBadgePicker value={pq} currentQuarter={current} label={quarterTag(pq)}
                                ariaLabel={`Change quarter for ${pg.text}: ${quarterTag(pq)}`} disabled={busy}
                                className={primary.isFallback
                                  ? "border border-dashed border-[var(--control-border)] bg-transparent px-1.5 py-0.5 text-[10px] font-semibold text-[var(--muted-foreground)]"
                                  : "bg-[var(--accent-light)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--accent)]"}
                                onSelect={(target) => onSwitchGoal(s.id, pq, pg, target)} />
                              <Checkbox checked={pg.done} disabled={busy} label={`Goal reached: ${pg.text}`} onChange={() => void onTickGoal(s.id, pq, pg)} />
                              <button type="button" title={primary.isFallback ? `${quarterTag(current)} empty — showing next planned goal: ${pg.text}` : pg.text}
                                onClick={() => onSelect({ kind: "goal", stream: s.id, quarter: pq, id: pg.id })}
                                className={`min-w-0 flex-1 truncate text-left text-[12.75px] hover:text-[var(--accent)] ${primary.isFallback ? "italic text-[var(--muted-foreground)]" : "font-medium text-[var(--foreground)]"} ${pg.done ? "text-[var(--muted-foreground)] line-through" : ""}`}>
                                <span className="sr-only">{pg.text}</span>
                                <span aria-hidden="true"><InlineTags text={pg.text} /></span>
                              </button>
                              {pgFocused && <span className="mono shrink-0 text-[10px] text-[var(--accent)]" aria-hidden="true">◎</span>}
                            </div>
                            <div className="flex shrink-0 items-center gap-1">
                              {renderNestedChip(pgNested.done, pgNested.total, () => openWorkspaceTab(rKey, pq), `Nested work of ${pg.text}: ${pgNested.done} of ${pgNested.total} done`)}
                              {row.blockers.length > 0 && (
                                <button type="button" onClick={() => onToggleRow(rKey, true)}
                                  aria-label={`${row.blockers.length} open blocker${row.blockers.length === 1 ? "" : "s"}`}
                                  title={row.blockers[0].title}
                                  className="mono inline-flex shrink-0 items-center gap-0.5 border border-[var(--warn)]/45 bg-[var(--warn-light)] px-1.5 py-0.5 text-[10px] font-bold tabular-nums text-[var(--warn)] hover:underline">
                                  ⚠ {row.blockers.length}
                                </button>
                              )}
                              {primary.isFallback && (
                                <button type="button" disabled={busy} onClick={() => openGoalAdd(s, row, current)}
                                  aria-label={`Add a ${quarterTag(current)} goal in ${where(s, row)}`} title={`Add ${quarterTag(current)} goal`}
                                  className="mono shrink-0 border border-dashed border-[var(--accent)] bg-[var(--surface)] px-1.5 py-0.5 text-[10px] text-[var(--accent)] hover:bg-[var(--accent-light)] disabled:opacity-40">
                                  + {quarterTag(current)}
                                </button>
                              )}
                            </div>
                            <span className={`${ops} max-md:basis-full max-md:justify-end`}>
                              <button type="button" aria-pressed={pgFocused} className={op} aria-label="Focus nested work"
                                title="Show only the Next and Now work nested under this goal"
                                onClick={() => onFocus(focusKey, pgFocused ? null : pg.id)}>◎</button>
                              <button type="button" disabled={busy || !!nextHint} className={op} aria-label={`To Next: ${pg.text}`}
                                title={nextHint ?? `A ${monthTag(thisMonth)} milestone nested under this goal`}
                                onClick={() => void onAddTo(s.id, row, "next", pg.text, { month: thisMonth, goal: pg.id })}>→ Next</button>
                              <button type="button" disabled={busy} className={op} aria-label={`Edit goal: ${pg.text}`}
                                onClick={() => onEditing({ key: pgEditKey, text: pg.text })}>✎</button>
                              <button type="button" disabled={busy} className={op} aria-label={`Remove goal: ${pg.text}`}
                                onClick={() => void onRemoveGoal(s.id, pq, pg)}>×</button>
                            </span>
                          </div>
                        )
                      ) : (
                        <div className="flex min-w-0 flex-1 items-center justify-between gap-2">
                          <span className="mono text-[var(--muted-foreground)] opacity-45" aria-hidden="true">·</span>
                          <div className="flex shrink-0 items-center gap-1">
                            {row.blockers.length > 0 && (
                              <button type="button" onClick={() => onToggleRow(rKey, true)}
                                aria-label={`${row.blockers.length} open blocker${row.blockers.length === 1 ? "" : "s"}`}
                                title={row.blockers[0].title}
                                className="mono inline-flex shrink-0 items-center gap-0.5 border border-[var(--warn)]/45 bg-[var(--warn-light)] px-1.5 py-0.5 text-[10px] font-bold tabular-nums text-[var(--warn)] hover:underline">
                                ⚠ {row.blockers.length}
                              </button>
                            )}
                            <button type="button" disabled={busy} onClick={() => openGoalAdd(s, row, current)}
                              aria-label={`Add a ${quarterTag(current)} goal in ${where(s, row)}`} title={`Add ${quarterTag(current)} goal`}
                              className="mono shrink-0 border border-dashed border-[var(--accent)] bg-[var(--surface)] px-1.5 py-0.5 text-[10px] text-[var(--accent)] hover:bg-[var(--accent-light)] disabled:opacity-40">
                              + {quarterTag(current)}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Col 3: Next (WIP=1 active station) */}
                    <div data-col="next" className="group/cell group/row relative flex min-w-0 items-center gap-1.5 border-b border-dashed border-[var(--border)] px-2.5 py-1.5 md:border-b-0 md:border-r md:border-solid md:py-0">
                      <span className="mono mr-1 shrink-0 text-[9.5px] text-[var(--muted-foreground)] md:hidden">Next</span>
                      {activeNext ? (
                        <div data-station="next" data-month={nextMonth ?? "none"} data-task={activeNext.line} data-stream={s.id}
                          data-check-row data-stage="active" data-picked={isPickedItem(s.id, activeNext.line) || undefined}
                          className={`flex min-w-0 flex-1 items-center gap-1.5 ${isPickedItem(s.id, activeNext.line) ? picked1 : ""}`}>
                          <span className="mono shrink-0 bg-[var(--muted)] px-1 py-0.5 text-[9.5px] font-semibold tabular-nums text-[var(--muted-foreground)]">
                            {nextMonth ? monthTag(nextMonth) : "—"}
                          </span>
                          <Checkbox checked={false} disabled={busy} label={`Done: ${activeNext.text}`} onChange={() => onDone(s.id, activeNext)} />
                          <button type="button" onClick={() => onSelect({ kind: "item", stream: s.id, line: activeNext.line })} title={activeNext.text}
                            className="min-w-0 flex-1 truncate text-left text-[12.75px] text-[var(--foreground)] hover:text-[var(--accent)]">
                            <span className="sr-only">{activeNext.text}</span>
                            <span aria-hidden="true"><InlineTags text={activeNext.text} tags={extraTags(activeNext.text, activeNext.products, row.slug)} /></span>
                          </button>
                          {(activeNext.timer_started_at || activeNext.deadline_at || activeNext.link) && (
                            <span className="shrink-0 text-[10px]"><CaptureLine item={activeNext} tz={tz} /></span>
                          )}
                          <span className={ops}>
                            <button type="button" disabled={busy} className={op} aria-label={`To Someday: ${activeNext.text}`}
                              title="Back to Someday (Backlog)" onClick={() => onMove(s.id, activeNext, "backlog")}>← Someday</button>
                            <button type="button" disabled={busy || !!nowHint} className={op} aria-label={`To Now: ${activeNext.text}`}
                              title={nowHint} onClick={() => onMove(s.id, activeNext, "now")}>→ Now</button>
                            {onTaskToBlocker && <button type="button" disabled={busy} className={op} aria-label={`Convert to blocker: ${activeNext.text}`}
                              title="Convert to blocker" onClick={() => onTaskToBlocker(s.id, activeNext)}>⚠</button>}
                          </span>
                        </div>
                      ) : adding === addNextKey ? (
                        <div className="min-w-0 flex-1 py-1">
                          <CompactAddForm autoFocus label={`New Next in ${where(s, row)}`} placeholder={`${monthTag(thisMonth)} - next step…`} busy={busy}
                            onClose={() => onAdding(null)}
                            onAdd={(raw) => {
                              const pm = parseMonthPrefix(raw, today);
                              return onAddTo(s.id, row, "next", pm.text, { month: pm.month ?? thisMonth }).then((ok) => { if (ok) onAdding(null); return ok; });
                            }} />
                        </div>
                      ) : (
                        <div className="flex min-w-0 flex-1 items-center justify-between gap-2">
                          <span className="mono text-[var(--muted-foreground)] opacity-45" aria-hidden="true">·</span>
                          <button type="button" disabled={busy} data-cell-plus aria-label={`Add to Next in ${where(s, row)}`} title={`Add to Next in ${where(s, row)}`}
                            onClick={() => onAdding(addNextKey)}
                            className="mono grid h-5 w-5 shrink-0 place-items-center text-[var(--muted-foreground)] opacity-0 transition-opacity hover:bg-[var(--muted)] hover:text-[var(--accent)] focus-visible:opacity-100 group-hover/cell:opacity-100 max-md:opacity-75">
                            +
                          </button>
                        </div>
                      )}
                    </div>

                    {/* Col 4: Now (WIP=1 active focus) */}
                    <div data-col="now" className="group/cell group/row relative flex min-w-0 items-center gap-1.5 bg-[var(--accent-light)]/55 px-2.5 py-1.5 md:border-r md:border-[var(--border)] md:py-0">
                      <span className="mono mr-1 shrink-0 text-[9.5px] text-[var(--accent)] md:hidden">Now</span>
                      {activeNow ? (
                        <div data-station="now" data-task={activeNow.line} data-stream={s.id} data-check-row data-stage="active"
                          data-domino={nowDomino || undefined} data-picked={isPickedItem(s.id, activeNow.line) || undefined}
                          className={`flex min-w-0 flex-1 items-center gap-1.5 ${isPickedItem(s.id, activeNow.line) ? picked1 : ""}`}>
                          {nowDomino && <span className="mono shrink-0 text-[12px] text-[var(--stream-amber)]" aria-label="Small domino">★</span>}
                          <Checkbox checked={false} disabled={busy} label={`Done: ${activeNow.text}`} onChange={() => onDone(s.id, activeNow)} />
                          <button type="button" onClick={() => onSelect({ kind: "item", stream: s.id, line: activeNow.line })} title={activeNow.text}
                            className={`min-w-0 flex-1 truncate text-left text-[12.75px] text-[var(--foreground)] hover:text-[var(--accent)] ${nowDomino ? "font-semibold" : ""}`}>
                            <span className="sr-only">{activeNow.text}</span>
                            <span aria-hidden="true"><InlineTags text={activeNow.text} tags={extraTags(activeNow.text, activeNow.products, row.slug)} /></span>
                          </button>
                          {(activeNow.timer_started_at || activeNow.deadline_at) && (
                            <span className="shrink-0 text-[10px]"><CaptureLine item={{ ...activeNow, link: null }} tz={tz} /></span>
                          )}
                          <span className={ops}>
                            {s.weekly && !nowDomino && <button type="button" disabled={busy} className={op} aria-label={`Make the small domino: ${activeNow.text}`}
                              onClick={() => void run(() => vaultApi.focusPipelineItem(s.id, activeNow))}>★</button>}
                            <button type="button" disabled={busy} className={op} aria-label={`Back to Next: ${activeNow.text}`}
                              onClick={() => onMove(s.id, activeNow, "next")}>← Next</button>
                            <button type="button" disabled={busy} className={op} aria-label={`To today: ${activeNow.text}`}
                              onClick={() => void run(() => vaultApi.patchItem(activeNow.line, { day: today }))}>→ Today</button>
                            {onTaskToBlocker && <button type="button" disabled={busy} className={op} aria-label={`Convert to blocker: ${activeNow.text}`}
                              title="Convert to blocker" onClick={() => onTaskToBlocker(s.id, activeNow)}>⚠</button>}
                          </span>
                        </div>
                      ) : adding === addNowKey ? (
                        <div className="min-w-0 flex-1 py-1">
                          <CompactAddForm autoFocus label={`New Now in ${where(s, row)}`} placeholder="work on this…" busy={busy}
                            onClose={() => onAdding(null)}
                            onAdd={(text) => onAddTo(s.id, row, "now", text).then((ok) => { if (ok) onAdding(null); return ok; })} />
                        </div>
                      ) : (
                        <div className="flex min-w-0 flex-1 items-center justify-between gap-2">
                          <span className="mono text-[var(--muted-foreground)] opacity-45" aria-hidden="true">·</span>
                          <button type="button" disabled={busy} data-cell-plus aria-label={`Add to Now in ${where(s, row)}`} title={`Add to Now in ${where(s, row)}`}
                            onClick={() => onAdding(addNowKey)}
                            className="mono grid h-5 w-5 shrink-0 place-items-center text-[var(--muted-foreground)] opacity-0 transition-opacity hover:bg-[var(--muted)] hover:text-[var(--accent)] focus-visible:opacity-100 group-hover/cell:opacity-100 max-md:opacity-75">
                            +
                          </button>
                        </div>
                      )}
                    </div>

                    {/* Col 5: Workspace Toggle (desktop) */}
                    <div className="hidden items-center justify-end px-2 md:flex">
                      {workspaceBtn}
                    </div>
                  </div>

                  {/* Expanded 2-Pane Tabbed Quarter Timeline Workspace */}
                  {isExpanded && renderWorkspaceDrawer(s, row, products, items)}
                </div>
              );
            })}
          </section>
        );
      })}
    </div>
  );
}
