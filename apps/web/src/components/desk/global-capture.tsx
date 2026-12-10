"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { useEffect, useRef, useState } from "react";
import { QuickCaptureBar } from "@/components/desk/quick-capture-bar";
import { useAuth } from "@/hooks/use-auth";
import type { CaptureStream } from "@/lib/quick-capture";
import { dateInTz } from "@/lib/routine";
import { calendarPrefs } from "@/lib/calendar-prefs";
import { resolveTz } from "@/lib/timezone";
import { vaultApi } from "@/lib/vault-api";

/** The streams `@name` may name and the user's today, read once when the capture first opens (and again on each open, quietly). */
function useCaptureContext(open: boolean): { streams: CaptureStream[]; today: string | null; weekStart: number | undefined } {
  const { user } = useAuth(false);
  const [streams, setStreams] = useState<CaptureStream[]>([]);
  const [tz, setTz] = useState<string | null>(null);
  const [weekStart, setWeekStart] = useState<number | undefined>(undefined);
  useEffect(() => {
    if (!open) return;
    let live = true;
    vaultApi.quarter().then((q) => { if (live) setStreams(q.streams.filter((s) => s.status !== "archived").map((s) => ({ id: s.stream, label: s.name }))); }).catch(() => undefined);
    vaultApi.schedule().then((s) => { if (live) { setTz(resolveTz(s.meta.tz, user?.timezone)); setWeekStart(calendarPrefs(s, user?.timezone).weekStart); } }).catch(() => { if (live) setTz(resolveTz(null, user?.timezone)); });
    return () => { live = false; };
  }, [open, user?.timezone]);
  return { streams, today: tz ? dateInTz(new Date(), tz) : null, weekStart };
}

const INPUT_ID = "global-capture-input";

/**
 * The quick capture from anywhere (c, n, Cmd/Ctrl+K; see the app layout): one line, live pills, Enter saves to Today unless the line
 * says otherwise, the dialog stays open for the next line. Esc on an empty line closes it.
 */
export function GlobalCapture({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { streams, today, weekStart } = useCaptureContext(open);
  const content = useRef<HTMLDivElement>(null);
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-[color-mix(in_srgb,var(--background)_55%,transparent)]" />
        <Dialog.Content data-shortcut-help="" data-testid="global-capture" aria-describedby={undefined}
          ref={content}
          // Esc with text in the line clears the line (QuickCaptureBar) and keeps the dialog; anywhere else (a picker, the close button) it closes.
          onEscapeKeyDown={(e) => {
            const el = document.activeElement;
            if (el instanceof HTMLInputElement && el.id === INPUT_ID && el.value.length > 0) e.preventDefault();
          }}
          // First open: the line is not there until today is known, so focus waits on the dialog itself (never the × button,
          // where a Space or Enter typed at once would close it); the input takes focus as it mounts (autoFocus).
          onOpenAutoFocus={(e) => { e.preventDefault(); (document.getElementById(INPUT_ID) ?? content.current)?.focus(); }}
          className="fixed left-1/2 top-[18vh] z-50 w-[min(42rem,calc(100vw-2rem))] -translate-x-1/2 border border-[var(--control-border)] bg-[var(--surface)] px-4 pb-4 pt-3 text-[var(--foreground)] shadow-xl outline-none">
          <div className="mb-1 flex items-center justify-between">
            <Dialog.Title className="mono text-[var(--muted-foreground)]">Quick capture</Dialog.Title>
            <Dialog.Close aria-label="Close" className="mono px-2 text-[var(--muted-foreground)] hover:text-[var(--foreground)]">×</Dialog.Close>
          </div>
          {today
            ? <QuickCaptureBar streams={streams} today={today} weekStart={weekStart} inputId={INPUT_ID} autoFocus onCancel={() => onOpenChange(false)} />
            : <p role="status" className="py-3 text-small text-[var(--muted-foreground)]">Loading…</p>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
