# PostgreSQL migration and publishing implementation plan

> **For agentic workers:** Use superpowers:subagent-driven-development or superpowers:executing-plans. Track each step with its checkbox.

**Goal** — Deploy the current application on PostgreSQL 18 and RustFS and support the full editorial workflow from country-specific keyword research to a published, server-rendered article.

**Architecture** — Keep the existing Next.js application and its public routes. The server owns database access, authorization, media completion and external API calls. The article preview and public page share a renderer.

**Tech stack** — PostgreSQL 18, Drizzle ORM and Kit, Better Auth, S3 SDK, RustFS, Next.js, Tiptap, DataForSEO, OpenCode Zen, OpenCode Go, OpenRouter.

**Spec** — [Approved design](../specs/2026-12-04-platform-and-publishing-design.md)

## Global constraints

Read the installed Next.js guides for each affected API before writing code. Work from a snapshot that includes the current uncommitted consultation changes. Preserve the original working tree when isolating work. Verify releases against npm and official image registries at execution time. Pin new dependencies, the latest PostgreSQL 18 patch and RustFS release, record any prerelease choice and update bun.lock. No live Supabase import is required.

## Review focus

- Simultaneous deploys or a restart during initialization must converge on one schema, administrator and seed history.
- Two competing slot reservations and duplicate payment webhooks must preserve one valid booking transaction.
- Patients cannot read another patient's records or unpublished clinician notes through direct requests.
- A failed upload cannot become a selectable featured image or produce a broken publication.
- A missing keyword score, unavailable model or upstream quota failure must leave the editor's draft intact.

## Execution sequence

For each task, exercise its listed regression against the baseline, implement, rerun the focused checks, and commit only the task files after green verification. Use a disposable database and bucket for integration checks.

### Task 1 Provision infrastructure and initialize a fresh installation

- [x] Add compose.yaml with persistent PostgreSQL 18 and RustFS services, health checks and configurable credentials. Set database volume location according to the selected official 18 image. Verify with docker compose config and docker compose up -d --wait.
- [x] Add drizzle.config.ts, src/lib/db/schema.ts, src/lib/db/index.ts and generated drizzle/ migrations. Reconcile every table, constraint, index, function and final schema change across supabase/migrations including uncommitted consultation work. Include Better Auth schema for the selected adapter and UUID identity strategy.
- [x] Add scripts/initialize.ts and wire the production start script, .env.example and README. Implement initializeDeployment(): Promise<void> using a dedicated lock connection, migrations, transactional versioned seed based on supabase/seed.sql, admin bootstrap and bucket creation. Fail startup on initialization errors. Complete the Better Auth bootstrap in task 2.
- [x] Add an integration check running initialization twice concurrently, edit a seeded service and remove a seeded availability entry, rerun and assert both changes persist. Repeat after interrupting initialization. Check persistent objects after container restart.

### Task 2 Move identity, recovery and authorization to Better Auth

- [x] Implement server-side Better Auth configuration and Drizzle adapter, Next.js auth handler, password and existing Google flows. Port src/lib/auth.ts, auth-bootstrap.ts, patient-auth.ts, password-reset-limit.ts, recovery-grant.ts, src/proxy.ts and their route/action callers. Preserve existing redirect destinations and distinguish calendar authorization from sign-in.
- [x] Bind admin/clinician authorization to the bootstrapped identity. Keep signup, reset throttling, one-use recovery and revocation semantics. Test first deploy, redeploy after password change, patient signup, wrong-role access, expired recovery and reused recovery.
- [x] Run the affected auth, signup, recovery and proxy tests with actual database-backed coverage of identity creation and session authorization.

### Task 3 Port application data and business transactions

- [x] Replace Supabase queries in src/lib/data.ts, booking/, payments/, google/, notify/, consultations/, secrets.ts and src/app actions, layouts, handlers and server pages. Keep public data-function signatures and verify every caller using a repository-wide import and RPC inventory.
- [x] Preserve transactional scheduling, payment idempotency, encrypted notes and explicit access checks formerly supplied by database policies. Port relevant supabase/tests assertions to PostgreSQL integration tests. Exercise simultaneous reservations, duplicate webhook delivery and attempted cross-patient reads.
- [x] Run booking, consultation, payments, Google sync and reminder tests. Check administrator, patient and anonymous flows using distinct sessions.

### Task 4 Provide a shared media library

- [x] Add a Drizzle media table and migration, src/lib/media/storage.ts, guarded upload/list handlers, src/app/dashboard/media/page.tsx and a Media link in src/components/dashboard/nav.tsx. Retain the client image preparation in src/lib/upload.ts. Store object keys and return stable public editorial URLs.
- [x] Implement an accessible picker shared by the editor and featured-image field. Verify file type, size, ownership and object existence before listing a completed upload. Cover interrupted transfers, duplicate completion and private-file exclusion.
- [x] Exercise upload, reload, search/select and image delivery against RustFS. Retire the legacy Supabase storage script and remaining Supabase dependencies after checking all application imports.

### Task 5 Publish and preview articles with server-rendered SEO

- [x] Extend the posts schema and dashboard save action with featured media and social overrides. Extend post-editor.tsx and rich-editor.tsx for selection, upload and YouTube embeds. Preserve existing draft/publish controls and formats. Validate and sanitize server-side.
- [x] Extract the article renderer used by articles/[slug]/page.tsx for reuse in authenticated dashboard preview. Verify unpublished slugs return 404 publicly, preview requires an administrator and publishing immediately updates the index and canonical page.
- [x] Inspect every public route. Implement request-time rendering, per-route canonical/description/social metadata, safe structured data, sitemap and indexing exclusions. Check initial HTML with JavaScript disabled and a crawler user agent. Cover a title containing markup and verify HTML escaping and JSON-LD integrity.

### Task 6 Integrate country-specific keyword research

- [x] Implement src/lib/seo/dataforseo.ts and dashboard research controls. Use supported country/language pairs, a category-appropriate keyword discovery endpoint, and Google Ads/Labs results joined by keyword and target. Return volume, organic difficulty, advertiser competition, provider and data dates as available.
- [x] Cache by country, language and normalized query in PostgreSQL. Trigger paid refresh only on an explicit authenticated request. Test the same phrase in two countries, null versus zero, partial results and quota failure with provider fixtures. Preserve the draft during each lookup.

### Task 7 Integrate AI suggestions and verify deployment

- [x] Add src/lib/editorial/ai.ts with explicit Zen, Go and OpenRouter configuration. Verify endpoint, authentication, model and payload per provider against its official documentation. Keep credentials server-only and use allowlisted editorial fields.
- [x] Add suggestion, accept and dismiss controls for title, excerpt, selected Tiptap text and SEO/social fields. Apply a body suggestion only to the matching selection/version. Test stale suggestions, rejection, unavailable providers and omitted credentials.
- [x] Run bun run typecheck, bun run lint, bun run test and bun run build. Smoke-test the documented production start against empty volumes, repeat on populated volumes, and verify the entire research → draft → preview → publish flow. Document which external calls used live credentials versus fixtures. Update deployment and environment instructions for the final verified pins.
