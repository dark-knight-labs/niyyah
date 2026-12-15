"use client";

import { useEffect, useState } from "react";
import { CHIP, SettingsSection } from "@/components/settings/section";
import { currentSkin, pickSkin } from "@/components/skin-switch";
import { usePref } from "@/hooks/use-pref";
import { applyResolvedTheme } from "@/hooks/use-theme";
import { api } from "@/lib/api-client";
import {
  DEFAULT_MATRIX_VARIANT, MATRIX_VARIANTS, MATRIX_VARIANT_KEY, MATRIX_VARIANT_OPTIONS, type MatrixVariant,
} from "@/lib/onething-matrix";
import { DEFAULT_SKIN, SKINS, type SkinId } from "@/lib/skins";

const THEMES = ["system", "light", "dark"] as const;

/** Light, dark or follow the system (saved to the account), plus the skin and plan layout (kept on this device); all apply at once. */
export function AppearanceSection() {
  const [theme, setTheme] = useState<string | null>(null);
  const [skin, setSkin] = useState<SkinId>(DEFAULT_SKIN);
  const [matrixVariant, setMatrixVariant] = usePref<MatrixVariant>(MATRIX_VARIANT_KEY, DEFAULT_MATRIX_VARIANT, MATRIX_VARIANTS);
  useEffect(() => { api.get<{ theme: string }>("/settings").then((s) => setTheme(s.theme)).catch(() => setTheme("system")); }, []);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- read once from DOM/storage after mount (no SSR mismatch)
  useEffect(() => { setSkin(currentSkin()); }, []);

  async function pick(next: string) {
    setTheme(next);
    applyResolvedTheme(next);
    try {
      await api.patch("/settings", { theme: next });
    } catch {
      // the choice still applies on this device; it will save the next time
    }
  }

  return (
    <SettingsSection id="appearance" title="Appearance">
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Theme">
        {THEMES.map((t) => (
          <button key={t} type="button" className={CHIP} aria-pressed={theme === t} onClick={() => void pick(t)}>{t[0].toUpperCase() + t.slice(1)}</button>
        ))}
      </div>
      <div className="mt-3 flex flex-wrap gap-1.5" role="group" aria-label="Skin">
        {SKINS.map((s) => (
          <button key={s.id} type="button" className={CHIP} aria-pressed={skin === s.id} title={s.label}
            onClick={() => { setSkin(s.id); pickSkin(s.id); }}>{s.label.split(" (")[0]}</button>
        ))}
      </div>
      <div className="mt-3">
        <p className="mono mb-1.5 text-[10px] text-[var(--muted-foreground)]">Plan table layout</p>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Plan table layout">
          {MATRIX_VARIANT_OPTIONS.map((opt) => (
            <button key={opt.id} type="button" className={CHIP} aria-pressed={matrixVariant === opt.id} title={opt.hint}
              onClick={() => setMatrixVariant(opt.id)}>{opt.label}</button>
          ))}
        </div>
      </div>
    </SettingsSection>
  );
}
