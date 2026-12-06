# Free Keyword Research Sidecar Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace paid DataForSEO keyword research with a $0 Docker sidecar (autocomplete + Trends) reachable from Vercel over HTTPS + token.

**Architecture:** New `keyword-sidecar/` Node 22 service (catalogue, ideas, trends, disk cache) added to `compose.yaml` behind the host TLS proxy; Next app talks to it via new `src/lib/seo/free-provider.ts` with identical exports to the deleted `dataforseo.ts`, reusing `keyword_research_cache` jsonb with no migration.

**Tech Stack:** Node 22 slim, TypeScript, undici fetch, Next.js 16, Drizzle ORM, Postgres, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-06-free-keyword-research-design.md`

## Global Constraints

- $0 per lookup, no third-party API key in v1.
- Never fake volume/difficulty/CPC; missing = null/dash.
- `KEYWORD_SIDECAR_URL` + `KEYWORD_SIDECAR_TOKEN` are server-only; require Bearer on all sidecar routes except `GET /health`.
- Prod app runs on Vercel; sidecar runs on Docker host at `https://keywords.<domain>`; local dev uses `http://127.0.0.1:8000`.
- Sidecar <256MB RAM idle; SLO <500ms warm / <4s cold; max 5 concurrent upstream, 150ms stagger, 24h disk cache, exp backoff; 429/CAPTCHA -> 503 retry message.
- No Drizzle migration; old `provider: "DataForSEO"` rows must still render; new rows use `"FreeSuggest"`.
- Admin-only route + advisory-lock transaction unchanged.
- Curated catalogue ~40 markets incl NG, GH, US, GB, CA with `en` (+`fr` where relevant); keep cached-markets fallback.

## Review Focus

- Vercel -> sidecar with missing/invalid token must return configured-but-unauthorized as 503 notice, not crash editor.
- Sidecar upstream 429/CAPTCHA must surface as retryable 503, never empty success that wipes cache.
- Old cached DataForSEO rows (with volume numbers) mixed with new FreeSuggest rows (nulls + trends) must both render in the same table.
- Seed with control characters / >80 chars / wrong country-language pair must be rejected 400 before any upstream call.
- Concurrent refresh of the same cache key must serialize via existing advisory lock, second caller gets 409.

---

### Task 1: Sidecar scaffold, health, catalogue, auth, compose wiring

**Files:**
- Create: `keyword-sidecar/package.json`, `keyword-sidecar/tsconfig.json`, `keyword-sidecar/Dockerfile`, `keyword-sidecar/src/index.ts`, `keyword-sidecar/src/catalogue.json`
- Modify: `compose.yaml`
- Test: `keyword-sidecar/test/health.test.ts` (vitest or node:test)

**Interfaces:**
- Consumes: none.
- Produces: `GET /health -> { ok: true }` (no auth); `GET /catalogue -> { countries: KeywordCountry[] }` (Bearer required); `requireToken(req): boolean`; `CATALOGUE: KeywordCountry[]`.

- [ ] **Step 1: Write the failing test**

```ts
// keyword-sidecar/test/health.test.ts
import assert from "node:assert/prepare";
const health = await fetch("http://127.0.0.1:8001/health").then(r => r.json());
assert.equal(health.ok, true);
const unauthed = await fetch("http://127.0.0.1:8001/catalogue");
assert.equal(unauthed.status, 401);
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd keyword-sidecar && npm test`
Expected: FAIL with "fetch failed / file not found" (service does not exist).

- [ ] **Step 3: Implement `src/index.ts` in `keyword-sidecar/src/index.ts`**

Exact signatures: `start(port: number, opts: { token?: string, cacheDir: string }): void`; routes `GET /health`, `GET /catalogue` reading static `catalogue.json` (NG/GB/US/GH/CA + en, plus fr for CA/NG where relevant, ~40 entries matching `KeywordCountry { name, code, iso?, languages: [{code,name}] }`). Middleware: if `TOKEN` set and path !== `/health`, require `Authorization: Bearer <token>` else 401. Dockerfile `node:22-slim`, `npm ci --omit=dev`, `CMD ["node","dist/index.js"]`. Compose: add `keyword-sidecar: build: ./keyword-sidecar, environment: [PORT=8000, CACHE_DIR=/data, KEYWORD_SIDECAR_TOKEN=${KEYWORD_SIDECAR_TOKEN:?}], volumes: [keyword_data:/data]`, `healthcheck: curl -f http://127.0.0.1:8000/health`, plus top-level `keyword_data:` volume. Document prod proxy maps `https://keywords.<domain>` to it.

