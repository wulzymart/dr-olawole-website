# Social Media Studio Measurement and Engagement Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close the feedback loop: pull analytics, history and engagement back from the networks, show them in the studio, let the owner reply, and push studio events to external apps through signed webhooks - all within the Composio free-tier budget.

**Architecture:** New measurement tables plus an engagement extension of the existing `PublishAdapter`. Composio read tools are mapped per platform into normalized metric snapshots, pulled by a quota-aware sync worker on its own cron route. Dashboard pages render analytics and a unified inbox from stored data; replies go back through the adapter where supported. Webhooks are signed deliveries with retries, emitted from the existing publish paths.

**Tech Stack:** Next.js 16.4.6, React 19.3, TypeScript 5, Zod 4, Drizzle ORM 0.45.4 on PostgreSQL, Luxon, Vitest 5, Composio REST, existing S3/RustFS media and Resend email.

**Spec:** `docs/superpowers/specs/2026-12-07-social-media-content-studio-design.md`

## Global Constraints

- Single administrator, no multi-tenancy. Dashboard pages and server actions call `await requireAdmin()`; API/MCP callers use scoped keys.
- Next.js 16.4.6 has breaking changes. Read the relevant guide in `node_modules/next/dist/docs/` before writing route or page code.
- Timestamps are stored UTC and displayed in `site_settings.timezone` (default `Africa/Lagos`).
- Composio free plan: 10,000 tool calls per month. Publishing has priority; sync stops when 80% is used. Every call increments `provider_usage`.
- Never log, return or render access tokens, refresh tokens or API keys.
- Platform capabilities and text limits come from `src/lib/social/platforms.ts`; per-kind inbox/reply support comes from the adapter, not from hardcoded guesses.
- Outbound webhooks are signed; inbound media imports stay SSRF-guarded.
- Tests: `bunx vitest run <path>`. Typecheck: `bun run typecheck`. Lint: `bun run lint`. Build: `bun run build`.
- Server-only modules start with `import "server-only";` and tests mock it.

## Review Focus

1. **Quota exhaustion.** Sync must never starve publishing: at 80% of the monthly budget, only publishing and manual refreshes may call Composio. Pinned by the budget tests in Task 8.
2. **Timezone-correct analytics.** A post at 23:30 UTC belongs to the next local day and hour. Pinned by the bucketing and best-time tests in Tasks 6 and 9.
3. **Duplicate inbox rows.** Repeated syncs must upsert by `(platform, external_id)`, not insert duplicates. Pinned by the inbox sync test in Task 7.
4. **Webhook forgery/replay.** The signature covers `${timestamp}.${body}` and consumers can reject stale timestamps. Pinned by the signer tests in Task 11.
5. **Replying where the platform cannot.** The UI must only offer Reply when the adapter declares support. Pinned by the capability test in Task 10.

---

## Task 1: Measurement, engagement and webhook tables

**Files:**
- Modify: `src/lib/db/schema.ts`
- Generate: `drizzle/0011_*.sql`

**Interfaces:**
- Produces: Drizzle tables `socialAnalytics`, `socialAccountAnalytics`, `socialExternalPosts`, `socialInboxItems`, `socialWebhooks`, `socialWebhookDeliveries`.

- [ ] **Step 1: Add the tables**

Following the file's existing social-table style (`isoTimestamp`, `createdAt()`/`updatedAt()`, snake_case, check constraints, `(t) => [...]`):
- `social_analytics`: `id uuid pk`, `target_id` cascade, `bucket date`, `metrics jsonb default '{}'`, `raw jsonb`, unique `(target_id, bucket)`.
- `social_account_analytics`: `id`, `account_id` cascade, `bucket date`, `metrics jsonb default '{}'`, `raw jsonb`, unique `(account_id, bucket)`.
- `social_external_posts`: `id`, `account_id` set null, `platform`, `external_id`, `body default ''`, `media jsonb default '[]'`, `permalink`, `published_at isoTimestamp`, `metrics jsonb default '{}'`, `fetched_at isoTimestamp not null default now`, unique `(platform, external_id)`.
- `social_inbox_items`: `id`, `account_id` cascade, `platform`, `kind` (check: comment, dm, mention, review), `external_id`, `author_name default ''`, `author_avatar`, `body default ''`, `permalink`, `parent_external_id`, `received_at isoTimestamp`, `read boolean default false`, `replied_at isoTimestamp`, `reply_body`, `metadata jsonb default '{}'`, unique `(platform, external_id)`, index `(received_at desc)`.
- `social_webhooks`: `id`, `url`, `secret_ciphertext`, `events text[] default '{}'`, `active boolean default true`, `last_delivery_at`, `last_status int`, timestamps.
- `social_webhook_deliveries`: `id`, `webhook_id` cascade, `event`, `payload jsonb`, `status` (check: pending, delivered, failed), `attempts int default 0`, `last_error`, `created_at`, `delivered_at`, index `(status, created_at)`.

