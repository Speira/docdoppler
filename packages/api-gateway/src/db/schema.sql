CREATE TABLE IF NOT EXISTS patients (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  first_name       TEXT NOT NULL,
  last_name        TEXT NOT NULL,
  dob              TEXT NOT NULL,
  sex              TEXT NOT NULL CHECK (sex IN ('M', 'F', 'O')),
  exam_date        TEXT NOT NULL DEFAULT CURRENT_DATE,
  accession_number TEXT NOT NULL DEFAULT '',
  created_at       TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at       TEXT NOT NULL DEFAULT (datetime('now')),
  -- NULL = active. A patient is never deleted, only archived (and restorable):
  -- the file and every report stay readable. Existing databases get this
  -- column from ensureArchivedAtColumn in index.ts.
  archived_at      TEXT
);

CREATE TRIGGER IF NOT EXISTS patients_set_updated_at
AFTER UPDATE ON patients
BEGIN
  UPDATE patients SET updated_at = datetime('now') WHERE id = NEW.id;
END;

CREATE TABLE IF NOT EXISTS risk_factors (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  patient_id    INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  diabetes      INTEGER NOT NULL DEFAULT 0 CHECK (diabetes IN (0, 1)),
  hypertension  INTEGER NOT NULL DEFAULT 0 CHECK (hypertension IN (0, 1)),
  cholesterol   INTEGER NOT NULL DEFAULT 0 CHECK (cholesterol IN (0, 1)),
  obesity       INTEGER NOT NULL DEFAULT 0 CHECK (obesity IN (0, 1)),
  vertigo       INTEGER NOT NULL DEFAULT 0 CHECK (vertigo IN (0, 1)),
  carotid_bruit INTEGER NOT NULL DEFAULT 0 CHECK (carotid_bruit IN (0, 1)),
  avc           INTEGER NOT NULL DEFAULT 0 CHECK (avc IN (0, 1)),
  smoking       INTEGER NOT NULL DEFAULT 0 CHECK (smoking IN (0, 1)),
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TRIGGER IF NOT EXISTS risk_factors_set_updated_at
AFTER UPDATE ON risk_factors
BEGIN
  UPDATE risk_factors SET updated_at = datetime('now') WHERE id = NEW.id;
END;

CREATE INDEX IF NOT EXISTS idx_risk_factors_patient_id ON risk_factors(patient_id);

-- Arterial-only scope (TSA / aorte abdominale / membres inférieurs) — see
-- docs/report-module.md's 2026-08-17 revision note. This table has never
-- held real data, so it's defined directly rather than migrated.
CREATE TABLE IF NOT EXISTS reports (
  id                            INTEGER PRIMARY KEY AUTOINCREMENT,
  patient_id                    INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  doctor_name                   TEXT NOT NULL,
  exam_date                     TEXT NOT NULL,
  correspondant_dossier         TEXT NOT NULL DEFAULT '',
  indication                    TEXT NOT NULL DEFAULT '',
  tsa_imt_droit                 REAL,
  tsa_imt_gauche                REAL,
  tsa_aci_acc_ratio_droit       REAL,
  tsa_aci_acc_ratio_gauche      REAL,
  tsa_findings_text             TEXT NOT NULL DEFAULT '',
  aorte_diametre                TEXT NOT NULL DEFAULT '',
  aorte_anevrisme               INTEGER NOT NULL DEFAULT 0 CHECK (aorte_anevrisme IN (0, 1)),
  aorte_anevrisme_diametre_mm   REAL,
  aorte_findings_text           TEXT NOT NULL DEFAULT '',
  mi_pression_cheville_droite   REAL,
  mi_pression_cheville_gauche   REAL,
  mi_pression_bras_droit        REAL,
  mi_pression_bras_gauche       REAL,
  mi_ips_droit                  REAL,
  mi_ips_gauche                 REAL,
  mi_findings_text              TEXT NOT NULL DEFAULT '',
  conclusion                    TEXT NOT NULL DEFAULT '',
  created_at                    TEXT NOT NULL DEFAULT (datetime('now')),
  -- Lifecycle (roadmap C4). A report is a draft until the doctor validates it;
  -- a validated row is immutable (triggers installed by ensureReportLifecycle
  -- in index.ts, which also adds every column below to an existing database).
  -- validated_by_* are copied as they were at that moment, like audit_log.
  status                        TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'validated')),
  validated_at                  TEXT,
  validated_by_user_id          INTEGER,
  validated_by_name             TEXT,
  updated_at                    TEXT,
  -- Bumped on every draft update; validation must name the revision it saw.
  revision                      INTEGER NOT NULL DEFAULT 1,
  -- Provenance of the derived values (roadmap C3): 'computed' = the software's
  -- proposal, recomputed on each draft save; 'entered' = the doctor's own
  -- value (or cleared), never recomputed. mi_ips_* hold the final IPS.
  mi_ips_droit_source           TEXT NOT NULL DEFAULT 'computed' CHECK (mi_ips_droit_source IN ('computed', 'entered')),
  mi_ips_gauche_source          TEXT NOT NULL DEFAULT 'computed' CHECK (mi_ips_gauche_source IN ('computed', 'entered')),
  -- Final aorta band label as printed after the diameter ('' = none printed).
  aorte_band                    TEXT NOT NULL DEFAULT '',
  aorte_band_source             TEXT NOT NULL DEFAULT 'computed' CHECK (aorte_band_source IN ('computed', 'entered'))
);

