import { describe, expect, it } from "vitest";
import {
  DEFAULT_MATRIX_VARIANT,
  MATRIX_DENSITY_KEY,
  MATRIX_VARIANTS,
  MATRIX_VARIANT_KEY,
  MATRIX_VARIANT_OPTIONS,
  defaultRailTab,
  matrixRowKey,
  matrixRows,
  parseMatrixDensity,
  parseMatrixVariant,
  pickRowKey,
  primaryRowGoal,
  resolveMatrixVariant,
  revealRowKey,
  rowHiddenDepth,
  rowQuarterTabs,
  rowTotalNested,
  streamMatrixSummary,
} from "./onething-matrix";
import { demotedGoalDescription, laterDescription } from "./plan-assembly";
import type { ChecklistItemData, NotebookEntryData, PipelineItemData, ProductData } from "./vault-types";

const Q = ["2026-Q4", "2027-Q1", "2027-Q2", "2027-Q3"];

const products: ProductData[] = [
  { id: 1, block: "work", slug: "core", name: "Core", position: 0, tasks: 0, goals: 0 },
  { id: 2, block: "work", slug: "mobile", name: "Mobile", position: 1, tasks: 0, goals: 0 },
  { id: 3, block: "work", slug: "docs", name: "Docs", position: 2, tasks: 0, goals: 0 },
];

const item = (line: number, extra: Partial<PipelineItemData> = {}): PipelineItemData => ({
  line, hash: `h${line}`, text: `Task ${line}`, description: "", blocked_by: [], lane: "backlog", checkpoint: null, added: null,
  done_on: null, focus: null, products: [], done: false, age_days: 0, stale: false, goal_ref: null, ...extra,
});

const note = (line: number, extra: Partial<NotebookEntryData> = {}): NotebookEntryData => ({
  line, id: `n${line}`, hash: "", kind: "idea", title: `Note ${line}`, date: null, body: "", open: null, url: null, ...extra,
});

const goal = (id: string, extra: Partial<ChecklistItemData> = {}): ChecklistItemData => ({
  id, text: `Goal ${id}`, done: false, ...extra,
});

describe("B-190 density persistence & negative controls", () => {
  it("defaults to compact for missing or bogus storage values and accepts only exact full", () => {
    expect(MATRIX_DENSITY_KEY).toBe("niy-plan-matrix-density-v1");
    expect(parseMatrixDensity(null)).toBe("compact");
    expect(parseMatrixDensity(undefined)).toBe("compact");
    expect(parseMatrixDensity("")).toBe("compact");
    expect(parseMatrixDensity("compact")).toBe("compact");
    expect(parseMatrixDensity("FULL")).toBe("compact");
    expect(parseMatrixDensity("expanded")).toBe("compact");
    expect(parseMatrixDensity("true")).toBe("compact");
    expect(parseMatrixDensity("full")).toBe("full");
  });
});

describe("B-190 dual-variant layout preference & URL override", () => {
  it("parses valid variants and short aliases, falling back to accordion default on bogus values", () => {
    expect(MATRIX_VARIANT_KEY).toBe("niy-plan-matrix-variant-v1");
    expect(DEFAULT_MATRIX_VARIANT).toBe("accordion");
    expect(parseMatrixVariant(null)).toBe("accordion");
    expect(parseMatrixVariant(undefined)).toBe("accordion");
    expect(parseMatrixVariant("")).toBe("accordion");
    expect(parseMatrixVariant("accordion")).toBe("accordion");
    expect(parseMatrixVariant("a")).toBe("accordion");
    expect(parseMatrixVariant("A")).toBe("accordion");
    expect(parseMatrixVariant("stream-groups")).toBe("stream-groups");
    expect(parseMatrixVariant("d")).toBe("stream-groups");
    expect(parseMatrixVariant("D")).toBe("stream-groups");
    expect(parseMatrixVariant("  stream-groups  ")).toBe("stream-groups");
    // Negative controls: unknown variants always default to accordion
    expect(parseMatrixVariant("b")).toBe("accordion");
    expect(parseMatrixVariant("c")).toBe("accordion");
    expect(parseMatrixVariant("cards")).toBe("accordion");
    expect(parseMatrixVariant("full")).toBe("accordion");
  });

  it("resolves explicit ?variant=a|d overrides read-only without dropping stored preference on invalid params", () => {
    // Explicit URL override wins over stored value
    expect(resolveMatrixVariant("accordion", "d")).toBe("stream-groups");
    expect(resolveMatrixVariant("accordion", "stream-groups")).toBe("stream-groups");
    expect(resolveMatrixVariant("stream-groups", "a")).toBe("accordion");
    expect(resolveMatrixVariant("stream-groups", "accordion")).toBe("accordion");
    // Missing or invalid URL param preserves stored preference
    expect(resolveMatrixVariant("stream-groups", null)).toBe("stream-groups");
    expect(resolveMatrixVariant("stream-groups", undefined)).toBe("stream-groups");
    expect(resolveMatrixVariant("stream-groups", "")).toBe("stream-groups");
    expect(resolveMatrixVariant("stream-groups", "b")).toBe("stream-groups");
    expect(resolveMatrixVariant("stream-groups", "invalid")).toBe("stream-groups");
    expect(resolveMatrixVariant("accordion", "invalid")).toBe("accordion");
  });

  it("exposes MATRIX_VARIANT_OPTIONS covering every MatrixVariant with Row accordion first and clean copy", () => {
    expect(MATRIX_VARIANT_OPTIONS.map((o) => o.id)).toEqual([...MATRIX_VARIANTS]);
    expect(MATRIX_VARIANT_OPTIONS[0].id).toBe("accordion");
    expect(MATRIX_VARIANT_OPTIONS[0].label).toBe("Row accordion");
    expect(MATRIX_VARIANT_OPTIONS[1].id).toBe("stream-groups");
    expect(MATRIX_VARIANT_OPTIONS[1].label).toBe("Stream groups");
    for (const opt of MATRIX_VARIANT_OPTIONS) {
      expect(opt.hint.trim().length).toBeGreaterThan(0);
      expect(opt.hint).not.toMatch(/\bOverview\b|\bLater\b/i);
    }
  });
});

