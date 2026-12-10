"use client";

import { CalendarPlus, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { formatMinutes } from "@/lib/routine";
import type { StreamMeta } from "@/lib/streams";
import { vaultApi } from "@/lib/vault-api";
import type { ItemCreate } from "@/lib/vault-types";
import { fmtDay } from "@/lib/week";

export interface PopoverAnchor {
  x: number;
  y: number;
  width?: number;
  height?: number;
}

const POPOVER_W = 336;
const POPOVER_H = 380;

const INPUT = "min-h-8 w-full border border-[var(--control-border)] bg-[var(--background)] px-2.5 text-small text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:border-[var(--accent)] focus:outline-none";
const LABEL = "mono block text-[var(--muted-foreground)]";
const SEG = "mono min-h-7 px-2.5 text-[var(--muted-foreground)] hover:text-[var(--foreground)] aria-pressed:bg-[var(--foreground)] aria-pressed:text-[var(--background)]";

const toMin = (hhmm: string) => (/^\d{2}:\d{2}$/.test(hhmm) ? Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3)) : null);
const hhmm = (min: number) => formatMinutes(Math.min(1439, Math.max(0, min)));

/** True when `day` is a valid YYYY-MM-DD calendar date. */
export function isIsoDate(day: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const d = new Date(`${day}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === day;
}

/** Safe day heading formatter — returns "Pick a date" instead of throwing when a date input is cleared. */
export function safeFormatDay(day: string): string {
  return isIsoDate(day) ? fmtDay(day, { weekday: "short", day: "numeric", month: "short" }) : "Pick a date";
}

/** Compute a viewport-clamped fixed position for an anchored popover beside a slot, button, or item. */
export function computePopoverPos(
  anchor: PopoverAnchor | null,
  width = POPOVER_W,
  height = POPOVER_H,
  preferBelow = false,
  viewport?: { width: number; height: number },
): { top: number; left: number } {
  const vw = viewport?.width ?? (typeof window === "undefined" ? 1280 : window.innerWidth);
  const vh = viewport?.height ?? (typeof window === "undefined" ? 800 : window.innerHeight);
  const pad = 8;
  const usableW = Math.min(width, Math.max(160, vw - pad * 2));
  const usableH = Math.min(height, Math.max(120, vh - pad * 2));
  const maxTop = Math.max(pad, vh - usableH - pad);
  const maxLeft = Math.max(pad, vw - usableW - pad);
  // On tall desktop viewports, keep grid/item popovers below sticky headers; on short viewports never clip controls.
  const minTop = preferBelow
    ? Math.min(88, maxTop)
    : vh >= usableH + 180
      ? Math.min(166, maxTop)
      : pad;

  if (!anchor) {
    return {
      top: Math.max(pad, Math.min(Math.max(minTop, 104), maxTop)),
      left: Math.max(pad, Math.min(vw - usableW - 16, maxLeft)),
    };
  }

  if (preferBelow) {
    const rawTop = anchor.y + (anchor.height ?? 32) + 6;
    const rawLeft = anchor.x;
    return {
      top: Math.max(pad, Math.min(Math.max(minTop, rawTop), maxTop)),
      left: Math.max(pad, Math.min(rawLeft, maxLeft)),
    };
  }

  const rightEdge = anchor.x + (anchor.width ?? 0);
  const fitsRight = rightEdge + 10 + usableW <= vw - pad;
  const fitsLeft = anchor.x - 10 - usableW >= pad;
  const left = fitsRight
    ? rightEdge + 10
    : fitsLeft
      ? anchor.x - 10 - usableW
      : Math.max(pad, Math.min(anchor.x, maxLeft));
  const top = Math.max(pad, Math.min(Math.max(minTop, anchor.y), maxTop));
  return { top, left };
}

function defaultSlot(): { start: number; end: number } {
  const now = new Date();
  const s = Math.min(22 * 60, (Math.floor((now.getHours() * 60 + now.getMinutes()) / 30) + 1) * 30);
  return { start: s, end: Math.min(1439, s + 60) };
}

export interface CreateEventPopoverProps {
  mode: "top-bar" | "grid";
  anchor: PopoverAnchor | null;
  initialDay: string;
  initialStartMin?: number | null;
  initialEndMin?: number | null;
  initialAllDay?: boolean;
  streams: StreamMeta[];
  connected: boolean;
  onCreateTask: (item: ItemCreate) => Promise<boolean>;
  onCreated: (title: string) => void;
  onClose: () => void;
}

/**
 * Anchored Google-Calendar-style create popover for both top-bar "+ Create" and click/drag on any empty grid slot.
 * Pre-fills day & 15-min snapped start/end; Enter saves immediately; Esc or clicking away closes cleanly.
 */
export function CreateEventPopover({
  mode,
  anchor,
  initialDay,
  initialStartMin,
  initialEndMin,
  initialAllDay = false,
  streams,
  connected,
  onCreateTask,
  onCreated,
  onClose,
}: CreateEventPopoverProps) {
  const fallback = defaultSlot();
  const [title, setTitle] = useState("");
  const [day, setDay] = useState(initialDay);
  const [allDay, setAllDay] = useState(initialAllDay);
  const [start, setStart] = useState(hhmm(initialStartMin ?? fallback.start));
  const [end, setEnd] = useState(hhmm(initialEndMin ?? Math.min(1439, (initialStartMin ?? fallback.start) + 60)));
  // Preserve drag-through-midnight 24:00 (1440) until the user edits the native time input (which caps at 23:59).
  const [endAtMidnight, setEndAtMidnight] = useState(initialEndMin === 1440);
  const [stream, setStream] = useState("");
  const [notes, setNotes] = useState("");
  const [dest, setDest] = useState<"niyyah" | "google">("niyyah");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number }>(() => computePopoverPos(anchor, POPOVER_W, POPOVER_H, mode === "top-bar"));

  useLayoutEffect(() => {
    const el = box.current;
    const place = () => {
      const h = el?.offsetHeight ?? POPOVER_H;
      const w = el?.offsetWidth ?? POPOVER_W;
      setPos(computePopoverPos(anchor, w, h, mode === "top-bar"));
    };
    place();
    const ro = typeof ResizeObserver !== "undefined" && el ? new ResizeObserver(place) : null;
    if (ro && el) ro.observe(el);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [anchor, mode]);

  useEffect(() => {
    const away = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) onClose();
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener("mousedown", away);
    window.addEventListener("keydown", esc, true);
    return () => {
      document.removeEventListener("mousedown", away);
      window.removeEventListener("keydown", esc, true);
    };
  }, [onClose]);

  const toGoogle = dest === "google" && connected && !allDay;
  const dateValid = isIsoDate(day);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const clean = title.trim();
    if (!clean || busy) return;
    if (!dateValid) {
      setError("Pick a valid date.");
      return;
    }
    setError(null);

    let sMin: number | null = null;
    let eMin: number | null = null;
    if (!allDay) {
      sMin = toMin(start);
      eMin = endAtMidnight && end === "23:59" ? 1440 : toMin(end);
      if (sMin === null || eMin === null || eMin <= sMin) {
        setError("End time must be after start time.");
        return;
      }
    }

    setBusy(true);
    try {
      if (toGoogle) {
        if (clean.length > 200) throw new Error("A Google event title can be 200 characters at most.");
        await vaultApi.addEvent(day, { title: clean, start, end, location: null });
      } else {
        const ok = await onCreateTask({
          day,
          text: clean,
          ...(stream ? { stream } : {}),
          ...(notes.trim() ? { description: notes.trim() } : {}),
          ...(!allDay && sMin !== null && eMin !== null ? { start_min: sMin, end_min: eMin } : {}),
        });
        if (!ok) throw new Error("Could not save the event.");
      }
      onCreated(clean);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      ref={box}
      role="dialog"
      aria-label="Create event"
      data-testid={mode === "top-bar" ? "topbar-create-popover" : "grid-create-popover"}
      data-shortcut-help=""
      style={{ top: pos.top, left: pos.left }}
      className="fixed z-50 max-h-[calc(100vh-16px)] w-[min(21rem,calc(100vw-1rem))] overflow-y-auto border border-[var(--control-border)] bg-[var(--surface)] p-3.5 text-[var(--foreground)] shadow-xl"
    >
      <div className="mb-2.5 flex items-center justify-between gap-2 border-b border-[var(--border)] pb-2">
        <span className="mono inline-flex items-center gap-1.5 text-[var(--foreground)]">
          <CalendarPlus size={13} aria-hidden="true" className="text-[var(--accent)]" />
          New · {safeFormatDay(day)}
        </span>
        <button type="button" onClick={onClose} aria-label="Close create popover"
          className="grid h-6 w-6 place-items-center text-[var(--muted-foreground)] hover:bg-[var(--muted)] hover:text-[var(--foreground)]">
          <X size={14} aria-hidden="true" />
        </button>
      </div>

      <form onSubmit={submit} className="grid gap-2.5">
        <div>
          <input
            autoFocus
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Add title…"
            aria-label="Event title"
            maxLength={300}
            className="w-full border-0 border-b border-[var(--control-border)] bg-transparent py-1.5 font-serif text-base text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:border-[var(--accent)] focus:outline-none"
          />
        </div>

        <div className="grid grid-cols-2 gap-2">
          <label className="grid gap-1">
            <span className={LABEL}>Date</span>
            <input type="date" value={day} onChange={(e) => setDay(e.target.value)} aria-label="Date" className={`${INPUT} font-mono text-xs`} />
          </label>
          <div className="grid gap-1">
            <span className={LABEL}>Timing</span>
            <div role="group" aria-label="All day toggle" className="inline-flex h-8 w-full border border-[var(--control-border)]">
              <button type="button" aria-pressed={!allDay} onClick={() => setAllDay(false)} className={`${SEG} flex-1`}>Timed</button>
              <button type="button" aria-pressed={allDay} onClick={() => setAllDay(true)} className={`${SEG} flex-1 border-l border-[var(--control-border)]`}>All day</button>
            </div>
          </div>
        </div>

        {!allDay && (
          <div className="grid grid-cols-2 gap-2">
            <label className="grid gap-1">
              <span className={LABEL}>Start</span>
              <input type="time" value={start} onChange={(e) => setStart(e.target.value)} aria-label="Start time" className={`${INPUT} font-mono text-xs`} />
            </label>
            <label className="grid gap-1">
              <span className={LABEL}>End</span>
              <input type="time" value={end} onChange={(e) => { setEndAtMidnight(false); setEnd(e.target.value); }} aria-label="End time" className={`${INPUT} font-mono text-xs`} />
            </label>
          </div>
        )}

        {streams.length > 0 && !toGoogle && (
          <label className="grid gap-1">
            <span className={LABEL}>Stream</span>
            <select value={stream} onChange={(e) => setStream(e.target.value)} aria-label="Stream" className={INPUT}>
              <option value="">No stream</option>
              {streams.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
            </select>
          </label>
        )}

        {connected && !allDay && (
          <div className="grid gap-1">
            <span className={LABEL}>Destination</span>
            <div role="group" aria-label="Destination" className="inline-flex border border-[var(--control-border)]">
              <button type="button" aria-pressed={dest === "niyyah"} onClick={() => setDest("niyyah")} className={`${SEG} flex-1`}>Niyyah</button>
              <button type="button" aria-pressed={dest === "google"} onClick={() => setDest("google")} className={`${SEG} flex-1 border-l border-[var(--control-border)]`}>Google Calendar</button>
            </div>
          </div>
        )}

        {!toGoogle && (
          <label className="grid gap-1">
            <span className={LABEL}>Notes</span>
            <textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} maxLength={2000} placeholder="Notes (optional)" aria-label="Notes"
              className="w-full resize-none border border-[var(--control-border)] bg-[var(--background)] px-2.5 py-1.5 text-xs text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:border-[var(--accent)] focus:outline-none" />
          </label>
        )}

        {error && <p role="alert" className="text-xs text-[var(--destructive)]">{error}</p>}

        <div className="mt-1 flex items-center justify-end gap-2 border-t border-[var(--border)] pt-2.5">
          <button type="button" onClick={onClose} className="mono min-h-8 border border-[var(--control-border)] px-3 text-[var(--foreground)] hover:bg-[var(--muted)]">Cancel</button>
          <button type="submit" disabled={busy || !title.trim() || !dateValid}
            className="mono min-h-8 border border-[var(--foreground)] bg-[var(--foreground)] px-3.5 text-[var(--background)] hover:opacity-90 disabled:opacity-45">
            {busy ? "Saving…" : "Save"}
          </button>
        </div>
      </form>
    </div>
  );
}
