"use client";

import { Checkbox } from "@/components/routine/checkbox";
import { noteKey } from "@/components/planner/lane-board";
import { NestedWork } from "@/components/planner/nested-work";
import { QuarterBadgePicker } from "@/components/planner/quarter-picker";
import { QueuedGoalList } from "@/components/planner/quarter-slot";
import { quietAction } from "@/components/planner/assembly-tray";
import {
  CompactBlockersSection, CompactDoneGoalsList, CompactGoalCell, CompactMatrixProps, CompactNextBacklogColumn,
  CompactNextCell, CompactNotesSection, CompactNowCell, CompactNowQueueColumn, CompactSomedayRow, GoalChoiceAdd,
  InlineTags, LedgerSummaryStrip, ProductCrudOps, ProductDeleteAlert, ProductRenameForm, StreamInlineProdForm,
  WorkspaceToggleButton, field, isPickedGoal, op, picked1, productLabel, sgBtn, tbBtn, whereLabel,
} from "@/components/planner/matrix-compact-shared";
import { ordered } from "@/lib/onething";
import {
  LATER, MatrixRow, defaultRailTab, doneGoals, matrixRowKey, monthTag, primaryRowGoal, quarterTag,
  rowHiddenDepth, rowQuarterTabs, somedayChoices, streamMatrixSummary,
} from "@/lib/onething-matrix";
import { quarterSlot, splitStage } from "@/lib/plan-assembly";
import { pullGoal } from "@/lib/plan-assembly-writes";
import { nestedCount, weekText } from "@/lib/plan-v2";
import { StreamMeta } from "@/lib/streams";
import { PipelineItemData, ProductData } from "@/lib/vault-types";

export type { CompactMatrixProps, CompactStreamGroup } from "@/components/planner/matrix-compact-shared";

const gridCols = "md:grid md:grid-cols-[8.5rem_minmax(0,1.58fr)_minmax(0,1.06fr)_minmax(0,1fr)_5.5rem] xl:grid-cols-[9.25rem_minmax(0,1.58fr)_minmax(0,1.06fr)_minmax(0,1fr)_5.75rem]";

/**
 * Variant D: Horizontal Stream Group Headers + Full-Width 4-Column 1-Line Ledger + 2-Pane Tabbed Quarter Timeline Workspace.
 * Consumes shared primitives from `matrix-compact-shared.tsx` for 100% parity with Variant A.
 */