describe("B-190 active-goal headline selection & empty-quarter fallback", () => {
  it("picks current quarter active goal first, falls back to earliest future active goal, or returns null", () => {
    const [core, mobile, docs] = matrixRows({
      products,
      items: [
        // Queued goal in current quarter for mobile (not active — slot is open)
        item(10, { products: ["mobile"], description: laterDescription("2026-Q4", "gq4m0001", "Queued Q4") }),
      ],
      entries: [],
      quarters: Q,
      linesOf: (q) => {
        if (q === "2026-Q4") {
          return [
            goal("gc4a", { product: "core" }),
            goal("gm4d", { product: "mobile", done: true }),
          ];
        }
        if (q === "2027-Q1") return [goal("gc1a", { product: "core" }), goal("gm1a", { product: "mobile" })];
        if (q === "2027-Q2") return [goal("gm2a", { product: "mobile" })];
        return [];
      },
      week: "2026-W51",
      today: "2026-12-15",
    });

    // Core has active 26'Q4 goal -> not fallback
    expect(primaryRowGoal(core, Q, "2026-Q4")).toEqual({
      quarter: "2026-Q4",
      goal: expect.objectContaining({ id: "gc4a" }),
      isFallback: false,
    });

    // Mobile has only a done + queued goal in 26'Q4 -> falls back to earliest future active goal (27'Q1)
    expect(primaryRowGoal(mobile, Q, "2026-Q4")).toEqual({
      quarter: "2027-Q1",
      goal: expect.objectContaining({ id: "gm1a" }),
      isFallback: true,
    });

    // Docs has no goals at all -> empty
    expect(primaryRowGoal(docs, Q, "2026-Q4")).toEqual({
      quarter: null,
      goal: null,
      isFallback: false,
    });
  });
});