- [ ] **Step 2: Generate the migration**

Run: `bun run db:generate`
Expected: a new SQL file under `drizzle/`. Review and commit.

- [ ] **Step 3: Commit**

```bash
git add src/lib/db/schema.ts drizzle/
git commit -m "feat(engagement): add analytics, inbox and webhook tables"
```

---

## Task 2: Engagement extension of the adapter contract

**Files:**
- Modify: `src/lib/social/adapters/types.ts`
- Modify: `src/lib/social/adapters/registry.ts`
- Test: `src/lib/social/adapters/registry.test.ts`

**Interfaces:**
- Produces: `MetricSnapshot = { impressions?: number; reach?: number; likes?: number; comments?: number; shares?: number; saves?: number; clicks?: number; followers?: number }`; `InboxKind = "comment" | "dm" | "mention" | "review"`; `InboxRecord { externalId: string; kind: InboxKind; authorName: string; authorAvatar?: string | null; body: string; permalink?: string | null; parentExternalId?: string | null; receivedAt: string }`; `EngagementAdapter { analytics(result: PublishResult): Promise<MetricSnapshot>; inboxKinds(): InboxKind[]; listInbox(since: string): Promise<InboxRecord[]>; listHistory?(): Promise<{ externalId: string; body: string; permalink: string | null; publishedAt: string; metrics: MetricSnapshot }[]>; reply?(item: InboxRecord, body: string): Promise<void> }`; `getEngagementAdapter(provider, platform): EngagementAdapter | null`.

- [ ] **Step 1: Write the failing test**

```ts
// extend src/lib/social/adapters/registry.test.ts
it("returns an engagement adapter only when one is registered", () => {
  registerAdapter("composio:*", adapter); // adapter implements no engagement methods
  expect(getEngagementAdapter("composio", "x")).toBeNull();
  const engagement = { analytics: async () => ({ likes: 1 }), inboxKinds: () => ["comment" as const], listInbox: async () => [] };
  registerEngagementAdapter("composio:*", engagement);
  expect(getEngagementAdapter("composio", "x")).toBe(engagement);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bunx vitest run src/lib/social/adapters/registry.test.ts`
Expected: FAIL, `getEngagementAdapter` is not exported.

- [ ] **Step 3: Implement**

Add the types above and a second `Map` for engagement adapters with the same exact-then-wildcard lookup and a `resetEngagementAdapters()` used by the test. The publish adapter stays unchanged, so publishing cannot break when a network has no read support.

- [ ] **Step 4: Run test to verify it passes**

Run: `bunx vitest run src/lib/social/adapters/registry.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/social/adapters/
git commit -m "feat(engagement): add the engagement adapter contract"
```

---

## Task 3: Composio analytics mappings - Meta and YouTube

**Files:**
- Create: `src/lib/social/adapters/composio/engagement/meta.ts`
- Create: `src/lib/social/adapters/composio/engagement/youtube.ts`
- Create: `src/lib/social/adapters/composio/engagement/types.ts`
- Create: `src/lib/social/adapters/composio/engagement/index.ts`
- Modify: `src/lib/social/adapters/composio/tools.ts`
- Test: `src/lib/social/adapters/composio/engagement/meta.test.ts`

**Interfaces:**
- Produces: `InsightMapping { tool: string; input: (result: PublishResult) => Record<string, unknown>; metrics: (value: unknown) => MetricSnapshot }`; `INSIGHT_MAPPINGS: Record<Platform, Partial<Record<"post" | "reel" | "story" | "video" | "short", InsightMapping>>>`.

- [ ] **Step 1: Write the failing test**

```ts
// meta.test.ts
import { expect, it } from "vitest";
import { INSIGHT_MAPPINGS } from "./index"; // re-exported from meta/youtube

it("normalizes Instagram media insights", () => {
  const mapping = INSIGHT_MAPPINGS.instagram.reel!;
  expect(mapping.input({ providerPostId: "m1", publishedAt: "2026-12-01T10:00:00Z" })).toEqual({ ig_media_id: "m1", metric: "reach,likes,comments,shares,saved,views" });
  expect(mapping.metrics({ data: [
    { name: "reach", values: [{ value: 120 }] },
    { name: "likes", values: [{ value: 9 }] },
    { name: "saved", values: [{ value: 2 }] },
  ] })).toEqual({ reach: 120, likes: 9, saves: 2 });
});

it("normalizes YouTube video statistics", () => {
  const mapping = INSIGHT_MAPPINGS.youtube.video!;
  expect(mapping.metrics({ statistics: { viewCount: "100", likeCount: "7", commentCount: "2" } }))
    .toEqual({ impressions: 100, likes: 7, comments: 2 });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bunx vitest run src/lib/social/adapters/composio/engagement/meta.test.ts`
