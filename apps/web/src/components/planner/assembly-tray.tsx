"use client";

import { useState, type ReactNode } from "react";

export const quietAction = "mono inline-flex min-h-6 shrink-0 items-center px-1 text-left text-[10px] text-[var(--accent)] hover:underline disabled:cursor-not-allowed disabled:text-[var(--muted-foreground)] disabled:no-underline disabled:opacity-60";

/**
 * B-178: a quiet collapsed tray ("Pipeline (3) ▸", "Later / Backlog (2) ▸", "Done (5) ▸"): closed by default, one click opens it.
 * Nothing renders when it would be empty. `flush`: the open tray keeps the full cell width (narrow Next and Now columns).
 */
export function AssemblyTray({ label, count, name, flush = false, children }: { label: string; count: number; name?: string; flush?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  if (!count) return null;
  return (
    <div className="min-w-0" data-tray={label}>
      <button type="button" aria-expanded={open} title={name} className={quietAction} onClick={() => setOpen(!open)}>
        {label} ({count}) <span aria-hidden="true" className="ml-0.5">{open ? "▾" : "▸"}</span>
      </button>
      {open && <div className={`grid min-w-0 ${flush ? "border-t border-dashed border-[var(--rule)]" : "ml-1 border-l border-[var(--rule)] pl-1.5"}`}>{children}</div>}
    </div>
  );
}
