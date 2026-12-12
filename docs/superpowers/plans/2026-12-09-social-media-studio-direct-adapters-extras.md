# Social Media Studio Direct Adapters and Extras Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the studio independent of Composio over time: direct OAuth adapters for all seven networks behind the existing provider interfaces, plus the remaining quality-of-life extras - RSS auto-import, evergreen recycling, bulk CSV scheduling and template insertion.

**Architecture:** A generic direct-OAuth layer (single-use, platform-bound state rows; PKCE where required; encrypted token storage on `social_accounts`) feeds per-platform `PublishAdapter` and `EngagementAdapter` implementations registered as `direct:<platform>`. Existing calendar, composer, worker, API and MCP never change: they resolve adapters by provider. Extras ride the existing cron worker and composer.

**Tech Stack:** Next.js 16.4.6, React 19.3, TypeScript 5, Zod 4, Drizzle ORM 0.45.4 on PostgreSQL, Luxon, linkedom (RSS parsing), Vitest 5, Node `crypto`.

**Spec:** `docs/superpowers/specs/2026-12-07-social-media-content-studio-design.md`

## Global Constraints

- Single administrator, no multi-tenancy. OAuth start/callback routes and all dashboard surfaces call `await requireAdmin()`.
- Next.js 16.4.6 has breaking changes. Read the relevant guide in `node_modules/next/dist/docs/` before writing route handlers.
- Timestamps are stored UTC and displayed in `site_settings.timezone`.
- Never log, return or render access tokens, refresh tokens, API keys or client secrets. Tokens live encrypted in `social_accounts` ciphertext columns.
- Direct adapters are disabled until the platform's developer app and credentials exist. A missing app is a clear setup error, never a crash.
- Token refresh happens before every provider call; an expired token is never sent.
- The Composio path stays the default and must keep working; direct adapters are additive.
- RSS imports create drafts by default; nothing is auto-published.
- Recycling never duplicates a post that is still queued, and never revives a cancelled one.
- Platform limits and capabilities come from `src/lib/social/platforms.ts`.
- Tests: `bunx vitest run <path>`. Typecheck: `bun run typecheck`. Lint: `bun run lint`. Build: `bun run build`.
- Server-only modules start with `import "server-only";` and tests mock it.

## Review Focus

1. **Expired token sent.** Every direct provider call refreshes first when the token expires within five minutes; a refresh failure is a clear reconnect error, not a publish. Pinned by the refresh tests in Task 2 and the base adapter test in Task 3.
2. **OAuth CSRF/replay.** A state is single-use, expires in ten minutes, and is bound to both platform and admin. Pinned by the state tests in Task 2.
3. **RSS duplication.** Re-polling the same feed never creates duplicate drafts; items are deduplicated by guid (or link). Pinned by the parser/sync tests in Task 11.
4. **Recycling duplicates.** A post with a pending recycle is never cloned twice, and a cancelled post is never revived. Pinned by the decision tests in Task 12.
5. **CSV partial imports.** Invalid rows are reported per line and never create half-valid posts; the summary says exactly what was created. Pinned by the parser/executor tests in Task 13.

---

## Task 1: Direct OAuth state, provider secrets and RSS feed tables

**Files:**
- Modify: `src/lib/db/schema.ts`
- Modify: `src/lib/secrets-meta.ts`
- Generate: `drizzle/0013_*.sql`

**Interfaces:**
- Produces: Drizzle table `socialOauthStates`, `socialFeeds`; secret keys `meta_app_id`, `meta_app_secret`, `linkedin_client_id`, `linkedin_client_secret`, `x_client_id`, `x_client_secret`, `tiktok_client_key`, `tiktok_client_secret`.

- [ ] **Step 1: Add the tables**

Following the existing style:
- `social_oauth_states`: `state text pk`, `platform text not null` (check over PLATFORMS), `admin_user_id uuid not null references user cascade`, `code_verifier text`, `expires_at isoTimestamp not null`, `created_at`.
- `social_feeds`: `id uuid pk`, `url text not null unique`, `title text not null default ''`, `targets jsonb not null default '[]'`, `template text not null default ''`, `active boolean not null default true`, `last_checked_at isoTimestamp`, `last_seen_guid text`, `created_at`, `updated_at`.

- [ ] **Step 2: Add the secret keys**

In `src/lib/secrets-meta.ts` add the eight keys above (groups `meta`, `linkedin`, `x`, `tiktok`; placeholders naming the developer console field). YouTube reuses `google_client_id`/`google_client_secret`.

- [ ] **Step 3: Generate the migration**

Run: `bun run db:generate`
Expected: a new SQL file under `drizzle/`. Review and commit.

- [ ] **Step 4: Commit**