Expected: FAIL, cannot resolve `./index`.

- [ ] **Step 3: Implement**

`types.ts` holds the contract and a `numberFrom(value: unknown): number | undefined` helper that accepts numbers and numeric strings. `meta.ts` maps Facebook Page post insights and Instagram media insights (tool slugs as constants in `tools.ts` with the verify comment; no key exists here). `youtube.ts` maps video statistics. Each `metrics` function ignores unknown metric names and returns only the normalized keys. A sibling `index.ts` merges the platform tables into `INSIGHT_MAPPINGS`.

- [ ] **Step 4: Run test to verify it passes**

Run: `bunx vitest run src/lib/social/adapters/composio/engagement/meta.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/social/adapters/composio/
git commit -m "feat(engagement): map Meta and YouTube analytics"
```

---

## Task 4: Composio analytics mappings - X, Threads, LinkedIn, TikTok

**Files:**
- Create: `src/lib/social/adapters/composio/engagement/x.ts`
- Create: `src/lib/social/adapters/composio/engagement/threads.ts`
- Create: `src/lib/social/adapters/composio/engagement/linkedin.ts`
- Create: `src/lib/social/adapters/composio/engagement/tiktok.ts`
- Modify: `src/lib/social/adapters/composio/engagement/index.ts`
- Modify: `src/lib/social/adapters/composio/tools.ts`
- Test: `src/lib/social/adapters/composio/engagement/other.test.ts`

**Interfaces:**
- Produces: mappings for `x`, `threads`, `linkedin`, `tiktok` under `INSIGHT_MAPPINGS`.

- [ ] **Step 1: Write the failing test**

```ts
it("normalizes X public metrics", () => {
  expect(INSIGHT_MAPPINGS.x.post!.metrics({ data: { public_metrics: { impression_count: 50, like_count: 4, reply_count: 1, retweet_count: 2 } } }))
    .toEqual({ impressions: 50, likes: 4, comments: 1, shares: 2 });
});

it("normalizes LinkedIn share statistics", () => {
  expect(INSIGHT_MAPPINGS.linkedin.post!.metrics({ elements: [{ totalShareStatistics: { impressionCount: 80, likeCount: 3, commentCount: 1 } }] }))
    .toEqual({ impressions: 80, likes: 3, comments: 1 });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bunx vitest run src/lib/social/adapters/composio/engagement/other.test.ts`
Expected: FAIL, mappings undefined.

- [ ] **Step 3: Implement**

Map each network's documented insight payload defensively with `numberFrom`, returning only supported normalized keys. TikTok maps `like_count`/`comment_count`/`share_count`/`view_count`; Threads maps `views`/`likes`/`replies`/`reposts`. Keep tool slugs as constants with the verification comment.

- [ ] **Step 4: Run test to verify it passes**

Run: `bunx vitest run src/lib/social/adapters/composio/engagement/other.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/social/adapters/composio/
git commit -m "feat(engagement): map X, Threads, LinkedIn and TikTok analytics"
```

---

## Task 5: Composio inbox mappings

**Files:**
- Create: `src/lib/social/adapters/composio/engagement/inbox.ts`
- Modify: `src/lib/social/adapters/composio/engagement/index.ts`
- Modify: `src/lib/social/adapters/composio/tools.ts`
- Test: `src/lib/social/adapters/composio/engagement/inbox.test.ts`

**Interfaces:**
- Produces: `InboxMapping { listTool: string; replyTool: string | null; kinds: InboxKind[]; listInput: (account: { externalId: string | null }, since: string) => Record<string, unknown>; items: (value: unknown, platform: Platform) => InboxRecord[]; replyInput: (item: InboxRecord, body: string) => Record<string, unknown> }`; `INBOX_MAPPINGS: Partial<Record<Platform, InboxMapping>>`.

- [ ] **Step 1: Write the failing test**

