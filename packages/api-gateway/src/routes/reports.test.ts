import { describe, expect, it, beforeEach } from "vitest";
import type Database from "better-sqlite3";
import type { Express } from "express";
import { createConnection } from "../db/index.js";
import { createApp } from "../app.js";
import { signedIn } from "../testing/auth.js";
import { validateForTest } from "../testing/reports.js";

describe("patient reports routes", () => {
  let db: Database.Database;
  let app: Express;

  beforeEach(() => {
    db = createConnection(":memory:");
    app = createApp(db, { log: () => {} });
  });

  async function createTestPatient() {
    const response = await signedIn(app, db).post("/api/patients").send({
      first_name: "Jean",
      last_name: "Dupont",
      dob: "1958-03-12",
      sex: "M",
    });
    return response.body;
  }

  describe("POST /patients/:id/reports", () => {
    it("refuses a new report for an archived patient, then accepts it once restored", async () => {
      const patient = await createTestPatient();
      await signedIn(app, db).post(`/api/patients/${patient.id}/archive`);
      const payload = { doctor_name: "Dr. Martin", exam_date: "2026-08-13" };

      const refused = await signedIn(app, db)
        .post(`/api/patients/${patient.id}/reports`)
        .send(payload);
      expect(refused.status).toBe(409);
      expect(refused.body).toEqual({ error: "PATIENT_ARCHIVED" });
      const history = await signedIn(app, db).get(`/api/patients/${patient.id}/reports`);
      expect(history.body.total).toBe(0);

      await signedIn(app, db).post(`/api/patients/${patient.id}/restore`);
      const accepted = await signedIn(app, db)
        .post(`/api/patients/${patient.id}/reports`)
        .send(payload);
      expect(accepted.status).toBe(201);
    });

    it.each([
      ["zero", 0],
      ["a negative value", -120],
      ["a value above 400 mmHg", 401],
      ["an absurdly large value", 1e12],
    ])("rejects %s as a pressure and stores nothing", async (_label, value) => {
      const patient = await createTestPatient();
      const response = await signedIn(app, db)
        .post(`/api/patients/${patient.id}/reports`)
        .send({
          doctor_name: "Dr. Martin",
          exam_date: "2026-08-13",
          membres_inferieurs: {
            pression_cheville_droite: 120,
            pression_bras_droit: 130,
            pression_bras_gauche: value,
          },
        });
      expect(response.status).toBe(400);
      expect(response.body).toEqual({ error: "PRESSURE_OUT_OF_RANGE" });
      const history = await signedIn(app, db).get(`/api/patients/${patient.id}/reports`);
      expect(history.body.total).toBe(0);
    });

    it("rejects a pressure that JSON turns into Infinity", async () => {
      const patient = await createTestPatient();
      const response = await signedIn(app, db)
        .post(`/api/patients/${patient.id}/reports`)
        .set("Content-Type", "application/json")
        .send(
          '{"doctor_name":"Dr. Martin","exam_date":"2026-08-13",' +
            '"membres_inferieurs":{"pression_bras_droit":1e999}}',
        );
      expect(response.status).toBe(400);
      expect(response.body).toEqual({ error: "PRESSURE_OUT_OF_RANGE" });
    });

    it("rejects a non-numeric pressure", async () => {
      const patient = await createTestPatient();
      const response = await signedIn(app, db)
        .post(`/api/patients/${patient.id}/reports`)
        .send({
          doctor_name: "Dr. Martin",
          exam_date: "2026-08-13",
          membres_inferieurs: { pression_cheville_droite: "120" },
        });
      expect(response.status).toBe(400);
      expect(response.body).toEqual({ error: "REPORT_FIELD_INVALID" });
    });

    it("computes one side's IPS from that ankle and both arms, without the other ankle", async () => {
      const patient = await createTestPatient();
      const response = await signedIn(app, db)
        .post(`/api/patients/${patient.id}/reports`)
        .send({
          doctor_name: "Dr. Martin",
          exam_date: "2026-08-13",
          membres_inferieurs: {
            pression_cheville_droite: 120,
            pression_bras_droit: 130,
            pression_bras_gauche: 140,
          },
        });
      expect(response.status).toBe(201);
      expect(response.body.mi_ips_droit).toBe(0.86);
      expect(response.body.mi_ips_gauche).toBeNull();
    });

    it("creates a report with the minimal valid payload", async () => {
      const patient = await createTestPatient();
      const response = await signedIn(app, db)
        .post(`/api/patients/${patient.id}/reports`)
        .send({ doctor_name: "Dr. Martin", exam_date: "2026-08-13" });
      expect(response.status).toBe(201);
      expect(response.body.patient_id).toBe(patient.id);
      expect(response.body.doctor_name).toBe("Dr. Martin");
      expect(response.body.tsa_findings_text).toBe("");
    });

    it("stores TSA findings and computes IPS from the four pressure inputs", async () => {
      const patient = await createTestPatient();
      const response = await signedIn(app, db)
        .post(`/api/patients/${patient.id}/reports`)
        .send({
          doctor_name: "Dr. Martin",
          exam_date: "2026-08-13",
          tsa: { findings_text: "Plaque modérée", imt_droit: 0.62 },
          membres_inferieurs: {
            pression_cheville_droite: 120,
            pression_cheville_gauche: 130,
            pression_bras_droit: 130,
            pression_bras_gauche: 140,
          },
        });
      expect(response.status).toBe(201);
      expect(response.body.tsa_findings_text).toBe("Plaque modérée");
      expect(response.body.tsa_imt_droit).toBe(0.62);
      expect(response.body.mi_ips_droit).toBe(0.86);
      expect(response.body.mi_ips_gauche).toBe(0.93);
    });

    it("returns 404 for an unknown patient", async () => {
      const response = await signedIn(app, db)
        .post("/api/patients/999/reports")
        .send({ doctor_name: "Dr. Martin", exam_date: "2026-08-13" });
      expect(response.status).toBe(404);
      expect(response.body).toEqual({ error: "PATIENT_NOT_FOUND" });
    });

    it("returns 400 for a missing doctor_name", async () => {
      const patient = await createTestPatient();
      const response = await signedIn(app, db)
        .post(`/api/patients/${patient.id}/reports`)
        .send({ exam_date: "2026-08-13" });
      expect(response.status).toBe(400);
      expect(response.body).toEqual({ error: "DOCTOR_NAME_REQUIRED" });
    });

    it("returns 404 (not 400) for an unknown patient with an invalid body", async () => {
      const response = await signedIn(app, db)
        .post("/api/patients/999/reports")
        .send({});
      expect(response.status).toBe(404);
      expect(response.body).toEqual({ error: "PATIENT_NOT_FOUND" });
    });

    it("round-trips arteres through the endpoint", async () => {
      const patient = await createTestPatient();
      const response = await signedIn(app, db)
        .post(`/api/patients/${patient.id}/reports`)
        .send({
          doctor_name: "Dr Martin",
          exam_date: "2026-08-13",
          membres_inferieurs: {
            arteres: { droite: { afc: { vsm: 90, spectre: "triphasique" } } },
          },
        });
      expect(response.status).toBe(201);
      expect(response.body.arteres.droite.afc).toEqual({
        vsm: 90,
        spectre: "triphasique",
        flux: "laminaire",
        flux_source: "computed",
      });
    });

    it("rejects an invalid spectre with REPORT_FIELD_INVALID", async () => {
      const patient = await createTestPatient();
      const response = await signedIn(app, db)
        .post(`/api/patients/${patient.id}/reports`)
        .send({
          doctor_name: "Dr Martin",
          exam_date: "2026-08-13",
          membres_inferieurs: { arteres: { droite: { afc: { spectre: "bruit" } } } },
        });
      expect(response.status).toBe(400);
      expect(response.body).toEqual({ error: "REPORT_FIELD_INVALID" });
    });
  });

  describe("GET /patients/:id/reports", () => {
    async function addReports(patientId: number, count: number) {
      const ids: number[] = [];
      for (let i = 0; i < count; i += 1) {
        const response = await signedIn(app, db)
          .post(`/api/patients/${patientId}/reports`)
          .send({ doctor_name: "Dr. Martin", exam_date: "2026-08-13" });
        ids.push(response.body.id);
        // One draft per patient: validate before starting the next.
        validateForTest(db, response.body.id);
      }
      return ids;
    }

    it("lists a patient's reports newest first", async () => {
      const patient = await createTestPatient();
      const first = await signedIn(app, db)
        .post(`/api/patients/${patient.id}/reports`)
        .send({ doctor_name: "Dr. Martin", exam_date: "2026-08-13" });
      validateForTest(db, first.body.id);
      const second = await signedIn(app, db)
        .post(`/api/patients/${patient.id}/reports`)
        .send({ doctor_name: "Dr. Leroy", exam_date: "2026-08-14" });
      const response = await signedIn(app, db).get(`/api/patients/${patient.id}/reports`);
      expect(response.status).toBe(200);
      expect(response.body.items[0].id).toBe(second.body.id);
      expect(response.body.items).toHaveLength(2);
      expect(response.body.total).toBe(2);
    });

    it("returns an empty page when a patient has no reports", async () => {
      const patient = await createTestPatient();
      const response = await signedIn(app, db).get(`/api/patients/${patient.id}/reports`);
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ items: [], total: 0, limit: 10, offset: 0 });
    });

    it("returns only the slim projection, without artery data", async () => {
      const patient = await createTestPatient();
      await signedIn(app, db)
        .post(`/api/patients/${patient.id}/reports`)
        .send({
          doctor_name: "Dr. Martin",
          exam_date: "2026-08-13",
          tsa: { findings_text: "Plaque modérée" },
          membres_inferieurs: {
            arteres: { droite: { afc: { vsm: 90, spectre: "triphasique" } } },
          },
        });

      const response = await signedIn(app, db).get(`/api/patients/${patient.id}/reports`);

      expect(Object.keys(response.body.items[0]).sort()).toEqual([
        "created_at",
        "exam_date",
        "id",
        "patient_id",
        "status",
        "validated_at",
        "validated_by_name",
      ]);
    });

    it("applies the default limit and reports the true total", async () => {
      const patient = await createTestPatient();
      await addReports(patient.id, 12);

      const response = await signedIn(app, db).get(`/api/patients/${patient.id}/reports`);

      expect(response.body.items).toHaveLength(10);
      expect(response.body.total).toBe(12);
      expect(response.body.limit).toBe(10);
      expect(response.body.offset).toBe(0);
    });

    it("honours limit and offset and keeps the pages contiguous", async () => {
      const patient = await createTestPatient();
      await addReports(patient.id, 5);

      const all = await signedIn(app, db).get(`/api/patients/${patient.id}/reports`);
      const page = await signedIn(app, db).get(
        `/api/patients/${patient.id}/reports?limit=2&offset=2`,
      );

      expect(page.status).toBe(200);
      expect(page.body.items.map((r: { id: number }) => r.id)).toEqual(
        all.body.items.slice(2, 4).map((r: { id: number }) => r.id),
      );
      expect(page.body.total).toBe(5);
      expect(page.body.limit).toBe(2);
      expect(page.body.offset).toBe(2);
    });

    it("clamps an oversized limit and echoes the one applied", async () => {
      const patient = await createTestPatient();
      const response = await signedIn(app, db).get(
        `/api/patients/${patient.id}/reports?limit=5000`,
      );
      expect(response.status).toBe(200);
      expect(response.body.limit).toBe(100);
    });

    it("returns 400 for a malformed limit or offset", async () => {
      const patient = await createTestPatient();
      for (const query of ["limit=abc", "limit=0", "limit=-1", "offset=x", "offset=-2"]) {
        const response = await signedIn(app, db).get(
          `/api/patients/${patient.id}/reports?${query}`,
        );
        expect(response.status).toBe(400);
        expect(response.body).toEqual({ error: "REPORT_PAGINATION_INVALID" });
      }
    });

    it("returns 404 for an unknown patient", async () => {
      const response = await signedIn(app, db).get("/api/patients/999/reports");
      expect(response.status).toBe(404);
      expect(response.body).toEqual({ error: "PATIENT_NOT_FOUND" });
    });

    it("returns 404 (not 400) for an unknown patient with a bad query", async () => {
      const response = await signedIn(app, db).get("/api/patients/999/reports?limit=abc");
      expect(response.status).toBe(404);
      expect(response.body).toEqual({ error: "PATIENT_NOT_FOUND" });
    });
  });
});

