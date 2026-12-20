# Hermes Webapp in Compose

## Goal

Replace the deprecated Hermes dashboard with the gateway's built-in Webapp. The Webapp starts automatically with the Compose service and uses the existing Hermes data volume and gateway.

## Approaches

- Automatic activation (selected). Mount an executable, read-only initialization script into the official image's s6 initialization sequence. It configures the Webapp after Hermes seeds and migrates its configuration, before the gateway starts. This also works on a fresh data volume.
- Manual activation. Run the upstream CLI configuration commands once against the persistent volume and recreate the container. This has fewer repository changes but requires a separate deployment step on each new installation.

## Design

- Continue using `nousresearch/hermes-agent:stable` and `gateway run` with the official entrypoint. Mount the startup script after Hermes' setup hook and before profile reconciliation.
- Use `hermes config set` to enable `webapp.enabled`, bind `webapp.host` to `0.0.0.0`, and set `webapp.port` to `9119`. Use the existing volume's configuration and preserve its other settings.
- Remove `HERMES_DASHBOARD` and `HERMES_DASHBOARD_HOST`. Keep the existing authentication environment variables because Hermes Webapp uses the same sign-in providers. Support an optional Webapp public URL for the existing TLS reverse proxy and document its configuration.
- Keep the optional host port bindings commented out, with the Webapp's internal port at `9119` and the application gateway API at `8642`. Route the existing proxy to `hermes:9119`.
- Update `.env.example` and `README.md` with the Webapp configuration, upgrade and verification steps. Explain how to set a public URL and trusted proxy addresses for remote access; public access should use HTTPS and Hermes' recommended OAuth provider.

## Verification

Validate the Compose configuration and startup script. Where the image and Docker are available, start an isolated Hermes container with a fresh volume, confirm the Webapp status and sign-in gate, and verify the gateway API and persistence on restart. Existing Hermes settings, including model provider, sessions, MCP configuration and memories, must survive activation.

## Upstream reference

[Hermes Docker Webapp and migration documentation](https://hermesagent.com/docs/user-guide/docker#moving-a-dashboard-backend-to-the-gateway)
