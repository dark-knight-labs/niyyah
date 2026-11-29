"use client";

import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Check, ChevronDown } from "lucide-react";
import { PickOption } from "@/components/planner/pick";

interface Props {
  values: string[];
  options: PickOption[];
  onChange: (values: string[]) => void;
  /** Names the control for screen readers. */
  label: string;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
}

/** `Pick` for several values: the same square trigger and hairline menu; the menu stays open while ticking. */
export function PickMany({ values, options, onChange, label, placeholder = "Products", disabled, className = "" }: Props) {
  const names = options.filter((o) => values.includes(o.value)).map((o) => o.label);
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger disabled={disabled} aria-label={label} title={label}
        className={`mono inline-flex h-8 max-w-full items-center justify-between gap-2 border border-[var(--rule)] bg-[var(--surface)] px-2.5 text-[var(--foreground)] hover:bg-[var(--muted)] disabled:opacity-50 data-[state=open]:bg-[var(--muted)] ${className}`}>
        <span className="min-w-0 truncate">{names.length ? names.join(", ") : placeholder}</span>
        <ChevronDown size={13} aria-hidden="true" className="shrink-0 text-[var(--muted-foreground)]" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="start" sideOffset={4} collisionPadding={12}
          className="z-50 max-h-72 min-w-[var(--radix-dropdown-menu-trigger-width)] max-w-[min(26rem,calc(100vw-1.5rem))] overflow-y-auto border border-[var(--rule)] bg-[var(--surface)] py-1 shadow-[0_12px_30px_rgba(0,0,0,0.2)]">
          {options.length === 0 && <p className="px-3 py-1 text-small text-[var(--muted-foreground)]">No products in this stream.</p>}
          {options.map((o) => (
            <DropdownMenu.CheckboxItem key={o.value} checked={values.includes(o.value)} onSelect={(e) => e.preventDefault()}
              onCheckedChange={(on) => onChange(on ? [...values, o.value] : values.filter((v) => v !== o.value))}
              className="flex min-h-8 cursor-pointer items-center gap-2 px-3 py-1 text-small outline-none data-[highlighted]:bg-[var(--muted)] data-[state=checked]:font-medium">
              <span className="min-w-0 flex-1 break-words">{o.label}</span>
              <DropdownMenu.ItemIndicator><Check size={13} aria-hidden="true" className="text-[var(--accent)]" /></DropdownMenu.ItemIndicator>
            </DropdownMenu.CheckboxItem>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