- [ ] **Step 4: Run test to verify it passes**

Run: `cd keyword-sidecar && npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add keyword-sidecar compose.yaml
git commit -m "feat: add free keyword sidecar scaffold with catalogue and token auth"
```

### Task 2: Sidecar `/ideas` autocomplete expansion

**Files:**
- Modify: `keyword-sidecar/src/index.ts`
- Create: `keyword-sidecar/src/ideas.ts`, `keyword-sidecar/src/cache.ts`
- Test: `keyword-sidecar/test/ideas.test.ts`

**Interfaces:**
- Consumes: `CATALOGUE`, `requireToken`, file cache `cacheGet(key)/cacheSet(key, value, ttlMs)`.
- Produces: `GET /ideas?seed=&gl=NG&hl=en&limit=30 -> { seed, gl, hl, ideas: Array<{ keyword: string, score: number }> }`; `fetchIdeas(seed: string, gl: string, hl: string, limit: number): Promise<{keyword, score}[]>`.

- [ ] **Step 1: Write the failing test**

```ts
const res = await fetch("http://127.0.0.1:8001/ideas?seed=sleep%20health&gl=NG&hl=en&limit=10", { headers: { Authorization: "Bearer test-token" } });
assert.equal(res.status, 200);
const body = await res.json();
assert.ok(body.ideas.length >= 1 && body.ideas.length <= 10);
const bad = await fetch("http://127.0.0.1:8001/ideas?seed=&gl=NG&hl=en", { headers: { Authorization: "Bearer test-token" } });
assert.equal(bad.status, 400);
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd keyword-sidecar && npm test -- ideas`
Expected: FAIL with 404 for `/ideas`.

- [ ] **Step 3: Implement `fetchIdeas` in `keyword-sidecar/src/ideas.ts`**

Upstream: `https://suggestqueries.google.com/complete/search?client=firefox&q=<enc>&hl=<hl>&gl=<gl>` with `User-Agent: Mozilla/5.0`. Expansions: `[seed, ...a-z.map(c => seed+" "+c), "how "+seed, "what "+seed, "why "+seed, "best "+seed, seed+" near me"]`, fetch max 5 concurrent, 150ms stagger, 8s timeout, 2 retries on 429 with backoff. Parse `JSON[1]` array of suggestion strings, normalize (NFC, collapse spaces, lowercase key), dedupe, `score = frequency*10 - avgPosition`. Disk cache key `ideas:<gl>:<hl>:<normseed>` 24h in `/data`. Empty seed or unknown gl/hl -> 400, never upstream.

- [ ] **Step 4: Run test to verify it passes**

Run: `cd keyword-sidecar && npm test -- ideas`
Expected: PASS (allow live-network; if offline CI, test uses cached fixture after first pass).

- [ ] **Step 5: Commit**

```bash
git add keyword-sidecar/src/ideas.ts keyword-sidecar/src/cache.ts keyword-sidecar/src/index.ts
git commit -m "feat: add sidecar autocomplete ideas endpoint"
```

### Task 3: Sidecar `/trends` relative interest

**Files:**
- Create: `keyword-sidecar/src/trends.ts`
- Modify: `keyword-sidecar/src/index.ts`
- Test: `keyword-sidecar/test/trends.test.ts`

**Interfaces:**
- Consumes: `cacheGet/cacheSet`, `requireToken`.
- Produces: `GET /trends?keywords=a,b,c&geo=NG&hl=en -> { geo, interest: Array<{ keyword: string, interest: number|null, rising: string[] }> }`.

- [ ] **Step 1: Write the failing test**

```ts
const res = await fetch("http://127.0.0.1:8001/trends?keywords=sleep%20health,sleep&geo=NG&hl=en", { headers: { Authorization: "Bearer test-token" } });
assert.equal(res.status, 200);
const body = await res.json();
assert.ok(body.interest.length === 2);
assert.ok(body.interest.every((r: any) => r.interest === null || (r.interest >= 0 && r.interest <= 100)));
```

- [ ] **Step 2: Run test to verify it fails**

Run: `cd keyword-sidecar && npm test -- trends`
Expected: FAIL with 404.

