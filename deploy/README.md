# deploy — install, update, roll back (roadmap A6, A9, B6)

| Directory | What it covers |
|---|---|
| [`systemd/`](systemd/README.md) | First install: service account, directories, units, configuration, **firewall**, fixed address, logs, "it does not start" |
| [`backup/`](backup/README.md) | Daily encrypted backup to the backup disk, restore procedure, restore rehearsal |

This page: how a new version reaches the clinic machine, and how to go back.

Layout assumed everywhere: code in `/opt/docdoppler` (no patient data),
data in `/var/lib/docdoppler` (database in `db/`, SR files in `received_sr/`),
settings in `/etc/docdoppler`. Because the data is outside the code, replacing
or rolling back the code never touches a patient record. The update itself is
done by `<ADMIN_USER>` (owner of `/opt/docdoppler`), never as `docdoppler`.

The only moments the machine needs the Internet are `git pull` (if used),
`pnpm install` and `pip install`. They download code; nothing about patients
is sent. The running services cannot reach the Internet at all.

## Before an update — checklist

- [ ] No exam in progress, nobody typing in the app. Plan 15 minutes; tell the
      secretary and the doctor.
- [ ] The backup disk is plugged in. **Take a backup now** and check it:

      ```sh
      sudo systemctl start docdoppler-backup.service
      systemctl status docdoppler-backup.service --no-pager    # must end with "[backup] OK: …"
      ls -lh /mnt/docdoppler-backup/docdoppler | tail -2        # a file with the current time (UTC)
      ```

      Write down that file's name: it is the pre-update backup.
- [ ] Write down the version that is running now:
      `git -C /opt/docdoppler rev-parse --short HEAD` (archive installs: the
      name of the archive that was extracted).
- [ ] The person holding the backup **private key** can be reached today — a
      database restore is impossible without them.
- [ ] Read what changed since the running version: do the notes mention a
      database change, a new variable in `deploy/systemd/*.env.example`, or a
      changed unit file?

## Update

1. Stop the services (the timers can stay):

   ```sh
   sudo systemctl stop docdoppler-worklist.service docdoppler-store.service docdoppler-api.service
   ```

2. Bring the new code into `/opt/docdoppler` — one of:

   - **git** (the machine has Internet access, or a remote on a USB key):

     ```sh
     cd /opt/docdoppler
     git status --short          # must be empty: nothing was edited in place
     git fetch --tags
     git checkout <new version tag or commit>
     ```

   - **archive** (no git on the clinic machine). On the development machine:
     `git archive --format=tar.gz --prefix=docdoppler/ -o docdoppler-<version>.tar.gz <tag>`,
     carried over on a USB key. On the clinic machine, keep the old tree aside:

     ```sh
     sudo mv /opt/docdoppler /opt/docdoppler.previous
     sudo install -d -o <ADMIN_USER> -g docdoppler -m 0750 /opt/docdoppler
     tar -xzf docdoppler-<version>.tar.gz -C /opt/docdoppler --strip-components=1
     ```

     The archive holds code only — never build it from a directory that
     contains a database or SR files.

3. Install and build:

   ```sh
   cd /opt/docdoppler
   pnpm install --frozen-lockfile     # fails rather than silently changing versions
   pnpm build                         # must end without error
   # bridge: only if packages/dicom-bridge/pyproject.toml changed, or after the archive method
   cd packages/dicom-bridge
   [ -d .venv ] || { python3 -m venv .venv && .venv/bin/python -m ensurepip --upgrade; }
   .venv/bin/pip install -e .
   ```

