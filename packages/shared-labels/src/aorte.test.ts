import { describe, expect, it } from "vitest";
import { AORTE_BAND_LABELS, AORTE_BAND_OPTIONS, classifyAorteDiameter } from "./aorte.js";
import { isValueSource } from "./provenance.js";

describe("classifyAorteDiameter", () => {
  it("keeps the boundaries as coded (24.9 / 25 / 29.9 / 30)", () => {
    expect(classifyAorteDiameter("24,9")).toBe("Normal");
    expect(classifyAorteDiameter("25")).toBe("Ectasie");
    expect(classifyAorteDiameter("29.9")).toBe("Ectasie");
    expect(classifyAorteDiameter("30")).toBe("Anévrisme");
  });

  it("leaves a range, prose or an empty value unresolved", () => {
    expect(classifyAorteDiameter("14 à 18 mm")).toBe(AORTE_BAND_OPTIONS);
    expect(classifyAorteDiameter("non visualisée")).toBe(AORTE_BAND_OPTIONS);
    expect(classifyAorteDiameter("")).toBe(AORTE_BAND_OPTIONS);
  });

  it("only ever proposes one of its three labels for a single number", () => {
    for (const mm of [0, 12, 25, 29, 30, 55]) {
      expect(AORTE_BAND_LABELS).toContain(classifyAorteDiameter(String(mm)));
    }
  });
});

describe("isValueSource", () => {
  it("accepts computed and entered, nothing else", () => {
    expect(isValueSource("computed")).toBe(true);
    expect(isValueSource("entered")).toBe(true);
    expect(isValueSource("imported")).toBe(false);
    expect(isValueSource(undefined)).toBe(false);
  });
});
