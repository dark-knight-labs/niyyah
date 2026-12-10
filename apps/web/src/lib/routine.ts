import { CalculationMethod, Coordinates, Madhab, PrayerTimes } from "adhan";

export interface ScheduleBlockData {
  block: string;
  start: string;
  end: string;
  what: string;
  /** The stream that owns this slot (shown on the Overview), if the schedule names one. */
  stream?: string | null;
}

export interface ScheduleMeta {
  city: string | null;
  lat: number | null;
  lon: number | null;
  tz: string;
  method: string;
  madhab: string;
  /** Weekdays ("mon".."sun") that use the weekend schedule. */
  weekend_days: string[];
  week_start?: number;
}

/** Prayer times need a location; a new account has none until it sets one in Settings. */
export const hasLocation = (meta: ScheduleMeta) => meta.lat != null && meta.lon != null;

export interface VaultScheduleData {
  meta: ScheduleMeta;
  days: Record<string, ScheduleBlockData[]>;
  errors: string[];
}

export const PRAYERS = ["fajr", "dhuhr", "asr", "maghrib", "isha"] as const;
export type Prayer = (typeof PRAYERS)[number];
export type DayType = "weekday" | "weekend";

export type RoutineBlock = string; // a key of the user's blocks (see useBlocks)

export interface ResolvedBlock {
  block: RoutineBlock;
  startMin: number; // 0..1439
  endMin: number; // startMin < endMin <= startMin + 1440 (may exceed 1440 when crossing midnight)
  what: string;
  stream: string | null;
}

export interface ResolvedDay {
  dayType: DayType;
  prayers: Record<Prayer, number>; // minutes since midnight in schedule tz
  sunrise: number;
  blocks: ResolvedBlock[];
  warnings: string[];
}

const METHODS: Record<string, () => ReturnType<typeof CalculationMethod.Karachi>> = {
  karachi: CalculationMethod.Karachi,
  mwl: CalculationMethod.MuslimWorldLeague,
  isna: CalculationMethod.NorthAmerica,
  egyptian: CalculationMethod.Egyptian,
  ummalqura: CalculationMethod.UmmAlQura,
  dubai: CalculationMethod.Dubai,
  qatar: CalculationMethod.Qatar,
  kuwait: CalculationMethod.Kuwait,
  singapore: CalculationMethod.Singapore,
  turkey: CalculationMethod.Turkey,
  tehran: CalculationMethod.Tehran,
  moonsighting: CalculationMethod.MoonsightingCommittee,
};

const TIME_RE = /^(?:(\d{1,2}):(\d{2})|(fajr|sunrise|dhuhr|asr|maghrib|isha)(?:([+-])(\d+))?)$/;

