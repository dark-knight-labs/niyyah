"use client";

import { Plus } from "lucide-react";
import { useState } from "react";
import { parseQuick, quickDay, type QuickParse } from "@/lib/items";
import { formatMinutes } from "@/lib/routine";
import { vaultApi } from "@/lib/vault-api";
import { StreamMeta } from "@/lib/streams";
import type { ItemCreate } from "@/lib/vault-types";
import { fmtDay } from "@/lib/week";

const INPUT = "min-h-9 min-w-0 rounded-none border border-[var(--control-border)] bg-[var(--surface)] px-3.5 text-small placeholder:text-[var(--muted-foreground)]";

/** The next half hour as HH:MM, for the new event's default start (capped so +1h stays on the same day). */
function nextHalfHour(): string {
  const now = new Date();
  const total = Math.min(22 * 60, (Math.floor((now.getHours() * 60 + now.getMinutes()) / 30) + 1) * 30);
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

function plusHour(hhmm: string): string {
  const hour = Math.min(23, Number(hhmm.slice(0, 2)) + 1);
  return `${String(hour).padStart(2, "0")}${hhmm.slice(2)}`;
}

/** Add an event to Google Calendar (primary) for `day`, from `start` to `end`; kept for any external caller. */
export function AddEventForm({ day, start: initial, end: initialEnd, onChanged, onCancel }: { day: string; start?: string; end?: string; onChanged: () => void; onCancel?: () => void }) {
  const [title, setTitle] = useState("");
  const [start, setStart] = useState(initial ?? nextHalfHour);
  const [end, setEnd] = useState(() => initialEnd ?? plusHour(initial ?? nextHalfHour()));
  const [location, setLocation] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await vaultApi.addEvent(day, { title: title.trim(), start, end, location: location.trim() || null });
      setTitle("");
      setLocation("");
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add the event.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} onKeyDown={(e) => { if (e.key === "Escape" && onCancel) { e.preventDefault(); onCancel(); } }} className="mt-2 flex flex-wrap gap-1.5" aria-label="Add event">
      <input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder={`New event · ${fmtDay(day, { weekday: "short", day: "numeric", month: "short" })}`} maxLength={200} aria-label="Event title" className={`${INPUT} min-w-[10rem] flex-1`} />
      <input type="time" value={start} onChange={(e) => setStart(e.target.value)} aria-label="Start time" className={`${INPUT} w-28`} />
      <input type="time" value={end} onChange={(e) => setEnd(e.target.value)} aria-label="End time" className={`${INPUT} w-28`} />
      <input value={location} onChange={(e) => setLocation(e.target.value)} placeholder="Location (optional)" maxLength={200} aria-label="Location" className={`${INPUT} min-w-[8rem] flex-1`} />
      <button type="submit" disabled={busy || !title.trim() || !start || !end} className="min-h-9 rounded-none bg-[var(--accent)] px-3.5 text-small font-bold text-[var(--accent-fg)] disabled:opacity-50">Add event</button>
      {onCancel && <button type="button" onClick={onCancel} className="min-h-9 border border-[var(--control-border)] px-3 text-small font-semibold text-[var(--muted-foreground)] hover:bg-[var(--muted)]">Cancel</button>}
      {error && <p role="alert" className="w-full text-xs text-[var(--destructive)]">{error}</p>}
    </form>
  );
}

export function ConnectButton() {
  const [error, setError] = useState<string | null>(null);

  async function connect() {
    setError(null);
    try {
      window.location.assign((await vaultApi.googleConnect()).url);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start the Google sign-in.");
    }
  }

  return (
    <div className="mt-2.5">
      <button type="button" onClick={connect} className="min-h-11 bg-[var(--accent)] px-4 text-small font-bold text-[var(--accent-fg)]">Connect Google Calendar</button>
      {error && <p role="alert" className="mt-2 text-xs text-[var(--destructive)]">{error}</p>}
    </div>
  );
}

/** "Meet", "Zoom" or "Teams" for a meeting link, else "call". */
export function meetingName(url: string): string {
  const host = new URL(url).hostname;
  if (host.endsWith("meet.google.com")) return "Meet";
  if (host.includes("zoom")) return "Zoom";
  if (host.includes("teams")) return "Teams";
  return "call";
}

/** What a quick-add line will make: day, time (or all day), tags and stream, and a word when a typed time was not understood. */
export function quickPreview(p: QuickParse, day: string, google = false): string {
  if (!p.title) return "Type a title. Add a day (fri, tomorrow), a time like 14:00-15:00, #tags.";
  const when = p.start !== null && p.end !== null ? `${formatMinutes(p.start)}–${formatMinutes(Math.min(1439, p.end))}` : "all day";
  const bits = [`→ ${fmtDay(day, { weekday: "short", day: "numeric", month: "short" })}`, when, ...(p.tags.length ? [p.tags.map((t) => `#${t}`).join(" ")] : []), ...(p.stream ? [`@${p.stream}`] : []), ...(google ? ["Google Calendar"] : [])];
  return `${bits.join(" · ")}${p.bad ? " · time not understood, added as all day" : ""}`;
}

/**
 * Top-Bar Quick Create: one sleek inline line directly in the Calendar top bar.
 * `#tag` words become tags; `14:00-15:00` or `14:00 45m` makes it timed (no time = all day);
 * `today`, `tomorrow` or a weekday of the shown week picks the day (none = focused day), and with a day, `@stream` sets the stream.
 * Preview, errors, and Google Calendar toggle float cleanly right below the input (never pushing the top bar height or rendering below the grid).
 */
