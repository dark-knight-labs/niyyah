import { describe, expect, it } from "vitest";
import { extraTags, splitTags, tagsOf } from "./inline-tags";
import { LATER, shownQuarters, somedayChoices } from "./onething-matrix";

describe("inline #tags (B-167)", () => {
  it("splits Latin, hyphenated and Bengali tags and keeps the text whole", () => {
    const text = "Sohag Bhai Recommended Books #alamin-thinks #podcast";
    expect(splitTags(text).filter((p) => p.tag).map((p) => p.text)).toEqual(["#alamin-thinks", "#podcast"]);
    expect(splitTags(text).map((p) => p.text).join("")).toBe(text);
    const bn = "Questions Preparations and Effective Hosting of Podcasts #প্রশ্নবিদ্যা";
    expect(tagsOf(bn)).toEqual(["প্রশ্নবিদ্যা"]); // vowel signs and the virama stay inside the tag
    expect(tagsOf("প্রশ্নবিদ্যা সিরিজ #podcast")).toEqual(["podcast"]);
  });

  it("needs a space or a bracket before #, and lists each tag once", () => {
    expect(tagsOf("issue#12 and C# but (#ok) #ok #a_1")).toEqual(["ok", "a_1"]);
    expect(splitTags("plain text")).toEqual([{ tag: false, text: "plain text" }]);
    expect(splitTags("#first word")).toEqual([{ tag: true, text: "#first" }, { tag: false, text: " word" }]);
  });

  it("extra tags drop the ones typed in the text and the row's own product", () => {
    expect(extraTags("AI Engineering #podcast", ["podcast", "router", "প্রশ্নবিদ্যা"], "router")).toEqual(["প্রশ্নবিদ্যা"]);
    expect(extraTags("x", undefined, null)).toEqual([]);
  });
});

describe("lean matrix helpers (B-167)", () => {
  const Q = ["2026-Q4", "2027-Q1", "2027-Q2", "2027-Q3", "2027-Q4"];
  it("hides every empty quarter by default, the current one too; Show empty quarters lists all", () => {
    const goals = { "2026-Q4": [], "2027-Q2": [{ id: "a", text: "AI Engineering #podcast", done: false }] };
    expect(shownQuarters({ goals }, Q, false)).toEqual(["2027-Q2"]);
    expect(shownQuarters({ goals: {} }, Q, false)).toEqual([]);
    expect(shownQuarters({ goals }, Q, true)).toEqual(Q);
  });

  it("the Someday input writes to any quarter of the stack, current first, or Later (backlog)", () => {
    expect(somedayChoices(Q)).toEqual([...Q, LATER]);
    expect(somedayChoices(Q)[0]).toBe("2026-Q4");
  });
});
