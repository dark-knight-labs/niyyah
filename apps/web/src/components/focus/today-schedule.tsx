"use client";

import { Moon, Plus } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { DayGrid } from "@/components/calendar/day-grid";
import { CreateEventPopover, type PopoverAnchor } from "@/components/calendar/grid-popovers";
import { ItemPanel } from "@/components/calendar/item-panel";
import { useCalendarPins } from "@/components/routine/week-calendar";
import { useBlocks } from "@/lib/blocks";
import { blockColours, dayBands, type CalDay } from "@/lib/calendar";
import { DEFAULT_ZOOM_PX, stepZoom } from "@/lib/calendar-layout";
import type { VaultScheduleData } from "@/lib/routine";
import type { StreamMeta } from "@/lib/streams";
import { vaultApi } from "@/lib/vault-api";
import type { ItemData, ItemPatch } from "@/lib/vault-types";
import { fmtDay } from "@/lib/week";

export interface Inspection { item: ItemData; anchor: PopoverAnchor | null }

const tool = "grid h-8 w-8 shrink-0 place-items-center border border-[var(--control-border)] hover:bg-[var(--muted)]";

export function TodaySchedule({ cd, ready, schedule, streams, known, picked, onPick, onToggle, onMove, onChanged }: {
  cd: CalDay; ready: boolean; schedule: VaultScheduleData; streams: StreamMeta[]; known: ReadonlySet<string>;
  picked: string | null;
  onPick: (i: ItemData, anchor: PopoverAnchor | null) => void;
  onToggle: (i: ItemData) => void;
  onMove: (i: ItemData, start: number, end: number) => void;
  onChanged: () => void;
}) {
  const blocks = useBlocks();
  const [collapse, setCollapse] = useState(true);
  const [zoom, setZoom] = useState(DEFAULT_ZOOM_PX);
  const [connected, setConnected] = useState(false);
  const [draft, setDraft] = useState<{ mode: "grid" | "top-bar"; anchor: PopoverAnchor; startMin?: number; endMin?: number } | null>(null);
  useEffect(() => {
    let live = true;
    vaultApi.googleStatus().then(s => { if (live) setConnected(s.connected); }).catch(() => {});
    return () => { live = false; };
  }, []);
  const bands = useMemo(() => dayBands(schedule, cd.iso, known).map(b => ({ ...b, name: blocks.label(b.block),
    sleep: b.block === "sleep" || blocks.label(b.block).toLowerCase() === "sleep" })), [schedule, cd.iso, known, blocks]);
  const colours = useMemo(() => blockColours(cd.day?.blocks ?? [], blocks.color, "shade"), [cd.day, blocks]);
  return <>
    <header className="flex items-center justify-between gap-2 px-3 py-2.5">
      <div><h2 className="eyebrow">Today · Schedule</h2><p className="mt-0.5 text-sm font-semibold">{fmtDay(cd.iso, { weekday: "short", day: "numeric", month: "short" })}</p></div>
      <div className="flex items-center gap-1.5">
        <Link href="/calendar" className="mr-1 text-xs text-[var(--accent)] hover:underline">Full calendar →</Link>
        <button type="button" className={tool} aria-label={collapse ? "Expand sleep" : "Collapse sleep"} title={collapse ? "Expand sleep" : "Collapse sleep"} aria-pressed={collapse} onClick={() => setCollapse(!collapse)}><Moon size={14} /></button>
        <button type="button" className={tool} aria-label="Create schedule item" title="Create schedule item" onClick={e => {
          const r = e.currentTarget.getBoundingClientRect();
          setDraft({ mode: "top-bar", anchor: { x: r.x, y: r.y, height: r.height, width: r.width } });
        }}><Plus size={16} /></button>
      </div>
    </header>
    <DayGrid cd={cd} ready={ready} bands={bands} colours={colours} streams={streams}
      collapseSleep={collapse} onToggleSleep={() => setCollapse(!collapse)} zoomPx={zoom} onZoomStep={d => setZoom(z => stepZoom(z, d))}
      onCreateSlot={slot => setDraft({ mode: "grid", ...slot })} onPickAnchor={onPick} onMoveItem={onMove}
      onResizeItem={(i, end) => onMove(i, i.start_min!, end)}
      h={{ picked, onToggle, onPick: i => onPick(i, null), dimmed: () => false,
        colourOf: i => i.kind === "task" ? streams.find(s => s.id === i.stream)?.color ?? "var(--accent)" : i.color ?? "var(--muted-foreground)" }} />
    {draft && <CreateEventPopover mode={draft.mode} anchor={draft.anchor} initialDay={cd.iso} initialStartMin={draft.startMin} initialEndMin={draft.endMin}
      connected={connected} streams={streams} onClose={() => setDraft(null)} onCreateTask={async body => { await vaultApi.addItem(body); return true; }} onCreated={onChanged} />}
  </>;
}

/** Reuse calendar inspector editing and pin controls. The desk owns the selected record across all panes. */
export function FocusInspector({ selection, today, tz, streams, onClose, onChanged, onArchive, onPatch }: {
  selection: Inspection; today: string; tz: string; streams: StreamMeta[]; onClose: () => void; onChanged: () => void;
  onArchive: (i: ItemData) => void; onPatch: (i: ItemData, patch: ItemPatch) => Promise<boolean>;
}) {
  const pins = useCalendarPins();
  const [problem, setProblem] = useState<string | null>(null);
  return <ItemPanel week={{ ...pins, today, days: [today], selected: selection.item, setPicked: onClose, items: {
    patch: onPatch,
    move: (i, _from, day) => onPatch(i, { day }),
    refetch: onChanged,
    problem,
    annotate: async (i, fields) => {
      setProblem(null);
      try {
        await vaultApi.annotate({ key: i.key!, title: i.title, day: i.day ?? today, calendar: i.calendar ?? undefined, ...fields });
        return true;
      } catch (err) {
        setProblem(err instanceof Error ? err.message : "Could not save event");
        return false;
      }
    },
  } }} streams={streams} tz={tz} anchor={selection.anchor} onArchive={onArchive} onChanged={onChanged}
    onMoveDay={async (i, _from, day) => { await onPatch(i, { day, ...(i.all_day ? {} : { start_min: i.start_min, end_min: i.end_min }) }); }} />;
}
