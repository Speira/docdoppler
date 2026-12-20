#!/usr/bin/env bash
# DocDoppler — encrypted backup of the SQLite database (+ optional data dirs).
#
# Takes a consistent snapshot with SQLite's online backup API (never a plain
# cp of a live database), bundles it, encrypts the bundle to a PUBLIC key and
# writes it to a separate physical device. See README.md in this directory.
#
# Usage:  backup.sh [--env-file /path/to/backup.env]
# Config: environment variables, see backup.env.example.
# Exit:   0 only if an encrypted, verified backup file was written.
set -euo pipefail

log() { printf '[backup] %s\n' "$*"; }
die() {
  printf '[backup] ERREUR / ERROR: %s\n' "$*" >&2
  printf '[backup] AUCUNE SAUVEGARDE N'\''A ETE ECRITE / NO BACKUP WAS WRITTEN.\n' >&2
  exit 1
}

# --- configuration -----------------------------------------------------------
env_file="${BACKUP_ENV_FILE:-}"
if [ "${1:-}" = "--env-file" ]; then
  [ $# -ge 2 ] || die "--env-file needs a path"
  env_file="$2"
  shift 2
fi
[ $# -eq 0 ] || die "unexpected argument: $1 (usage: backup.sh [--env-file FILE])"
if [ -n "$env_file" ]; then
  [ -r "$env_file" ] || die "env file not readable: $env_file"
  set -a
  # shellcheck disable=SC1090
  . "$env_file"
  set +a
fi

DB="${DOCDOPPLER_DB_PATH:-}"
DEST="${BACKUP_DEST_DIR:-}"
RECIPIENT="${BACKUP_RECIPIENT_FILE:-}"
RETENTION="${BACKUP_RETENTION_COUNT:-30}"
EXTRA_DIRS="${BACKUP_EXTRA_DIRS:-}"
REQUIRE_MOUNT="${BACKUP_REQUIRE_MOUNT:-1}"
MOUNT_POINT="${BACKUP_MOUNT_POINT:-$DEST}"

[ -n "$DB" ] || die "DOCDOPPLER_DB_PATH is not set"
[ -n "$DEST" ] || die "BACKUP_DEST_DIR is not set"
[ -n "$RECIPIENT" ] || die "BACKUP_RECIPIENT_FILE is not set"
case "$RETENTION" in
  '' | *[!0-9]*) die "BACKUP_RETENTION_COUNT must be a positive integer, got '$RETENTION'" ;;
esac
[ "$RETENTION" -ge 1 ] || die "BACKUP_RETENTION_COUNT must be >= 1"

for tool in sqlite3 gpg tar gzip sha256sum mountpoint; do
  command -v "$tool" >/dev/null 2>&1 || die "required tool not installed: $tool"
done

# --- source checks -----------------------------------------------------------
[ -f "$DB" ] || die "database file not found: $DB"
[ -r "$DB" ] || die "database file not readable: $DB"
case "$DB" in *"'"*) die "database path must not contain a single quote: $DB" ;; esac
[ -r "$RECIPIENT" ] || die "public key file not readable: $RECIPIENT"

extra_list=()
if [ -n "$EXTRA_DIRS" ]; then
  IFS=':' read -r -a extra_list <<<"$EXTRA_DIRS"
fi
for d in "${extra_list[@]}"; do
  # A listed directory that is missing is a configuration error, not something
  # to skip quietly: it would mean data silently left out of every backup.
  [ -d "$d" ] || die "BACKUP_EXTRA_DIRS entry is not a directory: $d"
  [ -r "$d" ] || die "BACKUP_EXTRA_DIRS entry is not readable: $d"
done

