import type Database from "better-sqlite3";
import {
  MI_ARTERY_KEYS,
  MI_SIDES,
  classifyAorteDiameter,
  fluxForSpectre,
  type ValueSource,
} from "@speira-docdoppler/shared-labels";
import {
  saveArteries,
  getArteriesForReport,
  getArteriesForReports,
  type ArteriesBySide,
  type ArteriesInputBySide,
} from "./arteries.js";
import { getSettings } from "./settings.js";

export const REPORT_STATUSES = ["draft", "validated"] as const;
export type ReportStatus = (typeof REPORT_STATUSES)[number];

export interface ReportRow {
  id: number;
  patient_id: number;
  doctor_name: string;
  exam_date: string;
  correspondant_dossier: string;
  indication: string;
  tsa_imt_droit: number | null;
  tsa_imt_gauche: number | null;
  tsa_aci_acc_ratio_droit: number | null;
  tsa_aci_acc_ratio_gauche: number | null;
  tsa_findings_text: string;
  aorte_diametre: string;
  aorte_anevrisme: number;
  aorte_anevrisme_diametre_mm: number | null;
  aorte_findings_text: string;
  mi_pression_cheville_droite: number | null;
  mi_pression_cheville_gauche: number | null;
  mi_pression_bras_droit: number | null;
  mi_pression_bras_gauche: number | null;
  /** The final IPS as printed — computed or entered, see `mi_ips_*_source`. */
  mi_ips_droit: number | null;
  mi_ips_gauche: number | null;
  mi_findings_text: string;
  conclusion: string;
  created_at: string;
  /** `draft` until the doctor validates; a validated report is immutable. */
  status: ReportStatus;
  validated_at: string | null;
  validated_by_user_id: number | null;
  validated_by_name: string | null;
  updated_at: string | null;
  /** Starts at 1, +1 on every draft update. */
  revision: number;
  mi_ips_droit_source: ValueSource;
  mi_ips_gauche_source: ValueSource;
  /** The final aorta band label as printed; `""` prints none. */
  aorte_band: string;
  aorte_band_source: ValueSource;
}

/**
 * A validated report payload. The `*_source` / `*_entered` fields are how the
 * doctor overrides a derived value: with source `entered` the paired value is
 * stored as given (null / "" = cleared) and never recomputed; otherwise the
 * value is computed here, as before these fields existed.
 */
export interface CreateReportInput {
  doctor_name: string;
  exam_date: string;
  correspondant_dossier: string;
  indication: string;
  tsa_imt_droit: number | null;
  tsa_imt_gauche: number | null;
  tsa_aci_acc_ratio_droit: number | null;
  tsa_aci_acc_ratio_gauche: number | null;
  tsa_findings_text: string;
  aorte_diametre: string;
  aorte_anevrisme: boolean;
  aorte_anevrisme_diametre_mm: number | null;
  aorte_findings_text: string;
  aorte_band_source?: ValueSource;
  aorte_band_entered?: string;
  mi_pression_cheville_droite: number | null;
  mi_pression_cheville_gauche: number | null;
  mi_pression_bras_droit: number | null;
  mi_pression_bras_gauche: number | null;
  mi_ips_droit_source?: ValueSource;
  mi_ips_droit_entered?: number | null;
  mi_ips_gauche_source?: ValueSource;
  mi_ips_gauche_entered?: number | null;
  mi_findings_text: string;
  mi_arteres: ArteriesInputBySide;
  conclusion: string;
}

export interface ReportWithArteries extends ReportRow {
  arteres: ArteriesBySide;
}

/**
 * What a list view needs and nothing more. The patient file's history panel
 * renders an exam date, a creation date and a PDF link per row, so it must
 * not drag every finding — nor the per-artery child rows — across the wire.
 * `getReport` still serves the full shape for the PDF and the report builder.
 */
export interface ReportSummaryRow {
  id: number;
  patient_id: number;
  exam_date: string;
  created_at: string;
  status: ReportStatus;
  validated_at: string | null;
  validated_by_name: string | null;
}

export interface ReportListOptions {
  limit: number;
  offset: number;
}

// IPS = pression systolique cheville / pression brachiale de référence (la
// plus élevée des deux bras, même dénominateur pour les deux côtés) — formule
// confirmée par le médecin le 2026-08-21, voir docs/report-module.md.
function roundTo2(value: number): number {
  return Math.round(value * 100) / 100;
}

