import { afterEach, describe, expect, it, vi } from "vitest";
import type { Proposal } from "@/lib/advisor-api";
import { advisorStatus, advisorTabShown, askErrorMessage, askWithTimeout, decide, decisionErrorMessage, filteredNote } from "@/lib/advisor";

const prop = (id: number, status = "pending"): Proposal => ({ id, kind: "note_add", payload: {}, text: "t", summary: "t", reason: null, status, created_at: null, decided_at: null });
const fail = (status: number | undefined, message = "x") => Object.assign(new Error(message), { status });

describe("error mapping", () => {
  it("ask: cap, timeout, down, network", () => {
    expect(askErrorMessage(fail(429))).toMatch(/limit/i);
    expect(askErrorMessage(fail(504))).toMatch(/too long.*narrower/i);
    expect(askErrorMessage(fail(403))).toBe("The advisor is switched off right now.");
    expect(askErrorMessage(fail(502))).toBe("The advisor could not answer right now. Try again in a minute.");
    expect(askErrorMessage(fail(503))).toBe("Something went wrong asking the advisor. Try again in a moment.");
    expect(askErrorMessage(fail(500))).toBe("Something went wrong asking the advisor. Try again in a moment.");
    expect(askErrorMessage(fail(undefined))).toMatch(/reach the server/i);
  });
  it("decision: stale, filter 409, core 422", () => {
    expect(decisionErrorMessage(fail(409, "stale: the item moved"))).toEqual({ text: "Out of date: the item moved. It was not applied.", stale: true });
    expect(decisionErrorMessage(fail(409, "text quotes scripture that is not in the verified set")).stale).toBe(false);
    expect(decisionErrorMessage(fail(409, "text quotes scripture that is not in the verified set")).text).toMatch(/verified set/);
    expect(decisionErrorMessage(fail(422, "no such item")).text).toMatch(/no such item.*still waiting/);
  });
  it("filtered note", () => {
    expect(filteredNote({ filtered: false, removed: 0 })).toBeNull();
    expect(filteredNote({ filtered: true, removed: 1 })).toBe("1 passage removed: quotes and references are shown only from the verified set");
    expect(filteredNote({ filtered: true, removed: 3 })).toBe("3 passages removed: quotes and references are shown only from the verified set");
  });
});

describe("decide", () => {
  const calls = (over: Partial<Record<"approve" | "reject", () => Promise<Proposal>>> = {}) => ({
    proposals: async () => [],
    approve: vi.fn(over.approve ?? (async () => prop(1, "approved"))),
    reject: vi.fn(over.reject ?? (async () => prop(1, "rejected"))),
  });
  it("approve success reloads the plan, then refreshes the list", async () => {
    const order: string[] = [];
    const r = await decide(calls(), "approve", 1, { onApplied: () => { order.push("plan"); }, onSettled: () => { order.push("list"); } });
    expect(r.ok).toBe(true);
    expect(order).toEqual(["plan", "list"]);
  });
  it("reject refreshes the list but not the plan", async () => {
    const onApplied = vi.fn();
    const onSettled = vi.fn();
    await decide(calls(), "reject", 1, { onApplied, onSettled });
    expect(onApplied).not.toHaveBeenCalled();
    expect(onSettled).toHaveBeenCalledOnce();
  });
  it("a 422 refusal does not reload the plan and shows the detail", async () => {
    const onApplied = vi.fn();
    const onSettled = vi.fn();
    const r = await decide(calls({ approve: async () => { throw fail(422, "no such item"); } }), "approve", 1, { onApplied, onSettled });
    expect(r).toMatchObject({ ok: false, stale: false });
    expect(r.ok === false && r.error).toMatch(/no such item/);
    expect(onApplied).not.toHaveBeenCalled();
    expect(onSettled).not.toHaveBeenCalled();
  });
  it("a failing follow-up hook never reads as a failed decision", async () => {
    const onSettled = vi.fn();
    const r = await decide(calls(), "approve", 1, { onApplied: () => { throw new Error("plan reload failed"); }, onSettled });
    expect(r.ok).toBe(true);
    expect(onSettled).toHaveBeenCalledOnce();
    const r2 = await decide(calls(), "reject", 1, { onSettled: async () => { throw new Error("list failed"); } });
    expect(r2.ok).toBe(true);
  });
  it("a stale 409 is flagged and the list refreshes (it is now stale there)", async () => {
    const onSettled = vi.fn();
    const r = await decide(calls({ approve: async () => { throw fail(409, "stale: moved"); } }), "approve", 1, { onSettled });
    expect(r).toMatchObject({ ok: false, stale: true });
    expect(onSettled).toHaveBeenCalledOnce();
  });
});

