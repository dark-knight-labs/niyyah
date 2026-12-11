"use client";

import Link from "next/link";
import { Plus, Sun } from "lucide-react";
import { useState } from "react";
import { goalNumber } from "@/lib/desk";
import { formatEstimate } from "@/lib/quick-capture";
import { vaultApi } from "@/lib/vault-api";
import { colorVar } from "@/lib/streams";
import { openNowItems, overviewStreams, tickOutcome } from "@/lib/this-week";
import type { ItemData, PipelineItemData, PipelinesData, QuarterData, VaultGoal, VaultObjectivesData } from "@/lib/vault-types";
import { Checklist } from "@/components/planner/checklist";
import { EditableRow } from "@/components/routine/editable-row";

const MICRO = "text-micro font-medium text-[var(--muted-foreground)]";
const PULL_BTN = "mono inline-flex min-h-6 shrink-0 items-center gap-0.5 border border-[var(--control-border)] px-1.5 text-[10px] text-[var(--foreground)] hover:bg-[var(--muted)]";

/**
 * Compact weekly commitment panel on the Focus tab's left rail:
 * 1. This week's weekly bucket (`target_week`) with 1-line inline "+" add & 1-click "→ Today" pull.
 * 2. Active streams with this week's Small Domino (editable in place) & open Now items (tick done or pull to Today).
 * 3. Goals checklists configured in Settings (planner_goals).
 */
