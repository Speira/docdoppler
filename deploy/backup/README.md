# deploy/backup — encrypted backup and restore (roadmap B6)

Daily encrypted backup of the clinic's patient data to a separate physical
device (USB disk), and a tested way to get it back.

| File | Role |
|---|---|
| `backup.sh` | Consistent SQLite snapshot → bundle → encrypt to a public key → write to the backup disk → verify → prune old backups |
| `restore.sh` | Decrypt a chosen backup into a directory, `PRAGMA integrity_check`, never overwrites without `--force` |
| `backup.env.example` | Every setting, commented. Copy to `/etc/docdoppler/backup.env` |
| `docdoppler-backup.service` / `.timer` | Example systemd units (daily, `Persistent=true`). **Not installed by anything** |
| `test.sh` | Automated end-to-end test, synthetic data only: `deploy/backup/test.sh` |

Nothing here is wired into the app, and nothing here uses the network.

## What is backed up — and what is not

Covered:

- **The SQLite database** (`DOCDOPPLER_DB_PATH`) — all patients, risk factors,
  reports, per-artery measurements and clinic settings. It is the file
  `api-gateway` opens: `DB_PATH`, else `DATA_DIR/docdoppler.sqlite3`, else
  `packages/api-gateway/data/docdoppler.sqlite3`. On an install following
  `deploy/systemd/README.md` it is `/var/lib/docdoppler/db/docdoppler.sqlite3`.
- **Optionally, extra data directories** (`BACKUP_EXTRA_DIRS`). Today the only
  candidate is the DICOM Storage SCP's received SR files (`BRIDGE_STORE_DIR`,
  default `packages/dicom-bridge/data/received_sr/`), which contain patient
  identities; `/var/lib/docdoppler/received_sr` on a systemd install. If you
  include it, note that an SR removed by the purge (`BRIDGE_SR_RETENTION_DAYS`)
  stays in every backup taken before it was purged: the effective retention is
  the purge period plus the backup history (`BACKUP_RETENTION_COUNT`).

Not covered, on purpose:

- **Report PDFs** — they are not stored anywhere. The API builds each PDF on
  demand from the database (`GET /reports/:id/pdf`), so restoring the database
  restores every report. Caveat: a regenerated PDF uses the *current* clinic
  settings (letterhead) and the *current* PDF layout code, not those of the day
  it was first printed.
- **The application itself** (code, `node_modules`, the font) — reinstall from
  the git repository.
- **Configuration** (`/etc/docdoppler/*.env`, systemd units, firewall rules for
  ports 11112/11113) — no patient data; keep a copy with the install notes.
- **The private key.** If it is lost, every backup is unreadable. See below.
- **Anything on the Mindray machine.**

Known limits:

- Backups are encrypted but **not signed**: the `.sha256` file next to each
  backup detects a damaged disk, not deliberate tampering by someone who has
  both the disk and the public key.
- A disk that stays plugged into the laptop shares its fate (theft, fire,
  ransomware, power surge). Use **two disks in rotation**, one kept away from
  the clinic, and swap them weekly.
- During a run, a plaintext snapshot exists briefly in `BACKUP_TMPDIR`
  (default `/tmp`, private to the service user, deleted at the end even on
  failure). The laptop's own disk should be encrypted regardless.

## Tools: why GnuPG and not age

`age` was the preferred tool but could not be installed or tested when this was
written, and an untested backup script is worse than none; GnuPG was available
and the whole flow is tested with it. All encryption lives in one `gpg` call in
`backup.sh` and one in `restore.sh` if this is revisited.

GnuPG is used without any keyring on the clinic machine: `backup.sh` reads the
public key straight from a file (`--recipient-file`) inside a throwaway
`GNUPGHOME`.

The clinic machine needs (all standard packages): `bash`, `sqlite3` (the
command-line tool — the app itself embeds its own SQLite and does not provide
it), `gnupg` ≥ 2.1.14, `tar`, `gzip`, `coreutils`, `util-linux`.
Debian/Ubuntu: `sudo apt install sqlite3 gnupg`.

## Setup

### 1. Create the key pair — on the backup owner's own device, NOT the clinic laptop

```sh
gpg --quick-generate-key "DocDoppler backup <year>" default default never
#   choose a strong passphrase when asked
gpg --armor --export "DocDoppler backup" > backup-public-key.asc
gpg --armor --export-secret-keys "DocDoppler backup" > backup-PRIVATE-key.asc
```

- `backup-public-key.asc` goes to the clinic laptop. It can only *create*
  backups; it is not a secret.
- `backup-PRIVATE-key.asc` + its passphrase are the only way to *read* a
  backup. **The private key never lives on the clinic machine and is never
  committed to the repository.** Keep it on the owner's device and keep a second
  copy offline (e.g. a USB key in a safe, away from the backup disks), with the
  passphrase stored separately. `backup.sh` refuses to run if it is handed a
  private key by mistake.

### 2. Prepare the backup disk

Format it (ext4 recommended), give it a label, and mount it at a fixed place,
e.g. in `/etc/fstab`:

```
LABEL=DOCDOPPLER-BKP  /mnt/docdoppler-backup  ext4  nofail,noatime  0  2
```

`nofail` lets the laptop boot without the disk. Then, once:

```sh
sudo mkdir -p /mnt/docdoppler-backup/docdoppler
sudo chown docdoppler: /mnt/docdoppler-backup/docdoppler
```

`backup.sh` never creates the destination directory itself: if it did, an
unplugged disk would turn into "backups" written on the laptop's own disk.

### 3. Configure

