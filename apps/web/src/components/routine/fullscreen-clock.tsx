"use client";

import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { RingGraphic, timedEvents } from "@/components/routine/ring-graphic";
import { useBlocks } from "@/lib/blocks";
import { duration, formatDuration } from "@/lib/ring";
import { formatMinutes, ResolvedDay } from "@/lib/routine";
import type { VaultEvent } from "@/lib/vault-types";

export interface FullScreenClockProps {
  day: ResolvedDay;
  nowMin: number;
  dateLabel?: string;
  events?: VaultEvent[];
  preview?: { big: string; lines: string[] };
  onClose: () => void;
}

/**
 * Full-viewport 24h prayer & routine clock with side-labelled blocks on landscape
 * (and a clean block schedule list below on portrait). Escape or Close dismisses it.
 */
export function FullScreenClock({ day, nowMin, dateLabel, events, preview, onClose }: FullScreenClockProps) {
  const blocks = useBlocks();
  const [hover, setHover] = useState<number | null>(null);
  const [hoverEvent, setHoverEvent] = useState<number | null>(null);
  const [at, setAt] = useState({ x: 0, y: 0 });
  const [portrait, setPortrait] = useState(false);
  const closeRef = useRef(onClose);
  const closeBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    closeRef.current = onClose;
  });

  useEffect(() => {
    const measure = () => setPortrait(window.innerHeight > window.innerWidth * 1.05);
    measure();
    window.addEventListener("resize", measure);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closeRef.current();
      }
    };
    window.addEventListener("keydown", onKey, true);
    closeBtnRef.current?.focus();
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("keydown", onKey, true);
    };
  }, []);

  const event = hoverEvent === null ? null : timedEvents(events)[hoverEvent];

  const overlay = (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Full screen clock"
      data-testid="fullscreen-clock"
      data-shortcut-help=""
      className="fixed inset-0 z-[60] flex flex-col overflow-y-auto bg-[var(--background)] p-4 text-[var(--foreground)]"
    >
      <div className="flex items-center justify-between gap-3">
        <span className="mono text-[var(--muted-foreground)]">
          {dateLabel ?? (preview ? preview.lines[0] : "")}
          {day.dayType ? ` · ${day.dayType}` : ""}
        </span>
        <button
          ref={closeBtnRef}
          type="button"
          onClick={onClose}
          aria-label="Close full screen clock"
          className="mono inline-flex min-h-9 items-center gap-1.5 border border-[var(--control-border)] bg-[var(--surface)] px-3 text-[var(--foreground)] hover:bg-[var(--muted)]"
        >
          <X size={14} aria-hidden="true" />
          Close
        </button>
      </div>

      {portrait ? (
        <div className="mx-auto mt-2 w-full max-w-[36rem]">
          <svg viewBox="0 0 760 700" className="mx-auto block h-auto w-full select-none font-clock" role="group" aria-label="24-hour routine ring">
            <RingGraphic
              day={day}
              nowMin={nowMin}
              cx={380}
              cy={350}
              r={240}
              t={42}
              height={700}
              nameSize={15}
              clockSize={72}
              labelSize={16}
              hover={hover}
              onHover={(i, p) => { setHover(i); if (p) setAt(p); }}
              prayers
              sideLabels={false}
              centre="block"
              idPrefix="fsp"
              events={events}
              noNow={!!preview}
              centreText={preview}
              hoverEvent={hoverEvent}
              onHoverEvent={(i, p) => { setHoverEvent(i); if (p) setAt(p); }}
            />
          </svg>
          <ul className="mx-auto mt-4 grid w-full max-w-md gap-3 pb-6">
            {day.blocks.map((b) => (
              <li key={`${b.block}-${b.startMin}`} className="border-l-4 pl-3" style={{ borderColor: blocks.color(b.block) }}>
                <p className="font-semibold">{blocks.label(b.block)}</p>
                <p className="font-mono text-xs tabular-nums text-[var(--muted-foreground)]">
                  {formatMinutes(b.startMin)} – {formatMinutes(b.endMin)} · {formatDuration(duration(b))}
                </p>
                <p className="text-small">{b.what}</p>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <svg viewBox="0 0 1240 800" className="m-auto block h-full max-h-[calc(100vh-5rem)] w-full select-none font-clock" role="group" aria-label="24-hour routine ring">
          <RingGraphic
            day={day}
            nowMin={nowMin}
            cx={620}
            cy={400}
            r={254}
            t={46}
            height={800}
            nameSize={14}
            clockSize={74}
            labelSize={15}
            hover={hover}
            onHover={(i, p) => { setHover(i); if (p) setAt(p); }}
            prayers
            sideLabels
            centre="block"
            idPrefix="fs"
            events={events}
            noNow={!!preview}
            centreText={preview}
            hoverEvent={hoverEvent}
            onHoverEvent={(i, p) => { setHoverEvent(i); if (p) setAt(p); }}
          />
        </svg>
      )}

      {event && event.start_min !== null && event.end_min !== null && (
        <div
          role="tooltip"
          className="pointer-events-none fixed z-[70] w-60 border border-[var(--control-border)] bg-[var(--surface)] px-3.5 py-3 text-small shadow-xl"
          style={{ left: Math.min(at.x + 14, (typeof window === "undefined" ? 9999 : window.innerWidth) - 256), top: at.y + 14 }}
        >
          <div className="flex items-start gap-2">
            <span className="mt-1.5 h-2 w-2 shrink-0" style={{ background: event.color ?? "var(--muted-foreground)" }} />
            <b className="flex-1 break-words text-sm">{event.title}</b>
            <span className="font-mono font-bold tabular-nums">{formatDuration(event.end_min - event.start_min)}</span>
          </div>
          <p className="mt-1 font-mono tabular-nums text-[var(--muted-foreground)]">{formatMinutes(event.start_min)} – {formatMinutes(event.end_min)}</p>
          <p className="mt-2 border-t border-[var(--border)] pt-2 text-[var(--muted-foreground)]">{event.calendar}{event.location ? ` · ${event.location}` : ""}</p>
        </div>
      )}
    </div>
  );

  return typeof document === "undefined" ? overlay : createPortal(overlay, document.body);
}
