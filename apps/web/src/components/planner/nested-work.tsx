"use client";

import { useState } from "react";
import { goalProduct, productOf } from "@/lib/onething";
import { nestedBreakdown, pullHint } from "@/lib/plan-assembly";
import { columnOf } from "@/lib/plan-v2";
import { vaultApi } from "@/lib/vault-api";
import type { ChecklistItemData, PipelineItemData, ProductData } from "@/lib/vault-types";
import { AssemblyTray, quietAction } from "./assembly-tray";

interface Props {
  stream: string;
  goal: ChecklistItemData;
  products: ProductData[];
  /** The stream's items. */
  items: PipelineItemData[];
  today: string;
  busy: boolean;
  run: (action: () => Promise<unknown>) => Promise<boolean>;
  onOpenItem: (line: number) => void;
  /** Larger type for the inspector. */
  roomy?: boolean;
  /** Open the inline add box immediately (e.g. clicking "+ nested" on a goal with 0 nested items). */
  initialAdding?: boolean;
  /** Called when the user cancels adding on a goal with 0 nested items so the empty drawer can close. */
  onCancelEmpty?: () => void;
}

const STAGE_TEXT = { someday: "Queued", next: "Next", now: "Now" } as const;

/** One title per non-empty line of a paste ("12 books" at once). */
export const nestedTitles = (draft: string): string[] => draft.split("\n").map((s) => s.trim()).filter(Boolean);

/**
 * B-178: the work nested under one quarter goal (goal_ref = goal.id), e.g. the 12 books of a reading goal. Open items carry a quiet
 * stage chip (Now, Next, Queued); a queued one is pulled to Next one at a time (WIP=1 of the row's Next), a Next one to Now the same
 * way, a Now one is finished. Done items hide behind Done (N). "+ Add nested" takes several titles at once, one per line.
 */
export function NestedWork({ stream, goal, products, items, today, busy, run, onOpenItem, roomy = false, initialAdding = false, onCancelEmpty }: Props) {
  const [adding, setAdding] = useState(initialAdding);
  const [prevInit, setPrevInit] = useState(initialAdding);
  const [draft, setDraft] = useState("");
  if (initialAdding !== prevInit) {
    setPrevInit(initialAdding);
    if (initialAdding) setAdding(true);
  }
  const { open, done } = nestedBreakdown(items, goal.id);
  const product = goalProduct(goal, products);
  const text = roomy ? "text-small" : "text-xs";
  const closeAdd = () => {
    setAdding(false);
    if (!open.length && !done.length) onCancelEmpty?.();
  };

  async function add() {
    const lines = nestedTitles(draft);
    // One at a time, so a failure keeps the titles not yet written in the box.
    while (lines.length) {
      const made = await vaultApi.addItem({ text: lines[0], stream, lane: "backlog", products: product ? [product] : [] });
      const ref = { line: made.id, hash: "" } as PipelineItemData;
      try { await vaultApi.setPipelineGoal(stream, ref, goal.id); }
      catch (error) { await vaultApi.removePipelineItem(stream, ref).catch(() => undefined); throw error; }
      lines.shift();
      setDraft(lines.join("\n"));
    }
    setAdding(false);
  }

  return (
    <div aria-label={`Nested under ${goal.text}`} role="group" data-nested={goal.id} className="grid min-w-0 gap-0.5">
      {open.map((i) => {
        const stage = columnOf(i)!;
        const dest = stage === "someday" ? "next" : stage === "next" ? "now" : null;
        const hint = dest ? pullHint(items, products, productOf(i, products), dest) : undefined;
        return (
          <div key={i.line} data-nested-item={i.line} data-stage={stage} className={`flex min-w-0 items-baseline gap-2 ${text}`}>
            <span className={`mono w-12 shrink-0 text-[10px] ${stage === "someday" ? "text-[var(--muted-foreground)]" : "text-[var(--accent)]"}`}>{STAGE_TEXT[stage]}</span>
            <button type="button" className="min-w-0 flex-1 text-left [overflow-wrap:anywhere] hover:text-[var(--accent)]" onClick={() => onOpenItem(i.line)}>{i.text}</button>
            {dest ? (
              <button type="button" disabled={busy || !!hint} title={hint} className={quietAction} aria-label={`To ${dest === "next" ? "Next" : "Now"}: ${i.text}`}
                onClick={() => void run(async () => {
                  await vaultApi.movePipelineItem(stream, i, dest);
                  if (dest === "next" && !i.label_month && !i.label_date) await vaultApi.setPipelineLabel(stream, i, { month: today.slice(0, 7) });
                })}>→ {dest === "next" ? "Next" : "Now"}</button>
            ) : (
              <button type="button" className={quietAction} disabled={busy} aria-label={`Finish: ${i.text}`} onClick={() => void run(() => vaultApi.movePipelineItem(stream, i, "done"))}>✓ Finish</button>
            )}
          </div>
        );
      })}
      {!open.length && !adding && <p className="text-[10px] text-[var(--muted-foreground)]">Nothing nested yet.</p>}
      <AssemblyTray label="Done" count={done.length} name={`Done under ${goal.text}`}>
        {done.map((i) => (
          <button key={i.line} type="button" data-nested-item={i.line} className={`text-left ${text} text-[var(--muted-foreground)] line-through hover:text-[var(--accent)]`} onClick={() => onOpenItem(i.line)}>{i.text}</button>
        ))}
      </AssemblyTray>
      {adding ? (
        <form onSubmit={(e) => { e.preventDefault(); if (!busy && draft.trim()) void run(add); }} className="grid gap-1"
          onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); closeAdd(); } }}>
          <textarea autoFocus aria-label={`Nested under ${goal.text}: one title per line`} placeholder="One title per line (paste a list)" rows={3} value={draft} disabled={busy}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); e.currentTarget.form?.requestSubmit(); } }}
            className="w-full min-w-0 border border-[var(--rule)] bg-[var(--surface)] p-1.5 text-xs outline-none focus:border-[var(--accent)]" />
          <div className="flex gap-1">
            <button type="submit" className={quietAction} disabled={busy || !draft.trim()}>
              Add {nestedTitles(draft).length > 1 ? `${nestedTitles(draft).length} nested` : "nested"}
            </button>
            <button type="button" className={quietAction} disabled={busy} onClick={closeAdd}>Cancel</button>
          </div>
        </form>
      ) : <button type="button" className={quietAction} disabled={busy} onClick={() => setAdding(true)}>+ Add nested</button>}
    </div>
  );
}
