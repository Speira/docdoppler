import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import {
  createConnection,
  ensureExamDateColumn,
  ensureAccessionNumberColumn,
  ensureSexAllowsOther,
  ensureArchivedAtColumn,
  ensureNoDeleteTriggers,
  NEVER_DELETED_TABLES,
} from "./index.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  archivePatient,
  createPatient,
  listPatients,
  listPatientsByExamDate,
} from "./patients.js";
import { getReport } from "./reports.js";

describe("db schema", () => {
  it("creates the patients and risk_factors tables", () => {
    const db = createConnection(":memory:");
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((row) => (row as { name: string }).name);
    expect(tables).toContain("patients");
    expect(tables).toContain("risk_factors");
  });

  it("enforces foreign keys", () => {
    const db = createConnection(":memory:");
    const fkStatus = db.pragma("foreign_keys", { simple: true });
    expect(fkStatus).toBe(1);
  });

  it("accepts the DICOM 'O' sex value", () => {
    const db = createConnection(":memory:");
    expect(() =>
      db
        .prepare(
          "INSERT INTO patients (first_name, last_name, dob, sex) VALUES (?, ?, ?, ?)",
        )
        .run("Camille", "Dupont", "1958-03-12", "O"),
    ).not.toThrow();
  });

  it("rejects an invalid sex value", () => {
    const db = createConnection(":memory:");
    expect(() =>
      db
        .prepare(
          "INSERT INTO patients (first_name, last_name, dob, sex) VALUES (?, ?, ?, ?)",
        )
        .run("Jean", "Dupont", "1958-03-12", "X"),
    ).toThrow(/CHECK constraint failed/);
  });

  it("inserts a patient with valid data and defaults timestamps", () => {
    const db = createConnection(":memory:");
    const { lastInsertRowid } = db
      .prepare(
        "INSERT INTO patients (first_name, last_name, dob, sex) VALUES (?, ?, ?, ?)",
      )
      .run("Jean", "Dupont", "1958-03-12", "M");
    const patient = db
      .prepare("SELECT * FROM patients WHERE id = ?")
      .get(lastInsertRowid) as Record<string, unknown>;
    expect(patient.first_name).toBe("Jean");
    expect(patient.created_at).toBeTruthy();
    expect(patient.updated_at).toBeTruthy();
  });

  it("bumps updated_at on patient update", () => {
    const db = createConnection(":memory:");
    const { lastInsertRowid } = db
      .prepare(
        "INSERT INTO patients (first_name, last_name, dob, sex) VALUES (?, ?, ?, ?)",
      )
      .run("Jean", "Dupont", "1958-03-12", "M");
    const before = (
      db
        .prepare("SELECT updated_at FROM patients WHERE id = ?")
        .get(lastInsertRowid) as { updated_at: string }
    ).updated_at;
    db.prepare("UPDATE patients SET first_name = ? WHERE id = ?").run(
      "Jeanne",
      lastInsertRowid,
    );
    const after = (
      db
        .prepare("SELECT updated_at FROM patients WHERE id = ?")
        .get(lastInsertRowid) as { updated_at: string }
    ).updated_at;
    expect(after >= before).toBe(true);
  });

  it("links multiple dated risk_factors rows to a patient", () => {
    const db = createConnection(":memory:");
    const { lastInsertRowid: patientId } = db
      .prepare(
        "INSERT INTO patients (first_name, last_name, dob, sex) VALUES (?, ?, ?, ?)",
      )
      .run("Jean", "Dupont", "1958-03-12", "M");
    db.prepare(
      "INSERT INTO risk_factors (patient_id, diabetes, hypertension) VALUES (?, ?, ?)",
    ).run(patientId, 1, 0);
    db.prepare(
      "INSERT INTO risk_factors (patient_id, diabetes, hypertension) VALUES (?, ?, ?)",
    ).run(patientId, 1, 1);
    const rows = db
      .prepare("SELECT * FROM risk_factors WHERE patient_id = ?")
      .all(patientId);
    expect(rows).toHaveLength(2);
  });

  it("rejects an invalid smoking value", () => {
    const db = createConnection(":memory:");
    const { lastInsertRowid: patientId } = db
      .prepare(
        "INSERT INTO patients (first_name, last_name, dob, sex) VALUES (?, ?, ?, ?)",
      )
      .run("Jean", "Dupont", "1958-03-12", "M");
    expect(() =>
      db
        .prepare(
          "INSERT INTO risk_factors (patient_id, smoking) VALUES (?, ?)",
        )
        .run(patientId, 2),
    ).toThrow(/CHECK constraint failed/);
  });

  it("defaults smoking to 0 and accepts 1", () => {
    const db = createConnection(":memory:");
    const { lastInsertRowid: patientId } = db
      .prepare(
        "INSERT INTO patients (first_name, last_name, dob, sex) VALUES (?, ?, ?, ?)",
      )
      .run("Jean", "Dupont", "1958-03-12", "M");
    const defaulted = db
      .prepare("INSERT INTO risk_factors (patient_id) VALUES (?)")
      .run(patientId);
    const defaultedRow = db
      .prepare("SELECT smoking FROM risk_factors WHERE id = ?")
      .get(defaulted.lastInsertRowid) as { smoking: number };
    expect(defaultedRow.smoking).toBe(0);

    const smoker = db
      .prepare("INSERT INTO risk_factors (patient_id, smoking) VALUES (?, ?)")
      .run(patientId, 1);
    const smokerRow = db
      .prepare("SELECT smoking FROM risk_factors WHERE id = ?")
      .get(smoker.lastInsertRowid) as { smoking: number };
    expect(smokerRow.smoking).toBe(1);
  });

  it("creates fresh patients rows with exam_date defaulted to today", () => {
    const db = createConnection(":memory:");
    const { lastInsertRowid } = db
      .prepare(
        "INSERT INTO patients (first_name, last_name, dob, sex) VALUES (?, ?, ?, ?)",
      )
      .run("Jean", "Dupont", "1958-03-12", "M");
    const patient = db
      .prepare("SELECT exam_date FROM patients WHERE id = ?")
      .get(lastInsertRowid) as { exam_date: string };
    const today = new Date().toISOString().slice(0, 10);
    expect(patient.exam_date).toBe(today);
  });

  it("adds an exam_date column to a pre-existing patients table lacking it", () => {
    const db = new Database(":memory:");
    db.exec(`
      CREATE TABLE patients (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        first_name TEXT NOT NULL,
        last_name TEXT NOT NULL,
        dob TEXT NOT NULL,
        sex TEXT NOT NULL
      );
    `);
    db.prepare(
      "INSERT INTO patients (first_name, last_name, dob, sex) VALUES (?, ?, ?, ?)",
    ).run("Jean", "Dupont", "1958-03-12", "M");

    ensureExamDateColumn(db);

    const columns = db
      .prepare("PRAGMA table_info(patients)")
      .all()
      .map((c) => (c as { name: string }).name);
    expect(columns).toContain("exam_date");

    const today = new Date().toISOString().slice(0, 10);
    const backfilled = db
      .prepare("SELECT exam_date FROM patients")
      .get() as { exam_date: string };
    expect(backfilled.exam_date).toBe(today);
  });

  it("is a no-op when the patients table already has exam_date", () => {
    const db = createConnection(":memory:");
    expect(() => ensureExamDateColumn(db)).not.toThrow();
  });

  it("does not overwrite an existing exam_date when called again", () => {
    const db = createConnection(":memory:");
    const { lastInsertRowid } = db
      .prepare(
        "INSERT INTO patients (first_name, last_name, dob, sex, exam_date) VALUES (?, ?, ?, ?, ?)",
      )
      .run("Jean", "Dupont", "1958-03-12", "M", "2020-01-01");

    ensureExamDateColumn(db);

    const patient = db
      .prepare("SELECT exam_date FROM patients WHERE id = ?")
      .get(lastInsertRowid) as { exam_date: string };
    expect(patient.exam_date).toBe("2020-01-01");
  });

  it("refuses to delete a patient, so its risk_factors are kept", () => {
    const db = createConnection(":memory:");
    const { lastInsertRowid: patientId } = db
      .prepare(
        "INSERT INTO patients (first_name, last_name, dob, sex) VALUES (?, ?, ?, ?)",
      )
      .run("Jean", "Dupont", "1958-03-12", "M");
    db.prepare("INSERT INTO risk_factors (patient_id) VALUES (?)").run(
      patientId,
    );
    expect(() =>
      db.prepare("DELETE FROM patients WHERE id = ?").run(patientId),
    ).toThrow(/never deleted/);
    expect(() =>
      db.prepare("DELETE FROM risk_factors WHERE patient_id = ?").run(patientId),
    ).toThrow(/never deleted/);
    const rows = db
      .prepare("SELECT * FROM risk_factors WHERE patient_id = ?")
      .all(patientId);
    expect(rows).toHaveLength(1);
  });

  it("adds an accession_number column to a pre-existing patients table lacking it, backfilling per exam_date", () => {
    const db = new Database(":memory:");
    db.exec(`
      CREATE TABLE patients (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        first_name TEXT NOT NULL,
        last_name TEXT NOT NULL,
        dob TEXT NOT NULL,
        sex TEXT NOT NULL,
        exam_date TEXT NOT NULL
      );
    `);
    const first = db
      .prepare(
        "INSERT INTO patients (first_name, last_name, dob, sex, exam_date) VALUES (?, ?, ?, ?, ?)",
      )
      .run("Jean", "Dupont", "1958-03-12", "M", "2026-08-12");
    const second = db
      .prepare(
        "INSERT INTO patients (first_name, last_name, dob, sex, exam_date) VALUES (?, ?, ?, ?, ?)",
      )
      .run("Alice", "Martin", "1980-01-01", "F", "2026-08-12");

    ensureAccessionNumberColumn(db);

    const columns = db
      .prepare("PRAGMA table_info(patients)")
      .all()
      .map((c) => (c as { name: string }).name);
    expect(columns).toContain("accession_number");

    const firstRow = db
      .prepare("SELECT accession_number FROM patients WHERE id = ?")
      .get(first.lastInsertRowid) as { accession_number: string };
    const secondRow = db
      .prepare("SELECT accession_number FROM patients WHERE id = ?")
      .get(second.lastInsertRowid) as { accession_number: string };
    expect(firstRow.accession_number).toBe("20260812-001");
    expect(secondRow.accession_number).toBe("20260812-002");
  });

  it("is a no-op when the patients table already has accession_number", () => {
    const db = createConnection(":memory:");
    expect(() => ensureAccessionNumberColumn(db)).not.toThrow();
  });

  it("does not overwrite an existing accession_number when called again", () => {
    const db = createConnection(":memory:");
    const patient = createPatient(db, {
      first_name: "Jean",
      last_name: "Dupont",
      dob: "1958-03-12",
      sex: "M",
      exam_date: "2026-08-12",
    });
    ensureAccessionNumberColumn(db);
    const row = db
      .prepare("SELECT accession_number FROM patients WHERE id = ?")
      .get(patient.id) as { accession_number: string };
    expect(row.accession_number).toBe("20260812-001");
  });

  it("creates the reports table", () => {
    const db = createConnection(":memory:");
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((row) => (row as { name: string }).name);
    expect(tables).toContain("reports");
  });

  it("rejects an invalid anevrisme flag on a report", () => {
    const db = createConnection(":memory:");
    const { lastInsertRowid: patientId } = db
      .prepare(
        "INSERT INTO patients (first_name, last_name, dob, sex) VALUES (?, ?, ?, ?)",
      )
      .run("Jean", "Dupont", "1958-03-12", "M");
    expect(() =>
      db
        .prepare(
          "INSERT INTO reports (patient_id, doctor_name, exam_date, aorte_anevrisme) VALUES (?, ?, ?, ?)",
        )
        .run(patientId, "Dr. Martin", "2026-08-13", 2),
    ).toThrow(/CHECK constraint failed/);
  });

  it("defaults report text columns to empty and numeric findings to null", () => {
    const db = createConnection(":memory:");
    const { lastInsertRowid: patientId } = db
      .prepare(
        "INSERT INTO patients (first_name, last_name, dob, sex) VALUES (?, ?, ?, ?)",
      )
      .run("Jean", "Dupont", "1958-03-12", "M");
    const { lastInsertRowid } = db
      .prepare(
        "INSERT INTO reports (patient_id, doctor_name, exam_date) VALUES (?, ?, ?)",
      )
      .run(patientId, "Dr. Martin", "2026-08-13");
    const report = db
      .prepare("SELECT * FROM reports WHERE id = ?")
      .get(lastInsertRowid) as Record<string, unknown>;
    expect(report.tsa_findings_text).toBe("");
    expect(report.mi_findings_text).toBe("");
    expect(report.aorte_anevrisme).toBe(0);
    expect(report.tsa_imt_droit).toBeNull();
    expect(report.mi_ips_droit).toBeNull();
    expect(report.created_at).toBeTruthy();
  });

  it("refuses to delete a patient or a report, so reports are kept", () => {
    const db = createConnection(":memory:");
    const { lastInsertRowid: patientId } = db
      .prepare(
        "INSERT INTO patients (first_name, last_name, dob, sex) VALUES (?, ?, ?, ?)",
      )
      .run("Jean", "Dupont", "1958-03-12", "M");
    db.prepare(
      "INSERT INTO reports (patient_id, doctor_name, exam_date) VALUES (?, ?, ?)",
    ).run(patientId, "Dr. Martin", "2026-08-13");
    expect(() =>
      db.prepare("DELETE FROM patients WHERE id = ?").run(patientId),
    ).toThrow(/never deleted/);
    expect(() =>
      db.prepare("DELETE FROM reports WHERE patient_id = ?").run(patientId),
    ).toThrow(/never deleted/);
    const rows = db.prepare("SELECT * FROM reports WHERE patient_id = ?").all(patientId);
    expect(rows).toHaveLength(1);
  });
});

