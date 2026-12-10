"use client";

import { useEffect, useState } from "react";
import { calendarPrefs } from "@/lib/calendar-prefs";
import { buildMatrix, cellCapture, GENERAL, type MatrixRow, type MatrixStream } from "@/lib/domino-matrix";
import type { VaultScheduleData } from "@/lib/routine";
import { colorVar } from "@/lib/streams";
import { CAPTURED_EVENT } from "@/hooks/use-desk-focus";
import { vaultApi } from "@/lib/vault-api";
import type { ItemData, QuarterData, VaultObjectivesData } from "@/lib/vault-types";
import { fmtDay } from "@/lib/week";
import { weekDates, weekLabel } from "@/lib/weekly";

const MAX_GLYPHS = 3;

/** Streams as the matrix rows: the quarter's live streams with this week's small domino. */
export function matrixStreams(quarter: QuarterData | null, objectives: VaultObjectivesData | null): MatrixStream[] {
  const weekly = new Map((objectives?.items ?? []).map((o) => [o.stream, o]));
  return (quarter?.streams ?? []).filter((s) => s.status !== "archived").map((s) => {
    const o = weekly.get(s.stream);
    return { id: s.stream, label: s.name, color: s.color, domino: o?.text ? { text: o.text, done: o.done } : null };
  });
}

/** ■ done, □ open, · routine. On today's tinted column the hollow square takes the stronger muted ink (--control-border is under 3:1 there). */
function Glyphs({ done, open, routine, today }: { done: number; open: number; routine: boolean; today: boolean }) {
  const shownDone = Math.min(done, MAX_GLYPHS);
  const shownOpen = Math.min(open, MAX_GLYPHS - shownDone);
  const more = done + open - shownDone - shownOpen;
  if (!done && !open) return routine ? <span className="block h-[3px] w-[3px] rounded-full bg-[var(--muted-foreground)]" aria-hidden="true" /> : null;
  return (
    <span className="flex items-center gap-[2px]" aria-hidden="true">
      {Array.from({ length: shownDone }, (_, i) => <i key={`d${i}`} className="block h-[7px] w-[7px] bg-[var(--accent)]" />)}
      {Array.from({ length: shownOpen }, (_, i) => <i key={`o${i}`} className={`block h-[7px] w-[7px] border ${today ? "border-[var(--muted-foreground)]" : "border-[var(--control-border)]"}`} />)}
      {more > 0 && <span className="font-mono text-[0.625rem] leading-none text-[var(--muted-foreground)]">+{more}</span>}
    </span>
  );
}

/**
 * The 7-Day Weekly Domino & Bridge Matrix: Streams × the week's days. ■ finished, □ open and scheduled, · the stream owns a routine
 * block that day. Today's column is tinted. Clicking a cell opens a one-line input that schedules a task for that stream on that day.
 */
