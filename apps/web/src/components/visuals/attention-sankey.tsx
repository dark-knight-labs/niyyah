"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { attentionFlow, type FlowNode } from "@/lib/attention-sankey";
import { formatEstimate } from "@/lib/quick-capture";
import type { VaultScheduleData } from "@/lib/routine";
import type { QuarterData, VisualsData } from "@/lib/vault-types";

export function AttentionSankey({
  data,
  quarter,
  schedule,
}: {
  data: VisualsData;
  quarter: QuarterData;
  schedule: VaultScheduleData | null;
}) {
  const flow = useMemo(() => attentionFlow(data, quarter, schedule), [data, quarter, schedule]);
  const [chosen, setPicked] = useState(""),
    [hovered, setHover] = useState("");
  const left = flow.left.filter((n) => n.minutes),
    right = flow.right.filter((n) => n.minutes);
  const height = Math.max(300, Math.max(left.length, right.length) * 54);
  const scale = (height - 28 - Math.max(left.length, right.length) * 32) / Math.max(1, flow.total);
  function positions(nodes: FlowNode[]) {
    let y = 20;
    return new Map(
      nodes.map((n) => {
        const h = n.minutes * scale,
          pos = { y, h, used: 0 };
        y += h + 32;
        return [n.key, pos];
      }),
    );
  }
  const src = positions(left),
    dst = positions(right);
  const paths = flow.ribbons.map((r) => {
    const a = src.get(r.from)!,
      b = dst.get(r.to)!,
      h = r.minutes * scale;
    const y = a.y + a.used,
      z = b.y + b.used;
    a.used += h;
    b.used += h;
    return {
      ...r,
      key: JSON.stringify([r.from, r.to]),
      d: `M 12 ${y} C 155 ${y} 165 ${z} 308 ${z} v ${h} C 165 ${z + h} 155 ${y + h} 12 ${y + h} Z`,
    };
  });
  // A reload can drop the picked node or ribbon: treat a key that no longer exists as nothing picked.
  const live = new Set([...flow.left, ...flow.right].map((n) => n.key).concat(paths.map((r) => r.key)));
  const picked = live.has(chosen) ? chosen : "",
    active = (live.has(hovered) ? hovered : "") || picked;
  const connected = paths.filter((r) => [r.from, r.to, r.key].includes(active));
  const relevant = (key: string) =>
    !active || active === key || connected.some((r) => r.from === key || r.to === key || r.key === key);
  const all = [...flow.left, ...flow.right];
  const detail = all.find((n) => n.key === active),
    ribbon = paths.find((r) => r.key === active);
  const label = (key: string) => all.find((n) => n.key === key)?.label ?? "";
  const minutes = detail?.minutes ?? ribbon?.minutes ?? flow.total;
  const show = active ? flow.right.filter((n) => relevant(n.key)) : flow.right;
  const toggle = (key: string) => setPicked(picked === key ? "" : key); // a second click on the pick shows all again
  const hovering = (key: string) => ({
    onMouseEnter: () => setHover(key),
    onMouseLeave: () => setHover(""),
    onFocus: () => setHover(key),
    onBlur: () => setHover(""),
    onClick: () => toggle(key),
  });
  // SVG shapes are not buttons natively: give them the role, focus and keys a <button> already has.
  const events = (key: string) => ({
    ...hovering(key),
    role: "button",
    tabIndex: 0,
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        toggle(key);
      }
    },
  });
  return (
    <section className="vis-panel" aria-label="Attention Flow">
      <header className="vis-header">
        <div>
          <p className="vis-kicker">
            {data.start} — {data.end}
          </p>
          <h2>Attention Flow</h2>
        </div>
        <span className="vis-key">{flow.basis}</span>
      </header>
      <div className="vis-flow">
        <div className="vis-flow-head">
          <span>Planned attention</span>
          <span>Actual output</span>
        </div>
        {flow.total > 0 ? (
          <div className="vis-flow-grid">
            {[left, right].map((nodes, side) => (
              <div key={side} className={"vis-flow-labels " + (side ? "right" : "left")} style={{ height }}>
                {nodes.map((n) => (
                  <button
                    key={n.key}
                    {...hovering(n.key)}
                    aria-pressed={picked === n.key}
                    style={{ top: (side ? dst : src).get(n.key)!.y - 5 }}
                    title={n.label}
                  >
                    {n.label}
                    <small>{formatEstimate(n.minutes)}</small>
                  </button>
                ))}
              </div>
            ))}
            <svg
              className="vis-ribbons"
              viewBox={`0 0 320 ${height}`}
              preserveAspectRatio="none"
              style={{ height }}
              aria-label="Planned to actual estimated minutes"
            >
              {paths.map((r) => (
                <path
                  key={r.key}
                  {...events(r.key)}
                  aria-label={label(r.from) + " to " + label(r.to) + " · " + formatEstimate(r.minutes)}
                  d={r.d}
                  fill={r.to === "drift" ? "var(--muted-foreground)" : flow.right.find((n) => n.key === r.to)!.color}
                  opacity={relevant(r.key) ? (active ? 0.62 : 0.36) : 0.09}
                >
                  <title>
                    {label(r.from)} → {label(r.to)} · {formatEstimate(r.minutes)}
                  </title>
                </path>
              ))}
              {[left, right].map((nodes, i) =>
                nodes.map((n) => (
                  <rect
                    key={n.key}
                    {...events(n.key)}
                    aria-label={n.label}
                    x={i ? 308 : 4}
                    y={(i ? dst : src).get(n.key)!.y}
                    width={8}
                    height={Math.max(1, n.minutes * scale)}
                    fill={n.key === "drift" ? "var(--muted-foreground)" : n.color}
                  />
                )),
              )}
            </svg>
          </div>
        ) : (
          <p className="vis-empty">No planned or completed task minutes this week.</p>
        )}
        <p className="vis-note">
          Whole-week plan · output through {data.today}. Finished tasks use their estimate or 30m. Checks and stars are shown as
          counts.
          {flow.basis === "Weekly commitments" && " Commitments use task estimates and 30m per standalone domino."}
          {flow.unresolved > 0 && ` ${flow.unresolved} routine slots have unresolved times.`}
        </p>
      </div>
      <div className="vis-detail" aria-live="polite">
        <div className="vis-detail-title">
          <h3>{detail?.label ?? (ribbon ? label(ribbon.from) + " → " + label(ribbon.to) : "This week")}</h3>
          <span>
            {formatEstimate(minutes)} · {flow.total ? Math.round((minutes / flow.total) * 100) : 0}% of flow
          </span>
          {picked && (
            <button
              className="vis-link"
              onClick={() => {
                setPicked("");
                setHover("");
              }}
            >
              Show all
            </button>
          )}
        </div>
        {show.map((n) => (
          <div key={n.key} className="vis-flow-row">
            <strong>{n.label}</strong>
            <span>
              {formatEstimate(n.minutes)} · {n.tasks} {n.tasks === 1 ? "task" : "tasks"} · {n.checks}{" "}
              {n.checks === 1 ? "check" : "checks"} · {n.stars} {n.stars === 1 ? "star" : "stars"}
            </span>
            {n.stream && <Link href={"/plan?stream=" + encodeURIComponent(n.stream)}>Open Plan →</Link>}
          </div>
        ))}
      </div>
    </section>
  );
}
