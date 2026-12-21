import { apiUrl } from "#/services/api-base"
import { apiRequest } from "#/services/api-client"
import { ApiError, commonApiErrorLabels } from "#/services/api-error"
import type { CommonApiErrorCode } from "#/services/api-error"
import type { RiskFactorKey } from "@speira-docdoppler/shared-labels"

export interface TsaInput {
  imt_droit?: number | null
  imt_gauche?: number | null
  aci_acc_ratio_droit?: number | null
  aci_acc_ratio_gauche?: number | null
  findings_text?: string
}

/**
 * Where a derived value comes from: `computed` = the software's proposal
 * (recomputed by the server on every draft save), `entered` = the doctor's
 * own value, stored as sent and never recomputed.
 */
export type ValueSource = "computed" | "entered"

export type ReportStatus = "draft" | "validated"

export interface AorteAbdominaleInput {
  diametre?: string
  findings_text?: string
  /** Absent = computed. With `entered`, `band` is printed as typed ("" = none). */
  band_source?: ValueSource
  band?: string
}

export interface MembresInferieursInput {
  pression_cheville_droite?: number | null
  pression_cheville_gauche?: number | null
  pression_bras_droit?: number | null
  pression_bras_gauche?: number | null
  findings_text?: string
  /** Absent = computed from the pressures. With `entered`, `ips_*` is kept (null = none). */
  ips_droit_source?: ValueSource
  ips_droit?: number | null
  ips_gauche_source?: ValueSource
  ips_gauche?: number | null
  arteres?: Record<string, Record<string, ArteryInput>>
}

export interface ArteryInput {
  vsm?: number | null
  spectre?: string
  /** Absent = computed from the spectre. With `entered`, `flux` is printed as typed. */
  flux_source?: ValueSource
  flux?: string
}

export interface ArteryRecord {
  vsm: number | null
  spectre: string
  /** The Flux clause as printed; "" prints nothing. */
  flux: string
  flux_source: ValueSource
}

export interface CreateReportInput {
  doctor_name: string
  exam_date: string
  correspondant_dossier?: string
  indication?: string
  tsa?: TsaInput
  aorte_abdominale?: AorteAbdominaleInput
  membres_inferieurs?: MembresInferieursInput
  conclusion?: string
}

/**
 * The patient, risk-factor and clinic-settings values a draft's PDF would
 * print right now — exactly what `inputs_digest` covers besides the report
 * itself, normalised by the server the way the PDF treats them. Shown to the
 * doctor in the validation dialog.
 */
export interface PdfContext {
  patient: { last_name: string; first_name: string; dob: string; sex: string }
  /** 1 = printed on the "Bilan vasculaire" line. */
  risk_factors: Record<RiskFactorKey, 0 | 1>
  settings: {
    doctor_name: string
    professional_membership: string
    rpps_number: string
    adeli_number: string
    address: string
    mindray_service_date: string
    mindray_characteristics: string
    print_reference_notes: 0 | 1
  }
}

/** What `POST /reports/:id/validate` must be told the doctor approved. */
export interface ReportApproval {
  revision: number
  inputs_digest: string
}

export interface ReportRecord {
  id: number
  patient_id: number
  doctor_name: string
  exam_date: string
  correspondant_dossier: string
  indication: string
  tsa_imt_droit: number | null
  tsa_imt_gauche: number | null
  tsa_aci_acc_ratio_droit: number | null
  tsa_aci_acc_ratio_gauche: number | null
  tsa_findings_text: string
  aorte_diametre: string
  aorte_anevrisme: 0 | 1
  aorte_anevrisme_diametre_mm: number | null
  aorte_findings_text: string
  mi_pression_cheville_droite: number | null
  mi_pression_cheville_gauche: number | null
  mi_pression_bras_droit: number | null
  mi_pression_bras_gauche: number | null
  mi_ips_droit: number | null
  mi_ips_gauche: number | null
  mi_findings_text: string
  /** Sparse: only the sides and arteries that were examined are present. */
  arteres: Partial<Record<string, Partial<Record<string, ArteryRecord>>>>
  conclusion: string
  created_at: string
  /** A draft until the doctor validates it; a validated report is immutable. */
  status: ReportStatus
  validated_at: string | null
  validated_by_user_id: number | null
  validated_by_name: string | null
  updated_at: string | null
  /** Bumped on every draft save; validation names the revision it saw. */
  revision: number
  mi_ips_droit_source: ValueSource
  mi_ips_gauche_source: ValueSource
  /** The aorta band label as printed; "" prints none. */
  aorte_band: string
  aorte_band_source: ValueSource
  /**
   * Drafts only (create, draft read, save): the digest of everything the PDF
   * would be built from at that moment — report, patient identity, risk
   * factors, settings. Sent back on validation; the server refuses with
   * `REPORT_CHANGED` if any of it moved since.
   */
  inputs_digest?: string
  /** Drafts only: the non-report values `inputs_digest` covers. */
  pdf_context?: PdfContext
}

/**
 * What `GET /patients/:id/reports` returns per row — the list projection, not
 * a whole report. `total` is the patient's full count, so a caller can show a
 * real total and derive whether more rows exist.
 */
export interface ReportSummary {
  id: number
  patient_id: number
  exam_date: string
  created_at: string
  status: ReportStatus
  validated_at: string | null
  validated_by_name: string | null
}

export interface ReportPage {
  items: ReportSummary[]
  total: number
  limit: number
  offset: number
}

export interface ReportPageQuery {
  limit?: number
  offset?: number
}