export function DominoMatrix({ rows, dates, today, onSchedule }: {
  rows: MatrixRow[]; dates: string[]; today: string; onSchedule: (row: MatrixRow, day: string, text: string) => Promise<void>;
}) {
  const [cell, setCell] = useState<{ row: MatrixRow; day: string } | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    if (!cell || !text.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onSchedule(cell.row, cell.day, text.trim());
      setText("");
      setCell(null);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : "Could not add it");
    } finally {
      setBusy(false);
    }
  }

  if (!rows.length) return <p className="text-small text-[var(--muted-foreground)]">No streams yet. Add one on Plan to see the week by stream.</p>;
  return (
    <div data-testid="domino-matrix">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[19rem] border-collapse text-small" aria-label="This week by stream">
          <thead>
            <tr>
              <th scope="col" className="w-[38%] py-1 pr-2 text-left font-normal"><span className="sr-only">Stream</span></th>
              {dates.map((d) => (
                <th key={d} scope="col" className={`px-0.5 py-1 text-center font-mono text-micro font-normal ${d === today ? "bg-[var(--accent-light)] text-[var(--foreground)]" : "text-[var(--muted-foreground)]"}`}>
                  {fmtDay(d, { weekday: "narrow" })}<span className="sr-only">{fmtDay(d, { weekday: "long", day: "numeric", month: "short" })}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-t border-[var(--border)]" data-matrix-row={r.id}>
                <th scope="row" className="py-1.5 pr-2 text-left font-normal">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: r.color ? colorVar(r.color) : "var(--control-border)" }} aria-hidden="true" />
                    <span className="truncate">{r.label}</span>
                    {r.bucket > 0 && <span className="font-mono text-micro text-[var(--muted-foreground)]" title="In this week's bucket, no day yet">+{r.bucket}</span>}
                  </span>
                  {r.domino && <span className={`block truncate pl-3.5 text-micro text-[var(--muted-foreground)] ${r.domino.done ? "line-through" : ""}`} title={r.domino.text}>{r.domino.text}</span>}
                </th>
                {r.cells.map((c) => {
                  const what = [c.done && `${c.done} done`, c.open && `${c.open} open`, c.routine && "routine block"].filter(Boolean).join(", ") || "nothing yet";
                  const active = cell?.row.id === r.id && cell.day === c.day;
                  return (
                    <td key={c.day} className={`p-0 text-center ${c.today ? "bg-[var(--accent-light)]" : ""}`}>
                      <button type="button" data-matrix-cell={`${r.id}|${c.day}`} aria-pressed={active}
                        aria-label={`${r.id === GENERAL ? "General" : r.label}, ${fmtDay(c.day, { weekday: "long", day: "numeric", month: "short" })}: ${what}. Add a task`}
                        title={c.titles.length ? c.titles.join("\n") : `Add for ${r.label} on ${fmtDay(c.day, { weekday: "short" })}`}
                        onClick={() => { setCell(active ? null : { row: r, day: c.day }); setText(""); setError(null); }}
                        className="grid h-8 w-full place-items-center hover:bg-[var(--muted)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--focus,var(--accent))] aria-pressed:outline aria-pressed:outline-1 aria-pressed:outline-[var(--accent)]">
                        <Glyphs done={c.done} open={c.open} routine={c.routine} today={c.today} />
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="mt-1 flex flex-wrap gap-x-3 font-mono text-micro text-[var(--muted-foreground)]" aria-hidden="true">
        <span><i className="mr-1 inline-block h-[7px] w-[7px] bg-[var(--accent)]" />done</span>
        <span><i className="mr-1 inline-block h-[7px] w-[7px] border border-[var(--control-border)]" />open</span>
        <span><i className="mr-1 inline-block h-[3px] w-[3px] rounded-full bg-[var(--muted-foreground)] align-middle" />routine block</span>
      </p>
      {cell && (
        <div className="mt-2 flex items-center gap-2 border-b border-[var(--control-border)]" data-testid="matrix-capture">
          <span className="mono shrink-0 text-[var(--muted-foreground)]">{cellCapture(cell.row, cell.day, today)}</span>
          <input autoFocus value={text} maxLength={300} aria-label={`Add a task for ${cell.row.label} on ${fmtDay(cell.day, { weekday: "long" })}`}
            placeholder="What to do…" onChange={(e) => setText(e.target.value)} readOnly={busy}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Enter") { e.preventDefault(); void save(); }
              if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setCell(null); }
            }}
            className="min-w-0 flex-1 border-0 bg-transparent py-1.5 text-small outline-none" />
        </div>
      )}
      {error && <p role="alert" className="mt-1 text-small text-[var(--destructive)]">{error}</p>}
    </div>
  );
}

/** POST body for a matrix cell: that day, that stream (none for General). */
export function cellItem(row: MatrixRow, day: string, text: string) {
  return { text, day, ...(row.id !== GENERAL ? { stream: row.id } : {}) };
}

/**
 * The matrix with its own reads, for the Plan page: this week's items, the streams and their small dominoes, the schedule's routine
 * dots. It reads again when Plan's data changes (`version`: any edit on the page) and on a quick capture from anywhere.
 */
export function WeekMatrixPanel({ quarter, objectives, schedule, today, version }: {
  quarter: QuarterData | null; objectives: VaultObjectivesData | null; schedule: VaultScheduleData | null; today: string; version?: unknown;
}) {
  const weekStart = calendarPrefs(schedule).weekStart;
  const week = weekLabel(today, weekStart);
  const [items, setItems] = useState<ItemData[]>([]);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    vaultApi.items(today, today, undefined, week).then((d) => { if (live) setItems(d.week_items ?? []); }).catch(() => { if (live) setItems([]); });
    return () => { live = false; };
  }, [today, week, tick, version]);
  useEffect(() => {
    const again = () => setTick((n) => n + 1);
    window.addEventListener(CAPTURED_EVENT, again);
    return () => window.removeEventListener(CAPTURED_EVENT, again);
  }, []);
  const dates = weekDates(today, weekStart);
  const rows = buildMatrix(dates, items, matrixStreams(quarter, objectives), schedule, today);
  return (
    <section aria-label="This week by stream" className="mb-6 border border-[var(--border)] bg-[var(--surface)] px-4 py-3" data-testid="plan-week-matrix">
      <p className="eyebrow mb-2 flex justify-between"><span>This week · {week}</span><span className="text-[var(--muted-foreground)]">click a day to schedule</span></p>
      <DominoMatrix rows={rows} dates={dates} today={today} onSchedule={async (row, day, text) => { await vaultApi.addItem(cellItem(row, day, text)); setTick((n) => n + 1); }} />
    </section>
  );
}