```bash
git add src/lib/db/schema.ts src/lib/secrets-meta.ts drizzle/
git commit -m "feat(direct): add oauth state, rss feed tables and provider secrets"
```

---

## Task 2: Direct OAuth primitives and token refresh

**Files:**
- Create: `src/lib/social/oauth/config.ts`
- Create: `src/lib/social/oauth/state.ts`
- Create: `src/lib/social/oauth/tokens.ts`
- Create: `src/lib/social/oauth/pkce.ts`
- Test: `src/lib/social/oauth/oauth.test.ts`

**Interfaces:**
- Produces: `DirectProviderConfig { authUrl: string; tokenUrl: string; scopes: string[]; clientIdKey: SecretKey; clientSecretKey: SecretKey; pkce: boolean }`; `DIRECT_PROVIDERS: Record<Platform, DirectProviderConfig>`; `buildAuthorizeUrl(config, input: { state: string; redirectUri: string; codeChallenge?: string }): string`; `newState(platform, adminUserId, codeVerifier?): Promise<string>`; `consumeState(state, platform, adminUserId): Promise<{ codeVerifier: string | null } | null>`; `challengeFor(verifier: string): string` (S256); `exchangeCode(config, input: { code; redirectUri; codeVerifier? }): Promise<TokenSet>`; `refreshAccessToken(config, refreshToken): Promise<TokenSet>`.

- [ ] **Step 1: Write the failing test**

```ts
// src/lib/social/oauth/oauth.test.ts
import { expect, it } from "vitest";
import { buildAuthorizeUrl } from "./config";
import { challengeFor } from "./pkce";

vi.mock("server-only", () => ({}));

const config = {
  authUrl: "https://auth.example/authorize",
  tokenUrl: "https://auth.example/token",
  scopes: ["a", "b"],
  clientIdKey: "x_client_id" as const,
  clientSecretKey: "x_client_secret" as const,
  pkce: true,
};

it("builds an authorize URL with state, scopes and PKCE", () => {
  const url = new URL(buildAuthorizeUrl(config, { state: "s1", redirectUri: "https://app.example/cb", codeChallenge: "challenge" }));
  expect(url.searchParams.get("response_type")).toBe("code");
  expect(url.searchParams.get("state")).toBe("s1");
  expect(url.searchParams.get("scope")).toBe("a b");
  expect(url.searchParams.get("code_challenge_method")).toBe("S256");
  expect(url.searchParams.get("code_challenge")).toBe("challenge");
});

it("derives the S256 challenge", () => {
  expect(challengeFor("verifier")).toBe("iMnq1WzOQ0z3YhY0z0h9gW1n1q3m6H5Q5oP9k4J2k0A");
});
```

(Compute the expected value with `base64url(sha256(verifier))` in your RED run and paste the real value into the test; do not guess.)

- [ ] **Step 2: Run test to verify it fails**

Run: `bunx vitest run src/lib/social/oauth/oauth.test.ts`
Expected: FAIL, cannot resolve `./index`.

- [ ] **Step 3: Implement**

`config.ts` holds the table: youtube → Google endpoints with `https://www.googleapis.com/auth/youtube.upload` (client `google_client_id`), facebook/instagram/threads → Meta Graph OAuth (`https://www.facebook.com/v21.0/dialog/oauth`, `https://graph.facebook.com/v21.0/oauth/access_token`, `meta_app_id`), linkedin → `https://www.linkedin.com/oauth/v2/authorization`, x → `https://twitter.com/i/oauth2/authorize` with `pkce: true`, tiktok → `https://www.tiktok.com/v2/auth/authorize/`. Each carries the minimum posting/reading scopes.

`state.ts` (server-only) creates a `randomToken(24)` state row with a ten-minute expiry, prunes expired rows, and consumes delete-on-read with platform and admin predicates (the Google pattern in `src/lib/google/oauth.ts`). `tokens.ts` exchanges or refreshes codes via `fetch` form-encoded, mapping non-2xx to a generic `"Could not complete sign-in. Try again."` and never logging tokens. `pkce.ts` is `challengeFor(verifier) = base64url(sha256(verifier))`.

- [ ] **Step 4: Run test to verify it passes**

Run: `bunx vitest run src/lib/social/oauth/oauth.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/social/oauth
git commit -m "feat(direct): add oauth primitives with PKCE and token refresh"
```

---

## Task 3: Direct adapter base and registration

**Files:**
- Create: `src/lib/social/adapters/direct/base.ts`
- Create: `src/lib/social/adapters/direct/registry.ts`
- Modify: `src/lib/social/accounts.ts` (`upsertDirectAccount`, `accountAccessToken`)
- Test: `src/lib/social/adapters/direct/base.test.ts`