- [ ] **Step 3: Implement `fetchTrends` in `keyword-sidecar/src/trends.ts`**

Call Trends Explore API (`https://trends.google.com/trends/api/explore?hl=en&tz=0&req=<comparisonItem payload>`) then widget `interestOverTime` + `relatedQueries` widgets, 24h disk cache `trends:<geo>:<hl>:<keywords>`. Cap 5 keywords, `geo` must be ISO in catalogue or `""` for worldwide else 400. Upstream 429/non-JSON/CAPTCHA -> throw `UpstreamBusy` mapped to HTTP 503 `{ error: "Trends is rate-limited. Try again later." }`, never empty success. `interest` = last 12-month avg scaled 0-100 or null; `rising` = top 3 rising queries or [].

- [ ] **Step 4: Run test to verify it passes**

Run: `cd keyword-sidecar && npm test -- trends`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add keyword-sidecar/src/trends.ts keyword-sidecar/src/index.ts
git commit -m "feat: add sidecar trends interest endpoint"
```

### Task 4: App provider swap (types + free-provider + research wiring)

**Files:**
- Create: `src/lib/seo/free-provider.ts`
- Modify: `src/lib/seo/keyword-types.ts`, `src/lib/seo/keyword-research.ts`
- Delete: `src/lib/seo/dataforseo.ts`
- Test: `src/lib/seo/free-provider.test.ts`

**Interfaces:**
- Consumes: sidecar `GET /catalogue`, `GET /ideas`, `GET /trends`; `KEYWORD_SIDECAR_URL`, `KEYWORD_SIDECAR_TOKEN`.
- Produces: `isKeywordResearchConfigured(): boolean`, `fetchKeywordCountries(): Promise<KeywordCountry[]>`, `fetchRelatedKeywords(query: string, target: KeywordMarket): Promise<KeywordMetrics[]>`, `class KeywordResearchError extends Error { status: number }`; `KEYWORD_PROVIDER = "FreeSuggest"`; `KeywordMetrics { + trendInterest?: number|null, rising?: string[]|null }`.

- [ ] **Step 1: Write the failing test**

```ts
process.env.KEYWORD_SIDECAR_URL = "http://127.0.0.1:1";
assert.equal(isKeywordResearchConfigured(), true);
await assert.rejects(() => fetchKeywordCountries(), (e: any) => e instanceof KeywordResearchError && e.status === 503);
// mocked fetch returning catalogue + ideas + trends maps to KeywordMetrics with null volume and numeric trendInterest
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/lib/seo/free-provider.test.ts`
Expected: FAIL with "file not found".

- [ ] **Step 3: Implement `free-provider.ts` in `src/lib/seo/free-provider.ts`**

Same exports as deleted `dataforseo.ts`. `credentials()` reads trimmed `KEYWORD_SIDECAR_URL` + optional `KEYWORD_SIDECAR_TOKEN`; configured = URL present. All fetches `server-only`, 12s `AbortSignal.timeout`, `Authorization: Bearer` when token set. `fetchKeywordCountries` = sidecar catalogue sorted by name. `fetchRelatedKeywords(query, target)`: validate against catalogue (400 if pair unknown), `GET /ideas`, then `GET /trends` for top 8, join by normalized keyword into `KeywordMetrics { keyword, monthlySearches: null, organicDifficulty: null, advertiserCompetition: null, competitionLevel: null, adsUpdatedAt: null, reportingPeriod: null, trendInterest, rising }`. Sidecar 429/503 -> `KeywordResearchError(429|503)`. Update `keyword-types.ts`: `KEYWORD_PROVIDER = "FreeSuggest"`, add optional `trendInterest`/`rising`. Update `keyword-research.ts` import to `./free-provider`, keep catalogue-fallback, advisory lock, 14-day stale, `reportFrom` unchanged (provider field flows through).

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/lib/seo/free-provider.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/seo/free-provider.ts src/lib/seo/keyword-types.ts src/lib/seo/keyword-research.ts
git rm src/lib/seo/dataforseo.ts
git commit -m "feat: swap DataForSEO for free sidecar provider"
```

### Task 5: Route, UI copy, settings, docs, env

**Files:**
- Modify: `src/app/api/seo/keywords/route.ts`, `src/components/dashboard/keyword-research.tsx`, `src/components/dashboard/settings-tabs.tsx`, `.env.example`, `README.md`
- Test: manual + `npm run typecheck`

