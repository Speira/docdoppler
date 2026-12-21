import { beforeEach, describe, expect, it } from "vitest";
import supertest from "supertest";
import type Database from "better-sqlite3";
import type { Express } from "express";
import { createApp } from "../app.js";
import { API_POLICIES, ROOT_POLICIES } from "../auth/policy.js";
import { createConnection } from "../db/index.js";
import { ensureTestUser, signedIn } from "../testing/auth.js";
import { approvalFor } from "../testing/reports.js";
import {
  ANONYMOUS_ACTOR,
  AUDIT_ACTIONS,
  recordAudit,
  runAudited,
  tailAudit,
  type AuditAction,
  type AuditRow,
} from "./audit.js";

const PATIENT = { first_name: "Zébulon", last_name: "Quetzalcoatl", dob: "1931-07-09", sex: "M" };
const REPORT = {
  doctor_name: "Dr. Martin",
  exam_date: "2026-08-13",
  indication: "Indication confidentielle xyzzy",
  conclusion: "Conclusion confidentielle plugh",
};

describe("audit_log table", () => {
  let db: Database.Database;
  beforeEach(() => {
    db = createConnection(":memory:");
    recordAudit(db, { action: "LOGIN_FAILURE", outcome: "failure", actor: ANONYMOUS_ACTOR });
  });

  it("refuses UPDATE", () => {
    expect(() => db.prepare("UPDATE audit_log SET outcome = 'success'").run()).toThrow(
      /append-only/,
    );
    expect(tailAudit(db)[0].outcome).toBe("failure");
  });

  it("refuses DELETE", () => {
    expect(() => db.prepare("DELETE FROM audit_log").run()).toThrow(/append-only/);
    expect(tailAudit(db)).toHaveLength(1);
  });

  it("has no column that could hold free text or an identity", () => {
    const columns = (db.prepare("PRAGMA table_info(audit_log)").all() as { name: string }[]).map(
      (column) => column.name,
    );
    expect(columns).toEqual([
      "id",
      "at",
      "user_id",
      "username",
      "role",
      "action",
      "patient_id",
      "report_id",
      "outcome",
      "client_address",
    ]);
  });

  it("stamps each entry with a UTC timestamp", () => {
    expect(tailAudit(db)[0].at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });

  it("refuses an action code outside the fixed list and an unknown outcome", () => {
    expect(() =>
      recordAudit(db, {
        action: "Dupont a lu le dossier" as AuditAction,
        outcome: "success",
        actor: ANONYMOUS_ACTOR,
      }),
    ).toThrow(/unknown action/);
    expect(() =>
      recordAudit(db, {
        action: "LOGOUT",
        outcome: "peut-être" as "success",
        actor: ANONYMOUS_ACTOR,
      }),
    ).toThrow(/CHECK constraint/);
  });

  it("stores a client address only when it is an IP address", () => {
    recordAudit(db, {
      action: "LOGOUT",
      outcome: "success",
      actor: ANONYMOUS_ACTOR,
      clientAddress: "<script>alert(1)</script>",
    });
    recordAudit(db, {
      action: "LOGOUT",
      outcome: "success",
      actor: ANONYMOUS_ACTOR,
      clientAddress: "192.168.1.31",
    });
    expect(tailAudit(db).map((row) => row.client_address)).toEqual(["", "", "192.168.1.31"]);
  });

  it("runAudited rolls the change back when the entry cannot be written", () => {
    db.exec("DROP TABLE audit_log");
    expect(() =>
      runAudited(
        db,
        () =>
          db
            .prepare("INSERT INTO patients (first_name, last_name, dob, sex) VALUES ('A','B','1970-01-01','M')")
            .run(),
        () => ({ action: "PATIENT_CREATE", outcome: "success", actor: ANONYMOUS_ACTOR }),
      ),
    ).toThrow();
    expect(db.prepare("SELECT COUNT(*) AS n FROM patients").get()).toEqual({ n: 0 });
  });

  it("tailAudit returns the latest entries oldest first, optionally for one patient", () => {
    for (const patientId of [1, 2, 1]) {
      recordAudit(db, { action: "PATIENT_READ", outcome: "success", actor: ANONYMOUS_ACTOR, patientId });
    }
    expect(tailAudit(db, { limit: 2 }).map((row) => row.patient_id)).toEqual([2, 1]);
    expect(tailAudit(db, { patientId: 1 }).map((row) => row.id)).toEqual([2, 4]);
  });
});

describe("audit entries written by the API", () => {
  let db: Database.Database;
  let app: Express;
  let doctorId: number;

  const rows = () => db.prepare("SELECT * FROM audit_log ORDER BY id").all() as AuditRow[];
  const last = () => rows().at(-1) as AuditRow;

  beforeEach(() => {
    db = createConnection(":memory:");
    app = createApp(db, { log: () => {} });
    doctorId = ensureTestUser(db, "doctor").id;
  });

  async function patientAndReport() {
    const doctor = signedIn(app, db);
    const patient = (await doctor.post("/api/patients").send(PATIENT)).body;
    const report = (await doctor.post(`/api/patients/${patient.id}/reports`).send(REPORT)).body;
    return { doctor, patient, report };
  }

  it("records who, what, which ids, the outcome and the address — for every action", async () => {
    const { doctor, patient, report } = await patientAndReport();
    await doctor.get("/api/patients");
    await doctor.get(`/api/patients/${patient.id}`);
    await doctor.patch(`/api/patients/${patient.id}`).send({ first_name: "Zéphyr" });
    await doctor.post(`/api/patients/${patient.id}/risk-factors`).send({ diabetes: true });
    await doctor.get(`/api/patients/${patient.id}/reports`);
    await doctor.get(`/api/patients/${patient.id}/reports/draft`);
    const saved = await doctor.put(`/api/reports/${report.id}`).send({ ...REPORT, revision: report.revision });
    await doctor.get(`/api/reports/${report.id}/draft-pdf`);
    await doctor.post(`/api/reports/${report.id}/validate`).send({ revision: saved.body.revision, inputs_digest: saved.body.inputs_digest });
    await doctor.get(`/api/reports/${report.id}/pdf`);
    await doctor.post(`/api/patients/${patient.id}/archive`);
    await doctor.post(`/api/patients/${patient.id}/restore`);
    await doctor.put("/api/settings").send({ doctor_name: "Dr Martin" });
    await doctor.get("/api/worklist?date=2026-08-13");

    expect(
      rows().map((row) => [row.action, row.patient_id, row.report_id, row.outcome]),
    ).toEqual([
      ["PATIENT_CREATE", patient.id, null, "success"],
      ["REPORT_CREATE", patient.id, report.id, "success"],
      ["PATIENT_LIST", null, null, "success"],
      ["PATIENT_READ", patient.id, null, "success"],
      ["PATIENT_UPDATE", patient.id, null, "success"],
      ["RISK_FACTORS_ADD", patient.id, null, "success"],
      ["REPORT_LIST", patient.id, null, "success"],
      ["REPORT_READ", patient.id, report.id, "success"],
      ["REPORT_UPDATE", patient.id, report.id, "success"],
      ["REPORT_DRAFT_PDF", patient.id, report.id, "success"],
      ["REPORT_VALIDATE", patient.id, report.id, "success"],
      ["REPORT_PDF", patient.id, report.id, "success"],
      ["PATIENT_ARCHIVE", patient.id, null, "success"],
      ["PATIENT_RESTORE", patient.id, null, "success"],
      ["SETTINGS_UPDATE", null, null, "success"],
      ["WORKLIST_READ", null, null, "success"],
    ]);
    for (const row of rows()) {
      expect(row.user_id).toBe(doctorId);
      expect(row.username).toBe("test-doctor");
      expect(row.role).toBe("doctor");
      expect(row.client_address).toMatch(/^(127\.0\.0\.1|::1)$/);
    }
  });

  it("every action the access table announces is a known code, and each one is exercised above or in auth.test.ts", () => {
    const announced = new Set(
      [...API_POLICIES, ...ROOT_POLICIES].flatMap((policy) => [...policy.audit]),
    );
    for (const action of announced) expect(AUDIT_ACTIONS).toContain(action);
    // State-changing and patient-data routes may not be silent.
    for (const policy of API_POLICIES) {
      const silent = policy.audit.length === 0;
      const mayBeSilent = ["/auth/status", "/auth/me", "/settings"].includes(policy.path) && policy.method === "GET";
      expect(silent, `${policy.method} ${policy.path}`).toBe(mayBeSilent);
    }
  });

  it("never contains a name, a birth date or clinical text", async () => {
    const { doctor, patient, report } = await patientAndReport();
    await doctor.get(`/api/patients/${patient.id}`);
    await doctor.post(`/api/reports/${report.id}/validate`).send(approvalFor(db, report.id));
    await doctor.get(`/api/reports/${report.id}/pdf`);
    await doctor.get("/api/worklist?date=2026-08-13");
    const dump = JSON.stringify(rows());
    for (const secret of ["Zébulon", "Quetzalcoatl", "1931-07-09", "1931", "xyzzy", "plugh", "Dr. Martin"]) {
      expect(dump).not.toContain(secret);
    }
  });

  it("keeps the user name and role as they were at the time", async () => {
    await signedIn(app, db, "secretary").get("/api/patients");
    db.prepare("UPDATE users SET username = 'renamed', role = 'doctor' WHERE role = 'secretary'").run();
    expect(last()).toMatchObject({ username: "test-secretary", role: "secretary" });
  });

  it("writes one entry per list call, not one per row", async () => {
    const doctor = signedIn(app, db);
    for (let n = 0; n < 3; n++) await doctor.post("/api/patients").send(PATIENT);
    const before = rows().length;
    await doctor.get("/api/patients");
    expect(rows().length - before).toBe(1);
  });

  it("does not record an archive or a restore that changed nothing", async () => {
    const { doctor, patient } = await patientAndReport();
    await doctor.post(`/api/patients/${patient.id}/restore`);
    await doctor.post(`/api/patients/${patient.id}/archive`);
    await doctor.post(`/api/patients/${patient.id}/archive`);
    expect(rows().filter((row) => row.action.startsWith("PATIENT_ARCHIVE"))).toHaveLength(1);
    expect(rows().filter((row) => row.action === "PATIENT_RESTORE")).toHaveLength(0);
  });

  it("records a refusal with the role that was refused and the target id", async () => {
    const { patient } = await patientAndReport();
    const secretary = signedIn(app, db, "secretary");
    await secretary.post(`/api/patients/${patient.id}/reports`).send(REPORT);
    expect(last()).toMatchObject({
      action: "ACCESS_DENIED",
      outcome: "denied",
      role: "secretary",
      username: "test-secretary",
      patient_id: patient.id,
    });
    await secretary.put("/api/settings").send({});
    expect(last()).toMatchObject({ action: "ACCESS_DENIED", patient_id: null });
  });

  it("does not record requests that failed validation or found nothing", async () => {
    const doctor = signedIn(app, db);
    await doctor.post("/api/patients").send({ first_name: "" });
    await doctor.get("/api/patients/424242");
    await doctor.get("/api/reports/424242/pdf");
    expect(rows()).toEqual([]);
  });

  it("records the local bridge's worklist call as a machine, with no user", async () => {
    await supertest(app).get("/worklist?date=2026-08-13");
    expect(last()).toMatchObject({
      action: "WORKLIST_READ",
      user_id: null,
      username: null,
      role: "machine",
    });
  });

  describe("when the audit entry cannot be written", () => {
    // The log is unavailable: simulate it by removing the table.
    const breakAudit = () => db.exec("DROP TABLE audit_log");

    it("a read fails instead of happening untraced", async () => {
      const { doctor, patient, report } = await patientAndReport();
      // A validated report (its PDF) and, on a second patient, a draft.
      await doctor.post(`/api/reports/${report.id}/validate`).send(approvalFor(db, report.id));
      const other = (await doctor.post("/api/patients").send(PATIENT)).body;
      const draft = (await doctor.post(`/api/patients/${other.id}/reports`).send(REPORT)).body;
      breakAudit();
      for (const url of [
        "/api/patients",
        `/api/patients/${patient.id}`,
        `/api/patients/${patient.id}/reports`,
        `/api/patients/${other.id}/reports/draft`,
        `/api/reports/${report.id}/pdf`,
        `/api/reports/${draft.id}/draft-pdf`,
        "/api/worklist?date=2026-08-13",
      ]) {
        const response = await doctor.get(url);
        expect(response.status, url).toBe(500);
        expect(response.body, url).toEqual({ error: "INTERNAL_ERROR" });
        expect(JSON.stringify(response.body) + response.text).not.toContain("Quetzalcoatl");
      }
      expect((await supertest(app).get("/worklist?date=2026-08-13")).status).toBe(500);
    });

    it("a draft save or a validation fails and leaves the draft as it was", async () => {
      const { doctor, report } = await patientAndReport();
      breakAudit();
      const stored = () =>
        db.prepare("SELECT status, revision, conclusion FROM reports WHERE id = ?").get(report.id);
      const before = stored();

      expect(
        (await doctor.put(`/api/reports/${report.id}`).send({ ...REPORT, conclusion: "Autre", revision: report.revision }))
          .status,
      ).toBe(500);
      expect(stored()).toEqual(before);

      expect(
        (await doctor.post(`/api/reports/${report.id}/validate`).send(approvalFor(db, report.id)))
          .status,
      ).toBe(500);
      expect(stored()).toEqual(before);
      // No status change, no stored PDF: the two go together or not at all.
      expect(db.prepare("SELECT COUNT(*) AS n FROM report_documents").get()).toEqual({ n: 0 });
    });

    it("a change fails and is rolled back", async () => {
      const doctor = signedIn(app, db);
      const patient = (await doctor.post("/api/patients").send(PATIENT)).body;
      breakAudit();

      expect((await doctor.post("/api/patients").send(PATIENT)).status).toBe(500);
      expect(db.prepare("SELECT COUNT(*) AS n FROM patients").get()).toEqual({ n: 1 });

      expect(
        (await doctor.patch(`/api/patients/${patient.id}`).send({ first_name: "Autre" })).status,
      ).toBe(500);
      expect(
        (db.prepare("SELECT first_name FROM patients").get() as { first_name: string }).first_name,
      ).toBe("Zébulon");

      expect((await doctor.post(`/api/patients/${patient.id}/archive`)).status).toBe(500);
      expect(
        (db.prepare("SELECT archived_at FROM patients").get() as { archived_at: string | null })
          .archived_at,
      ).toBeNull();

      expect(
        (await doctor.post(`/api/patients/${patient.id}/risk-factors`).send({ avc: true })).status,
      ).toBe(500);
      expect(db.prepare("SELECT COUNT(*) AS n FROM risk_factors").get()).toEqual({ n: 0 });

      expect(
        (await doctor.post(`/api/patients/${patient.id}/reports`).send(REPORT)).status,
      ).toBe(500);
      expect(db.prepare("SELECT COUNT(*) AS n FROM reports").get()).toEqual({ n: 0 });

      expect((await doctor.put("/api/settings").send({ doctor_name: "Dr X" })).status).toBe(500);
      expect(
        (db.prepare("SELECT doctor_name FROM clinic_settings").get() as { doctor_name: string })
          .doctor_name,
      ).toBe("");
    });

    it("a refused request is still not served", async () => {
      breakAudit();
      const response = await signedIn(app, db, "secretary").put("/api/settings").send({});
      // Not a 200 either way; the point is that it is not served.
      expect(response.status).toBe(500);
      expect(
        (db.prepare("SELECT doctor_name FROM clinic_settings").get() as { doctor_name: string })
          .doctor_name,
      ).toBe("");
    });
  });
});
