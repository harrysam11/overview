#!/data/data/com.termux/files/usr/bin/bash
# Encrypt a consistent SQLite snapshot before it enters Git or shared storage.
set -Eeuo pipefail
umask 077

DB="${HABITFLOW_DB:-$HOME/.local/share/habitflow/habitflow.sqlite3}"
REMOTE="${HABITFLOW_BACKUP_REPO:-}"
RECIPIENT="${AGE_RECIPIENT:-}"
KEEP="${HABITFLOW_BACKUP_KEEP:-30}"
EXPORT_DIR="${HABITFLOW_EXPORT_DIR:-}"

for bin in sqlite3 age git find sort head grep; do
  command -v "$bin" >/dev/null 2>&1 || { echo "Missing dependency: $bin (pkg install $bin)" >&2; exit 1; }
done
[ -n "$REMOTE" ] || { echo "Set HABITFLOW_BACKUP_REPO to a PRIVATE GitHub repository URL." >&2; exit 1; }
[ -n "$RECIPIENT" ] || { echo "Set AGE_RECIPIENT to your age PUBLIC recipient (never the private key)." >&2; exit 1; }
[ -f "$DB" ] || { echo "SQLite database not found: $DB. Start HabitFlow and unlock your vault once before backing it up." >&2; exit 2; }
[[ "$KEEP" =~ ^[1-9][0-9]{0,3}$ ]] || { echo "HABITFLOW_BACKUP_KEEP must be 1-9999." >&2; exit 1; }
if ! sqlite3 "$DB" "SELECT COUNT(*) FROM encrypted_vault WHERE id='primary';" 2>/dev/null | grep -qx '1'; then
  echo "No initialized HabitFlow vault found in SQLite; refusing to back up an empty database." >&2
  exit 2
fi

TMPBASE="${TMPDIR:-${PREFIX:-$HOME}/tmp}"
mkdir -p "$TMPBASE"
TMP="$(mktemp -d "$TMPBASE/habitflow-backup.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT
SNAP="$TMP/habitflow.sqlite3"
ENC="$TMP/habitflow.sqlite3.age"

sqlite3 "$DB" ".timeout 10000" ".backup '$SNAP'"
sqlite3 "$SNAP" "PRAGMA integrity_check;" | grep -qx 'ok' || { echo "SQLite integrity check failed; refusing backup." >&2; exit 1; }
age -r "$RECIPIENT" -o "$ENC" "$SNAP"
unset RECIPIENT
[ -s "$ENC" ] || { echo "Encrypted snapshot is empty." >&2; exit 1; }

if [ -n "$EXPORT_DIR" ]; then
  mkdir -p "$EXPORT_DIR"
  chmod 700 "$EXPORT_DIR" 2>/dev/null || true
  STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
  install -m 600 "$ENC" "$EXPORT_DIR/habitflow-$STAMP.sqlite3.age"
  echo "Encrypted copy saved to: $EXPORT_DIR"
fi

git clone --quiet "$REMOTE" "$TMP/repo"
cd "$TMP/repo"
mkdir -p snapshots
STAMP="${STAMP:-$(date -u +%Y%m%dT%H%M%SZ)}"
install -m 600 "$ENC" "snapshots/habitflow-$STAMP.sqlite3.age"
git add "snapshots/habitflow-$STAMP.sqlite3.age"
git -c user.name="HabitFlow Backup" -c user.email="backup@localhost" commit -m "Encrypted HabitFlow SQLite backup $STAMP" >/dev/null
git push origin HEAD
# Prune old encrypted snapshots only; never touch the live database.
find snapshots -maxdepth 1 -type f -name 'habitflow-*.sqlite3.age' -print | sort | head -n "-$KEEP" | while IFS= read -r oldpath; do
  old="${oldpath##*/}"
  [ -n "$old" ] && git rm -q -- "snapshots/$old"
done
if ! git diff --cached --quiet; then
  git -c user.name="HabitFlow Backup" -c user.email="backup@localhost" commit -m "Prune old encrypted HabitFlow snapshots" >/dev/null
  git push origin HEAD
fi
echo "Encrypted SQLite backup pushed successfully. No plaintext database was added to Git."
