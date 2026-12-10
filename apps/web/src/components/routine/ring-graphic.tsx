"use client";

import { useBlocks } from "@/lib/blocks";
import { PRAYERS, ResolvedDay, formatMinutes } from "@/lib/routine";
import { VaultEvent } from "@/lib/vault-types";
import {
  currentBlock, duration, formatDuration, isPast, nameFits, nextPrayer, onBottomHalf, ringGeometry,
} from "@/lib/ring";

const LABEL_GAP = 92;

export interface RingGraphicProps {
  day: ResolvedDay;
  nowMin: number;
  /** Ring centre, radius of the band's middle and band thickness, in viewBox units. */
  cx: number;
  cy: number;
  r: number;
  t: number;
  /** Viewbox height, used to keep the side labels on screen. */
  height: number;
  nameSize: number;
  clockSize: number;
  /** Index of the highlighted block; the others fade back. */
  hover: number | null;
  onHover: (index: number | null, at?: { x: number; y: number }) => void;
  prayers: boolean;
  /** Full-screen mode: every block labelled beside the ring, one detail per line. */
  sideLabels: boolean;
  idPrefix: string;
  /** Timed calendar events, drawn on the inner lane (owner only). */
  events?: VaultEvent[];
  /** Hovering an event arc on the inner lane; index into the timed events. */
  hoverEvent?: number | null;
  onHoverEvent?: (index: number | null, at?: { x: number; y: number }) => void;
  /** What sits under the time: the next prayer (default) or the current block and how long is left in it. */
  centre?: "prayer" | "block";
  /** Font size of the hour numbers and prayer labels, in viewBox units (default 11). */
  labelSize?: number;
  /** Colour of block `index` (a block colour mode); the block's own colour by default. */
  colorOf?: (index: number) => string;
  /** Not today: no now marker, no current block, every slice the same weight. */
  noNow?: boolean;
  /** Small multiple: no names on the slices and no hour numbers. */
  mini?: boolean;
  /** Leave out the dashed inner lane (the caller draws its own items there). */
  hideInnerLane?: boolean;
  /** Text in the middle instead of the clock and the line under it: a big first line, smaller ones under it. */
  centreText?: { big: string; lines: string[]; accent?: boolean };
  /** Radius of the hour numbers (default just inside the band), so item lanes can sit between. */
  hourRadius?: number;
  /** Drawn above the slices' hit areas and under the now marker: item lanes, for instance. */
  overlay?: React.ReactNode;
}

