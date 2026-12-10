/** Skins and the pre-paint boot script. Kept out of the "use client" switch: a server component (the root layout) that imports a string from a client module gets a client reference, not the string. */
export const SKIN_KEY = "niy-skin";

/**
 * The available skins. "damex" (editorial-ink-themes REV 5) is the default: the server renders `data-skin="damex"` on <html> and the boot
 * script keeps it unless the device remembers another skin. "paper" is the base token set and the only skin with no attribute.
 * Add one here and as a :root[data-skin] block in globals.css.
 */
export const SKINS = [
  { id: "damex", label: "Damex (warm paper, plum / night)" },
  { id: "paper", label: "Paper (classic teal)" },
  { id: "admin", label: "Admin (blue-gray, IBM Plex)" },
  { id: "artcraft", label: "ArtCraft (blueprint, square)" },
  { id: "minimal", label: "Minimal (editorial mono)" },
  { id: "brutalist", label: "Brutalist (terminal, red)" },
  { id: "editorial", label: "Editorial (cream, serif)" },
  { id: "oled", label: "OLED (black, emerald)" },
  { id: "nextup", label: "Next Up (blue, system font)" },
] as const;

export type SkinId = (typeof SKINS)[number]["id"];
export const DEFAULT_SKIN: SkinId = "damex";
const IDS = SKINS.map((s) => s.id);

/** The skin a page shows for a remembered value: a known skin, else the default. */
export function resolveSkin(stored: string | null | undefined): SkinId {
  return stored && (IDS as readonly string[]).includes(stored) ? (stored as SkinId) : DEFAULT_SKIN;
}

/** Show a skin on <html>: paper is the attribute-free base, every other skin (damex included) is a data-skin value. */
export function applySkin(root: { setAttribute(k: string, v: string): void; removeAttribute(k: string): void }, skin: SkinId) {
  if (skin === "paper") root.removeAttribute("data-skin");
  else root.setAttribute("data-skin", skin);
}

/** Runs before first paint: ?skin=<id> wins and is remembered; otherwise the remembered skin; otherwise the default (damex). */
export const SKIN_BOOT = `try{var ids=${JSON.stringify(IDS)},k="${SKIN_KEY}",d="${DEFAULT_SKIN}",h=document.documentElement,q=new URLSearchParams(location.search).get("skin");if(q&&ids.indexOf(q)>=0)localStorage.setItem(k,q);var s=localStorage.getItem(k);if(!s||ids.indexOf(s)<0)s=d;if(s==="paper")h.removeAttribute("data-skin");else h.setAttribute("data-skin",s)}catch(e){}`;
