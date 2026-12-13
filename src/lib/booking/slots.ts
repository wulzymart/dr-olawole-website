import { DateTime, Interval } from "luxon";

export interface Rule {
  weekday: number; // ISO 1 = Monday ... 7 = Sunday
  start_time: string; // "HH:mm" or "HH:mm:ss", wall clock in the site time zone
  end_time: string;
}
export interface Exception {
  on_date: string; // yyyy-MM-dd
  is_closed: boolean;
  start_time: string | null;
  end_time: string | null;
}
export interface Busy {
  start_at: string;
  end_at: string;
}
export interface ScheduleWindow {
  start_time: string;
  end_time: string;
}
export interface BlockDay {
  on_date: string; // yyyy-MM-dd
  is_closed: boolean;
  windows: ScheduleWindow[];
}
export interface ScheduleBlock {
  id: string;
  scope: "week" | "month";
  start_date: string; // yyyy-MM-dd inclusive, site-local
  end_date: string; // yyyy-MM-dd inclusive, site-local
  label: string | null;
  created_at: string; // ISO; tiebreak
  days: BlockDay[]; // only explicitly-set days
}
export type DaySource = "day" | "week" | "month" | "weekly" | "none";
export interface ResolvedDay {
  windows: ScheduleWindow[];
  source: DaySource;
}
export interface SlotInput {
  tz: string;
  rules: Rule[];
  exceptions: Exception[];
  /** Optional week/month schedule blocks layered above the recurring weekly rules. */
  blocks?: ScheduleBlock[];
  busy: Busy[];
  now: DateTime;
  durationMinutes: number;
  bufferMinutes: number;
  minNoticeHours: number;
  maxAdvanceDays: number;
  /** yyyy-MM-dd, inclusive, interpreted in the site time zone */
  from: string;
  to: string;
}

function at(day: DateTime, hhmm: string) {
  const [h, m] = hhmm.split(":").map(Number);
  return day.set({ hour: h, minute: m, second: 0, millisecond: 0 });
}

function timeMinutes(t: string): number {
  const [h, m] = t.split(":").map(Number);
  return h * 60 + m;
}

function compareWindows(a: ScheduleWindow, b: ScheduleWindow): number {
  const byStart = timeMinutes(a.start_time) - timeMinutes(b.start_time);
  if (byStart !== 0) return byStart;
  const byEnd = timeMinutes(a.end_time) - timeMinutes(b.end_time);
  if (byEnd !== 0) return byEnd;
  if (a.start_time !== b.start_time) return a.start_time < b.start_time ? -1 : 1;
  if (a.end_time !== b.end_time) return a.end_time < b.end_time ? -1 : 1;
  return 0;
}

