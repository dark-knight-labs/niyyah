"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { type RefObject, useEffect, useRef, useState } from "react";
import { RingGraphic, timedEvents } from "@/components/routine/ring-graphic";
import { useBlocks } from "@/lib/blocks";
import { duration, formatDuration } from "@/lib/ring";
import { formatMinutes, ResolvedDay } from "@/lib/routine";
import type { VaultEvent } from "@/lib/vault-types";

export interface FullScreenClockProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  openerRef?: RefObject<HTMLButtonElement | null>;
  day: ResolvedDay;
  nowMin: number;
  dateLabel?: string;
  events?: VaultEvent[];
  preview?: { big: string; lines: string[] };
}

/**
 * Full-viewport 24h prayer & routine clock inside a Radix Dialog so focus stays strictly trapped
 * inside the modal, Escape dismisses cleanly, and focus returns to the opener button on close.
 */
export function FullScreenClock({ open, onOpenChange, openerRef, day, nowMin, dateLabel, events, preview }: FullScreenClockProps) {
  const blocks = useBlocks();
  const [hover, setHover] = useState<number | null>(null);
  const [hoverEvent, setHoverEvent] = useState<number | null>(null);
  const [at, setAt] = useState({ x: 0, y: 0 });
  const [portrait, setPortrait] = useState(false);
  const closeBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const measure = () => setPortrait(window.innerHeight > window.innerWidth * 1.05);
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [open]);

  const event = hoverEvent === null ? null : timedEvents(events)[hoverEvent];

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[59] bg-[var(--background)]" />
        <Dialog.Content
          aria-describedby={undefined}
          data-testid="fullscreen-clock"
          data-shortcut-help=""
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            closeBtnRef.current?.focus();
          }}
          onCloseAutoFocus={(e) => {
            if (openerRef?.current) {
              e.preventDefault();
              openerRef.current.focus();
            }
          }}
          className="fixed inset-0 z-[60] flex flex-col overflow-y-auto bg-[var(--background)] p-4 text-[var(--foreground)] outline-none"
        >
          <Dialog.Title className="sr-only">Full screen clock</Dialog.Title>
          <div className="flex items-center justify-between gap-3">
            <span className="mono text-[var(--muted-foreground)]">
              {dateLabel ?? (preview ? preview.lines[0] : "")}
              {day.dayType ? ` · ${day.dayType}` : ""}
            </span>
            <Dialog.Close asChild>
              <button
                ref={closeBtnRef}
                type="button"
                aria-label="Close full screen clock"
                className="mono inline-flex min-h-9 items-center gap-1.5 border border-[var(--control-border)] bg-[var(--surface)] px-3 text-[var(--foreground)] hover:bg-[var(--muted)]"
              >
                <X size={14} aria-hidden="true" />
                Close
              </button>
            </Dialog.Close>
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
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
