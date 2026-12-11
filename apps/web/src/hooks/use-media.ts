import { useSyncExternalStore } from "react";

/** Whether a media query matches, kept live; `server` is the answer before the window exists. */
export function useMedia(query: string, server = false): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const media = window.matchMedia(query);
      media.addEventListener("change", onChange);
      return () => media.removeEventListener("change", onChange);
    },
    () => window.matchMedia(query).matches,
    () => server,
  );
}

/** Below Tailwind's md (768px): the phone layouts. */
export const PHONE_QUERY = "(max-width: 767.98px)";
