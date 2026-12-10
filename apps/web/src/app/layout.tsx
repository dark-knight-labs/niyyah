import type { Metadata, Viewport } from "next";
// Self-hosted fonts via fontsource (the CI build network cannot reach Google Fonts).
// Geist and Geist Mono are the interface and data faces; Fraunces is the display serif.
// Public Sans and JetBrains Mono stay only for the 24-hour clock and the Now card, whose look is fixed.
import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "@fontsource-variable/public-sans";
import "@fontsource/jetbrains-mono/500.css";
import "@fontsource/fraunces/300.css";
import "@fontsource/fraunces/400.css";
import "@fontsource/fraunces/500.css";
import "@fontsource/ibm-plex-sans/400.css";
import "@fontsource/ibm-plex-sans/500.css";
import "@fontsource/ibm-plex-sans/600.css";
import "@fontsource/ibm-plex-sans/700.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "@fontsource-variable/inter";
import "@fontsource-variable/archivo";
import "./globals.css";
import { DEFAULT_SKIN, SKIN_BOOT } from "@/lib/skins";
import { THEME_BOOT } from "@/lib/theme";

export const metadata: Metadata = {
  title: "Niyyah - Muslim Productivity",
  description: "Intentional living through Islamic principles",
};

/** The browser chrome follows Damex's paper: warm paper in light, the night pair's charcoal in dark. */
export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#FCFAFC" },
    { media: "(prefers-color-scheme: dark)", color: "#0E0F11" },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  // data-skin is rendered so the default skin paints with no script; SKIN_BOOT swaps it for a remembered skin before first paint.
  return (
    <html lang="en" data-skin={DEFAULT_SKIN} suppressHydrationWarning>
      <head><script dangerouslySetInnerHTML={{ __html: THEME_BOOT + SKIN_BOOT }} /></head>
      <body className="antialiased min-h-screen">{children}</body>
    </html>
  );
}
