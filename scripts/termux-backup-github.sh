#!/data/data/com.termux/files/usr/bin/bash
set -Eeuo pipefail

ROOT="${HABITFLOW_DIR:-$HOME/overview}"
BACKUP_DIR="${HABITFLOW_BACKUP_DIR:-$HOME/.local/share/habitflow/backups}"
REPO="${HABITFLOW_BACKUP_REPO:-harrysam11/habitflow-db-backups}"
IDENTITY="${HABITFLOW_AGE_IDENTITY:-$HOME/.config/age/keys.txt}"
BRANCH="${HABITFLOW_BACKUP_BRANCH:-encrypted-backups}"
KEEP_SNAPSHOTS="${HABITFLOW_REMOTE_SNAPSHOTS:-30}"
MAX_BLOB_BYTES=$((90 * 1024 * 1024))

log() { printf '[HabitFlow backup] %s\n' "$*"; }
die() { log "ERROR: $*"; exit 1; }

command -v age >/dev/null 2>&1 || die "age is missing. Install with: pkg install age"
command -v age-keygen >/dev/null 2>&1 || die "age-keygen is missing. Install with: pkg install age"
command -v git >/dev/null 2>&1 || die "git is missing. Install with: pkg install git"
command -v gh >/dev/null 2>&1 || die "GitHub CLI is missing. Install with: pkg install gh"
command -v sha256sum >/dev/null 2>&1 || die "sha256sum is missing. Install with: pkg install coreutils"
[ -f "$IDENTITY" ] || die "age identity not found at $IDENTITY. Set HABITFLOW_AGE_IDENTITY to your existing private-key file."
[ -s "$BACKUP_DIR/latest.sqlite3" ] || die "No verified local latest.sqlite3 backup found at $BACKUP_DIR. Start HabitFlow once and retry."

RECIPIENT="$(age-keygen -y "$IDENTITY" 2>/dev/null | tail -n 1)"
[[ "$RECIPIENT" == age1* ]] || die "Could not derive an age recipient from the identity file."
gh auth status --hostname github.com >/dev/null 2>&1 || die "GitHub CLI is not authenticated. Run: gh auth login -h github.com -p https -w"
gh auth setup-git >/dev/null 2>&1 || die "Could not configure Git to use your GitHub CLI login."

TMP_ROOT="$(mktemp -d "${TMPDIR:-$HOME}/habitflow-github-backup.XXXXXX")"
WORK="$TMP_ROOT/repo"
STAGE="$TMP_ROOT/stage"
cleanup() { rm -rf "$TMP_ROOT"; }
trap cleanup EXIT INT TERM
mkdir -p "$STAGE/backups/latest" "$STAGE/backups/snapshots"

encrypt_one() {
  local source="$1" destination="$2"
  [ -s "$source" ] || return 0
  age -r "$RECIPIENT" -o "$destination.tmp" "$source"
  mv "$destination.tmp" "$destination"
  (cd "$(dirname "$destination")" && sha256sum "$(basename "$destination")" > "$(basename "$destination").sha256")
  local bytes
  bytes="$(wc -c < "$destination")"
  [ "$bytes" -le "$MAX_BLOB_BYTES" ] || die "Encrypted backup exceeds GitHub's safe 90 MiB per-file limit: $(basename "$destination")"
}

encrypt_one "$BACKUP_DIR/latest.sqlite3" "$STAGE/backups/latest/habitflow.sqlite3.age"

mapfile -t SNAPSHOTS < <(find "$BACKUP_DIR" -maxdepth 1 -type f -name 'habitflow-*.sqlite3' -printf '%T@ %p\n' | sort -nr | head -n "$KEEP_SNAPSHOTS" | cut -d' ' -f2-)
for source in "${SNAPSHOTS[@]}"; do
  name="$(basename "$source" .sqlite3)"
  encrypt_one "$source" "$STAGE/backups/snapshots/$name.sqlite3.age"
done

{
  printf 'Repository: %s\n' "$REPO"
  printf 'Created (UTC): %s\n' "$(date -u +'%Y-%m-%dT%H:%M:%SZ')"
  printf 'Encryption: age (recipient derived from local identity)\n'
  printf 'Checksum: SHA-256 sidecar for every encrypted database\n'
  printf 'Snapshots retained in this upload: %s\n' "${#SNAPSHOTS[@]}"
  printf 'Live database is not uploaded. Only verified local SQLite backups are included.\n'
} > "$STAGE/BACKUP-MANIFEST.txt"

log "Preparing encrypted backup for private repository $REPO"
git clone --quiet "https://github.com/$REPO.git" "$WORK"
git -C "$WORK" config user.name "HabitFlow Backup"
git -C "$WORK" config user.email "habitflow-backup@users.noreply.github.com"
git -C "$WORK" checkout --orphan "$BRANCH" >/dev/null 2>&1
git -C "$WORK" rm -rf . >/dev/null 2>&1 || true
cp -R "$STAGE/." "$WORK/"
git -C "$WORK" add -A
git -C "$WORK" commit -m "backup: encrypted HabitFlow SQLite snapshot $(date -u +'%Y-%m-%dT%H:%M:%SZ')" >/dev/null
git -C "$WORK" push --quiet --force origin "HEAD:refs/heads/$BRANCH"
log "SUCCESS: encrypted backups and SHA-256 checksums uploaded to $REPO ($BRANCH)."
