import { api } from "@/lib/api-client";
import { vaultApi } from "@/lib/vault-api";
import type { ItemData } from "@/lib/vault-types";

/** Read each task on its actual scheduled day so timeboxing and Undo preserve its original dates. */
export async function loadFocus(today: string, week: string, nowIds: ReadonlySet<number>) {
  const [range, loose] = await Promise.all([
    vaultApi.items(today, today, today, week),
    api.get<{ items: ItemData[] }>("/vault/items/undated"),
  ]);
  const items = [...range.items, ...(range.week_items ?? []), ...loose.items.filter(i => i.lane === "now" && !i.done)];
  const missing = new Set(nowIds);
  for (const i of items) if (i.id !== null && (!i.scheduled_on || i.scheduled_on === i.day)) missing.delete(i.id);
  // A Now task can already be on a date outside this week. Pipeline labels alone carry neither time nor estimate.
  if (missing.size) {
    const working = await vaultApi.visuals();
    const dates = new Set(working.items.filter(i => missing.has(i.id)).map(i => i.scheduled_on ?? i.day).filter((d): d is string => !!d));
    const ranges = await Promise.all([...dates].map(d => vaultApi.items(d, d)));
    for (const r of ranges) items.push(...r.items.filter(i => i.id !== null && missing.has(i.id)));
  }
  return items.filter(i => !i.archived_at);
}
