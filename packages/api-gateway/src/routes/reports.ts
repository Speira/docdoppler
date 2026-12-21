import { Router, type Request, type Response } from "express";
import type Database from "better-sqlite3";
import { getPatient, getLatestRiskFactors, isArchived } from "../db/patients.js";
import {
  createReport,
  countReportsByPatient,
  listReportSummaries,
  getReport,
} from "../db/reports.js";
import { getSettings } from "../db/settings.js";
import {
  validateCreateReport,
  validateReportListQuery,
} from "../validation/reports.js";
import { recordAudit, runAudited } from "../audit/audit.js";
import { auditEntry } from "../auth/context.js";
import { PDF_CONTENT_SECURITY_POLICY } from "../security/headers.js";
import { buildReportPdf, buildReportPdfFilename } from "../pdf/report-pdf.js";

function parseId(rawId: string): number | undefined {
  const id = Number(rawId);
  return Number.isInteger(id) ? id : undefined;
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
    const report = runAudited(
      db,
      () => createReport(db, patientId, result.data),
      (created) =>
        auditEntry(req, res, "REPORT_CREATE", { patientId, reportId: created.id }),
    );
    res.status(201).json(report);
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

  return router;
}

export function createReportsRouter(db: Database.Database): Router {
  const router = Router();

  router.get("/:id/pdf", async (req: Request, res: Response) => {
    const id = parseId(req.params.id as string);
    const report = id === undefined ? undefined : getReport(db, id);
    if (!report) {
      res.status(404).json({ error: "REPORT_NOT_FOUND" });
      return;
    }
    const patient = getPatient(db, report.patient_id);
    if (!patient) {
      res.status(404).json({ error: "REPORT_NOT_FOUND" });
      return;
    }
    const riskFactors = getLatestRiskFactors(db, patient.id);
    const settings = getSettings(db);
    const pdfBytes = await buildReportPdf(patient, riskFactors, report, settings);
    const filename = buildReportPdfFilename(patient, report);
    // Before the first byte leaves: no trace, no PDF.
    recordAudit(
      db,
      auditEntry(req, res, "REPORT_PDF", { patientId: patient.id, reportId: report.id }),
    );
    // A browser's built-in PDF viewer needs more than the API's
    // `default-src 'none'`; framing stays forbidden.
    res.setHeader("Content-Security-Policy", PDF_CONTENT_SECURITY_POLICY);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `inline; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
    );
    res.status(200).send(Buffer.from(pdfBytes));
  });

  return router;
}