// One side's IPS needs that side's ankle pressure and BOTH arm pressures (the
// reference is the higher arm); the other ankle is irrelevant. Returns null —
// never Infinity or NaN — whenever a ratio would be meaningless: a missing,
// non-finite, zero or negative pressure. The API validation already refuses
// those values; this guard is for any other caller.
export function computeIps(
  pressionCheville: number | null,
  bras1: number | null,
  bras2: number | null,
): number | null {
  if (pressionCheville === null || bras1 === null || bras2 === null) {
    return null;
  }
  const isUsable = (value: number) => Number.isFinite(value) && value > 0;
  if (!isUsable(pressionCheville) || !isUsable(bras1) || !isUsable(bras2)) {
    return null;
  }
  const ips = roundTo2(pressionCheville / Math.max(bras1, bras2));
  return Number.isFinite(ips) ? ips : null;
}

/** The clinic-level switches that decide whether a derived label is proposed. */
export interface DerivationSwitches {
  propose_aorte_band: boolean;
  propose_flux: boolean;
}

export const ALL_DERIVATIONS_ON: DerivationSwitches = {
  propose_aorte_band: true,
  propose_flux: true,
};

export interface DerivedValues {
  mi_ips_droit: number | null;
  mi_ips_droit_source: ValueSource;
  mi_ips_gauche: number | null;
  mi_ips_gauche_source: ValueSource;
  aorte_band: string;
  aorte_band_source: ValueSource;
  arteres: ArteriesBySide;
}

/**
 * The one place a derived value gets its final form before it is stored.
 * For each value: `entered` → the doctor's own value, untouched; otherwise the
 * software's proposal, computed from the inputs with the existing rules
 * (`computeIps`, `classifyAorteDiameter`, `fluxForSpectre`) — or nothing when
 * the clinic switched that proposal off.
 *
 * A label needs the value it qualifies: no band without a diameter and no Flux
 * without a spectre, whatever was sent — there would be no line to print it on.
 */
export function resolveDerivedValues(
  input: CreateReportInput,
  switches: DerivationSwitches = ALL_DERIVATIONS_ON,
): DerivedValues {
  const ips = (
    source: ValueSource | undefined,
    entered: number | null | undefined,
    cheville: number | null,
  ): { value: number | null; source: ValueSource } =>
    source === "entered"
      ? { value: entered ?? null, source: "entered" }
      : {
          value: computeIps(cheville, input.mi_pression_bras_droit, input.mi_pression_bras_gauche),
          source: "computed",
        };
  const ipsDroit = ips(
    input.mi_ips_droit_source,
    input.mi_ips_droit_entered,
    input.mi_pression_cheville_droite,
  );
  const ipsGauche = ips(
    input.mi_ips_gauche_source,
    input.mi_ips_gauche_entered,
    input.mi_pression_cheville_gauche,
  );

  let aorteBand = "";
  let aorteBandSource: ValueSource = "computed";
  if (input.aorte_diametre !== "") {
    if (input.aorte_band_source === "entered") {
      aorteBand = (input.aorte_band_entered ?? "").trim();
      aorteBandSource = "entered";
    } else if (switches.propose_aorte_band) {
      aorteBand = classifyAorteDiameter(input.aorte_diametre);
    }
  }

  const arteres: ArteriesBySide = {};
  for (const side of MI_SIDES) {
    for (const artery of MI_ARTERY_KEYS) {
      const entry = input.mi_arteres[side]?.[artery];
      if (!entry) continue;
      let flux = "";
      let fluxSource: ValueSource = "computed";
      if (entry.spectre !== "") {
        if (entry.flux_source === "entered") {
          flux = (entry.flux ?? "").trim();
          fluxSource = "entered";
        } else if (switches.propose_flux) {
          flux = fluxForSpectre(entry.spectre) ?? "";
        }
      }
      (arteres[side] ??= {})[artery] = {
        vsm: entry.vsm,
        spectre: entry.spectre,
        flux,
        flux_source: fluxSource,
      };
    }
  }

  return {
    mi_ips_droit: ipsDroit.value,
    mi_ips_droit_source: ipsDroit.source,
    mi_ips_gauche: ipsGauche.value,
    mi_ips_gauche_source: ipsGauche.source,
    aorte_band: aorteBand,
    aorte_band_source: aorteBandSource,
    arteres,
  };
}

function currentSwitches(db: Database.Database): DerivationSwitches {
  const settings = getSettings(db);
  return {
    propose_aorte_band: settings.propose_aorte_band === 1,
    propose_flux: settings.propose_flux === 1,
  };
}

