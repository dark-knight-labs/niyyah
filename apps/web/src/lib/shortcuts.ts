/**
 * Every keyboard shortcut outside the Map, in one list. The "?" sheet reads its rows from here, and the test next to it
 * checks the rules that keep the bindings from shadowing each other. The Map has its own list (lib/map/commands.ts) and its own "?" sheet.
 *
 * `via` is how the page binds the key: "hotkeys" = the capture-phase `useHotkeys` hook (chords, Calendar, Progress),
 * "bubble" = a bubble-phase document listener (Focus, Plan), which runs after the layout's chords have claimed their second key.
 */
export type ShortcutScope = "Everywhere" | "Focus" | "Calendar" | "Plan" | "Progress";

export interface Shortcut {
  scope: ShortcutScope;
  /** What is pressed, as `useHotkeys` writes it: "d", "shift+d", "mod+k", "g f". Alternatives are separate entries. */
  combo: string;
  /** How the key is shown in the sheet. */
  show: string;
  label: string;
  via: "hotkeys" | "bubble";
}

export const SHORTCUTS: Shortcut[] = [
  { scope: "Everywhere", combo: "g f", show: "G then F", label: "Go to Focus (G then O also works)", via: "hotkeys" },
  { scope: "Everywhere", combo: "g o", show: "G then O", label: "Go to Focus", via: "hotkeys" },
  { scope: "Everywhere", combo: "g c", show: "G then C", label: "Go to Calendar", via: "hotkeys" },
  { scope: "Everywhere", combo: "g p", show: "G then P", label: "Go to Plan", via: "hotkeys" },
  { scope: "Everywhere", combo: "g h", show: "G then H", label: "Go to Habits", via: "hotkeys" },
  { scope: "Everywhere", combo: "g m", show: "G then M", label: "Go to Map", via: "hotkeys" },
  { scope: "Everywhere", combo: "g r", show: "G then R", label: "Go to Progress", via: "hotkeys" },
  { scope: "Everywhere", combo: "g i", show: "G then I", label: "Go to Advisor", via: "hotkeys" },
  { scope: "Everywhere", combo: "g a", show: "G then A", label: "Go to Stash", via: "hotkeys" },
  { scope: "Everywhere", combo: "g s", show: "G then S", label: "Go to Settings", via: "hotkeys" },
  { scope: "Everywhere", combo: "?", show: "?", label: "Show this list", via: "hotkeys" },
  { scope: "Everywhere", combo: "c", show: "C", label: "Quick capture (also N where the page has no N of its own)", via: "hotkeys" },
  { scope: "Everywhere", combo: "mod+k", show: "Ctrl/Cmd+K", label: "Quick capture", via: "hotkeys" },

  // Focus (/): bubble listener so the layout's g-chords always claim their second key first.
  { scope: "Focus", combo: "o", show: "O", label: "Open Niyyah Orbit", via: "bubble" },
  { scope: "Focus", combo: "j", show: "J / ↓", label: "Pick the next row", via: "bubble" },
  { scope: "Focus", combo: "k", show: "K / ↑", label: "Pick the previous row", via: "bubble" },
  { scope: "Focus", combo: "x", show: "X / Space", label: "Tick the picked row done (again to reopen)", via: "bubble" },
  { scope: "Focus", combo: "e", show: "E / Enter", label: "Edit the picked title (Enter saves, Esc cancels)", via: "bubble" },
  { scope: "Focus", combo: "f", show: "F", label: "Make the picked row the focus item, or clear it", via: "bubble" },
  { scope: "Focus", combo: "t", show: "T", label: "Move the picked row to today", via: "bubble" },
  { scope: "Focus", combo: "shift+t", show: "Shift+T", label: "Timebox the picked row into the next free slot today (Undo for 5 s)", via: "bubble" },
  { scope: "Focus", combo: "1", show: "1", label: "Defer the picked row to tomorrow", via: "bubble" },
  { scope: "Focus", combo: "w", show: "W", label: "Move the picked row to This week", via: "bubble" },
  { scope: "Focus", combo: "s", show: "S", label: "Move the picked row to Someday", via: "bubble" },
  { scope: "Focus", combo: "a", show: "A", label: "Archive the picked row (Undo for 5 s); nothing picked: open Stash", via: "bubble" },
  { scope: "Focus", combo: "Backspace", show: "Backspace", label: "Archive the picked row (Undo for 5 s)", via: "bubble" },
  { scope: "Focus", combo: "shift+Backspace", show: "Shift+Backspace", label: "Delete the picked row for good (Undo for 5 s)", via: "bubble" },
  { scope: "Focus", combo: "alt+ArrowUp", show: "Alt+↑", label: "Move the picked row up in today's order", via: "bubble" },
  { scope: "Focus", combo: "alt+ArrowDown", show: "Alt+↓", label: "Move the picked row down in today's order", via: "bubble" },
  { scope: "Focus", combo: "shift+a", show: "Shift+A", label: "Evening / weekly sweep: archive the wins, triage the rest", via: "bubble" },
  { scope: "Focus", combo: "shift+click", show: "Shift+Click", label: "Pick several rows for the batch bar (Archive, This week, Done)", via: "bubble" },
  { scope: "Focus", combo: "mod+z", show: "Ctrl/Cmd+Z", label: "Undo the last change", via: "bubble" },
  { scope: "Focus", combo: "n", show: "N", label: "Go to the capture line", via: "bubble" },
  { scope: "Focus", combo: "d", show: "D", label: "Open Calendar", via: "bubble" },
  { scope: "Focus", combo: "Escape", show: "Esc", label: "Leave Zen, then drop the pick", via: "bubble" },

  // Calendar (/calendar): none of its capture-phase single keys reuse a g-chord second key.
  { scope: "Calendar", combo: "d", show: "D", label: "Day view", via: "hotkeys" },
  { scope: "Calendar", combo: "w", show: "W", label: "Week view", via: "hotkeys" },
  { scope: "Calendar", combo: "shift+d", show: "Shift+D", label: "Show or hide done tasks", via: "hotkeys" },
  { scope: "Calendar", combo: "v", show: "V", label: "Next view style", via: "hotkeys" },
  { scope: "Calendar", combo: "shift+v", show: "Shift+V", label: "Previous view style", via: "hotkeys" },
  { scope: "Calendar", combo: "ArrowLeft", show: "← / ,", label: "Previous day or week", via: "hotkeys" },
  { scope: "Calendar", combo: "ArrowRight", show: "→ / .", label: "Next day or week", via: "hotkeys" },
  { scope: "Calendar", combo: "[", show: "[", label: "Zoom out", via: "hotkeys" },
  { scope: "Calendar", combo: "]", show: "]", label: "Zoom in", via: "hotkeys" },
  { scope: "Calendar", combo: "z", show: "Z", label: "Collapse or expand sleep hours", via: "hotkeys" },
  { scope: "Calendar", combo: "t", show: "T", label: "Back to today", via: "hotkeys" },
  { scope: "Calendar", combo: "n", show: "N / /", label: "New event or task in the top bar", via: "hotkeys" },
  { scope: "Calendar", combo: "/", show: "/", label: "Focus top-bar quick create", via: "hotkeys" },
  { scope: "Calendar", combo: "mod+z", show: "Ctrl/Cmd+Z", label: "Undo the last calendar change", via: "hotkeys" },
  { scope: "Calendar", combo: "Escape", show: "Esc", label: "Close the picked item or popover", via: "hotkeys" },

  { scope: "Plan", combo: "1", show: "1", label: "Pick the first task in Now", via: "bubble" },
  { scope: "Plan", combo: "2", show: "2", label: "Pick the first task in Next", via: "bubble" },
  { scope: "Plan", combo: "3", show: "3", label: "Pick the first task in Someday", via: "bubble" },
  { scope: "Plan", combo: "n", show: "N", label: "New task in the column last picked (Someday at first)", via: "bubble" },
  { scope: "Plan", combo: "/", show: "/", label: "Go to the capture line", via: "bubble" },
  { scope: "Plan", combo: "j", show: "J", label: "Pick the next task", via: "bubble" },
  { scope: "Plan", combo: "k", show: "K", label: "Pick the previous task", via: "bubble" },
  { scope: "Plan", combo: "x", show: "X", label: "Tick the picked task", via: "bubble" },
  { scope: "Plan", combo: "s", show: "S", label: "Make the picked task the small domino", via: "bubble" },

  { scope: "Progress", combo: "[", show: "[", label: "Previous week", via: "hotkeys" },
  { scope: "Progress", combo: "]", show: "]", label: "Next week", via: "hotkeys" },
  { scope: "Progress", combo: "t", show: "T", label: "This week", via: "hotkeys" },
];

/** The scope a page contributes to the sheet (next to Everywhere), from its path. */
export function scopeOfPath(pathname: string): ShortcutScope | null {
  if (pathname === "/") return "Focus";
  if (pathname === "/calendar") return "Calendar";
  if (pathname === "/plan") return "Plan";
  if (pathname === "/progress") return "Progress";
  return null;
}

/** Every scope a page shows after Everywhere. */
export function scopesOfPath(pathname: string): ShortcutScope[] {
  const one = scopeOfPath(pathname);
  return one ? [one] : [];
}

/** The rows the sheet shows on a page: Everywhere first, then the page's own. */
export function shortcutsFor(pathname: string): Shortcut[] {
  const scopes = scopesOfPath(pathname);
  return SHORTCUTS.filter((s) => s.scope === "Everywhere" || scopes.includes(s.scope));
}