export function ThisWeek({
  quarter,
  objectives,
  pipelines,
  goals,
  weekLabel,
  weekItems = [],
  todayIds,
  onAddWeekly,
  onPullWeekly,
  onPullNow,
  onChanged,
  onTick,
}: {
  quarter: QuarterData | null;
  objectives: VaultObjectivesData | null;
  pipelines: PipelinesData | null;
  goals: VaultGoal[] | null;
  weekLabel: string;
  weekItems?: ItemData[];
  todayIds?: ReadonlySet<number>;
  onAddWeekly?: (text: string) => Promise<void>;
  onPullWeekly?: (item: ItemData) => void;
  onPullNow?: (task: PipelineItemData) => void;
  onChanged: () => void;
  onTick: (id: string, done: boolean) => Promise<unknown>;
}) {
  const [openGoal, setOpenGoal] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [busyAdd, setBusyAdd] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const weekly = new Map((objectives?.items ?? []).map((o) => [o.stream, o]));
  const streams = overviewStreams(quarter?.streams ?? [], new Set(weekly.keys()), pipelines);
  const streamById = new Map((quarter?.streams ?? []).map((s) => [s.stream, s]));
  const nowLimit = pipelines?.now_limit ?? Infinity;
  const opened = goals?.find((g) => g.title === openGoal) ?? null;

  const bucket = weekItems.filter(
    (i) => i.target_week === weekLabel && !i.scheduled_on && i.status === "open" && !i.archived_at,
  );

  async function addWeekly() {
    const clean = draft.trim();
    if (!clean || !onAddWeekly || busyAdd) return;
    setBusyAdd(true);
    setError(null);
    try {
      await onAddWeekly(clean);
      setDraft("");
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : "Could not add it");
    } finally {
      setBusyAdd(false);
    }
  }

  const dot = (color: string) => <span className="mt-1.5 h-2 w-2 shrink-0" style={{ background: colorVar(color) }} aria-hidden="true" />;

  return (
    <section aria-label="This week" data-testid="focus-this-week" className="border border-[var(--border)] bg-[var(--surface)]">
      <h2 className="mono flex h-8 items-center justify-between border-b border-[var(--border)] px-3 text-[var(--foreground)]">
        <span>This week</span>
        <span className="font-normal text-[var(--muted-foreground)]">
          {quarter ? `Wk ${quarter.week_of_quarter}/${quarter.weeks_in_quarter}` : weekLabel}
        </span>
      </h2>

      {error && <p role="alert" className="border-b border-[var(--border)] px-3 py-1.5 text-xs text-[var(--destructive)]">{error}</p>}

      {/* Weekly bucket: streamless or streamed items targeting this week (no day yet) */}
      <div className="border-b border-[var(--border)] px-3 py-2" data-testid="week-bucket">
        {onAddWeekly && (
          <div className="flex items-center gap-1.5 border-b border-[var(--control-border)] pb-1">
            <Plus size={12} aria-hidden="true" className="shrink-0 text-[var(--muted-foreground)]" />
            <input
              value={draft}
              maxLength={300}
              disabled={busyAdd}
              onChange={(e) => setDraft(e.target.value)}
              aria-label="Add to this week"
              placeholder="Add to this week…"
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === "Enter") { e.preventDefault(); void addWeekly(); }
                if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setDraft(""); (e.target as HTMLInputElement).blur(); }
              }}
              className="min-w-0 flex-1 border-0 bg-transparent py-0.5 text-xs text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] outline-none"
            />
          </div>
        )}
        {bucket.length > 0 ? (
          <ul className="mt-1.5 grid gap-1">
            {bucket.map((item) => {
              const s = item.stream ? streamById.get(item.stream) : undefined;
              return (
                <li
                  key={item.id}
                  data-week-bucket={item.id}
                  className="flex items-start gap-1.5 border-b border-[var(--border)] py-1 text-xs last:border-b-0"
                >
                  {s && <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: colorVar(s.color) }} aria-hidden="true" />}
                  <span className="min-w-0 flex-1 break-words text-[var(--foreground)]">
                    {item.title}
                    {item.est_minutes ? <span className="ml-1 font-mono text-micro text-[var(--muted-foreground)]">~{formatEstimate(item.est_minutes)}</span> : null}
                  </span>
                  {onPullWeekly && (
                    <button
                      type="button"
                      className={PULL_BTN}
                      aria-label={`Today: ${item.title}`}
                      title="Pull onto Today"
                      onClick={() => onPullWeekly(item)}
                    >
                      <Sun size={10} aria-hidden="true" />Today
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="mt-1.5 text-micro text-[var(--muted-foreground)]">No loose weekly tasks yet. Press <kbd className="mono">w</kbd> on a row to park one here.</p>
        )}
      </div>

      {/* Streams: Weekly Small Dominos + open Now items */}
      <ul className="grid gap-2.5 px-3 py-2.5 text-small">
        {streams.length === 0 && <li className="text-xs text-[var(--muted-foreground)]">No streams set for this quarter.</li>}
        {streams.map((s) => {
          const o = weekly.get(s.stream);
          const lines = s.goal_checklist;
          const done = lines.filter((line) => line.done).length;
          const pct = lines.length ? Math.round((100 * done) / lines.length) : null;
          const tasks = openNowItems(pipelines, s.stream);
          return (
            <li key={s.stream}>
              <div className="flex items-start gap-2">
                {dot(s.color)}
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline gap-2">
                    <Link href={`/plan?stream=${s.stream}`} className="text-micro font-bold uppercase tracking-[0.07em] hover:underline">
                      {s.name}
                    </Link>
                    {tasks.length > nowLimit && <span className="mono text-[var(--warn)]">Now {tasks.length}/{nowLimit}</span>}
                    {pct !== null && (
                      <span className="ml-auto font-mono text-xs tabular-nums text-[var(--muted-foreground)]" title={`${done} of ${lines.length} done`}>
                        {pct}%
                      </span>
                    )}
                  </div>
                  {s.goal.trim() && (
                    <p className="line-clamp-2 break-words text-xs text-[var(--muted-foreground)]" title={s.goal}>
                      <span className={MICRO}>Q </span>{s.goal}
                    </p>
                  )}
                  {o && (
                    <div className="mt-0.5 pl-2">
                      <EditableRow
                        compact
                        text={o.text}
                        struck={o.done}
                        maxLength={300}
                        placeholder="Set this week's domino"
                        lead={<span className={`${MICRO} self-center`}>W</span>}
                        onSave={async (text) => { await vaultApi.setObjective(o.stream, { text }); onChanged(); }}
                      />
                    </div>
                  )}
                  {tasks.length > 0 && (
                    <ul className="mt-1 grid gap-1 pl-2">
                      {tasks.map((task) => {
                        const onToday = !!todayIds?.has(task.line);
                        return (
                          <li key={task.line} data-week-item={task.line} className="flex items-start gap-1.5 text-xs">
                            <button
                              type="button"
                              aria-pressed={false}
                              aria-label={`Done: ${task.text}`}
                              onClick={() => void tickOutcome(() => vaultApi.movePipelineItem(s.stream, task, "done"), onChanged).then(setError)}
                              className="mt-0.5 grid h-4 w-4 shrink-0 place-items-center"
                            >
                              <span className="h-2.5 w-2.5 border border-[var(--control-border)]" />
                            </button>
                            <Link href={`/plan?stream=${s.stream}`} title="Open on Plan" className="min-w-0 flex-1 break-words hover:underline">
                              {task.text}
                            </Link>
                            {onToday ? (
                              <span className="mono shrink-0 text-[10px] text-[var(--muted-foreground)]">Today</span>
                            ) : onPullNow ? (
                              <button
                                type="button"
                                className={PULL_BTN}
                                aria-label={`Today: ${task.text}`}
                                title="Pull onto Today"
                                onClick={() => onPullNow(task)}
                              >
                                → Today
                              </button>
                            ) : null}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              </div>
            </li>
          );
        })}
      </ul>

      {/* Settings Goals (planner_goals) */}
      {goals && goals.length > 0 && (
        <div className="border-t border-[var(--border)] px-3 py-2.5 text-small">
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
    </section>
  );
}
