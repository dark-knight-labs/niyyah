"use client";

import Link from "next/link";
import { Plus } from "lucide-react";
import { useState, type ReactNode } from "react";
import { EditableRow } from "@/components/routine/editable-row";
import type { AgendaEntry, AgendaStream } from "@/lib/focus-agenda";
import { colorVar } from "@/lib/streams";
import { vaultApi } from "@/lib/vault-api";
import type { VaultObjectivesData } from "@/lib/vault-types";

export function WeeklyAgenda({ groups, week, objectives, renderRow, onAdd, onChanged, showDone, onShowDone, loading }: {
  groups: AgendaStream[];
  week: string;
  objectives: VaultObjectivesData | null;
  renderRow: (entry: AgendaEntry) => ReactNode;
  onAdd: (text: string) => Promise<void>;
  onChanged: () => void;
  showDone: boolean;
  onShowDone: () => void;
  loading: boolean;
}) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const count = groups.flatMap(g => g.products.flatMap(p => p.entries)).filter(e => e.item.status !== "open").length;
  return (
    <section aria-label="Weekly agenda" data-testid="focus-this-week">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-3.5 py-1.5">
        <div className="flex items-baseline gap-1.5">
          <h2 className="mono text-[var(--foreground)]">Weekly agenda</h2>
          <span className="mono text-[var(--muted-foreground)]">· {week}</span>
        </div>
        {count > 0 && (
          <button
            type="button"
            aria-pressed={showDone}
            onClick={onShowDone}
            className="mono shrink-0 text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
          >
            {showDone ? "Hide" : "Show"} done · {count}
          </button>
        )}
      </header>
      <form
        className="flex items-center gap-2 border-b border-[var(--border)] px-3.5 py-1"
        onSubmit={async e => {
          e.preventDefault();
          if (!text.trim() || busy) return;
          setBusy(true); setError("");
          try { await onAdd(text.trim()); setText(""); }
          catch (err) { setError(err instanceof Error ? err.message : "Could not add task"); }
          finally { setBusy(false); }
        }}
      >
        <Plus size={12} className="shrink-0 text-[var(--muted-foreground)]" aria-hidden="true" />
        <input
          aria-label="Add to this week"
          placeholder="Add to this week…"
          value={text}
          maxLength={300}
          disabled={busy}
          onChange={e => setText(e.target.value)}
          onKeyDown={e => { if (e.key === "Escape") { setText(""); e.currentTarget.blur(); } }}
          className="min-h-7 min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-[var(--muted-foreground)] focus-visible:underline"
        />
      </form>
      {error && <p role="alert" className="border-b border-[var(--border)] px-3.5 py-1.5 text-xs text-[var(--destructive)]">{error}</p>}
      {loading && <p role="status" className="px-3.5 py-3 text-xs text-[var(--muted-foreground)]">Loading today…</p>}
      {!loading && !groups.length && <p className="px-3.5 py-3 text-xs text-[var(--muted-foreground)]">No tasks this week.</p>}
      {groups.map(g => {
        const objective = objectives?.items.find(o => o.stream === g.id);
        const visible = g.products.map(p => ({ ...p, entries: p.entries.filter(e => showDone || e.item.status === "open") })).filter(p => p.entries.length);
        if (!visible.length && !objective?.text) return null;
        return (
          <section key={g.id ?? ""} aria-label={g.name} className="border-b border-[var(--border)] last:border-b-0">
            <h3 className="flex items-center gap-2 border-b border-[var(--border)] bg-[var(--muted)] px-3.5 py-1 text-xs font-semibold text-[var(--foreground)]">
              <span aria-hidden="true" className="h-2 w-2 shrink-0" style={{ background: colorVar(g.color) }} />
              {g.id ? <Link href={`/plan?stream=${encodeURIComponent(g.id)}`} className="hover:underline">{g.name}</Link> : g.name}
            </h3>
            {objective?.text && (
              <div className="border-b border-[var(--border)] px-3.5 py-1 text-xs text-[var(--muted-foreground)]">
                <EditableRow
                  compact
                  text={objective.text}
                  struck={objective.done}
                  maxLength={300}
                  placeholder="Set this week’s domino"
                  onSave={async value => { await vaultApi.setObjective(objective.stream, { text: value }); onChanged(); }}
                />
              </div>
            )}
            {visible.map(p => (
              <div key={p.slug ?? ""} data-agenda-product={p.slug ?? ""} className="border-t border-[var(--border)] first:border-t-0">
                <h4 className="flex items-baseline gap-1.5 px-3.5 pt-1.5 pb-0.5 font-mono text-[0.6875rem] font-medium uppercase tracking-[0.08em] text-[var(--muted-foreground)]">
                  {p.name}
                  <span className="font-normal tabular-nums">{p.entries.length}</span>
                </h4>
                <ul role="listbox" aria-label={`${g.name} · ${p.name}`} aria-multiselectable="true">{p.entries.map(renderRow)}</ul>
              </div>
            ))}
          </section>
        );
      })}
    </section>
  );
}
