import type { PipelineItemData, PipelinesData, QuarterStreamData } from "@/lib/vault-types";

/** A stream's open Now items: what the Overview lists under it (the same feed as Plan, dated or not). */
export function openNowItems(pipelines: PipelinesData | null, stream: string): PipelineItemData[] {
  return (pipelines?.streams.find((p) => p.stream === stream)?.items ?? []).filter((item) => item.lane === "now" && !item.done);
}

/** The streams the Overview lists: not archived, and with something to show: a quarter goal, a weekly goal or an open Now item. */
export function overviewStreams(streams: QuarterStreamData[], weekly: ReadonlySet<string>, pipelines: PipelinesData | null): QuarterStreamData[] {
  return streams.filter((s) => s.status !== "archived" && (s.goal.trim() || weekly.has(s.stream) || openNowItems(pipelines, s.stream).length > 0));
}

/** Run an Overview Done write. Returns the message to show when it is rejected (an item deleted in another tab answers 404), else null.
 * The list is refreshed either way, so a row that is gone does not stay on screen. */
export async function tickOutcome(write: () => Promise<unknown>, refresh: () => void): Promise<string | null> {
  try {
    await write();
    return null;
  } catch (err) {
    return err instanceof Error && err.message ? err.message : "Could not mark it done";
  } finally {
    refresh();
  }
}
