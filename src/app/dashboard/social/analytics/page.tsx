import Link from "next/link";
import { asc, desc, eq, gte } from "drizzle-orm";
import { DateTime } from "luxon";
import { requireAdmin } from "@/lib/auth";
import { loadSettings } from "@/lib/booking/core";
import { getDb } from "@/lib/db";
import {
  socialAccountAnalytics,
  socialAnalytics,
  socialExternalPosts,
  socialPostTargets,
  socialPosts,
} from "@/lib/db/schema";
import { fmtDate } from "@/lib/format";
import type { MetricSnapshot } from "@/lib/social/adapters/types";
import { bestHours, engagementRate, engagements, topPosts } from "@/lib/social/analytics-summary";
import { safeExternalHref } from "@/lib/social/links";
import { PLATFORM_LABELS } from "@/lib/social/platforms";
import type { Platform } from "@/lib/social/types";
import { PageHeader } from "@/components/dashboard/page-header";
import { BarChart, fmtCompact, LineChart, type ChartPoint } from "@/components/dashboard/social/analytics-charts";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

/** The window the dashboard reports on. */
const DAYS = 90;

interface TargetRow {
  targetId: string;
  postId: string;
  platform: Platform;
  title: string;
  body: string;
  publishedAt: string | null;
  bucket: string;
  metrics: MetricSnapshot;
}

interface FollowerRow {
  accountId: string;
  bucket: string;
  metrics: MetricSnapshot;
}

interface ExternalRow {
  id: string;
  platform: Platform;
  body: string;
  permalink: string | null;
  publishedAt: string | null;
  metrics: MetricSnapshot;
}

interface PostSummary {
  postId: string;
  title: string;
  platforms: Platform[];
  publishedAt: string | null;
  metrics: MetricSnapshot;
}

/** Adds two snapshots key by key, keeping only finite numbers. */
function mergeMetrics(base: MetricSnapshot, next: MetricSnapshot): MetricSnapshot {
  const merged: MetricSnapshot = { ...base };
  for (const key of Object.keys(next) as (keyof MetricSnapshot)[]) {
    const value = next[key];
    if (typeof value !== "number" || !Number.isFinite(value)) continue;
    merged[key] = (merged[key] ?? 0) + value;
  }
  return merged;
}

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

function Empty({ children }: { children: React.ReactNode }) {
  return <p className="py-10 text-center text-sm text-muted-foreground">{children}</p>;
}

/** The hour of day as the owner reads it, in the site timezone. */
function hourLabel(hour: number, timezone: string): string {
  return DateTime.now().setZone(timezone).startOf("day").plus({ hours: hour }).toFormat("h a");
}

