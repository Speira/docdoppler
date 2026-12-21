# Clinic Vascular Echo-Doppler App

## Non-negotiable constraints

- Local-only. No cloud services, no external APIs, no internet dependency at runtime.
- Authentication is required (since 2026-12-21): two local accounts, roles `secretary` and `doctor`, one clinic LAN. Every API route must have a line in `packages/api-gateway/src/auth/policy.ts` (default deny; a test enforces it). No sign-up or user-management UI — accounts come from the `users` CLI.
- SQLite for storage. No Postgres/cloud DB.
- French UI labels throughout.
- Do not implement MSSanté, Doctolib, or patient-portal features — these are explicitly out of scope, handled manually by clinic staff outside this app.
- DICOM/Modality Worklist integration is a separate, gated module — do not wire it into the main app flow unless explicitly asked. See docs/architecture.md.
- Update the doc (related README.md and CLAUDE.md) each time it is relevant (long sessions task, refactors, impactful additions).
- Use README.md files as source of truth before handling a new task, updates these files to help you saving tokens (pertinents informations, directories informations, specific commands, to do/remaining tasks, ...)

## Patient-data ground rules (2026-12-21, from docs/roadmap.md)

1. **No real patient data outside the clinic machine.** Never read, print, paste or commit real SR files, PDFs, DB rows, logs with identities, or screenshots of the Mindray with patient data. Do not open `packages/api-gateway/data/` or `packages/dicom-bridge/data/`. Work only on synthetic/anonymised fixtures.
2. **Local-only stays** (see above): no telemetry, remote error reporting, CDN fonts/scripts at runtime, or hosted backup. Introducing any of these = stop and ask.
3. **Nothing in the software interprets clinical data on its own authority.** Calculations/labels are suggestions the doctor can edit and must validate before a report is issued.
4. **No real patient use until gate G3** of the roadmap is signed off.
5. Every task that touches personal data updates `docs/compliance/data-inventory.md`.
6. Ask before: a new dependency that does network I/O, a new stored field containing personal data, a new log line containing identity.

## Stack

- Frontend: React + Vite, plain CSS or Tailwind, no component library assumptions unless specified
- Backend: Node/Express
- DB: SQLite, single file, no ORM required unless the schema grows complex
- JS packages (`api-gateway`, `client-secretary`, `shared-labels`) form a real pnpm workspace (root `pnpm-workspace.yaml`) — `pnpm install` runs once from the repo root, not per-package
- `packages/shared-labels`: small non-DB workspace package holding French label constants (vessel sections, risk factors) shared between `api-gateway`'s PDF generation and `client-secretary`'s report builder form
- DICOM bridge (`packages/dicom-bridge` only, see gate above): Python + pynetdicom, standalone process, not part of the Node stack

## Screens