export function CompactStreamLedger(p: CompactMatrixProps) {
  const {
    groups, current, week, today, thisMonth, label, quarters, pickerQs, allQ, busy, run, sel,
    expandedRows, onToggleRow, railTab, onRailTab, focus, onFocus, adding, onAdding, choice, onChoice,
    editing, onEditing, renamingProd, onRenamingProd, deletingProd, onDeletingProd, onShowStreamLevel,
    linesOf, rowSlug, gate, onSelect, onEditStream, onTickGoal, onAddGoal, onRenameGoal, onRemoveGoal,
    onSwitchGoal, onSwitchQueued, onAddTo,
  } = p;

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
            <div role="tablist" aria-label={`Quarter timeline for ${whereLabel(s, row)}`} className="flex min-w-0 items-stretch gap-0.5 overflow-x-auto">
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
                aria-expanded={adding === addGoalKey} aria-label={`Add goal in ${whereLabel(s, row)}`}
                className="mono inline-flex h-[22px] items-center border border-[var(--accent)] bg-[var(--surface)] px-2 text-[10px] text-[var(--accent)] hover:bg-[var(--accent-light)] disabled:opacity-40">
                + Goal
              </button>
            </div>
          </div>

          <div className="flex min-w-0 flex-1 flex-col gap-2.5 p-3 pl-4">
            {adding === addGoalKey && (
              <GoalChoiceAdd label={`New Someday in ${whereLabel(s, row)}`} busy={busy} onClose={() => onAdding(null)}
                placeholder={choice === LATER ? "backlog, no quarter… #tag" : `a ${quarterTag(choice)} goal… #tag`}
                choices={somedayChoices(pickerQs).map((q) => ({ id: q, text: q === LATER ? "Backlog" : quarterTag(q) }))}
                choice={choice} onChoice={onChoice} choiceLabel={`Quarter for the new Someday in ${whereLabel(s, row)}`}
                onAdd={(text) => (choice === LATER
                  ? onAddTo(s.id, row, "backlog", text)
                  : onAddGoal(s.id, choice, row, text).then((ok) => { if (ok) onRailTab(rKey, choice); return ok; }))} />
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
              const picked = !!g && isPickedGoal(sel, s.id, g.id);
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
                <CompactDoneGoalsList p={p} s={s} done={done} />
              </div>
            )}

            {row.someday.length > 0 && (
              <div data-col="someday" data-station="someday" className="mt-1 flex min-w-0 flex-col gap-1.5 border-t border-dashed border-[var(--rule)] pt-2.5">
                <p className="mono text-[9.5px] font-bold tracking-[0.07em] text-[var(--muted-foreground)]">
                  Someday loose <span className="font-medium opacity-75">({row.someday.length})</span>
                </p>
                <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                  {row.someday.map((x) => <CompactSomedayRow key={x.line} p={p} s={s} row={row} x={x} list={row.someday} items={items} products={products} />)}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Right Pane (~42%): Backlogs & Context + Product CRUD */}
        <div className="flex min-w-0 flex-col border-t border-[var(--rule)] lg:border-t-0">
          <div className="flex min-h-[34px] items-center justify-between gap-2 border-b border-[var(--border)] bg-[var(--muted)] px-3">
            {prod && renamingProd?.id === prod.id ? (
              <ProductRenameForm prod={prod} renamingProd={renamingProd} busy={busy} run={run} onRenamingProd={onRenamingProd} />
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
                  {prod && <ProductCrudOps p={p} s={s} prod={prod} prodIdx={prodIdx} totalProds={orderedProds.length} />}
                </div>
              </>
            )}
          </div>

          <div className="flex min-w-0 flex-1 flex-col gap-3 p-3">
            {prod && deletingProd?.id === prod.id && (
              <ProductDeleteAlert deletingProd={deletingProd} busy={busy} run={run} onClose={() => onDeletingProd(null)} />
            )}
            <CompactBlockersSection p={p} s={s} blockers={row.blockers} />
            <CompactNotesSection p={p} s={s} notes={row.notes} />
            <div className="grid grid-cols-1 items-start gap-2.5 sm:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)]">
              <CompactNextBacklogColumn p={p} s={s} row={row} nextPipeline={nextPipeline} plain={plain} />
              <CompactNowQueueColumn p={p} s={s} row={row} nowPipeline={nowPipeline} />
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div data-matrix-density="compact" data-matrix-variant="stream-groups" className="text-small">
      <LedgerSummaryStrip streamCount={groups.length} totalProducts={totalProducts} totalOpenGoals={totalOpenGoals}
        totalNested={totalNested} totalBlockers={totalBlockers}
        hint="Horizontal stream groups · Click [More N ▾] or product name for tabbed workspace" />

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

      {summaries.map(({ group: { stream: s, products, items, rows }, summary }, sIdx) => {
        const streamBlockers = rows.flatMap((r) => r.blockers);
        const addProdKey = `prod:${s.id}`;
        const hasLoose = rows.some((r) => r.slug === "none");
        return (
          <section key={s.id} data-matrix-stream={s.id} aria-label={s.label} className={sIdx > 0 ? "border-t border-[var(--rule)]" : ""}>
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
                  <StreamInlineProdForm stream={s} busy={busy} run={run} onClose={() => onAdding(null)} />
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
              const pgEditing = !!primary.goal && editing?.key === `${focusKey}:${primary.goal.id}`;
              const inlineBusyRow = pgEditing || adding === addNextKey || adding === addNowKey;
              const pLabel = productLabel(s, row);
              const isUnassigned = row.slug === "none";

              const toggleBtn = (
                <WorkspaceToggleButton styleVariant="stream-groups" rowSlug={row.slug} stream={s} row={row}
                  isExpanded={isExpanded} hiddenTotal={depth.total} onToggle={() => onToggleRow(rKey)} />
              );

              return (
                <div key={row.slug ?? "stream"} data-matrix-row={row.slug ?? "stream"} className="border-b border-[var(--border)] last:border-b-0">
                  <div className={`relative bg-[var(--surface)] transition-colors hover:bg-[var(--muted)]/35 ${gridCols} ${inlineBusyRow ? "md:min-h-[43px]" : "md:h-[43px]"} ${isExpanded ? "bg-[var(--accent-light)]/25 before:absolute before:inset-y-0 before:left-0 before:w-[3px] before:bg-[var(--accent)]" : ""}`}>
                    <div className="flex min-w-0 items-center justify-between gap-2 border-b border-[var(--border)] px-3 py-2 pl-3.5 md:border-b-0 md:border-r md:py-0">
                      <button type="button" aria-expanded={isExpanded} aria-label={`${pLabel} in ${s.label}`}
                        onClick={() => onToggleRow(rKey)} title={`Toggle ${pLabel} workspace`}
                        className={`min-w-0 truncate text-left text-[13px] transition-colors hover:text-[var(--accent)] ${isUnassigned ? "font-medium italic text-[var(--muted-foreground)]" : "font-semibold text-[var(--foreground)]"}`}>
                        {pLabel}
                      </button>
                      <span className="md:hidden">{toggleBtn}</span>
                    </div>
                    <CompactGoalCell p={p} s={s} row={row} items={items} rKey={rKey}
                      onOpenNested={(q) => openWorkspaceTab(rKey, q)}
                      onOpenBlockers={() => onToggleRow(rKey, true)}
                      onOpenAddGoal={(q) => openGoalAdd(s, row, q)} />
                    <CompactNextCell p={p} s={s} row={row} activeNext={activeNext} addKey={addNextKey} />
                    <CompactNowCell p={p} s={s} row={row} activeNow={activeNow} addKey={addNowKey} />
                    <div className="hidden items-center justify-end px-2 md:flex">{toggleBtn}</div>
                  </div>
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
