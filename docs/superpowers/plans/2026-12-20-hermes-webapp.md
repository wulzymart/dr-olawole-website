# Hermes Webapp Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans to implement this approved design. Steps use checkbox syntax for tracking.

**Goal:** Automatically enable the built-in Hermes Webapp on the existing Compose gateway.

**Architecture:** Keep the upstream image and default entrypoint. Run a mounted initialization script after Hermes initializes the data directory and before gateway reconciliation. Configure remote access using the same sign-in credentials and optional public URL.

**Tech Stack:** Docker Compose, POSIX shell, Hermes configuration CLI.

**Spec:** `docs/superpowers/specs/2026-12-20-hermes-webapp-design.md`

## Global constraints

- Image `nousresearch/hermes-agent:stable`, gateway command `gateway run` and `hermes_data:/opt/data`.
- Webapp listener `0.0.0.0:9119`, gateway API on `8642`, host publishing opt-in.
- Retain existing authentication configuration and other persisted settings.

## Review focus

- Existing volume and clean volume both receive the three Webapp settings before the supervised gateway starts.
- A blank optional public URL leaves persisted configuration intact. A configured URL is passed intact to the CLI.
- The startup script is executable and stops on a failing configuration command.
- The legacy dashboard enable flag is absent and the Compose service still provides authentication.

### Task 1: Enable and document the gateway Webapp

**Files:** Create `scripts/hermes-webapp-init.sh`. Modify `compose.yaml`, `.env.example` and `README.md`.

- [x] Verify the current Compose file still enables the legacy dashboard and has no startup script.
- [x] Add the executable script, using the image's `with-contenv` interpreter and `hermes config set` for each setting. Set `webapp.public_url` only when `HERMES_WEBAPP_PUBLIC_URL` is supplied.
- [x] Mount the script read-only at `/etc/cont-init.d/01-webapp-config` and pass the optional URL. Remove the legacy dashboard activation and host settings. Preserve the credential mapping and optional host port bindings.
- [x] Update the environment example and README for Webapp startup, proxy configuration, first-run model setup and status checks.
- [x] Validate `sh -n`, script executable mode, a mocked configuration CLI for default and custom public URLs and command failure, and `docker compose config --quiet` with synthetic environment values.
- [x] Run an isolated service and verify its Webapp status, authentication and API through restart. The pulled stable image served the Webapp on port `9119`, advertised its password sign-in provider, and returned a healthy API response on `8642` before and after restart. The saved public URL and unrelated configuration survived. The isolated container, network and volume were removed after the test.
