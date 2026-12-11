"use client";

import { Fragment, useEffect, useId, useMemo, useRef, useState } from "react";
import { backlogTree, squarify, staleBadge, type Tile } from "@/lib/backlog-treemap";
import { formatEstimate } from "@/lib/quick-capture";
import type { QuarterData, VisualsData } from "@/lib/vault-types";
import { ItemInspector, QuickAdd } from "./item-inspector";
import { ItemActions, type VisualActions } from "./visual-actions";

const HEAD = 30; // the band of a stream card at the top level that carries its name and load

export function BacklogTreemap({
  data,
  quarter,
  actions,
}: {
  data: VisualsData;
  quarter: QuarterData;
  actions: VisualActions;
}) {
  const root = useMemo(() => backlogTree(data.items, quarter, data.today), [data, quarter]);
  const [path, setPath] = useState<string[]>([]),
    [selected, setSelected] = useState("");
  const id = useId(),
    box = useRef<HTMLDivElement>(null),
    [width, setWidth] = useState(640);
  useEffect(() => {
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(1, e.contentRect.width)));
    ro.observe(box.current!);
    return () => ro.disconnect();
  }, []);
  const crumbs = [root];
  for (const key of path) {
    const next = crumbs[crumbs.length - 1].children.find((n) => n.key === key);
    if (!next) break;
    crumbs.push(next);
  }
  const parent = crumbs[crumbs.length - 1],
    leaf = parent.children.find((n) => n.key === selected);
  const stale = parent.items.filter((i) => staleBadge(i, data.today));
  const height = width < 480 ? 320 : 400,
    rects = squarify(parent.children, width, height);
  const top = crumbs.length === 1;
  // Where "+ Add" writes: the stream of this level, and its product when the level is a product bucket.
  const scope = crumbs[1]?.items[0]?.stream ?? null;
  const bucketKey = crumbs[2] ? (JSON.parse(crumbs[2].key) as [string | null, string, string]) : null;
  const product = bucketKey?.[1] === "product" ? bucketKey[2] : null;
  const lane = bucketKey?.[1] === "lane" ? ({ Now: "now", Next: "next", Someday: "backlog" } as const)[bucketKey[2] as "Now"] : undefined;
  const scopeName = crumbs[1]?.label ?? "";
  function pick(n: Tile, via?: Tile) {
    if (n.children.length) {
      setPath([...crumbs.slice(1).map((c) => c.key), ...(via ? [via.key] : []), n.key]);
      setSelected("");
    } else setSelected(n.key);
  }
  /** Level-2 micro-tiles inside a top-level stream card: its products and lanes at a glance; a click drills straight to one. */
  function micro(stream: Tile, x: number, y: number, w: number, h: number) {
    if (w < 70 || h < HEAD + 26) return null;
    return squarify(stream.children, w - 12, h - HEAD - 8).map((m) => {
      const mx = x + 6 + m.x,
        my = y + HEAD + m.y,
        mw = Math.max(0, m.w - 3),
        mh = Math.max(0, m.h - 3);
      const stale = m.tile.stale;
      return (
        <g
          key={m.tile.key}
          transform={`translate(${mx} ${my})`}
          role="button"
          tabIndex={0}
          data-micro-tile={m.tile.label}
          aria-label={`${m.tile.label} in ${stream.label} · ${formatEstimate(m.tile.value)}`}
          onClick={() => pick(m.tile, stream)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              pick(m.tile, stream);
            }
          }}
        >
          <title>
            {m.tile.label} · {formatEstimate(m.tile.value)} · {m.tile.items.length} open{stale ? ` · ${stale} stale` : ""}
          </title>
          <rect width={mw} height={mh} className="vis-r-tile" fill="var(--surface)" />
          <rect width={mw} height={mh} className="vis-r-tile" fill={stream.color} opacity={0.16} />
          <rect width={mw} height={mh} className="vis-r-tile" fill="none" stroke={stale ? "var(--destructive)" : "var(--border)"} strokeDasharray={stale ? "3 2" : undefined} />
          {mw > 46 && mh > 18 && (
            <text x="6" y="13" fill="var(--foreground)" fontSize="10.5" pointerEvents="none">
              {m.tile.label.length > mw / 6.5 ? m.tile.label.slice(0, Math.max(1, Math.floor(mw / 6.5) - 1)) + "…" : m.tile.label}
            </text>
          )}
          {mw > 46 && mh > 32 && (
            <text x="6" y="26" fill="var(--muted-foreground)" fontSize="9.5" pointerEvents="none">
              {formatEstimate(m.tile.value)}
              {stale ? ` · ${stale}▧` : ""}
            </text>
          )}
        </g>
      );
    });
  }
  return (
    <section className="vis-panel" aria-label="Backlog Treemap">
      <header className="vis-header">
        <div>
          <p className="vis-kicker">Open work · estimated load</p>
          <h2>Backlog Treemap</h2>
        </div>
        <span className="vis-key">
          {formatEstimate(root.value)} · {root.items.length} tasks
        </span>
      </header>
      <nav className="vis-crumbs" aria-label="Backlog breadcrumb">
        {crumbs.map((c, i) => (
          <span key={c.key}>
            {i > 0 && " → "}
            <button
              aria-current={i === crumbs.length - 1 ? "page" : undefined}
              onClick={() => {
                setPath(path.slice(0, i));
                setSelected("");
              }}
            >
              {c.label}
            </button>
          </span>
        ))}
      </nav>
      <div className="vis-split">
        <div className="vis-plate" ref={box}>
          {rects.length ? (
            <svg width="100%" height={height} viewBox={`0 0 ${width} ${height}`} aria-label="Open task load by area">
              <defs>
                <pattern id={id + "hatch"} width="5" height="5" patternUnits="userSpaceOnUse">
                  <path d="M-1 1L1 -1 M0 5L5 0 M4 6L6 4" stroke="var(--destructive)" strokeWidth="1" />
                </pattern>
              </defs>
              {rects.map(({ tile, x, y, w, h }, i) => {
                const badge = tile.children.length
                  ? tile.stale
                    ? tile.stale + " stale"
                    : null
                  : staleBadge(tile.items[0], data.today);
                const corner = Math.min(24, w / 3, h / 3);
                return (
                  <Fragment key={tile.key}>
                  <g
                    transform={`translate(${x} ${y})`}
                    role="button"
                    tabIndex={0}
                    aria-label={tile.label + " · " + formatEstimate(tile.value)}
                    onClick={() => pick(tile)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        pick(tile);
                      }
                    }}
                  >
                    <title>
                      {tile.label} · {formatEstimate(tile.value)}
                      {badge && " · " + badge}
                    </title>
                    <clipPath id={id + i}>
                      <rect x="4" y="2" width={Math.max(0, w - 8)} height={Math.max(0, h - 4)} />
                    </clipPath>
                    <rect x="1.5" y="1.5" width={Math.max(0, w - 3)} height={Math.max(0, h - 3)} className="vis-r-tile" fill="var(--surface)" />
                    <rect x="1.5" y="1.5" width={Math.max(0, w - 3)} height={Math.max(0, h - 3)} className="vis-r-tile" fill={tile.color} opacity={leaf === tile ? 0.24 : top ? 0.06 : 0.12} />
                    <rect
                      x="1.5"
                      y="1.5"
                      className="vis-r-tile"
                      width={Math.max(0, w - 3)}
                      height={Math.max(0, h - 3)}
                      fill="none"
                      stroke={leaf === tile ? "var(--accent)" : "var(--control-border)"}
                    />
                    {top && <rect x="1.5" y="1.5" width={Math.min(4, Math.max(0, w - 3))} height={Math.max(0, h - 3)} className="vis-r-tile" fill={tile.color} />}
                    {badge && <path d={`M${w - corner} 1 H${w - 1} V${corner} Z`} fill={`url(#${id}hatch)`} />}
                    <g clipPath={`url(#${id + i})`} pointerEvents="none">
                      {h > 25 && w > 32 && (
                        <text x="12" y={top ? 20 : 23} fill="var(--foreground)" fontSize={top ? 13 : w > 150 ? 17 : 13} fontWeight={top ? 600 : 400}>
                          {tile.label}
                          {top && w > 150 && (
                            <tspan fill="var(--muted-foreground)" fontWeight={400} fontSize="11">
                              {"  "}
                              {formatEstimate(tile.value)} · {tile.items.length}
                            </tspan>
                          )}
                        </text>
                      )}
                      {!top && h > 45 && w > 55 && (
                        <text x="12" y="42" fill="var(--muted-foreground)" fontSize="11">
                          {formatEstimate(tile.value)} · {tile.items.length} {tile.items.length === 1 ? "task" : "tasks"}
                        </text>
                      )}
                      {badge && h > 74 && w > 65 && (
                        <text x="10" y={h - 12} fill="var(--destructive)" fontSize="11">
                          {badge}
                        </text>
                      )}
                    </g>
                  </g>
                  {top && micro(tile, x, y, w, h)}
                  </Fragment>
                );
              })}
            </svg>
          ) : (
            <p className="vis-empty">No open tasks.</p>
          )}
          <div className="vis-legend">
            Area · estimated minutes <span className="vis-stale">▧ Stale or rolled twice</span>
          </div>
        </div>
        <aside className="vis-inspector" aria-label="Backlog inspector">
          <p className="vis-kicker">
            {leaf ? "Task" : crumbs.length === 1 ? "All streams" : crumbs.length === 2 ? "Stream" : "Bucket"}
          </p>
          {!leaf && <h3>{parent.label}</h3>}
          <p>
            {formatEstimate((leaf ?? parent).value)} · {(leaf ?? parent).items.length} open
            {top && root.stale > 0 && <span className="vis-stale"> · {root.stale} stale</span>}
          </p>
          {parent.children.length > 0 && (
            <label>
              Explore
              <select
                aria-label="Explore backlog"
                value={leaf?.key ?? ""}
                onChange={(e) => {
                  const n = parent.children.find((c) => c.key === e.target.value);
                  if (n) pick(n);
                }}
              >
                <option value="">
                  Choose {crumbs.length === 1 ? "stream" : crumbs.length === 2 ? "product or lane" : "task"}
                </option>
                {parent.children.map((n) => (
                  <option key={n.key} value={n.key}>
                    {n.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          {leaf && (
            <>
              {staleBadge(leaf.items[0], data.today) && (
                <p className="vis-stale">{staleBadge(leaf.items[0], data.today)}</p>
              )}
              <ItemInspector key={leaf.items[0].id} item={leaf.items[0]} data={data} quarter={quarter} actions={actions} />
            </>
          )}
          {!leaf && scope && <QuickAdd stream={scope} name={crumbs[2] ? `${scopeName} · ${crumbs[2].label}` : scopeName} product={product} lane={lane} actions={actions} />}
          {!leaf && stale.length > 0 && (
            <>
              <hr />
              <h4>
                {stale.length} stale {stale.length === 1 ? "task" : "tasks"}
              </h4>
              <p>Actions apply to stale tasks in {parent.label}.</p>
              <ItemActions items={stale} actions={actions} data={data} />
            </>
          )}
        </aside>
      </div>
    </section>
  );
}
