"use client";

import { useEffect } from "react";
import { api } from "@/lib/api-client";
import { isAuthenticated } from "@/lib/auth";
import { resolveTheme, THEME_KEY } from "@/lib/theme";

interface ThemeSetting {
  theme: string;
}

function showTheme(theme: string) {
  document.documentElement.dataset.themePreference = theme;
  document.documentElement.setAttribute("data-theme", resolveTheme(theme, window.matchMedia("(prefers-color-scheme: dark)").matches));
}

function remember(theme: string | null) {
  try {
    if (theme) localStorage.setItem(THEME_KEY, theme);
    else localStorage.removeItem(THEME_KEY);
  } catch { /* private mode: the choice just does not stick */ }
}

/** Show an account's theme choice and keep it on this device, so the next load opens in it before /settings answers (THEME_BOOT). */
export function applyResolvedTheme(theme: string) {
  showTheme(theme);
  remember(theme);
}

/** Apply the saved choice once it is known, not a guess first: a saved "light" never flashes dark, "system" and "dark" follow after one read.
 * Signed-out pages have no saved choice and follow the system. A failed read keeps the page as THEME_BOOT left it (the remembered choice, light on a first visit). */
export function useTheme() {
  useEffect(() => {
    let cancelled = false;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const onSchemeChange = () => {
      if (document.documentElement.dataset.themePreference === "system") showTheme("system");
    };
    media.addEventListener("change", onSchemeChange);
    if (isAuthenticated()) {
      api.get<ThemeSetting>("/settings").then((settings) => {
        if (!cancelled) applyResolvedTheme(settings.theme);
      }).catch(() => { /* No saved choice to read: leave the page as it is. */ });
    } else {
      showTheme("system");
      remember(null);   // signed out: follow the system, and the next account does not open in this device's last choice
    }
    return () => {
      cancelled = true;
      media.removeEventListener("change", onSchemeChange);
    };
  }, []);
}
