# Social media and content studio

**Date:** 2026-12-07
**Audience:** a single administrator (the clinician owner)
**Builds on:** `docs/superpowers/specs/2026-12-04-platform-and-publishing-design.md`

## Outcome

One studio inside the existing dashboard that can connect YouTube, Facebook, Instagram, LinkedIn, TikTok, X and Threads; compose once with per-network variants; schedule on a calendar and a queue; publish reliably; pull back history, analytics and engagement; generate content, hooks and keywords with AI; hold a conversation with a Hermes-powered assistant; and expose the same calendar and article pipeline to external apps and agents through a documented REST API and an MCP server.

The studio is for one person. There is no multi-tenancy, no team roles and no client workspaces.

## Intent and why

The practice already owns its website, article CMS, media library, SEO research and editorial AI in this app. Social content is currently created and scheduled elsewhere. Bringing it into the same dashboard means one calendar for everything that gets published, the same brand voice everywhere, and a single place where an article can become a post, a reel script or a thread.

The API and MCP server exist because the owner wants other tools and agents to read and write the calendar without screen-scraping the dashboard. They are first-class product surfaces, not an afterthought.

## Goals

- Connect the seven named networks once and see their status in one place.
- Compose one idea and adapt it per network, with previews, limits and per-target overrides.
- Schedule on a month/week/day/list calendar and on recurring queue slots, with drag-to-reschedule.
- Publish through a provider adapter: Composio first, direct platform APIs alongside it.
- Track every target's state, error and retry so nothing is silently lost or double-posted.
- Pull published history, analytics and comments/DMs back in.
- Generate ideas, hooks, captions, threads, carousels, hashtags, SEO fields and keyword research with AI.
- Chat with a Hermes agent in the dashboard; Hermes can act on the studio through its MCP tools.
- Expose a documented REST API and MCP server for posts, calendar, articles, ideas, media, analytics and webhooks.
- Create and publish blog articles with full SEO fields from the API and MCP.
- Put every surface in the dashboard sidebar.

## Non-goals

- Multi-user, multi-tenant or agency workspaces.
- Paid ads management.
- Global social listening, competitor tracking or sentiment analysis across the web.
- A mobile app.
- Video editing or transcoding beyond validation.
- Auto-DM or auto-reply bots.
- Posting to Facebook personal profiles (the platform does not allow it; Pages only).

## Anti-goals

- A post silently disappearing, or the same post publishing twice.
- Credentials reaching the browser or a public log.
- An API or chatbot that can destroy content without scopes, audit and confirmation.
- The calendar being coupled to one publishing provider.
- A provider outage or quota stop taking down the whole studio; manual work must continue.

## Constraints and existing foundations

- Next.js 16.4.6 with breaking changes from older conventions. Read the bundled guides in `node_modules/next/dist/docs/` before writing code (AGENTS.md).
- React 19.3, TypeScript 5, Tailwind 4, shadcn-style components in `src/components/ui`, lucide icons, sonner toasts.
- PostgreSQL (compose runs `postgres:19`) through Drizzle 0.45.4. Schema lives in `src/lib/db/schema.ts`; migrations are generated into `./drizzle` by `bun run db:generate` and applied by the existing initialization script.
- Media lives in RustFS/S3 through the existing `media` table, admin upload helpers and `/media/[id]` route.
- Admin access is Better Auth plus `requireAdmin()`; the dashboard is `force-dynamic` and already gated.
- AI provider settings and encrypted secrets already exist (`ai_settings`, `integration_secrets`, `resolveAiConfig()`, `setSecret()`); reuse them rather than adding a second key store.
- Keyword research already exists with a free provider sidecar, a cache table and an admin-only route; reuse it.
- Composio free plan: 10,000 tool calls per month. This is a hard budget that shapes analytics and inbox polling.
- Hermes Agent (Nous Research, MIT) runs `hermes gateway`, which exposes an OpenAI-compatible API server on `127.0.0.1:8642` by default, authenticated with a bearer `API_SERVER_KEY`. It supports Chat Completions, Responses, a Runs API with SSE events, a Sessions API, approvals and MCP. The API server process has the agent's full toolset, including terminal access; treat it as a privileged internal service.
- Existing timezone setting (`site_settings.timezone`, default `Africa/Lagos`); store UTC, display in the site timezone.
- Tests are Vitest; run `bun run test`, `bun run typecheck`, `bun run lint`, `bun run build`.

## Approaches considered

### Publishing route