```sh
sudo mkdir -p /etc/docdoppler
sudo cp backup-public-key.asc /etc/docdoppler/
sudo cp deploy/backup/backup.env.example /etc/docdoppler/backup.env
sudoedit /etc/docdoppler/backup.env        # adapt the paths
```

### 4. First run by hand, then schedule

```sh
sudo -u docdoppler deploy/backup/backup.sh --env-file /etc/docdoppler/backup.env
```

It must end with `[backup] OK: …`. Then install the two unit files (adapt
`User=` and the paths in the `.service`) and enable the timer — the commands are
in the comment at the top of `docdoppler-backup.service`.

### 5. Do a restore rehearsal now (see below). The setup is not finished until one has succeeded.

## Checking that backups are happening

```sh
systemctl list-timers docdoppler-backup.timer    # last run / next run
systemctl status docdoppler-backup.service       # result of the last run
ls -lh /mnt/docdoppler-backup/docdoppler | tail  # today's file should be there
```

A run that could not write a backup **fails**: non-zero exit, the unit shows as
`failed` (`systemctl --failed`), and the log says
`ERREUR / ERROR: … AUCUNE SAUVEGARDE N'A ETE ECRITE`. The most common cause is
the disk not being plugged in. Nobody is notified automatically — look at the
folder once a week when swapping disks.

Each run writes `docdoppler-backup-<UTC date>T<UTC time>Z.tar.gz.gpg` plus a
`.sha256` file, then deletes all but the newest `BACKUP_RETENTION_COUNT`.

## Restore procedure — step by step

For the person at the clinic. You need: the backup disk, and the backup owner
with the **private key** (on their USB key) and its passphrase.

1. **Stop using DocDoppler** and stop the application
   (`sudo systemctl stop docdoppler-api docdoppler-worklist docdoppler-store`,
   see `deploy/systemd/README.md`). Nobody enters data during
   a restore.
2. **Plug in the backup disk** and check that the backups are visible:

   ```sh
   ls -lh /mnt/docdoppler-backup/docdoppler
   ```

3. **Choose the backup.** Normally the last line (the most recent). The name
   holds the date and time (UTC): `docdoppler-backup-20261207T113000Z…` is
   7 December 2026, 11:30 UTC. If the newest one is refused in step 5, take the
   one before.
4. **Plug in the owner's USB key** holding the private key and note its path,
   e.g. `/media/owner/KEY/backup-PRIVATE-key.asc`. Do not copy it to the laptop.
5. **Restore into the application's data directory** (the directory of
   `DOCDOPPLER_DB_PATH` in `/etc/docdoppler/backup.env`):

   ```sh
   RESTORE_PRIVATE_KEY_FILE=/media/owner/KEY/backup-PRIVATE-key.asc \
     /opt/docdoppler/deploy/backup/restore.sh --force \
     /mnt/docdoppler-backup/docdoppler/docdoppler-backup-20261207T113000Z.tar.gz.gpg \
     /var/lib/docdoppler/db
   ```

   Type the passphrase when asked. Run it as the account that runs the app
   (e.g. prefix with `sudo -u docdoppler env`), so the restored file belongs to
   it.

   - Without `--force` the script refuses if a database is already there. On a
     brand-new laptop (empty directory) leave `--force` out.
   - With `--force` the current database is **not deleted**: it is renamed
     `docdoppler.sqlite3.replaced-<date>`, so a mistaken restore can be undone
     by renaming it back.
6. **Read the last lines.** Success looks like:

   ```
   [restore] PRAGMA integrity_check: ok
   [restore] OK: database restored to …/docdoppler.sqlite3
   [restore]     backup created (UTC): 20261207T113000Z
   [restore]     patients: 412   reports: 388
   ```

   If instead you see `ERREUR / ERROR … RIEN N'A ETE RESTAURE`, nothing was
   changed: read the message, and try the previous backup or call the owner.
7. **Unplug the owner's USB key.** The key was only loaded into a temporary
   keyring that the script has already deleted.
8. **Start the application**, open the patient list, and check that the most
   recent patient you remember is there and that one report PDF opens.
9. If SR files were part of the backup they are in `<data directory>/extra/`;
   moving them back to the bridge's directory is a job for the installer, not
   needed for the app to work.
10. Everything entered **after** the chosen backup's date is not in it and
    must be re-entered. Write down the date of the restore and the backup used.

## Rehearsing a restore

A backup that has never been restored is a hope, not a backup.

- **When:** once at installation (roadmap B6 is "done" only then), then **every
  three months**, and after any change to the database schema, to this
  directory, to the backup disk or to the key pair.
- **How:** exactly steps 2–6 above, but into an **empty scratch directory** and
  **without `--force`**, ideally on the owner's own computer rather than the
  clinic laptop (this also proves the backup is readable elsewhere):

  ```sh
  RESTORE_PRIVATE_KEY_FILE=… restore.sh <backup file> /tmp/restore-rehearsal
  ```

  Compare the printed patient/report counts with what the app shows, then
  delete the scratch directory — it contains patient data in clear.
- Record the date and result of each rehearsal.

## Automated test

```sh
deploy/backup/test.sh
```

Creates a temporary synthetic database and a throwaway key pair, runs backup
then restore, and checks the restored rows are identical; also covers missing /
unmounted / read-only destination, missing or corrupt database, wrong or
private recipient key, wrong decryption key, corrupted backup file, overwrite
refusal and `--force`, retention pruning and `--env-file`. It never reads the
real data directories. Needs `sqlite3` and `gpg`; prints `passed: N failed: 0`
and exits 0 on success.

`shellcheck` was not available when these scripts were written — run
`shellcheck deploy/backup/*.sh` where it is.