CREATE INDEX IF NOT EXISTS idx_reports_patient_id ON reports(patient_id);

-- The PDF issued when a report was validated (roadmap F2), generated once, in
-- the same transaction as the status change. Downloads serve these bytes, so
-- an issued report never changes with later edits to the patient, the risk
-- factors or the clinic settings. Contains patient identity and clinical
-- content. Append-only: triggers installed by ensureReportLifecycle.
CREATE TABLE IF NOT EXISTS report_documents (
  report_id    INTEGER PRIMARY KEY REFERENCES reports(id),
  pdf          BLOB NOT NULL,
  sha256       TEXT NOT NULL,
  filename     TEXT NOT NULL,
  generated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Per-artery MI findings, one row per (report, side, artery) actually
-- examined — sparse by design, an artery not examined gets no row. See
-- docs/report-module.md.
CREATE TABLE IF NOT EXISTS report_arteries (
  report_id INTEGER NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  side      TEXT NOT NULL CHECK (side IN ('droite','gauche')),
  artery    TEXT NOT NULL CHECK (artery IN ('afc','afs','poplitee',
                                 'tibiale_anterieure','tibiale_posterieure','fibulaire')),
  vsm       REAL,
  spectre   TEXT NOT NULL DEFAULT ''
            CHECK (spectre IN ('','monophasique','diphasique','triphasique')),
  -- Final Flux clause as printed ('' = none) and where it comes from. Rows are
  -- never deleted, so an artery cleared in a draft keeps an all-empty row,
  -- which every read ignores.
  flux        TEXT NOT NULL DEFAULT '',
  flux_source TEXT NOT NULL DEFAULT 'computed' CHECK (flux_source IN ('computed', 'entered')),
  PRIMARY KEY (report_id, side, artery)
);

-- Single-row clinic identity settings (letterhead, RPPS/Adeli, Mindray
-- service info) — see docs/report-module.md "Clinic identity settings".
-- id is pinned to 1 by the CHECK constraint so there is never more than
-- one row; the INSERT OR IGNORE below guarantees the row always exists.
CREATE TABLE IF NOT EXISTS clinic_settings (
  id                       INTEGER PRIMARY KEY CHECK (id = 1),
  doctor_name              TEXT NOT NULL DEFAULT '',
  professional_membership  TEXT NOT NULL DEFAULT '',
  rpps_number              TEXT NOT NULL DEFAULT '',
  adeli_number             TEXT NOT NULL DEFAULT '',
  address                  TEXT NOT NULL DEFAULT '',
  mindray_service_date     TEXT,
  mindray_characteristics  TEXT NOT NULL DEFAULT '',
  updated_at               TEXT NOT NULL DEFAULT (datetime('now')),
  -- Doctor-editable switches (roadmap C3), all on by default = the behaviour
  -- before they existed. Existing databases: ensureReportLifecycle.
  propose_aorte_band       INTEGER NOT NULL DEFAULT 1 CHECK (propose_aorte_band IN (0, 1)),
  propose_flux             INTEGER NOT NULL DEFAULT 1 CHECK (propose_flux IN (0, 1)),
  print_reference_notes    INTEGER NOT NULL DEFAULT 1 CHECK (print_reference_notes IN (0, 1))
);

INSERT OR IGNORE INTO clinic_settings (id) VALUES (1);

-- Staff accounts (roadmap B1). Two roles, no sign-up: rows are created and
-- managed by the `users` CLI on the clinic machine. An account is disabled,
-- never deleted, so audit_log rows always resolve. `password_hash` is a
-- self-describing scrypt string (see src/auth/passwords.ts). Time columns
-- used for arithmetic (lockout, sessions) are Unix milliseconds.
CREATE TABLE IF NOT EXISTS users (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  username            TEXT NOT NULL UNIQUE,
  display_name        TEXT NOT NULL DEFAULT '',
  role                TEXT NOT NULL CHECK (role IN ('secretary', 'doctor')),
  password_hash       TEXT NOT NULL,
  disabled            INTEGER NOT NULL DEFAULT 0 CHECK (disabled IN (0, 1)),
  failed_logins       INTEGER NOT NULL DEFAULT 0,
  locked_until        INTEGER,
  created_at          TEXT NOT NULL DEFAULT (datetime('now')),
  password_changed_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- One row per signed-in browser. Only the SHA-256 of the cookie token is
-- stored, so a copy of the database cannot be replayed as a session.
CREATE TABLE IF NOT EXISTS sessions (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  token_hash   TEXT NOT NULL UNIQUE,
  user_id      INTEGER NOT NULL REFERENCES users(id),
  created_at   INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);

-- Append-only trace of who did what (roadmap B2). No clinical content, no
-- patient name or birth date, no text supplied by the client: only ids, a
-- fixed action code (AUDIT_ACTIONS in src/audit/audit.ts) and an outcome.
-- username/role are copied as they were at the time. UPDATE and DELETE are
-- refused by triggers installed by ensureAuditLogAppendOnly in index.ts.
CREATE TABLE IF NOT EXISTS audit_log (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  user_id        INTEGER,
  username       TEXT,
  role           TEXT,
  action         TEXT NOT NULL,
  patient_id     INTEGER,
  report_id      INTEGER,
  outcome        TEXT NOT NULL CHECK (outcome IN ('success', 'failure', 'denied')),
  client_address TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_audit_log_patient_id ON audit_log(patient_id);