1. **Direct official APIs only.** No subscription, full control, full Story/Reel coverage where the platform allows it. Cost: seven developer apps, OAuth per network, review or sandbox rules, and permanent maintenance.
2. **Ayrshare unified API.** One integration for 13 networks at $149/month for one profile. Fast, but recurring cost and gaps (no Facebook Stories, YouTube video-only).
3. **Self-hosted Postiz.** AGPL, 30+ channels, already has an API and MCP. But it still needs per-network developer apps, a second system to run, and two UIs.
4. **Composio (chosen for now).** Managed OAuth apps, deep Facebook and Instagram toolkits (Page posts, Reels, Stories, insights, comments, Messenger), free plan sufficient for one person. Credentials live in Composio Cloud.

The owner chose 4 now with adapters for 1 alongside it, so a platform can move to direct API later without changing the studio. The interface is the contract; the provider is a detail.

### Assistant runtime

1. **Own LLM loop in the app.** Full control, but re-implements an agent: tools, memory, approvals, streaming, sessions.
2. **Hermes gateway (chosen).** Hermes is the agent; the app is an OpenAI-compatible client of its API server and registers its MCP server with Hermes for app actions. The owner already uses Hermes.
3. **Embedded Hermes subprocess.** Tighter coupling and lifecycle management for no benefit here.

The gateway is reached over HTTP from the Next.js server only. The browser never holds the Hermes key. Hermes remains a separate service, deployed on the same private network.

### API and MCP surface

1. **In-app Next.js route handlers (chosen).** Same database, same auth primitives, same deploy. The MCP server is a route too.
2. **Separate service.** More isolation but a second deployment, database access and auth model for a one-person product.

## Architecture

```
Browser (dashboard)
├─ server components + server actions
├─ /api/assistant/*  ──►  Hermes API server (hermes gateway)
│                              └─ MCP ──► /api/mcp ──► studio services ──► Postgres
├─ /api/v1/*  REST (API key auth)  ──► studio services ──► Postgres
└─ /api/mcp   MCP over HTTP (API key auth) ──► studio services

Cron worker ──► claim due targets ──► PublishAdapter ──► Composio / direct platform API
                                    └─ media URL ──► S3/RustFS (short-lived signed URL)

Sync worker ──► adapter reads ──► analytics, history, inbox tables
```

Three write paths into the same services: the dashboard, the REST API, and MCP. All three validate through the same Zod schemas and write the same audit log.

## Data model

New tables in `src/lib/db/schema.ts`, with the usual `created_at`/`updated_at` ISO timestamp helpers, check constraints for enums and indexes for the queries below.

### Core content

- **`social_accounts`** — one connected network account.
  `id uuid pk`, `platform` (check: youtube, facebook, instagram, linkedin, tiktok, x, threads), `provider` ('composio' | 'direct'), `connected_account_id text`, `external_id text`, `display_name`, `username`, `avatar_url`, `status` ('connected' | 'expired' | 'error' | 'disabled'), `capabilities jsonb`, `access_token_ciphertext`, `refresh_token_ciphertext`, `token_expires_at`, `metadata jsonb`, timestamps. Unique `(provider, connected_account_id)`.

- **`social_posts`** — the master content item.
  `id uuid pk`, `title` (internal), `body`, `link_url`, `status` ('idea' | 'draft' | 'ready' | 'scheduled' | 'publishing' | 'published' | 'partially_published' | 'failed' | 'cancelled'), `scheduled_at`, `timezone`, `article_id uuid references posts(id) on delete set null`, `source` ('dashboard' | 'api' | 'mcp' | 'article' | 'assistant' | 'rss'), `tags text[]`, `idempotency_key text unique`, `recycle_every_days int`, `recycled_from uuid references social_posts(id)`, `metadata jsonb`, timestamps. Indexes on `(status, scheduled_at)` and `scheduled_at`.

- **`social_post_targets`** — one platform/account/kind variant of a post, and the unit the worker publishes.
  `id uuid pk`, `post_id` fk cascade, `account_id` fk set null, `platform`, `kind` ('post' | 'story' | 'reel' | 'short' | 'video' | 'thread' | 'carousel' | 'document'), `content` (override; empty means use master), `title`, `options jsonb` (privacy, first comment, alt text, playlist, etc.), `status` ('draft' | 'scheduled' | 'publishing' | 'published' | 'failed' | 'skipped' | 'cancelled'), `scheduled_at`, `provider`, `provider_post_id`, `provider_url`, `error`, `attempts int default 0`, `next_attempt_at`, `published_at`, timestamps. Unique `(post_id, account_id, kind)`. Index `(status, next_attempt_at)`.

- **`social_post_media`** — `post_id`, `media_id` fk media, `position`, `alt`, unique `(post_id, media_id)`.

