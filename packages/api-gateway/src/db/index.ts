import Database from "better-sqlite3";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  SPECTRE_OPTIONS,
  classifyAorteDiameter,
  fluxForSpectre,
} from "@speira-docdoppler/shared-labels";
import { loadConfig } from "../config.js";
import { formatAccessionNumber } from "./patients.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCHEMA_PATH = path.join(__dirname, "schema.sql");

export function createConnection(dbPath: string): Database.Database {
  const db = new Database(dbPath);
  db.pragma("foreign_keys = ON");
  db.exec(readFileSync(SCHEMA_PATH, "utf8"));
  ensureExamDateColumn(db);
  ensureAccessionNumberColumn(db);
  ensureSexAllowsOther(db);
  // After ensureSexAllowsOther on purpose: that migration rebuilds `patients`
  // from an explicit column list (so it must not run on a table that already
  // has archived_at) and DROP TABLE takes the table's triggers with it.
  ensureArchivedAtColumn(db);
  ensureNoDeleteTriggers(db);
  ensureAuditLogAppendOnly(db);
  ensureReportLifecycle(db);
  return db;
}

function columnNames(db: Database.Database, table: string): Set<string> {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  return new Set(columns.map((column) => column.name));
}

const SOURCE_COLUMN = (name: string) =>
  `${name} TEXT NOT NULL DEFAULT 'computed' CHECK (${name} IN ('computed', 'entered'))`;
const SWITCH_COLUMN = (name: string) =>
  `${name} INTEGER NOT NULL DEFAULT 1 CHECK (${name} IN (0, 1))`;

/** Columns added on 2026-12-21, as `ALTER TABLE … ADD COLUMN` definitions. */
const LIFECYCLE_COLUMNS: Record<string, [name: string, definition: string][]> = {
  reports: [
    ["status", "status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'validated'))"],
    ["validated_at", "validated_at TEXT"],
    ["validated_by_user_id", "validated_by_user_id INTEGER"],
    ["validated_by_name", "validated_by_name TEXT"],
    ["updated_at", "updated_at TEXT"],
    ["revision", "revision INTEGER NOT NULL DEFAULT 1"],
    ["mi_ips_droit_source", SOURCE_COLUMN("mi_ips_droit_source")],
    ["mi_ips_gauche_source", SOURCE_COLUMN("mi_ips_gauche_source")],
    ["aorte_band", "aorte_band TEXT NOT NULL DEFAULT ''"],
    ["aorte_band_source", SOURCE_COLUMN("aorte_band_source")],
  ],
  report_arteries: [
    ["flux", "flux TEXT NOT NULL DEFAULT ''"],
    ["flux_source", SOURCE_COLUMN("flux_source")],
  ],
  clinic_settings: [
    ["propose_aorte_band", SWITCH_COLUMN("propose_aorte_band")],
    ["propose_flux", SWITCH_COLUMN("propose_flux")],
    ["print_reference_notes", SWITCH_COLUMN("print_reference_notes")],
  ],
};

export const ONE_DRAFT_PER_PATIENT_INDEX = "idx_reports_one_draft_per_patient";

