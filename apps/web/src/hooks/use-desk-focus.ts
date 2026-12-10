"use client";

import { useCallback, useSyncExternalStore } from "react";

/**
 * Today's one focus item (the Desk's elevated card), kept on this device per day: `f` on a row, a star on the card or `!focus` in a capture.
 * localStorage only (no schema change); a new day starts with none.
 */
const EVENT = "niy-focus";
const key = (day: string) => `niy-focus:${day}`;

function subscribe(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener(EVENT, onChange);
  return () => { window.removeEventListener("storage", onChange); window.removeEventListener(EVENT, onChange); };
}

export function readFocus(day: string): number | null {
  try {
    const v = Number(localStorage.getItem(key(day)));
    return Number.isInteger(v) && v > 0 ? v : null;
  } catch { return null; }
}

export function writeFocus(day: string, id: number | null) {
  try {
    if (id === null) localStorage.removeItem(key(day));
    else localStorage.setItem(key(day), String(id));
  } catch { /* private mode: the focus lasts for this page */ }
  window.dispatchEvent(new Event(EVENT));
}

export function useDeskFocus(day: string | null): [number | null, (id: number | null) => void] {
  const value = useSyncExternalStore(subscribe, () => (day ? readFocus(day) : null), () => null);
  const set = useCallback((id: number | null) => { if (day) writeFocus(day, id); }, [day]);
  return [value, set];
}

/** Fired after any quick capture saves, so the Desk (or any list) can reload. */
export const CAPTURED_EVENT = "niy-captured";
