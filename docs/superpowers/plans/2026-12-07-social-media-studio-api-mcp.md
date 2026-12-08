# Social Media Studio External API and MCP Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Expose the studio's calendar, posts, articles and media to external apps and agents through a documented, scoped REST API and an MCP server, with a Developer page for keys, docs and audit.

**Architecture:** API keys (hashed, scoped) authenticate both surfaces. REST lives under `/api/v1` as thin Next.js route handlers over the existing studio services. MCP is a stateless Streamable-HTTP JSON-RPC endpoint at `/api/mcp` whose tools reuse the same services and scopes. Articles are created through an extracted article service shared with the dashboard editor. The Hermes assistant consumes the same MCP endpoint.

**Tech Stack:** Next.js 16.4.6, React 19.3, TypeScript 5, Drizzle ORM 0.45.4 on PostgreSQL, Zod 4 (`z.toJSONSchema`), Vitest 5, Node `crypto`, AWS S3/RustFS for media.

**Spec:** `docs/superpowers/specs/2026-12-07-social-media-content-studio-design.md`

## Global Constraints

- Single administrator, no multi-tenancy. The Developer page and its server actions call `await requireAdmin()`. External API and MCP callers use API keys only.
- Next.js 16.4.6 has breaking changes. Read the relevant guide in `node_modules/next/dist/docs/` before writing route handlers.
- Store timestamps in UTC; display in `site_settings.timezone`.
- Never log, return or render access tokens, refresh tokens or API keys. A key is shown once at creation and stored only as a SHA-256 hash plus a prefix.
- Every API/MCP write is audited in `audit_events` with the key prefix as actor.
- Errors use `{ "error": { "code", "message", "details"? } }`; success responses are plain JSON with `Cache-Control: no-store`.
- Rate limits: 60 requests/minute per key, 10/minute for publish actions.
- Tests: `bunx vitest run <path>`. Typecheck: `bun run typecheck`. Lint: `bun run lint`. Build: `bun run build`.
- Imports use the `@/` alias. Server-only modules start with `import "server-only";` and their tests mock it with `vi.mock("server-only", () => ({}))`.
- Follow existing patterns: route handlers like `src/app/api/seo/keywords/route.ts`, services like `src/lib/social/posts.ts`, tests like `src/lib/social/worker.test.ts`.

## Review Focus

