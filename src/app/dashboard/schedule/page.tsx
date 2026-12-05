import { DateTime } from "luxon";
import { and, eq, gt, gte, inArray, lt, lte } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { availabilityExceptions, availabilityRules, bookings, services } from "@/lib/db/schema";
import { requireAdmin } from "@/lib/auth";
import { loadSettings, LIVE_STATUSES } from "@/lib/booking/core";
import { buildDaySummaries, parseMonthParam } from "@/lib/booking/calendar";
import { todayKey } from "@/lib/format";
import { PageHeader } from "@/components/dashboard/page-header";
import { Exceptions, WeeklyHours } from "@/components/dashboard/schedule-editor";
import { ScheduleCalendar } from "@/components/dashboard/schedule-calendar";
import { Card, CardContent } from "@/components/ui/card";

export default async function SchedulePage({ searchParams }: { searchParams: Promise<{ m?: string }> }) {
  const { m } = await searchParams;
  await requireAdmin();
  const db = getDb();
  const { site, priv } = await loadSettings();
  const month = parseMonthParam(m, site.timezone, DateTime.now());
  const first = DateTime.fromISO(`${month}-01`, { zone: site.timezone }).startOf("day");
  const last = first.endOf("month").endOf("day");
  const monthLabel = first.toFormat("LLLL yyyy");

  const [rules, ex, upcoming, liveBookings, activeServices] = await Promise.all([
    db.select().from(availabilityRules).orderBy(availabilityRules.weekday, availabilityRules.start_time),
    db.select().from(availabilityExceptions).where(and(
      gte(availabilityExceptions.on_date, first.toFormat("yyyy-MM-dd")),
      lte(availabilityExceptions.on_date, last.toFormat("yyyy-MM-dd")),
    )).orderBy(availabilityExceptions.on_date),
    db.select().from(availabilityExceptions).where(gte(availabilityExceptions.on_date, todayKey(site.timezone)))
      .orderBy(availabilityExceptions.on_date),
    db.select().from(bookings).where(and(inArray(bookings.status, LIVE_STATUSES),
      lt(bookings.start_at, last.toUTC().toISO()!), gt(bookings.end_at, first.toUTC().toISO()!),
    )).orderBy(bookings.start_at),
    db.select({ duration_minutes: services.duration_minutes }).from(services).where(eq(services.is_active, true))
      .orderBy(services.duration_minutes),
  ]);

  const serviceMinutes = activeServices.find(({ duration_minutes }) => duration_minutes % 15 === 0)?.duration_minutes ?? 15;
  const days = buildDaySummaries({
    month,
    tz: site.timezone,
    rules: rules,
    exceptions: ex,
    bookings: liveBookings,
    now: DateTime.now(),
    serviceMinutes,
    bufferMinutes: priv.buffer_minutes,
    minNoticeHours: priv.min_notice_hours,
    maxAdvanceDays: priv.max_advance_days,
  });

  return (
    <>
      <PageHeader title="Schedule" description={`When patients can book you. Times are in ${site.timezone.replace("_", " ")}.`} />
      <section aria-labelledby="calendar" className="mb-10">
        <h2 id="calendar" className="mb-3 font-display text-2xl font-semibold">Calendar</h2>
        <Card>
          <CardContent className="p-4 sm:p-6">
            <ScheduleCalendar days={days} tz={site.timezone} monthLabel={monthLabel} month={month} />
          </CardContent>
        </Card>
      </section>
      <div className="grid gap-8 xl:grid-cols-2">
        <section aria-labelledby="weekly">
          <h2 id="weekly" className="mb-3 font-display text-2xl font-semibold">Weekly hours</h2>
          <Card>
            <CardContent className="p-6">
              <WeeklyHours rules={rules} />
            </CardContent>
          </Card>
        </section>
        <section aria-labelledby="off">
          <h2 id="off" className="mb-3 font-display text-2xl font-semibold">Time off and special hours</h2>
          <Card>
            <CardContent className="p-6">
              <Exceptions items={upcoming} />
            </CardContent>
          </Card>
        </section>
      </div>
    </>
  );
}
