"use client";

import { useState } from "react";
import { Crosshair, Pencil, X } from "lucide-react";
import { AssemblyTray } from "@/components/planner/assembly-tray";
import { Checklist } from "@/components/planner/checklist";
import { QuarterSlot } from "@/components/planner/quarter-slot";
import { Checkbox } from "@/components/routine/checkbox";
import { goalProduct, goalProgress, matchesProduct, ordered, type ProductFilter } from "@/lib/onething";
import { reorderProductIds } from "@/lib/onething-matrix";
import { addQuarterGoal, rowSomeday, tickGoal } from "@/lib/plan-assembly-writes";
import { nestedCount, quarterText } from "@/lib/plan-v2";
import { deleteWarning } from "@/lib/plan-v3";
import { StreamMeta } from "@/lib/streams";
import { vaultApi } from "@/lib/vault-api";
import { ChecklistItemData, ChecklistLine, PipelineItemData, ProductData } from "@/lib/vault-types";

type Run = (action: () => Promise<unknown>) => Promise<boolean>;

export const pill = "mono inline-flex min-h-7 items-center gap-1 rounded-full border border-[var(--rule)] px-2.5 text-[var(--muted-foreground)] hover:bg-[var(--muted)] hover:text-[var(--foreground)] aria-pressed:border-[var(--foreground)] aria-pressed:bg-[var(--foreground)] aria-pressed:text-[var(--background)] disabled:opacity-40";
export const link = "mono text-[var(--accent)] hover:underline disabled:opacity-40";
const input = "min-w-0 rounded-md border border-[var(--rule)] bg-[var(--background)] px-2 py-1 text-small outline-none focus:border-[var(--accent)]";

/** Products of a stream, inline: chips with add, rename and delete. Delete asks first and says how many tasks and goals lose the tag. */
export function ProductsEditor({ stream, products, busy, run }: { stream: StreamMeta; products: ProductData[]; busy: boolean; run: Run }) {
  const [draft, setDraft] = useState("");
  const [renaming, setRenaming] = useState<{ id: number; name: string } | null>(null);
  const [asking, setAsking] = useState<ProductData | null>(null);

  async function ask(p: ProductData) {
    // The pipelines read carries no usage counts; the products list does.
    const fresh = (await vaultApi.products(stream.id).catch(() => ({ products: [] }))).products.find((x) => x.id === p.id);
    setAsking(fresh ?? p);
  }

  const list = ordered(products);
  const move = (id: number, direction: "up" | "down") => {
    const ids = reorderProductIds(products, id, direction);
    if (ids) void run(() => vaultApi.reorderProducts(stream.id, ids));
  };

  return (
    <div className="grid gap-2 rounded-lg border border-[var(--border)] p-2.5" role="group" aria-label={`Products of ${stream.label}`}>
      <div className="flex flex-wrap items-center gap-1.5">
        {list.length === 0 && <span className="text-xs text-[var(--muted-foreground)]">No products yet. A product is a part of the stream (an app, a client, a module).</span>}
        {list.map((p, idx) => (
          <span key={p.id} data-product={p.slug} className="mono inline-flex items-center rounded-full border border-[var(--rule)] pl-1">
            {renaming?.id === p.id ? (
              <input autoFocus value={renaming.name} maxLength={60} aria-label={`New name for ${p.name}`} onChange={(e) => setRenaming({ id: p.id, name: e.target.value })}
                onBlur={() => {
                  const next = renaming.name.trim();
                  if (next && next !== p.name) void run(() => vaultApi.renameProduct(p.id, next)).then((ok) => ok && setRenaming(null));
                  else setRenaming(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === "Escape") setRenaming(null);
                  if (e.key === "Enter" && renaming.name.trim()) void run(() => vaultApi.renameProduct(p.id, renaming.name)).then((ok) => ok && setRenaming(null));
                }} className={`${input} w-28`} />
            ) : <span className="px-1.5 py-0.5">{p.name}</span>}
            {idx > 0 && <button type="button" disabled={busy} aria-label={`Move product up: ${p.name}`} title="Move up" onClick={() => move(p.id, "up")} className="px-1 py-0.5 text-[var(--muted-foreground)] hover:text-[var(--foreground)]">↑</button>}
            {idx < list.length - 1 && <button type="button" disabled={busy} aria-label={`Move product down: ${p.name}`} title="Move down" onClick={() => move(p.id, "down")} className="px-1 py-0.5 text-[var(--muted-foreground)] hover:text-[var(--foreground)]">↓</button>}
            <button type="button" disabled={busy} aria-label={`Rename ${p.name}`} onClick={() => setRenaming({ id: p.id, name: p.name })} className="px-1 py-0.5 text-[var(--muted-foreground)] hover:text-[var(--foreground)]"><Pencil size={10} aria-hidden="true" /></button>
            <button type="button" disabled={busy} aria-label={`Delete ${p.name}`} onClick={() => void ask(p)} className="px-1.5 py-0.5 text-[var(--muted-foreground)] hover:text-[var(--destructive)]"><X size={11} aria-hidden="true" /></button>
          </span>
        ))}
      </div>
      {asking && (
        <div role="alertdialog" aria-label={`Delete ${asking.name}?`} className="grid gap-1 rounded-md border border-[var(--destructive)] bg-[var(--warn-light)] p-2 text-xs">
          <p>{deleteWarning(asking)}</p>
          <span className="flex gap-3">
            <button type="button" disabled={busy} className="mono text-[var(--destructive)] hover:underline" onClick={() => void run(() => vaultApi.deleteProduct(asking.id)).then((ok) => ok && setAsking(null))}>Delete product</button>
            <button type="button" className={link} onClick={() => setAsking(null)}>Keep</button>
          </span>
        </div>
      )}
      <form className="flex gap-1.5" onSubmit={(e) => { e.preventDefault(); if (draft.trim()) void run(() => vaultApi.addProduct(stream.id, draft)).then((ok) => ok && setDraft("")); }}>
        <input value={draft} maxLength={60} aria-label={`New product for ${stream.label}`} placeholder="+ product" onChange={(e) => setDraft(e.target.value)} className={`${input} flex-1`} />
        <button type="submit" disabled={busy || !draft.trim()} className={pill}>Add</button>
      </form>
    </div>
  );
}

