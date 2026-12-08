import { z } from "zod";

const DAY_MS = 86_400_000;

/** The REST calendar's longest range; the MCP tools cap at the same span. */
export const MAX_CALENDAR_RANGE_DAYS = 366;

/**
 * One calendar bound: an ISO date (`YYYY-MM-DD`) or a full ISO datetime with
 * an offset. Shared by `calendar_list` and `post_schedule`, so both accept the
 * same shapes.
 */
export const calendarTimeInput = z.union([z.iso.date(), z.iso.datetime({ offset: true })]);

/** The UTC instant a bound starts at: midnight for a date-only value. */
export function calendarStart(value: string): string {
  return value.length === 10 ? `${value}T00:00:00.000Z` : new Date(value).toISOString();
}

/** The UTC instant a bound ends at: the last millisecond for a date-only value. */
export function calendarEnd(value: string): string {
  return value.length === 10 ? `${value}T23:59:59.999Z` : new Date(value).toISOString();
}

/** Whole days between two resolved instants; negative when `to` is earlier. */
export function calendarRangeDays(from: string, to: string): number {
  return Math.floor((Date.parse(to) - Date.parse(from)) / DAY_MS);
}