describe("B-190 hidden-depth count & stress-test across 4 quarters", () => {
  it("computes exact hidden-depth breakdown without double-counting nested items in Next/Now", () => {
    const items: PipelineItemData[] = [
      // Queued goals: 2 in 26'Q4, 1 in 27'Q1
      item(1, { products: ["core"], description: laterDescription("2026-Q4", "gq4q1", "Queued Q4 one") }),
      item(2, { products: ["core"], description: laterDescription("2026-Q4", "gq4q2", "Queued Q4 two") }),
      item(3, { products: ["core"], description: laterDescription("2027-Q1", "gq1q1", "Queued Q1 one") }),
      // Nested under 26'Q4 active goal (gc4a): 2 done, 1 backlog, 1 active Next, 1 queued Next => 5 total nested, 3 hidden-only nested
      item(11, { products: ["core"], lane: "done", done: true, goal_ref: "gc4a" }),
      item(12, { products: ["core"], lane: "done", done: true, goal_ref: "gc4a" }),
      item(13, { products: ["core"], lane: "backlog", goal_ref: "gc4a" }),
      item(14, { products: ["core"], lane: "next", label_month: "2026-12", goal_ref: "gc4a" }),
      item(15, { products: ["core"], lane: "next", label_month: "2026-12", goal_ref: "gc4a" }),
      // Extra Next queued items (2 more -> 4 total Next: 1 active + 3 queued)
      item(16, { products: ["core"], lane: "next", label_month: "2027-01" }),
      item(17, { products: ["core"], lane: "next" }),
      // Now items (3 total: 1 active domino + 2 queued)
      item(21, { products: ["core"], lane: "now", focus: "2026-W51" }),
      item(22, { products: ["core"], lane: "now" }),
      item(23, { products: ["core"], lane: "now" }),
      // Nested under future goals (gc1a: 2 backlog + 1 done; gc2a: 1 backlog) -> 4 hidden nested
      item(31, { products: ["core"], lane: "done", done: true, goal_ref: "gc1a" }),
      item(32, { products: ["core"], lane: "backlog", goal_ref: "gc1a" }),
      item(33, { products: ["core"], lane: "backlog", goal_ref: "gc1a" }),
      item(34, { products: ["core"], lane: "backlog", goal_ref: "gc2a" }),
      // Loose Someday items (1 plain + 1 demoted goal with 1 nested backlog child)
      item(41, { products: ["core"], lane: "backlog", text: "Loose exploration" }),
      item(42, { products: ["core"], lane: "backlog", text: "Demoted goal", description: demotedGoalDescription("gdem0001") }),
      item(43, { products: ["core"], lane: "backlog", text: "Child of demoted", goal_ref: "gdem0001" }),
      // Minimal row (docs): 1 Next + 1 Now, zero depth
      item(51, { products: ["docs"], lane: "next", label_month: "2026-12" }),
      item(52, { products: ["docs"], lane: "now" }),
    ];

    const entries: NotebookEntryData[] = [
      note(1, { kind: "blocker", open: true, title: "Waiting on vendor review" }),
      note(2, { kind: "idea", title: "Architecture note one" }),
      note(3, { kind: "meeting", title: "Sync notes two" }),
    ];

    const rows = matrixRows({
      products,
      items,
      entries,
      quarters: Q,
      linesOf: (q) => {
        if (q === "2026-Q4") {
          return [
            goal("gc4a", { product: "core" }),
            goal("gc4done", { product: "core", done: true }),
            goal("gd4a", { product: "docs" }),
          ];
        }
        if (q === "2027-Q1") return [goal("gc1a", { product: "core" })];
        if (q === "2027-Q2") return [goal("gc2a", { product: "core" })];
        if (q === "2027-Q3") return [goal("gc3a", { product: "core" })];
        return [];
      },
      week: "2026-W51",
      today: "2026-12-15",
    });

    const core = rows.find((r) => r.slug === "core")!;
    const docs = rows.find((r) => r.slug === "docs")!;
    const unassigned = rows.find((r) => r.slug === "none")!;

    const coreDepth = rowHiddenDepth(core, Q, "2026-Q4", items);
    expect(coreDepth).toEqual({
      otherActiveGoals: 3, // 27'Q1, 27'Q2, 27'Q3
      queuedGoals: 3,      // 2 in 26'Q4 + 1 in 27'Q1
      nested: 8,           // 3 under gc4a (done/backlog) + 3 under gc1a + 1 under gc2a + 1 under demoted gdem0001
      blockers: 0,         // stream-level blockers live on Unassigned row
      notes: 0,
      someday: 2,          // lines 41 & 42 (line 43 is nested under demoted goal)
      doneGoals: 1,        // gc4done
      queuedNext: 3,       // 4 Next items - 1 active
      queuedNow: 2,        // 3 Now items - 1 active
      total: 22,
    });
    expect(rowTotalNested(core, Q, items)).toBe(10); // includes the 2 gc4a items currently in Next

    // Minimal row with 1 active goal, 1 Next, 1 Now -> total 0 (triggers subtle "⋯")
    const docsDepth = rowHiddenDepth(docs, Q, "2026-Q4", items);
    expect(docsDepth.total).toBe(0);

    // Unassigned row holds stream-level blockers + notes
    const unassignedDepth = rowHiddenDepth(unassigned, Q, "2026-Q4", items);
    expect(unassignedDepth.blockers).toBe(1);
    expect(unassignedDepth.notes).toBe(2);
    expect(unassignedDepth.total).toBe(3);

    // Stream summary aggregates across all rows
    const summary = streamMatrixSummary(rows, products, Q, items);
    expect(summary).toEqual({
      productCount: 3,
      rowCount: 4, // core, mobile, docs, none
      openGoals: 8, // core: 4 active + 3 queued = 7; docs: 1 active = 1
      openBlockers: 1,
      totalNested: 10,
    });
  });
});