/** The 24h ring: slices, names on the slices, now marker, clock. Meant to sit inside an <svg>. */
export function RingGraphic(p: RingGraphicProps) {
  const blocks = useBlocks();
  const { day, nowMin, cx, cy, r, t, hover } = p;
  const g = ringGeometry(cx, cy, r);
  const colour = (i: number) => p.colorOf?.(i) ?? blocks.color(day.blocks[i].block);
  const current = p.noNow ? undefined : currentBlock(day, nowMin);
  const nextP = nextPrayer(day, nowMin);
  const elapsed = current ? (((nowMin - current.startMin) % 1440) + 1440) % 1440 : 0;
  // Hover keeps the ring's size: the hovered slice glows and brightens while the others ease back.
  const slice = (i: number): React.CSSProperties => ({
    filter: hover === i ? `drop-shadow(0 0 7px color-mix(in srgb, ${colour(i)} 67%, transparent))` : "none",
    transition: "opacity .45s ease, filter .45s ease",
    pointerEvents: "none",
  });
  const opacityOf = (i: number) => {
    const b = day.blocks[i];
    if (hover !== null) return hover === i ? 1 : 0.3;
    if (p.noNow) return 0.8;
    return b === current ? 1 : isPast(b, nowMin) ? 0.4 : 0.75;
  };

  const [nx1, ny1] = g.point(r - t / 2 - 4, nowMin);
  const [nx2, ny2] = g.point(r + t / 2 + 7, nowMin);

  return (
    <>
      <circle cx={cx} cy={cy} r={r} fill="none" stroke="var(--muted)" strokeWidth={t} />

      {day.blocks.map((b, i) => (
        <path key={`s-${b.block}-${b.startMin}`} d={g.arc(b.startMin, b.endMin)} fill="none" stroke={colour(i)}
          strokeWidth={b === current ? t + 6 : t} style={{ ...slice(i), opacity: b === current && hover === null ? 0.3 : opacityOf(i) }} />
      ))}
      {/* the part of the current slice already passed is solid; the rest stays faded */}
      {current && hover === null && elapsed > 0 && (
        <path d={g.arc(current.startMin, current.startMin + elapsed)} fill="none" stroke={colour(day.blocks.indexOf(current))} strokeWidth={t + 6} style={{ pointerEvents: "none" }} />
      )}

      {!p.mini && day.blocks.map((b, i) => {
        if (!nameFits(b, r, p.nameSize * 0.57, blocks.ring(b.block))) return null;
        const id = `${p.idPrefix}-n${i}`;
        return (
          <g key={`n-${b.block}-${b.startMin}`} style={{ transition: "opacity .45s ease", pointerEvents: "none", opacity: hover !== null && hover !== i ? 0.45 : 1 }}>
            <path id={id} d={onBottomHalf(b) ? g.arcBackwards(b.startMin, b.endMin) : g.arc(b.startMin, b.endMin)} fill="none" />
            <text fontSize={p.nameSize} fontWeight={500} letterSpacing=".12em" fill="currentColor" className="ink-on" style={{ dominantBaseline: "central", ["--on" as string]: colour(i) }}>
              <textPath href={`#${id}`} startOffset="50%" textAnchor="middle">{blocks.ring(b.block)}</textPath>
            </text>
          </g>
        );
      })}

      {!p.mini && [0, 6, 12, 18].map((h) => {
        const [x, y] = g.point(p.hourRadius ?? r - t / 2 - 12 - (p.sideLabels ? 4 : 0), h * 60);
        return <text key={h} x={x} y={y + 4} textAnchor="middle" fontSize={p.sideLabels ? 12 : (p.labelSize ?? 11) - 1} fill="var(--muted-foreground)">{String(h).padStart(2, "0")}</text>;
      })}
      {/* reserved inner lane for calendar events */}
      {!p.hideInnerLane && <circle cx={cx} cy={cy} r={r - t / 2 - 34} fill="none" stroke="var(--border)" strokeDasharray="2 5" />}
      {timedEvents(p.events).map((e, i) => {
        const lane = ringGeometry(cx, cy, r - t / 2 - 24);
        const on = p.hoverEvent === i;
        return (
          <path key={`e-${i}`} d={lane.arc(e.start_min as number, e.end_min as number)} fill="none" stroke={e.color ?? "var(--muted-foreground)"} strokeLinecap="round"
            style={{ strokeWidth: on ? 10 : 6, opacity: p.hoverEvent != null && !on ? 0.4 : 0.95, transition: "stroke-width .3s ease, opacity .3s ease", pointerEvents: "none" }} />
        );
      })}

      {p.prayers && PRAYERS.map((name) => {
        const min = day.prayers[name];
        const [x, y] = g.point(r + t / 2 + 9, min);
        const [lx, ly] = g.point(r + t / 2 + 22, min);
        return (
          <g key={name}>
            <title>{`${name[0].toUpperCase()}${name.slice(1)} ${formatMinutes(min)}`}</title>
            <circle cx={x} cy={y} r={3.5} fill="var(--foreground)" />
            {!p.mini && <text x={lx} y={ly} textAnchor="middle" dominantBaseline="central" fontSize={p.labelSize ?? 11} fontWeight={600} fill="var(--muted-foreground)" style={{ textTransform: "uppercase" }}>{name[0]}</text>}
          </g>
        );
      })}

      {p.sideLabels && <SideLabels {...p} g={g} />}

      {p.centreText ? (
        <>
          <text x={cx} y={cy + p.clockSize * 0.18} textAnchor="middle" fontSize={p.clockSize} fontFamily="var(--font-serif)" fill={p.centreText.accent ? "var(--accent)" : "var(--foreground)"}>{p.centreText.big}</text>
          {p.centreText.lines.map((line, n) => (
            <text key={n} x={cx} y={cy + p.clockSize * 0.18 + p.clockSize * (0.42 + 0.34 * n)} textAnchor="middle" fontSize={p.clockSize * (n ? 0.22 : 0.25)} fontWeight={n ? 400 : 600} fill={n ? "var(--muted-foreground)" : "var(--foreground)"}>{line}</text>
          ))}
        </>
      ) : <>
      {/* centre clock */}
      <text x={cx} y={cy + p.clockSize * 0.18} textAnchor="middle" fontSize={p.clockSize} fontFamily="var(--font-mono)" fontWeight={400} letterSpacing="-.04em" fill="var(--foreground)">{formatMinutes(nowMin)}</text>
      {p.centre === "block" && current ? (
        <>
          <text x={cx} y={cy + p.clockSize * 0.18 + p.clockSize * 0.42} textAnchor="middle" fontSize={p.clockSize * 0.2} fontWeight={500} letterSpacing=".1em" style={{ textTransform: "uppercase" }} fill="var(--foreground)">
            {blocks.label(current.block)}
          </text>
          <text x={cx} y={cy + p.clockSize * 0.18 + p.clockSize * 0.78} textAnchor="middle" fontSize={p.clockSize * 0.25} fill="var(--muted-foreground)">
            {formatDuration(duration(current) - elapsed)} left
          </text>
        </>
      ) : (
        <text x={cx} y={cy + p.clockSize * 0.18 + p.clockSize * 0.42} textAnchor="middle" fontSize={p.clockSize * 0.27} letterSpacing=".08em" fill="var(--muted-foreground)" style={{ textTransform: "uppercase" }}>
          {nextP.name} in {formatDuration(nextP.in)}
        </text>
      )}
      </>}

      {/* fixed hit areas: the slices move when hovered, so hover must not depend on them */}
      {day.blocks.map((b, i) => (
        <path key={`h-${b.block}-${b.startMin}`} d={g.arc(b.startMin, b.endMin)} fill="none" stroke="transparent" strokeWidth={t + 12}
          data-slice={b.block} pointerEvents="stroke" tabIndex={0} role="img" aria-label={`${blocks.label(b.block)}, ${formatMinutes(b.startMin)} to ${formatMinutes(b.endMin)}, ${formatDuration(duration(b))}, ${b.what}`}
          style={{ cursor: "pointer", outline: "none" }}
          onPointerMove={(e) => p.onHover(i, { x: e.clientX, y: e.clientY })}
          onPointerLeave={() => p.onHover(null)}
          onFocus={(e) => { const rect = e.currentTarget.getBoundingClientRect(); p.onHover(i, { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }); }}
          onBlur={() => p.onHover(null)}
          onClick={(e) => p.onHover(i, { x: e.clientX, y: e.clientY })} />
      ))}

      {/* hit areas for the calendar events on the inner lane */}
      {p.onHoverEvent && timedEvents(p.events).map((e, i) => (
        <path key={`eh-${i}`} d={ringGeometry(cx, cy, r - t / 2 - 24).arc(e.start_min as number, e.end_min as number)} fill="none" stroke="transparent" strokeWidth={18}
          pointerEvents="stroke" tabIndex={0} role="img" aria-label={`${e.title}, ${formatMinutes(e.start_min as number)} to ${formatMinutes(e.end_min as number)}`}
          style={{ cursor: "pointer", outline: "none" }}
          onPointerMove={(ev) => p.onHoverEvent?.(i, { x: ev.clientX, y: ev.clientY })}
          onPointerLeave={() => p.onHoverEvent?.(null)}
          onFocus={(ev) => { const rect = ev.currentTarget.getBoundingClientRect(); p.onHoverEvent?.(i, { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }); }}
          onBlur={() => p.onHoverEvent?.(null)}
          onClick={(ev) => p.onHoverEvent?.(i, { x: ev.clientX, y: ev.clientY })} />
      ))}

      {p.overlay}

      {/* now marker: a hairline across the band with a small square head outside it, haloed by the background so it reads on any slice */}
      {!p.noNow && <g pointerEvents="none" data-now-marker="">
        <line x1={nx1} y1={ny1} x2={nx2} y2={ny2} stroke="var(--background)" strokeWidth={4.5} strokeLinecap="butt" />
        <line x1={nx1} y1={ny1} x2={nx2} y2={ny2} stroke="var(--foreground)" strokeWidth={1.5} strokeLinecap="butt" />
        <rect x={nx2 - 3.5} y={ny2 - 3.5} width={7} height={7} transform={`rotate(45 ${nx2} ${ny2})`} fill="var(--foreground)" stroke="var(--background)" strokeWidth={1.5} />
        <circle cx={nx1} cy={ny1} r={1.5} fill="var(--foreground)" />
      </g>}
    </>
  );
}

