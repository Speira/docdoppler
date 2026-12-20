#!/usr/bin/env bash
# End-to-end test of backup.sh + restore.sh.   Run:  deploy/backup/test.sh
#
# Uses only a temporary directory, a synthetic SQLite database and a throwaway
# key pair generated on the spot. It never touches the real application data.
set -euo pipefail

HERE="$(cd "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
BACKUP_SH="$HERE/backup.sh"
RESTORE_SH="$HERE/restore.sh"

for tool in sqlite3 gpg gpgconf tar gzip sha256sum; do
  command -v "$tool" >/dev/null 2>&1 || { echo "missing tool: $tool" >&2; exit 2; }
done

T="$(mktemp -d "${TMPDIR:-/tmp}/docdoppler-backup-test.XXXXXX")"
cleanup() {
  gpgconf --homedir "$T/keys" --kill all >/dev/null 2>&1 || true
  gpgconf --homedir "$T/otherkeys" --kill all >/dev/null 2>&1 || true
  rm -rf -- "$T"
}
trap cleanup EXIT

pass=0
fail=0
ok() { pass=$((pass + 1)); printf 'ok   - %s\n' "$1"; }
ko() { fail=$((fail + 1)); printf 'FAIL - %s\n' "$1"; [ -z "${2:-}" ] || sed 's/^/       /' "$2"; }
# expect_ok NAME CMD... / expect_fail NAME PATTERN CMD... (pattern must appear in output)
expect_ok() {
  local name="$1"; shift
  if "$@" >"$T/out.log" 2>&1; then ok "$name"; else ko "$name" "$T/out.log"; fi
}
expect_fail() {
  local name="$1" pattern="$2"; shift 2
  if "$@" >"$T/out.log" 2>&1; then
    ko "$name (exited 0, expected failure)" "$T/out.log"
  elif ! grep -q -- "$pattern" "$T/out.log"; then
    ko "$name (failed, but without the expected message '$pattern')" "$T/out.log"
  else
    ok "$name"
  fi
}

# --- fixtures: synthetic data only -------------------------------------------
mkdir -p "$T/app/data" "$T/app/received_sr/1.2.3" "$T/dest" "$T/restore"
mkdir -m 700 "$T/keys" "$T/otherkeys"
DB="$T/app/data/docdoppler.sqlite3"
sqlite3 "$DB" <<'SQL'
CREATE TABLE patients (id INTEGER PRIMARY KEY, first_name TEXT NOT NULL, last_name TEXT NOT NULL, dob TEXT NOT NULL);
CREATE TABLE reports (id INTEGER PRIMARY KEY, patient_id INTEGER NOT NULL REFERENCES patients(id), conclusion TEXT);
WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 500)
INSERT INTO patients (id, first_name, last_name, dob)
SELECT i, 'Prénom' || i, 'SYNTHETIQUE' || i, '1950-01-01' FROM n;
INSERT INTO reports (patient_id, conclusion)
SELECT id, 'Conclusion fictive ≥ ' || id FROM patients WHERE id % 2 = 0;
SQL
printf 'synthetic SR bytes\n' >"$T/app/received_sr/1.2.3/4.5.6.dcm"

gen_key() { # $1 = homedir, $2 = uid
  gpg --homedir "$1" --batch --quiet --pinentry-mode loopback --passphrase '' \
    --quick-generate-key "$2" default default never >/dev/null 2>&1
}
gen_key "$T/keys" "docdoppler backup test (throwaway)"
gpg --homedir "$T/keys" --batch --armor --export >"$T/public.asc"
gpg --homedir "$T/keys" --batch --armor --export-secret-keys >"$T/private.asc"
gen_key "$T/otherkeys" "unrelated key (throwaway)"
gpg --homedir "$T/otherkeys" --batch --armor --export-secret-keys >"$T/other-private.asc"

dump() { sqlite3 -readonly "$1" .dump | sha256sum | cut -d' ' -f1; }
run_backup() { # extra env assignments as arguments
  env -u BACKUP_ENV_FILE -u BACKUP_MOUNT_POINT \
    DOCDOPPLER_DB_PATH="$DB" BACKUP_DEST_DIR="$T/dest" \
    BACKUP_RECIPIENT_FILE="$T/public.asc" BACKUP_RETENTION_COUNT=3 \
    BACKUP_EXTRA_DIRS="$T/app/received_sr" BACKUP_REQUIRE_MOUNT=0 \
    BACKUP_TMPDIR="$T" "$@" "$BACKUP_SH"
}
run_restore() { env RESTORE_PRIVATE_KEY_FILE="$T/private.asc" "$RESTORE_SH" "$@"; }
latest() { find "$T/dest" -name 'docdoppler-backup-*.tar.gz.gpg' | sort | tail -n 1; }

