"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { computePopoverPos, type PopoverAnchor } from "@/components/calendar/grid-popovers";
import { ItemCard } from "@/components/routine/item-card";
import { pinOf, Week } from "@/components/routine/week-calendar";
import { itemRef } from "@/lib/items";
import { StreamMeta } from "@/lib/streams";
import type { ItemData } from "@/lib/vault-types";

const PANEL_W = 368;
const PANEL_H = 510;

/**
 * The picked item's Event Inspector / Quick-Edit Popover:
 * - On desktop (lg+): floats cleanly right beside the clicked item (clamped inside viewport so it never clips).
 * - On narrow/mobile screens: opens as a clean bottom sheet above the tab bar.
 * Clicking outside (except on another calendar item) or pressing Esc closes it.
 */
export function ItemPanel({
  week,
  streams,
  anchor,
  onChanged,
  onArchive,
  onDuplicate,
  onDelete,
}: {
  week: Week;
  streams: StreamMeta[];
  anchor?: PopoverAnchor | null;
  onChanged?: () => void;
  onArchive?: (item: ItemData) => Promise<void> | void;
  onDuplicate?: (item: ItemData) => Promise<void> | void;
  onDelete?: (item: ItemData) => Promise<void> | void;
}) {
  const sel = week.selected;
  const ref = useRef<HTMLElement>(null);
  const [desktop, setDesktop] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: 98, left: 16 });

  useLayoutEffect(() => {
    if (!sel) return;
    const place = () => {
      const wide = window.matchMedia("(min-width: 1024px)").matches;
      setDesktop(wide);
      if (wide) {
        const h = Math.min(PANEL_H, ref.current?.offsetHeight || PANEL_H);
        setPos(computePopoverPos(anchor ?? null, PANEL_W, h, false));
      }
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [sel, anchor]);

  useEffect(() => {
    if (!sel) return;
    const away = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target || ref.current?.contains(target)) return;
      // Clicking another calendar item switches the inspector instead of fighting with it.
      if (target.closest("[data-item], [data-cal-item], [data-allday-list], [data-allday-count], [data-important-pill]")) return;
      week.setPicked(null);
    };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [sel, week]);

  if (!sel) return null;
  return (
    <aside
      ref={ref}
      aria-label="Item panel"
      data-testid="item-inspector-popover"
      style={desktop ? { top: pos.top, left: pos.left, width: PANEL_W } : undefined}
      className={desktop
        ? "fixed z-40 max-h-[min(32rem,calc(100vh-5.5rem))] overflow-y-auto border border-[var(--control-border)] bg-[var(--surface)] shadow-xl"
        : "fixed inset-x-0 bottom-12 z-40 max-h-[72vh] overflow-y-auto border-t border-[var(--control-border)] bg-[var(--surface)] p-2 shadow-xl md:bottom-0"}
    >
      <ItemCard
        key={itemRef(sel)}
        item={sel}
        streams={streams}
        items={week.items}
        pinned={week.pins.includes(pinOf(sel))}
        stacked
        onChanged={onChanged}
        onArchive={onArchive}
        onDuplicate={onDuplicate}
        onDelete={onDelete}
        onPin={() => week.togglePin(pinOf(sel))}
        onClose={() => week.setPicked(null)}
        onMoved={(to) => week.setPicked(week.days.includes(to) ? itemRef({ ...sel, day: to }) : null)}
      />
    </aside>
  );
}
