import { z } from 'zod'

import {
  DERIVED_LABEL_MAX_LENGTH,
  MI_ARTERY_KEYS,
  MI_SIDES,
  SPECTRE_OPTIONS,
} from '@speira-docdoppler/shared-labels'
import {
  PRESSURE_MAX_MMHG,
  isPressureAboveZero,
  isPressureWithinMax,
} from './ips'
import {
  arteryFluxEnteredKey,
  arteryFluxSourceKey,
  arterySpectreKey,
  arteryVsmKey,
} from './types'
import type {
  MiArteryFluxEnteredKey,
  MiArteryFluxSourceKey,
  MiArterySpectreKey,
  MiArteryVsmKey,
  ReportBuilderFormValues,
} from './types'
import type { ValueSource } from '#/services/report-service'

type ArteryFieldValues = Record<MiArterySpectreKey, string> &
  Record<MiArteryVsmKey, string> &
  Record<MiArteryFluxSourceKey, ValueSource> &
  Record<MiArteryFluxEnteredKey, string>

/**
 * Upper bound for an IPS typed in place of the calculated one, mirrored from
 * the API (`IPS_ENTERED_MAX` in api-gateway's validation/reports.ts). Not a
 * clinical threshold: it catches a pressure typed in the IPS box.
 */
export const IPS_ENTERED_MAX = 10

// 38 fields (per side: 6 spectres, 6 Flux pairs, a VSM on the AFC) — generated
// from the artery list so adding an artery never means editing three files.
function arteryDefaults(): ArteryFieldValues {
  const values = {} as ArteryFieldValues
  for (const side of MI_SIDES) {
    for (const artery of MI_ARTERY_KEYS) {
      values[arterySpectreKey(side, artery)] = ''
      values[arteryFluxSourceKey(side, artery)] = 'computed'
      values[arteryFluxEnteredKey(side, artery)] = ''
    }
    values[arteryVsmKey(side)] = ''
  }
  return values
}

export function getReportBuilderDefaultValues(
  examDate: string,
  doctorName: string = '',
): ReportBuilderFormValues {
  return {
    doctor_name: doctorName,
    exam_date: examDate,
    correspondant_dossier: '',
    indication: '',
    tsa_imt_droit: '',
    tsa_imt_gauche: '',
    tsa_aci_acc_ratio_droit: '',
    tsa_aci_acc_ratio_gauche: '',
    tsa_findings_text: '',
    aorte_diametre: '',
    aorte_band_source: 'computed',
    aorte_band_entered: '',
    aorte_findings_text: '',
    mi_pression_cheville_droite: '',
    mi_pression_cheville_gauche: '',
    mi_pression_bras_droit: '',
    mi_pression_bras_gauche: '',
    mi_ips_droit_source: 'computed',
    mi_ips_droit_entered: '',
    mi_ips_gauche_source: 'computed',
    mi_ips_gauche_entered: '',
    mi_findings_text: '',
    ...arteryDefaults(),
    conclusion: '',
  }
}

const optionalNumericString = z
  .string()
  .refine((value) => value.trim().length === 0 || !Number.isNaN(Number(value)), {
    message: 'Doit être un nombre.',
  })

// Blocking, unlike the amber 60–300 "valeur inhabituelle" nudge on the same
// fields: the API refuses these values (PRESSURE_OUT_OF_RANGE).
const optionalPressureString = optionalNumericString
  .refine(isPressureAboveZero, {
    message: 'La pression doit être supérieure à 0 mmHg.',
  })
  .refine(isPressureWithinMax, {
    message: `La pression ne peut pas dépasser ${PRESSURE_MAX_MMHG} mmHg.`,
  })

const optionalSpectre = z
  .string()
  .refine(
    (value) => value === '' || (SPECTRE_OPTIONS as readonly string[]).includes(value),
    { message: 'Spectre invalide.' },
  )

const valueSource = z.enum(['computed', 'entered'])

// What the doctor types in place of a derived label (aorta band, Flux): one
// short line, same limit as the API.
const derivedLabel = z
  .string()
  .refine((value) => value.trim().length <= DERIVED_LABEL_MAX_LENGTH, {
    message: `${DERIVED_LABEL_MAX_LENGTH} caractères au maximum.`,
  })

const enteredIps = optionalNumericString.refine(
  (value) => {
    if (value.trim().length === 0) return true
    const ips = Number(value)
    return ips >= 0 && ips <= IPS_ENTERED_MAX
  },
  { message: `L'IPS doit être compris entre 0 et ${IPS_ENTERED_MAX}.` },
)

type ArterySchemaShape = Record<MiArterySpectreKey, z.ZodType<string, string>> &
  Record<MiArteryVsmKey, z.ZodType<string, string>> &
  Record<MiArteryFluxSourceKey, typeof valueSource> &
  Record<MiArteryFluxEnteredKey, z.ZodType<string, string>>

function arterySchemaShape(): ArterySchemaShape {
  const shape = {} as ArterySchemaShape
  for (const side of MI_SIDES) {
    for (const artery of MI_ARTERY_KEYS) {
      shape[arterySpectreKey(side, artery)] = optionalSpectre
      shape[arteryFluxSourceKey(side, artery)] = valueSource
      shape[arteryFluxEnteredKey(side, artery)] = derivedLabel
    }
    shape[arteryVsmKey(side)] = optionalNumericString
  }
  return shape
}

export const reportBuilderFormSchema = z.object({
  doctor_name: z.string().trim().min(1, 'Le nom du médecin est requis.'),
  exam_date: z.string().min(1, "La date de l'examen est requise."),
  correspondant_dossier: z.string(),
  indication: z.string(),
  tsa_imt_droit: optionalNumericString,
  tsa_imt_gauche: optionalNumericString,
  tsa_aci_acc_ratio_droit: optionalNumericString,
  tsa_aci_acc_ratio_gauche: optionalNumericString,
  tsa_findings_text: z.string(),
  aorte_diametre: optionalNumericString,
  aorte_band_source: valueSource,
  aorte_band_entered: derivedLabel,
  aorte_findings_text: z.string(),
  mi_pression_cheville_droite: optionalPressureString,
  mi_pression_cheville_gauche: optionalPressureString,
  mi_pression_bras_droit: optionalPressureString,
  mi_pression_bras_gauche: optionalPressureString,
  mi_ips_droit_source: valueSource,
  mi_ips_droit_entered: enteredIps,
  mi_ips_gauche_source: valueSource,
  mi_ips_gauche_entered: enteredIps,
  mi_findings_text: z.string(),
  conclusion: z.string(),
  ...arterySchemaShape(),
})
