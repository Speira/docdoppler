# DocDoppler

Clinic app for vascular echo-Doppler exams: secretary intake (patient
identity + medical history) and a doctor-facing report builder. Local-only,
single-clinic-LAN, no auth for MVP — see `CLAUDE.md` for the full set of
non-negotiable constraints before making changes.

## Packages

- **`packages/api-gateway`** — Node/Express + SQLite backend. `pnpm dev` runs it on `http://127.0.0.1:3000`; routes are under `/api`. See its README for the HTTP API.
- **`packages/client-secretary`** — React/TanStack Start frontend: secretary intake screen and doctor report builder (`/reports`). Routes (`src/routes/`) are thin — logic lives in `src/features/<name>Features/`:
  - `/` → `homeFeatures/Home.tsx` — landing page (nav cards + stats)
  - `/patients` → `patientFeatures/PatientList.tsx` — patient list
  - `/patients/add` → `patientFeatures/PatientCreate.tsx` — create a patient
  - `/patients/$patientId` → `patientFeatures/PatientEdit.tsx` — edit, report history
  - `/reports` → redirects to `/patients`
  - `/reports/$patientId` → `reportFeatures/ReportBuilder.tsx` — findings entry + PDF
  - `/settings` → `settingsFeatures/SettingsForm.tsx` — clinic identity settings
- **`packages/shared-labels`** — shared French label constants (vessel sections, risk factors) used by both `api-gateway`'s PDF generation and `client-secretary`'s report builder form.
- **`packages/dicom-bridge`** — standalone Python DICOM Modality Worklist SCP for the clinic's Mindray ME8. Not wired into the main app — see its README and `docs/dicom-worklist-bridge.md` for why and its current validation status.

## Setup

The JS packages (`api-gateway`, `client-secretary`, `shared-labels`) form a
real pnpm workspace — install once from the repo root, not per-package:

```bash
pnpm install
```

Run the backend and frontend (each `pnpm dev` in its own terminal):

```bash
cd packages/api-gateway && pnpm dev
cd packages/client-secretary && pnpm dev
```

Production — one process, one port, API and frontend together (always install
with `pnpm install --frozen-lockfile`: some TanStack packages are pinned to
`latest` and a plain install upgrades them):

```bash
pnpm build                 # API type-check + frontend build (packages/client-secretary/dist/client)
HOST=0.0.0.0 pnpm start    # then open http://<server-address>:3000/ from any computer on the clinic LAN
```

Sign-in is required: create the accounts once with
`pnpm --filter @speira-docdoppler/api-gateway run users -- create <name> --role secretary|doctor`
(same `DATA_DIR`/`DB_PATH` as the server). For HTTPS set `TLS_CERT_FILE` and
`TLS_KEY_FILE` (see `deploy/tls/README.md`); without them the server speaks plain
HTTP, which is meant for development only.

The frontend is a single-page app served by `api-gateway`; the JSON API lives
under `/api` (`/worklist` is also kept unprefixed for the DICOM bridge). `HOST`
defaults to `127.0.0.1` (this machine only). See `packages/api-gateway/README.md`
for `HOST`, `PORT`, `DATA_DIR`, `DB_PATH`, `STATIC_DIR`. In development the vite
dev server (port 3001) proxies `/api` to the API (`API_PROXY_TARGET` to change
the target); `http://localhost:3000/` then shows the last production build, not
the live dev frontend.

Other top-level directories:

- `deploy/systemd/` — sandboxed units, firewall and install guide; `deploy/tls/` —
  self-signed certificate scripts and browser trust guide; `deploy/README.md` — update and rollback.
- `deploy/backup/` — encrypted (GnuPG) backup + restore scripts for the SQLite
  database, example systemd timer, operator README. `bash deploy/backup/test.sh`.
- `tools/scrub-sr/` — DICOM SR anonymiser + verifier, for sharing a sample
  outside the clinic. Runs with the bridge's venv.
- `docs/compliance/` — feature classification, data inventory, intended-purpose
  draft (French, for the doctor to sign).

`packages/dicom-bridge` has its own Python setup — see `packages/dicom-bridge/README.md`.

## Tests

```bash
pnpm test        # from the root: api-gateway, client-secretary, shared-labels
pnpm typecheck   # api-gateway
cd packages/dicom-bridge && .venv/bin/pytest
packages/dicom-bridge/.venv/bin/python -m pytest tools/scrub-sr
bash deploy/backup/test.sh
```

## Docs

- `CLAUDE.md` — project constraints and data model (read this first)
- `docs/roadmap.md` — what remains before real-patient use (install, security, validation, GDPR/contracts), SR import, and options for reaching other practices; includes the gates and open questions
- `docs/report-module.md` — doctor report builder spec (implemented, including IPS/ABI — formula confirmed from real doctor documents)
- `docs/dicom-worklist-bridge.md` — Mindray-side DICOM configuration notes and open questions
- `packages/dicom-bridge/checklist.md` — what to capture on the next clinic visit to unblock the SR parser (take it on site)
- `docs/superpowers/specs/` and `docs/superpowers/plans/` — design docs and implementation plans for past and in-progress feature work
