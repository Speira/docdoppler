export function parseOptionalNumber(raw: string): number | null {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return null
  const value = Number(trimmed)
  return Number.isNaN(value) ? null : value
}

// Hard bounds for a systolic pressure (mmHg), mirrored from the API's
// validation (`PRESSURE_MAX_MMHG` in api-gateway's validation/reports.ts): a
// value outside them is refused, because no IPS can be computed from it.
export const PRESSURE_MAX_MMHG = 400

export function isPressureAboveZero(raw: string): boolean {
  const value = parseOptionalNumber(raw)
  return value === null || value > 0
}

export function isPressureWithinMax(raw: string): boolean {
  const value = parseOptionalNumber(raw)
  return value === null || value <= PRESSURE_MAX_MMHG
}

// Sanity range for a raw systolic pressure input (mmHg) — not a clinical
// threshold, just a "this looks like a typo" nudge inside the hard bounds
// above, and never blocking. Doesn't apply to, and says nothing about, the
// calculated IPS ratio.
const PLAUSIBLE_PRESSURE_MIN = 60
const PLAUSIBLE_PRESSURE_MAX = 300

export function isPressureOutOfRange(raw: string): boolean {
  const value = parseOptionalNumber(raw)
  if (value === null) return false
  return value < PLAUSIBLE_PRESSURE_MIN || value > PLAUSIBLE_PRESSURE_MAX
}

// Live preview only — mirrors the server-side formula in
// packages/api-gateway/src/db/reports.ts so the doctor sees the ratio as he
// types, but the stored value is always the one the server computes.
export function computeIpsPreview(
  chevilleRaw: string,
  brasDroitRaw: string,
  brasGaucheRaw: string,
): number | null {
  const cheville = parseOptionalNumber(chevilleRaw)
  const brasDroit = parseOptionalNumber(brasDroitRaw)
  const brasGauche = parseOptionalNumber(brasGaucheRaw)
  if (cheville === null || brasDroit === null || brasGauche === null)
    return null
  // Same guard as the server: no ratio from a zero, negative or non-finite
  // pressure — the preview shows "—" rather than Infinity or NaN.
  const isUsable = (value: number) => Number.isFinite(value) && value > 0
  if (!isUsable(cheville) || !isUsable(brasDroit) || !isUsable(brasGauche))
    return null
  const ips =
    Math.round((cheville / Math.max(brasDroit, brasGauche)) * 100) / 100
  return Number.isFinite(ips) ? ips : null
}
