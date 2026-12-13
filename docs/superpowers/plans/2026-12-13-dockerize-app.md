# Dockerize the App and Deploy It with Compose Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a production image of the Next.js app and add it to the existing Compose stack so one command brings up the app with its infrastructure and runs database initialization at startup.

**Architecture:** A multi-stage Dockerfile installs dependencies with bun from `bun.lock`, builds with `next build`, and runs `npm start` (initialization then `next start`) on `node:22-slim`. Compose gains an `app` service that waits for the existing services to become healthy and overrides the loopback URLs with in-network service names.

**Tech Stack:** Docker, Docker Compose, Node 22, bun (install only), Next.js 16.4.6, PostgreSQL, RustFS (S3), keyword sidecar.

**Spec:** `docs/superpowers/specs/2026-12-13-dockerize-app-design.md`

## Global Constraints

- Node 22+ runtime; Next.js stays pinned at 16.4.6 and Better Auth at 1.7.29 (do not touch `package.json`).
- `bun.lock` is the only root lockfile; dependency installation uses `bun install --frozen-lockfile`.
- Never bake `.env*` files or secrets into the image.
- Do not modify the existing `postgres`, `rustfs` or `keyword-sidecar` services.
- App port binds loopback by default (`APP_BIND_HOST=127.0.0.1`, `APP_PORT=3000`); TLS stays with an external proxy.
- Initialization runs in the container at startup, serialized by the PostgreSQL advisory lock, and must stay idempotent across restarts.
- Do not print secret values from `.env` in logs or plan output.

## Review Focus

- `POSTGRES_PASSWORD` containing URL-reserved characters (`@ : / ? # %`) silently produces a malformed `DATABASE_URL`; `APP_DATABASE_URL` is the escape hatch. Pinned by Task 2's override check.
- A missing or partial `.env` stops Compose at interpolation (`:?`) or the app at a named initialization stage; the failure must stay loud, never fall back to defaults for secrets.
- `next build` runs without runtime env; if a prerender reads one, add build-stage placeholders for server-side variables only, never `NEXT_PUBLIC_*` (they are frozen into the client bundle). Pinned by Task 1's build step.
- Restarting the app reruns initialization; the advisory lock serializes concurrent replicas and completed steps are idempotent. Pinned by Task 2's restart step.
- The app healthcheck fails during the initialization window; `start_period` must cover it, and `docker compose up --wait` must not report healthy before the server listens. Pinned by Task 2's `up --wait` step.

---

### Task 1: Production app image

**Files:**
- Create: `Dockerfile`
- Create: `.dockerignore`

**Interfaces:**
- Consumes: `package.json`, `bun.lock`, `scripts/`, `drizzle/`, `src/`, `public/`, `next.config.ts`, `tsconfig.json`.
- Produces: image with `WORKDIR /app`, `EXPOSE 3000`, `CMD ["npm", "start"]`. Task 2's `app` service builds it with `build: .`.

- [ ] **Step 1: Write `.dockerignore`**

```
node_modules
.next
.git
.env*
coverage
docs
graphify-out
.claude
.superpowers
keyword-sidecar
tsconfig.tsbuildinfo
next-env.d.ts
README.md
```

`drizzle/`, `scripts/`, `src/` and `public/` must not be excluded.

- [ ] **Step 2: Write `Dockerfile`**

```dockerfile
FROM node:22-slim AS base
COPY --from=oven/bun:1 /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /app

FROM base AS deps
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

FROM base AS build
COPY --from=deps /app/node_modules ./node_modules
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build

FROM base AS prod-deps
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

FROM node:22-slim AS runner
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1
WORKDIR /app
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/.next ./.next
COPY --from=build /app/public ./public
COPY --from=build /app/scripts ./scripts
COPY --from=build /app/drizzle ./drizzle
COPY --from=build /app/src ./src
COPY --from=build /app/next.config.ts ./next.config.ts
COPY --from=build /app/tsconfig.json ./tsconfig.json
COPY --from=build /app/package.json ./package.json
EXPOSE 3000
CMD ["npm", "start"]
```

`tsconfig.json` ships because `scripts/initialize.ts` imports modules that use the `@/*` path aliases, resolved by `tsx` at runtime.

- [ ] **Step 3: Build the image**

Run: `docker build -t dr-olawole-app:test .`
Expected: build succeeds. If it fails because a module reads a runtime env during prerendering, add build-stage `ENV` placeholders for those server-side variables only and retry; never set `NEXT_PUBLIC_*`.

- [ ] **Step 4: Verify the runtime payload**

Run:
```bash
docker run --rm --entrypoint sh dr-olawole-app:test -c \
  'test -f .next/BUILD_ID && test -f drizzle/meta/_journal.json && test -f scripts/initialize.ts && test -f tsconfig.json && test -f node_modules/tsx/package.json && echo ok'
```
Expected: `ok`

- [ ] **Step 5: Verify no env file was baked in**

Run:
```bash
docker run --rm --entrypoint sh dr-olawole-app:test -c '! ls -a | grep -qE "^\.env" && echo clean'
```
Expected: `clean`

- [ ] **Step 6: Commit**

```bash
git add Dockerfile .dockerignore docs/superpowers/specs/2026-12-13-dockerize-app-design.md docs/superpowers/plans/2026-12-13-dockerize-app.md
git commit -m "build: add production Docker image for the app"
```

---

### Task 2: App service in Compose, env knobs and docs

