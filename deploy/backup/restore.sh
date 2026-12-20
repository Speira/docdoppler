#!/usr/bin/env bash
# DocDoppler — restore an encrypted backup made by backup.sh.
#
# Decrypts a chosen backup into a target directory, checks the database with
# PRAGMA integrity_check, and refuses to overwrite an existing database unless
# --force is given. See README.md in this directory for the full procedure.
#
# Usage:  restore.sh [--force] BACKUP_FILE TARGET_DIR
#
# Private key, one of:
#   - RESTORE_PRIVATE_KEY_FILE=/path/to/private-key.asc  (e.g. on the owner's
#     USB key; imported into a temporary keyring that is deleted afterwards), or
#   - unset: the current user's own GnuPG keyring is used.
#
# Result in TARGET_DIR:
#   <database file name>     the restored database (same name as the original)
#   extra/<n>-<dirname>/     any extra data directories in the backup
#   MANIFEST.txt             what the backup contained
# With --force an existing database is moved aside (*.replaced-<timestamp>),
# never deleted.
set -euo pipefail

log() { printf '[restore] %s\n' "$*"; }
die() {
  printf '[restore] ERREUR / ERROR: %s\n' "$*" >&2
  printf '[restore] RIEN N'\''A ETE RESTAURE / NOTHING WAS RESTORED.\n' >&2
  exit 1
}

force=0
if [ "${1:-}" = "--force" ]; then
  force=1
  shift
