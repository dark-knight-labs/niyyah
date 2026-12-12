import { dueBadge, sortToday } from "@/lib/desk";
import { taskProducts } from "@/lib/plan-v3";
import type { ItemData, PipelinesData, QuarterStreamData } from "@/lib/vault-types";

export interface AgendaEntry {
  item: ItemData;
  domino: boolean;
  due: ReturnType<typeof dueBadge>;
}

export interface AgendaStream {
  id: string | null;
  name: string;
  color: string;
  products: { slug: string | null; name: string; entries: AgendaEntry[] }[];
}

/** One actionable row per task. Its first matching product tag files it, and the row keeps every tag. */
export function focusAgenda(items: ItemData[], streams: QuarterStreamData[], pipelines: PipelinesData | null,
  today: string, week: string, days: readonly string[], objectiveStreams: ReadonlySet<string>): AgendaStream[] {
  const active = streams.filter(s => s.status !== "archived");
  const byId = new Map<number, ItemData>();
  for (const i of items) {
    if (i.kind !== "task" || i.id === null || i.archived_at) continue;
    if (i.day !== today && i.target_week !== week && !(i.scheduled_on && days.includes(i.scheduled_on))
      && !(i.lane === "now" && i.status === "open") && !(i.done_on && days.includes(i.done_on))) continue;
    if (!byId.has(i.id) || i.day === i.scheduled_on) byId.set(i.id, i);
  }
  const sorted = sortToday([...byId.values()], null);
  const known = new Set(active.map(s => s.stream));
  const groups: AgendaStream[] = [];
  for (const stream of [...active, null]) {
    const id = stream?.stream ?? null;
    const pipe = pipelines?.streams.find(s => s.stream === id);
    const products = [...(pipe?.products ?? [])].sort((a, b) => a.position - b.position || a.id - b.id);
    const dominos = new Set(pipe?.items.filter(i => i.focus === week).map(i => i.line));
    const buckets = new Map<string | null, AgendaEntry[]>();
    for (const item of sorted) {
      if ((item.stream && known.has(item.stream) ? item.stream : null) !== id) continue;
      const slug = taskProducts(item.products, products)[0] ?? null;
      const entry = { item, domino: dominos.has(item.id!), due: dueBadge(item, today) };
      if (!buckets.has(slug)) buckets.set(slug, []);
      buckets.get(slug)!.push(entry);
    }
    if (!buckets.size && !(id && objectiveStreams.has(id))) continue;
    groups.push({
      id, name: stream?.name ?? "No stream", color: stream?.color ?? "slate",
      products: [...products, { slug: null, name: "Unassigned" }].filter(p => buckets.has(p.slug)).map(p => ({
        slug: p.slug, name: p.name, entries: buckets.get(p.slug)!.sort((a, b) => Number(b.domino) - Number(a.domino)),
      })),
    });
  }
  return groups;
}
