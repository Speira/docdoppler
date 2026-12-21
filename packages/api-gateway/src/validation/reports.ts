import { isValidIsoDate } from "./patients.js";
import type { CreateReportInput } from "../db/reports.js";
import {
  MI_ARTERY_KEYS,
  MI_SIDES,
  SPECTRE_OPTIONS,
  DERIVED_LABEL_MAX_LENGTH,
  isValueSource,
  type MiArteryKey,
  type MiSide,
  type Spectre,
  type ValueSource,
} from "@speira-docdoppler/shared-labels";
import type { ArteriesInputBySide } from "../db/arteries.js";
import { isInputsDigest } from "../pdf/report-inputs.js";

export type ReportValidationErrorCode =
  | "DOCTOR_NAME_REQUIRED"
  | "EXAM_DATE_REQUIRED"
  | "EXAM_DATE_INVALID"
  | "REPORT_FIELD_INVALID"
  | "PRESSURE_OUT_OF_RANGE"
  | "REPORT_PAGINATION_INVALID"
  | "REPORT_REVISION_REQUIRED"
  | "REPORT_INPUTS_DIGEST_REQUIRED";

export type ReportValidationResult<T> =
  | { valid: true; data: T }
  | { valid: false; error: ReportValidationErrorCode };

function optionalString(value: unknown): string | typeof INVALID {
  if (value === undefined) return "";
  if (typeof value !== "string") return INVALID;
  return value;
}

function optionalNumber(value: unknown): number | null | typeof INVALID {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || Number.isNaN(value)) return INVALID;
  return value;
}

/**
 * Upper bound for a systolic pressure, in mmHg. Not a clinical threshold: it
 * only rejects values no cuff can read (typos, unit mix-ups), so the IPS is
 * never computed from nonsense. The form's 60–300 "looks like a typo" warning
 * is a separate, non-blocking nudge inside this range.
 */
export const PRESSURE_MAX_MMHG = 400;

const OUT_OF_RANGE = Symbol("out-of-range");

// A provided pressure must be a finite number, > 0 and <= PRESSURE_MAX_MMHG.
// 0 is refused rather than read as "not measured": leave the field empty for
// that. Non-finite covers `1e999`, which JSON.parse turns into Infinity.
function optionalPressure(
  value: unknown,
): number | null | typeof INVALID | typeof OUT_OF_RANGE {
  const parsed = optionalNumber(value);
  if (parsed === null || parsed === INVALID) return parsed;
  if (!Number.isFinite(parsed) || parsed <= 0 || parsed > PRESSURE_MAX_MMHG) {
    return OUT_OF_RANGE;
  }
  return parsed;
}

function optionalBoolean(value: unknown): boolean | typeof INVALID {
  if (value === undefined) return false;
  if (typeof value !== "boolean") return INVALID;
  return value;
}

const INVALID = Symbol("invalid");

function optionalSpectre(value: unknown): Spectre | "" | typeof INVALID {
  if (value === undefined || value === null || value === "") return "";
  if (typeof value !== "string") return INVALID;
  return (SPECTRE_OPTIONS as readonly string[]).includes(value)
    ? (value as Spectre)
    : INVALID;
}

// Where a derived value comes from. Absent = computed, which is what every
// payload meant before the field existed.
function optionalSource(value: unknown): ValueSource | undefined | typeof INVALID {
  if (value === undefined || value === null) return undefined;
  return isValueSource(value) ? value : INVALID;
}

// A label the doctor types in place of a derived one (aorta band, Flux): one
// short line. "" clears the label.
function optionalLabel(value: unknown): string | typeof INVALID {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") return INVALID;
  if (value.trim().length > DERIVED_LABEL_MAX_LENGTH || /[\r\n]/.test(value)) return INVALID;
  return value;
}

/**
 * Upper bound for an IPS the doctor types instead of the computed one. Like
 * PRESSURE_MAX_MMHG this is not a clinical threshold — it only refuses a value
 * that cannot be a ratio of two pressures (a pressure typed in the IPS box).
 */
export const IPS_ENTERED_MAX = 10;