**Interfaces:**
- Produces: `DirectAccount { id; platform; externalId; accessTokenCiphertext; refreshTokenCiphertext; tokenExpiresAt; metadata }`; `ensureFreshToken(account: DirectAccount, deps?: { refresh?; save?; now? }): Promise<string>`; `upsertDirectAccount(input: { platform; externalId; displayName; username; avatarUrl; accessToken; refreshToken?; expiresAt? }): Promise<void>`; `accountAccessToken(accountId): Promise<string>`; `registerDirectAdapters(): void` registering every platform's `PublishAdapter` and `EngagementAdapter` as `direct:<platform>`.

- [ ] **Step 1: Write the failing test**

```ts
import { expect, it, vi } from "vitest";
import { ensureFreshToken } from "./base";

vi.mock("server-only", () => ({}));

it("refreshes a token that expires within five minutes", async () => {
  const save = vi.fn(async () => {});
  const refresh = vi.fn(async () => ({ access_token: "new", expires_in: 3600 }));
  const token = await ensureFreshToken({
    id: "a1", platform: "x", externalId: "x1", accessTokenCiphertext: "v1.old", refreshTokenCiphertext: "v1.refresh",
    tokenExpiresAt: "2026-12-08T10:02:00.000Z", metadata: {},
  }, { refresh, save, now: () => new Date("2026-12-08T10:00:00Z") });
  expect(token).toBe("new");
  expect(refresh).toHaveBeenCalledWith("refresh");
  expect(save).toHaveBeenCalledWith("a1", expect.objectContaining({ accessToken: "new" }));
});

it("reuses a token with more than five minutes left", async () => {
  const refresh = vi.fn();
  const token = await ensureFreshToken({
    id: "a1", platform: "x", externalId: "x1", accessTokenCiphertext: "v1.old", refreshTokenCiphertext: null,
    tokenExpiresAt: "2026-12-08T12:00:00.000Z", metadata: {},
  }, { refresh, now: () => new Date("2026-12-08T10:00:00Z") });
  expect(token).toBe("old");
  expect(refresh).not.toHaveBeenCalled();
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bunx vitest run src/lib/social/adapters/direct/base.test.ts`
Expected: FAIL, cannot resolve `./base`.

- [ ] **Step 3: Implement**

`base.ts` decrypts the stored access token, refreshes when `tokenExpiresAt` is within five minutes (or absent and a refresh token exists), saves the new encrypted token and expiry, and returns a plain access token string to the adapter only. A missing refresh token with an expired access token throws `StudioError(409, "Reconnect this account to keep publishing.")`. `upsertDirectAccount` stores encrypted tokens and `connected_account_id = externalId` with provider `direct`; `accountAccessToken` loads and decrypts one. Registration is additive (`registerAdapter("direct:<platform>", ...)`), so the Composio wildcard keeps serving unconfigured networks.

- [ ] **Step 4: Run test to verify it passes**

Run: `bunx vitest run src/lib/social/adapters/direct/base.test.ts`
Expected: PASS, 2 tests.

- [ ] **Step 5: Commit**

```bash
git add src/lib/social/adapters/direct src/lib/social/accounts.ts
git commit -m "feat(direct): add the token-refreshing adapter base"
```

---

## Tasks 4-9: Per-platform direct adapters

Each task follows this identical shape. Task 4 is written out; Tasks 5-9 repeat it with the platform's own table.

| Task | Platform | Auth | Publish kinds | Read capabilities |
|---|---|---|---|---|
| 4 | YouTube | Google OAuth (existing keys) | video, short | analytics (video stats) |
| 5 | LinkedIn | OAuth 2 | post, document | analytics, comments |
| 6 | X | OAuth 2 PKCE | post, thread | analytics, mentions |
| 7 | Threads | Meta OAuth | post, carousel | analytics, replies |
| 8 | Meta (Facebook + Instagram) | Meta OAuth | post, story, reel, carousel | analytics, comments |
| 9 | TikTok | TikTok OAuth | video, photo post | analytics |

### Task 4: YouTube direct adapter

**Files:**
- Create: `src/lib/social/adapters/direct/youtube.ts`
- Test: `src/lib/social/adapters/direct/youtube.test.ts`

**Interfaces:**
- Consumes: `ensureFreshToken` (Task 3), `PublishInput`/`PublishResult`, `EngagementAdapter`.
- Produces: `youtubeVideoMetadata(input: PublishInput): { snippet: { title; description; tags? }; status: { privacyStatus; selfDeclaredMadeForKids: false } }`; `youtubeAdapter: PublishAdapter`; `youtubeEngagement: EngagementAdapter`.

- [ ] **Step 1: Write the failing test**

