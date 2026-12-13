"use client";

import { REST_LABEL, type Vessel, vesselAmount } from "@/lib/capacity";

const DEEP = "color-mix(in srgb, var(--accent) 72%, var(--ink, var(--foreground)))";
const HATCH = "repeating-linear-gradient(135deg, var(--accent) 0 2px, var(--accent-light) 2px 5px)";
const REST = "color-mix(in srgb, var(--muted-foreground) 45%, transparent)";

/**
 * The Prayer-Aware Daily Capacity Vessel: a 7px hairline vessel with the mode ceiling as a crisp vertical hairline. Plum up to 85%,
 * deeper plum to 100%, hatched past the ceiling. Clicking the overflow asks for Relief Triage; a hovered task lights its own slice.
 * With no work time left on a scheduled day (weekend, after hours, an Off mode) it rests: a neutral fill and a plain note, no alarm.
 */
export function CapacityVessel({ v, hoverId, relief, onRelief }: { v: Vessel; hoverId: number | null; relief: boolean; onRelief: () => void }) {
  const scale = Math.max(v.capacity, v.load, 1);
  const ceiling = (v.capacity / scale) * 100;
  const pct = (n: number) => `${(n / scale) * 100}%`;
  const rest = v.rest !== null;
  const fill = rest ? REST : v.state === "calm" ? "var(--accent)" : DEEP;
  const units = v.kind === "units";
  const summary = rest
    ? `${REST_LABEL[v.rest!]} · ${vesselAmount(v.load, v.kind)} planned`
    : units
      ? `${v.load} of ${v.capacity} items`
      : `${vesselAmount(v.load, "minutes")} committed · ${vesselAmount(v.capacity, "minutes")} free`;
  return (
    <div className="border-b border-[var(--border)] px-3.5 py-2" data-testid="capacity-vessel" data-state={v.state} data-kind={v.kind} data-rest={v.rest ?? undefined}>
      <div className="mb-1 flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
        <span className="mono text-[var(--muted-foreground)]">Capacity</span>
        <span className="font-mono text-micro tabular-nums text-[var(--muted-foreground)]">{summary}</span>
        {v.over > 0 && (
          <button type="button" onClick={onRelief} aria-pressed={relief} data-testid="vessel-overflow"
            className="ml-auto font-mono text-micro text-[var(--destructive)] underline-offset-4 hover:underline aria-pressed:underline">
            +{vesselAmount(v.over, v.kind)} over today&apos;s capacity{relief ? " · relief on" : ""}
          </button>
        )}
      </div>
      <div className="relative h-[6px] w-full border border-[var(--control-border)] bg-[var(--paper,var(--background))]" role="meter"
        aria-label="Today's capacity" aria-valuemin={0} aria-valuemax={scale} aria-valuenow={v.load} aria-valuetext={summary}>
        {v.slices.map((s) => {
          // At rest there is no ceiling: the plan shows as one calm neutral fill, never the overflow hatch.
          const inside = rest ? s.amount : Math.max(0, Math.min(s.amount, v.capacity - s.start));
          const outside = s.amount - inside;
          const lit = hoverId === s.id;
          return (
            <span key={s.id} data-vessel-slice={s.id} data-lit={lit ? "" : undefined}>
              {inside > 0 && <span className="absolute inset-y-0 border-r border-[var(--paper,var(--background))] transition-[left,width] duration-200 motion-reduce:transition-none"
                style={{ left: pct(s.start), width: pct(inside), background: lit ? "var(--foreground)" : fill }} />}
              {outside > 0 && <span className="absolute inset-y-0 border-r border-[var(--paper,var(--background))] transition-[left,width] duration-200 motion-reduce:transition-none"
                style={{ left: pct(s.start + inside), width: pct(outside), background: lit ? "var(--foreground)" : HATCH }} />}
            </span>
          );
        })}
        {!rest && <span className="absolute -inset-y-[4px] w-px bg-[var(--foreground)]" style={{ left: `calc(${ceiling}% - 0.5px)` }} aria-hidden="true" data-testid="vessel-ceiling" title="Today's ceiling (mode)" />}
      </div>
    </div>
  );
}