### Planning

- **`social_schedule_slots`** — `id`, `weekday smallint 1..7`, `time time`, `platform text null` (null = any), `account_id uuid null`, `capacity smallint default 1`, `active boolean`. The queue fills the next free slot.
- **`social_ideas`** — `id`, `title`, `notes`, `platforms text[]`, `status` ('inbox' | 'used' | 'archived'), `tags text[]`, `used_at`, timestamps.
- **`social_templates`** — `id`, `name`, `kind`, `body`, `platforms text[]`, timestamps.
- **`social_hashtag_sets`** — `id`, `name`, `tags text[]`, timestamps.
- **`social_feeds`** (optional phase) — `id`, `url`, `title`, `targets jsonb`, `template`, `active`, `last_checked_at`, `last_seen_guid`.

### Measurement and engagement

- **`social_analytics`** — per-target post metrics. `id`, `target_id` fk cascade, `bucket date`, `metrics jsonb` (normalized: impressions, reach, likes, comments, shares, saves, clicks), `raw jsonb`, unique `(target_id, bucket)`. Daily buckets; the recent seven days refresh on every sync and older buckets are backfilled once.
- **`social_account_analytics`** — account-level metrics for the follower trend. `id`, `account_id` fk cascade, `bucket date`, `metrics jsonb` (followers, impressions, engagement), `raw jsonb`, unique `(account_id, bucket)`.
- **`social_external_posts`** — read-only history of posts published outside the studio. `id`, `account_id` fk set null, `platform`, `external_id`, `body`, `media jsonb`, `permalink`, `published_at`, `metrics jsonb`, `fetched_at`, unique `(platform, external_id)`. Shown in the analytics/history view, not on the planning calendar.
- **`social_inbox_items`** — `id`, `account_id` fk cascade, `platform`, `kind` ('comment' | 'dm' | 'mention' | 'review'), `external_id`, `author_name`, `author_avatar`, `body`, `permalink`, `parent_external_id`, `received_at`, `read boolean`, `replied_at`, `reply_body`, `metadata jsonb`, unique `(platform, external_id)`.

### Integration

- **`api_keys`** — `id`, `name`, `prefix text unique`, `key_hash text unique` (SHA-256), `scopes text[]`, `created_at`, `last_used_at`, `revoked_at`.
- **`social_webhooks`** — `id`, `url`, `secret_ciphertext`, `events text[]`, `active`, `last_delivery_at`, `last_status int`.
- **`social_webhook_deliveries`** — `id`, `webhook_id` fk cascade, `event`, `payload jsonb`, `status` ('pending' | 'delivered' | 'failed'), `attempts`, `last_error`, `created_at`, `delivered_at`.
- **`provider_usage`** — `provider text`, `period_start date`, `calls int`, primary key `(provider, period_start)`. Tracks the Composio quota.
- **`audit_events`** — `id`, `actor` ('admin' | 'api:<key prefix>' | 'mcp:<key prefix>' | 'hermes' | 'worker'), `action`, `resource`, `resource_id`, `detail jsonb`, `ip`, `created_at`. Index on `created_at desc`.

### Assistant

- **`assistant_conversations`** — `id`, `title`, `hermes_session_id text`, `hermes_session_key text unique`, `model`, `archived boolean`, timestamps.
- **`assistant_messages`** — `id`, `conversation_id` fk cascade, `role` ('user' | 'assistant' | 'system' | 'tool'), `content`, `parts jsonb` (tool progress, reasoning, approvals), `hermes_run_id`, `created_at`.

## Accounts and publishing providers

### Connecting

- `/dashboard/social/accounts` lists one card per network with status, connected identity, avatar, capability chips, and Connect / Reconnect / Disconnect.
- **Composio (default):** the server creates a Composio connect link for the toolkit; the owner completes OAuth on the network's own page; the callback stores `connected_account_id` on `social_accounts`. The Composio API key lives in `integration_secrets` as `composio_api_key`.
- **Direct:** a per-platform OAuth route under `/api/social/oauth/[platform]` with state stored server-side (reuse the pattern of `google_oauth_states`), encrypted tokens in `social_accounts`, refresh before expiry. Direct credentials are added to `integration_secrets` (`meta_app_id`, `meta_app_secret`, `linkedin_client_id`, `linkedin_client_secret`, `x_client_id`, `x_client_secret`, `tiktok_client_key`, `tiktok_client_secret`; YouTube reuses the existing Google keys).
- Accounts can be disabled without deleting their history. Removing an account keeps published target history (`account_id` set null).
- A platform may have more than one connected account (for example a Composio connection and a direct one during migration). The accounts page groups cards by platform with an Add account action. Targets and queue slots carry `account_id`; the composer treats each connected account as its own channel; the API accepts an optional `accountId` on each target and defaults to the platform's only connected account, rejecting an ambiguous request with `422`.

