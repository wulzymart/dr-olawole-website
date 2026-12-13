# Dockerize the app and deploy it with the existing Compose stack

**Intent:** `docker compose up -d --wait` brings up the whole stack, app included,
with database migrations and first-run initialization running automatically at app
startup.

## Goals

- A production-style Docker image for the Next.js app.
- An `app` service in `compose.yaml` that deploys alongside the existing
  PostgreSQL, RustFS and keyword-sidecar services.
- Initialization (`db:initialize`: migrations, seeds, administrator bootstrap,
  media bucket) baked into container startup.
- Documented knobs for the new Compose bindings and internal URLs.

## Non-goals

- No dev/hot-reload container; `npm run dev` stays the development workflow.
- No TLS proxy; the app binds loopback by default like the other services.
- No changes to the existing infra services or `next.config`.

## Approaches considered

1. **Full runtime image, initialize on boot (chosen).** One app service running
   the existing `npm start`. Matches current production startup exactly. Cost: a
   larger image and initialization reruns on every restart (advisory-locked and
   idempotent).
2. **Standalone web image + one-shot init service.** Smaller web image, but two
   build targets, more Compose wiring, and initialization still needs full
   dependencies, `scripts/`, `drizzle/` and `src/`.
3. **App image with manual initialization.** Most explicit, but not
   one-command deployment.

## Design

### Dockerfile (repo root, multi-stage)

- `base`: `node:22-slim` with the bun binary copied from `oven/bun:1`.
- `deps`: `bun install --frozen-lockfile` (`bun.lock` is the only root lockfile).
- `build`: `npm run build`.
- `prod-deps`: `bun install --frozen-lockfile --production`.
- `runner`: `node:22-slim`, `NODE_ENV=production`, copies production
  `node_modules`, `.next`, `public`, `scripts`, `drizzle`, `src`,
  `next.config.ts`, `tsconfig.json` and `package.json` (tsconfig is required at
  runtime so `tsx` resolves the `@/*` path aliases during initialization).
  `CMD ["npm", "start"]` runs initialization and then `next start`.

`.dockerignore` excludes `node_modules`, `.next`, `.git`, `.env*`, coverage and
other local-only artifacts.

### Compose `app` service

- `build: .`, `restart: unless-stopped`.
- Waits for healthy `postgres`, `rustfs` and `keyword-sidecar`.
- `env_file: .env` for the application secrets, with overrides:
  - `DATABASE_URL` constructed from `POSTGRES_*`
    (`postgresql://${POSTGRES_USER}:${POSTGRES_PASSWORD}@postgres:5432/${POSTGRES_DB}`),
    overridable with `APP_DATABASE_URL`.
  - `S3_ENDPOINT=http://rustfs:9000`, overridable with `APP_S3_ENDPOINT`.
  - `KEYWORD_SIDECAR_URL=http://keyword-sidecar:8000`.
- Publishes `${APP_BIND_HOST:-127.0.0.1}:${APP_PORT:-3000}:3000`.
- Healthcheck using `node -e "fetch(...)"`, matching the sidecar's style.

### Documentation

- `.env.example`: `APP_BIND_HOST`, `APP_PORT`, `APP_DATABASE_URL`,
  `APP_S3_ENDPOINT` with comments.
- `README.md`: short section on running the full stack with Compose.

## Constraints and risks

- Constructing `DATABASE_URL` breaks on URL-reserved characters in
  `POSTGRES_PASSWORD`; set `APP_DATABASE_URL` with the percent-encoded password.
- Initialization reruns on every restart, serialized by the PostgreSQL advisory
  lock.
- If `next build` touches the database during the image build, placeholder
  build-time env is passed; runtime env stays authoritative.
- `S3_ENDPOINT` is internal to the Compose network, so presigned media URLs used
  for social publishing point at an internal host. Browser media delivery goes
  through `/media/[id]`, so this matches the existing self-hosted limitation.

## Decisions made

- Bun only for dependency installation; node for build and run.
- `env_file` plus URL overrides instead of enumerating every application
  variable in Compose.
- App port loopback-bound by default; an external proxy handles TLS in
  production.