fi
[ $# -eq 2 ] || die "usage: restore.sh [--force] BACKUP_FILE TARGET_DIR"
BACKUP="$1"
TARGET="$2"

for tool in sqlite3 gpg tar gzip sha256sum; do
  command -v "$tool" >/dev/null 2>&1 || die "required tool not installed: $tool"
done

[ -f "$BACKUP" ] || die "backup file not found: $BACKUP"
[ -s "$BACKUP" ] || die "backup file is empty: $BACKUP"

# Detect silent corruption of the backup medium before anything else.
if [ -f "$BACKUP.sha256" ]; then
  (cd "$(dirname -- "$BACKUP")" && sha256sum --status -c "$(basename -- "$BACKUP").sha256") ||
    die "checksum mismatch: $BACKUP is corrupted (does not match its .sha256). Try an older backup."
  log "checksum OK"
else
  log "warning: no .sha256 file next to the backup, checksum not verified"
fi

mkdir -p -- "$TARGET" || die "cannot create target directory: $TARGET"
[ -w "$TARGET" ] || die "target directory is not writable: $TARGET"

umask 077
# Staging inside the target: same filesystem, so the final move is atomic.
STAGE="$(mktemp -d "$TARGET/.restore-staging.XXXXXX")"
GNUPG_TMP=""
cleanup() {
  if [ -n "$GNUPG_TMP" ]; then
    gpgconf --homedir "$GNUPG_TMP" --kill all >/dev/null 2>&1 || true
    rm -rf -- "$GNUPG_TMP"
  fi
  rm -rf -- "$STAGE"
}
trap cleanup EXIT

gpg_args=(--no-tty --quiet)
if [ -n "${RESTORE_PRIVATE_KEY_FILE:-}" ]; then
  [ -r "$RESTORE_PRIVATE_KEY_FILE" ] || die "private key file not readable: $RESTORE_PRIVATE_KEY_FILE"
  GNUPG_TMP="$(mktemp -d "${TMPDIR:-/tmp}/docdoppler-restore-gnupg.XXXXXX")"
  gpg_args+=(--homedir "$GNUPG_TMP")
  gpg "${gpg_args[@]}" --batch --import "$RESTORE_PRIVATE_KEY_FILE" 2>/dev/null ||
    die "could not import private key from $RESTORE_PRIVATE_KEY_FILE"
fi

log "decrypting $BACKUP"
# No --batch here: a passphrase-protected key must be able to prompt.
gpg "${gpg_args[@]}" --decrypt "$BACKUP" | tar -xzf - -C "$STAGE" --no-same-owner ||
  die "decryption or extraction failed (wrong private key, wrong passphrase, or damaged backup)"

[ -f "$STAGE/MANIFEST.txt" ] || die "not a DocDoppler backup: MANIFEST.txt missing"
db_count="$(find "$STAGE/db" -maxdepth 1 -type f 2>/dev/null | wc -l)"
[ "$db_count" -eq 1 ] || die "expected exactly one database file in the backup, found $db_count"
db_file="$(find "$STAGE/db" -maxdepth 1 -type f)"
db_name="$(basename -- "$db_file")"

# --- verify the database before it goes anywhere -----------------------------
want="$(sed -n 's/^database_sha256: //p' "$STAGE/MANIFEST.txt")"
have="$(sha256sum "$db_file" | cut -d' ' -f1)"
[ -n "$want" ] && [ "$want" = "$have" ] || die "database does not match the checksum in its manifest"
check="$(sqlite3 -readonly "$db_file" "PRAGMA integrity_check;" 2>&1)" || die "integrity_check could not run: $check"
[ "$check" = "ok" ] || die "restored database failed PRAGMA integrity_check: $check"
fk="$(sqlite3 -readonly "$db_file" "PRAGMA foreign_key_check;" 2>&1)" || die "foreign_key_check could not run: $fk"
[ -z "$fk" ] || die "restored database failed PRAGMA foreign_key_check: $fk"
log "PRAGMA integrity_check: ok"

# --- refuse to overwrite unless forced (checked for everything, then acted) --
dest_db="$TARGET/$db_name"
conflicts=""
[ -e "$dest_db" ] && conflicts="$conflicts $dest_db"
if [ -d "$STAGE/extra" ]; then
  for d in "$STAGE"/extra/*/; do
    [ -d "$d" ] || continue
    [ -e "$TARGET/extra/$(basename -- "$d")" ] && conflicts="$conflicts $TARGET/extra/$(basename -- "$d")"
  done
fi
if [ -n "$conflicts" ] && [ "$force" != 1 ]; then
  die "refusing to overwrite existing data:$conflicts — restore into an empty directory, or pass --force (the existing data is then moved aside, not deleted)"
fi

aside="replaced-$(date -u +%Y%m%dT%H%M%SZ)-$$"
set_aside() { # move an existing path out of the way, keeping it
  if [ -e "$1" ]; then
    mv -- "$1" "$1.$aside"
    log "existing $(basename -- "$1") kept as $1.$aside"
  fi
}

set_aside "$dest_db"
# A stale journal/WAL left next to a replaced database would be replayed into
# the restored file by SQLite and corrupt it — move those aside too.
for suffix in -journal -wal -shm; do set_aside "$dest_db$suffix"; done
mv -- "$db_file" "$dest_db"

if [ -d "$STAGE/extra" ]; then
  mkdir -p -- "$TARGET/extra"
  for d in "$STAGE"/extra/*/; do
    [ -d "$d" ] || continue
    name="$(basename -- "$d")"
    set_aside "$TARGET/extra/$name"
    mv -- "${d%/}" "$TARGET/extra/$name"
    log "restored extra/$name"
  done
fi
mv -f -- "$STAGE/MANIFEST.txt" "$TARGET/MANIFEST.txt"

patients="$(sqlite3 -readonly "$dest_db" "SELECT count(*) FROM patients;" 2>/dev/null || echo "n/a")"
reports="$(sqlite3 -readonly "$dest_db" "SELECT count(*) FROM reports;" 2>/dev/null || echo "n/a")"
log "OK: database restored to $dest_db"
log "    backup created (UTC): $(sed -n 's/^created_utc: //p' "$TARGET/MANIFEST.txt")"
log "    patients: $patients   reports: $reports"
