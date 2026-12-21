import { describe, expect, it } from 'vitest'
import { ReportBuilderHelper, arteresPayload } from './ReportBuilderHelper'
import type { ReportRecord } from '#/services/report-service'
import { getReportBuilderDefaultValues } from './consts'

describe('arteresPayload', () => {
  it('sends a filled AFC with its vsm and spectre', () => {
    const values = {
      ...getReportBuilderDefaultValues('2026-08-13', 'Dr Martin'),
      mi_droite_afc_spectre: 'triphasique',
      mi_droite_afc_vsm: '85',
    }
    expect(arteresPayload(values).droite.afc).toEqual({
      vsm: 85,
      spectre: 'triphasique',
    })
  })

  it('omits an artery the doctor left untouched', () => {
    const values = getReportBuilderDefaultValues('2026-08-13', 'Dr Martin')
    expect(arteresPayload(values)).toEqual({})
  })

  it('never sends a vsm for a non-AFC artery', () => {
    const values = {
      ...getReportBuilderDefaultValues('2026-08-13', 'Dr Martin'),
      mi_gauche_poplitee_spectre: 'monophasique',
    }
    expect(arteresPayload(values).gauche.poplitee).toEqual({
      vsm: null,
      spectre: 'monophasique',
    })
  })
})

describe('derived values in the payload', () => {
  const base = getReportBuilderDefaultValues('2026-08-13', 'Dr Test')

  it('sends no source for values left as calculated: the server computes them', () => {
    const payload = ReportBuilderHelper.payloadFor({
      ...base,
      aorte_diametre: '27',
      mi_pression_cheville_droite: '120',
      mi_pression_bras_droit: '130',
      mi_pression_bras_gauche: '140',
      mi_droite_afc_spectre: 'triphasique',
    })
    expect(payload.aorte_abdominale).toEqual({ diametre: '27', findings_text: '' })
    expect(payload.membres_inferieurs).not.toHaveProperty('ips_droit_source')
    expect(payload.membres_inferieurs).not.toHaveProperty('ips_gauche_source')
    expect(payload.membres_inferieurs?.arteres?.droite.afc).toEqual({
      vsm: null,
      spectre: 'triphasique',
    })
  })

  it('sends what the doctor typed with source "entered", cleared values included', () => {
    const payload = ReportBuilderHelper.payloadFor({
      ...base,
      aorte_diametre: '27',
      aorte_band_source: 'entered',
      aorte_band_entered: ' Ectasie débutante ',
      mi_ips_droit_source: 'entered',
      mi_ips_droit_entered: '0.7',
      mi_ips_gauche_source: 'entered',
      mi_ips_gauche_entered: '',
      mi_gauche_afs_spectre: 'monophasique',
      mi_gauche_afs_flux_source: 'entered',
      mi_gauche_afs_flux_entered: '',
    })
    expect(payload.aorte_abdominale).toMatchObject({
      band_source: 'entered',
      band: 'Ectasie débutante',
    })
    expect(payload.membres_inferieurs).toMatchObject({
      ips_droit_source: 'entered',
      ips_droit: 0.7,
      ips_gauche_source: 'entered',
      ips_gauche: null,
    })
    expect(payload.membres_inferieurs?.arteres?.gauche.afs).toEqual({
      vsm: null,
      spectre: 'monophasique',
      flux_source: 'entered',
      flux: '',
    })
  })

  it('drops a band without a diameter and a Flux without a spectre', () => {
    const payload = ReportBuilderHelper.payloadFor({
      ...base,
      aorte_band_source: 'entered',
      aorte_band_entered: 'Normal',
      mi_droite_afc_vsm: '80',
      mi_droite_afc_flux_source: 'entered',
      mi_droite_afc_flux_entered: 'laminaire',
    })
    expect(payload.aorte_abdominale).toEqual({ diametre: '', findings_text: '' })
    expect(payload.membres_inferieurs?.arteres?.droite.afc).toEqual({ vsm: 80, spectre: '' })
  })
})

describe('valuesFromReport', () => {
  const saved: ReportRecord = {
    id: 5,
    patient_id: 1,
    doctor_name: 'Dr Test',
    exam_date: '2026-08-13',
    correspondant_dossier: 'Dr Correspondant',
    indication: 'Bilan',
    tsa_imt_droit: 0.62,
    tsa_imt_gauche: null,
    tsa_aci_acc_ratio_droit: null,
    tsa_aci_acc_ratio_gauche: 0.9,
    tsa_findings_text: 'Plaque',
    aorte_diametre: '27',
    aorte_anevrisme: 0,
    aorte_anevrisme_diametre_mm: null,
    aorte_findings_text: '',
    mi_pression_cheville_droite: 120,
    mi_pression_cheville_gauche: null,
    mi_pression_bras_droit: 130,
    mi_pression_bras_gauche: 140,
    mi_ips_droit: 0.86,
    mi_ips_gauche: 0.7,
    mi_findings_text: '',
    arteres: {
      droite: {
        afc: { vsm: 90, spectre: 'triphasique', flux: 'laminaire', flux_source: 'computed' },
      },
      gauche: {
        afs: { vsm: null, spectre: 'monophasique', flux: 'turbulent', flux_source: 'entered' },
      },
    },
    conclusion: 'Conclusion fictive',
    created_at: '2026-08-13 08:00:00',
    status: 'draft',
    validated_at: null,
    validated_by_user_id: null,
    validated_by_name: null,
    updated_at: '2026-08-13 08:05:00',
    revision: 3,
    mi_ips_droit_source: 'computed',
    mi_ips_gauche_source: 'entered',
    aorte_band: 'Ectasie débutante',
    aorte_band_source: 'entered',
  }

  it('reopens a draft with every field, keeping which values the doctor entered', () => {
    const values = ReportBuilderHelper.valuesFromReport(saved)
    expect(values).toMatchObject({
      doctor_name: 'Dr Test',
      correspondant_dossier: 'Dr Correspondant',
      tsa_imt_droit: '0.62',
      tsa_imt_gauche: '',
      aorte_diametre: '27',
      aorte_band_source: 'entered',
      aorte_band_entered: 'Ectasie débutante',
      mi_pression_cheville_droite: '120',
      // A calculated value is not copied into the "entered" box.
      mi_ips_droit_source: 'computed',
      mi_ips_droit_entered: '',
      mi_ips_gauche_source: 'entered',
      mi_ips_gauche_entered: '0.7',
      mi_droite_afc_spectre: 'triphasique',
      mi_droite_afc_vsm: '90',
      mi_droite_afc_flux_source: 'computed',
      mi_droite_afc_flux_entered: '',
      mi_gauche_afs_flux_source: 'entered',
      mi_gauche_afs_flux_entered: 'turbulent',
      conclusion: 'Conclusion fictive',
    })
  })

  it('round-trips: saving a reopened draft unchanged sends the same content', () => {
    const payload = ReportBuilderHelper.payloadFor(ReportBuilderHelper.valuesFromReport(saved))
    expect(payload).toMatchObject({
      doctor_name: 'Dr Test',
      aorte_abdominale: { diametre: '27', band_source: 'entered', band: 'Ectasie débutante' },
      membres_inferieurs: {
        pression_cheville_droite: 120,
        ips_gauche_source: 'entered',
        ips_gauche: 0.7,
        arteres: {
          droite: { afc: { vsm: 90, spectre: 'triphasique' } },
          gauche: {
            afs: { vsm: null, spectre: 'monophasique', flux_source: 'entered', flux: 'turbulent' },
          },
        },
      },
    })
    expect(payload.membres_inferieurs).not.toHaveProperty('ips_droit_source')
  })
})
