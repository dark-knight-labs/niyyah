import type { PipelineItemData, PipelinesData, QuarterStreamData } from "@/lib/vault-types";

/** A stream's open Now items: what the Overview lists under it (the same feed as Plan, dated or not). */
export function openNowItems(pipelines: PipelinesData | null, stream: string): PipelineItemData[] {
  return (pipelines?.streams.find((p) => p.stream === stream)?.items ?? []).filter((item) => item.lane === "now" && !item.done);
}

/** The streams the Overview lists: not archived, and with something to show: a quarter goal, a weekly goal or an open Now item. */
export function overviewStreams(streams: QuarterStreamData[], weekly: ReadonlySet<string>, pipelines: PipelinesData | null): QuarterStreamData[] {
  return streams.filter((s) => s.status !== "archived" && (s.goal.trim() || weekly.has(s.stream) || openNowItems(pipelines, s.stream).length > 0));
}