**Files:**
- Modify: `compose.yaml` (add `app` service after `keyword-sidecar`)
- Modify: `.env.example`
- Modify: `README.md`

**Interfaces:**
- Consumes: the image from Task 1 (`build: .`).
- Produces: Compose service named `app`, published on `${APP_BIND_HOST:-127.0.0.1}:${APP_PORT:-3000}`; env knobs `APP_ENV_FILE`, `APP_BIND_HOST`, `APP_PORT`, `APP_DATABASE_URL`, `APP_S3_ENDPOINT`.

- [ ] **Step 1: Add the `app` service to `compose.yaml`**

Insert after the `keyword-sidecar` service, before `volumes:`:

```yaml
  app:
    build: .
    restart: unless-stopped
    depends_on:
      postgres:
        condition: service_healthy
      rustfs:
        condition: service_healthy
      keyword-sidecar:
        condition: service_healthy
    env_file:
      - ${APP_ENV_FILE:-.env}
    environment:
      DATABASE_URL: ${APP_DATABASE_URL:-postgresql://${POSTGRES_USER:-olawole}:${POSTGRES_PASSWORD}@postgres:5432/${POSTGRES_DB:-olawole}}
      S3_ENDPOINT: ${APP_S3_ENDPOINT:-http://rustfs:9000}
      KEYWORD_SIDECAR_URL: http://keyword-sidecar:8000
    ports:
      - "${APP_BIND_HOST:-127.0.0.1}:${APP_PORT:-3000}:3000"
    healthcheck:
      test: ["CMD", "node", "-e", "fetch('http://127.0.0.1:3000/').then((r) => { if (!r.ok) process.exit(1) }).catch(() => process.exit(1))"]
      interval: 10s
      timeout: 3s
      retries: 5
      start_period: 60s
```

`environment` wins over `env_file`, so the app talks to `postgres`, `rustfs` and `keyword-sidecar` by service name even when `.env` holds loopback addresses.

- [ ] **Step 2: Document the knobs in `.env.example`**

Append:

```
# Docker Compose app service. The app container loads secrets from this file
# (or APP_ENV_FILE) in addition to the interpolation values above.
APP_ENV_FILE=.env
# Host binding for the app's HTTP port. Keep loopback unless a proxy fronts it.
APP_BIND_HOST=127.0.0.1
APP_PORT=3000
# Optional in-container overrides. The app reaches the other Compose services
# by name (postgres, rustfs, keyword-sidecar).
# Set APP_DATABASE_URL (with a percent-encoded password) when POSTGRES_PASSWORD
# contains URL-reserved characters.
APP_DATABASE_URL=
# Set when the S3 API must be reached at a different address inside the app.
APP_S3_ENDPOINT=
```

- [ ] **Step 3: Validate the Compose file (happy path and missing secrets)**

Run: `docker compose config --quiet`
Expected: exit 0 with the workspace `.env` populated.

Run: `docker compose --env-file /dev/null config --quiet`
Expected: non-zero exit naming a missing required variable (`Set POSTGRES_PASSWORD` or similar); secrets never silently default.

- [ ] **Step 4: Verify the database URL override wins**

Run:
```bash
APP_DATABASE_URL='postgresql://olawole:p%40ss@postgres:5432/olawole' docker compose config | grep 'p%40ss'
```
Expected: the rendered `DATABASE_URL` contains `p%40ss` (proves reserved-character passwords have an escape hatch).

- [ ] **Step 5: Build and start the full stack**

Run: `docker compose up -d --build --wait`
Expected: all four services healthy, including `app`. If `app` exits, read `docker compose logs app`; initialization errors name the failing stage.

- [ ] **Step 6: Verify the app serves HTTP**

Run:
```bash
node -e "fetch('http://127.0.0.1:3000/').then((r) => { console.log(r.status); process.exit(r.ok ? 0 : 1) }).catch(() => process.exit(1))"
```
Expected: prints `200` and exits 0.

- [ ] **Step 7: Verify initialization applied migrations**

Run:
```bash
docker compose exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc "select count(*) from drizzle.__drizzle_migrations"'
```
Expected: an integer greater than 0.

- [ ] **Step 8: Verify restart idempotency**

Run: `docker compose restart app && docker compose up -d --wait`
Expected: `app` becomes healthy again; initialization reruns without an error under the advisory lock.

- [ ] **Step 9: Document the Compose deployment in `README.md`**

Add a section after "Database setup":

```markdown
## Full stack with Docker Compose

With `.env` populated (see above), start the app with its infrastructure:

```bash
docker compose up -d --build --wait
```

The app is published at `http://127.0.0.1:3000` by default (`APP_BIND_HOST`,
`APP_PORT`). The container runs the same startup as `npm start`: it applies
migrations, seeds starter data, bootstraps the administrator and ensures the
media bucket before serving requests. Restarting the app reruns
initialization; the PostgreSQL advisory lock serializes it and completed steps
are idempotent.

Inside the Compose network the app uses `postgres:5432`, `rustfs:9000` and
`keyword-sidecar:8000`. If `POSTGRES_PASSWORD` contains URL-reserved
characters, set `APP_DATABASE_URL` with the percent-encoded password.
Application secrets are read from `.env` by default; set `APP_ENV_FILE` to use
another file, for example `APP_ENV_FILE=.env.local docker compose up -d`.
```

- [ ] **Step 10: Commit**

```bash
git add compose.yaml .env.example README.md
git commit -m "feat: deploy the app in the Compose stack"
```
