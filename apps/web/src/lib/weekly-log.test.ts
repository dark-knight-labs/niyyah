import { describe, expect, it } from "vitest";
import {
  applyAdd, applyPatch, applyRemove, createBody, dayAllowed, doneText, draftOf, draftProblem, editBody, emptyDraft, fromLocalInput, groupByDay,
  tickBody, toLocalInput, trackedText, applyTags, bulkProblem, keepProducts, pickStream, remainingText, runBulk, splitLines, tagHints,
} from "@/lib/weekly-log";
import { WeeklyLogData } from "@/lib/vault-types";

const entry = (id: number, stream: string, done: boolean) => ({ id, text: `t${id}`, stream, done, on: done ? "done" as const : "captured" as const, link: null, tracked_seconds: 0 });
const log: WeeklyLogData = {
  week: "2026-W48", start: "2026-11-22", end: "2026-11-28", prev_week: "2026-W47", next_week: "2026-W49",
  streams: [{ stream: "kahf", name: "Kahf", color: "violet", done: 1, total: 2 }, { stream: "alisha", name: "Alisha Noor", color: "rose", done: 0, total: 1 }],
  days: [
    { day: "2026-11-22", entries: [] },
    { day: "2026-11-23", entries: [entry(1, "alisha", false), entry(2, "kahf", true), entry(3, "kahf", false)] },
  ],
};

describe("weekly log", () => {
  it("keeps every day and orders streams as the week's totals list them", () => {
    const days = groupByDay(log);
    expect(days.map((d) => d.day)).toEqual(["2026-11-22", "2026-11-23"]);
    expect(days[0]).toMatchObject({ groups: [], count: 0 });
    expect(days[1].groups.map((g) => [g.stream.name, g.entries.map((e) => e.id)])).toEqual([["Kahf", [2, 3]], ["Alisha Noor", [1]]]);
    expect(days[1].count).toBe(3);
  });
  it("keeps a stream it does not know under its slug", () => {
    const odd: WeeklyLogData = { ...log, streams: [], days: [{ day: "2026-11-23", entries: [entry(9, "mystery", true)] }] };
    expect(groupByDay(odd)[0].groups[0].stream).toMatchObject({ stream: "mystery", name: "mystery" });
  });
  it("shows a capture with no stream under Unfiled, after the named streams", () => {
    const withNone: WeeklyLogData = {
      ...log, streams: [...log.streams, { stream: null, name: "Unfiled", color: "slate", done: 0, total: 1 }],
      days: [{ day: "2026-11-23", entries: [{ ...entry(7, "kahf", false), stream: null }, entry(2, "kahf", true)] }],
    };
    expect(groupByDay(withNone)[0].groups.map((g) => g.stream.name)).toEqual(["Kahf", "Unfiled"]);
  });
  it("words the per-stream count", () => expect(doneText(log.streams[0])).toBe("1 of 2 done"));
});

