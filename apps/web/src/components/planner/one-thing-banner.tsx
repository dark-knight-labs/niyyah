"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Pencil } from "lucide-react";
import { CompassChange, CompassData, RoleChange, RoleData, compassApi } from "@/lib/compass-api";
import { goalProgress, smallDominoes } from "@/lib/onething";
import { firstSentence } from "@/lib/plan-v3";
import { quarterText, weekText } from "@/lib/plan-v2";
import { StreamMeta } from "@/lib/streams";
import { PipelinesData, QuarterData } from "@/lib/vault-types";

interface Props {
  quarter: QuarterData;
  pipelines: PipelinesData;
  streams: StreamMeta[];
  busy: boolean;
  onSaveObjective: (text: string, arabic: string) => Promise<boolean>;
  /** A small domino was clicked: open it in its stream. */
  onPick: (stream: string, line: number) => void;
}

const cellHead = "text-micro font-bold uppercase tracking-[0.09em] text-[var(--muted-foreground)]";
const field = "w-full min-w-0 rounded-md border border-[var(--rule)] bg-[var(--background)] px-2.5 py-1.5 text-small outline-none focus:border-[var(--accent)]";
const save = "mono min-h-8 rounded-md bg-[var(--foreground)] px-3 text-[var(--background)] disabled:opacity-50";
const quiet = "mono min-h-8 rounded-md border border-[var(--rule)] px-3 hover:bg-[var(--muted)]";
const link = "mono text-[var(--accent)] hover:underline disabled:opacity-40";
const OPEN_KEY = "niyyah.compass.open";

