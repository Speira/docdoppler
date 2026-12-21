import {
  MI_ARTERY_KEYS,
  MI_SIDES,
  formatRiskFactorList,
} from '@speira-docdoppler/shared-labels'
import { roleCan } from '#/features/authFeatures/permissions'
import { sessionStore } from '#/features/authFeatures/sessionStore'
import { ApiError } from '#/services/api-error'
import { patientService } from '#/services/patient-service'
import { reportService } from '#/services/report-service'
import { settingsService } from '#/services/settings-service'
import { formatDateFR } from '#/lib/date'
import { getReportBuilderDefaultValues } from './consts'
import { parseOptionalNumber } from './ips'
import {
  arteryFluxEnteredKey,
  arteryFluxSourceKey,
  arterySpectreKey,
  arteryVsmKey,
} from './types'
import type { PatientWithRiskFactors } from '#/services/patient-service'
import type {
  ArteryInput,
  CreateReportInput,
  PdfContext,
  ReportRecord,
} from '#/services/report-service'
import type { ClinicSettingsRecord } from '#/services/settings-service'
import type { ReportBuilderFormValues } from './types'

// Flat form keys -> the nested `arteres` payload. Only arteries the doctor
// actually filled in are sent; the API treats an absent artery as unexamined.
// A Flux the doctor typed travels with `flux_source: 'entered'`; otherwise
// nothing is sent for it and the server computes the proposal itself.
export function arteresPayload(values: ReportBuilderFormValues) {
  const arteres: Record<string, Record<string, ArteryInput>> = {}
  for (const side of MI_SIDES) {
    for (const artery of MI_ARTERY_KEYS) {
      const spectre = values[arterySpectreKey(side, artery)]
      const vsm =
        artery === 'afc' ? parseOptionalNumber(values[arteryVsmKey(side)]) : null
      if (spectre === '' && vsm === null) continue
      const entry: ArteryInput = { vsm, spectre }
      // No Flux without a spectre: there would be no line to print it on.
      if (spectre !== '' && values[arteryFluxSourceKey(side, artery)] === 'entered') {
        entry.flux_source = 'entered'
        entry.flux = values[arteryFluxEnteredKey(side, artery)].trim()
      }
      ;(arteres[side] ??= {})[artery] = entry
    }
  }
  return arteres
}

function numberToField(value: number | null): string {
  return value === null ? '' : String(value)
}

export class ReportBuilderHelper {
  static async loadPatient(id: number): Promise<PatientWithRiskFactors> {
    return patientService.getPatient(id)
  }

  /** An archived patient's file is read-only: no new report can be started. */
  static isArchived(patient: Pick<PatientWithRiskFactors, 'archived_at'>): boolean {
    return patient.archived_at !== null
  }

  static async loadSettings(): Promise<ClinicSettingsRecord> {
    return settingsService.getSettings()
  }

  /**
   * The patient's draft to reopen, or null to start a new report. Only asked
   * for when the signed-in role may edit a draft: for the secretary the call
   * would be refused (and logged as a refusal) and the screen shows its
   * "réservé au médecin" notice anyway.
   */
  static async loadDraft(patientId: number): Promise<ReportRecord | null> {
    const session = sessionStore.get()
    if (
      (session.status === 'authenticated' || session.status === 'expired') &&
      !roleCan(session.user.role, 'report.editDraft')
    ) {
      return null
    }
    try {
      return await reportService.getDraft(patientId)
    } catch (error) {
      // Role not known yet when the route loaded: same outcome as above.
      if (error instanceof ApiError && error.code === 'FORBIDDEN') return null
      throw error
    }
  }

  static defaultValuesFor(
    patient: PatientWithRiskFactors,
    settings: ClinicSettingsRecord,
  ): ReportBuilderFormValues {
    return getReportBuilderDefaultValues(patient.exam_date, settings.doctor_name)
  }

