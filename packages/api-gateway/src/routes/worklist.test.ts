import { describe, expect, it, beforeEach } from "vitest";
import supertest from "supertest";
import type Database from "better-sqlite3";
import type { Express } from "express";
import { createConnection } from "../db/index.js";
import { createApp } from "../app.js";
import { signedIn } from "../testing/auth.js";

describe("GET /worklist", () => {
  let db: Database.Database;
  let app: Express;

  beforeEach(() => {
    db = createConnection(":memory:");
    app = createApp(db, { log: () => {} });
  });

  it("returns patients matching the given exam_date", async () => {
    await signedIn(app, db).post("/api/patients").send({
      first_name: "Jean",
      last_name: "Dupont",
      dob: "1958-03-12",
      sex: "M",
      exam_date: "2026-08-12",
    });
    await signedIn(app, db).post("/api/patients").send({
      first_name: "Other",
      last_name: "Day",
      dob: "1990-01-01",
      sex: "F",
      exam_date: "2026-08-13",
    });

    const response = await supertest(app).get("/worklist?date=2026-08-12");
    expect(response.status).toBe(200);
    expect(response.body).toHaveLength(1);
    expect(response.body[0].last_name).toBe("Dupont");
    expect(response.body[0].accession_number).toBe("20260812-001");
  });

  it("sends the latest risk-factors entry as additional_patient_history text", async () => {
    const created = await signedIn(app, db).post("/api/patients").send({
      first_name: "Jean",
      last_name: "Dupont",
      dob: "1958-03-12",
      sex: "M",
      exam_date: "2026-08-12",
    });
    await signedIn(app, db)
      .post(`/api/patients/${created.body.id}/risk-factors`)
      .send({ diabetes: true, hypertension: true });
    await signedIn(app, db)
      .post(`/api/patients/${created.body.id}/risk-factors`)
      .send({ smoking: true, hypertension: true });

    const response = await supertest(app).get("/worklist?date=2026-08-12");
    expect(response.body[0].additional_patient_history).toBe("HTA, Tabagisme");
  });

  it("sends additional_patient_history null when no risk factor is recorded", async () => {
    await signedIn(app, db).post("/api/patients").send({
      first_name: "Jean",
      last_name: "Dupont",
      dob: "1958-03-12",
      sex: "M",
      exam_date: "2026-08-12",
    });

    const response = await supertest(app).get("/worklist?date=2026-08-12");
    expect(response.body[0].additional_patient_history).toBeNull();
  });

  it("leaves archived patients off the scanner's list until they are restored", async () => {
    const created = await signedIn(app, db).post("/api/patients").send({
      first_name: "Jean",
      last_name: "Dupont",
      dob: "1958-03-12",
      sex: "M",
      exam_date: "2026-08-12",
    });
    await signedIn(app, db).post(`/api/patients/${created.body.id}/archive`);

    for (const url of ["/worklist?date=2026-08-12", "/api/worklist?date=2026-08-12"]) {
      const response = await signedIn(app, db).get(url);
      expect(response.status).toBe(200);
      expect(response.body).toEqual([]);
    }

    await signedIn(app, db).post(`/api/patients/${created.body.id}/restore`);
    const restored = await supertest(app).get("/worklist?date=2026-08-12");
    expect(restored.body).toHaveLength(1);
  });

  it("returns an empty array when no patients match the date", async () => {
    const response = await supertest(app).get("/worklist?date=2026-08-12");
    expect(response.status).toBe(200);
    expect(response.body).toEqual([]);
  });

  it("returns 400 for a missing date", async () => {
    const response = await supertest(app).get("/worklist");
    expect(response.status).toBe(400);
    expect(response.body).toEqual({ error: "DATE_INVALID" });
  });

  it("returns 400 for a malformed date", async () => {
    const response = await supertest(app).get("/worklist?date=12-08-2026");
    expect(response.status).toBe(400);
    expect(response.body).toEqual({ error: "DATE_INVALID" });
  });

  it("answers identically under /api/worklist", async () => {
    await signedIn(app, db).post("/api/patients").send({
      first_name: "Jean",
      last_name: "Dupont",
      dob: "1958-03-12",
      sex: "M",
      exam_date: "2026-08-12",
    });

    const legacy = await supertest(app).get("/worklist?date=2026-08-12");
    const prefixed = await signedIn(app, db).get("/api/worklist?date=2026-08-12");
    expect(prefixed.status).toBe(200);
    expect(prefixed.body).toEqual(legacy.body);
    expect(prefixed.body).toHaveLength(1);
  });
});
