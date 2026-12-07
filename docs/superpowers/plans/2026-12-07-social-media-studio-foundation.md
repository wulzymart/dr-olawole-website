# Social Media Studio Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship a working single-admin social studio: connect the seven networks through Composio, compose once with per-platform variants, schedule on a calendar and queue, and publish reliably through a provider adapter.

**Architecture:** New studio tables in the existing Postgres schema, a client-safe platform-rules layer, a `PublishAdapter` interface with a Composio implementation, a cron worker that claims due targets atomically and retries safely, and dashboard pages for accounts, composer and calendar. The REST API, MCP server, AI tools, Hermes assistant, analytics and direct adapters are later plans that build on these interfaces.

**Tech Stack:** Next.js 16.4.6, React 19.3, TypeScript 5, Drizzle ORM 0.45.4 on PostgreSQL, Zod 4, Luxon, Vitest 5, Composio REST API, AWS S3/RustFS presigning.

**Spec:** `docs/superpowers/specs/2026-12-07-social-media-content-studio-design.md`

## Global Constraints

- Single administrator, no multi-tenancy. Every dashboard page and server action starts with `await requireAdmin()`.
- Next.js 16.4.6 has breaking changes from older conventions. Read the relevant guide in `node_modules/next/dist/docs/` before writing route or page code.
- Store timestamps in UTC. Display them in `site_settings.timezone` (default `Africa/Lagos`) with Luxon.
- Composio free plan: 10,000 tool calls per month. Every provider call increments `provider_usage`.
- Never log, return or render access tokens, refresh tokens or API keys.
- Media types and the 50 MB caps come from `src/lib/media/types.ts`. Do not add new types in this plan.
- Edit `src/lib/db/schema.ts`, then run `bun run db:generate`. Commit the generated SQL under `drizzle/`.
- Tests: `bunx vitest run <path>`. Typecheck: `bun run typecheck`. Lint: `bun run lint`. Build: `bun run build`.
- Imports use the `@/` alias. Server-only modules start with `import "server-only";` and their tests mock it: `vi.mock("server-only", () => ({}))`.
- Follow the existing dashboard patterns: server page in `src/app/dashboard/...`, client component in `src/components/dashboard/...`, server actions in the nearest `actions.ts`, UI primitives from `src/components/ui`.

## Review Focus

1. **Timezone and DST.** A post scheduled at 09:00 local must publish at 09:00 local before and after a DST transition. Pinned by the `nextSlot` DST test in Task 3.
2. **Retry after an ambiguous failure.** A timeout can hide a successful publish; retrying would post twice. Pinned by the `provider_post_id` short-circuit test in Task 12.
3. **Two workers at once.** Two cron invocations must never claim the same target. Pinned by the claim-SQL test in Task 12.
4. **Media URL lifetime.** A private or expired media URL makes the platform fail to fetch the asset. Pinned by the publish-time signing tests in Task 9.
5. **Unsupported platform/kind.** A story to YouTube or a text-only Instagram post must be rejected before it is scheduled. Pinned by the validation tests in Task 2.

---

## Task 1: Studio platform rules and limits

**Files:**
- Create: `src/lib/social/types.ts`
- Create: `src/lib/social/platforms.ts`
- Test: `src/lib/social/platforms.test.ts`

**Interfaces:**
- Produces: `PLATFORMS`, `Platform`, `TARGET_KINDS`, `TargetKind`, `PostStatus`, `TargetStatus`, `AccountStatus` from `types.ts`; `PLATFORM_LABELS`, `PLATFORM_LIMITS`, `supports(platform, kind)`, `textLimit(platform)` from `platforms.ts`. Every later task imports these.

- [ ] **Step 1: Write the failing test**

```ts
// src/lib/social/platforms.test.ts
import { describe, expect, it } from "vitest";
import { PLATFORM_LABELS, PLATFORM_LIMITS, supports, textLimit } from "./platforms";
import { PLATFORMS } from "./types";

describe("platform rules", () => {
  it("defines limits and a label for every platform", () => {
    for (const platform of PLATFORMS) {
      expect(PLATFORM_LIMITS[platform]).toBeDefined();
      expect(PLATFORM_LABELS[platform]).toBeTruthy();
    }
  });

  it("knows which platforms support stories, reels and shorts", () => {
    expect(supports("instagram", "story")).toBe(true);
    expect(supports("facebook", "story")).toBe(true);
    expect(supports("youtube", "story")).toBe(false);
    expect(supports("youtube", "short")).toBe(true);
    expect(supports("x", "thread")).toBe(true);
    expect(supports("linkedin", "story")).toBe(false);
  });

  it("uses the documented text limits", () => {
    expect(textLimit("x")).toBe(280);
    expect(textLimit("instagram")).toBe(2200);
    expect(textLimit("threads")).toBe(500);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bunx vitest run src/lib/social/platforms.test.ts`
Expected: FAIL, cannot resolve `./platforms`.

- [ ] **Step 3: Implement the types and platform table**

In `types.ts` declare `PLATFORMS = ["youtube", "facebook", "instagram", "linkedin", "tiktok", "x", "threads"] as const` and `TARGET_KINDS = ["post", "story", "reel", "short", "video", "thread", "carousel", "document"] as const`, their union types, and the status unions from the spec (`PostStatus`, `TargetStatus`, `AccountStatus`).

In `platforms.ts` define `PlatformLimits { text: number; title: number; images: number; video: boolean; kinds: TargetKind[] }` and a `PLATFORM_LIMITS` record using the spec's capability matrix: YouTube `kinds: ["video", "short"]`, images 0; Facebook `["post", "story", "reel"]`, 10 images; Instagram `["post", "story", "reel", "carousel"]`, 10; LinkedIn `["post", "carousel", "document"]`, 9; TikTok `["post", "video", "carousel"]`, 35; X `["post", "thread"]`, 4 and text 280 (Premium long posts are a later option); Threads `["post", "carousel"]`, 20 and text 500. Use the text limits from the spec (Facebook 63,206; Instagram 2,200; LinkedIn 3,000; TikTok 2,200; YouTube 5,000). `supports` is `PLATFORM_LIMITS[platform].kinds.includes(kind)`; `textLimit` reads the same table.

- [ ] **Step 4: Run test to verify it passes**

Run: `bunx vitest run src/lib/social/platforms.test.ts`
Expected: PASS, 3 tests.

- [ ] **Step 5: Commit**

```bash
git add src/lib/social/types.ts src/lib/social/platforms.ts src/lib/social/platforms.test.ts docs/superpowers/specs/2026-12-07-social-media-content-studio-design.md
git commit -m "feat(social): add platform rules and shared studio types"
```

---

## Task 2: Target content resolution, validation and thread splitting

**Files:**
- Create: `src/lib/social/content.ts`
- Test: `src/lib/social/content.test.ts`

**Interfaces:**
- Consumes: `supports`, `textLimit`, `PLATFORM_LABELS` and the types from Task 1.
- Produces: `resolveTargetContent(master: string, target: { content: string }): string`; `validateTarget(input: { platform: Platform; kind: TargetKind; text: string; media: { kind: "image" | "video" }[] }): string[]`; `splitThread(text: string, limit?: number): string[]`.

- [ ] **Step 1: Write the failing test**

```ts
// src/lib/social/content.test.ts
import { expect, it } from "vitest";
import { resolveTargetContent, splitThread, validateTarget } from "./content";

it("falls back to the master text when a target has no override", () => {
  expect(resolveTargetContent("Master", { content: "  " })).toBe("Master");
  expect(resolveTargetContent("Master", { content: " Custom " })).toBe("Custom");
});

it("rejects over-limit text and unsupported kinds", () => {
  expect(validateTarget({ platform: "x", kind: "post", text: "a".repeat(281), media: [] }))
    .toContain("X allows 280 characters; this is 281.");
  expect(validateTarget({ platform: "youtube", kind: "story", text: "hi", media: [] }))
    .toContain("YouTube does not support stories.");
});

it("requires a video for reels and shorts", () => {
  const image = { kind: "image" as const };
  expect(validateTarget({ platform: "instagram", kind: "reel", text: "hi", media: [image] }))
    .toContain("Instagram reels need a video.");
});

it("accepts a valid target", () => {
  expect(validateTarget({
    platform: "instagram", kind: "reel", text: "hi",
    media: [{ kind: "video" }],
  })).toEqual([]);
});

it("splits a thread on paragraph, sentence and word boundaries", () => {
  expect(splitThread("First paragraph.\n\nSecond paragraph that is longer.", 30))
    .toEqual(["First paragraph.", "Second paragraph that is", "longer."]);
});

it("never returns an over-limit thread part", () => {
  for (const part of splitThread("word ".repeat(100), 40)) expect(part.length).toBeLessThanOrEqual(40);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bunx vitest run src/lib/social/content.test.ts`
