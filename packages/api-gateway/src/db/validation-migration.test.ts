import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { createApp } from "../app.js";
import { signedIn } from "../testing/auth.js";
import { approvalFor } from "../testing/reports.js";
import {
  createConnection,
  ensureAuditLogAppendOnly,
  ensureNoDeleteTriggers,
  ensureReportLifecycle,
  ONE_DRAFT_PER_PATIENT_INDEX,
} from "./index.js";
import { getReport } from "./reports.js";

const PRE_VALIDATION_SCHEMA = readFileSync(
  path.join(import.meta.dirname, "fixtures", "schema-pre-validation.sql"),
  "utf8",
);

// A database file exactly as the app left it before the validation step: the
// previous schema with its guards, and reports that were "final" the moment
// they were saved. Patient 1 has one report, patient 2 has two.
function withLegacyFile(run: (dbPath: string) => void | Promise<void>): Promise<void> {
  const dir = mkdtempSync(path.join(tmpdir(), "docdoppler-validation-migration-"));
  const dbPath = path.join(dir, "docdoppler.sqlite3");
  const legacy = new Database(dbPath);
  legacy.exec(PRE_VALIDATION_SCHEMA);
  ensureNoDeleteTriggers(legacy);
  ensureAuditLogAppendOnly(legacy);
  legacy.exec(`
    INSERT INTO patients (first_name, last_name, dob, sex, exam_date, accession_number)
      VALUES ('Zébulon', 'Quetzalcoatl', '1931-07-09', 'M', '2026-08-13', '20260813-001'),
             ('Ondine', 'Xanthippe', '1942-02-03', 'F', '2026-08-13', '20260813-002');
    INSERT INTO reports (id, patient_id, doctor_name, exam_date, aorte_diametre,
                         mi_pression_cheville_droite, mi_pression_bras_droit, mi_pression_bras_gauche,
                         mi_ips_droit, conclusion, created_at)
      VALUES (1, 1, 'Dr Test', '2026-08-13', '27', 120, 130, 140, 0.86, 'Conclusion fictive',
              '2026-08-13 10:00:00');
    INSERT INTO report_arteries (report_id, side, artery, vsm, spectre)
      VALUES (1, 'droite', 'afc', 90, 'triphasique'),
             (1, 'droite', 'afs', NULL, 'diphasique'),
             (1, 'gauche', 'afc', 55, 'monophasique');
    INSERT INTO reports (id, patient_id, doctor_name, exam_date, aorte_diametre, created_at)
      VALUES (2, 2, 'Dr Test', '2026-08-13', '14 à 18 mm', '2026-08-13 11:00:00'),
             (3, 2, 'Dr Test', '2026-09-01', '', '2026-09-01 11:00:00');
    UPDATE clinic_settings SET doctor_name = 'Dr Test' WHERE id = 1;
  `);
  legacy.close();
  return Promise.resolve(run(dbPath)).finally(() =>
    rmSync(dir, { recursive: true, force: true }),
  );
}