function optionalEnteredIps(value: unknown): number | null | typeof INVALID {
  const parsed = optionalNumber(value);
  if (parsed === null || parsed === INVALID) return parsed;
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > IPS_ENTERED_MAX) return INVALID;
  return parsed;
}

function validateArteries(value: unknown): ArteriesInputBySide | typeof INVALID {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) return INVALID;
  const bySideInput = value as Record<string, unknown>;
  const arteres: ArteriesInputBySide = {};

  for (const sideKey of Object.keys(bySideInput)) {
    if (!(MI_SIDES as readonly string[]).includes(sideKey)) return INVALID;
    const side = sideKey as MiSide;
    const sideValue = bySideInput[sideKey];
    if (Array.isArray(sideValue)) return INVALID;
    const arteriesInput = (sideValue ?? {}) as Record<string, unknown>;
    if (typeof arteriesInput !== "object") return INVALID;

    for (const arteryKey of Object.keys(arteriesInput)) {
      if (!(MI_ARTERY_KEYS as readonly string[]).includes(arteryKey)) return INVALID;
      const artery = arteryKey as MiArteryKey;
      const entryValue = arteriesInput[arteryKey];
      if (Array.isArray(entryValue)) return INVALID;
      const entry = (entryValue ?? {}) as Record<string, unknown>;
      if (typeof entry !== "object") return INVALID;

      const vsm = optionalNumber(entry.vsm);
      const spectre = optionalSpectre(entry.spectre);
      const fluxSource = optionalSource(entry.flux_source);
      const flux = optionalLabel(entry.flux);
      if (
        vsm === INVALID ||
        spectre === INVALID ||
        fluxSource === INVALID ||
        flux === INVALID
      ) {
        return INVALID;
      }

      (arteres[side] ??= {})[artery] =
        fluxSource === "entered"
          ? { vsm, spectre, flux_source: "entered", flux }
          : { vsm, spectre };
    }
  }
  return arteres;
}

export function validateCreateReport(
  body: unknown,
): ReportValidationResult<CreateReportInput> {
  const b = (body ?? {}) as Record<string, unknown>;

  if (typeof b.doctor_name !== "string" || b.doctor_name.trim().length === 0) {
    return { valid: false, error: "DOCTOR_NAME_REQUIRED" };
  }
  if (typeof b.exam_date !== "string" || b.exam_date.trim().length === 0) {
    return { valid: false, error: "EXAM_DATE_REQUIRED" };
  }
  if (!isValidIsoDate(b.exam_date)) {
    return { valid: false, error: "EXAM_DATE_INVALID" };
  }

  const tsa = (b.tsa ?? {}) as Record<string, unknown>;
  const aorte = (b.aorte_abdominale ?? {}) as Record<string, unknown>;
  const mi = (b.membres_inferieurs ?? {}) as Record<string, unknown>;

  const fields = {
    correspondant_dossier: optionalString(b.correspondant_dossier),
    indication: optionalString(b.indication),
    tsa_imt_droit: optionalNumber(tsa.imt_droit),
    tsa_imt_gauche: optionalNumber(tsa.imt_gauche),
    tsa_aci_acc_ratio_droit: optionalNumber(tsa.aci_acc_ratio_droit),
    tsa_aci_acc_ratio_gauche: optionalNumber(tsa.aci_acc_ratio_gauche),
    tsa_findings_text: optionalString(tsa.findings_text),
    aorte_diametre: optionalString(aorte.diametre),
    aorte_anevrisme: optionalBoolean(aorte.anevrisme),
    aorte_anevrisme_diametre_mm: optionalNumber(aorte.anevrisme_diametre_mm),
    aorte_findings_text: optionalString(aorte.findings_text),
    aorte_band_source: optionalSource(aorte.band_source),
    aorte_band_entered: optionalLabel(aorte.band),
    mi_pression_cheville_droite: optionalPressure(mi.pression_cheville_droite),
    mi_pression_cheville_gauche: optionalPressure(mi.pression_cheville_gauche),
    mi_pression_bras_droit: optionalPressure(mi.pression_bras_droit),
    mi_pression_bras_gauche: optionalPressure(mi.pression_bras_gauche),
    mi_ips_droit_source: optionalSource(mi.ips_droit_source),
    mi_ips_droit_entered: optionalEnteredIps(mi.ips_droit),
    mi_ips_gauche_source: optionalSource(mi.ips_gauche_source),
    mi_ips_gauche_entered: optionalEnteredIps(mi.ips_gauche),
    mi_findings_text: optionalString(mi.findings_text),
    mi_arteres: validateArteries(mi.arteres),
    conclusion: optionalString(b.conclusion),
  };

  for (const value of Object.values(fields)) {
    if (value === INVALID) {
      return { valid: false, error: "REPORT_FIELD_INVALID" };
    }
  }
  // Wrong type first (above), then out of range: a malformed payload is the
  // more basic failure and keeps its existing code.
  for (const value of Object.values(fields)) {
    if (value === OUT_OF_RANGE) {
      return { valid: false, error: "PRESSURE_OUT_OF_RANGE" };
    }
  }

  return {
    valid: true,
    data: {
      doctor_name: b.doctor_name.trim(),
      exam_date: b.exam_date,
      ...fields,
    } as unknown as CreateReportInput,
  };
}

