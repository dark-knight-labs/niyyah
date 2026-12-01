import { THEME_KEY } from "@/lib/theme";

/** Forget the signed-in session on this device: both tokens, and the theme remembered from that account's settings, so the next account
 * (or the same one after a hard load) does not open in a choice that was never theirs. */
export function clearSession() {
  localStorage.removeItem("access_token");
  localStorage.removeItem("refresh_token");
  try {
    localStorage.removeItem(THEME_KEY);
  } catch { /* private mode: nothing was remembered */ }
}
