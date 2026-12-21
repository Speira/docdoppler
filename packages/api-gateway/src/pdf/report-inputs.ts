import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import {
  MI_ARTERY_KEYS,
  MI_SIDES,
  RISK_FACTOR_KEYS,
  type MiArteryKey,
  type MiSide,
  type RiskFactorKey,
} from "@speira-docdoppler/shared-labels";
import type { ArteryEntry } from "../db/arteries.js";
import {
  getLatestRiskFactors,
  getPatient,
  type PatientRow,
  type RiskFactorsRow,
} from "../db/patients.js";
import type { ReportRow } from "../db/reports.js";
import { getSettings, type ClinicSettingsRow } from "../db/settings.js";

// What a report PDF is built from, and the digest that binds the doctor's
// validation to it.
//
// THE FIELD LISTS BELOW ARE THE GENERATOR'S CONTRACT. `buildReportPdf` and
// `buildReportPdfFilename` (report-pdf.ts) are typed with the `Pdf*` types
// derived from them, so reading a column that is not listed here does not
// compile; and `report-inputs.test.ts` renders real PDFs to check that every
// column whose change alters the printed text also alters the digest (and,
// for patient / risk factors / settings, that nothing else does). To print a
// new column: add it to the matching list — nothing else.

/** Patient columns the PDF prints (identity line, continuation header, file name, title). */
export const PDF_PATIENT_FIELDS = ["last_name", "first_name", "dob", "sex"] as const;

/** Risk-factor flags the PDF prints (the "Bilan vasculaire" line). */
export const PDF_RISK_FACTOR_FIELDS = RISK_FACTOR_KEYS;

/**
 * Clinic settings the PDF prints: letterhead, TECHNIQUE paragraph, and the
 * "Repères" switch. `propose_aorte_band` / `propose_flux` are deliberately
 * absent: they only decide what a draft SAVE proposes, the result is stored in
 * the report (and covered by its revision) — the generator never reads them.
 * `updated_at` is absent because it is not printed.
 */
export const PDF_SETTINGS_FIELDS = [
  "doctor_name",
  "professional_membership",
  "rpps_number",
  "adeli_number",
  "address",
  "mindray_service_date",
  "mindray_characteristics",
  "print_reference_notes",
] as const;

/** Report columns the PDF prints (`id` and `exam_date` also name the file). */
export const PDF_REPORT_FIELDS = [
  "id",
  "doctor_name",
  "exam_date",
  "correspondant_dossier",
  "indication",
  "tsa_imt_droit",
  "tsa_imt_gauche",
  "tsa_aci_acc_ratio_droit",
  "tsa_aci_acc_ratio_gauche",
  "tsa_findings_text",
  "aorte_diametre",
  "aorte_band",
  "aorte_findings_text",
  "mi_ips_droit",
  "mi_ips_gauche",
  "mi_findings_text",
  "conclusion",
] as const;

/** Per-artery values the PDF prints. */
export const PDF_ARTERY_FIELDS = ["vsm", "spectre", "flux"] as const;

export type PdfPatient = Pick<PatientRow, (typeof PDF_PATIENT_FIELDS)[number]>;
export type PdfRiskFactors = Partial<Pick<RiskFactorsRow, RiskFactorKey>>;
export type PdfSettings = Pick<ClinicSettingsRow, (typeof PDF_SETTINGS_FIELDS)[number]>;
export type PdfArtery = Pick<ArteryEntry, (typeof PDF_ARTERY_FIELDS)[number]>;
export type PdfReport = Pick<ReportRow, (typeof PDF_REPORT_FIELDS)[number]> & {
  arteres: Partial<Record<MiSide, Partial<Record<MiArteryKey, PdfArtery>>>>;
};

/** Everything one PDF is made from besides the report, read in one go. */
export interface PdfInputs {
  patient: PatientRow;
  riskFactors: RiskFactorsRow | undefined;
  settings: ClinicSettingsRow;
}

export function readPdfInputs(db: Database.Database, patientId: number): PdfInputs | undefined {
  const patient = getPatient(db, patientId);
  if (!patient) return undefined;
  return {
    patient,
    riskFactors: getLatestRiskFactors(db, patientId),
    settings: getSettings(db),
  };
}

/**
 * The non-report half of what the digest covers, normalised the way the PDF
 * treats it. Sent to the report builder with every draft so the validation
 * dialog shows the doctor exactly the data the digest binds — not a copy
 * fetched by another request at another moment.
 */
