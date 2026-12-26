#!/usr/bin/env bash
# ==============================================================================
# NexusDesk OS — Double-Clickable macOS Launcher (BL-DIST-07 Phase 2)
# Sets up .venv on first launch, builds the Web UI, starts backend/server.py,
# and opens http://127.0.0.1:<port> in your default browser.
# ==============================================================================

set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$APP_DIR"

if [ ! -x "$APP_DIR/.venv/bin/python" ]; then
  echo "[nexusdesk] First-time setup detected. Running ./install.sh..."
  chmod +x "$APP_DIR/install.sh" 2>/dev/null || true
  "$APP_DIR/install.sh" --no-service
fi

PORT="9200"
if [ -f "$APP_DIR/.env" ]; then
  ENV_PORT="$(grep -E '^NEXUSDESK_PORT=' "$APP_DIR/.env" 2>/dev/null | cut -d= -f2 | tr -d '"\r ' || true)"
  [ -n "$ENV_PORT" ] && PORT="$ENV_PORT"
fi

URL="http://127.0.0.1:${PORT}"
export PYTHONUNBUFFERED=1
export NEXUSDESK_SINGLE_USER=true

echo "[nexusdesk] Starting NexusDesk OS at ${URL} (Ctrl+C to stop)..."

# Open browser automatically once the server responds
(
  for _ in $(seq 1 40); do
    if curl -sf "${URL}/api/version" >/dev/null 2>&1; then
      if command -v open >/dev/null 2>&1; then
        open "$URL" >/dev/null 2>&1 || true
      elif command -v xdg-open >/dev/null 2>&1; then
        xdg-open "$URL" >/dev/null 2>&1 || true
      fi
      exit 0
    fi
    sleep 0.5
  done
) &

exec "$APP_DIR/.venv/bin/python" "$APP_DIR/backend/server.py"
