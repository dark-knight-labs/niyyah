"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

export const UNDO_MS = 5000;

export interface Undo {
  /** The toast's text while one is up; null otherwise. */
  label: string | null;
  active: boolean;
  /** Show a toast for 5 s that can put the last change back. A newer change replaces it. */
  show: (label: string, revert: () => Promise<void>) => void;
  /** Put it back now (the button, Cmd/Ctrl+Z). */
  run: () => Promise<void>;
  dismiss: () => void;
  error: string | null;
}

export function useUndo(): Undo {
  const [label, setLabel] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const revert = useRef<(() => Promise<void>) | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const dismiss = useCallback(() => { clearTimeout(timer.current); revert.current = null; setLabel(null); }, []);
  const show = useCallback((text: string, back: () => Promise<void>) => {
    clearTimeout(timer.current);
    revert.current = back;
    setError(null);
    setLabel(text);
    timer.current = setTimeout(() => { revert.current = null; setLabel(null); }, UNDO_MS);
  }, []);
  const run = useCallback(async () => {
    const back = revert.current;
    if (!back) return;
    dismiss();
    try {
      await back();
    } catch (err) {
      setError(err instanceof Error && err.message ? `Could not undo: ${err.message}` : "Could not undo");
      timer.current = setTimeout(() => setError(null), UNDO_MS);
    }
  }, [dismiss]);
  useEffect(() => () => clearTimeout(timer.current), []);
  return useMemo(() => ({ label, active: label !== null, show, run, dismiss, error }), [label, show, run, dismiss, error]);
}

/** A quiet bar at the bottom: what just happened, and Undo (Cmd/Ctrl+Z) for 5 seconds. */
export function UndoToast({ undo }: { undo: Undo }) {
  if (!undo.label && !undo.error) return null;
  return (
    <div role="status" aria-live="polite" data-testid="undo-toast"
      className="fixed inset-x-3 bottom-20 z-40 mx-auto flex max-w-md items-center gap-3 border border-[var(--control-border)] bg-[var(--foreground)] px-3.5 py-2 text-small text-[var(--background)] shadow-lg md:bottom-6">
      <span className="min-w-0 flex-1 truncate">{undo.error ?? undo.label}</span>
      {undo.label && (
        <button type="button" onClick={() => void undo.run()} className="mono shrink-0 underline-offset-4 hover:underline">Undo <kbd className="opacity-80">⌘Z</kbd></button>
      )}
    </div>
  );
}