Expected: FAIL, cannot resolve `./content`.

- [ ] **Step 3: Implement**

`resolveTargetContent` trims the override and falls back to the trimmed master. `validateTarget` checks `supports(platform, kind)` first (message `"<Label> does not support <kind plural>."`, pluralizing with `story` → `stories` and otherwise `${kind}s`), then the text limit (`"<Label> allows N characters; this is M."`), then kind media rules: `story`, `reel`, `short` and `video` require at least one video (`"<Label> <kind>s need a video."`), and any target rejects more media than the platform limit. `splitThread` prefers paragraph breaks, then sentence ends, then words, greedily filling each part up to `limit` (default 280) and never exceeding it; empty parts are dropped.

- [ ] **Step 4: Run test to verify it passes**

Run: `bunx vitest run src/lib/social/content.test.ts`
Expected: PASS, 6 tests.

- [ ] **Step 5: Commit**

```bash
git add src/lib/social/content.ts src/lib/social/content.test.ts
git commit -m "feat(social): resolve and validate per-platform target content"
```

---

## Task 3: Studio tables and queue slot selection

**Files:**
- Modify: `src/lib/db/schema.ts`
- Create: `src/lib/social/queue.ts`
- Test: `src/lib/social/queue.test.ts`
- Generate: `drizzle/0005_*.sql` (name is produced by drizzle-kit)

**Interfaces:**
- Consumes: the types from Task 1, `isoTimestamp` and the timestamp helpers already in `schema.ts`.
- Produces: exported Drizzle tables `socialAccounts`, `socialPosts`, `socialPostTargets`, `socialPostMedia`, `socialScheduleSlots`, `providerUsage`; `nextSlot(slots: Slot[], occupied: Occupied[], from: DateTime, platform: Platform, accountId: string | null): string | null` returning a UTC ISO string; and the `slotInput` / `slotsInput` Zod schemas.

- [ ] **Step 1: Write the failing test**

```ts
// src/lib/social/queue.test.ts
import { DateTime } from "luxon";
import { expect, it } from "vitest";
import { nextSlot, slotsInput, type Slot } from "./queue";

const weekly: Slot[] = [{ weekday: 3, time: "09:00", platform: null, accountId: null, capacity: 1, active: true }];

it("picks the next matching weekly slot in local time", () => {
  const from = DateTime.fromISO("2026-12-07T10:00", { zone: "Africa/Lagos" }); // Monday
  expect(nextSlot(weekly, [], from, "x", null)).toBe("2026-12-09T08:00:00Z"); // Wed 09:00 WAT
});

it("keeps 09:00 local across a DST change", () => {
  const summer = nextSlot(weekly, [], DateTime.fromISO("2026-09-30T10:00", { zone: "America/New_York" }), "x", null);
  const winter = nextSlot(weekly, [], DateTime.fromISO("2026-10-29T00:00", { zone: "America/New_York" }), "x", null);
  expect(summer).toBe("2026-10-07T13:00:00Z"); // 09:00 EDT
  expect(winter).toBe("2026-11-04T14:00:00Z"); // 09:00 EST
});

it("skips inactive slots, wrong platforms and full slots", () => {
  const slots: Slot[] = [
    { weekday: 3, time: "09:00", platform: "instagram", accountId: null, capacity: 1, active: true },
    { weekday: 3, time: "10:00", platform: null, accountId: null, capacity: 1, active: false },
    { weekday: 3, time: "11:00", platform: null, accountId: null, capacity: 1, active: true },
  ];
  const from = DateTime.fromISO("2026-12-07T10:00", { zone: "Africa/Lagos" });
  const occupied = [{ at: "2026-12-09T10:00:00Z", platform: "x" as const, accountId: null }]; // Wed 11:00 WAT
  expect(nextSlot(slots, occupied, from, "x", null)).toBe("2026-12-16T10:00:00Z");
});

it("validates queue slots", () => {
  expect(slotsInput.safeParse([{ weekday: 9, time: "09:00", capacity: 1 }]).success).toBe(false);
  expect(slotsInput.safeParse([{ weekday: 3, time: "09:00", capacity: 1 }]).success).toBe(true);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bunx vitest run src/lib/social/queue.test.ts`
Expected: FAIL, cannot resolve `./queue`.

- [ ] **Step 3: Add the tables to `schema.ts`**

Add these Drizzle tables following the file's existing style (snake_case columns, `createdAt()`/`updatedAt()` helpers, check constraints for every status union):

- `social_accounts`: `id uuid pk defaultRandom`, `platform`, `provider` ('composio'|'direct'), `connected_account_id`, `external_id`, `display_name` default '', `username`, `avatar_url`, `status` default 'connected', `capabilities jsonb` default `{}`, `access_token_ciphertext`, `refresh_token_ciphertext`, `token_expires_at isoTimestamp`, `metadata jsonb` default `{}`, timestamps, unique `(provider, connected_account_id)`.
- `social_posts`: `id`, `title` default '', `body` default '', `link_url`, `status` default 'draft', `scheduled_at isoTimestamp`, `timezone` default 'Africa/Lagos', `article_id uuid references posts(id) on delete set null`, `source` default 'dashboard', `tags text[]` default `'{}'`, `idempotency_key text unique`, `recycle_every_days int`, `recycled_from uuid references social_posts(id) on delete set null`, `metadata jsonb` default `{}`, timestamps, index `(status, scheduled_at)`.
- `social_post_targets`: `id`, `post_id` cascade, `account_id` set null, `platform`, `kind`, `content` default '', `title`, `options jsonb` default `{}`, `status` default 'draft', `scheduled_at isoTimestamp`, `provider`, `provider_post_id`, `provider_url`, `error`, `attempts int` default 0, `next_attempt_at isoTimestamp`, `published_at isoTimestamp`, timestamps, unique `(post_id, account_id, kind)`, index `(status, next_attempt_at)`.
- `social_post_media`: `id`, `post_id` cascade, `media_id` references media on delete restrict, `position smallint` default 0, `alt` default '', unique `(post_id, media_id)`.
- `social_schedule_slots`: `id`, `weekday smallint` check 1..7, `time time`, `platform`, `account_id` set null, `capacity smallint` default 1 check > 0, `active boolean` default true.
- `provider_usage`: `provider text`, `period_start date`, `calls int` default 0, primary key `(provider, period_start)`.

Mirror the status unions as check constraints (post: idea, draft, ready, scheduled, publishing, published, partially_published, failed, cancelled; target: draft, scheduled, publishing, published, failed, skipped, cancelled; account: connected, expired, error, disabled; source: dashboard, api, mcp, article, assistant, rss; provider: composio, direct).

- [ ] **Step 4: Implement `queue.ts`**

Export `Slot`, `Occupied`, `slotInput`, `slotsInput` and `nextSlot`. `slotInput` is `z.object({ weekday: z.number().int().min(1).max(7), time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/), platform: z.enum(PLATFORMS).nullable().default(null), accountId: z.uuid().nullable().default(null), capacity: z.number().int().min(1).max(10).default(1), active: z.boolean().default(true) })`; `slotsInput` is `z.array(slotInput).max(50)`. Use Luxon for `nextSlot`: for each active slot matching the platform/account filters, walk the next 8 weeks from `from`, build the local date at the slot time in the site timezone, skip times before `from`, count `occupied` entries matching that exact instant and slot capacity, and return the first free one as `toUTC().toISO({ suppressMilliseconds: true })`. Return `null` when no slot matches. `occupied.at` is compared as instants, not strings.

- [ ] **Step 5: Generate and apply the migration**

Run: `bun run db:generate`
Expected: a new SQL file under `drizzle/` containing the six tables. Review it, then apply it locally with `bun run db:initialize`.

- [ ] **Step 6: Run tests and typecheck**

Run: `bunx vitest run src/lib/social/queue.test.ts`
Expected: PASS, 4 tests.
Run: `bun run typecheck`
Expected: no errors.

- [ ] **Step 7: Commit**

```bash
git add src/lib/db/schema.ts src/lib/social/queue.ts src/lib/social/queue.test.ts drizzle/
git commit -m "feat(social): add studio tables and queue slot selection"
```

---

## Task 4: Publish adapter contract and registry

**Files:**
- Create: `src/lib/social/adapters/types.ts`
- Create: `src/lib/social/adapters/registry.ts`
- Test: `src/lib/social/adapters/registry.test.ts`

