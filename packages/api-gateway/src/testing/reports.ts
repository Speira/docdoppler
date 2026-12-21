import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import {
  createReport,
  getReport,
  markValidated,
  type CreateReportInput,
  type ReportWithArteries,
} from "../db/reports.js";
import { computeInputsDigest, readPdfInputs } from "../pdf/report-inputs.js";
import { ensureTestUser } from "./auth.js";

// Test-only helpers for the draft → validated lifecycle. A patient holds one
// draft at a time, so a test that needs several reports for one patient
// validates each before creating the next.

/** Placeholder bytes: tests of the real PDF go through the HTTP route. */
export const TEST_PDF_BYTES = new TextEncoder().encode("%PDF-1.4\n% document de test\n");

/**
 * The body `POST /reports/:id/validate` expects for the report as it stands
 * right now — and `revision` alone is what `PUT /reports/:id` expects. For
 * tests whose subject is not the revision / digest check itself.
 */
export function approvalFor(
  db: Database.Database,
  reportId: number,
): { revision: number; inputs_digest: string } {
  const report = getReport(db, reportId);
  const inputs = report ? readPdfInputs(db, report.patient_id) : undefined;
  if (!report || !inputs) throw new Error("approvalFor: unknown report");
  return { revision: report.revision, inputs_digest: computeInputsDigest(report, inputs) };
}

/** Validates a draft directly in the database, as the test doctor. */
export function validateForTest(
  db: Database.Database,
  reportId: number,
  pdf: Uint8Array = TEST_PDF_BYTES,
): ReportWithArteries {
  const draft = getReport(db, reportId);
  if (!draft) throw new Error("validateForTest: unknown report");
  const doctor = ensureTestUser(db, "doctor");
  const validated = markValidated(db, reportId, {
    revision: draft.revision,
    validatedBy: { userId: doctor.id, name: doctor.display_name },
    pdf,
    sha256: createHash("sha256").update(pdf).digest("hex"),
    filename: `test-${reportId}.pdf`,
  });
  if (!validated) throw new Error("validateForTest: the report is not a draft");
  return validated;
}

/** A report created and validated in one go. */
export function createValidatedReport(
  db: Database.Database,
  patientId: number,
  input: CreateReportInput,
): ReportWithArteries {
  return validateForTest(db, createReport(db, patientId, input).id);
}