```ts
import { expect, it } from "vitest";
import { youtubeVideoMetadata } from "./youtube";

vi.mock("server-only", () => ({}));

it("builds YouTube video metadata from the target", () => {
  expect(youtubeVideoMetadata({
    targetId: "t1", platform: "youtube", kind: "video", text: "Description", title: "My title", options: { privacy: "public", tags: ["health"] },
    media: [{ id: "m1", url: "https://media.example/v.mp4", type: "video/mp4", alt: "" }],
    account: { provider: "direct", connectedAccountId: "yt-1", externalId: "yt-1" },
  })).toEqual({
    snippet: { title: "My title", description: "Description", tags: ["health"] },
    status: { privacyStatus: "public", selfDeclaredMadeForKids: false },
  });
});

it("defaults to private and requires a video", () => {
  const base = { targetId: "t1", platform: "youtube" as const, kind: "video" as const, text: "x", options: {}, account: { provider: "direct" as const, connectedAccountId: "yt-1", externalId: "yt-1" } };
  expect(() => youtubeVideoMetadata({ ...base, media: [] })).toThrow("YouTube needs a video.");
  expect(youtubeVideoMetadata({ ...base, media: [{ id: "m1", url: "https://media.example/v.mp4", type: "video/mp4", alt: "" }] }).status.privacyStatus).toBe("private");
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bunx vitest run src/lib/social/adapters/direct/youtube.test.ts`
Expected: FAIL, cannot resolve `./youtube`.

- [ ] **Step 3: Implement**

Metadata builder as above (title from the platform title limit, privacy default `private`). `youtubeAdapter.publish`: fresh token, `POST https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status` to obtain the upload URL, then `PUT` the media bytes fetched from the signed media URL with the correct content type; parse the returned video id into `PublishResult`. `youtubeEngagement.analytics` reads `GET /youtube/v3/videos?part=statistics`. Errors map to `StudioError` with actionable messages and never include tokens.

- [ ] **Step 4: Run test to verify it passes**

Run: `bunx vitest run src/lib/social/adapters/direct/youtube.test.ts`
Expected: PASS, 2 tests.

- [ ] **Step 5: Commit**

```bash
git add src/lib/social/adapters/direct/youtube.ts src/lib/social/adapters/direct/youtube.test.ts
git commit -m "feat(direct): add the YouTube adapter"
```

### Task 5: LinkedIn direct adapter

**Files:**
- Create: `src/lib/social/adapters/direct/linkedin.ts`
- Modify: `src/lib/social/adapters/direct/registry.ts`
- Test: `src/lib/social/adapters/direct/linkedin.test.ts`

**Interfaces:**
- Consumes: `ensureFreshToken`, `directAccountFor` (Task 3/4).
- Produces: `linkedinPostPayload(input: PublishInput): { author: string; commentary: string; visibility: "PUBLIC"; distribution: { feedDistribution: "MAIN_FEED" } }`; `linkedinAdapter: PublishAdapter`; `linkedinEngagement: EngagementAdapter`.

- [ ] **Step 1:** Write `linkedin.test.ts`: `linkedinPostPayload` for a fixture post returns exactly `{ author: "urn:li:person:acct-1", commentary: "Hello", visibility: "PUBLIC", distribution: { feedDistribution: "MAIN_FEED" } }`; a missing `externalId` throws `"Reconnect this account to keep publishing."`; an image post includes the media upload reference in the documented shape.
- [ ] **Step 2:** Run `bunx vitest run src/lib/social/adapters/direct/linkedin.test.ts`; expected FAIL (module missing).
- [ ] **Step 3:** Implement: fresh token first; `POST https://api.linkedin.com/rest/posts` with `LinkedIn-Version` and `X-Restli-Protocol-Version` headers; image/document upload via the assets API when media exists; `PublishResult.providerPostId` from the `x-restli-id` header. Engagement: analytics from `/rest/socialMetrics` (or the documented share statistics endpoint), comments read/reply from `/rest/socialActions/{urn}/comments`. Every error maps to an actionable `StudioError`; register `direct:linkedin` in `registry.ts`.
- [ ] **Step 4:** Run the focused test; expected PASS. Run `bun run test` once.
- [ ] **Step 5:** Commit: `git commit -m "feat(direct): add the LinkedIn adapter"`.

### Task 6: X direct adapter

**Files:**
- Create: `src/lib/social/adapters/direct/x.ts`
- Modify: `src/lib/social/adapters/direct/registry.ts`
- Test: `src/lib/social/adapters/direct/x.test.ts`

**Interfaces:**
- Produces: `xPostPayload(input: PublishInput): { text: string }`; `xThreadPayload(input: PublishInput): { text: string }[]` (via `splitThread` with `textLimit("x")`); `xAdapter: PublishAdapter`; `xEngagement: EngagementAdapter`.

