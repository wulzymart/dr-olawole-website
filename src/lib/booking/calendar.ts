import { DateTime } from "luxon";
import {
  computeSlots,
  resolveDayWindows,
  type DaySource,
  type Exception,
  type Rule,
  type ScheduleBlock,
} from "./slots";
import { validateWindow } from "./grid";
import { MODE_LABEL, type Booking, type SiteSettings } from "@/lib/types";

export interface DaySummary {
  date: string; // yyyy-MM-dd in the site timezone
  windows: { start_time: string; end_time: string }[];
  bookings: Booking[];
  freeStarts: string[]; // UTC ISO start times patients can actually book
  isPast: boolean;
  /** Which schedule layer currently applies for this date. */
  source: DaySource;
}

/**
 * Builds one summary per calendar date. Precedence per date comes from the
 * shared `resolveDayWindows` resolver: day-specific > week-long block >
 * month-long block > recurring weekly template; a covering block with no
 * explicit entry for a date falls through. Multiple windows mean multiple
 * open periods. Legacy off-grid windows are skipped so old data renders as
 * closed, never crashes.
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
  /** Optional week/month schedule blocks layered above the recurring weekly rules. */
  blocks?: ScheduleBlock[];
}): DaySummary[] {
  const { month, tz, rules, exceptions, bookings, now, serviceMinutes, bufferMinutes, minNoticeHours, maxAdvanceDays } = args;
  const blocks = args.blocks ?? [];
  const first = DateTime.fromISO(`${month}-01`, { zone: tz }).startOf("day");
  if (!first.isValid) return [];
  const last = first.endOf("month").startOf("day");
  const todayKey = now.setZone(tz).toFormat("yyyy-MM-dd");
  const live = bookings.filter((b) => ["pending_payment", "awaiting_verification", "confirmed"].includes(b.status));

  const out: DaySummary[] = [];
  for (let day = first; day <= last; day = day.plus({ days: 1 })) {
    const key = day.toFormat("yyyy-MM-dd");
    // Shared resolver applies day > week > month > weekly + `blocks`; restated below, never re-applied.
    const { windows: resolved, source } = resolveDayWindows(key, { rules, exceptions, blocks }, day.weekday);
    const windows = resolved
      .map((w) => ({ start_time: w.start_time.slice(0, 5), end_time: w.end_time.slice(0, 5) }))
      .filter((w) => validateWindow(w.start_time, w.end_time) === null);

    const dayStart = day.startOf("day");
    const dayEnd = day.endOf("day");
    const dayBookings = live
      .filter((b) => {
        const s = DateTime.fromISO(b.start_at).setZone(tz);
        return s >= dayStart && s <= dayEnd;
      })
      .sort((a, b) => a.start_at.localeCompare(b.start_at));

    const busy = dayBookings.map((b) => ({ start_at: b.start_at, end_at: b.end_at }));
    // Slot math unchanged. The day is already resolved above; feed `computeSlots`
    // exactly this day's filtered windows as synthetic rules with no exceptions
    // and no blocks, so nothing is applied twice. `blocks` flows in only through
    // `resolveDayWindows`, not re-passed to `computeSlots`, to avoid double-counting.
    const slots = windows.length
      ? (computeSlots({
          tz,
          rules: windows.map((w) => ({ weekday: day.weekday, start_time: w.start_time, end_time: w.end_time })),
          exceptions: [],
          busy,
          now,
          durationMinutes: serviceMinutes,
          bufferMinutes,
          minNoticeHours,
          maxAdvanceDays,
          from: key,
          to: key,
        })[key] ?? [])
      : [];

    out.push({ date: key, windows, bookings: dayBookings, freeStarts: slots, isPast: key < todayKey, source });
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

/**
 * Parses the schedule page's ?m=yyyy-MM parameter, falling back to the
 * current month for missing or invalid input (for example ?m=2026-13).
 */
export function parseMonthParam(m: string | undefined, tz: string, now: DateTime): string {
  if (m && /^\d{4}-\d{2}$/.test(m)) {
    const dt = DateTime.fromISO(`${m}-01`, { zone: tz });
    if (dt.isValid) return m;
  }
  return now.setZone(tz).toFormat("yyyy-MM");
}

export interface TimelineRow {
  /** Grid time "HH:mm", or "" for a break separator between windows. */
  time: string;
  booking?: Booking;
}

/**
 * Builds the rows for an expanded day: one per 15-minute tick inside each
 * open window, with bookings placed over the ticks they occupy. A booking
 * renders once, at the first tick inside its span, so legacy off-grid
 * bookings still show and their span is never marked free. Bookings that
 * fall outside every window (for example on a date closed after booking)
 * are appended at the end so they are never hidden.
 */
export function buildTimelineRows(day: DaySummary, tz: string): TimelineRow[] {
  const rows: TimelineRow[] = [];
  const rendered = new Set<string>();
  const at = (iso: string) => DateTime.fromISO(iso).setZone(tz);
  // A tick is blocked when a 15-minute slot starting there would overlap a booking.
  const blocking = (t: DateTime) => day.bookings.filter((b) => at(b.start_at) < t.plus({ minutes: 15 }) && t < at(b.end_at));
  const ceilGrid = (t: DateTime) => t.set({ second: 0, millisecond: 0 }).plus({ minutes: (15 - (t.minute % 15)) % 15 });

  day.windows.forEach((w, wi) => {
    let t: DateTime = DateTime.fromISO(`${day.date}T${w.start_time}`, { zone: tz });
    const end = DateTime.fromISO(`${day.date}T${w.end_time}`, { zone: tz });
    let guard = 0;
    while (t < end && guard++ < 96) {
      const key = t.toFormat("HH:mm");
      const fresh = blocking(t).filter((b) => !rendered.has(b.id)).sort((a, b) => a.start_at.localeCompare(b.start_at))[0];
      if (fresh) {
        rendered.add(fresh.id);
        rows.push({ time: key, booking: fresh });
        t = ceilGrid(at(fresh.end_at));
      } else if (blocking(t).length > 0) {
        t = t.plus({ minutes: 15 });
      } else {
        rows.push({ time: key });
        t = t.plus({ minutes: 15 });
      }
    }
    if (wi < day.windows.length - 1) rows.push({ time: "" });
  });

  for (const b of day.bookings) {
    if (!rendered.has(b.id)) rows.push({ time: at(b.start_at).toFormat("HH:mm"), booking: b });
  }
  return rows;
}

/* ------------------------------------------------------------------ */
/* Patient calendar invite (.ics)                                      */
/* ------------------------------------------------------------------ */

const icsStamp = (iso: string) => new Date(iso).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const icsEsc = (s: string) => s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\n/g, "\\n");

/**
 * Builds the patient's calendar invite from the booking + Meet link. Shared
 * by the `.ics` download route and the confirmation / reschedule /
 * cancellation email templates, so the attached file and the download are
 * always the same event. Google's own invites stay suppressed
 * (`sendUpdates: "none"` on the mirrored event) — this file is the invite.
 */
export function buildIcs(b: Booking, site: SiteSettings): string {
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Dr Olawole//Consultations//EN",
    "BEGIN:VEVENT",
    `UID:${b.reference}@consultation`,
    `DTSTAMP:${icsStamp(new Date().toISOString())}`,
    `DTSTART:${icsStamp(b.start_at)}`,
    `DTEND:${icsStamp(b.end_at)}`,
    `SUMMARY:${icsEsc(`${b.service_name} with ${site.short_name}`)}`,
    `DESCRIPTION:${icsEsc(`${MODE_LABEL[b.meeting_mode]}${b.meeting_url ? `\n${b.meeting_url}` : ""}\nReference ${b.reference}`)}`,
    ...(b.meeting_url ? [`URL:${b.meeting_url}`] : []),
    "BEGIN:VALARM",
    "TRIGGER:-PT1H",
    "ACTION:DISPLAY",
    "DESCRIPTION:Consultation in one hour",
    "END:VALARM",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
}

/**
 * The cancellation counterpart of buildIcs: same UID, bumped SEQUENCE and
 * METHOD:CANCEL + STATUS:CANCELLED, so a calendar that imported the original
 * event removes it instead of keeping a cancelled appointment.
 */
export function buildCancelIcs(b: Booking, site: SiteSettings): string {
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Dr Olawole//Consultations//EN",
    "METHOD:CANCEL",
    "BEGIN:VEVENT",
    `UID:${b.reference}@consultation`,
    `DTSTAMP:${icsStamp(new Date().toISOString())}`,
    "SEQUENCE:1",
    "STATUS:CANCELLED",
    `DTSTART:${icsStamp(b.start_at)}`,
    `DTEND:${icsStamp(b.end_at)}`,
    `SUMMARY:${icsEsc(`Cancelled: ${b.service_name} with ${site.short_name}`)}`,
    `DESCRIPTION:${icsEsc(`This consultation (${b.reference}) has been cancelled.`)}`,
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
}
