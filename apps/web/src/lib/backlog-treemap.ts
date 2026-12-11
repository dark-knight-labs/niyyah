import type { QuarterData, VisualItem } from "@/lib/vault-types";

export const STALE_DAYS = 14;
export function staleBadge(item: VisualItem, today: string): string | null {
  if ((item.rollover_count ?? 0) >= 2) return `rolled ${item.rollover_count}×`;
  // Legacy captures may have only a scheduled date. Identify overdue work explicitly.
  const since = item.added_on ?? item.day;
  const days = since ? Math.floor((Date.parse(today) - Date.parse(since)) / 86_400_000) : 0;
  return days >= STALE_DAYS ? `${item.added_on ? "stale" : "overdue"} ${days}d` : null;
}
export interface Tile {
  key: string;
  label: string;
  value: number;
  stale: number;
  color: string;
  items: VisualItem[];
  children: Tile[];
}
function tile(key: string, label: string, color: string): Tile {
  return { key, label, color, value: 0, stale: 0, items: [], children: [] };
}

export function backlogTree(items: VisualItem[], quarter: QuarterData, today: string): Tile {
  const root = tile("root", "All", "var(--accent)");
  const streams = new Map<string | null, Tile>(),
    buckets = new Map<string, Tile>();
  for (const item of items) {
    if (item.status !== "open" || item.done || item.archived_at) continue;
    let stream = streams.get(item.stream);
    if (!stream) {
      const meta = quarter.streams.find((s) => s.stream === item.stream);
      stream = tile(
        JSON.stringify(["stream", item.stream]),
        meta?.name ?? item.stream ?? "General",
        meta ? `var(--stream-${meta.color}, var(--accent))` : "var(--muted-foreground)",
      );
      streams.set(item.stream, stream);
      root.children.push(stream);
    }
    // Primary product owns the area; secondary tags never duplicate load.
    const product = item.products[0];
    const lane = item.target_week
      ? "This Week"
      : item.lane === "now"
        ? "Now"
        : item.lane === "next"
          ? "Next"
          : item.lane === "backlog"
            ? "Someday"
            : item.day
              ? "Scheduled"
              : "Unscheduled";
    // PO-7: #router and #Router are one product: the bucket key ignores case, the label keeps the first casing seen.
    const key = JSON.stringify([item.stream, product ? "product" : "lane", product ? product.toLowerCase() : lane]);
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = tile(key, product ? "#" + product : lane, stream.color);
      buckets.set(key, bucket);
      stream.children.push(bucket);
    }
    const leaf = tile("task:" + item.id, item.title, stream.color);
    bucket.children.push(leaf);
    const value = item.est_minutes ?? 30,
      stale = Number(!!staleBadge(item, today));
    for (const node of [root, stream, bucket, leaf]) {
      node.items.push(item);
      node.value += value;
      node.stale += stale;
    }
  }
  return root;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Bruls et al. Place rows along the short edge until the worst aspect ratio would grow. */
export function squarify(tiles: Tile[], width: number, height: number): (Rect & { tile: Tile })[] {
  const sorted = tiles.filter((t) => t.value > 0).sort((a, b) => b.value - a.value || a.key.localeCompare(b.key));
  const total = sorted.reduce((s, t) => s + t.value, 0);
  if (!total || width <= 0 || height <= 0) return [];
  const unit = (width * height) / total;
  const result: (Rect & { tile: Tile })[] = [];
  let x = 0,
    y = 0,
    w = width,
    h = height,
    i = 0;
  while (i < sorted.length) {
    if (w <= 0 || h <= 0) break; // extreme weights can exhaust the plate before the slivers
    const first = i,
      vertical = w >= h,
      side = vertical ? h : w;
    let sum = 0,
      best = Infinity;
    while (i < sorted.length) {
      const area = sorted[i].value * unit,
        next = sum + area;
      const aspect = Math.max((side ** 2 * sorted[first].value * unit) / next ** 2, next ** 2 / (side ** 2 * area));
      if (i > first && aspect > best) break;
      sum = next;
      best = aspect;
      i++;
    }
    const thickness = Math.min(vertical ? w : h, sum / side);
    if (!Number.isFinite(thickness) || thickness <= 0) break;
    let offset = 0;
    for (const t of sorted.slice(first, i)) {
      const along = Math.max(0, Math.min(side - offset, (t.value * unit) / thickness));
      result.push({
        tile: t,
        x: vertical ? x : x + offset,
        y: vertical ? y + offset : y,
        w: vertical ? thickness : along,
        h: vertical ? along : thickness,
      });
      offset += along;
    }
    if (vertical) {
      x += thickness;
      w = Math.max(0, w - thickness);
    } else {
      y += thickness;
      h = Math.max(0, h - thickness);
    }
  }
  return result;
}