### The adapter contract

```ts
export type PublishInput = {
  target: SocialTarget;      // platform, kind, resolved text, options
  account: SocialAccount;
  media: MediaAsset[];       // with short-lived public URLs
  idempotencyKey: string;    // target id
};

export type PublishResult = {
  providerPostId: string;
  url?: string;
  publishedAt: string;
};

export interface PublishAdapter {
  readonly provider: "composio" | "direct";
  supports(platform: Platform, kind: TargetKind): boolean;
  connectUrl?(): Promise<string>;
  publish(input: PublishInput): Promise<PublishResult>;
  analytics(result: PublishResult): Promise<MetricSnapshot>;
  listComments?(result: PublishResult): Promise<InboxItem[]>;
  reply?(item: InboxItem, body: string): Promise<void>;
}
```

`getAdapter(account)` resolves from a registry: `(provider, platform)` → implementation. Adding a direct implementation for one platform does not touch the calendar, composer, API or worker.

- **Composio adapter:** one mapping file per platform from our `kind` to Composio tool slugs and parameter builders (for example Instagram creates a media container and then publishes it; Facebook has separate page post, Reel and photo Story tools). Tool schemas are discovered and pinned at build time against the toolkit version. Every call increments `provider_usage`.
- **Direct adapters:** implement the same interface against each platform's Graph/HTTP API. No developer apps or paid API tiers exist today, so direct adapters ship code-complete but disabled until credentials are configured for that network; Composio stays the default. Recommended enablement order once apps exist: YouTube (existing Google OAuth), LinkedIn, X, Threads, then Meta, then TikTok, because that is roughly increasing approval pain.

### Capability matrix

Stored as data in `social_accounts.capabilities` and enforced in the composer. Verify each row against current platform docs during implementation.

| Platform | Text | Image | Video | Carousel | Story | Reel/Short | Thread |
|---|---|---|---|---|---|---|---|
| YouTube | — | — | yes | — | — | Shorts | — |
| Facebook | yes | yes | yes | multi-photo | photo (provider-dependent) | Reels | — |
| Instagram | caption | yes | yes | up to 10 | yes | Reels | — |
| LinkedIn | yes | yes | yes | documents | — | — | — |
| TikTok | caption | photo posts | yes | photo carousel | — | video | — |
| X | yes | yes | yes | — | — | — | thread |
| Threads | yes | yes | yes | up to 20 | — | — | — |

The composer never offers an unsupported combination; if the provider lacks one that the platform allows, it says so and offers to switch that account to a direct adapter when one is configured.

## Scheduler and publishing pipeline

### Worker

- New route `GET /api/cron/social`, protected by the existing `CRON_SECRET` bearer pattern, expected every minute (same deployment mechanism as `/api/cron/maintenance`).
- Claim due targets atomically:

```sql
update social_post_targets set status = 'publishing', attempts = attempts + 1
where id in (
  select id from social_post_targets
  where status = 'scheduled'
    and scheduled_at <= now()
    and (next_attempt_at is null or next_attempt_at <= now())
  order by scheduled_at
  for update skip locked
  limit 20
)
returning *;
```

- For each claimed target: resolve text and media, sign media URLs, call the adapter, then record success or failure.
- Success: `status='published'`, `provider_post_id`, `provider_url`, `published_at`; recompute the master post status.
- Failure classification:
  - Auth/permission (`401`/`403`): mark the account `expired`, target `failed` with an actionable message; no retry.
  - Validation (`400`/`422`): target `failed`; no retry.
  - Rate limit / network / 5xx: retry with backoff 1m, 5m, 30m, 2h, 6h, max 5 attempts, jitter.
- Crash recovery: targets stuck in `publishing` for more than 15 minutes return to `scheduled` (attempt already counted).
- Before any retry, if `provider_post_id` exists, mark published instead of reposting.
- Master status recomputation: `published` when every active target is terminal and at least one published; `partially_published` when some failed; `failed` when all failed; `scheduled` while any target is queued.
- The worker also processes recycling and (if enabled) feed polling in the same run, guarded by a last-run timestamp.

### Scheduling semantics

- `scheduled_at` is stored UTC; the UI displays the site timezone.
- A post can be a plain scheduled time or "add to queue", which picks the next free slot from `social_schedule_slots` honoring platform/account filters and capacity.
- Rescheduling one target does not move its siblings unless the owner chooses "move whole post".
- Cancelling a scheduled post marks targets `cancelled`; a target already publishing is not interrupted.

