import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import supertest from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../app.js";
import { signedIn } from "../testing/auth.js";
import { createConnection, ensureAuditLogAppendOnly, ensureNoDeleteTriggers } from "./index.js";

const PRE_AUTH_SCHEMA = readFileSync(
  path.join(import.meta.dirname, "fixtures", "schema-pre-auth.sql"),
  "utf8",
);

// A database file exactly as the app left it before accounts existed: the
// pre-auth schema, its delete guards, one patient with a report.
function withPreAuthFile(run: (dbPath: string) => void | Promise<void>): Promise<void> {
  const dir = mkdtempSync(path.join(tmpdir(), "docdoppler-auth-migration-"));
  const dbPath = path.join(dir, "docdoppler.sqlite3");
  const legacy = new Database(dbPath);
  legacy.exec(PRE_AUTH_SCHEMA);
  ensureNoDeleteTriggers(legacy);
  legacy.exec(`
    INSERT INTO patients (first_name, last_name, dob, sex, exam_date, accession_number)
      VALUES ('Jean', 'Dupont', '1958-03-12', 'M', '2026-08-13', '20260813-001');
    INSERT INTO risk_factors (patient_id, diabetes) VALUES (1, 1);
    INSERT INTO reports (patient_id, doctor_name, exam_date, conclusion)
      VALUES (1, 'Dr. Martin', '2026-08-13', 'Conclusion fictive');
    UPDATE clinic_settings SET doctor_name = 'Dr Martin' WHERE id = 1;
  `);
  legacy.close();
  return Promise.resolve(run(dbPath)).finally(() =>
    rmSync(dir, { recursive: true, force: true }),
  );
}

function names(db: Database.Database, type: "table" | "trigger"): string[] {
  return (
    db.prepare("SELECT name FROM sqlite_master WHERE type = ? ORDER BY name").all(type) as {
      name: string;
    }[]
  ).map((row) => row.name);
}

describe("upgrading a database created before accounts and the audit log", () => {
  it("starts from a database that really has none of the new objects", () =>
    withPreAuthFile((dbPath) => {
      const legacy = new Database(dbPath, { readonly: true });
      try {
        expect(names(legacy, "table")).not.toEqual(
          expect.arrayContaining(["users", "sessions", "audit_log"]),
        );
        expect(names(legacy, "table")).toContain("patients");
      } finally {
        legacy.close();
      }
    }));

  it("adds users, sessions, audit_log and the append-only guards; touches no existing row", () =>
    withPreAuthFile((dbPath) => {
      const before = new Database(dbPath, { readonly: true });
      const snapshot = ["patients", "risk_factors", "reports", "clinic_settings"].map((table) =>
        before.prepare(`SELECT * FROM ${table}`).all(),
      );
      before.close();

      const db = createConnection(dbPath);
      try {
        expect(names(db, "table")).toEqual(
          expect.arrayContaining(["users", "sessions", "audit_log"]),
        );
        expect(names(db, "trigger")).toEqual(
          expect.arrayContaining([
            "audit_log_no_update",
            "audit_log_no_delete",
            "users_no_delete",
            "patients_no_delete",
          ]),
        );
        // toMatchObject: later migrations add columns (archive, report
        // lifecycle); every value that existed is still there, unchanged.
        expect(
          ["patients", "risk_factors", "reports", "clinic_settings"].map((table) =>
            db.prepare(`SELECT * FROM ${table}`).all(),
          ),
        ).toMatchObject(snapshot);
        expect(db.prepare("SELECT COUNT(*) AS n FROM users").get()).toEqual({ n: 0 });
        expect(db.prepare("SELECT COUNT(*) AS n FROM audit_log").get()).toEqual({ n: 0 });
        expect(db.pragma("foreign_key_check")).toEqual([]);
      } finally {
        db.close();
      }
    }));

  it("is idempotent: opening again changes nothing", () =>
    withPreAuthFile((dbPath) => {
      createConnection(dbPath).close();
      const first = new Database(dbPath, { readonly: true });
      const schema = first.prepare("SELECT type, name, sql FROM sqlite_master ORDER BY name").all();
      first.close();

      const db = createConnection(dbPath);
      try {
        ensureAuditLogAppendOnly(db);
        expect(db.prepare("SELECT type, name, sql FROM sqlite_master ORDER BY name").all()).toEqual(
          schema,
        );
      } finally {
        db.close();
      }
    }));

  it("the upgraded database works: nobody is signed in, existing data is served after sign-in", () =>
    withPreAuthFile(async (dbPath) => {
      const db = createConnection(dbPath);
      try {
        const app = createApp(db, { log: () => {} });
        expect((await supertest(app).get("/api/auth/status")).body).toEqual({
          setup_required: true,
        });
        expect((await supertest(app).get("/api/patients")).status).toBe(401);

        const patients = await signedIn(app, db).get("/api/patients");
        expect(patients.status).toBe(200);
        expect(patients.body).toHaveLength(1);
        expect(patients.body[0].last_name).toBe("Dupont");
        expect(
          db.prepare("SELECT action FROM audit_log").all(),
        ).toEqual([{ action: "PATIENT_LIST" }]);
        expect(() => db.prepare("DELETE FROM audit_log").run()).toThrow(/append-only/);
        expect(() => db.prepare("DELETE FROM users").run()).toThrow(/never deleted/);
      } finally {
        db.close();
      }
    }));
});
