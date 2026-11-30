import { DateTime } from "luxon";
import { requireAdmin } from "@/lib/auth";
import { loadSettings, LIVE_STATUSES } from "@/lib/booking/core";
import { buildDaySummaries } from "@/lib/booking/calendar";
import { todayKey } from "@/lib/format";
import type { Booking } from "@/lib/types";
import { PageHeader } from "@/components/dashboard/page-header";
import { Exceptions, WeeklyHours, type Exception, type Rule } from "@/components/dashboard/schedule-editor";
import { ScheduleCalendar } from "@/components/dashboard/schedule-calendar";
import { Card, CardContent } from "@/components/ui/card";

export default async function SchedulePage({ searchParams }: { searchParams: Promise<{ m?: string }> }) {
  const { m } = await searchParams;
  const { supabase } = await requireAdmin();
  const { site, priv } = await loadSettings();
  const month = /^\d{4}-\d{2}$/.test(m ?? "") ? m! : DateTime.now().setZone(site.timezone).toFormat("yyyy-MM");
  const first = DateTime.fromISO(`${month}-01`, { zone: site.timezone }).startOf("day");
  const last = first.endOf("month").endOf("day");
  const monthLabel = first.toFormat("LLLL yyyy");

  const [rules, ex, upcoming, bookings, services] = await Promise.all([
    supabase.from("availability_rules").select("weekday,start_time,end_time").order("weekday").order("start_time"),
    supabase.from("availability_exceptions").select("*").gte("on_date", first.toFormat("yyyy-MM-dd")).lte("on_date", last.toFormat("yyyy-MM-dd")).order("on_date"),
    supabase.from("availability_exceptions").select("*").gte("on_date", todayKey(site.timezone)).order("on_date"),
    supabase
      .from("bookings")
      .select("*")
      .in("status", [...LIVE_STATUSES])
      .lt("start_at", last.toUTC().toISO()!)
      .gt("end_at", first.toUTC().toISO()!)
      .order("start_at"),
    supabase.from("services").select("duration_minutes").eq("is_active", true).order("duration_minutes"),
  ]);

  const serviceMinutes = (services.data ?? []).map((s) => s.duration_minutes as number).filter((n) => n % 15 === 0)[0] ?? 15;
  const days = buildDaySummaries({
    month,
    tz: site.timezone,
    rules: (rules.data ?? []) as Rule[],
    exceptions: (ex.data ?? []) as { on_date: string; is_closed: boolean; start_time: string | null; end_time: string | null }[],
    bookings: (bookings.data ?? []) as Booking[],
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
              <WeeklyHours rules={(rules.data ?? []) as Rule[]} />
            </CardContent>
          </Card>
        </section>
        <section aria-labelledby="off">
          <h2 id="off" className="mb-3 font-display text-2xl font-semibold">Time off and special hours</h2>
          <Card>
            <CardContent className="p-6">
              <Exceptions items={(upcoming.data ?? []) as Exception[]} />
            </CardContent>
          </Card>
        </section>
      </div>
    </>
  );
}