- [ ] **Step 1:** Write the test: a single post payload is `{ text: "Hello" }`; a thread splits into parts each ≤ 280; a reply payload includes `reply: { in_reply_to_tweet_id: "<previous>" }` from prior outputs; media posts upload first and reference media ids.
- [ ] **Step 2:** Run the focused test; expected FAIL.
- [ ] **Step 3:** Implement against `https://api.x.com/2/tweets` with bearer token, media upload via `https://upload.twitter.com/1.1/media/upload.json`, and chained replies for threads (`in_reply_to_tweet_id`). Analytics: `GET /2/tweets?ids=...&tweet.fields=public_metrics`. Mentions: `GET /2/users/:id/mentions`. Register `direct:x`.
- [ ] **Step 4:** Focused test PASS; full suite once.
- [ ] **Step 5:** Commit: `git commit -m "feat(direct): add the X adapter"`.

### Task 7: Threads direct adapter

**Files:**
- Create: `src/lib/social/adapters/direct/threads.ts`
- Modify: `src/lib/social/adapters/direct/registry.ts`
- Test: `src/lib/social/adapters/direct/threads.test.ts`

**Interfaces:**
- Produces: `threadsContainerParams(input: PublishInput): { media_type: "TEXT"; text: string } | { media_type: "IMAGE" | "VIDEO" | "CAROUSEL"; ... }`; `threadsAdapter: PublishAdapter`; `threadsEngagement: EngagementAdapter`.

- [ ] **Step 1:** Write the test: text-only params are `{ media_type: "TEXT", text: "Hello" }`; a two-image carousel yields `CAROUSEL` with two child containers created first; a reply reads `reply_to_id` from the item's parent.
- [ ] **Step 2:** Run the focused test; expected FAIL.
- [ ] **Step 3:** Implement the two-step Threads publish (create container, then `POST /{user-id}/threads_publish`), analytics via `GET /{media-id}/insights`, replies via `POST /{post-id}/replies`; register `direct:threads`.
- [ ] **Step 4:** Focused test PASS; full suite once.
- [ ] **Step 5:** Commit: `git commit -m "feat(direct): add the Threads adapter"`.

### Task 8: Meta direct adapter (Facebook Page and Instagram)

**Files:**
- Create: `src/lib/social/adapters/direct/meta.ts`
- Modify: `src/lib/social/adapters/direct/registry.ts`
- Test: `src/lib/social/adapters/direct/meta.test.ts`

**Interfaces:**
- Produces: `facebookPostParams(input: PublishInput): { message: string; link?: string }`; `instagramContainerParams(input: PublishInput): { media_type: "IMAGE" | "REELS" | "STORIES" | "CAROUSEL"; ... }`; `metaAdapters: { facebook: PublishAdapter; instagram: PublishAdapter }`; engagement adapters for both.

- [ ] **Step 1:** Write the test: a Facebook page post is `{ message: "Hello" }` with `link` only when set; an Instagram reel container is `{ media_type: "REELS", video_url: "https://media.example/v.mp4", caption: "Hello" }`; an Instagram story is `STORIES`; a carousel creates children then a parent with their ids.
- [ ] **Step 2:** Run the focused test; expected FAIL.
- [ ] **Step 3:** Implement against `https://graph.facebook.com/v21.0/{page-id}/feed|photos|videos` and `/{ig-user-id}/media` + `/media_publish`, with insights and comments endpoints. Use the account's page/IG ids from `external_id`/metadata. Register `direct:facebook` and `direct:instagram`.
- [ ] **Step 4:** Focused test PASS; full suite once.
- [ ] **Step 5:** Commit: `git commit -m "feat(direct): add the Meta adapters"`.

### Task 9: TikTok direct adapter

**Files:**
- Create: `src/lib/social/adapters/direct/tiktok.ts`
- Modify: `src/lib/social/adapters/direct/registry.ts`
- Test: `src/lib/social/adapters/direct/tiktok.test.ts`

**Interfaces:**
- Produces: `tiktokVideoParams(input: PublishInput): { post_info: { title: string; privacy_level: string }; source_info: { source: "PULL_FROM_URL"; video_url: string } }`; `tiktokAdapter: PublishAdapter`; `tiktokEngagement: EngagementAdapter`.

- [ ] **Step 1:** Write the test: a video yields the exact params object with `privacy_level` defaulted to `SELF_ONLY`; a photo post uses the photo endpoint with image URLs; a text-only post throws.
- [ ] **Step 2:** Run the focused test; expected FAIL.
- [ ] **Step 3:** Implement against TikTok's Content Posting API (init → status poll), analytics via the video list/query endpoint; register `direct:tiktok`.
- [ ] **Step 4:** Focused test PASS; full suite once.
- [ ] **Step 5:** Commit: `git commit -m "feat(direct): add the TikTok adapter"`.