  /** A saved report back into form values — the inverse of `payloadFor`. */
  static valuesFromReport(report: ReportRecord): ReportBuilderFormValues {
    const values = getReportBuilderDefaultValues(report.exam_date, report.doctor_name)
    Object.assign(values, {
      correspondant_dossier: report.correspondant_dossier,
      indication: report.indication,
      tsa_imt_droit: numberToField(report.tsa_imt_droit),
      tsa_imt_gauche: numberToField(report.tsa_imt_gauche),
      tsa_aci_acc_ratio_droit: numberToField(report.tsa_aci_acc_ratio_droit),
      tsa_aci_acc_ratio_gauche: numberToField(report.tsa_aci_acc_ratio_gauche),
      tsa_findings_text: report.tsa_findings_text,
      aorte_diametre: report.aorte_diametre,
      aorte_band_source: report.aorte_band_source,
      aorte_band_entered: report.aorte_band_source === 'entered' ? report.aorte_band : '',
      aorte_findings_text: report.aorte_findings_text,
      mi_pression_cheville_droite: numberToField(report.mi_pression_cheville_droite),
      mi_pression_cheville_gauche: numberToField(report.mi_pression_cheville_gauche),
      mi_pression_bras_droit: numberToField(report.mi_pression_bras_droit),
      mi_pression_bras_gauche: numberToField(report.mi_pression_bras_gauche),
      mi_ips_droit_source: report.mi_ips_droit_source,
      mi_ips_droit_entered:
        report.mi_ips_droit_source === 'entered' ? numberToField(report.mi_ips_droit) : '',
      mi_ips_gauche_source: report.mi_ips_gauche_source,
      mi_ips_gauche_entered:
        report.mi_ips_gauche_source === 'entered' ? numberToField(report.mi_ips_gauche) : '',
      mi_findings_text: report.mi_findings_text,
      conclusion: report.conclusion,
    } satisfies Partial<ReportBuilderFormValues>)
    for (const side of MI_SIDES) {
      for (const artery of MI_ARTERY_KEYS) {
        const entry = report.arteres[side]?.[artery]
        if (!entry) continue
        values[arterySpectreKey(side, artery)] = entry.spectre
        values[arteryFluxSourceKey(side, artery)] = entry.flux_source
        values[arteryFluxEnteredKey(side, artery)] =
          entry.flux_source === 'entered' ? entry.flux : ''
        if (artery === 'afc') values[arteryVsmKey(side)] = numberToField(entry.vsm)
      }
    }
    return values
  }

  /**
   * Form values → the API payload. A derived value left as "calculé" sends no
   * source at all: the server computes it. One the doctor replaced sends
   * `*_source: 'entered'` with the value (empty = cleared, nothing printed).
   */
  static payloadFor(values: ReportBuilderFormValues): CreateReportInput {
    const bandEntered =
      values.aorte_band_source === 'entered' && values.aorte_diametre !== ''
    return {
      doctor_name: values.doctor_name.trim(),
      exam_date: values.exam_date,
      correspondant_dossier: values.correspondant_dossier,
      indication: values.indication,
      tsa: {
        imt_droit: parseOptionalNumber(values.tsa_imt_droit),
        imt_gauche: parseOptionalNumber(values.tsa_imt_gauche),
        aci_acc_ratio_droit: parseOptionalNumber(values.tsa_aci_acc_ratio_droit),
        aci_acc_ratio_gauche: parseOptionalNumber(values.tsa_aci_acc_ratio_gauche),
        findings_text: values.tsa_findings_text,
      },
      aorte_abdominale: {
        diametre: values.aorte_diametre,
        findings_text: values.aorte_findings_text,
        ...(bandEntered
          ? { band_source: 'entered', band: values.aorte_band_entered.trim() }
          : {}),
      },
      membres_inferieurs: {
        pression_cheville_droite: parseOptionalNumber(values.mi_pression_cheville_droite),
        pression_cheville_gauche: parseOptionalNumber(values.mi_pression_cheville_gauche),
        pression_bras_droit: parseOptionalNumber(values.mi_pression_bras_droit),
        pression_bras_gauche: parseOptionalNumber(values.mi_pression_bras_gauche),
        ...(values.mi_ips_droit_source === 'entered'
          ? {
              ips_droit_source: 'entered',
              ips_droit: parseOptionalNumber(values.mi_ips_droit_entered),
            }
          : {}),
        ...(values.mi_ips_gauche_source === 'entered'
          ? {
              ips_gauche_source: 'entered',
              ips_gauche: parseOptionalNumber(values.mi_ips_gauche_entered),
            }
          : {}),
        findings_text: values.mi_findings_text,
        arteres: arteresPayload(values),
      },
      conclusion: values.conclusion,
    }
  }

