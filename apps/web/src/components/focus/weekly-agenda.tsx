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
    <section aria-label="Weekly agenda" data-testid="focus-this-week" className="mt-6 border-t border-[var(--rule)]">
      <header className="flex flex-wrap items-baseline justify-between gap-2 py-3">
        <h2 className="heading-elegant text-xl">Weekly agenda</h2>
        <span className="mono text-[var(--muted-foreground)]">{week}</span>
      </header>
      <form className="flex items-center gap-2 border-y border-[var(--border)] px-1" onSubmit={async e => {
        e.preventDefault();
        if (!text.trim() || busy) return;
        setBusy(true); setError("");
        try { await onAdd(text.trim()); setText(""); }
        catch (err) { setError(err instanceof Error ? err.message : "Could not add task"); }
        finally { setBusy(false); }
      }}>
        <Plus size={13} aria-hidden="true" />
        <input aria-label="Add to this week" placeholder="Add to this week…" value={text} maxLength={300} disabled={busy}
          onChange={e => setText(e.target.value)} onKeyDown={e => { if (e.key === "Escape") { setText(""); e.currentTarget.blur(); } }}
          className="min-h-9 min-w-0 flex-1 bg-transparent text-small outline-none focus-visible:underline" />
        {count > 0 && <button type="button" aria-pressed={showDone} onClick={onShowDone} className="mono shrink-0 px-1 text-[var(--muted-foreground)] hover:text-[var(--foreground)]">{showDone ? "Hide" : "Show"} done · {count}</button>}
      </form>
      {error && <p role="alert" className="text-small text-[var(--destructive)]">{error}</p>}
      {loading && <p role="status" className="py-3 text-small">Loading today…</p>}
      {!loading && !groups.length && <p className="py-3 text-small text-[var(--muted-foreground)]">No tasks this week.</p>}
      {groups.map(g => {
        const objective = objectives?.items.find(o => o.stream === g.id);
        const visible = g.products.map(p => ({ ...p, entries: p.entries.filter(e => showDone || e.item.status === "open") })).filter(p => p.entries.length);
        if (!visible.length && !objective?.text) return null;
        return <section key={g.id ?? ""} aria-label={g.name} className="mt-4">
          <h3 className="flex items-center gap-2 border-b border-[var(--control-border)] pb-1.5 text-sm font-semibold">
            <span aria-hidden="true" className="h-2 w-2 shrink-0" style={{ background: colorVar(g.color) }} />
            {g.id ? <Link href={`/plan?stream=${encodeURIComponent(g.id)}`} className="hover:underline">{g.name}</Link> : g.name}
          </h3>
          {objective?.text && <div className="mt-1 text-small text-[var(--muted-foreground)]"><EditableRow compact text={objective.text} struck={objective.done} maxLength={300}
            placeholder="Set this week’s domino" onSave={async value => { await vaultApi.setObjective(objective.stream, { text: value }); onChanged(); }} /></div>}
          {visible.map(p => <div key={p.slug ?? ""} data-agenda-product={p.slug ?? ""}>
            <h4 className="mono mt-2 flex items-baseline gap-2 text-[var(--muted-foreground)]">{p.name}<span className="font-normal">{p.entries.length}</span></h4>
            <ul role="listbox" aria-label={`${g.name} · ${p.name}`} aria-multiselectable="true">{p.entries.map(renderRow)}</ul>
          </div>)}
        </section>;
      })}
    </section>
  );
}
