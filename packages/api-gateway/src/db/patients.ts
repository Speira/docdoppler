import type Database from "better-sqlite3";

export const RISK_FACTOR_FIELDS = [
  "diabetes",
  "hypertension",
  "cholesterol",
  "obesity",
  "vertigo",
  "carotid_bruit",
  "avc",
  "smoking",
] as const;

export type RiskFactorField = (typeof RISK_FACTOR_FIELDS)[number];

const PATIENT_FIELDS = [
  "first_name",
  "last_name",
  "dob",
  "sex",
  "exam_date",
] as const;

export interface PatientRow {
  id: number;
  first_name: string;
  last_name: string;
  dob: string;
  sex: "M" | "F" | "O";
  exam_date: string;
  accession_number: string;
  created_at: string;
  updated_at: string;
  /** UTC `YYYY-MM-DD HH:MM:SS` when archived, `null` while active. */
  archived_at: string | null;
}

export function formatAccessionNumber(
  examDate: string,
  sequence: number,
): string {
  const datePart = examDate.replace(/-/g, "");
  const sequencePart = String(sequence).padStart(3, "0");
  return `${datePart}-${sequencePart}`;
}

function nextAccessionNumber(
  db: Database.Database,
  examDate: string,
): string {
  const rows = db
    .prepare("SELECT accession_number FROM patients WHERE exam_date = ?")
    .all(examDate) as { accession_number: string }[];
  const maxSequence = rows.reduce((max, row) => {
    const sequence = Number(row.accession_number.split("-")[1]);
    return Number.isFinite(sequence) && sequence > max ? sequence : max;
  }, 0);
  return formatAccessionNumber(examDate, maxSequence + 1);
}

export interface RiskFactorsRow {
  id: number;
  patient_id: number;
  diabetes: number;
  hypertension: number;
  cholesterol: number;
  obesity: number;
  vertigo: number;
  carotid_bruit: number;
  avc: number;
  smoking: number;
  created_at: string;
  updated_at: string;
}

export interface CreatePatientInput {
  first_name: string;
  last_name: string;
  dob: string;
  sex: "M" | "F" | "O";
  exam_date: string;
}

export function createPatient(
  db: Database.Database,
  input: CreatePatientInput,
): PatientRow {
  const accessionNumber = nextAccessionNumber(db, input.exam_date);
  const { lastInsertRowid } = db
    .prepare(
      "INSERT INTO patients (first_name, last_name, dob, sex, exam_date, accession_number) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .run(
      input.first_name,
      input.last_name,
      input.dob,
      input.sex,
      input.exam_date,
      accessionNumber,
    );
  return getPatient(db, Number(lastInsertRowid)) as PatientRow;
}

export function getPatient(
  db: Database.Database,
  id: number,
): PatientRow | undefined {
  return db.prepare("SELECT * FROM patients WHERE id = ?").get(id) as
    | PatientRow
    | undefined;
}

/** What a patient list row says about the patient's most recent report. */
export interface LatestReportSummary {
  id: number;
  exam_date: string;
  created_at: string;
  /** `draft` until the doctor validates it — only then is there a PDF to open. */
  status: "draft" | "validated";
  validated_at: string | null;
}

/** A patient as returned by the list: the row plus its latest report, if any. */
export interface PatientListRow extends PatientRow {
  latest_report: LatestReportSummary | null;
}

/**
 * Active patients by default; `{ archived: true }` lists the archived ones instead.
 *
 * Each row carries its latest report ("latest" as everywhere else: newest
 * `created_at`, then highest id), resolved in this one query so that a list
 * screen needs a single request — and leaves a single audit entry — instead
 * of one `GET /patients/:id/reports` per patient.
 */
