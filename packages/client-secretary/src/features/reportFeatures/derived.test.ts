import { describe, expect, it } from 'vitest'

import {
  derivedSummary,
  differsFromProposal,
  proposedAorteBand,
  proposedFlux,
  switchesFrom,
} from './derived'
import type { ReportRecord } from '#/services/report-service'
import type { ClinicSettingsRecord } from '#/services/settings-service'

function report(overrides: Partial<ReportRecord> = {}): ReportRecord {
  return {
    id: 1,
    patient_id: 1,
    doctor_name: 'Dr Test',
    exam_date: '2026-08-13',
    correspondant_dossier: '',
    indication: '',
    tsa_imt_droit: null,
    tsa_imt_gauche: null,
    tsa_aci_acc_ratio_droit: null,
    tsa_aci_acc_ratio_gauche: null,
    tsa_findings_text: '',
    aorte_diametre: '',
    aorte_anevrisme: 0,
    aorte_anevrisme_diametre_mm: null,
    aorte_findings_text: '',
    mi_pression_cheville_droite: null,
    mi_pression_cheville_gauche: null,
    mi_pression_bras_droit: null,
    mi_pression_bras_gauche: null,
    mi_ips_droit: null,
    mi_ips_gauche: null,
    mi_findings_text: '',
    arteres: {},
    conclusion: '',
    created_at: '2026-08-13 08:00:00',
    status: 'draft',
    validated_at: null,
    validated_by_user_id: null,
    validated_by_name: null,
    updated_at: '2026-08-13 08:00:00',
    revision: 1,
    mi_ips_droit_source: 'computed',
    mi_ips_gauche_source: 'computed',
    aorte_band: '',
    aorte_band_source: 'computed',
    ...overrides,
  }
}

describe('live proposals', () => {
  it('proposes the aorta band only for a diameter, and only when switched on', () => {
    expect(proposedAorteBand('22', true)).toBe('Normal')
    expect(proposedAorteBand('27', true)).toBe('Ectasie')
    expect(proposedAorteBand('34', true)).toBe('Anévrisme')
    expect(proposedAorteBand('', true)).toBeNull()
    expect(proposedAorteBand('34', false)).toBeNull()
  })

  it('proposes the Flux clause from the spectre, and only when switched on', () => {
    expect(proposedFlux('triphasique', true)).toBe('laminaire')
    expect(proposedFlux('monophasique', true)).toBe('amortie')
    expect(proposedFlux('diphasique', true)).toBeNull()
    expect(proposedFlux('', true)).toBeNull()
    expect(proposedFlux('triphasique', false)).toBeNull()
  })

  it('reads the three clinic switches', () => {
    expect(
      switchesFrom({
        propose_aorte_band: 1,
        propose_flux: 0,
        print_reference_notes: 1,
      } as ClinicSettingsRecord),
    ).toEqual({ proposeAorteBand: true, proposeFlux: false, printReferenceNotes: true })
  })
})

describe('differsFromProposal', () => {
  it('compares labels as text', () => {
    expect(differsFromProposal('Ectasie', 'Ectasie')).toBe(false)
    expect(differsFromProposal(' Ectasie ', 'Ectasie')).toBe(false)
    expect(differsFromProposal('Ectasie débutante', 'Ectasie')).toBe(true)
    expect(differsFromProposal('', 'Ectasie')).toBe(true)
  })

  it('compares an IPS as a number', () => {
    expect(differsFromProposal('0.90', '0.9', true)).toBe(false)
    expect(differsFromProposal('0.7', '0.86', true)).toBe(true)
    expect(differsFromProposal('', '0.86', true)).toBe(true)
  })

  it('with nothing proposed, only a typed value differs', () => {
    expect(differsFromProposal('', null)).toBe(false)
    expect(differsFromProposal('turbulent', null)).toBe(true)
  })
})

describe('derivedSummary', () => {
  it('is empty for a report with no derived value', () => {
    expect(derivedSummary(report())).toEqual([])
  })

  it('lists each derived value with its source and what it was computed from', () => {
    const rows = derivedSummary(
      report({
        aorte_diametre: '27',
        aorte_band: 'Ectasie débutante',
        aorte_band_source: 'entered',
        mi_pression_cheville_droite: 120,
        mi_pression_bras_droit: 130,
        mi_pression_bras_gauche: 140,
        mi_ips_droit: 0.86,
        arteres: {
          droite: {
            afc: { vsm: 90, spectre: 'triphasique', flux: 'laminaire', flux_source: 'computed' },
            afs: { vsm: null, spectre: 'diphasique', flux: '', flux_source: 'computed' },
          },
          gauche: {
            // VSM only: no spectre, so no Flux line.
            afc: { vsm: 80, spectre: '', flux: '', flux_source: 'computed' },
          },
        },
      }),
    )
    expect(rows.map((row) => [row.key, row.value, row.source])).toEqual([
      ['ips-droit', '0.86', 'computed'],
      ['aorte-band', 'Ectasie débutante', 'entered'],
      ['flux-droite-afc', 'laminaire', 'computed'],
      ['flux-droite-afs', null, 'computed'],
    ])
    expect(rows[0].origin).toBe(
      'cheville 120 mmHg ÷ pression brachiale la plus élevée (140 mmHg)',
    )
    expect(rows[2].label).toBe('Flux — Artère fémorale commune (AFC), droite')
  })

  it('keeps an IPS the doctor cleared, so the dialog says nothing will be printed', () => {
    const rows = derivedSummary(report({ mi_ips_gauche: null, mi_ips_gauche_source: 'entered' }))
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ key: 'ips-gauche', value: null, source: 'entered' })
  })
})
