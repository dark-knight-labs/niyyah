"use client";

import { useRef } from "react";
import { Checkbox } from "@/components/routine/checkbox";
import { NestedWork } from "@/components/planner/nested-work";
import { QuarterBadgePicker } from "@/components/planner/quarter-picker";
import { QueuedGoalList } from "@/components/planner/quarter-slot";
import { quietAction } from "@/components/planner/assembly-tray";
import {
  CompactAddForm, CompactBlockersSection, CompactDoneGoalsList, CompactGoalCell, CompactMatrixProps,
  CompactNextBacklogColumn, CompactNextCell, CompactNotesSection, CompactNowCell, CompactNowQueueColumn,
  CompactSomedayRow, GoalChoiceAdd, InlineTags, LedgerSummaryStrip, NestedProgressChip, ProductCrudOps,
  ProductDeleteAlert, ProductRenameForm, StreamInlineProdForm, WorkspaceToggleButton, field, isPickedGoal,
  op, picked1, productLabel, sgBtn, tbBtn, whereLabel,
} from "@/components/planner/matrix-compact-shared";
import { ordered } from "@/lib/onething";
import {
  LATER, MatrixRow, doneGoals, matrixRowKey, monthTag, primaryRowGoal, quarterTag, rowCounts,
  rowHiddenDepth, rowTotalNested, shownQuarters, somedayChoices, streamMatrixSummary,
} from "@/lib/onething-matrix";
import { quarterSlot, splitStage } from "@/lib/plan-assembly";
import { pullGoal } from "@/lib/plan-assembly-writes";
import { nestedCount, weekText } from "@/lib/plan-v2";
import { StreamMeta } from "@/lib/streams";
import { ChecklistItemData, PipelineItemData, ProductData } from "@/lib/vault-types";

// 6-track aligned grid shared by header, 1-line product rows, and the 4-zone expanded drawer body.
const gridCols6 = "md:grid md:grid-cols-[5.5rem_6.75rem_minmax(0,1.48fr)_minmax(0,1.02fr)_minmax(0,0.96fr)_4.25rem] xl:grid-cols-[6.25rem_7.5rem_minmax(0,1.48fr)_minmax(0,1.02fr)_minmax(0,0.96fr)_4.5rem]";
const drawerCols6 = "grid grid-cols-1 lg:grid-cols-[5.5rem_6.75rem_minmax(0,1.48fr)_minmax(0,1.02fr)_minmax(0,0.96fr)_4.25rem] xl:grid-cols-[6.25rem_7.5rem_minmax(0,1.48fr)_minmax(0,1.02fr)_minmax(0,0.96fr)_4.5rem]";

