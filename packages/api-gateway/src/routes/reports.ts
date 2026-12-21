import { createHash } from "node:crypto";
import { Router, type Request, type Response } from "express";
import type Database from "better-sqlite3";
import { getPatient, isArchived } from "../db/patients.js";
import {
  createReport,
  countReportsByPatient,
  DraftExistsError,
  getDraftForPatient,
  getReport,
  getReportDocument,
  listReportSummaries,
  markValidated,
  updateDraft,
  type ReportWithArteries,
} from "../db/reports.js";
import {
  validateCreateReport,
  validateInputsDigest,
  validateReportListQuery,
  validateRevision,
} from "../validation/reports.js";
import { recordAudit, runAudited } from "../audit/audit.js";
import { auditEntry, sessionOf } from "../auth/context.js";
import { PDF_CONTENT_SECURITY_POLICY } from "../security/headers.js";
import { buildReportPdf, buildReportPdfFilename } from "../pdf/report-pdf.js";
import {
  computeInputsDigest,
  INPUTS_DIGEST_HEADER,
  pdfContextOf,
  readPdfInputs,
  type PdfContext,
  type PdfInputs,
} from "../pdf/report-inputs.js";

function parseId(rawId: string): number | undefined {
  const id = Number(rawId);
  return Number.isInteger(id) ? id : undefined;
}

/**
 * A draft as the report builder receives it: the report, plus the digest of
 * everything its PDF would be built from right now (`inputs_digest`, to be
 * sent back on validation) and the patient / risk-factor / settings values
 * that digest covers (`pdf_context`, for the validation dialog). Both come
 * from the same synchronous read, so they describe one state.
 */
export interface DraftForBuilder extends ReportWithArteries {
  inputs_digest: string;
  pdf_context: PdfContext;
}

function draftForBuilder(report: ReportWithArteries, inputs: PdfInputs): DraftForBuilder {
  return {
    ...report,
    inputs_digest: computeInputsDigest(report, inputs),
    pdf_context: pdfContextOf(inputs),
  };
}

function readDraftForBuilder(db: Database.Database, report: ReportWithArteries): DraftForBuilder {
  const inputs = readPdfInputs(db, report.patient_id);
  // A report cannot outlive its patient (no delete, foreign key).
  if (!inputs) throw new Error("reports: a draft without its patient");
  return draftForBuilder(report, inputs);
}

export function createPatientReportsRouter(db: Database.Database): Router {
  const router = Router({ mergeParams: true });

  router.post("/", (req: Request, res: Response) => {
    const patientId = parseId(req.params.id as string);
    const patient = patientId === undefined ? undefined : getPatient(db, patientId);
    if (patientId === undefined || !patient) {
      res.status(404).json({ error: "PATIENT_NOT_FOUND" });
      return;
    }
    // An archived file is read-only: its existing reports stay readable (list
    // and PDF below), but nothing new is added until it is restored.
    if (isArchived(patient)) {
      res.status(409).json({ error: "PATIENT_ARCHIVED" });
      return;
    }
    const result = validateCreateReport(req.body);
    if (!result.valid) {
      res.status(400).json({ error: result.error });
      return;
    }
    // One draft per patient: the builder reopens the existing one instead.
    let report: ReportWithArteries;
    try {
      report = runAudited(
        db,
        () => createReport(db, patientId, result.data),
        (created) =>
          auditEntry(req, res, "REPORT_CREATE", { patientId, reportId: created.id }),
      );
    } catch (error) {
      if (error instanceof DraftExistsError) {
        res.status(409).json({ error: "REPORT_DRAFT_EXISTS", report_id: error.reportId });
        return;
      }
      throw error;
    }
    res.status(201).json(readDraftForBuilder(db, report));
  });

  // Bounded on purpose: a patient file that has accumulated years of reports
  // must not turn one page load into an unbounded download. The list carries
  // the slim projection only; the full report is read one at a time.
  router.get("/", (req: Request, res: Response) => {
    const patientId = parseId(req.params.id as string);
    if (patientId === undefined || !getPatient(db, patientId)) {
      res.status(404).json({ error: "PATIENT_NOT_FOUND" });
      return;
    }
    const result = validateReportListQuery(req.query);
    if (!result.valid) {
      res.status(400).json({ error: result.error });
      return;
    }
    const { limit, offset } = result.data;
    const items = listReportSummaries(db, patientId, { limit, offset });
    // One entry per list call, not one per report.
    recordAudit(db, auditEntry(req, res, "REPORT_LIST", { patientId }));
    res.status(200).json({
      items,
      total: countReportsByPatient(db, patientId),
      limit,
      offset,
    });
  });

  // The patient's current draft, whole, for the report builder to reopen.
  // `{ draft: null }` when there is none — not an error, the builder then
  // starts from an empty form.
  router.get("/draft", (req: Request, res: Response) => {
    const patientId = parseId(req.params.id as string);
    if (patientId === undefined || !getPatient(db, patientId)) {
      res.status(404).json({ error: "PATIENT_NOT_FOUND" });
      return;
    }
    const stored = getDraftForPatient(db, patientId);
    const draft = stored ? readDraftForBuilder(db, stored) : null;
    recordAudit(
      db,
      auditEntry(req, res, "REPORT_READ", { patientId, reportId: draft?.id ?? null }),
    );
    res.status(200).json({ draft });
  });

  return router;
}

