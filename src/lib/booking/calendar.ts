import { DateTime } from "luxon";
import { computeSlots, type Exception, type Rule } from "./slots";
import { validateWindow } from "./grid";
import type { Booking } from "@/lib/types";

export interface DaySummary {
  date: string; // yyyy-MM-dd in the site timezone
  windows: { start_time: string; end_time: string }[];
  bookings: Booking[];
  freeStarts: string[]; // UTC ISO start times patients can actually book
  isPast: boolean;
}

/**
 * Builds one summary per calendar date. Exceptions for a date replace the
 * weekly rule; multiple exception rows mean multiple windows. Legacy
 * off-grid windows are skipped so old data renders as closed, never crashes.
 */
export function buildDaySummaries(args: {
  month: string; // yyyy-MM
  tz: string;
  rules: Rule[];
  exceptions: Exception[];
  bookings: Booking[];
  now: DateTime;
  serviceMinutes: number;
  bufferMinutes: number;
  minNoticeHours: number;
  maxAdvanceDays: number;
}): DaySummary[] {
  const { month, tz, rules, exceptions, bookings, now, serviceMinutes, bufferMinutes, minNoticeHours, maxAdvanceDays } = args;
  const first = DateTime.fromISO(`${month}-01`, { zone: tz }).startOf("day");
  if (!first.isValid) return [];
  const last = first.endOf("month").startOf("day");
  const todayKey = now.setZone(tz).toFormat("yyyy-MM-dd");
  const live = bookings.filter((b) => ["pending_payment", "awaiting_verification", "confirmed"].includes(b.status));

  const out: DaySummary[] = [];
  for (let day = first; day <= last; day = day.plus({ days: 1 })) {
    const key = day.toFormat("yyyy-MM-dd");
    const ex = exceptions.filter((e) => e.on_date === key);
    const raw: { start_time: string; end_time: string }[] =
      ex.length > 0
        ? ex.some((e) => e.is_closed)
          ? []
          : ex.map((e) => ({ start_time: e.start_time!.slice(0, 5), end_time: e.end_time!.slice(0, 5) }))
        : rules.filter((r) => r.weekday === day.weekday).map((r) => ({ start_time: r.start_time.slice(0, 5), end_time: r.end_time.slice(0, 5) }));
    const windows = raw.filter((w) => validateWindow(w.start_time, w.end_time) === null);

    const dayStart = day.startOf("day");
    const dayEnd = day.endOf("day");
    const dayBookings = live
      .filter((b) => {
        const s = DateTime.fromISO(b.start_at).setZone(tz);
        return s >= dayStart && s <= dayEnd;
      })
      .sort((a, b) => a.start_at.localeCompare(b.start_at));

    const busy = dayBookings.map((b) => ({ start_at: b.start_at, end_at: b.end_at }));
    const slots = windows.length
      ? (computeSlots({
          tz,
          rules: windows.map((w) => ({ weekday: day.weekday, start_time: w.start_time, end_time: w.end_time })),
          exceptions: [],
          busy,
          now,
          durationMinutes: serviceMinutes,
          intervalMinutes: 15,
          bufferMinutes,
          minNoticeHours,
          maxAdvanceDays,
          from: key,
          to: key,
        })[key] ?? [])
      : [];

    out.push({ date: key, windows, bookings: dayBookings, freeStarts: slots, isPast: key < todayKey });
  }
  return out;
}

export type TodayState = "booked" | "open" | "unscheduled";

/** Classifies today's summary for the home card. */
export function todayStatus(day: DaySummary | undefined): { state: TodayState; bookings: Booking[] } {
  if (!day || day.windows.length === 0) return { state: "unscheduled", bookings: [] };
  if (day.bookings.length > 0) return { state: "booked", bookings: day.bookings };
  return { state: "open", bookings: [] };
}