describe("GET /reports/:id/pdf", () => {
  let db: Database.Database;
  let app: Express;

  beforeEach(() => {
    db = createConnection(":memory:");
    app = createApp(db, { log: () => {} });
  });

  async function createTestReport() {
    const patientResponse = await signedIn(app, db).post("/api/patients").send({
      first_name: "Jean",
      last_name: "Dupont",
      dob: "1958-03-12",
      sex: "M",
    });
    const reportResponse = await signedIn(app, db)
      .post(`/api/patients/${patientResponse.body.id}/reports`)
      .send({ doctor_name: "Dr. Martin", exam_date: "2026-08-13" });
    // Only a validated report has a PDF to download.
    const validated = await signedIn(app, db)
      .post(`/api/reports/${reportResponse.body.id}/validate`)
      .send({
        revision: reportResponse.body.revision,
        inputs_digest: reportResponse.body.inputs_digest,
      });
    return validated.body;
  }

  it("streams a PDF for an existing report", async () => {
    const report = await createTestReport();
    const response = await signedIn(app, db).get(`/api/reports/${report.id}/pdf`);
    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toContain("application/pdf");
    expect(response.body.slice(0, 4).toString()).toBe("%PDF");
  });

  it("sets a Content-Disposition header with a descriptive filename", async () => {
    const report = await createTestReport();
    const response = await signedIn(app, db).get(`/api/reports/${report.id}/pdf`);
    expect(response.headers["content-disposition"]).toBe(
      `inline; filename="Rapport_Echodoppler_DUPONT_Jean_2026-08-13_${report.id}.pdf"; ` +
        `filename*=UTF-8''Rapport_Echodoppler_DUPONT_Jean_2026-08-13_${report.id}.pdf`,
    );
  });

  it("returns 404 for an unknown report", async () => {
    const response = await signedIn(app, db).get("/api/reports/999/pdf");
    expect(response.status).toBe(404);
    expect(response.body).toEqual({ error: "REPORT_NOT_FOUND" });
  });

  it("returns 404 for a non-numeric report id", async () => {
    const response = await signedIn(app, db).get("/api/reports/not-a-number/pdf");
    expect(response.status).toBe(404);
    expect(response.body).toEqual({ error: "REPORT_NOT_FOUND" });
  });
});