describe("ensureSexAllowsOther", () => {
  // A database created before "Autre" existed: CHECK (sex IN ('M', 'F')).
  function legacyDb(): Database.Database {
    const db = new Database(":memory:");
    db.exec(`
      CREATE TABLE patients (
        id               INTEGER PRIMARY KEY AUTOINCREMENT,
        first_name       TEXT NOT NULL,
        last_name        TEXT NOT NULL,
        dob              TEXT NOT NULL,
        sex              TEXT NOT NULL CHECK (sex IN ('M', 'F')),
        exam_date        TEXT NOT NULL DEFAULT CURRENT_DATE,
        accession_number TEXT NOT NULL DEFAULT '',
        created_at       TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at       TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE TABLE risk_factors (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        patient_id INTEGER NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
        diabetes   INTEGER NOT NULL DEFAULT 0
      );
      CREATE TRIGGER patients_set_updated_at
      AFTER UPDATE ON patients
      BEGIN
        UPDATE patients SET updated_at = datetime('now') WHERE id = NEW.id;
      END;
      INSERT INTO patients (first_name, last_name, dob, sex, exam_date, accession_number)
        VALUES ('Jean', 'Dupont', '1958-03-12', 'M', '2026-08-13', 'A20260813-001');
      INSERT INTO risk_factors (patient_id, diabetes) VALUES (1, 1);
    `);
    db.pragma("foreign_keys = ON");
    return db;
  }

  it("widens the sex CHECK constraint on an existing database", () => {
    const db = legacyDb();
    ensureSexAllowsOther(db);
    expect(() =>
      db
        .prepare(
          "INSERT INTO patients (first_name, last_name, dob, sex) VALUES (?, ?, ?, ?)",
        )
        .run("Camille", "Martin", "1970-01-01", "O"),
    ).not.toThrow();
  });

  it("keeps the existing rows, their children and the updated_at trigger", () => {
    const db = legacyDb();
    ensureSexAllowsOther(db);

    const patient = db.prepare("SELECT * FROM patients WHERE id = 1").get() as Record<
      string,
      unknown
    >;
    expect(patient.last_name).toBe("Dupont");
    expect(patient.accession_number).toBe("A20260813-001");

    const children = db
      .prepare("SELECT COUNT(*) AS n FROM risk_factors WHERE patient_id = 1")
      .get() as { n: number };
    expect(children.n).toBe(1);

    db.prepare("UPDATE patients SET first_name = ? WHERE id = ?").run("Jeanne", 1);
    const after = db.prepare("SELECT updated_at FROM patients WHERE id = 1").get() as {
      updated_at: string;
    };
    expect(after.updated_at).toBeTruthy();

    expect(db.pragma("foreign_keys", { simple: true })).toBe(1);
  });

  it("still rejects a sex value outside M/F/O after the migration", () => {
    const db = legacyDb();
    ensureSexAllowsOther(db);
    expect(() =>
      db
        .prepare(
          "INSERT INTO patients (first_name, last_name, dob, sex) VALUES (?, ?, ?, ?)",
        )
        .run("Camille", "Martin", "1970-01-01", "X"),
    ).toThrow(/CHECK constraint failed/);
  });

  it("is a no-op on a database that already allows O", () => {
    const db = createConnection(":memory:");
    const before = db
      .prepare("SELECT sql FROM sqlite_master WHERE name = 'patients'")
      .get() as { sql: string };
    ensureSexAllowsOther(db);
    const after = db
      .prepare("SELECT sql FROM sqlite_master WHERE name = 'patients'")
      .get() as { sql: string };
    expect(after.sql).toBe(before.sql);
  });
});

