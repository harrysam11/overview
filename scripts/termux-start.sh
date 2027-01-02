#!/data/data/com.termux/files/usr/bin/bash
set -Eeuo pipefail

ROOT="${HABITFLOW_DIR:-$HOME/overview}"
PORT="${HABITFLOW_PORT:-5173}"
API_PORT="8765"
DB="${HABITFLOW_DB:-$HOME/.local/share/habitflow/habitflow.sqlite3}"

if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
  echo "Install Node.js first: pkg install nodejs-lts git python" >&2
  exit 1
fi
if ! command -v python3 >/dev/null 2>&1; then
  echo "Install Python first: pkg install python" >&2
  exit 1
fi
if [ ! -f "$ROOT/package.json" ]; then
  echo "HabitFlow repository not found at $ROOT" >&2
  echo "First clone it with: git clone https://github.com/harrysam11/overview.git $ROOT" >&2
  exit 1
fi

cd "$ROOT"
if [ ! -d node_modules ]; then
  npm ci
fi

mkdir -p "$(dirname "$DB")"
chmod 700 "$(dirname "$DB")"
export HABITFLOW_DB="$DB"
export HABITFLOW_WEB_PORT="$PORT"

# Use HabitFlow-specific Age identity; never reuse another project's key.
export HABITFLOW_AGE_IDENTITY="${HABITFLOW_AGE_IDENTITY:-$HOME/.config/age/habitflow-backup.key}"

if python3 -c 'import sys,urllib.request; urllib.request.urlopen("http://127.0.0.1:"+sys.argv[1]+"/health",timeout=1)' "$API_PORT" >/dev/null 2>&1; then
  echo "A HabitFlow SQLite service is already listening on port $API_PORT." >&2
  echo "Stop the other service before starting this instance." >&2
  exit 1
fi

python3 scripts/termux-sqlite-server.py &
API_PID=$!
sync_worker() {
  # Allow the SQLite service's startup snapshot to finish before the first upload.
  while true; do
    sleep 20
    if bash "$ROOT/scripts/termux-backup-github.sh"; then
      :
    else
      echo "HabitFlow GitHub backup sync is not ready; local SQLite backups remain available." >&2
    fi
    sleep 21600
  done
}
sync_worker &
SYNC_PID=$!

cleanup() {
  kill "$SYNC_PID" "$API_PID" 2>/dev/null || true
  wait "$SYNC_PID" 2>/dev/null || true
  wait "$API_PID" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

for _ in 1 2 3 4 5 6 7 8 9 10; do
  if python3 -c 'import sys,urllib.request; urllib.request.urlopen("http://127.0.0.1:"+sys.argv[1]+"/health",timeout=1)' "$API_PORT" >/dev/null 2>&1; then
    break
  fi
  sleep 1
done
if ! python3 -c 'import sys,urllib.request; urllib.request.urlopen("http://127.0.0.1:"+sys.argv[1]+"/health",timeout=1)' "$API_PORT" >/dev/null 2>&1; then
  echo "SQLite service did not start. Check the Python error above." >&2
  exit 1
fi

echo "HabitFlow SQLite database: $DB"
echo "HabitFlow web app: http://127.0.0.1:$PORT"
echo "SQLite API is loopback-only on port $API_PORT."
echo "Keep Termux open while using HabitFlow. Stop with Ctrl+C."
echo "Encrypted GitHub backup sync: startup + every 6 hours (when age and gh are configured)."

VITE_HABITFLOW_SQLITE=1 npm run dev -- --host 127.0.0.1 --port "$PORT" --strictPort
