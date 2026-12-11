"use client";

import { Checkbox } from "@/components/routine/checkbox";
import { DeleteButton, TitleField, chipBtn, ghost, label } from "@/components/planner/work-card";
import { asLines, goalMonths, moveGoal, patchGoal, removeGoal, reorderGoal } from "@/lib/goal-ops";
import { ordered } from "@/lib/onething";
import { monthTag, quarterTag } from "@/lib/onething-matrix";
import { columnOf, quarterText } from "@/lib/plan-v2";
import { StreamMeta } from "@/lib/streams";
import { vaultApi } from "@/lib/vault-api";
import { ChecklistItemData, ChecklistLine, PipelineItemData, ProductData } from "@/lib/vault-types";

type Run = (action: () => Promise<unknown>) => Promise<boolean>;

interface Props {
  meta: StreamMeta;
  goal: ChecklistItemData;
  /** The quarter the goal is in, and the real current quarter. */
  quarter: string;
  currentQuarter: string;
  /** The quarters it can move to (goalQuarters). */
  quarters: string[];
  /** The goal lines of a quarter of this stream. */
  linesOf: (quarter: string) => ChecklistItemData[];
  products: ProductData[];
  /** The stream's items: the milestones nested under this goal are listed. */
  items: PipelineItemData[];
  today: string;
  busy: boolean;
  run: Run;
  /** The goal now lives in another quarter: follow it. */
  onMoved: (quarter: string) => void;
  /** Open a nested item in the inspector. */
  onOpenItem: (line: number) => void;
  onDeleted: () => void;
}

const LANE_TEXT: Record<string, string> = { now: "Now", next: "Next", someday: "Someday" };

/**
 * The Goal Inspector (PO-OWNER-1): one quarter goal of a stream. Rename, done, product, quarter (a move keeps id, text, done and
 * product), order in its quarter, a month milestone in Next nested under it, the work already nested, and delete. Every write goes
 * through `vaultApi.setPlanGoals` (or the current quarter's tick) and the page reloads; the Plan keys this card by the selection, so
 * a click on another goal remounts it with no draft left over.
 */