### Media

- Uploads reuse the media library and existing validation.
- Platforms fetch media by URL, so at publish time the worker creates short-lived signed URLs from the S3/RustFS origin (or uses the configured public media origin when present).
- Pre-flight checks per target: type, size, duration, aspect ratio, count. Violations block scheduling with a specific list. Video metadata comes from the existing mediabunny helpers. No transcoding in this version.

## Composer and calendar

### Composer (`/dashboard/social/new` and an edit drawer)

- Master text, internal title, link with UTM builder, media picker (existing library), tags and optional article link.
- Channel selector; each selected channel gets a tab with a live preview, character counter and limit warning, and optional overrides: caption, title, first comment, alt text, privacy, hashtags, kind (post/story/reel/short/thread/carousel).
- Per-platform validation before save: unsupported kind, over limit, missing required media, too many media, bad aspect.
- AI actions in context: generate caption, hook options, per-platform variants, hashtags, thread split, carousel slides, shorten for X, expand for LinkedIn.
- Actions: Save draft, Schedule (date/time picker), Add to queue, Publish now. Publishing requires an extra confirmation listing the exact channels.
- A post can be saved with only some channels filled; empty targets are skipped.

### Calendar (`/dashboard/social`)

- Month, week, day and list views.
- Each entry shows platform icons, status color and time; a partial-failure entry is visibly distinct.
- Drag to reschedule (single target or whole post), with an undo toast.
- Filters: platform, account, status, tag, article.
- Side panel for the selected day: queue slots and the next free times.
- "New post" button, plus quick-create on a day.
- Status strip: connected accounts, failed targets, last cron run, Composio quota used.

## AI content tools

Reuse `resolveAiConfig()` and the existing provider settings. A social AI module (`src/lib/social/ai.ts`) defines prompt/response contracts with Zod validation, one bounded call each, server-side only. Failures never block manual editing.

- **Ideas:** topic → N idea cards with angle and suggested platforms.
- **Hooks:** draft or topic → ranked hook options with the platform they suit.
- **Captions/variants:** master → per-platform caption within each limit, same facts, different register.
- **Thread:** master → X thread (first post sells it, one idea per post, weighted character count).
- **Carousel:** master → slide-by-slide outline for LinkedIn document or Instagram carousel.
- **Hashtags:** content → a short set per platform, merged with saved hashtag sets.
- **SEO:** article draft → title, description, slug, OG suggestions with length warnings.
- **Repurpose:** a published article → one draft post per platform, linked back to the article.
- **Performance summary:** analytics range → a plain-language read of what worked.
- **Keyword research:** reuse the existing keyword module and `/api/seo/keywords`; the social context adds search-intent phrasing and hashtag suggestions on top of the same cached report.

All generated text is a proposal. Nothing is published or overwritten without the owner applying it.

## Dashboard assistant (Hermes)

### Runtime

- Hermes runs `hermes gateway` with `API_SERVER_ENABLED=true` and `API_SERVER_KEY`. The studio stores the key as `hermes_api_key` in `integration_secrets`; `HERMES_GATEWAY_URL` (default `http://127.0.0.1:8642`) and an optional `HERMES_MODEL` come from the environment.
- The studio server proxies every request. The browser never sees the gateway or key.
- No LLM fallback inside this feature: if the gateway is unreachable, the UI says so and links to setup instructions. The editor's own AI suggestions keep working independently.

### API use

- Health and discovery: `GET /health`, `GET /v1/models`, `GET /v1/capabilities`.
- Conversations: create a Hermes session (`POST /api/sessions`) when a studio conversation is created; store `hermes_session_id` and a stable `hermes_session_key` (`studio:assistant:<conversation id>`) for memory scoping.
- Turns: `POST /v1/runs` with `input`, `session_id` and studio `instructions` (brand voice, current date, "use studio MCP tools; ask before destructive actions"). Subscribe to `GET /v1/runs/{id}/events` (SSE), persist the run id, and normalize events for the UI: text deltas, `tool.started`, `tool.completed`, `message.interim`, `approval.request`, terminal status.
- Controls: `POST /v1/runs/{id}/stop`, `POST /v1/runs/{id}/approval`, `POST /v1/runs/{id}/clarify`.
- Idempotency: send `Idempotency-Key` per user message so a network retry cannot run twice.

### Studio proxy routes (admin session only)

