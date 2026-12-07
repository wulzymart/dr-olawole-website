import { DateTime } from "luxon";
import { and, asc, eq, inArray, isNotNull } from "drizzle-orm";
import { requireAdmin } from "@/lib/auth";
import { loadSettings } from "@/lib/booking/core";
import { getDb } from "@/lib/db";
import { appConfig, providerUsage, socialPostTargets, socialScheduleSlots } from "@/lib/db/schema";
import { fmtDateTime, todayKey } from "@/lib/format";
import { listAccounts } from "@/lib/social/accounts";
import { usagePeriod } from "@/lib/social/adapters/composio/usage";
import { visibleRange, type CalendarPost, type CalendarView } from "@/lib/social/calendar";
import { listPosts } from "@/lib/social/posts";
import type { Occupied, Slot } from "@/lib/social/queue";
import { PageHeader } from "@/components/dashboard/page-header";
import { ContentCalendar } from "@/components/dashboard/social/content-calendar";
import { Card, CardContent } from "@/components/ui/card";

const WORKER_LAST_RUN_KEY = "social_worker_last_run";

function Stat({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <Card>
      <CardContent className="p-4">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</p>
        <p className="mt-1 font-display text-xl font-semibold leading-tight">{value}</p>
        <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>
      </CardContent>
    </Card>
  );
}

export default async function SocialCalendarPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string | string[]; d?: string | string[] }>;
}) {
  await requireAdmin();
  const params = await searchParams;
  const { site } = await loadSettings();
  const timezone = site.timezone;
  const today = todayKey(timezone);

  const rawView = typeof params.view === "string" ? params.view : "";
  const view: CalendarView = rawView === "week" || rawView === "day" || rawView === "list" ? rawView : "month";
  const rawAnchor = typeof params.d === "string" ? params.d : "";
  const parsedAnchor = DateTime.fromISO(rawAnchor, { zone: timezone });
  const anchor = parsedAnchor.isValid ? parsedAnchor.toISODate()! : today;

  const { from, to } = visibleRange(anchor, view, timezone);
  const db = getDb();
  const period = usagePeriod(new Date());
  // The month grid stays a dated grid; the day and list views also surface
  // drafts that have no time at all.
  const showUnscheduled = view === "day" || view === "list";

  const [posts, unscheduled, accounts, slotRows, occupiedRows, configRows, usageRows, failedTargets] = await Promise.all([
    listPosts({ from: from.toUTC().toISO()!, to: to.toUTC().toISO()! }),
    showUnscheduled ? listPosts({ unscheduled: true }) : Promise.resolve([]),
    listAccounts(),
    db.select().from(socialScheduleSlots)
      .orderBy(asc(socialScheduleSlots.weekday), asc(socialScheduleSlots.time)),
    db.select({
      at: socialPostTargets.scheduled_at,
      platform: socialPostTargets.platform,
      accountId: socialPostTargets.account_id,
    }).from(socialPostTargets)
      .where(and(eq(socialPostTargets.status, "scheduled"), isNotNull(socialPostTargets.scheduled_at))),
    db.select().from(appConfig).where(eq(appConfig.key, WORKER_LAST_RUN_KEY)),
    db.select().from(providerUsage)
      .where(and(eq(providerUsage.provider, "composio"), eq(providerUsage.period_start, period))),
    db.$count(socialPostTargets, eq(socialPostTargets.status, "failed")),
  ]);

  const calendarSource = [...posts];
  for (const post of unscheduled) {
    if (!calendarSource.some((entry) => entry.id === post.id)) calendarSource.push(post);
  }

  const postIds = calendarSource.map((post) => post.id);
  const targetRows = postIds.length
    ? await db.select().from(socialPostTargets)
        .where(inArray(socialPostTargets.post_id, postIds))
        .orderBy(socialPostTargets.scheduled_at)
    : [];

  const targetsByPost = new Map<string, CalendarPost["targets"]>();
  for (const target of targetRows) {
    const targets = targetsByPost.get(target.post_id) ?? [];
    targets.push({
      id: target.id,
      platform: target.platform,
      accountId: target.account_id,
      status: target.status,
      scheduled_at: target.scheduled_at,
      error: target.error,
    });
    targetsByPost.set(target.post_id, targets);
  }

  const calendarPosts: CalendarPost[] = calendarSource.map((post) => ({
    id: post.id,
    title: post.title,
    body: post.body,
    status: post.status,
    scheduled_at: post.scheduled_at,
    targets: targetsByPost.get(post.id) ?? [],
  }));

  const slots: Slot[] = slotRows.map((slot) => ({
    weekday: slot.weekday,
    time: slot.time.slice(0, 5),
    platform: slot.platform,
    accountId: slot.account_id,
    capacity: slot.capacity,
    active: slot.active,
  }));
  const occupied: Occupied[] = occupiedRows.flatMap((row) =>
    row.at ? [{ at: row.at, platform: row.platform, accountId: row.accountId }] : []);

  const connected = accounts.filter((account) => account.status === "connected").length;
  const calls = usageRows.reduce((sum, row) => sum + row.calls, 0);
  const lastRun = configRows[0]?.value;

  return (
    <>
      <PageHeader
        title="Social calendar"
        description="Every post across your networks, one month at a time."
      />
      <section aria-label="Studio status" className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat
          label="Connected accounts"
          value={String(connected)}
          hint={connected === 1 ? "1 network ready" : `${connected} networks ready`}
        />
        <Stat
          label="Failed targets"
          value={String(failedTargets)}
          hint={failedTargets === 0 ? "Everything is healthy" : "Needs attention"}
        />
        <Stat
          label="Last worker run"
          value={lastRun ? fmtDateTime(lastRun, timezone) : "Never"}
          hint="Publishing worker"
        />
        <Stat label="Quota used" value={`${calls} calls`} hint="Composio this month" />
      </section>

      <ContentCalendar
        posts={calendarPosts}
        timezone={timezone}
        view={view}
        anchor={anchor}
        today={today}
        slots={slots}
        occupied={occupied}
      />
    </>
  );
}
