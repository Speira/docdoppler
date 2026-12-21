# deploy/systemd — running DocDoppler as services (roadmap A6, B5)

Makes the API (with the frontend) and the two DICOM bridges start at boot,
restart after a crash, run under an unprivileged account, and stay reachable
by the Mindray after a reboot. Updating and rolling back: [`../README.md`](../README.md).
Backups: [`../backup/README.md`](../backup/README.md). HTTPS certificate:
[`../tls/README.md`](../tls/README.md).

| File | Role |
|---|---|
| `docdoppler-api.service` | API + frontend: `pnpm start` from the repository root |
| `docdoppler-worklist.service` | DICOM worklist SCP, `python -m dicom_bridge.run`, port 11112 |
| `docdoppler-store.service` | DICOM storage SCP (receives SR files), `python -m dicom_bridge.run_store`, port 11113 |
| `docdoppler-sr-purge.service` / `.timer` | Daily `python -m dicom_bridge.purge_sr`; does nothing while `BRIDGE_SR_RETENTION_DAYS` is unset |
| `api.env.example`, `bridge.env.example` | Every setting, commented. Copied to `/etc/docdoppler/` |

**Nothing here is installed by anything.** The units are examples that become
real only through the steps below. Nothing here uses the Internet at run time,
and the units forbid it (`IPAddressDeny=`).