```ts
it("maps Instagram comments and replies", () => {
  const mapping = INBOX_MAPPINGS.instagram!;
  expect(mapping.kinds).toContain("comment");
  const items = mapping.items({ data: [
    { id: "c1", text: "Great post", username: "ada", timestamp: "2026-12-01T10:00:00Z" },
    { id: "c2", text: "Thanks", username: "dr", timestamp: "2026-12-01T11:00:00Z", parent_id: "c1" },
  ] }, "instagram");
  expect(items).toEqual([
    { externalId: "c1", kind: "comment", authorName: "ada", body: "Great post", parentExternalId: null, receivedAt: "2026-12-01T10:00:00Z", permalink: null },
    expect.objectContaining({ externalId: "c2", parentExternalId: "c1" }),
  ]);
  expect(mapping.replyInput(items[0], "Thank you")).toEqual({ comment_id: "c1", message: "Thank you" });
});

it("declares no reply tool where the network cannot reply", () => {
  expect(INBOX_MAPPINGS.tiktok?.replyTool ?? null).toBeNull();
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bunx vitest run src/lib/social/adapters/composio/engagement/inbox.test.ts`
Expected: FAIL, cannot resolve `./inbox`.

- [ ] **Step 3: Implement**

One mapping per network that the Composio toolkits actually support (Instagram, Facebook, X, LinkedIn, Threads where tools exist; TikTok comments are read-only or absent). `items` converts each platform payload into the canonical `InboxRecord { externalId, kind, authorName, authorAvatar, body, permalink, parentExternalId, receivedAt }`, skipping entries without an id or timestamp. `replyTool` is null when no reply tool is known.

- [ ] **Step 4: Run test to verify it passes**

Run: `bunx vitest run src/lib/social/adapters/composio/engagement/inbox.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/social/adapters/composio/
git commit -m "feat(engagement): map comments and replies per network"
```

---

## Task 6: Analytics sync service

**Files:**
- Create: `src/lib/social/sync/analytics.ts`
- Test: `src/lib/social/sync/analytics.test.ts`

**Interfaces:**
- Consumes: Task 1 tables, Task 2 `getEngagementAdapter`, `targetMedia`-style target loading, `recordProviderCall`.
- Produces: `analyticsDue(target: { providerPostId: string | null; lastCapturedAt: string | null }, now: string, refreshHours = 6): boolean`; `bucketFor(capturedAt: string, timezone: string): string` (the local calendar day `YYYY-MM-DD`); `syncTargetAnalytics(limit?: number, deps?): Promise<{ refreshed: number; skipped: number }>`; `syncAccountFollowers(deps?): Promise<number>`; `upsertAnalytics(targetId, bucket, metrics, db?)`.

- [ ] **Step 1: Write the failing test**

```ts
import { expect, it } from "vitest";
import { analyticsDue, bucketFor } from "./analytics";

it("refreshes a published target at most every six hours", () => {
  const now = "2026-12-08T12:00:00.000Z";
  expect(analyticsDue({ providerPostId: "p1", lastCapturedAt: null }, now)).toBe(true);
  expect(analyticsDue({ providerPostId: "p1", lastCapturedAt: "2026-12-08T09:00:00.000Z" }, now)).toBe(false);
  expect(analyticsDue({ providerPostId: "p1", lastCapturedAt: "2026-12-08T05:00:00.000Z" }, now)).toBe(true);
  expect(analyticsDue({ providerPostId: null, lastCapturedAt: null }, now)).toBe(false);
});

it("buckets by the site's local day", () => {
  expect(bucketFor("2026-12-01T23:30:00Z", "Africa/Lagos")).toBe("2026-12-02");
  expect(bucketFor("2026-12-01T10:00:00Z", "America/New_York")).toBe("2026-12-01");
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bunx vitest run src/lib/social/sync/analytics.test.ts`
Expected: FAIL, cannot resolve `./analytics`.

- [ ] **Step 3: Implement**

`analyticsDue` is the pure rule above. The sync selects published targets with a provider id ordered by oldest capture, skips when no engagement adapter exists for the provider/platform, calls `analytics(result)`, upserts into `social_analytics` keyed by the **UTC date bucket**, meters the call and records failures without aborting the batch. Account followers are upserted daily into `social_account_analytics`. All side effects are injectable for tests.

- [ ] **Step 4: Run test to verify it passes**

Run: `bunx vitest run src/lib/social/sync/analytics.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/social/sync/
git commit -m "feat(engagement): sync post and account analytics"
```

---

## Task 7: Inbox sync service

**Files:**
- Create: `src/lib/social/sync/inbox.ts`
- Test: `src/lib/social/sync/inbox.test.ts`

**Interfaces:**
- Consumes: Task 1 `socialInboxItems`, Task 2 engagement adapters, Task 5 mappings.
- Produces: `syncInbox(deps?): Promise<{ fetched: number; inserted: number; updated: number }>`; `mergeInboxItem(existing: InboxRow | null, incoming: InboxRecord)` (pure) returning the values to upsert while preserving local `read`/`replied_at`/`reply_body`.

