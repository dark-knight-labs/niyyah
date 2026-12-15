"use client";

import { LensPicker, VisualStudio } from "@/components/visuals/visual-studio";
import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { usePlanner } from "@/hooks/use-planner";
import { useNow } from "@/hooks/use-now";
import { AddIntent, CaptureBar } from "@/components/planner/capture-bar";
import { Notice, Spinner } from "@/components/planner/page-title";
import { OneThingBanner } from "@/components/planner/one-thing-banner";
import { PlanBoard, Reveal } from "@/components/planner/plan-board";
import { StreamEditor } from "@/components/planner/stream-editor";
import { WeeklyLog } from "@/components/planner/weekly-log";
import { useAuth } from "@/hooks/use-auth";
import { CAPTURED_EVENT } from "@/hooks/use-desk-focus";
import { calendarPrefs } from "@/lib/calendar-prefs";
import { dateInTz } from "@/lib/routine";
import { colorVar } from "@/lib/streams";
import { vaultApi } from "@/lib/vault-api";
import { HabitsData, NotebookEntryData, PipelineItemData, QuarterStreamData, StreamChange } from "@/lib/vault-types";
import { quarterText } from "@/lib/plan-v2";

const VIEW_KEY = "niy-plan-view";
const LENSES = ["Matrix", "Cards", "Orbit", "Treemap"] as const;
type PlanLens = (typeof LENSES)[number];

/** A numbered mono strip that titles a section of the sheet. */
function Strip({ n, title, aside }: { n: string; title: string; aside?: string }) {
  return (
    <h2 className="mono flex h-11 items-center justify-between gap-4 border-b border-[var(--border)] px-4 text-[var(--muted-foreground)]">
      <span>{n} / {title}</span>
      {aside && <span className="hidden text-xs font-normal normal-case tracking-normal sm:inline">{aside}</span>}
    </h2>
  );
}