---

## Task 10: Direct OAuth routes and connect UI

**Files:**
- Create: `src/app/api/social/oauth/[platform]/route.ts`
- Create: `src/app/api/social/oauth/[platform]/callback/route.ts`
- Modify: `src/app/dashboard/social/actions.ts` (append `startDirectConnect`)
- Modify: `src/components/dashboard/social/accounts-manager.tsx` (provider choice per platform)
- Test: `src/app/api/social/oauth/[platform]/callback/route.test.ts`

**Interfaces:**
- Produces: `GET /api/social/oauth/{platform}` (admin) → 307 to the provider authorize URL; `GET /api/social/oauth/{platform}/callback?code&state` (admin) → consumes the state, exchanges the code, upserts the direct account, redirects to `/dashboard/social/accounts?connected=<platform>`; `startDirectConnect(platform)` server action.

- [ ] **Step 1: Write the failing test**

Callback route test with mocked `consumeState`/`exchangeCode`/`upsertDirectAccount`/`getSessionUser`: no session → 401; unknown platform → 404; invalid state → redirect to `?connectError=<platform>` and no token exchange; valid state → account upserted and redirect to `?connected=<platform>`. Assert no token value appears in the redirect URL.

- [ ] **Step 2: Run test to verify it fails**

Run: `bunx vitest run src/app/api/social/oauth`
Expected: FAIL, cannot resolve the routes.

- [ ] **Step 3: Implement**

Both routes require the admin session and validate the platform against `PLATFORMS`. The start route builds the state (with PKCE verifier when the provider needs it), the redirect URI `${origin}/api/social/oauth/${platform}/callback`, and redirects. The callback consumes the state, exchanges the code, fetches the account identity from the platform's user-info endpoint, upserts, and redirects with a status query parameter only (never tokens). Errors redirect with `?connectError=` and a generic message. The accounts UI offers "Connect with Composio" (default) and "Connect directly" per platform, with a note when the direct app is not configured yet.

- [ ] **Step 4: Run test to verify it passes**

Run: `bunx vitest run src/app/api/social/oauth`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/app/api/social/oauth src/app/dashboard/social/actions.ts src/components/dashboard/social/accounts-manager.tsx
git commit -m "feat(direct): connect accounts through per-platform oauth"
```

---

## Task 11: RSS auto-import

**Files:**
- Create: `src/lib/social/rss/parse.ts`
- Create: `src/lib/social/rss/sync.ts`
- Modify: `src/app/api/cron/social/route.ts` (poll feeds)
- Modify: `src/app/dashboard/social/accounts/page.tsx` and `actions.ts` (feed settings)
- Test: `src/lib/social/rss/parse.test.ts`
- Test: `src/lib/social/rss/sync.test.ts`

**Interfaces:**
- Produces: `parseFeed(xml: string): { title: string; items: { guid: string; title: string; link: string; content: string; publishedAt: string | null }[] }`; `newFeedItems(items, lastSeenGuid): items`; `syncFeeds(deps?): Promise<{ feeds: number; drafts: number }>`.

- [ ] **Step 1: Write the failing test**

```ts
import { expect, it } from "vitest";
import { newFeedItems, parseFeed } from "./parse";

vi.mock("server-only", () => ({}));

const rss = `<?xml version="1.0"?><rss version="2.0"><channel><title>Health Notes</title>
<item><title>Sleep</title><link>https://example.com/sleep</link><guid>g1</guid><description>Better sleep</description></item>
<item><title>Salt</title><link>https://example.com/salt</link><guid>g2</guid><description>Less salt</description></item>
</channel></rss>`;

it("parses RSS into items", () => {
  const feed = parseFeed(rss);
  expect(feed.title).toBe("Health Notes");
  expect(feed.items.map((i) => i.guid)).toEqual(["g1", "g2"]);
  expect(feed.items[0]).toMatchObject({ title: "Sleep", link: "https://example.com/sleep", content: "Better sleep" });
});

