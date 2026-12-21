import { MI_ARTERY_KEYS, MI_SIDES } from '@speira-docdoppler/shared-labels'
import { roleCan } from '#/features/authFeatures/permissions'
import { sessionStore } from '#/features/authFeatures/sessionStore'
import { ApiError } from '#/services/api-error'
import { patientService } from '#/services/patient-service'
import { reportService } from '#/services/report-service'
import { settingsService } from '#/services/settings-service'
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

  /** Saves the draft: created on the first save, replaced afterwards. */
  static saveDraft(
    patientId: number,
    draftId: number | null,
    values: ReportBuilderFormValues,
  ): Promise<ReportRecord> {
    const payload = ReportBuilderHelper.payloadFor(values)
    return draftId === null
      ? reportService.createReport(patientId, payload)
      : reportService.updateDraft(draftId, payload)
  }

  /** Validates the saved draft exactly as the doctor has it on screen. */
  static validate(report: Pick<ReportRecord, 'id' | 'revision'>): Promise<ReportRecord> {
    return reportService.validateReport(report.id, report.revision)
  }

  static isValidated(report: Pick<ReportRecord, 'status'> | null): boolean {
    return report?.status === 'validated'
  }
}
