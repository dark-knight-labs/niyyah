"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useAdvisor } from "@/hooks/use-advisor";
import { useAuth } from "@/hooks/use-auth";
import { useHotkeys } from "@/hooks/use-hotkeys";
import { useTheme } from "@/hooks/use-theme";
import { logout } from "@/lib/auth";
import { BlocksProvider } from "@/lib/blocks";
import {
  Activity,
  Archive,
  CalendarDays,
  MessageSquareText,
  Crosshair,
  ListChecks,
  LogOut,
  Network,
  Repeat,
  Settings,
} from "lucide-react";
import { SkinSelect } from "@/components/skin-switch";
import { ShortcutHelp } from "@/components/shortcut-help";
import { GlobalCapture } from "@/components/desk/global-capture";

/** Pages that own plain `n` (and the Map, which owns every plain key): the layout's capture keys stand back there. */
const OWN_N = ["/", "/calendar", "/plan"];

// Readable without signing in; every other page in this group requires a session.
const PUBLIC_PATHS = ["/"];

const nav = [
  { href: "/", label: "Focus", icon: Crosshair, key: "f" },
  { href: "/calendar", label: "Calendar", icon: CalendarDays, key: "c" },
  { href: "/plan", label: "Plan", icon: ListChecks, key: "p" },
  { href: "/habits", label: "Habits", icon: Repeat, key: "h" },
  { href: "/map", label: "Map", icon: Network, key: "m" },
  { href: "/progress", label: "Progress", icon: Activity, key: "r" },
  { href: "/advisor", label: "Advisor", icon: MessageSquareText, key: "i" },
  { href: "/stash", label: "Stash", icon: Archive, key: "a" },
];

/** Settings is in the account menu, not the nav, but "g s" still goes there. "g o" stays an alias for Focus. */
const HOTKEYS = [
  ...nav,
  { href: "/", label: "Focus", key: "o" },
  { href: "/settings", label: "Settings", key: "s" },
];

/** The ring-and-dot mark: the 24-hour ring with its gap, and the intention at the centre. */
function NiyyahMark() {
  return (
    <svg width="22" height="22" viewBox="0 0 28 28" fill="none" aria-hidden="true" className="shrink-0">
      <circle cx="14" cy="14" r="10" stroke="currentColor" strokeWidth="2.4" strokeDasharray="46 17" strokeLinecap="round" transform="rotate(-70 14 14)" />
      <circle cx="14" cy="14" r="3" fill="currentColor" />
    </svg>
  );
}

/** Account cell at the right end of the top bar; opens a small menu with the email, Settings and Sign out. */
function AccountMenu({ email }: { email: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);
  const item = "flex w-full items-center gap-2 px-3 py-2 text-left text-small hover:bg-[var(--muted)]";
  return (
    <div ref={ref} className="relative flex border-l border-[var(--border)]">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-haspopup="menu" aria-expanded={open} aria-label={`Account: ${email}`} title={email}
        className="flex items-center px-3 hover:bg-[var(--muted)]">
        <span className="grid h-6 w-6 place-items-center border border-[var(--rule)] bg-[var(--muted)] mono text-[var(--foreground)]">{email.slice(0, 1)}</span>
      </button>
      {open && (
        <div role="menu" className="absolute right-0 top-full z-40 w-52 border border-[var(--rule)] bg-[var(--surface)] shadow-xl">
          <p className="truncate border-b border-[var(--border)] px-3 py-2 text-xs text-[var(--muted-foreground)]">{email}</p>
          <Link href="/settings" role="menuitem" onClick={() => setOpen(false)} className={item}><Settings size={14} aria-hidden="true" />Settings</Link>
          <SkinSelect className="border-b border-[var(--border)]" />
          <button type="button" role="menuitem" onClick={logout} className={item}><LogOut size={14} aria-hidden="true" />Sign out</button>
        </div>
      )}
    </div>
  );
}

function Brand({ iconOnly = false }: { iconOnly?: boolean }) {
  return (
    <Link href="/" aria-label="Niyyah" className="flex items-center gap-2 border-r border-[var(--border)] px-3 text-[var(--accent)] xl:px-4">
      <NiyyahMark />
      <span className={`${iconOnly ? "hidden xl:inline " : ""}font-serif text-lg font-medium leading-none text-[var(--foreground)]`}>Niyyah</span>
    </Link>
  );
}