1. **Scope bypass.** A valid key without the endpoint's scope must receive 403 and the handler must never run. Pinned by the auth test in Task 3 and the route test in Task 6.
2. **Idempotent create.** Replaying `POST /api/v1/posts` with the same `Idempotency-Key` returns the original post, never a second one. Pinned by the idempotent-create test in Task 7.
3. **SSRF.** `POST /api/v1/media/import` must reject loopback, private, link-local and non-HTTP URLs before any fetch. Pinned by the URL guard tests in Task 10.
4. **Live-post clobbering.** A PATCH or reschedule of a publishing target must 409, not overwrite it. Pinned by the API-level test in Task 7 (and Plan 1's guards).
5. **MCP protocol errors.** Unknown tools, malformed params and bad JSON must return JSON-RPC errors with correct codes, never an unhandled 500. Pinned by the MCP core tests in Task 12.

---

## Task 1: Close the parked `updatePost` transaction hang

**Files:**
- Modify: `src/lib/social/posts.ts` (`updatePost`, `resolveTargets`, `insertPostMedia`)
- Test: `src/lib/social/posts.test.ts`

**Interfaces:**
- Consumes: the existing `updatePost(id, input)`.
- Produces: no new export; `resolveTargets` and `insertPostMedia` take the transaction handle they run on.

- [ ] **Step 1: Write the failing test**

Extend `posts.test.ts` so the mocked transaction callback receives a **distinct** `tx` object (not the same object as `getDb()`), and assert that the `social_post_media` insert and the target lookup are invoked on that `tx`. The test must fail today because `insertPostMedia(id, targets)` calls `getDb()`.

- [ ] **Step 2: Run test to verify it fails**

Run: `bunx vitest run src/lib/social/posts.test.ts`
Expected: FAIL, the media insert was called on the pool instead of the transaction.

- [ ] **Step 3: Thread the transaction**

Change the helpers to accept the transaction as their first parameter (`resolveTargets(tx, ...)`, `insertPostMedia(tx, ...)`) and call them with the `tx` from `updatePost`'s transaction. Keep the standalone callers (if any) passing `getDb()`. No behavior change otherwise.

- [ ] **Step 4: Run tests to verify they pass**

Run: `bunx vitest run src/lib/social/posts.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/social/posts.ts src/lib/social/posts.test.ts
git commit -m "fix(social): run post media writes inside the update transaction"
```

---

## Task 2: API keys and audit tables

**Files:**
- Modify: `src/lib/db/schema.ts`
- Generate: `drizzle/0008_*.sql`
- Modify: `src/lib/types.ts` (only if shared union types are needed)
- Test: covered by Task 3's services; the migration is verified in Task 15.

**Interfaces:**
- Produces: Drizzle tables `apiKeys` and `auditEvents`.

- [ ] **Step 1: Add the tables**

- `api_keys`: `id uuid pk defaultRandom`, `name text not null`, `prefix text not null unique`, `key_hash text not null unique`, `scopes text[] not null default '{}'`, `created_at`, `last_used_at isoTimestamp`, `revoked_at isoTimestamp`.
- `audit_events`: `id uuid pk defaultRandom`, `actor text not null` (e.g. `api:ab12cd34`), `action text not null`, `resource text not null`, `resource_id text`, `detail jsonb not null default '{}'`, `ip text`, `created_at`. Index `(created_at desc)`.

Use the file's existing `isoTimestamp`, `createdAt()` helpers and snake_case app-table style. No check constraints are needed beyond the existing timestamp types.

- [ ] **Step 2: Generate the migration**

Run: `bun run db:generate`
Expected: a new SQL file under `drizzle/` creating both tables and the index. Review it and commit it.

- [ ] **Step 3: Commit**

```bash
git add src/lib/db/schema.ts drizzle/
git commit -m "feat(api): add api key and audit tables"
```

---

## Task 3: API key generation, parsing and verification

**Files:**
- Create: `src/lib/api/keys.ts`
- Create: `src/lib/api/scopes.ts`
- Test: `src/lib/api/keys.test.ts`

**Interfaces:**
- Produces: `SCOPES`, `Scope`, `scopeLabel(scope)`; `API_KEY_PREFIX = "sms"`; `generateApiKey(random?: (n: number) => Buffer): { key: string; prefix: string; hash: string }`; `hashApiKey(key: string): string`; `parseApiKey(key: string): { prefix: string } | null`; `verifyApiKey(raw: string, lookup: (prefix: string) => Promise<{ key_hash: string; scopes: string[]; revoked_at: string | null } | null>): Promise<{ ok: true; scopes: Scope[] } | { ok: false; reason: "invalid" | "revoked" }>`.

- [ ] **Step 1: Write the failing test**

```ts
// src/lib/api/keys.test.ts
import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { generateApiKey, hashApiKey, parseApiKey, verifyApiKey } from "./keys";

vi.mock("server-only", () => ({}));

it("generates a prefixed key and stores only its hash", () => {
  const { key, prefix, hash } = generateApiKey(() => Buffer.alloc(24, 7));
  expect(key).toMatch(/^sms_[a-f0-9]{8}_[A-Za-z0-9_-]+$/);
  expect(key.startsWith(`sms_${prefix}_`)).toBe(true);
  expect(hash).toBe(createHash("sha256").update(key).digest("hex"));
  expect(hashApiKey(key)).toBe(hash);
});

it("parses only well-formed keys", () => {
  expect(parseApiKey("sms_ab12cd34_secret")).toEqual({ prefix: "ab12cd34" });
  expect(parseApiKey("nope")).toBeNull();
  expect(parseApiKey("sms_ZZZZZZZZ_secret")).toBeNull();
});

it("verifies against the stored hash and revocation", async () => {
  const { key, prefix, hash } = generateApiKey();
  const row = { key_hash: hash, scopes: ["posts:read"], revoked_at: null };
  await expect(verifyApiKey(key, async () => row)).resolves.toEqual({ ok: true, scopes: ["posts:read"] });
  await expect(verifyApiKey(key, async () => ({ ...row, key_hash: "0".repeat(64) })))
    .resolves.toEqual({ ok: false, reason: "invalid" });
  await expect(verifyApiKey(key, async () => ({ ...row, revoked_at: "2026-12-07T00:00:00.000Z" })))
    .resolves.toEqual({ ok: false, reason: "revoked" });
  await expect(verifyApiKey(`${prefix}`, async () => row)).resolves.toEqual({ ok: false, reason: "invalid" });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bunx vitest run src/lib/api/keys.test.ts`
Expected: FAIL, cannot resolve `./keys`.

- [ ] **Step 3: Implement**

`scopes.ts` exports `SCOPES = ["calendar:read", "calendar:write", "posts:read", "posts:write", "articles:read", "articles:write", "ideas:read", "ideas:write", "media:read", "media:write", "analytics:read", "accounts:read", "webhooks:manage"] as const`, the `Scope` type and human labels.

`keys.ts` (server-only): the key is `sms_<prefix>_<secret>`, where `prefix` is 8 lowercase hex characters from `random(4).toString("hex")` and `secret` is `random(24).toString("base64url")`. The hash is SHA-256 hex of the full key. `parseApiKey` matches `/^sms_([a-f0-9]{8})_[A-Za-z0-9_-]{20,}$/`. `verifyApiKey` parses, looks up by prefix, compares hashes with `safeEqual` from `@/lib/crypto`, checks revocation, and filters stored scopes through `SCOPES`.

- [ ] **Step 4: Run test to verify it passes**

Run: `bunx vitest run src/lib/api/keys.test.ts`
Expected: PASS, 3 tests.

- [ ] **Step 5: Commit**

```bash
git add src/lib/api/keys.ts src/lib/api/scopes.ts src/lib/api/keys.test.ts
git commit -m "feat(api): generate, parse and verify scoped api keys"
```

---

## Task 4: API HTTP helpers and rate limiting

**Files:**
- Create: `src/lib/api/http.ts`
- Create: `src/lib/api/rate-limit.ts`
- Test: `src/lib/api/http.test.ts`
- Test: `src/lib/api/rate-limit.test.ts`

**Interfaces:**
- Produces: `ApiHttpError` (with `status`, `code`, `details`), `apiError(status, code, message, details?)`, `apiJson(value, init?)`, `readJson<T>(request: Request, schema: z.ZodType<T>): Promise<T>`; `rateLimit(key: string, limit: number, now?: number): { ok: true } | { ok: false; retryAfter: number }`, `resetRateLimits()`.

- [ ] **Step 1: Write the failing tests**

```ts
// src/lib/api/http.test.ts
import { z } from "zod";
import { expect, it } from "vitest";
import { apiError, ApiHttpError, readJson } from "./http";

vi.mock("server-only", () => ({}));

it("uses the documented error envelope", async () => {
  const response = apiError(403, "forbidden", "This key lacks posts:write.", { scope: "posts:write" });
  expect(response.status).toBe(403);
  expect(await response.json()).toEqual({
    error: { code: "forbidden", message: "This key lacks posts:write.", details: { scope: "posts:write" } },
  });
  expect(response.headers.get("cache-control")).toBe("no-store");
});

it("rejects wrong content types and invalid bodies", async () => {
  const schema = z.object({ title: z.string().min(1) });
  await expect(readJson(new Request("http://x", { method: "POST", body: "{}" }), schema))
    .rejects.toMatchObject({ status: 415 });
  await expect(readJson(new Request("http://x", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }), schema))
    .rejects.toBeInstanceOf(ApiHttpError);
  await expect(readJson(new Request("http://x", { method: "POST", headers: { "content-type": "application/json" }, body: "{\"title\":\"ok\"}" }), schema))
    .resolves.toEqual({ title: "ok" });
});
```

```ts
// src/lib/api/rate-limit.test.ts
import { beforeEach, expect, it } from "vitest";
import { rateLimit, resetRateLimits } from "./rate-limit";

beforeEach(resetRateLimits);

it("allows the limit then reports a retry window", () => {
  const now = Date.parse("2026-12-07T10:00:00Z");
  for (let i = 0; i < 60; i++) expect(rateLimit("k", 60, now).ok).toBe(true);
  expect(rateLimit("k", 60, now)).toMatchObject({ ok: false });
  expect(rateLimit("k", 60, now + 60_001).ok).toBe(true);
});

it("isolates keys", () => {
  const now = Date.now();
  for (let i = 0; i < 60; i++) rateLimit("a", 60, now);
  expect(rateLimit("b", 60, now).ok).toBe(true);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `bunx vitest run src/lib/api/http.test.ts src/lib/api/rate-limit.test.ts`
Expected: FAIL, cannot resolve the modules.

- [ ] **Step 3: Implement**

`http.ts` (server-only): `ApiHttpError extends Error` with `status`, `code`, `details`; `apiError` builds `Response.json({ error: { code, message, ...(details === undefined ? {} : { details }) } }, { status, headers: { "Cache-Control": "no-store" } })`; `apiJson` adds the same header; `readJson` requires a JSON content type (else `ApiHttpError(415, "unsupported_media_type", ...)`), parses the body, validates with the schema and throws `ApiHttpError(400, "invalid_request", "Check the request body.", issues)` on failure.

`rate-limit.ts` keeps a module-level `Map<string, { windowStart: number; count: number }>` in a fixed one-minute window; `resetRateLimits()` clears it. It is intentionally process-local: with one admin and one server it is enough, and a note in the file says a multi-instance deploy needs a database-backed limiter.

- [ ] **Step 4: Run tests to verify they pass**

Run: `bunx vitest run src/lib/api/http.test.ts src/lib/api/rate-limit.test.ts`
Expected: PASS, 4 tests.

- [ ] **Step 5: Commit**

```bash
git add src/lib/api/http.ts src/lib/api/rate-limit.ts src/lib/api/http.test.ts src/lib/api/rate-limit.test.ts
git commit -m "feat(api): add response envelope, body validation and rate limiting"
```

---

## Task 5: API authentication wrapper and audit log

**Files:**
- Create: `src/lib/api/auth.ts`
- Create: `src/lib/api/audit.ts`
- Test: `src/lib/api/auth.test.ts`
- Test: `src/lib/api/audit.test.ts`

**Interfaces:**
- Consumes: Task 3 keys/scopes, Task 4 errors, `apiKeys`/`auditEvents` from Task 2.
- Produces: `ApiContext { keyId: string; prefix: string; scopes: Scope[]; ip: string | null }`; `requireApiKey(request: Request, scope?: Scope, deps?: { lookup?, touch? }): Promise<ApiContext>`; `withApiKey(request: Request, scope: Scope | undefined, handle: (ctx: ApiContext) => Promise<Response>): Promise<Response>`; `audit(event: AuditEvent, db?: unknown): Promise<void>`.

- [ ] **Step 1: Write the failing tests**

```ts
// src/lib/api/auth.test.ts
import { expect, it } from "vitest";
import { generateApiKey } from "./keys";
import { requireApiKey } from "./auth";

vi.mock("server-only", () => ({}));

it("rejects missing, malformed and revoked keys", async () => {
  await expect(requireApiKey(new Request("http://x"), undefined, { lookup: async () => null }))
    .rejects.toMatchObject({ status: 401 });
  const { key, hash } = generateApiKey();
  await expect(requireApiKey(new Request("http://x", { headers: { authorization: `Bearer ${key}` } }), undefined, {
    lookup: async () => ({ key_hash: hash, scopes: [], revoked_at: "2026-12-07T00:00:00.000Z" }),
  })).rejects.toMatchObject({ status: 401 });
});

it("enforces scopes", async () => {
  const { key, hash } = generateApiKey();
  const request = new Request("http://x", { headers: { authorization: `Bearer ${key}` } });
  await expect(requireApiKey(request, "posts:write", {
    lookup: async () => ({ key_hash: hash, scopes: ["posts:read"], revoked_at: null }),
  })).rejects.toMatchObject({ status: 403, code: "forbidden" });
  await expect(requireApiKey(request, "posts:read", {
    lookup: async () => ({ key_hash: hash, scopes: ["posts:read"], revoked_at: null }),
  })).resolves.toMatchObject({ scopes: ["posts:read"] });
});
```

```ts
// src/lib/api/audit.test.ts
import { expect, it } from "vitest";
import { audit } from "./audit";

vi.mock("server-only", () => ({}));

it("stores the event without secrets", async () => {
  const rows: Record<string, unknown>[] = [];
  const db = { insert: () => ({ values: async (row: Record<string, unknown>) => { rows.push(row); } }) };
  await audit({ actor: "api:ab12cd34", action: "post.create", resource: "social_post", resourceId: "p1", ip: "127.0.0.1" }, db as never);
  expect(rows[0]).toMatchObject({ actor: "api:ab12cd34", action: "post.create", resource: "social_post", resource_id: "p1" });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `bunx vitest run src/lib/api/auth.test.ts src/lib/api/audit.test.ts`
Expected: FAIL, cannot resolve `./auth` and `./audit`.

- [ ] **Step 3: Implement**

`auth.ts` (server-only): read `Authorization: Bearer` or `X-API-Key`; missing → `ApiHttpError(401, "unauthorized", "Send an API key in the Authorization header.")`. Verify with `verifyApiKey` against a DB lookup (overridable for tests); invalid/revoked → 401. If a scope is required and absent → `ApiHttpError(403, "forbidden", \`This key lacks ${scope}.\`, { scope })`. Apply `rateLimit(\`key:${keyId}\`, 60)` and throw `ApiHttpError(429, "rate_limited", "Too many requests.", { retryAfter })` with a `Retry-After` header when exceeded. Update `last_used_at` at most once a minute (touch dependency). `withApiKey` converts `ApiHttpError` to `apiError` and unexpected errors to a logged 500 with a generic message.

`audit.ts` (server-only): insert into `audit_events`, truncating `JSON.stringify(detail)` to 4,000 characters, never accepting a key or token in `detail` (documented in the type).

- [ ] **Step 4: Run tests to verify they pass**

Run: `bunx vitest run src/lib/api/auth.test.ts src/lib/api/audit.test.ts`
Expected: PASS, 3 tests.

- [ ] **Step 5: Commit**

```bash
git add src/lib/api/auth.ts src/lib/api/audit.ts src/lib/api/auth.test.ts src/lib/api/audit.test.ts
git commit -m "feat(api): authenticate scoped keys and audit writes"
```

---

## Task 6: REST - accounts, calendar and slots

**Files:**
- Create: `src/app/api/v1/accounts/route.ts`
- Create: `src/app/api/v1/calendar/route.ts`
- Create: `src/app/api/v1/slots/route.ts`
- Test: `src/app/api/v1/accounts/route.test.ts`
- Test: `src/app/api/v1/calendar/route.test.ts`
- Test: `src/app/api/v1/slots/route.test.ts`

**Interfaces:**
- Consumes: `withApiKey` (Task 5), `listAccounts` (`@/lib/social/accounts`), `listPosts` (`@/lib/social/posts`), `slotsInput` (`@/lib/social/queue`), `socialScheduleSlots` (schema).
- Produces: `GET /api/v1/accounts` (accounts:read) → `{ accounts: [{ id, platform, provider, displayName, username, avatarUrl, status, capabilities }] }`; `GET /api/v1/calendar?from&to` (calendar:read) → `{ from, to, days: Record<string, PostSummary[]> }` using the existing grouping; `GET /api/v1/slots` (calendar:read) and `PUT /api/v1/slots` (calendar:write) with `{ slots: SlotInput[] }`.

- [ ] **Step 1: Write the failing tests**

Per route, mock `@/lib/api/auth` and the service:

```ts
// src/app/api/v1/accounts/route.test.ts
import { expect, it, vi } from "vitest";

const withApiKey = vi.fn(async (_request: Request, _scope: string, handle: (ctx: unknown) => Promise<Response>) =>
  handle({ keyId: "k1", prefix: "ab12cd34", scopes: ["accounts:read"], ip: null }));
vi.mock("@/lib/api/auth", () => ({ withApiKey }));
vi.mock("@/lib/social/accounts", () => ({ listAccounts: async () => [{ id: "a1", platform: "x", provider: "composio", display_name: "Dr X", username: "drx", avatar_url: null, status: "connected", capabilities: {} }] }));

it("returns accounts under the accounts:read scope", async () => {
  const { GET } = await import("./route");
  const response = await GET(new Request("http://x/api/v1/accounts"));
  expect(withApiKey.mock.calls[0][1]).toBe("accounts:read");
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ accounts: [expect.objectContaining({ platform: "x" })] });
});
```

Repeat the same shape for calendar (assert the `from`/`to` query validation: missing range → 400 envelope) and slots (PUT rejects an invalid slot with 400, valid with 204 and a replace call).

- [ ] **Step 2: Run tests to verify they fail**

Run: `bunx vitest run src/app/api/v1`
Expected: FAIL, cannot resolve the routes.

- [ ] **Step 3: Implement**

Each route exports the method named in the brief, wraps it in `withApiKey(request, scope, handler)`, validates query/body with Zod (`readJson` for PUT), and returns `apiJson(...)`. Calendar accepts ISO dates `from` and `to` (max 366 days apart), converts to the stored UTC range and reuses the Plan 1 grouping helper. Slots PUT validates `slotsInput` and replaces rows in a transaction. `export const dynamic = "force-dynamic"`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `bunx vitest run src/app/api/v1`
Expected: PASS, 3 files.

- [ ] **Step 5: Commit**

```bash
git add src/app/api/v1 src/lib/api
git commit -m "feat(api): serve accounts, calendar and queue slots"
```

---

## Task 7: REST - posts CRUD, publish and cancel

**Files:**
- Create: `src/app/api/v1/posts/route.ts`
- Create: `src/app/api/v1/posts/[id]/route.ts`
- Create: `src/app/api/v1/posts/[id]/publish/route.ts`
- Create: `src/app/api/v1/posts/[id]/cancel/route.ts`
- Modify: `src/lib/social/posts.ts` (idempotency support)
- Test: `src/app/api/v1/posts/route.test.ts`
- Test: `src/lib/social/posts.test.ts`

**Interfaces:**
- Consumes: `withApiKey`, `postInput`, `postPatchInput`, `createPost`, `updatePost`, `cancelPost`, `getPost`, `listPosts`, `audit`.
- Produces: `POST /posts` (posts:write) accepts `Idempotency-Key` and returns `{ id }` or the original on replay; `GET /posts` (posts:read); `GET|PATCH|DELETE /posts/{id}`; `POST /posts/{id}/publish` and `/cancel` (posts:write).

- [ ] **Step 1: Write the failing tests**

- Route test: without a key the handler returns 401; with `posts:read` a GET returns posts; a PATCH with `posts:read` is refused by `withApiKey`'s scope argument (`posts:write`).
- Service test for idempotent create: `createPost(input, source, { idempotencyKey })` returns the existing post id when a row with that key exists, and handles a unique-violation race by re-reading.

```ts
it("replays a create with the same idempotency key", async () => {
  const first = await createPost(input, "api", { idempotencyKey: "abc" }); // stub db: no existing row, insert returns p1
  const second = await createPost(input, "api", { idempotencyKey: "abc" }); // stub db: existing row p1
  expect(second.id).toBe(first.id);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `bunx vitest run src/app/api/v1/posts src/lib/social/posts.test.ts`
Expected: FAIL, routes missing and `createPost` ignores the third argument.

- [ ] **Step 3: Implement**

In `createPost`, accept an optional `{ idempotencyKey }`: if set, look up `social_posts.idempotency_key` first and return the existing id; on insert, catch Postgres `23505` for that unique key and re-read. Pass the header through from the route (`request.headers.get("idempotency-key")`, max 255 chars).

Each route validates the UUID (`z.uuid()`), calls the service, audits writes (`post.create`, `post.update`, `post.cancel`, `post.publish`) and maps `StudioError` to `apiError(error.status, "studio_error", error.message)`. PATCH on a post with published/publishing targets surfaces the service's 409. The publish and cancel routes additionally call `rateLimit(\`publish:${keyId}\`, 10)` and return 429 with `Retry-After` when exceeded.

- [ ] **Step 4: Run tests to verify they pass**

Run: `bunx vitest run src/app/api/v1/posts src/lib/social/posts.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/app/api/v1/posts src/lib/social/posts.ts src/lib/social/posts.test.ts
git commit -m "feat(api): expose post calendar CRUD with idempotent creates"
```

---

## Task 8: Extract the article service and add SEO warnings

**Files:**
- Create: `src/lib/articles/service.ts`
- Modify: `src/app/dashboard/actions.ts` (`savePost` becomes a thin wrapper)
- Test: `src/lib/articles/service.test.ts`

**Interfaces:**
- Consumes: the existing `postSchema`, `readArticleDocument`, `renderArticleDocument`, `sanitizeRich`, `readingMinutes`, `slugify`, `getEditorialMedia`.
- Produces: `articleEditorInput` (= the moved `postSchema`), `ArticleEditorInput`, `saveArticle(input): Promise<{ id: string; slug: string }>`, `publishArticle(id): Promise<{ id: string; slug: string; url: string }>`, `deleteArticle(id): Promise<void>`, `listArticles(): Promise<ArticleSummary[]>`, `getArticle(id)`, `seoWarnings(input): string[]`, `articleUrl(slug): string`.

- [ ] **Step 1: Write the failing test**

```ts
// src/lib/articles/service.test.ts
import { expect, it } from "vitest";
import { seoWarnings } from "./service";

vi.mock("server-only", () => ({}));

it("warns on weak SEO but never blocks", () => {
  expect(seoWarnings({ title: "A".repeat(70), excerpt: "", tags: [], cover_media_id: null, seo_title: null, seo_description: null }))
    .toEqual([
      "Title is 70 characters; search results cut around 60.",
      "Add an excerpt.",
      "Add at least one tag.",
      "Add a cover image.",
    ]);
  expect(seoWarnings({ title: "Sleep and blood pressure", excerpt: "What the evidence says.", tags: ["sleep"], cover_media_id: "m1", seo_title: "Sleep and blood pressure", seo_description: "Short description." }))
    .toEqual([]);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bunx vitest run src/lib/articles/service.test.ts`
Expected: FAIL, cannot resolve `./service`.

- [ ] **Step 3: Implement**

Move `postSchema`, `articleImageInput` and the body of `savePost` (lines ~440-552 of `src/app/dashboard/actions.ts`) into `service.ts` without changing behavior: same sanitization, media checks, slug de-duplication loop, published-at handling. Export `seoWarnings` with the exact messages from the test. `articleUrl(slug)` returns `\`/articles/${slug}\``. `publishArticle` loads the row, sets `status = "published"` and `published_at = coalesce(published_at, now())`, saves, revalidates, and returns the URL. `savePost` in `actions.ts` calls `saveArticle`, keeps its `ActionResult` messages and `revalidatePath` calls, and keeps `requireAdmin()`.

- [ ] **Step 4: Run test to verify it passes**

Run: `bunx vitest run src/lib/articles/service.test.ts`
Expected: PASS, 1 test. Also run `bun run test` to confirm the dashboard action's existing tests still pass.

- [ ] **Step 5: Commit**

```bash
git add src/lib/articles src/app/dashboard/actions.ts
git commit -m "refactor(articles): extract the article service with SEO warnings"
```

---

## Task 9: REST - articles

**Files:**
- Create: `src/lib/api/article-input.ts`
- Create: `src/app/api/v1/articles/route.ts`
- Create: `src/app/api/v1/articles/[id]/route.ts`
- Create: `src/app/api/v1/articles/[id]/publish/route.ts`
- Test: `src/lib/api/article-input.test.ts`
- Test: `src/app/api/v1/articles/route.test.ts`

**Interfaces:**
- Consumes: Task 8 service, `withApiKey`, `audit`.
- Produces: `articleInput` (camelCase Zod schema) and `toEditorInput(input): ArticleEditorInput`; `GET|POST /articles` (articles:read/write), `GET|PATCH|DELETE /articles/{id}`, `POST /articles/{id}/publish`. Create/update responses include `{ id, slug, url, warnings }`; publish returns `{ id, slug, url }`.

- [ ] **Step 1: Write the failing test**

```ts
// src/lib/api/article-input.test.ts
import { expect, it } from "vitest";
import { articleInput, toEditorInput } from "./article-input";

vi.mock("server-only", () => ({}));

it("maps camelCase API fields to the editor input", () => {
  const parsed = articleInput.parse({
    title: "Sleep and blood pressure",
    excerpt: "What the evidence says.",
    contentHtml: "<p>Body</p>",
    tags: ["sleep"],
    seoTitle: "Sleep and BP",
  });
  expect(toEditorInput(parsed)).toMatchObject({
    title: "Sleep and blood pressure",
    content_html: "<p>Body</p>",
    seo_title: "Sleep and BP",
    status: "draft",
  });
});

it("requires a title and accepts either html or a tiptap document", () => {
  expect(articleInput.safeParse({}).success).toBe(false);
  expect(articleInput.safeParse({ title: "T", contentJson: { type: "doc", content: [] } }).success).toBe(true);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bunx vitest run src/lib/api/article-input.test.ts`
Expected: FAIL, cannot resolve `./article-input`.

- [ ] **Step 3: Implement**

`articleInput`: `title` (3..160), `slug` optional, `excerpt` (max 300, default ""), `contentHtml` (max 400k, default "") or `contentJson` (unknown), `coverMediaId` uuid optional, `coverAlt`, `category`, `tags` (max 12), `seoTitle` (max 120), `seoDescription` (max 300), `ogTitle`, `ogDescription`, `ogImageUrl`, `status` enum default "draft". `toEditorInput` maps to the snake_case editor shape (`id` absent, `cover_url: null`, `content_json: input.contentJson ?? null`, etc.).

Routes: create/update call `saveArticle` (which returns id/slug), then `seoWarnings` from the editor input for the response. Publish calls `publishArticle`. Audit `article.create`, `article.update`, `article.publish`, `article.delete`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `bunx vitest run src/lib/api/article-input.test.ts src/app/api/v1/articles`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/api/article-input.ts src/app/api/v1/articles
git commit -m "feat(api): create and publish SEO-complete articles"
```

---

## Task 10: REST - media list, upload and import URL

**Files:**
- Create: `src/lib/media/import-url.ts`
- Create: `src/app/api/v1/media/route.ts`
- Create: `src/app/api/v1/media/import/route.ts`
- Test: `src/lib/media/import-url.test.ts`
- Test: `src/app/api/v1/media/import/route.test.ts`

**Interfaces:**
- Consumes: `listEditorialMedia`, `initiateUpload`, `receiveUpload`, `completeUpload`, `mediaSizeLimit`, `withApiKey`, `audit`.
- Produces: `assertImportUrl(value: string): URL` (throws `ApiHttpError`), `isPublicAddress(address: string): boolean`; `GET /media` (media:read), `POST /media` multipart (media:write), `POST /media/import` `{ url, alt? }` (media:write) → `{ id, url }`.

- [ ] **Step 1: Write the failing test**

```ts
// src/lib/media/import-url.test.ts
import { expect, it } from "vitest";
import { assertImportUrl, isPublicAddress } from "./import-url";

vi.mock("server-only", () => ({}));

it("rejects non-http and private targets", () => {
  for (const url of ["file:///etc/passwd", "http://127.0.0.1/a.jpg", "http://localhost/a.jpg",
    "http://169.254.169.254/latest/meta-data", "http://10.0.0.5/a.jpg", "http://192.168.1.4/a.jpg",
    "http://[::1]/a.jpg", "http://0.0.0.0/a.jpg"]) {
    expect(() => assertImportUrl(url)).toThrow();
  }
  expect(assertImportUrl("https://example.com/a.jpg").hostname).toBe("example.com");
});

it("classifies addresses", () => {
  expect(isPublicAddress("8.8.8.8")).toBe(true);
  expect(isPublicAddress("127.0.0.1")).toBe(false);
  expect(isPublicAddress("172.16.0.1")).toBe(false);
  expect(isPublicAddress("169.254.169.254")).toBe(false);
  expect(isPublicAddress("::1")).toBe(false);
  expect(isPublicAddress("fd00::1")).toBe(false);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bunx vitest run src/lib/media/import-url.test.ts`
Expected: FAIL, cannot resolve `./import-url`.

- [ ] **Step 3: Implement**

`import-url.ts` (server-only): `isPublicAddress` rejects loopback, private (10/8, 172.16/12, 192.168/16), link-local (169.254/16, fe80::/10), unique-local (fc00::/7), multicast, unspecified and IPv4-mapped IPv6. `assertImportUrl` requires `http:`/`https:`, no credentials, a hostname that is not `localhost`/`.local`, and - if the host is an IP literal - a public address. The import route then resolves the hostname with `dns.promises.lookup(host, { all: true })`, rejects if any address is non-public, fetches with `redirect: "manual"` (max 3 redirects, re-validating each hop), enforces a 30s timeout and the 50 MB cap, checks `content-type` against `MEDIA_TYPES`, and stores through the existing media pipeline. Tests cover the literal guard and that the route returns 400 for a private URL without calling fetch.

- [ ] **Step 4: Run tests to verify they pass**

Run: `bunx vitest run src/lib/media/import-url.test.ts src/app/api/v1/media`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/media/import-url.ts src/app/api/v1/media
git commit -m "feat(api): upload media and import from guarded URLs"
```

---

## Task 11: OpenAPI document and endpoint manifest

**Files:**
- Create: `src/lib/api/endpoints.ts`
- Create: `src/lib/api/openapi.ts`
- Create: `src/app/api/v1/openapi.json/route.ts`
- Test: `src/lib/api/openapi.test.ts`

**Interfaces:**
- Produces: `API_ENDPOINTS: { method; path; scope: Scope | null; summary }[]`; `openApiDocument(): Record<string, unknown>`; `GET /api/v1/openapi.json` (public, static, cached).

- [ ] **Step 1: Write the failing test**

```ts
// src/lib/api/openapi.test.ts
import { expect, it } from "vitest";
import { API_ENDPOINTS } from "./endpoints";
import { openApiDocument } from "./openapi";
import { SCOPES } from "./scopes";

it("documents exactly the manifest endpoints", () => {
  const document = openApiDocument() as { paths: Record<string, Record<string, unknown>> };
  const documented = Object.entries(document.paths)
    .flatMap(([path, methods]) => Object.keys(methods).map((method) => `${method.toUpperCase()} ${path.replace(/^\/api\/v1/, "")}`))
    .sort();
  expect(documented).toEqual(API_ENDPOINTS.map((e) => `${e.method} ${e.path}`).sort());
});

it("declares a known scope for every secured endpoint", () => {
  for (const endpoint of API_ENDPOINTS) {
    if (endpoint.scope) expect(SCOPES).toContain(endpoint.scope);
  }
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bunx vitest run src/lib/api/openapi.test.ts`
Expected: FAIL, cannot resolve `./endpoints`.

- [ ] **Step 3: Implement**

List every endpoint from Tasks 6, 7, 9 and 10 (method, path without the `/api/v1` prefix, scope, summary). `openapiDocument` builds OpenAPI 3.1 with `info`, `servers: [{ url: "/api/v1" }]`, bearer security, one path entry per endpoint with tags by area and a generic 200/400/401/403/404/409/429 error set, and component schemas generated with `z.toJSONSchema` for `postInput`, `postPatchInput`, `articleInput` and `slotsInput`. The route returns `Response.json(openApiDocument(), { headers: { "Cache-Control": "public, max-age=300" } })` and `dynamic = "force-static"`.

- [ ] **Step 4: Run test to verify it passes**

Run: `bunx vitest run src/lib/api/openapi.test.ts`
Expected: PASS, 2 tests.

- [ ] **Step 5: Commit**

```bash
git add src/lib/api/endpoints.ts src/lib/api/openapi.ts src/app/api/v1/openapi.json
git commit -m "docs(api): publish the OpenAPI document from an endpoint manifest"
```

---

## Task 12: MCP JSON-RPC core and HTTP route

**Files:**
- Create: `src/lib/mcp/types.ts`
- Create: `src/lib/mcp/rpc.ts`
- Create: `src/lib/mcp/errors.ts`
- Create: `src/app/api/mcp/route.ts`
- Test: `src/lib/mcp/rpc.test.ts`
- Test: `src/app/api/mcp/route.test.ts`

**Interfaces:**
- Produces: `McpTool { name; description; scope: Scope; input: z.ZodType; run: (args: unknown, ctx: ApiContext) => Promise<unknown> }`, `McpResource`, `McpPrompt`, `McpDeps { tools; resources; prompts; context }`; `handleRpc(request: unknown, deps: McpDeps): Promise<RpcResponse | null>`; `PROTOCOL_VERSION`; `rpcError(id, code, message, data?)`.

- [ ] **Step 1: Write the failing test**

```ts
// src/lib/mcp/rpc.test.ts
import { z } from "zod";
import { expect, it } from "vitest";
import { handleRpc } from "./rpc";

vi.mock("server-only", () => ({}));

const context: ApiContext = { keyId: "k1", prefix: "ab12cd34", scopes: ["posts:read"], ip: null };
const tools = [{
  name: "echo", description: "Echo", scope: "posts:read" as const,
  input: z.object({ value: z.string() }),
  run: async (args: { value: string }) => args.value,
}];

it("initializes with tools, resources and prompts capabilities", async () => {
  const response = await handleRpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }, { tools, resources: [], prompts: [], context });
  expect(response?.result).toMatchObject({ protocolVersion: expect.any(String), capabilities: { tools: {}, resources: {}, prompts: {} }, serverInfo: { name: "dr-olawole-studio" } });
});

it("lists tools with JSON schemas", async () => {
  const response = await handleRpc({ jsonrpc: "2.0", id: 2, method: "tools/list" }, { tools, resources: [], prompts: [], context });
  expect((response?.result as { tools: { name: string; inputSchema: unknown }[] }).tools[0])
    .toMatchObject({ name: "echo", inputSchema: { type: "object" } });
});

it("calls a tool and enforces scopes", async () => {
  await expect(handleRpc({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "echo", arguments: { value: "hi" } } }, { tools, resources: [], prompts: [], context }))
    .resolves.toMatchObject({ result: { content: [{ type: "text", text: "hi" }] } });
  await expect(handleRpc({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "echo", arguments: { value: "hi" } } }, { tools, resources: [], prompts: [], context: { ...context, scopes: [] } }))
    .resolves.toMatchObject({ error: { code: -32003 } });
});

it("returns protocol errors for unknown tools and bad params", async () => {
  expect(await handleRpc({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "nope" } }, { tools, resources: [], prompts: [], context }))
    .toMatchObject({ error: { code: -32602 } });
  expect(await handleRpc({ jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "echo", arguments: { value: 1 } } }, { tools, resources: [], prompts: [], context }))
    .toMatchObject({ error: { code: -32602 } });
  expect(await handleRpc({ jsonrpc: "2.0", id: 7, method: "nope" }, { tools, resources: [], prompts: [], context }))
    .toMatchObject({ error: { code: -32601 } });
  expect(await handleRpc({ jsonrpc: "2.0", method: "notifications/initialized" }, { tools, resources: [], prompts: [], context })).toBeNull();
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bunx vitest run src/lib/mcp/rpc.test.ts`
Expected: FAIL, cannot resolve `./rpc`.

- [ ] **Step 3: Implement**

`rpc.ts` (server-only): validate the envelope (jsonrpc "2.0", method string, id string/number/null), dispatch `initialize`, `ping`, `tools/list`, `tools/call`, `resources/list`, `resources/read`, `prompts/list`, `prompts/get`, and notifications (return null). Tool execution: find by name (-32602 if missing), check scope (-32003 `forbidden` if absent), parse arguments with the tool schema (-32602 with issues), run, and wrap output as `{ content: [{ type: "text", text: typeof result === "string" ? result : JSON.stringify(result) }] }`. A thrown tool error becomes `{ content: [{ type: "text", text: message }], isError: true }`, while protocol errors stay JSON-RPC errors.

`route.ts`: `POST` authenticates with `withApiKey(request, undefined, ...)`, parses JSON (-32700 on failure), calls `handleRpc` with the tool registry from Task 13, returns 200 JSON, or 202 with no body for notifications. `GET`/`DELETE` return 405 with an `Allow: POST` header (stateless server, no SSE). `dynamic = "force-dynamic"`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `bunx vitest run src/lib/mcp`
Expected: PASS, 5 tests.

- [ ] **Step 5: Commit**

```bash
git add src/lib/mcp src/app/api/mcp
git commit -m "feat(mcp): add the JSON-RPC core and HTTP endpoint"
```

---

## Task 13: MCP tools, resources and prompts

**Files:**
- Create: `src/lib/mcp/tools.ts`
- Create: `src/lib/mcp/resources.ts`
- Create: `src/lib/mcp/prompts.ts`
- Modify: `src/app/api/mcp/route.ts` (wire the registry)
- Test: `src/lib/mcp/tools.test.ts`

**Interfaces:**
- Consumes: studio services (`posts`, `accounts`, `calendar`, `queue`), Task 8 article service, media import, Task 12 core.
- Produces: `studioTools: McpTool[]`, `studioResources: McpResource[]`, `studioPrompts: McpPrompt[]`.

Tools (scope in parentheses): `calendar_list` (calendar:read), `post_get` (posts:read), `post_create` (posts:write), `post_update` (posts:write), `post_schedule` (calendar:write), `post_publish_now` (posts:write), `post_cancel` (posts:write), `article_list` (articles:read), `article_get` (articles:read), `article_create` (articles:write), `article_update` (articles:write), `article_publish` (articles:write), `media_list` (media:read), `media_import_url` (media:write), `accounts_list` (accounts:read).

Resources: `studio://platform-limits` (static from `platforms.ts`) and `studio://upcoming-calendar` (next 14 days). Prompts: `hook-ideas`, `article-to-social`, `weekly-plan` with short argument schemas.

- [ ] **Step 1: Write the failing test**

```ts
// src/lib/mcp/tools.test.ts
import { expect, it } from "vitest";
import { studioTools } from "./tools";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/social/posts", () => ({ createPost: async () => ({ id: "p1" }) }));
vi.mock("@/lib/api/audit", () => ({ audit: async () => {} }));

it("defines unique tools with valid scopes and schemas", () => {
  const names = studioTools.map((tool) => tool.name);
  expect(new Set(names).size).toBe(names.length);
  for (const tool of studioTools) expect(tool.input.safeParse({}).success).toBeDefined();
});

it("post_create parses a minimal post and calls the service", async () => {
  const tool = studioTools.find((t) => t.name === "post_create")!;
  const result = await tool.run({ body: "Hello", targets: [{ platform: "x", kind: "post" }] }, { keyId: "k1", prefix: "ab12cd34", scopes: ["posts:write"], ip: null });
  expect(result).toEqual({ id: "p1" });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bunx vitest run src/lib/mcp/tools.test.ts`
Expected: FAIL, cannot resolve `./tools`.

- [ ] **Step 3: Implement**

Each tool reuses the same Zod schemas as the REST routes (`postInput`, `postPatchInput`, `articleInput`, `slotsInput`) and the same services, audits writes with actor `mcp:<prefix>`, and returns plain JSON-serializable objects. `media_import_url` reuses the guarded importer. Wire `studioTools`, `studioResources` and `studioPrompts` into the route's `handleRpc` deps.

- [ ] **Step 4: Run test to verify it passes**

Run: `bunx vitest run src/lib/mcp/tools.test.ts`
Expected: PASS, 2 tests.

- [ ] **Step 5: Commit**

```bash
git add src/lib/mcp src/app/api/mcp/route.ts
git commit -m "feat(mcp): expose studio tools, resources and prompts"
```

---

## Task 14: Developer page and API key actions

**Files:**
- Create: `src/lib/api/key-input.ts`
- Create: `src/lib/api/key-service.ts`
- Create: `src/app/dashboard/social/developer/page.tsx`
- Create: `src/components/dashboard/social/api-keys-manager.tsx`
- Create: `scripts/api-key.ts`
- Modify: `src/app/dashboard/social/actions.ts` (append `createApiKey`, `revokeApiKey`)
- Test: `src/lib/api/key-input.test.ts`

**Interfaces:**
- Produces: `apiKeyInput` (`{ name: 1..80, scopes: Scope[] min 1 }`); `createApiKeyRecord(input): Promise<{ id: string; key: string }>` and `revokeApiKeyRecord(id): Promise<void>`; actions returning `{ ok: true; key?: string } | { ok: false; error }` (`key` only on creation); `scripts/api-key.ts` printing a new key once for CLI/agent setup.

- [ ] **Step 1: Write the failing test**

```ts
// src/lib/api/key-input.test.ts
import { expect, it } from "vitest";
import { apiKeyInput } from "./key-input";

it("requires a name and at least one known scope", () => {
  expect(apiKeyInput.safeParse({ name: "", scopes: [] }).success).toBe(false);
  expect(apiKeyInput.safeParse({ name: "n8n", scopes: ["nope"] }).success).toBe(false);
  expect(apiKeyInput.safeParse({ name: "n8n", scopes: ["posts:read"] }).success).toBe(true);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `bunx vitest run src/lib/api/key-input.test.ts`
Expected: FAIL, cannot resolve `./key-input`.

- [ ] **Step 3: Implement**

`src/lib/api/key-input.ts` exports the schema above. `key-service.ts` (server-only) holds `createApiKeyRecord` (generate, insert `api_keys`, audit `api_key.create`, return the plaintext key once) and `revokeApiKeyRecord` (set `revoked_at`, audit). The server actions call `requireAdmin()` then the service; `scripts/api-key.ts` loads env like `scripts/initialize.ts`, parses `--name` and `--scopes`, calls the same service, prints the key once and exits. The page (`requireAdmin`) shows: key list (prefix, name, scopes, created, last used, revoke), a create form with scope checkboxes and a one-time reveal with copy, the MCP endpoint URL (`${origin}/api/mcp`) with a short Hermes registration note pointing at Hermes' MCP docs, the OpenAPI link, and the last 50 `audit_events`. The client component handles the forms and the one-time reveal.

- [ ] **Step 4: Run test to verify it passes**

Run: `bunx vitest run src/lib/api/key-input.test.ts`
Expected: PASS, 1 test.
Manual (when a database is available): open `/dashboard/social/developer`, create a key with `posts:read`, confirm it is shown once and listed by prefix, revoke it, and confirm a request with it returns 401.

- [ ] **Step 5: Commit**

```bash
git add src/app/dashboard/social/developer src/components/dashboard/social/api-keys-manager.tsx scripts/api-key.ts src/app/dashboard/social/actions.ts src/lib/api/key-input.ts src/lib/api/key-input.test.ts src/lib/api/key-service.ts
git commit -m "feat(api): manage keys and docs from the developer page"
```

---

## Task 15: End-to-end API and MCP smoke test

**Files:**
- Create: `docs/superpowers/notes/2026-12-07-api-mcp-smoke.md`

**Interfaces:**
- Consumes: everything above.

- [ ] **Step 1: Start a throwaway database and apply migrations**

Run: `POSTGRES_PASSWORD=smoke POSTGRES_PORT=55432 docker compose up -d postgres`, then `DATABASE_URL=postgres://olawole:smoke@127.0.0.1:55432/olawole bun run db:initialize` (the media-bucket step may fail without RustFS; record it).
Expected: the new migration applies.

- [ ] **Step 2: Create a key**

Run: `DATABASE_URL=... bun run scripts/api-key.ts --name smoke --scopes calendar:read,posts:read,posts:write,articles:read,articles:write,media:write`
Expected: one printed key.

- [ ] **Step 3: Exercise REST**

Against `bun run dev` with the smoke env: a request with no key returns 401; `GET /api/v1/accounts` with the key returns 200; `POST /api/v1/posts` creates a scheduled post; the same request with the same `Idempotency-Key` returns the same id; `PATCH /api/v1/posts/{id}` moves it; `POST /api/v1/articles` creates an article and `/publish` returns a URL that renders on the public site; `POST /api/v1/media/import` with `http://127.0.0.1/x.jpg` returns 400.

- [ ] **Step 4: Exercise MCP**

```bash
curl -s http://localhost:3000/api/mcp -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}'
curl -s http://localhost:3000/api/mcp -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'
curl -s http://localhost:3000/api/mcp -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"calendar_list","arguments":{"from":"2026-12-01","to":"2026-12-31"}}}'
```
Expected: initialize with capabilities, 15 tools, and the calendar list. A bad tool name returns `-32602`.

- [ ] **Step 5: Record and commit**

Add a table to the notes file (check, command, result, pending owner). Pending owner: registering `/api/mcp` with the Hermes gateway and trying the assistant; connecting real social accounts. Commit only the notes file.

```bash
git add docs/superpowers/notes/2026-12-07-api-mcp-smoke.md
git commit -m "docs(api): record the API and MCP smoke test"
```