/** How many reports a list request returns when it doesn't say. */
export const REPORT_LIST_DEFAULT_LIMIT = 10;

/** The most any single request can pull, however large a limit it asks for. */
export const REPORT_LIST_MAX_LIMIT = 100;

export interface ReportListQuery {
  limit: number;
  offset: number;
}

const WHOLE_NUMBER_PATTERN = /^\d+$/;

/**
 * Malformed and oversized are different failures, so they get different
 * answers: `?limit=abc` is a client bug and is rejected, while `?limit=5000`
 * is a legitimate ask the server declines to fully honour and is clamped to
 * `REPORT_LIST_MAX_LIMIT`. The response echoes the limit actually applied so
 * the caller can see which it got.
 */
function parseWholeNumber(value: unknown): number | undefined | typeof INVALID {
  if (value === undefined || value === "") return undefined;
  if (typeof value !== "string") return INVALID;
  const trimmed = value.trim();
  if (!WHOLE_NUMBER_PATTERN.test(trimmed)) return INVALID;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) ? parsed : INVALID;
}

export function validateReportListQuery(
  query: unknown,
): ReportValidationResult<ReportListQuery> {
  const q = (query ?? {}) as Record<string, unknown>;

  const rawLimit = parseWholeNumber(q.limit);
  const rawOffset = parseWholeNumber(q.offset);
  if (rawLimit === INVALID || rawOffset === INVALID) {
    return { valid: false, error: "REPORT_PAGINATION_INVALID" };
  }
  // A page of zero rows is a request that can never make progress, so it is
  // treated as malformed rather than clamped up to something the caller
  // didn't ask for.
  if (rawLimit === 0) {
    return { valid: false, error: "REPORT_PAGINATION_INVALID" };
  }

  return {
    valid: true,
    data: {
      limit: Math.min(rawLimit ?? REPORT_LIST_DEFAULT_LIMIT, REPORT_LIST_MAX_LIMIT),
      offset: rawOffset ?? 0,
    },
  };
}

/**
 * `PUT /reports/:id` and `POST /reports/:id/validate` must name the draft
 * revision the doctor had on screen, so a draft changed in the meantime
 * (another tab, another computer) is neither overwritten nor validated unseen.
 */
export function validateRevision(body: unknown): ReportValidationResult<number> {
  const revision = ((body ?? {}) as Record<string, unknown>).revision;
  if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 1) {
    return { valid: false, error: "REPORT_REVISION_REQUIRED" };
  }
  return { valid: true, data: revision };
}

/**
 * `POST /reports/:id/validate` must also name the digest of everything the
 * PDF is built from (see pdf/report-inputs.ts), as the doctor last received
 * it: the approval is for that exact state, not only for the draft's text.
 */
export function validateInputsDigest(body: unknown): ReportValidationResult<string> {
  const digest = ((body ?? {}) as Record<string, unknown>).inputs_digest;
  if (!isInputsDigest(digest)) {
    return { valid: false, error: "REPORT_INPUTS_DIGEST_REQUIRED" };
  }
  return { valid: true, data: digest };
}