/** One formatter per locale, zone and option set: building an Intl.DateTimeFormat costs far more than using it. */
const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(locale: string, tz: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${locale}|${tz}|${JSON.stringify(options)}`;
  let f = formatters.get(key);
  if (!f) { f = new Intl.DateTimeFormat(locale, { timeZone: tz, ...options }); formatters.set(key, f); }
  return f;
}

/** Minutes since midnight of `date` as seen in `tz`. */
function minutesInTz(date: Date, tz: string): number {
  const parts = formatter("en-GB", tz, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(date);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return get("hour") * 60 + get("minute");
}

/** Calendar date (y, m, d) of `date` as seen in `tz`. */
function ymdInTz(date: Date, tz: string): [number, number, number] {
  const parts = formatter("en-CA", tz, { year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return [get("year"), get("month"), get("day")];
}

/**
 * An instant at local noon of the ISO date in `tz`, so every reading of it in that zone (date, weekday, prayer times) lands
 * on `iso`. UTC noon does not: in zones at UTC+12 and beyond it is already the next day. Noon never meets a DST change.
 */
export function noonInTz(iso: string, tz: string): Date {
  const [y, m, d] = iso.split("-").map(Number);
  const wanted = Date.UTC(y, m - 1, d, 12);
  let guess = wanted;
  for (let i = 0; i < 2; i++) {
    const p = formatter("en-GB", tz, { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(guess));
    const get = (type: string) => Number(p.find((x) => x.type === type)?.value);
    guess += wanted - Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"));
  }
  return new Date(guess);
}

/** "YYYY-MM-DD" of `date` as seen in `tz`. */
export function dateInTz(date: Date, tz: string): string {
  const [y, m, d] = ymdInTz(date, tz);
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

export function dayTypeFor(date: Date, tz: string, weekendDays: string[]): DayType {
  const weekday = formatter("en-US", tz, { weekday: "short" }).format(date).toLowerCase().slice(0, 3);
  return weekendDays.includes(weekday) ? "weekend" : "weekday";
}

export function computePrayerMinutes(meta: ScheduleMeta, date: Date) {
  if (meta.lat == null || meta.lon == null) throw new Error("set your location in Settings");
  const method = METHODS[meta.method.toLowerCase()];
  if (!method) throw new Error(`unknown prayer method '${meta.method}'`);
  const params = method();
  params.madhab = meta.madhab.toLowerCase() === "hanafi" ? Madhab.Hanafi : Madhab.Shafi;

  const [y, m, d] = ymdInTz(date, meta.tz);
  // adhan reads the calendar date from local getters, so build the date at local noon.
  const times = new PrayerTimes(new Coordinates(meta.lat as number, meta.lon as number), new Date(y, m - 1, d, 12), params);
  const at = (t: Date) => minutesInTz(t, meta.tz);
  return {
    sunrise: at(times.sunrise),
    prayers: {
      fajr: at(times.fajr), dhuhr: at(times.dhuhr), asr: at(times.asr),
      maghrib: at(times.maghrib), isha: at(times.isha),
    } as Record<Prayer, number>,
  };
}

export function resolveTime(value: string, anchors: Record<string, number>): number {
  const match = TIME_RE.exec(value);
  if (!match) throw new Error(`invalid time '${value}'`);
  if (match[1] !== undefined) return Number(match[1]) * 60 + Number(match[2]);
  const offset = match[4] ? Number(match[5]) * (match[4] === "-" ? -1 : 1) : 0;
  return anchors[match[3]] + offset;
}

/** Overlap check on the circular 24h timeline. */
export function findOverlaps(blocks: ResolvedBlock[]): string[] {
  const warnings: string[] = [];
  for (let i = 0; i < blocks.length; i++) {
    for (let j = i + 1; j < blocks.length; j++) {
      const a = blocks[i];
      const b = blocks[j];
      const overlaps = [-1440, 0, 1440].some(
        (shift) => a.startMin < b.endMin + shift && b.startMin + shift < a.endMin,
      );
      if (overlaps) warnings.push(`${a.block} overlaps ${b.block}`);
    }
  }
  return warnings;
}

/** `known` is the set of block keys the user has; empty means "do not check". */
export function resolveDay(schedule: VaultScheduleData, date: Date, known: ReadonlySet<string>): ResolvedDay {
  const { meta } = schedule;
  const dayType = dayTypeFor(date, meta.tz, meta.weekend_days ?? ["fri", "sat"]);
  const rows = schedule.days[dayType]?.length ? schedule.days[dayType] : schedule.days.weekday ?? [];
  const { prayers, sunrise } = computePrayerMinutes(meta, date);
  const anchors = { ...prayers, sunrise };

  const warnings: string[] = [];
  const blocks: ResolvedBlock[] = [];
  for (const row of rows) {
    try {
      const startMin = resolveTime(row.start, anchors);
      let endMin = resolveTime(row.end, anchors);
      if (endMin <= startMin) endMin += 1440; // crosses midnight
      if (known.size > 0 && !known.has(row.block)) throw new Error(`unknown block '${row.block}'`);
      blocks.push({ block: row.block, startMin, endMin, what: row.what, stream: row.stream ?? null });
    } catch (err) {
      warnings.push(`${row.block}: ${(err as Error).message}`);
    }
  }
  warnings.push(...findOverlaps(blocks));
  return { dayType, prayers, sunrise, blocks, warnings };
}

export function formatMinutes(min: number): string {
  const m = ((Math.round(min) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

export function nowMinutes(now: Date, tz: string): number {
  return minutesInTz(now, tz);
}

/** Approximate longitude matching `tz`'s UTC offset so sample prayer times sit at natural local hours in any timezone. */
function approxLonForTz(tz: string, date: Date): number {
  try {
    const parts = formatter("en-US", tz, { timeZoneName: "shortOffset" }).formatToParts(date);
    const label = parts.find((p) => p.type === "timeZoneName")?.value ?? "GMT";
    const match = /GMT([+-])(\d{1,2})(?::(\d{2}))?/.exec(label);
    if (!match) return 0;
    const sign = match[1] === "-" ? -1 : 1;
    const hours = Number(match[2]) + Number(match[3] ?? 0) / 60;
    return Math.max(-180, Math.min(180, sign * hours * 15));
  } catch {
    return 0;
  }
}

/**
 * Static sample 24-hour rhythm for signed-out visitors on `/` (when `/vault/schedule` returns 401).
 * Uses `lat: 25` + timezone-matched longitude so Fajr/Sunrise/Dhuhr/Asr/Maghrib/Isha never overlap fixed blocks in any season or zone.
 */
export function buildPublicPreviewSchedule(tz: string, date: Date = new Date()): VaultScheduleData {
  return {
    meta: {
      city: null,
      lat: 25,
      lon: approxLonForTz(tz, date),
      tz,
      method: "mwl",
      madhab: "shafi",
      weekend_days: ["sat", "sun"],
      week_start: 0,
    },
    days: {
      weekday: [
        { block: "Soul", start: "fajr", end: "sunrise", what: "Fajr, Quran & quiet reflection" },
        { block: "Focus", start: "08:30", end: "12:00", what: "Deep work & core priorities" },
        { block: "Build", start: "13:30", end: "16:45", what: "Projects, reviews & collaboration" },
        { block: "Family", start: "maghrib", end: "isha+30", what: "Evening wind-down & family time" },
        { block: "Sleep", start: "23:00", end: "fajr-15", what: "Rest & recovery" },
      ],
      weekend: [
        { block: "Soul", start: "fajr", end: "sunrise+15", what: "Fajr & unhurried morning" },
        { block: "Family", start: "10:00", end: "13:00", what: "Family, errands & community" },
        { block: "Rest", start: "14:00", end: "16:30", what: "Reading, walks & recharge" },
        { block: "Sleep", start: "23:00", end: "fajr-15", what: "Rest & recovery" },
      ],
    },
    errors: [],
  };
}

/** The stream that owns the schedule's slot on `date`: the first row of that day's schedule that names one. */
export function slotOwnerFor(schedule: VaultScheduleData, date: Date): string | null {
  const type = dayTypeFor(date, schedule.meta.tz, schedule.meta.weekend_days ?? ["fri", "sat"]);
  const rows = schedule.days[type]?.length ? schedule.days[type] : schedule.days.weekday ?? [];
  return rows.find((r) => r.stream)?.stream ?? null;
}
