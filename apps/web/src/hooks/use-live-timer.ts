"use client";

import { useEffect, useState } from "react";

/**
 * Returns the current epoch ms and a `liveTick` flag.
 * - When `active` is true (at least one rendered task has a running `timer_started_at`):
 *   ticks once per second while visible and `prefers-reduced-motion` is NOT enabled.
 * - When `!active && watchDeadlines` is true (tasks have `deadline_at` but no running timer):
 *   ticks gently every 60 seconds while visible so passing deadlines flip to overdue cleanly.
 * Pauses cleanly when `document.hidden` and refreshes immediately on becoming visible again.
 */
export function useLiveTimer(active: boolean, watchDeadlines = false): { nowMs: number; liveTick: boolean } {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [reduced, setReduced] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setReduced(mq.matches);
    sync();
    mq.addEventListener?.("change", sync);
    return () => mq.removeEventListener?.("change", sync);
  }, []);

  useEffect(() => {
    if (!active && !watchDeadlines) return;
    let id: ReturnType<typeof setInterval> | null = null;
    const stop = () => {
      if (id !== null) {
        clearInterval(id);
        id = null;
      }
    };
    const start = () => {
      stop();
      setNowMs(Date.now());
      if (document.hidden) return;
      if (active && !reduced) {
        id = setInterval(() => setNowMs(Date.now()), 1000);
      } else if (watchDeadlines) {
        id = setInterval(() => setNowMs(Date.now()), 60_000);
      }
    };
    start();
    const onVisibility = () => {
      if (document.hidden) stop();
      else start();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [active, watchDeadlines, reduced]);

  return { nowMs, liveTick: active && !reduced };
}