**Interfaces:**
- Consumes: Task 1 types.
- Produces: `PublishMedia`, `PublishInput`, `PublishResult`, `PublishAdapter` from `types.ts`; `registerAdapter(key: string, adapter: PublishAdapter)`, `getAdapter(provider: "composio" | "direct", platform: Platform): PublishAdapter`, `resetAdapters()` from `registry.ts`.

- [ ] **Step 1: Write the failing test**

```ts
// src/lib/social/adapters/registry.test.ts
import { beforeEach, expect, it } from "vitest";
import { getAdapter, registerAdapter, resetAdapters } from "./registry";
import type { PublishAdapter } from "./types";

const adapter: PublishAdapter = {
  provider: "composio",
  supports: () => true,
  publish: async () => ({ providerPostId: "1", publishedAt: "2026-12-07T10:00:00.000Z" }),
};

beforeEach(resetAdapters);

it("prefers a platform-specific adapter over the provider wildcard", () => {
  registerAdapter("composio:*", adapter);
  expect(getAdapter("composio", "x")).toBe(adapter);
  const direct = { ...adapter, provider: "direct" as const };
  registerAdapter("direct:x", direct);
  expect(getAdapter("direct", "x")).toBe(direct);
});

it("throws a clear error when nothing is registered", () => {
  expect(() => getAdapter("direct", "youtube")).toThrow("No publish adapter registered for direct:youtube.");
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bunx vitest run src/lib/social/adapters/registry.test.ts`
Expected: FAIL, cannot resolve `./registry`.

- [ ] **Step 3: Implement the contract and registry**

`types.ts` defines the interfaces exactly as in the spec (`PublishInput` carries `targetId`, `platform`, `kind`, `text`, `title?`, `options`, `media`, `account`; `PublishAdapter` has `provider`, `supports`, `publish`). `registry.ts` keeps a module-level `Map<string, PublishAdapter>`; `getAdapter` checks `${provider}:${platform}` then `${provider}:*`, and throws `No publish adapter registered for ${provider}:${platform}.` when neither exists.

- [ ] **Step 4: Run test to verify it passes**

Run: `bunx vitest run src/lib/social/adapters/registry.test.ts`
Expected: PASS, 2 tests.

- [ ] **Step 5: Commit**

```bash
git add src/lib/social/adapters/
git commit -m "feat(social): add publish adapter contract and registry"
```

---

## Task 5: Composio HTTP client and provider usage metering

**Files:**
- Create: `src/lib/social/adapters/composio/client.ts`
- Create: `src/lib/social/adapters/composio/usage.ts`
- Test: `src/lib/social/adapters/composio/client.test.ts`
- Test: `src/lib/social/adapters/composio/usage.test.ts`

**Interfaces:**
- Consumes: `getSecret` from `@/lib/secrets`, `getDb` from `@/lib/db`, `providerUsage` from Task 3.
- Produces: `ComposioError` (with `status` and `retryable`), `composioRequest<T>(path: string, init?: RequestInit): Promise<T>`, `recordProviderCall(provider: string, calls?: number, deps?: { db?: unknown; now?: Date }): Promise<void>`, `usagePeriod(date: Date): string` (`YYYY-MM-01`).

- [ ] **Step 1: Write the failing tests**

```ts
// src/lib/social/adapters/composio/client.test.ts
import { afterEach, expect, it, vi } from "vitest";
import { composioRequest, ComposioError } from "./client";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/secrets", () => ({ getSecret: async () => "fixture-key" }));

afterEach(() => vi.unstubAllGlobals());

it("calls Composio with the x-api-key header", async () => {
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    expect(url).toBe("https://backend.composio.dev/api/v3.1/tools");
    expect(new Headers(init.headers).get("x-api-key")).toBe("fixture-key");
    return Response.json({ items: [] });
  }));
  await expect(composioRequest("/tools")).resolves.toEqual({ items: [] });
});

it("maps auth, rate-limit and server failures", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 401 })));
  await expect(composioRequest("/tools")).rejects.toMatchObject({ status: 401, retryable: false });
  vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 429 })));
  await expect(composioRequest("/tools")).rejects.toMatchObject({ status: 429, retryable: true });
  vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 503 })));
  await expect(composioRequest("/tools")).rejects.toBeInstanceOf(ComposioError);
});

it("rejects a missing API key with an actionable message", async () => {
  vi.resetModules();
  vi.doMock("@/lib/secrets", () => ({ getSecret: async () => null }));
  const { composioRequest } = await import("./client");
  await expect(composioRequest("/tools")).rejects.toMatchObject({ status: 503 });
});
```

```ts
// src/lib/social/adapters/composio/usage.test.ts
import { expect, it } from "vitest";
import { recordProviderCall, usagePeriod } from "./usage";

it("uses the first day of the month as the period", () => {
  expect(usagePeriod(new Date("2026-12-07T10:00:00Z"))).toBe("2026-12-01");
});

it("adds calls to the month's counter", async () => {
  const rows: Record<string, unknown>[] = [];
  const db = { insert: () => ({ values: (row: Record<string, unknown>) => ({ onConflictDoUpdate: async (options: Record<string, unknown>) => { rows.push(row, options); } }) }) };
  await recordProviderCall("composio", 2, { db: db as never, now: new Date("2026-12-07T10:00:00Z") });
  expect(rows[0]).toMatchObject({ provider: "composio", period_start: "2026-12-01", calls: 2 });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `bunx vitest run src/lib/social/adapters/composio`
Expected: FAIL, cannot resolve `./client` and `./usage`.

- [ ] **Step 3: Implement**

`client.ts`: read the key with `getSecret("composio_api_key")`; if missing throw `ComposioError("Composio is not configured. Add your API key in the studio accounts page.", 503, false)`. Base URL `process.env.COMPOSIO_BASE_URL ?? "https://backend.composio.dev/api/v3.1"`. Send `x-api-key`, `Content-Type: application/json`, `AbortSignal.timeout(30_000)`, no-store. Map `401/403` to non-retryable, `429` and `5xx` to retryable, network errors to retryable 502. Parse the JSON body; on a non-2xx throw `ComposioError` with the provider message when present.

`usage.ts`: `usagePeriod` returns the ISO date of the first of the month; `recordProviderCall` upserts `provider_usage` with `calls: sql\`${providerUsage.calls} + ${calls}\``.

- [ ] **Step 4: Run tests to verify they pass**

Run: `bunx vitest run src/lib/social/adapters/composio`
Expected: PASS, 5 tests.

- [ ] **Step 5: Commit**

```bash
git add src/lib/social/adapters/composio/
git commit -m "feat(social): add Composio client and provider usage metering"
```

---

## Task 6: Composio adapter core and Meta mappings (Facebook, Instagram)

**Files:**
- Create: `src/lib/social/adapters/composio/tools.ts`
- Create: `src/lib/social/adapters/composio/mappings/types.ts`
- Create: `src/lib/social/adapters/composio/mappings/facebook.ts`
- Create: `src/lib/social/adapters/composio/mappings/instagram.ts`
- Create: `src/lib/social/adapters/composio/mappings/index.ts`
- Test: `src/lib/social/adapters/composio/mappings/meta.test.ts`

**Interfaces:**
- Consumes: Task 4 `PublishInput`/`PublishResult`, Task 5 `composioRequest`.
- Produces: `PublishStep { tool: string; input: (post: PublishInput, prior: unknown[]) => Record<string, unknown> }`, `PublishMapping { steps: PublishStep[]; result: (outputs: unknown[]) => PublishResult }`, `MAPPINGS: Record<Platform, Partial<Record<TargetKind, PublishMapping>>>`, `COMPOSIO_TOOLS`.

- [ ] **Step 1: Pin the real tool slugs**

With a Composio key in the environment, run:

```bash
curl -s -H "x-api-key: $COMPOSIO_API_KEY" \
  "https://backend.composio.dev/api/v3.1/tools?toolkits=instagram&limit=500" | jq -r '.items[].slug'
```

Repeat for `facebook`, `x`, `threads`, `linkedin`, `youtube`, `tiktok`. Record the chosen slugs in `tools.ts` with a comment stating the date they were verified. The payload shapes below are the contract our mappings must produce; the slugs are configuration.

- [ ] **Step 2: Write the failing test**

