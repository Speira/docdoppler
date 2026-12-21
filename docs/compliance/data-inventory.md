# Personal-data inventory

Status: draft, 2026-12-07; accounts/sessions/audit-log rows added 2026-12-21. Roadmap task D7 (`docs/roadmap.md`), to be reviewed
by the doctor. Per the roadmap's ground rule 5, any task that touches personal
data updates this file.

How this was written: from the code and the schema only
(`packages/api-gateway/src`, `packages/dicom-bridge/dicom_bridge`,
`packages/client-secretary/src`). No data directory, database, received file or
log was opened. Where the code does not settle a point it says "not
determined".

The **Legal basis** column is deliberately empty: it is to be completed by the
practice with its professional adviser (roadmap owner `PRO`). Nothing in this
document is a legal conclusion.

## State of the code this describes

Commit `35c32d4` plus the uncommitted working tree of 2026-12-07. One thing was
changing while this was written and affects the "who can access" column:

- **Committed code:** the API starts with `listen(3000)` and no host, i.e. on
  every network interface.
- **Uncommitted change seen in the working tree** (`packages/api-gateway/src/config.ts`,
  `server.ts`): the listening address comes from `HOST`, defaulting to
  `127.0.0.1`; the database location from `DB_PATH` or `DATA_DIR`.

Re-check this section once that work is merged.

Facts common to every row stored in SQLite:

- One SQLite file, default `packages/api-gateway/data/docdoppler.sqlite3`
  (inside the source tree, git-ignored), or wherever `DB_PATH` / `DATA_DIR`
  points. Opened with `better-sqlite3`; the code applies no encryption and sets
  no file permissions. SQLite may create a journal file next to it.
- The API has **no authentication** and no roles. Every route is open to
  anyone who can reach the port. CORS allows any origin (`app.ts`).
- There is no audit log: nothing records who read or changed what.
- "Who can access it today" therefore means: any person or program that can
  reach the API port, plus any operating-system account able to read the file.
  File permissions and disk encryption on the clinic machine: not determined
  (not set by the code).

## Update 2026-12-21 — accounts, roles, audit log (roadmap B1–B4)

Written from the code of branch `feat/production-readiness` (working tree,
`packages/api-gateway/src/auth`, `src/audit`, `src/security`, `src/routes`).
It **supersedes** the three "facts common to every row" above that say the API
has no authentication, no roles and no audit log, and the "anyone reaching the
API" wording in the "Who can access it today" column of rows 1–5 and 7:

- Every `/api` route except sign-in requires a session (cookie obtained with a
  user name and password). "Anyone reaching the API" now reads **"a signed-in
  staff account"**: both roles (`secretary`, `doctor`) can list and read
  patients, risk factors, report lists and PDFs and read the clinic settings,
  and can create/edit/archive/restore patients and add risk-factor entries;
  **only the doctor** can create a report or change the clinic settings. The
  full table is in `packages/api-gateway/README.md`, "Role matrix".
- A signed-in secretary can therefore read every report PDF. Report ids are
  still sequential, but a PDF can no longer be fetched without a session.
