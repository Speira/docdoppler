import { afterEach, describe, expect, it, vi } from 'vitest'
import { ReportBuilderHelper, arteresPayload } from './ReportBuilderHelper'
import { ApiError } from '#/services/api-error'
import { reportApiErrorLabels, reportService } from '#/services/report-service'
import type { PdfContext, ReportRecord } from '#/services/report-service'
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

// Fake identities throughout.
const CONTEXT: PdfContext = {
  patient: { last_name: 'Quetzalcoatl', first_name: 'Zébulon', dob: '1931-07-09', sex: 'M' },
  risk_factors: {
    diabetes: 1,
    hypertension: 0,
    cholesterol: 0,
    obesity: 0,
    vertigo: 0,
    carotid_bruit: 0,
    avc: 0,
    smoking: 1,
  },
  settings: {
    doctor_name: 'Dr Fictif',
    professional_membership: 'Société fictive',
    rpps_number: '10000000001',
    adeli_number: '',
    address: '1 rue Imaginaire',
    mindray_service_date: '2020-05-06',
    mindray_characteristics: 'un échographe de démonstration',
    print_reference_notes: 1,
  },
}

describe('saving a draft: the revision travels with it', () => {
  const values = getReportBuilderDefaultValues('2026-08-13', 'Dr Test')
  afterEach(() => vi.restoreAllMocks())

  it('creates on the first save, without any revision', async () => {
    const create = vi.spyOn(reportService, 'createReport').mockResolvedValue({} as ReportRecord)
    const update = vi.spyOn(reportService, 'updateDraft')
    await ReportBuilderHelper.saveDraft(7, null, values)
    expect(create).toHaveBeenCalledWith(7, ReportBuilderHelper.payloadFor(values))
    expect(update).not.toHaveBeenCalled()
  })

  it('replaces a draft from the revision this screen last received', async () => {
    const update = vi.spyOn(reportService, 'updateDraft').mockResolvedValue({} as ReportRecord)
    await ReportBuilderHelper.saveDraft(7, { id: 12, revision: 4 }, values)
    expect(update).toHaveBeenCalledWith(12, ReportBuilderHelper.payloadFor(values), 4)
  })

  it('puts the revision in the PUT body, next to the content', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(JSON.stringify({ id: 12, revision: 5 }), { status: 200 }))
    await reportService.updateDraft(12, ReportBuilderHelper.payloadFor(values), 4)
    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toContain('/reports/12')
    expect(init?.method).toBe('PUT')
    expect(JSON.parse(String(init?.body))).toMatchObject({ doctor_name: 'Dr Test', revision: 4 })
  })

  it('recognises a save refused because the draft changed elsewhere — and nothing else', () => {
    expect(ReportBuilderHelper.isChangedElsewhere(new ApiError('REPORT_CHANGED'))).toBe(true)
    expect(ReportBuilderHelper.isChangedElsewhere(new ApiError('REPORT_ALREADY_VALIDATED'))).toBe(false)
    expect(ReportBuilderHelper.isChangedElsewhere(new Error('REPORT_CHANGED'))).toBe(false)
    expect(reportApiErrorLabels.REPORT_CHANGED).toContain('modifiés entre-temps')
    expect(reportApiErrorLabels.REPORT_INPUTS_DIGEST_REQUIRED).toBeTruthy()
  })
})

describe('validating: the approval names the revision and the inputs digest', () => {
  afterEach(() => vi.restoreAllMocks())

  it('sends both, as received with the draft', async () => {
    const validate = vi.spyOn(reportService, 'validateReport').mockResolvedValue({} as ReportRecord)
    await ReportBuilderHelper.validate({ id: 12, revision: 4, inputs_digest: 'a'.repeat(64) })
    expect(validate).toHaveBeenCalledWith(12, { revision: 4, inputs_digest: 'a'.repeat(64) })
  })

  it('sends nothing when the draft came without a digest', async () => {
    const validate = vi.spyOn(reportService, 'validateReport')
    await expect(ReportBuilderHelper.validate({ id: 12, revision: 4 })).rejects.toMatchObject({
      code: 'REPORT_INPUTS_DIGEST_REQUIRED',
    })
    expect(validate).not.toHaveBeenCalled()
  })

  it('posts exactly { revision, inputs_digest }', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(JSON.stringify({ id: 12 }), { status: 200 }))
    await reportService.validateReport(12, { revision: 4, inputs_digest: 'b'.repeat(64) })
    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toContain('/reports/12/validate')
    expect(JSON.parse(String(init?.body))).toEqual({ revision: 4, inputs_digest: 'b'.repeat(64) })
  })
})

describe('what the PDF takes from the patient file and the settings', () => {
  it('detects a change in any of it, whatever the key order', () => {
    const same: PdfContext = {
      settings: { ...CONTEXT.settings },
      risk_factors: Object.fromEntries(
        Object.entries(CONTEXT.risk_factors).reverse(),
      ) as PdfContext['risk_factors'],
      patient: { sex: 'M', dob: '1931-07-09', first_name: 'Zébulon', last_name: 'Quetzalcoatl' },
    }
    expect(ReportBuilderHelper.contextChanged(CONTEXT, same)).toBe(false)
    const variants: PdfContext[] = [
      { ...CONTEXT, patient: { ...CONTEXT.patient, last_name: 'Renommé' } },
      { ...CONTEXT, patient: { ...CONTEXT.patient, dob: '1931-07-10' } },
      { ...CONTEXT, risk_factors: { ...CONTEXT.risk_factors, avc: 1 } },
      { ...CONTEXT, settings: { ...CONTEXT.settings, address: 'Ailleurs' } },
      { ...CONTEXT, settings: { ...CONTEXT.settings, print_reference_notes: 0 } },
    ]
    for (const variant of variants) {
      expect(ReportBuilderHelper.contextChanged(CONTEXT, variant)).toBe(true)
    }
  })

  it('has nothing to compare on a first save', () => {
    expect(ReportBuilderHelper.contextChanged(undefined, CONTEXT)).toBe(false)
    expect(ReportBuilderHelper.contextChanged(CONTEXT, null)).toBe(false)
  })

  it('words it for the validation dialog', () => {
    expect(ReportBuilderHelper.contextLines(CONTEXT)).toEqual({
      identity: 'QUETZALCOATL Zébulon, né(e) le 09/07/1931, de sexe masculin',
      riskFactors: 'Diabète, Tabagisme',
      letterhead: [
        'Dr Fictif',
        'Société fictive',
        'RPPS : 10000000001',
        'Adresse : 1 rue Imaginaire',
      ],
      machine: 'un échographe de démonstration, mis en service le 06/05/2020',
    })
    const bare = ReportBuilderHelper.contextLines({
      patient: { ...CONTEXT.patient, sex: 'O' },
      risk_factors: Object.fromEntries(
        Object.keys(CONTEXT.risk_factors).map((key) => [key, 0]),
      ) as PdfContext['risk_factors'],
      settings: {
        ...CONTEXT.settings,
        doctor_name: '',
        professional_membership: '',
        rpps_number: '',
        address: '',
        mindray_service_date: '',
        mindray_characteristics: '',
      },
    })
    expect(bare.identity).toContain('de sexe non précisé')
    expect(bare).toMatchObject({ riskFactors: null, letterhead: [], machine: null })
  })
})