/** Expandable goal block used inside Variant A's Zone 2 (Active Goal & Upcoming Quarters). */
function AccordionGoalBlock({ p, s, row, q, g, items, products, defaultOpen, isActive }: {
  p: CompactMatrixProps; s: StreamMeta; row: MatrixRow; q: string; g: ChecklistItemData;
  items: PipelineItemData[]; products: ProductData[]; defaultOpen: boolean; isActive: boolean;
}) {
  const {
    current, today, thisMonth, busy, run, sel, focus, onFocus, editing, onEditing, nest, onNest,
    gate, onSelect, onTickGoal, onRenameGoal, onRemoveGoal, onSwitchGoal, onAddTo,
  } = p;
  const focusKey = `${s.id}:${row.slug ?? ""}`;
  const editKey = `${focusKey}:${g.id}`;
  const isOpen = nest[g.id] !== undefined ? nest[g.id] : defaultOpen;
  const isFocused = focus[focusKey] === g.id;
  const n = nestedCount(items, g.id);
  const nextHint = gate(s.id, row, "next");
  const picked = isPickedGoal(sel, s.id, g.id);

  return (
    <div data-goal={g.id} data-picked={picked || undefined}
      className={`border bg-[var(--surface)] ${isActive ? "border-[var(--rule)] border-l-2 border-l-[var(--accent)]" : "border-[var(--border)]"} ${picked ? picked1 : ""}`}>
      {editing?.key === editKey ? (
        <form className="flex min-w-0 items-center gap-1.5 px-2 py-1.5" onSubmit={(e) => {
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
        <div className="group/row relative flex min-w-0 items-center justify-between gap-1.5 px-2 py-1.5 hover:bg-[var(--muted)]/35">
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <button type="button" aria-expanded={isOpen} aria-label={`${isOpen ? "Collapse" : "Expand"} nested checklist for ${g.text}`}
              onClick={() => onNest(g.id, !isOpen)}
              className="mono grid h-4 w-3.5 shrink-0 place-items-center text-[10px] text-[var(--muted-foreground)] hover:text-[var(--foreground)]">
              {isOpen ? "▾" : "▸"}
            </button>
            <QuarterBadgePicker value={q} currentQuarter={current} label={quarterTag(q)}
              ariaLabel={`Change quarter for ${g.text}: ${quarterTag(q)}`} disabled={busy}
              className={`px-1.5 py-0.5 text-[10px] font-semibold ${q === current && isActive ? "bg-[var(--accent-light)] text-[var(--accent)]" : "border border-[var(--border)] bg-[var(--muted)] text-[var(--muted-foreground)]"}`}
              onSelect={(target) => onSwitchGoal(s.id, q, g, target)} />
            <Checkbox checked={g.done} disabled={busy} label={`Goal reached: ${g.text}`} onChange={() => void onTickGoal(s.id, q, g)} />
            <button type="button" title={g.text} onClick={() => onSelect({ kind: "goal", stream: s.id, quarter: q, id: g.id })}
              className={`min-w-0 flex-1 truncate text-left text-[12.25px] font-medium hover:text-[var(--accent)] ${g.done ? "text-[var(--muted-foreground)] line-through" : "text-[var(--foreground)]"}`}>
              <span className="sr-only">{g.text}</span>
              <span aria-hidden="true"><InlineTags text={g.text} /></span>
            </button>
            {isFocused && <span className="mono shrink-0 text-[10px] text-[var(--accent)]" aria-hidden="true">◎</span>}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <NestedProgressChip done={n.done} total={n.total} onClick={() => onNest(g.id, !isOpen)}
              ariaLabel={`Nested work of ${g.text}: ${n.done} of ${n.total} done`} />
            <div className="flex shrink-0 items-center opacity-0 transition-opacity group-hover/row:opacity-100 focus-within:opacity-100 max-md:opacity-100">
              <button type="button" aria-pressed={isFocused} className={op} aria-label="Focus nested work"
                title="Show only the Next and Now work nested under this goal"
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
        </div>
      )}
      {isOpen && (
        <div className="border-t border-[var(--border)] bg-[var(--background)]/55 px-2.5 py-2 pl-6">
          <NestedWork stream={s.id} goal={g} products={products} items={items} today={today} busy={busy} run={run}
            onOpenItem={(line) => onSelect({ kind: "item", stream: s.id, line })} />
        </div>
      )}
    </div>
  );
}

/** Expanded Variant A inline accordion drawer: sub-header toolbar + 4 column-aligned zones. */
function AccordionDrawer({ p, s, row, products, items }: {
  p: CompactMatrixProps; s: StreamMeta; row: MatrixRow; products: ProductData[]; items: PipelineItemData[];
}) {
  const nextInputRef = useRef<HTMLInputElement | null>(null);
  const nowInputRef = useRef<HTMLInputElement | null>(null);
  const {
    current, label, quarters, pickerQs, allQ, busy, run, focus, onFocus, adding, onAdding, choice, onChoice,
    renamingProd, onRenamingProd, deletingProd, onDeletingProd, linesOf, rowSlug, onAddGoal, onSwitchQueued, onAddTo,
  } = p;

  const focusKey = `${s.id}:${row.slug ?? ""}`;
  const focusedGoal = focus[focusKey] ?? null;
  const primary = primaryRowGoal(row, quarters, current);
  const depth = rowHiddenDepth(row, quarters, current, items);
  const openGoals = rowCounts(row).goals;
  const totalNested = rowTotalNested(row, quarters, items);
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

  const curSlot = quarterSlot(row.goals[current] ?? [], row.queued, current);
  const curLines = linesOf(s.id, current);
  const visibleQs = shownQuarters(row, quarters, allQ);
  const upcomingQs = visibleQs.filter((q) => q !== primary.quarter);
  const primaryNested = primary.goal ? nestedCount(items, primary.goal.id) : { done: 0, total: 0 };
  const hasMeta = row.blockers.length > 0 || row.notes.length > 0 || row.someday.length > 0 || done.length > 0;

  return (
    <div data-accordion-row={row.slug ?? "stream"} data-workspace-drawer={row.slug ?? "stream"}
      className="relative border-t border-[var(--border)] bg-[var(--background)]/75 before:absolute before:inset-y-0 before:left-0 before:w-[3px] before:bg-[var(--accent)]">
      {/* Sub-header toolbar strip */}
      <div className="flex min-h-[34px] flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--muted)] px-3 py-1 pl-4">
        {prod && renamingProd?.id === prod.id ? (
          <ProductRenameForm prod={prod} renamingProd={renamingProd} busy={busy} run={run} onRenamingProd={onRenamingProd} />
        ) : (
          <>
            <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-0.5">
              <span className="mono text-[10.5px] font-bold tracking-[0.06em] text-[var(--foreground)]">
                {s.label} / {pLabel}
              </span>
              <span className="mono text-[10px] tabular-nums text-[var(--muted-foreground)]">
                {openGoals} open goal{openGoals === 1 ? "" : "s"} · {totalNested} nested · {depth.queuedNext} queued next · {depth.queuedNow} queued now
                {depth.blockers > 0 ? ` · ${depth.blockers} blocker${depth.blockers === 1 ? "" : "s"}` : ""}
              </span>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-1">
              {focusedGoal && (
                <button type="button" onClick={() => onFocus(focusKey, null)} title="Clear goal focus filter"
                  className="mono border border-[var(--accent)] bg-[var(--accent-light)] px-1.5 py-0.5 text-[9.5px] text-[var(--accent)]">
                  ◎ focused ×
                </button>
              )}
              <button type="button" disabled={busy}
                onClick={() => { onChoice(current); onAdding(adding === addGoalKey ? null : addGoalKey); }}
                className="mono inline-flex h-[22px] items-center border border-[var(--accent)] bg-[var(--surface)] px-2 text-[10px] text-[var(--accent)] hover:bg-[var(--accent-light)] disabled:opacity-40">
                + Add goal
              </button>
              <button type="button" disabled={busy} onClick={() => nextInputRef.current?.focus()} className={tbBtn}>+ Add next</button>
              <button type="button" disabled={busy} onClick={() => nowInputRef.current?.focus()} className={tbBtn}>+ Add now</button>
              {prod && (
                <>
                  <span className="mx-0.5 h-3.5 w-px bg-[var(--rule)]" aria-hidden="true" />
                  <ProductCrudOps p={p} s={s} prod={prod} prodIdx={prodIdx} totalProds={orderedProds.length} />
                </>
              )}
            </div>
          </>
        )}
      </div>

      {prod && deletingProd?.id === prod.id && (
        <div className="border-b border-[var(--border)] p-2.5 pl-4">
          <ProductDeleteAlert deletingProd={deletingProd} busy={busy} run={run} onClose={() => onDeletingProd(null)} />
        </div>
      )}

      {/* 4 Column-Aligned Zones matching the 6-track header above */}
      <div className={drawerCols6}>
        {/* Zone 1 (col 1–2, aligned under Stream + Product): Blockers, Notes, Someday, Done */}
        <div className="flex min-w-0 flex-col gap-2.5 border-b border-[var(--border)] bg-[var(--background)] p-2.5 pl-4 lg:col-span-2 lg:border-b-0 lg:border-r">
          <CompactBlockersSection p={p} s={s} blockers={row.blockers} />
          <CompactNotesSection p={p} s={s} notes={row.notes} />
          {row.someday.length > 0 && (
            <div data-col="someday" data-station="someday" className="flex min-w-0 flex-col gap-1">
              <p className="mono text-[9.5px] font-bold tracking-[0.07em] text-[var(--muted-foreground)]">
                Someday <span className="font-medium opacity-75">({row.someday.length})</span>
              </p>
              {row.someday.map((x) => (
                <CompactSomedayRow key={x.line} p={p} s={s} row={row} x={x} list={row.someday} items={items} products={products} />
              ))}
            </div>
          )}
          {done.length > 0 && (
            <div data-done-goals className="flex min-w-0 flex-col gap-1">
              <p className="mono text-[9.5px] font-bold tracking-[0.07em] text-[var(--muted-foreground)]">
                Done Goals <span className="font-medium opacity-75">({done.length})</span>
              </p>
              <CompactDoneGoalsList p={p} s={s} done={done} />
            </div>
          )}
          {!hasMeta && (
            <p className="border border-[var(--border)] bg-[var(--surface)] px-2 py-1.5 text-xs italic text-[var(--muted-foreground)]">
              No blockers, notes, or archived goals.
            </p>
          )}
        </div>

        {/* Zone 2 (col 3, aligned under Active Goal): Active Nested Checklist + Queued + Upcoming Quarters */}
        <div className="flex min-w-0 flex-col gap-2.5 border-b border-[var(--border)] p-2.5 lg:col-span-1 lg:border-b-0 lg:border-r">
          {primary.goal && primary.quarter && (
            <div data-quarter={primary.quarter} data-slot="active" className="flex min-w-0 flex-col gap-1">
              <div className="flex items-center justify-between gap-2">
                <p className="mono text-[9.5px] font-bold tracking-[0.07em] text-[var(--muted-foreground)]">
                  {primary.isFallback ? "Next Planned Goal" : `Active ${quarterTag(current)} · Nested Checklist`}
                </p>
                {primaryNested.total > 0 && (
                  <span className="mono text-[10px] tabular-nums text-[var(--muted-foreground)]">{primaryNested.done}/{primaryNested.total} done</span>
                )}
              </div>
              <AccordionGoalBlock p={p} s={s} row={row} q={primary.quarter} g={primary.goal}
                items={items} products={products} defaultOpen isActive={!primary.isFallback} />
            </div>
          )}

          {curSlot.queue.length > 0 && (
            <div data-backlog="someday" className="flex min-w-0 flex-col gap-1">
              <div className="flex items-center justify-between gap-2">
                <p className="mono text-[9.5px] font-bold tracking-[0.07em] text-[var(--muted-foreground)]">
                  Queued {quarterTag(current)} <span className="font-medium opacity-75">({curSlot.queue.length} behind WIP=1)</span>
                </p>
                {!curSlot.active && (
                  <button type="button" disabled={busy} className={quietAction}
                    aria-label={`Pull from Backlog into ${quarterTag(current)}: ${curSlot.queue[0].text}`}
                    onClick={() => void run(() => pullGoal(s.id, current, curLines, curSlot.queue[0], slug))}>
                    Pull from Backlog →
                  </button>
                )}
              </div>
              <div className="border border-[var(--border)] bg-[var(--surface)] p-1.5">
                <QueuedGoalList stream={s.id} quarter={current} product={slug} lines={curLines} items={items}
                  active={!!curSlot.active} queue={curSlot.queue} busy={busy} run={run}
                  currentQuarter={current} onSwitchQueued={(qg, target) => onSwitchQueued(s.id, row, current, qg, target)} />
              </div>
            </div>
          )}

          {upcomingQs.length > 0 && (
            <div className="flex min-w-0 flex-col gap-1.5">
              <p className="mono text-[9.5px] font-bold tracking-[0.07em] text-[var(--muted-foreground)]">
                Upcoming Quarters <span className="font-medium opacity-75">({upcomingQs.length})</span>
              </p>
              {upcomingQs.map((q) => {
                const qLines = linesOf(s.id, q);
                const slot = quarterSlot(row.goals[q] ?? [], row.queued, q);
                return (
                  <div key={q} data-quarter={q} data-slot={slot.active ? "active" : "open"} className="flex min-w-0 flex-col gap-1">
                    {slot.active ? (
                      <AccordionGoalBlock p={p} s={s} row={row} q={q} g={slot.active}
                        items={items} products={products} defaultOpen={false} isActive={false} />
                    ) : slot.queue.length > 0 ? (
                      <div className="flex items-center justify-between gap-2 border border-[var(--border)] bg-[var(--surface)] px-2 py-1">
                        <span className="mono text-[10px] text-[var(--muted-foreground)]">{quarterTag(q)} open</span>
                        <button type="button" disabled={busy} className={quietAction}
                          aria-label={`Pull from Backlog into ${quarterTag(q)}: ${slot.queue[0].text}`}
                          onClick={() => void run(() => pullGoal(s.id, q, qLines, slot.queue[0], slug))}>
                          Pull from Backlog →
                        </button>
                      </div>
                    ) : (
                      <div className="flex items-center justify-between gap-2 border border-dashed border-[var(--rule)] bg-[var(--surface)] px-2 py-1">
                        <span className="mono text-[10px] text-[var(--muted-foreground)]">{quarterTag(q)} · empty</span>
                        <button type="button" disabled={busy} onClick={() => { onChoice(q); onAdding(addGoalKey); }}
                          className="mono text-[10px] text-[var(--accent)] hover:underline disabled:opacity-40">+ {quarterTag(q)}</button>
                      </div>
                    )}
                    {slot.queue.length > 0 && (
                      <div data-backlog="someday" className="border border-[var(--border)] bg-[var(--surface)] px-1.5 py-1">
                        <QueuedGoalList stream={s.id} quarter={q} product={slug} lines={qLines} items={items}
                          active={!!slot.active} queue={slot.queue} busy={busy} run={run}
                          currentQuarter={current} onSwitchQueued={(qg, target) => onSwitchQueued(s.id, row, q, qg, target)} />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {adding === addGoalKey ? (
            <GoalChoiceAdd label={`New Someday in ${whereLabel(s, row)}`} busy={busy} onClose={() => onAdding(null)}
              placeholder={choice === LATER ? "backlog, no quarter… #tag" : `a ${quarterTag(choice)} goal… #tag`}
              choices={somedayChoices(pickerQs).map((q) => ({ id: q, text: q === LATER ? "Backlog" : quarterTag(q) }))}
              choice={choice} onChoice={onChoice} choiceLabel={`Quarter for the new Someday in ${whereLabel(s, row)}`}
              onAdd={(text) => (choice === LATER ? onAddTo(s.id, row, "backlog", text) : onAddGoal(s.id, choice, row, text))} />
          ) : (
            <CompactAddForm label={`Add goal to ${whereLabel(s, row)}`} placeholder={`Add goal to ${pLabel} (${quarterTag(current)})…`}
              busy={busy} onAdd={(text) => onAddGoal(s.id, current, row, text)} />
          )}
        </div>

        {/* Zone 3 (col 4, aligned under Next): Month-Grouped Next Backlog */}
        <div className="flex min-w-0 flex-col gap-2 border-b border-[var(--border)] p-2.5 lg:col-span-1 lg:border-b-0 lg:border-r">
          <CompactNextBacklogColumn p={p} s={s} row={row} nextPipeline={nextPipeline} plain={plain} inputRef={nextInputRef} />
        </div>

        {/* Zone 4 (col 5–6, aligned under Now + More): Now Queue */}
        <div className="flex min-w-0 flex-col gap-2 p-2.5 lg:col-span-2">
          <CompactNowQueueColumn p={p} s={s} row={row} nowPipeline={nowPipeline} inputRef={nowInputRef} />
        </div>
      </div>
    </div>
  );
}

/**
 * Variant A (Default): 6-Track 1-Line Ledger (`Stream | Product | Active Goal | Next | Now | More`)
 * with an inline 4-zone column-aligned row accordion drawer directly beneath any expanded product row.
 */
export function CompactAccordionLedger(p: CompactMatrixProps) {
  const {
    groups, current, week, quarters, busy, run, expandedRows, onToggleRow, focus, adding, onAdding,
    onChoice, editing, onShowStreamLevel, onEditStream,
  } = p;

  const summaries = groups.map((g) => ({
    group: g,
    summary: streamMatrixSummary(g.rows, g.products, quarters, g.items),
  }));
  const totalProducts = summaries.reduce((n, x) => n + x.summary.productCount, 0);
  const totalOpenGoals = summaries.reduce((n, x) => n + x.summary.openGoals, 0);
  const totalNested = summaries.reduce((n, x) => n + x.summary.totalNested, 0);
  const totalBlockers = summaries.reduce((n, x) => n + x.summary.openBlockers, 0);

  function openGoalAdd(s: StreamMeta, row: MatrixRow, targetQ: string) {
    const rKey = matrixRowKey(s.id, row.slug);
    onToggleRow(rKey, true);
    onChoice(targetQ);
    onAdding(`someday:${s.id}:${row.slug ?? ""}`);
  }

  return (
    <div data-matrix-density="compact" data-matrix-variant="accordion" className="text-small">
      <LedgerSummaryStrip streamCount={groups.length} totalProducts={totalProducts} totalOpenGoals={totalOpenGoals}
        totalNested={totalNested} totalBlockers={totalBlockers}
        hint="Click [+N ▸] or product name for aligned inline drawer · Hover cells for quick actions" />

      {/* 6-Column Header Bar (desktop) */}
      <div className={`sticky top-11 z-10 hidden h-[30px] border-b border-[var(--rule)] bg-[var(--muted)] ${gridCols6}`}>
        <div className="mono flex items-center border-r border-[var(--border)] px-2.5 text-[10px] font-bold tracking-[0.08em] text-[var(--muted-foreground)]">Stream</div>
        <div className="mono flex items-center border-r border-[var(--border)] px-2.5 text-[10px] font-bold tracking-[0.08em] text-[var(--muted-foreground)]">Product</div>
        <div className="mono flex items-center gap-1.5 border-r border-[var(--border)] px-2.5 text-[10px] font-bold tracking-[0.08em] text-[var(--muted-foreground)]">
          <span>Active Goal</span><span className="font-normal opacity-75">· {quarterTag(current)}</span>
        </div>
        <div className="mono flex items-center gap-1.5 border-r border-[var(--border)] px-2.5 text-[10px] font-bold tracking-[0.08em] text-[var(--muted-foreground)]">
          <span>Next</span><span className="font-normal opacity-75">· WIP 1</span>
        </div>
        <div className="mono flex items-center gap-1.5 border-r border-[var(--border)] bg-[var(--accent-light)] px-2.5 text-[10px] font-bold tracking-[0.08em] text-[var(--accent)]">
          <span>Now</span><span className="font-normal">· ★ {weekText(week)}</span>
        </div>
        <div className="mono flex items-center justify-end px-2 text-[10px] font-bold tracking-[0.08em] text-[var(--muted-foreground)]">More</div>
      </div>

      {/* Stream Sections */}
      {summaries.map(({ group: { stream: s, products, items, rows } }, sIdx) => {
        const addProdKey = `prod:${s.id}`;
        const hasLoose = rows.some((r) => r.slug === "none");
        return (
          <section key={s.id} data-matrix-stream={s.id} aria-label={s.label} className={sIdx > 0 ? "border-t border-[var(--rule)]" : ""}>
            {/* Mobile-only stream header band (on desktop, stream label lives in Col 1 rail) */}
            <header className="relative flex items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--muted)] px-3 py-1.5 pl-3.5 md:hidden">
              <span className="absolute inset-y-0 left-0 w-[3px]" style={{ background: s.color }} aria-hidden="true" />
              <span className="mono text-[10.5px] font-bold tracking-[0.08em]" style={{ color: s.color }}>{s.label}</span>
              <div className="flex items-center gap-1">
                <button type="button" onClick={() => onEditStream(s.id)} aria-label={`Edit ${s.label}`} className={sgBtn}>Edit</button>
                <button type="button" disabled={busy} onClick={() => onAdding(addProdKey)} aria-label={`Add a product to ${s.label}`} className={sgBtn}>+ prod</button>
                {products.length > 0 && !hasLoose && (
                  <button type="button" onClick={() => onShowStreamLevel(s.id)} className={sgBtn}>+ stream-level</button>
                )}
              </div>
            </header>

            {/* Inline + prod strip when adding a product to this stream (keeps 1-line row height untouched) */}
            {adding === addProdKey && (
              <div className="relative flex items-center justify-between gap-2 border-b border-[var(--rule)] bg-[var(--muted)] px-3 py-1.5 pl-4">
                <span className="absolute inset-y-0 left-0 w-[3px]" style={{ background: s.color }} aria-hidden="true" />
                <span className="mono text-[10px] font-bold text-[var(--muted-foreground)]">New product in {s.label}</span>
                <StreamInlineProdForm stream={s} busy={busy} run={run} onClose={() => onAdding(null)} />
              </div>
            )}

            {rows.map((row, rowIdx) => {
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
              const pgEditing = !!primary.goal && editing?.key === `${focusKey}:${primary.goal.id}`;
              const inlineBusyRow = pgEditing || adding === addNextKey || adding === addNowKey;
              const pLabel = productLabel(s, row);
              const isUnassigned = row.slug === "none";

              const toggleBtn = (
                <WorkspaceToggleButton styleVariant="accordion" rowSlug={row.slug} stream={s} row={row}
                  isExpanded={isExpanded} hiddenTotal={depth.total} onToggle={() => onToggleRow(rKey)} />
              );

              return (
                <div key={row.slug ?? "stream"} data-matrix-row={row.slug ?? "stream"} className="border-b border-[var(--border)] last:border-b-0">
                  <div className={`relative bg-[var(--surface)] transition-colors hover:bg-[var(--muted)]/35 ${gridCols6} ${inlineBusyRow ? "md:min-h-[43px]" : "md:h-[43px]"} ${isExpanded ? "bg-[var(--accent-light)]/25" : ""}`}>
                    {/* Col 1: Stream Gutter (desktop) */}
                    <div className="group/stream relative hidden min-w-0 items-center border-r border-[var(--border)] pl-3 pr-2 md:flex">
                      <span className="absolute inset-y-0 left-0 w-[3px]" style={{ background: isExpanded ? "var(--accent)" : s.color }} aria-hidden="true" />
                      {rowIdx === 0 ? (
                        <>
                          <span className="mono truncate text-[10.5px] font-bold tracking-[0.07em]" style={{ color: s.color }} title={s.label}>{s.label}</span>
                          <span className="pointer-events-none absolute bottom-full left-0 z-20 flex shrink-0 items-center whitespace-nowrap border border-[var(--rule)] bg-[var(--surface)] opacity-0 transition-opacity group-hover/stream:pointer-events-auto group-hover/stream:opacity-100 group-has-[:focus-visible]/stream:pointer-events-auto group-has-[:focus-visible]/stream:opacity-100">
                            <button type="button" onClick={() => onEditStream(s.id)} aria-label={`Edit ${s.label}`} className={op}>Edit</button>
                            <button type="button" disabled={busy} onClick={() => onAdding(addProdKey)} aria-label={`Add a product to ${s.label}`} className={op}>+ prod</button>
                            {products.length > 0 && !hasLoose && (
                              <button type="button" onClick={() => onShowStreamLevel(s.id)}
                                title="A row for goals and work that belong to the stream, not one product" className={op}>+ stream-level</button>
                            )}
                          </span>
                        </>
                      ) : (
                        <span className="ml-1 h-3.5 w-px" style={{ background: s.color, opacity: 0.3 }} aria-hidden="true" />
                      )}
                    </div>

                    {/* Col 2: Product */}
                    <div className="flex min-w-0 items-center justify-between gap-2 border-b border-[var(--border)] px-2.5 py-2 md:border-b-0 md:border-r md:py-0">
                      <button type="button" aria-expanded={isExpanded} aria-label={`${pLabel} in ${s.label}`}
                        onClick={() => onToggleRow(rKey)} title={`Toggle ${pLabel} inline drawer`}
                        className={`min-w-0 truncate text-left text-[13px] transition-colors hover:text-[var(--accent)] ${isUnassigned ? "font-medium italic text-[var(--muted-foreground)]" : "font-semibold text-[var(--foreground)]"}`}>
                        {pLabel}
                      </button>
                      <span className="md:hidden">{toggleBtn}</span>
                    </div>

                    {/* Col 3: Active Goal */}
                    <CompactGoalCell p={p} s={s} row={row} items={items} rKey={rKey}
                      onOpenNested={() => onToggleRow(rKey, true)}
                      onOpenBlockers={() => onToggleRow(rKey, true)}
                      onOpenAddGoal={(q) => openGoalAdd(s, row, q)} />

                    {/* Col 4: Next */}
                    <CompactNextCell p={p} s={s} row={row} activeNext={activeNext} addKey={addNextKey} />

                    {/* Col 5: Now */}
                    <CompactNowCell p={p} s={s} row={row} activeNow={activeNow} addKey={addNowKey} />

                    {/* Col 6: More (desktop) */}
                    <div className="hidden items-center justify-end px-2 md:flex">{toggleBtn}</div>
                  </div>

                  {/* Expanded 4-Zone Aligned Inline Accordion Drawer */}
                  {isExpanded && <AccordionDrawer p={p} s={s} row={row} products={products} items={items} />}
                </div>
              );
            })}
          </section>
        );
      })}
    </div>
  );
}