// Draft → validated lifecycle, frozen PDF and provenance (roadmap C3, C4, F2),
// added 2026-12-21. Idempotent, and safe on a database created before it:
//
// - Every report that already exists becomes a DRAFT (the column default).
//   Nothing had been used on real patients yet, and a report nobody explicitly
//   validated must not pass for one that was.
// - The derived values those reports used to get at print time (aorta band,
//   Flux) are written into the new columns once, with the same functions, so
//   a legacy draft still prints what it printed before — as 'computed'.
// - The guards live in SQLite itself, like the delete guards above: a
//   validated report, its artery rows and its stored PDF cannot be modified,
//   whatever code tries.
export function ensureReportLifecycle(db: Database.Database): void {
  db.transaction(() => {
    const added = new Set<string>();
    for (const [table, columns] of Object.entries(LIFECYCLE_COLUMNS)) {
      const existing = columnNames(db, table);
      for (const [name, definition] of columns) {
        if (existing.has(name)) continue;
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${definition}`);
        added.add(`${table}.${name}`);
      }
    }

    // Backfills run only in the pass that added the column, before the
    // immutability triggers exist (first pass) — and legacy rows are drafts.
    if (added.has("reports.updated_at")) {
      db.exec("UPDATE reports SET updated_at = created_at WHERE updated_at IS NULL");
    }
    if (added.has("reports.aorte_band")) {
      const rows = db
        .prepare("SELECT id, aorte_diametre FROM reports WHERE aorte_diametre <> ''")
        .all() as { id: number; aorte_diametre: string }[];
      const update = db.prepare("UPDATE reports SET aorte_band = ? WHERE id = ?");
      for (const row of rows) update.run(classifyAorteDiameter(row.aorte_diametre), row.id);
    }
    if (added.has("report_arteries.flux")) {
      const update = db.prepare("UPDATE report_arteries SET flux = ? WHERE spectre = ?");
      for (const spectre of SPECTRE_OPTIONS) {
        const flux = fluxForSpectre(spectre);
        if (flux !== null) update.run(flux, spectre);
      }
    }

    db.exec(`
      CREATE TRIGGER IF NOT EXISTS reports_start_as_draft
      BEFORE INSERT ON reports
      WHEN NEW.status <> 'draft'
      BEGIN
        SELECT RAISE(ABORT, 'reports: a report starts as a draft');
      END;
      CREATE TRIGGER IF NOT EXISTS reports_validated_no_update
      BEFORE UPDATE ON reports
      WHEN OLD.status = 'validated'
      BEGIN
        SELECT RAISE(ABORT, 'reports: a validated report is never modified');
      END;
      CREATE TRIGGER IF NOT EXISTS reports_validation_complete
      BEFORE UPDATE ON reports
      WHEN NEW.status = 'validated' AND (
        NEW.validated_at IS NULL
        OR NEW.validated_by_user_id IS NULL
        OR NEW.validated_by_name IS NULL
        OR NOT EXISTS (SELECT 1 FROM report_documents WHERE report_id = NEW.id)
      )
      BEGIN
        SELECT RAISE(ABORT, 'reports: validation needs who, when and the issued PDF');
      END;
      CREATE TRIGGER IF NOT EXISTS report_arteries_validated_no_insert
      BEFORE INSERT ON report_arteries
      WHEN (SELECT status FROM reports WHERE id = NEW.report_id) = 'validated'
      BEGIN
        SELECT RAISE(ABORT, 'report_arteries: a validated report is never modified');
      END;
      CREATE TRIGGER IF NOT EXISTS report_arteries_validated_no_update
      BEFORE UPDATE ON report_arteries
      WHEN (SELECT status FROM reports WHERE id = OLD.report_id) = 'validated'
        OR (SELECT status FROM reports WHERE id = NEW.report_id) = 'validated'
      BEGIN
        SELECT RAISE(ABORT, 'report_arteries: a validated report is never modified');
      END;
      CREATE TRIGGER IF NOT EXISTS report_documents_only_while_validating
      BEFORE INSERT ON report_documents
      WHEN (SELECT status FROM reports WHERE id = NEW.report_id) IS NOT 'draft'
      BEGIN
        SELECT RAISE(ABORT, 'report_documents: the PDF is stored once, when the report is validated');
      END;
      CREATE TRIGGER IF NOT EXISTS report_documents_no_update
      BEFORE UPDATE ON report_documents
      BEGIN
        SELECT RAISE(ABORT, 'report_documents: rows are never modified (issued document)');
      END;
      CREATE TRIGGER IF NOT EXISTS report_documents_no_delete
      BEFORE DELETE ON report_documents
      BEGIN
        SELECT RAISE(ABORT, 'report_documents: rows are never deleted (issued document)');
      END;
    `);

    // At most one draft per patient. The API refuses a second one itself
    // (REPORT_DRAFT_EXISTS); the index is the backstop. It cannot be created
    // while a patient holds several drafts — only possible for reports written
    // before the lifecycle existed, all of which became drafts above — so it is
    // retried on every start and appears once those are validated.
    const duplicates = db
      .prepare(
        `SELECT 1 FROM reports WHERE status = 'draft'
         GROUP BY patient_id HAVING COUNT(*) > 1 LIMIT 1`,
      )
      .get();
    if (!duplicates) {
      db.exec(
        `CREATE UNIQUE INDEX IF NOT EXISTS ${ONE_DRAFT_PER_PATIENT_INDEX}
         ON reports(patient_id) WHERE status = 'draft'`,
      );
    }
  })();
}

// `archived_at` (NULL = active) replaced patient deletion on 2026-12-21.
// schema.sql's CREATE TABLE IF NOT EXISTS leaves an existing table alone, so a
// database created before that date gets the column here. Every existing
// patient stays active: the column is nullable with no default.
export function ensureArchivedAtColumn(db: Database.Database): void {
  const columns = db.prepare("PRAGMA table_info(patients)").all() as {
    name: string;
  }[];
  if (!columns.some((column) => column.name === "archived_at")) {
    db.exec("ALTER TABLE patients ADD COLUMN archived_at TEXT");
  }
}

/** Tables whose rows are medical records: the app never deletes from them. */
export const NEVER_DELETED_TABLES = [
  "patients",
  "risk_factors",
  "reports",
  "report_arteries",
] as const;

// Defence in depth behind the API having no delete route: a DELETE on a
// medical-record table aborts inside SQLite itself, whatever code issued it.
// The foreign keys are still declared ON DELETE CASCADE (changing that means
// rebuilding `reports` and `risk_factors` on a live database), but the cascade
// can no longer start, because the parent row cannot be deleted. Triggers are
// added with IF NOT EXISTS, so this applies to an existing database as-is.
// DROP TABLE does not fire them, which the table rebuild above relies on.
export function ensureNoDeleteTriggers(db: Database.Database): void {
  for (const table of NEVER_DELETED_TABLES) {
    db.exec(`
      CREATE TRIGGER IF NOT EXISTS ${table}_no_delete
      BEFORE DELETE ON ${table}
      BEGIN
        SELECT RAISE(ABORT, '${table}: rows are never deleted (medical record)');
      END;
    `);
  }
}

// The audit log (roadmap B2) is append-only inside SQLite itself: an UPDATE or
// a DELETE on it aborts, whatever code issues it. The `users`, `sessions` and
// `audit_log` tables themselves reach an existing database through
// schema.sql's CREATE TABLE IF NOT EXISTS; only the triggers are added here,
// with IF NOT EXISTS, so this step is idempotent.
export function ensureAuditLogAppendOnly(db: Database.Database): void {
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS audit_log_no_update
    BEFORE UPDATE ON audit_log
    BEGIN
      SELECT RAISE(ABORT, 'audit_log: rows are never modified (append-only)');
    END;
    CREATE TRIGGER IF NOT EXISTS audit_log_no_delete
    BEFORE DELETE ON audit_log
    BEGIN
      SELECT RAISE(ABORT, 'audit_log: rows are never deleted (append-only)');
    END;
    CREATE TRIGGER IF NOT EXISTS users_no_delete
    BEFORE DELETE ON users
    BEGIN
      SELECT RAISE(ABORT, 'users: accounts are disabled, never deleted');
    END;
  `);
}

export function ensureExamDateColumn(db: Database.Database): void {
  const columns = db.prepare("PRAGMA table_info(patients)").all() as {
    name: string;
  }[];
  const hasExamDate = columns.some((column) => column.name === "exam_date");
  if (!hasExamDate) {
    // SQLite's ALTER TABLE ADD COLUMN only allows a constant literal default
    // (CURRENT_DATE and expressions are rejected), so backfill in a second step.
    // Backfilled rows get today's date (the migration date) as a placeholder,
    // not their actual historical exam date, which this schema has no record of.
    db.exec("ALTER TABLE patients ADD COLUMN exam_date TEXT NOT NULL DEFAULT ''");
    db.exec("UPDATE patients SET exam_date = CURRENT_DATE");
  }
}

export function ensureAccessionNumberColumn(db: Database.Database): void {
  const columns = db.prepare("PRAGMA table_info(patients)").all() as {
    name: string;
  }[];
  const hasColumn = columns.some(
    (column) => column.name === "accession_number",
  );
  if (!hasColumn) {
    db.exec(
      "ALTER TABLE patients ADD COLUMN accession_number TEXT NOT NULL DEFAULT ''",
    );
    backfillAccessionNumbers(db);
  }
}

// The patients table shipped with CHECK (sex IN ('M', 'F')). Widening it to
// include the DICOM "O" (other) code means rebuilding the table: SQLite has no
// ALTER TABLE for a CHECK constraint, and `CREATE TABLE IF NOT EXISTS` in
// schema.sql leaves an existing table's definition alone.
export function ensureSexAllowsOther(db: Database.Database): void {
  const row = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'patients'")
    .get() as { sql: string } | undefined;
  if (!row) return;
  const check = /CHECK\s*\(\s*sex\s+IN\s*\(([^)]*)\)/i.exec(row.sql);
  if (!check || check[1].includes("'O'")) return;

  // Follow SQLite's documented table-redefinition recipe: foreign keys off
  // (children point at patients(id) and must survive the drop), copy into a new
  // table, swap the names, then put the trigger back and re-check the keys.
  db.pragma("foreign_keys = OFF");
  try {
    db.exec(`
      BEGIN;
      CREATE TABLE patients_new (
        id               INTEGER PRIMARY KEY AUTOINCREMENT,
        first_name       TEXT NOT NULL,
        last_name        TEXT NOT NULL,
        dob              TEXT NOT NULL,
        sex              TEXT NOT NULL CHECK (sex IN ('M', 'F', 'O')),
        exam_date        TEXT NOT NULL DEFAULT CURRENT_DATE,
        accession_number TEXT NOT NULL DEFAULT '',
        created_at       TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at       TEXT NOT NULL DEFAULT (datetime('now'))
      );
      INSERT INTO patients_new
        (id, first_name, last_name, dob, sex, exam_date, accession_number, created_at, updated_at)
        SELECT id, first_name, last_name, dob, sex, exam_date, accession_number, created_at, updated_at
        FROM patients;
      DROP TABLE patients;
      ALTER TABLE patients_new RENAME TO patients;
      CREATE TRIGGER IF NOT EXISTS patients_set_updated_at
      AFTER UPDATE ON patients
      BEGIN
        UPDATE patients SET updated_at = datetime('now') WHERE id = NEW.id;
      END;
      COMMIT;
    `);
  } catch (error) {
    db.exec("ROLLBACK;");
    throw error;
  } finally {
    db.pragma("foreign_keys = ON");
  }
  const violations = db.pragma("foreign_key_check") as unknown[];
  if (violations.length > 0) {
    throw new Error("Migration du sexe : contraintes de clés étrangères rompues.");
  }
}

function backfillAccessionNumbers(db: Database.Database): void {
  const rows = db
    .prepare("SELECT id, exam_date FROM patients ORDER BY exam_date, id")
    .all() as { id: number; exam_date: string }[];
  const sequenceByDate = new Map<string, number>();
  for (const row of rows) {
    const sequence = (sequenceByDate.get(row.exam_date) ?? 0) + 1;
    sequenceByDate.set(row.exam_date, sequence);
    db.prepare("UPDATE patients SET accession_number = ? WHERE id = ?").run(
      formatAccessionNumber(row.exam_date, sequence),
      row.id,
    );
  }
}

let instance: Database.Database | undefined;

// Process-wide connection. `dbPath` only matters on the first call; it defaults
// to the DB_PATH / DATA_DIR environment configuration (see config.ts).
export function getDb(dbPath: string = loadConfig().dbPath): Database.Database {
  if (!instance) {
    mkdirSync(path.dirname(dbPath), { recursive: true });
    instance = createConnection(dbPath);
  }
  return instance;
}