  /**
   * Saves the draft: created on the first save, replaced afterwards. A
   * replacement names the revision this screen last received, so a draft
   * saved elsewhere in the meantime is never overwritten (`REPORT_CHANGED`).
   */
  static saveDraft(
    patientId: number,
    draft: Pick<ReportRecord, 'id' | 'revision'> | null,
    values: ReportBuilderFormValues,
  ): Promise<ReportRecord> {
    const payload = ReportBuilderHelper.payloadFor(values)
    return draft === null
      ? reportService.createReport(patientId, payload)
      : reportService.updateDraft(draft.id, payload, draft.revision)
  }

  /**
   * Validates the saved draft exactly as the doctor was shown it: its
   * revision and the digest of everything the PDF is built from. Without a
   * digest nothing is sent — there is no state to approve.
   */
  static validate(
    report: Pick<ReportRecord, 'id' | 'revision' | 'inputs_digest'>,
  ): Promise<ReportRecord> {
    if (!report.inputs_digest) {
      return Promise.reject(new ApiError('REPORT_INPUTS_DIGEST_REQUIRED'))
    }
    return reportService.validateReport(report.id, {
      revision: report.revision,
      inputs_digest: report.inputs_digest,
    })
  }

  /**
   * The server refused because the draft — or, on validation, the patient
   * file, risk factors or settings — is no longer what this screen holds.
   */
  static isChangedElsewhere(error: unknown): boolean {
    return error instanceof ApiError && error.code === 'REPORT_CHANGED'
  }

  /** Patient, settings and draft again, as the server has them now. */
  static async reload(patientId: number): Promise<{
    patient: PatientWithRiskFactors
    settings: ClinicSettingsRecord
    draft: ReportRecord | null
  }> {
    const [patient, settings, draft] = await Promise.all([
      ReportBuilderHelper.loadPatient(patientId),
      ReportBuilderHelper.loadSettings(),
      ReportBuilderHelper.loadDraft(patientId),
    ])
    return { patient, settings, draft }
  }

  /**
   * Whether what the PDF takes from the patient file and the settings differs
   * between two answers of the server. Unknown on either side (first save, a
   * report that is not a draft) is "not changed": there is nothing to compare.
   */
  static contextChanged(
    before: PdfContext | null | undefined,
    after: PdfContext | null | undefined,
  ): boolean {
    if (!before || !after) return false
    const flat = (context: PdfContext) =>
      JSON.stringify(
        [context.patient, context.risk_factors, context.settings].map((group) =>
          Object.entries(group).sort(([a], [b]) => a.localeCompare(b)),
        ),
      )
    return flat(before) !== flat(after)
  }

  /**
   * The context as the validation dialog words it — the same information, in
   * the same order, as the PDF's identity line, "Bilan vasculaire" line,
   * letterhead and TECHNIQUE paragraph. Display only: the PDF's own wording
   * is the server's.
   */
  static contextLines(context: PdfContext): {
    identity: string
    riskFactors: string | null
    letterhead: string[]
    machine: string | null
  } {
    const { patient, settings } = context
    const sex =
      patient.sex === 'F' ? 'féminin' : patient.sex === 'M' ? 'masculin' : 'non précisé'
    const serviceDate = settings.mindray_service_date
      ? `mis en service le ${formatDateFR(settings.mindray_service_date)}`
      : ''
    const machine = [settings.mindray_characteristics, serviceDate]
      .filter((part) => part !== '')
      .join(', ')
    return {
      identity: `${patient.last_name.toUpperCase()} ${patient.first_name}, né(e) le ${formatDateFR(patient.dob)}, de sexe ${sex}`,
      riskFactors: formatRiskFactorList(context.risk_factors),
      letterhead: [
        settings.doctor_name,
        settings.professional_membership,
        settings.rpps_number && `RPPS : ${settings.rpps_number}`,
        settings.adeli_number && `N° Adeli : ${settings.adeli_number}`,
        settings.address && `Adresse : ${settings.address}`,
      ].filter((part) => part !== ''),
      machine: machine === '' ? null : machine,
    }
  }

  static isValidated(report: Pick<ReportRecord, 'status'> | null): boolean {
    return report?.status === 'validated'
  }
}
