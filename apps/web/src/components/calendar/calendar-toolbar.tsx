"use client";

import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Ellipsis,
  Minus,
  Moon,
  Plus,
  Sun,
} from "lucide-react";
import { type MouseEvent as ReactMouseEvent, ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { PHONE_QUERY, useMedia } from "@/hooks/use-media";
import {
  RING_INFO,
  RING_VARIANTS,
  RingVariant,
  SHADE_LABEL,
  SHADE_MODES,
  ShadeMode,
  ViewId,
  viewName,
  VIEWS,
} from "@/lib/calendar";
import { ZOOM_LEVELS, ZOOM_STEPS, zoomLabel } from "@/lib/calendar-layout";
import { vaultApi } from "@/lib/vault-api";
import type { GoogleStatusData } from "@/lib/vault-types";
import { fmtDay } from "@/lib/week";
import { MICRO } from "@/components/calendar/item-bits";
import type { PopoverAnchor } from "@/components/calendar/grid-popovers";

export const CHIP = "inline-flex min-h-8 items-center whitespace-nowrap border border-[var(--control-border)] bg-[var(--background)] px-2.5 text-xs font-semibold text-[var(--muted-foreground)] hover:bg-[var(--muted)] hover:text-[var(--foreground)] aria-pressed:border-[var(--foreground)] aria-pressed:bg-[var(--foreground)] aria-pressed:text-[var(--background)] disabled:opacity-40";
const SMALL = `${CHIP} min-h-7 px-2 text-micro`;
const PANEL = "absolute top-full z-40 mt-1 grid min-w-[13rem] gap-2.5 border border-[var(--control-border)] bg-[var(--surface)] p-2.5 shadow-xl";

/** "18–24 Oct", or "28 Oct – 3 Nov" across two months. */
export function rangeLabel(first: string, last: string): string {
  const month = (d: string) => fmtDay(d, { month: "short" });
  const day = (d: string) => fmtDay(d, { day: "numeric" });
  return month(first) === month(last)
    ? `${day(first)}–${day(last)} ${month(last)}`
    : `${day(first)} ${month(first)} – ${day(last)} ${month(last)}`;
}

/** A button that opens a small panel under it, kept inside the window; a click outside or Escape closes it. */
function Menu({
  label,
  summary,
  name,
  hint,
  children,
  align = "left",
  className = `${CHIP} gap-1`,
  chevron = true,
  panelClassName = "",
}: {
  label: ReactNode;
  summary?: string;
  name: string;
  hint?: string;
  children: ReactNode | ((close: () => void) => ReactNode);
  align?: "left" | "right";
  className?: string;
  chevron?: boolean;
  /** Extra classes for the open panel (the phone's … sheet is wider). */
  panelClassName?: string;
}) {
  const [open, setOpen] = useState(false);
  const [shift, setShift] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!open || !panel.current) return;
    const r = panel.current.getBoundingClientRect();
    const right = Math.min(0, window.innerWidth - 8 - r.right);
    setShift(r.left + right < 8 ? 8 - r.left : right);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); setOpen(false); } };
    document.addEventListener("mousedown", away);
    window.addEventListener("keydown", esc, true);
    return () => {
      document.removeEventListener("mousedown", away);
      window.removeEventListener("keydown", esc, true);
    };
  }, [open]);
  return (
    <div ref={box} className="relative shrink-0">
      <button
        type="button"
        onClick={() => { setShift(0); setOpen(!open); }}
        aria-expanded={open}
        aria-haspopup="true"
        aria-label={summary ? `${name}: ${summary}` : name}
        title={hint ? `${name} (${hint})` : undefined}
        className={className}
      >
        {label}
        {chevron && <ChevronDown size={12} aria-hidden="true" />}
      </button>
      {open && (
        <div
          ref={panel}
          role="group"
          aria-label={name}
          style={shift ? { transform: `translateX(${shift}px)` } : undefined}
          className={`${PANEL} ${align === "right" ? "right-0" : "left-0"} ${panelClassName}`}
        >
          {typeof children === "function" ? children(() => setOpen(false)) : children}
        </div>
      )}
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="grid gap-1" role="group" aria-label={title}>
      <span className={MICRO}>{title}</span>
      <div className="flex flex-wrap items-center gap-1">{children}</div>
    </div>
  );
}

/**
 * The calendar's state in one quiet control, shown only when something needs the owner: problems reading a calendar (with
 * Reconnect when consent expired), or Google Calendar not connected / not set up on the server.
 */
