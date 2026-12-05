import { NextResponse } from "next/server";
import { DateTime } from "luxon";
import { and, eq, gt, lt, sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { bookings } from "@/lib/db/schema";
import { safeEqual } from "@/lib/crypto";
import { expireStaleHolds, loadSettings } from "@/lib/booking/core";
import { processCalendarRetries } from "@/lib/google/calendar";
import { notifyPatient } from "@/lib/notify/send";
import { reminderMessage } from "@/lib/notify/templates";
import { REMINDER_OFFSETS, dueReminder, markRemindersSent } from "@/lib/notify/reminders";

/**
 * Runs every minute: it releases unpaid
 * holds, sends each due reminder once (tracked in `reminders_sent` against
 * the fixed 24h / 1h / 2min schedule), and retries pending Google Calendar
 * syncs. The 2-minute reminder is why this cannot run on a slower cadence.
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET ?? "";
  const given = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!secret || !given || !safeEqual(secret, given)) {
    return NextResponse.json({ error: "unauthorised" }, { status: 401 });
  }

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
      await notifyPatient(
        priv,
        { email: b.patient_email, whatsapp: b.patient_whatsapp, phone: b.patient_phone },
        reminderMessage(b, site, b.meeting_url ?? "", due),
      );
      sent++;
    }
  }
  const calendarSynced = await processCalendarRetries();
  return NextResponse.json({ expired, remindersSent: sent, calendarSynced });
}
