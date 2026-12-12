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

/** B-178: the three horizons a task lands in, always one click away. */
const HORIZONS: { value: AddColumn; label: string }[] = [
  { value: "now", label: "Now (this week)" },
  { value: "next", label: "Next" },
  { value: "someday", label: "Someday" },
];
const MONTH_TAGS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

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
  { id: "idea", label: "Idea" },
  { id: "meeting", label: "Meeting" },
  { id: "blocker", label: "Blocker" },
  { id: "habit", label: "Habit" },
];

interface Props {
  streams: StreamMeta[];
  /** The block the work list is narrowed to; new entries go there. Null = All, so the capture bar asks. */
  stream: string | null;
  busy: boolean;
  run: (action: () => Promise<unknown>) => Promise<boolean>;
  /** Called after a save, with the tab the new entry lives on, how many were added and the block they went to. */
  onAdded: (tab: Tab, count: number, stream: string) => void;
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
      onAdded(kind === "task" ? column : "notes", kind === "task" ? items.length : 1, to);
    }
  }

  return (
    <div className="mb-4 flex flex-wrap items-stretch border border-[var(--border)] bg-[var(--surface)] focus-within:shadow-[inset_0_-2px_0_var(--accent)]">
      <span className="mono grid w-11 place-items-center border-r border-[var(--border)] text-base text-[var(--accent)]" aria-hidden="true">+</span>
      <textarea id="plan-capture" value={text} rows={1} maxLength={8000} aria-label="Capture" disabled={!streams.length}
        placeholder={kind === "habit" ? "A habit. Walk 20 min @after Asr, min: 5 min, 5/wk. Enter saves." : "Write it down. Idea, link, recap, blocker, or a list of tasks. #tag and #oct #nov #dec work per line. Enter saves."}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void add(); }
          if (e.key === "Escape") e.currentTarget.blur();
        }}
        style={{ height: `${Math.min(200, Math.max(52, 28 + 22 * Math.max(1, text.split("\n").length)))}px` }}
        className="min-w-0 flex-[1_1_18rem] resize-none bg-transparent px-4 py-3.5 text-small leading-[1.4] outline-none placeholder:text-[var(--muted-foreground)]" />
      <div role="group" aria-label="Kind" className="flex border-l border-[var(--border)] max-md:basis-full max-md:border-l-0 max-md:border-t">
        {KINDS.map((k) => (
          <button key={k.id} type="button" aria-pressed={kind === k.id} onClick={() => setKind(k.id)}
            className="mono flex min-h-9 flex-1 items-center justify-center border-r border-[var(--border)] px-3.5 text-[var(--muted-foreground)] last:border-r-0 hover:bg-[var(--muted)] aria-pressed:bg-[var(--muted)] aria-pressed:text-[var(--foreground)] aria-pressed:shadow-[inset_0_-2px_0_var(--accent)]">
            {k.label}
          </button>
        ))}
      </div>
      {kind === "habit" && dayBlocks.length > 0 && (
        <div className="flex items-center border-l border-[var(--border)] px-2 max-md:border-l-0 max-md:border-t">
          <Pick value={habitTo} label="Day block" options={dayBlocks.map((b) => ({ value: b.key, label: b.label }))} onChange={setHabitBlock} />
        </div>
      )}
      {kind === "task" && (
        <div role="group" aria-label="Horizon" className="flex border-l border-[var(--border)] max-md:basis-full max-md:border-l-0 max-md:border-t">
          {HORIZONS.map((h) => (
            <button key={h.value} type="button" aria-pressed={column === h.value} onClick={() => setColumn(h.value)}
              className="mono flex min-h-9 flex-1 items-center justify-center whitespace-nowrap border-r border-[var(--border)] px-3 text-[var(--muted-foreground)] last:border-r-0 hover:bg-[var(--muted)] aria-pressed:bg-[var(--foreground)] aria-pressed:text-[var(--background)]">
              {h.label}
            </button>
          ))}
        </div>
      )}
      {kind === "task" && products.length > 0 && (
        <div className="flex items-center border-l border-[var(--border)] px-2 max-md:border-l-0 max-md:border-t">
          <Pick value={product ?? ""} label="Product" options={[{ value: "", label: "No product" }, ...products.map((p) => ({ value: p.slug, label: p.name }))]}
            onChange={(v) => setProductPick({ ...productPick, [to]: v })} />
        </div>
      )}
      {kind !== "habit" && !stream && streams.length > 1 && (
        <div className="flex items-center border-l border-[var(--border)] px-2 max-md:border-l-0 max-md:border-t">
          <Pick value={to} label="Add to block" options={streams.map((s) => ({ value: s.id, label: s.label }))} onChange={setTarget} />
        </div>
      )}
      <button type="button" onClick={() => void add()} disabled={busy || !ready}
        className="mono flex min-h-11 items-center gap-2 bg-[var(--foreground)] px-5 text-[var(--background)] hover:opacity-90 disabled:opacity-40 max-md:flex-1">
        {kind === "task" && items.length > 1 ? `Add ${items.length} items` : "Add"}
      </button>
    </div>
  );
}
