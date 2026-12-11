"use client";

import { useEffect, useSyncExternalStore } from "react";
import { api } from "@/lib/api-client";
import { advisorApi, type Proposal } from "@/lib/advisor-api";
import { advisorStatus, advisorTabShown, type AdvisorState } from "@/lib/advisor";

/**
 * PO-8: one advisor probe per signed-in session, shared by the nav (show or hide the Advisor tab) and the Advisor page (panel or the
 * off-state card). The last clear answer is remembered on this device, so a server without the plugin never flashes the tab.
 */
const REMEMBER_KEY = "niy-advisor-state";

interface Snapshot {
  state: AdvisorState | "pending";
  list: Proposal[] | null;
  /** The last clear answer on this device (null before any). */
  remembered: AdvisorState | null;
}

const SERVER: Snapshot = { state: "pending", list: null, remembered: null };
let probedFor: string | null = null;
const listeners = new Set<() => void>();

function set(next: Snapshot) {
  snap = next;
  for (const f of listeners) f();
}

function remembered(): AdvisorState | null {
  try {
    const v = localStorage.getItem(REMEMBER_KEY);
    return v === "on" || v === "missing" || v === "denied" ? v : null;
  } catch { return null; }
}

let snap: Snapshot = typeof window === "undefined" ? SERVER : { ...SERVER, remembered: remembered() };

/** Start (or reuse) the probe for this session; `key` changes with the signed-in user. */
function start(key: string) {
  if (probedFor === key) return;
  probedFor = key;
  set({ state: "pending", list: null, remembered: remembered() });
  void advisorStatus({ plugins: () => api.get<{ name: string }[]>("/plugins"), proposals: advisorApi.proposals }).then((r) => {
    if (probedFor !== key) return;
    if (r.state !== "unknown") { try { localStorage.setItem(REMEMBER_KEY, r.state); } catch { /* private mode */ } }
    set({ state: r.state, list: r.list, remembered: r.state === "unknown" ? snap.remembered : r.state });
  });
}

/** The panel's own refreshes (after an ask or a decision) keep the shared list current. */
export function setAdvisorList(list: Proposal[]) {
  set({ ...snap, state: "on", list });
}

export function useAdvisor(key: string | null): Snapshot & { tabShown: boolean } {
  useEffect(() => { if (key) start(key); }, [key]);
  const s = useSyncExternalStore(
    (f) => { listeners.add(f); return () => { listeners.delete(f); }; },
    () => snap,
    () => SERVER,
  );
  return { ...s, tabShown: advisorTabShown(s.state, s.remembered) };
}
