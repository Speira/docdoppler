import { describe, expect, it, beforeEach } from "vitest";
import supertest from "supertest";
import type Database from "better-sqlite3";
import type { Express } from "express";
import { createConnection } from "../db/index.js";
import { createApp } from "../app.js";

describe("patients routes", () => {
  let db: Database.Database;
  let app: Express;

  beforeEach(() => {
    db = createConnection(":memory:");
    app = createApp(db);
  });

  describe("POST /patients", () => {
    it("creates a patient", async () => {
      const response = await supertest(app).post("/api/patients").send({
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
      const response = await supertest(app).post("/api/patients").send({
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
      const response = await supertest(app).post("/api/patients").send({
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
      const response = await supertest(app).post("/api/patients").send({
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
      const response = await supertest(app).post("/api/patients").send({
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
      await supertest(app).post("/api/patients").send({
        first_name: "Bernard",
        last_name: "Martin",
        dob: "1970-01-01",
        sex: "M",
      });
      await supertest(app).post("/api/patients").send({
        first_name: "Alice",
        last_name: "Durand",
        dob: "1980-01-01",
        sex: "F",
      });
      const response = await supertest(app).get("/api/patients");
      expect(response.status).toBe(200);
      expect(
        response.body.map((p: { last_name: string }) => p.last_name),
      ).toEqual(["Durand", "Martin"]);
    });
  });

  describe("GET /patients/:id", () => {
    it("returns the patient with riskFactors null when none exist", async () => {
      const created = await supertest(app).post("/api/patients").send({
        first_name: "Jean",
        last_name: "Dupont",
        dob: "1958-03-12",
        sex: "M",
      });
      const response = await supertest(app).get(
        `/api/patients/${created.body.id}`,
      );
      expect(response.status).toBe(200);
      expect(response.body.riskFactors).toBeNull();
    });

    it("returns 404 for an unknown patient", async () => {
      const response = await supertest(app).get("/api/patients/999");
      expect(response.status).toBe(404);
      expect(response.body).toEqual({ error: "PATIENT_NOT_FOUND" });
    });

    it("returns 404 for a non-numeric id", async () => {
      const response = await supertest(app).get("/api/patients/not-a-number");
      expect(response.status).toBe(404);
      expect(response.body).toEqual({ error: "PATIENT_NOT_FOUND" });
    });
  });

  describe("PATCH /patients/:id", () => {
    it("updates only the provided fields", async () => {
      const created = await supertest(app).post("/api/patients").send({
        first_name: "Jean",
        last_name: "Dupont",
        dob: "1958-03-12",
        sex: "M",
      });
      const response = await supertest(app)
        .patch(`/api/patients/${created.body.id}`)
        .send({ first_name: "Jeanne" });
      expect(response.status).toBe(200);
      expect(response.body.first_name).toBe("Jeanne");
      expect(response.body.last_name).toBe("Dupont");
    });

    it("returns 404 for an unknown patient", async () => {
      const response = await supertest(app)
        .patch("/api/patients/999")
        .send({ first_name: "Jeanne" });
      expect(response.status).toBe(404);
      expect(response.body).toEqual({ error: "PATIENT_NOT_FOUND" });
    });

    it("returns 400 for an invalid field", async () => {
      const created = await supertest(app).post("/api/patients").send({
        first_name: "Jean",
        last_name: "Dupont",
        dob: "1958-03-12",
        sex: "M",
      });
      const response = await supertest(app)
        .patch(`/api/patients/${created.body.id}`)
        .send({ sex: "X" });
      expect(response.status).toBe(400);
      expect(response.body).toEqual({ error: "SEX_INVALID" });
    });

    it("returns 404 (not 400) for an unknown patient with an invalid body", async () => {
      const response = await supertest(app)
        .patch("/api/patients/999")
        .send({ sex: "X" });
      expect(response.status).toBe(404);
      expect(response.body).toEqual({ error: "PATIENT_NOT_FOUND" });
    });

    it("updates exam_date for an advance booking", async () => {
      const created = await supertest(app).post("/api/patients").send({
        first_name: "Jean",
        last_name: "Dupont",
        dob: "1958-03-12",
        sex: "M",
      });
      const response = await supertest(app)
        .patch(`/api/patients/${created.body.id}`)
        .send({ exam_date: "2026-12-01" });
      expect(response.status).toBe(200);
      expect(response.body.exam_date).toBe("2026-12-01");
    });
  });

  describe("POST /patients/:id/risk-factors", () => {
    it("creates a dated risk-factors entry", async () => {
      const created = await supertest(app).post("/api/patients").send({
        first_name: "Jean",
        last_name: "Dupont",
        dob: "1958-03-12",
        sex: "M",
      });
      const response = await supertest(app)
        .post(`/api/patients/${created.body.id}/risk-factors`)
        .send({ diabetes: true, hypertension: false });
      expect(response.status).toBe(201);
      expect(response.body.diabetes).toBe(1);
      expect(response.body.hypertension).toBe(0);
      expect(response.body.patient_id).toBe(created.body.id);
    });

    it("is reflected as the latest entry on GET /patients/:id", async () => {
      const created = await supertest(app).post("/api/patients").send({
        first_name: "Jean",
        last_name: "Dupont",
        dob: "1958-03-12",
        sex: "M",
      });
      await supertest(app)
        .post(`/api/patients/${created.body.id}/risk-factors`)
        .send({ diabetes: true });
      const response = await supertest(app).get(
        `/api/patients/${created.body.id}`,
      );
      expect(response.body.riskFactors.diabetes).toBe(1);
    });

    it("accepts smoking as a risk-factors field", async () => {
      const created = await supertest(app).post("/api/patients").send({
        first_name: "Jean",
        last_name: "Dupont",
        dob: "1958-03-12",
        sex: "M",
      });
      const response = await supertest(app)
        .post(`/api/patients/${created.body.id}/risk-factors`)
        .send({ smoking: true });
      expect(response.status).toBe(201);
      expect(response.body.smoking).toBe(1);
    });

    it("returns 404 for an unknown patient", async () => {
      const response = await supertest(app)
        .post("/api/patients/999/risk-factors")
        .send({ diabetes: true });
      expect(response.status).toBe(404);
      expect(response.body).toEqual({ error: "PATIENT_NOT_FOUND" });
    });

    it("returns 400 for a non-boolean field value", async () => {
      const created = await supertest(app).post("/api/patients").send({
        first_name: "Jean",
        last_name: "Dupont",
        dob: "1958-03-12",
        sex: "M",
      });
      const response = await supertest(app)
        .post(`/api/patients/${created.body.id}/risk-factors`)
        .send({ diabetes: "yes" });
      expect(response.status).toBe(400);
      expect(response.body).toEqual({
        error: "RISK_FACTOR_VALUE_INVALID",
      });
    });

    it("returns 404 (not 400) for an unknown patient with an invalid body", async () => {
      const response = await supertest(app)
        .post("/api/patients/999/risk-factors")
        .send({ diabetes: "yes" });
      expect(response.status).toBe(404);
      expect(response.body).toEqual({ error: "PATIENT_NOT_FOUND" });
    });
  });

  describe("DELETE /patients/:id", () => {
    it("deletes a patient and makes it unavailable afterwards", async () => {
      const created = await supertest(app).post("/api/patients").send({
        first_name: "Jean",
        last_name: "Dupont",
        dob: "1958-03-12",
        sex: "M",
      });
      const response = await supertest(app).delete(
        `/api/patients/${created.body.id}`,
      );
      expect(response.status).toBe(204);

      const getResponse = await supertest(app).get(
        `/api/patients/${created.body.id}`,
      );
      expect(getResponse.status).toBe(404);
    });

    it("returns 404 for an unknown patient", async () => {
      const response = await supertest(app).delete("/api/patients/999");
      expect(response.status).toBe(404);
      expect(response.body).toEqual({ error: "PATIENT_NOT_FOUND" });
    });

    it("returns 404 for a non-numeric id", async () => {
      const response = await supertest(app).delete("/api/patients/abc");
      expect(response.status).toBe(404);
      expect(response.body).toEqual({ error: "PATIENT_NOT_FOUND" });
    });
  });
});
