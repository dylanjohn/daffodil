#!/bin/bash
# Daffodil launcher — double-click in Finder to start the notes app.
#
# It starts the local server if it isn't already running, then opens Daffodil
# in your browser (or the installed PWA window). The server keeps running in
# the background after this window closes, thanks to nohup.

set -e
cd "$(dirname "$0")"

PORT="${PORT:-4657}"
URL="http://localhost:${PORT}/"

# Build once if we've never built (or after a clean checkout).
if [ ! -f dist/server.js ] || [ ! -f public/app.js ]; then
  echo "Building Daffodil (first run)…"
  npm run build
fi

# Start the server only if nothing is already answering on the port.
if ! curl -s -o /dev/null "$URL"; then
  echo "Starting Daffodil server on port ${PORT}…"
  PORT="$PORT" nohup node dist/server.js >/tmp/daffodil.log 2>&1 &
  disown || true
  # Wait (up to ~6s) for it to come up.
  for _ in $(seq 1 30); do
    curl -s -o /dev/null "$URL" && break
    sleep 0.2
  done
else
  echo "Daffodil is already running."
fi

echo "Opening ${URL}"
open "$URL"