Status: the unit files pass `systemd-analyze verify`, but they have **not been
run as system services yet** — the first install is the test. Expect to adjust
the `pnpm` path (step 3) and possibly one sandboxing line; the
["It does not start"](#it-does-not-start) table says which.

## Layout

| Path | Content | Owner, mode |
|---|---|---|
| `/opt/docdoppler` | The code (git checkout or extracted archive), `node_modules`, the bridge's `.venv`, the built frontend. **No patient data.** Read-only for the services | `<ADMIN_USER>:docdoppler`, `0750` |
| `/var/lib/docdoppler` | Home of the service account | `docdoppler:docdoppler`, `0750` |
| `/var/lib/docdoppler/db` | The SQLite database `docdoppler.sqlite3` (+ `-wal`, `-shm`) — **patient data** | `docdoppler:docdoppler`, `0700` |
| `/var/lib/docdoppler/received_sr` | SR files received from the Mindray — **patient data in clear** | `docdoppler:docdoppler`, `0700` |
| `/etc/docdoppler` | `api.env`, `bridge.env` (and `backup.env`, the backup public key). No secret | `root:docdoppler`, `0750`; files `0640` |
| `/etc/docdoppler/tls` | `docdoppler.crt` (public) and `docdoppler.key` — **the one secret of the install**, the HTTPS private key. Outside the code and outside the database directory | dir `root:docdoppler`, `0750`; `.crt` `root:docdoppler` `0644`; `.key` `docdoppler:docdoppler` `0400` |
| `/var/cache/docdoppler-api` | Disposable cache for pnpm/tsx. Created by systemd | automatic, `0700` |
| `/etc/systemd/system/docdoppler-*` | The installed units | `root:root`, `0644` |

Patient data lives **outside the source tree** so that updating, replacing or
rolling back `/opt/docdoppler` can never touch it. The units enforce the
split: each service can write to its own data directory only, the API cannot
see the SR files, the bridges cannot see the database.

## Placeholders

Everything that depends on the real site. Fill this table in once, on paper or
in the install notes, before starting.

| Placeholder | Meaning | How to find it | Used in |
|---|---|---|---|
| `<CLINIC_IP>` | This machine's fixed address on the clinic LAN | `ip -brief addr` — after the DHCP reservation is in place | `api.env`, `bridge.env`, the Mindray's two DICOM service entries, the browsers' bookmark |
| `<SCANNER_IP>` | The Mindray ME8's fixed address | Mindray network settings; or the address in a bridge log line (`TCP connection opened from …`) | `bridge.env`, firewall rules |
| `<LAN_SUBNET>` | The clinic network in CIDR form, e.g. `192.168.1.0/24` | `ip route` | firewall rule for the API port, optional drop-ins |
| `<LAN_IFACE>` | Network interface on the clinic LAN, e.g. `wlan0`, `eno1` | `ip -brief addr` | ufw/nftables variants, diagnostics |
| `<NM_CONNECTION>` | NetworkManager profile of the clinic network (usually the Wi-Fi name) | `nmcli connection show --active` | firewall zone binding |
| `<API_PORT>` | `PORT` in `api.env` — `3000` unless changed. HTTPS once step 6b is done | — | firewall rule, the browsers' bookmark (`https://<CLINIC_IP>:<API_PORT>/`) |
| `<WORKLIST_PORT>` | `WORKLIST_HTTP_PORT` in `api.env` — `3080` unless changed. Loopback only, plain HTTP, worklist only | — | `BRIDGE_WORKLIST_URL`. **Never** in a firewall rule |
| `<ADMIN_USER>` | The personal account of whoever installs and updates (has sudo). Not the account the secretary/doctor work in | — | ownership of `/opt/docdoppler` |
| `<SECOND_PC_IP>` | The other computer that uses the app (secretary or doctor) | on that computer | only for the reboot test and the optional per-machine firewall rule |
| `/opt/docdoppler`, `/var/lib/docdoppler`, `docdoppler` | Install path, data path, service account. Fixed names used by every file in `deploy/`. Changing one means editing all five units **and** `deploy/backup/` | — | everywhere |

## Install procedure

Run as `<ADMIN_USER>` on the clinic machine. Commands are written for Arch
Linux; where another distribution differs it is said.

### 1. Prerequisites

- **Node.js** (the version used in development is 26) and **pnpm ≥ 11.17**,
  installed system-wide — not through a per-user version manager (mise, nvm,
  volta): the service account has no such setup. Arch: `sudo pacman -S nodejs pnpm`.
  Debian/Ubuntu: Node from NodeSource or the distribution if recent enough,
  then `sudo npm install -g pnpm`.
  `command -v pnpm` must answer `/usr/bin/pnpm` (otherwise see step 7), and
  `pnpm --version` must satisfy the `devEngines` range in the `package.json`
  files — a pnpm that is too old tries to download another one, which the
  service is not allowed to do.
- **Python ≥ 3.10** with `venv` (Debian/Ubuntu: `sudo apt install python3-venv`).
- A C/C++ toolchain only if `pnpm install` has to compile `better-sqlite3`
  (no prebuilt binary for the Node version): Arch `base-devel`, Debian
  `build-essential`.
- `git`, plus what the backup needs (`sqlite3`, `gnupg` — see the backup README).
- systemd ≥ 254 for the growing restart delay (`systemctl --version`). Older
  (Debian 12 has 252): the units still work, systemd logs a warning about
  `RestartSteps`/`RestartMaxDelaySec` and retries every 5 s.

### 2. Service account and directories

```sh
# Arch: /usr/bin/nologin — Debian/Ubuntu: /usr/sbin/nologin
sudo useradd --system --user-group --home-dir /var/lib/docdoppler \
     --shell /usr/bin/nologin docdoppler

sudo install -d -o docdoppler   -g docdoppler -m 0750 /var/lib/docdoppler
sudo install -d -o docdoppler   -g docdoppler -m 0700 /var/lib/docdoppler/db
sudo install -d -o docdoppler   -g docdoppler -m 0700 /var/lib/docdoppler/received_sr
sudo install -d -o root         -g docdoppler -m 0750 /etc/docdoppler
sudo install -d -o <ADMIN_USER> -g docdoppler -m 0750 /opt/docdoppler
```

The account has no password and no shell: nobody logs in as `docdoppler`.
The code belongs to `<ADMIN_USER>`, not to the service account, so a
compromised service cannot rewrite its own code. Do **not** put the code under
`/home`: the units hide `/home` from the services.

### 3. Code and dependencies

Get the code into `/opt/docdoppler` (git clone, or an archive — both described
in [`../README.md`](../README.md)), then:

```sh
cd /opt/docdoppler
pnpm install --frozen-lockfile        # needs Internet; downloads packages only
pnpm build                            # type-check + frontend build
cd packages/dicom-bridge
python3 -m venv .venv
.venv/bin/python -m ensurepip --upgrade
.venv/bin/pip install -e .            # needs Internet; no ".[dev]" in production
```

These are the only steps that need the Internet, and they send nothing about
patients. The `.venv` contains absolute paths: create it in place, never copy
it from another machine or directory.

### 4. Existing data (only if the app already ran on this machine)

If patients were already entered with the app started by hand, the database is
in `packages/api-gateway/data/` and received SR files in
`packages/dicom-bridge/data/received_sr/` of the old checkout. With the app and
the bridges **stopped**:

```sh
sudo sqlite3 <old checkout>/packages/api-gateway/data/docdoppler.sqlite3 \
     ".backup '/var/lib/docdoppler/db/docdoppler.sqlite3'"
sudo cp -a <old checkout>/packages/dicom-bridge/data/received_sr/. /var/lib/docdoppler/received_sr/
sudo chown -R docdoppler: /var/lib/docdoppler
sudo chmod -R u=rwX,go= /var/lib/docdoppler/db /var/lib/docdoppler/received_sr
```

`sqlite3 .backup` (not `cp`) so that a pending `-wal` file is not lost; `cp -a`
keeps the SR files' dates, which the purge relies on. Check the app shows the
patients (step 8) before deleting the old copies — and do delete them then:
they are patient data in a place nothing protects or backs up.

### 5. Network: a fixed address

**Recommended: a DHCP reservation on the router** (the box's admin page:
"baux statiques" / "adresse IP fixe"), one for this machine and one for the
Mindray. Nothing changes on the laptop, and the address survives a reinstall
of the network profile. Alternative: a manual address in the NetworkManager
profile, chosen outside the router's DHCP range.

What breaks when this machine's address changes:

- both bridges crash-loop at start: `OSError: [Errno 99] Cannot assign requested address`
  (`BRIDGE_BIND_HOST` is no longer an address of the machine);
- the API does not start (`HOST` "is not an address of this machine");
- even with `0.0.0.0` everywhere, the **Mindray still sends to the old
  address** (it is typed into its two DICOM service entries) and the second
  computer's bookmark is dead. Listening on `0.0.0.0` only moves the failure.

What breaks when the Mindray's address changes: every association is rejected
by `BRIDGE_ALLOWED_CALLING_IPS` and dropped by the firewall rules below.

The services wait for `network-online.target`. That target only means "the
address is there" if a wait-online service is enabled:

```sh
systemctl is-enabled NetworkManager-wait-online.service    # must say: enabled
# with systemd-networkd instead: systemd-networkd-wait-online.service
```

On Wi-Fi, the profile must also connect **before anyone logs in**: in
NetworkManager, the connection must be available to all users with its
password stored system-wide (`nmcli -f connection.permissions,802-11-wireless-security.psk-flags connection show "<NM_CONNECTION>"`
→ permissions empty, psk-flags `0`). Otherwise the network only comes up when
a desktop session opens; the services then keep retrying (every 5 s, then up
to every 60 s, forever) and start by themselves once the address appears.

### 6. Configuration

```sh
sudo install -o root -g docdoppler -m 0640 deploy/systemd/api.env.example    /etc/docdoppler/api.env
sudo install -o root -g docdoppler -m 0640 deploy/systemd/bridge.env.example /etc/docdoppler/bridge.env
sudoedit /etc/docdoppler/api.env        # replace every <PLACEHOLDER>
sudoedit /etc/docdoppler/bridge.env
grep -n '<' /etc/docdoppler/*.env       # must print nothing but comments
```

`HOST` in `api.env` and `BRIDGE_BIND_HOST` in `bridge.env` are the same
`<CLINIC_IP>`. `BRIDGE_WORKLIST_URL` is `http://127.0.0.1:<WORKLIST_PORT>/worklist`
(the examples are written for HTTPS, step 6b; without TLS it is
`http://<CLINIC_IP>:<API_PORT>/worklist` instead — see the comment in
`bridge.env.example`).

### 6b. HTTPS: certificate and key

The example `api.env` turns HTTPS on, so the API **does not start** until the
certificate and key it names exist. Full procedure, with the reasons:
[`../tls/README.md`](../tls/README.md). In short:

```sh
sudo deploy/tls/make-cert.sh --out /etc/docdoppler/tls <CLINIC_IP>     # write the SHA-256 fingerprint down
sudo chown root:docdoppler       /etc/docdoppler/tls /etc/docdoppler/tls/docdoppler.crt
sudo chmod 0750                  /etc/docdoppler/tls
sudo chmod 0644                  /etc/docdoppler/tls/docdoppler.crt
sudo chown docdoppler:docdoppler /etc/docdoppler/tls/docdoppler.key
sudo chmod 0400                  /etc/docdoppler/tls/docdoppler.key
```

- The certificate names `<CLINIC_IP>`: it is one more reason the address must
  be fixed (step 5). A changed address means a new certificate and a new trust
  step on both computers.
- Each computer's browser must then be told to trust the certificate, after
  comparing the fingerprint: `../tls/README.md`, step 4. Do it once the
  services run (step 8).
- The certificate expires after two years. Note the date printed by
  `make-cert.sh` in a calendar; `deploy/tls/show-cert.sh` shows it again.
- To install without HTTPS first (a test on this machine alone): comment out
  `TLS_CERT_FILE`, `TLS_KEY_FILE` and `SESSION_COOKIE_SECURE` in `api.env` and
  use the plain-HTTP `BRIDGE_WORKLIST_URL`. Passwords and patient data then
  cross the LAN in clear.

### 7. Install and enable the units

```sh
command -v pnpm       # not /usr/bin/pnpm? edit ExecStart= in docdoppler-api.service first
sudo install -o root -g root -m 0644 deploy/systemd/docdoppler-*.service \
     deploy/systemd/docdoppler-*.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemd-analyze verify /etc/systemd/system/docdoppler-*.service
sudo systemctl enable --now docdoppler-api.service docdoppler-worklist.service \
     docdoppler-store.service docdoppler-sr-purge.timer
```

`enable` is what makes them start at boot; `--now` starts them immediately.
`docdoppler-sr-purge.service` itself is never enabled — the timer starts it.

### 8. Verify

```sh
systemctl status 'docdoppler-*' --no-pager      # three services "active (running)", the timer "active (waiting)"
systemctl --failed                              # must list no docdoppler unit
journalctl -u docdoppler-api.service -n 30 --no-pager
journalctl -u docdoppler-worklist.service -u docdoppler-store.service -n 30 --no-pager
sudo ss -tlnp | grep -E ':(<API_PORT>|<WORKLIST_PORT>|11112|11113)\b'
systemctl list-timers 'docdoppler-*'
curl --cacert /etc/docdoppler/tls/docdoppler.crt https://<CLINIC_IP>:<API_PORT>/api/auth/status
curl "http://127.0.0.1:<WORKLIST_PORT>/worklist?date=$(date +%F)"
```

Expected:

- `ss` shows three listening sockets on `<CLINIC_IP>` (not `0.0.0.0`, not
  `127.0.0.1`), owned by `node` and two `python` processes — plus a fourth,
  `127.0.0.1:<WORKLIST_PORT>`, owned by the same `node` (the bridge's worklist
  door; it must be on `127.0.0.1` and nowhere else);
- the API log shows `Listening on https://<CLINIC_IP>:<API_PORT>`, a
  `TLS certificate: SHA-256 …` line whose fingerprint is the one written down,
  and `cookie Secure=true` — and no `WARNING` about the certificate;
- the first `curl` answers `{"setup_required":…}`, the second `[]` or today's
  patients;
- the bridge logs show `listening on <CLINIC_IP>:11112` / `:11113` and **no**
  warning about an unset AE-title allowlist;
- the API log shows the frontend directory, not "Frontend build not found";
  it also shows `No account exists yet` until step 9 is done — expected;
- `ls -ld /var/lib/docdoppler/db /var/lib/docdoppler/received_sr` → `drwx------ docdoppler docdoppler`.

Then, **from the other computer** (a test from this machine goes through
loopback and proves nothing about the firewall): open
`https://<CLINIC_IP>:<API_PORT>/` in the browser (trust the certificate first:
[`../tls/README.md`](../tls/README.md), step 4), and from the Mindray run the
"Vérifier" (C-ECHO) of both DICOM service entries. Each produces a line in the
corresponding bridge log. That only works once the firewall (below) is done —
and the browser shows the sign-in page, usable once the accounts exist (step 9).

### 9. Create the two accounts

Nobody can sign in until this is done: the app has no sign-up screen, and a
fresh (or freshly upgraded) database holds no account. The sign-in page says
so ("Aucun compte n'existe encore").

Accounts are created on this machine, as the service account (the database
directory is readable by `docdoppler` only), with the **same `DATA_DIR`** as in
`/etc/docdoppler/api.env`. Run it in a real terminal — the password is asked
twice at a hidden prompt and is refused from a pipe:

```sh
cd /opt/docdoppler/packages/api-gateway
sudo -u docdoppler env DATA_DIR=/var/lib/docdoppler/db \
     ./node_modules/.bin/tsx src/cli/users.ts create <DOCTOR_LOGIN> --role doctor --name "<DOCTOR_DISPLAY_NAME>"
sudo -u docdoppler env DATA_DIR=/var/lib/docdoppler/db \
     ./node_modules/.bin/tsx src/cli/users.ts create <SECRETARY_LOGIN> --role secretary --name "<SECRETARY_DISPLAY_NAME>"
sudo -u docdoppler env DATA_DIR=/var/lib/docdoppler/db \
     ./node_modules/.bin/tsx src/cli/users.ts list
```

- Each command first prints `Database: …` — check it is
  `/var/lib/docdoppler/db/docdoppler.sqlite3`. It refuses to run if that file
  does not exist yet (start the API once first, step 7).
- Passwords: at least 10 characters. Let each person type their own; do not
  write them in a file or a shell history (they are never a command argument).
- User names: 2–32 of `a-z 0-9 . _ -`. The `--name` is what the app shows in
  its header next to "Médecin" / "Secrétaire".
- The services do not need a restart.

This is the direct form of
`pnpm --filter @speira-docdoppler/api-gateway run users -- …` (same program,
without going through pnpm as the service account). Not yet run on a real
install — if `tsx` cannot write its cache there, add
`TMPDIR=/var/lib/docdoppler/db` to the `env` list and report it.

Later, with the same prefix:

| Need | Command |
| --- | --- |
| Forgotten password | `… users.ts passwd <login>` (closes that account's sessions) |
| "Trop de tentatives" lockout, without waiting 15 min | `… users.ts unlock <login>` |
| Someone leaves | `… users.ts disable <login>` (accounts are never deleted) |
| Who did what | `… src/cli/audit.ts tail --n 200` or `tail --patient <id>` — see `packages/api-gateway/README.md`, "Audit log" |

Then sign in from **each** of the two computers, once per role, and check that
the secretary has no "Nouveau rapport" action and cannot edit "Paramètres".

An existing installation that is **updated** to the version with accounts
needs this step too, once: its database is upgraded automatically at the next
start, and starts with no account.

## Firewall

> The Mindray is **silently** unreachable while 11112/11113 are closed — the
> bridges look healthy and log nothing. A rule added without `--permanent` is
> lost at the next reboot. This has broken two site visits. Every rule below
> is permanent, and the procedure ends with a reboot test.

Goal: on the clinic network, 11112 and 11113 open **for the scanner only**,
the API port open **for the clinic LAN only**; on any other network the laptop
ever joins, nothing open at all.

### firewalld (Arch, Fedora; what the clinic machine runs)

A dedicated zone bound to the clinic network's connection profile. The laptop
on another Wi-Fi falls back to the default zone, where none of this is open.

```sh
sudo systemctl enable --now firewalld

sudo firewall-cmd --permanent --new-zone=docdoppler
sudo firewall-cmd --permanent --zone=docdoppler --add-rich-rule='rule family="ipv4" source address="<SCANNER_IP>" port port="11112" protocol="tcp" accept'
sudo firewall-cmd --permanent --zone=docdoppler --add-rich-rule='rule family="ipv4" source address="<SCANNER_IP>" port port="11113" protocol="tcp" accept'
sudo firewall-cmd --permanent --zone=docdoppler --add-rich-rule='rule family="ipv4" source address="<LAN_SUBNET>" port port="<API_PORT>" protocol="tcp" accept'
sudo firewall-cmd --reload

# Bind the clinic network to the zone. Stored in the NetworkManager profile,
# so it is permanent and follows the network, not the interface name.
sudo nmcli connection modify "<NM_CONNECTION>" connection.zone docdoppler
sudo nmcli connection up "<NM_CONNECTION>"
```

Without NetworkManager, bind the interface instead:
`sudo firewall-cmd --permanent --zone=docdoppler --change-interface=<LAN_IFACE>`
then `--reload`.

Notes:

- The new zone opens nothing else: no `ssh`, no `mdns`. Add
  `--add-service=ssh` only if remote administration from the LAN is wanted
  (owner's decision).
- Stricter variant for the API port: instead of `<LAN_SUBNET>`, one rule per
  computer that uses the app (`<SECOND_PC_IP>`) — which then needs a fixed
  address too.
- Simpler variant, if a dedicated zone is not wanted: add the same three rich
  rules to the zone that `firewall-cmd --get-active-zones` reports for
  `<LAN_IFACE>` (`public` today). The rules then also apply on every other
  network that lands in that zone.
- If the ports in `bridge.env` / `api.env` are changed, change them here too.
- HTTPS changes nothing here: the API port is the same, it only speaks another
  protocol. `<WORKLIST_PORT>` (3080) is bound to `127.0.0.1` and must **not**
  get a rule.

**Verify — runtime and permanent must both show the three rules:**

```sh
firewall-cmd --get-active-zones                         # docdoppler -> <LAN_IFACE>
firewall-cmd --zone=docdoppler --list-rich-rules        # what is applied now
firewall-cmd --permanent --zone=docdoppler --list-rich-rules   # what survives a reboot
systemctl is-enabled firewalld                          # enabled
```

**Other firewalls** (rules are equivalent; pick the one the machine runs):

- ufw (Ubuntu) — persistent by default once `ufw enable` has been run:
  `sudo ufw allow in on <LAN_IFACE> proto tcp from <SCANNER_IP> to any port 11112,11113 && sudo ufw allow in on <LAN_IFACE> proto tcp from <LAN_SUBNET> to any port <API_PORT>`
- nftables — in the `input` chain of `/etc/nftables.conf`, with `sudo systemctl enable nftables` so it is loaded at boot:
  `iifname "<LAN_IFACE>" ip saddr <SCANNER_IP> tcp dport { 11112, 11113 } accept; iifname "<LAN_IFACE>" ip saddr <LAN_SUBNET> tcp dport <API_PORT> accept`

### Reboot test — the install is not finished until this passes

1. `sudo reboot`. **Do not log in** on the clinic machine afterwards (this
   also proves the network and the services come up without a session).
2. Wait two minutes.
3. From the other computer: `https://<CLINIC_IP>:<API_PORT>/` opens **without
   a certificate warning** and lists the patients.
4. From the Mindray: C-ECHO on the worklist entry and on the storage entry
   both succeed; a worklist query shows today's patients.
5. From the other computer, the DICOM ports must be **closed**
   (`nc -vz <CLINIC_IP> 11112` fails) — that proves the scanner-only rule.
6. Now log in and check: `uptime -s` (it did reboot), `systemctl --failed`
   (nothing), `firewall-cmd --get-active-zones` (zone `docdoppler` active),
   and one `Association` line per C-ECHO in
   `journalctl -b -u docdoppler-worklist -u docdoppler-store`.

If step 3 or 4 fails only until someone logs in, the Wi-Fi profile is
per-user: see step 5 of the install procedure.

## Logs

The three services and the purge write to the systemd journal only — no log
file exists anywhere else, and nothing is forwarded off the machine.

```sh
journalctl -u docdoppler-api -u docdoppler-worklist -u docdoppler-store -f    # live
journalctl -u docdoppler-store --since today
journalctl -b -p warning -u 'docdoppler-*'                                    # problems since boot
```

- **Content.** At `INFO` the bridges log internal ids only (PatientID,
  accession number, Study/SOP UIDs, AE titles, addresses), never a name or a
  birth date. Those ids still point at patients for anyone who also has the
  database, so the journal is to be treated as confidential, not public.
- **Who can read it.** `root` and members of the groups `systemd-journal`,
  `adm` and `wheel`. The account the secretary and the doctor work in must be
  in none of them (`id <that account>`).
- **Retention.** By default the journal keeps growing up to 10 % of the disk,
  with no time limit. Set one (owner's decision — three months suggested) in
  `/etc/systemd/journald.conf.d/docdoppler.conf`, then
  `sudo systemctl restart systemd-journald`:

  ```ini
  [Journal]
  Storage=persistent
  MaxRetentionSec=3month
  SystemMaxUse=500M
  ForwardToSyslog=no
  ```

  This applies to the whole machine's journal, not only DocDoppler's.
- **Backups.** The journal is not in the backup, on purpose.

### DEBUG on site

`BRIDGE_LOG_LEVEL=DEBUG` prints the names and birth dates of the day's
patients. The units force `INFO` on their command line, and `bridge.env`
cannot override it, so DEBUG can never end up in the journal by accident. When
a diagnosis on site really needs it, run the bridge by hand in a terminal, with
a **test patient** on the worklist, and let the output scroll away:

```sh
sudo systemctl stop docdoppler-worklist.service          # or docdoppler-store
cd /opt/docdoppler/packages/dicom-bridge
sudo -u docdoppler env $(grep -v '^#' /etc/docdoppler/bridge.env | xargs) \
     BRIDGE_LOG_LEVEL=DEBUG .venv/bin/python -m dicom_bridge.run     # Ctrl+C to end
sudo systemctl start docdoppler-worklist.service
```

Do not redirect that output to a file, and do not paste it anywhere.

## Day-to-day

```sh
sudo systemctl restart docdoppler-api.service        # after editing api.env
sudo systemctl restart docdoppler-worklist.service docdoppler-store.service   # after editing bridge.env
sudo systemctl stop 'docdoppler-*.service'           # before a restore or an update
sudo systemctl start docdoppler-api.service docdoppler-worklist.service docdoppler-store.service
sudo systemctl start docdoppler-sr-purge.service     # run the purge now; result in its journal
```

An env file is only read when a service starts: an edit without a restart
changes nothing. After editing a unit file: `sudo systemctl daemon-reload`,
then restart.

**SR purge.** `docdoppler-sr-purge.timer` runs daily at 13:15 (and after boot
if a run was missed). It deletes nothing until `BRIDGE_SR_RETENTION_DAYS` is
set in `bridge.env`. Before setting it: copy the SR samples the parser work
needs out of `/var/lib/docdoppler/received_sr`, and remember that a purged
file still exists in every backup taken while it was there, if
`BACKUP_EXTRA_DIRS` includes that directory.

## It does not start

Always begin with `systemctl status <unit>` and `journalctl -u <unit> -n 50`.

| What you see | Cause | Fix |
|---|---|---|
| `status=203/EXEC` | The program in `ExecStart=` does not exist: `pnpm` is not at `/usr/bin/pnpm`, or `.venv` was not created in `/opt/docdoppler/packages/dicom-bridge` | `command -v pnpm` and fix `ExecStart=`; redo the venv (step 3) |
| `status=217/USER` | The `docdoppler` account does not exist | Step 2 |
| `status=226/NAMESPACE`, "Failed to set up mount namespacing: … No such file or directory" | A `ReadWritePaths=` directory is missing | Create `/var/lib/docdoppler/db` and `/received_sr` (step 2) |
| `status=200/CHDIR` | `/opt/docdoppler` missing, under `/home`, or not readable by group `docdoppler` | Step 2; `sudo -u docdoppler ls /opt/docdoppler` must work |
| "Failed to load environment files: No such file or directory" | `/etc/docdoppler/api.env` or `bridge.env` missing | Step 6 |
| API: `[api-gateway] HOST… is not an address of this machine`; bridge: `OSError: [Errno 99] Cannot assign requested address`, restarting every few seconds | The machine does not hold `<CLINIC_IP>` (yet, or any more) | `ip -brief addr`. Address changed → DHCP reservation, step 5. Only at boot and it recovers alone → wait-online / per-user Wi-Fi, step 5 |
| API: port already in use; bridge: `OSError: [Errno 98] Address already in use` | A copy started by hand is still running (`pnpm dev`, a terminal) | `sudo ss -tlnp \| grep <port>`, stop the other process |
| Sign-in page says "Aucun compte n'existe encore"; API log says `No account exists yet` | No account in the database the service uses | Step 9. If accounts were created but with another `DATA_DIR`, the `Database: …` line of the command shows where they went |
| API: `Invalid configuration: TLS_CERT_FILE=… cannot be used: the file does not exist` (or `TLS_KEY_FILE=…`) | Step 6b not done, or a path in `api.env` is wrong | Step 6b |
| API: `TLS_KEY_FILE=… is readable or writable by other accounts (mode 0640)` | The private key's mode is too loose | `sudo chmod 0400` it, owner `docdoppler:docdoppler` |
| API: `TLS_KEY_FILE=… cannot be used: this account is not allowed to read it` | The key still belongs to `root` (fresh from `make-cert.sh`, or after a renewal) | `sudo chown docdoppler:docdoppler /etc/docdoppler/tls/docdoppler.key` |
| API: `TLS_KEY_FILE=… is not the private key of the certificate` | `.crt` and `.key` from two different runs of `make-cert.sh` | Regenerate both (`--force`), redo the trust step on both computers |
| API: `SESSION_COOKIE_SECURE=false while TLS_CERT_FILE / TLS_KEY_FILE are set`, or `SESSION_COOKIE_SECURE=true while the app is served over plain HTTP` | The cookie setting contradicts the TLS setting | Remove the `SESSION_COOKIE_SECURE` line (it follows TLS by itself) or make it agree |
| API: `Port 3080 is already in use on 127.0.0.1` | Another program uses `<WORKLIST_PORT>` | Change `WORKLIST_HTTP_PORT` in `api.env` **and** `BRIDGE_WORKLIST_URL` in `bridge.env`, restart both |
| Browser: "La connexion a été réinitialisée" / `ERR_EMPTY_RESPONSE` | The address was typed with `http://` — the port only speaks HTTPS | Use `https://`; fix the bookmark |
| Browser: certificate warning on a computer that was set up | Expired certificate (`deploy/tls/show-cert.sh`), changed `<CLINIC_IP>`, a regenerated certificate — or somebody in the middle | Do not click through. `../tls/README.md`, "Renewal" |
| "Trop de tentatives" at sign-in | Five wrong passwords: the account is locked for `LOGIN_LOCKOUT_MINUTES` | Wait, or `users.ts unlock <login>` (step 9) |
| API: data directory "cannot be created/written", `EROFS` or `EACCES` | `DATA_DIR` is not the directory in `ReadWritePaths=`, or not owned by `docdoppler` | Make `api.env`, the unit and step 2 agree |
| API: `ERR_PNPM_…`, or pnpm tries to download something and fails | pnpm does not satisfy `devEngines`, or `node_modules` is missing/incomplete | Install a matching pnpm system-wide; `pnpm install --frozen-lockfile` as `<ADMIN_USER>` |
| API: an error mentioning `better_sqlite3.node` / `NODE_MODULE_VERSION` | Node was upgraded after `pnpm install` | `pnpm rebuild better-sqlite3` (or reinstall) as `<ADMIN_USER>`, restart |
| API runs, browser shows "Frontend build not found" | `pnpm build` was not run, or failed | `cd /opt/docdoppler && pnpm build`, restart |
| Bridge: `ValueError` naming an address at startup | Malformed entry in `BRIDGE_ALLOWED_CALLING_IPS`, or a `<PLACEHOLDER>` left in `bridge.env` | Fix `bridge.env`, restart |
| Bridge: `ModuleNotFoundError: No module named 'pynetdicom'` or `dicom_bridge` | `.venv` incomplete or copied from elsewhere | Recreate it in place (step 3) |
| Storage bridge stores nothing, log shows a write error / status `0xA700` | `BRIDGE_STORE_DIR` is not the directory in `ReadWritePaths=` | Make `bridge.env`, the two units and step 2 agree |
| Worklist bridge runs, the Mindray's worklist is empty, log shows an HTTP/connection error (404, connection refused, SSL/"wrong version" error) | `BRIDGE_WORKLIST_URL` does not match the API: with HTTPS it must be `http://127.0.0.1:<WORKLIST_PORT>/worklist` (the HTTPS port answers 404 on `/worklist` and does not speak plain HTTP); or the API is down | `systemctl status docdoppler-api`; see the comment in `bridge.env.example` |
| Everything `active (running)`, bridges log **nothing** after `listening on …` | Firewall, or the Mindray points at an old address | [Firewall](#firewall); compare `<CLINIC_IP>` with the Mindray's service entries |
| `Association REJECTED … address not in BRIDGE_ALLOWED_CALLING_IPS` | The scanner's address is not `<SCANNER_IP>` | The log line names the real one; fix it (and its reservation) |
| A unit dies with `status=31/SYS` or the log shows `Operation not permitted` / `EPERM` right at startup | A sandboxing line is too strict for this Node/Python version | See below |
| Warning "Unknown key 'RestartSteps'" | systemd < 254 | Harmless |

**Suspecting the sandbox.** Do not delete the hardening wholesale. Relax one
directive in a drop-in, restart, and report which one it was so the unit in
the repository gets fixed:

```sh
sudo systemctl edit docdoppler-api.service
#   [Service]
#   SystemCallFilter=
#   SystemCallFilter=@system-service
sudo systemctl restart docdoppler-api.service
```

Likeliest candidates, in order: `SystemCallFilter=` (the `~@privileged` /
`~@resources` exclusions), `MemoryDenyWriteExecute=` (bridges only),
`ProcSubset=` (bridges only), `RestrictAddressFamilies=`, `IPAddressDeny=`
(needs the cgroup BPF support every current distribution kernel has).
`journalctl -k -g audit` shows a blocked system call when auditing is on.

## Sandboxing

What the units enforce, in plain words: an unprivileged account with no
capability; the whole file system read-only except one data directory per
service; `/home` hidden; a private `/tmp`; no devices; files created `0600`;
only IP and local sockets; and a packet filter (`IPAddressDeny=any` +
`IPAddressAllow=` this machine and private LAN ranges) that makes it
impossible for the processes to talk to the Internet. The purge has no network
at all. The HTTPS private key (`/etc/docdoppler/tls`) is readable by the API
only: its mode keeps other accounts out, and `InaccessiblePaths=` hides the
directory from the three bridge units, which run under the same account.

`systemd-analyze security --offline=true` exposure scores (lower is better; a
plain unit scores about 9.6): API **1.3**, worklist **1.2**, storage **1.2**,
purge **0.4**.

### Tightening (optional drop-ins, site-specific)

The units allow every private LAN range so that they contain no placeholder.
To allow only the real peers, `sudo systemctl edit <unit>`:

```ini
# docdoppler-worklist.service and docdoppler-store.service
[Service]
IPAddressAllow=
IPAddressAllow=localhost <CLINIC_IP> <SCANNER_IP>

# docdoppler-api.service
[Service]
IPAddressAllow=
IPAddressAllow=localhost <LAN_SUBNET>
```

(The empty assignment resets the list first.) This duplicates the firewall on
purpose: it still holds if the firewall is stopped or reconfigured.

### Sandboxing left off, and why

| Directive | Left off on | Reason |
|---|---|---|
| `MemoryDenyWriteExecute=` | API | V8's JIT needs memory that is writable then executable; Node crashes or loses its JIT with it |
| `ProcSubset=pid` | API | Node reads `/proc/cpuinfo`, `/proc/meminfo` and friends for CPU count and heap sizing |
| `SystemCallFilter=~@resources` | API | Node/libuv adjust scheduling and resource limits on some versions; not worth an untested failure mode |
| `PrivateNetwork=` | the three services | They are network servers. (On the purge it is set.) |
| `PrivateUsers=` | all | No capability is left to protect against, and it makes every other account appear as `nobody`, which confuses ownership checks on the data directories |
| `RootDirectory=` / `RootImage=` / `DynamicUser=` | all | A chroot or image means maintaining a second copy of Node/Python; `DynamicUser` conflicts with a stable owner for the database and with the backup running as `docdoppler` |
| `RestrictAddressFamilies=` without `AF_UNIX`/`AF_NETLINK` | the three services | Name-service lookups and local address enumeration (glibc, libuv) use them |
| A separate account per service | all | One `docdoppler` account matches `deploy/backup/`; the isolation between API data and SR files is done with `InaccessiblePaths=` instead |
| `StateDirectory=` | all | The data directories are created once, by hand, with known modes; a missing one must be a loud failure, not a silently created empty database |
| `WatchdogSec=`, `MemoryMax=`, `CPUQuota=` | all | The processes do not send watchdog pings; no measured figure to base a limit on yet |
