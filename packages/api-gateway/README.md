# api-gateway

Local HTTP server for the clinic app: the JSON API under `/api`, and the built
`client-secretary` frontend on every other URL — one process, one port. Runs on
`http://127.0.0.1:3000` by default.

## Running

| Command | From | What it does |
| --- | --- | --- |
| `pnpm start` | repo root or this package | Production start: `tsx src/server.ts`, no file watcher. Serves the API **and** the built frontend. Runs until stopped (Ctrl+C / SIGTERM closes the HTTP server, then the SQLite file). |
| `pnpm build` | repo root | Type-checks the API (`tsc --noEmit`), then builds the frontend (`vite build` in `client-secretary`, output `packages/client-secretary/dist/client`). |
| `pnpm build` | this package | API pre-flight check only: `tsc --noEmit`. There is no compiled output for the API — see below. |
| `pnpm dev` | this package | Development: `tsx watch src/server.ts`, restarts on change. |
| `pnpm test` | this package (root runs every package's tests) | vitest. |

Install on the clinic machine: `pnpm install` once from the repo root, then
`pnpm build && pnpm start`.

**Why no compiled `dist/`:** `tsconfig.json` is `noEmit`, and the workspace
dependency `@speira-docdoppler/shared-labels` exports TypeScript source
(`main: ./src/index.ts`) with `.js`-suffixed relative imports, which plain
`node` cannot resolve. `src/` also reads `db/schema.sql` and `assets/fonts/`
relative to the source files. Running the sources through `tsx` (the same
loader as `pnpm dev`, minus the watcher) avoids a bundler and an asset-copy
step, so `tsx` is a runtime `dependency`, not a dev one.

### Serving the frontend (since 2026-12-21)

`pnpm start` serves the `client-secretary` SPA build from `STATIC_DIR`
(`src/app.ts`, `mountFrontend`). No extra dependency — `express.static` plus a
fallback:

- `/api/*` — the JSON API. An unknown path is `404 {"error":"NOT_FOUND"}`,
  never HTML.
- `/worklist` — unprefixed alias of `/api/worklist`, kept because the DICOM
  bridge's default `BRIDGE_WORKLIST_URL` (validated on site) points at it.
- `/assets/*` and any other file of the build — served as-is. Hashed files
  under `/assets` get `Cache-Control: public, max-age=31536000, immutable`;
  everything else `no-cache`. A missing file (any path with an extension) is a
  JSON 404, not the shell.
- every other `GET`/`HEAD` (`/`, `/patients`, `/reports/12`, …) — the SPA shell
  `_shell.html`, `Cache-Control: no-cache`, so a rebuilt frontend is picked up
  on the next page load. The client-side router then renders the page.

If the build is missing the server still starts (a warning is logged) and page
URLs answer `503` with a plain-text message naming `pnpm build`; the API keeps
working. Building later needs no restart.

The browser is normally **not** on this machine (secretary and doctor each use
their own computer on the LAN): start with `HOST=0.0.0.0` (or the LAN address)
and open `http://<server-address>:<PORT>/` from the other computers. The
frontend only uses relative `/api/...` URLs, so nothing depends on `localhost`.

**No CORS headers are sent** (the previous `Access-Control-Allow-Origin: *` is
gone). Page and API share one origin in production, and in development the
vite dev server proxies `/api` to this process, so the browser never makes a
cross-origin request. Consequence: a tool running in a browser on another
origin can no longer call the API; server-side callers (the bridge, curl) are
unaffected.

`createApp(db)` without `{ staticDir }` is API-only (what the tests use).

### Environment variables

All optional. An empty value counts as unset. They are validated at startup
(`src/config.ts`); an invalid value prints one `[api-gateway] …` line and exits
with code 1 before anything is opened.

| Variable | Default | Meaning |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | Interface to listen on — an IP address or host name. The default is reachable from this machine only; set `HOST=0.0.0.0` (or the machine's LAN address) to let other machines on the clinic LAN reach the API. **Before the 2026-12-07 change the server listened on all interfaces.** |
| `PORT` | `3000` | TCP port, integer 1–65535. Changing it also means changing the bridge's `BRIDGE_WORKLIST_URL` and, in development, the frontend's `API_PROXY_TARGET`. |
| `DATA_DIR` | `packages/api-gateway/data/` | Directory holding the database file `docdoppler.sqlite3`. Created if missing; must be writable. Prefer an absolute path: a relative one resolves against the process working directory, which is `packages/api-gateway` when started through `pnpm start` (even from the repo root). |
| `DB_PATH` | — | Full path of the SQLite file; wins over `DATA_DIR` when both are set. Must be a file on disk (not `:memory:`, not a directory). |
| `STATIC_DIR` | `packages/client-secretary/dist/client/` | Directory holding the built frontend (the one containing `_shell.html`). Must be a directory path — a URL or an `.html` file is rejected, and an existing path that is not a directory stops startup. A missing directory is only a warning (see above). Relative values resolve like `DATA_DIR`. |

Example: `HOST=0.0.0.0 PORT=8080 DATA_DIR=/srv/docdoppler pnpm start`.

Startup also fails with a clear message when the data directory cannot be
created/written, the database cannot be opened, the port is already in use, or
`HOST` is not an address of this machine.

## HTTP API

Every route below is mounted under **`/api`** (since 2026-12-21; they were at
the root before). `GET /worklist` alone is also still answered without the
prefix.

All bodies are JSON. All errors are `{ "error": "CODE_NAME" }` — no message text, no French; the frontend maps codes to French labels.

## Patients

### `POST /api/patients`

Create a patient.

Body (`exam_date` optional, everything else required):

```json
{
  "first_name": "Jean",
  "last_name": "Dupont",
  "dob": "1958-03-12",
  "sex": "M",
  "exam_date": "2026-09-01"
}
```

`sex` is `"M"`, `"F"` or `"O"` (other — the DICOM code, shown as "Autre" in the UI). `dob` is `YYYY-MM-DD`, must be a real calendar date, not in the future. `exam_date` is `YYYY-MM-DD`, must be a real calendar date; if omitted, defaults server-side to today's date. Unlike `dob`, it may be in the future (advance bookings). `accession_number` is generated server-side (`YYYYMMDD-NNN`, sequenced per `exam_date`) and cannot be set by the caller.

- `201` → the created patient row: `{ id, first_name, last_name, dob, sex, exam_date, accession_number, created_at, updated_at, archived_at }` (`archived_at` is `null` for an active patient, see "Archive and restore" below)
- `400` → `FIRST_NAME_REQUIRED` | `LAST_NAME_REQUIRED` | `DOB_REQUIRED` | `DOB_INVALID` | `DOB_IN_FUTURE` | `SEX_REQUIRED` | `SEX_INVALID` | `EXAM_DATE_INVALID`

### `GET /api/patients`

List patients, ordered by `last_name` then `first_name`. **Active patients
only by default** — archived ones are a separate list.

Query param (optional):

- `archived` — `false`, empty or absent: active patients (`archived_at` is
  `null`). `true`: archived patients only. There is no "both" value; ask twice.

- `200` → `[{ id, first_name, last_name, dob, sex, exam_date, accession_number, created_at, updated_at, archived_at }, ...]`
- `400` → `ARCHIVED_FILTER_INVALID` (any other value, or the parameter repeated)

The frontend's home-page counts are built from the default list, so they count
active patients only.

### `GET /api/patients/:id`

- `200` → the patient row plus `riskFactors`: the most recent risk-factors entry (see below), or `null` if the patient has none yet. Works the same for an archived patient (`archived_at` is then set).
- `404` → `PATIENT_NOT_FOUND`

### `PATCH /api/patients/:id`

Partial update — send only the fields that changed. Same field rules as create, except `exam_date` is never defaulted here — omit it to leave it unchanged.

Body: any subset of `{ first_name, last_name, dob, sex, exam_date }`.

- `200` → the updated patient row
- `404` → `PATIENT_NOT_FOUND`
- `409` → `PATIENT_ARCHIVED` (an archived patient is read-only until restored; checked before the body is validated)
- `400` → same codes as create, for whichever field was sent and is invalid

### Archive and restore (since 2026-12-21)

**There is no delete endpoint, for anything.** `DELETE /api/patients/:id`
existed until 2026-12-21 and hard-deleted the patient with every report,
artery row and risk-factors entry (`ON DELETE CASCADE`); it was removed. Any
`DELETE` request now gets `404 NOT_FOUND`. A patient is **archived** instead:

#### `POST /api/patients/:id/archive`

No body. Sets `archived_at` (UTC, `YYYY-MM-DD HH:MM:SS`). Idempotent — archiving
an already archived patient changes nothing and keeps the original date.

- `200` → the patient row, `archived_at` set
- `404` → `PATIENT_NOT_FOUND`

#### `POST /api/patients/:id/restore`

No body. Clears `archived_at`. Idempotent — restoring an active patient
changes nothing.

- `200` → the patient row, `archived_at: null`
- `404` → `PATIENT_NOT_FOUND`

What archiving does, and does not do:

| | Active | Archived |
| --- | --- | --- |
| `GET /api/patients` (default) | listed | not listed (`?archived=true` lists it) |
| `GET /worklist` | listed on its exam date | **never listed** — it must not reappear on the scanner |
| `GET /api/patients/:id`, `GET …/reports`, `GET /api/reports/:id/pdf` | readable | readable, unchanged |
| `PATCH /api/patients/:id`, `POST …/risk-factors`, `POST …/reports` | allowed | `409 PATIENT_ARCHIVED` |

Nothing is removed from the database by archiving, and nothing else can remove
it either: as defence in depth, `ensureNoDeleteTriggers` (`src/db/index.ts`)
installs a `BEFORE DELETE` trigger on `patients`, `risk_factors`, `reports`
and `report_arteries` that aborts the statement (`… rows are never deleted
(medical record)`), whatever code issues it. The foreign keys are still
declared `ON DELETE CASCADE` — turning them into `RESTRICT` would mean
rebuilding `reports` and `risk_factors` on the live database — but the cascade
can no longer start. To remove rows by hand (e.g. test patients before go-live)
the triggers must be dropped first, deliberately, in `sqlite3`; they come back
at the next start.

An existing database is upgraded on the next start: `ensureArchivedAtColumn`
adds the nullable column (every existing patient stays active) and the
triggers are created with `IF NOT EXISTS`. No data is rewritten.

There is no authentication yet, so anyone reaching the API can archive and
restore. The audit entry for both will be written in `changeArchiveState`
(`src/routes/patients.ts`) — the single code path behind the two routes
(roadmap B2).

## Risk factors

Risk-factors entries are **append-only** — each call creates a new dated entry; there is no update/delete for a past entry, and no endpoint to list the full history (only the latest, via `GET /api/patients/:id`).

### `POST /api/patients/:id/risk-factors`

Body: any subset of the boolean fields below. Omitted fields default to `false`.

```json
{
  "diabetes": true,
  "hypertension": false,
  "cholesterol": false,
  "obesity": false,
  "vertigo": false,
  "carotid_bruit": false,
  "avc": false,
  "smoking": false
}
```

- `201` → the created entry: `{ id, patient_id, diabetes, hypertension, cholesterol, obesity, vertigo, carotid_bruit, avc, smoking, created_at, updated_at }` (booleans come back as `0`/`1`, matching SQLite storage)
- `404` → `PATIENT_NOT_FOUND`
- `409` → `PATIENT_ARCHIVED`
- `400` → `RISK_FACTOR_VALUE_INVALID` (a field was sent with a non-boolean value)

## Reports

Reports are **append-only** — each call creates a new report; there is no
update/delete endpoint, and a patient can accumulate multiple reports over
time (re-exams). `exam_date` here is independent of the patient's
`exam_date` — it's snapshotted at report creation, not looked up live.

### `POST /api/patients/:id/reports`

Arterial-only scope (TSA / aorte abdominale / membres inférieurs) — see
`docs/report-module.md`'s 2026-08-17 revision note for why this replaced the
original carotide/artère+veine membre sup/inf shape.

Body (`doctor_name` and `exam_date` required, everything else optional):

```json
{
  "doctor_name": "Dr. Martin",
  "exam_date": "2026-08-13",
  "correspondant_dossier": "Dr. Petit",
  "indication": "Bilan vasculaire (tabagisme, hypertension)",
  "tsa": {
    "imt_droit": 0.62,
    "imt_gauche": 0.64,
    "aci_acc_ratio_droit": 0.81,
    "aci_acc_ratio_gauche": 0.81,
    "findings_text": "Plaques athéromateuses bilatérales…"
  },
  "aorte_abdominale": {
    "diametre": "14 à 18 mm",
    "findings_text": "Anévrisme fusiforme sous-rénal…"
  },
  "membres_inferieurs": {
    "pression_cheville_droite": 120,
    "pression_cheville_gauche": 130,
    "pression_bras_droit": 130,
    "pression_bras_gauche": 140,
    "findings_text": "Athéromatose diffuse…",
    "arteres": {
      "droite": {
        "afc": { "vsm": 90, "spectre": "triphasique" },
        "afs": { "spectre": "monophasique" }
      },
      "gauche": {}
    }
  },
  "conclusion": "Athéromatose polyvasculaire."
}
```

Omitted top-level or nested fields default to `""` (text), `null` (numbers),
or `false` (`aorte_abdominale.anevrisme`).

`membres_inferieurs.arteres` is optional and structures per-artery findings:
`{ [side]: { [artery]: { vsm, spectre } } }`, `side` one of `droite`/`gauche`,
`artery` one of `afc`/`afs`/`poplitee`/`tibiale_anterieure`/
`tibiale_posterieure`/`fibulaire` (see `docs/report-module.md`'s 2026-09-01
"structured per-artery entry" revision). An omitted side, an omitted artery,
or `spectre: ""` all mean "not examined" — sparse input in, sparse rows
stored. `spectre` must be `""`, `monophasique`, `diphasique`, or
`triphasique`; `vsm` must be a number or omitted. An unknown side/artery key,
an invalid `spectre`, a non-numeric `vsm`, or an array anywhere in the shape
→ `400 REPORT_FIELD_INVALID` (the existing code, no new one). Flux is never
sent — it's derived server-side (PDF) from `spectre` via `fluxForSpectre`.

`aorte_abdominale.anevrisme` and `anevrisme_diametre_mm` are **deprecated as of
2026-09-01** and no longer sent by the report builder or rendered in the PDF —
the aorta's Normal/Ectasie/Anévrisme band is derived from `diametre` instead
(see `docs/report-module.md`). They are still accepted and still stored, so the
columns keep whatever past reports recorded; do not send them in new clients.

Each of the four `membres_inferieurs` pressures is optional (omit it or send
`null` for "not measured"), but a provided one must be a finite number
**> 0 and ≤ 400 mmHg** (`PRESSURE_MAX_MMHG`, `src/validation/reports.ts`) —
otherwise `400 PRESSURE_OUT_OF_RANGE`. `0` is refused, not read as "not
measured". A non-number (a string, `true`, …) is `400 REPORT_FIELD_INVALID` as
for every other numeric field. The bound is a typo/unit guard, not a clinical
threshold; the form's amber "valeur inhabituelle" hint (< 60 or > 300) is a
separate, non-blocking nudge inside that range.

IPS (`mi_ips_droit`/`mi_ips_gauche`) is **not** an input — the server computes
it per side (ankle ÷ higher of the two brachial pressures, confirmed formula,
see `docs/report-module.md`) and returns it in the response. A side's IPS
needs **that side's ankle pressure plus both arm pressures**; the other ankle
is not required, so one side can have an IPS while the other is `null`.
`computeIps` (`src/db/reports.ts`) returns `null` — never `Infinity` or `NaN` —
when one of those three values is missing, zero, negative or not finite.

- `201` → the created report row: `{ id, patient_id, doctor_name, exam_date, correspondant_dossier, indication, tsa_imt_droit, tsa_imt_gauche, tsa_aci_acc_ratio_droit, tsa_aci_acc_ratio_gauche, tsa_findings_text, aorte_diametre, aorte_anevrisme, aorte_anevrisme_diametre_mm, aorte_findings_text, mi_pression_cheville_droite, mi_pression_cheville_gauche, mi_pression_bras_droit, mi_pression_bras_gauche, mi_ips_droit, mi_ips_gauche, mi_findings_text, conclusion, created_at, arteres }` (`aorte_anevrisme` comes back as `0`/`1`, matching SQLite storage; `arteres` is the same sparse `{ [side]: { [artery]: { vsm, spectre } } }` shape as the request, reflecting only the artery rows actually stored, and is appended after `created_at` since `createReport` returns `{ ...row, arteres }`)
- `404` → `PATIENT_NOT_FOUND`
- `409` → `PATIENT_ARCHIVED` (no new report for an archived patient; restore it first)
- `400` → `DOCTOR_NAME_REQUIRED` | `EXAM_DATE_REQUIRED` | `EXAM_DATE_INVALID` | `REPORT_FIELD_INVALID` | `PRESSURE_OUT_OF_RANGE`

### `GET /api/patients/:id/reports`

Paginated and **slim**: a patient file accumulates reports for years, so this
endpoint returns only what a list view renders and never the artery join. Read
one full report with `GET /api/reports/:id/pdf`, or `getReport` in-process.

Query params (both optional):

- `limit` — default `10`, hard maximum `100`. A value above the maximum is
  **clamped** (a legitimate ask the server declines to fully honour); `0`,
  negative, fractional or non-numeric values are **rejected**. An empty value
  (`?limit=`) counts as absent.
- `offset` — default `0`. Same rules, except `0` is valid. An offset past the
  end returns an empty `items` array, not an error.

- `200` → `{ items, total, limit, offset }`, newest first (`created_at DESC, id DESC`).
  Each item is `{ id, patient_id, exam_date, created_at }` — nothing else, and no `arteres`.
  `total` is the patient's full report count, independent of the page, so a caller
  can show a real count and work out whether more rows exist
  (`offset + items.length < total`). `limit` echoes the value actually applied
  after clamping.
- `400` → `REPORT_PAGINATION_INVALID`
- `404` → `PATIENT_NOT_FOUND` (checked before the query is validated, matching `POST`)

### `GET /api/reports/:id/pdf`

- `200` → `Content-Type: application/pdf`, the rendered report: a letterhead
  (doctor identity left, clinic address right — sourced from `clinic_settings`,
  see the Settings section below) → INDICATION → TECHNIQUE → RÉSULTATS (TSA /
  Aorte abdominale / Membres inférieurs) → CONCLUSION, plus patient identity
  and risk factors. TECHNIQUE is built from `mindray_characteristics` +
  `mindray_service_date`; if both are unset it falls back to a generic
  sentence. RÉSULTATS **omits any region with no data entered** (header, fields
  and reference note); if all three are empty it prints "Aucun résultat
  renseigné.". Membres inférieurs prints each side's IPS followed by one
  indented line per examined artery (name in bold, VSM/Spectre/derived Flux in
  regular text) — see `docs/report-module.md`'s 2026-09-01 "structured
  per-artery entry" revision; the four raw pressures no longer print. Multi-page
  reports repeat the patient identity at the top of each continuation page and
  carry a `Page n/N` footer. Dates render dd/mm/yyyy.
- `404` → `REPORT_NOT_FOUND`

The PDF embeds **Liberation Sans** from `assets/fonts/` (SIL OFL, committed —
no runtime download) rather than a pdf-lib built-in font: the built-ins are
CP1252-only and throw on `≥`, `≤`, `→`, which the doctor's free text contains.
Don't swap it back to `StandardFonts`. See `docs/report-module.md`'s
2026-09-01 revision.

## Settings

Clinic identity settings are a **singleton** — always exactly one row
(`id` pinned to 1), pre-seeded by `schema.sql`. No create/delete endpoint;
`PUT` always updates the same row. Used to populate the report PDF's
letterhead and TECHNIQUE paragraph (see `docs/report-module.md`'s
2026-08-24 revision).

### `GET /api/settings`

- `200` → `{ id: 1, doctor_name, professional_membership, rpps_number, adeli_number, address, mindray_service_date, mindray_characteristics, updated_at }` — all string fields default to `""` and `mindray_service_date` defaults to `null` until first saved.

### `PUT /api/settings`

Body: any subset omitted defaults to `""` (or `null` for `mindray_service_date`) — this is a full replace, not a partial patch.

```json
{
  "doctor_name": "Dr Pembele",
  "professional_membership": "Membre de la société française de radiologie",
  "rpps_number": "12345678901",
  "adeli_number": "939912345",
  "address": "6 avenue Yuri Gagarine 93270 Sevran",
  "mindray_service_date": "2020-03-01",
  "mindray_characteristics": "Mindray Resona 7, sonde linéaire L14-5"
}
```

- `200` → the updated settings row (same shape as `GET`)
- `400` → `SETTINGS_FIELD_INVALID` (a text field wasn't a string) | `MINDRAY_SERVICE_DATE_INVALID` (malformed or not a real calendar date; omit or send `""`/`null` to clear it)

## Worklist

### `GET /worklist?date=YYYY-MM-DD` (also `GET /api/worklist?date=…`)

Read-only, used by the standalone `packages/dicom-bridge` DICOM SCP (see its
README) — nothing in this app calls it. `date` must be a real calendar date.

- `200` → **active** patients whose `exam_date` matches, ordered by `created_at`: `[{ id, first_name, last_name, dob, sex, exam_date, accession_number, created_at, updated_at, archived_at, additional_patient_history }, ...]` (empty array if none match). Archived patients are never returned (`archived_at` is therefore always `null` here), so they do not appear on the scanner; restoring one brings it back.
  - `additional_patient_history` — the patient's latest risk-factors entry as one French line (`"Diabète, HTA, Tabagisme"`), built by `formatRiskFactorList` from `shared-labels` — the same text and order as the report PDF's "Bilan vasculaire" line. `null` when no factor is set. The bridge maps it to DICOM `AdditionalPatientHistory` (0010,21B0).
- `400` → `DATE_INVALID` (missing, malformed, or calendar-invalid date)

## Out of scope (do not assume these exist)

Deleting anything (a patient, a risk-factors entry, a report — patients are archived instead, see "Archive and restore"), editing a past risk-factors entry, listing full risk-factors history, editing a past report, search/filter on the patient list beyond `?archived=`. Wiring patient creation into the DICOM worklist bridge is also out of scope here — see `docs/dicom-worklist-bridge.md`.

IPS/ABI calculation is implemented (see the Reports section above) — the formula was confirmed with the doctor, this is not out of scope.