// Every column a draft save writes, in one list shared by INSERT and UPDATE so
// the two cannot drift apart.
const CONTENT_COLUMNS = [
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
  "aorte_anevrisme",
  "aorte_anevrisme_diametre_mm",
  "aorte_findings_text",
  "aorte_band",
  "aorte_band_source",
  "mi_pression_cheville_droite",
  "mi_pression_cheville_gauche",
  "mi_pression_bras_droit",
  "mi_pression_bras_gauche",
  "mi_ips_droit",
  "mi_ips_droit_source",
  "mi_ips_gauche",
  "mi_ips_gauche_source",
  "mi_findings_text",
  "conclusion",
] as const;

function contentValues(
  input: CreateReportInput,
  derived: DerivedValues,
): (string | number | null)[] {
  const values: Record<(typeof CONTENT_COLUMNS)[number], string | number | null> = {
    doctor_name: input.doctor_name,
    exam_date: input.exam_date,
    correspondant_dossier: input.correspondant_dossier,
    indication: input.indication,
    tsa_imt_droit: input.tsa_imt_droit,
    tsa_imt_gauche: input.tsa_imt_gauche,
    tsa_aci_acc_ratio_droit: input.tsa_aci_acc_ratio_droit,
    tsa_aci_acc_ratio_gauche: input.tsa_aci_acc_ratio_gauche,
    tsa_findings_text: input.tsa_findings_text,
    aorte_diametre: input.aorte_diametre,
    aorte_anevrisme: input.aorte_anevrisme ? 1 : 0,
    aorte_anevrisme_diametre_mm: input.aorte_anevrisme_diametre_mm,
    aorte_findings_text: input.aorte_findings_text,
    aorte_band: derived.aorte_band,
    aorte_band_source: derived.aorte_band_source,
    mi_pression_cheville_droite: input.mi_pression_cheville_droite,
    mi_pression_cheville_gauche: input.mi_pression_cheville_gauche,
    mi_pression_bras_droit: input.mi_pression_bras_droit,
    mi_pression_bras_gauche: input.mi_pression_bras_gauche,
    mi_ips_droit: derived.mi_ips_droit,
    mi_ips_droit_source: derived.mi_ips_droit_source,
    mi_ips_gauche: derived.mi_ips_gauche,
    mi_ips_gauche_source: derived.mi_ips_gauche_source,
    mi_findings_text: input.mi_findings_text,
    conclusion: input.conclusion,
  };
  return CONTENT_COLUMNS.map((column) => values[column]);
}

/** Thrown by `createReport` when the patient already has a draft. */
export class DraftExistsError extends Error {
  readonly reportId: number;

  constructor(reportId: number) {
    super("reports: this patient already has a draft");
    this.name = "DraftExistsError";
    this.reportId = reportId;
  }
}

/** The patient's draft, if any (the most recent, should legacy data hold several). */
export function getDraftForPatient(
  db: Database.Database,
  patientId: number,
): ReportWithArteries | undefined {
  const row = db
    .prepare(
      `SELECT id FROM reports WHERE patient_id = ? AND status = 'draft'
       ORDER BY created_at DESC, id DESC LIMIT 1`,
    )
    .get(patientId) as { id: number } | undefined;
  return row ? getReport(db, row.id) : undefined;
}

/**
 * Creates a report — always as a draft. A patient holds one draft at a time:
 * a second one throws `DraftExistsError` (the caller reopens the existing one).
 */
export function createReport(
  db: Database.Database,
  patientId: number,
  input: CreateReportInput,
): ReportWithArteries {
  const insert = db.transaction((): number => {
    const existing = getDraftForPatient(db, patientId);
    if (existing) throw new DraftExistsError(existing.id);
    const derived = resolveDerivedValues(input, currentSwitches(db));
    const { lastInsertRowid } = db
      .prepare(
        `INSERT INTO reports (patient_id, ${CONTENT_COLUMNS.join(", ")}, updated_at)
         VALUES (?, ${CONTENT_COLUMNS.map(() => "?").join(", ")}, datetime('now'))`,
      )
      .run(patientId, ...contentValues(input, derived));
    const reportId = Number(lastInsertRowid);
    saveArteries(db, reportId, derived.arteres);
    return reportId;
  });

  return getReport(db, insert()) as ReportWithArteries;
}

/**
 * Replaces the content of a draft and bumps its revision — only if the draft
 * is still at `expectedRevision`, the one the caller last read (optimistic
 * concurrency: a stale tab cannot overwrite a newer save). Returns undefined,
 * and writes nothing, when the report does not exist, is no longer a draft or
 * has moved to another revision — the caller tells them apart; the database
 * would refuse the write on a validated row anyway.
 */
