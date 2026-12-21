import {
  MI_ARTERY_KEYS,
  MI_ARTERY_LABELS,
  MI_SIDES,
  MI_SIDE_LABELS,
  classifyAorteDiameter,
  fluxForSpectre,
} from '@speira-docdoppler/shared-labels'
import type { ReportRecord, ValueSource } from '#/services/report-service'
import type { ClinicSettingsRecord } from '#/services/settings-service'
import type { DerivationSwitches, DerivedSummaryRow } from './types'

// What the software proposes for each derived value, live, before saving.
// These mirror `resolveDerivedValues` in api-gateway's db/reports.ts — same
// shared functions, same switches — so what the doctor sees while typing is
// what the server stores for a value left as "calculé". The server remains
// the one that computes the stored value.

export function switchesFrom(settings: ClinicSettingsRecord): DerivationSwitches {
  return {
    proposeAorteBand: settings.propose_aorte_band === 1,
    proposeFlux: settings.propose_flux === 1,
    printReferenceNotes: settings.print_reference_notes === 1,
  }
}

/** The band proposed for a diameter; null when there is nothing to propose. */
export function proposedAorteBand(diametre: string, enabled: boolean): string | null {
  if (!enabled || diametre === '') return null
  return classifyAorteDiameter(diametre)
}

/** The Flux clause proposed for a spectre; null when there is none. */
export function proposedFlux(spectre: string, enabled: boolean): string | null {
  if (!enabled) return null
  return fluxForSpectre(spectre)
}

/**
 * Whether the doctor's own value now differs from what the calculation gives
 * — the cue for offering "Reprendre le calcul". `numeric` compares numbers,
 * so "0.90" and 0.9 are the same IPS.
 */
export function differsFromProposal(
  entered: string,
  proposal: string | null,
  numeric = false,
): boolean {
  const typed = entered.trim()
  if (proposal === null) return typed !== ''
  if (numeric) return typed === '' || Number(typed) !== Number(proposal)
  return typed !== proposal
}

function summaryRow(
  key: string,
  label: string,
  value: string | null,
  source: ValueSource,
  origin: string,
): DerivedSummaryRow {
  return { key, label, value, source, origin }
}

/**
 * Every derived value of a SAVED report, as it will be printed, for the
 * validation dialog. Built from the server's answer, not from the form, so
 * the doctor confirms exactly what is stored. A value with no input at all
 * (no pressure, no diameter, an artery not examined) is left out.
 */
export function derivedSummary(report: ReportRecord): DerivedSummaryRow[] {
  const rows: DerivedSummaryRow[] = []

  const ips = [
    ['droit', report.mi_ips_droit, report.mi_ips_droit_source, report.mi_pression_cheville_droite],
    ['gauche', report.mi_ips_gauche, report.mi_ips_gauche_source, report.mi_pression_cheville_gauche],
  ] as const
  for (const [side, value, source, cheville] of ips) {
    if (value === null && source === 'computed') continue
    rows.push(
      summaryRow(
        `ips-${side}`,
        `IPS ${side}`,
        value === null ? null : String(value),
        source,
        `cheville ${cheville ?? '—'} mmHg ÷ pression brachiale la plus élevée (${Math.max(
          report.mi_pression_bras_droit ?? 0,
          report.mi_pression_bras_gauche ?? 0,
        )} mmHg)`,
      ),
    )
  }

  if (report.aorte_diametre !== '') {
    rows.push(
      summaryRow(
        'aorte-band',
        "Qualification du diamètre de l'aorte",
        report.aorte_band === '' ? null : report.aorte_band,
        report.aorte_band_source,
        `diamètre saisi : ${report.aorte_diametre}`,
      ),
    )
  }

  for (const side of MI_SIDES) {
    for (const artery of MI_ARTERY_KEYS) {
      const entry = report.arteres[side]?.[artery]
      if (!entry || entry.spectre === '') continue
      rows.push(
        summaryRow(
          `flux-${side}-${artery}`,
          `Flux — ${MI_ARTERY_LABELS[artery]}, ${MI_SIDE_LABELS[side].toLowerCase()}`,
          entry.flux === '' ? null : entry.flux,
          entry.flux_source,
          `spectre ${entry.spectre}`,
        ),
      )
    }
  }

  return rows
}
