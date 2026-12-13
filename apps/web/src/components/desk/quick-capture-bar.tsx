"use client";

import { useMemo, useState } from "react";
import { CAPTURED_EVENT, writeFocus } from "@/hooks/use-desk-focus";
import {
  type CaptureStream, HORIZON_LABEL, type Horizon, type ManualOverrides, addDays, parseCapture, pills, resolveCapture, toItemCreate,
} from "@/lib/quick-capture";
import { vaultApi } from "@/lib/vault-api";
import { DEFAULT_WEEK_START } from "@/lib/week";
import { weekLabel } from "@/lib/weekly";
import type { ItemData } from "@/lib/vault-types";

export const CAPTURE_PLACEHOLDER = "Add task…  e.g. Ship DNS probe @burak #ops tmr !2 ~30m";

const PILL: Record<string, string> = {
  when: "border-[var(--control-border)] text-[var(--foreground)]",
  stream: "border-[var(--control-border)] text-[var(--foreground)]",
  tag: "border-[var(--control-border)] text-[var(--muted-foreground)]",
  weight: "border-[var(--accent)] text-[var(--accent)]",
  time: "border-[var(--control-border)] text-[var(--foreground)]",
  estimate: "border-[var(--control-border)] text-[var(--muted-foreground)]",
  warn: "border-[var(--destructive)] text-[var(--destructive)]",
};
const SELECT = "min-h-8 border border-[var(--control-border)] bg-[var(--background)] px-1.5 text-xs text-[var(--foreground)]";

type WhenChoice = "auto" | "today" | "tomorrow" | Horizon;

interface Props {
  streams: readonly CaptureStream[];
  today: string;
  /** Where a line with no day or horizon goes (the page's day); today by default. */
  defaultDay?: string;
  inputId: string;
  /** The user's week start (Monday = 0 ... Sunday = 6), for a weekly item's week label; Sunday when unknown. */
  weekStart?: number;
  autoFocus?: boolean;
  /** After a save, with the item the server made. */
  onSaved?: (item: ItemData) => void;
  /** Esc on an empty line. */
  onCancel?: () => void;
  /** Compact single-line framing for card-embedded strips (Focus desk). */
  compact?: boolean;
  className?: string;
}

/**
 * The one-line capture: type, read the pills, press Enter. Typed tokens are read live (lib/quick-capture); the When / Stream / Weight
 * pickers are manual overrides kept apart from the parse, so they never snap back to a typed token, and stay until the line is saved.
 */