**Interfaces:**
- Consumes: `KeywordResearchError` from `./free-provider`, `KeywordReport { provider: "FreeSuggest" }`.
- Produces: UI copy "Fetch live results (free)", footnote about autocomplete + Trends, settings title "Free keyword research".

- [ ] **Step 1: Write the failing check**

```ts
// assert route imports free-provider, not dataforseo
import fs from "node:fs";
assert.ok(!fs.readFileSync("src/app/api/seo/keywords/route.ts","utf8").includes("dataforseo"));
assert.ok(fs.readFileSync("src/components/dashboard/keyword-research.tsx","utf8").includes("Fetch live results (free)"));
```

- [ ] **Step 2: Run check to verify it fails**

Run: `npm run typecheck`
Expected: FAIL (route still imports deleted `dataforseo.ts`).

- [ ] **Step 3: Implement copy and wiring**

Route: change import to `@/lib/seo/free-provider`, origin-check error to `"Start live lookups from the article editor."`. Component: button label `"Fetch live results (free)"`, status `"Fetching free keyword data…"`, footnote `"Ideas from autocomplete + relative Trends interest (0-100). No exact volume. Dash = no data."`, details line shows `Trend interest X/100` + `Rising: a, b` when present. Settings tab: title `"Free keyword research"`, copy `"Set KEYWORD_SIDECAR_URL (+ optional KEYWORD_SIDECAR_TOKEN) in the server environment."`. `.env.example`: remove `DATAFORSEO_*`, add `KEYWORD_SIDECAR_URL=` + `KEYWORD_SIDECAR_TOKEN=`. `README`: replace DataForSEO section with sidecar + proxy + Vercel env steps.

- [ ] **Step 4: Run verification**

Run: `npm run typecheck && npm run lint`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/app/api/seo/keywords/route.ts src/components/dashboard/keyword-research.tsx src/components/dashboard/settings-tabs.tsx .env.example README.md
git commit -m "feat: update keyword UI and docs for free provider"
```

### Task 6: Retarget integration tests, full verification

**Files:**
- Modify: `src/lib/auth.integration.test.ts`
- Test: `src/lib/auth.integration.test.ts` keyword block

**Interfaces:**
- Consumes: `GET /api/seo/keywords`, `POST /refreshKeywordReport`, sidecar fetch mock.
- Produces: cached + live assertions passing with `provider: "FreeSuggest"` for new rows, old `"DataForSEO"` rows still readable.

- [ ] **Step 1: Write the failing test update**

```ts
vi.stubEnv("KEYWORD_SIDECAR_URL", "http://sidecar.test");
vi.stubEnv("KEYWORD_SIDECAR_TOKEN", "test-token");
// mock global fetch: /catalogue -> [{ name: "Nigeria", code: 2566, ...en }], /ideas -> ["sleep health"], /trends -> [{ interest: 62 }]
const live = await (await refresh(2566)).json();
assert.equal(live.provider, "FreeSuggest");
assert.equal(live.keywords[0].monthlySearches, null);
```

- [ ] **Step 2: Run test to verify it fails**

Run: `RUN_AUTH_INTEGRATION=1 npx vitest run src/lib/auth.integration.test.ts -t "keyword"`
Expected: FAIL (still stubs `DATAFORSEO_*` and mocks `api.dataforseo.com`).

- [ ] **Step 3: Implement test retarget**

Replace `DATAFORSEO_LOGIN/PASSWORD` stubs with sidecar env, mock `fetch` branches on URL containing `/catalogue|/ideas|/trends`, keep country-isolation (2566 vs 2840), empty-report, and stale-flag assertions. Keep `KEYWORD_SIDECAR_TOKEN` header assertion. Also assert pre-seeded legacy row with `provider: "DataForSEO"` and numeric `monthlySearches` still reads via `GET` unchanged, and keep the existing concurrent-refresh 409 assertion against the advisory lock.

- [ ] **Step 4: Run full verification**

Run: `npx vitest run src/lib/seo/free-provider.test.ts && RUN_AUTH_INTEGRATION=1 npx vitest run src/lib/auth.integration.test.ts -t "keyword" && npm run typecheck && npm run lint`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/auth.integration.test.ts src/lib/seo/free-provider.test.ts
git commit -m "test: retarget keyword research tests to free sidecar"
```