function CalendarStatus({ errors, google, compact, tiny = false }: { errors: string[]; google: GoogleStatusData | null; compact: boolean; /** Phone bar: the dot only (the name stays the button's label). */ tiny?: boolean }) {
  const [connectError, setConnectError] = useState<string | null>(null);
  const expired = errors.some((e) => e.includes("Reconnect"));
  const notConnected = !!google?.configured && !google.connected;
  const notSetUp = !!google && !google.configured;
  if (!errors.length && !notConnected && !notSetUp) return null;

  async function connect() {
    setConnectError(null);
    try { window.location.assign((await vaultApi.googleConnect()).url); } catch (err) { setConnectError(err instanceof Error ? err.message : "Could not start the Google sign-in."); }
  }
  const connectButton = (text: string) => (
    <button type="button" onClick={connect} className={`${CHIP} justify-self-start border-[var(--foreground)] text-[var(--foreground)]`}>{text}</button>
  );

  if (errors.length) {
    const summary = `${errors.length} problem${errors.length === 1 ? "" : "s"}`;
    return (
      <Menu
        name="Calendar"
        summary={summary}
        align="right"
        chevron={false}
        className="inline-flex min-h-8 shrink-0 items-center gap-1.5 whitespace-nowrap px-2 text-xs font-semibold text-[var(--destructive)] hover:bg-[var(--muted)]"
        label={<><span aria-hidden="true" className="h-[7px] w-[7px] shrink-0 rounded-full bg-[var(--destructive)]" />{tiny ? <span className="font-mono tabular-nums">{errors.length}</span> : compact ? <>Calendar <span className="font-mono tabular-nums">{errors.length}</span></> : `Calendar: ${summary}`}</>}
      >
        <div className="grid w-[min(28rem,80vw)] gap-2 text-xs">
          <ul role="alert" className="grid gap-1 text-[var(--destructive)]">{errors.map((e) => <li key={e}>{e}</li>)}</ul>
          {expired && connectButton("Reconnect")}
          {connectError && <p role="alert" className="text-[var(--destructive)]">{connectError}</p>}
        </div>
      </Menu>
    );
  }
  const summary = notConnected ? "not connected" : "not set up";
  return (
    <Menu
      name="Calendar"
      summary={summary}
      align="right"
      chevron={false}
      className="inline-flex min-h-8 shrink-0 items-center gap-1.5 whitespace-nowrap px-2 text-xs font-semibold text-[var(--warn)] hover:bg-[var(--warn-light)]"
      label={<><span aria-hidden="true" className="h-[7px] w-[7px] shrink-0 rounded-full bg-[var(--warn)]" />{!tiny && "Calendar"}</>}
    >
      <div className="grid w-[min(20rem,80vw)] gap-2 text-xs text-[var(--foreground)]">
        {notConnected
          ? <><p>Google Calendar is not connected. Connect it to see your events here and to add events from quick add.</p>{connectButton("Connect Google Calendar")}</>
          : <p>Google Calendar is not set up on the server yet. Events from Google show here once it is.</p>}
        {connectError && <p role="alert" className="text-[var(--destructive)]">{connectError}</p>}
      </div>
    </Menu>
  );
}

export interface CalendarBarProps {
  scope: "day" | "week";
  onScope: (s: "day" | "week") => void;
  view: ViewId;
  onView: (v: ViewId) => void;
  onStep: (n: number) => void;
  onToday: () => void;
  atToday: boolean;
  range: string;
  rangeLong: string;
  tags: [string, number][];
  tag: string | null;
  onTag: (t: string | null) => void;
  showDone: boolean;
  onShowDone: (v: boolean) => void;
  doneCount: number;
  variant: RingVariant;
  onVariant: (v: RingVariant) => void;
  showsRing: boolean;
  shade: ShadeMode;
  onShade: (m: ShadeMode) => void;
  collapseSleep: boolean;
  onToggleSleep: () => void;
  zoomPx: number;
  onZoomChange: (px: number) => void;
  onZoomStep: (delta: -1 | 1) => void;
  onOpenCreate: (anchor: PopoverAnchor) => void;
  errors: string[];
  google: GoogleStatusData | null;
  quickAdd: ReactNode;
}

/**
 * Full-page Google Calendar sticky top bar:
 * Today · ← / → · Range · Top-Bar Quick Create + "+ Create" · View switcher (Day | Week | Ring | Agenda) ·
 * Sleep toggle (Sleep hidden / 24h) · Zoom (- / level / +) · View options · Status.
 * Below md (a phone) it is one compact row instead: ‹ date › · View · + · … (Today, quick add, sleep, zoom, view options) · status.
 */
