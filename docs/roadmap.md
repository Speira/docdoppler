# DocDoppler — Roadmap

Status date: 2026-12-02. Single source of truth for what remains before the app
is used on real patients, and for how it could reach other practices afterwards.

Merges the compliance & hardening roadmap of 2026-10-10 (previously kept outside
the repo as `../compliance-roadmap-docdoppler.md`) with the production-readiness
plan of 2026-12-02. Task ids from the October document are kept in the "Was"
column so older notes still resolve.

> Legal/regulatory statements are engineering working assumptions, tagged
> [Certain] / [Likely] / [Guessing]. None is legal advice. Every item owned by
> **PRO** needs a qualified human (regulatory consultant, lawyer, DPO-type
> advisor, the practice's insurer) and cannot be closed by code.

## Decisions on record (2026-12-02)

- **Focus is one doctor, one practice.** Nothing multi-site is built until gate G5.
- **The doctor verifies every result before a report is issued.** Agreed between
  JL and the doctor. This is necessary but does not by itself settle the
  medical-device question (see Stage 1, track D) — qualification depends on the
  software's intended purpose, not on who validates the output. [Likely]
- **Market validation runs in the next three months** (to about 2026-03-01):
  interviews with other vascular practices, and a conversation with a Mindray
  seller JL has a contact for.
- **The doctor pays for the work.** Price to be negotiated later.
- **v1 scope = intake + worklist + report PDF.** SR import is v1.1 (Stage 2).

## Decisions on record (2026-12-21)

- **Frontend serving:** SPA mode, served by Express, API under `/api`, relative
  base URL in the frontend (closes the A5 fork).
- **Machines:** secretary and doctor use **two computers on the LAN** (open
  question 6) — the API binds to the clinic LAN address, and sessions (B1) are
  per-browser cookies.
- **Raw SR files (B8):** kept, with restricted permissions and a purge. Purge
  period: see B8 — it stays **off until set at install**, because the only real
  samples the parser work depends on are older than any sensible period.
- **Ground rules** copied into `CLAUDE.md` (A0 done).
- **Patient deletion (F1):** replaced by an archive that keeps every report.
- "Dupont^Jean" in the bridge README is fake data.

## Owners

`CC` Claude Code · `JL` Jean-Luc · `DR` the doctor · `PRO` external professional

## Urgent

The Mindray ME8's vascular SR option is on a 90-day trial that started
2026-09-11, so it ends around **2026-12-10**. Before then, either run the
on-site capture in `packages/dicom-bridge/checklist.md` or decide on the licence
(task D5). Losing the trial without the capture blocks Stage 2.

## Ground rules for Claude Code

Copied into `CLAUDE.md` on 2026-12-21 (task A0).

1. **No real patient data outside the clinic machine.** Never read, print, paste
   or commit real SR files, PDFs, DB rows, logs with identities, or screenshots
   of the Mindray with patient data. Work only on synthetic/anonymised fixtures.
2. **Local-only stays.** No cloud calls, telemetry, remote error reporting, CDN
   fonts/scripts at runtime, or hosted backup. Introducing any of these = stop
   and ask (it would trigger HDS and change the legal role). [Likely]
3. **Nothing in the software interprets clinical data on its own authority.**
   Calculations/labels are suggestions the doctor can edit and must validate.
4. **No real patient use until gate G3 is signed off.**
5. Every task that touches personal data updates `docs/compliance/data-inventory.md`.
6. Ask before: a new dependency that does network I/O, a new stored field
   containing personal data, a new log line containing identity.

---

## Stage 1 — Production-ready for this doctor

Starting point (repo state 2026-12-02): the API has only a `tsx watch` dev
script and listens on port 3000 on every interface; no authentication, no audit
log, no backups, no service units, no CI. Firewall openings for 11112/11113 are
runtime-only.

### Progress (2026-12-21, branch `feat/production-readiness`)

Nothing below has been checked in a running browser, installed as a service, or
tried against the ME8 unless stated.

| Task | State | What is left |
|---|---|---|
| A0 | Done — ground rules in `CLAUDE.md` | — |
| A4 | Built, 31 tests on synthetic data (`tools/scrub-sr/`) | First run on a real SR, on the clinic machine. Decide whether in-tree `Subject Age` / `Subject Sex` may stay in a shared sample |
| A5 | Done: `pnpm build && pnpm start` serves the SPA and the API (under `/api`) from one process; `HOST`/`PORT`/`DATA_DIR`/`DB_PATH`/`STATIC_DIR` | Hand check in a browser from the second computer (hard reload on deep URLs, redirects, PDF links) |
| A6 | Units, env examples, permanent firewall procedure in `deploy/systemd/` — statically verified only | First real install; fill the placeholders; DHCP reservations for laptop, second PC and ME8; open the API port to the second PC only while there is no auth |
| A9 | `deploy/README.md` (update, rollback) | Choose git vs archive as the update channel |
| B3 | Bind address, CORS removed, JSON 404 for unknown `/api/*` | Auth rate limit, security headers, error handler (with B1) |
| B4 | Bridge half done, with a test | API half — with B2. `DEBUG` still prints identities by design; units pin `INFO` |
| B5 | Source-IP allowlist, `BRIDGE_STORE_BIND_HOST`, rejection log line — loopback-tested only | On-site validation (in `packages/dicom-bridge/checklist.md`); topology in `docs/architecture.md` |
| B6 | Scripts + 37-check test in `deploy/backup/` (GnuPG) | Key custody, disk rotation, failure alerting, one restore of a real backup with the real key |
| B8 | Received SRs written 0600/0700; opt-in purge `python -m dicom_bridge.purge_sr` (`BRIDGE_SR_RETENTION_DAYS`, unset = off) + daily timer | On the clinic machine: `--fix-permissions` once; copy the parser's samples out before enabling the purge; confirm the period with the doctor (90 days suggested) |
| C1 | French draft in `docs/compliance/intended-purpose.md` | Not signable until F3 is closed; doctor review |
| C2 | `docs/compliance/feature-classification.md` | Keep in step with C3/F3/F4 |
| D7 | `docs/compliance/data-inventory.md` drafted | Legal-basis column (practice/PRO); doctor review |
| F1 | Done: delete replaced by archive/restore; `BEFORE DELETE` triggers refuse any delete on patients, risk factors, reports, artery rows; archived patients are read-only and absent from the worklist | Hand check of the archive screens. Removing a test patient by hand now needs the triggers dropped first (API README) |
| F5 | Done: pressures must be > 0 and ≤ 400 mmHg (API and form); `computeIps` never returns Infinity/NaN | — |
| F7 | Open | Decide what happens to a patient's raw SRs on archive (today: nothing; the purge removes them by age) |
| F8 | Done (README warning, units pin `INFO`) | — |

Next: B1 accounts and roles, B2 audit log (hook ready in `changeArchiveState`),
C3/C4/F2/F3 validation step with a frozen PDF. Then F4, F6, F9 need the doctor.

### Track A — Containment and install

| # | Was | Task | Owner | Done when |
|---|---|---|---|---|
| A0 | 0.1 | Copy the ground rules above into `CLAUDE.md` | CC | Merged |
| A1 | 0.2 | Audit what real/identifying data already left the clinic machine (SR dumps, Mindray photos in the Claude project, logs pasted into AI tools). Dated list | JL | `docs/compliance/incidents.md` exists, no patient names in it |
| A2 | 0.3 | Remove from the Claude project any image showing patient identity; replace with redacted ones | JL | Verified by eye, file by file |
| A3 | 0.4 | Tell the doctor what was shared; he decides on notification (mostly his own test data — confirm) | JL / DR | Decision logged |
| A4 | 0.5 | Promote the SR anonymiser into the repo as `tools/scrub-sr/` with tests (VR-based scrub, the five generic checks incl. any-date/time/name sweep, content-unchanged comparison) | CC | Tests cover nested identifiers, dates by VR, deterministic UID pseudonymisation |
| A5 | new | Production build and start: compiled API that also serves the built frontend; one documented start command; fixed data directory outside the source tree | CC | `pnpm build` + start works from a clean checkout; README updated |
| A6 | 0.7 | API and both bridges as systemd units under a restricted user, restart on failure and on boot; firewall rules for 11112/11113 persisted (`--permanent` or a dedicated zone for the clinic interface) | CC + JL | Survives a reboot |
| A7 | 0.6 | Full-disk encryption on the clinic laptop; screen lock; separate OS user for the doctor/secretary session | JL | Verified |
| A8 | 0.8 | Delete `../template/` (dead POC) and strike the `MI_ARTERIES_WITH_VSM` line | CC | Merged |
| A9 | new | Install and update procedure written down (how a new version reaches the clinic machine, how to roll back) | CC + JL | One page in `docs/` |

### Track B — Security baseline (code)

| # | Was | Task | Owner | Done when |
|---|---|---|---|---|
| B1 | 2.1 | **Authentication + roles**: `secretary` (patients, worklist, send/print) and `doctor` (reports, everything). Local accounts, argon2/scrypt hashing, lockout, session timeout. Remove the "no auth for MVP" rule from `CLAUDE.md` | CC | Role matrix tested; secretary cannot edit reports |
| B2 | 2.2 | **Audit log**: append-only table (who, when, action, patient id, no clinical content). Reads of patient/report, creates, edits, PDF generation, exports, logins, failed logins | CC | Tests; no identity in free-text fields |
| B3 | 2.3 | API hardening: bind to localhost or the clinic interface only, strict CORS, rate limit on auth, security headers, no stack traces to the client | CC | Checklist in the API README |
| B4 | 2.4 | **Log hygiene**: bridge and API logs never contain names or birth dates; internal ids only | CC | A test greps log output for fixture identities |
| B5 | 2.5 | **DICOM exposure**: AE-title allowlist exists; add source-IP allowlist, bind to the single clinic interface, log rejected calling AETs. Evaluate a dedicated Mindray↔laptop link or separate SSID/VLAN (recommended); TLS only if the ME8 supports it (unverified) | CC + JL | Topology documented in `docs/architecture.md` |
| B6 | 2.6 | **Backups**: scheduled encrypted (age/gpg) backup of SQLite + PDFs to a separate physical device; documented restore | CC + JL | One restore performed and verified |
| B7 | 2.7 | **Retention**: documented period (confirm with DR/PRO; common medical-record practice ≈ 20 years from last visit [Likely]); no hard-delete endpoint for reports; correction, not deletion | CC | Config + docs |
| B8 | 2.8 | **SR minimisation**: `data/received_sr/` holds identities in clear and has no current use. Either stop persisting raw SR until the parser exists, or restrict permissions (0600, dedicated user) and purge after N days | CC | Option chosen and tested |
| B9 | 2.9 | Dependency hygiene: `pnpm audit`, no unused heavy deps (GraphQL/Apollo removal — verify), pinned versions | CC | Script or CI |
| B10 | 2.10 | Patient-data export for access requests (one patient → JSON + PDFs) and a rectification flow | CC | Endpoint or CLI + test |

### Track C — Explicit doctor validation

Puts the 2026-12-02 decision into the product and on paper.

| # | Was | Task | Owner | Done when |
|---|---|---|---|---|
| C1 | 1.1 | `docs/compliance/intended-purpose.md`: what the software is for and explicitly **not** for (documentation/reporting tool; not diagnostic; the doctor validates everything) | JL + CC draft | Reviewed and signed by DR |
| C2 | 1.2 | `docs/compliance/feature-classification.md` — one row per computed/derived output: IPS, aorta "(Normal)" band, Flux derivation, ACI/ACC ratio, any SR-derived value. Columns: input, output, who sees it, can the doctor override, clinical decision it could influence | CC | Table complete |
| C3 | 1.4 | "Suggestion-only" defaults: computed values/labels visibly marked "calculé", editable, never overwriting doctor input, stored with provenance (`source: computed \| entered \| imported`). Feature flags to disable the aorta band and the Flux auto-label | CC | Flags exist; defaults decided with DR |
| C4 | new | Doctor validation step: a report is a draft until the doctor marks it "validé"; only a validated report produces the final PDF; the validation is in the audit log | CC | Tested; secretary cannot validate |

### Track F — Findings from the 2026-12-07 code review

Found while drafting `docs/compliance/feature-classification.md` and
`data-inventory.md`; details and code references are in those two files.

| # | Finding | Task | Owner | Done when |
|---|---|---|---|---|
| F1 | `DELETE /patients/:id` hard-deletes the patient and cascades to every report, artery row and risk-factor entry — no trace, no undo. Contradicts B7; the API README wrongly says there is no delete endpoint | Replace with archive/soft-delete (doctor only, audited), or remove; fix the README | CC, decision DR | No route can destroy a report |
| F2 | PDFs are not stored: each download is regenerated from the report plus the *current* patient identity, latest risk factors and current clinic settings. An issued report can silently change and no copy of what was issued exists | Freeze the issued PDF (or a snapshot of its inputs) at validation time (C4) | CC | Re-downloading a validated report returns identical content after identity/settings edits |
| F3 | IPS, aorta band, Flux clause and the fixed "Repères" notes cannot be overridden; the aorta band and Flux are only visible in the PDF, after the append-only report is saved | Covered by C3 — add a preview of every computed label in the form before saving, and make Repères switchable | CC, defaults DR | Doctor sees and can change each computed value before validating |
| F4 | Printed aorta note says "ectasie 25 à 29 mm, anévrisme > 30 mm"; the code labels 29–30 as Ectasie and exactly 30 as Anévrisme | Doctor states the intended boundaries; note and code made to agree | DR, then CC | Note text and `classifyAorteDiameter` match |
| F5 | `computeIps` has no guard for a zero denominator and the API has no range check on pressures | Server-side validation; no IPS when either arm pressure is 0 | CC | Tests |
| F6 | Raw pressures are stored but not printed, so a PDF reader cannot recheck the IPS | Ask the doctor whether to print them | DR | Decision logged |
| F7 | Received SR files are not removed or linked when a patient is deleted/archived | Fold into B8 | CC | Covered by B8's chosen option |
| F8 | Bridge at `BRIDGE_LOG_LEVEL=DEBUG` logs full worklist datasets (name, birth date, risk factors) via pynetdicom; the README recommends DEBUG for on-site troubleshooting | Documented caveat + DEBUG never used with real patients (part of B4) | CC | README warning; service unit pins INFO |
| F9 | Patient name appears in the PDF file name and title metadata | Decide whether that is wanted | DR | Decision logged |

### Track D — Regulatory, GDPR, contracts

| # | Was | Task | Owner | Done when |
|---|---|---|---|---|
| D1 | 1.3 | Written regulatory opinion: medical device or not (MDR 2017/745, Rule 11), given C1 and C2. Not blocking for this one doctor in practice, but **required before any second practice** — get it during the three-month validation window. The in-house exemption (art. 5(5)) targets health institutions and is a weak fit for a solo practice with an external developer [Likely] | PRO | Opinion on file → G1 |
| D2 | 1.5 | If the opinion says device: stop and re-plan (QMS, risk management, clinical evaluation, CE marking), or cut the offending features | JL | Decision logged |
| D3 | 4.2 | Written agreement with the doctor: scope, price, supervised access, validation of every report by the doctor, limitation of liability, support, data return/exit | JL + DR (+ PRO) | Signed |
| D4 | 4.1 | Professional liability (RC Pro) covering software publishing + health data; read the exclusions | JL | Policy wording checked |
| D5 | 4.3 | Mindray ME8 licence/terms for DICOM SR export and the vascular SR option — trial ends ≈ 2026-12-10 | JL + DR | Decision logged |
| D6 | 3.1 | Roles memo: practice/doctor = controller; Telek-Software = software vendor, sub-processor only if it ever accesses data (on-site debugging, remote support, backups). On-site access rule: supervised, no copying off premises | JL + PRO | Signed by DR |
| D7 | 3.2 | `docs/compliance/data-inventory.md` (identity, risk factors, reports, pressures/IPS, PDFs, raw SR, logs, backups; purpose, legal basis, retention, access) | CC draft | Reviewed by DR |
| D8 | 3.3 | Registre des traitements (art. 30) — mandatory; the <250-employee exemption does not apply to regular health-data processing [Certain]. Extend the practice's existing one if any | DR + JL | In the practice's register |
| D9 | 3.4 | Patient information notice covering this processing | DR + PRO | Posted |
| D10 | 3.5 | Breach procedure, one page: who decides, 72 h CNIL deadline, internal log | JL + DR | Printed in the practice |
| D11 | 3.6 | DPIA decision: [Likely] not mandatory for a single practitioner; write a short justification, or do a light one | JL + PRO | `docs/compliance/dpia-decision.md` |
| D12 | 3.7 | Rights procedure (access, rectification, limits on erasure because of retention duties, objection) | JL + DR | One page |
| D13 | 3.8 | Document the secretary's delegated Mailiz/MSSanté access and medical-secrecy duties (L1110-4 CSP) under the doctor's authority | DR | In the practice's internal rules |
| D14 | 3.9 | DPO: [Likely] not required for a solo practice; note the reasoning | JL | In the D6 memo |

### Track E — Pilot and go-live

| # | Task | Owner | Done when |
|---|---|---|---|
| E1 | Dry run on the clinic machine with synthetic patients: intake → worklist on the ME8 → report → validated PDF → backup → restore | JL + CC | Each step ticked on site |
| E2 | Two weeks in parallel with the doctor's current method, real patients (needs G3) | DR + JL | Doctor's issues list closed or scheduled |
| E3 | Go-live: the old method is dropped; support arrangement per D3 is in force | DR | Doctor's decision logged |

### Suggested order

1. A0, then D5 and the SR capture visit (deadline ≈ 2026-12-10).
2. A5, A6, B3, B6 — the app runs as a real install and is backed up.
3. B1, B2, B4, C3, C4 — accounts, audit, validation step.
4. B5, B7, B8, B9, B10, A4, A8, A9.
5. In parallel throughout, JL/DR: A1–A3, A7, C1, D3, D4, D6–D14.
6. E1, then G3, then E2 and E3.

---

## Stage 2 — SR import (v1.1)

Only after G2. Blocked on the on-site capture; rules are in
`packages/dicom-bridge/README.md`.

1. Parser built per the confirmed domain rules (keep the item with `Selection
   Status`; ACI/ACC only from the *distal* CCA; never infer stenosis from a
   container; signed velocities; 0.00 = not measured).
2. Imported values are **proposals**, stored with `source: imported`, shown for
   the doctor to accept; no silent prefill into the final report.
3. Patient↔SR matching uses our own `StudyInstanceUID` / `PatientID` /
   `AccessionNumber`; no fuzzy matching on names without confirmation.
4. Schema widening (RI, PI, gradients, VTI) only after C2 is updated.
5. Still needed as ground truth: one properly performed bilateral specialist
   exam with ICA and distal CCA measured, plus an aorta exam (no aorta SR has
   ever been seen).
6. Raw SR retention follows B8.

---

## Stage 3 — Reaching other practices

Do **not** build multi-tenant or multi-site features yet. The three-month
validation window (to ≈ 2026-03-01) produces the evidence; G5 is the decision.

### Validation work (JL)

| # | Task | Done when |
|---|---|---|
| V1 | Interview 5–10 other vascular practices: what they pay today for reporting, which scanners they run, what they would pay for worklist + report | Notes per practice in `docs/compliance/generalisation-assessment.md` |
| V2 | Mindray seller conversation: would they bundle, resell, or only refer? Which models share the ME8's worklist/SR behaviour? | Outcome logged |
| V3 | D1 opinion obtained, with a PRO quote for the one-off regulatory cost and yearly maintenance if the answer is "device" | Quote on file |

### Options, in order of increasing cost and risk

| Option | What is sold | Main cost |
|---|---|---|
| **A. Mindray reseller channel** | Bridge + reporting, installed alongside scanners the seller places | Installer, per-site setup, support |
| **B. Integration services** | Worklist/SR connection for practices that keep their own software | Low — time is sold, not a product |
| **C. Packaged product for vascular practices** | The full app, local install | Regulatory opinion, signed installer, updates, per-site contracts |
| **D. Partner with a certified vendor** | The DICOM module inside their product | Negotiation; margin given up |

Also possible: open-source the DICOM bridge alone and sell the integration work.

Recommended: A and B first. They use what exists, the seller contact is the
natural route, and they show whether C is worth its regulatory cost.

### Questions the assessment must answer

| Question | Why it matters |
|---|---|
| Is the product a medical device once sold to others? | [Likely] Selling makes you the *manufacturer*: ISO 13485 QMS, IEC 62304 lifecycle, ISO 14971 risk management, clinical evaluation, CE marking, vigilance. Largest cost driver. Consider keeping it strictly "reporting/documentation" if the PRO opinion allows |
| Hosted offer? | Triggers HDS-certified hosting [Certain if hosting for others]; local install stays out |
| French ecosystem requirements | DMP/Mon espace santé, INS, Pro Santé Connect, MSSanté, Ségur referencing, LAP certification — only if positioned as practice software |
| Support model | Remote access = sub-processor duties (art. 28 DPA with each practice) |
| Insurance & liability | Per-customer exposure, contract template |
| Packaging | Installer, auto-update, signed releases, per-site backup setup |
| Scanner coverage | SR output probably differs by vendor and model; each one is new parser work |
| Market | Number of vascular echo-Doppler practices on Mindray/other scanners; willingness to pay vs compliance cost |

Decision rule: continue only if expected revenue over about three years clearly
exceeds the **one-off regulatory cost + yearly maintenance** quoted by the PRO.
Get the quote before writing any multi-site code.

---

## Gates

- **G1 — Regulatory:** written MDR opinion on file (D1), *or* features reduced
  to what the doctor and the PRO agree is outside scope. Required before any
  second practice.
- **G2 — Security baseline:** tracks A and B (B1–B8 at least) done and tested;
  backup restored once.
- **G3 — First real patient:** G2 + track C + D3, D4, D6–D12 done; the doctor
  has signed the intended-purpose statement; patient notice posted. The October
  roadmap also required G1 here; as of 2026-12-02 the working position is that
  the signed intended purpose (C1) and the validation step (C4) stand in for it
  for this one doctor, with D1 still to be obtained — JL to confirm.
- **G4 — SR import in clinical use:** Stage 2 complete + ground-truth exam
  reviewed by the doctor.
- **G5 — Generalisation go/no-go:** V1–V3 done, assessment written, PRO cost
  quote on file.

## Open questions

1. Does the doctor already use any patient software, and does the practice
   already have a registre and a patient notice? — blocks D8, D9
2. Does the doctor need the IPS / aorta-band / Flux labels, or would
   display-only values do? — blocks C3
3. Which retention period does the doctor apply today? — blocks B7
4. Dedicated link vs shared Bbox WiFi for the Mindray? — blocks B5
5. Real patient data already shared outside the clinic: what exactly? — blocks A1, A3
6. Do secretary and doctor use the same machine or two machines on the LAN? —
   decides the bind address in B3 and the session model in B1
7. Does G3 wait for the written MDR opinion (G1), or not? — see G3