export type ReportApiErrorCode =
  | "DOCTOR_NAME_REQUIRED"
  | "EXAM_DATE_REQUIRED"
  | "EXAM_DATE_INVALID"
  | "REPORT_FIELD_INVALID"
  | "PRESSURE_OUT_OF_RANGE"
  | "REPORT_PAGINATION_INVALID"
  | "PATIENT_NOT_FOUND"
  | "PATIENT_ARCHIVED"
  | "REPORT_NOT_FOUND"
  | "REPORT_DRAFT_EXISTS"
  | "REPORT_ALREADY_VALIDATED"
  | "REPORT_NOT_VALIDATED"
  | "REPORT_REVISION_REQUIRED"
  | "REPORT_INPUTS_DIGEST_REQUIRED"
  | "REPORT_CHANGED"
  | "UNKNOWN_ERROR"
  | CommonApiErrorCode

export const reportApiErrorLabels: Record<ReportApiErrorCode, string> = {
  DOCTOR_NAME_REQUIRED: "Le nom du médecin est requis.",
  EXAM_DATE_REQUIRED: "La date de l'examen est requise.",
  EXAM_DATE_INVALID: "La date de l'examen est invalide.",
  REPORT_FIELD_INVALID: "Une valeur du rapport est invalide.",
  REPORT_PAGINATION_INVALID: "La pagination des rapports est invalide.",
  PRESSURE_OUT_OF_RANGE:
    "Une pression systolique doit être supérieure à 0 et ne pas dépasser 400 mmHg.",
  PATIENT_NOT_FOUND: "Patient introuvable.",
  PATIENT_ARCHIVED:
    "Ce patient est archivé : restaurez-le pour rédiger un nouveau rapport.",
  REPORT_NOT_FOUND: "Rapport introuvable.",
  REPORT_DRAFT_EXISTS:
    "Un brouillon existe déjà pour ce patient. Rechargez la page pour le reprendre.",
  REPORT_ALREADY_VALIDATED:
    "Ce compte rendu est déjà validé : il ne peut plus être modifié.",
  REPORT_NOT_VALIDATED:
    "Ce compte rendu est encore un brouillon : le PDF sera disponible après validation par le médecin.",
  REPORT_REVISION_REQUIRED:
    "La version du brouillon n'a pas été transmise. Rechargez la page puis réessayez.",
  REPORT_INPUTS_DIGEST_REQUIRED:
    "L'état du compte rendu à valider n'a pas été transmis. Rechargez la page, relisez le compte rendu puis validez à nouveau.",
  REPORT_CHANGED:
    "Le brouillon, la fiche du patient, ses antécédents ou les paramètres du cabinet ont été modifiés entre-temps (autre onglet ou autre poste). Rechargez la version enregistrée et relisez-la avant de continuer.",
  UNKNOWN_ERROR: "Une erreur inattendue est survenue.",
  ...commonApiErrorLabels,
}

export function reportApiErrorMessage(error: unknown): string {
  return error instanceof ApiError && error.code in reportApiErrorLabels
    ? reportApiErrorLabels[error.code as ReportApiErrorCode]
    : reportApiErrorLabels.UNKNOWN_ERROR
}

function request<T>(path: string, init?: RequestInit): Promise<T> {
  return apiRequest<T, ReportApiErrorCode>(path, init)
}

export class ReportService {
  createReport(patientId: number, input: CreateReportInput): Promise<ReportRecord> {
    return request<ReportRecord>(`/patients/${patientId}/reports`, {
      method: "POST",
      body: JSON.stringify(input),
    })
  }

  listReports(patientId: number, query: ReportPageQuery = {}): Promise<ReportPage> {
    const params = new URLSearchParams()
    if (query.limit !== undefined) params.set("limit", String(query.limit))
    if (query.offset !== undefined) params.set("offset", String(query.offset))
    const search = params.toString()
    return request<ReportPage>(
      `/patients/${patientId}/reports${search ? `?${search}` : ""}`,
    )
  }

  /** The patient's current draft, whole — `null` when there is none. Doctor only. */
  async getDraft(patientId: number): Promise<ReportRecord | null> {
    const { draft } = await request<{ draft: ReportRecord | null }>(
      `/patients/${patientId}/reports/draft`,
    )
    return draft
  }

  /**
   * Replaces the content of a draft, starting from the `revision` this client
   * last received: if the draft was saved elsewhere since, the server answers
   * 409 `REPORT_CHANGED` and stores nothing. Doctor only.
   */
  updateDraft(
    reportId: number,
    input: CreateReportInput,
    revision: number,
  ): Promise<ReportRecord> {
    return request<ReportRecord>(`/reports/${reportId}`, {
      method: "PUT",
      body: JSON.stringify({ ...input, revision }),
    })
  }

  /**
   * Draft → validated, for the exact state the doctor was shown: the draft's
   * revision and the digest of everything its PDF is built from. The server
   * generates and stores the PDF in the same step, or answers 409
   * `REPORT_CHANGED` if anything moved. Doctor only.
   */
  validateReport(reportId: number, approval: ReportApproval): Promise<ReportRecord> {
    return request<ReportRecord>(`/reports/${reportId}/validate`, {
      method: "POST",
      body: JSON.stringify({
        revision: approval.revision,
        inputs_digest: approval.inputs_digest,
      }),
    })
  }

  /** The PDF issued at validation. A draft has none (409 REPORT_NOT_VALIDATED). */
  reportPdfUrl(reportId: number): string {
    return apiUrl(`/reports/${reportId}/pdf`)
  }

  /** Watermarked preview of a draft, generated on demand. Doctor only. */
  draftPdfUrl(reportId: number): string {
    return apiUrl(`/reports/${reportId}/draft-pdf`)
  }
}

export const reportService = new ReportService()
