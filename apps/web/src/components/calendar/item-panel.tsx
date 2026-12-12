"use client";

import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps } from "react";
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
  tz,
  anchor,
  onChanged,
  onArchive,
  onDuplicate,
  onMoveDay,
}: {
  week: Pick<Week, "today" | "days" | "selected" | "setPicked" | "pins" | "togglePin"> & {
    items: ComponentProps<typeof ItemCard>["items"];
  };
  streams: StreamMeta[];
  tz?: string;
  anchor?: PopoverAnchor | null;
  onChanged?: () => void;
  onArchive?: (item: ItemData) => Promise<void> | void;
  onDuplicate?: (item: ItemData) => Promise<void> | void;
  onMoveDay?: (item: ItemData, fromDay: string, toDay: string) => Promise<void> | void;
}) {
  const sel = week.selected;
  const selKey = sel ? itemRef(sel) : null;
  const ref = useRef<HTMLElement>(null);
  const [desktop, setDesktop] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: 98, left: 16 });

  // Resolve desktop vs mobile breakpoint before measuring desktop popover height so first open never reuses mobile sheet dimensions.
  useLayoutEffect(() => {
    if (!sel) return;
    const mq = window.matchMedia("(min-width: 1024px)");
    const sync = () => setDesktop(mq.matches);
    sync();
    mq.addEventListener?.("change", sync);
    window.addEventListener("resize", sync);
    return () => {
      mq.removeEventListener?.("change", sync);
      window.removeEventListener("resize", sync);
    };
  }, [sel]);

  useLayoutEffect(() => {
    if (!sel || !desktop) return;
    const el = ref.current;
    const place = () => {
      const maxH = Math.min(PANEL_H, Math.max(120, window.innerHeight - 16));
      const h = Math.min(maxH, el?.offsetHeight || maxH);
      setPos(computePopoverPos(anchor ?? null, PANEL_W, h, false));
    };
    place();
    const ro = typeof ResizeObserver !== "undefined" && el ? new ResizeObserver(place) : null;
    if (ro && el) ro.observe(el);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [sel, anchor, desktop]);

  // Move keyboard focus into the inspector when opened (e.g. via Enter on a grid card).
  useEffect(() => {
    if (!selKey) return;
    if (ref.current && !ref.current.contains(document.activeElement)) {
      ref.current.focus({ preventScroll: true });
    }
  }, [selKey]);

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
      tabIndex={-1}
      aria-label="Item panel"
      data-testid="item-inspector-popover"
      data-shortcut-help=""
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.defaultPrevented) {
          e.preventDefault();
          e.stopPropagation();
          week.setPicked(null);
        }
      }}
      style={desktop ? { top: pos.top, left: pos.left, width: PANEL_W } : undefined}
      className={desktop
        ? "fixed z-40 max-h-[min(32rem,calc(100vh-16px))] overflow-y-auto border border-[var(--control-border)] bg-[var(--surface)] shadow-xl outline-none"
        : "fixed inset-x-0 bottom-12 z-40 max-h-[72vh] overflow-y-auto border-t border-[var(--control-border)] bg-[var(--surface)] p-2 shadow-xl outline-none md:bottom-0"}
    >
      <ItemCard
        key={itemRef(sel)}
        item={sel}
        streams={streams}
        items={week.items}
        tz={tz}
        defaultDay={week.today ?? undefined}
        pinned={week.pins.includes(pinOf(sel))}
        stacked
        onChanged={onChanged}
        onArchive={onArchive}
        onDuplicate={onDuplicate}
        onMoveDay={onMoveDay}
        onPin={() => week.togglePin(pinOf(sel))}
        onClose={() => week.setPicked(null)}
        onMoved={(to) => week.setPicked(week.days.includes(to) ? itemRef({ ...sel, day: to }) : null)}
      />
    </aside>
  );
}