- `GET /worklist` (row 7's HTTP leg) is answered without a session **only to
  a caller on the clinic machine itself** (loopback or one of the machine's own
  addresses); from any other machine it is refused. `GET /api/worklist` needs a
  session. The DICOM leg (port 11112) is unchanged by this work.
- CORS: the API sends no CORS header (already the case since the frontend is
  served by the API).
- Every read of a patient file, report list or PDF, every change, every
  sign-in and every refusal is recorded in the audit log (row 13).
- Still true: anyone with an operating-system account able to read the SQLite
  file bypasses all of this; the code applies no encryption to the file.

New rows 11–13 below. Row 8 (API logs) is rewritten.

## Update 2026-12-21 — report validation and stored PDFs (roadmap C3, C4, F2)

Written from the working tree of branch `feat/production-readiness`
(`packages/api-gateway/src/db`, `src/routes/reports.ts`, `src/pdf`). It
**supersedes** row 4's "not stored by the application" and adds row 14.

- **New stored personal data: the PDF of each validated report** (row 14). It
  holds everything printed on the report — patient identity, date of birth,
  risk factors, measurements, findings, conclusion, the doctor's letterhead.
  Approved as an addition under ground rule 6 of the roadmap.
- New fields on a report (row 3): its state (`draft` / `validated`), date and
  time of validation, the validating account's id and its name as it was then,
  date of last save, a revision counter, and for IPS, aorta band and Flux
  whether the value was computed or entered. The validator's name is personal
  data about a staff member, of the same kind as the audit log's (row 13).
- A draft is readable in full by the doctor only (the draft itself and its
  watermarked preview). The secretary sees that a draft exists (list chip,
  history line with its exam date) but cannot open it; she can open the PDF of
  a validated report.
- New audit actions (row 13): draft read, draft saved, draft preview generated,
  report validated — each with the patient and report ids, never the content.
- No log line was added that contains identity or report content.

## Inventory

| # | What | Where exactly | Who can access it today | Purpose | Retention as implemented | Legal basis | Notes |
|---|---|---|---|---|---|---|---|
| 1 | **Patient identity**: first name, last name, date of birth, sex, exam date, accession number, created/updated timestamps, archive date (`archived_at`, empty while active) | Table `patients` | Anyone reaching the API: `GET /patients` returns every active patient and `GET /patients?archived=true` every archived one; `GET /patients/:id`; `PATCH`; `POST …/archive` and `POST …/restore`. Secretary and doctor through the UI (no distinction between them) | Intake; identifying the patient on the scanner worklist and on the report | **None — kept indefinitely.** Since 2026-12-21 a patient can no longer be deleted: there is no `DELETE` route, and a database trigger (`patients_no_delete`, `db/index.ts` `ensureNoDeleteTriggers`) aborts any `DELETE` on the table. The patient file screen's button is "Archiver le patient": it sets `archived_at`, which takes the patient off the default list, the home-page counts and the scanner worklist and makes the file read-only (`409 PATIENT_ARCHIVED` on edits and on new reports) until "Restaurer". Archiving removes nothing: identity, rows 2 and 3 stay stored and readable | To be completed by the practice/PRO | Archiving is not erasure and not a retention rule: an archived patient's data is still fully there (roadmap B7 for retention, B10/D12 for rights requests). Archive and restore are not yet recorded anywhere (no audit log, roadmap B2). Edits overwrite in place: no history of previous identity values |
| 2 | **Risk factors / history**: diabetes, hypertension, cholesterol, obesity, vertigo, carotid bruit, stroke (AVC), smoking — health data | Table `risk_factors`, one new row per save (append-only), linked to the patient | Latest entry via `GET /patients/:id`, `GET /worklist`, and the report PDF. Older entries are not exposed by any route but remain in the file | Clinical context for the exam; shown to the doctor on the scanner and printed on the report | **None.** Every past entry is kept indefinitely, including for an archived patient. No route deletes an entry and a database trigger (`risk_factors_no_delete`) aborts any `DELETE` on the table | To be completed by the practice/PRO | No endpoint lists or deletes past entries. No new entry can be added while the patient is archived |
| 3 | **Reports and measurements**: doctor name, exam date, referring doctor ("correspondant"), indication, IMT and ACI/ACC ratio per side, aorta diameter, four systolic pressures, computed IPS per side, free-text findings per region, conclusion; per-artery spectre and VSM — health data | Tables `reports` and `report_arteries` | Summary list (`id`, exam date, created date; since 2026-12-21 also state, validation date and validator's name) via `GET /patients/:id/reports`; full content through the stored PDF of a validated report (`GET /reports/:id/pdf`, both roles) and, for a draft, to the doctor only (`GET /patients/:id/reports/draft`, `GET /reports/:id/draft-pdf`); creation via `POST /patients/:id/reports`. Report ids are sequential integers, so any report's PDF can be requested by guessing its id | The examination report | **None — kept indefinitely.** Since 2026-12-21 a report is a draft (editable by the doctor) until validated, then immutable (database triggers); neither can be deleted, and since 2026-12-21 they can no longer disappear with their patient either: the patient cannot be deleted (row 1), and database triggers (`reports_no_delete`, `report_arteries_no_delete`) abort any `DELETE` on these two tables. The foreign keys are still declared `ON DELETE CASCADE`, but the cascade can no longer start. An archived patient's reports stay listed and their PDFs stay available | To be completed by the practice/PRO | Each systolic pressure is accepted only if it is a number > 0 and ≤ 400 mmHg (`400 PRESSURE_OUT_OF_RANGE` otherwise, since 2026-12-21); reports stored before that date were not re-checked. Free-text fields can contain anything the doctor types, including third parties. The referring doctor's name is personal data about a third party. The deprecated `aorte_anevrisme*` columns still exist |
| 4 | **Generated PDF reports** — *as before 2026-12-21; now true of the draft preview only, see row 14 for validated reports* | **Not stored by the application.** Built in memory on each `GET /reports/:id/pdf` and sent to the browser (`routes/reports.ts`, `pdf/report-pdf.ts`). No file is written server-side | Anyone reaching the API | The document given to the patient / sent to the referring doctor | Server side: nothing to retain. Copies saved, printed or sent from the browser are outside the application and not tracked by it | To be completed by the practice/PRO | The download name and the PDF's title metadata contain the patient's name and exam date. Each request rebuilds the PDF from the stored report plus the *current* patient identity, latest risk factors and clinic settings, and stamps the current time as creation date — the application keeps no copy of what was actually issued |
| 5 | **Clinic settings**: doctor's name, professional membership line, RPPS number, Adeli number, practice address, scanner characteristics and service date | Table `clinic_settings`, single row (`id = 1`) | Anyone reaching the API: `GET /settings`, `PUT /settings` | Letterhead and TECHNIQUE paragraph of the report | **None.** Overwritten in place on each save; no history | To be completed by the practice/PRO | Personal data of the doctor (professional identifiers), not of patients |
| 6 | **Raw received SR files** (DICOM Structured Reports sent by the scanner): measurements plus the identifiers the scanner embeds | `packages/dicom-bridge/data/received_sr/<StudyInstanceUID>/<SOPInstanceUID>.dcm` (git-ignored), or under `BRIDGE_STORE_DIR` (`store_scp.py`, `config.py`) | Any operating-system account able to read the directory. The code sets no permissions on the directories or files (process defaults apply). Nothing in the application reads these files | None at present: kept as samples for a future parser (roadmap Stage 2) | **None.** Never purged. A re-sent instance overwrites its own file; nothing else is ever removed | To be completed by the practice/PRO | Exact identity content of the files: not determined here (files not opened); project notes say they carry patient identity in clear plus our `PatientID`, `AccessionNumber` and `StudyInstanceUID`. Files are **not** removed when the patient is deleted from the database. The Storage SCP accepts a file from any calling AE title unless `BRIDGE_ALLOWED_CALLING_AETS` is set. Roadmap B8 covers this |
| 7 | **Worklist data in transit to the scanner**: patient name, internal id, date of birth, sex, risk-factor line, accession number, StudyInstanceUID, exam date | Not stored by the bridge (each query is answered live). Path: `GET /worklist?date=` on the API (JSON over plain HTTP, default `http://localhost:3000`) → bridge → DICOM C-FIND response over TCP port 11112 (`mapping.py`, `scp.py`). The code configures no TLS | Any DICOM peer that can reach port 11112, unless `BRIDGE_ALLOWED_CALLING_AETS` is set (default: unset, any caller accepted; the bridge logs a warning at start). Default bind address is `0.0.0.0` (all interfaces). The caller chooses the date, so any day's list can be requested. The same data is available to anyone reaching `GET /worklist` on the API | Putting the patient's identity on the scanner so the operator does not retype it | Nothing retained by the bridge. Once received, the data is on the scanner: its retention there is outside this application and not determined | To be completed by the practice/PRO | The risk-factor line (health data) has been part of this since 2026-09-11. An AE title is an identifier, not a secret |
| 8 | **API logs** | Standard output of the API process (the systemd journal when installed per `deploy/systemd/`). Since 2026-12-21: start-up lines (address, database path, session settings), and **one line per `/api` or `/worklist` request** holding the HTTP method, the route *pattern* (`/api/patients/:id` — not the URL, not the query string), the status code and the internal **user id** (or `machine` / `-`). On an unhandled error: the error's class, its code and stack frames, **not its message** (`security/errors.ts`) | Whoever can read the terminal or the journal | Operation, diagnosing failures | Nothing is written to a file by the code; journal retention is the machine's systemd configuration (not determined) | To be completed by the practice/PRO | Contains no patient name, birth date, clinical text, password or session token — asserted by a test that drives every route with a recognisable fake identity and searches everything the process writes (`security/security.test.ts`, "log hygiene"). A staff member's *user id* and the time and kind of each request are in it: that is activity data about staff. The client receives only a fixed error code, never a stack trace |
| 9 | **Bridge logs** (both SCPs) | Terminal output only (`logging_setup.py`, `logging.basicConfig`); no log file is configured in code. Whether output is captured to a file or journal depends on how the process is started: not determined (no service unit in the repository) | Whoever sees the terminal or its capture | Diagnosing connection problems with the scanner | None defined by the code | To be completed by the practice/PRO | At the default `INFO` level the bridge's own lines contain: peer IP address and port, calling AE title, negotiated SOP classes, and for each stored SR its SOP Instance UID and file path (which includes the StudyInstanceUID). No patient name at this level in the lines the bridge itself writes. **At `BRIDGE_LOG_LEVEL=DEBUG`** the pynetdicom library logs each worklist response dataset — patient name, date of birth, sex, risk factors (checked in the installed library: `LOG_RESPONSE_IDENTIFIERS` defaults to `True`). The project README recommends `DEBUG` for on-site troubleshooting. What the library logs for a received SR at `DEBUG`: not determined |
| 10 | **Backups** (planned) | None. No backup code, script or schedule exists in the repository | — | Recovery after loss of the machine or the file | — | To be completed by the practice/PRO | Roadmap B6. Until then the SQLite file and the SR directory exist in one copy each, as far as the code is concerned |
| 11 | **Staff accounts**: user name, displayed name, role (`secretary` / `doctor`), password hash (scrypt, per-account salt — the password itself is never stored), disabled flag, failed-sign-in counter, lock expiry, creation date, date of last password change — personal data about **staff**, not patients | Table `users` in the SQLite file | The API exposes only the signed-in user's own id, user name, displayed name and role (`GET /api/auth/me`); no route lists accounts or returns a hash. Managed only through the `users` command on the clinic machine, i.e. by whoever has a shell there under an account that can write the database | Identifying who uses the application; access control by role | **Kept indefinitely.** An account can be disabled, never deleted (database trigger `users_no_delete`), so audit entries keep resolving. The password hash is replaced on `passwd`; no history of previous hashes | To be completed by the practice/PRO | Two accounts expected (one secretary, one doctor). The displayed name is free text chosen at creation. A copy of the database (or a backup) contains the hashes: offline guessing is slowed by scrypt (N = 2^17) but a weak password remains weak — minimum length is 10 characters, no other rule |
| 12 | **Sessions**: SHA-256 of the session token, user id, sign-in time, time of last request | Table `sessions` in the SQLite file. The token itself exists only in the user's browser, in the cookie `docdoppler_session` (`HttpOnly`, `SameSite=Strict`; `Secure` once HTTPS is configured) | Not exposed by any route. The stored hash cannot be used as a session | Keeping a user signed in between requests | **Deleted automatically**: 30 minutes after the last request, or 12 hours after sign-in (both configurable: `SESSION_IDLE_MINUTES`, `SESSION_MAX_HOURS`), on sign-out, when the account is disabled or its password changed. Expired rows are removed when presented, at each sign-in and every 15 minutes while the server runs | To be completed by the practice/PRO | A backup taken while a session is open contains its hash and timestamps (staff activity data), not a usable token. A second, in-memory-only record: sign-in attempt counters per client address and per unknown user name, lost at restart |
| 13 | **Audit log**: time (UTC), user id, user name and role as they were at the time, a fixed action code, patient id and/or report id when relevant, outcome (`success` / `failure` / `denied`), client IP address | Table `audit_log` in the SQLite file | Not exposed by any route and not shown in the interface. Read with the `audit tail` command on the clinic machine (same access as row 11), or by anyone able to read the SQLite file | Traceability of access to patient data (who read or changed which file, who signed in, what was refused) | **Kept indefinitely; cannot be shortened by the application**: database triggers (`audit_log_no_update`, `audit_log_no_delete`) abort any `UPDATE` or `DELETE`. No purge exists. Included in every backup of the database | To be completed by the practice/PRO | **Contains no patient name, no birth date, no clinical content and no free text** — only internal ids and codes (asserted by tests). It *is* personal data about staff (who did what, when, from which computer) and, through the patient id, a record that a given file was consulted. What is typed as the user name of a failed sign-in is not stored. Actions recorded: sign-in success/failure, lockout, sign-out, session expiry, refusals (403), patient list/read/create/edit/archive/restore, risk-factor entry, report list/create/PDF, settings change, worklist read (by a user or by the local bridge), account management by the `users` command. Not recorded: unauthenticated requests refused with 401, requests that failed validation. A retention period for this log is a decision for the practice (point 6 below) |
| 14 | **Stored PDF of each validated report** (since 2026-12-21): the complete report as issued — patient name, date of birth, sex, risk-factor line, measurements, findings, conclusion, doctor's letterhead (name, RPPS/Adeli, address) — plus its SHA-256, its file name (which contains the patient's name and the exam date) and the generation time | Table `report_documents` in the SQLite file (`pdf` BLOB), one row per validated report, written in the same transaction as the validation. No file is written outside the database, so it is covered by the same backup as the rest (`deploy/backup/`) | A signed-in staff account, both roles: `GET /reports/:id/pdf` returns the stored bytes (audited as `REPORT_PDF`). Plus any operating-system account able to read the SQLite file | To keep the document exactly as the doctor validated it: later changes to the patient file or the clinic settings do not alter it | **None — kept indefinitely.** Rows can be neither updated nor deleted (triggers `report_documents_no_update`, `report_documents_no_delete`), and a report's row cannot be deleted either | To be completed by the practice/PRO | The stored PDF **duplicates** the identity held in `patients`: correcting or archiving the patient does not change it, which is the purpose but also means a rectification or erasure request cannot be honoured inside the application for a validated report (see points to decide, 2 and 4). It grows the database by roughly the PDF's size per report (tens of kB with the embedded font subset). The draft preview is never stored |

## Other places personal data can be

- **Browser.** Since 2026-12-21 the browser holds one cookie, the session
  token (row 12) — set by the server, `HttpOnly`, not readable by the page's
  code. The frontend code itself uses no `localStorage`, `sessionStorage`
  or IndexedDB (searched in `packages/client-secretary/src`; the router's
  scroll-restoration snippet uses `sessionStorage` for scroll positions only).
  API responses, PDFs included, are now sent with `Cache-Control: no-store`. Whether
  its libraries or the browser cache keep anything: not determined. PDFs opened
  in the browser can be saved to the user's download folder.
- **The scanner (Mindray ME8).** Holds the worklist identities it received and
  its own exam data. Outside this application.
- **Outside the repository.** `CLAUDE.md` mentions real sample reports kept at
  `../example-reports/` (not committed). Not examined. Roadmap tasks A1–A3
  cover data that may have left the clinic machine.
- **Test fixtures.** Whether any fixture in the test suites derives from real
  data: not determined (not reviewed for this document).

## Points for the practice to decide (no answer exists in code)

1. A retention period for patients, reports and risk-factor history — today nothing expires, and since 2026-12-21 nothing can be deleted through the application either (roadmap B7, open question 3).
2. ~~Whether deleting a patient should be possible at all.~~ Decided 2026-12-21: deletion is replaced by an archive that keeps every report (roadmap F1). Still open: how an erasure or rectification request is handled now that the application itself deletes nothing (roadmap B10, D12), and who may archive/restore once accounts exist (B1).
3. What to do with received SR files while no parser uses them (roadmap B8).
4. ~~Whether the PDF as issued should be kept.~~ Decided 2026-12-21: it is stored at validation (row 14) and kept indefinitely. Still open: its retention period (with point 1), and how a rectification of a validated report is handled — the application has no correction workflow and cannot alter a stored PDF.
5. The log level used in normal operation, given what `DEBUG` writes.
6. A retention period for the audit log (row 13) and for disabled staff
   accounts (row 11): today both are kept forever and the application cannot
   remove either. Also who, in the practice, is allowed to read the audit log —
   today it is whoever administers the clinic machine.
7. Whether staff are told that their access to patient files is logged
   (information of the persons concerned — to be settled with the PRO).
