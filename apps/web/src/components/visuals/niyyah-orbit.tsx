"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { buildOrbit } from "@/lib/orbit-3d";
import { mountOrbit } from "@/lib/orbit-canvas";
import { vaultApi } from "@/lib/vault-api";
import type { QuarterData, VisualsData } from "@/lib/vault-types";
import { ItemInspector, QuickAdd } from "./item-inspector";
import type { VisualActions } from "./visual-actions";

export function NiyyahOrbit({
  data,
  quarter,
  actions,
  onFilter,
  autoFocus = false,
}: {
  data: VisualsData;
  quarter: QuarterData;
  actions: VisualActions;
  onFilter?: (id: string) => void;
  /** Take keyboard focus on mount (the Desk dialog), so / and arrows work at once. */
  autoFocus?: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null),
    controller = useRef<ReturnType<typeof mountOrbit> | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const [selected, setSelected] = useState<string | null>(null),
    [cursor, setCursor] = useState<string | null>(null);
  const [query, setQuery] = useState(""),
    [draft, setDraft] = useState({ stream: "", text: "" }),
    [finder, setFinder] = useState<"off" | "streams" | "search">("off"),
    [renaming, setRenaming] = useState<string | null>(null);
  const nodes = useMemo(() => buildOrbit(data, quarter), [data, quarter]);
  const filtered = useMemo(
    () => nodes.filter((n) => n.label.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())),
    [nodes, query],
  );
  const listed = finder === "streams" && !query ? nodes.filter((n) => n.kind === "stream" || n.kind === "general") : filtered;
  const node = nodes.find((n) => n.id === selected),
    stream = node?.stream;
  // The quick-commit draft belongs to one cold stream; another stream starts empty.
  const text = stream && draft.stream === stream.stream ? draft.text : "";
  const setText = (value: string) => setDraft({ stream: stream?.stream ?? "", text: value });
  const active = filtered.find((n) => n.id === cursor) ?? filtered[0];
  const previous = useRef(nodes);
  function inspect(id: string) {
    setSelected(id);
    setFinder("off");
    setCursor(id);
    controller.current?.focus(id);
    const picked = previous.current.find((n) => n.id === id);
    if (picked?.kind === "domino" && picked.done) controller.current?.pulse(id);
  }
  useEffect(() => {
    const el = canvas.current!,
      clear = () => setSelected(null);
    el.addEventListener("orbit-clear", clear);
    controller.current = mountOrbit(el, inspect);
    if (autoFocus) el.focus({ preventScroll: true });
    return () => {
      el.removeEventListener("orbit-clear", clear);
      controller.current?.destroy();
      controller.current = null;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- one controller per canvas; autoFocus applies on mount only
  useEffect(() => {
    const won = data.wins.filter((w) => w.day === data.today);
    const last = previous.current.find(
      (n) =>
        n.item &&
        !n.done &&
        !nodes.some((k) => k.id === n.id && !k.done) &&
        won.some((w) => w.stream === n.stream?.stream) &&
        (nodes.find((k) => k.id === n.parent)?.wins ?? 0) > (previous.current.find((k) => k.id === n.parent)?.wins ?? 0),
    );
    if (last) controller.current?.pulse(last.id);
    controller.current?.scene(nodes);
    previous.current = nodes;
  }, [nodes, data]);
  useEffect(() => {
    controller.current?.focus(node?.id ?? null);
  }, [node?.id, node?.kind, node?.done]);
  useEffect(() => {
    controller.current?.highlight(query ? new Set(filtered.flatMap((n) => [n.id, n.parent ?? "sun", "sun"])) : null);
  }, [query, filtered]);
  const goal = stream?.goal_checklist ?? [];
  function commit(title: string) {
    if (!stream || !title.trim()) return;
    void actions.run(async () => {
      await vaultApi.addItem({ text: title.trim(), day: data.today, stream: stream.stream });
      setText("");
    });
  }
  const tracked = node?.kind === "stream" ? node.mass ?? 0 : 0;
  return (
    <section
      className="vis-panel vis-orbit"
      aria-label="Niyyah Orbit"
      onKeyDown={(e) => {
        if (e.ctrlKey || e.metaKey || e.altKey || e.nativeEvent.isComposing) return;
        if (e.key === "Escape" && (node || finder !== "off")) {
          e.preventDefault();
          e.stopPropagation();
          if (finder !== "off") setFinder("off");
          else setSelected(null);
          return;
        }
        if ((e.target as HTMLElement).closest("input,textarea,select")) return;
        if (e.key === "/") {
          e.preventDefault();
          search.current?.focus();
        }
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          e.preventDefault();
          if (!filtered.length) return;
          const i = filtered.findIndex((n) => n.id === active?.id);
          const next = filtered[(i + (e.key === "ArrowRight" ? 1 : -1) + filtered.length) % filtered.length];
          setCursor(next.id);
          canvas.current?.focus();
        }
        if (e.key === "Enter" && e.target === canvas.current && active) {
          e.preventDefault();
          inspect(active.id);
        }
      }}
    >
      <div className="vis-stage">
        <canvas
          aria-description={active?.label}
          data-selected={!!node}
          ref={canvas}
          tabIndex={0}
          aria-label="Intention constellation. Left and right choose a node. Enter inspects it."
        />
        <header className="vis-float vis-float-title">
          <p className="vis-kicker">{quarter.quarter} · Intention constellation</p>
          <h2>Niyyah Orbit</h2>
        </header>
        <div className="vis-float vis-float-tools" role="toolbar" aria-label="Orbit controls">
          <input
            id="orbit-find"
            ref={search}
            value={query}
            aria-label="Find a node"
            placeholder="Search (/)"
            onFocus={() => setFinder("search")}
            onChange={(e) => {
              setQuery(e.target.value);
              setFinder("search");
            }}
          />
          <button aria-expanded={finder === "streams"} aria-pressed={finder === "streams"} onClick={() => setFinder(finder === "streams" ? "off" : "streams")}>
            Streams
          </button>
          <button aria-label="Zoom out" onClick={() => controller.current?.zoom(0.83)}>
            −
          </button>
          <button aria-label="Zoom in" onClick={() => controller.current?.zoom(1.2)}>
            +
          </button>
          <button
            onClick={() => {
              setSelected(null);
              setCursor(null);
              setQuery("");
              setFinder("off");
              controller.current?.focus(null);
            }}
          >
            Reset
          </button>
        </div>
        {finder !== "off" && (
          <div className="vis-float vis-finder" role="listbox" aria-label="Orbit nodes">
            {listed.map((n) => (
              <button key={n.id} role="option" aria-selected={n.id === (node?.id ?? active?.id)} onClick={() => inspect(n.id)}>
                <i data-kind={n.kind} style={n.stream ? { background: `var(--stream-${n.stream.color}, var(--accent))` } : undefined} aria-hidden="true" />
                {n.label}
                {n.live && <small> · live</small>}
              </button>
            ))}
            {!listed.length && <p>No matching nodes.</p>}
          </div>
        )}
        <aside className="vis-float vis-float-inspector" aria-label="Orbit inspector">
          <p className="vis-kicker">
            {node?.kind === "stream" ? (node.cold ? "Drifting stream" : "Active stream") : (node?.kind ?? "Quarter objective")}
            {node?.item?.stream && " · @" + node.item.stream}
          </p>
          {node?.item ? (
            <ItemInspector key={node.item.id} item={node.item} data={data} quarter={quarter} actions={actions} />
          ) : node?.kind === "stream" && stream && renaming === stream.stream ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const name = (new FormData(e.currentTarget).get("name") as string).trim();
                setRenaming(null);
                if (name && name !== stream.name)
                  void actions.act(
                    "Renamed · " + name,
                    () => vaultApi.updateStream(stream.stream, { name }).then(() => undefined),
                    () => vaultApi.updateStream(stream.stream, { name: stream.name }).then(() => undefined),
                  );
              }}
            >
              <input name="name" aria-label="Stream name" defaultValue={stream.name} maxLength={60} autoFocus />
            </form>
          ) : (
            <h3>
              {node?.kind === "stream" && stream ? (
                <button className="vis-title" title="Rename" onClick={() => setRenaming(stream.stream)}>
                  {node.label}
                </button>
              ) : (
                (node?.label ?? quarter.objective) || "Set a quarter objective in Plan"
              )}
            </h3>
          )}
          {!node && (
            <p>
              {nodes.filter((n) => n.kind === "stream").length} streams ·{" "}
              {nodes.filter((n) => n.kind === "stream" && n.cold).length} on the cold orbit
              {nodes.some((n) => n.live) && " · a timer is running"}
            </p>
          )}
          {node?.kind === "stream" && stream && (
            <>
              {stream.goal && <p>{stream.goal}</p>}
              {goal.length > 0 && (
                <p>
                  {goal.filter((g) => g.done).length}/{goal.length} quarter goals complete
                </p>
              )}
              <p>
                <b>{node.wins}</b> {node.wins === 1 ? "win" : "wins"} in 14 days
                {tracked > 0 && <> · {tracked}h tracked</>}
              </p>
              <p>Small domino · {node.domino || "None committed"}</p>
              {!!node.blockers?.length && <p className="vis-stale">Open blockers · {node.blockers.join(", ")}</p>}
              {node.cold ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    commit(text);
                  }}
                >
                  <label htmlFor="orbit-commit">Add 1 task today to pull @{stream.stream} back into orbit</label>
                  <input id="orbit-commit" value={text} maxLength={300} onChange={(e) => setText(e.target.value)} required />
                  <button disabled={actions.busy || !text.trim()}>Add to Today</button>
                </form>
              ) : (
                <QuickAdd stream={stream.stream} name={stream.name} actions={actions} />
              )}
            </>
          )}
          {node?.kind === "domino" && !node.item && stream && (
            <div className="vis-buttons">
              <button
                disabled={actions.busy}
                onClick={() => {
                  const done = !node.done;
                  void actions.act(
                    (done ? "Completed · " : "Reopened · ") + node.label,
                    () => vaultApi.setObjective(stream.stream, { done }).then(() => undefined),
                    () => vaultApi.setObjective(stream.stream, { done: !done }).then(() => undefined),
                  );
                }}
              >
                {node.done ? "Reopen" : "Mark done"}
              </button>
              {!node.done && (
                <button
                  disabled={actions.busy}
                  onClick={() =>
                    void actions.run(async () => {
                      await vaultApi.patchItem(node.objectiveId!, { objective_week: data.week, day: data.today });
                    })
                  }
                >
                  → Today
                </button>
              )}
              <button
                disabled={actions.busy}
                onClick={() =>
                  void actions.run(async () => {
                    await vaultApi.patchItem(node.objectiveId!, { objective_week: data.week, archived: true });
                  })
                }
              >
                Archive
              </button>
            </div>
          )}
          {stream &&
            (onFilter ? (
              <button className="vis-link" onClick={() => onFilter(stream.stream)}>
                Filter Plan to @{stream.stream} →
              </button>
            ) : (
              <Link className="vis-link" href={"/plan?stream=" + encodeURIComponent(stream.stream)}>
                Filter Plan to @{stream.stream} →
              </Link>
            ))}
        </aside>
        <div className="vis-float vis-legend">
          <span>● Stream</span>
          <span>◆ Domino</span>
          <span>◌ Cold orbit</span>
          <span>◍ Blocker halo</span>
          <span>◎ Live timer</span>
          {nodes.length === 35 && <span>35-node display limit</span>}
        </div>
      </div>
    </section>
  );
}