/** Events that have a start and end on this day (all-day ones have no place on the ring). */
export const timedEvents = (events?: VaultEvent[]) =>
  (events ?? []).filter((e) => e.start_min !== null && e.end_min !== null && e.end_min > e.start_min);

function SideLabels(p: RingGraphicProps & { g: ReturnType<typeof ringGeometry> }) {
  const blocks = useBlocks();
  const { day, cx, r, t, g } = p;
  const entries = day.blocks.map((b, i) => {
    const mid = ((b.startMin + b.endMin) / 2) % 1440;
    const [ax, ay] = g.point(r + t / 2 + 3, mid);
    return { b, i, ax, ay, y: ay, right: mid < 720 };
  });
  const placed = [true, false].flatMap((right) => {
    const side = entries.filter((e) => e.right === right).sort((a, b) => a.y - b.y);
    for (let k = 1; k < side.length; k++) side[k].y = Math.max(side[k].y, side[k - 1].y + LABEL_GAP);
    const over = side.length ? side[side.length - 1].y - (p.height - 90) : 0;
    if (over > 0) side.forEach((s) => (s.y -= over));
    return side;
  });
  return (
    <g pointerEvents="none">
      {placed.map(({ b, i, ax, ay, y, right }) => {
        const colX = right ? cx + r + t / 2 + 86 : cx - r - t / 2 - 86;
        const anchor = right ? "start" : "end";
        const color = blocks.color(b.block);
        const opacity = p.hover !== null && p.hover !== i ? 0.35 : 1;
        return (
          <g key={`l-${b.block}-${b.startMin}`} style={{ transition: "opacity .45s ease", opacity }}>
            <polyline points={`${ax},${ay} ${colX + (right ? -28 : 28)},${y - 5} ${colX + (right ? -20 : 20)},${y - 5}`} fill="none" stroke={color} strokeWidth={1.5} opacity={0.7} />
            <text x={colX} y={y} textAnchor={anchor} fontSize={20} fontWeight={500} letterSpacing=".1em" fill="var(--foreground)">{blocks.label(b.block)}</text>
            <text textAnchor={anchor} fontSize={15} fill="var(--muted-foreground)">
              <tspan x={colX} y={y + 22}>{formatMinutes(b.startMin)} – {formatMinutes(b.endMin)}</tspan>
              <tspan x={colX} y={y + 41}>{formatDuration(duration(b))}</tspan>
              <tspan x={colX} y={y + 60} fill="var(--foreground)">{b.what}</tspan>
            </text>
          </g>
        );
      })}
    </g>
  );
}
