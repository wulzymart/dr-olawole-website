/**
 * Pure helpers for `ScheduleBlockEditor` (week/month schedule-block editing).
 *
 * No React, no server actions; calendar math via Luxon in UTC. Dates are
 * canonical `yyyy-MM-dd`; times are `HH:mm` on the quarter-hour grid
 * (validated server-side; here we only normalize shape).
 */
import { DateTime } from "luxon";

import type { BlockScope } from "@/lib/booking/schedule-blocks";
import type { ScheduleWindow } from "@/lib/booking/slots";

export type { BlockScope };

/** Per-day editor status. `unset` = no explicit entry; the day falls through. */
export type DayStatus = "unset" | "closed" | "open";

/** Editable state for one calendar date. */
export interface ScheduleDayState {
  /** yyyy-MM-dd */
  on_date: string;
  status: DayStatus;
  /** Wall-clock periods; only meaningful when `status === "open"`. */
  windows: ScheduleWindow[];
  /** Admin-only note; never shown to patients. */
  note?: string | null;
}

/** What "apply same hours to all days" copies onto every day. */
export type DayTemplate = Pick<ScheduleDayState, "status" | "windows"> & { note?: string | null };

/** One `days[]` entry accepted by `saveScheduleBlock`. */
export interface ScheduleDayPayload {
  on_date: string;
  is_closed: boolean;
  windows: ScheduleWindow[];
  /** Admin-only; never shown to patients. */
  note?: string | null;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Parses a canonical yyyy-MM-dd calendar date (UTC); null when invalid. */
function parseDate(value: string): DateTime | null {
  if (!DATE_RE.test(value)) return null;
  const dt = DateTime.fromISO(value, { zone: "utc" });
  if (!dt.isValid) return null;
  if (dt.toISODate() !== value) return null; // rejects e.g. 2026-02-30 rolling over
  return dt;
}

/** Trim a wall-clock time to `HH:mm`. */
function hm(t: string): string {
  return t.trim().slice(0, 5);
}

/**
 * The seven calendar dates (yyyy-MM-dd, Monday first) of the ISO week
 * containing `start`. Any date inside the week snaps back to its Monday.
 * Returns [] for invalid input.
 */
export function weekRange(start: string): string[] {
  const dt = parseDate(start);
  if (!dt) return [];
  const monday = dt.startOf("week"); // Luxon weeks start Monday (ISO 8601).
  const out: string[] = [];
  for (let i = 0; i < 7; i++) out.push(monday.plus({ days: i }).toISODate()!);
  return out;
}

/**
 * Every calendar date (yyyy-MM-dd) in `month`. `month` may be `yyyy-MM`
 * (a `<input type="month">` value) or any `yyyy-MM-dd` inside the month.
 * Returns [] for invalid input.
 */
export function monthRange(month: string): string[] {
  const raw = month.trim();
  const normalized = /^\d{4}-\d{2}$/.test(raw) ? `${raw}-01` : raw;
  const dt = parseDate(normalized);
  if (!dt) return [];
  const first = dt.startOf("month");
  const count = first.daysInMonth ?? 0;
  const out: string[] = [];
  for (let i = 0; i < count; i++) out.push(first.plus({ days: i }).toISODate()!);
  return out;
}

/**
 * Optional "apply same hours to all days": returns a new list with every day
 * set to `template.status` + `template.windows` (deep-copied per day).
 * `on_date` order is preserved; per-day `note` is kept unless `template.note`
 * is explicitly provided; inputs are not mutated.
 */
export function applyToAll(days: ScheduleDayState[], template: DayTemplate): ScheduleDayState[] {
  return days.map((d) => ({
    on_date: d.on_date,
    status: template.status,
    windows: template.status === "open" ? template.windows.map((w) => ({ start_time: hm(w.start_time), end_time: hm(w.end_time) })) : [],
    note: template.note !== undefined ? template.note : d.note ?? null,
  }));
}

/**
 * Builds the `days[]` payload for `saveScheduleBlock`.
 *
 * - `unset` days are omitted (fall through to lower-precedence layers).
 * - `closed` days emit `{ is_closed: true, windows: [] }`.
 * - `open` days emit sorted, complete `HH:mm` windows; incomplete periods are
 *   dropped and a day left with no usable window is omitted.
 * - `note` (admin-only, never patient-facing) passes through, `null` when unset.
 */
export function toDaysPayload(days: ScheduleDayState[]): ScheduleDayPayload[] {
  const out: ScheduleDayPayload[] = [];
  for (const d of days) {
    if (d.status === "unset") continue;
    const note = d.note ? d.note : null;
    if (d.status === "closed") {
      out.push({ on_date: d.on_date, is_closed: true, windows: [], note });
      continue;
    }
    const windows = d.windows
      .map((w) => ({ start_time: hm(w.start_time), end_time: hm(w.end_time) }))
      .filter((w) => HHMM_RE.test(w.start_time) && HHMM_RE.test(w.end_time))
      .sort((a, b) => a.start_time.localeCompare(b.start_time) || a.end_time.localeCompare(b.end_time));
    if (windows.length === 0) continue;
    out.push({ on_date: d.on_date, is_closed: false, windows, note });
  }
  return out;
}