/** Merge windows into one list; sorted by start then end; identical duplicates removed. */
function sortedUniqueWindows(windows: ScheduleWindow[]): ScheduleWindow[] {
  const seen = new Set<string>();
  const out: ScheduleWindow[] = [];
  for (const w of [...windows].sort(compareWindows)) {
    const key = `${w.start_time}\u0000${w.end_time}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ start_time: w.start_time, end_time: w.end_time });
  }
  return out;
}

function spanDays(block: ScheduleBlock): number {
  return DateTime.fromISO(block.end_date, { zone: "utc" })
    .startOf("day")
    .diff(DateTime.fromISO(block.start_date, { zone: "utc" }).startOf("day"), "days").days;
}

/** Most recently created first; invalid timestamps sort last. */
function compareCreatedDesc(a: string, b: string): number {
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  const aBad = Number.isNaN(ta);
  const bBad = Number.isNaN(tb);
  if (aBad && bBad) return 0;
  if (aBad) return 1;
  if (bBad) return -1;
  if (ta === tb) return 0;
  return ta < tb ? 1 : -1;
}

/** Deterministic same-scope tiebreak: narrower range -> most recently created -> higher id. */
function blockTiebreakCmp(a: ScheduleBlock, b: ScheduleBlock): number {
  const span = spanDays(a) - spanDays(b);
  if (span !== 0) return span;
  const created = compareCreatedDesc(a.created_at, b.created_at);
  if (created !== 0) return created;
  if (a.id !== b.id) return a.id < b.id ? 1 : -1;
  return 0;
}

/** First scope with an entry for `date` wins within `scope`; a covering block with no entry does not shadow. */
function resolveScope(scope: "week" | "month", blocks: ScheduleBlock[], date: string): ResolvedDay | null {
  const withEntry: { block: ScheduleBlock; day: BlockDay }[] = [];
  for (const block of blocks) {
    if (block.scope !== scope) continue;
    if (!(block.start_date <= date && date <= block.end_date)) continue;
    const day = block.days.find((d) => d.on_date === date);
    if (day) withEntry.push({ block, day });
  }
  if (withEntry.length === 0) return null;
  withEntry.sort((a, b) => blockTiebreakCmp(a.block, b.block));
  const { day } = withEntry[0];
  if (day.is_closed) return { windows: [], source: scope };
  return { windows: sortedUniqueWindows(day.windows), source: scope };
}

/**
 * Resolve the working windows for one site-local calendar date.
 *
 * Precedence: day-specific `exceptions` > week-long block > month-long block >
 * recurring weekly `rules`. First scope WITH an entry for `date` wins; a
 * covering week/month block with no explicit `BlockDay` row for `date` falls
 * through (does not shadow lower layers); explicit `is_closed` closes the day;
 * `windows.length === 0` means closed. Same-scope overlap tiebreak: narrower
 * range -> most recently created -> higher id. `blocks` optional, default [].
 */
export function resolveDayWindows(
  date: string,
  layers: { rules: Rule[]; exceptions: Exception[]; blocks?: ScheduleBlock[] },
  weekday?: number, // ISO 1..7; derived from `date` when omitted
): ResolvedDay {
  const { rules, exceptions } = layers;
  const blocks = layers.blocks ?? [];

  // 1. Day-specific exceptions for `date`.
  const dayExceptions = exceptions.filter((e) => e.on_date === date);
  if (dayExceptions.length > 0) {
    if (dayExceptions.some((e) => e.is_closed)) return { windows: [], source: "day" };
    return {
      windows: sortedUniqueWindows(dayExceptions.map((e) => ({ start_time: e.start_time!, end_time: e.end_time! }))),
      source: "day",
    };
  }

  // 2. Week-long blocks covering `date`.
  const week = resolveScope("week", blocks, date);
  if (week) return week;

  // 3. Month-long blocks covering `date`.
  const month = resolveScope("month", blocks, date);
  if (month) return month;

  // 4. Recurring weekly rules for `weekday`.
  const isoWeekday = weekday ?? DateTime.fromISO(date, { zone: "utc" }).startOf("day").weekday;
  const weekly = rules.filter((r) => r.weekday === isoWeekday);
  if (weekly.length > 0) {
    return {
      windows: sortedUniqueWindows(weekly.map((r) => ({ start_time: r.start_time, end_time: r.end_time }))),
      source: "weekly",
    };
  }

  // 5. Closed.
  return { windows: [], source: "none" };
}

/**
 * The working windows for one day: an exception for that date replaces the
 * weekly rule (a closed exception means no windows). Shared by slot
 * computation and the "open now" check so both agree on what is open.
 */
export function windowsForDay(day: DateTime, rules: Rule[], exceptions: Exception[]) {
  const key = day.toFormat("yyyy-MM-dd");
  const exception = exceptions.filter((e) => e.on_date === key);
  if (exception.length > 0) {
    return exception.some((e) => e.is_closed)
      ? []
      : exception.map((e) => ({ start: e.start_time!, end: e.end_time! }));
  }
  return rules.filter((r) => r.weekday === day.weekday).map((r) => ({ start: r.start_time, end: r.end_time }));
}

/**
 * Returns available start times (UTC ISO strings) grouped by site-local date.
 * Working windows come from weekly rules, replaced by an exception for that
 * date when one exists. A start is offered only when the whole consultation
 * plus the buffer on both sides is clear of other bookings.
 */
export function computeSlots(input: SlotInput): Record<string, string[]> {
  // Start times always step every 15 minutes (see grid.ts).
  const { tz, rules, exceptions, busy, now, durationMinutes, bufferMinutes } = input;
  const blocks = input.blocks ?? [];
  const earliest = now.plus({ hours: input.minNoticeHours });
  const latest = now.setZone(tz).plus({ days: input.maxAdvanceDays }).endOf("day");

  const busyIntervals = busy.map((b) =>
    Interval.fromDateTimes(
      DateTime.fromISO(b.start_at).minus({ minutes: bufferMinutes }),
      DateTime.fromISO(b.end_at).plus({ minutes: bufferMinutes }),
    ),
  );

  const out: Record<string, string[]> = {};
  let day = DateTime.fromISO(input.from, { zone: tz }).startOf("day");
  const last = DateTime.fromISO(input.to, { zone: tz }).startOf("day");

  while (day <= last) {
    const key = day.toFormat("yyyy-MM-dd");
    const windows = resolveDayWindows(key, { rules, exceptions, blocks }).windows.map((w) => ({
      start: w.start_time,
      end: w.end_time,
    }));

    const starts: string[] = [];
    for (const w of windows) {
      const winStart = at(day, w.start);
      const winEnd = at(day, w.end);
      for (
        let s = winStart;
        s.plus({ minutes: durationMinutes }) <= winEnd;
        s = s.plus({ minutes: 15 })
      ) {
        if (s < earliest || s > latest) continue;
        const slot = Interval.fromDateTimes(s, s.plus({ minutes: durationMinutes }));
        if (busyIntervals.some((b) => b.overlaps(slot))) continue;
        starts.push(s.toUTC().toISO()!);
      }
    }
    if (starts.length) out[key] = Array.from(new Set(starts)).sort();
    day = day.plus({ days: 1 });
  }
  return out;
}
