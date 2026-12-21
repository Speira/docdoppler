import { describe, expect, it, beforeEach } from "vitest";
import type Database from "better-sqlite3";
import type { Express } from "express";
import { createConnection } from "../db/index.js";
import { createApp } from "../app.js";
import { signedIn } from "../testing/auth.js";
import { validateForTest } from "../testing/reports.js";

describe("patients routes", () => {
  let db: Database.Database;
  let app: Express;

  beforeEach(() => {
    db = createConnection(":memory:");
    app = createApp(db, { log: () => {} });
  });

  describe("POST /patients", () => {
    it("creates a patient", async () => {
      const response = await signedIn(app, db).post("/api/patients").send({
        first_name: "Jean",
        last_name: "Dupont",
        dob: "1958-03-12",
        sex: "M",
      });
      expect(response.status).toBe(201);
      expect(response.body.first_name).toBe("Jean");
      expect(response.body.id).toBeTypeOf("number");
    });

    it("defaults exam_date to today when omitted", async () => {
      const response = await signedIn(app, db).post("/api/patients").send({
        first_name: "Jean",
        last_name: "Dupont",
        dob: "1958-03-12",
        sex: "M",
      });
      const today = new Date().toISOString().slice(0, 10);
      expect(response.status).toBe(201);
      expect(response.body.exam_date).toBe(today);
    });

    it("accepts an explicit exam_date for advance bookings", async () => {
      const response = await signedIn(app, db).post("/api/patients").send({
        first_name: "Jean",
        last_name: "Dupont",
        dob: "1958-03-12",
        sex: "M",
        exam_date: "2026-12-01",
      });
      expect(response.status).toBe(201);
      expect(response.body.exam_date).toBe("2026-12-01");
    });

    it("rejects a malformed exam_date", async () => {
      const response = await signedIn(app, db).post("/api/patients").send({
        first_name: "Jean",
        last_name: "Dupont",
        dob: "1958-03-12",
        sex: "M",
        exam_date: "01/12/2026",
      });
      expect(response.status).toBe(400);
      expect(response.body).toEqual({ error: "EXAM_DATE_INVALID" });
    });

    it("rejects a payload missing first_name", async () => {
      const response = await signedIn(app, db).post("/api/patients").send({
        last_name: "Dupont",
        dob: "1958-03-12",
        sex: "M",
      });
      expect(response.status).toBe(400);
      expect(response.body).toEqual({ error: "FIRST_NAME_REQUIRED" });
    });
  });

  describe("GET /patients", () => {
    it("lists patients ordered by last name", async () => {
      await signedIn(app, db).post("/api/patients").send({
        first_name: "Bernard",
        last_name: "Martin",
        dob: "1970-01-01",
        sex: "M",
      });
      await signedIn(app, db).post("/api/patients").send({
        first_name: "Alice",
        last_name: "Durand",
        dob: "1980-01-01",
        sex: "F",
      });
      const response = await signedIn(app, db).get("/api/patients");
      expect(response.status).toBe(200);
      expect(
        response.body.map((p: { last_name: string }) => p.last_name),
      ).toEqual(["Durand", "Martin"]);
    });

    // Validated at once: a patient holds one draft at a time.
    const addReport = async (patientId: number, examDate: string) => {
      const created = await signedIn(app, db)
        .post(`/api/patients/${patientId}/reports`)
        .send({ doctor_name: "Dr Martin", exam_date: examDate });
      return validateForTest(db, created.body.id);
    };

    it("returns each patient with its latest report, null when there is none", async () => {
      const withReports = await createJean();
      const without = await createJean({ last_name: "Martin" });
      const older = await addReport(withReports.id, "2026-08-13");
      const newer = await addReport(withReports.id, "2026-09-01");
      // Same created_at second as `older` in a fast test: the id breaks the tie.
      expect(newer.id).toBeGreaterThan(older.id);

      const response = await signedIn(app, db).get("/api/patients");

      expect(response.status).toBe(200);
      expect(response.body).toEqual([
        {
          ...withReports,
          latest_report: {
            id: newer.id,
            exam_date: "2026-09-01",
            created_at: newer.created_at,
            status: "validated",
            validated_at: newer.validated_at,
          },
        },
        { ...without, latest_report: null },
      ]);
    });

    it("picks the latest report by created_at, like the report history does", async () => {
      const patient = await createJean();
      const first = await addReport(patient.id, "2026-08-13");
      const second = await addReport(patient.id, "2026-09-01");
      // Rows written directly to control created_at: the report created
      // last (highest id) is deliberately the oldest one.
      db.prepare(
        "INSERT INTO reports (patient_id, doctor_name, exam_date, created_at) VALUES (?, 'Dr Martin', '2026-10-01', '2999-01-01 00:00:00')",
      ).run(patient.id);
      const future = db.prepare("SELECT MAX(id) AS id FROM reports").get() as { id: number };
      validateForTest(db, future.id);
      db.prepare(
        "INSERT INTO reports (patient_id, doctor_name, exam_date, created_at) VALUES (?, 'Dr Martin', '2026-07-01', '2000-01-01 00:00:00')",
      ).run(patient.id);

      const list = await signedIn(app, db).get("/api/patients");
      const history = await signedIn(app, db).get(`/api/patients/${patient.id}/reports?limit=1`);

      expect(first.id).toBeLessThan(second.id);
      expect(list.body[0].latest_report).toEqual({
        id: future.id,
        exam_date: "2026-10-01",
        created_at: "2999-01-01 00:00:00",
        status: "validated",
        validated_at: expect.any(String),
      });
      expect(history.body.items[0].id).toBe(future.id);
    });

    it("carries the latest report on the archived list too", async () => {
      const patient = await createJean();
      const report = await addReport(patient.id, "2026-08-13");
      const bare = await createJean({ last_name: "Martin" });
      await signedIn(app, db).post(`/api/patients/${patient.id}/archive`);
      await signedIn(app, db).post(`/api/patients/${bare.id}/archive`);

      const response = await signedIn(app, db).get("/api/patients?archived=true");

      expect(
        (response.body as { id: number; latest_report: unknown }[]).map((p) => [
          p.id,
          p.latest_report,
        ]),
      ).toEqual([
        [
          patient.id,
          {
            id: report.id,
            exam_date: "2026-08-13",
            created_at: report.created_at,
            status: "validated",
            validated_at: report.validated_at,
          },
        ],
        [bare.id, null],
      ]);
    });

    it("writes exactly one audit entry per list call, however many patients and reports", async () => {
      for (const last_name of ["Dupont", "Martin", "Durand"]) {
        const patient = await createJean({ last_name });
        await addReport(patient.id, "2026-08-13");
        await addReport(patient.id, "2026-09-01");
      }
      const agent = signedIn(app, db);
      const auditIds = () =>
        (db.prepare("SELECT id FROM audit_log ORDER BY id").all() as { id: number }[]).map(
          (row) => row.id,
        );
      const before = auditIds();

      const response = await agent.get("/api/patients");

      expect(response.body).toHaveLength(3);
      const added = db
        .prepare("SELECT action, patient_id FROM audit_log WHERE id > ? ORDER BY id")
        .all(before.at(-1) ?? 0);
      expect(added).toEqual([{ action: "PATIENT_LIST", patient_id: null }]);
    });
  });

  describe("GET /patients/:id", () => {
    it("returns the patient with riskFactors null when none exist", async () => {
      const created = await signedIn(app, db).post("/api/patients").send({
        first_name: "Jean",
        last_name: "Dupont",
        dob: "1958-03-12",
        sex: "M",
      });
      const response = await signedIn(app, db).get(
        `/api/patients/${created.body.id}`,
      );
      expect(response.status).toBe(200);
      expect(response.body.riskFactors).toBeNull();
    });

    it("returns 404 for an unknown patient", async () => {
      const response = await signedIn(app, db).get("/api/patients/999");
      expect(response.status).toBe(404);
      expect(response.body).toEqual({ error: "PATIENT_NOT_FOUND" });
    });

    it("returns 404 for a non-numeric id", async () => {
      const response = await signedIn(app, db).get("/api/patients/not-a-number");
      expect(response.status).toBe(404);
      expect(response.body).toEqual({ error: "PATIENT_NOT_FOUND" });
    });
  });

  describe("PATCH /patients/:id", () => {
    it("updates only the provided fields", async () => {
      const created = await signedIn(app, db).post("/api/patients").send({
        first_name: "Jean",
        last_name: "Dupont",
        dob: "1958-03-12",
        sex: "M",
      });
      const response = await signedIn(app, db)
        .patch(`/api/patients/${created.body.id}`)
        .send({ first_name: "Jeanne" });
      expect(response.status).toBe(200);
      expect(response.body.first_name).toBe("Jeanne");
      expect(response.body.last_name).toBe("Dupont");
    });

    it("returns 404 for an unknown patient", async () => {
      const response = await signedIn(app, db)
        .patch("/api/patients/999")
        .send({ first_name: "Jeanne" });
      expect(response.status).toBe(404);
      expect(response.body).toEqual({ error: "PATIENT_NOT_FOUND" });
    });

    it("returns 400 for an invalid field", async () => {
      const created = await signedIn(app, db).post("/api/patients").send({
        first_name: "Jean",
        last_name: "Dupont",
        dob: "1958-03-12",
        sex: "M",
      });
      const response = await signedIn(app, db)
        .patch(`/api/patients/${created.body.id}`)
        .send({ sex: "X" });
      expect(response.status).toBe(400);
      expect(response.body).toEqual({ error: "SEX_INVALID" });
    });

    it("returns 404 (not 400) for an unknown patient with an invalid body", async () => {
      const response = await signedIn(app, db)
        .patch("/api/patients/999")
        .send({ sex: "X" });
      expect(response.status).toBe(404);
      expect(response.body).toEqual({ error: "PATIENT_NOT_FOUND" });
    });

    it("updates exam_date for an advance booking", async () => {
      const created = await signedIn(app, db).post("/api/patients").send({
        first_name: "Jean",
        last_name: "Dupont",
        dob: "1958-03-12",
        sex: "M",
      });
      const response = await signedIn(app, db)
        .patch(`/api/patients/${created.body.id}`)
        .send({ exam_date: "2026-12-01" });
      expect(response.status).toBe(200);
      expect(response.body.exam_date).toBe("2026-12-01");
    });
  });

  describe("POST /patients/:id/risk-factors", () => {
    it("creates a dated risk-factors entry", async () => {
      const created = await signedIn(app, db).post("/api/patients").send({
        first_name: "Jean",
        last_name: "Dupont",
        dob: "1958-03-12",
        sex: "M",
      });
      const response = await signedIn(app, db)
        .post(`/api/patients/${created.body.id}/risk-factors`)
        .send({ diabetes: true, hypertension: false });
      expect(response.status).toBe(201);
      expect(response.body.diabetes).toBe(1);
      expect(response.body.hypertension).toBe(0);
      expect(response.body.patient_id).toBe(created.body.id);
    });

    it("is reflected as the latest entry on GET /patients/:id", async () => {
      const created = await signedIn(app, db).post("/api/patients").send({
        first_name: "Jean",
        last_name: "Dupont",
        dob: "1958-03-12",
        sex: "M",
      });
      await signedIn(app, db)
        .post(`/api/patients/${created.body.id}/risk-factors`)
        .send({ diabetes: true });
      const response = await signedIn(app, db).get(
        `/api/patients/${created.body.id}`,
      );
      expect(response.body.riskFactors.diabetes).toBe(1);
    });

    it("accepts smoking as a risk-factors field", async () => {
      const created = await signedIn(app, db).post("/api/patients").send({
        first_name: "Jean",
        last_name: "Dupont",
        dob: "1958-03-12",
        sex: "M",
      });
      const response = await signedIn(app, db)
        .post(`/api/patients/${created.body.id}/risk-factors`)
        .send({ smoking: true });
      expect(response.status).toBe(201);
      expect(response.body.smoking).toBe(1);
    });

    it("returns 404 for an unknown patient", async () => {
      const response = await signedIn(app, db)
        .post("/api/patients/999/risk-factors")
        .send({ diabetes: true });
      expect(response.status).toBe(404);
      expect(response.body).toEqual({ error: "PATIENT_NOT_FOUND" });
    });

    it("returns 400 for a non-boolean field value", async () => {
      const created = await signedIn(app, db).post("/api/patients").send({
        first_name: "Jean",
        last_name: "Dupont",
        dob: "1958-03-12",
        sex: "M",
      });
      const response = await signedIn(app, db)
        .post(`/api/patients/${created.body.id}/risk-factors`)
        .send({ diabetes: "yes" });
      expect(response.status).toBe(400);
      expect(response.body).toEqual({
        error: "RISK_FACTOR_VALUE_INVALID",
      });
    });

    it("returns 404 (not 400) for an unknown patient with an invalid body", async () => {
      const response = await signedIn(app, db)
        .post("/api/patients/999/risk-factors")
        .send({ diabetes: "yes" });
      expect(response.status).toBe(404);
      expect(response.body).toEqual({ error: "PATIENT_NOT_FOUND" });
    });
  });

  async function createJean(overrides: Record<string, unknown> = {}) {
    const response = await signedIn(app, db)
      .post("/api/patients")
      .send({
        first_name: "Jean",
        last_name: "Dupont",
        dob: "1958-03-12",
        sex: "M",
        ...overrides,
      });
    return response.body as { id: number };
  }

  function rowCounts() {
    const count = (table: string) =>
      (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
    return {
      patients: count("patients"),
      risk_factors: count("risk_factors"),
      reports: count("reports"),
      report_arteries: count("report_arteries"),
    };
  }

  describe("no route destroys a medical record", () => {
    it("rejects DELETE on a patient and leaves the file, risk factors and reports intact", async () => {
      const patient = await createJean();
      await signedIn(app, db)
        .post(`/api/patients/${patient.id}/risk-factors`)
        .send({ diabetes: true });
      const report = await signedIn(app, db)
        .post(`/api/patients/${patient.id}/reports`)
        .send({
          doctor_name: "Dr. Martin",
          exam_date: "2026-08-13",
          membres_inferieurs: {
            arteres: { droite: { afc: { vsm: 90, spectre: "triphasique" } } },
          },
        });
      expect(report.status).toBe(201);
      validateForTest(db, report.body.id);
      const before = rowCounts();
      expect(before).toEqual({ patients: 1, risk_factors: 1, reports: 1, report_arteries: 1 });

      const response = await signedIn(app, db).delete(`/api/patients/${patient.id}`);
      expect([404, 405]).toContain(response.status);
      expect(response.body).toEqual({ error: "NOT_FOUND" });

      expect(rowCounts()).toEqual(before);
      const stillThere = await signedIn(app, db).get(`/api/patients/${patient.id}`);
      expect(stillThere.status).toBe(200);
      expect(stillThere.body.riskFactors.diabetes).toBe(1);
      const pdf = await signedIn(app, db).get(`/api/reports/${report.body.id}/pdf`);
      expect(pdf.status).toBe(200);
    });

    it("rejects DELETE on every other record path too", async () => {
      const patient = await createJean();
      const report = await signedIn(app, db)
        .post(`/api/patients/${patient.id}/reports`)
        .send({ doctor_name: "Dr. Martin", exam_date: "2026-08-13" });
      await signedIn(app, db)
        .post(`/api/patients/${patient.id}/risk-factors`)
        .send({ diabetes: true });
      const before = rowCounts();

      for (const url of [
        "/api/patients",
        `/api/patients/${patient.id}/reports`,
        `/api/patients/${patient.id}/reports/${report.body.id}`,
        `/api/patients/${patient.id}/risk-factors`,
        `/api/patients/${patient.id}/archive`,
        `/api/reports/${report.body.id}`,
        `/api/reports/${report.body.id}/pdf`,
      ]) {
        const response = await signedIn(app, db).delete(url);
        expect([404, 405], url).toContain(response.status);
      }
      expect(rowCounts()).toEqual(before);
    });
  });

  describe("POST /patients/:id/archive and /restore", () => {
    it("archives a patient and returns the row with archived_at set", async () => {
      const patient = await createJean();
      const response = await signedIn(app, db).post(`/api/patients/${patient.id}/archive`);
      expect(response.status).toBe(200);
      expect(response.body.id).toBe(patient.id);
      expect(response.body.archived_at).toBeTypeOf("string");
    });

    it("is idempotent: archiving twice keeps the first archive date", async () => {
      const patient = await createJean();
      await signedIn(app, db).post(`/api/patients/${patient.id}/archive`);
      db.prepare("UPDATE patients SET archived_at = '2020-01-01 10:00:00' WHERE id = ?").run(
        patient.id,
      );
      const again = await signedIn(app, db).post(`/api/patients/${patient.id}/archive`);
      expect(again.status).toBe(200);
      expect(again.body.archived_at).toBe("2020-01-01 10:00:00");
    });

    it("restores an archived patient, and is idempotent on an active one", async () => {
      const patient = await createJean();
      await signedIn(app, db).post(`/api/patients/${patient.id}/archive`);
      const restored = await signedIn(app, db).post(`/api/patients/${patient.id}/restore`);
      expect(restored.status).toBe(200);
      expect(restored.body.archived_at).toBeNull();
      const again = await signedIn(app, db).post(`/api/patients/${patient.id}/restore`);
      expect(again.status).toBe(200);
      expect(again.body.archived_at).toBeNull();
    });

    it("returns 404 for an unknown or non-numeric id", async () => {
      for (const url of [
        "/api/patients/999/archive",
        "/api/patients/abc/archive",
        "/api/patients/999/restore",
        "/api/patients/abc/restore",
      ]) {
        const response = await signedIn(app, db).post(url);
        expect(response.status, url).toBe(404);
        expect(response.body).toEqual({ error: "PATIENT_NOT_FOUND" });
      }
    });

    it("keeps an archived patient's file and reports readable", async () => {
      const patient = await createJean();
      await signedIn(app, db)
        .post(`/api/patients/${patient.id}/risk-factors`)
        .send({ smoking: true });
      const report = await signedIn(app, db)
        .post(`/api/patients/${patient.id}/reports`)
        .send({ doctor_name: "Dr. Martin", exam_date: "2026-08-13" });
      validateForTest(db, report.body.id);
      await signedIn(app, db).post(`/api/patients/${patient.id}/archive`);

      const file = await signedIn(app, db).get(`/api/patients/${patient.id}`);
      expect(file.status).toBe(200);
      expect(file.body.archived_at).toBeTypeOf("string");
      expect(file.body.riskFactors.smoking).toBe(1);

      const history = await signedIn(app, db).get(`/api/patients/${patient.id}/reports`);
      expect(history.status).toBe(200);
      expect(history.body.total).toBe(1);

      const pdf = await signedIn(app, db).get(`/api/reports/${report.body.id}/pdf`);
      expect(pdf.status).toBe(200);
      expect(pdf.headers["content-type"]).toContain("application/pdf");
    });

    it("refuses edits to an archived patient until it is restored", async () => {
      const patient = await createJean();
      await signedIn(app, db).post(`/api/patients/${patient.id}/archive`);

      const patch = await signedIn(app, db)
        .patch(`/api/patients/${patient.id}`)
        .send({ first_name: "Jeanne" });
      expect(patch.status).toBe(409);
      expect(patch.body).toEqual({ error: "PATIENT_ARCHIVED" });

      const riskFactors = await signedIn(app, db)
        .post(`/api/patients/${patient.id}/risk-factors`)
        .send({ diabetes: true });
      expect(riskFactors.status).toBe(409);
      expect(riskFactors.body).toEqual({ error: "PATIENT_ARCHIVED" });

      const unchanged = await signedIn(app, db).get(`/api/patients/${patient.id}`);
      expect(unchanged.body.first_name).toBe("Jean");
      expect(unchanged.body.riskFactors).toBeNull();

      await signedIn(app, db).post(`/api/patients/${patient.id}/restore`);
      const afterRestore = await signedIn(app, db)
        .patch(`/api/patients/${patient.id}`)
        .send({ first_name: "Jeanne" });
      expect(afterRestore.status).toBe(200);
      expect(afterRestore.body.first_name).toBe("Jeanne");
    });

    it("answers 409 (not 400) for an invalid edit of an archived patient", async () => {
      const patient = await createJean();
      await signedIn(app, db).post(`/api/patients/${patient.id}/archive`);
      const response = await signedIn(app, db)
        .patch(`/api/patients/${patient.id}`)
        .send({ sex: "X" });
      expect(response.status).toBe(409);
    });
  });

  describe("GET /patients?archived=", () => {
    it("lists active patients by default and archived ones on request", async () => {
      const active = await createJean();
      const archived = await createJean({ last_name: "Martin" });
      await signedIn(app, db).post(`/api/patients/${archived.id}/archive`);

      const ids = async (url: string) =>
        ((await signedIn(app, db).get(url)).body as { id: number }[]).map((p) => p.id);

      expect(await ids("/api/patients")).toEqual([active.id]);
      expect(await ids("/api/patients?archived=false")).toEqual([active.id]);
      expect(await ids("/api/patients?archived=")).toEqual([active.id]);
      expect(await ids("/api/patients?archived=true")).toEqual([archived.id]);

      await signedIn(app, db).post(`/api/patients/${archived.id}/restore`);
      expect(await ids("/api/patients")).toEqual([active.id, archived.id]);
      expect(await ids("/api/patients?archived=true")).toEqual([]);
    });

    it("rejects an unknown value instead of guessing a list", async () => {
      for (const value of ["1", "yes", "all", "TRUE"]) {
        const response = await signedIn(app, db).get(`/api/patients?archived=${value}`);
        expect(response.status, value).toBe(400);
        expect(response.body).toEqual({ error: "ARCHIVED_FILTER_INVALID" });
      }
      const repeated = await signedIn(app, db).get("/api/patients?archived=true&archived=false");
      expect(repeated.status).toBe(400);
    });
  });
});
