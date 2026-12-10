"use client";

import { useEffect, useState } from "react";
import { movePatch } from "@/lib/desk";
import { taskProducts } from "@/lib/plan-v3";
import { vaultApi } from "@/lib/vault-api";
import type { ItemPatch, PipelineItemData, ProductData, QuarterData, VisualItem, VisualsData } from "@/lib/vault-types";
import type { VisualActions } from "./visual-actions";

type Lane = "now" | "next" | "backlog";
const LANES: [Lane, string][] = [["now", "Now"], ["next", "Next"], ["backlog", "Someday"]];
/** The API addresses a lane item by its id (the line) in the database store; the hash is empty there. */
const lineOf = (item: Pick<VisualItem, "id">) => ({ line: item.id, hash: "" }) as PipelineItemData;

/** A stream's products, read once per stream (the visuals read does not carry them). */
export function useProducts(stream: string | null | undefined): ProductData[] {
  const [products, setProducts] = useState<{ stream: string; list: ProductData[] } | null>(null);
  useEffect(() => {
    if (!stream) return;
    let live = true;
    vaultApi.products(stream).then((r) => live && setProducts({ stream, list: r.products })).catch(() => live && setProducts({ stream, list: [] }));
    return () => { live = false; };
  }, [stream]);
  return stream && products?.stream === stream ? products.list : [];
}

/** Manage one open task from a visual: rename, done, lane, today / this week, small domino, product, goal, archive (with Undo). */
export function ItemInspector({ item, data, quarter, actions }: { item: VisualItem; data: VisualsData; quarter: QuarterData; actions: VisualActions }) {
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState(item.title);
  const products = useProducts(item.stream);
  const goals = quarter.streams.find((s) => s.stream === item.stream)?.goal_checklist ?? [];
  const mine = taskProducts(item.products, products);
  const plain = item.products.filter((t) => !products.some((p) => p.slug === t));
  const open = item.status === "open";
  const today = movePatch(item, "today", data.today, data.week);
  const week = movePatch(item, "week", data.today, data.week);
  const isDomino = item.focus_week === data.week;
  const back: ItemPatch = item.lane ? { lane: item.lane as Lane } : item.day ? { lane: null, day: item.day } : { target_week: item.target_week ?? null };

  function rename() {
    const text = draft.trim();
    setRenaming(false);
    if (!text || text === item.title) return;
    void actions.act("Renamed · " + text, () => vaultApi.patchItem(item.id, { text }).then(() => undefined), () => vaultApi.patchItem(item.id, { text: item.title }).then(() => undefined));
  }

  return (
    <div className="vis-item" data-inspected-item={item.id}>
      {renaming ? (
        <form onSubmit={(e) => { e.preventDefault(); rename(); }}>
          <input autoFocus aria-label="Task title" value={draft} maxLength={300} onChange={(e) => setDraft(e.target.value)} onBlur={rename}
            onKeyDown={(e) => { if (e.key === "Escape") { setDraft(item.title); setRenaming(false); } }} />
        </form>
      ) : (
        <h3>
          <button type="button" className="vis-title" title="Rename" onClick={() => { setDraft(item.title); setRenaming(true); }}>{item.title}</button>
        </h3>
      )}
      <div className="vis-buttons">
        {open && <button disabled={actions.busy} onClick={() => void actions.change([item], "done")}>Mark done</button>}
        {open && <button disabled={actions.busy || !today} onClick={() => void actions.change([item], "today")}>→ Today</button>}
        {open && <button disabled={actions.busy || !week} onClick={() => void actions.change([item], "week")}>→ This Week</button>}
        <button disabled={actions.busy} onClick={() => void actions.change([item], "archive")}>Archive</button>
      </div>
      {open && item.stream && (
        <div role="group" aria-label="Lane" className="vis-seg">
          {LANES.map(([lane, name]) => (
            <button key={lane} aria-pressed={item.lane === lane} disabled={actions.busy || item.lane === lane}
              onClick={() => void actions.act(`Moved to ${name} · ${item.title}`, () => vaultApi.patchItem(item.id, { lane }).then(() => undefined), () => vaultApi.patchItem(item.id, back).then(() => undefined))}>
              {name}
            </button>
          ))}
        </div>
      )}
      {open && item.stream && item.lane && (
        <button className="vis-link" disabled={actions.busy || isDomino} aria-pressed={isDomino}
          onClick={() => void actions.run(async () => { await vaultApi.focusPipelineItem(item.stream!, lineOf(item)); })}>
          {isDomino ? "★ This week's small domino" : "★ Make it the small domino"}
        </button>
      )}
      {products.length > 0 && (
        <label className="vis-field">Product
          <select aria-label="Product" value={mine[0] ?? ""} disabled={actions.busy}
            onChange={(e) => {
              const next = [...plain, ...(e.target.value ? [e.target.value] : [])];
              void actions.act("Product changed · " + item.title, () => vaultApi.patchItem(item.id, { products: next }).then(() => undefined),
                () => vaultApi.patchItem(item.id, { products: item.products }).then(() => undefined));
            }}>
            <option value="">Unassigned</option>
            {products.map((p) => <option key={p.id} value={p.slug}>{p.name}</option>)}
          </select>
        </label>
      )}
      {item.lane && goals.length > 0 && item.stream && (
        <label className="vis-field">Goal
          <select aria-label="Goal" defaultValue="" disabled={actions.busy}
            onChange={(e) => { const id = e.target.value; void actions.run(async () => { await vaultApi.setPipelineGoal(item.stream!, lineOf(item), id === "-" ? null : id); }); }}>
            <option value="" disabled>Nest under a goal…</option>
            <option value="-">Not nested</option>
            {goals.map((g) => <option key={g.id} value={g.id}>{g.text}</option>)}
          </select>
        </label>
      )}
    </div>
  );
}

/** "+ Quick add" a task into a stream (and product), straight into a lane. */
export function QuickAdd({ stream, name, product, lane = "now", actions }: { stream: string; name: string; product?: string | null; lane?: Lane; actions: VisualActions }) {
  const [text, setText] = useState("");
  const [to, setTo] = useState<Lane>(lane);
  return (
    <form className="vis-quick" onSubmit={(e) => {
      e.preventDefault();
      const title = text.trim();
      if (!title) return;
      void actions.run(async () => {
        await vaultApi.addItem({ text: title, stream, lane: to, ...(product ? { products: [product] } : {}) });
        setText("");
      });
    }}>
      <label htmlFor={"quick-" + stream}>+ Quick add to {name}</label>
      <span>
        <input id={"quick-" + stream} value={text} maxLength={300} placeholder="A task" onChange={(e) => setText(e.target.value)} />
        <select aria-label="Lane of the new task" value={to} onChange={(e) => setTo(e.target.value as Lane)}>
          {LANES.map(([l, n]) => <option key={l} value={l}>{n}</option>)}
        </select>
        <button disabled={actions.busy || !text.trim()}>Add</button>
      </span>
    </form>
  );
}
