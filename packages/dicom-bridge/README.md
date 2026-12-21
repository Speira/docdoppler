# DICOM Bridge

Two standalone SCPs for the clinic's Mindray ME8: a Modality Worklist SCP
(C-ECHO + C-FIND, `dicom_bridge.run`) and a Storage SCP (C-ECHO + C-STORE,
`dicom_bridge.run_store`) that receives exported Structured Reports.
The worklist SCP reads patient data from the `packages/api-gateway` Express API over
HTTP — it does not touch SQLite directly, and nothing in the main app calls
into this module. See
`docs/superpowers/specs/2026-08-12-dicom-worklist-bridge-design.md` for the
full design and `docs/dicom-worklist-bridge.md` for the Mindray-side
configuration notes.

**This module is not wired into the "save patient" flow.** That wiring is
explicitly deferred until an on-site C-ECHO and C-FIND test against the real
Mindray unit succeeds.

**Going to the clinic? Take [checklist.md](checklist.md).** It holds the SR
evidence the (not yet written) parser is blocked on — all of it
absence-of-evidence questions that no amount of re-reading the samples under
`data/received_sr/` can answer — plus the firewall and "Option stockage SR"
setup that has silently broken two visits already.

## Setup

```bash
cd packages/dicom-bridge
python3 -m venv .venv
.venv/bin/python -m ensurepip --upgrade
.venv/bin/pip install -e ".[dev]"
```

## Running tests

```bash
.venv/bin/pytest -v
```

## Before running either SCP: open the firewall ports

> [!WARNING]
> **The Mindray cannot reach either SCP until the bridge machine's firewall
> allows inbound TCP on its port — and that opening is lost on every reboot
> unless made permanent.** This has broken the on-site setup twice: on
> 2026-09-01 (first visit, never opened) and on 2026-09-15 (opened at
> runtime only, wiped by a reboot).
>
> | SCP | Command | Default port (env var) |
> |---|---|---|
> | Worklist | `dicom_bridge.run` | `11112` (`BRIDGE_PORT`) |
> | Storage | `dicom_bridge.run_store` | `11113` (`BRIDGE_STORE_PORT`) |
>
> **Symptoms of a closed port** — all of these at once:
>
> - the SCP starts normally and prints `listening on 192.168.1.x:1111x`;
> - the Mindray's C-ECHO / worklist query / send fails (or times out);
> - the SCP terminal prints **nothing** after the `listening on …` line — no
>   `TCP connection opened`, no `Association REJECTED`;
> - `ping` to the Mindray (and from it) still works.
>
> **A local test does not prove the port is open.** `echoscu` / `findscu`
> run *on the bridge machine* against its own LAN IP go through loopback and
> bypass the `public` zone, so they succeed even when the Mindray is blocked.
> Only a test from another host (or the Mindray itself) exercises the
> firewall.
>
> **Check** (no sudo needed):
>
> ```bash
> firewall-cmd --get-active-zones                  # which zone holds the LAN interface (wlan0 / eno1)
> firewall-cmd --zone=public --list-ports          # must list 11112/tcp 11113/tcp
> firewall-cmd --permanent --zone=public --list-ports   # same, for after the next reboot
> uptime -s                                        # rebooted since the ports were last opened?
> ```
>
> **Fix** — open both ports now *and* permanently (replace `public` with the
> zone `--get-active-zones` reported for the LAN interface, and the port
> numbers if `BRIDGE_PORT` / `BRIDGE_STORE_PORT` are overridden):
>
> ```bash
> sudo firewall-cmd --zone=public --add-port=11112/tcp --add-port=11113/tcp               # now
> sudo firewall-cmd --permanent --zone=public --add-port=11112/tcp --add-port=11113/tcp   # survives reboot
> ```
>
> No SCP restart is needed after opening a port.
>
> Related, also checked at startup: `BRIDGE_BIND_HOST` must be the machine's
> **current** LAN IP (`ip -brief addr`). The address is DHCP-assigned; if it
> changes, the SCP crashes at startup with
> `OSError: [Errno 99] Cannot assign requested address`, and the
> IP registered on the Mindray's DICOM service entries must be updated too.

## Running the worklist SCP manually