describe("weekly log editing", () => {
  const today = "2026-11-24";
  const ids = (l: WeeklyLogData, day: string) => l.days.find((d) => d.day === day)!.entries.map((e) => e.id);
  const base: WeeklyLogData = {
    ...log, streams: [{ stream: "kahf", name: "Kahf", color: "violet", done: 1, total: 2 }],
    days: [{ day: "2026-11-23", entries: [entry(2, "kahf", true), entry(3, "kahf", false)] }, { day: "2026-11-24", entries: [] }],
  };

  it("moves an open entry with `day` and a finished one with `done_on`", () => {
    const open = entry(3, "kahf", false);
    const done = entry(2, "kahf", true);
    expect(editBody(open, draftOf(open, "2026-11-23"), { ...draftOf(open, "2026-11-23"), day: "2026-11-24" })).toEqual({ day: "2026-11-24" });
    expect(editBody(done, draftOf(done, "2026-11-23"), { ...draftOf(done, "2026-11-23"), day: "2026-11-24" })).toEqual({ done_on: "2026-11-24" });
  });
  it("sends only what changed, and clears a field with null", () => {
    const e = { ...entry(3, "kahf", false), link: "https://a.example", tracked_seconds: 600 };
    const from = draftOf(e, "2026-11-23");
    expect(editBody(e, from, from)).toEqual({});
    expect(editBody(e, from, { ...from, text: "new", stream: "", link: "", minutes: "" })).toEqual({ text: "new", stream: null, link: null, tracked_seconds: 0 });
    expect(editBody(e, from, { ...from, minutes: "15" })).toEqual({ tracked_seconds: 900 });
  });
  it("finishes on the shown day, and reopens there only inside the server's window", () => {
    expect(tickBody(entry(3, "kahf", false), "2026-11-10", today)).toEqual({ status: "done", done_on: "2026-11-10" });
    expect(tickBody(entry(2, "kahf", true), "2026-11-23", today)).toEqual({ status: "open", day: "2026-11-23" });
    expect(tickBody(entry(2, "kahf", true), "2026-10-01", today)).toEqual({ status: "open" });
  });
  it("knows the task-day window: 7 days back to 366 ahead", () => {
    expect(dayAllowed("2026-11-17", today)).toBe(true);
    expect(dayAllowed("2026-11-16", today)).toBe(false);
    expect(dayAllowed("2027-11-25", today)).toBe(true);
    expect(dayAllowed("2027-11-26", today)).toBe(false);
  });
  it("optimistically moves, finishes, adds and removes, and recounts the streams", () => {
    const moved = applyPatch(base, 3, { day: "2026-11-24" });
    expect([ids(moved, "2026-11-23"), ids(moved, "2026-11-24")]).toEqual([[2], [3]]);
    const finished = applyPatch(base, 3, { status: "done", done_on: "2026-11-23" });
    expect(finished.streams[0]).toMatchObject({ done: 2, total: 2 });
    expect(finished.days[0].entries.find((e) => e.id === 3)).toMatchObject({ done: true, on: "done" });
    const unfiled = applyPatch(base, 3, { stream: null });
    expect(unfiled.streams.map((s) => [s.stream, s.name, s.total])).toEqual([["kahf", "Kahf", 1], [null, "Unfiled", 1]]);
    expect(applyRemove(base, 2).streams[0]).toMatchObject({ done: 0, total: 1 });
    expect(applyRemove(applyRemove(base, 2), 3).streams).toEqual([]);
    const added = applyAdd(base, "2026-11-24", { ...entry(-1, "kahf", false), stream: null });
    expect(ids(added, "2026-11-24")).toEqual([-1]);
    expect(added.streams.at(-1)).toMatchObject({ stream: null, name: "Unfiled", total: 1 });
    expect(base.days[0].entries).toHaveLength(2); // the input is never changed, so a rollback is the old object
  });
  it("leaves the log alone for an id it does not hold", () => expect(applyPatch(base, 99, { text: "x" })).toBe(base));
  it("builds a create body for the log: in_log, optional stream, link, deadline and time", () => {
    const d = { ...emptyDraft("2026-11-25"), text: "  call  ", stream: "kahf", link: " https://a.example ", minutes: "5", deadline: "2026-11-30T09:00" };
    expect(createBody(d)).toEqual({ day: "2026-11-25", text: "call", in_log: true, stream: "kahf", link: "https://a.example", tracked_seconds: 300,
      deadline_at: new Date("2026-11-30T09:00").toISOString() });
    expect(createBody({ ...emptyDraft("2026-11-25"), text: "x" })).toEqual({ day: "2026-11-25", text: "x", in_log: true });
  });
  it("checks a draft before sending it", () => {
    const ok = { ...emptyDraft("2026-11-25"), text: "x" };
    expect(draftProblem(ok)).toBeNull();
    expect(draftProblem({ ...ok, text: "  " })).toMatch(/Write/);
    expect(draftProblem({ ...ok, text: "x".repeat(301) })).toMatch(/300/);
    expect(draftProblem({ ...ok, link: "ftp://x" })).toMatch(/http/);
    expect(draftProblem({ ...ok, minutes: "1.5" })).toMatch(/minutes/);
  });
  it("round-trips the deadline input and words banked time", () => {
    const iso = new Date("2026-11-30T09:15").toISOString();
    expect(toLocalInput(iso)).toBe("2026-11-30T09:15");
    expect(fromLocalInput("2026-11-30T09:15")).toBe(iso);
    expect(toLocalInput(null)).toBe("");
    expect([trackedText(0), trackedText(600), trackedText(3900)]).toEqual(["", "10m", "1h 05m"]);
  });
});