it("returns only items after the last seen guid", () => {
  expect(newFeedItems(parseFeed(rss).items, "g1").map((i) => i.guid)).toEqual(["g2"]);
  expect(newFeedItems(parseFeed(rss).items, null)).toHaveLength(2);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bunx vitest run src/lib/social/rss/parse.test.ts`
Expected: FAIL, cannot resolve `./parse`.

- [ ] **Step 3: Implement**

`parse.ts` uses `linkedom`'s `DOMParser` (already a dependency) and supports RSS 2.0 and Atom (`entry`/`id`/`summary`/`updated`), falling back from guid to link when needed. `sync.ts` polls active feeds whose `last_checked_at` is older than 15 minutes, creates one draft post per new item (target channels from `feed.targets`, body from `feed.template` with `{{title}}`, `{{link}}`, `{{content}}` replaced), updates `last_seen_guid` and `last_checked_at`, and never publishes. The cron worker calls it best effort. The accounts page gets an RSS tab: add feed (URL, channel checkboxes, template), list with last checked, delete.

- [ ] **Step 4: Run tests to verify they pass**

Run: `bunx vitest run src/lib/social/rss`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/social/rss src/app/api/cron/social/route.ts src/app/dashboard/social/accounts src/app/dashboard/social/actions.ts
git commit -m "feat(extras): import RSS items as social drafts"
```

---

## Task 12: Evergreen recycling

**Files:**
- Create: `src/lib/social/recycle.ts`
- Modify: `src/lib/social/inputs.ts` (`recycleEveryDays` optional)
- Modify: `src/lib/social/posts.ts` (persist it)
- Modify: `src/lib/social/worker.ts` (recycle pass)
- Modify: `src/components/dashboard/social/composer.tsx` (toggle)
- Test: `src/lib/social/recycle.test.ts`

**Interfaces:**
- Produces: `recycleDecision(post: { status: PostStatus; recycledFrom: string | null }, lastPublishedAt: string | null, lastCloneAt: string | null, everyDays: number | null, now: string): boolean`; `recycleDue(limit?: number, deps?): Promise<number>`.

- [ ] **Step 1: Write the failing test**

```ts
import { expect, it } from "vitest";
import { recycleDecision } from "./recycle";

vi.mock("server-only", () => ({}));

it("recycles a published post after its interval, once", () => {
  const now = "2026-12-10T10:00:00.000Z";
  expect(recycleDecision({ status: "published", recycledFrom: null }, "2026-12-01T10:00:00.000Z", null, 7, now)).toBe(true);
  expect(recycleDecision({ status: "published", recycledFrom: null }, "2026-12-01T10:00:00.000Z", "2026-12-05T10:00:00.000Z", 7, now)).toBe(false);
  expect(recycleDecision({ status: "published", recycledFrom: null }, "2026-12-09T10:00:00.000Z", null, 7, now)).toBe(false);
});

it("never recycles a cancelled or queued post", () => {
  const now = "2026-12-10T10:00:00.000Z";
  expect(recycleDecision({ status: "cancelled", recycledFrom: null }, "2026-12-01T10:00:00.000Z", null, 7, now)).toBe(false);
  expect(recycleDecision({ status: "scheduled", recycledFrom: null }, "2026-12-01T10:00:00.000Z", null, 7, now)).toBe(false);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bunx vitest run src/lib/social/recycle.test.ts`
Expected: FAIL, cannot resolve `./recycle`.

- [ ] **Step 3: Implement**

`recycleDue` selects published posts with `recycle_every_days` set whose latest target publish is older than the interval and that have no newer clone (`recycled_from` chain), clones post + targets + media into a new post with `recycledFrom: original.id`, status `draft` (or `scheduled` at the next queue slot), and runs from the worker after publishing. `postInput` gains `recycleEveryDays: z.number().int().min(1).max(365).optional()`, persisted to the column; the composer shows a "Repeat every N days" toggle in the edit/create form.

- [ ] **Step 4: Run test to verify it passes**

Run: `bunx vitest run src/lib/social/recycle.test.ts`
Expected: PASS, 2 tests.

- [ ] **Step 5: Commit**

```bash
git add src/lib/social/recycle.ts src/lib/social/recycle.test.ts src/lib/social/inputs.ts src/lib/social/posts.ts src/lib/social/worker.ts src/components/dashboard/social/composer.tsx
git commit -m "feat(extras): recycle evergreen posts on a schedule"
```

---

## Task 13: Bulk CSV scheduling

**Files:**
- Create: `src/lib/social/csv.ts`
- Create: `src/app/dashboard/social/bulk/page.tsx`
- Create: `src/components/dashboard/social/bulk-import.tsx`
- Modify: `src/app/dashboard/social/actions.ts` (append `importCsv`)
- Test: `src/lib/social/csv.test.ts`

**Interfaces:**
- Produces: `CSV_HEADER = "date,time,platform,kind,content"`; `parseScheduledCsv(text: string): { rows: CsvRow[]; errors: { line: number; message: string }[] }`; `CsvRow = { line: number; scheduledAt: string; platform: Platform; kind: TargetKind; content: string }`; `importCsv(raw: string)` server action.

- [ ] **Step 1: Write the failing test**

```ts
import { expect, it } from "vitest";
import { parseScheduledCsv } from "./csv";

vi.mock("server-only", () => ({}));

it("parses valid rows and reports bad lines without stopping", () => {
  const csv = [
    "date,time,platform,kind,content",
    "2026-12-10,09:00,x,post,Hello",
    "2026-13-01,09:00,x,post,Bad date",
    "2026-12-11,10:30,instagram,reel,\"A reel, with a comma\"",
  ].join("\n");
  const { rows, errors } = parseScheduledCsv(csv);
  expect(rows).toHaveLength(2);
  expect(rows[0]).toMatchObject({ line: 2, platform: "x", kind: "post", content: "Hello" });
  expect(rows[1].content).toBe("A reel, with a comma");
  expect(errors).toEqual([{ line: 3, message: "Invalid date or time." }]);
});

it("rejects an unknown platform and a header mismatch", () => {
  expect(parseScheduledCsv("date,time,platform,kind,content\n2026-12-10,09:00,myspace,post,Hi").errors[0].message).toContain("Unknown platform");
  expect(parseScheduledCsv("a,b\n1,2").errors[0].message).toContain("date,time,platform,kind,content");
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bunx vitest run src/lib/social/csv.test.ts`
Expected: FAIL, cannot resolve `./csv`.

- [ ] **Step 3: Implement**

A small RFC-4180-aware parser (quoted fields, escaped quotes, CRLF), a header check, and per-line validation: real calendar date, `HH:mm`, platform and kind from the shared tables, content 1..5000, max 200 rows. The page (`requireAdmin`) renders the importer: textarea/file input, a preview table with errors, and Import. `importCsv` re-parses, resolves the account per platform (refusing rows with no connected account), creates each post via `createPost` with `source: "dashboard"`, and returns `{ created, skipped, errors }` shown as a summary. It never publishes.

- [ ] **Step 4: Run test to verify it passes**

Run: `bunx vitest run src/lib/social/csv.test.ts`
Expected: PASS, 2 tests.

- [ ] **Step 5: Commit**

```bash
git add src/lib/social/csv.ts src/lib/social/csv.test.ts src/app/dashboard/social/bulk src/components/dashboard/social/bulk-import.tsx src/app/dashboard/social/actions.ts
git commit -m "feat(extras): schedule posts in bulk from CSV"
```

---

## Task 14: Template and hashtag insertion in the composer

**Files:**
- Modify: `src/components/dashboard/social/composer.tsx`
- Modify: `src/app/dashboard/social/new/page.tsx` and `src/app/dashboard/social/[id]/page.tsx` (load templates and hashtag sets)

**Interfaces:**
- Consumes: `listTemplates()`, `listHashtagSets()` (Plan 3).

- [ ] **Step 1: Implement**

Add an "Insert" menu beside the master text: a template picker (applies `body` to the active channel override) and a hashtag-set picker (appends normalized tags). Both are plain client interactions over props; no new server logic.

- [ ] **Step 2: Verify**

Run: `bun run typecheck`
Expected: no new errors.
Manual: create a template and a hashtag set on the Ideas page, open the composer, insert each, and confirm the text and tags land in the active channel.

- [ ] **Step 3: Commit**

```bash
git add src/components/dashboard/social/composer.tsx src/app/dashboard/social/new/page.tsx "src/app/dashboard/social/[id]/page.tsx"
git commit -m "feat(extras): insert templates and hashtag sets in the composer"
```

---

## Task 15: End-to-end smoke test and notes

**Files:**
- Create: `docs/superpowers/notes/2026-12-09-direct-adapters-extras-smoke.md`

- [ ] **Step 1: Start a throwaway database and dev server**

Run: `POSTGRES_PASSWORD=smoke POSTGRES_PORT=55432 docker compose up -d postgres`, then `DATABASE_URL=postgres://olawole:smoke@127.0.0.1:55432/olawole bun run db:initialize` and `DATABASE_URL=... bun run dev`.
Expected: migration 0013 applies; the studio pages load.

- [ ] **Step 2: Exercise what is possible without platform apps**

Run the full suite. Parse a fixture RSS feed into drafts (or via the settings UI if the feed URL is reachable; otherwise record pending owner). Import a small CSV and confirm the posts appear on the calendar. Toggle recycling on a post and run the worker once. Open the composer's Insert menu. Record each result.

- [ ] **Step 3: Record and commit**

Write the table (check, command, result, pending owner). Pending owner includes every direct OAuth flow (no developer apps exist), live RSS fetches if the network is unavailable, and real recycling after a real publish. Commit only the notes file.

```bash
git add docs/superpowers/notes/2026-12-09-direct-adapters-extras-smoke.md
git commit -m "docs(direct): record the direct adapters and extras smoke test"
```