# --- destination checks (a missing USB disk must never be a silent no-op) ----
# The destination is never created by this script: creating it would write the
# backup onto the laptop's own disk when the external device is not plugged in.
if [ "$REQUIRE_MOUNT" != "0" ]; then
  mountpoint -q "$MOUNT_POINT" ||
    die "backup device is not mounted: '$MOUNT_POINT' is not a mount point. Plug in / mount the backup disk and run again."
  mount_real="$(realpath -- "$MOUNT_POINT")"
  case "$(realpath -- "$DEST")/" in
    "${mount_real%/}"/*) ;;
    *) die "BACKUP_DEST_DIR ($DEST) is not inside BACKUP_MOUNT_POINT ($MOUNT_POINT)" ;;
  esac
fi
[ -d "$DEST" ] || die "destination directory does not exist: $DEST (is the backup disk mounted?)"
probe="$DEST/.docdoppler-write-test.$$"
if ! (: >"$probe") 2>/dev/null; then
  die "destination directory is not writable: $DEST"
fi
rm -f -- "$probe"

# --- staging area (plaintext, local, private, always removed) ----------------
umask 077
STAGE="$(mktemp -d "${BACKUP_TMPDIR:-${TMPDIR:-/tmp}}/docdoppler-backup.XXXXXX")"
partial=""
cleanup() {
  [ -n "$partial" ] && rm -f -- "$partial"
  rm -rf -- "$STAGE"
}
trap cleanup EXIT
mkdir -p "$STAGE/bundle/db" "$STAGE/bundle/extra" "$STAGE/gnupg"

# --- recipient key -----------------------------------------------------------
# A throwaway GNUPGHOME: nothing depends on (or touches) anybody's keyring, and
# the key is used straight from the file — encryption needs the PUBLIC key only.
gpg_tmp() { gpg --homedir "$STAGE/gnupg" --batch --no-tty --quiet "$@"; }
key_info="$(gpg_tmp --with-colons --show-keys "$RECIPIENT" 2>/dev/null)" ||
  die "not a valid OpenPGP public key file: $RECIPIENT"
if printf '%s\n' "$key_info" | grep -q '^sec:'; then
  die "BACKUP_RECIPIENT_FILE contains a PRIVATE key. Only the public key may be on this machine: $RECIPIENT"
fi
# Key ids of every (sub)key able to encrypt (capability field contains 'e').
enc_keyids="$(printf '%s\n' "$key_info" | awk -F: '($1=="pub"||$1=="sub") && $12 ~ /e/ {print $5}')"
[ -n "$enc_keyids" ] || die "no encryption-capable key in $RECIPIENT"

# --- consistent database snapshot -------------------------------------------
db_name="$(basename -- "$DB")"
snap="$STAGE/bundle/db/$db_name"
log "snapshot of $DB (SQLite online backup)"
sqlite3 -readonly "$DB" ".timeout 15000" ".backup '$snap'" ||
  die "sqlite3 .backup failed for $DB"
[ -s "$snap" ] || die "snapshot is empty"
check="$(sqlite3 -readonly "$snap" "PRAGMA integrity_check;" 2>&1)" || die "integrity_check could not run: $check"
[ "$check" = "ok" ] || die "snapshot failed PRAGMA integrity_check: $check"
tables="$(sqlite3 -readonly "$snap" "SELECT count(*) FROM sqlite_master WHERE type='table';")"
[ "$tables" -ge 1 ] || die "snapshot contains no table — wrong DOCDOPPLER_DB_PATH? ($DB)"

# --- extra directories -------------------------------------------------------
tar_args=(-C "$STAGE/bundle" MANIFEST.txt db)
manifest_extra=""
i=0
for d in "${extra_list[@]}"; do
  i=$((i + 1))
  name="$i-$(basename -- "$(realpath -- "$d")")"
  ln -s "$(realpath -- "$d")" "$STAGE/bundle/extra/$name"
  # Trailing "/." makes tar follow this one staging symlink only; symlinks
  # found inside the data directory are stored as symlinks, not followed.
  tar_args+=("extra/$name/.")
  manifest_extra="${manifest_extra}extra/$name <- $d"$'\n'
done

stamp="$(date -u +%Y%m%dT%H%M%SZ)"
{
  echo "docdoppler-backup format 1"
  echo "created_utc: $stamp"
  echo "database: db/$db_name <- $DB"
  echo "database_sha256: $(sha256sum "$snap" | cut -d' ' -f1)"
  echo "database_tables: $tables"
  printf '%s' "$manifest_extra"
} >"$STAGE/bundle/MANIFEST.txt"

# --- bundle + encrypt, straight onto the backup device -----------------------
final="$DEST/docdoppler-backup-$stamp.tar.gz.gpg"
partial="$final.partial"
[ ! -e "$final" ] || die "backup file already exists: $final"
log "encrypting to $final"
tar -czf - "${tar_args[@]}" |
  gpg_tmp --trust-model always --compress-algo none \
    --recipient-file "$RECIPIENT" --encrypt --output "$partial" ||
  die "bundling/encryption failed"

# --- verify what was written -------------------------------------------------
[ -s "$partial" ] || die "encrypted file is empty"
# Decryptable in principle: the file must parse as OpenPGP and be addressed to
# our recipient key. (A real decryption is impossible here by design — the
# private key is not on this machine. Only a restore rehearsal proves it.)
packets="$(gpg_tmp --list-only --list-packets "$partial" 2>/dev/null)" ||
  die "written file is not a readable OpenPGP message"
printf '%s\n' "$packets" | grep -q '^:encrypted data packet:' ||
  die "written file has no encrypted data packet"
matched=0
for k in $enc_keyids; do
  if printf '%s\n' "$packets" | grep -q "^:pubkey enc packet:.*keyid $k"; then matched=1; fi
done
[ "$matched" = 1 ] || die "written file is not encrypted to the key in $RECIPIENT"

sync -- "$partial" 2>/dev/null || sync
mv -- "$partial" "$final"
partial=""
(cd "$DEST" && sha256sum -- "$(basename -- "$final")" >"$(basename -- "$final").sha256")
sync -- "$final.sha256" "$DEST" 2>/dev/null || sync
size="$(wc -c <"$final" | tr -d ' ')"
log "OK: $final ($size bytes)"

# --- retention: keep the N newest (names sort chronologically) ---------------
count=0
while IFS= read -r f; do
  count=$((count + 1))
  if [ "$count" -gt "$RETENTION" ]; then
    log "pruning old backup $f"
    rm -f -- "$DEST/$f" "$DEST/$f.sha256"
  fi
done < <(cd "$DEST" && find . -maxdepth 1 -type f -name 'docdoppler-backup-*.tar.gz.gpg' -printf '%f\n' | sort -r)
log "done (retention: $RETENTION)"
