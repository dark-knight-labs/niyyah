import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { LATER, matrixRows, quarterWindow, somedayChoices } from "./onething-matrix";
import { demotedGoalDescription, demotedGoalId, laterDescription, laterGoal, quarterSlot } from "./plan-assembly";
import type { ChecklistItemData, PipelineItemData } from "./vault-types";

const SRC = join(__dirname, "..");
const PLANNER_DIRS = [join(SRC, "components", "planner"), join(SRC, "app", "(app)", "plan")];

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return sources(path);
    return /\.(ts|tsx)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [path] : [];
  });
}

function stripComments(code: string): string {
  return code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[\s;{}(),])\/\/.*$/gm, "$1");
}

const item = (line: number, extra: Partial<PipelineItemData> = {}): PipelineItemData => ({
  line, hash: `h${line}`, text: `Task ${line}`, description: "", blocked_by: [], lane: "backlog", checkpoint: null, added: null,
  done_on: null, focus: null, products: [], done: false, age_days: 0, stale: false, goal_ref: null, ...extra,
});
const goal = (id: string, extra: Partial<ChecklistItemData> = {}): ChecklistItemData => ({
  id, text: `Goal ${id}`, done: false, ...extra,
});

describe("B-181: /plan Backlog unification copy guard", () => {
  const plannerFiles = PLANNER_DIRS.flatMap(sources);

  it("never renders 'Later / Backlog', 'Pipeline (', 'Pull from Later', 'Someday (Later)', or user-facing 'Later' on /plan", () => {
    const banned: { name: string; re: RegExp }[] = [
      { name: "Later / Backlog", re: /Later\s*\/\s*Backlog/i },
      { name: "Pipeline tray label", re: /label="Pipeline"|Pipeline\s*\(/ },
      { name: "Pull from Later", re: /Pull from Later/i },
      { name: "Someday (Later)", re: /Someday\s*\(Later\)/i },
      { name: "move/queued Later copy", re: /(?:move|moved|into|queued in)\s+Later\b/i },
      { name: "Later badge/option JSX", re: />Later<|label="later"|\?"\s*later"|:\s*"later"|title="Later"|title:\s*"Later"/ },
      { name: "someday, no quarter placeholder", re: /someday, no quarter/i },
    ];
    const hits = plannerFiles.flatMap((file) => {
      const code = stripComments(readFileSync(file, "utf8"));
      return code.split("\n").flatMap((line, n) =>
        banned.filter((b) => b.re.test(line)).map((b) => `${relative(SRC, file)}:${n + 1} [${b.name}]: ${line.trim()}`),
      );
    });
    expect(hits).toEqual([]);
  });

  it("uses unified 'Backlog' labels across /plan components", () => {
    const matrix = stripComments(readFileSync(join(SRC, "components", "planner", "onething-matrix.tsx"), "utf8"));
    const slot = stripComments(readFileSync(join(SRC, "components", "planner", "quarter-slot.tsx"), "utf8"));
    const picker = stripComments(readFileSync(join(SRC, "components", "planner", "quarter-picker.tsx"), "utf8"));
    const goalCard = stripComments(readFileSync(join(SRC, "components", "planner", "goal-card.tsx"), "utf8"));
    const workCard = stripComments(readFileSync(join(SRC, "components", "planner", "work-card.tsx"), "utf8"));

    expect(matrix).toContain('label="Backlog"');
    expect(matrix).toContain("backlog, no quarter");
    expect(matrix).toContain("queued in Backlog");
    expect(matrix).toContain("Back to Someday (Backlog)");
    expect(matrix).toContain("hideTray");

    expect(slot).toContain("Pull from Backlog →");
    expect(slot).toContain('label="Backlog"');

    expect(picker).toContain("<span>Backlog</span>");
    expect(picker).toContain("Change quarter or move to Backlog");

    expect(goalCard).toContain(">Backlog</button>");
    expect(goalCard).toContain("queued in Backlog");

    expect(workCard).toContain("Someday (Backlog)");
  });
});

describe("B-181: backward-compatible data parsing & consolidated Someday Backlog count", () => {
  it("continues parsing existing prod Quarter goal & Later goal description markers with zero data loss", () => {
    const qGoal = item(1, { description: laterDescription("2026-Q4", "abcd1234", "Ship B-181") });
    expect(laterGoal(qGoal)).toEqual({ quarter: "2026-Q4", id: "abcd1234", text: "Ship B-181" });
    const demoted = item(2, { description: demotedGoalDescription("efgh5678") });
    expect(demotedGoalId(demoted)).toBe("efgh5678");
    expect(somedayChoices(quarterWindow("2026-Q4"))).toEqual(["2026-Q4", "2027-Q1", "2027-Q2", "2027-Q3", LATER]);
  });

  it("consolidates queued quarter goals across quarters and queued Someday tasks into one Backlog total", () => {
    const q4Active = goal("g1111");
    const q4Queued = item(10, { text: "Q4 Overflow", description: laterDescription("2026-Q4", "g2222", "Q4 Overflow") });
    const q1Active = goal("g3333");
    const q1Queued = item(11, { text: "Q1 Overflow", description: laterDescription("2027-Q1", "g4444", "Q1 Overflow") });
    const loose = [item(20, { text: "Loose 1" }), item(21, { text: "Loose 2" }), item(22, { text: "Loose 3" })];

    const slotQ4 = quarterSlot([q4Active], [q4Queued, q1Queued], "2026-Q4");
    const slotQ1 = quarterSlot([q1Active], [q4Queued, q1Queued], "2027-Q1");
    // B-191: every loose Someday task waits in the one Backlog tray (none is exposed above it)
    const totalBacklog = slotQ4.queue.length + slotQ1.queue.length + loose.length;

    expect(slotQ4.queue).toHaveLength(1);
    expect(slotQ1.queue).toHaveLength(1);
    expect(totalBacklog).toBe(5);
  });

  it("B-191: Full /plan Someday cell collapses ALL loose Someday items into the single Backlog tray", () => {
    const matrix = stripComments(readFileSync(join(SRC, "components", "planner", "onething-matrix.tsx"), "utf8"));
    const cell = matrix.slice(matrix.indexOf("function somedayCell("), matrix.indexOf("function nextCell("));
    expect(cell).not.toContain('data-station="someday"');
    expect(cell).not.toContain("splitStage(row.someday)");
    expect(cell).toContain("queuedGoalCount + row.someday.length + row.notes.length");
    expect(cell).toContain("row.someday.map((x) => somedayLine(s, row, x, row.someday))");
    // the loose list renders inside the Backlog AssemblyTray, after it opens and before it closes
    const trayOpen = cell.indexOf('<AssemblyTray label="Backlog"');
    const trayClose = cell.indexOf("</AssemblyTray>", trayOpen);
    const someday = cell.indexOf("row.someday.map(");
    expect(trayOpen).toBeGreaterThan(-1);
    expect(someday).toBeGreaterThan(trayOpen);
    expect(someday).toBeLessThan(trayClose);
    // open blockers stay visible, directly in the cell
    expect(cell.indexOf("row.blockers.map(")).toBeLessThan(trayOpen);
  });

  it("keeps nested items of a queued quarter goal out of loose Someday Backlog", () => {
    const qGoal = item(10, { text: "Sleep After Isha", description: laterDescription("2027-Q2", "g1111111", "Sleep After Isha") });
    const nested = item(11, { text: "Book One", goal_ref: "g1111111" });
    const loose = item(12, { text: "Loose task" });
    const [row] = matrixRows({
      products: [], items: [qGoal, nested, loose], entries: [], quarters: quarterWindow("2026-Q4"),
      linesOf: (q) => (q === "2027-Q2" ? [goal("g2222222")] : []), week: "2026-W50", today: "2026-12-13",
    });
    expect(row.queued.map((i) => i.line)).toEqual([10]);
    expect(row.someday.map((i) => i.line)).toEqual([12]);
  });
});