// A database file as the app left it before 2026-12-21: the full pre-archive
// schema (sex already widened to M/F/O), no `archived_at`, no delete guards,
// and one patient with a risk-factors entry, a report and an artery row.
const PRE_ARCHIVE_SCHEMA = `
  CREATE TABLE patients (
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
  CREATE TRIGGER patients_set_updated_at
  AFTER UPDATE ON patients
  BEGIN
    UPDATE patients SET updated_at = datetime('now') WHERE id = NEW.id;
  END;
  CREATE TABLE risk_factors (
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
  CREATE TABLE reports (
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
    created_at                    TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE report_arteries (
    report_id INTEGER NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
    side      TEXT NOT NULL CHECK (side IN ('droite','gauche')),
    artery    TEXT NOT NULL,
    vsm       REAL,
    spectre   TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (report_id, side, artery)
  );
  INSERT INTO patients (first_name, last_name, dob, sex, exam_date, accession_number, created_at, updated_at)
    VALUES ('Jean', 'Dupont', '1958-03-12', 'M', '2026-08-13', '20260813-001',
            '2026-08-13 08:00:00', '2026-08-13 09:00:00');
  INSERT INTO risk_factors (patient_id, diabetes) VALUES (1, 1);
  INSERT INTO reports (patient_id, doctor_name, exam_date, conclusion, mi_ips_droit)
    VALUES (1, 'Dr. Martin', '2026-08-13', 'Conclusion fictive', 0.86);
  INSERT INTO report_arteries (report_id, side, artery, vsm, spectre)
    VALUES (1, 'droite', 'afc', 90, 'triphasique');
`;