export function QuickCaptureBar({ streams, today, defaultDay, inputId, weekStart = DEFAULT_WEEK_START, autoFocus, onSaved, onCancel, compact = false, className = "" }: Props) {
  const [text, setText] = useState("");
  const [manualOv, setManualOv] = useState<ManualOverrides>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const ctx = useMemo(() => ({ today, streams }), [today, streams]);
  const parsed = useMemo(() => parseCapture(text, ctx), [text, ctx]);
  const resolved = resolveCapture(parsed, manualOv, defaultDay ?? today);
  const shown = text.trim() ? pills(resolved, ctx) : [];
  const active = !!text.trim() || Object.keys(manualOv).length > 0;

  const when: WhenChoice = !manualOv.when ? "auto" : "lane" in manualOv.when ? manualOv.when.lane : manualOv.when.day === today ? "today" : "tomorrow";
  function pickWhen(v: WhenChoice) {
    setManualOv(({ when: _drop, ...rest }) => {
      void _drop;
      if (v === "auto") return rest;
      if (v === "today" || v === "tomorrow") return { ...rest, when: { day: v === "today" ? today : addDays(today, 1) } };
      return { ...rest, when: { lane: v } };
    });
  }

  async function save() {
    if (busy) return;
    if (resolved.error) { setError(resolved.error); return; }
    setBusy(true);
    setError(null);
    try {
      const item = await vaultApi.addItem(toItemCreate(resolved, weekLabel(today, weekStart)));
      if (resolved.focus && item.id !== null && item.day) writeFocus(item.day, item.id);
      setText("");
      setManualOv({});
      setSaved(`Added “${item.title}” to ${resolved.week ? HORIZON_LABEL.now : resolved.lane ? HORIZON_LABEL[resolved.lane] : item.day === today ? "Today" : item.day}`);
      window.dispatchEvent(new CustomEvent(CAPTURED_EVENT, { detail: item }));
      onSaved?.(item);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : "Could not add it");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={`w-full ${className}`} data-quick-capture="">
      <div className={`flex items-center gap-2 ${compact ? "focus-within:shadow-[0_1px_0_var(--focus,var(--accent))]" : "border-b border-[var(--control-border)] focus-within:border-[var(--focus,var(--accent))] focus-within:shadow-[0_1px_0_var(--focus,var(--accent))]"}`}>
        <span className="mono select-none text-[var(--muted-foreground)]" aria-hidden="true">+</span>
        <input id={inputId} value={text} autoFocus={autoFocus} autoComplete="off" spellCheck={false} maxLength={300} readOnly={busy}
          aria-label="Quick capture" aria-describedby={`${inputId}-hint`} placeholder={CAPTURE_PLACEHOLDER}
          onChange={(e) => { setText(e.target.value); setError(null); setSaved(null); }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;   // an IME is composing: Enter picks the word, it does not save
            if (e.key === "Enter") { e.preventDefault(); void save(); }
            if (e.key === "Escape") {
              e.preventDefault();
              if (text || active) { setText(""); setManualOv({}); setError(null); }
              else { e.currentTarget.blur(); onCancel?.(); }
            }
          }}
          className={`min-w-0 flex-1 border-0 bg-transparent text-small outline-none placeholder:text-[var(--muted-foreground)] focus-visible:outline-none ${compact ? "py-1" : "py-2"}`} />
        {active && (
          <button type="button" onClick={() => void save()} disabled={busy}
            className={`mono shrink-0 border border-[var(--control-border)] px-2 text-[var(--foreground)] hover:bg-[var(--muted)] disabled:opacity-50 ${compact ? "min-h-7" : "min-h-8 px-2.5"}`}>
            Add ↵
          </button>
        )}
      </div>
      <p id={`${inputId}-hint`} className="sr-only">Enter saves. @stream, #tag, today, tmr, a weekday, this week, next, someday, !1 to !3, !focus, 09:00-10:00 and ~30m are read from the line.</p>
      {active && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5" data-testid="capture-preview">
          <span className="flex min-w-0 flex-wrap gap-1.5" aria-live="polite" data-testid="capture-pills">
            {shown.map((p, n) => (
              <span key={`${p.kind}-${n}`} data-kind={p.kind} className={`inline-flex items-center border px-1.5 py-0.5 font-mono text-micro ${PILL[p.kind]}`}>{p.label}</span>
            ))}
          </span>
          <span className="ml-auto flex flex-wrap items-center gap-1.5">
            <select aria-label="When" value={when} onChange={(e) => pickWhen(e.target.value as WhenChoice)} className={SELECT}>
              <option value="auto">When: as typed</option>
              <option value="today">Today</option>
              <option value="tomorrow">Tomorrow</option>
              <option value="now">This week</option>
              <option value="next">Next</option>
              <option value="backlog">Someday</option>
            </select>
            <select aria-label="Stream" value={manualOv.stream === undefined ? "auto" : manualOv.stream ?? ""}
              onChange={(e) => { const v = e.target.value; setManualOv(({ stream: _s, ...rest }) => { void _s; return v === "auto" ? rest : { ...rest, stream: v || null }; }); }}
              className={SELECT}>
              <option value="auto">Stream: as typed</option>
              <option value="">No stream</option>
              {streams.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
            </select>
            <select aria-label="Weight" value={manualOv.weight === undefined ? "auto" : String(manualOv.weight)}
              onChange={(e) => { const v = e.target.value; setManualOv(({ weight: _w, ...rest }) => { void _w; return v === "auto" ? rest : { ...rest, weight: Number(v) }; }); }}
              className={SELECT}>
              <option value="auto">Weight: as typed</option>
              <option value="0">No weight</option>
              <option value="1">!1 Low</option>
              <option value="2">!2 Medium</option>
              <option value="3">!3 High</option>
            </select>
          </span>
        </div>
      )}
      {error && <p role="alert" className="mt-1.5 text-small text-[var(--destructive)]">{error}</p>}
      {saved && !error && <p role="status" className="mt-1.5 text-small text-[var(--muted-foreground)]">{saved}</p>}
    </div>
  );
}
