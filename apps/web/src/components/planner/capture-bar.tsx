"use client";

import { useEffect, useState } from "react";
import { Pick } from "@/components/planner/pick";
import { useBlocks } from "@/lib/blocks";
import { parseHabit } from "@/lib/habit";
import { parseDraft } from "@/lib/draft";
import { ordered } from "@/lib/onething";
import { hasMonthTag } from "@/lib/plan-assembly";
import { LANE_FOR, Tab } from "@/lib/plan-model";
import { StreamMeta } from "@/lib/streams";
import { vaultApi } from "@/lib/vault-api";
import { NotebookKind, ProductData } from "@/lib/vault-types";

type Kind = NotebookKind | "task" | "habit";

/** The columns a new task can be written into. */
export type AddColumn = "now" | "next" | "someday";

/** B-180: the three horizons a task lands in, concise and one click away. */
const HORIZONS: { value: AddColumn; label: string; title: string }[] = [
  { value: "now", label: "Now", title: "This week" },
  { value: "next", label: "Next", title: "This month" },
  { value: "someday", label: "Someday", title: "Backlog" },
];
const MONTH_TAGS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

const PLACEHOLDERS: Record<Kind, string> = {
  task: "Add a task… (#tag, Enter to save)",
  blocker: "Add a blocker… (Enter to save)",
  idea: "Capture an idea… (Enter to save)",
  meeting: "Log a meeting note… (Enter to save)",
  habit: "Add a habit… (Walk 20m @after Asr, 5/wk)",
};

/**
 * The text a task is written with: the picked product as a #tag (unless typed already), and in Next this month's #tag unless a month
 * is typed (the API turns both into the product and the month label).
 */
export function captureText(text: string, column: AddColumn, product: string | null, today: string): string {
  let out = text;
  const slug = product?.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  if (product && !new RegExp(`(^|\\s)#${slug}(\\s|$)`, "iu").test(out)) out += ` #${product}`;
  if (column === "next" && !hasMonthTag(out)) out += ` #${MONTH_TAGS[Number(today.slice(5, 7)) - 1]}`;
  return out;
}

/** A request from the table: write a task into this column. `seq` makes the same request twice count as two. */
export interface AddIntent { column: AddColumn; seq: number }

const KINDS: { id: Kind; label: string }[] = [
  { id: "task", label: "Task" },
  { id: "blocker", label: "Blocker" },
  { id: "idea", label: "Idea" },
  { id: "meeting", label: "Meeting" },
  { id: "habit", label: "Habit" },
];

interface Props {
  streams: StreamMeta[];
  /** The block the work list is narrowed to; new entries go there. Null = All, so the capture bar asks. */
  stream: string | null;
  busy: boolean;
  run: (action: () => Promise<unknown>) => Promise<boolean>;
  /** Called after a save, with the tab the new entry lives on, how many were added, the block and optional product slug. */
  onAdded: (tab: Tab, count: number, stream: string, product?: string | null) => void;
  /** Set by a "+" in the Plan table: switches to Task, picks the column and focuses the line. */
  intent?: AddIntent | null;
  /** Saves a habit; resolves true when it was saved. */
  onHabit: (habit: { name: string; block: string; anchor: string; minimum: string; per_week: number }) => Promise<boolean>;
  /** The products of a stream (the optional Product pick for a task). */
  productsOf?: (stream: string) => ProductData[];
  /** Today (YYYY-MM-DD): a task captured into Next gets this month unless a month is typed. */
  today?: string;
}

/**
 * One line to write something down: tasks by default (into Now this week, Next or Someday, and optionally a product), or an idea, a
 * meeting, a blocker (into the block's notebook) or a habit. Capture is never blocked: a busy stage queues the task in its Pipeline.
 */
