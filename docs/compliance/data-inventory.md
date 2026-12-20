# Personal-data inventory

Status: draft, 2026-12-07. Roadmap task D7 (`docs/roadmap.md`), to be reviewed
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

## Inventory

| # | What | Where exactly | Who can access it today | Purpose | Retention as implemented | Legal basis | Notes |
|---|---|---|---|---|---|---|---|
| 1 | **Patient identity**: first name, last name, date of birth, sex, exam date, accession number, created/updated timestamps | Table `patients` | Anyone reaching the API: `GET /patients` returns every patient; `GET /patients/:id`; `PATCH`; `DELETE`. Secretary and doctor through the UI (no distinction between them) | Intake; identifying the patient on the scanner worklist and on the report | **None.** Kept until someone deletes the patient. `DELETE /patients/:id` is a hard delete with no undo and cascades to rows 2 and 3; the patient file screen has a delete button | To be completed by the practice/PRO | `packages/api-gateway/README.md` states "There is no delete endpoint" — the code has one (`routes/patients.ts`). Edits overwrite in place: no history of previous identity values |
| 2 | **Risk factors / history**: diabetes, hypertension, cholesterol, obesity, vertigo, carotid bruit, stroke (AVC), smoking — health data | Table `risk_factors`, one new row per save (append-only), linked to the patient | Latest entry via `GET /patients/:id`, `GET /worklist`, and the report PDF. Older entries are not exposed by any route but remain in the file | Clinical context for the exam; shown to the doctor on the scanner and printed on the report | **None.** Every past entry is kept indefinitely; all are removed when the patient is deleted (cascade) | To be completed by the practice/PRO | No endpoint lists or deletes past entries |
| 3 | **Reports and measurements**: doctor name, exam date, referring doctor ("correspondant"), indication, IMT and ACI/ACC ratio per side, aorta diameter, four systolic pressures, computed IPS per side, free-text findings per region, conclusion; per-artery spectre and VSM — health data | Tables `reports` and `report_arteries` | Summary list (`id`, exam date, created date) via `GET /patients/:id/reports`; full content only through the PDF (`GET /reports/:id/pdf`); creation via `POST /patients/:id/reports`. Report ids are sequential integers, so any report's PDF can be requested by guessing its id | The examination report | **None.** Reports cannot be edited or deleted individually (append-only), but **all of a patient's reports are hard-deleted when the patient is deleted** (`ON DELETE CASCADE`, foreign keys enabled) | To be completed by the practice/PRO | Free-text fields can contain anything the doctor types, including third parties. The referring doctor's name is personal data about a third party. The deprecated `aorte_anevrisme*` columns still exist |
| 4 | **Generated PDF reports** | **Not stored by the application.** Built in memory on each `GET /reports/:id/pdf` and sent to the browser (`routes/reports.ts`, `pdf/report-pdf.ts`). No file is written server-side | Anyone reaching the API | The document given to the patient / sent to the referring doctor | Server side: nothing to retain. Copies saved, printed or sent from the browser are outside the application and not tracked by it | To be completed by the practice/PRO | The download name and the PDF's title metadata contain the patient's name and exam date. Each request rebuilds the PDF from the stored report plus the *current* patient identity, latest risk factors and clinic settings, and stamps the current time as creation date — the application keeps no copy of what was actually issued |
| 5 | **Clinic settings**: doctor's name, professional membership line, RPPS number, Adeli number, practice address, scanner characteristics and service date | Table `clinic_settings`, single row (`id = 1`) | Anyone reaching the API: `GET /settings`, `PUT /settings` | Letterhead and TECHNIQUE paragraph of the report | **None.** Overwritten in place on each save; no history | To be completed by the practice/PRO | Personal data of the doctor (professional identifiers), not of patients |
| 6 | **Raw received SR files** (DICOM Structured Reports sent by the scanner): measurements plus the identifiers the scanner embeds | `packages/dicom-bridge/data/received_sr/<StudyInstanceUID>/<SOPInstanceUID>.dcm` (git-ignored), or under `BRIDGE_STORE_DIR` (`store_scp.py`, `config.py`) | Any operating-system account able to read the directory. The code sets no permissions on the directories or files (process defaults apply). Nothing in the application reads these files | None at present: kept as samples for a future parser (roadmap Stage 2) | **None.** Never purged. A re-sent instance overwrites its own file; nothing else is ever removed | To be completed by the practice/PRO | Exact identity content of the files: not determined here (files not opened); project notes say they carry patient identity in clear plus our `PatientID`, `AccessionNumber` and `StudyInstanceUID`. Files are **not** removed when the patient is deleted from the database. The Storage SCP accepts a file from any calling AE title unless `BRIDGE_ALLOWED_CALLING_AETS` is set. Roadmap B8 covers this |
| 7 | **Worklist data in transit to the scanner**: patient name, internal id, date of birth, sex, risk-factor line, accession number, StudyInstanceUID, exam date | Not stored by the bridge (each query is answered live). Path: `GET /worklist?date=` on the API (JSON over plain HTTP, default `http://localhost:3000`) → bridge → DICOM C-FIND response over TCP port 11112 (`mapping.py`, `scp.py`). The code configures no TLS | Any DICOM peer that can reach port 11112, unless `BRIDGE_ALLOWED_CALLING_AETS` is set (default: unset, any caller accepted; the bridge logs a warning at start). Default bind address is `0.0.0.0` (all interfaces). The caller chooses the date, so any day's list can be requested. The same data is available to anyone reaching `GET /worklist` on the API | Putting the patient's identity on the scanner so the operator does not retype it | Nothing retained by the bridge. Once received, the data is on the scanner: its retention there is outside this application and not determined | To be completed by the practice/PRO | The risk-factor line (health data) has been part of this since 2026-09-11. An AE title is an identifier, not a secret |
| 8 | **API logs** | The API contains no request or access logging. Start-up lines (address, database path) and fatal start-up errors go to the terminal | Whoever sees the terminal | Operation | Nothing is written to a file by the code | To be completed by the practice/PRO | What Express's default error handler prints on an unhandled error: not determined. No audit trail exists (roadmap B2) |
| 9 | **Bridge logs** (both SCPs) | Terminal output only (`logging_setup.py`, `logging.basicConfig`); no log file is configured in code. Whether output is captured to a file or journal depends on how the process is started: not determined (no service unit in the repository) | Whoever sees the terminal or its capture | Diagnosing connection problems with the scanner | None defined by the code | To be completed by the practice/PRO | At the default `INFO` level the bridge's own lines contain: peer IP address and port, calling AE title, negotiated SOP classes, and for each stored SR its SOP Instance UID and file path (which includes the StudyInstanceUID). No patient name at this level in the lines the bridge itself writes. **At `BRIDGE_LOG_LEVEL=DEBUG`** the pynetdicom library logs each worklist response dataset — patient name, date of birth, sex, risk factors (checked in the installed library: `LOG_RESPONSE_IDENTIFIERS` defaults to `True`). The project README recommends `DEBUG` for on-site troubleshooting. What the library logs for a received SR at `DEBUG`: not determined |
| 10 | **Backups** (planned) | None. No backup code, script or schedule exists in the repository | — | Recovery after loss of the machine or the file | — | To be completed by the practice/PRO | Roadmap B6. Until then the SQLite file and the SR directory exist in one copy each, as far as the code is concerned |

## Other places personal data can be

- **Browser.** The frontend code uses no `localStorage`, `sessionStorage`,
  cookies or IndexedDB (searched in `packages/client-secretary/src`). Whether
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

1. A retention period for patients, reports and risk-factor history — today nothing expires and nothing protects a report from deletion (roadmap B7, open question 3).
2. Whether deleting a patient should be possible at all, given that it removes every report for that patient with no trace.
3. What to do with received SR files while no parser uses them (roadmap B8).
4. Whether the PDF as issued should be kept, since the application currently cannot reproduce it exactly later.
5. The log level used in normal operation, given what `DEBUG` writes.
