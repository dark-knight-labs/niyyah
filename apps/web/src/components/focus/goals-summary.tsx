"use client";

import { useState } from "react";
import { Checklist } from "@/components/planner/checklist";
import { goalNumber } from "@/lib/desk";
import type { VaultGoal } from "@/lib/vault-types";

const MICRO = "text-micro font-medium text-[var(--muted-foreground)]";

export function GoalsSummary({ goals, onTick }: { goals: VaultGoal[] | null; onTick: (id: string, done: boolean) => Promise<unknown> }) {
  const [openGoal, setOpenGoal] = useState<string | null>(null);
  const opened = goals?.find(g => g.title === openGoal);
  return (
    <>
      {goals && goals.length > 0 && (
        <div className="border-t border-[var(--border)] py-2.5 text-small">
          <p className={`${MICRO} mb-1 uppercase tracking-[0.07em]`}>Goals</p>
          <ul className="grid gap-1">
            {goals.map((g) => {
              const n = goalNumber(g);   // PO-3: one number per goal line, never "62% paid 50%"
              return (
              <li key={g.title}>
                <button
                  type="button"
                  disabled={!g.checklist.length}
                  aria-expanded={openGoal === g.title}
                  onClick={() => setOpenGoal(openGoal === g.title ? null : g.title)}
                  className="flex w-full items-baseline gap-2 text-left disabled:cursor-default"
                >
                  <span className="min-w-0 flex-1 truncate font-semibold">{g.title}</span>
                  <span className="truncate text-xs text-[var(--muted-foreground)]">{g.value}</span>
                  {n && <span className="font-mono text-xs tabular-nums text-[var(--muted-foreground)]" title={n.title} data-goal-number="">{n.text}</span>}
                </button>
              </li>
              );
            })}
          </ul>
          {opened && (
            <div className="mt-2 border-t border-[var(--border)] pt-2">
              <Checklist label={`${opened.title} checklist`} items={opened.checklist} onToggle={(item, done) => onTick(item.id, done)} />
            </div>
          )}
        </div>
      )}
    </>
  );
}
