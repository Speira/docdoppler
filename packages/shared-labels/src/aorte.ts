// The aorta diameter band (Normal / Ectasie / Anévrisme). Lives here, like
// `fluxForSpectre`, so the report builder's live proposal and the server's
// stored value come from one function. Moved verbatim from api-gateway's
// pdf/report-pdf.ts on 2026-12-21 — boundaries unchanged (roadmap F4 is still
// waiting for the doctor's answer; do not adjust them here).

export const AORTE_BAND_OPTIONS = "Normal/Ectasie/Anévrisme";

/** The three labels the calculation can propose, for the form's suggestions. */
export const AORTE_BAND_LABELS = ["Normal", "Ectasie", "Anévrisme"] as const;

// Bands from the PDF's aorta reference note: normal < 25 mm, ectasie 25 to
// 29 mm, anévrisme > 30 mm. The note leaves 29-30 open, so the boundary is
// closed at the clinical convention (>= 30 = anévrisme).
//
// `aorte_diametre` is free text, so a value that isn't one measurement — a
// range ("14 à 18 mm"), prose ("non visualisée"), empty — cannot be
// classified: those fall back to printing the three options, unresolved.
export function classifyAorteDiameter(diametre: string): string {
  const numbers = diametre.match(/\d+(?:[.,]\d+)?/g);
  if (numbers?.length !== 1) return AORTE_BAND_OPTIONS;
  const mm = Number(numbers[0].replace(",", "."));
  if (!Number.isFinite(mm)) return AORTE_BAND_OPTIONS;
  if (mm < 25) return "Normal";
  if (mm < 30) return "Ectasie";
  return "Anévrisme";
}
