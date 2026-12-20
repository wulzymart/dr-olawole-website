#!/command/with-contenv /bin/sh
set -eu

# Runs after Hermes initializes /opt/data and before gateway reconciliation.
# The official CLI persists these settings as the Hermes user.
hermes config set webapp.host 0.0.0.0
hermes config set webapp.port 9119

if [ -n "${HERMES_WEBAPP_PUBLIC_URL:-}" ]; then
    hermes config set webapp.public_url "$HERMES_WEBAPP_PUBLIC_URL"
fi

hermes config set webapp.enabled true