describe("B-190 Quarter Timeline Tab Rail builder", () => {
  it("builds quarter, Queued, and Done tabs with counts and honors Show empty quarters", () => {
    const items: PipelineItemData[] = [
      item(1, { products: ["core"], description: laterDescription("2026-Q4", "gq4q1", "Q4 queued") }),
      item(2, { products: ["core"], description: laterDescription("2027-Q1", "gq1q1", "Q1 queued") }),
      item(11, { products: ["core"], lane: "done", done: true, goal_ref: "gc4a" }),
      item(12, { products: ["core"], lane: "backlog", goal_ref: "gc4a" }),
      item(13, { products: ["core"], lane: "backlog", goal_ref: "gc4a" }),
      item(21, { products: ["core"], lane: "done", done: true, goal_ref: "gc1a" }),
      item(22, { products: ["core"], lane: "backlog", goal_ref: "gc1a" }),
    ];

    const [core, , docs] = matrixRows({
      products,
      items,
      entries: [],
      quarters: Q,
      linesOf: (q) => {
        if (q === "2026-Q4") return [goal("gc4a", { product: "core" }), goal("gc4d", { product: "core", done: true })];
        if (q === "2027-Q1") return [goal("gc1a", { product: "core" })];
        return [];
      },
      week: "2026-W51",
      today: "2026-12-15",
    });

    // Empty quarters hidden: only 26'Q4 and 27'Q1 + Queued (2) + Done (1)
    const compactTabs = rowQuarterTabs(core, Q, "2026-Q4", items, false);
    expect(compactTabs.map((t) => `${t.id}:${t.label}(${t.countText})`)).toEqual([
      "2026-Q4:26'Q4 · Active(1/3)",
      "2027-Q1:27'Q1(1/2 · +1)",
      "queued:Queued(2)",
      "done:Done(1)",
    ]);

    // Show empty quarters ON: includes 27'Q2 (empty) and 27'Q3 (empty)
    const allTabs = rowQuarterTabs(core, Q, "2026-Q4", items, true);
    expect(allTabs.map((t) => `${t.id}:${t.label}(${t.countText})`)).toEqual([
      "2026-Q4:26'Q4 · Active(1/3)",
      "2027-Q1:27'Q1(1/2 · +1)",
      "2027-Q2:27'Q2(empty)",
      "2027-Q3:27'Q3(empty)",
      "queued:Queued(2)",
      "done:Done(1)",
    ]);

    // Row with zero goals still shows current quarter tab as empty
    const emptyTabs = rowQuarterTabs(docs, Q, "2026-Q4", items, false);
    expect(emptyTabs.map((t) => `${t.id}:${t.label}(${t.countText})`)).toEqual([
      "2026-Q4:26'Q4(empty)",
    ]);

    // defaultRailTab keeps valid preference and falls back cleanly when preference disappears
    expect(defaultRailTab(compactTabs, "2026-Q4", "2026-Q4", "queued")).toBe("queued");
    expect(defaultRailTab(compactTabs, "2026-Q4", "2026-Q4", "2027-Q2")).toBe("2026-Q4");
    expect(defaultRailTab(emptyTabs, null, "2026-Q4", "done")).toBe("2026-Q4");
  });
});

describe("B-190 smart auto-open helpers (revealRowKey & pickRowKey)", () => {
  it("opens only when a captured item or picked domino is hidden behind a collapsed row", () => {
    const items: PipelineItemData[] = [
      item(1, { products: ["core"], lane: "now", focus: "2026-W51" }),
      item(2, { products: ["core"], lane: "now" }),
      item(3, { products: ["core"], lane: "next", label_month: "2026-12" }),
      item(4, { products: ["mobile"], lane: "backlog" }),
      item(5, { products: ["docs"], lane: "now" }),
    ];
    const rows = matrixRows({
      products,
      items,
      entries: [],
      quarters: Q,
      linesOf: () => [],
      week: "2026-W51",
      today: "2026-12-15",
    });

    // Core has 2 Now items (queued behind WIP=1) -> reveal opens core
    expect(revealRowKey("work", "now", "core", rows)).toBe(matrixRowKey("work", "core"));
    // Core has only 1 Next item (already visible on 1-line row) -> no auto-open needed
    expect(revealRowKey("work", "next", "core", rows)).toBeNull();
    // Mobile has a Someday item (always inside workspace drawer) -> reveal opens mobile
    expect(revealRowKey("work", "someday", "mobile", rows)).toBe("work:mobile");
    // Docs has 1 Now item (visible) -> no auto-open needed
    expect(revealRowKey("work", "now", "docs", rows)).toBeNull();

    // Pick: line 1 is active Now on core (already visible) -> null
    expect(pickRowKey("work", 1, products, items, rows)).toBeNull();
    // Pick: line 2 is queued Now on core (hidden) -> opens work:core
    expect(pickRowKey("work", 2, products, items, rows)).toBe("work:core");
    // Pick: line 4 is Someday on mobile (hidden) -> opens work:mobile
    expect(pickRowKey("work", 4, products, items, rows)).toBe("work:mobile");
  });
});