export interface PdfContext {
  patient: { last_name: string; first_name: string; dob: string; sex: string };
  /** 1 = printed in "Bilan vasculaire". No entry at all reads as all 0, as on the PDF. */
  risk_factors: Record<RiskFactorKey, 0 | 1>;
  settings: {
    doctor_name: string;
    professional_membership: string;
    rpps_number: string;
    adeli_number: string;
    address: string;
    mindray_service_date: string;
    mindray_characteristics: string;
    print_reference_notes: 0 | 1;
  };
}

const text = (value: string | null | undefined): string => value ?? "";

export function pdfContextOf(inputs: {
  patient: PdfPatient;
  riskFactors: PdfRiskFactors | undefined;
  settings: PdfSettings;
}): PdfContext {
  const { patient, riskFactors, settings } = inputs;
  const flags = {} as Record<RiskFactorKey, 0 | 1>;
  // The PDF prints a factor only when it is exactly 1.
  for (const key of PDF_RISK_FACTOR_FIELDS) flags[key] = riskFactors?.[key] === 1 ? 1 : 0;
  return {
    patient: {
      last_name: text(patient.last_name),
      first_name: text(patient.first_name),
      dob: text(patient.dob),
      sex: text(patient.sex),
    },
    risk_factors: flags,
    settings: {
      // The PDF tests these for truthiness: null and "" print the same.
      doctor_name: text(settings.doctor_name),
      professional_membership: text(settings.professional_membership),
      rpps_number: text(settings.rpps_number),
      adeli_number: text(settings.adeli_number),
      address: text(settings.address),
      mindray_service_date: text(settings.mindray_service_date),
      // Trimmed by the TECHNIQUE paragraph.
      mindray_characteristics: text(settings.mindray_characteristics).trim(),
      // The generator hides the notes only on an explicit 0.
      print_reference_notes: settings.print_reference_notes === 0 ? 0 : 1,
    },
  };
}

type Scalar = string | number | null;

/**
 * The canonical form the digest is taken over: nested arrays in an order fixed
 * here, never the key order of a SQL row or of a JSON body. Exported for the
 * tests only.
 */
export function canonicalPdfInputs(
  report: PdfReport & Pick<ReportRow, "revision">,
  inputs: { patient: PdfPatient; riskFactors: PdfRiskFactors | undefined; settings: PdfSettings },
): string {
  const context = pdfContextOf(inputs);
  // For a number the PDF treats null as "not measured"; "" cannot occur.
  const scalar = (value: Scalar | undefined): Scalar => value ?? null;
  const arteries: [string, string, Scalar[] | null][] = [];
  for (const side of MI_SIDES) {
    for (const artery of MI_ARTERY_KEYS) {
      const entry = report.arteres[side]?.[artery];
      arteries.push([
        side,
        artery,
        entry ? PDF_ARTERY_FIELDS.map((field) => scalar(entry[field])) : null,
      ]);
    }
  }
  return JSON.stringify([
    "docdoppler-pdf-inputs-v1",
    ["revision", report.revision],
    ["report", PDF_REPORT_FIELDS.map((field) => [field, scalar(report[field])])],
    ["arteres", arteries],
    ["patient", PDF_PATIENT_FIELDS.map((field) => [field, context.patient[field]])],
    ["risk_factors", PDF_RISK_FACTOR_FIELDS.map((field) => [field, context.risk_factors[field]])],
    ["settings", PDF_SETTINGS_FIELDS.map((field) => [field, context.settings[field]])],
  ]);
}

/**
 * sha256 (hex) over everything the PDF of this report would be built from
 * right now: the report at its revision, the patient identity, the latest
 * risk-factor entry and the clinic settings — printed fields only. Two calls
 * give the same digest exactly when they would print the same document from
 * the same draft revision.
 */
export function computeInputsDigest(
  report: PdfReport & Pick<ReportRow, "revision">,
  inputs: { patient: PdfPatient; riskFactors: PdfRiskFactors | undefined; settings: PdfSettings },
): string {
  return createHash("sha256").update(canonicalPdfInputs(report, inputs), "utf8").digest("hex");
}

const DIGEST_PATTERN = /^[0-9a-f]{64}$/;

export function isInputsDigest(value: unknown): value is string {
  return typeof value === "string" && DIGEST_PATTERN.test(value);
}

/** Response header of the draft preview: the digest of the state it rendered. */
export const INPUTS_DIGEST_HEADER = "X-Report-Inputs-Digest";