function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const isPublic = PUBLIC_PATHS.includes(pathname);
  const { user, loading } = useAuth(!isPublic);
  const router = useRouter();
  useTheme();
  // "g" then a letter goes to a page, like the hint on each tab says.
  const [help, setHelp] = useState(false);
  const [capture, setCapture] = useState(false);
  /** Quick capture opens from anywhere except over another dialog (the "?" sheet, an item panel, a menu). */
  const openCapture = () => { if (!document.querySelector("[role=dialog], [role=alertdialog], [role=menu]")) setCapture(true); };
  // PO-8: the Advisor tab shows unless the plugin clearly says off for this account (missing or denied); g i and /advisor still explain it.
  const advisor = useAdvisor(user ? String(user.id) : null);
  const tabs = advisor.tabShown ? nav : nav.filter((item) => item.href !== "/advisor");
  const onMap = pathname === "/map";
  const onCalendar = pathname === "/calendar";
  // "?" lists the keys, except on the Map, which has its own sheet on the same key.
  useHotkeys(user ? {
    ...Object.fromEntries(HOTKEYS.map((item) => [`g ${item.key}`, () => router.push(item.href)])),
    ...(onMap ? {} : { "?": () => setHelp(true), c: openCapture, "mod+k": openCapture }),
    ...(onMap || OWN_N.includes(pathname) ? {} : { n: openCapture }),
  } : {});

  const title = [...nav, { href: "/settings", label: "Settings" }].find((item) => item.href === pathname)?.label ?? "Niyyah";

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="w-6 h-6 border-2 border-[var(--accent)] border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (!user && isPublic) {
    return (
      <div className="min-h-screen">
        <header className="flex h-11 items-stretch border-b border-[var(--rule)] bg-[var(--background)]">
          <Brand />
          <span className="flex-1" />
          <Link href="/login" className="mono flex items-center border-l border-[var(--border)] bg-[var(--accent)] px-4 text-[var(--accent-fg)]">Sign in</Link>
        </header>
        <main className="px-4 py-4 sm:px-6">{children}</main>
      </div>
    );
  }

  if (!user) return null;

  return (
    <div className="min-h-screen">
      {/* z-30: above sticky calendar headers and all-day rows (z-20), so menus opened from the header paint on top. */}
      <header className="sticky top-0 z-30 flex h-11 items-stretch border-b border-[var(--rule)] bg-[var(--background)]">
        <Brand iconOnly />
        {/* Phones: the page title in place of the nav, which is at the bottom there. */}
        <p className="mono flex min-w-0 flex-1 items-center truncate px-3 text-[var(--foreground)] md:hidden" data-testid="page-title">{title}</p>
        <nav aria-label="Main" className="hidden shrink-0 md:flex">
          {tabs.map((item) => {
            const active = pathname === item.href;
            return (
              <Link key={item.href} href={item.href} aria-current={active ? "page" : undefined} title={`${item.label} (g ${item.key})`} aria-keyshortcuts={`g ${item.key}`}
                className={`mono flex items-center px-1.5 xl:px-3 ${active ? "text-[var(--foreground)] shadow-[inset_0_-2px_0_var(--accent)]" : "text-[var(--muted-foreground)] hover:bg-[var(--muted)] hover:text-[var(--foreground)]"}`}>
                {item.label}
              </Link>
            );
          })}
        </nav>
        {/* Pages put their compact controls here from md up (see PageSlot). Empty otherwise. */}
        <div id="page-slot" className="hidden min-w-0 flex-1 items-center justify-end md:flex" />
        <AccountMenu email={user.email} />
      </header>

      <main className={onCalendar
        ? "flex h-[calc(100vh-44px)] min-w-0 flex-col overflow-x-clip pb-12 md:pb-0"
        : "min-w-0 overflow-x-clip px-4 pb-24 pt-4 sm:px-6 md:pb-8"}>
        {children}
      </main>

      <nav aria-label="Main" className="fixed inset-x-0 bottom-0 z-20 flex overflow-x-auto border-t border-[var(--rule)] bg-[var(--background)] pb-[max(env(safe-area-inset-bottom),0px)] md:hidden">
        {tabs.map((item) => {
          const active = pathname === item.href;
          return (
            <Link key={item.href} href={item.href} aria-current={active ? "page" : undefined}
              className={`flex min-h-12 min-w-[2.75rem] flex-1 flex-col items-center justify-center gap-0.5 px-0.5 font-mono text-[9px] font-medium uppercase tracking-normal ${active ? "bg-[var(--accent)] text-[var(--accent-fg)]" : "text-[var(--muted-foreground)]"}`}>
              <item.icon size={16} aria-hidden="true" />
              {/* 8 tabs share 360px: 9px untracked mono fits the longest label (Calendar, Progress) in its own tab; below ~352px the bar scrolls. */}
              <span className="max-w-full truncate">{item.label}</span>
            </Link>
          );
        })}
      </nav>
      {pathname !== "/map" && <ShortcutHelp open={help} onOpenChange={setHelp} pathname={pathname} />}
      {!onMap && <GlobalCapture open={capture} onOpenChange={setCapture} />}
    </div>
  );
}

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <BlocksProvider>
      <AppShell>{children}</AppShell>
    </BlocksProvider>
  );
}