function sendPdf(res: Response, bytes: Uint8Array, filename: string): void {
  // A browser's built-in PDF viewer needs more than the API's
  // `default-src 'none'`; framing stays forbidden.
  res.setHeader("Content-Security-Policy", PDF_CONTENT_SECURITY_POLICY);
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader(
    "Content-Disposition",
    `inline; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
  );
  res.status(200).send(Buffer.from(bytes));
}

export function createReportsRouter(db: Database.Database): Router {
  const router = Router();

  // Replaces the content of a draft. A validated report is immutable. The
  // body names the revision the caller last read: a save from a stale tab or
  // a second computer is refused instead of silently overwriting a newer one.
  router.put("/:id", (req: Request, res: Response) => {
    const id = parseId(req.params.id as string);
    const existing = id === undefined ? undefined : getReport(db, id);
    const patient = existing ? getPatient(db, existing.patient_id) : undefined;
    if (id === undefined || !existing || !patient) {
      res.status(404).json({ error: "REPORT_NOT_FOUND" });
      return;
    }
    if (isArchived(patient)) {
      res.status(409).json({ error: "PATIENT_ARCHIVED" });
      return;
    }
    if (existing.status !== "draft") {
      res.status(409).json({ error: "REPORT_ALREADY_VALIDATED" });
      return;
    }
    const result = validateCreateReport(req.body);
    if (!result.valid) {
      res.status(400).json({ error: result.error });
      return;
    }
    const revision = validateRevision(req.body);
    if (!revision.valid) {
      res.status(400).json({ error: revision.error });
      return;
    }
    if (revision.data !== existing.revision) {
      res.status(409).json({ error: "REPORT_CHANGED" });
      return;
    }
    // The revision is compared again by the UPDATE itself (same statement as
    // the write), so the check above is only the early, cheaper answer.
    const report = runAudited(
      db,
      () => updateDraft(db, id, result.data, revision.data),
      (updated) =>
        updated
          ? auditEntry(req, res, "REPORT_UPDATE", { patientId: patient.id, reportId: id })
          : null,
    );
    if (!report) {
      const current = getReport(db, id);
      res.status(409).json({
        error: current?.status === "draft" ? "REPORT_CHANGED" : "REPORT_ALREADY_VALIDATED",
      });
      return;
    }
    res.status(200).json(readDraftForBuilder(db, report));
  });

  // Draft → validated: the doctor's explicit act. The PDF is generated once,
  // here, and stored with the status change in a single transaction — if it
  // cannot be generated nothing changes, and from then on downloads serve
  // those exact bytes.
  //
  // The approval is bound to everything the PDF is built from, not only to
  // the draft: the body names the draft revision AND the inputs digest the
  // doctor last received (report + patient identity + risk factors + clinic
  // settings, see pdf/report-inputs.ts). If the secretary renamed the patient
  // or the letterhead changed since, the digests differ and nothing is issued.
  router.post("/:id/validate", async (req: Request, res: Response) => {
    const id = parseId(req.params.id as string);
    const report = id === undefined ? undefined : getReport(db, id);
    const inputs = report ? readPdfInputs(db, report.patient_id) : undefined;
    if (id === undefined || !report || !inputs) {
      res.status(404).json({ error: "REPORT_NOT_FOUND" });
      return;
    }
    if (isArchived(inputs.patient)) {
      res.status(409).json({ error: "PATIENT_ARCHIVED" });
      return;
    }
    if (report.status !== "draft") {
      res.status(409).json({ error: "REPORT_ALREADY_VALIDATED" });
      return;
    }
    const revision = validateRevision(req.body);
    if (!revision.valid) {
      res.status(400).json({ error: revision.error });
      return;
    }
    const digest = validateInputsDigest(req.body);
    if (!digest.valid) {
      res.status(400).json({ error: digest.error });
      return;
    }
    // Before anything is generated: the state read above (one synchronous
    // read, nothing can interleave) must be the one the doctor approved.
    if (
      revision.data !== report.revision ||
      digest.data !== computeInputsDigest(report, inputs)
    ) {
      res.status(409).json({ error: "REPORT_CHANGED" });
      return;
    }
    // The gate only lets a signed-in doctor reach this line.
    const user = sessionOf(res)?.user;
    if (!user) {
      res.status(401).json({ error: "UNAUTHENTICATED" });
      return;
    }

    const pdf = await buildReportPdf(inputs.patient, inputs.riskFactors, report, inputs.settings);
    const filename = buildReportPdfFilename(inputs.patient, report);
    const sha256 = createHash("sha256").update(pdf).digest("hex");

    // Generating the PDF is asynchronous, so other requests may have run in
    // between. Everything it was built from is re-read inside the transaction;
    // if any of it moved, nothing is written and the doctor is asked to look
    // again. Two checks: the approved digest must still be the current one,
    // and the rows must be the very ones the PDF was generated from (which
    // also catches what the digest leaves out, e.g. the patient being archived).
    const validated = runAudited(
      db,
      () => {
        const now = readPdfInputs(db, report.patient_id);
        const reportNow = getReport(db, id);
        if (!now || !reportNow) return undefined;
        if (computeInputsDigest(reportNow, now) !== digest.data) return undefined;
        if (JSON.stringify(now) !== JSON.stringify(inputs)) return undefined;
        return markValidated(db, id, {
          revision: report.revision,
          validatedBy: { userId: user.id, name: user.display_name || user.username },
          pdf,
          sha256,
          filename,
        });
      },
      (done) =>
        done
          ? auditEntry(req, res, "REPORT_VALIDATE", {
              patientId: report.patient_id,
              reportId: id,
            })
          : null,
    );
    if (!validated) {
      res.status(409).json({ error: "REPORT_CHANGED" });
      return;
    }
    res.status(200).json(validated);
  });

  // The issued document: the bytes stored at validation, never regenerated.
  router.get("/:id/pdf", (req: Request, res: Response) => {
    const id = parseId(req.params.id as string);
    const report = id === undefined ? undefined : getReport(db, id);
    if (!report) {
      res.status(404).json({ error: "REPORT_NOT_FOUND" });
      return;
    }
    const document = report.status === "validated" ? getReportDocument(db, report.id) : undefined;
    if (!document) {
      res.status(409).json({ error: "REPORT_NOT_VALIDATED" });
      return;
    }
    // Before the first byte leaves: no trace, no PDF.
    recordAudit(
      db,
      auditEntry(req, res, "REPORT_PDF", { patientId: report.patient_id, reportId: report.id }),
    );
    sendPdf(res, document.pdf, document.filename);
  });

  // A draft as it would print today, generated on demand and watermarked on
  // every page. Nothing is stored. Doctor only (access table).
  router.get("/:id/draft-pdf", async (req: Request, res: Response) => {
    const id = parseId(req.params.id as string);
    const report = id === undefined ? undefined : getReport(db, id);
    const inputs = report ? readPdfInputs(db, report.patient_id) : undefined;
    if (!report || !inputs) {
      res.status(404).json({ error: "REPORT_NOT_FOUND" });
      return;
    }
    if (report.status !== "draft") {
      res.status(409).json({ error: "REPORT_ALREADY_VALIDATED" });
      return;
    }
    const pdf = await buildReportPdf(inputs.patient, inputs.riskFactors, report, inputs.settings, {
      draft: true,
    });
    recordAudit(
      db,
      auditEntry(req, res, "REPORT_DRAFT_PDF", {
        patientId: report.patient_id,
        reportId: report.id,
      }),
    );
    // Never cached: the next preview must show the next save.
    res.setHeader("Cache-Control", "no-store");
    // Which state this preview shows — the same value a draft read returns as
    // `inputs_digest` when nothing changed in between. `report` and `inputs`
    // were read together, before the first await.
    res.setHeader(INPUTS_DIGEST_HEADER, computeInputsDigest(report, inputs));
    sendPdf(res, pdf, buildReportPdfFilename(inputs.patient, report, { draft: true }));
  });

  return router;
}