- `GET /api/assistant/health`
- `POST /api/assistant/conversations`
- `POST /api/assistant/conversations/[id]/messages` (starts a run; streams normalized SSE)
- `POST /api/assistant/runs/[runId]/stop`
- `POST /api/assistant/runs/[runId]/approval`

### Tools for Hermes

Hermes acts on the studio through the MCP server below. The Developer page shows the MCP endpoint, a generated API key and the exact snippet to register it with Hermes, taken from Hermes' current MCP documentation at implementation time.

### UI (`/dashboard/assistant`)

Conversation list, streaming transcript, tool-progress rows ("searching calendar", "creating LinkedIn draft"), approval cards, stop button, image attachment, and quick actions (Plan my week, Turn this article into posts, What performed well). A "send to composer" action turns a draft in chat into an editable post.

## REST API

- Base path `/api/v1`. JSON in and out. `Authorization: Bearer <api key>` or `X-API-Key`.
- Keys are created on the Developer page: name, scopes, shown once, stored as SHA-256 hash plus a visible prefix, revocable, with `last_used_at`.
- Scopes: `calendar:read`, `calendar:write`, `posts:read`, `posts:write`, `articles:read`, `articles:write`, `ideas:read`, `ideas:write`, `media:read`, `media:write`, `analytics:read`, `accounts:read`, `webhooks:manage`.
- Pagination: cursor (`created_at`, `id`), `limit` max 100. Filters: `from`, `to`, `status`, `platform`, `articleId`, `tag`.
- Idempotency: `Idempotency-Key` header on post creation; the key is stored on the created row and a replay returns the same post. Updates and deletes are naturally idempotent.
- Rate limits per key: 60 requests/minute general, 10/minute for publish actions. `429` includes `Retry-After`.
- Error shape: `{ "error": { "code": "...", "message": "...", "details": ... } }`.
- OpenAPI 3.1 document served at `/api/v1/openapi.json`, rendered on the Developer page with copyable examples.

| Method | Path | Scope | Purpose |
|---|---|---|---|
| GET | `/accounts` | accounts:read | Connected accounts and status |
| GET | `/calendar?from&to` | calendar:read | Posts grouped by day for a range |
| GET | `/posts` | posts:read | List/filter posts with targets |
| POST | `/posts` | posts:write | Create draft or scheduled post |
| GET/PATCH/DELETE | `/posts/{id}` | posts:read/write | Read, reschedule, edit, cancel |
| POST | `/posts/{id}/publish` | posts:write | Publish now |
| POST | `/posts/{id}/cancel` | posts:write | Cancel queued targets |
| GET/PUT | `/slots` | calendar:read/write | Read or replace queue slots |
| GET/POST | `/ideas` | ideas:read/write | Idea backlog |
| GET | `/analytics?from&to` | analytics:read | Aggregated metrics |
| GET | `/articles` | articles:read | List articles |
| POST | `/articles` | articles:write | Create article with SEO fields |
| GET/PATCH/DELETE | `/articles/{id}` | articles:read/write | Article lifecycle |
| POST | `/articles/{id}/publish` | articles:write | Publish and return canonical URL |
| GET | `/media` | media:read | List media |
| POST | `/media` | media:write | Multipart upload |
| POST | `/media/import` | media:write | Import from a URL (SSRF-guarded) |
| GET/POST/DELETE | `/webhooks` | webhooks:manage | Webhook subscriptions |

### Post payload

```json
{
  "title": "World AIDS Day reminder",
  "body": "Master caption…",
  "scheduledAt": "2026-12-08T09:00:00+01:00",
  "mediaIds": ["…"],
  "tags": ["hiv", "prevention"],
  "targets": [
    { "platform": "instagram", "kind": "reel", "content": "Short version…" },
    { "platform": "x", "kind": "post", "content": "Punchier version…" }
  ],
  "source": "api"
}
```

Without `scheduledAt` the post is a draft. `publishNow` on create or `/publish` triggers immediate publication. Each target may carry `accountId`; it is optional when a platform has exactly one connected account and required when it has several.

### Webhooks

- Events: `post.scheduled`, `post.published`, `post.failed`, `article.published`, `inbox.message`.
- Delivery: `POST` JSON with `X-Studio-Event`, `X-Studio-Delivery`, and `X-Studio-Signature: t=<unix>,v1=<hex HMAC-SHA256 of t.payload>`.
- Retries: 1m, 5m, 30m, 2h, 6h; visible delivery log.

## MCP server

- Endpoint: `POST /api/mcp` implementing MCP Streamable HTTP JSON-RPC (`initialize`, `tools/list`, `tools/call`, `resources/list`, `resources/read`, `prompts/list`, `prompts/get`). Bearer API key authentication, same scopes as REST. Use the official MCP TypeScript SDK if it is compatible with this Next version; otherwise a minimal, spec-tested JSON-RPC handler.
- One server serves both external agents and the in-dashboard Hermes assistant.

