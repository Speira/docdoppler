import { apiUrl } from "#/services/api-base"
import { ApiError } from "./api-error"

export type Sex = "M" | "F" | "O"

export interface PatientRecord {
  id: number
  first_name: string
  last_name: string
  dob: string
  exam_date: string
  sex: Sex
  created_at: string
  updated_at: string
  /** Set while the patient is archived (read-only file), `null` when active. */
  archived_at: string | null
}

export interface RiskFactorsRecord {
  id: number
  patient_id: number
  diabetes: 0 | 1
  hypertension: 0 | 1
  cholesterol: 0 | 1
  obesity: 0 | 1
  vertigo: 0 | 1
  carotid_bruit: 0 | 1
  avc: 0 | 1
  smoking: 0 | 1
  created_at: string
  updated_at: string
}

export interface PatientWithRiskFactors extends PatientRecord {
  riskFactors: RiskFactorsRecord | null
}

export interface CreatePatientInput {
  first_name: string
  last_name: string
  dob: string
  exam_date: string
  sex: Sex
}

export type UpdatePatientInput = Partial<CreatePatientInput>

export interface RiskFactorsInput {
  diabetes?: boolean
  hypertension?: boolean
  cholesterol?: boolean
  obesity?: boolean
  vertigo?: boolean
  carotid_bruit?: boolean
  avc?: boolean
  smoking?: boolean
}

export type ApiErrorCode =
  | "FIRST_NAME_REQUIRED"
  | "LAST_NAME_REQUIRED"
  | "DOB_REQUIRED"
  | "DOB_INVALID"
  | "DOB_IN_FUTURE"
  | "SEX_REQUIRED"
  | "SEX_INVALID"
  | "EXAM_DATE_INVALID"
  | "RISK_FACTOR_VALUE_INVALID"
  | "PATIENT_NOT_FOUND"
  | "PATIENT_ARCHIVED"
  | "ARCHIVED_FILTER_INVALID"
  | "UNKNOWN_ERROR"

export const apiErrorLabels: Record<ApiErrorCode, string> = {
  FIRST_NAME_REQUIRED: "Le prénom est requis.",
  LAST_NAME_REQUIRED: "Le nom est requis.",
  DOB_REQUIRED: "La date de naissance est requise.",
  DOB_INVALID: "La date de naissance est invalide.",
  DOB_IN_FUTURE: "La date de naissance ne peut pas être dans le futur.",
  SEX_REQUIRED: "Le sexe est requis.",
  SEX_INVALID: "Le sexe est invalide.",
  EXAM_DATE_INVALID: "La date de l'examen est invalide.",
  RISK_FACTOR_VALUE_INVALID: "Une valeur d'antécédent est invalide.",
  PATIENT_NOT_FOUND: "Patient introuvable.",
  PATIENT_ARCHIVED:
    "Ce patient est archivé : restaurez-le pour modifier sa fiche.",
  ARCHIVED_FILTER_INVALID: "Le filtre des patients archivés est invalide.",
  UNKNOWN_ERROR: "Une erreur inattendue est survenue.",
}

export function apiErrorMessage(error: unknown): string {
  return error instanceof ApiError && error.code in apiErrorLabels
    ? apiErrorLabels[error.code as ApiErrorCode]
    : apiErrorLabels.UNKNOWN_ERROR
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(apiUrl(path), {
    ...init,
    headers: { "Content-Type": "application/json", ...init?.headers },
  })
  const body = await response.json().catch(() => undefined)
  if (!response.ok) {
    throw new ApiError<ApiErrorCode>(body?.error ?? "UNKNOWN_ERROR")
  }
  return body as T
}

export class PatientService {
  /** Active patients by default; `{ archived: true }` lists the archived ones instead. */
  listPatients({ archived = false }: { archived?: boolean } = {}): Promise<PatientRecord[]> {
    return request<PatientRecord[]>(archived ? "/patients?archived=true" : "/patients")
  }

  createPatient(input: CreatePatientInput): Promise<PatientRecord> {
    return request<PatientRecord>("/patients", {
      method: "POST",
      body: JSON.stringify(input),
    })
  }

  getPatient(id: number): Promise<PatientWithRiskFactors> {
    return request<PatientWithRiskFactors>(`/patients/${id}`)
  }

  updatePatient(id: number, input: UpdatePatientInput): Promise<PatientRecord> {
    return request<PatientRecord>(`/patients/${id}`, {
      method: "PATCH",
      body: JSON.stringify(input),
    })
  }

  /**
   * There is no delete: archiving takes the patient off the working lists and
   * the scanner's worklist, and keeps the file and every report.
   */
  archivePatient(id: number): Promise<PatientRecord> {
    return request<PatientRecord>(`/patients/${id}/archive`, { method: "POST" })
  }

  restorePatient(id: number): Promise<PatientRecord> {
    return request<PatientRecord>(`/patients/${id}/restore`, { method: "POST" })
  }

  addRiskFactors(id: number, input: RiskFactorsInput): Promise<RiskFactorsRecord> {
    return request<RiskFactorsRecord>(`/patients/${id}/risk-factors`, {
      method: "POST",
      body: JSON.stringify(input),
    })
  }
}

export const patientService = new PatientService()
