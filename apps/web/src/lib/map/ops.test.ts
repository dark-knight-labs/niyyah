import { afterEach, describe, expect, it } from "vitest";
import { OpQueue, heartbeatKey, pendingPrefix, readAfterWrites } from "./ops";
import type { BoardNode, Op } from "./types";

const row = (id: string, text: string): BoardNode => ({
  id, kind: "mind", parent_id: null, parent_key: null, position: 0, x: 0, y: 0, w: 0, h: 0, text, notes: "", style: {}, collapsed: false, hidden: false, ref_key: null, frame_id: null, updated_at: null,
});

function memoryStorage(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() { return m.size; },
  };
}

/** A board on a fake server whose reads can be held back: the read sees the rows of the moment it was made. */
function fakeServer() {
  const s = { revision: 0, texts: [] as string[], held: [] as (() => void)[] };
  return {
    s,
    send: async (_id: string, ops: Op[]) => {
      for (const op of ops) if (op.op === "upsert_node") s.texts.push(op.node.text);
      s.revision += 1;
      return { revision: s.revision, updated: {} };
    },
    /** The next read: taken now, answered when release() runs. */
    heldRead: () => {
      const seen = { revision: s.revision, texts: [...s.texts] };
      return new Promise<typeof seen>((resolve) => s.held.push(() => resolve(seen)));
    },
    read: async () => ({ revision: s.revision, texts: [...s.texts] }),
    release: () => s.held.splice(0).forEach((r) => r()),
  };
}

const queues: OpQueue[] = [];
afterEach(() => queues.splice(0).forEach((q) => q.dispose()));

describe("readAfterWrites", () => {
  it("keeps the first read when it is not older than our writes", async () => {
    let reads = 0;
    const got = await readAfterWrites(async () => ({ revision: 4, n: ++reads }), () => 4);
    expect(got).toEqual({ revision: 4, n: 1 });
  });

  it("reads again while the read is older than our last write, at most `tries` times", async () => {
    let reads = 0;
    expect(await readAfterWrites(async () => ({ revision: ++reads }), () => 2)).toEqual({ revision: 2 });
    reads = 0;
    expect(await readAfterWrites(async () => ({ revision: 0, n: ++reads }), () => 9, 3)).toEqual({ revision: 0, n: 3 });
  });

  it("a closed tab's adopted work flushed while the board loads still shows (the B-169 e2e race)", async () => {
    const boardId = "8";
    const server = fakeServer();
    const op: Op = { op: "upsert_node", base_updated_at: null, node: row("n1", "Rescued") };
    const storage = memoryStorage({
      [`${pendingPrefix(boardId)}deadtab`]: JSON.stringify([op]),
      [heartbeatKey("deadtab")]: String(Date.now() - 120_000),
    });
    let written = 0;
    const q = new OpQueue({ boardId, tab: "me", storage, send: server.send, onRevision: (r) => { written = Math.max(written, r); } });
    queues.push(q);
    expect(q.snapshot()).toHaveLength(1); // the dead tab's queue was adopted

    // The server reads the board before the adopted op lands; the write's reply comes back before the read's.
    let calls = 0;
    const loading = readAfterWrites(() => (++calls === 1 ? server.heldRead() : server.read()), () => written);
    await q.idle();
    expect(q.snapshot()).toHaveLength(0);
    server.release();
    const board = await loading;

    expect(calls).toBe(2);
    expect(board).toEqual({ revision: 1, texts: ["Rescued"] });
    expect(storage.getItem(`${pendingPrefix(boardId)}deadtab`)).toBeNull();
  });
});
