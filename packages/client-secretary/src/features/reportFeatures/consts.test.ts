import { describe, expect, it } from 'vitest'
import { getReportBuilderDefaultValues, reportBuilderFormSchema } from './consts'

describe('report builder artery fields', () => {
  it('defaults every artery field to an empty string', () => {
    const values = getReportBuilderDefaultValues('2026-08-13', 'Dr Martin')
    expect(values.mi_droite_afc_spectre).toBe('')
    expect(values.mi_droite_afc_vsm).toBe('')
    expect(values.mi_gauche_fibulaire_spectre).toBe('')
  })

  it('accepts a valid spectre and an empty one', () => {
    const base = getReportBuilderDefaultValues('2026-08-13', 'Dr Martin')
    expect(
      reportBuilderFormSchema.safeParse({
        ...base,
        mi_droite_afc_spectre: 'triphasique',
      }).success,
    ).toBe(true)
    expect(reportBuilderFormSchema.safeParse(base).success).toBe(true)
  })

  it('rejects a spectre outside the allowed set', () => {
    const base = getReportBuilderDefaultValues('2026-08-13', 'Dr Martin')
    expect(
      reportBuilderFormSchema.safeParse({
        ...base,
        mi_droite_afc_spectre: 'bruit',
      }).success,
    ).toBe(false)
  })

  it('rejects a non-numeric vsm', () => {
    const base = getReportBuilderDefaultValues('2026-08-13', 'Dr Martin')
    expect(
      reportBuilderFormSchema.safeParse({ ...base, mi_droite_afc_vsm: 'abc' }).success,
    ).toBe(false)
  })
})

describe('report builder pressure fields', () => {
  const base = getReportBuilderDefaultValues('2026-08-13', 'Dr Martin')
  const PRESSURE_FIELDS = [
    'mi_pression_cheville_droite',
    'mi_pression_cheville_gauche',
    'mi_pression_bras_droit',
    'mi_pression_bras_gauche',
  ] as const

  function messagesFor(field: (typeof PRESSURE_FIELDS)[number], value: string) {
    const result = reportBuilderFormSchema.safeParse({ ...base, [field]: value })
    return result.success ? [] : result.error.issues.map((issue) => issue.message)
  }

  it.each(PRESSURE_FIELDS)('accepts an empty or in-range %s', (field) => {
    for (const value of ['', '120', '0.5', '400', '45', '350']) {
      expect(messagesFor(field, value), value).toEqual([])
    }
  })

  it.each(PRESSURE_FIELDS)('refuses zero and negative values for %s', (field) => {
    for (const value of ['0', '-1', '-120']) {
      expect(messagesFor(field, value), value).toEqual([
        'La pression doit être supérieure à 0 mmHg.',
      ])
    }
  })

  it.each(PRESSURE_FIELDS)('refuses a value above 400 mmHg for %s', (field) => {
    for (const value of ['400.1', '401', '100000']) {
      expect(messagesFor(field, value), value).toEqual([
        'La pression ne peut pas dépasser 400 mmHg.',
      ])
    }
  })

  it.each(PRESSURE_FIELDS)('refuses a non-numeric %s', (field) => {
    expect(messagesFor(field, 'abc')).toEqual(['Doit être un nombre.'])
  })

  it('does not apply the pressure bounds to other numeric fields', () => {
    expect(
      reportBuilderFormSchema.safeParse({ ...base, tsa_imt_droit: '0' }).success,
    ).toBe(true)
  })
})
