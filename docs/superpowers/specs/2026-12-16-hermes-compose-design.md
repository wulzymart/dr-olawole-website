# Run Hermes inside the Compose stack

**Status:** draft for approval
**Date:** 2026-12-16

## Intent

One `docker compose up` should bring up Hermes alongside the app, so the
existing assistant chat in the dashboard works, and the Hermes web dashboard
is reachable from the browser, without a separately managed Hermes process on
the server. The Compose stack is deployed on a separate VPS, so Hermes keeps
its own data volume there instead of reusing a developer machine's `~/.hermes`.

## Why

The assistant already exists in the app (`/dashboard/assistant`). It talks to a
Hermes gateway at `HERMES_GATEWAY_URL` (default `http://127.0.0.1:8642`) with a
key saved on the Developer page. Today that gateway has to be started by hand on
the host, and the key has to be pasted in manually. The user wants Hermes in the
same Compose stack, synced with the app, with both its API and its web interface
available.

## Goals

- A `hermes` service in `compose.yaml` running the official
  `nousresearch/hermes-agent` image, with its own persistent named volume for
  `/opt/data`.
- The Hermes API reachable by the app at `http://hermes:8642` and from the host
  at `127.0.0.1:8642`.
- The Hermes web dashboard reachable from the host at `127.0.0.1:9119`, behind
  its own basic-auth gate.
- The app's assistant uses a shared key from the environment when no key is
  saved in the dashboard.
- `.env.example` and `README.md` document the new variables and the one-time
  setup steps.

## Non-goals

- No changes to the assistant chat UI.
- No automatic registration of the app's MCP endpoint inside Hermes (the app
  already shows the endpoint and an API key can be created in the dashboard;
  Hermes' MCP settings get it once, manually).
- No TLS proxy. Both published ports stay loopback-only, like the other
  services.
- No reuse of a developer machine's `~/.hermes`; the VPS deployment starts
  from its own volume and is configured once inside the container.

## Approaches considered

1. **Official image in `compose.yaml` (chosen).** `nousresearch/hermes-agent`
   is the tested image, `/opt/data` is the documented mount point, and the
   gateway and dashboard are supervised by s6 in one container. Portable, no
   long local build.
2. **Build from the local `~/.hermes/hermes-agent`.** Exact local code, but the
   build context is in the user's home directory, the Debian build is long, and
   the repo would be tied to this machine.
3. **Keep Hermes as a separate Compose stack on a shared network.** Least
   coupling, but two stacks to start and stop, and the app's `depends_on`
   cannot express it.

## Design

### Compose `hermes` service

```yaml
hermes:
  image: nousresearch/hermes-agent:stable
  restart: unless-stopped
  command: ["gateway", "run"]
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

`command` is required: the image's default command is the interactive CLI,
which exits in a detach. The dashboard is supervised alongside the gateway by
s6 because `HERMES_DASHBOARD=1`. `hermes_data` is added to the top-level
`volumes:` section of `compose.yaml`.

The image tag is `stable` (checked: it exists on Docker Hub; the image uses its
own `v1.0.x` release series). Pin a digest for a real deployment.

### App service

- Add `HERMES_GATEWAY_URL: http://hermes:8642` to the app's `environment` so it
  overrides any `.env` value.
- Add `HERMES_API_KEY: ${HERMES_API_SERVER_KEY}` so the app can fall back to the
  same key.
- Add `hermes` to the app's `depends_on` (`condition: service_started`; the
  image has no documented HTTP healthcheck that works without auth).

### Shared key fallback

`src/lib/assistant/hermes.ts` currently reads only the encrypted
`hermes_api_key` from the database. Change it to
`(await getSecret("hermes_api_key")) ?? process.env.HERMES_API_KEY?.trim()`.
A key saved on the Developer page still wins; the environment key is the
zero-setup default for Compose. Add `HERMES_API_KEY` to `.env.example`.

### MCP registration (one-time, documented)

Hermes uses the app as an MCP server, protected by an app API key:

- App running in Compose: `http://app:3000/api/mcp` (container to container;
  the app's published port is intentionally not required for this).
- App running as a host dev server instead: `http://host.docker.internal:3000/api/mcp`,
  with `extra_hosts: ["host.docker.internal:host-gateway"]` on the `hermes`
  service.

The README documents: create an API key in the dashboard, add the MCP server in
Hermes' settings with that URL and key.

### Environment and docs

`.env.example` gains a block for `HERMES_API_SERVER_KEY`,
`HERMES_DASHBOARD_USERNAME`, `HERMES_DASHBOARD_PASSWORD`,
`HERMES_DASHBOARD_SECRET`, optional `HERMES_API_PORT` / `HERMES_DASHBOARD_PORT`
/ `HERMES_BIND_HOST`, and `HERMES_API_KEY`.
`README.md` gains a short "Hermes in the stack" section with the setup steps.

## Constraints and risks

- **First-run setup.** The named volume starts empty on the VPS. Run
  `hermes setup` once inside the container (or configure a model provider from
  the Hermes dashboard) before the assistant can answer. Model provider keys
  live in the volume, not in this repo.
- **Volume persistence.** `docker compose down -v` deletes Hermes' config,
  sessions and memories. The README warns about this; `docker compose down`
  without `-v` keeps them.
- **Dashboard auth is mandatory.** A non-loopback bind inside the container
  requires a registered auth provider; basic auth is the zero-infra choice.
  The port is still published loopback-only on the VPS; reach it through the
  TLS proxy or an SSH tunnel.
- **Key precedence.** A key saved in the dashboard database wins over
  `HERMES_API_KEY`; updating one but not the other can look like a stale key.
- **Environment keys win.** Values in the Compose `environment` override the
  same names in the volume's `.env`, so the published API key is the one in the
  VPS `.env` file.
- **MCP key is separate.** The Hermes API key authenticates the app to Hermes;
  the app API key authenticates Hermes to the app. They are different keys.

## Decisions made

- Hermes gets its own named volume rather than a developer machine's
  `~/.hermes` (user's choice): the Compose stack runs on a separate VPS, where
  the local install does not exist. It is configured once inside the container.
- Image tag `stable` (the release-gated tag; the image uses its own `v1.0.x`
  series); pin a digest in production.
- Shared key through an environment fallback, with the database key winning.
- MCP registration stays a documented one-time step rather than automation
  that would need to create and distribute an app API key.