/** Archived streams, folded away: a quiet count that opens a list where each one is restored to active in one click. */
function ArchivedStreams({ streams, busy, onRestore }: { streams: QuarterStreamData[]; busy: boolean; onRestore: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  if (!streams.length) return null;
  return (
    <section aria-label="Archived streams" data-testid="archived-streams" className="mt-6">
      <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)}
        className="mono flex min-h-9 items-center gap-2 text-[var(--muted-foreground)] hover:text-[var(--foreground)]">
        <span aria-hidden="true">{open ? "−" : "+"}</span>Archived streams ({streams.length})
      </button>
      {open && (
        <ul className="mt-1 grid border-t border-[var(--border)]">
          {streams.map((s) => (
            <li key={s.stream} data-archived-stream={s.stream} className="flex items-center gap-3 border-b border-[var(--border)] px-1 py-2 text-small">
              <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: colorVar(s.color) }} aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate">{s.name}{s.goal.trim() ? <span className="text-[var(--muted-foreground)]"> · {s.goal}</span> : null}</span>
              <button type="button" disabled={busy} onClick={() => onRestore(s.stream)} aria-label={`Restore ${s.name}`}
                className="mono min-h-8 border border-[var(--control-border)] px-2.5 text-[var(--foreground)] hover:bg-[var(--muted)] disabled:opacity-40">Restore</button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Plan, after The ONE Thing: the Super Objective, the quarter and this week's small domino, then a section per stream with its
 * quarter goals by product and its Now · Next · Someday. */
export default function PlanPage() {
  return <Suspense fallback={<Spinner />}><PlanSheet /></Suspense>;
}

function PlanSheet() {
  const { user } = useAuth(false);
  const { loading, owner, quarter, quarterError, pipelines, notebooks, schedule, streams, error, reload } = usePlanner();
  const picked = useSearchParams().get("stream");
  // Matrix is the default lens; Matrix or Cards is remembered on this device (Orbit and Treemap are visits, not a home).
  const [lens, setLens] = useState<PlanLens>("Matrix");
  const [home, setHome] = useState<"Matrix" | "Cards">("Matrix");
  const [editing, setEditing] = useState<string | null>(null); // a stream id, "new", or null
  const [problem, setProblem] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [intent, setIntent] = useState<AddIntent | null>(null);
  const [reveal, setReveal] = useState<Reveal | null>(null);
  const [pickDomino, setPickDomino] = useState<{ stream: string; line: number; seq: number } | null>(null);
  const now = useNow(60_000);

  useEffect(() => {
    try {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- read once from storage after mount (no SSR mismatch)
      if (localStorage.getItem(VIEW_KEY) === "cards") { setLens("Cards"); setHome("Cards"); }
    } catch { /* default Matrix */ }
  }, []);
  function chooseLens(next: PlanLens) {
    setLens(next);
    if (next === "Matrix" || next === "Cards") {
      setHome(next);
      try { localStorage.setItem(VIEW_KEY, next.toLowerCase()); } catch { /* still applies for this visit */ }
    }
  }

  // A quick capture from anywhere (c / Cmd+K) lands on this page at once, not at the next poll.
  useEffect(() => {
    const onCaptured = () => void reload();
    window.addEventListener(CAPTURED_EVENT, onCaptured);
    return () => window.removeEventListener(CAPTURED_EVENT, onCaptured);
  }, [reload]);

  /** Habit writes (the capture line's Habit kind) answer with the whole habit list; habits live on /habits, not on Plan. */
  async function runHabits(action: () => Promise<HabitsData>): Promise<boolean> {
    setProblem(null);
    setMessage("");
    setBusy(true);
    try {
      await action();
      return true;
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "Could not save");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function run(action: () => Promise<unknown>): Promise<boolean> {
    setProblem(null);
    setMessage("");
    setBusy(true);
    try {
      await action();
      await reload();
      return true;
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "Could not save");
      return false;
    } finally {
      setBusy(false);
    }
  }

  /** Task -> habit: one request creates the habit and deletes the task; then the plan reloads and the habit card opens. */
  async function makeHabit(stream: string, item: PipelineItemData): Promise<number | null> {
    setProblem(null);
    setMessage("");
    setBusy(true);
    try {
      const made = await vaultApi.taskToHabit(stream, item);
      await reload();
      setMessage("Habit made · see Habits");
      return made.habit_id;
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "Could not save");
      return null;
    } finally {
      setBusy(false);
    }
  }

  /** Task -> blocker: one atomic request creates an open blocker and deletes the task. */
  async function makeBlocker(stream: string, item: PipelineItemData): Promise<string | null> {
    setProblem(null);
    setMessage("");
    setBusy(true);
    try {
      const made = await vaultApi.taskToBlocker(stream, item);
      await reload();
      setMessage("Converted to blocker");
      return made.blocker_id;
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "Could not save");
      return null;
    } finally {
      setBusy(false);
    }
  }

  /** Blocker -> task: one atomic request creates a pipeline task, cleans blocked_by refs, and removes the blocker. */
  async function blockerToTask(stream: string, entry: NotebookEntryData, lane: "now" | "next" | "backlog" = "next"): Promise<number | null> {
    setProblem(null);
    setMessage("");
    setBusy(true);
    try {
      const made = await vaultApi.blockerToTask(stream, entry, lane);
      await reload();
      setMessage("Converted blocker to task");
      return made.item_id;
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "Could not save");
      return null;
    } finally {
      setBusy(false);
    }
  }

  function pick(id: string | null) {
    setEditing(null);
    window.history.replaceState(null, "", id ? `?stream=${encodeURIComponent(id)}` : window.location.pathname);
  }

  if (loading) return <Spinner />;
  if (!owner) return <Notice>Sign in to view your plan.</Notice>;
  if (!quarter || !pipelines) return <Notice>{quarterError ?? error ?? "Loading the plan."}</Notice>;

  const today = dateInTz(now, calendarPrefs(schedule, user?.timezone).tz);
  const stream = streams.find((s) => s.id === picked) ? picked : null;
  const goal = stream ? quarter.streams.find((s) => s.stream === stream) : undefined;

  async function save(id: string, change: StreamChange & { name: string }, isNew: boolean) {
    const ok = await run(() => (isNew ? vaultApi.addStream(id, change) : vaultApi.updateStream(id, change)));
    if (ok) { setEditing(null); if (isNew) pick(id); }
  }

  // Edit opens for the stream whose Edit was pressed (the Matrix shows every stream at once, not only the picked one).
  const edited = editing && editing !== "new" ? quarter.streams.find((s) => s.stream === editing) ?? (editing === stream ? goal : undefined) : undefined;
  const editor = editing === "new"
    ? <StreamEditor quarter={quarter} busy={busy} onCancel={() => setEditing(null)} onSave={(c, id) => save(id, c, true)} />
    : edited
      ? <StreamEditor key={edited.stream} quarter={quarter} stream={edited} busy={busy} onCancel={() => setEditing(null)} onSave={(c, id) => save(id, c, false)} />
      : null;

  return (
    <div className="w-full">
      <OneThingBanner quarter={quarter} pipelines={pipelines} streams={streams} busy={busy}
        onSaveObjective={(text, ar) => run(() => vaultApi.setSuperObjective(text, ar))}
        onClearDomino={(streamId) => run(() => vaultApi.setObjective(streamId, { text: "", done: false }))}
        onPick={(s, line) => { setLens(home); setPickDomino({ stream: s, line, seq: (pickDomino?.seq ?? 0) + 1 }); }} />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <LensPicker choices={LENSES} value={lens} onChange={chooseLens} label="Plan lens"/>
      </div>
      {lens === "Orbit" || lens === "Treemap" ? <VisualStudio lens={lens} today={today} quarter={quarter} schedule={schedule} onFilter={id=>{pick(id);setLens(home);}}/> : <>
      {(problem || error) && <p role="alert" className="mb-4 border border-[var(--destructive)] px-4 py-2 text-xs text-[var(--destructive)]">{problem ?? error}</p>}

      <CaptureBar streams={streams} stream={stream} busy={busy} run={run} today={today}
        productsOf={(id) => pipelines.streams.find((p) => p.stream === id)?.products ?? []}
        onHabit={async (h) => {
          let added = 0;
          const ok = await runHabits(async () => { const d = await vaultApi.addHabit(h); added = d.habits.length; return d; });
          if (ok) setMessage("Habit added");
          return ok && added > 0;
        }}
        intent={intent}
        onAdded={(tab, count, to, prod) => {
          setMessage(count > 1 ? `${count} items added` : "Added");
          if (tab === "now" || tab === "next" || tab === "someday" || tab === "notes") {
            setReveal({ stream: to, column: tab === "notes" ? "someday" : tab, product: prod ?? null, seq: (reveal?.seq ?? 0) + 1 });
          }
        }} />

      {streams.length === 0 ? (
        <>
          <Notice>No blocks yet. Add one to start planning.</Notice>
          <div className="mt-4">
            <StreamEditor quarter={quarter} busy={busy} onCancel={() => undefined} onSave={(c, id) => save(id, c, true)} />
          </div>
        </>
      ) : (
        <>
          <section id="plan-work" aria-label="Plan" className="scroll-mt-14 rounded-2xl border border-[var(--border)] bg-[var(--surface)]">
            {lens !== "Matrix" && <Strip n="01" title="Streams" aside={`${quarterText(quarter.quarter)} goals per stream and product · Now, Next, Someday`} />}
            <PlanBoard streams={streams} quarter={quarter} pipelines={pipelines} notebooks={notebooks} today={today} tz={calendarPrefs(schedule, user?.timezone).tz}
              block={stream} onBlock={pick} editor={editor} onEdit={setEditing} onAddBlock={() => setEditing("new")}
              busy={busy} run={run} message={message} makeHabit={makeHabit} makeBlocker={makeBlocker} blockerToTask={blockerToTask} reveal={reveal} pick={pickDomino} mode={lens === "Cards" ? "cards" : "matrix"}
              onAdd={(column) => setIntent({ column, seq: (intent?.seq ?? 0) + 1 })} />
          </section>
          <section id="plan-weekly-log" aria-label="Weekly log" className="mt-6 rounded-2xl border border-[var(--border)] bg-[var(--surface)]">
            <Strip n="02" title="Weekly log" aside="finished per stream, and each day's tasks under their stream" />
            <WeeklyLog reloadKey={pipelines} streams={streams} today={today} />
          </section>
        </>
      )}
      <ArchivedStreams streams={quarter.streams.filter((s) => s.status === "archived")} busy={busy}
        onRestore={(id) => void run(() => vaultApi.updateStream(id, { status: "active" })).then((ok) => { if (ok) setMessage("Stream restored"); })} />
      </>}
    </div>
  );
}