export function QuickAdd({ focus, today, days, connected, streams, onCreate, onAdded, floating = true }: {
  focus: string; today: string; days: string[]; connected: boolean; streams: StreamMeta[]; onCreate: (item: ItemCreate) => Promise<boolean>; onAdded: () => void;
  floating?: boolean;
}) {
  const [title, setTitle] = useState("");
  const [google, setGoogle] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const parsed = parseQuick(title, streams);
  const day = quickDay(parsed, { today, days, focus });
  const timed = parsed.start !== null && parsed.end !== null;
  const toGoogle = google && timed && connected;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!parsed.title) return;
    setBusy(true);
    setError(null);
    try {
      if (toGoogle) {
        if (parsed.title.length > 200) throw new Error("A Google event title can be 200 characters at most.");
        await vaultApi.addEvent(day, { title: parsed.title, start: formatMinutes(parsed.start as number), end: formatMinutes(Math.min(1439, parsed.end as number)), location: null });
      } else {
        const when = timed ? { start_min: parsed.start as number, end_min: parsed.end as number } : {};
        if (!(await onCreate({ day, text: parsed.title, products: parsed.tags, stream: parsed.stream, ...when }))) throw new Error("Could not add the item.");
      }
      setTitle("");
      onAdded();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add it.");
    } finally {
      setBusy(false);
    }
  }

  const preview = quickPreview(parsed, day, toGoogle);
  const googleToggle = connected && timed && (
    <button type="button" aria-pressed={google} onClick={() => setGoogle(!google)} title="Make a Google Calendar event instead of a Niyyah item"
      className="min-h-8 shrink-0 justify-self-start whitespace-nowrap border border-[var(--control-border)] px-2 text-xs font-semibold text-[var(--muted-foreground)] aria-pressed:border-[var(--foreground)] aria-pressed:bg-[var(--foreground)] aria-pressed:text-[var(--background)]">Put in Google Calendar</button>
  );

  if (floating) {
    return (
      <form onSubmit={submit} className="relative flex w-full min-w-[10rem] max-w-[34rem] flex-1 items-center" aria-label="Add a task or event">
        <input
          id="quick-add-title"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Escape") e.currentTarget.blur(); }}
          maxLength={300}
          placeholder="Add event or task… e.g. Design review 14:00-15:00 @studio"
          aria-label="Add a task or event"
          aria-describedby="quick-add-preview"
          className="min-h-8 w-full border border-[var(--control-border)] bg-[var(--background)] pl-2.5 pr-9 text-small text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:border-[var(--accent)] focus:outline-none"
        />
        <button
          type="submit"
          disabled={busy || !parsed.title}
          aria-label="Add item"
          title="Add (Enter)"
          className="absolute right-1 top-1/2 grid h-6 min-w-6 -translate-y-1/2 place-items-center border border-[var(--control-border)] px-1 font-mono text-micro text-[var(--muted-foreground)] enabled:border-[var(--accent)] enabled:bg-[var(--accent)] enabled:text-[var(--accent-fg)] disabled:opacity-55"
        >
          ⏎
        </button>
        {(title.trim() || error) && (
          <div className="absolute left-0 top-full z-40 mt-1 grid w-[min(max(100%,22rem),calc(100vw-1rem))] gap-1.5 border border-[var(--control-border)] bg-[var(--surface)] p-2.5 shadow-xl">
            {title.trim() && <p id="quick-add-preview" aria-live="polite" title={preview} className={`font-mono text-micro ${parsed.bad ? "text-[var(--warn)]" : "text-[var(--muted-foreground)]"}`}>{preview}</p>}
            {error && <p role="alert" className="text-xs text-[var(--destructive)]">{error}</p>}
            {googleToggle}
          </div>
        )}
      </form>
    );
  }

  return (
    <form onSubmit={submit} className="flex min-w-[14rem] flex-1 items-start gap-1.5" aria-label="Add a task or event">
      <div className="relative min-w-0 flex-1">
        <input
          id="quick-add-title"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Escape") e.currentTarget.blur(); }}
          maxLength={300}
          placeholder="Add event or task… e.g. Design review 14:00-15:00 @studio"
          aria-label="Add a task or event"
          aria-describedby="quick-add-preview"
          className="min-h-8 w-full border border-[var(--control-border)] bg-[var(--background)] px-2.5 text-small text-[var(--foreground)] placeholder:text-[var(--muted-foreground)] focus:border-[var(--accent)] focus:outline-none"
        />
        {(title.trim() || error) && (
          <div className="absolute left-0 top-full z-40 mt-1 grid w-[min(max(100%,22rem),calc(100vw-1rem))] gap-1.5 border border-[var(--control-border)] bg-[var(--surface)] p-2.5 shadow-xl">
            {title.trim() && <p id="quick-add-preview" aria-live="polite" title={preview} className={`font-mono text-micro ${parsed.bad ? "text-[var(--warn)]" : "text-[var(--muted-foreground)]"}`}>{preview}</p>}
            {error && <p role="alert" className="text-xs text-[var(--destructive)]">{error}</p>}
            {googleToggle}
          </div>
        )}
      </div>
      <button type="submit" disabled={busy || !parsed.title} aria-label="Add item" className="inline-flex min-h-8 shrink-0 items-center gap-1 bg-[var(--accent)] px-3 text-xs font-bold text-[var(--accent-fg)] disabled:opacity-50"><Plus size={13} aria-hidden="true" />Add</button>
    </form>
  );
}