interface Props {
  stream: StreamMeta;
  /** The quarter shown, and the real current quarter. */
  quarter: string;
  currentQuarter: string;
  lines: ChecklistItemData[];
  products: ProductData[];
  items: PipelineItemData[];
  /** The product pill picked in the stream header: goals of other products step back. */
  product: ProductFilter;
  focus: string | null;
  onFocus: (id: string | null) => void;
  showProducts: boolean;
  onShowProducts: (open: boolean) => void;
  /** A goal title opens it in the Goal Inspector (PO-OWNER-1); `selected` is the goal shown there. */
  onSelect: (id: string) => void;
  selected: string | null;
  busy: boolean;
  run: Run;
}

/** The stream's quarter goals grouped by product (then stream-level), with tick, focus, inline add, edit and the product editor. */
export function StreamGoals({ stream, quarter, currentQuarter, lines, products, items, product, focus, onFocus, showProducts, onShowProducts, onSelect, selected, busy, run }: Props) {
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState("");
  const [draftProduct, setDraftProduct] = useState("");
  const [editing, setEditing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const q = quarterText(quarter);
  const progress = goalProgress(lines);

  const save = (next: ChecklistLine[]) => run(() => vaultApi.setPlanGoals(stream.id, quarter, next));
  const tick = (id: string, done: boolean) => {
    const g = lines.find((l) => l.id === id);
    if (!g) return Promise.resolve(false);
    return g.done === done ? Promise.resolve(true) : run(() => tickGoal(stream.id, quarter, currentQuarter, lines, g, products, items));
  };

  function openAdd() {
    setAdding(true);
    setDraft("");
    setDraftProduct(product !== "all" && product !== "none" ? product : "");
  }
  function addGoal() {
    const text = draft.trim();
    if (!text) return;
    // B-178: one active goal per quarter and product; a second one waits in Later / Backlog.
    let queued = false;
    void run(async () => { queued = (await addQuarterGoal(stream.id, quarter, lines, text, draftProduct || null, products, items)) === "queued"; })
      .then((ok) => { if (ok) { setDraft(""); setAdding(false); setNotice(queued ? `${q} slot active · queued in Later / Backlog` : null); } });
  }

  // Product groups in order, then stream-level goals; a picked product pill keeps only its group.
  const groups = [
    ...ordered(products).map((p) => ({ slug: p.slug as string | null, name: p.name, goals: lines.filter((l) => goalProduct(l, products) === p.slug) })),
    { slug: null, name: products.length ? "Stream-level" : "", goals: lines.filter((l) => goalProduct(l, products) === null) },
  ].map((g) => ({ ...g, queued: rowSomeday(items, products, g.slug) }))
    .filter((g) => (g.goals.some((l) => !l.done) || g.queued.length > 0) && matchesProduct(g.slug, product));
  const done = lines.filter((l) => l.done && matchesProduct(goalProduct(l, products), product));
  const productName = (slug: string | null) => products.find((p) => p.slug === slug)?.name;

  return (
    <div className="grid gap-2" data-stream-goals={stream.id}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h4 className="text-micro font-bold uppercase tracking-[0.09em] text-[var(--muted-foreground)]">
          Quarter goals · {q}
          <span className="ml-2 font-mono font-medium normal-case tracking-normal tabular-nums" title="goals reached / goals">{progress.done}/{progress.total}</span>
        </h4>
        {!editing && (
          <span className="flex flex-wrap gap-x-3">
            <button type="button" className={link} onClick={openAdd}>+ {q} goal</button>
            {lines.length > 0 && <button type="button" className={link} aria-label={`Edit goals of ${stream.label}`} onClick={() => setEditing(true)}>Edit goals</button>}
            <button type="button" className={link} aria-expanded={showProducts} aria-label={`Products of ${stream.label}`} onClick={() => onShowProducts(!showProducts)}>Products{products.length ? ` ${products.length}` : ""}</button>
          </span>
        )}
      </div>

      {editing ? (
        <div>
          <Checklist label={`${stream.label} ${q} goals`} items={lines} busy={busy} placeholder={`Add a ${q} goal`}
            onToggle={(item, done) => tick(item.id, done)}
            onChange={(next) => save(next)}
            extra={products.length > 0 ? (item, change) => (
              <select aria-label={`Product of ${item.text}`} value={item.product ?? ""} disabled={busy} onChange={(e) => change({ product: e.target.value || null })}
                className="mono max-w-[8rem] shrink-0 rounded-md border border-[var(--rule)] bg-[var(--background)] px-1 text-xs">
                <option value="">stream-level</option>
                {ordered(products).map((p) => <option key={p.id} value={p.slug}>{p.name}</option>)}
              </select>
            ) : undefined} />
          <button type="button" className={`${link} mt-1`} onClick={() => setEditing(false)}>Done editing goals</button>
        </div>
      ) : (
        <div role="list" aria-label={`${stream.label} goals`} className="grid gap-x-8 gap-y-2 md:grid-cols-2">
          {groups.map((g) => (
            <div key={g.slug ?? "none"} data-product-group={g.slug ?? ""} className="min-w-0">
              {g.name && <p className="mono mb-0.5 truncate border-b border-[var(--border)] pb-0.5 text-[var(--muted-foreground)]">{g.name}</p>}
              <QuarterSlot stream={stream.id} quarter={quarter} product={g.slug} goals={g.goals} lines={lines} items={items} queued={g.queued} busy={busy} run={run}
                renderGoal={(line) => {
                  const n = nestedCount(items, line.id);
                  const on = focus === line.id;
                  const slug = goalProduct(line, products);
                  return (
                    <div key={line.id} role="listitem" data-goal={line.id} data-picked={selected === line.id || undefined}
                      className={`group flex min-h-8 items-center gap-1.5 rounded-md px-1 ${on ? "bg-[var(--accent-light)] shadow-[inset_2px_0_0_var(--accent)]" : ""} ${selected === line.id ? "outline outline-2 outline-offset-[-2px] outline-[var(--accent)]" : ""}`}>
                      <Checkbox checked={line.done} disabled={busy} label={`Goal reached: ${line.text}`} onChange={() => void tick(line.id, !line.done)} />
                      <button type="button" title="Open the goal" onClick={() => onSelect(line.id)}
                        className={`min-w-0 flex-1 text-left text-small font-medium leading-snug hover:text-[var(--accent)] ${line.done ? "text-[var(--muted-foreground)] line-through" : ""}`}>{line.text}</button>
                      {slug && g.slug === null && <span className="mono shrink-0 rounded px-1.5 text-[var(--muted-foreground)]">{productName(slug)}</span>}
                      {n.total > 0 && <span className="mono shrink-0 tabular-nums text-[var(--muted-foreground)]" title="tasks done / nested">{n.done}/{n.total}</span>}
                      <button type="button" aria-pressed={on} aria-label="Focus nested work" title="Show only the tasks nested under this goal" onClick={() => onFocus(on ? null : line.id)}
                        className={`grid h-6 w-6 shrink-0 place-items-center ${on ? "text-[var(--accent)]" : "text-[var(--muted-foreground)] opacity-0 group-hover:opacity-100 focus-visible:opacity-100 max-md:opacity-100"}`}>
                        <Crosshair size={12} aria-hidden="true" />
                      </button>
                    </div>
                  );
                }} />
            </div>
          ))}
          {lines.length === 0 && <p className="text-xs text-[var(--muted-foreground)]">No {q} goal yet. Name the one outcome this stream owes the quarter.</p>}
          {lines.length > 0 && groups.length === 0 && done.length === 0 && <p className="text-xs text-[var(--muted-foreground)]">No goal for this product in {q}.</p>}
          {lines.length > 0 && groups.length === 0 && done.length > 0 && <p className="text-xs text-[var(--muted-foreground)]">Every {q} goal here is reached.</p>}
        </div>
      )}

      {!editing && done.length > 0 && (
        <div data-done-goals>
          <AssemblyTray label="Done" count={done.length} name={`Done ${q} goals of ${stream.label}`} flush>
            {done.map((line) => (
              <div key={line.id} data-goal={line.id} data-done className="flex min-h-7 items-center gap-1.5 px-1">
                <Checkbox checked disabled={busy} label={`Goal reached: ${line.text}`} onChange={() => void tick(line.id, false)} />
                <button type="button" title="Open the goal" onClick={() => onSelect(line.id)}
                  className="min-w-0 flex-1 text-left text-small leading-snug text-[var(--muted-foreground)] line-through hover:text-[var(--accent)]">{line.text}</button>
              </div>
            ))}
          </AssemblyTray>
        </div>
      )}
      {notice && <p role="status" className="mono text-[10px] text-[var(--muted-foreground)]">{notice}</p>}
      {adding && (
        <form className="grid gap-1.5" onSubmit={(e) => { e.preventDefault(); addGoal(); }}>
          <div className="flex gap-1.5">
            <input autoFocus value={draft} maxLength={300} aria-label={`New ${q} goal for ${stream.label}`} placeholder={`A ${q} goal`} onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => e.key === "Escape" && setAdding(false)} className={`${input} flex-1`} />
            <button type="submit" disabled={busy || !draft.trim()} className={pill}>Add</button>
            <button type="button" className={link} onClick={() => setAdding(false)}>Cancel</button>
          </div>
          {products.length > 0 && (
            <div role="group" aria-label="Product of the new goal" className="flex flex-wrap gap-1">
              {[...ordered(products).map((p) => [p.slug, p.name] as const), ["", "stream-level"] as const].map(([slug, name]) => (
                <button key={slug || "none"} type="button" aria-pressed={draftProduct === slug} onClick={() => setDraftProduct(slug)} className={pill}>{name}</button>
              ))}
            </div>
          )}
        </form>
      )}
      {showProducts && <ProductsEditor stream={stream} products={products} busy={busy} run={run} />}
    </div>
  );
}