- [ ] **Step 1: Write the failing test**

```ts
import { expect, it } from "vitest";
import { mergeInboxItem } from "./inbox";

it("keeps local reply state when the platform resends an item", () => {
  const merged = mergeInboxItem(
    { external_id: "c1", read: true, replied_at: "2026-12-02T10:00:00.000Z", reply_body: "Thanks" } as never,
    { externalId: "c1", kind: "comment", authorName: "ada", body: "Great", receivedAt: "2026-12-01T10:00:00.000Z" },
  );
  expect(merged).toMatchObject({ external_id: "c1", body: "Great", read: true, reply_body: "Thanks" });
});

it("defaults a new item to unread", () => {
  expect(mergeInboxItem(null, { externalId: "c2", kind: "mention", authorName: "x", body: "hi", receivedAt: "2026-12-01T10:00:00.000Z" }))
    .toMatchObject({ external_id: "c2", read: false, replied_at: null });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bunx vitest run src/lib/social/sync/inbox.test.ts`
Expected: FAIL, cannot resolve `./inbox`.

- [ ] **Step 3: Implement**

The sync iterates connected accounts with an engagement adapter, calls `listInbox(since)` for the kinds the adapter declares, and upserts each item by `(platform, external_id)` preserving local state through `mergeInboxItem`. `since` is the newest stored `received_at` minus one day, or the start of the sync window. Failures per account are logged generically and do not abort other accounts. Inject `loadAccounts`, `listInbox` and `upsert` in deps.

- [ ] **Step 4: Run test to verify it passes**

Run: `bunx vitest run src/lib/social/sync/inbox.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/social/sync/
git commit -m "feat(engagement): sync comments and mentions into the inbox"
```

---

## Task 8: Sync cron route and provider budget guard

**Files:**
- Create: `src/lib/social/sync/budget.ts`
- Create: `src/app/api/cron/social-sync/route.ts`
- Test: `src/lib/social/sync/budget.test.ts`
- Test: `src/app/api/cron/social-sync/route.test.ts`

**Interfaces:**
- Produces: `providerBudget(calls: number, limit = 10_000): "ok" | "warn" | "stop-sync"`; `GET /api/cron/social-sync` returning `{ analytics, inbox, followers, skipped }`.

- [ ] **Step 1: Write the failing test**

```ts
import { expect, it } from "vitest";
import { providerBudget } from "./budget";

it("reserves the last fifth of the quota for publishing", () => {
  expect(providerBudget(0)).toBe("ok");
  expect(providerBudget(7999)).toBe("ok");
  expect(providerBudget(8000)).toBe("warn");
  expect(providerBudget(9500)).toBe("stop-sync");
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bunx vitest run src/lib/social/sync/budget.test.ts`
Expected: FAIL, cannot resolve `./budget`.

- [ ] **Step 3: Implement**

`providerBudget` returns `ok` below 80%, `warn` from 80% to 94%, and `stop-sync` at 95% or above. The cron route copies the `CRON_SECRET` bearer check from `src/app/api/cron/maintenance/route.ts`, reads this month's `provider_usage`, stops sync work at `stop-sync` (reporting `skipped: true`), otherwise runs analytics, follower and inbox syncs, stores `social_sync_last_run` in `app_config`, and returns the counts. The route test stubs the secret and mocks the sync services.

- [ ] **Step 4: Run tests to verify they pass**

Run: `bunx vitest run src/lib/social/sync/budget.test.ts src/app/api/cron/social-sync/route.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/social/sync/budget.ts src/lib/social/sync/budget.test.ts src/app/api/cron/social-sync/
git commit -m "feat(engagement): sync on a cron within the provider budget"
```

---

## Task 9: Analytics dashboard

**Files:**
- Create: `src/lib/social/analytics-summary.ts`
- Create: `src/app/dashboard/social/analytics/page.tsx`
- Create: `src/components/dashboard/social/analytics-charts.tsx`
- Test: `src/lib/social/analytics-summary.test.ts`

**Interfaces:**
- Produces: `engagementRate(metrics: MetricSnapshot): number | null` (`(likes + comments + shares + saves) / reach` when reach > 0, else null); `bestHours(rows: { publishedAt: string; metrics: MetricSnapshot }[], timezone: string, top = 3): { hour: number; score: number; posts: number }[]`; `topPosts(rows, limit = 5)`.

- [ ] **Step 1: Write the failing test**