describe("weekly log #product tags", () => {
  const products = [
    { block: "kahf", slug: "dns", name: "DNS" }, { block: "kahf", slug: "router", name: "Router" }, { block: "alisha", slug: "cart", name: "Cart" },
    { block: "kahf", slug: "shared", name: "Shared" }, { block: "alisha", slug: "shared", name: "Shared" }, { block: "old", slug: "ghost", name: "Ghost" },
  ];
  const live = new Set(["kahf", "alisha"]);
  const draft = (text: string, stream = "", ps: string[] = []) => ({ ...emptyDraft("2026-11-24"), text, stream, products: ps });

  it("moves a tag of the stream's products out of the text, keeps the rest", () => {
    expect(applyTags(draft("Fix #DNS now #nope", "kahf"), products, live)).toMatchObject({ text: "Fix now #nope", stream: "kahf", products: ["dns"] });
    expect(applyTags(draft("Order #cart", "kahf"), products, live)).toMatchObject({ text: "Order #cart", products: [] });
  });
  it("files an Unfiled entry under the one stream that owns the tag, and leaves ambiguity and archived streams alone", () => {
    expect(applyTags(draft("Basket #cart"), products, live)).toMatchObject({ text: "Basket", stream: "alisha", products: ["cart"] });
    expect(applyTags(draft("Check #shared"), products, live)).toMatchObject({ text: "Check #shared", stream: "", products: [] });
    expect(applyTags(draft("Haunted #ghost"), products, live)).toMatchObject({ text: "Haunted #ghost", stream: "" });
    expect(applyTags(draft("Both #shared #cart"), products, live)).toMatchObject({ stream: "alisha", products: ["shared", "cart"], text: "Both" });
  });
  it("never leaves an empty text, and ignores month names", () => {
    expect(applyTags(draft("#dns", "kahf"), products, live).text).toBe("#dns");
    expect(applyTags(draft("Plan #oct #dns", "kahf"), products, live)).toMatchObject({ text: "Plan #oct", products: ["dns"] });
  });
  it("keeps a new stream's products only", () => {
    expect(pickStream(draft("x", "kahf", ["dns", "shared"]), "alisha", products).products).toEqual(["shared"]);
    expect(pickStream(draft("x", "kahf", ["dns"]), "", products)).toMatchObject({ stream: "", products: [] });
    expect(keepProducts(["dns"], "kahf", products)).toEqual(["dns"]);
  });
  it("hints at tags that are not products here", () => {
    const names = { kahf: "Kahf", alisha: "Alisha" };
    expect(tagHints("a #nope", "kahf", products, names)).toEqual(["#nope is not a product, so it stays in the text."]);
    expect(tagHints("a #cart", "kahf", products, names)[0]).toContain("not of Kahf");
    expect(tagHints("a #shared", "", products, names)[0]).toContain("2 streams");
    expect(tagHints("a #dns", "kahf", [], names)).toHaveLength(1);
  });
  it("sends products with a create and a patch only when there are some or they changed", () => {
    expect(createBody({ ...draft("x", "kahf", ["dns"]) })).toMatchObject({ stream: "kahf", products: ["dns"], in_log: true });
    expect("products" in createBody(draft("x"))).toBe(false);
    const e = { ...entry(1, "kahf", false), products: ["dns"] };
    expect(editBody(e, draftOf(e, "2026-11-23"), { ...draftOf(e, "2026-11-23"), products: ["dns", "router"] })).toEqual({ products: ["dns", "router"] });
    expect(editBody(e, draftOf(e, "2026-11-23"), draftOf(e, "2026-11-23"))).toEqual({});
  });
});

describe("weekly log several entries", () => {
  it("makes one entry per non-empty line and trims list markers", () => {
    expect(splitLines("Item-1\n\n- Item-2\r\n* Item-3\n1. Four\n2) Five\n • Six\n  \n7 up")).toEqual(["Item-1", "Item-2", "Item-3", "Four", "Five", "Six", "7 up"]);
  });
  it("refuses an empty box and more than 50 lines, whole", () => {
    expect(bulkProblem([])).toMatch(/one entry per line/i);
    expect(bulkProblem(Array.from({ length: 51 }, (_, i) => `l${i}`))).toMatch(/At most 50 lines/);
    expect(bulkProblem(Array.from({ length: 50 }, (_, i) => `l${i}`))).toBeNull();
  });
  it("sends in order, goes on after a refusal, reports each failure and leaves only the failed lines", async () => {
    const sent: string[] = [];
    const seen: [string, string | null][] = [];
    const result = await runBulk(["a", "b", "c", "x".repeat(301)], async (line) => { sent.push(line); if (line === "b") throw new Error("unknown stream"); }, (l, e) => seen.push([l.slice(0, 1), e]));
    expect(sent).toEqual(["a", "b", "c"]);
    expect(result.added).toEqual(["a", "c"]);
    expect(result.failed.map((f) => [f.line.slice(0, 1), f.error.slice(0, 14)])).toEqual([["b", "unknown stream"], ["x", "The text is li"]]);
    expect(seen.map(([l, e]) => [l, e === null])).toEqual([["a", true], ["b", false], ["c", true], ["x", false]]);
    expect(remainingText(result)).toBe(`b\n${"x".repeat(301)}`);
  });
});
