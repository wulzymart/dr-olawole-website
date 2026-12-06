import { DateTime } from "luxon";
import { and, gte, inArray, lte } from "drizzle-orm";

import type { getDb } from "@/lib/db";
import { scheduleBlockDays, scheduleBlocks, scheduleBlockWindows } from "@/lib/db/schema";

import { validateWindows } from "./grid";
import type { BlockDay, ScheduleBlock, ScheduleWindow } from "./slots";

/** Maximum number of open windows on a single day inside a schedule block. */
export const MAX_WINDOWS_PER_DAY = 8;

export type BlockScope = "week" | "month";

export interface BlockDayInput {
  on_date: string; // yyyy-MM-dd
  is_closed: boolean;
  windows: ScheduleWindow[];
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Parses a canonical yyyy-MM-dd calendar date; null when invalid. */
function parseDate(value: string): DateTime | null {
  if (!DATE_RE.test(value)) return null;
  const dt = DateTime.fromISO(value, { zone: "utc" });
  if (!dt.isValid) return null;
  if (dt.toISODate() !== value) return null; // rejects e.g. 2026-02-30 rolling over
  return dt;
}

/**
 * Validates a schedule-block date range. Returns an error message, or null.
 *
 * `end_date >= start_date`. week scope: `end == start + 6` and `start` is a
 * Monday (ISO weekday 1). month scope: `start` is the 1st and `end` is the
 * last day of that month. Calendar math via Luxon; yyyy-MM-dd string compare
 * is safe for the inclusive ordering checks.
 */
export function validateBlockRange(scope: BlockScope, start_date: string, end_date: string): string | null {
  const start = parseDate(start_date);
  if (!start) return "Start date must be a valid date like 2026-12-07.";
  const end = parseDate(end_date);
  if (!end) return "End date must be a valid date like 2026-12-13.";
  if (end_date < start_date) return "End date must be on or after start date.";

  if (scope === "week") {
    if (start.weekday !== 1) return "Week blocks must start on a Monday.";
    if (end_date !== start.plus({ days: 6 }).toISODate()) return "Week blocks must end exactly 6 days after starting (Monday to Sunday).";
  } else if (scope === "month") {
    if (start.day !== 1) return "Month blocks must start on the 1st.";
    if (end_date !== start.endOf("month").toISODate()) return "Month blocks must end on the last day of the month.";
  } else {
    return "Scope must be 'week' or 'month'.";
  }
  return null;
}

/**
 * Validates the explicit per-day entries of a schedule block. Returns an error
 * message, or null.
 *
 * Each `on_date` is a valid yyyy-MM-dd inside `[start_date, end_date]`
 * inclusive; no duplicate dates; windows are on the quarter-hour grid
 * (`isGridHHMM` via `validateWindows`), end after start, non-overlapping
 * within the day (touching boundaries allowed), at most {@link MAX_WINDOWS_PER_DAY}
 * per day; `is_closed` requires no windows.
 */
export function validateBlockDays(days: BlockDayInput[], start_date: string, end_date: string): string | null {
  const seen = new Set<string>();
  for (const d of days) {
    if (!parseDate(d.on_date)) return "Day date must be a valid date like 2026-12-07.";
    if (d.on_date < start_date || d.on_date > end_date) return `Day ${d.on_date} is outside the block range.`;
    if (seen.has(d.on_date)) return `Day ${d.on_date} is listed more than once.`;
    seen.add(d.on_date);

    if (d.is_closed && d.windows.length > 0) return "A closed day cannot have open windows.";
    if (d.windows.length > MAX_WINDOWS_PER_DAY) return `A day can have at most ${MAX_WINDOWS_PER_DAY} windows.`;
    const err = validateWindows(d.windows);
    if (err) return err;
  }
  return null;
}

/**
 * True when `[start, end]` (inclusive yyyy-MM-dd) collides with any existing
 * block of the same `scope`. `excludeId` skips the block being edited.
 */
export function blocksOverlap(
  scope: BlockScope,
  start: string,
  end: string,
  existing: { scope: string; start_date: string; end_date: string; id: string }[],
  excludeId?: string,
): boolean {
  return existing.some((e) =>
    e.scope === scope &&
    e.id !== excludeId &&
    e.start_date <= end &&
    e.end_date >= start,
  );
}

/* ------------------------------------------------------------------ */
/* Tiebreak                                                            */
/* ------------------------------------------------------------------ */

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

/**
 * Deterministic same-scope tiebreak ordering: narrower range -> most recently
 * created -> higher id.
 */
export function blockTiebreakCmp(a: ScheduleBlock, b: ScheduleBlock): number {
  const span = spanDays(a) - spanDays(b);
  if (span !== 0) return span;
  const created = compareCreatedDesc(a.created_at, b.created_at);
  if (created !== 0) return created;
  if (a.id !== b.id) return a.id < b.id ? 1 : -1;
  return 0;
}

/* ------------------------------------------------------------------ */
/* DB loader                                                           */
/* ------------------------------------------------------------------ */

function normalizeTime(t: string): string {
  return t.slice(0, 5); // Postgres `time` -> "HH:mm:ss"; keep "HH:mm"
}

/**
 * Loads schedule blocks overlapping `[from, to]` (inclusive yyyy-MM-dd
 * site-local): `start_date <= to && end_date >= from`, with explicit days and
 * windows joined. Sorted by {@link blockTiebreakCmp}; days by `on_date`;
 * windows by start then end. Window times normalized to "HH:mm".
 */
export async function loadScheduleBlocks(
  db: ReturnType<typeof getDb>,
  from: string, // yyyy-MM-dd inclusive site-local
  to: string, // yyyy-MM-dd inclusive site-local
): Promise<ScheduleBlock[]> {
  const blockRows = await db.select().from(scheduleBlocks)
    .where(and(lte(scheduleBlocks.start_date, to), gte(scheduleBlocks.end_date, from)));

  const overlapping = blockRows.filter((b) => b.start_date <= to && b.end_date >= from);
  if (overlapping.length === 0) return [];

  const blockIds = overlapping.map((b) => b.id);
  const knownBlocks = new Set(blockIds);
  const dayRows = (await db.select().from(scheduleBlockDays)
    .where(inArray(scheduleBlockDays.block_id, blockIds)))
    .filter((d) => knownBlocks.has(d.block_id));

  const dayIds = dayRows.map((d) => d.id);
  const windowRows = dayIds.length
    ? await db.select().from(scheduleBlockWindows)
      .where(inArray(scheduleBlockWindows.block_day_id, dayIds))
    : [];

  const windowsByDay = new Map<string, ScheduleWindow[]>();
  for (const w of windowRows) {
    const list = windowsByDay.get(w.block_day_id) ?? [];
    list.push({ start_time: normalizeTime(w.start_time), end_time: normalizeTime(w.end_time) });
    windowsByDay.set(w.block_day_id, list);
  }
  for (const list of windowsByDay.values()) {
    list.sort((a, b) => a.start_time.localeCompare(b.start_time) || a.end_time.localeCompare(b.end_time));
  }

  const daysByBlock = new Map<string, BlockDay[]>();
  for (const d of dayRows) {
    const list = daysByBlock.get(d.block_id) ?? [];
    list.push({
      on_date: d.on_date,
      is_closed: d.is_closed,
      windows: d.is_closed ? [] : (windowsByDay.get(d.id) ?? []),
    });
    daysByBlock.set(d.block_id, list);
  }
  for (const list of daysByBlock.values()) {
    list.sort((a, b) => a.on_date.localeCompare(b.on_date));
  }

  const out: ScheduleBlock[] = overlapping.map((b) => ({
    id: b.id,
    scope: b.scope as ScheduleBlock["scope"],
    start_date: b.start_date,
    end_date: b.end_date,
    label: b.label,
    created_at: b.created_at,
    days: daysByBlock.get(b.id) ?? [],
  }));
  out.sort(blockTiebreakCmp);
  return out;
}