0. Homepage (`/`, implemented 2026-08-24): landing page with cards linking to Patients/Rapports/Paramètres + light stats (patient count, patients with a report, settings configured); global `SiteHeader`/`SiteFooter` (app name "DocDoppler") wrap every route via `routes/__root.tsx`
1. Secretary intake: patient identity + medical history form — `/patients/add` creates (and returns to the `/patients` list after a successful save, since 2026-09-11), `/patients/$patientId` edits (split 2026-09-02; the old `/patients/add?id=N` still 301s to the new URL via `beforeLoad`, and `PatientEditHelper.parsePatientId` validates the path param — a non-numeric or unknown-shaped id renders `PatientNotFound`, an unknown-but-valid id surfaces the API's `PATIENT_NOT_FOUND` through `RouteError`). Patient list is `/patients`, merged 2026-09-01 with report status/actions (see below) and a `?reportFilter=all|with|without` filter; `/reports` redirects here. The edit screen also shows a paginated "Historique des rapports" list (first 3 — `patientReportHistoryPageSize` — with "Voir plus" paging in the rest; header count is the server-side total) — `GET /patients/:id/reports` is bounded and slim since 2026-09-02, see `packages/api-gateway/README.md`.
   Create and edit share `PatientEditorFrame` (header, form, sticky action bar, both confirmation dialogs) and `usePatientUnsavedGuard`; they differ only in copy, submit behaviour and the edit-only extras (report history, archive). Reworked 2026-09-02 alongside the list: island panels, two-column identity grid via container queries, risk factors as palm-tinted toggle cards in `<fieldset>`s, patient name as the `<h1>` (from the saved baseline, not the live field), and a sticky save bar so the primary action is never off-screen.
   Date fields (2026-09-11): the shared `Input` no longer calls `showPicker()` on click — the calendar popup grabbed the keyboard, so typing into any native date field was silently swallowed; the calendar now opens from the field's icon only. Date of birth stays a native date input like the exam date (a three-box Jour/Mois/Année variant was tried and rejected by the user); its schema adds "invalide" (`DateOfBirthHelper.isRealIsoDate`) and a year ≥ 1900 rule on top of "requise"/"pas dans le futur". Native date fields display in the browser's locale order, not necessarily jj/mm/aaaa.
   The list table was redesigned 2026-09-02: identity, date of birth, age, sex and file number collapse into one
   name-led column (the name is the link to the patient file — the per-row "Modifier" button is gone, and the row itself is
   no longer a click target, so no `stopPropagation` juggling); rows are grouped into exam-day sections (2026-09-11,
   replacing a three-state exam-date sort whose default "API order" was alphabetical and looked broken):
   Aujourd'hui → À venir (soonest first) → Précédents (most recent first), same-day patients alphabetical via an
   `Intl.Collator('fr')` (case/accent-insensitive, unlike SQLite's ORDER BY), empty sections hidden, one `<tbody>` +
   `<th scope="rowgroup">` per section — `PatientListHelper.groupByExamDay` / `todayIso` (local day, not UTC); report status is a chip plus a `--palm` rail in the row's left gutter
   (`.patient-row` in `styles.css`), and its column folds into the name cell below `lg`; action labels collapse to icons
   below `sm`, so the table fits a 390px viewport without horizontal scroll. Empty results distinguish "no patients yet"
   from "nothing matches the current search/filter" (`PatientListHelper.emptyState`). Note the global `a` rule in
   `styles.css` is scoped `a:not([data-slot='button'])` so `<Button asChild><Link/></Button>` keeps the button's colours.
2. Doctor report builder: read patient + history, enter findings per exam region, generate PDF — reached from `/patients` row actions at `/reports/$patientId`; the list surfaces only the latest report per patient, older reports are on the patient detail screen's history list
3. Clinic identity settings (`/settings`, implemented 2026-08-24): doctor/clinic letterhead + Mindray machine info, used as defaults in the report PDF — see docs/report-module.md

## Data model

- patients: id, first_name, last_name, dob, sex, exam_date, accession_number —
  `sex` is `'M'`, `'F'` or `'O'` ("Autre" in the UI; `'O'` is DICOM's own code for
  other, so the worklist bridge passes it through to PatientSex unchanged). Widening
  the column's CHECK constraint on an already-created database is handled by
  `ensureSexAllowsOther` in `db/index.ts`, which rebuilds the table — `CREATE TABLE
  IF NOT EXISTS` cannot alter a CHECK.
- risk_factors: patient_id, diabetes, hypertension, cholesterol, obesity, vertigo, carotid_bruit, avc, smoking (booleans)
- reports: patient_id, doctor_name, exam_date, correspondant_dossier, indication, TSA fields
  (imt/aci_acc_ratio per side + findings), aorte abdominale fields (diametre/anevrisme/findings),
  membres inférieurs fields (4 systolic pressures + calculated IPS per side + findings),
  conclusion, created_at — arterial-only scope (TSA/aorte/MI), see docs/report-module.md.
  Lifecycle columns since 2026-12-21: `status` (`draft` | `validated`), `validated_at`,
  `validated_by_user_id`/`validated_by_name`, `updated_at`, `revision`; provenance columns
  `mi_ips_droit_source`/`mi_ips_gauche_source`, `aorte_band` + `aorte_band_source`
  (`computed` | `entered`); `report_arteries` gains `flux` + `flux_source`
- report_documents: report_id (PK), pdf BLOB, sha256, filename, generated_at — the PDF as
  issued, written once at validation, append-only by trigger
- users, sessions, audit_log: see the auth paragraph under Roadmap
- clinic_settings: single-row singleton (id pinned to 1) — doctor_name, professional_membership,
  rpps_number, adeli_number, address, mindray_service_date, mindray_characteristics, updated_at,
  plus three switches (default on): `propose_aorte_band`, `propose_flux`, `print_reference_notes`.
  Populates the report PDF's letterhead + TECHNIQUE paragraph as defaults; editable any time via
  `/settings`, independent of any already-generated report. See docs/report-module.md

## Additional specs

- Report module (doctor-facing findings + PDF): see docs/report-module.md — implemented
  2026-08-21 with the arterial-only scope (TSA/aorte abdominale/membres inférieurs) confirmed
  from real doctor documents (sample reports + his practice scope letter, kept at
  `../example-reports/`, not committed). IPS/ABI is implemented: 4 raw systolic pressures in,
  2 calculated ratios out (ankle ÷ higher of the two brachial pressures — confirmed formula).
  Clinic identity settings (letterhead, Technique boilerplate) is implemented 2026-08-24 as
  the `/settings` screen + `clinic_settings` singleton table — the report PDF's letterhead
  (doctor name, professional membership line, RPPS/Adeli, address) and TECHNIQUE paragraph
  (Mindray service date + characteristics) now render from these settings, replacing the
  earlier hardcoded placeholders. `reports.doctor_name` stays a separate, per-report field —
  it's pre-filled from `clinic_settings.doctor_name` when a new report is started, but stays
  independently editable and is never retroactively affected by later settings changes. See
  docs/report-module.md. PDF layout reworked 2026-09-01 (indentation reflects nesting,
  Gauche/Droite as inline `- Droite : …` rows, risk factors inline as `Bilan vasculaire : HTA, …`,
  empty regions omitted, dd/mm/yyyy dates, `Page n/N` on multi-page reports, PDF metadata)
  — see that file's 2026-09-01 revision. The aorta's Normal/Ectasie/Anévrisme band is now
  **derived** from the diameter (`classifyAorteDiameter`) — a deliberate, narrowly-scoped
  exception to the "no auto-labelling of a measurement" rule; the `anevrisme` tick and
  `anevrisme_diametre_mm` field were removed from the form/PDF as a result. Their DB columns
  are kept (reports are append-only medical records) and the API still accepts them.
  **The PDF font is Liberation Sans, committed at `packages/api-gateway/assets/fonts/`** and
  embedded via `@pdf-lib/fontkit`; do not revert to pdf-lib's `StandardFonts`, which are
  CP1252-only and throw on `≥`/`≤`/`→` in the doctor's free text.
  Membres inférieurs now also carries structured per-artery Spectre/VSM (six arteries, VSM on
  AFC only) in a new `report_arteries` child table — no migration needed since `schema.sql`
  re-runs on every connection — with Flux derived from Spectre via `fluxForSpectre` in
  `shared-labels`. Supersedes the 2026-08-31 "no structured per-artery fields" deferral for MI
  only; TSA stays free-text. See docs/report-module.md's 2026-09-01 revision.
- DICOM bridge: see docs/dicom-worklist-bridge.md — two standalone SCPs in
  `packages/dicom-bridge`, both gated. (1) Modality Worklist SCP
  (`dicom_bridge.run`, `DOCDOPPLER:11112`) + its `GET /worklist` endpoint on
  `api-gateway` — implemented, and C-ECHO/C-FIND/exam-start confirmed on-site
  2026-09-01. Since 2026-09-11 worklist items also carry the risk factors as
  `AdditionalPatientHistory` (0010,21B0) — text built API-side by
  `formatRiskFactorList` in `shared-labels` (shared with the PDF), the bridge
  only copies it; ME8 display of that tag is unverified. (2) Storage SCP (`dicom_bridge.run_store`, `DOCDOPPLER-STORE:11113`,
  added 2026-09-06) — accepts Comprehensive SR Storage over C-STORE and saves the
  raw file to `data/received_sr/<StudyInstanceUID>/<SOPInstanceUID>.dcm` (gitignored,
  patient data); it does **not** parse the SR, that is a separate task. Four real
  SRs received from the ME8 (2026-09-11, 2026-09-17 ×2, 2026-11-28 — the last from a
  specialist operator), all Comprehensive SR /
  DCMR TID 5100 "Vascular Ultrasound Procedure Report". One study can hold several
  SRs, and each carries back our own `StudyInstanceUID` + `PatientID` +
  `AccessionNumber`, so an SR matches a `patients` row exactly. Both SCPs log
  associations and stores since 2026-09-11 (`logging_setup.py`, `BRIDGE_LOG_LEVEL`);
  without that every failure looked like an empty terminal. Firewall ports
  (11112/11113) must be open or the ME8 is silently unreachable — runtime-only
  openings are lost on reboot.
  **Before writing any parser, read `packages/dicom-bridge/README.md`** — it holds
  the rules confirmed with the doctor: IMT is never derivable, but the ME8 does
  export it (own container, confirmed 2026-11-28); ACI/ACC = ICA PSV ÷ *distal* CCA PSV, so
  check the CCA container's `Topographical Modifier` before computing it; a
  `[Carotid Stenosis N]` container never by itself means stenosis. Also there: the
  measurement de-duplication rule (keep the item with `Selection Status`; repeats
  give N raw + 1 selected), signed velocities, 0.00 = "not measured", and how to anonymise a sample before sharing it
  (scrub by VR, not by tag name).
  The parser is blocked on evidence only a clinic visit can produce (no ICA or
  distal CCA measured yet, so ACI/ACC is unverified on a real sample; is the PSV
  definition the doctor's; does a bilateral exam yield one SR or two — one exam's
  regions share one SR as separate `[Findings]`) — `packages/dicom-bridge/checklist.md` is the on-site
  capture checklist for it, and also covers the aorta region, for which no SR has
  ever been seen (lower limb: seen 2026-11-28, velocities only).
  DO NOT wire either into the main app
  (no "save patient" → push, no SR → report import) until explicitly instructed.

## Roadmap

- `docs/roadmap.md` (2026-12-02) is the single list of remaining work: production-readiness for this one doctor (install, security baseline, explicit doctor validation, GDPR/contracts), SR import as v1.1, and the options for other practices. Read it before starting any task from it. Decisions of 2026-12-21: frontend served as an SPA by Express with the API under `/api`; secretary and doctor use two machines on the LAN; raw SR files are kept with restricted permissions and a purge; patient deletion becomes an archive that keeps reports.

- State 2026-12-21 (the roadmap's "Progress" table says what is left on each): one process serves everything — `pnpm build && pnpm start` from the root runs the API (routes under **`/api`**; `/worklist` also kept unprefixed for the bridge) and the frontend as an **SPA** (`tanstackStart({ spa })`, Express static + shell fallback); config by `HOST` (default `127.0.0.1`, also under `pnpm dev`), `PORT`, `DATA_DIR`/`DB_PATH`, `STATIC_DIR` (`packages/api-gateway/src/config.ts`). Frontend API calls go through `apiUrl()` in `src/services/api-base.ts`; in dev, vite proxies `/api`. Always `pnpm install --frozen-lockfile` (TanStack deps are pinned to `latest`).
- **Patients are archived, never deleted** (`patients.archived_at`, `POST /api/patients/:id/archive|restore`, `GET /api/patients?archived=true`); `BEFORE DELETE` triggers refuse any delete on patients, risk factors, reports and artery rows. Archived patients are read-only (409 `PATIENT_ARCHIVED`) and excluded from the worklist. Systolic pressures must be > 0 and ≤ 400 mmHg.
- **Auth and audit (2026-12-21):** cookie sessions stored hashed in SQLite (`sessions`), scrypt passwords (`users`), lockout after 5 failures, one central gate + role table (`src/auth/gate.ts`, `policy.ts`): doctor-only = create reports, edit clinic settings; everything else both roles. Unprefixed `GET /worklist` answers only to this machine's own addresses (the bridge has no credentials); `/api/worklist` needs a session. Append-only `audit_log` (who/when/action/patient or report id — never names or clinical content), written via `src/audit/audit.ts`; a failed audit write fails the request. CLIs: `pnpm --filter @speira-docdoppler/api-gateway run users -- create|passwd|disable|enable|unlock|list` and `... run audit -- tail`. Tests sign in through `src/testing/auth.ts` (`signedIn(app, db)`). Frontend: `/login`, screens live under the pathless `_app` layout route (the session guard — the root route's `beforeLoad` does not re-run in SPA mode), `src/features/authFeatures/`, all calls through `src/services/api-client.ts`; a mid-session 401 opens a re-sign-in dialog instead of navigating, so typed data survives. Security headers + CSP (inline-script hashes computed from the built shell) in `src/security/headers.ts`.
- **Report lifecycle (2026-12-21) — supersedes every "reports are append-only" / "PDF rebuilt on each request" statement above and in older docs.** A report is a **draft** the doctor can save and reopen (`PUT /api/reports/:id`, optimistic `revision`) until `POST /api/reports/:id/validate`; one draft per patient; a validated report is immutable (BEFORE UPDATE triggers on `reports`/`report_arteries`). At validation the PDF is generated once and stored in `report_documents` in the same transaction; `GET /api/reports/:id/pdf` returns those bytes (409 `REPORT_NOT_VALIDATED` for a draft), `GET /api/reports/:id/draft-pdf` is the doctor-only "BROUILLON — non validé" preview, never stored. The secretary cannot open drafts. IPS, the aorta band and the per-artery Flux are **proposals**: shown live in the form tagged "calculé", overridable, stored with provenance; `computed` values are recomputed at each draft save, `entered` ones never. `classifyAorteDiameter` now lives in `shared-labels/src/aorte.ts`; thresholds, formulas and printed wording are unchanged (the 29–30 mm note/code mismatch awaits the doctor — roadmap F4). Reports existing before the upgrade became drafts. Test helper: `src/testing/reports.ts` (`createValidatedReport`). No amendment ("rectificatif") workflow yet. **Concurrency guards:** every draft save sends the last-seen `revision` (409 `REPORT_CHANGED` if stale — the form keeps what was typed); validation sends `{ revision, inputs_digest }`, a sha256 over everything the PDF prints (report, patient identity, latest risk factors, printed clinic settings — `src/pdf/report-inputs.ts`), so a patient-file or settings change made after the doctor's last look refuses the validation. `buildReportPdf` is typed with `Pick<>`s of the digest's field lists and a render-and-compare test fails if a printed field is not covered — add new printed fields to those lists.
- **HTTPS (2026-12-21):** `TLS_CERT_FILE` + `TLS_KEY_FILE` switch `HOST:PORT` to HTTPS (cookie becomes `Secure`, contradictory settings refuse to start); a loopback-only plain listener (`WORKLIST_HTTP_PORT`, default 3080) then serves only `/worklist` for the bridge (`BRIDGE_WORKLIST_URL=http://127.0.0.1:3080/worklist`). Unset = plain HTTP as in dev. Scripts and trust guide in `deploy/tls/`. Fonts are self-hosted (`src/assets/fonts/`); a test refuses any remote URL in CSS or the built shell. `GET /api/patients` carries `latest_report` (id, dates, status) — never reintroduce per-patient report requests from list pages.
- `deploy/` — `tls/`, `backup/` (GnuPG-encrypted SQLite backup/restore + test), `systemd/` (sandboxed units, firewall and install guide; data in `/var/lib/docdoppler`), `README.md` (update/rollback). `tools/scrub-sr/` — SR anonymiser/verifier (bridge venv). `docs/compliance/` — feature classification, data inventory, French intended-purpose draft. Bridge: `BRIDGE_ALLOWED_CALLING_IPS`, identity-free logs at INFO (`DEBUG` prints names — test patients only), received SRs 0600/0700, opt-in purge `python -m dicom_bridge.purge_sr` (`BRIDGE_SR_RETENTION_DAYS`).

## Working style

- Do not start either dev server (`api-gateway`'s `pnpm dev` / `tsx watch src/server.ts`, or `client-secretary`'s `pnpm dev` / vite dev) on your own initiative to verify a change — the user runs and tests the app themselves. Verify backend/logic changes via the test suites (`pnpm test` / vitest) and type-checking instead; for frontend changes, type-check + lint + tests, then tell the user the change is unverified in a running app rather than launching it yourself. Ask first if a live check genuinely seems necessary.