describe("upgrading a database created before the archive (2026-12-21)", () => {
  function withLegacyFile(run: (dbPath: string) => void): void {
    const dir = mkdtempSync(path.join(tmpdir(), "docdoppler-archive-migration-"));
    const dbPath = path.join(dir, "docdoppler.sqlite3");
    try {
      const legacy = new Database(dbPath);
      legacy.exec(PRE_ARCHIVE_SCHEMA);
      legacy.close();
      run(dbPath);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  function patientColumns(db: Database.Database): string[] {
    return (db.prepare("PRAGMA table_info(patients)").all() as { name: string }[]).map(
      (column) => column.name,
    );
  }

  it("adds archived_at, keeps every row untouched and every patient active", () => {
    withLegacyFile((dbPath) => {
      const db = createConnection(dbPath);
      try {
        expect(patientColumns(db)).toContain("archived_at");

        const patient = db.prepare("SELECT * FROM patients WHERE id = 1").get();
        expect(patient).toEqual({
          id: 1,
          first_name: "Jean",
          last_name: "Dupont",
          dob: "1958-03-12",
          sex: "M",
          exam_date: "2026-08-13",
          accession_number: "20260813-001",
          created_at: "2026-08-13 08:00:00",
          // The migration is an ALTER TABLE, not an UPDATE: the trigger that
          // bumps updated_at must not have fired.
          updated_at: "2026-08-13 09:00:00",
          archived_at: null,
        });
        expect(listPatients(db).map((p) => p.id)).toEqual([1]);
        expect(listPatients(db, { archived: true })).toEqual([]);
        expect(listPatientsByExamDate(db, "2026-08-13")).toHaveLength(1);

        const report = getReport(db, 1);
        expect(report?.conclusion).toBe("Conclusion fictive");
        expect(report?.mi_ips_droit).toBe(0.86);
        expect(report?.arteres).toEqual({
          // flux: written once by ensureReportLifecycle from the spectre, so a
          // legacy report still prints the clause it printed before.
          droite: {
            afc: { vsm: 90, spectre: "triphasique", flux: "laminaire", flux_source: "computed" },
          },
        });
        const riskFactors = db
          .prepare("SELECT diabetes FROM risk_factors WHERE patient_id = 1")
          .all();
        expect(riskFactors).toEqual([{ diabetes: 1 }]);
        expect(db.pragma("foreign_key_check")).toEqual([]);
        expect(db.pragma("integrity_check", { simple: true })).toBe("ok");
      } finally {
        db.close();
      }
    });
  });

  it("makes the migrated database refuse every delete, and lets it archive", () => {
    withLegacyFile((dbPath) => {
      const db = createConnection(dbPath);
      try {
        for (const table of NEVER_DELETED_TABLES) {
          expect(() => db.prepare(`DELETE FROM ${table}`).run()).toThrow(/never deleted/);
        }
        expect(archivePatient(db, 1)?.archived_at).toBeTruthy();
        expect(listPatients(db)).toEqual([]);
        expect(getReport(db, 1)?.conclusion).toBe("Conclusion fictive");
      } finally {
        db.close();
      }
    });
  });

  it("is idempotent across restarts and keeps an archive date already set", () => {
    withLegacyFile((dbPath) => {
      const first = createConnection(dbPath);
      archivePatient(first, 1);
      const archivedAt = (
        first.prepare("SELECT archived_at FROM patients WHERE id = 1").get() as {
          archived_at: string;
        }
      ).archived_at;
      const schemaBefore = first
        .prepare("SELECT name, sql FROM sqlite_master ORDER BY name")
        .all();
      first.close();

      const second = createConnection(dbPath);
      try {
        expect(patientColumns(second).filter((c) => c === "archived_at")).toHaveLength(1);
        expect(
          second.prepare("SELECT name, sql FROM sqlite_master ORDER BY name").all(),
        ).toEqual(schemaBefore);
        expect(
          second.prepare("SELECT archived_at FROM patients WHERE id = 1").get(),
        ).toEqual({ archived_at: archivedAt });
      } finally {
        second.close();
      }
    });
  });

  it("ensureArchivedAtColumn alone is a no-op on a current database", () => {
    const db = createConnection(":memory:");
    const before = db
      .prepare("SELECT sql FROM sqlite_master WHERE name = 'patients'")
      .get();
    ensureArchivedAtColumn(db);
    ensureNoDeleteTriggers(db);
    expect(
      db.prepare("SELECT sql FROM sqlite_master WHERE name = 'patients'").get(),
    ).toEqual(before);
  });
});

describe("the oldest schema (sex limited to M/F) through createConnection", () => {
  it("ends with archived_at and the delete guards despite the table rebuild", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "docdoppler-sex-migration-"));
    const dbPath = path.join(dir, "docdoppler.sqlite3");
    try {
      const legacy = new Database(dbPath);
      legacy.exec(PRE_ARCHIVE_SCHEMA.replace("('M', 'F', 'O')", "('M', 'F')"));
      legacy.close();

      const db = createConnection(dbPath);
      try {
        const patient = db.prepare("SELECT * FROM patients WHERE id = 1").get() as {
          last_name: string;
          archived_at: string | null;
        };
        expect(patient.last_name).toBe("Dupont");
        expect(patient.archived_at).toBeNull();
        expect(getReport(db, 1)?.conclusion).toBe("Conclusion fictive");
        expect(() => db.prepare("DELETE FROM patients").run()).toThrow(/never deleted/);
        expect(() =>
          db
            .prepare("INSERT INTO patients (first_name, last_name, dob, sex) VALUES (?, ?, ?, ?)")
            .run("Camille", "Martin", "1970-01-01", "O"),
        ).not.toThrow();
        expect(db.pragma("foreign_key_check")).toEqual([]);
      } finally {
        db.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