Tools (scope in parentheses):

| Tool | Purpose |
|---|---|
| `calendar_list` (calendar:read) | Posts and targets for a date range |
| `post_get` (posts:read) | One post with targets and status |
| `post_create` (posts:write) | Create draft/scheduled post with targets |
| `post_update` (posts:write) | Edit content, targets, schedule |
| `post_schedule` (calendar:write) | Set or move the scheduled time |
| `post_publish_now` (posts:write) | Publish immediately |
| `post_cancel` (posts:write) | Cancel queued targets |
| `ideas_list` / `ideas_create` (ideas:read/write) | Idea backlog |
| `article_list` / `article_get` (articles:read) | Articles |
| `article_create` / `article_update` (articles:write) | Full SEO fields and content |
| `article_publish` (articles:write) | Publish and return the URL |
| `media_list` / `media_import_url` (media:read/write) | Assets |
| `analytics_summary` (analytics:read) | Range summary |
| `accounts_list` (accounts:read) | Connected accounts |

Resources: `studio://brand-voice`, `studio://platform-limits`, `studio://upcoming-calendar`. Prompts: `hook-ideas`, `article-to-social`, `weekly-plan`.

Every tool call is audited as `mcp:<key prefix>`. Destructive tools (`post_cancel`, deleting via update) ask for confirmation in the assistant UI through Hermes approvals.

## Articles and SEO

The existing `posts` table, editor and public renderer are the article system. The API and MCP add headless creation on top of it.

- Article input: `title`, optional `slug` (auto-generated and de-duplicated), `excerpt`, content as sanitized HTML or Tiptap JSON, `coverMediaId`, `category`, `tags`, `seoTitle`, `seoDescription`, `ogTitle`, `ogDescription`, `ogImageUrl`, `status` ('draft' | 'published'), optional `publishedAt`.
- Validation reuses the existing sanitizer and reading-time logic. SEO quality is reported as warnings (title over 60, description over 155, missing excerpt/tags/cover), never as a hard failure.
- Publishing returns `{ id, slug, url, status }` with the canonical public URL, and the sitemap/metadata already handle the rest.
- Article → social: a dashboard action and AI tool create linked social drafts from a published article.
- Social → article: a post can be expanded into a long-form draft with AI and opened in the article editor.

## Analytics, history and inbox

- Sync worker `GET /api/cron/social-sync` (every 15 minutes, CRON_SECRET) pulls:
  - account-level and per-post metrics into daily analytics buckets (recent seven days refreshed each sync, older buckets backfilled once),
  - published history from the platforms into `social_external_posts` so posts made outside the studio are visible in analytics,
  - comments/mentions/DMs into `social_inbox_items` for the kinds each adapter declares it supports.
- Inbox is capability-driven and best effort. Every adapter publishes a supported-kinds list (comments, mentions, DMs, replies); the sync only pulls those and the UI only offers replies where `reply` is implemented. No platform is promised a kind it cannot back, and phase 4 ships whatever the connected adapters support.
- Quota discipline for Composio: publishing is priority; sync is budgeted. Analytics refresh for a target at most every 6 hours, inbox at most every 15 minutes during a configurable active window, and everything stops at 80% of the monthly quota except publishing and manual refresh.
- Analytics page: follower trend, reach/engagement, top posts, per-platform comparison, best posting time suggestion from observed performance.
- Inbox page: unified list with filters, read/mark, reply (adapter `reply` where supported), link to the original.

## Navigation and screens

`src/components/dashboard/nav.tsx` gains grouped sections:

```
Practice
  Overview              /dashboard
  Consultations         /dashboard/bookings
  Schedule              /dashboard/schedule
  Prices and durations  /dashboard/services
Studio
  Calendar              /dashboard/social
  New post              /dashboard/social/new
  Ideas                 /dashboard/social/ideas
  Inbox                 /dashboard/social/inbox
  Analytics             /dashboard/social/analytics
  Articles              /dashboard/articles
  Media                 /dashboard/media
Tools
  Assistant             /dashboard/assistant
  Accounts              /dashboard/social/accounts
  Developer             /dashboard/social/developer
Settings                /dashboard/settings
```

`/dashboard/social/accounts` has tabs for connections, queue slots, brand voice and studio preferences. `/dashboard/social/developer` holds API keys, MCP setup, webhooks, the OpenAPI link and the audit log.

## Settings and secrets

