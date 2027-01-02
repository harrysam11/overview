#!/data/data/com.termux/files/usr/bin/bash
set -Eeuo pipefail

ROOT="${HABITFLOW_DIR:-$HOME/overview}"
PORT="${HABITFLOW_PORT:-5173}"
API_PORT="8765"
DB="${HABITFLOW_DB:-$HOME/.local/share/habitflow/habitflow.sqlite3}"
DATA_DIR="$(dirname "$DB")"
LOCK_DIR="$DATA_DIR/launcher.lock"
API_PID=""
SYNC_PID=""
LOCK_OWNED=0

healthy() {
  python3 - "$1" <<'PY'
import sys, urllib.request
try:
    with urllib.request.urlopen("http://127.0.0.1:" + sys.argv[1], timeout=1) as response:
        sys.exit(0 if response.status == 200 else 1)
except Exception:
    sys.exit(1)
PY
}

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

mkdir -p "$DATA_DIR"
chmod 700 "$DATA_DIR"
export HABITFLOW_DB="$DB"
export HABITFLOW_WEB_PORT="$PORT"
export HABITFLOW_AGE_IDENTITY="${HABITFLOW_AGE_IDENTITY:-$HOME/.config/age/habitflow-backup.key}"

# A healthy running instance needs no second launcher (manual or boot-triggered).
if healthy "$API_PORT/health" && healthy "$PORT/"; then
  echo "HabitFlow is already running; leaving the existing instance untouched."
  exit 0
fi

# mkdir is atomic, preventing simultaneous boot/manual starts from racing.
if ! mkdir "$LOCK_DIR" 2>/dev/null; then
  OWNER_PID="$(cat "$LOCK_DIR/pid" 2>/dev/null || true)"
  if [[ "$OWNER_PID" =~ ^[0-9]+$ ]] && kill -0 "$OWNER_PID" 2>/dev/null; then
    echo "HabitFlow launcher is already active (PID $OWNER_PID); skipping duplicate start."
    exit 0
  fi
  echo "Removing stale HabitFlow launcher lock."
  rm -rf "$LOCK_DIR"
  if ! mkdir "$LOCK_DIR" 2>/dev/null; then
    echo "Could not acquire HabitFlow launcher lock; no process was started." >&2
    exit 1
  fi
fi
printf '%s\n' "$$" > "$LOCK_DIR/pid"
LOCK_OWNED=1

cleanup() {
  if [ -n "$SYNC_PID" ]; then
    kill "$SYNC_PID" 2>/dev/null || true
    wait "$SYNC_PID" 2>/dev/null || true
  fi
  if [ -n "$API_PID" ]; then
    kill "$API_PID" 2>/dev/null || true
    wait "$API_PID" 2>/dev/null || true
  fi
  if [ "$LOCK_OWNED" -eq 1 ] && [ "$(cat "$LOCK_DIR/pid" 2>/dev/null || true)" = "$$" ]; then
    rm -rf "$LOCK_DIR"
  fi
}
trap cleanup EXIT
trap 'exit 0' INT TERM

# Reuse a healthy SQLite API if it was started independently; never start a
# second writer or a second backup worker against the same database.
if ! healthy "$API_PORT/health"; then
  python3 scripts/termux-sqlite-server.py &
  API_PID=$!

  sync_worker() {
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
else
  echo "Reusing the existing HabitFlow SQLite API; not starting another database or backup worker."
fi

for _ in 1 2 3 4 5 6 7 8 9 10; do
  if healthy "$API_PORT/health"; then
    break
  fi
  sleep 1
done
if ! healthy "$API_PORT/health"; then
  echo "SQLite service did not start. Check the Python error above." >&2
  exit 1
fi

echo "HabitFlow SQLite database: $DB"
echo "HabitFlow web app: http://127.0.0.1:$PORT"
echo "SQLite API is loopback-only on port $API_PORT."
echo "Keep Termux open while using HabitFlow. Stop with Ctrl+C."
if [ -n "$SYNC_PID" ]; then
  echo "Encrypted GitHub backup sync: startup + every 6 hours."
fi

VITE_HABITFLOW_SQLITE=1 npm run dev -- --host 127.0.0.1 --port "$PORT" --strictPort
