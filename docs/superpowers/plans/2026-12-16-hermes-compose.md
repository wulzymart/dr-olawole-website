# Hermes in the Compose Stack Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Run Hermes in the app's Compose stack on the VPS with its own data volume, expose its API and web dashboard, and let the existing dashboard assistant use it with a shared key.

**Architecture:** A new `hermes` Compose service runs the official `nousresearch/hermes-agent:stable` image with `gateway run`, a named `hermes_data` volume, the API server enabled on `8642`, and the supervised web dashboard on `9119`. The app reaches it at `http://hermes:8642`. The assistant's key lookup falls back from the dashboard-saved secret to `HERMES_API_KEY`, which Compose sets from the same `HERMES_API_SERVER_KEY`.

**Tech Stack:** Docker Compose, Nous Hermes Agent image, Next.js 16, TypeScript, Vitest

**Spec:** `docs/superpowers/specs/2026-12-16-hermes-compose-design.md`

## Global Constraints

- Image: `nousresearch/hermes-agent:stable`, command `["gateway", "run"]`.
- Hermes data: named volume `hermes_data` mounted at `/opt/data`. Never bind a developer machine's `~/.hermes`.
- Ports: `${HERMES_BIND_HOST:-127.0.0.1}:${HERMES_API_PORT:-8642}:8642` and `${HERMES_BIND_HOST:-127.0.0.1}:${HERMES_DASHBOARD_PORT:-9119}:9119`.
- Required Hermes env: `API_SERVER_ENABLED=true`, `API_SERVER_HOST=0.0.0.0`, `API_SERVER_KEY`, `HERMES_DASHBOARD=1`, `HERMES_DASHBOARD_HOST=0.0.0.0`, and basic-auth username/password/secret.
- App env in Compose: `HERMES_GATEWAY_URL=http://hermes:8642` and `HERMES_API_KEY=${HERMES_API_SERVER_KEY}`.
- MCP endpoint inside the stack: `http://app:3000/api/mcp`.
- A key saved in the dashboard database wins over `HERMES_API_KEY`.

## Review Focus

- `HERMES_API_KEY` set to whitespace only: the assistant must treat it as missing (503), not send a blank bearer token.
- Saved dashboard key and env key both present but different: the saved key must win, otherwise a stale key looks like a gateway outage.
- `HERMES_API_SERVER_KEY` missing from `.env`: `docker compose config` must fail with a clear required-variable error, not start an open API server.
- Dashboard basic-auth variables missing: the Hermes container fails closed on its `0.0.0.0` bind; the plan's config check must catch it before deploy.
- Fresh `hermes_data` volume: the assistant cannot answer until `hermes setup` has configured a model provider; the README must say so.
- `docker compose down -v`: deletes Hermes config, sessions and memories; the README must warn.

---

### Task 1: Assistant key fallback

**Files:**
- Modify: `src/lib/assistant/hermes.ts`
- Test: `src/lib/assistant/hermes.test.ts`

**Interfaces:**
- Consumes: `getSecret(key: SecretKey): Promise<string | null>` from `@/lib/secrets`.
- Produces: unchanged exports `hermesConfig()`, `hermesHealth()`; internal `hermesKey(): Promise<string | null>`.

- [ ] **Step 1: Write the failing tests**

In `src/lib/assistant/hermes.test.ts`, change the existing mock to a controllable one and add the new cases. The top of the file becomes:

```ts
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getSecret } from "@/lib/secrets";
import { HermesError, startRun } from "./hermes";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/secrets", () => ({ getSecret: vi.fn(async () => "fixture") }));

beforeEach(() => { vi.mocked(getSecret).mockResolvedValue("fixture"); });
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
```

Add these tests at the end of the file:

```ts
it("uses HERMES_API_KEY when no key is saved in the dashboard", async () => {
  vi.mocked(getSecret).mockResolvedValueOnce(null);
  vi.stubEnv("HERMES_API_KEY", "env-key");
  vi.stubEnv("HERMES_GATEWAY_URL", "http://hermes.example");
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer env-key");
    return Response.json({ run_id: "r1", status: "started" });
  }));
  await expect(startRun({ input: "Hello", sessionId: "s1", instructions: "brand" }))
    .resolves.toEqual({ runId: "r1" });
});

it("prefers the saved dashboard key over the environment key", async () => {
  vi.stubEnv("HERMES_API_KEY", "env-key");
  vi.stubEnv("HERMES_GATEWAY_URL", "http://hermes.example");
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer fixture");
    return Response.json({ run_id: "r1", status: "started" });
  }));
  await startRun({ input: "Hello", sessionId: "s1", instructions: "brand" });
});

it("treats a blank environment key as missing", async () => {
  vi.mocked(getSecret).mockResolvedValueOnce(null);
  vi.stubEnv("HERMES_API_KEY", "   ");
  await expect(startRun({ input: "Hello", sessionId: "s1", instructions: "brand" }))
    .rejects.toMatchObject({ status: 503 });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `npx vitest run src/lib/assistant/hermes.test.ts`
Expected: the first new test fails on the bearer assertion (`Bearer fixture` instead of `Bearer env-key`); the blank-key test fails because the key is non-empty today.

- [ ] **Step 3: Implement `hermesKey` in `src/lib/assistant/hermes.ts`**

Add below `gatewayModel()`:

```ts
/** The dashboard-saved key wins; the environment key is the Compose default. */
async function hermesKey(): Promise<string | null> {
  const saved = await getSecret("hermes_api_key");
  return saved ?? (process.env.HERMES_API_KEY?.trim() || null);
}
```

In `hermesConfig`, replace `const key = await getSecret("hermes_api_key");` with `const key = await hermesKey();`.
In `hermesHealth`, replace `const key = await getSecret("hermes_api_key");` with `const key = await hermesKey();`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run src/lib/assistant/hermes.test.ts`
Expected: all tests in the file pass.

- [ ] **Step 5: Commit**

```bash
git add src/lib/assistant/hermes.ts src/lib/assistant/hermes.test.ts
git commit -m "feat: fall back to HERMES_API_KEY for the assistant key"
```

---

### Task 2: Hermes service and app wiring in Compose

**Files:**
- Modify: `compose.yaml`

**Interfaces:**
- Consumes: `HERMES_API_SERVER_KEY`, `HERMES_DASHBOARD_USERNAME`, `HERMES_DASHBOARD_PASSWORD`, `HERMES_DASHBOARD_SECRET` from the interpolation environment.
- Produces: service DNS name `hermes` on port `8642`; app container env `HERMES_GATEWAY_URL` and `HERMES_API_KEY`.

- [ ] **Step 1: Add the `hermes` service**

Insert after the `keyword-sidecar` service and before `app`:

```yaml
  hermes:
    image: nousresearch/hermes-agent:stable
    restart: unless-stopped
    command: [ "gateway", "run" ]
    volumes:
      - hermes_data:/opt/data
    environment:
      API_SERVER_ENABLED: "true"
      API_SERVER_HOST: 0.0.0.0
      API_SERVER_KEY: ${HERMES_API_SERVER_KEY:?Set HERMES_API_SERVER_KEY}
      HERMES_DASHBOARD: "1"
      HERMES_DASHBOARD_HOST: 0.0.0.0
      HERMES_DASHBOARD_BASIC_AUTH_USERNAME: ${HERMES_DASHBOARD_USERNAME:?Set HERMES_DASHBOARD_USERNAME}
      HERMES_DASHBOARD_BASIC_AUTH_PASSWORD: ${HERMES_DASHBOARD_PASSWORD:?Set HERMES_DASHBOARD_PASSWORD}
      HERMES_DASHBOARD_BASIC_AUTH_SECRET: ${HERMES_DASHBOARD_SECRET:?Set HERMES_DASHBOARD_SECRET}
    ports:
      - "${HERMES_BIND_HOST:-127.0.0.1}:${HERMES_API_PORT:-8642}:8642"
      - "${HERMES_BIND_HOST:-127.0.0.1}:${HERMES_DASHBOARD_PORT:-9119}:9119"
```

- [ ] **Step 2: Wire the app to Hermes**

In the `app` service, add `hermes` to `depends_on`:

```yaml
      hermes:
        condition: service_started
```

and add to the app's `environment`:

```yaml
      HERMES_GATEWAY_URL: http://hermes:8642
      HERMES_API_KEY: ${HERMES_API_SERVER_KEY}
```

- [ ] **Step 3: Add the named volume**

At the bottom `volumes:` section add `hermes_data:` next to `postgres_data`, `rustfs_data` and `keyword_data`.

- [ ] **Step 4: Validate the Compose file**

Create a throwaway env file (do not commit it):

```bash
cat > /tmp/hermes-compose-check.env <<'EOF'
POSTGRES_PASSWORD=check
S3_ACCESS_KEY_ID=check
S3_SECRET_ACCESS_KEY=check
KEYWORD_SIDECAR_TOKEN=check
HERMES_API_SERVER_KEY=check-key
HERMES_DASHBOARD_USERNAME=admin
HERMES_DASHBOARD_PASSWORD=check
HERMES_DASHBOARD_SECRET=check
EOF
docker compose --env-file /tmp/hermes-compose-check.env config --quiet
```