export function CalendarBar(p: CalendarBarProps) {
  const phone = useMedia(PHONE_QUERY);
  const views = VIEWS.filter((v) => v.scope === p.scope);
  const hasTags = p.tags.length > 0 || !!p.tag;
  const stepName = p.scope === "day" ? "day" : "week";
  const showsGrid = p.view === "week-grid" || p.view === "day-grid";
  const minZoom = ZOOM_STEPS[0];
  const maxZoom = ZOOM_STEPS[ZOOM_STEPS.length - 1];

  const isDayTab = p.view === "day-grid" || p.view === "day-ribbon";
  const isWeekTab = p.view === "week-grid" || p.view === "week-strips" || p.view === "week-blocks";
  const isRingTab = p.view === "day-ring";
  const isAgendaTab = p.view === "week-agenda" || p.view === "day-agenda";

  const sleepToggle = (
    <button
      type="button"
      data-testid="cal-sleep-toggle"
      aria-pressed={p.collapseSleep}
      aria-keyshortcuts="z"
      title={p.collapseSleep ? "Expand all 24 hours (z)" : "Collapse sleep hours (z)"}
      onClick={p.onToggleSleep}
      className={`${CHIP} gap-1.5`}
    >
      {p.collapseSleep ? (
        <>
          <Moon size={12} aria-hidden="true" />
          <span>Sleep hidden</span>
        </>
      ) : (
        <>
          <Sun size={12} aria-hidden="true" />
          <span>24h</span>
        </>
      )}
    </button>
  );
  const zoomGroup = (
    <span className="inline-flex shrink-0" role="group" aria-label="Zoom" data-testid="cal-zoom">
      <button
        type="button"
        onClick={() => p.onZoomStep(-1)}
        disabled={p.zoomPx <= minZoom}
        aria-label="Zoom out"
        title="Zoom out ([)"
        aria-keyshortcuts="["
        className={`${CHIP} px-1.5`}
      >
        <Minus size={13} aria-hidden="true" />
      </button>
      <Menu
        name="Zoom level"
        summary={zoomLabel(p.zoomPx)}
        align="right"
        chevron={false}
        className={`${CHIP} min-w-[4.75rem] justify-center border-x-0 px-2 font-mono text-micro`}
        label={<span data-testid="cal-zoom-label">{zoomLabel(p.zoomPx)}</span>}
      >
        {(close) => (
          <Section title="Grid density">
            {ZOOM_LEVELS.map((z) => (
              <button
                key={z.id}
                type="button"
                aria-pressed={p.zoomPx === z.pxPerHour}
                onClick={() => { p.onZoomChange(z.pxPerHour); close(); }}
                className={SMALL}
              >
                {z.label}
              </button>
            ))}
          </Section>
        )}
      </Menu>
      <button
        type="button"
        onClick={() => p.onZoomStep(1)}
        disabled={p.zoomPx >= maxZoom}
        aria-label="Zoom in"
        title="Zoom in (])"
        aria-keyshortcuts="]"
        className={`${CHIP} px-1.5`}
      >
        <Plus size={13} aria-hidden="true" />
      </button>
    </span>
  );
  const options = (close: () => void) => (
    <>
      <Section title={p.scope === "day" ? "Day views" : "Week views"}>
        {views.map((v) => (
          <button
            key={v.id}
            type="button"
            aria-pressed={p.view === v.id}
            aria-label={viewName(v.id)}
            data-view-button={v.id}
            onClick={() => { p.onView(v.id); close(); }}
            className={SMALL}
          >
            {v.label}
          </button>
        ))}
      </Section>
      <p className="text-micro text-[var(--muted-foreground)]">V next style, Shift+V previous, all eight.</p>
      {hasTags && (
        <Section title="Filter by tag">
          <button type="button" aria-pressed={!p.tag} onClick={() => p.onTag(null)} className={SMALL}>All</button>
          {(p.tag && !p.tags.some(([t]) => t === p.tag) ? [...p.tags, [p.tag, 0] as [string, number]] : p.tags).map(([t, n]) => (
            <button
              key={t}
              type="button"
              aria-pressed={p.tag === t}
              data-tag-filter={t}
              onClick={() => p.onTag(p.tag === t ? null : t)}
              aria-label={`#${t}, ${n} item${n === 1 ? "" : "s"}`}
              className={`${SMALL} font-mono`}
            >
              #{t} <span className="ml-1 opacity-70">{n}</span>
            </button>
          ))}
        </Section>
      )}
      {p.view === "week-grid" && (
        <Section title="Done tasks">
          <button
            type="button"
            onClick={() => p.onShowDone(!p.showDone)}
            aria-pressed={p.showDone}
            aria-keyshortcuts="Shift+D"
            title={`${p.showDone ? "Hide" : "Show"} done tasks (Shift+D)`}
            className={`${SMALL} gap-1.5`}
          >
            Show done <span className="font-mono tabular-nums">{p.doneCount}</span>
          </button>
        </Section>
      )}
      {p.view !== "week-grid" && (
        <Section title="Block colours">
          {SHADE_MODES.map((m) => (
            <button key={m} type="button" aria-pressed={p.shade === m} onClick={() => p.onShade(m)} className={SMALL}>
              {SHADE_LABEL[m]}
            </button>
          ))}
        </Section>
      )}
      {p.showsRing && (
        <Section title="Ring lanes">
          {RING_VARIANTS.map((v) => (
            <button
              key={v}
              type="button"
              aria-pressed={p.variant === v}
              onClick={() => p.onVariant(v)}
              title={`${RING_INFO[v][0]}: ${RING_INFO[v][1]}`}
              aria-label={`Ring lanes: ${RING_INFO[v][0]}`}
              className={SMALL}
            >
              {v === "base" ? "Today" : v}
            </button>
          ))}
        </Section>
      )}
    </>
  );
  const optionsSummary = p.tag ? `${viewName(p.view)}, tag #${p.tag}` : viewName(p.view);
  const tabName = isDayTab ? "Day" : isWeekTab ? "Week" : isRingTab ? "Ring" : isAgendaTab ? "Agenda" : viewName(p.view);
  const openCreate = (e: ReactMouseEvent<HTMLButtonElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    p.onOpenCreate({ x: r.left, y: r.top, width: r.width, height: r.height });
  };

  if (phone) {
    // PO-5: one compact row on a phone (‹ date › · view · + · …); Today, quick add, sleep and zoom live in the … sheet.
    const tabs: [string, boolean, () => void][] = [
      ["Day", isDayTab, () => p.onScope("day")],
      ["Week", isWeekTab, () => p.onScope("week")],
      ["Ring", isRingTab, () => p.onView("day-ring")],
      ["Agenda", isAgendaTab, () => p.onView(p.scope === "day" ? "day-agenda" : "week-agenda")],
    ];
    return (
      <div
        role="toolbar"
        aria-label="Calendar"
        data-cal-bar="page"
        data-cal-bar-phone=""
        className="sticky top-0 z-[28] flex items-center gap-1 border-b border-[var(--border)] bg-[var(--surface)] px-2 py-1.5"
      >
        <button type="button" onClick={() => p.onStep(-1)} aria-label={`Previous ${stepName}`} className={`${CHIP} px-1.5`}>
          <ChevronLeft size={15} aria-hidden="true" />
        </button>
        <h2
          className="mono min-w-0 flex-1 truncate text-center !text-[13px] !font-semibold text-[var(--foreground)]"
          aria-label={p.rangeLong}
          title={p.rangeLong}
          data-cal-range=""
        >
          {p.range}
        </h2>
        <button type="button" onClick={() => p.onStep(1)} aria-label={`Next ${stepName}`} className={`${CHIP} px-1.5`}>
          <ChevronRight size={15} aria-hidden="true" />
        </button>
        <Menu name="View" summary={tabName} align="right" className={`${CHIP} gap-1 px-2`} label={<span data-testid="cal-view-menu-label">{tabName}</span>}>
          {(close) => (
            <div className="grid gap-1" role="group" aria-label="Views">
              {tabs.map(([name, on, pick]) => (
                <button key={name} type="button" aria-pressed={on} onClick={() => { pick(); close(); }} className={`${CHIP} justify-start`}>
                  {name}
                </button>
              ))}
            </div>
          )}
        </Menu>
        <button
          type="button"
          data-testid="cal-create-btn"
          aria-label="Create"
          onClick={openCreate}
          className="inline-flex min-h-8 shrink-0 items-center border border-[var(--foreground)] bg-[var(--foreground)] px-2 text-[var(--background)] hover:opacity-90"
        >
          <Plus size={15} aria-hidden="true" />
        </button>
        <Menu
          name="View options"
          hint="V"
          summary={optionsSummary}
          align="right"
          chevron={false}
          className={`${CHIP} gap-1 px-1.5`}
          panelClassName="w-[min(24rem,calc(100vw-1rem))]"
          label={<Ellipsis size={15} aria-hidden="true" />}
        >
          {(close) => (
            <>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => { p.onToday(); close(); }}
                  disabled={p.atToday}
                  data-testid="cal-today-btn"
                  className={`${CHIP} text-[var(--foreground)]`}
                >
                  Today
                </button>
                {showsGrid && sleepToggle}
                {showsGrid && zoomGroup}
              </div>
              <div className="grid gap-1" role="group" aria-label="Quick add">
                <span className={MICRO}>Quick add</span>
                {p.quickAdd}
              </div>
              {options(close)}
            </>
          )}
        </Menu>
        <CalendarStatus errors={p.errors} google={p.google} compact tiny />
      </div>
    );
  }

  return (
    <div
      role="toolbar"
      aria-label="Calendar"
      data-cal-bar="page"
      className="sticky top-0 z-[28] flex flex-wrap items-center gap-x-2 gap-y-1.5 border-b border-[var(--border)] bg-[var(--surface)] px-3 py-1.5"
    >
      {/* Left: Today · Prev/Next · Date range */}
      <div className="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          onClick={p.onToday}
          aria-keyshortcuts="t"
          title="Back to today (t)"
          disabled={p.atToday}
          data-testid="cal-today-btn"
          className={`${CHIP} text-[var(--foreground)]`}
        >
          Today
        </button>
        <span className="inline-flex shrink-0" role="group" aria-label="Move">
          <button
            type="button"
            onClick={() => p.onStep(-1)}
            aria-label={`Previous ${stepName}`}
            title={`Previous ${stepName} (←)`}
            className={`${CHIP} px-1.5`}
          >
            <ChevronLeft size={15} aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => p.onStep(1)}
            aria-label={`Next ${stepName}`}
            title={`Next ${stepName} (→)`}
            className={`${CHIP} border-l-0 px-1.5`}
          >
            <ChevronRight size={15} aria-hidden="true" />
          </button>
        </span>
        <h2
          className="mono ml-0.5 min-w-0 shrink truncate !text-[13px] !font-semibold text-[var(--foreground)]"
          aria-label={p.rangeLong}
          title={p.rangeLong}
          data-cal-range=""
        >
          {p.range}
        </h2>
      </div>

      {/* Center: Top-Bar Quick Create input + "+ Create" button */}
      <div className="flex min-w-[14rem] flex-1 items-center gap-1.5">
        {p.quickAdd}
        <button
          type="button"
          data-testid="cal-create-btn"
          onClick={openCreate}
          className="mono inline-flex min-h-8 shrink-0 items-center gap-1 border border-[var(--foreground)] bg-[var(--foreground)] px-2.5 text-[var(--background)] hover:opacity-90"
        >
          <Plus size={13} aria-hidden="true" />
          <span>Create</span>
        </button>
      </div>

      {/* Right: View switcher · Sleep toggle · Zoom · View options · Status */}
      <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5">
        <span className="inline-flex shrink-0" role="group" aria-label="Scope" data-testid="cal-view-switcher">
          <button
            type="button"
            aria-pressed={isDayTab}
            onClick={() => p.onScope("day")}
            title="Day view (d)"
            aria-keyshortcuts="d"
            className={CHIP}
          >
            Day
          </button>
          <button
            type="button"
            aria-pressed={isWeekTab}
            onClick={() => p.onScope("week")}
            title="Week view (w)"
            aria-keyshortcuts="w"
            className={`${CHIP} border-l-0`}
          >
            Week
          </button>
          <button
            type="button"
            aria-pressed={isRingTab}
            onClick={() => p.onView("day-ring")}
            title="Ring view"
            className={`${CHIP} border-l-0`}
          >
            Ring
          </button>
          <button
            type="button"
            aria-pressed={isAgendaTab}
            onClick={() => p.onView(p.scope === "day" ? "day-agenda" : "week-agenda")}
            title="Agenda view"
            className={`${CHIP} border-l-0`}
          >
            Agenda
          </button>
        </span>

        {showsGrid && sleepToggle}

        {showsGrid && zoomGroup}

        <Menu
          name="View options"
          hint="V"
          summary={optionsSummary}
          align="right"
          chevron={false}
          className={`${CHIP} gap-1 px-1.5 ${p.tag ? "font-mono" : ""}`}
          label={<>{p.tag && <span className="max-w-[7rem] truncate">#{p.tag}</span>}<Ellipsis size={15} aria-hidden="true" /></>}
        >
          {(close) => options(close)}
        </Menu>

        <CalendarStatus errors={p.errors} google={p.google} compact />
      </div>
    </div>
  );
}