New `integration_secrets` keys: `composio_api_key`, `hermes_api_key`, and the direct-provider credentials listed above. `HERMES_GATEWAY_URL`, `HERMES_MODEL` and `CRON_SECRET` stay in the environment. Brand voice, default hashtags, queue slots, UTM defaults and inbox sync window live in the database. API keys and webhook secrets are generated by the app; webhook secrets are encrypted with the existing crypto helpers and shown once.

## Security

- Dashboard, API and MCP all require authentication. Dashboard uses the admin session; API and MCP use hashed API keys with scopes.
- The Hermes gateway key never leaves the server, the gateway binds loopback or a private network, and its powerful terminal toolset is never exposed publicly.
- Composio and direct tokens are encrypted at rest; account responses redact them.
- MCP tools and REST endpoints share one scope check; every write is audited.
- Destructive assistant actions surface a Hermes approval card; the API can only cancel scheduled work unless the caller holds `posts:write`.
- Webhooks are signed; inbound media import is SSRF-guarded (no private addresses, size and type limits).
- Rate limits per key; publish actions additionally limited per minute.
- CSRF protection on dashboard mutations follows the existing server-action and origin-check patterns.

## Quotas, reliability and observability

- `provider_usage` is incremented on every Composio call; the Developer page and calendar status strip show the month's usage against 10,000.
- Retry and crash-recovery rules above prevent lost or duplicate posts.
- Account expiry is visible and blocks scheduling to that account until reconnected.
- The worker records its last run in `app_config`; the dashboard warns when it is stale.
- Failures optionally send an email through the existing notification infrastructure.
- Logs never include tokens, API keys or full webhook secrets.

## Testing and verification

Unit (Vitest):

- Adapter registry resolution and capability checks per platform/kind.
- Composio parameter builders per platform with fixture payloads.
- Scheduler claim, retry classification, backoff, crash recovery and master-status recomputation against a test database.
- Queue slot selection with platform filters and capacity.
- API key hashing, scope enforcement, rate limiting and idempotent post creation.
- MCP JSON-RPC handshake, tool schema validation and scope denial.
- Article create/update/publish mapping including SEO fields and slug de-duplication.
- Hermes event normalization (text delta, tool events, approval, terminal status) and SSE parsing, including keepalive comments.
- AI response schemas and platform limit validation.

Integration:

- Create a post through the REST API, see it on the calendar, run the worker with a fake adapter, observe `published`, webhook delivery and audit rows.
- Create and publish an article through MCP, then load its public page and metadata.
- Assistant proxy against a stub Hermes server: streaming, stop, approval, session persistence.
- Media upload → signed URL at publish time.

Manual:

- Connect each network once and publish a real post per supported kind where safe.
- Calendar drag/undo, composer validation, quota warnings, account expiry.
- Verify the dashboard pages with JavaScript disabled where they are server-rendered.

Commands: `bun run test`, `bun run typecheck`, `bun run lint`, `bun run build`.

## Phasing

1. **Foundation.** Schema and migrations, sidebar, accounts page with Composio connect, composer, calendar views, queue slots, worker and publishing to all seven networks through Composio, API keys, REST core (accounts/calendar/posts), MCP core, Developer page.
2. **Content pipeline.** Articles API and MCP, SEO assist, article ↔ social repurposing, AI tools (ideas, hooks, captions, threads, carousels, hashtags), ideas, templates and hashtag sets.
3. **Assistant.** Hermes gateway client, conversation persistence, streaming chat UI with tool progress and approvals, MCP registration instructions, quick actions.
4. **Measure and engage.** Analytics sync and charts, inbox, history sync, webhooks, failure notifications, best-time suggestions.
5. **Direct adapters (migration-ready).** Build the OAuth plumbing and adapter implementations for each network behind the existing interface. They remain disabled until that network's developer app, review and tier exist; each enabled account can then move off Composio. No approved developer apps exist at the time of this design.
6. **Extras.** RSS auto-import, evergreen recycling, bulk CSV scheduling, template library polish.

## Decisions left to the builder

- Chart rendering (lightweight custom SVG vs a chart dependency).
- MCP SDK choice and transport details for this Next version.
- Exact Composio tool slugs, parameter mapping and pinned toolkit versions per platform.
- Signed media URL TTL and whether a public media origin is configured.
- Video transcoding (explicitly deferred; validation only in this version).
- Rate-limit numbers, queue capacity semantics and retry jitter.
- Hermes deployment topology (same host, compose service or external) and its MCP registration snippet.
- OAuth callback base URLs for direct adapters.
- Approval UX details for destructive assistant actions.
