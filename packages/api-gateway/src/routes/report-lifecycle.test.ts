import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import type Database from "better-sqlite3";
import type { Express } from "express";
import { extractText, getDocumentProxy } from "unpdf";
import { createApp } from "../app.js";
import { createConnection, ONE_DRAFT_PER_PATIENT_INDEX } from "../db/index.js";
import { DRAFT_WATERMARK_TEXT } from "../pdf/report-pdf.js";
import { ensureTestUser, signedIn } from "../testing/auth.js";
import { approvalFor, TEST_PDF_BYTES, validateForTest } from "../testing/reports.js";

// Draft → validated lifecycle, the frozen PDF and the overridable derived
// values (roadmap C3, C4, F2, F3). Identities are obviously fake.

const PATIENT = { first_name: "Zébulon", last_name: "Quetzalcoatl", dob: "1931-07-09", sex: "M" };
const REPORT = { doctor_name: "Dr Test", exam_date: "2026-08-13" };

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

async function pagesOf(bytes: Uint8Array): Promise<string[]> {
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  const { text } = await extractText(pdf, { mergePages: false });
  return text.map((page) => page.replace(/\s+/g, " "));
}

describe("report lifecycle", () => {
  let db: Database.Database;
  let app: Express;
  let doctor: ReturnType<typeof signedIn>;
  let secretary: ReturnType<typeof signedIn>;

  beforeEach(() => {
    db = createConnection(":memory:");
    app = createApp(db, { log: () => {} });
    doctor = signedIn(app, db, "doctor");
    secretary = signedIn(app, db, "secretary");
  });

  const newPatient = async (overrides: object = {}) =>
    (await doctor.post("/api/patients").send({ ...PATIENT, ...overrides })).body;
  const newDraft = async (patientId: number, body: object = {}) =>
    (await doctor.post(`/api/patients/${patientId}/reports`).send({ ...REPORT, ...body })).body;
  // Validates with the revision and digest the caller holds; a caller that only
  // names a revision gets the digest of the report as it stands.
  const validate = (report: { id: number; revision: number; inputs_digest?: string }) =>
    doctor.post(`/api/reports/${report.id}/validate`).send({
      revision: report.revision,
      inputs_digest: report.inputs_digest ?? approvalFor(db, report.id).inputs_digest,
    });
  /** The stored revision: what a client that just read the draft would send back. */
  const rev = (id: number) =>
    (db.prepare("SELECT revision FROM reports WHERE id = ?").get(id) as { revision: number })
      .revision;
  const statusOf = (id: number) =>
    (db.prepare("SELECT status FROM reports WHERE id = ?").get(id) as { status: string }).status;
  const documents = () =>
    (db.prepare("SELECT COUNT(*) AS n FROM report_documents").get() as { n: number }).n;

  describe("drafts", () => {
    it("creates a report as a draft, never as a final document", async () => {
      const patient = await newPatient();
      const response = await doctor.post(`/api/patients/${patient.id}/reports`).send(REPORT);
      expect(response.status).toBe(201);
      expect(response.body).toMatchObject({
        status: "draft",
        revision: 1,
        validated_at: null,
        validated_by_user_id: null,
        validated_by_name: null,
      });
      expect(documents()).toBe(0);
    });

    it("ignores a status sent by the client", async () => {
      const patient = await newPatient();
      const report = await newDraft(patient.id, { status: "validated", validated_at: "2020-01-01" });
      expect(report.status).toBe("draft");
      expect(report.validated_at).toBeNull();
    });

    it("allows one draft per patient: a second start answers 409 with the draft to reopen", async () => {
      const patient = await newPatient();
      const draft = await newDraft(patient.id);

      const second = await doctor.post(`/api/patients/${patient.id}/reports`).send(REPORT);
      expect(second.status).toBe(409);
      expect(second.body).toEqual({ error: "REPORT_DRAFT_EXISTS", report_id: draft.id });
      expect(db.prepare("SELECT COUNT(*) AS n FROM reports").get()).toEqual({ n: 1 });

      // Another patient is unaffected, and so is this one once the draft is validated.
      const other = await newPatient({ last_name: "Autre" });
      expect((await doctor.post(`/api/patients/${other.id}/reports`).send(REPORT)).status).toBe(201);
      expect((await validate(draft)).status).toBe(200);
      expect((await doctor.post(`/api/patients/${patient.id}/reports`).send(REPORT)).status).toBe(201);
    });

    it("serves the patient's draft whole to the doctor, null when there is none", async () => {
      const patient = await newPatient();
      const none = await doctor.get(`/api/patients/${patient.id}/reports/draft`);
      expect(none.status).toBe(200);
      expect(none.body).toEqual({ draft: null });

      const draft = await newDraft(patient.id, {
        conclusion: "Conclusion fictive",
        membres_inferieurs: { arteres: { droite: { afc: { vsm: 90, spectre: "triphasique" } } } },
      });
      const found = await doctor.get(`/api/patients/${patient.id}/reports/draft`);
      expect(found.body.draft).toEqual(draft);
      expect(found.body.draft.arteres.droite.afc.flux).toBe("laminaire");

      await validate(draft);
      expect((await doctor.get(`/api/patients/${patient.id}/reports/draft`)).body).toEqual({
        draft: null,
      });
      expect((await doctor.get("/api/patients/424242/reports/draft")).status).toBe(404);
    });

    it("updates a draft any number of times, replacing its content and bumping the revision", async () => {
      const patient = await newPatient();
      const draft = await newDraft(patient.id, {
        conclusion: "Première version",
        membres_inferieurs: {
          pression_cheville_droite: 120,
          pression_bras_droit: 130,
          pression_bras_gauche: 140,
          arteres: {
            droite: { afc: { vsm: 90, spectre: "triphasique" }, afs: { spectre: "diphasique" } },
          },
        },
      });
      expect(draft.mi_ips_droit).toBe(0.86);

      const updated = await doctor.put(`/api/reports/${draft.id}`).send({
        revision: rev(draft.id),
        ...REPORT,
        conclusion: "Deuxième version",
        membres_inferieurs: {
          pression_cheville_droite: 70,
          pression_bras_droit: 130,
          pression_bras_gauche: 140,
          arteres: { droite: { afc: { vsm: 85, spectre: "monophasique" } } },
        },
      });
      expect(updated.status).toBe(200);
      expect(updated.body).toMatchObject({
        id: draft.id,
        status: "draft",
        revision: 2,
        conclusion: "Deuxième version",
        mi_ips_droit: 0.5,
        mi_ips_droit_source: "computed",
      });
      // The artery removed from the form is gone from the report; the other follows its spectre.
      expect(updated.body.arteres).toEqual({
        droite: {
          afc: { vsm: 85, spectre: "monophasique", flux: "amortie", flux_source: "computed" },
        },
      });

      const again = await doctor.put(`/api/reports/${draft.id}`).send({ ...REPORT, revision: rev(draft.id) });
      expect(again.body.revision).toBe(3);
      expect(again.body.conclusion).toBe("");
      expect(again.body.arteres).toEqual({});
      expect(db.prepare("SELECT COUNT(*) AS n FROM reports").get()).toEqual({ n: 1 });
    });

    it("refuses a malformed update, an unknown report, and an archived patient's draft", async () => {
      const patient = await newPatient();
      const draft = await newDraft(patient.id, { conclusion: "Intacte" });

      const invalid = await doctor.put(`/api/reports/${draft.id}`).send({ exam_date: "2026-08-13" });
      expect(invalid.status).toBe(400);
      expect(invalid.body).toEqual({ error: "DOCTOR_NAME_REQUIRED" });
      const unknown = await doctor.put("/api/reports/424242").send({ ...REPORT, revision: 1 });
      expect(unknown.status).toBe(404);
      expect(unknown.body).toEqual({ error: "REPORT_NOT_FOUND" });

      await doctor.post(`/api/patients/${patient.id}/archive`);
      for (const response of [
        await doctor.put(`/api/reports/${draft.id}`).send({ ...REPORT, revision: rev(draft.id) }),
        await validate(draft),
      ]) {
        expect(response.status).toBe(409);
        expect(response.body).toEqual({ error: "PATIENT_ARCHIVED" });
      }
      expect(
        db.prepare("SELECT status, revision, conclusion FROM reports").get(),
      ).toEqual({ status: "draft", revision: 1, conclusion: "Intacte" });
    });

    it("shows the status in the history and in the patient list's latest report", async () => {
      const patient = await newPatient();
      const draft = await newDraft(patient.id);
      const latest = async () => (await secretary.get("/api/patients")).body[0].latest_report;
      const history = async () =>
        (await secretary.get(`/api/patients/${patient.id}/reports`)).body.items[0];

      expect(await latest()).toMatchObject({ id: draft.id, status: "draft", validated_at: null });
      expect(await history()).toMatchObject({
        id: draft.id,
        status: "draft",
        validated_at: null,
        validated_by_name: null,
      });

      await validate(draft);
      expect(await latest()).toMatchObject({ status: "validated", validated_at: expect.any(String) });
      expect(await history()).toMatchObject({ status: "validated", validated_by_name: "Dr Test" });
    });
  });

  describe("validation", () => {
    it("is the doctor's act: records who and when, and stores the PDF with it", async () => {
      const patient = await newPatient();
      const draft = await newDraft(patient.id);
      const response = await validate(draft);

      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({
        id: draft.id,
        status: "validated",
        validated_by_user_id: ensureTestUser(db, "doctor").id,
        validated_by_name: "Dr Test",
      });
      expect(response.body.validated_at).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
      expect(documents()).toBe(1);
    });

    it("keeps the validator's name as it was, whatever happens to the account later", async () => {
      const patient = await newPatient();
      const draft = await newDraft(patient.id);
      await validate(draft);
      db.prepare("UPDATE users SET display_name = 'Renommé'").run();
      const history = await doctor.get(`/api/patients/${patient.id}/reports`);
      expect(history.body.items[0].validated_by_name).toBe("Dr Test");
    });

    it("a secretary cannot validate, edit, reopen or preview a draft — and nothing changes", async () => {
      const patient = await newPatient();
      const draft = await newDraft(patient.id, { conclusion: "Intacte" });

      for (const response of [
        await secretary.post(`/api/reports/${draft.id}/validate`).send({ revision: 1 }),
        await secretary.put(`/api/reports/${draft.id}`).send({ ...REPORT, conclusion: "Modifiée" }),
        await secretary.get(`/api/patients/${patient.id}/reports/draft`),
        await secretary.get(`/api/reports/${draft.id}/draft-pdf`),
      ]) {
        expect(response.status).toBe(403);
        expect(response.body).toEqual({ error: "FORBIDDEN" });
      }
      expect(
        db.prepare("SELECT status, revision, conclusion FROM reports").get(),
      ).toEqual({ status: "draft", revision: 1, conclusion: "Intacte" });
      expect(documents()).toBe(0);
    });

    it("must name the revision the doctor saw", async () => {
      const patient = await newPatient();
      const draft = await newDraft(patient.id);

      for (const body of [{}, { revision: "1" }, { revision: 0 }, { revision: 1.5 }]) {
        const response = await doctor.post(`/api/reports/${draft.id}/validate`).send(body);
        expect(response.status).toBe(400);
        expect(response.body).toEqual({ error: "REPORT_REVISION_REQUIRED" });
      }

      // Saved again elsewhere in the meantime: the revision on screen is stale.
      await doctor.put(`/api/reports/${draft.id}`).send({ revision: rev(draft.id), ...REPORT, conclusion: "Modifiée" });
      const stale = await validate(draft);
      expect(stale.status).toBe(409);
      expect(stale.body).toEqual({ error: "REPORT_CHANGED" });
      expect(statusOf(draft.id)).toBe("draft");
      expect(documents()).toBe(0);

      expect((await validate({ id: draft.id, revision: 2 })).status).toBe(200);
    });

    it("happens once: a validated report cannot be validated, edited or previewed as a draft again", async () => {
      const patient = await newPatient();
      const draft = await newDraft(patient.id, { conclusion: "Version validée" });
      await validate(draft);

      for (const response of [
        await validate(draft),
        await doctor.put(`/api/reports/${draft.id}`).send({ revision: rev(draft.id), ...REPORT, conclusion: "Après coup" }),
        await doctor.get(`/api/reports/${draft.id}/draft-pdf`),
      ]) {
        expect(response.status).toBe(409);
        expect(response.body).toEqual({ error: "REPORT_ALREADY_VALIDATED" });
      }
      expect(
        (db.prepare("SELECT conclusion FROM reports").get() as { conclusion: string }).conclusion,
      ).toBe("Version validée");
      expect(documents()).toBe(1);
    });

    it("answers 404 for an unknown report", async () => {
      const response = await doctor.post("/api/reports/424242/validate").send({ revision: 1 });
      expect(response.status).toBe(404);
      expect(response.body).toEqual({ error: "REPORT_NOT_FOUND" });
    });
  });

  describe("immutability, enforced by the database itself", () => {
    async function validatedWithArtery() {
      const patient = await newPatient();
      const draft = await newDraft(patient.id, {
        membres_inferieurs: { arteres: { droite: { afc: { vsm: 90, spectre: "triphasique" } } } },
      });
      await validate(draft);
      return { patient, report: draft };
    }

    it("refuses any UPDATE of a validated report, including a return to draft", async () => {
      const { report } = await validatedWithArtery();
      for (const sql of [
        "UPDATE reports SET conclusion = 'Falsifiée' WHERE id = ?",
        "UPDATE reports SET status = 'draft' WHERE id = ?",
        "UPDATE reports SET validated_by_name = 'Autre' WHERE id = ?",
        "UPDATE reports SET mi_ips_droit = 1.0 WHERE id = ?",
      ]) {
        expect(() => db.prepare(sql).run(report.id), sql).toThrow(/never modified/);
      }
    });

    it("refuses any change to the artery rows of a validated report", async () => {
      const { report } = await validatedWithArtery();
      expect(() =>
        db.prepare("UPDATE report_arteries SET spectre = 'monophasique' WHERE report_id = ?").run(report.id),
      ).toThrow(/never modified/);
      expect(() =>
        db
          .prepare("INSERT INTO report_arteries (report_id, side, artery, spectre) VALUES (?, 'gauche', 'afs', 'diphasique')")
          .run(report.id),
      ).toThrow(/never modified/);
      expect(() => db.prepare("DELETE FROM report_arteries").run()).toThrow(/never deleted/);
    });

    it("leaves a draft and its artery rows editable, and still refuses every delete", async () => {
      const patient = await newPatient();
      const draft = await newDraft(patient.id, {
        membres_inferieurs: { arteres: { droite: { afc: { spectre: "triphasique" } } } },
      });
      db.prepare("UPDATE reports SET conclusion = 'ok' WHERE id = ?").run(draft.id);
      db.prepare("UPDATE report_arteries SET vsm = 80 WHERE report_id = ?").run(draft.id);
      expect(() => db.prepare("DELETE FROM reports").run()).toThrow(/never deleted/);
      expect(() => db.prepare("DELETE FROM report_arteries").run()).toThrow(/never deleted/);
    });

    it("makes the stored PDF append-only", async () => {
      const { report } = await validatedWithArtery();
      expect(() => db.prepare("UPDATE report_documents SET pdf = x'00'").run()).toThrow(
        /never modified/,
      );
      expect(() => db.prepare("UPDATE report_documents SET sha256 = 'x'").run()).toThrow(
        /never modified/,
      );
      expect(() => db.prepare("DELETE FROM report_documents").run()).toThrow(/never deleted/);
      // A second document for the same report, or one for an already validated report.
      expect(() =>
        db
          .prepare("INSERT INTO report_documents (report_id, pdf, sha256, filename) VALUES (?, x'00', 'x', 'x.pdf')")
          .run(report.id),
      ).toThrow();
    });

    it("refuses a report inserted as validated, and a validation without who, when or the PDF", async () => {
      const patient = await newPatient();
      expect(() =>
        db
          .prepare("INSERT INTO reports (patient_id, doctor_name, exam_date, status) VALUES (?, 'Dr Test', '2026-08-13', 'validated')")
          .run(patient.id),
      ).toThrow(/starts as a draft/);

      const draft = await newDraft(patient.id);
      expect(() =>
        db.prepare("UPDATE reports SET status = 'validated' WHERE id = ?").run(draft.id),
      ).toThrow(/validation needs/);
      expect(() =>
        db
          .prepare(
            "UPDATE reports SET status = 'validated', validated_at = datetime('now'), validated_by_user_id = 1, validated_by_name = 'Dr Test' WHERE id = ?",
          )
          .run(draft.id),
      ).toThrow(/validation needs/);
      expect(statusOf(draft.id)).toBe("draft");
    });

    it("refuses a second draft for the same patient even written directly", async () => {
      const patient = await newPatient();
      await newDraft(patient.id);
      expect(
        db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = ?").get(
          ONE_DRAFT_PER_PATIENT_INDEX,
        ),
      ).toBeDefined();
      expect(() =>
        db
          .prepare("INSERT INTO reports (patient_id, doctor_name, exam_date) VALUES (?, 'Dr Test', '2026-08-14')")
          .run(patient.id),
      ).toThrow(/UNIQUE/);
    });
  });

  describe("PDF: frozen once validated, watermarked while a draft", () => {
    it("does not serve a draft as a report PDF, to either role", async () => {
      const patient = await newPatient();
      const draft = await newDraft(patient.id);
      for (const client of [doctor, secretary]) {
        const response = await client.get(`/api/reports/${draft.id}/pdf`);
        expect(response.status).toBe(409);
        expect(response.body).toEqual({ error: "REPORT_NOT_VALIDATED" });
      }
    });

    it("returns byte-identical content after the patient, risk factors and settings change", async () => {
      await doctor.put("/api/settings").send({ doctor_name: "Dr Avant", address: "1 rue Initiale" });
      const patient = await newPatient();
      await doctor.post(`/api/patients/${patient.id}/risk-factors`).send({ diabetes: true });
      const draft = await newDraft(patient.id, {
        aorte_abdominale: { diametre: "22" },
        conclusion: "Conclusion fictive",
      });
      await validate(draft);

      const stored = db.prepare("SELECT pdf, sha256, filename FROM report_documents").get() as {
        pdf: Buffer;
        sha256: string;
        filename: string;
      };
      expect(stored.sha256).toBe(sha256(stored.pdf));
      const first = await doctor.get(`/api/reports/${draft.id}/pdf`).buffer(true);
      expect(first.status).toBe(200);
      expect(sha256(first.body)).toBe(stored.sha256);

      // Everything the PDF is made from changes afterwards.
      await doctor.patch(`/api/patients/${patient.id}`).send({
        first_name: "Renommé",
        last_name: "Autrement",
        dob: "1990-01-01",
        sex: "F",
      });
      await doctor.post(`/api/patients/${patient.id}/risk-factors`).send({ smoking: true, avc: true });
      await doctor.put("/api/settings").send({
        doctor_name: "Dr Après",
        address: "99 avenue Nouvelle",
        mindray_characteristics: "Autre appareil",
        propose_aorte_band: false,
        print_reference_notes: false,
      });

      for (const client of [doctor, secretary]) {
        const later = await client.get(`/api/reports/${draft.id}/pdf`).buffer(true);
        expect(later.status).toBe(200);
        expect(later.headers["content-type"]).toContain("application/pdf");
        expect(sha256(later.body)).toBe(stored.sha256);
        expect(Buffer.compare(later.body, first.body)).toBe(0);
        // The download name is the one issued too.
        expect(later.headers["content-disposition"]).toBe(first.headers["content-disposition"]);
        expect(later.headers["content-disposition"]).toContain("QUETZALCOATL_Zebulon");
      }
      const [page] = await pagesOf(first.body);
      expect(page).toContain("QUETZALCOATL Zébulon");
      expect(page).toContain("Dr Avant");
      expect(page).toContain("Bilan vasculaire : Diabète");
      expect(page).toContain("22 mm (Normal)");
      expect(page).toContain("Repères");
      expect(page).not.toContain("BROUILLON");
      expect(page).not.toContain("Autrement");
    });

    it("previews a draft with the BROUILLON mark on every page and a different file name", async () => {
      const patient = await newPatient();
      const draft = await newDraft(patient.id, {
        // Long enough to run over several pages.
        conclusion: Array.from({ length: 90 }, (_, i) => `Ligne fictive numéro ${i + 1}.`).join("\n"),
      });
      const response = await doctor.get(`/api/reports/${draft.id}/draft-pdf`).buffer(true);

      expect(response.status).toBe(200);
      expect(response.headers["content-type"]).toContain("application/pdf");
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.headers["content-disposition"]).toContain(
        `filename="BROUILLON_Rapport_Echodoppler_QUETZALCOATL_Zebulon_2026-08-13_${draft.id}.pdf"`,
      );
      const pages = await pagesOf(response.body);
      expect(pages.length).toBeGreaterThan(1);
      for (const page of pages) {
        // Banner and diagonal watermark: twice per page.
        expect(page.split(DRAFT_WATERMARK_TEXT).length - 1).toBeGreaterThanOrEqual(2);
      }
      // A preview stores nothing and changes nothing.
      expect(documents()).toBe(0);
      expect(statusOf(draft.id)).toBe("draft");

      // The issued document of the same report carries no such mark.
      await validate(draft);
      const issued = await doctor.get(`/api/reports/${draft.id}/pdf`).buffer(true);
      for (const page of await pagesOf(issued.body)) expect(page).not.toContain("BROUILLON");
      expect(issued.headers["content-disposition"]).not.toContain("BROUILLON");
    });

    it("the preview follows the draft and the current settings until validation", async () => {
      const patient = await newPatient();
      const draft = await newDraft(patient.id, { conclusion: "Avant" });
      const text = async () =>
        (await pagesOf((await doctor.get(`/api/reports/${draft.id}/draft-pdf`).buffer(true)).body))[0];
      expect(await text()).toContain("Avant");
      await doctor.put(`/api/reports/${draft.id}`).send({ revision: rev(draft.id), ...REPORT, conclusion: "Après" });
      await doctor.put("/api/settings").send({ doctor_name: "Dr Nouveau" });
      const after = await text();
      expect(after).toContain("Après");
      expect(after).toContain("Dr Nouveau");
    });

    it("serves the stored bytes as they are (no regeneration)", async () => {
      const patient = await newPatient();
      const draft = await newDraft(patient.id);
      validateForTest(db, draft.id);
      const response = await secretary.get(`/api/reports/${draft.id}/pdf`).buffer(true);
      expect(response.status).toBe(200);
      expect(Buffer.compare(response.body, Buffer.from(TEST_PDF_BYTES))).toBe(0);
    });
  });

  describe("derived values: proposed, overridable, never silently recomputed", () => {
    const pressures = (cheville: number) => ({
      pression_cheville_droite: cheville,
      pression_cheville_gauche: cheville,
      pression_bras_droit: 130,
      pression_bras_gauche: 140,
    });

    it("marks what it computed as computed", async () => {
      const patient = await newPatient();
      const draft = await newDraft(patient.id, {
        aorte_abdominale: { diametre: "27" },
        membres_inferieurs: {
          ...pressures(120),
          arteres: { droite: { afc: { spectre: "triphasique" }, afs: { spectre: "diphasique" } } },
        },
      });
      expect(draft).toMatchObject({
        mi_ips_droit: 0.86,
        mi_ips_droit_source: "computed",
        mi_ips_gauche: 0.86,
        mi_ips_gauche_source: "computed",
        aorte_band: "Ectasie",
        aorte_band_source: "computed",
      });
      expect(draft.arteres.droite.afc).toMatchObject({ flux: "laminaire", flux_source: "computed" });
      expect(draft.arteres.droite.afs).toMatchObject({ flux: "", flux_source: "computed" });
    });

    it("keeps the doctor's own IPS, band and Flux when the inputs change afterwards", async () => {
      const patient = await newPatient();
      const overrides = {
        aorte_abdominale: { diametre: "27", band_source: "entered", band: " Ectasie débutante " },
        membres_inferieurs: {
          ...pressures(120),
          ips_droit_source: "entered",
          ips_droit: 0.7,
          arteres: {
            droite: { afc: { spectre: "triphasique", flux_source: "entered", flux: "turbulent" } },
          },
        },
      };
      const draft = await newDraft(patient.id, overrides);
      expect(draft).toMatchObject({
        mi_ips_droit: 0.7,
        mi_ips_droit_source: "entered",
        mi_ips_gauche: 0.86,
        mi_ips_gauche_source: "computed",
        aorte_band: "Ectasie débutante",
        aorte_band_source: "entered",
      });
      expect(draft.arteres.droite.afc).toMatchObject({ flux: "turbulent", flux_source: "entered" });

      // Pressures, diameter and spectre all change; the overrides are sent back as they were.
      const updated = await doctor.put(`/api/reports/${draft.id}`).send({
        revision: rev(draft.id),
        ...REPORT,
        aorte_abdominale: { ...overrides.aorte_abdominale, diametre: "40" },
        membres_inferieurs: {
          ...overrides.membres_inferieurs,
          ...pressures(70),
          arteres: {
            droite: { afc: { spectre: "monophasique", flux_source: "entered", flux: "turbulent" } },
          },
        },
      });
      expect(updated.body).toMatchObject({
        mi_ips_droit: 0.7, // entered: untouched
        mi_ips_gauche: 0.5, // computed: follows the pressures
        aorte_band: "Ectasie débutante",
        aorte_band_source: "entered",
      });
      expect(updated.body.arteres.droite.afc.flux).toBe("turbulent");

      const page = (
        await pagesOf((await doctor.get(`/api/reports/${draft.id}/draft-pdf`).buffer(true)).body)
      )[0];
      expect(page).toContain("Droite : IPS : 0.7");
      expect(page).toContain("Gauche : IPS : 0.5");
      expect(page).toContain("40 mm (Ectasie débutante)");
      expect(page).toContain("Spectre : monophasique. Flux : turbulent");
      expect(page).not.toContain("calculé");
    });

    it("lets the doctor clear a derived value, and take the calculation back", async () => {
      const patient = await newPatient();
      const draft = await newDraft(patient.id, {
        aorte_abdominale: { diametre: "22", band_source: "entered", band: "" },
        membres_inferieurs: {
          ...pressures(120),
          ips_droit_source: "entered",
          ips_droit: null,
          arteres: { droite: { afc: { spectre: "triphasique", flux_source: "entered", flux: "" } } },
        },
      });
      expect(draft).toMatchObject({
        mi_ips_droit: null,
        mi_ips_droit_source: "entered",
        aorte_band: "",
        aorte_band_source: "entered",
      });
      expect(draft.arteres.droite.afc).toMatchObject({ flux: "", flux_source: "entered" });
      const page = (
        await pagesOf((await doctor.get(`/api/reports/${draft.id}/draft-pdf`).buffer(true)).body)
      )[0];
      expect(page).toContain("Diamètre antéro-postérieur : 22 mm");
      expect(page).not.toContain("(Normal)");
      expect(page).not.toContain("Droite : IPS");
      expect(page).not.toContain("Flux :");

      const back = await doctor.put(`/api/reports/${draft.id}`).send({
        revision: rev(draft.id),
        ...REPORT,
        aorte_abdominale: { diametre: "22" },
        membres_inferieurs: {
          ...pressures(120),
          arteres: { droite: { afc: { spectre: "triphasique" } } },
        },
      });
      expect(back.body).toMatchObject({
        mi_ips_droit: 0.86,
        mi_ips_droit_source: "computed",
        aorte_band: "Normal",
        aorte_band_source: "computed",
      });
      expect(back.body.arteres.droite.afc).toMatchObject({ flux: "laminaire", flux_source: "computed" });
    });

    it("accepts an IPS typed without any pressure", async () => {
      const patient = await newPatient();
      const draft = await newDraft(patient.id, {
        membres_inferieurs: { ips_gauche_source: "entered", ips_gauche: 1.1 },
      });
      expect(draft).toMatchObject({ mi_ips_gauche: 1.1, mi_ips_gauche_source: "entered" });
    });

    it("stores no band without a diameter and no Flux without a spectre", async () => {
      const patient = await newPatient();
      const draft = await newDraft(patient.id, {
        aorte_abdominale: { band_source: "entered", band: "Normal" },
        membres_inferieurs: {
          arteres: { droite: { afc: { vsm: 80, flux_source: "entered", flux: "laminaire" } } },
        },
      });
      expect(draft).toMatchObject({ aorte_band: "", aorte_band_source: "computed" });
      expect(draft.arteres.droite.afc).toEqual({
        vsm: 80,
        spectre: "",
        flux: "",
        flux_source: "computed",
      });
    });

    it("refuses an override that is not a plausible value", async () => {
      const patient = await newPatient();
      const response = await doctor.post(`/api/patients/${patient.id}/reports`).send({
        ...REPORT,
        membres_inferieurs: { ips_droit_source: "entered", ips_droit: 120 },
      });
      expect(response.status).toBe(400);
      expect(response.body).toEqual({ error: "REPORT_FIELD_INVALID" });
    });
  });

  describe("clinic switches", () => {
    it("are on by default, readable by both roles, editable by the doctor only", async () => {
      const read = await secretary.get("/api/settings");
      expect(read.body).toMatchObject({
        propose_aorte_band: 1,
        propose_flux: 1,
        print_reference_notes: 1,
      });
      expect((await secretary.put("/api/settings").send({ propose_flux: false })).status).toBe(403);

      const updated = await doctor.put("/api/settings").send({ propose_flux: false });
      expect(updated.body).toMatchObject({
        propose_aorte_band: 1,
        propose_flux: 0,
        print_reference_notes: 1,
      });
    });

    it("are left alone by a settings update that does not mention them", async () => {
      await doctor.put("/api/settings").send({
        propose_aorte_band: false,
        propose_flux: false,
        print_reference_notes: false,
      });
      const updated = await doctor.put("/api/settings").send({ doctor_name: "Dr Test" });
      expect(updated.body).toMatchObject({
        doctor_name: "Dr Test",
        propose_aorte_band: 0,
        propose_flux: 0,
        print_reference_notes: 0,
      });
    });

    it("reject anything but a boolean", async () => {
      for (const value of [1, "true", null]) {
        const response = await doctor.put("/api/settings").send({ print_reference_notes: value });
        expect(response.status).toBe(400);
        expect(response.body).toEqual({ error: "SETTINGS_FIELD_INVALID" });
      }
    });

    it("switched off: no band and no Flux are proposed, no Repères printed — the doctor's own labels still are", async () => {
      await doctor.put("/api/settings").send({
        propose_aorte_band: false,
        propose_flux: false,
        print_reference_notes: false,
      });
      const patient = await newPatient();
      const draft = await newDraft(patient.id, {
        aorte_abdominale: { diametre: "34" },
        membres_inferieurs: {
          pression_cheville_droite: 120,
          pression_bras_droit: 130,
          pression_bras_gauche: 140,
          arteres: {
            droite: {
              afc: { spectre: "triphasique" },
              afs: { spectre: "monophasique", flux_source: "entered", flux: "amorti" },
            },
          },
        },
      });
      expect(draft).toMatchObject({ aorte_band: "", aorte_band_source: "computed", mi_ips_droit: 0.86 });
      expect(draft.arteres.droite.afc).toMatchObject({ flux: "", flux_source: "computed" });
      expect(draft.arteres.droite.afs).toMatchObject({ flux: "amorti", flux_source: "entered" });

      const page = (
        await pagesOf((await doctor.get(`/api/reports/${draft.id}/draft-pdf`).buffer(true)).body)
      )[0];
      expect(page).toContain("Diamètre antéro-postérieur : 34 mm");
      expect(page).not.toContain("Anévrisme");
      expect(page).not.toContain("Flux : laminaire");
      expect(page).toContain("Flux : amorti");
      expect(page).not.toContain("Repères");
    });

    it("do not reach back into a validated report", async () => {
      const patient = await newPatient();
      const draft = await newDraft(patient.id, { aorte_abdominale: { diametre: "34" } });
      await validate(draft);
      const before = sha256((await doctor.get(`/api/reports/${draft.id}/pdf`).buffer(true)).body);
      await doctor.put("/api/settings").send({
        propose_aorte_band: false,
        print_reference_notes: false,
      });
      const issued = await doctor.get(`/api/reports/${draft.id}/pdf`).buffer(true);
      expect(sha256(issued.body)).toBe(before);
      const [page] = await pagesOf(issued.body);
      expect(page).toContain("34 mm (Anévrisme)");
      expect(page).toContain("Repères");
    });
  });

  // Two people work at the same time from two computers, and the same doctor
  // account can be open twice. A save names the revision it started from.
  describe("draft saves: optimistic concurrency", () => {
    const stored = (id: number) =>
      db.prepare("SELECT status, revision, conclusion FROM reports WHERE id = ?").get(id);

    it("refuses a save from a stale revision and leaves the newer content alone", async () => {
      const patient = await newPatient();
      const draft = await newDraft(patient.id, { conclusion: "Version initiale" });

      // Tab A saves; tab B still holds revision 1 and saves over it.
      const tabA = await doctor
        .put(`/api/reports/${draft.id}`)
        .send({ ...REPORT, conclusion: "Onglet A", revision: draft.revision });
      expect(tabA.status).toBe(200);
      const tabB = await doctor
        .put(`/api/reports/${draft.id}`)
        .send({ ...REPORT, conclusion: "Onglet B", revision: draft.revision });
      expect(tabB.status).toBe(409);
      expect(tabB.body).toEqual({ error: "REPORT_CHANGED" });
      expect(stored(draft.id)).toEqual({ status: "draft", revision: 2, conclusion: "Onglet A" });
      // A revision from the future is no better than one from the past.
      const ahead = await doctor
        .put(`/api/reports/${draft.id}`)
        .send({ ...REPORT, conclusion: "Onglet B", revision: 7 });
      expect(ahead.body).toEqual({ error: "REPORT_CHANGED" });
      expect(stored(draft.id)).toEqual({ status: "draft", revision: 2, conclusion: "Onglet A" });
      // A refused save leaves no REPORT_UPDATE success in the audit log.
      expect(
        db
          .prepare(
            "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'REPORT_UPDATE' AND outcome = 'success'",
          )
          .get(),
      ).toEqual({ n: 1 });
    });

    it("accepts successive saves that each name the revision they got back", async () => {
      const patient = await newPatient();
      const draft = await newDraft(patient.id);
      const first = await doctor
        .put(`/api/reports/${draft.id}`)
        .send({ ...REPORT, conclusion: "Un", revision: draft.revision });
      expect(first.body).toMatchObject({ revision: 2, conclusion: "Un" });
      const second = await doctor
        .put(`/api/reports/${draft.id}`)
        .send({ ...REPORT, conclusion: "Deux", revision: first.body.revision });
      expect(second.status).toBe(200);
      expect(second.body).toMatchObject({ revision: 3, conclusion: "Deux" });
    });

    it("requires the revision", async () => {
      const patient = await newPatient();
      const draft = await newDraft(patient.id, { conclusion: "Intacte" });
      for (const revision of [undefined, "1", 0, 1.5, null]) {
        const response = await doctor
          .put(`/api/reports/${draft.id}`)
          .send({ ...REPORT, conclusion: "Écrasée", revision });
        expect(response.status).toBe(400);
        expect(response.body).toEqual({ error: "REPORT_REVISION_REQUIRED" });
      }
      expect(stored(draft.id)).toEqual({ status: "draft", revision: 1, conclusion: "Intacte" });
    });

    it("still says 'already validated' rather than 'changed' once the report is validated", async () => {
      const patient = await newPatient();
      const draft = await newDraft(patient.id);
      await validate(draft);
      const response = await doctor
        .put(`/api/reports/${draft.id}`)
        .send({ ...REPORT, revision: draft.revision });
      expect(response.body).toEqual({ error: "REPORT_ALREADY_VALIDATED" });
    });
  });

  // The issued PDF also prints the patient's identity, the latest risk-factor
  // entry and the clinic settings. The doctor's approval is for all of it.
  describe("validation is bound to everything the PDF is built from", () => {
    const draftOf = async (patientId: number) =>
      (await doctor.get(`/api/patients/${patientId}/reports/draft`)).body.draft;
    const issuedText = async (id: number) =>
      (await pagesOf((await doctor.get(`/api/reports/${id}/pdf`).buffer(true)).body)).join(" ");

    it("hands out the same digest on create, read, save and preview while nothing changes", async () => {
      const patient = await newPatient();
      const draft = await newDraft(patient.id, { conclusion: "Stable" });
      expect(draft.inputs_digest).toMatch(/^[0-9a-f]{64}$/);
      expect(draft.pdf_context).toMatchObject({
        patient: { last_name: "Quetzalcoatl", first_name: "Zébulon", dob: "1931-07-09", sex: "M" },
        risk_factors: { diabetes: 0, smoking: 0 },
        settings: { print_reference_notes: 1 },
      });

      const firstRead = await draftOf(patient.id);
      const secondRead = await draftOf(patient.id);
      expect(firstRead.inputs_digest).toBe(draft.inputs_digest);
      expect(secondRead.inputs_digest).toBe(draft.inputs_digest);
      const preview = await doctor.get(`/api/reports/${draft.id}/draft-pdf`);
      expect(preview.headers["x-report-inputs-digest"]).toBe(draft.inputs_digest);

      // A save is a new revision, hence a new digest — the same everywhere again.
      const saved = await doctor
        .put(`/api/reports/${draft.id}`)
        .send({ ...REPORT, conclusion: "Stable", revision: draft.revision });
      expect(saved.body.inputs_digest).not.toBe(draft.inputs_digest);
      expect((await draftOf(patient.id)).inputs_digest).toBe(saved.body.inputs_digest);
      expect(
        (await doctor.get(`/api/reports/${draft.id}/draft-pdf`)).headers["x-report-inputs-digest"],
      ).toBe(saved.body.inputs_digest);

      // A settings field the PDF does not print leaves the digest alone.
      await doctor.put("/api/settings").send({ propose_flux: false });
      expect((await draftOf(patient.id)).inputs_digest).toBe(saved.body.inputs_digest);
      // The validated report no longer carries one.
      const validated = await validate(saved.body);
      expect(validated.status).toBe(200);
      expect(validated.body.inputs_digest).toBeUndefined();
    });

    it("requires the digest", async () => {
      const patient = await newPatient();
      const draft = await newDraft(patient.id);
      for (const inputs_digest of [undefined, "", "abc", 12, draft.inputs_digest.toUpperCase()]) {
        const response = await doctor
          .post(`/api/reports/${draft.id}/validate`)
          .send({ revision: draft.revision, inputs_digest });
        expect(response.status).toBe(400);
        expect(response.body).toEqual({ error: "REPORT_INPUTS_DIGEST_REQUIRED" });
      }
      expect(statusOf(draft.id)).toBe("draft");
      expect(documents()).toBe(0);
    });

    it.each([
      [
        "the secretary renamed the patient",
        async (patientId: number) => {
          await secretary.patch(`/api/patients/${patientId}`).send({ last_name: "Renommé" });
        },
        "RENOMMÉ Zébulon",
      ],
      [
        "the secretary added a risk-factor entry",
        async (patientId: number) => {
          await secretary.post(`/api/patients/${patientId}/risk-factors`).send({ smoking: true });
        },
        "Bilan vasculaire : Tabagisme",
      ],
      [
        "the clinic settings changed",
        async () => {
          await doctor.put("/api/settings").send({ doctor_name: "Dr Remplaçant" });
        },
        "Dr Remplaçant",
      ],
    ])(
      "refuses the approval when %s since the doctor last saw the draft",
      async (_label, change, expectedInPdf) => {
        const patient = await newPatient();
        const draft = await newDraft(patient.id, { conclusion: "Conclusion relue" });
        const validations = () =>
          db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'REPORT_VALIDATE' AND outcome = 'success'").get();

        await change(patient.id);

        // Same revision, old digest: the doctor approved a document that no longer exists.
        const stale = await validate(draft);
        expect(stale.status).toBe(409);
        expect(stale.body).toEqual({ error: "REPORT_CHANGED" });
        expect(
          db.prepare("SELECT status, revision, validated_at FROM reports WHERE id = ?").get(draft.id),
        ).toEqual({ status: "draft", revision: draft.revision, validated_at: null });
        expect(documents()).toBe(0);
        expect(validations()).toEqual({ n: 0 });

        // After a fresh look the draft carries the new digest and context…
        const fresh = await draftOf(patient.id);
        expect(fresh.revision).toBe(draft.revision);
        expect(fresh.inputs_digest).not.toBe(draft.inputs_digest);
        expect(fresh.pdf_context).not.toEqual(draft.pdf_context);
        // …and validating that issues a document with the new data.
        const done = await validate(fresh);
        expect(done.status).toBe(200);
        expect(documents()).toBe(1);
        expect(await issuedText(draft.id)).toContain(expectedInPdf);
      },
    );

    it("is not fooled by a digest taken from another report", async () => {
      const patient = await newPatient();
      const other = await newPatient({ last_name: "Autre" });
      const draft = await newDraft(patient.id);
      const otherDraft = await newDraft(other.id);
      const response = await doctor
        .post(`/api/reports/${draft.id}/validate`)
        .send({ revision: draft.revision, inputs_digest: otherDraft.inputs_digest });
      expect(response.body).toEqual({ error: "REPORT_CHANGED" });
      expect(documents()).toBe(0);
    });
  });
});
