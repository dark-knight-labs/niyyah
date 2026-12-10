import type { QuarterData, VisualItem, VisualsData } from "./vault-types";

export const sampleVisuals: VisualsData = {
  today: "2026-12-10",
  start: "2026-12-06",
  end: "2026-12-12",
  week: "2026-W50",
  items: [],
  wins: [],
  objectives: [],
  blockers: [],
  checks: [],
  votes: [],
};
export const sampleQuarter: QuarterData = {
  quarter: "2026-Q4",
  starts: null,
  ends: null,
  objective: "Finish the atlas",
  objective_ar: "",
  week_of_quarter: 9,
  weeks_in_quarter: 13,
  current_month: "dec",
  months: ["oct", "nov", "dec"],
  colors: [],
  icons: [],
  streams: ["কাজ!", "কাজ?"].map((stream) => ({
    stream,
    name: stream,
    color: "teal",
    slot: "",
    icon: "",
    weekly: true,
    status: "committed",
    goal: "",
    goal_checklist: [],
    checkpoints: [],
  })),
};
export function sampleItem(id: number, extra: Partial<VisualItem> = {}): VisualItem {
  return {
    id,
    day: null,
    title: "Item " + id,
    status: "open",
    done: false,
    weight: 0,
    stream: "কাজ!",
    products: [],
    all_day: true,
    start_min: null,
    end_min: null,
    added_on: null,
    focus_week: null,
    blocked_by: [],
    ...extra,
  };
}
