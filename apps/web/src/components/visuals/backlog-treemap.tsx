"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { backlogTree, squarify, staleBadge, type Tile } from "@/lib/backlog-treemap";
import { formatEstimate } from "@/lib/quick-capture";
import type { QuarterData, VisualsData } from "@/lib/vault-types";
import { ItemActions, type VisualActions } from "./visual-actions";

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
  const height = width < 480 ? 300 : 355,
    rects = squarify(parent.children, width, height);
  function pick(n: Tile) {
    if (n.children.length) {
      setPath([...crumbs.slice(1).map((c) => c.key), n.key]);
      setSelected("");
    } else setSelected(n.key);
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
                  <g
                    key={tile.key}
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
                    <rect width={w} height={h} fill="var(--surface)" />
                    <rect width={w} height={h} fill={tile.color} opacity={leaf === tile ? 0.22 : 0.1} />
                    <rect
                      x="1"
                      y="1"
                      width={Math.max(0, w - 2)}
                      height={Math.max(0, h - 2)}
                      fill="none"
                      stroke={leaf === tile ? "var(--accent)" : "var(--control-border)"}
                    />
                    {badge && <path d={`M${w - corner} 1 H${w - 1} V${corner} Z`} fill={`url(#${id}hatch)`} />}
                    <g clipPath={`url(#${id + i})`} pointerEvents="none">
                      {h > 25 && w > 32 && (
                        <text x="10" y="23" fill="var(--foreground)" fontSize={w > 150 ? 17 : 13}>
                          {tile.label}
                        </text>
                      )}
                      {h > 45 && w > 55 && (
                        <text x="10" y="42" fill="var(--muted-foreground)" fontSize="11">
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
          <h3>{leaf?.label ?? parent.label}</h3>
          <p>
            {formatEstimate((leaf ?? parent).value)} · {(leaf ?? parent).items.length} open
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
              <ItemActions items={leaf.items} actions={actions} data={data} />
            </>
          )}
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
