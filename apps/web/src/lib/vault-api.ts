import { api } from "@/lib/api-client";
import { VaultScheduleData } from "@/lib/routine";
import {
  type VisualsData, type ArchiveData, type BatchAction, type ItemBatchData, type ProgressSummaryData,
  BlockConfig,
  BlocksConfigData,
  FeedData,
  ChecklistLine,
  GoalIn,
  HabitFields,
  HabitLevel,
  HabitsData,
  ItemCreate,
  ItemData,
  ItemPatch,
  ItemsData,
  OverlayData,
  OverlayIn,
  ScheduleConfigIn,
  VaultBlocksSeriesData,
  VaultDayData,
  GoogleStatusData,
  NewEvent,
  VaultEvent,
  VaultEventsData,
  VaultLogEntry,
  VaultGoalsData,
  DaysStatusData,
  VaultObjectivesData,
  Lane,
  MonthKey,
  NotebookEntryData,
  NotebookKind,
  NotebooksData,
  WeeklyLogData,
  PipelineItemData,
  PipelinesData,
  ProductData,
  QuarterData,
  StreamChange,
  VaultMonthData,
  VaultEditData,
  VaultStreaksData,
  VaultTaskData,
  VaultWeekData,
} from "@/lib/vault-types";

export const vaultApi = {
  today: () => api.get<VaultDayData>("/vault/today"),
  week: () => api.get<VaultWeekData>("/vault/week"),
  month: (month: string) => api.get<VaultMonthData>(`/vault/month?month=${month}`),
  blocks: (days: number = 30) => api.get<VaultBlocksSeriesData>(`/vault/blocks?days=${days}`),
  streaks: () => api.get<VaultStreaksData>("/vault/streaks"),
  schedule: () => api.get<VaultScheduleData>("/vault/schedule"),
  editAccess: () => api.get<{ allowed: boolean }>("/vault/edit-access"),
  setMode: (day: string, mode: string) => api.put<VaultEditData>(`/vault/day/${day}/mode`, { mode }),
  setVote: (day: string, block: string, stars: number) => api.put<VaultEditData>(`/vault/day/${day}/vote`, { block, stars }),
  addNote: (day: string, section: string, span: string, text: string) => api.post<VaultEditData>(`/vault/day/${day}/notes`, { section, span, text }),
  /** `includeArchivedDone`: keep archived finished tasks (reports; a swept win is still a win). Active views leave it off. */
  tasks: (day: string, includeArchivedDone = false) => api.get<VaultTaskData[]>(`/vault/day/${day}/tasks${includeArchivedDone ? "?include_archived_done=true" : ""}`),
  addTask: (day: string, text: string, stream: string | null = null) => api.post<VaultEditData>(`/vault/day/${day}/tasks`, { text, stream }),
  setTaskStream: (task: VaultTaskData, stream: string | null) => api.put<VaultEditData>("/vault/tasks/stream", { line: task.line, stream }),
  describeTask: (task: VaultTaskData, description: string) => api.put<VaultEditData>("/vault/tasks/description", { line: task.line, description }),
  setTask: (task: VaultTaskData, done: boolean) => api.put<VaultEditData>("/vault/tasks", { path: task.path, line: task.line, hash: task.hash, done }),
  editTask: (task: VaultTaskData, text: string) => api.put<VaultEditData>("/vault/tasks/text", { path: task.path, line: task.line, hash: task.hash, text }),
  moveTask: (task: VaultTaskData, fromDay: string, toDay: string) => api.put<VaultEditData>("/vault/tasks/move", { line: task.line, from_day: fromDay, to_day: toDay }),
  removeTask: (task: VaultTaskData) => api.post<VaultEditData>("/vault/tasks/remove", { path: task.path, line: task.line, hash: task.hash }),
  pins: () => api.get<string[]>("/vault/pins"),
  setPin: (key: string, pinned: boolean) => api.put<string[]>("/vault/pins", { key, pinned }),
  events: (day: string) => api.get<VaultEventsData>(`/vault/day/${day}/events`),
  googleStatus: () => api.get<GoogleStatusData>("/vault/calendar/google/status"),
  googleConnect: () => api.get<{ url: string }>("/vault/calendar/google/connect"),
  addEvent: (day: string, event: NewEvent) => api.post<VaultEvent>(`/vault/day/${day}/events`, event),
  moveEvent: (id: string, to: { day: string; start?: string; end?: string }) => api.put<{ ok: boolean }>(`/vault/events/${encodeURIComponent(id)}`, to),
  removeEvent: (id: string) => api.delete<{ ok: boolean }>(`/vault/events/${encodeURIComponent(id)}`),
  log: (day: string) => api.get<VaultLogEntry[]>(`/vault/day/${day}/log`),
  editLog: (day: string, entry: VaultLogEntry, text: string) => api.put<VaultEditData>(`/vault/day/${day}/log`, { index: entry.index, hash: entry.hash, text }),
  removeLog: (day: string, entry: VaultLogEntry) => api.post<VaultEditData>(`/vault/day/${day}/log/remove`, { index: entry.index, hash: entry.hash }),
  goals: () => api.get<VaultGoalsData>("/vault/goals"),
  saveGoals: (items: GoalIn[]) => api.put<VaultGoalsData>("/vault/config/goals", { items }),
  objectives: () => api.get<VaultObjectivesData>("/vault/objectives"),
  setObjective: (stream: string, change: { text?: string; done?: boolean; checkpoint?: MonthKey | "" }) =>
    api.put<VaultObjectivesData>("/vault/objectives", { stream, ...change }),
  quarter: () => api.get<QuarterData>("/vault/quarter"),
  setSuperObjective: (text: string, arabic?: string) => api.put<QuarterData>("/vault/quarter", { text, arabic }),
  tickStreamItem: (stream: string, scope: string, id: string, done: boolean) =>
    api.put<QuarterData>("/vault/quarter/stream/item", { stream, scope, id, done }),
  tickGoalItem: (id: string, done: boolean) => api.put<VaultGoalsData>("/vault/goals/item", { id, done }),
  updateStream: (stream: string, change: StreamChange) => api.put<QuarterData>("/vault/quarter/stream", { stream, ...change }),
  addStream: (stream: string, change: StreamChange & { name: string }) => api.post<QuarterData>("/vault/quarter/stream", { stream, ...change }),
  focusPipelineItem: (stream: string, item: PipelineItemData) =>
    api.put<VaultEditData>("/vault/pipeline/focus", { stream, line: item.line, hash: item.hash }),
  renamePipelineItem: (stream: string, item: PipelineItemData, text: string) =>
    api.put<VaultEditData>("/vault/pipeline/text", { stream, line: item.line, hash: item.hash, text }),
  describePipelineItem: (stream: string, item: PipelineItemData, description: string) =>
    api.put<VaultEditData>("/vault/pipeline/description", { stream, line: item.line, hash: item.hash, description }),
  blockPipelineItem: (stream: string, item: PipelineItemData, ids: string[]) =>
    api.put<VaultEditData>("/vault/pipeline/blocked-by", { stream, line: item.line, hash: item.hash, ids }),
  pipelines: (includeArchivedDone = false) => api.get<PipelinesData>(`/vault/pipelines${includeArchivedDone ? "?include_archived_done=true" : ""}`),
  addPipelineItems: (stream: string, texts: string[], lane: Lane = "backlog", descriptions?: string[]) =>
    api.post<VaultEditData>(`/vault/pipeline/${stream}/items`, { texts, lane, descriptions }),
  movePipelineItem: (stream: string, item: PipelineItemData, lane: Lane) =>
    api.put<VaultEditData>("/vault/pipeline/move", { stream, line: item.line, hash: item.hash, lane }),
  tagPipelineItem: (stream: string, item: PipelineItemData, checkpoint: MonthKey | "") =>
    api.put<VaultEditData>("/vault/pipeline/checkpoint", { stream, line: item.line, hash: item.hash, checkpoint }),
  setPipelineGoal: (stream: string, item: PipelineItemData, goalRef: string | null) =>
    api.put<VaultEditData>("/vault/pipeline/goal", { stream, line: item.line, hash: item.hash, goal_ref: goalRef }),
  /** One label, or none to clear it: a month ("2026-11") or a day (ISO). */
  setPipelineLabel: (stream: string, item: PipelineItemData, label: { month?: string; day?: string }) =>
    api.put<VaultEditData>("/vault/pipeline/label", { stream, line: item.line, hash: item.hash, month: label.month ?? null, day: label.day ?? null }),
  reorderPipelineItem: (stream: string, item: PipelineItemData, direction: "up" | "down") =>
    api.put<VaultEditData>("/vault/pipeline/reorder", { stream, line: item.line, hash: item.hash, direction }),
  removePipelineItem: (stream: string, item: PipelineItemData) =>
    api.post<VaultEditData>("/vault/pipeline/remove", { stream, line: item.line, hash: item.hash }),
  /** The weekly log of one week ("2026-W48"; default this week), using the schedule week start. */
  weeklyLog: (week?: string) => api.get<WeeklyLogData>(`/vault/weekly-log${week ? `?week=${week}` : ""}`),
  notebooks: () => api.get<NotebooksData>("/vault/notebooks"),
  addNotebookEntry: (stream: string, kind: NotebookKind, title: string, body: string) =>
    api.post<VaultEditData>(`/vault/notebook/${stream}/entries`, { kind, title, body }),
  editNotebookEntry: (stream: string, entry: NotebookEntryData, title: string, body: string) =>
    api.put<VaultEditData>("/vault/notebook/entry", { stream, line: entry.line, hash: entry.hash, title, body }),
  setBlocker: (stream: string, entry: NotebookEntryData, open: boolean) =>
    api.put<VaultEditData>("/vault/notebook/blocker", { stream, line: entry.line, hash: entry.hash, open }),
  removeNotebookEntry: (stream: string, entry: NotebookEntryData) =>
    api.post<VaultEditData>("/vault/notebook/remove", { stream, line: entry.line, hash: entry.hash }),
  blocksConfig: () => api.get<BlocksConfigData>("/vault/config/blocks"),
  saveBlocks: (blocks: BlockConfig[]) => api.put<BlocksConfigData>("/vault/config/blocks", { blocks }),
  saveSchedule: (body: ScheduleConfigIn) => api.put<VaultScheduleData>("/vault/config/schedule", body),
  feeds: () => api.get<FeedData[]>("/vault/config/feeds"),
  addFeed: (name: string, url: string) => api.post<FeedData>("/vault/config/feeds", { name, url }),
  removeFeed: (id: number) => api.delete(`/vault/config/feeds/${id}`),
  /** Plan v3: replace a block's goal lines in a quarter (this or a later one; the quarter row is created when missing). */
  setPlanGoals: (stream: string, quarter: string, goals: ChecklistLine[]) => api.put<VaultEditData>("/vault/plan/goals", { stream, quarter, goals }),
  products: (block?: string) => api.get<{ products: ProductData[] }>(`/vault/products${block ? `?block=${block}` : ""}`),
  addProduct: (block: string, name: string) => api.post<{ products: ProductData[] }>("/vault/products", { block, name }),
  renameProduct: (id: number, name: string) => api.put<{ products: ProductData[] }>(`/vault/products/${id}`, { name }),
  deleteProduct: (id: number) => api.delete<{ products: ProductData[]; tasks: number; goals: number }>(`/vault/products/${id}`),
  reorderProducts: (block: string, ids: number[]) => api.put<{ products: ProductData[] }>("/vault/products/reorder", { block, ids }),
  /** Set which of the block's products a task has (its other tags stay). */
  setPipelineProducts: (stream: string, item: PipelineItemData, products: string[]) =>
    api.put<VaultEditData>("/vault/pipeline/products", { stream, line: item.line, hash: item.hash, products }),
  /** Make a task a habit; the task is deleted in the same transaction. Answers with the habits and the new one's id. */
  taskToHabit: (stream: string, item: PipelineItemData) =>
    api.post<HabitsData & { habit_id: number }>("/vault/pipeline/to-habit", { stream, line: item.line, hash: item.hash }),
  /** Convert a pipeline task into an open notebook blocker and delete the task in one transaction. */
  taskToBlocker: (stream: string, item: PipelineItemData) =>
    api.post<VaultEditData & { entry_id: number; blocker_id: string }>("/vault/pipeline/to-blocker", { stream, line: item.line, hash: item.hash }),
  /** Convert a notebook blocker into a pipeline task, clean dangling blocked_by refs, and remove the blocker in one transaction. */
  blockerToTask: (stream: string, entry: NotebookEntryData, lane: "now" | "next" | "backlog" = "next") =>
    api.post<VaultEditData & { item_id: number }>("/vault/notebook/to-task", { stream, line: entry.line, hash: entry.hash, lane }),
  habits: () => api.get<HabitsData>("/vault/habits"),
  addHabit: (body: { name: string; block: string; anchor?: string; per_week?: number; minimum?: string; stream?: string }) =>
    api.post<HabitsData>("/vault/habits", body),
  updateHabit: (id: number, fields: HabitFields) => api.put<HabitsData>(`/vault/habits/${id}`, fields),
  removeHabit: (id: number) => api.delete<HabitsData>(`/vault/habits/${id}`),
  checkHabit: (id: number, day: string, level: HabitLevel | null) => api.put<HabitsData>(`/vault/habits/${id}/check`, { day, level }),
  status: () => api.get<DaysStatusData>("/vault/status"),
  /** Own items and calendar events from `from` to `to` (YYYY-MM-DD, at most 14 days). */
  items: (from: string, to: string, overdueBefore?: string, week?: string) =>
    api.get<ItemsData>(`/vault/items?from=${from}&to=${to}${overdueBefore ? `&overdue_before=${overdueBefore}` : ""}${week ? `&week=${week}` : ""}`),
  /** Archived items, newest first; `q` searches titles. */
  archive: (q = "", stream?: string, limit = 50, offset = 0) =>
    api.get<ArchiveData>(`/vault/archive?${new URLSearchParams({ q, ...(stream ? { stream } : {}), limit: String(limit), offset: String(offset) })}`),
  /** One action on many own items, all or none. */
  batchItems: (action: BatchAction, ids: number[], extra: { day?: string; target_week?: string } = {}) =>
    api.post<ItemBatchData>("/vault/items/batch", { action, ids, ...extra }),
  /** Persist the order of a day's items. */
  reorderItems: (ids: number[]) => api.put<{ items: ItemData[] }>("/vault/items/reorder", { ids }),
  /** The Progress page in one read. */
  visuals: () => api.get<VisualsData>("/vault/visuals"),
  progressSummary: (days = 365) => api.get<ProgressSummaryData>(`/vault/progress-summary?days=${days}`),
  addItem: (item: ItemCreate) => api.post<ItemData>("/vault/items", item),
  patchItem: (id: number, change: ItemPatch) => api.patch<ItemData>(`/vault/items/${id}`, change),
  /** Move an own item off `fromDay` the way a task drag always has: its due, scheduled and start dates on that day follow it. */
  moveItem: (id: number, fromDay: string, toDay: string) => api.put<VaultEditData>("/vault/tasks/move", { line: id, from_day: fromDay, to_day: toDay }),
  removeItem: (id: number) => api.delete(`/vault/items/${id}`),
  /** Annotate a calendar event by its key; the first write creates its annotation. */
  annotate: (overlay: OverlayIn) => api.put<OverlayData>("/vault/items/overlay", overlay),
};
