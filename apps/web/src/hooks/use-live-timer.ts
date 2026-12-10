"use client";

import { useEffect, useState } from "react";

/**
 * Returns the current epoch ms and a `liveTick` flag.
 * When `active` is true (at least one rendered task has a running `timer_started_at`),
 * ticks once per second while the tab is visible and `prefers-reduced-motion` is NOT enabled.
 * Pauses cleanly when `document.hidden` and refreshes immediately on becoming visible again.
 */
export function useLiveTimer(active: boolean): { nowMs: number; liveTick: boolean } {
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
    if (!active) return;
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
      if (!reduced && !document.hidden) {
        id = setInterval(() => setNowMs(Date.now()), 1000);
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
  }, [active, reduced]);

  return { nowMs, liveTick: active && !reduced };
}