```ts
// src/lib/social/adapters/composio/mappings/meta.test.ts
import { expect, it } from "vitest";
import { MAPPINGS } from "./index";
import { COMPOSIO_TOOLS } from "../tools";

const reel = {
  targetId: "t1", platform: "instagram" as const, kind: "reel" as const, text: "Hello", options: {},
  media: [{ id: "m1", url: "https://media.example/video.mp4", type: "video/mp4", alt: "" }],
  account: { provider: "composio" as const, connectedAccountId: "ca-1", externalId: "ig-1" },
};

it("maps an Instagram reel to a container then a publish", () => {
  const mapping = MAPPINGS.instagram.reel!;
  expect(mapping.steps.map((step) => step.tool))
    .toEqual([COMPOSIO_TOOLS.instagram.createContainer, COMPOSIO_TOOLS.instagram.publish]);
  expect(mapping.steps[0].input(reel, [])).toEqual({
    ig_user_id: "ig-1", media_type: "REELS", video_url: "https://media.example/video.mp4", caption: "Hello",
  });
  expect(mapping.steps[1].input(reel, [{ id: "container-9" }])).toEqual({ ig_user_id: "ig-1", creation_id: "container-9" });
  expect(mapping.result([{ id: "container-9" }, { id: "media-7" }]))
    .toEqual({ providerPostId: "media-7", publishedAt: expect.any(String) });
});

it("maps a Facebook page post to one tool", () => {
  const post = { ...reel, platform: "facebook" as const, kind: "post" as const, media: [] };
  const mapping = MAPPINGS.facebook.post!;
  expect(mapping.steps.map((step) => step.tool)).toEqual([COMPOSIO_TOOLS.facebook.createPost]);
  expect(mapping.steps[0].input(post, [])).toEqual({ page_id: "ig-1", message: "Hello" });
  expect(mapping.result([{ id: "123_456" }])).toEqual({ providerPostId: "123_456", publishedAt: expect.any(String) });
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `bunx vitest run src/lib/social/adapters/composio/mappings/meta.test.ts`
Expected: FAIL, cannot resolve `./index`.

- [ ] **Step 4: Implement the mapping core and Meta mappings**

`mappings/types.ts` holds `PublishStep` and `PublishMapping`. `tools.ts` holds `COMPOSIO_TOOLS` grouped by platform and kind. Facebook mappings: `post` (text/photo via `createPost`, include `link` when `options.link`), `story` (photo story), `reel` (video). Instagram mappings: `post`, `story`, `reel`, `carousel`; each is `createContainer` then `publish`, with `media_type` `REELS`/`STORIES`/`CAROUSEL` or omitted for a single feed item, and `ig_user_id` from `account.externalId`. `result` reads the last output's `id` as `providerPostId` and stamps `publishedAt` with `new Date().toISOString()`. `index.ts` assembles `MAPPINGS` from the platform files (empty objects for platforms not yet written).

- [ ] **Step 5: Run test to verify it passes**

Run: `bunx vitest run src/lib/social/adapters/composio/mappings/meta.test.ts`
Expected: PASS, 2 tests.

- [ ] **Step 6: Commit**

```bash
git add src/lib/social/adapters/composio/
git commit -m "feat(social): map Facebook and Instagram publishing to Composio tools"
```

---

## Task 7: Composio mappings for X, Threads and LinkedIn

**Files:**
- Create: `src/lib/social/adapters/composio/mappings/x.ts`
- Create: `src/lib/social/adapters/composio/mappings/threads.ts`
- Create: `src/lib/social/adapters/composio/mappings/linkedin.ts`
- Modify: `src/lib/social/adapters/composio/mappings/index.ts`
- Modify: `src/lib/social/adapters/composio/tools.ts`
- Test: `src/lib/social/adapters/composio/mappings/text.test.ts`

**Interfaces:**
- Consumes: `PublishMapping` and `COMPOSIO_TOOLS` from Task 6; `splitThread` from Task 2.
- Produces: mappings for `x`: `post`, `thread`; `threads`: `post`, `carousel`; `linkedin`: `post`, `carousel`.

- [ ] **Step 1: Write the failing test**

```ts
// src/lib/social/adapters/composio/mappings/text.test.ts
import { expect, it } from "vitest";
import { MAPPINGS } from "./index";
import { COMPOSIO_TOOLS } from "../tools";

const base = {
  targetId: "t1", text: "Short post", options: {},
  media: [{ id: "m1", url: "https://media.example/a.jpg", type: "image/jpeg", alt: "Alt" }],
  account: { provider: "composio" as const, connectedAccountId: "ca-1", externalId: "acct-1" },
};

it("maps a single X post with media", () => {
  const mapping = MAPPINGS.x.post!;
  expect(mapping.steps.map((step) => step.tool)).toEqual([COMPOSIO_TOOLS.x.createPost]);
  expect(mapping.steps[0].input({ ...base, platform: "x", kind: "post" }, []))
    .toEqual({ text: "Short post", media_urls: ["https://media.example/a.jpg"], alt_text: ["Alt"] });
});

it("maps a thread as one step per split part", () => {
  const mapping = MAPPINGS.x.thread!;
  const long = { ...base, platform: "x" as const, kind: "thread" as const, text: "a ".repeat(200), media: [] };
  expect(mapping.steps.length).toBeGreaterThan(1);
  for (const step of mapping.steps) expect((step.input(long, []) as { text: string }).text.length).toBeLessThanOrEqual(280);
});

