#!/usr/bin/env bash
# ═══════════════════════════════════════════════════════════════════════════
# Lumare — macOS / Linux launcher
# ═══════════════════════════════════════════════════════════════════════════
# Mirrors Lumare.bat: clears zombie dev ports, then launches Electron which
# spawns uvicorn (backend, :8000) and next dev (frontend, :3000).
# ═══════════════════════════════════════════════════════════════════════════

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

echo "[Lumare] Clearing zombie dev ports..."

# Kill anything bound to our dev ports (silent if nothing to kill).
# Prior Lumare crashes can leave node / python / electron holding 3000 or 8000.
# Electron's main.js watches ONLY port 3000, so if Next falls back to 3001+
# the splash hangs forever.
for PORT in 3000 3001 3002 3003 3004 3005 8000; do
  PIDS=$(lsof -ti tcp:"$PORT" 2>/dev/null || true)
  if [ -n "$PIDS" ]; then
    echo "  - killing PID(s) on :$PORT  →  $PIDS"
    # shellcheck disable=SC2086
    kill -9 $PIDS 2>/dev/null || true
  fi
done

sleep 0.3

echo "[Lumare] Launching Electron..."
cd electron
npx electron .
