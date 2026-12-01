"use client";

import { useEffect, useState } from "react";
import { SKIN_KEY, SKINS, type SkinId } from "@/lib/skins";

export { SKINS };

/** Skin select for the account menu. The choice is remembered in localStorage and shown through the data-skin attribute. */
export function SkinSelect({ className = "" }: { className?: string }) {
  const [skin, setSkin] = useState<SkinId>("paper");
  useEffect(() => { setSkin((document.documentElement.getAttribute("data-skin") as SkinId | null) ?? "paper"); }, []);

  function pick(next: SkinId) {
    setSkin(next);
    if (next === "paper") document.documentElement.removeAttribute("data-skin");
    else document.documentElement.setAttribute("data-skin", next);
    try { localStorage.setItem(SKIN_KEY, next); } catch { /* private mode: the choice just does not stick */ }
  }

  return (
    <label role="none" className={`flex items-center justify-between gap-2 px-3 py-2 text-small ${className}`}>
      Skin
      <select value={skin} onChange={(e) => pick(e.target.value as SkinId)} aria-label="Skin" className="min-h-8 min-w-0 max-w-[8.5rem] border border-[var(--border)] bg-[var(--background)] px-1 text-xs text-[var(--foreground)]">
        {SKINS.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
      </select>
    </label>
  );
}
