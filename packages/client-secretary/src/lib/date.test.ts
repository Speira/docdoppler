import { describe, expect, it } from 'vitest'
import { formatDateFR, formatUtcTimestampFR } from './date'

describe('formatDateFR', () => {
  it('formats an ISO date as DD/MM/YYYY using the fr-FR locale', () => {
    expect(formatDateFR('1985-03-12')).toBe('12/03/1985')
  })

  it('pads single-digit day and month', () => {
    expect(formatDateFR('2026-01-05')).toBe('05/01/2026')
  })
})

describe('formatUtcTimestampFR', () => {
  it('shows a UTC database timestamp as local date and time', () => {
    expect(formatUtcTimestampFR('2026-12-21 17:45:10', 'Europe/Paris')).toBe(
      '21/12/2026 18:45',
    )
  })

  it('moves to the next day when local time has passed midnight', () => {
    expect(formatUtcTimestampFR('2026-06-30 22:30:00', 'Europe/Paris')).toBe(
      '01/07/2026 00:30',
    )
  })

  it('returns the raw value rather than "Invalid Date"', () => {
    expect(formatUtcTimestampFR('pas une date')).toBe('pas une date')
  })
})