export function updateDraft(
  db: Database.Database,
  reportId: number,
  input: CreateReportInput,
  expectedRevision: number,
): ReportWithArteries | undefined {
  const update = db.transaction((): boolean => {
    const derived = resolveDerivedValues(input, currentSwitches(db));
    const { changes } = db
      .prepare(
        `UPDATE reports SET
           ${CONTENT_COLUMNS.map((column) => `${column} = ?`).join(", ")},
           revision = revision + 1,
           updated_at = datetime('now')
         WHERE id = ? AND status = 'draft' AND revision = ?`,
      )
      .run(...contentValues(input, derived), reportId, expectedRevision);
    if (changes === 0) return false;
    saveArteries(db, reportId, derived.arteres);
    return true;
  });
  return update() ? getReport(db, reportId) : undefined;
}

export interface ReportDocumentRow {
  report_id: number;
  pdf: Buffer;
  sha256: string;
  filename: string;
  generated_at: string;
}

export interface MarkValidatedInput {
  /** The revision the PDF was generated from. */
  revision: number;
  validatedBy: { userId: number; name: string };
  pdf: Uint8Array;
  sha256: string;
  filename: string;
}

/**
 * Draft → validated, with the issued PDF, as one transaction: the document is
 * stored and the status changes together or not at all. Returns undefined —
 * and writes nothing — when the report is not a draft at that exact revision.
 */
export function markValidated(
  db: Database.Database,
  reportId: number,
  input: MarkValidatedInput,
): ReportWithArteries | undefined {
  const validate = db.transaction((): boolean => {
    const current = db
      .prepare("SELECT status, revision FROM reports WHERE id = ?")
      .get(reportId) as Pick<ReportRow, "status" | "revision"> | undefined;
    if (!current || current.status !== "draft" || current.revision !== input.revision) {
      return false;
    }
    db.prepare(
      "INSERT INTO report_documents (report_id, pdf, sha256, filename) VALUES (?, ?, ?, ?)",
    ).run(reportId, Buffer.from(input.pdf), input.sha256, input.filename);
    db.prepare(
      `UPDATE reports SET
         status = 'validated',
         validated_at = datetime('now'),
         validated_by_user_id = ?,
         validated_by_name = ?
       WHERE id = ? AND status = 'draft'`,
    ).run(input.validatedBy.userId, input.validatedBy.name, reportId);
    return true;
  });
  return validate() ? getReport(db, reportId) : undefined;
}

/** The PDF issued when the report was validated; undefined for a draft. */
export function getReportDocument(
  db: Database.Database,
  reportId: number,
): ReportDocumentRow | undefined {
  return db.prepare("SELECT * FROM report_documents WHERE report_id = ?").get(reportId) as
    | ReportDocumentRow
    | undefined;
}

export function getReport(
  db: Database.Database,
  id: number,
): ReportWithArteries | undefined {
  const row = db.prepare("SELECT * FROM reports WHERE id = ?").get(id) as
    | ReportRow
    | undefined;
  if (!row) return undefined;
  return { ...row, arteres: getArteriesForReport(db, id) };
}

export function listReportsByPatient(
  db: Database.Database,
  patientId: number,
): ReportWithArteries[] {
  const rows = db
    .prepare(
      "SELECT * FROM reports WHERE patient_id = ? ORDER BY created_at DESC, id DESC",
    )
    .all(patientId) as ReportRow[];
  const arteries = getArteriesForReports(
    db,
    rows.map((row) => row.id),
  );
  return rows.map((row) => ({
    ...row,
    arteres: arteries.get(row.id) ?? {},
  }));
}

export function listReportSummaries(
  db: Database.Database,
  patientId: number,
  { limit, offset }: ReportListOptions,
): ReportSummaryRow[] {
  return db
    .prepare(
      `SELECT id, patient_id, exam_date, created_at, status, validated_at, validated_by_name
       FROM reports
       WHERE patient_id = ?
       ORDER BY created_at DESC, id DESC
       LIMIT ? OFFSET ?`,
    )
    .all(patientId, limit, offset) as ReportSummaryRow[];
}

export function countReportsByPatient(
  db: Database.Database,
  patientId: number,
): number {
  const row = db
    .prepare("SELECT COUNT(*) AS total FROM reports WHERE patient_id = ?")
    .get(patientId) as { total: number };
  return row.total;
}
