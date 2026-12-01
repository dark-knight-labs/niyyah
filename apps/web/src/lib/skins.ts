/** Skins and the pre-paint boot script. Kept out of the "use client" switch: a server component (the root layout) that imports a string from a client module gets a client reference, not the string. */
export const SKIN_KEY = "niy-skin";

/** The available skins. "paper" is the default and sets no attribute. Add one here and as a :root[data-skin] block in globals.css. */
export const SKINS = [
  { id: "paper", label: "Paper (current)" },
  { id: "admin", label: "Admin (blue-gray, IBM Plex)" },
  { id: "artcraft", label: "ArtCraft (blueprint, square)" },
  { id: "minimal", label: "Minimal (editorial mono)" },
  { id: "brutalist", label: "Brutalist (terminal, red)" },
  { id: "editorial", label: "Editorial (cream, serif)" },
  { id: "oled", label: "OLED (black, emerald)" },
  { id: "nextup", label: "Next Up (blue, system font)" },
] as const;

export type SkinId = (typeof SKINS)[number]["id"];
const IDS = SKINS.map((s) => s.id);

/** Runs before first paint: ?skin=<id> wins and is remembered; otherwise the remembered skin. */
export const SKIN_BOOT = `try{var ids=${JSON.stringify(IDS)},k="${SKIN_KEY}",q=new URLSearchParams(location.search).get("skin");if(q&&ids.indexOf(q)>=0)localStorage.setItem(k,q);var s=localStorage.getItem(k);if(s&&s!=="paper"&&ids.indexOf(s)>=0)document.documentElement.setAttribute("data-skin",s)}catch(e){}`;

