"use client";

import { useEffect, useState } from "react";
import { applySkin, DEFAULT_SKIN, resolveSkin, SKIN_KEY, SKINS, type SkinId } from "@/lib/skins";

export { SKINS };

/** The skin <html> shows now: no attribute is paper (the base set), an attribute is that skin. */
export function currentSkin(): SkinId {
  const attr = document.documentElement.getAttribute("data-skin");
  return attr === null ? "paper" : resolveSkin(attr);
}

/** Show and remember a skin. */
export function pickSkin(next: SkinId) {
  applySkin(document.documentElement, next);
  try { localStorage.setItem(SKIN_KEY, next); } catch { /* private mode: the choice just does not stick */ }
}

/** Skin select for the account menu and Settings. The choice is remembered in localStorage and shown through the data-skin attribute. */
export function SkinSelect({ className = "" }: { className?: string }) {
  const [skin, setSkin] = useState<SkinId>(DEFAULT_SKIN);
  useEffect(() => { setSkin(currentSkin()); }, []);

  function pick(next: SkinId) {
    setSkin(next);
    pickSkin(next);
  }

  return (
    <label role="none" className={`flex items-center justify-between gap-2 px-3 py-2 text-small ${className}`}>
      Skin
      <select value={skin} onChange={(e) => pick(e.target.value as SkinId)} aria-label="Skin" className="min-h-8 min-w-0 max-w-[8.5rem] border border-[var(--control-border)] bg-[var(--background)] px-1 text-xs text-[var(--foreground)]">
        {SKINS.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
      </select>
    </label>
  );
}
