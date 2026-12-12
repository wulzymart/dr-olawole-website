import "server-only";
import { DateTime } from "luxon";
import { and, eq, gt, lt, sql } from "drizzle-orm";
import { getDb } from "./db";
import { bookings } from "./db/schema";
import { expireStaleHolds, loadSettings } from "./booking/core";
import { processCalendarRetries } from "./google/calendar";
import { notifyPatient } from "./notify/send";
import { reminderMessage } from "./notify/templates";
import { REMINDER_OFFSETS, dueReminder, markRemindersSent } from "./notify/reminders";

export interface MaintenanceReport {
  expired: number;
  remindersSent: number;
  calendarSynced: number;
}

/**
 * One maintenance pass: releases unpaid holds, sends each due reminder once
 * (tracked in `reminders_sent` against the fixed 24h / 1h / 2min schedule),
 * and retries pending Google Calendar syncs. The 2-minute reminder is why it
 * must run about every minute. Called by the cron route and by the
 * in-process scheduler.
 */
export async function runMaintenance(): Promise<MaintenanceReport> {
  const db = getDb();
  const expired = await expireStaleHolds();
  const { site, priv } = await loadSettings();

  let sent = 0;
  if (priv.notify.email || priv.notify.whatsapp) {
    const now = DateTime.now();
    const horizon = Math.max(0, ...REMINDER_OFFSETS);
    const dueBookings = await db.select().from(bookings)
      .where(and(eq(bookings.status, "confirmed"), gt(bookings.start_at, now.toUTC().toISO()!),
        lt(bookings.start_at, now.plus({ hours: horizon + 1 }).toUTC().toISO()!)));

    for (const b of dueBookings) {
      const hoursLeft = DateTime.fromISO(b.start_at).diff(now, "hours").hours;
      const due = dueReminder(hoursLeft, b.reminders_sent);
      if (due === undefined) continue;
      // Skip a reminder that would arrive after a tighter one was due (late bookings).
      const marks = markRemindersSent(b.reminders_sent, due, hoursLeft, now.toISO()!);
      const [claimed] = await db.update(bookings).set({ reminders_sent: marks })
        .where(and(eq(bookings.id, b.id), eq(bookings.status, "confirmed"), eq(bookings.start_at, b.start_at),
          sql`${bookings.reminders_sent} = ${JSON.stringify(b.reminders_sent)}::jsonb`))
        .returning({ id: bookings.id });
      if (!claimed) continue;
      const delivery = await notifyPatient(
        priv,
        { email: b.patient_email, whatsapp: b.patient_whatsapp, phone: b.patient_phone },
        reminderMessage(b, site, b.meeting_url ?? "", due),
      );
      const results = Object.values(delivery ?? {});
      const delivered = results.length === 0 || results.some((r) => r.ok);
      // A channel that is simply not configured will never succeed; retrying it
      // forever would be noise, so only transient failures put the claim back.
      const permanent = results.length > 0 && results.every((r) => !r.ok && /not configured/i.test(r.reason ?? ""));
      if (!delivered && !permanent) {
        await db.update(bookings).set({ reminders_sent: b.reminders_sent })
          .where(and(eq(bookings.id, b.id), sql`${bookings.reminders_sent} = ${JSON.stringify(marks)}::jsonb`));
        continue;
      }
      sent++;
    }
  }
  const calendarSynced = await processCalendarRetries();
  return { expired, remindersSent: sent, calendarSynced };
}
