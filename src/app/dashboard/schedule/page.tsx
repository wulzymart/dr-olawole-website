import { DateTime } from "luxon";
import { and, eq, gt, gte, inArray, lt, lte } from "drizzle-orm";
import { getDb } from "@/lib/db";
import {
  availabilityExceptions,
  availabilityRules,
  bookings,
  scheduleBlockDays,
  scheduleBlocks,
  scheduleBlockWindows,
  services,
} from "@/lib/db/schema";
import { requireAdmin } from "@/lib/auth";
import { loadSettings, LIVE_STATUSES } from "@/lib/booking/core";
import { buildDaySummaries, parseMonthParam } from "@/lib/booking/calendar";
import { loadScheduleBlocks } from "@/lib/booking/schedule-blocks";
import type { ScheduleWindow } from "@/lib/booking/slots";
import { todayKey } from "@/lib/format";
import { PageHeader } from "@/components/dashboard/page-header";
import { Exceptions, WeeklyHours } from "@/components/dashboard/schedule-editor";
import { ScheduleCalendar } from "@/components/dashboard/schedule-calendar";
import { ScheduleBlockEditor, type ScheduleBlockDay } from "@/components/dashboard/schedule-block-editor";
import { Card, CardContent } from "@/components/ui/card";

type Db = ReturnType<typeof getDb>;
type BlockScope = "week" | "month";

/** A block plus its explicitly-set days (incl. admin `note`) for editor prefill. */
interface EditableBlock {
  id: string;
  scope: BlockScope;
  start_date: string;
  end_date: string;
  label: string | null;
  created_at: string;
  existingDays: ScheduleBlockDay[];
}

const hm = (t: string) => t.slice(0, 5); // Postgres `time` -> "HH:mm:ss"; keep "HH:mm"

/**
 * Upcoming blocks of `scope` (end_date >= `today`), ordered by start; each with
 * its explicitly-set days + windows AND the admin `note` from `schedule_block_days`.
 *
 * NOTE (admin note round-trip): `loadScheduleBlocks` (Task 4) intentionally
 * drops `note`, so to prefill editing an existing block we query
 * `schedule_block_days` (+ `schedule_block_windows`) separately incl. `note`.
 * Re-saving then keeps `note` instead of nulling it. Admin-only; never patient-facing.
 */
async function loadUpcomingBlocks(db: Db, scope: BlockScope, today: string): Promise<EditableBlock[]> {
  const blocks = await db.select().from(scheduleBlocks)
    .where(and(eq(scheduleBlocks.scope, scope), gte(scheduleBlocks.end_date, today)))
    .orderBy(scheduleBlocks.start_date, scheduleBlocks.created_at);
  if (blocks.length === 0) return [];

  const ids = blocks.map((b) => b.id);
  const dayRows = await db.select().from(scheduleBlockDays)
    .where(inArray(scheduleBlockDays.block_id, ids))
    .orderBy(scheduleBlockDays.on_date);
  const dayIds = dayRows.map((d) => d.id);
  const windowRows = dayIds.length
    ? await db.select().from(scheduleBlockWindows).where(inArray(scheduleBlockWindows.block_day_id, dayIds))
    : [];

  const windowsByDay = new Map<string, ScheduleWindow[]>();
  for (const w of windowRows) {
    const list = windowsByDay.get(w.block_day_id) ?? [];
    list.push({ start_time: hm(w.start_time), end_time: hm(w.end_time) });
    windowsByDay.set(w.block_day_id, list);
  }
  for (const list of windowsByDay.values()) {
    list.sort((a, b) => a.start_time.localeCompare(b.start_time) || a.end_time.localeCompare(b.end_time));
  }

  const daysByBlock = new Map<string, ScheduleBlockDay[]>();
  for (const d of dayRows) {
    const list = daysByBlock.get(d.block_id) ?? [];
    list.push({
      on_date: d.on_date,
      is_closed: d.is_closed,
      windows: d.is_closed ? [] : (windowsByDay.get(d.id) ?? []),
      note: d.note ?? null, // admin note preserved on re-save
    });
    daysByBlock.set(d.block_id, list);
  }

  return blocks.map((b) => ({
    id: b.id,
    scope: b.scope as BlockScope,
    start_date: b.start_date,
    end_date: b.end_date,
    label: b.label ?? null,
    created_at: b.created_at,
    existingDays: daysByBlock.get(b.id) ?? [],
  }));
}

