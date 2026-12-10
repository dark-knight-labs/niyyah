"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { FLOW_MODES, attentionFlow, type FlowMode, type FlowNode } from "@/lib/attention-sankey";
import { movePatch } from "@/lib/desk";
import { formatEstimate } from "@/lib/quick-capture";
import type { VaultScheduleData } from "@/lib/routine";
import { vaultApi } from "@/lib/vault-api";
import type { QuarterData, VisualItem, VisualsData } from "@/lib/vault-types";
import { QuickAdd } from "./item-inspector";
import type { VisualActions } from "./visual-actions";

const W = 320,
  GAP = 26,
  MIN = 2.5; // a ribbon never thinner than this, so a small flow stays visible and clickable

/** The stream's open work this week, for the inspector's quick actions. */
function weekItems(data: VisualsData, stream: string | null): VisualItem[] {
  return data.items.filter(
    (i) =>
      i.status === "open" &&
      i.stream === stream &&
      (i.lane === "now" || i.target_week === data.week || i.focus_week === data.week || (!!i.day && i.day >= data.start && i.day <= data.end)),
  );
}

export function AttentionSankey({
  data,
  quarter,
  schedule,
  actions,
}: {
  data: VisualsData;
  quarter: QuarterData;
  schedule: VaultScheduleData | null;
  actions?: VisualActions;
}) {
  const [mode, setMode] = useState<FlowMode>("elapsed");
  const flow = useMemo(() => attentionFlow(data, quarter, schedule, mode), [data, quarter, schedule, mode]);
  const [chosen, setPicked] = useState(""),
    [hovered, setHover] = useState("");
  const left = flow.left.filter((n) => n.minutes),
    right = flow.right.filter((n) => n.minutes);
  const rows = Math.max(left.length, right.length);
  const height = Math.max(320, rows * 58);
  const scale = (height - 28 - rows * GAP) / Math.max(1, flow.total);
  // Ribbon thickness first (with a floor); each block is as tall as the ribbons it carries.
  const thick = new Map(flow.ribbons.map((r) => [JSON.stringify([r.from, r.to]), Math.max(MIN, r.minutes * scale)]));
  const side = (nodes: FlowNode[], end: "from" | "to") => {
    let y = 16;
    return new Map(
      nodes.map((n) => {
        const h = Math.max(
          MIN,
          flow.ribbons.filter((r) => r[end] === n.key).reduce((a, r) => a + thick.get(JSON.stringify([r.from, r.to]))!, 0),
        );
        const pos = { y, h, used: 0 };
        y += h + GAP;
        return [n.key, pos];
      }),
    );
  };
  const src = side(left, "from"),
    dst = side(right, "to");
  // Labels are two lines (~34px): push each one below the previous so thin neighbouring blocks never overlap their text.
  const LABEL = 34;
  const tops = (nodes: FlowNode[], at: Map<string, { y: number }>) => {
    let prev = -Infinity;
    return new Map(nodes.map((n) => { const top = Math.max(at.get(n.key)!.y - 5, prev + LABEL); prev = top; return [n.key, top]; }));
  };
  const srcTop = tops(left, src),
    dstTop = tops(right, dst);
  const drawn = Math.max(...[...src.values(), ...dst.values()].map((p) => p.y + p.h + 16), ...[...srcTop.values(), ...dstTop.values()].map((t) => t + LABEL + 6), 0);
  const paths = flow.ribbons
    .filter((r) => src.has(r.from) && dst.has(r.to))
    .map((r) => {
      const key = JSON.stringify([r.from, r.to]);
      const a = src.get(r.from)!,
        b = dst.get(r.to)!,
        h = thick.get(key)!;
      const y = a.y + a.used,
        z = b.y + b.used;
      a.used += h;
      b.used += h;
      const x0 = 14,
        x1 = W - 14,
        mid = (x0 + x1) / 2;
      return {
        ...r,
        key,
        d: `M ${x0} ${y} C ${mid} ${y} ${mid} ${z} ${x1} ${z} L ${x1} ${z + h} C ${mid} ${z + h} ${mid} ${y + h} ${x0} ${y + h} Z`,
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
  // The stream a pick points at (a right block, or the stream end of a ribbon), for quick actions on its items.
  const focusStream = (() => {
    const key = ribbon?.to ?? (detail && flow.right.includes(detail) ? detail.key : "");
    const n = flow.right.find((x) => x.key === key);
    return n && n.key !== "drift" ? (n.stream ?? null) : undefined;
  })();
  const items = picked && focusStream !== undefined ? weekItems(data, focusStream) : [];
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
  const fill = (key: string) =>
    key === "drift" || key === "extra" ? "var(--muted-foreground)" : (all.find((n) => n.key === key)?.color ?? "var(--accent)");
  const pct = (n: FlowNode) => flow.utilization[n.key];
  return (
    <section className="vis-panel" aria-label="Attention Flow">
      <header className="vis-header">
        <div>
          <p className="vis-kicker">
            {data.start} — {data.end}
          </p>
          <h2>Attention Flow</h2>
        </div>
        <div className="vis-modes">
          <div role="group" aria-label="Plan proportion" className="vis-modes">
            {FLOW_MODES.map(([m, name]) => (
              <button key={m} className="vis-pill" aria-pressed={mode === m} onClick={() => setMode(m)}>
                {name}
              </button>
            ))}
          </div>
          <span className="vis-key">{flow.basis}</span>
        </div>
      </header>
      <div className="vis-flow">
        <div className="vis-flow-head">
          <span>
            Planned attention ·{" "}
            {mode === "elapsed" ? `${flow.elapsed} of 7 days` : mode === "actual" ? "rescaled to output" : "whole week"}
          </span>
          <span>Actual output</span>
        </div>
        {flow.total > 0 ? (
          <div className="vis-flow-grid">
            {[left, right].map((nodes, s) => (
              <div key={s} className={"vis-flow-labels " + (s ? "right" : "left")} style={{ height: drawn }}>
                {nodes.map((n) => (
                  <button
                    key={n.key}
                    {...hovering(n.key)}
                    aria-pressed={picked === n.key}
                    style={{ top: (s ? dstTop : srcTop).get(n.key) }}
                    title={n.label}
                  >
                    {n.label}
                    <small>
                      {formatEstimate(n.minutes)}
                      {!s && pct(n) !== undefined && (
                        <span className="vis-util" data-low={pct(n) < 0.5 || undefined}>
                          {" "}
                          · {Math.round(pct(n) * 100)}% used
                        </span>
                      )}
                    </small>
                  </button>
                ))}
              </div>
            ))}
            <svg
              className="vis-ribbons"
              viewBox={`0 0 ${W} ${drawn}`}
              preserveAspectRatio="none"
              style={{ height: drawn }}
              aria-label="Planned to actual minutes"
            >
              {paths.map((r) => (
                <path
                  key={r.key}
                  {...events(r.key)}
                  aria-label={label(r.from) + " to " + label(r.to) + " · " + formatEstimate(r.minutes)}
                  d={r.d}
                  fill={fill(r.to)}
                  opacity={relevant(r.key) ? (active ? 0.6 : 0.32) : 0.07}
                  style={{ transition: "opacity .3s" }}
                >
                  <title>
                    {label(r.from)} → {label(r.to)} · {formatEstimate(r.minutes)}
                  </title>
                </path>
              ))}
              {[left, right].map((nodes, i) =>
                nodes.map((n) => {
                  const p = (i ? dst : src).get(n.key)!;
                  return (
                    <rect
                      key={n.key}
                      {...events(n.key)}
                      aria-label={n.label}
                      x={i ? W - 14 : 4}
                      y={p.y}
                      rx={2}
                      width={10}
                      height={p.h}
                      fill={fill(n.key)}
                    />
                  );
                }),
              )}
            </svg>
          </div>
        ) : (
          <p className="vis-empty">No planned or completed task minutes this week.</p>
        )}
        <p className="vis-note">
          {mode === "elapsed"
            ? `Plan of the ${flow.elapsed} days so far against output through ${data.today}.`
            : mode === "actual"
              ? "Plan rescaled to this week's output total: compare the mix, not the volume."
              : `Whole-week plan · output through ${data.today}.`}{" "}
          Finished tasks use their tracked time, else their estimate or 30m. Checks and stars are shown as counts.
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
        {actions && picked && focusStream !== undefined && (
          <div data-testid="flow-items">
            <p className="vis-kicker">Open this week · {items.length}</p>
            <div className="vis-flow-items">
              {items.slice(0, 8).map((i) => (
                <div key={i.id} className="vis-flow-item">
                  <span>{i.title}</span>
                  <button disabled={actions.busy || !movePatch(i, "today", data.today, data.week)} onClick={() => void actions.change([i], "today")}>
                    → Today
                  </button>
                  {i.stream && i.lane !== "now" && (
                    <button
                      disabled={actions.busy}
                      onClick={() =>
                        void actions.act(
                          "Moved to Now · " + i.title,
                          () => vaultApi.patchItem(i.id, { lane: "now" }).then(() => undefined),
                          () => vaultApi.patchItem(i.id, i.lane && i.lane !== "done" ? { lane: i.lane } : { lane: null, day: i.day ?? data.today }).then(() => undefined),
                        )
                      }
                    >
                      → Now
                    </button>
                  )}
                  <button disabled={actions.busy} onClick={() => void actions.change([i], "archive")}>
                    Archive
                  </button>
                </div>
              ))}
              {items.length === 0 && <p className="vis-note">Nothing open this week.</p>}
            </div>
            {focusStream && <QuickAdd stream={focusStream} name={label(ribbon?.to ?? detail?.key ?? "")} actions={actions} />}
          </div>
        )}
      </div>
    </section>
  );
}
