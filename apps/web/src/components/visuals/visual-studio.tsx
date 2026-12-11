"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useRef, useState } from "react";
import type { VaultScheduleData } from "@/lib/routine";
import { vaultApi } from "@/lib/vault-api";
import type { QuarterData, VisualsData } from "@/lib/vault-types";
import { useVisualActions } from "./visual-actions";

const NiyyahOrbit = dynamic(() => import("./niyyah-orbit").then((m) => m.NiyyahOrbit));
const AttentionSankey = dynamic(() => import("./attention-sankey").then((m) => m.AttentionSankey));
const BacklogTreemap = dynamic(() => import("./backlog-treemap").then((m) => m.BacklogTreemap));
export type Lens = "Orbit" | "Treemap" | "Attention Flow";

export function LensPicker<T extends string>({
  choices,
  value,
  onChange,
  label,
}: {
  choices: readonly T[];
  value: T;
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div role="group" aria-label={label} className="vis-switch">
      {choices.map((c) => (
        <button key={c} type="button" aria-pressed={c === value} onClick={() => onChange(c)}>
          {c}
        </button>
      ))}
    </div>
  );
}

type Props = {
  lens: Lens;
  today: string;
  quarter?: QuarterData | null;
  schedule: VaultScheduleData | null;
  onFilter?: (id: string) => void;
  autoFocus?: boolean;
};
export function VisualStudio(props: Props) {
  const [snapshot, setSnapshot] = useState<{ data: VisualsData; quarter: QuarterData } | null>(null),
    [error, setError] = useState("");
  const seq = useRef(0);
  const reload = useCallback(async () => {
    const request = ++seq.current;
    try {
      const [data, quarter] = await Promise.all([vaultApi.visuals(), props.quarter ?? vaultApi.quarter()]);
      if (request === seq.current) {
        setSnapshot({ data, quarter });
        setError("");
      }
    } catch (e) {
      if (request === seq.current) setError(e instanceof Error ? e.message : "Could not load visuals");
    }
  }, [props.quarter, props.today]); // eslint-disable-line react-hooks/exhaustive-deps -- a new local day moves the windows
  useEffect(() => {
    // Only asynchronous vault reads set state. New requests invalidate earlier responses.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void reload();
  }, [reload]);
  return (
    <>
      {error && (
        <p role="alert" className="vis-empty">
          {snapshot ? "Showing the last loaded view" : "Could not load visuals"} · {error}{" "}
          <button onClick={() => void reload()}>Retry</button>
        </p>
      )}
      {snapshot ? (
        <Loaded {...props} {...snapshot} reload={reload} />
      ) : (
        !error && (
          <p role="status" className="vis-empty">
            Loading visualization…
          </p>
        )
      )}
    </>
  );
}

function Loaded({
  lens,
  quarter,
  data,
  schedule,
  onFilter,
  autoFocus,
  reload,
}: Props & { quarter: QuarterData; data: VisualsData; reload: () => Promise<void> }) {
  const actions = useVisualActions(data, reload);
  return (
    <div data-visual-lens={lens}>
      {lens === "Orbit" && <NiyyahOrbit quarter={quarter} data={data} actions={actions} onFilter={onFilter} autoFocus={autoFocus} />}
      {lens === "Attention Flow" && <AttentionSankey quarter={quarter} data={data} schedule={schedule} actions={actions} />}
      {lens === "Treemap" && <BacklogTreemap quarter={quarter} data={data} actions={actions} />}
      {actions.feedback}
    </div>
  );
}