/** Mission and vision, folded to the mission's first sentence; opens both side by side (remembered) or edits all three fields. */
function MissionVision({ compass, onSaved }: { compass: CompassData; onSaved: (c: CompassData) => void }) {
  const [open, setOpen] = useState(() => (typeof window === "undefined" ? false : window.localStorage.getItem(OPEN_KEY) === "1"));
  const [draft, setDraft] = useState<{ mission: string; vision: string; vision_horizon: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const empty = !compass.mission && !compass.vision;
  const toggle = () => setOpen((v) => { try { window.localStorage.setItem(OPEN_KEY, v ? "0" : "1"); } catch { /* this visit only */ } return !v; });

  async function submit() {
    if (!draft) return;
    const change: CompassChange = {};
    for (const key of ["mission", "vision", "vision_horizon"] as const) if (draft[key].trim() !== compass[key]) change[key] = draft[key].trim();
    setSaving(true);
    setError(null);
    try {
      onSaved(Object.keys(change).length ? await compassApi.put(change) : compass);
      setDraft(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div role="group" aria-label="Mission & vision" className="mt-3 border-t border-[var(--border)] pt-2.5">
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className={cellHead}>Mission</span>
        <span className="min-w-0 flex-1 truncate text-small" title={compass.mission}>{empty ? "Write why this plan exists." : firstSentence(compass.mission)}</span>
        {!draft && (
          <>
            {!empty && <button type="button" aria-expanded={open} onClick={toggle} className={link}>{open ? "Hide" : "Mission & vision"}</button>}
            <button type="button" onClick={() => { setDraft({ mission: compass.mission, vision: compass.vision, vision_horizon: compass.vision_horizon }); setError(null); }}
              className={link} aria-label="Edit mission & vision">Edit</button>
          </>
        )}
      </div>
      {error && <p role="alert" className="mt-2 border border-[var(--destructive)] px-3 py-1.5 text-xs text-[var(--destructive)]">{error}</p>}
      {draft ? (
        <form className="mt-2 grid gap-2" onSubmit={(e) => { e.preventDefault(); void submit(); }} onKeyDown={(e) => e.key === "Escape" && setDraft(null)}>
          <label className="grid gap-1"><span className="mono text-[var(--muted-foreground)]">Mission</span>
            <textarea autoFocus rows={2} maxLength={1000} value={draft.mission} onChange={(e) => setDraft({ ...draft, mission: e.target.value })} className={field} /></label>
          <label className="grid gap-1"><span className="mono text-[var(--muted-foreground)]">Vision</span>
            <textarea rows={2} maxLength={1000} value={draft.vision} onChange={(e) => setDraft({ ...draft, vision: e.target.value })} className={field} /></label>
          <label className="grid gap-1 sm:w-32"><span className="mono text-[var(--muted-foreground)]">Horizon</span>
            <input maxLength={10} value={draft.vision_horizon} placeholder="2046" onChange={(e) => setDraft({ ...draft, vision_horizon: e.target.value })} className={field} /></label>
          <span className="flex gap-2">
            <button type="submit" disabled={saving} className={save}>Save</button>
            <button type="button" onClick={() => setDraft(null)} className={quiet}>Cancel</button>
          </span>
        </form>
      ) : open && !empty ? (
        <div className="mt-2 grid gap-x-6 gap-y-2 sm:grid-cols-2" data-testid="compass-texts">
          <div><span className="mono text-[var(--muted-foreground)]">Mission</span><p className="mt-0.5 max-w-[62ch] text-xs leading-relaxed">{compass.mission}</p></div>
          <div><span className="mono text-[var(--muted-foreground)]">Vision{compass.vision_horizon ? ` · by ${compass.vision_horizon}` : ""}</span><p className="mt-0.5 max-w-[62ch] text-xs leading-relaxed">{compass.vision}</p></div>
        </div>
      ) : null}
    </div>
  );
}

/** One identity: dot, name, linked block, and its Super Objective (one_thing) with where it goes eventually; click to edit in place. */
function IdentityRow({ role, streams, onSave }: { role: RoleData; streams: StreamMeta[]; onSave: (patch: RoleChange) => Promise<boolean> }) {
  const [draft, setDraft] = useState<{ one_thing: string; eventually: string; stream: string } | null>(null);
  const linked = streams.find((s) => s.id === role.stream);
  const objective = role.one_thing?.trim() || "";
  return (
    <li data-identity={role.id} className="min-w-0 border-[var(--border)] px-4 py-2.5 max-sm:border-t sm:border-l sm:first:border-l-0">
      <p className="flex min-w-0 items-center gap-1.5">
        <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: linked ? linked.color : "var(--muted-foreground)" }} aria-hidden="true" />
        <b className="min-w-0 truncate text-small font-semibold">{role.name}</b>
        {linked && <span className="mono shrink-0 rounded-full border border-[var(--rule)] px-1.5 text-[10px] text-[var(--muted-foreground)]">{linked.label}</span>}
      </p>
      {draft ? (
        <form className="mt-1.5 grid gap-1.5" onSubmit={(e) => {
          e.preventDefault();
          void onSave({ one_thing: draft.one_thing.trim() || null, eventually: draft.eventually.trim(), stream: draft.stream || null }).then((ok) => ok && setDraft(null));
        }} onKeyDown={(e) => e.key === "Escape" && setDraft(null)}>
          <input autoFocus maxLength={300} value={draft.one_thing} aria-label={`Super Objective for ${role.name}`} placeholder="Super Objective…"
            onChange={(e) => setDraft({ ...draft, one_thing: e.target.value })} className={field} />
          <input maxLength={300} value={draft.eventually} aria-label={`Eventually for ${role.name}`} placeholder="Eventually…"
            onChange={(e) => setDraft({ ...draft, eventually: e.target.value })} className={field} />
          <select value={draft.stream} aria-label={`Block for ${role.name}`} onChange={(e) => setDraft({ ...draft, stream: e.target.value })} className={field}>
            <option value="">No block</option>
            {streams.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
          </select>
          <span className="flex gap-2">
            <button type="submit" className={save}>Save</button>
            <button type="button" onClick={() => setDraft(null)} className={quiet}>Cancel</button>
          </span>
        </form>
      ) : (
        <button type="button" title={`Edit ${role.name}`} aria-label={`Edit Super Objective of ${role.name}`}
          onClick={() => setDraft({ one_thing: role.one_thing ?? "", eventually: role.eventually ?? "", stream: role.stream ?? "" })}
          className="group mt-0.5 block w-full min-w-0 text-left">
          <span className={`block truncate font-serif text-[1.02rem] leading-snug group-hover:text-[var(--accent)] ${objective ? "" : "italic text-[var(--muted-foreground)]"}`} data-identity-objective>
            {objective || "Set a Super Objective"}
          </span>
          {role.eventually?.trim() && <span className="block truncate text-xs text-[var(--muted-foreground)]">Eventually · {role.eventually}</span>}
        </button>
      )}
    </li>
  );
}

/** "+ Identity": a name and its Super Objective in one line. */
function NewIdentity({ onCreate }: { onCreate: (name: string, objective: string) => Promise<boolean> }) {
  const [draft, setDraft] = useState<{ name: string; objective: string } | null>(null);
  if (!draft) return <button type="button" onClick={() => setDraft({ name: "", objective: "" })} className={`${link} px-4 py-2.5`}>+ Identity</button>;
  return (
    <form className="flex flex-wrap items-center gap-1.5 px-4 py-2.5" onKeyDown={(e) => e.key === "Escape" && setDraft(null)} onSubmit={(e) => {
      e.preventDefault();
      if (draft.name.trim()) void onCreate(draft.name.trim(), draft.objective.trim()).then((ok) => ok && setDraft(null));
    }}>
      <input autoFocus maxLength={100} value={draft.name} aria-label="Identity name" placeholder="Identity (e.g. Father)" onChange={(e) => setDraft({ ...draft, name: e.target.value })} className={`${field} w-44 flex-none`} />
      <input maxLength={300} value={draft.objective} aria-label="Super Objective for the new identity" placeholder="Its Super Objective…" onChange={(e) => setDraft({ ...draft, objective: e.target.value })} className={`${field} flex-1`} />
      <button type="submit" disabled={!draft.name.trim()} className={save}>Add</button>
      <button type="button" onClick={() => setDraft(null)} className={quiet}>Cancel</button>
    </form>
  );
}

/**
 * The top of Plan, after The ONE Thing: the overarching Super Objective with the mission and vision under it, this quarter, this week's
 * small dominoes, and a strip with the Super Objective of each identity (stored as personas) so every role has its one thing.
 */
export function OneThingBanner({ quarter, pipelines, streams, busy, onSaveObjective, onPick }: Props) {
  const [editing, setEditing] = useState<{ text: string; ar: string } | null>(null);
  const [compass, setCompass] = useState<CompassData | null>(null);
  const [roles, setRoles] = useState<RoleData[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const active = quarter.streams.filter((s) => s.status !== "archived");
  const goals = goalProgress(active.flatMap((s) => s.goal_checklist));
  const dominoes = smallDominoes(pipelines, streams.map((s) => s.id));
  const missing = streams.filter((s) => s.weekly && !dominoes.some((d) => d.stream === s.id));
  const meta = (id: string) => streams.find((s) => s.id === id);

  const load = useCallback(async () => {
    const [c, r] = await Promise.all([compassApi.get().catch(() => null), compassApi.roles().catch(() => [] as RoleData[])]);
    setCompass(c);
    setRoles(r);
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- load once on mount, independent of the planner's poll
    void load();
  }, [load]);

  async function write<T>(action: () => Promise<T>, apply: (value: T) => void): Promise<boolean> {
    setProblem(null);
    try { apply(await action()); return true; } catch (err) { setProblem(err instanceof Error ? err.message : "Could not save"); return false; }
  }

  return (
    <section aria-label="Super Objectives" data-testid="one-thing-banner" className="mb-4 overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)]">
      <div className="grid lg:grid-cols-[minmax(0,1.5fr)_minmax(0,0.8fr)_minmax(0,1.1fr)]">
        <div className="min-w-0 px-5 py-4">
          <p className={cellHead}>Someday · Super Objective</p>
          {editing ? (
            <form className="mt-2 grid gap-2" onSubmit={(e) => { e.preventDefault(); if (editing.text.trim()) void onSaveObjective(editing.text.trim(), editing.ar.trim()).then((ok) => ok && setEditing(null)); }}
              onKeyDown={(e) => e.key === "Escape" && setEditing(null)}>
              <input autoFocus value={editing.text} maxLength={300} onChange={(e) => setEditing({ ...editing, text: e.target.value })}
                aria-label="Super Objective" className="min-w-0 rounded-lg border border-[var(--accent)] bg-[var(--background)] px-3 py-2 font-serif text-lg" />
              <input value={editing.ar} maxLength={300} dir="rtl" lang="ar" onChange={(e) => setEditing({ ...editing, ar: e.target.value })}
                aria-label="Objective in Arabic" placeholder="بالعربية" className={field} />
              <span className="flex gap-2">
                <button type="submit" disabled={busy || !editing.text.trim()} className={save}>Save</button>
                <button type="button" onClick={() => setEditing(null)} className={quiet}>Cancel</button>
              </span>
            </form>
          ) : (
            <h1 className="mt-1 font-serif text-[1.5rem] font-medium leading-[1.15] [text-wrap:balance]">
              <button type="button" onClick={() => setEditing({ text: quarter.objective, ar: quarter.objective_ar ?? "" })} className="group text-left hover:text-[var(--accent)]" title="Edit the Super Objective">
                {quarter.objective || "Set your Super Objective"}
                <Pencil size={13} aria-label="Edit the Super Objective" className="ml-2 inline align-middle text-[var(--muted-foreground)] opacity-60 group-hover:opacity-100" />
              </button>
            </h1>
          )}
          {!editing && quarter.objective_ar && <p dir="rtl" lang="ar" className="mt-0.5 text-base text-[var(--muted-foreground)]">{quarter.objective_ar}</p>}
          {compass && <MissionVision compass={compass} onSaved={setCompass} />}
        </div>

        <div className="min-w-0 border-[var(--border)] px-5 py-4 max-lg:border-t lg:border-l">
          <p className={cellHead}>Quarter · {quarterText(quarter.quarter)}</p>
          <p className="mt-1 font-serif text-[1.5rem] font-medium leading-none tabular-nums">
            {goals.done}<span className="text-[var(--muted-foreground)]">/{goals.total}</span>
            <span className="ml-2 font-sans text-sm font-normal text-[var(--muted-foreground)]">goals reached</span>
          </p>
          <span className="mt-2 block h-1.5 overflow-hidden rounded-full bg-[var(--muted)]" aria-hidden="true">
            <span className="block h-full rounded-full bg-[var(--accent)]" style={{ width: `${goals.pct}%` }} />
          </span>
          <div className="mt-3 flex h-[16px] items-end gap-[3px] text-[var(--accent)]" role="img" aria-label={`Week ${quarter.week_of_quarter} of ${quarter.weeks_in_quarter}`}>
            {Array.from({ length: quarter.weeks_in_quarter }, (_, i) => (
              <span key={i} className="flex-1 rounded-sm bg-current" style={{ height: i + 1 === quarter.week_of_quarter ? 16 : 6, opacity: i + 1 === quarter.week_of_quarter ? 1 : i + 1 < quarter.week_of_quarter ? 0.5 : 0.15 }} />
            ))}
          </div>
          <p className="mono mt-1.5 flex justify-between text-[var(--muted-foreground)]">
            <span>Week <b className="font-medium tabular-nums text-[var(--foreground)]">{quarter.week_of_quarter}</b> of {quarter.weeks_in_quarter}</span>
            <Link href="/map?board=life" className="text-[var(--accent)] hover:underline">Map</Link>
          </p>
        </div>

        <div className="min-w-0 border-[var(--border)] bg-[var(--accent-light)]/50 px-5 py-4 max-lg:border-t lg:border-l">
          <p className={cellHead}>This week · {weekText(pipelines.week)} · Small domino</p>
          {dominoes.length === 0 ? (
            <p className="mt-2 text-sm text-[var(--muted-foreground)]">No small domino yet. Pick the one Now task that makes the rest easier: select it and press S.</p>
          ) : (
            <ul className="mt-1.5 grid grid-cols-[minmax(0,1fr)] gap-1" aria-label="Small dominoes">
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
      </div>

      <div role="region" aria-label="Identities" className="border-t border-[var(--border)]">
        <p className={`${cellHead} flex items-center justify-between gap-3 px-5 pt-2.5`}>
          <span>Super Objective per identity</span>
          {roles.length > 0 && <span className="font-normal normal-case tracking-normal">{roles.length} {roles.length === 1 ? "identity" : "identities"}</span>}
        </p>
        {problem && <p role="alert" className="mx-5 mt-2 border border-[var(--destructive)] px-3 py-1.5 text-xs text-[var(--destructive)]">{problem}</p>}
        <ul className="grid sm:grid-cols-2 lg:grid-cols-4">
          {roles.map((r) => (
            <IdentityRow key={r.id} role={r} streams={streams}
              onSave={(patch) => write(() => compassApi.updateRole(r.id, patch), (saved) => setRoles((list) => list.map((x) => (x.id === r.id ? { ...x, ...saved } : x))))} />
          ))}
        </ul>
        <NewIdentity onCreate={(name, objective) => write(() => compassApi.createRole({ name, ...(objective ? { one_thing: objective } : {}) }), (made) => setRoles((list) => [...list, made]))} />
      </div>
    </section>
  );
}