```ts
import { expect, it } from "vitest";
import { bestHours, engagementRate } from "./analytics-summary";

it("computes engagement rate only with reach", () => {
  expect(engagementRate({ reach: 100, likes: 5, comments: 1, shares: 2, saves: 2 })).toBeCloseTo(0.1);
  expect(engagementRate({ likes: 5 })).toBeNull();
});

it("ranks local hours by average engagement", () => {
  const rows = [
    { publishedAt: "2026-12-01T08:00:00Z", metrics: { reach: 100, likes: 9 } },
    { publishedAt: "2026-12-02T08:30:00Z", metrics: { reach: 100, likes: 1 } },
    { publishedAt: "2026-12-01T20:00:00Z", metrics: { reach: 100, likes: 2 } },
  ];
  expect(bestHours(rows, "Africa/Lagos")[0]).toMatchObject({ hour: 9, posts: 2 });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bunx vitest run src/lib/social/analytics-summary.test.ts`
Expected: FAIL, cannot resolve `./analytics-summary`.

- [ ] **Step 3: Implement**

The helpers are pure and Luxon-based (convert `publishedAt` to the site zone before grouping by hour). The page (`requireAdmin`) loads the last 90 days of target analytics joined to posts, account follower buckets and top posts, renders stat cards plus inline SVG line/bar charts in `analytics-charts.tsx` (no chart dependency), and a "best hours" panel with a note that it is based on observed performance. Empty states explain what will appear after the first published post.

- [ ] **Step 4: Run test to verify it passes**

Run: `bunx vitest run src/lib/social/analytics-summary.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/social/analytics-summary.ts src/lib/social/analytics-summary.test.ts src/app/dashboard/social/analytics src/components/dashboard/social/analytics-charts.tsx
git commit -m "feat(engagement): add the analytics dashboard"
```

---

## Task 10: Unified inbox page

**Files:**
- Create: `src/lib/social/inbox.ts`
- Create: `src/app/dashboard/social/inbox/page.tsx`
- Create: `src/components/dashboard/social/inbox-manager.tsx`
- Modify: `src/app/dashboard/social/actions.ts` (append `markInboxRead`, `replyToInboxItem`)
- Test: `src/lib/social/inbox.test.ts`

**Interfaces:**
- Produces: `canReply(adapter: { inboxKinds(): InboxKind[]; reply?: unknown } | null, item: { kind: InboxKind; platform: Platform }): boolean`; `inboxFilter` Zod schema (`kind?`, `unread?`, `platform?`, `cursor?`); the two server actions.

- [ ] **Step 1: Write the failing test**

```ts
import { expect, it } from "vitest";
import { canReply } from "./inbox";

it("offers replies only when the adapter can reply to that kind", () => {
  const adapter = { inboxKinds: () => ["comment" as const], reply: async () => {} };
  expect(canReply(adapter, { kind: "comment", platform: "instagram" })).toBe(true);
  expect(canReply(adapter, { kind: "dm", platform: "instagram" })).toBe(false);
  expect(canReply(null, { kind: "comment", platform: "instagram" })).toBe(false);
  const readOnly = { inboxKinds: () => ["comment" as const] };
  expect(canReply(readOnly, { kind: "comment", platform: "instagram" })).toBe(false);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bunx vitest run src/lib/social/inbox.test.ts`
Expected: FAIL, cannot resolve `./inbox`.

- [ ] **Step 3: Implement**

The page (`requireAdmin`) loads inbox items with filters and cursor pagination plus reply capability per platform. The client list shows author, body, platform, kind, time, a link to the original, mark-read, and a Reply box only where `canReply` is true. `replyToInboxItem` validates the item id and body (1..2000), resolves the adapter, calls `reply`, and stores `replied_at`/`reply_body` only on success; failures return an actionable message. `markInboxRead` toggles the flag.

- [ ] **Step 4: Run test to verify it passes**

Run: `bunx vitest run src/lib/social/inbox.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/social/inbox.ts src/lib/social/inbox.test.ts src/app/dashboard/social/inbox src/components/dashboard/social/inbox-manager.tsx src/app/dashboard/social/actions.ts
git commit -m "feat(engagement): add the unified inbox with replies"
```

---

## Task 11: Webhook service and signed deliveries

**Files:**
- Create: `src/lib/social/webhooks/service.ts`
- Create: `src/lib/social/webhooks/sign.ts`
- Create: `src/lib/social/webhooks/dispatch.ts`
- Test: `src/lib/social/webhooks/sign.test.ts`
- Test: `src/lib/social/webhooks/dispatch.test.ts`

