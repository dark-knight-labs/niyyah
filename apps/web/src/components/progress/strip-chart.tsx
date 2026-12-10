"use client";

import { useState } from "react";
import { Column, DayMap, blockAvg, colTotals, columns, fmtDate, logged } from "@/lib/progress";
import { BAND_HIGH, BAND_LOW, columnAlignment, columnRhythm, rhythmY, smoothArea, smoothPath } from "@/lib/rhythm";
import { resolveModeColor } from "@/lib/vault-constants";
import type { AlignmentPoint, RhythmPoint } from "@/lib/vault-types";

export interface ChartBlock { key: string; label: string; color: string }

const MODE_ORDER = ["full", "yellow", "compressed", "minimal", "fasting", "ramadan", "off"];
const COL = 10; // viewBox units per column
const RH = 56; // momentum row height (viewBox units = px: the row is 56px tall)

/** One shared time axis: capacity against actual stars on top, a row per block below, then the day's mode. Scrub, click or use the arrow keys to pick a day. */
export function StripChart({ map, dates, blocks, selected, onSelect, rhythm, alignment, delta = null }: {
  map: DayMap; dates: string[]; blocks: ChartBlock[]; selected: string; onSelect: (d: string) => void;
  /** The 14-day mode-normalized rhythm by date (GET /vault/progress-summary). */
  rhythm?: ReadonlyMap<string, RhythmPoint>;
  /** The share of finished items that served a stream, by date. */
  alignment?: ReadonlyMap<string, AlignmentPoint>;
  /** The 14-day rhythm against the 14 days before, in points (periodDelta), for the momentum readout. */
  delta?: number | null;
}) {
  const cols = columns(dates);
  const rhythmCols = rhythm ? columnRhythm(cols, rhythm) : null;
  const alignCols = alignment ? columnAlignment(cols, alignment) : null;
  const n = cols.length;
  const W = n * COL;
  const [hover, setHover] = useState<number | null>(null);
  const weekly = dates.length > 90;
  const pinned = cols.findIndex((c) => c.dates.includes(selected));
  const maxPossible = Math.max(1, ...cols.map((c) => colTotals(map, c)?.possible ?? 0));
  const left = (k: number) => `calc(var(--lw) + (100% - var(--lw)) * ${(k + 0.5) / n})`;

  function indexAt(e: React.PointerEvent | React.MouseEvent): number {
    const r = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width;
    return x < 0 || x > 1 ? -1 : Math.min(n - 1, Math.floor(x * n));
  }
  function step(by: number) {
    const i = dates.indexOf(selected);
    const next = dates[Math.max(0, Math.min(dates.length - 1, (i < 0 ? dates.length - 1 : i) + by))];
    onSelect(next);
  }
  const tipCol: Column | undefined = hover !== null ? cols[hover] : undefined;
  const tipTotals = tipCol ? colTotals(map, tipCol) : null;

  const label = "flex w-[var(--lw)] shrink-0 items-center gap-1.5 whitespace-nowrap font-mono text-micro font-medium text-[var(--muted-foreground)]";
  // Up to five date ticks, each column once (a 1-day range has one tick; an empty range none).
  const ticks = n === 0 ? [] : [...new Set([0, 0.25, 0.5, 0.75, 1].map((f) => Math.min(n - 1, Math.round(f * (n - 1)))))];

  return (
    <div className="relative [--lw:4.5rem] sm:[--lw:5.25rem]" tabIndex={0} role="application" aria-label="Time scrubber. Use the left and right arrow keys to move through days."
      onKeyDown={(e) => { if (e.key === "ArrowLeft") { e.preventDefault(); step(-1); } else if (e.key === "ArrowRight") { e.preventDefault(); step(1); } }}
      style={{ touchAction: "pan-y" }}>
      <div className="mb-1.5 flex items-baseline justify-between gap-3">
        <h2 className="flex flex-wrap items-baseline gap-x-3 text-micro font-extrabold uppercase tracking-[0.1em] text-[var(--muted-foreground)]">
          Shared time axis
          {delta !== null && (
            <span data-testid="rhythm-delta" className={`font-mono font-medium normal-case tracking-normal ${delta > 0 ? "text-[var(--accent)]" : delta < 0 ? "text-[var(--warn)]" : ""}`}>
              momentum {delta > 0 ? "+" : ""}{delta}% vs prior 14d
            </span>
          )}
        </h2>
        <p className="text-xs text-[var(--muted-foreground)]">{weekly ? "each column = 1 week" : "each column = 1 day"} · scrub, then click or use ← → to pin</p>
      </div>

      <div className="relative">
        <div className="mb-1.5 flex h-24 items-center">
          <span className={`${label} self-start pt-0.5`}>capacity<br />vs actual</span>
          <svg viewBox={`0 0 ${W} 96`} preserveAspectRatio="none" className="h-full min-w-0 flex-1" aria-hidden="true">
            {[0, 50, 100].map((g) => <line key={g} x1={0} x2={W} y1={93 - g * 0.9} y2={93 - g * 0.9} stroke="var(--border)" strokeDasharray="1 3" vectorEffect="non-scaling-stroke" />)}
            {cols.map((c, i) => {
              const t = colTotals(map, c);
              if (!t) return null;
              const hc = (t.possible / maxPossible) * 90, ha = (t.total / maxPossible) * 90;
              return (
                <g key={c.end}>
                  <rect x={i * COL + 1.5} y={93 - hc} width={7} height={hc} fill="var(--muted)" />
                  <rect x={i * COL + 1.5} y={93 - ha} width={7} height={ha} fill="var(--accent)" fillOpacity={0.85} />
                </g>
              );
            })}
          </svg>
        </div>

        {rhythmCols && (
          <div className="relative mb-1.5 flex h-14 items-center" data-testid="rhythm-row">
            <span className={`${label} self-start pt-0.5`}>momentum<br />14 days</span>
            <svg viewBox={`0 0 ${W} ${RH}`} preserveAspectRatio="none" className="h-full min-w-0 flex-1" role="img"
              aria-label={`14-day rhythm, mode-normalized: rest days keep it. Target band ${Math.round(BAND_LOW * 100)} to ${Math.round(BAND_HIGH * 100)} percent.`}>
              <rect x={0} y={rhythmY(BAND_HIGH, RH)} width={W} height={rhythmY(BAND_LOW, RH) - rhythmY(BAND_HIGH, RH)} fill="var(--accent-light)" data-testid="rhythm-band" />
              <line x1={0} x2={W} y1={rhythmY(BAND_LOW, RH)} y2={rhythmY(BAND_LOW, RH)} stroke="var(--control-border)" strokeDasharray="1 3" vectorEffect="non-scaling-stroke" />
              {cols.map((c, i) => (rhythm && c.dates.some((d) => rhythm.get(d)?.rest)
                ? <rect key={c.end} x={i * COL + 3.5} y={RH - 3} width={3} height={1.5} fill="var(--muted-foreground)" /> : null))}
              <path d={smoothArea(rhythmCols, COL, RH)} fill="var(--accent)" fillOpacity={0.12} stroke="none" data-testid="rhythm-area" />
              <path d={smoothPath(rhythmCols, COL, RH)} fill="none" stroke="var(--accent)" strokeWidth={1.75} vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" data-testid="rhythm-line" />
            </svg>
            {hover !== null && rhythmCols[hover] !== null && (
              <span className="pointer-events-none absolute h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[var(--surface)] bg-[var(--accent)]" data-testid="rhythm-dot"
                style={{ left: left(hover), top: rhythmY(rhythmCols[hover]!, RH) }} aria-hidden="true" />
            )}
          </div>
        )}

        {blocks.map((b) => (
          <div key={b.key} className="flex h-5 items-center">
            <span className={label}><i className="h-[7px] w-[7px] rounded-none" style={{ background: b.color }} />{b.label}</span>
            <svg viewBox={`0 0 ${W} 20`} preserveAspectRatio="none" className="h-full min-w-0 flex-1" aria-hidden="true">
              {cols.map((c, i) => {
                const a = blockAvg(map, c, b.key);
                return a === null
                  ? <rect key={c.end} x={i * COL + 3} y={9} width={4} height={1.4} fill="var(--border)" />
                  : <rect key={c.end} x={i * COL + 0.8} y={2} width={8.4} height={16} rx={1.5} fill={b.color} fillOpacity={0.12 + (Math.min(a, 3) / 3) * 0.88} />;
              })}
            </svg>
          </div>
        ))}

        {alignCols && (
          <div className="mt-1 flex h-3 items-center" data-testid="alignment-row">
            <span className={label} title="Share of finished items linked to a stream">intentional</span>
            <svg viewBox={`0 0 ${W} 12`} preserveAspectRatio="none" className="h-full min-w-0 flex-1" aria-hidden="true">
              <line x1={0} x2={W} y1={11.5} y2={11.5} stroke="var(--border)" vectorEffect="non-scaling-stroke" />
              {alignCols.map((a, i) => (a === null ? null
                : <rect key={cols[i].end} x={i * COL + 2} y={11 - a * 10} width={6} height={Math.max(0.8, a * 10)} fill="var(--accent)" fillOpacity={0.55} />))}
            </svg>
          </div>
        )}

        <div className="mt-1 flex h-3.5 items-center">
          <span className={label}>mode</span>
          <svg viewBox={`0 0 ${W} 14`} preserveAspectRatio="none" className="h-full min-w-0 flex-1" aria-hidden="true">
            {cols.map((c, i) => {
              const l = logged(map, c.dates);
              if (!l.length) return null;
              const mode = l[l.length - 1].mode;
              const idx = MODE_ORDER.indexOf(mode);
              return <rect key={c.end} x={i * COL + 1} y={2 + (idx < 0 ? 3 : idx) * 1.7} width={8} height={1.6} fill={resolveModeColor(mode)} />;
            })}
          </svg>
        </div>

        <div className="relative ml-[var(--lw)] mt-1 h-[18px]">
          {ticks.map((k, j) => (
            <span key={j} className="absolute top-0.5 whitespace-nowrap font-mono text-micro text-[var(--muted-foreground)]"
              style={{ left: `${((k + 0.5) / n) * 100}%`, transform: j === 0 ? "none" : j === ticks.length - 1 ? "translateX(-100%)" : "translateX(-50%)" }}>
              {fmtDate(cols[k].end).replace(/^\w+ /, "")}
            </span>
          ))}
        </div>

        {/* pointer layer over the data area only */}
        <div className="absolute bottom-[18px] left-[var(--lw)] right-0 top-0 cursor-crosshair"
          onPointerMove={(e) => { const k = indexAt(e); setHover(k < 0 ? null : k); }}
          onPointerLeave={() => setHover(null)}
          onClick={(e) => { const k = indexAt(e); if (k >= 0) onSelect(cols[k].end); }} />
        {pinned >= 0 && <div className="pointer-events-none absolute bottom-[18px] top-0 border-l border-[var(--accent)]" style={{ left: left(pinned) }} aria-hidden="true" />}
        {hover !== null && <div className="pointer-events-none absolute bottom-[18px] top-0 border-l border-[var(--foreground)] opacity-60" style={{ left: left(hover) }} aria-hidden="true" />}
        {tipCol && hover !== null && (
          <div className="pointer-events-none absolute -top-1 z-10 whitespace-nowrap rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 font-mono text-micro font-medium shadow-lg"
            style={{ left: left(hover), transform: `translate(${hover < n * 0.2 ? "0" : hover > n * 0.8 ? "-100%" : "-50%"}, -100%)` }}>
            {tipCol.label}{tipTotals ? ` · ${Math.round(tipTotals.pct)}%` : " · not logged"}
            {rhythmCols && rhythmCols[hover] !== null ? ` · rhythm ${Math.round(rhythmCols[hover]! * 100)}%` : ""}
            {alignCols && alignCols[hover] !== null ? ` · ${Math.round(alignCols[hover]! * 100)}% intentional` : ""}
          </div>
        )}
      </div>
    </div>
  );
}