# --- 1. backup then restore, rows must match ---------------------------------
# A writer holds the database open in the middle of a transaction during the
# backup: the snapshot must still be consistent (committed rows only).
want="$(dump "$DB")"
( sqlite3 "$DB" "BEGIN IMMEDIATE; INSERT INTO patients VALUES (9999,'Non','COMMITE','2000-01-01'); SELECT 1 FROM (WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM c WHERE x < 3000000) SELECT max(x) FROM c); ROLLBACK;" >/dev/null 2>&1 & )
expect_ok "backup succeeds (with a concurrent open write transaction)" run_backup
B1="$(latest)"
if [ -n "$B1" ] && [ -s "$B1" ] && [ -s "$B1.sha256" ]; then ok "backup file and checksum written, non-empty"; else ko "backup file and checksum written, non-empty"; fi
if [ -n "$B1" ] && ! grep -a -q -e 'SYNTHETIQUE' -e 'SQLite format 3' "$B1"; then ok "backup file holds no plaintext"; else ko "backup file holds no plaintext"; fi
if [ -z "$(find "$T" -maxdepth 1 -name 'docdoppler-backup.*')" ] && [ -z "$(find "$T/dest" -name '*.partial')" ]; then ok "no plaintext staging or partial file left behind"; else ko "no plaintext staging or partial file left behind"; fi

expect_ok "restore succeeds into an empty directory" run_restore "$B1" "$T/restore"
R="$T/restore/docdoppler.sqlite3"
if [ -f "$R" ] && [ "$(dump "$R")" = "$want" ]; then ok "restored database dump is identical to the source"; else ko "restored database dump is identical to the source"; fi
if [ -f "$R" ] && [ "$(sqlite3 "$R" 'SELECT count(*) FROM patients')" = 500 ] &&
  [ "$(sqlite3 "$R" 'SELECT count(*) FROM reports')" = 250 ] &&
  [ "$(sqlite3 "$R" 'SELECT last_name FROM patients WHERE id = 42')" = "SYNTHETIQUE42" ]; then
  ok "restored rows match (500 patients, 250 reports, sample row)"
else ko "restored rows match (500 patients, 250 reports, sample row)"; fi
if cmp -s "$T/app/received_sr/1.2.3/4.5.6.dcm" "$T/restore/extra/1-received_sr/1.2.3/4.5.6.dcm"; then ok "extra data directory restored byte-identical"; else ko "extra data directory restored byte-identical"; fi
if [ -z "$(find "$T/restore" -name '.restore-staging.*')" ]; then ok "restore staging directory removed"; else ko "restore staging directory removed"; fi

# --- 2. restore refuses to overwrite -----------------------------------------
sqlite3 "$R" "DELETE FROM patients WHERE id = 1"
expect_fail "restore refuses to overwrite an existing database" "refusing to overwrite" run_restore "$B1" "$T/restore"
if [ "$(sqlite3 "$R" 'SELECT count(*) FROM patients')" = 499 ]; then ok "existing database untouched after refusal"; else ko "existing database untouched after refusal"; fi
expect_ok "restore --force overwrites" run_restore --force "$B1" "$T/restore"
if [ "$(sqlite3 "$R" 'SELECT count(*) FROM patients')" = 500 ]; then ok "forced restore put the backup's rows back"; else ko "forced restore put the backup's rows back"; fi
if [ -n "$(find "$T/restore" -maxdepth 1 -name 'docdoppler.sqlite3.replaced-*')" ]; then ok "forced restore kept the previous database aside"; else ko "forced restore kept the previous database aside"; fi

# --- 3. negative cases: backup -----------------------------------------------
before="$(find "$T/dest" -type f | wc -l)"
expect_fail "backup fails when the destination is missing" "destination directory does not exist" run_backup BACKUP_DEST_DIR="$T/not-plugged-in"
if [ ! -e "$T/not-plugged-in" ]; then ok "missing destination was not created"; else ko "missing destination was not created"; fi
expect_fail "backup fails when the destination is not a mount point" "not mounted" run_backup BACKUP_REQUIRE_MOUNT=1
chmod 500 "$T/dest"
if [ "$(id -u)" != 0 ]; then
  expect_fail "backup fails when the destination is read-only" "not writable" run_backup
fi
chmod 700 "$T/dest"
expect_fail "backup fails when the database is missing" "database file not found" run_backup DOCDOPPLER_DB_PATH="$T/app/data/nope.sqlite3"
expect_fail "backup fails when an extra directory is missing" "not a directory" run_backup BACKUP_EXTRA_DIRS="$T/app/nope"
expect_fail "backup fails without a recipient key" "BACKUP_RECIPIENT_FILE is not set" run_backup BACKUP_RECIPIENT_FILE=
expect_fail "backup refuses a private key as recipient" "PRIVATE key" run_backup BACKUP_RECIPIENT_FILE="$T/private.asc"
printf 'not a key\n' >"$T/garbage.asc"
expect_fail "backup fails on an invalid key file" "not a valid OpenPGP public key" run_backup BACKUP_RECIPIENT_FILE="$T/garbage.asc"
printf 'this is not a database, just bytes that are long enough to look like a file\n' >"$T/corrupt.sqlite3"
expect_fail "backup fails on a corrupt database" "ERROR" run_backup DOCDOPPLER_DB_PATH="$T/corrupt.sqlite3"
if [ "$(find "$T/dest" -type f | wc -l)" = "$before" ]; then ok "failed backups left nothing in the destination"; else ko "failed backups left nothing in the destination"; fi