export default async function SchedulePage({ searchParams }: { searchParams: Promise<{ m?: string }> }) {
  const { m } = await searchParams;
  await requireAdmin();
  const db = getDb();
  const { site, priv } = await loadSettings();
  const month = parseMonthParam(m, site.timezone, DateTime.now());
  const first = DateTime.fromISO(`${month}-01`, { zone: site.timezone }).startOf("day");
  const last = first.endOf("month").endOf("day");
  const monthLabel = first.toFormat("LLLL yyyy");
  const monthFirst = first.toFormat("yyyy-MM-dd"); // yyyy-MM-dd inclusive site-local
  const monthLast = last.toFormat("yyyy-MM-dd"); // last day of month inclusive
  const today = todayKey(site.timezone);

  const [rules, ex, upcoming, liveBookings, activeServices, blocks, upcomingWeeks, upcomingMonths] = await Promise.all([
    db.select().from(availabilityRules).orderBy(availabilityRules.weekday, availabilityRules.start_time),
    db.select().from(availabilityExceptions).where(and(
      gte(availabilityExceptions.on_date, monthFirst),
      lte(availabilityExceptions.on_date, monthLast),
    )).orderBy(availabilityExceptions.on_date),
    db.select().from(availabilityExceptions).where(gte(availabilityExceptions.on_date, today))
      .orderBy(availabilityExceptions.on_date),
    db.select().from(bookings).where(and(inArray(bookings.status, LIVE_STATUSES),
      lt(bookings.start_at, last.toUTC().toISO()!), gt(bookings.end_at, first.toUTC().toISO()!),
    )).orderBy(bookings.start_at),
    db.select({ duration_minutes: services.duration_minutes }).from(services).where(eq(services.is_active, true))
      .orderBy(services.duration_minutes),
    // Week/month schedule blocks overlapping the shown month (calendar source + day overrides).
    loadScheduleBlocks(db, monthFirst, monthLast),
    // Upcoming week-long blocks (for the Week schedule list + editing, incl. admin note).
    loadUpcomingBlocks(db, "week", today),
    // Upcoming month-long blocks (for the Month schedule list + editing, incl. admin note).
    loadUpcomingBlocks(db, "month", today),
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
    blocks,
  });

  return (
    <>
      <PageHeader title="Schedule" description={`When patients can book you. Times are in ${site.timezone.replace("_", " ")}.`} />
      {/* Calendar → Week schedule → Month schedule → Weekly hours → Time off/special */}
      <section aria-labelledby="calendar" className="mb-10">
        <h2 id="calendar" className="mb-3 font-display text-2xl font-semibold">Calendar</h2>
        <Card>
          <CardContent className="p-4 sm:p-6">
            <ScheduleCalendar days={days} tz={site.timezone} monthLabel={monthLabel} month={month} blocks={blocks} />
          </CardContent>
        </Card>
      </section>

      <section aria-labelledby="week-schedule" className="mb-10">
        <h2 id="week-schedule" className="mb-3 font-display text-2xl font-semibold">Week schedule</h2>
        <Card>
          <CardContent className="grid gap-6 p-6">
            <p className="text-sm text-muted-foreground">
              Week-long schedules override recurring weekly hours for a Monday–Sunday week. A single day&apos;s own hours (saved on the calendar) still win. Only you see labels and notes.
            </p>
            <UpcomingList scope="week" blocks={upcomingWeeks} empty="No upcoming week-long schedules." />
            {/* Edit an existing upcoming week-long schedule. */}
            {upcomingWeeks.map((b) => (
              <ScheduleBlockEditor
                key={b.id}
                scope="week"
                initial={{ id: b.id, scope: b.scope, start_date: b.start_date, end_date: b.end_date, label: b.label, created_at: b.created_at }}
                existingDays={b.existingDays}
                defaultStartDate={b.start_date}
                rules={rules}
              />
            ))}
            {/* Add a new week-long schedule. */}
            <ScheduleBlockEditor scope="week" defaultStartDate={today} rules={rules} />
          </CardContent>
        </Card>
      </section>

      <section aria-labelledby="month-schedule" className="mb-10">
        <h2 id="month-schedule" className="mb-3 font-display text-2xl font-semibold">Month schedule</h2>
        <Card>
          <CardContent className="grid gap-6 p-6">
            <p className="text-sm text-muted-foreground">
              Month-long schedules override recurring weekly hours for a whole calendar month. A week-long schedule or a single day&apos;s own hours still win. Only you see labels and notes.
            </p>
            <UpcomingList scope="month" blocks={upcomingMonths} empty="No upcoming month-long schedules." />
            {/* Edit an existing upcoming month-long schedule. */}
            {upcomingMonths.map((b) => (
              <ScheduleBlockEditor
                key={b.id}
                scope="month"
                initial={{ id: b.id, scope: b.scope, start_date: b.start_date, end_date: b.end_date, label: b.label, created_at: b.created_at }}
                existingDays={b.existingDays}
                defaultStartDate={b.start_date}
                rules={rules}
              />
            ))}
            {/* Add a new month-long schedule. */}
            <ScheduleBlockEditor scope="month" defaultStartDate={monthFirst} rules={rules} />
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

/** Compact list of upcoming blocks (admin-only; label + range). */
function UpcomingList({ scope, blocks, empty }: { scope: BlockScope; blocks: EditableBlock[]; empty: string }) {
  const scopeName = scope === "week" ? "week schedule" : "month schedule";
  if (blocks.length === 0) return <p className="text-sm text-muted-foreground">{empty}</p>;
  return (
    <ul className="grid gap-2" aria-label={`Upcoming ${scopeName}s`}>
      {blocks.map((b) => (
        <li key={b.id} className="rounded-xl border px-3 py-2 text-sm">
          <span className="font-semibold">{b.label?.trim() ? b.label.trim() : `Untitled ${scopeName}`}</span>{" "}
          <span className="text-muted-foreground">· {b.start_date} → {b.end_date}</span>
        </li>
      ))}
    </ul>
  );
}