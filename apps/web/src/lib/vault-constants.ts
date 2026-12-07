/** Every known day mode, as a theme token: the hexes live in globals.css (light and dark), not here. */
export const MODE_COLORS: Record<string, string> = {
  full: "var(--mode-full)",
  yellow: "var(--mode-yellow)",
  compressed: "var(--mode-compressed)",
  minimal: "var(--mode-minimal)",
  off: "var(--mode-off)",
  ramadan: "var(--mode-ramadan)",
  fasting: "var(--mode-fasting)",
};

// Older vault notes (pre-taxonomy) used "green" as a synonym for "full" —
// the backend parser already falls back to the "full" star ceiling for any
// unrecognized mode, so the color should agree rather than falling back to
// a flat gray everywhere this vault's real history is rendered.
const MODE_ALIASES: Record<string, string> = { green: "full" };

const FALLBACK_MODE_COLOR = "var(--mode-unknown)";

// Single source of truth for "what color is this mode" — every widget that
// renders a mode (header badge, weekly bars, monthly heatmap, mode
// distribution) must call this instead of indexing MODE_COLORS directly,
// so the same mode always reads as the same color everywhere on the page.
export function resolveModeColor(mode: string): string {
  const canonical = MODE_ALIASES[mode] ?? mode;
  return MODE_COLORS[canonical] ?? FALLBACK_MODE_COLOR;
}
