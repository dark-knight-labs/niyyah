"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { ArrowDown, ArrowUp, ChevronDown, ChevronUp, Pencil, Plus, Trash2, X } from "lucide-react";
import { CompassChange, CompassData, RoleChange, RoleCreate, RoleData, compassApi } from "@/lib/compass-api";
import {
  IDENTITY_COLORS,
  IdentityColorKey,
  StreamTelemetry,
  goalProgress,
  isIdentityColor,
  reorderIds,
  roleAccentColor,
  smallDominoes,
  streamTelemetry,
} from "@/lib/onething";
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
  onClearDomino: (stream: string) => Promise<boolean>;
  /** A small domino was clicked: open it in its stream. */
  onPick: (stream: string, line: number) => void;
}

const cellHead = "text-micro font-bold uppercase tracking-[0.09em] text-[var(--muted-foreground)]";
const field = "w-full min-w-0 rounded-md border border-[var(--control-border)] bg-[var(--background)] px-2.5 py-1.5 text-small outline-none focus:border-[var(--accent)]";
const saveBtn = "mono min-h-8 rounded-md bg-[var(--foreground)] px-3 text-[var(--background)] hover:opacity-90 disabled:opacity-50";
const quietBtn = "mono min-h-8 rounded-md border border-[var(--control-border)] px-3 text-[var(--foreground)] hover:bg-[var(--muted)] disabled:opacity-50";
const linkBtn = "mono inline-flex items-center gap-1 text-[var(--accent)] hover:underline disabled:opacity-40";
const iconBtn = "grid h-7 w-7 shrink-0 place-items-center rounded-md text-[var(--muted-foreground)] transition-colors hover:bg-[var(--muted)] hover:text-[var(--foreground)] disabled:opacity-30";
const OPEN_KEY = "niyyah.compass.open";

/** Quiet inline confirmation (zero window.confirm / prompt / alert). */
function InlineConfirm({
  label,
  busy,
  onConfirm,
  onCancel,
}: {
  label: string;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <span role="group" aria-label={label} className="inline-flex items-center gap-1.5 rounded-md border border-[var(--destructive)] bg-[var(--surface)] px-2 py-0.5 text-xs">
      <span className="mono text-[10px] text-[var(--destructive)]">{label}</span>
      <button type="button" disabled={busy} onClick={onConfirm} className="mono text-[10px] font-bold text-[var(--destructive)] hover:underline disabled:opacity-40">
        Yes
      </button>
      <span aria-hidden="true" className="text-[var(--rule)]">/</span>
      <button type="button" disabled={busy} onClick={onCancel} className="mono text-[10px] text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:underline">
        No
      </button>
    </span>
  );
}

/** Accent color swatches using Niyyah's stream CSS tokens (strictly CSS variables, zero raw hex). */
function ColorSwatches({
  value,
  onChange,
  label,
}: {
  value: string;
  onChange: (next: string) => void;
  label: string;
}) {
  const activeKey: IdentityColorKey | "" = isIdentityColor(value) ? value : "";
  return (
    <div role="group" aria-label={label} className="flex flex-wrap items-center gap-1.5">
      <button
        type="button"
        aria-pressed={activeKey === ""}
        onClick={() => onChange("auto")}
        className={`mono rounded-full border px-2 py-0.5 text-[10px] transition-colors ${
          activeKey === ""
            ? "border-[var(--foreground)] bg-[var(--foreground)] text-[var(--background)]"
            : "border-[var(--control-border)] text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
        }`}
      >
        Auto
      </button>
      {IDENTITY_COLORS.map((key) => {
        const selected = activeKey === key;
        return (
          <button
            key={key}
            type="button"
            aria-label={`Accent ${key}`}
            aria-pressed={selected}
            title={key}
            onClick={() => onChange(key)}
            className="grid h-5 w-5 place-items-center rounded-full border transition-transform hover:scale-110"
            style={{
              borderColor: selected ? "var(--foreground)" : "var(--border)",
              boxShadow: selected ? "0 0 0 1.5px var(--foreground)" : undefined,
            }}
          >
            <span className="h-3 w-3 rounded-full" style={{ background: `var(--stream-${key})` }} aria-hidden="true" />
          </button>
        );
      })}
    </div>
  );
}

/** Circular SVG progress gauge for quarter goals or per-identity stream goals. */
function ProgressRing({ pct, size, stroke, color, label, showPct = false }: {
  pct: number;
  size: number;
  stroke: number;
  color: string;
  label: string;
  showPct?: boolean;
}) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const clamped = Math.max(0, Math.min(100, pct));
  const offset = c * (1 - clamped / 100);
  return (
    <span className="relative inline-grid shrink-0 place-items-center" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={label} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--muted)" strokeWidth={stroke} />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={color}
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={offset}
          style={{ transition: "stroke-dashoffset 240ms ease" }}
        />
      </svg>
      {showPct && (
        <span className="mono absolute text-[11px] font-semibold tabular-nums text-[var(--foreground)]" aria-hidden="true">
          {clamped}%
        </span>
      )}
    </span>
  );
}

