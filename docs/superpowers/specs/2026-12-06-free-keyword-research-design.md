# Free Keyword Research Sidecar — Design

Date: 2026-12-06
Status: proposed, awaiting owner approval
Approach picked: Docker sidecar (Option A) with autocomplete + Trends
Deployment (owner call 2026-12-06): production Next.js runs on Vercel;
Postgres/RustFS + sidecar run on the self-hosted Docker host. Sidecar
is therefore server-to-server over public HTTPS + bearer token, not
internal Compose DNS.

## Intent and why

Replace paid DataForSEO Labs keyword research with a $0, self-hosted,
open-source sidecar so the article editor keeps country-specific keyword
ideas without API bills or login/password credentials.

Current system (`src/lib/seo/dataforseo.ts`, `keyword-research.ts`,
`/api/seo/keywords`, `keyword_research_cache`): one paid live fetch per
cache key (query + countryCode + languageCode), joined volume +
competition + difficulty, cached 14 days. Owner wants to drop the paid
dependency and host the free replacement separately (Docker preferred
over Vercel), then reconnect it to the app.

## Goals

- $0 per lookup, no third-party API key required for v1.
- Editor still picks country + language, enters topic, sees related
  terms, selects a target keyword for the session.
- Saved reports keep working; existing `keyword_research_cache` rows
  remain readable (no DB migration).
- Honest metrics: ideas + relative Trends interest; exact volume /
  difficulty / CPC shown as dash, never faked.
- Sidecar runs in existing `compose.yaml` alongside Postgres + RustFS,
  internal-only networking, health-checked, disk-cached.
- Admin-only, server-only fetching preserved; rate-limit failures
  degrade to cached results with a notice.

## Non-goals

- No exact monthly searches, organic difficulty 0-100, advertiser
  competition, CPC, or reporting period in v1.
- No rank tracking, backlinks, site audit, competitor crawl.
- No Bing Webmaster / Search Console impressions in v1 (optional
  future key, documented as extension point).
- No public multi-tenant hosting of the sidecar in v1.

## Anti-goals

- Faking volume/difficulty numbers from tiers would be a failure even
  if the UI looks complete.
- Exposing the sidecar to the public internet without auth/proxy.
- Breaking saved DataForSEO reports or forcing a cache wipe.

## Constraints

- App stack stays Next.js 16 + Postgres + Drizzle; sidecar must be
  lightweight (<256MB RAM idle target). SLO (builder call): <500ms
  warm cache hit, <4s cold full fan-out. Full a-z + questions fan-out
  cannot meet <2s p50 with polite delay, so sidecar uses up to 5
  concurrent upstream requests + 150ms stagger + 24h disk cache.
- Free endpoints are unofficial and rate-limited (autocomplete 429s,
  Trends Explore cookie + 429 blocks after ~8-10 fresh sessions/15min).
  Must have disk cache, inter-request delay, exponential backoff, and
  treat 429/CAPTCHA as 503 with retry message, not empty success.
- Country/language coverage shrinks: DataForSEO had 211 countries.
  v1 ships a curated static catalogue (~40 priority markets incl.
  NG, GH, US, GB, CA + `en`, plus `fr` where relevant). Catalogue
  fallback to cached markets (current `getKeywordCatalogue` catch
  path) is kept.
- `KeywordMetrics` fields stay nullable; UI already renders `null`
  as dash, so no table redesign.

## Approaches considered

### A. Docker sidecar, autocomplete + Trends (picked)

Small Node 22 (TypeScript, `undici`, no Python toolchain) service in
`./keyword-sidecar`, built by Compose. Endpoints:

- `GET /health` -> `{ ok: true }`
- `GET /catalogue` -> static `{ countries: KeywordCountry[] }`
- `GET /ideas?seed=&gl=NG&hl=en&limit=30` -> autocomplete expansion
  (seed, seed+a..z, question words how/what/why/best/near me) against
  `suggestqueries.google.com/complete/search?client=firefox`,
  deduped via existing `normalizeKeyword`, scored by position/frequency.
- `GET /trends?keywords=a,b,c&geo=NG&hl=en` -> Trends interest
  over time (0-100 scale, rising queries), 24h disk-cached.