**Interfaces:**
- Produces: `WEBHOOK_EVENTS = ["post.published", "post.failed", "article.published", "inbox.message"] as const`; `WebhookEvent`; `signPayload(secret: string, timestamp: number, body: string): string` returning `v1=<hex hmac-sha256 of `${timestamp}.${body}`>`; `signatureHeader(secret, timestamp, body): string` returning `t=<timestamp>,v1=<hex>`; `enqueueEvent(event: WebhookEvent, payload: unknown, db?): Promise<number>`; `deliverDue(limit = 20, deps?): Promise<{ delivered: number; failed: number; retried: number }>`; `webhookInput` (`{ url: z.url(), events: z.array(z.enum(WEBHOOK_EVENTS)).min(1) }`).

- [ ] **Step 1: Write the failing test**

```ts
import { createHmac } from "node:crypto";
import { expect, it } from "vitest";
import { signPayload } from "./sign";

it("signs the timestamp and body together", () => {
  const body = "{\"a\":1}";
  expect(signPayload("secret", 1700000000, body)).toBe("v1=" + createHmac("sha256", "secret").update(`1700000000.${body}`).digest("hex"));
  expect(signPayload("secret", 1700000000, body)).not.toBe(signPayload("secret", 1700000001, body));
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bunx vitest run src/lib/social/webhooks/sign.test.ts`
Expected: FAIL, cannot resolve `./sign`.

- [ ] **Step 3: Implement**

`sign.ts` is the pure HMAC helper above (uses `node:crypto` `createHmac`). `service.ts` creates webhooks with a `randomToken(32)` secret encrypted through `encrypt`, lists them without the secret, and deletes them. `dispatch.ts` (`enqueueEvent`) inserts one delivery per active webhook subscribed to the event; `deliverDue` posts each pending delivery with headers `X-Studio-Event`, `X-Studio-Delivery`, `X-Studio-Signature`, a 10s timeout and retries with backoff `[1, 5, 30, 120, 360]` minutes up to five attempts, marking delivered/failed and updating the webhook's last status. The dispatch test injects a fake fetch and db and asserts the signed headers and a retry on 500.

- [ ] **Step 4: Run tests to verify they pass**

Run: `bunx vitest run src/lib/social/webhooks`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/social/webhooks
git commit -m "feat(engagement): sign and deliver webhooks with retries"
```

---

## Task 12: Webhook REST endpoints and event emission

**Files:**
- Create: `src/app/api/v1/webhooks/route.ts`
- Create: `src/app/api/v1/webhooks/[id]/route.ts`
- Modify: `src/lib/api/endpoints.ts`
- Modify: `src/lib/social/worker.ts` (emit on markPublished/markFailed)
- Modify: `src/app/dashboard/actions.ts` (emit `article.published` after a successful published save)
- Test: `src/app/api/v1/webhooks/route.test.ts`

**Interfaces:**
- Produces: `GET|POST /api/v1/webhooks` and `DELETE /api/v1/webhooks/{id}` under `webhooks:manage`.

- [ ] **Step 1: Write the failing test**

Route test following the Plan 2 pattern (real `withApiKey` via `setAuthDepsForTest`, mocked webhook service): no key → 401; `posts:read` key → 403; `webhooks:manage` key → 200 with the list shape `{ webhooks: [{ id, url, events, active }] }` (no secret); POST with an invalid URL → 400.

- [ ] **Step 2: Run test to verify it fails**

Run: `bunx vitest run src/app/api/v1/webhooks`
Expected: FAIL, cannot resolve the route.

- [ ] **Step 3: Implement**

Routes validate with `webhookInput`/uuid, audit `webhook.create`/`webhook.delete`, and never return the secret except once on creation (`{ id, secret }`). Add both endpoints to the manifest. In the worker's default `markPublished`/`markFailed`, call `enqueueEvent("post.published" | "post.failed", { postId, platform, providerPostId?, error? })` best effort (a webhook failure never changes the publish outcome). In `savePost`, after a successful published save, enqueue `article.published` with `{ articleId, slug }`. In the inbox sync's insert branch, enqueue `inbox.message` for each newly inserted item. Add a "Recent webhook deliveries" section to the Developer page listing the last 20 deliveries (event, status, attempts, time).

- [ ] **Step 4: Run test to verify it passes**

Run: `bunx vitest run src/app/api/v1/webhooks src/lib/api/openapi.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/app/api/v1/webhooks src/lib/api/endpoints.ts src/lib/social/worker.ts src/app/dashboard/actions.ts
git commit -m "feat(engagement): expose webhooks and emit studio events"
```

---

## Task 13: Failure notification email

**Files:**
- Create: `src/lib/social/notify.ts`
- Test: `src/lib/social/notify.test.ts`

**Interfaces:**
- Consumes: `sendEmail` from `src/lib/notify/send.ts`.
- Produces: `publishFailureEmail(input: { platform: Platform; title: string; error: string }): { subject: string; html: string; text: string }`; `notifyPublishFailure(input): Promise<void>` that emails the site contact address only when one is configured, never throwing.

- [ ] **Step 1: Write the failing test**

```ts
import { expect, it } from "vitest";
import { publishFailureEmail } from "./notify";