4. Units and settings — only if they changed in this version:

   ```sh
   cd /opt/docdoppler
   for f in deploy/systemd/docdoppler-*.service deploy/systemd/docdoppler-*.timer; do
     diff -u /etc/systemd/system/"$(basename "$f")" "$f"
   done
   diff <(grep -o '^#\?[A-Z_]*=' deploy/systemd/api.env.example | tr -d '#' | sort -u) \
        <(grep -o '^#\?[A-Z_]*=' /etc/docdoppler/api.env        | tr -d '#' | sort -u)   # same for bridge.env
   ```

   Copy changed units as in `systemd/README.md` step 7 (re-applying any local
   edit such as the `pnpm` path), add new variables to `/etc/docdoppler/*.env`
   by hand, then `sudo systemctl daemon-reload`.

5. Start and check:

   ```sh
   sudo systemctl start docdoppler-api.service docdoppler-worklist.service docdoppler-store.service
   systemctl status 'docdoppler-*' --no-pager
   systemctl --failed
   journalctl -b -u docdoppler-api -u docdoppler-worklist -u docdoppler-store --since "-5min" --no-pager
   sudo ss -tlnp | grep -E ':(3000|3080|11112|11113)\b'   # 3080 = loopback worklist listener, HTTPS installs only
   ```

   Then by hand, **from the other computer**: the patient list opens, the most
   recent patient is there, one existing report PDF opens. From the Mindray:
   a worklist query shows today's patients. The firewall is not affected by an
   update; if the Mindray is unreachable anyway, `systemd/README.md`, "Firewall".

6. Note the date, the version installed and the name of the pre-update backup.
   Remove `/opt/docdoppler.previous` once the new version has run for a few
   working days.

## Rollback

Decide first which of the two cases it is.

**A. The new version misbehaves, the data is fine** (the usual case). Go back
to the previous code and keep the current database, so nothing entered since
the update is lost:

```sh
sudo systemctl stop docdoppler-worklist.service docdoppler-store.service docdoppler-api.service

# EITHER — git install:
cd /opt/docdoppler && git checkout <version written down in the checklist>
pnpm install --frozen-lockfile && pnpm build
( cd packages/dicom-bridge && .venv/bin/pip install -e . )

# OR — archive install (the old tree comes back complete, node_modules and .venv included):
sudo mv /opt/docdoppler /opt/docdoppler.failed && sudo mv /opt/docdoppler.previous /opt/docdoppler

# then, in both cases:
sudo systemctl daemon-reload        # and put back any unit/env file changed in step 4
sudo systemctl start docdoppler-api.service docdoppler-worklist.service docdoppler-store.service
```

Then the same checks as update step 5. The application adjusts the database
structure by itself when it starts, and so far only by adding to it, so an
older version normally runs on a database a newer one has opened — but that is
not guaranteed for every future version. If the old version refuses to start,
or shows wrong data, it is case B.

**B. The database itself is wrong, or the old version cannot read it.**
Restore the pre-update backup. **Everything entered after that backup is lost
and must be re-entered** — say so before doing it, and list what was entered.
Needs the private-key holder.

```sh
sudo systemctl stop docdoppler-worklist.service docdoppler-store.service docdoppler-api.service
# previous code first, as in case A, then:
sudo -u docdoppler env RESTORE_PRIVATE_KEY_FILE=/media/owner/KEY/backup-PRIVATE-key.asc \
  /opt/docdoppler/deploy/backup/restore.sh --force \
  /mnt/docdoppler-backup/docdoppler/<pre-update backup file> \
  /var/lib/docdoppler/db
sudo systemctl start docdoppler-api.service docdoppler-worklist.service docdoppler-store.service
```

`restore.sh --force` does not delete the current database: it renames it
`docdoppler.sqlite3.replaced-<date>` in the same directory. Keep that file
until the situation is understood (it is patient data — delete it afterwards).
The full restore procedure, its checks and its failure messages are in
[`backup/README.md`](backup/README.md), "Restore procedure"; follow it, using
`/var/lib/docdoppler/db` as the data directory.

After any rollback: write down the date, both versions, the backup used and
what had to be re-entered, and keep the failed version's journal
(`journalctl -u 'docdoppler-*' --since <update time> > …` on the admin's own
storage, not shared — it contains internal ids).