Expected: exit code 0, no output.

- [ ] **Step 5: Verify the resolved values**

Run:

```bash
docker compose --env-file /tmp/hermes-compose-check.env config | grep -E "HERMES_GATEWAY_URL|HERMES_API_KEY|hermes_data|hermes-agent"
```

Expected: `HERMES_GATEWAY_URL: http://hermes:8642`, `HERMES_API_KEY: check-key`, the `hermes_data` volume, and the `nousresearch/hermes-agent:stable` image line.

- [ ] **Step 6: Verify required Hermes variables fail loudly**

```bash
grep -v HERMES_API_SERVER_KEY /tmp/hermes-compose-check.env > /tmp/hermes-check-missing-key.env
docker compose --env-file /tmp/hermes-check-missing-key.env config --quiet
grep -v HERMES_DASHBOARD_PASSWORD /tmp/hermes-compose-check.env > /tmp/hermes-check-missing-auth.env
docker compose --env-file /tmp/hermes-check-missing-auth.env config --quiet
```

Expected: both commands exit non-zero; the first names `HERMES_API_SERVER_KEY`, the second names `HERMES_DASHBOARD_PASSWORD`.

- [ ] **Step 7: Commit**

```bash
git add compose.yaml
git commit -m "feat: run Hermes in the Compose stack"
```

---

### Task 3: Environment example and README

**Files:**
- Modify: `.env.example`
- Modify: `README.md`

**Interfaces:**
- Consumes: variable names from Tasks 1 and 2.
- Produces: documentation only.

- [ ] **Step 1: Extend `.env.example`**

Next to the existing Hermes block (`HERMES_GATEWAY_URL`, `HERMES_MODEL`), add:

```bash
# Hermes in the Compose stack. The API is published on 8642 and the web
# dashboard on 9119, loopback-only; front them with the TLS proxy.
# HERMES_API_SERVER_KEY is shared: the hermes container uses it as its API key
# and the app receives it as HERMES_API_KEY.
HERMES_API_SERVER_KEY=
# Web dashboard sign-in (required: the dashboard binds 0.0.0.0 in the container).
HERMES_DASHBOARD_USERNAME=
HERMES_DASHBOARD_PASSWORD=
HERMES_DASHBOARD_SECRET=
# Optional for non-Compose runs: the app falls back to this key when no key is
# saved in the dashboard. Compose sets it from HERMES_API_SERVER_KEY.
HERMES_API_KEY=
# Optional Compose host bindings and ports.
HERMES_BIND_HOST=127.0.0.1
HERMES_API_PORT=8642
HERMES_DASHBOARD_PORT=9119
```

- [ ] **Step 2: Add the README section**

Add a `## Hermes in the stack` section after `## Full stack with Docker Compose` (before `## Editorial media`), including:

- The stack runs Hermes (`nousresearch/hermes-agent`) with a persistent `hermes_data` volume; the API is at `http://127.0.0.1:8642` and the web dashboard at `http://127.0.0.1:9119`, behind the dashboard basic-auth credentials from `.env`.
- The app reaches Hermes at `http://hermes:8642`, and the assistant uses `HERMES_API_SERVER_KEY` unless a key is saved on the Developer page.
- First run: `docker compose up -d --build --wait`, then `docker compose exec hermes hermes setup` (or configure a model provider in the Hermes dashboard) before the assistant can answer.
- To let Hermes use the studio tools: create an API key in the dashboard, then add `http://app:3000/api/mcp` with that key in Hermes' MCP settings.
- `docker compose down -v` deletes the Hermes volume (config, sessions, memories); plain `docker compose down` keeps it.
- For production, pin the Hermes image by digest instead of `stable`.
- Also add table rows for the new variables in the existing Environment table, matching its style.

- [ ] **Step 3: Check the docs**

Run: `grep -n "HERMES_API_SERVER_KEY\|hermes_data\|9119" .env.example README.md`
Expected: each new name appears in both files.

- [ ] **Step 4: Commit**

```bash
git add .env.example README.md
git commit -m "docs: document Hermes in the Compose stack"
```

---

### Task 4: Full verification

**Files:** none (verification only)

- [ ] **Step 1: Unit tests**

Run: `npm test`
Expected: all tests pass.

- [ ] **Step 2: Typecheck**

Run: `npm run typecheck`
Expected: no new errors (the known keyword-sidecar `TS2307` errors may remain).

- [ ] **Step 3: Lint**

Run: `npm run lint`
Expected: no errors.

- [ ] **Step 4: Compose config**

Run: `docker compose --env-file /tmp/hermes-compose-check.env config --quiet`
Expected: exit code 0.