> [!IMPORTANT]
> Port `11112/tcp` must be open in the firewall, or the Mindray's worklist
> query silently fails — see
> [Before running either SCP](#before-running-either-scp-open-the-firewall-ports).

Requires `packages/api-gateway` running (`pnpm dev`, default `http://localhost:3000`).

```bash
BRIDGE_AE_TITLE=DOCDOPPLER BRIDGE_PORT=11112 .venv/bin/python -m dicom_bridge.run
```

## Running the storage SCP manually

> [!IMPORTANT]
> Port `11113/tcp` must be open in the firewall, or C-ECHO and SR sends from
> the Mindray silently fail — see
> [Before running either SCP](#before-running-either-scp-open-the-firewall-ports).
> This is a separate process from the worklist SCP: running
> `dicom_bridge.run` does not start it, and nothing listens on `11113` until
> `dicom_bridge.run_store` is running in its own terminal.

Separate process, separate AE title and port — the ME8 conformance statement
(Table 5, Modality AE SOP Classes) lists Storage and Worklist as distinct SOP
classes, configured as separate DICOM services on the Mindray side. No
`api-gateway` needed: this one only writes files.

```bash
BRIDGE_ALLOWED_CALLING_AETS=mindray .venv/bin/python -m dicom_bridge.run_store
```

It accepts **Comprehensive SR Storage** (`1.2.840.10008.5.1.4.1.1.88.33`) plus
Verification, and writes each received instance to
`data/received_sr/<StudyInstanceUID>/<SOPInstanceUID>.dcm` — grouped by exam,
so a study with several SRs keeps all of them while a re-sent instance
overwrites itself. `data/` is gitignored: received SRs contain patient data.
Files are created `0600` and the store/study directories `0700`, and can be
deleted after a retention period — see
[Received SRs: permissions and retention](#received-srs-permissions-and-retention).

**It does not parse the SR.** Reading measurement values out of a received
report is a separate, later task, gated on having a real ME8 export to
validate against — this service accepts and persists the raw file, nothing
more.

Statuses returned to the modality: `0x0000` on success, `0xC000` ("cannot
understand") if the dataset has no well-formed `StudyInstanceUID` /
`SOPInstanceUID` to file it under, `0xA700` ("out of resources") if the write
itself fails. The UIDs are validated as digits-and-dots before being used as
path components, so a malformed one can't escape `BRIDGE_STORE_DIR`.

Environment variables (all optional, shown with their defaults set in ./dicom_bridge/config.py):

- `BRIDGE_AE_TITLE` — AE title this SCP presents to callers (default `DOCDOPPLER`)
- `BRIDGE_PORT` — port to listen on (default `11112`)
- `BRIDGE_WORKLIST_URL` — the api-gateway worklist endpoint (default `http://localhost:3000/worklist`). Must use `localhost` or an IP address, never a machine name (the API refuses other `Host` values). When the API runs with HTTPS (`TLS_CERT_FILE`/`TLS_KEY_FILE`), `/worklist` is no longer on port 3000: point this at the loopback listener, `http://127.0.0.1:3080/worklist` (`WORKLIST_HTTP_PORT`)
- `BRIDGE_BIND_HOST` — interface both SCPs listen on (default `0.0.0.0`, i.e. all interfaces). Set this to the clinic machine's specific LAN IP once known, so the SCP isn't also reachable over other interfaces (e.g. a laptop's Wi-Fi or VPN).
- `BRIDGE_STORE_BIND_HOST` — listen address of the **storage** SCP only (default: whatever `BRIDGE_BIND_HOST` is). Only needed if the two SCPs must listen on different interfaces.
- `BRIDGE_REQUIRE_CALLED_AET` — set to `1` to reject associations that don't address this SCP by `BRIDGE_AE_TITLE`. Default off (any called AE title accepted).
- `BRIDGE_ALLOWED_CALLING_AETS` — comma-separated allowlist of AE titles permitted to associate (e.g. `mindray`). Default empty (any calling AE title accepted).
- `BRIDGE_ALLOWED_CALLING_IPS` — comma-separated allowlist of source addresses permitted to associate, as single IPs and/or CIDR ranges (e.g. `192.168.1.50` or `192.168.1.50,192.168.1.0/28`). Default empty (any address accepted). Checked in addition to the AE-title allowlist: a caller must pass both. A malformed entry stops the SCP at startup with a `ValueError` rather than being ignored. Added 2026-12-07, **not yet exercised against the real ME8** — see the note below.
- `BRIDGE_STATION_AET` — value returned as `ScheduledStationAETitle` in worklist items, so the Mindray recognizes steps scheduled for it. Defaults to `mindray` (confirmed on-site AE title, see `docs/dicom-worklist-bridge.md`).
- `BRIDGE_STORE_AE_TITLE` — AE title of the **storage** SCP (default `DOCDOPPLER-STORE`)
- `BRIDGE_STORE_PORT` — port the storage SCP listens on (default `11113`)
- `BRIDGE_STORE_DIR` — where received SRs are written (default `packages/dicom-bridge/data/received_sr`, resolved from the package directory rather than the process's cwd)
- `BRIDGE_SR_RETENTION_DAYS` — retention of received SR files, in days, read only by `python -m dicom_bridge.purge_sr` (not by `config.py`, so a typo cannot stop the SCPs). **Unset or empty (the default) = the purge is disabled.** Must be a positive whole number otherwise. Read the warning in [Received SRs: permissions and retention](#received-srs-permissions-and-retention) before setting it.
- `BRIDGE_LOG_LEVEL` — log verbosity for both SCPs (default `INFO`). Set `DEBUG` to get pynetdicom's full association negotiation — every presentation context the modality offered and whether it was accepted. That is the setting to use on-site when a transfer appears to do nothing. **`DEBUG` output contains patient identity** — see [Logs and patient identity](#logs-and-patient-identity).

`BRIDGE_BIND_HOST`, `BRIDGE_REQUIRE_CALLED_AET`,
`BRIDGE_ALLOWED_CALLING_AETS` and `BRIDGE_ALLOWED_CALLING_IPS` are shared by
both SCPs — same peer, same policy — and both SCPs print the same startup
warning while the AE-title allowlist is unset.

**Source-address allowlist (`BRIDGE_ALLOWED_CALLING_IPS`).** An AE title is
just a string the caller claims; the address it connects from is harder to
fake on the clinic LAN, so set this to the ME8's IP alongside
`BRIDGE_ALLOWED_CALLING_AETS=mindray`. Two things to know before turning it
on:

- The ME8's address must be stable (static, or a DHCP reservation). If it
  changes, every association is rejected until the variable is updated — the
  log line names the address it came from, see
  [Troubleshooting](#troubleshooting-i-sent-an-exam-and-nothing-happened).
- A disallowed address gets a proper DICOM rejection (A-ASSOCIATE-RJ,
  "no reason given"), not a dropped connection, so the calling AE title is
  known for the log line. pynetdicom has no built-in address filter; this is
  done from its `EVT_REQUESTED` hook (`dicom_bridge/access.py`). The TCP
  connection is therefore still accepted first — the allowlist is not a
  substitute for the firewall or for `BRIDGE_BIND_HOST`.

### Received SRs: permissions and retention

A received SR holds the patient's identity in clear and, until the parser
exists, nothing consumes it. Decision (roadmap B8, 2026-12-21): keep the raw
files, but private to the bridge's account and purged after a retention
period. The medical record is the report (the PDF and its `reports` row), not
the raw SR — the SR is working data.

**Permissions.** The storage SCP creates each file `0600` and the store root
and study directories `0700`, whatever the process umask. The modes are set
at creation (the file is written to a private temporary `.<name>.….part`
file, then renamed over the target), so there is no moment where the file is
readable by another account, and a re-sent instance ends up `0600` even if
the copy it replaces was not. Directories and files that **already exist**
keep their mode: at startup the storage SCP logs one warning with the number
of group/world-accessible directories and files under the store, and changes
nothing. Tighten them explicitly, once:

```bash
.venv/bin/python -m dicom_bridge.purge_sr --fix-permissions --dry-run   # counts only
.venv/bin/python -m dicom_bridge.purge_sr --fix-permissions
```

It sets directories to `0700` and regular files to `0600` under
`BRIDGE_STORE_DIR` (the root included), touches only entries that have a
group/world bit, and never follows a symbolic link. Run it as the account
that owns the files.

**Purge.**

```bash
BRIDGE_SR_RETENTION_DAYS=90 .venv/bin/python -m dicom_bridge.purge_sr --dry-run
BRIDGE_SR_RETENTION_DAYS=90 .venv/bin/python -m dicom_bridge.purge_sr
```

Deletes received SR files older than `BRIDGE_SR_RETENTION_DAYS`, then removes
the study directories it emptied. `--dry-run` lists what would go (study and
SOP instance UIDs, age in days) and deletes nothing.

> [!WARNING]
> **Enabling the purge deletes the existing sample SRs.** The four real ME8
> exports under `data/received_sr/` (2026-09-11 to 2026-11-28) are the only
> evidence the parser work has, and all but the most recent are already older
> than 90 days. The first run with a retention set removes every one that is
> past the period. **Before setting `BRIDGE_SR_RETENTION_DAYS`, copy the
> samples the parser still needs to another directory on the clinic machine**
> (outside `BRIDGE_STORE_DIR`, mode `0700`, never off the machine un-scrubbed
> — see [Sharing a sample SR outside the clinic](#sharing-a-sample-sr-outside-the-clinic)),
> and check with `--dry-run` first.
>
> This is why the purge is **disabled while the variable is unset**: the
> command then logs that nothing was done and exits `0`. Do not give it a
> default period.

- **Suggested value: `90` days. This is a working assumption, to be confirmed
  by the doctor** — not a legal or clinical retention rule.
- **Age is the file's modification time**, i.e. when the SCP received it —
  not the exam date inside the SR (the purge never opens a file). A re-sent
  instance is rewritten and so counts from the re-send. Copying or restoring
  files without preserving timestamps (`cp` without `-p`) resets their age.
- Scope: regular files named `<UID>.dcm`, directly inside `<UID>` directories,
  directly inside `BRIDGE_STORE_DIR`. Anything else — other file names,
  nested directories, symbolic links — is left alone and counted as "ignored"
  in the summary; a study directory that still holds such an entry is not
  removed. Leftover `.….part` files from a crash mid-write are in that
  category: delete them by hand.
- It refuses to run (exit `2`, nothing deleted) if the store root is `/`, a
  top-level directory, the home directory or one of its parents, not a
  directory, or **does not look like a store**: every entry directly inside
  the root must be a directory named by a UID. A stray file or folder at the
  top level therefore blocks the purge until it is moved out — deliberate:
  that is what a mis-set `BRIDGE_STORE_DIR` looks like. `--fix-permissions`
  applies the same checks.
- Logs one line per deleted file (UIDs only) and a summary line. Exit codes:
  `0` done, disabled, or store not created yet; `1` at least one deletion (or
  chmod) failed; `2` refused or invalid `BRIDGE_SR_RETENTION_DAYS`.
- Meant to be run daily by a timer (systemd unit under `deploy/`), as the
  same account as the storage SCP and with the same `BRIDGE_STORE_DIR`. Safe
  while the SCP is running.

### Logs and patient identity

At `INFO` and above the bridge logs **internal ids only** — PatientID,
AccessionNumber, Study/SOP Instance UIDs, AE titles, addresses, file paths
made of UIDs. Never a patient name or a birth date. What that takes:

- pynetdicom, left at its defaults, prints every incoming C-FIND *request*
  identifier at `INFO` — and the ME8's query holds a patient name as soon as
  the operator searches the worklist by name. `logging_setup.py` switches
  that off (`_config.LOG_REQUEST_IDENTIFIERS` / `LOG_RESPONSE_IDENTIFIERS`).
- pydicom quotes a malformed value in its "Invalid value for VR …" warning.
  So the worklist mapping validates the date of birth itself (a malformed one
  is sent empty, with a warning naming the PatientID), and the storage SCP
  reads the two UIDs it needs without triggering that validation.

`tests/test_log_hygiene.py` runs a C-FIND and a C-STORE with a fake identity
and fails if any of it reaches the log at `INFO`.

**`BRIDGE_LOG_LEVEL=DEBUG` is the exception, on purpose.** It turns the
identifier dumps back on — you get the ME8's full query and every worklist
item returned, i.e. **names, birth dates and sex of the day's patients** —
because that is what is needed when diagnosing a query on site, and
pynetdicom's other DEBUG output is not audited either. Treat a DEBUG log as
patient data: use it on site for the time of the diagnosis, do not redirect
it to a file that is kept, and do not paste or share it without scrubbing.
Go back to the default level afterwards.

`BRIDGE_BIND_HOST` and `BRIDGE_ALLOWED_CALLING_AETS` default to permissive,
which matters for both services: the worklist SCP hands out patient identity
data (name, DOB, sex) over C-FIND, and the storage SCP writes whatever it is
sent to disk. Set both explicitly before any real use (`BRIDGE_ALLOWED_CALLING_AETS=mindray`,
`BRIDGE_BIND_HOST=<bridge machine's LAN IP>`, both confirmed on-site, see
below), plus `BRIDGE_ALLOWED_CALLING_IPS=<ME8's IP>` once that has been tried
on site. While `BRIDGE_ALLOWED_CALLING_AETS` is unset, `main()` prints a
startup warning to make this state visible rather than silently discoverable
only by reading code.

**Local firewall:** inbound TCP on `BRIDGE_PORT` and `BRIDGE_STORE_PORT` must
be allowed, or the Mindray's association attempts are silently rejected
(`ICMP ... admin-prohibited`) even though the bridge is listening and
reachable via ping. On-site, `firewalld` runs with `wlan0` in the `public`
zone, which by default allows only `ssh` and `dhcpv6-client`. Symptoms, checks
and the permanent fix:
[Before running either SCP](#before-running-either-scp-open-the-firewall-ports).

## Local loopback smoke test (done 2026-08-26)

Confirmed the SCP itself works end-to-end against the real `patients` table,
without the Mindray unit — using this project's own `.venv` (which has
`pynetdicom`/`pydicom` installed, including their bundled `echoscu`/`findscu`
CLI tools, so no dcmtk install is needed for this kind of test):

```bash
# with api-gateway running (pnpm dev, localhost:3000) and 2 real patients
# in the DB (exam_date 2026-08-21 and 2026-08-25)
BRIDGE_ALLOWED_CALLING_AETS=mindray BRIDGE_BIND_HOST=127.0.0.1 \
  .venv/bin/python -m dicom_bridge.run &

.venv/bin/echoscu -aet mindray -aec DOCDOPPLER -v 127.0.0.1 11112
# I: Received Echo Response (Status: 0x0000 - Success)

.venv/bin/findscu -W -aet mindray -aec DOCDOPPLER -v \
  -k "ScheduledProcedureStepSequence[0].ScheduledProcedureStepStartDate=20260821" \
  127.0.0.1 11112
# returns Dupont^Jean (PatientID 1, DOB 19580312) — real DB row, Find SCP Result 0x0000
```

Also confirmed `BRIDGE_ALLOWED_CALLING_AETS` actually enforces: a C-ECHO
with `-aet SOME_RANDOM_AE` was rejected ("Calling AE title not recognised").
This validates the SCP's own logic (C-ECHO handler, C-FIND → `GET /worklist`
→ real SQLite row → DICOM dataset mapping, and the AE-title allowlist) but
**not** anything Mindray-specific — the checklist below, which needs the
real console, is still open.

## Troubleshooting: "I sent an exam and nothing happened"

Both SCPs log to the terminal (added 2026-09-11 — before that they were
silent, which made every failure look identical). Restart the SCP and read
what it prints; the four cases are distinguishable:

| What you see | What it means |
|---|---|
| *Nothing at all after the `listening on …` line* | The modality never reached this machine. Check the IP/port registered on the Mindray, that `BRIDGE_BIND_HOST` is the LAN IP (not `127.0.0.1`), and the firewall (`firewall-cmd --zone=public --list-ports` must include `11112/tcp` for the worklist and `11113/tcp` for storage — it resets on reboot unless made permanent, see [Before running either SCP](#before-running-either-scp-open-the-firewall-ports)). |
| `TCP connection opened from …` then `Association REJECTED from AE '…' at <ip> — <reason>` | One line per rejected caller, naming the AE title it presented, its address and why. `calling AE title not in BRIDGE_ALLOWED_CALLING_AETS`: add the title. `address not in BRIDGE_ALLOWED_CALLING_IPS`: the ME8's IP changed or was never listed — add the address shown. `called AE title is not ours`: fix the "Titre AE" of the service entry on the Mindray (only with `BRIDGE_REQUIRE_CALLED_AET=1`). |
| `… no presentation contexts accepted — it offered <uid>` | The association succeeded but the modality is sending a SOP class this SCP doesn't support. `1.2.840.10008.5.1.4.1.1.6.1` is Ultrasound Image Storage, i.e. it is pushing **images, not a Structured Report** — either export the SR specifically on the console, or widen the supported contexts in `run_store.py`. |
| `Stored SOP instance … to …` | It worked; the path in the line is the file. |

Restarting matters: a bridge process started before a code or config change
keeps running the old code, including the old AE title.

## Storage SCP on-site validation (in progress 2026-09-11)

- [x] Register `DOCDOPPLER-STORE` as a Storage service on the Mindray (Setup → DICOM/HL7 → Param. service DICOM), port `11113`
- [x] C-ECHO from the Mindray to the storage SCP succeeds — confirmed 2026-09-11: association from `192.168.1.196` as AE `mindray`, three Verification contexts accepted, released cleanly
- [x] Confirm the Mindray's calling AE title for **storage** is also `mindray` — yes, same as worklist, `BRIDGE_ALLOWED_CALLING_AETS=mindray` works
- [x] Diagnosed why "send exam" produced *no TCP connection at all*: the Stockage entry's **"Option stockage SR"** was set to `Pas stocker SR`, so no storage job was ever created. Set it to `Enr. seulement rapport structuré`. See below.
- [x] Confirm an SR actually arrives once that setting is changed and an exam is ended — **first real SR received 2026-09-11 22:34**, see below
- [x] Confirm the ME8 actually sends Comprehensive SR (`…88.33`) — yes, exactly that SOP class, negotiated on three presentation contexts
- [x] Keep the first real export: it is the fixture the (separate) parsing task needs — kept under `data/received_sr/` (gitignored, real patient data: do not commit it)

### What the ME8 actually sends (first real SR, 2026-09-11)

Comprehensive SR Storage, Implicit VR Little Endian, `Manufacturer MINDRAY /
ME8`, `ContentTemplateSequence` = **DCMR TID 5100**, root concept *Vascular
Ultrasound Procedure Report*. 45 content items: 3 CONTAINER, 16 NUM, 24 CODE,
1 PNAME, 1 DATE.

**It links back to our worklist entry.** The `StudyInstanceUID` carries
pydicom's UID root (`1.2.826.0.1.3680043.8.498.…`) — i.e. it is the UID
`mapping.py` generated and handed to the Mindray in the worklist response,
which the ME8 carried through into the SR. `PatientID` (`5`) and
`AccessionNumber` (`20260911-001`) likewise come straight back from the
worklist. So an incoming SR can be matched to its `patients` row by any of
those three, with no fuzzy name matching.

Shape of the content tree:

```
Subject Age
[Patient Characteristics] → Subject Age
[Findings]
  [Carotid Stenosis 1]
    Vessel lumen diameter, Residual Diameter,
    Vessel lumen cross-sectional area, Residual Area,
    Lumen Diameter Stenosis (%), Lumen Area Stenosis (%),
    Anterior-Posterior diameter, Trans diameter
```

Two things a parser will have to handle:

1. **Measurements appear twice** — once bare, once repeated with
   `Derivation = Mean` / `Selection Status = Mean value chosen` (or
   `Derivation = Calculated` / `User chosen value` for the % stenosis
   values). De-duplicate by concept, preferring the item that carries a
   Selection Status, or you will double-count every measurement.
2. **These are not the fields our report module uses.** The ME8 exports
   stenosis geometry (lumen/residual diameter and area, % stenosis, AP/trans
   diameter); `reports` stores IMT, ACI/ACC ratio, systolic pressures + IPS,
   and per-artery Spectre/VSM. Almost nothing lines up directly. Before
   building a parser, capture a **complete** real exam and check what it
   contains — this first sample was `CompletionFlag PARTIAL` from a test
   exam, so it is not proof of what a finished vascular study exports.

### Second real SR (2026-09-17): an exam with no measurements sends an empty SR

Received and stored correctly, same TID 5100 template, but its content tree
is almost empty:

```
Observer Type: Person / Role: Sonographer
Subject Class: Patient, Name, Birth Date, Sex, Age
[Patient Characteristics] → Subject Age, Subject Sex
[Image Library]
  IMAGE ref -> 1.2.840.10008.5.1.4.1.1.6.1 (Ultrasound Image Storage)
```

**There is no `[Findings]` container at all**, and the two NUM items are both
`Subject Age` — not clinical measurements. Compare the 2026-09-11 sample,
which had `[Findings] → [Carotid Stenosis 1]` with 16 NUM items.

The difference is what was done on the console, not how it was sent: if the
operator takes no measurements, the ME8 still produces and sends a valid SR,
just one carrying nothing but patient context and an image reference. A
parser must treat "no Findings container" as a normal, expected case rather
than a malformed file.

Note the `[Image Library]` entry references an **Ultrasound Image Storage**
instance (`…1.1.6.1`) that we never receive — `run_store.py` accepts SR only,
and the image is not sent to us at all under `Enr. seulement rapport
structuré`. The reference is therefore always dangling on our side. That is
fine for report import (we want the numbers, not the images), but anything
that tries to resolve those references will find nothing.

Both samples are `CompletionFlag PARTIAL`. **Still outstanding: one complete
exam with real measurements**, which remains the prerequisite for designing
the parser.

### Sharing a sample SR outside the clinic

Received SRs are patient data. Before one leaves this machine it must be
anonymised, and **a tag-by-tag scrub is not enough** — the first attempt
cleared the top-level tags and the SR content tree, and the identifiers still
survived in nested sequences:

| Where it hid | What leaked |
|---|---|
| `RequestAttributesSequence[0]/ScheduledProcedureStepID` | accession number |
| `RequestAttributesSequence[0]/RequestedProcedureID` | accession number |
| `ReferencedRequestSequence[0]/AccessionNumber` | accession number |
| `ReferencedRequestSequence[0]/StudyInstanceUID` | our worklist UID |
| `ContentSequence/…/ReferencedSOPSequence[0]/ReferencedSOPInstanceUID` | Mindray UID root (the Image Library's image reference) |

All of these come back to the worklist round trip: the ME8 echoes our
`AccessionNumber` and `StudyInstanceUID` into several places in the SR, not
just the top-level tags.

A second attempt then recursed and handled UIDs by VR, but still listed
*dates* by tag name — and missed `InstanceCreationDate` and
`PerformedProcedureStepStartDate`, both carrying the exam date. It printed
"safe to share" anyway, because its leak check only knew a fixed list of
strings. A check that only looks for what you already thought of will keep
telling you what you want to hear.

**Scrub recursively and by VR, not by tag name:** pseudonymise every element
whose VR is `UI` except the genuine class/syntax UIDs (`SOPClassUID`,
`ReferencedSOPClassUID`, `TransferSyntaxUID`, `ImplementationClassUID`);
replace every `DA`, `TM`, `DT` and `PN` element with a placeholder; and clear
named PHI tags at any depth as a backstop. Pseudonymise UIDs deterministically
(`2.25.<integer>` from a hash) so two SRs of the same study still share a
`StudyInstanceUID` afterwards — that grouping is part of what makes a sample
worth sharing.

Then **verify generically, not against a wordlist**. The working version
refuses to bless its output unless five checks pass: UIDs are well-formed;
the clinical content is byte-identical in container and measurement counts to
the source (proving the scrub removed identity and nothing else); same-study
grouping survived; no known identifier appears; and — the one that matters —
a sweep that fails on *any* date, time or person name that is not a
placeholder, whatever tag it sits in. The first two versions both passed their
own checks while still leaking.

The anonymiser now lives in the repo at `tools/scrub-sr/` (since 2026-12-07,
replacing the disposable scratchpad scripts): `scrub` and `verify` subcommands,
with the generic sweep and the content-unchanged comparison built in. It has
only ever run on synthetic datasets — its first run on a real SR must happen on
the clinic machine, and its README lists what the checks do not prove.

### Domain rules for the parser (confirmed 2026-09-17)

Established with the doctor, and checked against the three samples. These are
constraints on any future parser, not observations about one file:

**IMT — do not derive; read it from its own container.** The ME8 measures it
via a **2D B-mode workflow** (freeze a linear-array image → Measure → IMT →
side, near/far wall, location → ROI; the machine traces the interfaces).
**Confirmed exported into the TID 5100 SR on 2026-11-28** (software
`4.1.0(Rev41081)`): a dedicated `[Common Carotid Artery Intima Media
Thickness]` container carrying `Wall` + `Angle` modifiers and Maximum / Mean /
Minimum / Standard Deviation / ROI Length / Measure Length / Quality.Index.
Which of those values `reports.imt_*` should hold (the Mean is the usual
clinical figure) is the doctor's call, as is whether a low `Quality.Index`
should block an import. Only CCA far wall has been seen; Bulb/ICA/ECA IMT and
near wall are unseen. See the 2026-11-28 section below.

**ACI/ACC — derivable, with a segment caveat.** Mindray defines ICA/CCA as a
**PSV ratio**, using the **distal** CCA PS value. No explicit ratio concept is
exported — verified across all three samples, zero ICA/CCA-named concepts — so
it must be computed as `ICA PSV ÷ distal CCA PSV`. **A parser must check the
`Topographical Modifier` on the CCA container before computing it:** in the
2026-09-17 sample the CCA was measured `Mid-longitudinal`, not distal, so that
file's 1.02 is not a valid ACI/ACC ratio. Deriving blindly from whichever CCA
container exists would produce a plausible, wrong number in a medical report.

**Stenosis — never infer presence from a container.** On the ME8, "Stenosis D"
(from normal vs residual *diameter*) and "Stenosis A" (from *areas*) are
**calculation tools** in the vascular package. A stenosis container in the SR
reflects the operator having used a tool or the template's structure — it is
not a diagnosis. Their outputs are visible in our 2026-09-11 sample as
`Lumen Diameter Stenosis` (9.63 %) and `Lumen Area Stenosis` (98.76 %) —
values that are themselves nonsense, since that exam was an untrained test.
Require an explicit measured stenosis value or an explicit finding; never
treat the presence of `[Carotid Stenosis N]` as meaning stenosis.

### Third real SR (2026-09-17 21:11): a measured exam — what a parser gets

> [!WARNING]
> **This sample was produced by a non-specialist operator as a test**, on the
> **right carotid only**, with arbitrary traces rather than a clinical
> protocol. It is sound evidence for *structure* (containers, templates,
> duplication, laterality tagging) and worthless as evidence for *coverage* —
> a concept missing here may simply never have been measured. Every
> conclusion below is labelled accordingly.

Second SR **of the same study** as the 20:13 one (same `StudyInstanceUID`,
different `SOPInstanceUID`), so the study-directory layout kept both; a flat
`<StudyInstanceUID>.dcm` would have silently overwritten the first. A study
producing several SRs is normal, not an edge case.

`[Findings]` carries `Finding Site: Artery of neck` and **`Laterality:
Right`** — which here only reflects that the operator examined the right
carotid and nothing else. **Whether a bilateral exam yields one SR with two
`[Findings]` containers or two separate SRs is untested.** What *is*
established, from this SR and the 20:13 one sharing a study, is that a study
can contain several SRs, so a parser must read every SR under a study rather
than assuming one.

Seven vessel containers, each with a `Topographical Modifier`:

| Container | Modifier | Distinct concepts |
|---|---|---|
| Carotid Bulb | Unilateral | 8 |
| Internal Carotid Artery | Proximal | 8 |
| External Carotid Artery | Proximal | 8 |
| Common Carotid Artery | Mid-longitudinal | 18 |
| Vertebral Artery | Proximal | 8 |
| Subclavian Artery | Proximal | 8 |
| Carotid Stenosis 1 | Unilateral | 17 |

Measurements are velocity/haemodynamics: Peak Systolic Velocity, End
Diastolic Velocity, Minimum Diastolic Velocity, Resistivity Index, Pulsatility
Index, systolic/diastolic ratios, Peak and Mean Gradient, Acceleration and
Deceleration Time, Velocity Time Integral, Heart rate, Angle, and on CCA also
Acceleration Index and time-averaged velocities.

**The duplicate-pair rule holds universally here** — verified
programmatically across all 7 containers: every concept appears exactly twice,
once bare and once carrying `Derivation` + `Selection Status`, always with the
same value. Deduplicating on (container, concept) and keeping the item with a
Selection Status is safe for this sample.

#### The important negative: this does not fill our `reports` fields

- **IMT does not appear in this SR — but the operator never measured it.**
  *Settled 2026-11-28: it is exported once measured* — see the fourth SR
  below.
- **`aci_acc_ratio` is not a concept**, but is computable: ICA PSV ÷ CCA PSV
  (here 87.18 ÷ 85.83 = 1.02, from arbitrary test traces — the number is
  meaningless, only its derivability is the point). Whether the doctor's
  ACI/ACC ratio is defined as the PSV ratio needs confirming with him.
- Conversely the SR carries a great deal our schema has nowhere to store (RI,
  PI, gradients, VTI, per-vessel velocities). That direction *is* solid
  evidence — those concepts are present regardless of who measured them — so
  importing the SR would mean widening the report schema, not just filling
  existing fields. That is a product decision, not a parsing detail.

### Fourth real SR (2026-11-28): specialist exam, IMT confirmed

First SR produced by a **specialist operator** (not a test trace), started
from a worklist entry, so it carries our `StudyInstanceUID` / `PatientID` /
`AccessionNumber`. ME8 software `4.1.0(Rev41081) 2025/05/13`. Received on the
first send once the firewall was opened (runtime-only that day) and the storage
SCP was running — no setting needed changing. **Right side only**, by the
operator's choice, so the bilateral question is still open.

One SR, **two `[Findings]` containers**: `Artery of neck` / Right and `Artery
of Lower Extremity` / Right. So regions of one exam share one SR, split by
Finding Site — a parser must iterate every `[Findings]`, not just the first.

| Findings | Container | Modifier | Notes |
|---|---|---|---|
| neck | Common Carotid Artery | Mid-longitudinal | 18 concepts, measured **twice** (see below) |
| neck | Common Carotid Artery | Proximal | 18 concepts, PSV **−146.76** |
| neck | Vertebral Artery | Mid-longitudinal | 18 concepts, values identical to Proximal |
| neck | Vertebral Artery | Proximal | 18 concepts |
| neck | CCA Intima Media Thickness | Wall: Far Wall, Angle: 60° | 7 concepts × 5 |
| lower limb | Common Femoral Artery | Mid-longitudinal | 4 concepts, **all 0.00** |
| lower limb | Common Femoral Artery | Proximal | 18 concepts, PSV 87.50 |
| lower limb | Dorsalis Pedis Artery | Proximal | 4 concepts, **all 0.00** |

Not measured this time: **ICA, distal CCA, left side, abdominal aorta**. So
ACI/ACC is still not computable from a real sample, and no aorta SR exists yet.

What this sample changes for a parser:

- **The duplicate-*pair* rule is not universal — the general rule is "keep the
  item carrying `Selection Status`".** When the operator repeats a
  measurement, the container holds every raw value followed by one selected
  copy: CCA mid has PSV `114.03, 127.76, 127.76`; the IMT container has 4 raw
  values + 1 selected per concept. The selected one is `Most recent value
  chosen` — the **last** measurement, not an average or the max. Every concept
  in this file has exactly one selected item, so that rule held for all 8
  containers (checked programmatically).
- **IMT is in the SR.** Selected values: Maximum 1.30, **Mean 0.57**, Minimum
  0.17, SD 0.27 mm, ROI length 10.0 mm, Quality.Index 0.06 (raw values ranged
  0.06–0.30). The container has no own laterality — it inherits `Laterality`
  from its `[Findings]`.
- **Velocities can be negative** (CCA proximal PSV −146.76, vertebral −51.05):
  signed by flow direction relative to the probe. A parser must decide —
  with the doctor — whether to report the magnitude; it must not report a
  negative PSV as is.
- **0.00 means "not measured", not zero.** CFA mid and dorsalis pedis carry
  only 4 concepts (incl. `Peak Velocity`), all 0.00 — a placeholder from
  opening the measurement without taking it. A parser must drop these, not
  import a 0 cm/s artery. *Confirmed by the operator's account:* the exam was
  right carotid first, then the top of the leg (common femoral) only — the
  foot (dorsalis pedis) was never scanned, so a 0.00 container is not
  evidence that an artery was examined.
- **Identical values across two segments** (vertebral mid vs proximal) recur,
  as with `[Carotid Stenosis 1]` in the 2026-09-17 sample — most likely a
  trace assigned to two labels. Don't treat two containers as two independent
  measurements without checking.
- Lower-limb arteries come out as ordinary vessel containers with
  `Topographical Modifier`, the same shape as the carotid ones. They hold no
  pressures and therefore no IPS, as expected, and nothing that maps directly
  to the per-artery Spectre/VSM in `report_arteries`.

#### `[Carotid Stenosis 1]` looks like a duplicate of CCA — unresolved

All 17 concepts it shares with `[Common Carotid Artery]` hold **identical
values** (CCA merely adds Acceleration Index). Given the operator was testing
rather than examining a real stenosis, the most likely explanation is simply a
reused trace — so this says little about ME8 behaviour and should not be read
as one. Its items are tagged `Sten: Previous Stenosis`, which a parser could
use to discriminate. **Do not treat it as an independent lesion until a real
stenosis case, measured properly, confirms what the container means.**

### Root cause found (2026-09-11): "Option stockage SR" was "Pas stocker SR"

The Mindray's **Stockage** service entry has an **"Option stockage SR"**
setting with three values:

- `Pas stocker SR` — never send the SR. **This was the configured value**, and
  it is why triggering a send produced no TCP connection at all: no storage
  job was ever created, so nothing reached the network. C-ECHO kept working
  throughout because it is unaffected by this setting.
- `Joindre SR lors de l'enr. images` — send the SR *alongside* ultrasound
  images. Avoid: `run_store.py` accepts only Comprehensive SR Storage
  (`…88.33`), so the image transfers (`…1.1.6.1`) would be refused for want
  of a presentation context, and the console would likely mark the job
  failed. There is no PACS here, so nothing needs the images.
- `Enr. seulement rapport structuré` — send only the SR. **Use this one.**

Other settings on that entry, confirmed fine as-is: `Encapsulé PDF` and `KOS`
unchecked (we want the real SR, not a PDF wrapper or key-object selection),
`Nom stratégie` empty, `Autoriser clips` checked, TLS unchecked.

The exam must be **ended** before a send fires; an in-progress exam exports
nothing.

### Symptom history: sending an exam did nothing (resolved by the above)

C-ECHO from the Mindray reaches the storage SCP, but triggering a send on a
finished exam produces no connection attempt whatsoever — nothing in the SCP
log, nothing in `tcpdump`. Since C-ECHO from the same service entry arrives,
the destination itself is configured correctly; the ME8 simply isn't
dispatching the job. Candidates to check on the console, none yet confirmed:

- The DICOM task/queue manager ("gestion des tâches") — does the send even
  get queued, does it show as pending/failed, and what destination does it
  name? A job failing in the queue never touches the network.
- The service entry's **"Défaut"** flag — long-standing unknown (it could not
  be toggled during the 2026-09-01 visit). A send may only use the
  default-flagged storage destination, regardless of which entry was
  echo-tested.
- Whether the exam must be formally *ended* before it can be sent, and
  whether an SR export exists as a distinct action from sending images.
- Whether the send targets a different port/host entirely: capture with
  `sudo tcpdump -n -i wlan0 host <mindray IP> and tcp` (no port filter) to
  catch an attempt on e.g. the DICOM default port 104.

## Worklist SCP on-site validation (done 2026-09-01)

- [x] C-ECHO from the Mindray console succeeds against this SCP
- [x] C-FIND (Patient → Worklist) from the Mindray console returns a test patient
- [x] "Démarrer exam" (start exam) succeeds on a worklist item pulled from this SCP — required adding `StudyInstanceUID` to the returned dataset (see "Worklist query behavior" in `docs/dicom-worklist-bridge.md`); Mindray rejected the exam start with "IDU d'instance d'étude incorrecte" until this was added
- [x] Confirm whether Mindray requires a specific AE title from this SCP: yes — the Worklist service entry has its own "Titre AE" field (set to `DOCDOPPLER`, matching `BRIDGE_AE_TITLE`); `BRIDGE_REQUIRE_CALLED_AET` was left off (default) and this still worked, so it's unconfirmed whether the Mindray actually enforces this or just presents it
- [x] Confirm the Mindray's calling AE title for worklist queries: `mindray`, matches the assumption — `BRIDGE_ALLOWED_CALLING_AETS=mindray` works as configured
- [x] Set `BRIDGE_BIND_HOST` to the bridge machine's actual LAN IP — confirmed working with a real (DHCP-assigned) address, not just loopback
- [ ] Purpose of "Param. service DICOM" / "Déf stratégie DICOM" buttons — still unconfirmed, not blocking
- [ ] The Worklist entry's "Défaut" (default) flag could not be toggled during this session (grayed out/unclear why) — turned out to be irrelevant to the actual failures (both were the firewall, then the missing StudyInstanceUID), but the flag's real purpose is still unknown
- [ ] Mindray system log export — attempted 2026-09-01, not found under Setup → DICOM/HL7 or the obvious System menus during this visit; may require a service/engineer-level login rather than the standard clinical user account. Not captured this session, not a blocker.