App adds `src/lib/seo/free-provider.ts` with same shape as
`dataforseo.ts` (`isKeywordResearchConfigured`,
`fetchKeywordCountries`, `fetchRelatedKeywords`,
`KeywordResearchError`), reading `KEYWORD_SIDECAR_URL`
(default `http://keyword-sidecar:8000`). `keyword-research.ts` imports
from free-provider; `KEYWORD_PROVIDER` becomes `"FreeSuggest"`.
Hard cutover (owner call): delete `src/lib/seo/dataforseo.ts`,
remove `DATAFORSEO_*` env, do not keep a fallback flag. Existing
`keyword_research_cache` rows keep `provider: "DataForSEO"` and still
render; new rows use `"FreeSuggest"`.
Metrics map: `monthlySearches/orgDifficulty/competition = null`,
new optional `trendInterest: number|null`, `rising: string[]|null`
surfaced in details line, not new columns. Storage (builder call):
persist Trends inside the existing `keywords` jsonb (`KeywordMetrics`
extended with optional fields) — no Drizzle migration needed because
jsonb is schemaless; same 14-day `stale` TTL.

Tradeoffs: + upstream Google calls originate from your Docker host
(not Vercel egress), so no shared-Vercel IP bans; one `compose.yaml`
to operate, keeps Node toolchain. - sidecar needs a public HTTPS URL
+ token since prod app is on Vercel; Trends still rate-limited
(mitigated by 24h disk cache on the host volume).

### B. Separate on Vercel (rejected)

Same logic as serverless functions in a second Vercel project.
+ zero local ops, scales to zero. - cold starts, shared Vercel egress
IP hits Google 429/CAPTCHA faster, extra project/env/latency
(app -> Vercel -> Google), harder disk cache. Rejected for
reliability and because Compose already exists.

### C. In-process library, no separate host (rejected)

`src/lib/seo/free-provider.ts` calls Google directly from Next.js.
+ simplest, zero ops. - rejected because owner explicitly wants a
separately hostable service, and it mixes throttle/cache logic into
the web app with no independent scaling or healthcheck.

## The design (as decided)

- New `keyword-sidecar/` service: `Dockerfile` (node:22-slim),
  `src/index.ts` (~300 LOC), static `catalogue.json`, file cache
  in `/data` volume. Concurrency 1 per key via in-memory queue +
  300ms inter-request delay. `Cache-Control: no-store` on app side
  stays; sidecar caches upstream 24h.
- Compose: add `keyword-sidecar: build: ./keyword-sidecar`,
  `environment: PORT=8000 CACHE_DIR=/data`,
  `volumes: [keyword_data:/data]`. Because prod app is on Vercel,
  expose via the host's existing TLS reverse proxy as
  `https://keywords.<domain>` (same pattern as DATABASE_URL/S3 for
  Vercel). Auth (owner-constrained): `Authorization: Bearer
  $KEYWORD_SIDECAR_TOKEN` required on all routes except `/health`;
  token is server-only on both sides. Local dev keeps
  `KEYWORD_SIDECAR_URL=http://127.0.0.1:8000` via
  `${KEYWORD_SIDECAR_BIND:-127.0.0.1}:8000` bind.
  `healthcheck: curl -f http://127.0.0.1:8000/health`.
- Env: deprecate `DATAFORSEO_LOGIN/PASSWORD`; add
  `KEYWORD_SIDECAR_URL` (e.g. `https://keywords.<domain>` in prod,
  `http://127.0.0.1:8000` locally) + `KEYWORD_SIDECAR_TOKEN`
  (server-only both sides). `.env.example`, `README`,
  `Dashboard -> Settings -> Publishing` updated: title "Free keyword
  research", copy "Configured via KEYWORD_SIDECAR_URL", button
  "Fetch live results (free)", footnote "Ideas from autocomplete +
  relative Trends interest. No exact volume. Dash = no data."
- API route (`src/app/api/seo/keywords/route.ts`): unchanged shape;
  import `KeywordResearchError` from free-provider; origin check
  message drops "(paid)"; advisory-lock transaction unchanged.
- Tests: `src/lib/auth.integration.test.ts` keyword block retargeted
  from `api.dataforseo.com` fetch mock to sidecar `/ideas`+`/trends`
  mock; catalogue test uses static NG/en fixture.
- Observability: sidecar logs upstream status + cache hit/miss;
  app keeps `stale` 14-day flag and offline-catalogue notice path.

## What's left to the builder

- Exact curated country list (starting proposal in doc is fine).
- Cache file format (JSONL vs SQLite) and eviction policy.
- Trends fetch implementation detail (direct Explore API vs minimal
  `trendspyg` port) as long as contract above holds.
- UI wording tweaks, as long as "free" and "no exact volume" are clear.