export default async function SocialAnalyticsPage() {
  await requireAdmin();
  const { site } = await loadSettings();
  const timezone = site.timezone;
  const since = DateTime.now().setZone(timezone).minus({ days: DAYS }).toFormat("yyyy-MM-dd");
  const db = getDb();

  const [targetRows, followerRows, externalRows]: [TargetRow[], FollowerRow[], ExternalRow[]] = await Promise.all([
    db.select({
      targetId: socialAnalytics.target_id,
      postId: socialPostTargets.post_id,
      platform: socialPostTargets.platform,
      title: socialPosts.title,
      body: socialPosts.body,
      publishedAt: socialPostTargets.published_at,
      bucket: socialAnalytics.bucket,
      metrics: socialAnalytics.metrics,
    })
      .from(socialAnalytics)
      .innerJoin(socialPostTargets, eq(socialAnalytics.target_id, socialPostTargets.id))
      .innerJoin(socialPosts, eq(socialPostTargets.post_id, socialPosts.id))
      .where(gte(socialAnalytics.bucket, since))
      .orderBy(asc(socialAnalytics.bucket)),
    db.select({
      accountId: socialAccountAnalytics.account_id,
      bucket: socialAccountAnalytics.bucket,
      metrics: socialAccountAnalytics.metrics,
    })
      .from(socialAccountAnalytics)
      .where(gte(socialAccountAnalytics.bucket, since))
      .orderBy(asc(socialAccountAnalytics.bucket)),
    db.select({
      id: socialExternalPosts.id,
      platform: socialExternalPosts.platform,
      body: socialExternalPosts.body,
      permalink: socialExternalPosts.permalink,
      publishedAt: socialExternalPosts.published_at,
      metrics: socialExternalPosts.metrics,
    })
      .from(socialExternalPosts)
      .orderBy(desc(socialExternalPosts.fetched_at))
      .limit(12),
  ]);

  // Snapshots are cumulative per target, so the latest capture is the current
  // number: summing every day would count the same like many times.
  const latestByTarget = new Map<string, TargetRow>();
  for (const row of targetRows) latestByTarget.set(row.targetId, row);
  const latest = [...latestByTarget.values()];

  const totals = latest.reduce<MetricSnapshot>((sum, row) => mergeMetrics(sum, row.metrics), {});
  const totalReach = totals.reach ?? 0;
  const totalEngagements = engagements(totals);
  const averageRate = engagementRate(totals);
  const measuredPosts = new Set(latest.map((row) => row.postId)).size;

  // Total reach per day, carrying each target's last known value forward so a
  // day without a capture does not make the line dip.
  const targetsByDay = new Map<string, TargetRow[]>();
  for (const row of targetRows) {
    const day = targetsByDay.get(row.bucket) ?? [];
    day.push(row);
    targetsByDay.set(row.bucket, day);
  }
  const reachByTarget = new Map<string, number>();
  const reachTrend: ChartPoint[] = [...targetsByDay.keys()].sort().map((day) => {
    for (const row of targetsByDay.get(day) ?? []) {
      if (typeof row.metrics.reach === "number") reachByTarget.set(row.targetId, row.metrics.reach);
    }
    return {
      label: DateTime.fromISO(day, { zone: timezone }).toFormat("LLL d"),
      value: [...reachByTarget.values()].reduce((sum, value) => sum + value, 0),
    };
  });
  const hasReach = reachTrend.some((point) => point.value > 0);

  // Follower counts per day, one snapshot per account per day, carried forward.
  const followersByDay = new Map<string, FollowerRow[]>();
  for (const row of followerRows) {
    const day = followersByDay.get(row.bucket) ?? [];
    day.push(row);
    followersByDay.set(row.bucket, day);
  }
  const followersByAccount = new Map<string, number>();
  const followerTrend: ChartPoint[] = [...followersByDay.keys()].sort().map((day) => {
    for (const row of followersByDay.get(day) ?? []) {
      if (typeof row.metrics.followers === "number") followersByAccount.set(row.accountId, row.metrics.followers);
    }
    return {
      label: DateTime.fromISO(day, { zone: timezone }).toFormat("LLL d"),
      value: [...followersByAccount.values()].reduce((sum, value) => sum + value, 0),
    };
  });
  const hasFollowers = followerTrend.some((point) => point.value > 0);

  const firstFollower = new Map<string, number>();
  const lastFollower = new Map<string, number>();
  for (const row of followerRows) {
    const followers = row.metrics.followers;
    if (typeof followers !== "number") continue;
    if (!firstFollower.has(row.accountId)) firstFollower.set(row.accountId, followers);
    lastFollower.set(row.accountId, followers);
  }
  const totalFollowers = [...lastFollower.values()].reduce((sum, value) => sum + value, 0);
  const followerChange = [...lastFollower.entries()].reduce(
    (sum, [accountId, last]) => sum + last - (firstFollower.get(accountId) ?? last),
    0,
  );

  const byPlatform = new Map<Platform, number>();
  for (const row of latest) {
    byPlatform.set(row.platform, (byPlatform.get(row.platform) ?? 0) + engagements(row.metrics));
  }
  const platformBars: ChartPoint[] = [...byPlatform.entries()]
    .filter(([, value]) => value > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([platform, value]) => ({ label: PLATFORM_LABELS[platform], value }));

  const hours = bestHours(
    latest.flatMap((row) => (row.publishedAt ? [{ publishedAt: row.publishedAt, metrics: row.metrics }] : [])),
    timezone,
  );
  const bestScore = Math.max(...hours.map((entry) => entry.score), 1);

  // One row per post, merging its targets (an account per target) so a post
  // published to three networks ranks once with the sum of their engagement.
  const byPost = new Map<string, PostSummary>();
  for (const row of latest) {
    const title = row.title.trim() || row.body.trim().slice(0, 80) || "Untitled post";
    const existing = byPost.get(row.postId);
    if (!existing) {
      byPost.set(row.postId, {
        postId: row.postId,
        title,
        platforms: [row.platform],
        publishedAt: row.publishedAt,
        metrics: { ...row.metrics },
      });
      continue;
    }
    if (!existing.platforms.includes(row.platform)) existing.platforms.push(row.platform);
    existing.metrics = mergeMetrics(existing.metrics, row.metrics);
    if (row.publishedAt && (!existing.publishedAt || row.publishedAt < existing.publishedAt)) {
      existing.publishedAt = row.publishedAt;
    }
  }
  const rankedPosts = topPosts([...byPost.values()], 5);

  const hasPerformance = latest.length > 0 || followerTrend.length > 0;
  const nothingYet = !hasPerformance && externalRows.length === 0;

  return (
    <>
      <PageHeader
        title="Social analytics"
        description="Reach, engagement and the hours that work, across every network."
      />

      {nothingYet ? (
        <Card>
          <CardContent className="py-16 text-center">
            <p className="font-display text-xl font-semibold">No analytics yet</p>
            <p className="mx-auto mt-1 max-w-prose text-muted-foreground">
              After your first post is published and its metrics sync, reach, engagement, the hours that work best
              and your follower trend appear here.
            </p>
          </CardContent>
        </Card>
      ) : (
        <>
          {hasPerformance && (
            <section aria-label="Totals" className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
              <Stat
                label="Posts measured"
                value={String(measuredPosts)}
                hint={`${latest.length} published target${latest.length === 1 ? "" : "s"} captured`}
              />
              <Stat label="Reach" value={fmtCompact(totalReach)} hint="Across every measured target" />
              <Stat
                label="Engagements"
                value={fmtCompact(totalEngagements)}
                hint="Likes, comments, shares and saves"
              />
              <Stat
                label="Engagement rate"
                value={averageRate === null ? "No reach yet" : `${(averageRate * 100).toFixed(1)}%`}
                hint="Engagements per reach"
              />
              <Stat
                label="Followers"
                value={fmtCompact(totalFollowers)}
                hint={
                  lastFollower.size === 0
                    ? "No follower snapshots yet"
                    : followerChange === 0
                      ? `Across ${lastFollower.size} connected account${lastFollower.size === 1 ? "" : "s"}`
                      : `${followerChange > 0 ? "+" : ""}${fmtCompact(followerChange)} in ${DAYS} days`
                }
              />
            </section>
          )}

          <div className="grid gap-6 lg:grid-cols-3">
            {hasPerformance && (
              <>
                <Card className="lg:col-span-2">
                  <CardHeader>
                    <CardTitle>Reach over time</CardTitle>
                    <CardDescription>Total reach captured per day, last {DAYS} days.</CardDescription>
                  </CardHeader>
                  <CardContent>
                    {hasReach ? (
                      <LineChart points={reachTrend} label="Reach over time" />
                    ) : (
                      <Empty>
                        No reach captured yet. After your first post is published and the analytics sync runs, its
                        reach appears here.
                      </Empty>
                    )}
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader>
                    <CardTitle>Best hours</CardTitle>
                    <CardDescription>Ranked by average engagement per post.</CardDescription>
                  </CardHeader>
                  <CardContent>
                    {hours.length === 0 ? (
                      <Empty>
                        No published posts with metrics yet. Once posts are live, the hours that perform best show
                        up here.
                      </Empty>
                    ) : (
                      <>
                        <ol className="space-y-4">
                          {hours.map((entry) => (
                            <li key={entry.hour}>
                              <div className="flex items-baseline justify-between gap-3 text-sm">
                                <span className="font-semibold">{hourLabel(entry.hour, timezone)}</span>
                                <span className="text-xs text-muted-foreground">
                                  {entry.posts} post{entry.posts === 1 ? "" : "s"}, {entry.score.toFixed(1)} avg
                                </span>
                              </div>
                              <div className="mt-1 h-2 overflow-hidden rounded-full bg-mint-100">
                                <div
                                  className="h-full rounded-full bg-pine-800"
                                  style={{ width: `${Math.round((entry.score / bestScore) * 100)}%` }}
                                />
                              </div>
                            </li>
                          ))}
                        </ol>
                        <p className="mt-4 text-xs text-muted-foreground">
                          Based on observed performance so far, not a guarantee.
                        </p>
                      </>
                    )}
                  </CardContent>
                </Card>

                <Card className="lg:col-span-2">
                  <CardHeader>
                    <CardTitle>Engagement by network</CardTitle>
                    <CardDescription>Interactions on each network&apos;s latest snapshot.</CardDescription>
                  </CardHeader>
                  <CardContent>
                    {platformBars.length === 0 ? (
                      <Empty>
                        No engagement yet. Likes, comments, shares and saves from published posts appear here.
                      </Empty>
                    ) : (
                      <BarChart bars={platformBars} label="Engagement by network" />
                    )}
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader>
                    <CardTitle>Follower trend</CardTitle>
                    <CardDescription>Daily follower counts from connected accounts.</CardDescription>
                  </CardHeader>
                  <CardContent>
                    {hasFollowers ? (
                      <LineChart points={followerTrend} label="Follower trend" height={200} />
                    ) : (
                      <Empty>
                        No follower snapshots yet. Daily counts from connected accounts appear here.
                      </Empty>
                    )}
                  </CardContent>
                </Card>

                <Card className="lg:col-span-2">
                  <CardHeader>
                    <CardTitle>Top posts</CardTitle>
                    <CardDescription>Your best-performing posts by total engagement.</CardDescription>
                  </CardHeader>
                  <CardContent>
                    {rankedPosts.length === 0 ? (
                      <Empty>
                        No measured posts yet. Once a published post reports metrics, it ranks here.
                      </Empty>
                    ) : (
                      <ol className="divide-y">
                        {rankedPosts.map((post, index) => {
                          const rate = engagementRate(post.metrics);
                          return (
                            <li key={post.postId} className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
                              <span className="font-display text-lg font-semibold leading-tight text-muted-foreground">
                                {index + 1}
                              </span>
                              <div className="min-w-0 flex-1">
                                <Link
                                  href={`/dashboard/social/${post.postId}`}
                                  className="block truncate font-semibold hover:underline"
                                >
                                  {post.title}
                                </Link>
                                <p className="text-xs text-muted-foreground">
                                  {post.platforms.map((platform) => PLATFORM_LABELS[platform]).join(", ")} ·{" "}
                                  {fmtCompact(engagements(post.metrics))} engagements ·{" "}
                                  {fmtCompact(post.metrics.reach ?? 0)} reach
                                  {rate === null ? "" : ` · ${(rate * 100).toFixed(1)}% rate`}
                                </p>
                              </div>
                              {post.publishedAt && (
                                <Badge variant="muted" className="shrink-0">
                                  {fmtDate(post.publishedAt, timezone)}
                                </Badge>
                              )}
                            </li>
                          );
                        })}
                      </ol>
                    )}
                  </CardContent>
                </Card>
              </>
            )}

            <Card className={hasPerformance ? undefined : "lg:col-span-3"}>
              <CardHeader>
                <CardTitle>Published elsewhere</CardTitle>
                <CardDescription>
                  Posts found on your connected networks that were not planned here. Read-only, so they never clutter
                  the calendar.
                </CardDescription>
              </CardHeader>
              <CardContent>
                {externalRows.length === 0 ? (
                  <Empty>
                    Nothing published elsewhere yet. Posts found on your networks outside the studio show up here.
                  </Empty>
                ) : (
                  <ul className="divide-y">
                    {externalRows.map((post) => {
                      const href = safeExternalHref(post.permalink);
                      return (
                        <li key={post.id} className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
                          <Badge variant="muted" className="shrink-0">
                            {PLATFORM_LABELS[post.platform]}
                          </Badge>
                          <div className="min-w-0 flex-1">
                            <p className="truncate font-semibold">{post.body.trim() || "Untitled post"}</p>
                            <p className="text-xs text-muted-foreground">
                              {post.publishedAt ? fmtDate(post.publishedAt, timezone) : "Date unknown"} ·{" "}
                              {fmtCompact(engagements(post.metrics))} engagements
                            </p>
                          </div>
                          {href ? (
                            <a
                              href={href}
                              target="_blank"
                              rel="noreferrer"
                              className="shrink-0 text-xs font-semibold underline underline-offset-4"
                            >
                              Open
                            </a>
                          ) : post.permalink ? (
                            <span className="shrink-0 text-xs text-muted-foreground">{post.permalink}</span>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </CardContent>
            </Card>
          </div>
        </>
      )}
    </>
  );
}