/** Full-width Mission & Vision strip: compact 1-line preview that expands into a balanced 2-column reading/editing panel without creating voids. */
function MissionVisionStrip({ compass, onSaved }: { compass: CompassData; onSaved: (c: CompassData) => void }) {
  const [open, setOpen] = useState(() => (typeof window === "undefined" ? false : window.localStorage.getItem(OPEN_KEY) === "1"));
  const [draft, setDraft] = useState<{ mission: string; vision: string; vision_horizon: string } | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const empty = !compass.mission.trim() && !compass.vision.trim() && !compass.vision_horizon.trim();
  const preview = compass.mission.trim()
    ? firstSentence(compass.mission)
    : compass.vision.trim()
      ? firstSentence(compass.vision)
      : "";

  const toggle = () =>
    setOpen((v) => {
      try { window.localStorage.setItem(OPEN_KEY, v ? "0" : "1"); } catch { /* this visit only */ }
      return !v;
    });

  async function save(change: CompassChange) {
    setSaving(true);
    setError(null);
    try {
      onSaved(Object.keys(change).length ? await compassApi.put(change) : compass);
      setDraft(null);
      setConfirmClear(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save");
    } finally {
      setSaving(false);
    }
  }

  async function submit() {
    if (!draft) return;
    const change: CompassChange = {};
    for (const key of ["mission", "vision", "vision_horizon"] as const) {
      if (draft[key].trim() !== compass[key]) change[key] = draft[key].trim();
    }
    await save(change);
  }

  return (
    <div
      role="group"
      aria-label="Mission & vision"
      className="border-t border-[var(--border)] bg-[color-mix(in_srgb,var(--muted)_34%,var(--surface))] px-5 py-2.5"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
        <span className={cellHead}>Mission</span>
        <span className={`min-w-0 flex-1 truncate text-small ${preview ? "text-[var(--foreground)]" : "italic text-[var(--muted-foreground)]"}`} title={compass.mission || compass.vision}>
          {preview || "Write why this plan exists."}
        </span>
        {!draft && (
          <span className="flex shrink-0 flex-wrap items-center gap-3">
            {!empty && (
              <button type="button" aria-expanded={open} onClick={toggle} className={linkBtn}>
                {open ? "Hide" : "Mission & vision"}
                {open ? <ChevronUp size={13} aria-hidden="true" /> : <ChevronDown size={13} aria-hidden="true" />}
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setConfirmClear(false);
                setDraft({ mission: compass.mission, vision: compass.vision, vision_horizon: compass.vision_horizon });
                setError(null);
              }}
              className={linkBtn}
              aria-label="Edit mission & vision"
            >
              Edit
            </button>
            {!empty && (
              confirmClear ? (
                <InlineConfirm
                  label="Clear?"
                  busy={saving}
                  onConfirm={() => void save({ mission: "", vision: "", vision_horizon: "" })}
                  onCancel={() => setConfirmClear(false)}
                />
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmClear(true)}
                  aria-label="Clear mission & vision"
                  className="mono text-[var(--muted-foreground)] transition-colors hover:text-[var(--destructive)] hover:underline"
                >
                  Clear
                </button>
              )
            )}
          </span>
        )}
      </div>

      {error && <p role="alert" className="mt-2 border border-[var(--destructive)] px-3 py-1.5 text-xs text-[var(--destructive)]">{error}</p>}

      {draft ? (
        <form
          className="mt-3 grid gap-3 border-t border-[var(--border)] pt-3 sm:grid-cols-2"
          onSubmit={(e) => { e.preventDefault(); void submit(); }}
          onKeyDown={(e) => e.key === "Escape" && setDraft(null)}
        >
          <label className="grid content-start gap-1">
            <span className="mono text-[var(--muted-foreground)]">Mission</span>
            <textarea
              autoFocus
              rows={3}
              maxLength={1000}
              value={draft.mission}
              placeholder="Why this plan exists…"
              onChange={(e) => setDraft({ ...draft, mission: e.target.value })}
              className={field}
            />
          </label>
          <div className="grid content-start gap-2">
            <label className="grid gap-1">
              <span className="mono text-[var(--muted-foreground)]">Vision</span>
              <textarea
                rows={3}
                maxLength={1000}
                value={draft.vision}
                placeholder="Where this life is heading…"
                onChange={(e) => setDraft({ ...draft, vision: e.target.value })}
                className={field}
              />
            </label>
            <label className="grid gap-1 sm:w-36">
              <span className="mono text-[var(--muted-foreground)]">Horizon</span>
              <input
                maxLength={10}
                value={draft.vision_horizon}
                placeholder="2046"
                onChange={(e) => setDraft({ ...draft, vision_horizon: e.target.value })}
                className={field}
              />
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
            <button type="submit" disabled={saving} className={saveBtn}>Save</button>
            <button type="button" onClick={() => setDraft(null)} className={quietBtn}>Cancel</button>
          </div>
        </form>
      ) : open && !empty ? (
        <div className="mt-3 grid gap-6 border-t border-[var(--border)] pt-3 sm:grid-cols-2" data-testid="compass-texts">
          <div className="min-w-0">
            <span className="mono text-[var(--muted-foreground)]">Mission</span>
            <p className="mt-1 max-w-[64ch] text-[0.84rem] leading-[1.6] text-[var(--foreground)]">
              {compass.mission || <span className="italic text-[var(--muted-foreground)]">Not set yet.</span>}
            </p>
          </div>
          <div className="min-w-0 sm:border-l sm:border-[var(--border)] sm:pl-6">
            <span className="mono text-[var(--muted-foreground)]">
              Vision{compass.vision_horizon ? ` · by ${compass.vision_horizon}` : ""}
            </span>
            <p className="mt-1 max-w-[64ch] text-[0.84rem] leading-[1.6] text-[var(--foreground)]">
              {compass.vision || <span className="italic text-[var(--muted-foreground)]">Not set yet.</span>}
            </p>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** Live stream telemetry pill for a linked identity card: mini goal ring + done/total + active Now/Next counts. */
function IdentityTelemetry({ stream, telemetry, accent }: { stream: StreamMeta; telemetry: StreamTelemetry; accent: string }) {
  return (
    <div
      data-identity-telemetry={stream.id}
      className="flex shrink-0 items-center gap-2.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5"
    >
      <ProgressRing
        pct={telemetry.goalsPct}
        size={22}
        stroke={2.8}
        color={accent}
        label={`${stream.label} goals: ${telemetry.goalsDone} of ${telemetry.goalsTotal}`}
      />
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
        <span className="mono text-[10px] tabular-nums text-[var(--foreground)]" title="Quarter goals reached">
          {telemetry.goalsDone}/{telemetry.goalsTotal}
          <span className="ml-1 text-[var(--muted-foreground)]">goals</span>
        </span>
        <span aria-hidden="true" className="text-[var(--rule)]">·</span>
        <span className="mono text-[10px] tabular-nums text-[var(--muted-foreground)]">
          <b className="font-semibold text-[var(--foreground)]">{telemetry.nowCount}</b> now
        </span>
        <span className="mono text-[10px] tabular-nums text-[var(--muted-foreground)]">
          <b className="font-semibold text-[var(--foreground)]">{telemetry.nextCount}</b> next
        </span>
      </div>
    </div>
  );
}

/** One ordered Identity Super Objective stepping card along the visual progression spine. */
function IdentityStepCard({
  role,
  index,
  total,
  hasTrailingLine,
  streams,
  telemetry,
  busy,
  onSave,
  onDelete,
  onMove,
}: {
  role: RoleData;
  index: number;
  total: number;
  hasTrailingLine: boolean;
  streams: StreamMeta[];
  telemetry: StreamTelemetry | null;
  busy: boolean;
  onSave: (patch: RoleChange) => Promise<boolean>;
  onDelete: () => Promise<boolean>;
  onMove: (direction: "up" | "down") => Promise<boolean>;
}) {
  const [draft, setDraft] = useState<{
    name: string;
    one_thing: string;
    eventually: string;
    stream: string;
    color: string;
  } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const linked = streams.find((s) => s.id === role.stream);
  const accent = roleAccentColor(role.color, linked?.color);
  const objective = role.one_thing?.trim() || "";
  const stepNum = String(index + 1).padStart(2, "0");

  function startEdit() {
    setConfirmDelete(false);
    setDraft({
      name: role.name,
      one_thing: role.one_thing ?? "",
      eventually: role.eventually ?? "",
      stream: role.stream ?? "",
      color: isIdentityColor(role.color) ? role.color : "auto",
    });
  }

  return (
    <li data-identity={role.id} data-identity-order={index + 1} className="relative flex items-stretch gap-3">
      {/* Visual progression spine & numbered step node */}
      <div className="flex w-7 shrink-0 flex-col items-center" aria-hidden="true">
        <span className={`w-px ${index === 0 ? "h-3.5 opacity-0" : "h-3.5 bg-[var(--rule)]"}`} />
        <span
          className="mono grid h-7 w-7 shrink-0 place-items-center rounded-full border text-[10px] font-semibold tabular-nums"
          style={{
            color: accent,
            borderColor: `color-mix(in srgb, ${accent} 48%, var(--border))`,
            background: `color-mix(in srgb, ${accent} 10%, var(--surface))`,
          }}
        >
          {stepNum}
        </span>
        <span className={`w-px flex-1 ${hasTrailingLine ? "bg-[var(--rule)]" : "opacity-0"}`} />
      </div>

      {/* Stepping card body */}
      <div className={`min-w-0 flex-1 ${hasTrailingLine ? "pb-2" : "pb-0"}`}>
        <div
          className="min-w-0 rounded-xl border border-[var(--border)] bg-[color-mix(in_srgb,var(--background)_62%,var(--surface))] transition-colors hover:border-[var(--rule)] hover:bg-[var(--background)]"
          style={{ borderLeftWidth: "3px", borderLeftColor: accent }}
        >
        {draft ? (
          <form
            className="grid gap-2.5 px-3.5 py-3"
            onSubmit={(e) => {
              e.preventDefault();
              const cleanName = draft.name.trim();
              if (!cleanName) return;
              void onSave({
                name: cleanName,
                one_thing: draft.one_thing.trim() || null,
                eventually: draft.eventually.trim(),
                stream: draft.stream || null,
                color: draft.color || "auto",
              }).then((ok) => ok && setDraft(null));
            }}
            onKeyDown={(e) => e.key === "Escape" && setDraft(null)}
          >
            <div className="grid gap-2 sm:grid-cols-[minmax(0,0.85fr)_minmax(0,1.6fr)]">
              <label className="grid gap-1">
                <span className="mono text-[10px] text-[var(--muted-foreground)]">Identity</span>
                <input
                  maxLength={100}
                  value={draft.name}
                  aria-label={`Name for ${role.name}`}
                  placeholder="Identity name…"
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  className={field}
                />
              </label>
              <label className="grid gap-1">
                <span className="mono text-[10px] text-[var(--muted-foreground)]">Super Objective</span>
                <input
                  autoFocus
                  maxLength={300}
                  value={draft.one_thing}
                  aria-label={`Super Objective for ${role.name}`}
                  placeholder="Super Objective…"
                  onChange={(e) => setDraft({ ...draft, one_thing: e.target.value })}
                  className={field}
                />
              </label>
            </div>
            <div className="grid gap-2 sm:grid-cols-[minmax(0,1.35fr)_minmax(0,0.85fr)]">
              <label className="grid gap-1">
                <span className="mono text-[10px] text-[var(--muted-foreground)]">Eventually</span>
                <input
                  maxLength={300}
                  value={draft.eventually}
                  aria-label={`Eventually for ${role.name}`}
                  placeholder="Eventually…"
                  onChange={(e) => setDraft({ ...draft, eventually: e.target.value })}
                  className={field}
                />
              </label>
              <label className="grid gap-1">
                <span className="mono text-[10px] text-[var(--muted-foreground)]">Linked stream</span>
                <select
                  value={draft.stream}
                  aria-label={`Block for ${role.name}`}
                  onChange={(e) => setDraft({ ...draft, stream: e.target.value })}
                  className={field}
                >
                  <option value="">No block</option>
                  {streams.map((s) => (
                    <option key={s.id} value={s.id}>{s.label}</option>
                  ))}
                </select>
              </label>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2.5 pt-0.5">
              <ColorSwatches
                value={draft.color}
                onChange={(color) => setDraft({ ...draft, color })}
                label={`Accent color for ${role.name}`}
              />
              <span className="flex items-center gap-2">
                <button type="submit" disabled={busy || !draft.name.trim()} className={saveBtn}>Save</button>
                <button type="button" onClick={() => setDraft(null)} className={quietBtn}>Cancel</button>
              </span>
            </div>
          </form>
        ) : (
          <div className="flex flex-col gap-2 px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: accent }} aria-hidden="true" />
                <span className="text-small font-semibold text-[var(--foreground)]">{role.name}</span>
                {linked && (
                  <span
                    className="mono inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[10px]"
                    style={{
                      color: linked.color,
                      borderColor: `color-mix(in srgb, ${linked.color} 40%, var(--border))`,
                      background: `color-mix(in srgb, ${linked.color} 8%, var(--surface))`,
                    }}
                  >
                    {linked.label}
                  </span>
                )}
                {role.eventually?.trim() && (
                  <span className="min-w-0 truncate text-xs text-[var(--muted-foreground)]">
                    Eventually · {role.eventually}
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={startEdit}
                title={`Edit ${role.name}`}
                aria-label={`Edit ${role.name}`}
                className="group mt-0.5 block w-full min-w-0 text-left"
              >
                <span
                  data-identity-objective
                  className={`block break-words font-serif text-[1.08rem] font-medium leading-snug transition-colors group-hover:text-[var(--accent)] ${
                    objective ? "text-[var(--foreground)]" : "italic text-[var(--muted-foreground)]"
                  }`}
                >
                  {objective || "Set a Super Objective"}
                </span>
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2.5 sm:shrink-0 sm:justify-end">
              {linked && telemetry && <IdentityTelemetry stream={linked} telemetry={telemetry} accent={accent} />}

              <div className="flex items-center gap-0.5">
                {confirmDelete ? (
                  <InlineConfirm
                    label="Delete?"
                    busy={busy}
                    onConfirm={() => void onDelete().then((ok) => ok && setConfirmDelete(false))}
                    onCancel={() => setConfirmDelete(false)}
                  />
                ) : (
                  <>
                    <button
                      type="button"
                      disabled={index === 0 || busy}
                      onClick={() => void onMove("up")}
                      aria-label={`Move ${role.name} up`}
                      title="Move up"
                      className={iconBtn}
                    >
                      <ArrowUp size={13} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      disabled={index === total - 1 || busy}
                      onClick={() => void onMove("down")}
                      aria-label={`Move ${role.name} down`}
                      title="Move down"
                      className={iconBtn}
                    >
                      <ArrowDown size={13} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={startEdit}
                      aria-label={`Edit Super Objective of ${role.name}`}
                      title={`Edit ${role.name}`}
                      className={iconBtn}
                    >
                      <Pencil size={13} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setConfirmDelete(true)}
                      aria-label={`Delete ${role.name}`}
                      title={`Delete ${role.name}`}
                      className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-[var(--muted-foreground)] transition-colors hover:bg-[var(--muted)] hover:text-[var(--destructive)] disabled:opacity-30"
                    >
                      <Trash2 size={13} aria-hidden="true" />
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
        )}
        </div>
      </div>
    </li>
  );
}

/** Inline creator row at the tail of the ordered cascade: name, super objective, optional linked stream & accent swatch. */
function NewIdentityRow({
  stepNumber,
  hasPreceding,
  streams,
  busy,
  onCreate,
  onCancel,
}: {
  stepNumber: number;
  hasPreceding: boolean;
  streams: StreamMeta[];
  busy: boolean;
  onCreate: (body: RoleCreate) => Promise<boolean>;
  onCancel: () => void;
}) {
  const [name, setName] = useState("");
  const [objective, setObjective] = useState("");
  const [stream, setStream] = useState("");
  const [color, setColor] = useState("auto");

  const linked = streams.find((s) => s.id === stream);
  const accent = roleAccentColor(color, linked?.color);

  return (
    <li className="relative flex items-stretch gap-3" data-testid="new-identity-row">
      <div className="flex w-7 shrink-0 flex-col items-center" aria-hidden="true">
        <span className={`w-px ${hasPreceding ? "h-3.5 bg-[var(--rule)]" : "h-3.5 opacity-0"}`} />
        <span
          className="mono grid h-7 w-7 shrink-0 place-items-center rounded-full border border-dashed text-[10px] font-semibold tabular-nums"
          style={{ color: accent, borderColor: accent }}
        >
          {String(stepNumber).padStart(2, "0")}
        </span>
      </div>
      <form
        className="grid min-w-0 flex-1 gap-2.5 rounded-xl border border-dashed border-[var(--control-border)] bg-[var(--background)] px-3.5 py-3"
        style={{ borderLeftWidth: "3px", borderLeftStyle: "solid", borderLeftColor: accent }}
        onKeyDown={(e) => e.key === "Escape" && onCancel()}
        onSubmit={(e) => {
          e.preventDefault();
          const clean = name.trim();
          if (!clean) return;
          void onCreate({
            name: clean,
            ...(objective.trim() ? { one_thing: objective.trim() } : {}),
            ...(stream ? { stream } : {}),
            color: color || "auto",
          }).then((ok) => ok && onCancel());
        }}
      >
        <div className="grid gap-2 sm:grid-cols-[minmax(0,0.85fr)_minmax(0,1.5fr)_minmax(0,0.75fr)]">
          <input
            autoFocus
            maxLength={100}
            value={name}
            aria-label="Identity name"
            placeholder="Identity (e.g. Father, Builder)"
            onChange={(e) => setName(e.target.value)}
            className={field}
          />
          <input
            maxLength={300}
            value={objective}
            aria-label="Super Objective for the new identity"
            placeholder="Its Super Objective…"
            onChange={(e) => setObjective(e.target.value)}
            className={field}
          />
          <select
            value={stream}
            aria-label="Block for the new identity"
            onChange={(e) => setStream(e.target.value)}
            className={field}
          >
            <option value="">No block</option>
            {streams.map((s) => (
              <option key={s.id} value={s.id}>{s.label}</option>
            ))}
          </select>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <ColorSwatches value={color} onChange={setColor} label="Accent color for the new identity" />
          <span className="flex items-center gap-2">
            <button type="submit" disabled={busy || !name.trim()} className={saveBtn}>Add</button>
            <button type="button" onClick={onCancel} className={quietBtn}>Cancel</button>
          </span>
        </div>
      </form>
    </li>
  );
}

/**
 * The top North Star section of /plan:
 * 1) Balanced Top Band: Super Objective headline + Arabic subtitle (editable & clearable), Quarter Progress SVG ring + 14-week timeline,
 *    and This Week's Small Domino card (click-to-jump + 1-click Clear).
 * 2) Full-width collapsible Mission & Vision strip (zero empty voids when expanded; inline edit & clear).
 * 3) Visual Ordered Cascade of unlimited Identity Super Objectives (01, 02, 03… connected by a flow spine, live stream telemetry,
 *    inline add/edit/reorder/delete).
 */
export function OneThingBanner({ quarter, pipelines, streams, busy, onSaveObjective, onClearDomino, onPick }: Props) {
  const [editingObj, setEditingObj] = useState<{ text: string; ar: string } | null>(null);
  const [confirmClearObj, setConfirmClearObj] = useState(false);
  const [compass, setCompass] = useState<CompassData | null>(null);
  const [roles, setRoles] = useState<RoleData[]>([]);
  const [addingRole, setAddingRole] = useState(false);
  const [roleBusy, setRoleBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const active = quarter.streams.filter((s) => s.status !== "archived");
  const goals = goalProgress(active.flatMap((s) => s.goal_checklist));
  const dominoes = smallDominoes(pipelines, streams.map((s) => s.id));
  const missing = streams.filter((s) => s.weekly && !dominoes.some((d) => d.stream === s.id));
  const meta = (id: string) => streams.find((s) => s.id === id);
  const hasTopObjective = Boolean(quarter.objective.trim() || quarter.objective_ar.trim());
  const weeksLeft = Math.max(0, quarter.weeks_in_quarter - quarter.week_of_quarter);

  const load = useCallback(async () => {
    const [c, r] = await Promise.all([compassApi.get().catch(() => null), compassApi.roles().catch(() => [] as RoleData[])]);
    setCompass(c);
    setRoles(r);
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- load once on mount, independent of the planner's poll
    void load();
  }, [load]);

  async function writeRole<T>(action: () => Promise<T>, apply: (value: T) => void): Promise<boolean> {
    setProblem(null);
    setRoleBusy(true);
    try {
      apply(await action());
      return true;
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "Could not save");
      return false;
    } finally {
      setRoleBusy(false);
    }
  }

  async function moveRole(id: number, direction: "up" | "down"): Promise<boolean> {
    const current = roles;
    const nextIds = reorderIds(current.map((r) => r.id), id, direction);
    if (!nextIds) return false;
    const byId = new Map(current.map((r) => [r.id, r]));
    const reordered = nextIds.map((rid) => byId.get(rid)!);
    setRoles(reordered);
    setProblem(null);
    setRoleBusy(true);
    try {
      await compassApi.reorderRoles(nextIds);
      return true;
    } catch (err) {
      setRoles(current);
      setProblem(err instanceof Error ? err.message : "Could not reorder");
      return false;
    } finally {
      setRoleBusy(false);
    }
  }

  return (
    <section aria-label="Super Objectives" data-testid="one-thing-banner" className="mb-4 overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)]">
      {/* Subtle top editorial hairline accent */}
      <div
        aria-hidden="true"
        className="h-[2px] w-full"
        style={{ background: "linear-gradient(90deg, var(--accent) 0%, color-mix(in srgb, var(--accent) 28%, transparent) 55%, transparent 100%)" }}
      />

      {/* Row 1: Balanced Top North Star & Live Telemetry Band */}
      <div className="grid lg:grid-cols-[minmax(0,1.3fr)_minmax(0,0.95fr)_minmax(0,1.05fr)]">
        {/* North Star Headline */}
        <div className="flex min-w-0 flex-col justify-center px-5 py-4">
          <div className="flex min-w-0 items-center justify-between gap-2">
            <p className={cellHead}>Someday · Super Objective</p>
            {!editingObj && (
              <span className="flex shrink-0 items-center gap-1">
                {confirmClearObj ? (
                  <InlineConfirm
                    label="Clear?"
                    busy={busy}
                    onConfirm={() => void onSaveObjective("", "").then((ok) => ok && setConfirmClearObj(false))}
                    onCancel={() => setConfirmClearObj(false)}
                  />
                ) : (
                  <>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setEditingObj({ text: quarter.objective, ar: quarter.objective_ar ?? "" })}
                      aria-label="Edit the Super Objective"
                      title="Edit Super Objective"
                      className={iconBtn}
                    >
                      <Pencil size={13} aria-hidden="true" />
                    </button>
                    {hasTopObjective && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setConfirmClearObj(true)}
                        aria-label="Clear Super Objective"
                        title="Clear Super Objective"
                        className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-[var(--muted-foreground)] transition-colors hover:bg-[var(--muted)] hover:text-[var(--destructive)] disabled:opacity-30"
                      >
                        <Trash2 size={13} aria-hidden="true" />
                      </button>
                    )}
                  </>
                )}
              </span>
            )}
          </div>

          {editingObj ? (
            <form
              className="mt-2 grid gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void onSaveObjective(editingObj.text.trim(), editingObj.ar.trim()).then((ok) => ok && setEditingObj(null));
              }}
              onKeyDown={(e) => e.key === "Escape" && setEditingObj(null)}
            >
              <input
                autoFocus
                value={editingObj.text}
                maxLength={300}
                placeholder="Your overarching Super Objective…"
                onChange={(e) => setEditingObj({ ...editingObj, text: e.target.value })}
                aria-label="Super Objective"
                className="min-w-0 rounded-lg border border-[var(--accent)] bg-[var(--background)] px-3 py-2 font-serif text-lg outline-none"
              />
              <input
                value={editingObj.ar}
                maxLength={300}
                dir="rtl"
                lang="ar"
                onChange={(e) => setEditingObj({ ...editingObj, ar: e.target.value })}
                aria-label="Objective in Arabic"
                placeholder="بالعربية"
                className={field}
              />
              <span className="flex flex-wrap items-center gap-2">
                <button type="submit" disabled={busy} className={saveBtn}>Save</button>
                <button type="button" onClick={() => setEditingObj(null)} className={quietBtn}>Cancel</button>
              </span>
            </form>
          ) : (
            <div className="mt-1.5 border-l-2 border-[var(--accent)] pl-3.5">
              <h1 className="font-serif text-[1.65rem] font-medium leading-[1.14] tracking-[-0.015em] [text-wrap:balance] sm:text-[1.85rem]">
                <button
                  type="button"
                  onClick={() => {
                    setConfirmClearObj(false);
                    setEditingObj({ text: quarter.objective, ar: quarter.objective_ar ?? "" });
                  }}
                  className={`block max-w-full text-left transition-colors hover:text-[var(--accent)] ${
                    quarter.objective.trim() ? "text-[var(--foreground)]" : "italic text-[var(--muted-foreground)]"
                  }`}
                  title="Edit Super Objective"
                >
                  {quarter.objective.trim() || "Set your Super Objective"}
                </button>
              </h1>
              {quarter.objective_ar.trim() && (
                <p dir="rtl" lang="ar" className="mt-1 text-[1.02rem] leading-snug text-[var(--muted-foreground)]">
                  {quarter.objective_ar}
                </p>
              )}
            </div>
          )}
        </div>

        {/* Quarter Progress SVG Ring & 14-Week Timeline */}
        <div className="flex min-w-0 flex-col justify-center border-[var(--border)] px-5 py-4 max-lg:border-t lg:border-l">
          <div className="flex items-center justify-between gap-2">
            <p className={cellHead}>Quarter · {quarterText(quarter.quarter)}</p>
            <Link href="/map?board=life" className="mono text-[var(--accent)] hover:underline">
              Map →
            </Link>
          </div>
          <div className="mt-2.5 flex items-center gap-3.5">
            <ProgressRing
              pct={goals.pct}
              size={52}
              stroke={4.5}
              color="var(--accent)"
              label={`${goals.done} of ${goals.total} quarter goals reached (${goals.pct}%)`}
              showPct
            />
            <div className="min-w-0">
              <p className="font-serif text-[1.45rem] font-medium leading-none tabular-nums">
                {goals.done}
                <span className="text-[var(--muted-foreground)]">/{goals.total}</span>
                <span className="ml-1.5 font-sans text-xs font-normal text-[var(--muted-foreground)]">goals</span>
              </p>
              <p className="mono mt-1.5 text-[10px] text-[var(--muted-foreground)]">
                Week <b className="font-semibold tabular-nums text-[var(--foreground)]">{quarter.week_of_quarter}</b> of {quarter.weeks_in_quarter}
                {weeksLeft > 0 ? ` · ${weeksLeft}w left` : " · final week"}
              </p>
            </div>
          </div>
          <div
            className="mt-3 flex h-[16px] items-end gap-[3px] text-[var(--accent)]"
            role="img"
            aria-label={`Week ${quarter.week_of_quarter} of ${quarter.weeks_in_quarter}`}
          >
            {Array.from({ length: quarter.weeks_in_quarter }, (_, i) => {
              const wk = i + 1;
              const isCurrent = wk === quarter.week_of_quarter;
              const isPast = wk < quarter.week_of_quarter;
              return (
                <span
                  key={i}
                  className="flex-1 rounded-sm bg-current"
                  style={{
                    height: isCurrent ? 16 : isPast ? 7 : 5,
                    opacity: isCurrent ? 1 : isPast ? 0.48 : 0.16,
                  }}
                />
              );
            })}
          </div>
        </div>

        {/* This Week · Small Domino Card */}
        <div className="flex min-w-0 flex-col justify-center border-[var(--border)] bg-[color-mix(in_srgb,var(--accent-light)_45%,var(--surface))] px-5 py-4 max-lg:border-t lg:border-l">
          <div className="flex items-center justify-between gap-2">
            <p className={cellHead}>This week · {weekText(pipelines.week)} · Small domino</p>
            {dominoes.length > 0 && (
              <span className="mono text-[10px] text-[var(--accent)] tabular-nums">★ {dominoes.length}</span>
            )}
          </div>
          {dominoes.length === 0 ? (
            <p className="mt-2 text-small leading-relaxed text-[var(--muted-foreground)]">
              No small domino yet. Select a Now task and press <kbd className="mono rounded border border-[var(--control-border)] bg-[var(--surface)] px-1 py-0.5 text-[10px] text-[var(--foreground)]">S</kbd> to pin ★.
            </p>
          ) : (
            <ul className="mt-2 grid grid-cols-[minmax(0,1fr)] gap-1" aria-label="Small dominoes">
              {dominoes.slice(0, 4).map((d) => {
                const done = d.item.done || d.item.lane === "done";
                return (
                  <li key={`${d.stream}:${d.item.line}`} className="flex min-w-0 items-center gap-1">
                    <button
                      type="button"
                      onClick={() => onPick(d.stream, d.item.line)}
                      data-domino-pick={d.item.line}
                      className="flex min-w-0 flex-1 items-baseline gap-2 rounded-md px-1.5 py-1 text-left transition-colors hover:bg-[var(--surface)]"
                    >
                      <span className="shrink-0 text-[var(--accent)]" aria-hidden="true">★</span>
                      <span className={`min-w-0 flex-1 truncate text-[0.9rem] font-medium ${done ? "text-[var(--muted-foreground)] line-through" : "text-[var(--foreground)]"}`}>
                        {d.item.text}
                      </span>
                      <span className="mono inline-flex shrink-0 items-center gap-1 text-[10px] text-[var(--muted-foreground)]">
                        <span className="h-2 w-2 rounded-full" style={{ background: meta(d.stream)?.color }} aria-hidden="true" />
                        {meta(d.stream)?.label}
                      </span>
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void onClearDomino(d.stream)}
                      aria-label={`Clear small domino: ${d.item.text}`}
                      title="Clear small domino"
                      className="grid h-6 w-6 shrink-0 place-items-center rounded-md text-[var(--muted-foreground)] transition-colors hover:bg-[var(--surface)] hover:text-[var(--destructive)] disabled:opacity-40"
                    >
                      <X size={13} aria-hidden="true" />
                    </button>
                  </li>
                );
              })}
              {dominoes.length > 4 && <li className="mono px-1.5 text-[10px] text-[var(--muted-foreground)]">+{dominoes.length - 4} more</li>}
            </ul>
          )}
          {missing.length > 0 && dominoes.length > 0 && (
            <p className="mono mt-1.5 px-1.5 text-[10px] text-[var(--muted-foreground)]">
              {missing.length} weekly {missing.length === 1 ? "stream has" : "streams have"} no ★ yet
            </p>
          )}
        </div>
      </div>

      {/* Row 2: Full-Width Mission & Vision Strip */}
      {compass && <MissionVisionStrip compass={compass} onSaved={setCompass} />}

      {/* Row 3: Ordered High-Level Super Objectives — Visual Progression Cascade */}
      <div role="region" aria-label="Identities" className="border-t border-[var(--border)] px-5 py-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2.5">
            <p className={cellHead}>Super Objective per identity</p>
            <span className="mono rounded-full border border-[var(--border)] bg-[var(--background)] px-2 py-0.5 text-[10px] tabular-nums text-[var(--muted-foreground)]">
              {roles.length} {roles.length === 1 ? "identity" : "identities"}
            </span>
          </div>
          {!addingRole && (
            <button
              type="button"
              aria-label="+ Identity"
              onClick={() => { setProblem(null); setAddingRole(true); }}
              className="mono inline-flex min-h-7 items-center gap-1 rounded-md border border-[var(--control-border)] bg-[var(--background)] px-2.5 py-1 text-[var(--foreground)] transition-colors hover:border-[var(--accent)] hover:text-[var(--accent)]"
            >
              <Plus size={12} aria-hidden="true" />
              Identity
            </button>
          )}
        </div>

        {problem && (
          <p role="alert" className="mt-2 border border-[var(--destructive)] px-3 py-1.5 text-xs text-[var(--destructive)]">
            {problem}
          </p>
        )}

        {roles.length === 0 && !addingRole ? (
          <p className="mt-2.5 text-small italic text-[var(--muted-foreground)]">
            No identities yet. Add an identity to define your ordered Super Objectives.
          </p>
        ) : (
          <ol aria-label="Ordered identity super objectives" className="mt-3 grid">
            {roles.map((r, idx) => (
              <IdentityStepCard
                key={r.id}
                role={r}
                index={idx}
                total={roles.length}
                hasTrailingLine={idx < roles.length - 1 || addingRole}
                streams={streams}
                telemetry={streamTelemetry(r.stream, quarter, pipelines)}
                busy={roleBusy}
                onSave={(patch) =>
                  writeRole(
                    () => compassApi.updateRole(r.id, patch),
                    (saved) => setRoles((list) => list.map((x) => (x.id === r.id ? { ...x, ...saved } : x))),
                  )
                }
                onDelete={() =>
                  writeRole(
                    () => compassApi.deleteRole(r.id),
                    () => setRoles((list) => list.filter((x) => x.id !== r.id)),
                  )
                }
                onMove={(dir) => moveRole(r.id, dir)}
              />
            ))}
            {addingRole && (
              <NewIdentityRow
                stepNumber={roles.length + 1}
                hasPreceding={roles.length > 0}
                streams={streams}
                busy={roleBusy}
                onCreate={(body) =>
                  writeRole(
                    () => compassApi.createRole(body),
                    (made) => setRoles((list) => [...list, made]),
                  )
                }
                onCancel={() => setAddingRole(false)}
              />
            )}
          </ol>
        )}
      </div>
    </section>
  );
}
