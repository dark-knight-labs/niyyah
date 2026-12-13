"use client";

import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Check } from "lucide-react";
import { LATER, quarterTag, quarterWindow } from "@/lib/onething-matrix";

interface Props {
  /** Current value: a quarter ("2026-Q4") or LATER ("later"). */
  value: string;
  /** The real current quarter ("2026-Q4"); offers strictly current + 3 next quarters + Backlog. */
  currentQuarter: string;
  /** Visible badge label (e.g. "26'Q4" or "Backlog"). */
  label: string;
  /** Screen-reader name for the badge button. */
  ariaLabel: string;
  disabled?: boolean;
  className?: string;
  onSelect: (target: string) => void;
}

const itemCls = "mono flex min-h-7 cursor-pointer items-center justify-between gap-2 px-2.5 py-1 text-[11px] text-[var(--foreground)] outline-none data-[highlighted]:bg-[var(--muted)] data-[state=checked]:font-semibold data-[state=checked]:text-[var(--accent)]";

/**
 * B-180 / B-181: clickable Quarter / Backlog badge popover. Offers strictly current quarter + 3 next quarters + Backlog.
 */
export function QuarterBadgePicker({ value, currentQuarter, label, ariaLabel, disabled, className = "", onSelect }: Props) {
  const options = quarterWindow(currentQuarter);
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button type="button" disabled={disabled} aria-label={ariaLabel} title="Change quarter or move to Backlog" data-quarter-trigger
          className={`mono inline-flex min-h-5 shrink-0 cursor-pointer items-center rounded-sm text-left tabular-nums transition-colors hover:bg-[var(--muted)] hover:text-[var(--accent)] focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--accent)] disabled:cursor-default disabled:opacity-50 ${className}`}>
          {label}
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="start" sideOffset={4} collisionPadding={12} data-quarter-menu
          className="z-50 min-w-[7.5rem] rounded-md border border-[var(--rule)] bg-[var(--surface)] py-1 shadow-lg">
          <DropdownMenu.RadioGroup value={value} onValueChange={(next) => { if (next !== value) onSelect(next); }}>
            {options.map((q) => (
              <DropdownMenu.RadioItem key={q} value={q} className={itemCls}>
                <span>{quarterTag(q)}</span>
                <DropdownMenu.ItemIndicator><Check size={12} aria-hidden="true" className="text-[var(--accent)]" /></DropdownMenu.ItemIndicator>
              </DropdownMenu.RadioItem>
            ))}
            <DropdownMenu.Separator className="my-1 h-px bg-[var(--rule)]" />
            <DropdownMenu.RadioItem value={LATER} className={itemCls}>
              <span>Backlog</span>
              <DropdownMenu.ItemIndicator><Check size={12} aria-hidden="true" className="text-[var(--accent)]" /></DropdownMenu.ItemIndicator>
            </DropdownMenu.RadioItem>
          </DropdownMenu.RadioGroup>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