describe("askWithTimeout", () => {
  afterEach(() => vi.useRealTimers());
  const hang = (signal: AbortSignal) => new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }))));

  it("passes the answer through and clears the timer", async () => {
    vi.useFakeTimers();
    expect(await askWithTimeout(async () => "ok", undefined, 1000)).toBe("ok");
    expect(vi.getTimerCount()).toBe(0);
  });
  it("aborts at the client timeout and reads like a 504", async () => {
    vi.useFakeTimers();
    let seen: AbortSignal | undefined;
    const p = askWithTimeout((s) => { seen = s; return hang(s); }, undefined, 100_000);
    const caught = p.catch((e) => e);
    await vi.advanceTimersByTimeAsync(100_000);
    const err = await caught;
    expect(seen?.aborted).toBe(true);
    expect(err.status).toBe(504);
    expect(askErrorMessage(err)).toMatch(/too long.*narrower/i);
  });
  it("aborts when the page goes away and keeps the AbortError", async () => {
    const outer = new AbortController();
    const p = askWithTimeout(hang, outer.signal, 100_000);
    outer.abort();
    await expect(p).rejects.toMatchObject({ name: "AbortError" });
  });
});

describe("PO-8 advisorStatus and the nav tab", () => {
  const listed = async () => [{ name: "advisor" }];
  const list = [prop(1)];
  it("is on when the plugin is listed and the list answers", async () => {
    await expect(advisorStatus({ plugins: listed, proposals: async () => list })).resolves.toEqual({ state: "on", list });
  });
  it("is missing on a core-only server, and never asks for proposals there", async () => {
    let asked = 0;
    const r = await advisorStatus({ plugins: async () => [{ name: "other" }], proposals: async () => { asked++; return list; } });
    expect(r).toEqual({ state: "missing", list: null });
    expect(asked).toBe(0);
    await expect(advisorStatus({ plugins: listed, proposals: () => Promise.reject(fail(404)) })).resolves.toMatchObject({ state: "missing" });
  });
  it("is denied for an account the plugin refuses (401, 403)", async () => {
    for (const code of [401, 403]) await expect(advisorStatus({ plugins: listed, proposals: () => Promise.reject(fail(code)) })).resolves.toMatchObject({ state: "denied" });
  });
  it("is unknown on a 5xx, a network failure, a failed discovery or a strange body", async () => {
    await expect(advisorStatus({ plugins: listed, proposals: () => Promise.reject(fail(502)) })).resolves.toMatchObject({ state: "unknown" });
    await expect(advisorStatus({ plugins: listed, proposals: () => Promise.reject(new TypeError("Failed to fetch")) })).resolves.toMatchObject({ state: "unknown" });
    await expect(advisorStatus({ plugins: () => Promise.reject(fail(500)), proposals: async () => list })).resolves.toMatchObject({ state: "unknown" });
    await expect(advisorStatus({ plugins: listed, proposals: async () => ({}) as never })).resolves.toMatchObject({ state: "unknown" });
  });
  it("hides the tab only on a clear off; unknown or pending keeps the last answer (shown when there is none)", () => {
    expect(advisorTabShown("on", null)).toBe(true);
    expect(advisorTabShown("missing", "on")).toBe(false);
    expect(advisorTabShown("denied", null)).toBe(false);
    expect(advisorTabShown("unknown", null)).toBe(true);
    expect(advisorTabShown("unknown", "missing")).toBe(false);
    expect(advisorTabShown("pending", "denied")).toBe(false);
    expect(advisorTabShown("pending", "on")).toBe(true);
  });
});
