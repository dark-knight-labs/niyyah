"use client";

import type { ReactNode } from "react";
import { asLines, swapGoals } from "@/lib/goal-ops";
import { quarterSlot, type QueuedGoal } from "@/lib/plan-assembly";
import { pullGoal, shiftTask } from "@/lib/plan-assembly-writes";
import { quarterTag } from "@/lib/onething-matrix";
import { vaultApi } from "@/lib/vault-api";
import type { ChecklistItemData, PipelineItemData } from "@/lib/vault-types";
import { AssemblyTray, quietAction } from "./assembly-tray";
import { QuarterBadgePicker } from "./quarter-picker";

interface Props {
  stream: string;
  quarter: string;
  /** The row's product (null: stream-level). */
  product: string | null;
  /** This row's goal lines of the quarter. */
  goals: ChecklistItemData[];
  /** Every goal line of the quarter (all products): what a write saves. */
  lines: ChecklistItemData[];
  /** The stream's items (lane order for reordering queued tasks). */
  items: PipelineItemData[];
  /** The row's queued quarter-goal tasks. */
  queued: PipelineItemData[];
  busy: boolean;
  run: (action: () => Promise<unknown>) => Promise<boolean>;
  renderGoal: (g: ChecklistItemData) => ReactNode;
  /** Shown when the slot holds nothing at all (Show empty quarters). */
  empty?: ReactNode;
  /** The real current quarter: when set with `onSwitchQueued`, queued goals carry a clickable quarter/Backlog picker. */
  currentQuarter?: string;
  onSwitchQueued?: (g: QueuedGoal, target: string) => void;
  /** When true (Matrix view), omit this slot's own Backlog tray because the cell renders one consolidated Backlog tray. */
  hideTray?: boolean;
}

interface QueuedListProps {
  stream: string;
  quarter: string;
  product: string | null;
  lines: ChecklistItemData[];
  items: PipelineItemData[];
  active: boolean;
  queue: QueuedGoal[];
  busy: boolean;
  run: (action: () => Promise<unknown>) => Promise<boolean>;
  currentQuarter?: string;
  onSwitchQueued?: (g: QueuedGoal, target: string) => void;
}

/** Queued overflow quarter goals rendered inside a Backlog tray, with reorder, quarter/Backlog picker, and Pull into quarter. */
export function QueuedGoalList({ stream, quarter, product, lines, items, active, queue, busy, run, currentQuarter, onSwitchQueued }: QueuedListProps) {
  if (!queue.length) return null;
  const tag = quarterTag(quarter);

  function reorder(at: number, to: number) {
    const a = queue[at], b = queue[to];
    if (!a.item && !b.item) {
      const next = swapGoals(asLines(lines), a.id, b.id);
      return next ? vaultApi.setPlanGoals(stream, quarter, next) : Promise.resolve();
    }
    const lane = items.filter((i) => i.lane === "backlog" && !i.done);
    return shiftTask(stream, a.item!, lane.indexOf(b.item!) - lane.indexOf(a.item!));
  }

  return (
    <>
      {queue.map((g, n) => {
        // ↑ / ↓ trade places with a neighbour of the same kind (checklist order or lane order).
        const up = n > 0 && !queue[n - 1].item === !g.item, down = n + 1 < queue.length && !queue[n + 1].item === !g.item;
        return (
          <div key={`${quarter}:${g.id}`} data-later-goal={g.id} data-queued-quarter={quarter} className="flex min-h-6 min-w-0 flex-wrap items-center gap-1.5 px-1 text-xs">
            {currentQuarter && onSwitchQueued && (
              <QuarterBadgePicker value={quarter} currentQuarter={currentQuarter} label={tag} ariaLabel={`Change quarter for ${g.text}: queued in ${tag}`}
                disabled={busy} className="w-14 text-[10px] text-[var(--muted-foreground)]" onSelect={(target) => onSwitchQueued(g, target)} />
            )}
            <span className="min-w-24 flex-1 [overflow-wrap:anywhere]">{g.text}</span>
            {up && <button type="button" disabled={busy} className={quietAction} aria-label={`Move goal up: ${g.text}`} onClick={() => void run(() => reorder(n, n - 1))}>↑</button>}
            {down && <button type="button" disabled={busy} className={quietAction} aria-label={`Move goal down: ${g.text}`} onClick={() => void run(() => reorder(n, n + 1))}>↓</button>}
            <button type="button" disabled={busy || active} title={active ? "Finish active quarter goal first" : `Make it the ${tag} goal`} className={quietAction}
              aria-label={`Pull into ${tag}: ${g.text}`} onClick={() => void run(() => pullGoal(stream, quarter, lines, g, product))}>Pull into {tag}</button>
          </div>
        );
      })}
    </>
  );
}

/**
 * B-178 / B-181: one quarter of one row holds at most one active goal. The other open goals wait in Backlog; while the slot
 * is taken their pull is closed, and once it is free the slot offers "Pull from Backlog →" (never an automatic promotion).
 */
export function QuarterSlot({ stream, quarter, product, goals, lines, items, queued, busy, run, renderGoal, empty = null, currentQuarter, onSwitchQueued, hideTray = false }: Props) {
  const { active, queue } = quarterSlot(goals, queued, quarter);
  const tag = quarterTag(quarter);

  if (!active && !queue.length) return empty ? <div data-quarter={quarter}>{empty}</div> : null;
  return (
    <div data-quarter={quarter} data-slot={active ? "active" : "open"}>
      {active && renderGoal(active)}
      {!active && (
        <div className="flex min-h-6 min-w-0 items-center gap-1.5 px-1">
          <span className="mono w-14 shrink-0 text-[10px] tabular-nums text-[var(--muted-foreground)]">{tag}</span>
          <button type="button" disabled={busy} className={quietAction} aria-label={`Pull from Backlog into ${tag}: ${queue[0].text}`}
            title={queue[0].text} onClick={() => void run(() => pullGoal(stream, quarter, lines, queue[0], product))}>Pull from Backlog →</button>
        </div>
      )}
      {!hideTray && (
        <div>
          <AssemblyTray label="Backlog" count={queue.length} name={`Backlog of ${tag}`} flush>
            <QueuedGoalList stream={stream} quarter={quarter} product={product} lines={lines} items={items}
              active={!!active} queue={queue} busy={busy} run={run} currentQuarter={currentQuarter} onSwitchQueued={onSwitchQueued} />
          </AssemblyTray>
        </div>
      )}
    </div>
  );
}
