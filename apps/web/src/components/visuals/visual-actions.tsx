"use client";

import { useEffect, useRef, useState } from "react";
import { UndoToast, useUndo } from "@/components/desk/undo-toast";
import { CAPTURED_EVENT } from "@/hooks/use-desk-focus";
import { movePatch } from "@/lib/desk";
import { vaultApi } from "@/lib/vault-api";
import type { ItemPatch, VisualItem, VisualsData } from "@/lib/vault-types";

type Action = "archive" | "done" | "today" | "week";
const verbs = { archive: "Archived", done: "Completed", today: "Moved to today", week: "Moved to this week" };

export function useVisualActions(data: VisualsData, reload: () => Promise<void>) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const lock = useRef(false),
    undo = useUndo();
  useEffect(() => {
    if (!undo.active) return;
    const onKey = (event: KeyboardEvent) => {
      const target = event.target;
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.altKey ||
        event.shiftKey ||
        !(event.ctrlKey || event.metaKey) ||
        event.key.toLowerCase() !== "z" ||
        (target instanceof HTMLElement && (target.isContentEditable || target.closest("input, textarea, select")))
      )
        return;
      event.preventDefault();
      if (!lock.current) void undo.run();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [undo]);
  async function refresh() {
    window.dispatchEvent(new Event(CAPTURED_EVENT));
    await reload();
  }
  async function run(write: () => Promise<void>) {
    if (lock.current) return false;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      await write();
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save change");
      return false;
    } finally {
      try {
        await refresh();
      } finally {
        lock.current = false;
        setBusy(false);
      }
    }
  }
  /** An Undo callback that waits its turn: a revert never overlaps another write from this lens. */
  function guarded(back: () => Promise<void>) {
    return async () => {
      if (lock.current) throw new Error("another change is still saving");
      lock.current = true;
      setBusy(true);
      try {
        await back();
      } finally {
        try {
          await refresh();
        } finally {
          lock.current = false;
          setBusy(false);
        }
      }
    };
  }
  /** One write with an Undo toast when it can be put back. */
  async function act(label: string, write: () => Promise<void>, revert?: () => Promise<void>) {
    const ok = await run(write);
    if (ok && revert) undo.show(label, guarded(revert));
    return ok;
  }
  function change(items: VisualItem[], action: Action) {
    return run(async () => {
      const plans = items.flatMap((item) => {
        const undoPatch: ItemPatch | undefined =
          action === "archive"
            ? { archived: false }
            : action === "done"
              ? { status: item.status }
              : movePatch(item, action, data.today, data.week)?.undo;
        return undoPatch ? [{ id: item.id, undoPatch }] : [];
      });
      const saved: typeof plans = [];
      try {
        for (let offset = 0; offset < plans.length; offset += 200) {
          const batch = plans.slice(offset, offset + 200);
          await vaultApi.batchItems(
            action === "today" ? "move_today" : action === "week" ? "move_week" : action,
            batch.map((p) => p.id),
            action === "today" ? { day: data.today } : action === "week" ? { target_week: data.week } : {},
          );
          saved.push(...batch);
        }
      } finally {
        if (saved.length)
          undo.show(
            verbs[action] +
              " · " +
              (saved.length === 1 ? items.find((i) => i.id === saved[0].id)?.title : saved.length + " tasks"),
            guarded(async () => {
              if (action === "archive") {
                for (let i = 0; i < saved.length; i += 200)
                  await vaultApi.batchItems(
                    "restore",
                    saved.slice(i, i + 200).map((p) => p.id),
                  );
              } else for (const p of saved) await vaultApi.patchItem(p.id, p.undoPatch);
            }),
          );
      }
    });
  }
  const feedback = (
    <>
      {error && (
        <p role="alert" className="vis-stale">
          {error}
        </p>
      )}
      <UndoToast undo={undo} />
    </>
  );
  return { busy, run, act, change, feedback };
}
export type VisualActions = ReturnType<typeof useVisualActions>;

export function ItemActions({
  items,
  actions,
  done = false,
  data,
}: {
  items: VisualItem[];
  actions: VisualActions;
  done?: boolean;
  data: VisualsData;
}) {
  const open = items.filter((i) => i.status === "open");
  return (
    <div className="vis-buttons">
      {done && open.length > 0 && (
        <button disabled={actions.busy} onClick={() => void actions.change(open, "done")}>
          Mark done
        </button>
      )}
      {open.length > 0 && (
        <button
          disabled={actions.busy || !open.some((i) => movePatch(i, "today", data.today, data.week))}
          onClick={() => void actions.change(open, "today")}
        >
          → Today
        </button>
      )}
      {!done && open.length > 0 && (
        <button
          disabled={actions.busy || !open.some((i) => movePatch(i, "week", data.today, data.week))}
          onClick={() => void actions.change(open, "week")}
        >
          → This Week
        </button>
      )}
      <button disabled={actions.busy} onClick={() => void actions.change(items, "archive")}>
        Archive
      </button>
    </div>
  );
}