it("maps a LinkedIn post", () => {
  const mapping = MAPPINGS.linkedin.post!;
  expect(mapping.steps.map((step) => step.tool)).toEqual([COMPOSIO_TOOLS.linkedin.createPost]);
  expect(mapping.steps[0].input({ ...base, platform: "linkedin", kind: "post" }, []))
    .toEqual({ author: "acct-1", commentary: "Short post" });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bunx vitest run src/lib/social/adapters/composio/mappings/text.test.ts`
Expected: FAIL, `MAPPINGS.x.post` is undefined.

- [ ] **Step 3: Implement**

Publish the real slugs in `tools.ts` first (from Task 6's listing). X `post` is one tool with text and media; X `thread` expands `splitThread(text)` into one step per part, where each step after the first replies to the previous output's id (read `prior.at(-1)`). Threads mappings are single-step posts/carousels with media URLs. LinkedIn `post` sends `author` (the URN from `account.externalId`), `commentary` and media; `carousel`/`document` maps to the document tool. Keep each file small and let `result` default to the shared helper unless a platform returns a different shape.

- [ ] **Step 4: Run test to verify it passes**

Run: `bunx vitest run src/lib/social/adapters/composio/mappings/text.test.ts`
Expected: PASS, 3 tests.

- [ ] **Step 5: Commit**

```bash
git add src/lib/social/adapters/composio/
git commit -m "feat(social): map X, Threads and LinkedIn publishing"
```

---

## Task 8: Composio mappings for YouTube and TikTok

**Files:**
- Create: `src/lib/social/adapters/composio/mappings/youtube.ts`
- Create: `src/lib/social/adapters/composio/mappings/tiktok.ts`
- Modify: `src/lib/social/adapters/composio/mappings/index.ts`
- Modify: `src/lib/social/adapters/composio/tools.ts`
- Test: `src/lib/social/adapters/composio/mappings/video.test.ts`

**Interfaces:**
- Consumes: the mapping contract from Task 6.
- Produces: mappings for `youtube`: `video`, `short`; `tiktok`: `video`, `post`, `carousel`.

- [ ] **Step 1: Write the failing test**

```ts
// src/lib/social/adapters/composio/mappings/video.test.ts
import { expect, it } from "vitest";
import { MAPPINGS } from "./index";

const video = {
  targetId: "t1", text: "Description", title: "My title", options: { privacy: "public" },
  media: [{ id: "m1", url: "https://media.example/v.mp4", type: "video/mp4", alt: "" }],
  account: { provider: "composio" as const, connectedAccountId: "ca-1", externalId: "yt-1" },
};

it("maps a YouTube video with its metadata", () => {
  const step = MAPPINGS.youtube.video!.steps[0];
  expect(step.input({ ...video, platform: "youtube", kind: "video" }, [])).toEqual({
    title: "My title", description: "Description", video_url: "https://media.example/v.mp4",
    privacy_status: "public",
  });
});

it("rejects a YouTube mapping without a video", () => {
  expect(() => MAPPINGS.youtube.video!.steps[0].input(
    { ...video, platform: "youtube", kind: "video", media: [] }, [],
  )).toThrow("YouTube needs a video.");
});

it("maps a TikTok video", () => {
  expect(MAPPINGS.tiktok.video!.steps[0].input({ ...video, platform: "tiktok", kind: "video" }, []))
    .toMatchObject({ video_url: "https://media.example/v.mp4" });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bunx vitest run src/lib/social/adapters/composio/mappings/video.test.ts`
Expected: FAIL, `MAPPINGS.youtube.video` is undefined.

- [ ] **Step 3: Implement**

YouTube uses one upload step with `title` (default the first 100 characters of the text), `description`, `video_url`, `privacy_status` from `options.privacy ?? "private"` (safe default), and tags from `options.tags`. Shorts use the same upload with `#Shorts` handling left to the platform. TikTok `video` uploads the video with `title`, `privacy_level` from options (default `SELF_ONLY` until the app is audited), and disabled-comment/duet/stitch flags from options; `post` and `carousel` use the photo tool with image URLs. Throw `"YouTube needs a video."` when media has no video.

- [ ] **Step 4: Run test to verify it passes**

Run: `bunx vitest run src/lib/social/adapters/composio/mappings/video.test.ts`
Expected: PASS, 3 tests.

- [ ] **Step 5: Commit**

```bash
git add src/lib/social/adapters/composio/
git commit -m "feat(social): map YouTube and TikTok publishing"
```

---

## Task 9: Publish media resolution

**Files:**
- Modify: `src/lib/media/storage.ts`
- Create: `src/lib/social/media.ts`
- Test: `src/lib/social/media.test.ts`

**Interfaces:**
- Consumes: the `media` table, `createObjectStorage` from `@/lib/storage/s3`.
- Produces: `signedEditorialMediaUrl(id: string, expiresIn?: number): Promise<string>` in `media/storage.ts`; `resolvePublishMedia(rows: MediaRow[], options?: { publicOrigin?: string; sign?: (id: string) => Promise<string> }): Promise<PublishMedia[]>` and `targetMedia(mediaIds: string[]): Promise<PublishMedia[]>` in `social/media.ts`.

- [ ] **Step 1: Write the failing test**

```ts
// src/lib/social/media.test.ts
import { expect, it } from "vitest";
import { resolvePublishMedia } from "./media";

const row = { id: "m1", content_type: "video/mp4", alt: "A clip", completed_at: "2026-12-07T10:00:00.000Z" };

it("uses the public media origin when configured", async () => {
  await expect(resolvePublishMedia([row as never], { publicOrigin: "https://cdn.example" }))
    .resolves.toEqual([{ id: "m1", url: "https://cdn.example/media/m1", type: "video/mp4", alt: "A clip" }]);
});

it("signs a short-lived URL at publish time otherwise", async () => {
  const signed = await resolvePublishMedia([row as never], { sign: async (id) => `https://s3.example/${id}?sig=x` });
  expect(signed[0].url).toBe("https://s3.example/m1?sig=x");
});

it("rejects incomplete media", async () => {
  await expect(resolvePublishMedia([{ ...row, completed_at: null } as never], { publicOrigin: "https://cdn.example" }))
    .rejects.toThrow("Media m1 is not ready.");
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bunx vitest run src/lib/social/media.test.ts`
Expected: FAIL, cannot resolve `./media`.

- [ ] **Step 3: Implement**

In `media/storage.ts`, add `signedEditorialMediaUrl`: load the completed media row, build a `GetObjectCommand` for its object key with the stored content type, and return `getSignedUrl(client, command, { expiresIn })` from `@aws-sdk/s3-request-presigner` (already a dependency). In `social/media.ts`, `resolvePublishMedia` maps rows to `{ id, url, type, alt }`, throwing `Media <id> is not ready.` when `completed_at` is null, choosing `${publicOrigin}/media/${id}` when a public origin is given and `options.sign` otherwise. `targetMedia(ids)` loads the rows with `inArray` and calls it with `publicOrigin: process.env.MEDIA_PUBLIC_ORIGIN` and `sign: signedEditorialMediaUrl`.

- [ ] **Step 4: Run test to verify it passes**

Run: `bunx vitest run src/lib/social/media.test.ts`
Expected: PASS, 3 tests.

- [ ] **Step 5: Commit**

```bash
git add src/lib/media/storage.ts src/lib/social/media.ts src/lib/social/media.test.ts
git commit -m "feat(social): resolve media to public or short-lived signed URLs at publish time"
```

---

## Task 10: Publish failure classification and post status

**Files:**
- Create: `src/lib/social/publish-state.ts`
- Test: `src/lib/social/publish-state.test.ts`

**Interfaces:**
- Produces: `type PublishFailure = { status?: number; retryable?: boolean; message: string }`; `classifyFailure(error: unknown): "auth" | "validation" | "rate_limit" | "network" | "server" | "unknown"`; `retryDecision(error: PublishFailure, attempts: number, now: Date): { action: "retry"; at: string } | { action: "fail"; accountExpired?: boolean }`; `postStatus(targets: { status: TargetStatus }[]): PostStatus`.

- [ ] **Step 1: Write the failing test**

```ts
// src/lib/social/publish-state.test.ts
import { expect, it } from "vitest";
import { classifyFailure, postStatus, retryDecision } from "./publish-state";

it("never retries auth or validation failures", () => {
  expect(retryDecision({ status: 401, message: "expired" }, 1, new Date("2026-12-07T10:00:00Z")))
    .toEqual({ action: "fail", accountExpired: true });
  expect(retryDecision({ status: 422, message: "bad media" }, 1, new Date("2026-12-07T10:00:00Z")))
    .toEqual({ action: "fail" });
});

it("backs off rate limits and gives up after five attempts", () => {
  const now = new Date("2026-12-07T10:00:00Z");
  expect(retryDecision({ status: 429, message: "slow down" }, 1, now))
    .toEqual({ action: "retry", at: "2026-12-07T10:01:00.000Z" });
  expect(retryDecision({ status: 429, message: "slow down" }, 2, now))
    .toEqual({ action: "retry", at: "2026-12-07T10:05:00.000Z" });
  expect(retryDecision({ status: 429, message: "slow down" }, 5, now)).toEqual({ action: "fail" });
});

it("classifies errors", () => {
  expect(classifyFailure({ status: 401 })).toBe("auth");
  expect(classifyFailure({ status: 429 })).toBe("rate_limit");
  expect(classifyFailure({ status: 500 })).toBe("server");
  expect(classifyFailure(new TypeError("fetch failed"))).toBe("network");
  expect(classifyFailure({ status: 400 })).toBe("validation");
});

it("derives the master status", () => {
  expect(postStatus([])).toBe("draft");
  expect(postStatus([{ status: "published" }, { status: "published" }])).toBe("published");
  expect(postStatus([{ status: "published" }, { status: "failed" }])).toBe("partially_published");
  expect(postStatus([{ status: "failed" }])).toBe("failed");
  expect(postStatus([{ status: "published" }, { status: "scheduled" }])).toBe("scheduled");
  expect(postStatus([{ status: "published" }, { status: "publishing" }])).toBe("publishing");
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bunx vitest run src/lib/social/publish-state.test.ts`
Expected: FAIL, cannot resolve `./publish-state`.

- [ ] **Step 3: Implement**

Backoff is `[1, 5, 30, 120, 360]` minutes indexed by `attempts - 1`; attempts `>= 5` fails. Auth failures return `{ action: "fail", accountExpired: true }`; validation and unknown non-retryable failures fail; rate-limit, network and server errors retry. `postStatus` ignores `cancelled`/`skipped` targets, returns `draft` when nothing else remains, `publishing` when any remaining target is publishing, `scheduled` when any is scheduled, `published` when all remaining are published, `partially_published` when there is at least one published and one failed, and `failed` when all remaining are failed.

- [ ] **Step 4: Run test to verify it passes**

Run: `bunx vitest run src/lib/social/publish-state.test.ts`
Expected: PASS, 4 tests.

- [ ] **Step 5: Commit**

```bash
git add src/lib/social/publish-state.ts src/lib/social/publish-state.test.ts
git commit -m "feat(social): classify publish failures and derive post status"
```

---

## Task 11: Post input schemas and account resolution

**Files:**
- Create: `src/lib/social/inputs.ts`
- Test: `src/lib/social/inputs.test.ts`

**Interfaces:**
- Consumes: Task 1 types, Task 2 validation, Task 3 tables.
- Produces: `targetInput`, `postInput`, `postPatchInput` Zod schemas and their inferred types; `resolveTargetAccounts(targets: TargetInput[], accounts: { id: string; platform: Platform }[]): (TargetInput & { accountId: string })[]`.

- [ ] **Step 1: Write the failing test**

```ts
// src/lib/social/inputs.test.ts
import { expect, it } from "vitest";
import { postInput, resolveTargetAccounts } from "./inputs";

const base = { title: "", body: "Hello", targets: [{ platform: "x" as const, kind: "post" as const }] };

it("parses a minimal post", () => {
  expect(postInput.parse(base).targets).toHaveLength(1);
});

it("rejects a post with no targets", () => {
  expect(() => postInput.parse({ ...base, targets: [] })).toThrow();
});

it("fills the only account for a platform", () => {
  expect(resolveTargetAccounts([{ platform: "x", kind: "post" }], [{ id: "a1", platform: "x" }])[0].accountId).toBe("a1");
});

it("requires an account when a platform has several", () => {
  expect(() => resolveTargetAccounts([{ platform: "x", kind: "post" }],
    [{ id: "a1", platform: "x" }, { id: "a2", platform: "x" }])).toThrow("Choose an account for X.");
});

it("rejects an account that is not on the target platform", () => {
  expect(() => resolveTargetAccounts([{ platform: "x", kind: "post", accountId: "a1" }],
    [{ id: "a1", platform: "linkedin" }])).toThrow("The chosen account is not on X.");
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bunx vitest run src/lib/social/inputs.test.ts`
Expected: FAIL, cannot resolve `./inputs`.

- [ ] **Step 3: Implement**

`targetInput = z.object({ platform: z.enum(PLATFORMS), kind: z.enum(TARGET_KINDS), accountId: z.uuid().optional(), content: z.string().max(63_206).default(""), title: z.string().max(300).optional(), mediaIds: z.array(z.uuid()).max(35).default([]), options: z.record(z.string(), z.unknown()).default({}) })`. `postInput` adds `title` (default ""), `body` (default ""), `linkUrl` (URL or null), `scheduledAt` (ISO datetime or null), `tags` (default `[]`) and `targets: z.array(targetInput).min(1)`. `postPatchInput` is `postInput.partial()` with `targets` optional. `resolveTargetAccounts` throws the exact messages in the test using `PLATFORM_LABELS`.

- [ ] **Step 4: Run test to verify it passes**

Run: `bunx vitest run src/lib/social/inputs.test.ts`
Expected: PASS, 5 tests.

- [ ] **Step 5: Commit**

```bash
git add src/lib/social/inputs.ts src/lib/social/inputs.test.ts
git commit -m "feat(social): validate post inputs and resolve target accounts"
```

---

## Task 12: Worker: claim, publish, retry, recovery and cron route

**Files:**
- Create: `src/lib/social/posts.ts`
- Create: `src/lib/social/worker.ts`
- Create: `src/app/api/cron/social/route.ts`
- Test: `src/lib/social/worker.test.ts`
- Test: `src/app/api/cron/social/route.test.ts`

**Interfaces:**
- Consumes: Tasks 4, 5, 9, 10, 11.
- Produces: `claimDueTargetsSql(limit: number): SQL`; `runWorker(deps?: Partial<WorkerDeps>): Promise<{ claimed: number; published: number; retried: number; failed: number }>`; `createPost`, `updatePost`, `cancelPost`, `listPosts`, `getPost`, `recomputePostStatus`, `enqueueTargets` in `posts.ts`; `GET` in the cron route.

- [ ] **Step 1: Write the failing tests**

```ts
// src/lib/social/worker.test.ts
import { expect, it, vi } from "vitest";
import { querySql } from "@/lib/db/test-query";
import { claimDueTargetsSql, runWorker } from "./worker";

vi.mock("server-only", () => ({}));

it("claims with skip locked so two workers cannot take the same target", () => {
  const query = querySql(claimDueTargetsSql(20));
  expect(query.sql.toLowerCase()).toContain("for update skip locked");
  expect(query.sql).toContain("'scheduled'");
});

const row = (id: string, extra: Record<string, unknown> = {}) => ({
  id, post_id: `p-${id}`, platform: "x", kind: "post", content: "Hello", options: {}, provider: "composio",
  account_id: "a1", provider_post_id: null, attempts: 0, ...extra,
});

it("publishes, retries and fails targets with the right outcome", async () => {
  const events: string[] = [];
  const result = await runWorker({
    claim: async () => [row("a"), row("b"), row("c")],
    adapterFor: (target) => ({
      provider: "composio",
      supports: () => true,
      publish: async () => {
        if (target.id === "b") throw { status: 401, message: "expired" };
        if (target.id === "c") throw { status: 429, message: "slow" };
        return { providerPostId: "remote-a", publishedAt: "2026-12-07T10:00:00.000Z" };
      },
    }),
    mediaFor: async () => [],
    markPublished: async (id) => events.push(`published:${id}`),
    markRetry: async (id) => events.push(`retry:${id}`),
    markFailed: async (id) => events.push(`failed:${id}`),
    expireAccount: async (id) => events.push(`expire:${id}`),
    now: () => new Date("2026-12-07T10:00:00Z"),
  });
  expect(result).toEqual({ claimed: 3, published: 1, retried: 1, failed: 1 });
  expect(events).toEqual(["published:a", "failed:b", "expire:a1", "retry:c"]);
});

it("never republishes a target that already has a provider id", async () => {
  const publish = vi.fn();
  await runWorker({
    claim: async () => [row("a", { provider_post_id: "remote-a" })],
    adapterFor: () => ({ provider: "composio", supports: () => true, publish }),
    markPublished: vi.fn(), markRetry: vi.fn(), markFailed: vi.fn(), expireAccount: vi.fn(),
  });
  expect(publish).not.toHaveBeenCalled();
});
```

```ts
// src/app/api/cron/social/route.test.ts
import { afterEach, expect, it, vi } from "vitest";

const { runWorker } = vi.hoisted(() => ({
  runWorker: vi.fn(async () => ({ claimed: 0, published: 0, retried: 0, failed: 0 })),
}));
vi.mock("@/lib/social/worker", () => ({ runWorker }));

afterEach(() => vi.unstubAllEnvs());

it("requires the cron secret", async () => {
  vi.stubEnv("CRON_SECRET", "s3cret");
  const { GET } = await import("./route");
  expect((await GET(new Request("http://localhost/api/cron/social"))).status).toBe(401);
  expect((await GET(new Request("http://localhost/api/cron/social", { headers: { authorization: "Bearer s3cret" } }))).status).toBe(200);
  expect(runWorker).toHaveBeenCalledTimes(1);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `bunx vitest run src/lib/social/worker.test.ts src/app/api/cron/social/route.test.ts`
Expected: FAIL, cannot resolve `./worker` and `./route`.

- [ ] **Step 3: Implement `posts.ts`**

`createPost(input, source)`: validate with `postInput`, resolve accounts, insert the post (status `scheduled` when `scheduledAt` is set, else `draft`), insert targets with `scheduled_at` copied from the post, insert `social_post_media` rows from each target's `mediaIds` (dedup by post), and return `{ id }`. `updatePost(id, input)`: patch the master fields, replace targets when provided (targets with a published status are never deleted; refuse with a 409 `StudioError`), and recompute status. `cancelPost(id)`: set non-terminal targets to `cancelled` and recompute. `listPosts({ from, to, status, platform })`: join targets and return posts ordered by `scheduled_at`. `getPost(id)` returns the post with targets and media. `recomputePostStatus(postId)` reads the targets, calls `postStatus`, and updates the row. `enqueueTargets(postId)` loads the site timezone, active slots and occupied scheduled targets, calls `nextSlot` for each unscheduled target, writes the resulting `scheduled_at`, marks the post scheduled and returns the earliest time; it throws `StudioError(409, "No queue slot is available.")` when a target has no slot. Define `StudioError extends Error` with a `status` in `posts.ts`.

- [ ] **Step 4: Implement `worker.ts`**

`claimDueTargetsSql` returns the `UPDATE ... WHERE id IN (SELECT ... FOR UPDATE SKIP LOCKED) RETURNING *` statement from the spec. `runWorker` claims up to 20, and for each target: if `provider_post_id` is set, mark published and continue; otherwise load media with `mediaFor`, resolve text with the master body, call `adapterFor(target).publish(...)`, and on success `markPublished`. On error call `retryDecision`: retry → `markRetry(id, at)`; fail → `markFailed(id)` and `expireAccount(account_id)` when `accountExpired`. Defaults wire the real DB updates, `getAdapter`, and `targetMedia`; tests inject everything. After all targets, recompute each touched post, then upsert `app_config` key `social_worker_last_run` with the ISO time.

- [ ] **Step 5: Implement the cron route**

Copy the `CRON_SECRET` bearer check from `src/app/api/cron/maintenance/route.ts` exactly (using `safeEqual`), then `return Response.json(await runWorker())`. Export `dynamic = "force-dynamic"`.

- [ ] **Step 6: Run tests to verify they pass**

Run: `bunx vitest run src/lib/social/worker.test.ts src/app/api/cron/social/route.test.ts`
Expected: PASS, 4 tests.
Run: `bun run typecheck`
Expected: no errors.

- [ ] **Step 7: Commit**

```bash
git add src/lib/social/posts.ts src/lib/social/worker.ts src/app/api/cron/social/
git commit -m "feat(social): add post services and publishing worker with retries"
```

---

## Task 13: Accounts service, Composio connect and accounts page

**Files:**
- Create: `src/lib/social/accounts.ts`
- Create: `src/app/dashboard/social/actions.ts`
- Create: `src/app/dashboard/social/accounts/page.tsx`
- Create: `src/components/dashboard/social/accounts-manager.tsx`
- Test: `src/lib/social/accounts.test.ts`

**Interfaces:**
- Consumes: Task 3 `socialAccounts`, Task 5 `composioRequest`, `setSecret` from `@/lib/secrets`.
- Produces: `accountStatusLabel(status: AccountStatus): string`; `callbackUrl(baseUrl: string, platform: Platform): string`; `connectToolkitSchema`; server actions `connectAccount(formData)`, `disconnectAccount(id)`, `saveComposioKey(raw)`, `saveQueueSlots(raw)`.

- [ ] **Step 1: Write the failing test**

```ts
// src/lib/social/accounts.test.ts
import { expect, it } from "vitest";
import { accountStatusLabel, callbackUrl } from "./accounts";

it("labels account states", () => {
  expect(accountStatusLabel("connected")).toBe("Connected");
  expect(accountStatusLabel("expired")).toBe("Needs reconnecting");
});

it("builds the Composio callback URL on the site origin", () => {
  expect(callbackUrl("https://clinic.example", "instagram"))
    .toBe("https://clinic.example/dashboard/social/accounts?connected=instagram");
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bunx vitest run src/lib/social/accounts.test.ts`
Expected: FAIL, cannot resolve `./accounts`.

- [ ] **Step 3: Implement**

`accounts.ts`: label map (connected → Connected, expired → Needs reconnecting, error → Error, disabled → Disabled), `callbackUrl`, `listAccounts` (ordered by platform), `upsertComposioAccount({ platform, connectedAccountId, displayName, username, avatarUrl })`, `setAccountStatus(id, status)` and `disconnectAccount(id)` (delete the row; targets keep history via set null).

`actions.ts` (`"use server"`): every action calls `requireAdmin()` and returns `{ ok: true, message } | { ok: false, error }` like the existing `ActionResult`. `connectAccount` validates the platform, calls Composio's connect-link endpoint, and returns the redirect URL. `disconnectAccount` is destructive and returns a message. `saveComposioKey` calls `setSecret("composio_api_key", value)` after trimming and rejects values over 500 characters.

`accounts/page.tsx`: server component that loads accounts, queue slots, the Composio key status and the site timezone. It renders two tabs: Connections (a card per connected account grouped by platform, an "Add account" select per platform, an inline form for the Composio key when missing, and a note that direct adapters arrive later) and Queue (the slot editor). `accounts-manager.tsx` is the client form handling the action results and redirect; the queue editor is a client table of weekday, time, platform filter, capacity and active rows with add/remove/save backed by `saveQueueSlots`. `saveQueueSlots` validates with `slotsInput`, replaces all rows in a transaction and revalidates the page.

- [ ] **Step 4: Run test and verify the page builds**

Run: `bunx vitest run src/lib/social/accounts.test.ts`
Expected: PASS, 2 tests.
Run: `bun run typecheck`
Expected: no errors.
Manual: `bun run dev`, open `/dashboard/social/accounts` as the admin. With no key, the inline key form is shown. Save a key, click Connect on X, complete OAuth, and confirm the account appears as Connected.

- [ ] **Step 5: Commit**

```bash
git add src/lib/social/accounts.ts src/app/dashboard/social/ src/components/dashboard/social/
git commit -m "feat(social): connect social accounts through Composio"
```

---

## Task 14: Sidebar navigation

**Files:**
- Modify: `src/components/dashboard/nav.tsx`
- Test: `src/components/dashboard/nav.test.ts`

**Interfaces:**
- Produces: `NAV_GROUPS: { label: string; items: { href: string; label: string; icon: LucideIcon; exact?: boolean }[] }[]`, rendered by `DashboardNav`.

- [ ] **Step 1: Write the failing test**

```ts
// src/components/dashboard/nav.test.ts
import { expect, it } from "vitest";
import { NAV_GROUPS } from "./nav";

it("has unique dashboard links across groups", () => {
  const hrefs = NAV_GROUPS.flatMap((group) => group.items.map((item) => item.href));
  expect(new Set(hrefs).size).toBe(hrefs.length);
  expect(hrefs.every((href) => href.startsWith("/dashboard"))).toBe(true);
});

it("exposes the studio surfaces", () => {
  const hrefs = NAV_GROUPS.flatMap((group) => group.items.map((item) => item.href));
  for (const href of ["/dashboard/social", "/dashboard/social/accounts", "/dashboard/assistant"]) {
    expect(hrefs).toContain(href);
  }
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bunx vitest run src/components/dashboard/nav.test.ts`
Expected: FAIL, `NAV_GROUPS` is not exported.

- [ ] **Step 3: Implement**

Restructure `ITEMS` into `NAV_GROUPS` with the spec's groups: Practice (Overview, Consultations, Schedule, Prices and durations), Studio (Calendar, New post, Ideas, Inbox, Analytics, Articles, Media), Tools (Assistant, Accounts, Developer), and Settings alone at the end. Keep the existing badge on Consultations and the active-state logic. Render a group label above each group on desktop (`hidden lg:block`) and keep the horizontal mobile layout. Routes that are not built yet in this plan render as ordinary links; later plans add their pages.

- [ ] **Step 4: Run test to verify it passes**

Run: `bunx vitest run src/components/dashboard/nav.test.ts`
Expected: PASS, 2 tests.
Run: `bun run typecheck`
Expected: no errors.

- [ ] **Step 5: Commit**

```bash
git add src/components/dashboard/nav.tsx src/components/dashboard/nav.test.ts
git commit -m "feat(social): add grouped studio navigation to the dashboard sidebar"
```

---

## Task 15: Composer page and create action

**Files:**
- Create: `src/lib/social/composer.ts`
- Create: `src/app/dashboard/social/new/page.tsx`
- Create: `src/components/dashboard/social/composer.tsx`
- Create: `src/components/dashboard/social/platform-preview.tsx`
- Modify: `src/app/dashboard/social/actions.ts`
- Test: `src/lib/social/composer.test.ts`

**Interfaces:**
- Consumes: Task 11 inputs, Task 12 `createPost`.
- Produces: `buildTargets(channels: { platform: Platform; content: string; kind?: TargetKind; mediaIds?: string[] }[], master: string, mediaIds: string[]): TargetInput[]`; server action `createSocialPost(raw: unknown)` where `raw` carries `mode: "draft" | "schedule" | "queue" | "now"`.

- [ ] **Step 1: Write the failing test**

```ts
// src/lib/social/composer.test.ts
import { expect, it } from "vitest";
import { buildTargets } from "./composer";

it("builds one target per channel, using the master text when no override exists", () => {
  expect(buildTargets([{ platform: "x", content: "" }, { platform: "linkedin", content: "Longer" }], "Master", ["m1"]))
    .toEqual([
      { platform: "x", kind: "post", content: "", mediaIds: ["m1"] },
      { platform: "linkedin", kind: "post", content: "Longer", mediaIds: ["m1"] },
    ]);
});

it("drops channels with neither text nor media", () => {
  expect(buildTargets([{ platform: "x", content: "" }], "", [])).toEqual([]);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bunx vitest run src/lib/social/composer.test.ts`
Expected: FAIL, cannot resolve `./composer`.

- [ ] **Step 3: Implement**

`composer.ts` is the pure target builder above. `new/page.tsx` is a server component (`requireAdmin`) that loads connected accounts and the media library's first page, and renders `<Composer accounts={...} />`.

`composer.tsx` is a client component: master textarea, link field, media picker, channel checkboxes from connected accounts, a tab per selected channel with a textarea override, kind selector (only supported kinds), character counter from `textLimit`, live `<PlatformPreview>`, AI buttons are placeholders disabled with a "Later" hint in this plan, and Save draft / Schedule / Add to queue / Publish now actions calling `createSocialPost`. Show validation issues from `validateTarget` before submit and a confirmation listing channels for Publish now.

`platform-preview.tsx` renders the platform frame (avatar, name, text, media thumbnails) and the limit warning.

`createSocialPost` in `actions.ts`: admin check, parse with `postInput`, resolve accounts, `createPost(parsed.data, "dashboard")`, then honor `mode`: `draft` leaves it a draft, `schedule` requires `scheduledAt`, `queue` calls `enqueueTargets(id)`, and `now` sets every target's `scheduled_at` to the current time. `revalidatePath("/dashboard/social")` and return the same result shape as Task 13.

- [ ] **Step 4: Verify**

Run: `bunx vitest run src/lib/social/composer.test.ts`
Expected: PASS, 2 tests.
Run: `bun run typecheck`
Expected: no errors.
Manual: open `/dashboard/social/new`, select X and LinkedIn, write a master caption, override LinkedIn, save a draft, and confirm it appears in `/dashboard/social`.

- [ ] **Step 5: Commit**

```bash
git add src/lib/social/composer.ts src/lib/social/composer.test.ts src/app/dashboard/social/new/ src/components/dashboard/social/ src/app/dashboard/social/actions.ts
git commit -m "feat(social): add multi-platform composer"
```

---

## Task 16: Calendar page, day grouping and rescheduling

**Files:**
- Create: `src/lib/social/calendar.ts`
- Create: `src/app/dashboard/social/page.tsx`
- Create: `src/components/dashboard/social/content-calendar.tsx`
- Create: `src/components/dashboard/social/post-card.tsx`
- Modify: `src/app/dashboard/social/actions.ts`
- Test: `src/lib/social/calendar.test.ts`

**Interfaces:**
- Consumes: Task 12 `listPosts`, Task 3 `nextSlot`.
- Produces: `groupPostsByDay(posts: { id: string; scheduled_at: string | null }[], timezone: string): Record<string, { id: string }[]>` (day key `YYYY-MM-DD`); server action `rescheduleTarget(raw: { targetId: string; scheduledAt: string })`.

- [ ] **Step 1: Write the failing test**

```ts
// src/lib/social/calendar.test.ts
import { expect, it } from "vitest";
import { groupPostsByDay } from "./calendar";

it("groups by local day, not UTC day", () => {
  expect(groupPostsByDay([
    { id: "a", scheduled_at: "2026-12-07T23:30:00.000Z" },
    { id: "b", scheduled_at: "2026-12-08T08:00:00.000Z" },
    { id: "c", scheduled_at: null },
  ], "Africa/Lagos")).toEqual({
    "2026-12-08": [{ id: "a" }, { id: "b" }],
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bunx vitest run src/lib/social/calendar.test.ts`
Expected: FAIL, cannot resolve `./calendar`.

- [ ] **Step 3: Implement**

`groupPostsByDay` converts each non-null `scheduled_at` to the given zone with Luxon and keys by `toISODate()`, keeping insertion order.

`page.tsx`: server component that loads posts for the visible month (default today), the site timezone, queue slots and occupancy, the last worker run from `app_config` and the current month's Composio calls from `provider_usage`, renders `<ContentCalendar>`, and shows a status strip with connected account count, failed target count, last worker run and quota used.

`content-calendar.tsx`: client component with month/week/list tabs, prev/next/today controls, platform and status filters, a day grid with `<PostCard>` entries, an "Add post" link, and drag-to-reschedule using HTML drag events that calls `rescheduleTarget` and shows an undo toast via sonner. `post-card.tsx` shows platform icons, time, status badge and failure indicator, and links to the edit page.

`rescheduleTarget` action: admin check, validate the UUID and ISO time, update the target's `scheduled_at`, recompute the post, revalidate the calendar.

- [ ] **Step 4: Verify**

Run: `bunx vitest run src/lib/social/calendar.test.ts`
Expected: PASS, 1 test.
Run: `bun run typecheck`
Expected: no errors.
Manual: with at least one draft scheduled, open `/dashboard/social`, switch month/week/list, drag a post to another day, refresh, and confirm the new time stuck.

- [ ] **Step 5: Commit**

```bash
git add src/lib/social/calendar.ts src/lib/social/calendar.test.ts src/app/dashboard/social/page.tsx src/components/dashboard/social/ src/app/dashboard/social/actions.ts
git commit -m "feat(social): add content calendar with drag rescheduling"
```

---

## Task 17: Post edit page

**Files:**
- Create: `src/app/dashboard/social/[id]/page.tsx`
- Create: `src/lib/social/edit.ts`
- Modify: `src/components/dashboard/social/composer.tsx`
- Modify: `src/app/dashboard/social/actions.ts`
- Test: `src/lib/social/edit.test.ts`

**Interfaces:**
- Consumes: Task 12 `getPost`, `updatePost`, `cancelPost`; Task 15 composer.
- Produces: `toComposerValues(post: PostWithTargets): { body: string; channels: { platform: Platform; content: string; kind: TargetKind }[]; mediaIds: string[] }`; server actions `updateSocialPost(raw)`, `cancelSocialPost(id)`, `publishSocialPostNow(id)`.

- [ ] **Step 1: Write the failing test**

```ts
// src/lib/social/edit.test.ts
import { expect, it } from "vitest";
import { toComposerValues } from "./edit";

it("maps a saved post back into composer values", () => {
  expect(toComposerValues({
    body: "Master",
    targets: [
      { platform: "x", kind: "post", content: "" },
      { platform: "linkedin", kind: "post", content: "Longer" },
    ],
    media: [{ media_id: "m1" }],
  })).toEqual({
    body: "Master",
    channels: [
      { platform: "x", content: "", kind: "post" },
      { platform: "linkedin", content: "Longer", kind: "post" },
    ],
    mediaIds: ["m1"],
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bunx vitest run src/lib/social/edit.test.ts`
Expected: FAIL, cannot resolve `./edit`.

- [ ] **Step 3: Implement**

`edit.ts`: `toComposerValues` maps targets and media as in the test, typed against the `getPost` return shape. `[id]/page.tsx`: server component (`requireAdmin`, UUID check, `getPost`), renders `<Composer initial={...} postId={id} />`. `composer.tsx` gains optional `initial` and `postId` props: when present it shows Publish now, Cancel post and Delete-after-confirm actions, and calls update instead of create. `updateSocialPost` parses with `postPatchInput`, calls `updatePost`, revalidates; `publishSocialPostNow` only allows posts with at least one target and sets `scheduled_at` to now before the worker runs; `cancelSocialPost` calls `cancelPost`.

- [ ] **Step 4: Verify**

Run: `bunx vitest run src/lib/social/edit.test.ts`
Expected: PASS, 1 Test.
Run: `bun run typecheck`
Expected: no errors.
Manual: open a saved post from the calendar, change the X override, reschedule it, save, and confirm the calendar reflects it.

- [ ] **Step 5: Commit**

```bash
git add src/lib/social/edit.ts src/lib/social/edit.test.ts src/app/dashboard/social/[id]/ src/components/dashboard/social/composer.tsx src/app/dashboard/social/actions.ts
git commit -m "feat(social): edit, cancel and publish saved posts"
```

---

## Task 18: End-to-end smoke test

**Files:**
- Create: `docs/superpowers/notes/2026-12-07-studio-smoke.md`

**Interfaces:**
- Consumes: everything above.

- [ ] **Step 1: Start the stack**

Run: `docker compose up -d postgres rustfs` then `bun run db:initialize` and `bun run dev`.
Expected: the app starts; `/dashboard` loads as the admin.

- [ ] **Step 2: Connect and publish**

In `/dashboard/social/accounts`, save the Composio key and connect one network you are comfortable posting with (X is the cheapest to test). In the Queue tab add one weekday 09:00 slot. In `/dashboard/social/new`, write a short post, select that network, schedule it two minutes ahead. Create a second post with Add to queue and confirm it lands on the next slot in the calendar.

- [ ] **Step 3: Run the worker**

Run: `curl -s -H "Authorization: Bearer $CRON_SECRET" http://localhost:3000/api/cron/social` (with `CRON_SECRET` exported in the shell and set in `.env`).
Expected: JSON with `claimed` at least 1 and `published` at least 1 after the scheduled minute. The target shows Published and the post appears on the real network.

- [ ] **Step 4: Exercise failure and retry**

Disconnect the account, schedule another post, run the worker.
Expected: the target is Failed with a reconnect message, the account shows Needs reconnecting, and no duplicate appears on the network.

- [ ] **Step 5: Check quota and record results**

Run: `psql "$DATABASE_URL" -c "select provider, period_start, calls from provider_usage"`.
Expected: a composio row with a non-zero count.
Write what passed and what did not into `docs/superpowers/notes/2026-12-07-studio-smoke.md`.

- [ ] **Step 6: Commit**

```bash
git add docs/superpowers/notes/2026-12-07-studio-smoke.md
git commit -m "docs(social): record studio foundation smoke test results"
```
