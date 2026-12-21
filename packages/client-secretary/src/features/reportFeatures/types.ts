import type { MiArteryKey, MiSide } from '@speira-docdoppler/shared-labels'
import type { ValueSource } from '#/services/report-service'

export type MiArterySpectreKey = `mi_${MiSide}_${MiArteryKey}_spectre`
export type MiArteryVsmKey = `mi_${MiSide}_afc_vsm`
export type MiArteryFluxSourceKey = `mi_${MiSide}_${MiArteryKey}_flux_source`
export type MiArteryFluxEnteredKey = `mi_${MiSide}_${MiArteryKey}_flux_entered`

export function arterySpectreKey(
  side: MiSide,
  artery: MiArteryKey,
): MiArterySpectreKey {
  return `mi_${side}_${artery}_spectre`
}

export function arteryVsmKey(side: MiSide): MiArteryVsmKey {
  return `mi_${side}_afc_vsm`
}

export function arteryFluxSourceKey(
  side: MiSide,
  artery: MiArteryKey,
): MiArteryFluxSourceKey {
  return `mi_${side}_${artery}_flux_source`
}

export function arteryFluxEnteredKey(
  side: MiSide,
  artery: MiArteryKey,
): MiArteryFluxEnteredKey {
  return `mi_${side}_${artery}_flux_entered`
}

/**
 * Every derived value is a pair of form fields: `*_source` says whether the
 * report carries the software's calculation (`computed`) or the doctor's own
 * value (`entered`), and `*_entered` holds what the doctor typed — only
 * meaningful, and only sent, while the source is `entered`.
 */
export type DerivedSourceKey =
  | 'mi_ips_droit_source'
  | 'mi_ips_gauche_source'
  | 'aorte_band_source'
  | MiArteryFluxSourceKey

export type DerivedEnteredKey =
  | 'mi_ips_droit_entered'
  | 'mi_ips_gauche_entered'
  | 'aorte_band_entered'
  | MiArteryFluxEnteredKey

export type ReportBuilderFormValues = {
  doctor_name: string
  exam_date: string
  correspondant_dossier: string
  indication: string
  tsa_imt_droit: string
  tsa_imt_gauche: string
  tsa_aci_acc_ratio_droit: string
  tsa_aci_acc_ratio_gauche: string
  tsa_findings_text: string
  aorte_diametre: string
  aorte_findings_text: string
  mi_pression_cheville_droite: string
  mi_pression_cheville_gauche: string
  mi_pression_bras_droit: string
  mi_pression_bras_gauche: string
  mi_findings_text: string
  conclusion: string
} & Record<MiArterySpectreKey, string> &
  Record<MiArteryVsmKey, string> &
  Record<DerivedSourceKey, ValueSource> &
  Record<DerivedEnteredKey, string>

/** The fields a plain text/number/select control can be bound to. */
export type ReportBuilderTextFieldName = Exclude<
  keyof ReportBuilderFormValues,
  DerivedSourceKey
>

/** The clinic switches the report builder needs, as booleans. */
export type DerivationSwitches = {
  proposeAorteBand: boolean
  proposeFlux: boolean
  printReferenceNotes: boolean
}

/** One line of the validation dialog: a derived value and where it comes from. */
export type DerivedSummaryRow = {
  key: string
  label: string
  /** As it will be printed; `null` when nothing will be printed for it. */
  value: string | null
  source: ValueSource
  /** What a computed value was computed from, in words. */
  origin: string
}
