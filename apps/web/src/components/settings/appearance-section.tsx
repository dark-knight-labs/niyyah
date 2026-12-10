"use client";

import { useEffect, useState } from "react";
import { CHIP, SettingsSection } from "@/components/settings/section";
import { currentSkin, pickSkin } from "@/components/skin-switch";
import { applyResolvedTheme } from "@/hooks/use-theme";
import { api } from "@/lib/api-client";
import { DEFAULT_SKIN, SKINS, type SkinId } from "@/lib/skins";

const THEMES = ["system", "light", "dark"] as const;

/** Light, dark or follow the system (saved to the account), and the skin (kept on this device); both apply at once. */
export function AppearanceSection() {
  const [theme, setTheme] = useState<string | null>(null);
  const [skin, setSkin] = useState<SkinId>(DEFAULT_SKIN);
  useEffect(() => { api.get<{ theme: string }>("/settings").then((s) => setTheme(s.theme)).catch(() => setTheme("system")); }, []);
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
    </SettingsSection>
  );
}