# --- 4. negative cases: restore ----------------------------------------------
expect_fail "restore fails with the wrong private key" "decryption or extraction failed" \
  env RESTORE_PRIVATE_KEY_FILE="$T/other-private.asc" "$RESTORE_SH" "$B1" "$T/restore-wrongkey"
if [ -z "$(find "$T/restore-wrongkey" -type f 2>/dev/null)" ]; then ok "wrong-key restore wrote no data"; else ko "wrong-key restore wrote no data"; fi
mkdir -p "$T/tampered"
cp "$B1" "$B1.sha256" "$T/tampered/"
TB="$T/tampered/$(basename -- "$B1")"
printf 'X' | dd of="$TB" bs=1 seek=$(($(wc -c <"$TB") / 2)) conv=notrunc 2>/dev/null
expect_fail "restore detects a corrupted backup via its checksum" "checksum mismatch" run_restore "$TB" "$T/restore-tampered"
rm -f "$TB.sha256"
expect_fail "restore rejects a corrupted backup even without checksum file" "ERROR" run_restore "$TB" "$T/restore-tampered"
if [ ! -e "$T/restore-tampered/docdoppler.sqlite3" ]; then ok "corrupted backup restored no database"; else ko "corrupted backup restored no database"; fi

# --- 5. retention ------------------------------------------------------------
for stamp in 20200101T000000Z 20200102T000000Z 20200103T000000Z 20200104T000000Z; do
  cp "$B1" "$T/dest/docdoppler-backup-$stamp.tar.gz.gpg"
  : >"$T/dest/docdoppler-backup-$stamp.tar.gz.gpg.sha256"
done
: >"$T/dest/unrelated-file.txt"
sleep 1 # backup names have one-second resolution
expect_ok "backup with retention 3 succeeds" run_backup
B2="$(latest)"
kept="$(find "$T/dest" -name 'docdoppler-backup-*.tar.gz.gpg' | wc -l)"
if [ "$kept" = 3 ] && [ -f "$B1" ] && [ -f "$B2" ] && [ "$B1" != "$B2" ] &&
  [ -f "$T/dest/docdoppler-backup-20200104T000000Z.tar.gz.gpg" ] &&
  [ ! -e "$T/dest/docdoppler-backup-20200103T000000Z.tar.gz.gpg" ] &&
  [ ! -e "$T/dest/docdoppler-backup-20200101T000000Z.tar.gz.gpg.sha256" ] &&
  [ -f "$T/dest/unrelated-file.txt" ]; then
  ok "retention keeps the 3 newest, removes older ones and their checksums, leaves other files"
else ko "retention keeps the 3 newest, removes older ones and their checksums, leaves other files"; fi

# --- 6. env file -------------------------------------------------------------
cat >"$T/backup.env" <<EOF
DOCDOPPLER_DB_PATH=$DB
BACKUP_DEST_DIR=$T/dest
BACKUP_RECIPIENT_FILE=$T/public.asc
BACKUP_RETENTION_COUNT=5
BACKUP_REQUIRE_MOUNT=0
BACKUP_TMPDIR=$T
EOF
sleep 1
expect_ok "backup configured through --env-file succeeds" \
  env -u DOCDOPPLER_DB_PATH -u BACKUP_DEST_DIR -u BACKUP_RECIPIENT_FILE -u BACKUP_EXTRA_DIRS \
  -u BACKUP_RETENTION_COUNT -u BACKUP_REQUIRE_MOUNT -u BACKUP_MOUNT_POINT -u BACKUP_ENV_FILE \
  "$BACKUP_SH" --env-file "$T/backup.env"
expect_ok "restore of a backup without extra directories" run_restore "$(latest)" "$T/restore-noextra"
if [ "$(dump "$T/restore-noextra/docdoppler.sqlite3" 2>/dev/null)" = "$want" ] && [ ! -e "$T/restore-noextra/extra" ]; then
  ok "env-file backup restores identical rows"
else ko "env-file backup restores identical rows"; fi

# --- 7. mount check, positive ------------------------------------------------
# Positive mount check, against whatever real mount point holds the temp dir.
real_mount="$(df --output=target "$T" | tail -n 1)"
sleep 1 # backup names have one-second resolution
expect_ok "backup succeeds with the mount check on (mount point: $real_mount)" run_backup BACKUP_REQUIRE_MOUNT=1 BACKUP_MOUNT_POINT="$real_mount"
expect_fail "backup fails when the destination is outside the mount point" "is not inside" run_backup BACKUP_REQUIRE_MOUNT=1 BACKUP_MOUNT_POINT=/proc

echo
echo "passed: $pass   failed: $fail"
[ "$fail" -eq 0 ]