const columns = (db: Database.Database, table: string) =>
  (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
const schemaOf = (db: Database.Database) =>
  db.prepare("SELECT type, name, sql FROM sqlite_master ORDER BY type, name").all();
const indexExists = (db: Database.Database) =>
  db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?")
    .get(ONE_DRAFT_PER_PATIENT_INDEX) !== undefined;

describe("upgrading a database created before the validation step", () => {
  it("starts from a database that really has none of the new objects", () =>
    withLegacyFile((dbPath) => {
      const legacy = new Database(dbPath, { readonly: true });
      try {
        expect(columns(legacy, "reports")).not.toContain("status");
        expect(columns(legacy, "report_arteries")).not.toContain("flux");
        expect(columns(legacy, "clinic_settings")).not.toContain("print_reference_notes");
        expect(
          legacy.prepare("SELECT 1 FROM sqlite_master WHERE name = 'report_documents'").get(),
        ).toBeUndefined();
      } finally {
        legacy.close();
      }
    }));

  it("turns every existing report into a draft and keeps every existing value", () =>
    withLegacyFile((dbPath) => {
      const before = new Database(dbPath, { readonly: true });
      const snapshot = ["patients", "reports", "report_arteries", "clinic_settings"].map((table) =>
        before.prepare(`SELECT * FROM ${table}`).all(),
      );
      before.close();

      const db = createConnection(dbPath);
      try {
        expect(
          ["patients", "reports", "report_arteries", "clinic_settings"].map((table) =>
            db.prepare(`SELECT * FROM ${table}`).all(),
          ),
        ).toMatchObject(snapshot);
        expect(
          db.prepare("SELECT id, status, validated_at, validated_by_user_id, validated_by_name, revision, updated_at FROM reports ORDER BY id").all(),
        ).toEqual([
          { id: 1, status: "draft", validated_at: null, validated_by_user_id: null, validated_by_name: null, revision: 1, updated_at: "2026-08-13 10:00:00" },
          { id: 2, status: "draft", validated_at: null, validated_by_user_id: null, validated_by_name: null, revision: 1, updated_at: "2026-08-13 11:00:00" },
          { id: 3, status: "draft", validated_at: null, validated_by_user_id: null, validated_by_name: null, revision: 1, updated_at: "2026-09-01 11:00:00" },
        ]);
        expect(db.prepare("SELECT COUNT(*) AS n FROM report_documents").get()).toEqual({ n: 0 });
        expect(db.pragma("foreign_key_check")).toEqual([]);
      } finally {
        db.close();
      }
    }));

  it("writes the labels those reports printed (band, Flux) into the new columns, as computed", () =>
    withLegacyFile((dbPath) => {
      const db = createConnection(dbPath);
      try {
        expect(getReport(db, 1)).toMatchObject({
          mi_ips_droit: 0.86,
          mi_ips_droit_source: "computed",
          mi_ips_gauche_source: "computed",
          aorte_band: "Ectasie",
          aorte_band_source: "computed",
          arteres: {
            droite: {
              afc: { vsm: 90, spectre: "triphasique", flux: "laminaire", flux_source: "computed" },
              afs: { vsm: null, spectre: "diphasique", flux: "", flux_source: "computed" },
            },
            gauche: {
              afc: { vsm: 55, spectre: "monophasique", flux: "amortie", flux_source: "computed" },
            },
          },
        });
        // A free-text diameter keeps the unresolved wording it printed before; none stays none.
        expect(getReport(db, 2)?.aorte_band).toBe("Normal/Ectasie/Anévrisme");
        expect(getReport(db, 3)?.aorte_band).toBe("");
      } finally {
        db.close();
      }
    }));

  it("adds the three clinic switches, all on", () =>
    withLegacyFile((dbPath) => {
      const db = createConnection(dbPath);
      try {
        expect(
          db.prepare("SELECT doctor_name, propose_aorte_band, propose_flux, print_reference_notes FROM clinic_settings").get(),
        ).toEqual({
          doctor_name: "Dr Test",
          propose_aorte_band: 1,
          propose_flux: 1,
          print_reference_notes: 1,
        });
      } finally {
        db.close();
      }
    }));

  it("is idempotent: opening again changes neither the schema nor a row", () =>
    withLegacyFile((dbPath) => {
      createConnection(dbPath).close();
      const first = new Database(dbPath, { readonly: true });
      const schema = schemaOf(first);
      const rows = ["reports", "report_arteries", "clinic_settings"].map((table) =>
        first.prepare(`SELECT * FROM ${table}`).all(),
      );
      first.close();

      const db = createConnection(dbPath);
      try {
        ensureReportLifecycle(db);
        expect(schemaOf(db)).toEqual(schema);
        expect(
          ["reports", "report_arteries", "clinic_settings"].map((table) =>
            db.prepare(`SELECT * FROM ${table}`).all(),
          ),
        ).toEqual(rows);
      } finally {
        db.close();
      }
    }));

  it("does not redo the backfill over what the doctor changed since", () =>
    withLegacyFile((dbPath) => {
      const first = createConnection(dbPath);
      first.prepare("UPDATE reports SET aorte_band = 'Dilatation', aorte_band_source = 'entered' WHERE id = 1").run();
      first.prepare("UPDATE report_arteries SET flux = '', flux_source = 'entered' WHERE report_id = 1 AND artery = 'afc' AND side = 'droite'").run();
      first.close();

      const db = createConnection(dbPath);
      try {
        const report = getReport(db, 1);
        expect(report?.aorte_band).toBe("Dilatation");
        // Cleared by the doctor: the row stays (it has a spectre) with no Flux.
        expect(report?.arteres.droite?.afc).toMatchObject({ flux: "", flux_source: "entered" });
      } finally {
        db.close();
      }
    }));

  it("installs the guards on the upgraded database", () =>
    withLegacyFile((dbPath) => {
      const db = createConnection(dbPath);
      try {
        const triggers = (
          db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").all() as { name: string }[]
        ).map((row) => row.name);
        expect(triggers).toEqual(
          expect.arrayContaining([
            "reports_start_as_draft",
            "reports_validated_no_update",
            "reports_validation_complete",
            "report_arteries_validated_no_insert",
            "report_arteries_validated_no_update",
            "report_documents_only_while_validating",
            "report_documents_no_update",
            "report_documents_no_delete",
            "reports_no_delete",
          ]),
        );
      } finally {
        db.close();
      }
    }));

  it("adds the one-draft-per-patient index only once no patient holds several drafts", () =>
    withLegacyFile(async (dbPath) => {
      // Patient 2 came out of the migration with two drafts: the index cannot exist yet.
      let db = createConnection(dbPath);
      expect(indexExists(db)).toBe(false);
      const app = createApp(db, { log: () => {} });
      const doctor = signedIn(app, db);

      // The API still refuses a further draft for that patient, and reopens the latest one.
      const refused = await doctor.post("/api/patients/2/reports").send({
        doctor_name: "Dr Test",
        exam_date: "2026-10-01",
      });
      expect(refused.status).toBe(409);
      expect(refused.body).toEqual({ error: "REPORT_DRAFT_EXISTS", report_id: 3 });
      expect((await doctor.get("/api/patients/2/reports/draft")).body.draft.id).toBe(3);

      // The doctor validates it; the older draft is then the one that reopens.
      const validated = await doctor.post("/api/reports/3/validate").send(approvalFor(db, 3));
      expect(validated.status).toBe(200);
      expect((await doctor.get("/api/patients/2/reports/draft")).body.draft.id).toBe(2);
      db.close();

      db = createConnection(dbPath);
      try {
        expect(indexExists(db)).toBe(true);
      } finally {
        db.close();
      }
    }));

  it("the upgraded database works end to end: edit the legacy draft, validate it, download it", () =>
    withLegacyFile(async (dbPath) => {
      const db = createConnection(dbPath);
      try {
        const app = createApp(db, { log: () => {} });
        const doctor = signedIn(app, db);
        expect((await doctor.get("/api/reports/1/pdf")).body).toEqual({
          error: "REPORT_NOT_VALIDATED",
        });
        const saved = await doctor.put("/api/reports/1").send({
          doctor_name: "Dr Test",
          exam_date: "2026-08-13",
          conclusion: "Relu et complété",
          revision: 1,
        });
        expect(saved.status).toBe(200);
        expect(saved.body.revision).toBe(2);
        const validated = await doctor.post("/api/reports/1/validate").send({
          revision: 2,
          inputs_digest: saved.body.inputs_digest,
        });
        expect(validated.body.status).toBe("validated");
        const pdf = await doctor.get("/api/reports/1/pdf");
        expect(pdf.status).toBe(200);
        expect(pdf.headers["content-type"]).toContain("application/pdf");
      } finally {
        db.close();
      }
    }));
});