export function listPatients(
  db: Database.Database,
  { archived = false }: { archived?: boolean } = {},
): PatientListRow[] {
  const condition = archived ? "IS NOT NULL" : "IS NULL";
  const rows = db
    .prepare(
      `SELECT p.*,
              r.id         AS latest_report_id,
              r.exam_date  AS latest_report_exam_date,
              r.created_at AS latest_report_created_at,
              r.status     AS latest_report_status,
              r.validated_at AS latest_report_validated_at
       FROM patients p
       LEFT JOIN reports r ON r.id = (
         SELECT id FROM reports
         WHERE patient_id = p.id
         ORDER BY created_at DESC, id DESC
         LIMIT 1
       )
       WHERE p.archived_at ${condition}
       ORDER BY p.last_name, p.first_name`,
    )
    .all() as (PatientRow & {
    latest_report_id: number | null;
    latest_report_exam_date: string | null;
    latest_report_created_at: string | null;
    latest_report_status: "draft" | "validated" | null;
    latest_report_validated_at: string | null;
  })[];
  return rows.map(
    ({
      latest_report_id,
      latest_report_exam_date,
      latest_report_created_at,
      latest_report_status,
      latest_report_validated_at,
      ...patient
    }) => ({
      ...patient,
      latest_report:
        latest_report_id === null
          ? null
          : {
              id: latest_report_id,
              exam_date: latest_report_exam_date as string,
              created_at: latest_report_created_at as string,
              status: latest_report_status as "draft" | "validated",
              validated_at: latest_report_validated_at,
            },
    }),
  );
}

/**
 * The day's worklist as sent to the scanner. Archived patients are left out:
 * an archived file must not come back as a selectable exam on the ME8.
 */
export function listPatientsByExamDate(
  db: Database.Database,
  examDate: string,
): PatientRow[] {
  return db
    .prepare(
      "SELECT * FROM patients WHERE exam_date = ? AND archived_at IS NULL ORDER BY created_at",
    )
    .all(examDate) as PatientRow[];
}

export function updatePatient(
  db: Database.Database,
  id: number,
  input: Partial<CreatePatientInput>,
): PatientRow | undefined {
  const existing = getPatient(db, id);
  if (!existing) return undefined;

  const fields = (Object.keys(input) as (keyof CreatePatientInput)[]).filter(
    (field) => (PATIENT_FIELDS as readonly string[]).includes(field),
  );
  if (fields.length === 0) return existing;

  const assignments = fields.map((field) => `${field} = ?`).join(", ");
  const values = fields.map((field) => input[field]);
  db.prepare(`UPDATE patients SET ${assignments} WHERE id = ?`).run(
    ...values,
    id,
  );
  return getPatient(db, id);
}

export function isArchived(patient: PatientRow): boolean {
  return patient.archived_at !== null;
}

/**
 * Archiving replaces deletion: the row, its risk factors and its reports all
 * stay. Idempotent — archiving an archived patient keeps the original date.
 */
export function archivePatient(
  db: Database.Database,
  id: number,
): PatientRow | undefined {
  db.prepare(
    "UPDATE patients SET archived_at = datetime('now') WHERE id = ? AND archived_at IS NULL",
  ).run(id);
  return getPatient(db, id);
}

/** Idempotent — restoring an active patient changes nothing. */
export function restorePatient(
  db: Database.Database,
  id: number,
): PatientRow | undefined {
  db.prepare(
    "UPDATE patients SET archived_at = NULL WHERE id = ? AND archived_at IS NOT NULL",
  ).run(id);
  return getPatient(db, id);
}

export function getLatestRiskFactors(
  db: Database.Database,
  patientId: number,
): RiskFactorsRow | undefined {
  return db
    .prepare(
      "SELECT * FROM risk_factors WHERE patient_id = ? ORDER BY created_at DESC, id DESC LIMIT 1",
    )
    .get(patientId) as RiskFactorsRow | undefined;
}

export function createRiskFactorsEntry(
  db: Database.Database,
  patientId: number,
  input: Partial<Record<RiskFactorField, boolean>>,
): RiskFactorsRow {
  const fields = (Object.keys(input) as RiskFactorField[]).filter((field) =>
    (RISK_FACTOR_FIELDS as readonly string[]).includes(field),
  );
  const columns = ["patient_id", ...fields];
  const placeholders = columns.map(() => "?").join(", ");
  const values = [patientId, ...fields.map((field) => (input[field] ? 1 : 0))];

  const { lastInsertRowid } = db
    .prepare(
      `INSERT INTO risk_factors (${columns.join(", ")}) VALUES (${placeholders})`,
    )
    .run(...values);

  return db
    .prepare("SELECT * FROM risk_factors WHERE id = ?")
    .get(lastInsertRowid) as RiskFactorsRow;
}