export function GoalCard({ meta, goal, quarter, currentQuarter, quarters, linesOf, products, items, today, busy, run, onMoved, onOpenItem, onDeleted }: Props) {
  const stream = meta.id;
  const lines = asLines(linesOf(quarter));
  const at = lines.findIndex((l) => l.id === goal.id);
  const save = (q: string, next: ChecklistLine[]) => run(() => vaultApi.setPlanGoals(stream, q, next));
  const thisMonth = today.slice(0, 7);
  const nested = items.filter((i) => i.goal_ref === goal.id);
  const open = nested.filter((i) => columnOf(i) !== null);

  const tick = () => (quarter === currentQuarter
    ? run(() => vaultApi.tickStreamItem(stream, "goal", goal.id, !goal.done))
    : save(quarter, patchGoal(lines, goal.id, { done: !goal.done })));
  const move = (to: string) => {
    const m = moveGoal(lines, asLines(linesOf(to)), goal.id);
    if (!m) return;
    // The target first: a failed second write leaves the goal in both quarters, never in neither.
    void run(async () => { await vaultApi.setPlanGoals(stream, to, m.to); await vaultApi.setPlanGoals(stream, quarter, m.from); }).then((ok) => ok && onMoved(to));
  };
  const reorder = (direction: "up" | "down") => {
    const next = reorderGoal(lines, goal.id, direction);
    if (next) void save(quarter, next);
  };
  const milestone = (month: string) => void run(async () => {
    const made = await vaultApi.addItem({ text: goal.text, lane: "next", stream, ...(goal.product ? { products: [goal.product] } : {}) });
    const ref = { line: made.id, hash: "" } as PipelineItemData;
    await vaultApi.setPipelineGoal(stream, ref, goal.id);
    await vaultApi.setPipelineLabel(stream, ref, { month });
  });

  return (
    <>
      <p className="mono text-[var(--muted-foreground)]">Goal · {meta.label} · {quarterText(quarter)}</p>
      <div className="flex min-w-0 items-start gap-2">
        <span className="pt-1.5"><Checkbox checked={goal.done} disabled={busy} label={`Goal reached: ${goal.text}`} onChange={() => void tick()} /></span>
        <TitleField key={goal.text} value={goal.text} busy={busy} onSave={(text) => void save(quarter, patchGoal(lines, goal.id, { text }))} />
      </div>

      <div>
        <span className={label}>Quarter</span>
        <div role="group" aria-label="Quarter" className="flex flex-wrap gap-1.5">
          {quarters.map((q) => (
            <button key={q} type="button" disabled={busy} aria-pressed={q === quarter} onClick={() => q !== quarter && move(q)} className={chipBtn}
              title={q === quarter ? `In ${quarterText(q)}` : `Move to ${quarterText(q)}`}>{quarterTag(q)}</button>
          ))}
        </div>
      </div>

      <div>
        <span className={label}>Order in {quarterTag(quarter)} · {at + 1} of {lines.length}</span>
        <div className="flex gap-1.5">
          <button type="button" disabled={busy || at <= 0} aria-label={`Move goal up: ${goal.text}`} onClick={() => reorder("up")} className={chipBtn}>↑ Up</button>
          <button type="button" disabled={busy || at < 0 || at >= lines.length - 1} aria-label={`Move goal down: ${goal.text}`} onClick={() => reorder("down")} className={chipBtn}>↓ Down</button>
        </div>
      </div>

      {products.length > 0 && (
        <div>
          <span className={label}>Product</span>
          <div role="group" aria-label="Product" className="flex flex-wrap gap-1.5">
            {ordered(products).map((p) => (
              <button key={p.id} type="button" disabled={busy} aria-pressed={goal.product === p.slug} onClick={() => void save(quarter, patchGoal(lines, goal.id, { product: p.slug }))} className={chipBtn}>{p.name}</button>
            ))}
            <button type="button" disabled={busy} aria-pressed={!goal.product} onClick={() => void save(quarter, patchGoal(lines, goal.id, { product: null }))} className={chipBtn}>Stream-level</button>
          </div>
        </div>
      )}

      <div>
        <span className={label}>Month milestone · adds to Next, nested here</span>
        <div role="group" aria-label="Month milestone" className="flex flex-wrap gap-1.5">
          {goalMonths(thisMonth, quarter).map((m) => (
            <button key={m} type="button" disabled={busy} onClick={() => milestone(m)} className={chipBtn}
              title={`A ${monthTag(m)} ${m.slice(0, 4)} milestone in Next`} aria-label={`Milestone in ${monthTag(m)} ${m.slice(0, 4)}`}>
              {monthTag(m)}{m.slice(0, 4) !== thisMonth.slice(0, 4) ? <span className="opacity-60">&apos;{m.slice(2, 4)}</span> : null}
            </button>
          ))}
        </div>
      </div>

      <div>
        <span className={label}>Nested work · {open.length} open · {nested.length - open.length} done</span>
        {open.length ? (
          <ul aria-label="Nested work" className="grid gap-0.5">
            {open.map((i) => (
              <li key={i.line}>
                <button type="button" onClick={() => onOpenItem(i.line)} className="flex w-full min-w-0 items-baseline gap-2 px-1 py-0.5 text-left text-small hover:bg-[var(--muted)]">
                  <span className="mono w-16 shrink-0 text-[10px] text-[var(--muted-foreground)]">{LANE_TEXT[columnOf(i) ?? ""] ?? ""}{i.label_month ? ` · ${monthTag(i.label_month)}` : ""}</span>
                  <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{i.text}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : <p className="text-xs text-[var(--muted-foreground)]">Nothing nested yet. Pick a month above to add the first milestone.</p>}
      </div>

      <div className="flex min-w-0 flex-wrap gap-2">
        <button type="button" disabled={busy} className={ghost} onClick={() => void tick()}>{goal.done ? "Reopen goal" : "Mark reached"}</button>
        <DeleteButton busy={busy} onDelete={() => void save(quarter, removeGoal(lines, goal.id)).then((ok) => ok && onDeleted())} />
      </div>
    </>
  );
}