export function CaptureBar({ streams, stream, busy, run, onAdded, onHabit, intent = null, productsOf = () => [], today = "" }: Props) {
  const dayBlocks = useBlocks().list.filter((b) => !b.archived);
  const [kind, setKind] = useState<Kind>("task");
  const [text, setText] = useState("");
  const [target, setTarget] = useState<string | null>(null);
  const [habitBlock, setHabitBlock] = useState<string | null>(null);
  const [column, setColumn] = useState<AddColumn>("now");
  const [productPick, setProductPick] = useState<Record<string, string>>({});
  const [seenIntent, setSeenIntent] = useState(0);
  // A new request from the table is applied once, while rendering (no effect needed); the line is focused after the paint.
  if (intent && intent.seq !== seenIntent) {
    setSeenIntent(intent.seq);
    setKind("task");
    setColumn(intent.column);
  }
  useEffect(() => {
    if (seenIntent) document.getElementById("plan-capture")?.focus();
  }, [seenIntent]);
  const habitTo = habitBlock ?? dayBlocks[0]?.key ?? "";
  const to = stream ?? target ?? streams[0]?.id ?? "";
  const products = ordered(productsOf(to));
  const product = products.some((p) => p.slug === productPick[to]) ? productPick[to] : null;
  const items = kind === "task" ? parseDraft(text) : [];
  const lines = text.split("\n").filter((l) => l.trim());
  const habit = kind === "habit" ? parseHabit(lines[0] ?? "") : null;
  const ready = kind === "habit" ? !!habit?.name && !!habitTo : kind === "task" ? items.length > 0 : lines.length > 0;

  async function add() {
    if (!ready || (!to && kind !== "habit")) return;
    if (habit) {
      if (await onHabit({ ...habit, block: habitTo })) setText("");
      return;
    }
    const ok = await run(async () => {
      if (kind === "task") {
        const day = today || new Date().toISOString().slice(0, 10);
        await vaultApi.addPipelineItems(to, items.map((i) => captureText(i.text, column, product, day)), LANE_FOR[column], items.map((i) => i.description));
      }
      else if (kind !== "habit") await vaultApi.addNotebookEntry(to, kind, lines[0].trim(), lines.slice(1).map((l) => l.trim()).join("\n"));
    });
    if (ok) {
      setText("");
      onAdded(kind === "task" ? column : "notes", kind === "task" ? items.length : 1, to, kind === "task" ? product : null);
    }
  }

  return (
    <div data-testid="capture-bar" className="mb-4 grid overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--surface)] focus-within:shadow-[inset_0_-2px_0_var(--accent)]">
      {/* Tier 1: uncluttered primary input row (~85-90% input width on desktop). */}
      <div className="flex min-w-0 items-stretch">
        <span className="mono grid w-10 shrink-0 place-items-center border-r border-[var(--border)] text-base text-[var(--accent)]" aria-hidden="true">+</span>
        <textarea id="plan-capture" value={text} rows={1} maxLength={8000} aria-label="Capture" disabled={!streams.length}
          placeholder={PLACEHOLDERS[kind]}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void add(); }
            if (e.key === "Escape") e.currentTarget.blur();
          }}
          style={{ height: `${Math.min(200, Math.max(44, 24 + 22 * Math.max(1, text.split("\n").length)))}px` }}
          className="min-w-0 flex-1 resize-none bg-transparent px-3.5 py-2.5 text-small leading-[1.4] outline-none placeholder:text-[var(--muted-foreground)]" />
        <button type="button" onClick={() => void add()} disabled={busy || !ready}
          className="mono flex min-h-11 shrink-0 items-center gap-2 bg-[var(--foreground)] px-5 text-[var(--background)] hover:opacity-90 disabled:opacity-40">
          {kind === "task" && items.length > 1 ? `Add ${items.length} items` : "Add"}
        </button>
      </div>

      {/* Tier 2: compact quiet utility strip — horizon pills, stream, product, and type select. */}
      <div className="flex flex-wrap items-center gap-2 border-t border-[var(--rule)] bg-[var(--background)] px-3 py-1.5">
        {kind === "task" && (
          <div role="group" aria-label="Horizon" className="inline-flex overflow-hidden rounded border border-[var(--rule)] bg-[var(--surface)]">
            {HORIZONS.map((h) => (
              <button key={h.value} type="button" aria-pressed={column === h.value} title={h.title} onClick={() => setColumn(h.value)}
                className="mono inline-flex h-7 items-center whitespace-nowrap border-r border-[var(--rule)] px-2.5 text-[11px] text-[var(--muted-foreground)] last:border-r-0 hover:bg-[var(--muted)] hover:text-[var(--foreground)] aria-pressed:bg-[var(--foreground)] aria-pressed:text-[var(--background)]">
                {h.label}
              </button>
            ))}
          </div>
        )}
        {kind === "habit" && dayBlocks.length > 0 && (
          <Pick compact value={habitTo} label="Day block" options={dayBlocks.map((b) => ({ value: b.key, label: b.label }))} onChange={setHabitBlock} />
        )}
        {kind !== "habit" && !stream && streams.length > 1 && (
          <Pick compact value={to} label="Add to block" options={streams.map((s) => ({ value: s.id, label: s.label }))} onChange={setTarget} />
        )}
        {kind === "task" && products.length > 0 && (
          <Pick compact value={product ?? ""} label="Product" options={[{ value: "", label: "No product" }, ...products.map((p) => ({ value: p.slug, label: p.name }))]}
            onChange={(v) => setProductPick({ ...productPick, [to]: v })} />
        )}
        <select aria-label="Kind" value={kind} onChange={(e) => setKind(e.target.value as Kind)}
          className="mono h-7 rounded border border-[var(--rule)] bg-[var(--surface)] px-2 text-[11px] text-[var(--foreground)] outline-none focus:border-[var(--accent)] sm:ml-auto">
          {KINDS.map((k) => <option key={k.id} value={k.id}>{k.label}</option>)}
        </select>
      </div>
    </div>
  );
}
