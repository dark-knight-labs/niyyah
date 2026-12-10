"use client";

import Link from "next/link";
import { useState } from "react";
import { Pencil } from "lucide-react";
import { goalProgress, smallDominoes } from "@/lib/onething";
import { quarterText, weekText } from "@/lib/plan-v2";
import { StreamMeta } from "@/lib/streams";
import { PipelinesData, QuarterData } from "@/lib/vault-types";

interface Props {
  quarter: QuarterData;
  pipelines: PipelinesData;
  streams: StreamMeta[];
  busy: boolean;
  onSaveObjective: (text: string) => Promise<boolean>;
  /** A small domino was clicked: open it in its stream. */
  onPick: (stream: string, line: number) => void;
}

const cellHead = "text-micro font-bold uppercase tracking-[0.09em] text-[var(--muted-foreground)]";

/**
 * The focusing cascade of The ONE Thing, top to bottom: the Super Objective (someday), this quarter (its goals across the streams),
 * and this week's small domino per stream (the one thing whose doing makes the rest easier or unnecessary).
 */
export function OneThingBanner({ quarter, pipelines, streams, busy, onSaveObjective, onPick }: Props) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const active = quarter.streams.filter((s) => s.status !== "archived");
  const goals = goalProgress(active.flatMap((s) => s.goal_checklist));
  const dominoes = smallDominoes(pipelines, streams.map((s) => s.id));
  const missing = streams.filter((s) => s.weekly && !dominoes.some((d) => d.stream === s.id));
  const meta = (id: string) => streams.find((s) => s.id === id);

  return (
    <section aria-label="The ONE Thing" data-testid="one-thing-banner"
      className="mb-5 grid overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)] lg:grid-cols-[minmax(0,1.35fr)_minmax(0,0.9fr)_minmax(0,1.15fr)]">
      <div className="min-w-0 p-5">
        <p className={cellHead}>Someday · Super Objective</p>
        {editing ? (
          <form className="mt-2 grid gap-2" onSubmit={(e) => { e.preventDefault(); if (draft.trim()) void onSaveObjective(draft.trim()).then((ok) => ok && setEditing(false)); }}>
            <input autoFocus value={draft} maxLength={300} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => e.key === "Escape" && setEditing(false)}
              aria-label="Super Objective" className="min-w-0 rounded-lg border border-[var(--accent)] bg-[var(--background)] px-3 py-2 font-serif text-lg" />
            <span className="flex gap-2">
              <button type="submit" disabled={busy || !draft.trim()} className="mono min-h-9 rounded-lg bg-[var(--foreground)] px-4 text-[var(--background)] disabled:opacity-50">Save</button>
              <button type="button" onClick={() => setEditing(false)} className="mono min-h-9 rounded-lg border border-[var(--rule)] px-3">Cancel</button>
            </span>
          </form>
        ) : (
          <h1 className="mt-1.5 font-serif text-[1.6rem] font-medium leading-[1.15] [text-wrap:balance]">
            <button type="button" onClick={() => { setDraft(quarter.objective); setEditing(true); }} className="group text-left hover:text-[var(--accent)]" title="Edit the Super Objective">
              {quarter.objective || "Set your Super Objective"}
              <Pencil size={14} aria-label="Edit the Super Objective" className="ml-2 inline align-middle text-[var(--muted-foreground)] opacity-60 group-hover:opacity-100" />
            </button>
          </h1>
        )}
        {quarter.objective_ar && <p dir="rtl" lang="ar" className="mt-1 text-base text-[var(--muted-foreground)]">{quarter.objective_ar}</p>}
      </div>

      <div className="min-w-0 border-[var(--border)] p-5 max-lg:border-t lg:border-l">
        <p className={cellHead}>Quarter · {quarterText(quarter.quarter)}</p>
        <p className="mt-1.5 font-serif text-[1.6rem] font-medium leading-none tabular-nums">
          {goals.done}<span className="text-[var(--muted-foreground)]">/{goals.total}</span>
          <span className="ml-2 font-sans text-sm font-normal text-[var(--muted-foreground)]">goals reached</span>
        </p>
        <span className="mt-2 block h-1.5 overflow-hidden rounded-full bg-[var(--muted)]" aria-hidden="true">
          <span className="block h-full rounded-full bg-[var(--accent)]" style={{ width: `${goals.pct}%` }} />
        </span>
        <div className="mt-3 flex h-[18px] items-end gap-[3px] text-[var(--accent)]" role="img" aria-label={`Week ${quarter.week_of_quarter} of ${quarter.weeks_in_quarter}`}>
          {Array.from({ length: quarter.weeks_in_quarter }, (_, i) => (
            <span key={i} className="flex-1 rounded-sm bg-current" style={{ height: i + 1 === quarter.week_of_quarter ? 18 : 7, opacity: i + 1 === quarter.week_of_quarter ? 1 : i + 1 < quarter.week_of_quarter ? 0.5 : 0.15 }} />
          ))}
        </div>
        <p className="mono mt-1.5 flex justify-between text-[var(--muted-foreground)]">
          <span>Week <b className="font-medium tabular-nums text-[var(--foreground)]">{quarter.week_of_quarter}</b> of {quarter.weeks_in_quarter}</span>
          <Link href="/map?board=life" className="text-[var(--accent)] hover:underline">Map</Link>
        </p>
      </div>

      <div className="min-w-0 border-[var(--border)] bg-[var(--accent-light)]/50 p-5 max-lg:border-t lg:border-l">
        <p className={cellHead}>This week · {weekText(pipelines.week)} · Small domino</p>
        {dominoes.length === 0 ? (
          <p className="mt-2 text-sm text-[var(--muted-foreground)]">No small domino yet. Pick the one Now task that makes the rest easier: select it and press S.</p>
        ) : (
          <ul className="mt-1.5 grid gap-1" aria-label="Small dominoes">
            {dominoes.slice(0, 4).map((d) => {
              const done = d.item.done || d.item.lane === "done";
              return (
                <li key={`${d.stream}:${d.item.line}`}>
                  <button type="button" onClick={() => onPick(d.stream, d.item.line)} data-domino-pick={d.item.line}
                    className="flex w-full min-w-0 items-baseline gap-2 rounded-md px-1 py-0.5 text-left hover:bg-[var(--surface)]">
                    <span className="text-[var(--accent)]" aria-hidden="true">★</span>
                    <span className={`min-w-0 flex-1 truncate text-[0.95rem] font-medium ${done ? "text-[var(--muted-foreground)] line-through" : ""}`}>{d.item.text}</span>
                    <span className="mono inline-flex shrink-0 items-center gap-1 text-[var(--muted-foreground)]">
                      <span className="h-2 w-2 rounded-full" style={{ background: meta(d.stream)?.color }} aria-hidden="true" />{meta(d.stream)?.label}
                    </span>
                  </button>
                </li>
              );
            })}
            {dominoes.length > 4 && <li className="mono px-1 text-[var(--muted-foreground)]">+{dominoes.length - 4} more</li>}
          </ul>
        )}
        {missing.length > 0 && dominoes.length > 0 && (
          <p className="mono mt-1.5 px-1 text-[var(--muted-foreground)]">{missing.length} weekly {missing.length === 1 ? "stream has" : "streams have"} no ★ yet</p>
        )}
      </div>
    </section>
  );
}