it("builds a short, escaped failure email", () => {
  const email = publishFailureEmail({ platform: "x", title: "<b>Hello</b>", error: "Token expired" });
  expect(email.subject).toContain("X");
  expect(email.html).not.toContain("<b>Hello</b>");
  expect(email.html).toContain("&lt;b&gt;Hello&lt;/b&gt;");
  expect(email.text).toContain("Token expired");
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bunx vitest run src/lib/social/notify.test.ts`
Expected: FAIL, cannot resolve `./notify`.

- [ ] **Step 3: Implement**

Escape HTML in the title and error, keep the email short (platform, post title, error, link to the calendar), and make `notifyPublishFailure` read the contact email from settings, call `sendEmail`, and swallow failures with a generic log. Call it from the worker's failure path after the target update (best effort, never blocking).

- [ ] **Step 4: Run test to verify it passes**

Run: `bunx vitest run src/lib/social/notify.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/social/notify.ts src/lib/social/notify.test.ts
git commit -m "feat(engagement): email the owner when a publish fails"
```

---

## Task 14: External history sync

**Files:**
- Modify: `src/lib/social/sync/analytics.ts`
- Create: `src/lib/social/sync/history.ts`
- Test: `src/lib/social/sync/history.test.ts`

**Interfaces:**
- Produces: `syncExternalPosts(deps?): Promise<{ fetched: number; stored: number }>`; `mergeExternalPost(existing: ExternalRow | null, incoming: ExternalRecord)` (pure).

- [ ] **Step 1: Write the failing test**

```ts
import { expect, it } from "vitest";
import { mergeExternalPost } from "./history";

it("updates metrics but keeps the first published_at", () => {
  expect(mergeExternalPost(
    { external_id: "1", published_at: "2026-12-01T10:00:00.000Z", metrics: { likes: 2 } } as never,
    { externalId: "1", platform: "x", body: "Hi", permalink: "https://x/1", publishedAt: "2026-12-01T10:00:00.000Z", metrics: { likes: 5 } },
  )).toMatchObject({ external_id: "1", published_at: "2026-12-01T10:00:00.000Z", metrics: { likes: 5 } });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bunx vitest run src/lib/social/sync/history.test.ts`
Expected: FAIL, cannot resolve `./history`.

- [ ] **Step 3: Implement**

Pull the account's published history through the engagement adapter's history mapping (add `listHistory` as an optional adapter method), upsert into `social_external_posts` by `(platform, external_id)` with `mergeExternalPost`, and run it from the sync cron after analytics. The analytics page shows external posts in a separate read-only "Published elsewhere" list so they never appear on the planning calendar.

- [ ] **Step 4: Run test to verify it passes**

Run: `bunx vitest run src/lib/social/sync/history.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/social/sync/analytics.ts src/lib/social/sync/history.ts src/lib/social/sync/history.test.ts
git commit -m "feat(engagement): pull externally published history"
```

---

## Task 15: End-to-end smoke test and notes

**Files:**
- Create: `docs/superpowers/notes/2026-12-09-measurement-engagement-smoke.md`

- [ ] **Step 1: Start a throwaway database and dev server**

Run: `POSTGRES_PASSWORD=smoke POSTGRES_PORT=55432 docker compose up -d postgres`, then `DATABASE_URL=postgres://olawole:smoke@127.0.0.1:55432/olawole bun run db:initialize` and `DATABASE_URL=... CRON_SECRET=smoke-secret bun run dev`.
Expected: migration 0011 applies; the analytics and inbox pages load for the admin.

- [ ] **Step 2: Exercise what is possible without live accounts**

Run the full suite, hit `/api/cron/social-sync` with the bearer, and confirm it returns the counts with `skipped: false` on an empty database. Create a webhook through the REST API with an API key and confirm the secret is returned once and never in the list. Insert a fake inbox row and check the inbox page filter and mark-read. Record results.

- [ ] **Step 3: Record and commit**

Write the table (check, command, result, pending owner). Pending owner includes: real analytics/comment pulls (needs connected accounts and a Composio key), replies to real comments, a live webhook consumer, and the best-time data that only real performance provides. Commit only the notes file.

```bash
git add docs/superpowers/notes/2026-12-09-measurement-engagement-smoke.md
git commit -m "docs(engagement): record the measurement smoke test"
```
