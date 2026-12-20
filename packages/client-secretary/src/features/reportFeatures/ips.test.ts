import { describe, expect, it } from 'vitest'
import {
  computeIpsPreview,
  isPressureAboveZero,
  isPressureOutOfRange,
  isPressureWithinMax,
} from './ips'

describe('isPressureOutOfRange', () => {
  it('flags a value below 60', () => {
    expect(isPressureOutOfRange('59')).toBe(true)
  })

  it('flags a value above 300', () => {
    expect(isPressureOutOfRange('301')).toBe(true)
  })

  it('does not flag a value within range', () => {
    expect(isPressureOutOfRange('120')).toBe(false)
  })

  it('does not flag the boundary values themselves', () => {
    expect(isPressureOutOfRange('60')).toBe(false)
    expect(isPressureOutOfRange('300')).toBe(false)
  })

  it('does not flag an empty or non-numeric value', () => {
    expect(isPressureOutOfRange('')).toBe(false)
    expect(isPressureOutOfRange('abc')).toBe(false)
  })
})

describe('pressure hard bounds', () => {
  it('requires a value above zero', () => {
    expect(isPressureAboveZero('120')).toBe(true)
    expect(isPressureAboveZero('0.5')).toBe(true)
    expect(isPressureAboveZero('0')).toBe(false)
    expect(isPressureAboveZero('-120')).toBe(false)
  })

  it('caps the value at 400 mmHg', () => {
    expect(isPressureWithinMax('400')).toBe(true)
    expect(isPressureWithinMax('400.5')).toBe(false)
    expect(isPressureWithinMax('100000')).toBe(false)
    expect(isPressureWithinMax('Infinity')).toBe(false)
  })

  it('leaves an empty field alone: a pressure is optional', () => {
    expect(isPressureAboveZero('')).toBe(true)
    expect(isPressureWithinMax('  ')).toBe(true)
  })
})

describe('computeIpsPreview', () => {
  it('divides the ankle pressure by the higher arm pressure', () => {
    expect(computeIpsPreview('120', '130', '140')).toBe(0.86)
    expect(computeIpsPreview('130', '140', '130')).toBe(0.93)
  })

  it('is null while a pressure is missing', () => {
    expect(computeIpsPreview('', '130', '140')).toBeNull()
    expect(computeIpsPreview('120', '', '140')).toBeNull()
    expect(computeIpsPreview('120', '130', '')).toBeNull()
  })

  it('is null rather than Infinity or NaN for zero or negative pressures', () => {
    expect(computeIpsPreview('120', '0', '0')).toBeNull()
    expect(computeIpsPreview('0', '0', '0')).toBeNull()
    expect(computeIpsPreview('120', '0', '140')).toBeNull()
    expect(computeIpsPreview('0', '130', '140')).toBeNull()
    expect(computeIpsPreview('120', '-130', '-140')).toBeNull()
    expect(computeIpsPreview('Infinity', 'Infinity', '140')).toBeNull()
  })
})
