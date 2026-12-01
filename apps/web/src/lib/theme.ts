export const THEME_KEY = "niy-theme";
const CHOICES = ["system", "light", "dark"];

/** The theme a saved choice shows: "system" follows the OS. */
export function resolveTheme(choice: string, prefersDark: boolean): "light" | "dark" {
  return choice === "system" ? (prefersDark ? "dark" : "light") : choice === "dark" ? "dark" : "light";
}

/** Runs in the head before first paint, from the choice this device last saw (the account's setting, remembered on load): the page opens in
 * its saved theme and not in light until /settings answers. Signed out follows the system. With no remembered choice (first visit on this
 * device) it leaves the page as it is; the hook applies the account's setting once read. Same pattern as SKIN_BOOT; the app sets no CSP. */
export const THEME_BOOT = `try{var c=localStorage.getItem("access_token")?localStorage.getItem("${THEME_KEY}"):"system";if(c&&${JSON.stringify(CHOICES)}.indexOf(c)>=0){var h=document.documentElement;h.dataset.themePreference=c;h.setAttribute("data-theme",c==="system"?(matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light"):c)}}catch(e){}`;
