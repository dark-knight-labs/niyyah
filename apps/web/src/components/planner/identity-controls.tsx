"use client";

import { useState } from "react";
import type { RoleChange, RoleData } from "@/lib/compass-api";
import { IDENTITY_COLORS, type IdentityColorKey, type StreamTelemetry, isIdentityColor } from "@/lib/onething";
import type { StreamMeta } from "@/lib/streams";

export const bannerField =
  "w-full min-w-0 rounded-md border border-[var(--control-border)] bg-[var(--background)] px-2.5 py-1.5 text-small outline-none focus:border-[var(--accent)]";
export const bannerSaveBtn =
  "mono min-h-8 rounded-md bg-[var(--foreground)] px-3 text-[var(--background)] hover:opacity-90 disabled:opacity-50";
export const bannerQuietBtn =
  "mono min-h-8 rounded-md border border-[var(--control-border)] px-3 text-[var(--foreground)] hover:bg-[var(--muted)] disabled:opacity-50";
export const bannerIconBtn =
  "grid h-7 w-7 shrink-0 place-items-center rounded-md text-[var(--muted-foreground)] transition-colors hover:bg-[var(--muted)] hover:text-[var(--foreground)] disabled:opacity-30";

/** Quiet inline confirmation (zero window.confirm / prompt / alert). */
export function InlineConfirm({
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
    <span
      role="group"
      aria-label={label}
      className="inline-flex items-center gap-1.5 rounded-md border border-[var(--destructive)] bg-[var(--surface)] px-2 py-0.5 text-xs"
    >
      <span className="mono text-[10px] text-[var(--destructive)]">{label}</span>
      <button
        type="button"
        disabled={busy}
        onClick={onConfirm}
        className="mono text-[10px] font-bold text-[var(--destructive)] hover:underline disabled:opacity-40"
      >
        Yes
      </button>
      <span aria-hidden="true" className="text-[var(--rule)]">/</span>
      <button
        type="button"
        disabled={busy}
        onClick={onCancel}
        className="mono text-[10px] text-[var(--muted-foreground)] hover:text-[var(--foreground)] hover:underline"
      >
        No
      </button>
    </span>
  );
}

/** Accent color swatches using Niyyah's stream CSS tokens (strictly CSS variables, zero raw hex). */
export function ColorSwatches({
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
export function ProgressRing({
  pct,
  size,
  stroke,
  color,
  label,
  showPct = false,
}: {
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

/** Live stream telemetry pill for a linked identity card: mini goal ring + done/total + active Now/Next counts. */
export function IdentityTelemetry({
  stream,
  telemetry,
  accent,
  compact = false,
}: {
  stream: StreamMeta;
  telemetry: StreamTelemetry;
  accent: string;
  compact?: boolean;
}) {
  return (
    <div
      data-identity-telemetry={stream.id}
      className={`flex shrink-0 items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] ${
        compact ? "px-2 py-1" : "px-2.5 py-1.5"
      }`}
    >
      <ProgressRing
        pct={telemetry.goalsPct}
        size={compact ? 18 : 22}
        stroke={compact ? 2.4 : 2.8}
        color={accent}
        label={`${stream.label} goals: ${telemetry.goalsDone} of ${telemetry.goalsTotal}`}
      />
      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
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

/** Reusable inline Identity edit form (used seamlessly in both 3D Graph dock and List cascade). */
export function IdentityEditForm({
  role,
  streams,
  busy,
  onSave,
  onCancel,
}: {
  role: RoleData;
  streams: StreamMeta[];
  busy: boolean;
  onSave: (patch: RoleChange) => Promise<boolean>;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState({
    name: role.name,
    one_thing: role.one_thing ?? "",
    eventually: role.eventually ?? "",
    stream: role.stream ?? "",
    color: isIdentityColor(role.color) ? role.color : "auto",
  });

  return (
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
        }).then((ok) => ok && onCancel());
      }}
      onKeyDown={(e) => e.key === "Escape" && onCancel()}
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
            className={bannerField}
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
            className={bannerField}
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
            className={bannerField}
          />
        </label>
        <label className="grid gap-1">
          <span className="mono text-[10px] text-[var(--muted-foreground)]">Linked stream</span>
          <select
            value={draft.stream}
            aria-label={`Block for ${role.name}`}
            onChange={(e) => setDraft({ ...draft, stream: e.target.value })}
            className={bannerField}
          >
            <option value="">No block</option>
            {streams.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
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
          <button type="submit" disabled={busy || !draft.name.trim()} className={bannerSaveBtn}>
            Save
          </button>
          <button type="button" onClick={onCancel} className={bannerQuietBtn}>
            Cancel
          </button>
        </span>
      </div>
    </form>
  );
}
