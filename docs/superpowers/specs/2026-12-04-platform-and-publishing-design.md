# PostgreSQL migration and article publishing

## Outcome

Deploy the existing Next.js site against a fresh PostgreSQL 18 database and RustFS. A clinician can draft, preview, research, optimize and publish an illustrated article from the dashboard. A visitor or crawler can read the published page and its metadata directly from the server response. Starting empty removes the need for a Supabase data import.

## Infrastructure and deploy

Provide infrastructure-only Docker Compose with persistent PostgreSQL and RustFS volumes, health checks and environment-supplied credentials. Connect the separately deployed Next.js server through DATABASE_URL and S3 endpoint, region, bucket, credentials and path-style settings. Support a distinct public media origin or an application media route so internal storage hostnames never appear in article HTML. Verify current upstream package releases and container tags at implementation time, select the newest compatible production releases within PostgreSQL major 18, pin them and commit the Bun lockfile. If RustFS offers only prereleases, explicitly identify the selected upstream release.

Make the production start command run initialization before serving traffic, including when deployed outside Compose. Serialize database initialization across replicas with a PostgreSQL advisory lock. Apply checked-in Drizzle migrations, seed the site profile, services and availability from current starter data, bootstrap the administrator once, and ensure the media bucket exists. Use durable seed version markers and transactions so reruns preserve deliberate edits and deletions. Handle concurrent bucket creation and retries. Initialization failures stop startup with a useful diagnostic.

## Application migration

Replace Supabase clients, Auth and Storage across existing routes, background work and scripts. Model Better Auth identities and application relations together in Drizzle. Preserve administrator bootstrap, patient signup and login, existing OAuth and password recovery flows, session revocation, authorization and ownership checks. Port database functions, grants and policies by behavior, including scheduling constraints, transactional booking and payment updates, consultation encryption, clinician-only records and patient-visible summaries. Use the current working tree, including consultation work in progress, as the behavioral baseline. Resolve the configured clinician identity against the newly bootstrapped administrator for a fresh single-clinician installation. Retain existing payment, notification and calendar integrations.

## Articles, media and rendering

Extend the current article editor and posts schema. Store title, unique slug, featured media reference, alt text, excerpt, Tiptap JSON, validated server-rendered content, publication state and timestamps, SEO title and description, and optional Open Graph title, description and image overrides. Preserve tags, category and existing embed formats. Reuse the same article body renderer in authenticated draft preview and on the public page. Publish makes the article immediately discoverable at its canonical slug and in the article index. Drafts remain accessible only to authorized editors.

Add Media to dashboard navigation. Show all editorial uploads with thumbnail, name, type and alt text. Reuse this library as the featured image and inline image picker. Uploads require an administrator session, validated type and size, unique storage keys and a corresponding media record. Recover from partial uploads without exposing incomplete items. Preserve private attachment access controls. Support direct YouTube URL insertion with allowlisted embed origins and sanitize published markup.

Render each public page at request time. Supply route-specific title, description, canonical URL and social metadata for indexable pages. Add an XML sitemap of canonical public content and published articles. Exclude private, authentication and booking-reference pages from indexing. Render article structured data safely from stored fields and verified author information. Verify server HTML with JavaScript disabled and inspect metadata as a crawler.

## Research and AI

The editor selects a supported country, enters a topic or keyword and researches related terms. Show approximate monthly searches, organic difficulty, advertiser competition, source and reporting period where available. Indicate missing metrics explicitly. Cache by normalized query, country and language with a freshness timestamp. Keep credentials server-side and make paid lookups explicit editor actions.

### Approaches

The owner selected DataForSEO as the single provider for keyword metrics. Its location-specific Google Ads and Labs data cover volume, advertiser competition and organic difficulty where supported. Direct Google Ads plus DataForSEO would add separate credentials, quotas and a second integration.

Use OpenCode Zen, OpenCode Go or OpenRouter via server-configured credentials and model identifiers. Provide editor-triggered suggestions for article title, excerpt, selected body text and SEO/social fields. Show proposed wording for acceptance or dismissal. Applying a suggestion edits the working draft. Publishing remains an explicit action. Scope provider inputs to editorial content and keywords. Missing credentials, quotas or upstream failures leave manual editing, saving and publishing usable.

## Verification and implementation choices

Exercise a fresh deploy, concurrent initialization and redeploy after seed edits. Run repository tests, typecheck, lint and production build. Check patient/admin isolation, booking concurrency, payments, private consultation access, and an article round trip covering upload, picking existing media, YouTube embed, preview, publication, index visibility and metadata. Verify country-specific results, unavailable data, AI suggestion acceptance and provider errors using fixtures and live credentials when available. Read bundled Next.js guides before code changes.

Proposed defaults left to the builder include storage key layout, cache duration, provider adapter structure, request limits and layout details consistent with the existing dashboard.
