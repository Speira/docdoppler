import { beforeAll, describe, expect, it } from "vitest";
import { extractText, getDocumentProxy } from "unpdf";
import { MI_ARTERY_KEYS, MI_SIDES, RISK_FACTOR_KEYS } from "@speira-docdoppler/shared-labels";
import { createApp } from "../app.js";
import { createConnection } from "../db/index.js";
import { getReport, type ReportWithArteries } from "../db/reports.js";
import { signedIn } from "../testing/auth.js";
import { buildReportPdf, buildReportPdfFilename } from "./report-pdf.js";
import {
  PDF_ARTERY_FIELDS,
  PDF_PATIENT_FIELDS,
  PDF_REPORT_FIELDS,
  PDF_RISK_FACTOR_FIELDS,
  PDF_SETTINGS_FIELDS,
  canonicalPdfInputs,
  computeInputsDigest,
  isInputsDigest,
  pdfContextOf,
  readPdfInputs,
  type PdfInputs,
} from "./report-inputs.js";

// The digest must cover everything the PDF prints. Nothing here lists "the
// printed fields" by hand: the rows come from a real database (so a new column
// is picked up by itself), every column is changed in turn, and the PDF is
// actually rendered to see whether its text moved. Identities are fake.

type Row = Record<string, unknown>;

/** What a reader of the document sees: the text of every page, and the file name. */
async function printed(report: ReportWithArteries, inputs: PdfInputs): Promise<string> {
  const bytes = await buildReportPdf(inputs.patient, inputs.riskFactors, report, inputs.settings);
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  const { text } = await extractText(pdf, { mergePages: true });
  return `${buildReportPdfFilename(inputs.patient, report)}\n${text.replace(/\s+/g, " ")}`;
}

/** A different, still plausible value of the same kind. */
function changed(key: string, value: unknown): unknown {
  if (key === "sex") return value === "F" ? "M" : "F";
  if (value === null || value === undefined) return "2001-02-03 04:05:06";
  if (typeof value === "number") return value === 0 || value === 1 ? 1 - value : value + 1;
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value)) {
    return `2001-02-03${value.slice(10)}`;
  }
  return `${String(value)} modifié`;
}

describe("PDF inputs digest", () => {
  let report: ReportWithArteries;
  let inputs: PdfInputs & { riskFactors: NonNullable<PdfInputs["riskFactors"]> };
  let baselineText: string;
  let baselineDigest: string;

  beforeAll(async () => {
    const db = createConnection(":memory:");
    const doctor = signedIn(createApp(db, { log: () => {} }), db);
    await doctor.put("/api/settings").send({
      doctor_name: "Dr Fictif",
      professional_membership: "Membre d'une société fictive",
      rpps_number: "10000000001",
      adeli_number: "990000001",
      address: "1 rue Imaginaire, 00000 Nullepart",
      mindray_service_date: "2020-05-06",
      mindray_characteristics: "un échographe de démonstration",
    });
    const patient = (
      await doctor
        .post("/api/patients")
        .send({ first_name: "Zébulon", last_name: "Quetzalcoatl", dob: "1931-07-09", sex: "M" })
    ).body;
    await doctor
      .post(`/api/patients/${patient.id}/risk-factors`)
      .send({ diabetes: true, hypertension: true, avc: true, smoking: true });
    const arteres = Object.fromEntries(
      MI_SIDES.map((side) => [
        side,
        Object.fromEntries(
          MI_ARTERY_KEYS.map((artery) => [artery, { vsm: 90, spectre: "triphasique" }]),
        ),
      ]),
    );
    const created = (
      await doctor.post(`/api/patients/${patient.id}/reports`).send({
        doctor_name: "Dr Rédacteur",
        exam_date: "2026-08-13",
        correspondant_dossier: "Dr Correspondant",
        indication: "Indication fictive",
        tsa: {
          imt_droit: 0.6,
          imt_gauche: 0.7,
          aci_acc_ratio_droit: 1.2,
          aci_acc_ratio_gauche: 1.3,
          findings_text: "Constat TSA",
        },
        aorte_abdominale: { diametre: "22", findings_text: "Constat aorte" },
        membres_inferieurs: {
          pression_cheville_droite: 120,
          pression_cheville_gauche: 125,
          pression_bras_droit: 130,
          pression_bras_gauche: 135,
          findings_text: "Constat membres inférieurs",
          arteres,
        },
        conclusion: "Conclusion fictive",
      })
    ).body;
    report = getReport(db, created.id) as ReportWithArteries;
    inputs = readPdfInputs(db, patient.id) as typeof inputs;
    // Fully populated: a null or empty column could hide a line of the PDF.
    expect(inputs.riskFactors).toBeDefined();
    baselineText = await printed(report, inputs);
    baselineDigest = computeInputsDigest(report, inputs);
    db.close();
  });

  it("is a sha256 in hex, stable for the same state whatever the key order of the rows", () => {
    expect(isInputsDigest(baselineDigest)).toBe(true);
    const reversed = <T extends object>(row: T): T =>
      Object.fromEntries(Object.entries(row).reverse()) as T;
    expect(
      computeInputsDigest(reversed(report), {
        patient: reversed(inputs.patient),
        riskFactors: reversed(inputs.riskFactors),
        settings: reversed(inputs.settings),
      }),
    ).toBe(baselineDigest);
    expect(computeInputsDigest(report, inputs)).toBe(baselineDigest);
  });

  // The heart of the matter. For every column of every row the generator is
  // handed: change it, render the PDF, and compare.
  //  - the printed text moved → the digest MUST move (nothing printed escapes it);
  //  - for patient / risk factors / settings, the reverse too: the digest moves
  //    ONLY when the print does (no `updated_at`, no id, no unprinted switch —
  //    a validation is not refused for a change the document does not show).
  // The report is exempt from the reverse: its revision is part of the digest
  // on purpose, and covers the columns that are stored but not printed.
  const sources = [
    ["patient", () => inputs.patient as unknown as Row],
    ["riskFactors", () => inputs.riskFactors as unknown as Row],
    ["settings", () => inputs.settings as unknown as Row],
  ] as const;

  it.each(sources)(
    "covers every printed column of %s, and only those",
    async (name, row) => {
      const keys = Object.keys(row());
      expect(keys.length).toBeGreaterThan(3);
      const printedKeys: string[] = [];
      for (const key of keys) {
        const mutated = { ...inputs, [name]: { ...row(), [key]: changed(key, row()[key]) } };
        const textMoved = (await printed(report, mutated)) !== baselineText;
        const digestMoved = computeInputsDigest(report, mutated) !== baselineDigest;
        expect(digestMoved, `${name}.${key}: printed text changed = ${textMoved}`).toBe(textMoved);
        if (textMoved) printedKeys.push(key);
      }
      // And the declared list is exactly what the renders found.
      const declared = {
        patient: PDF_PATIENT_FIELDS,
        riskFactors: PDF_RISK_FACTOR_FIELDS,
        settings: PDF_SETTINGS_FIELDS,
      }[name];
      expect([...printedKeys].sort()).toEqual([...declared].sort());
    },
    60_000,
  );

  it("covers every printed column of the report and of its arteries", async () => {
    const printedKeys: string[] = [];
    const row = report as unknown as Row;
    for (const key of Object.keys(row)) {
      if (key === "arteres") continue;
      const mutated = { ...report, [key]: changed(key, row[key]) } as ReportWithArteries;
      const textMoved = (await printed(mutated, inputs)) !== baselineText;
      const digestMoved = computeInputsDigest(mutated, inputs) !== baselineDigest;
      if (textMoved) {
        expect(digestMoved, `report.${key} is printed but not in the digest`).toBe(true);
        printedKeys.push(key);
      }
      // Declared as printed ⇒ in the digest, even if this fixture hides it.
      if ((PDF_REPORT_FIELDS as readonly string[]).includes(key)) expect(digestMoved).toBe(true);
    }
    expect([...printedKeys].sort()).toEqual([...PDF_REPORT_FIELDS].sort());
    // The revision is bound even though it is not printed.
    expect(computeInputsDigest({ ...report, revision: report.revision + 1 }, inputs)).not.toBe(
      baselineDigest,
    );

    for (const side of MI_SIDES) {
      for (const artery of MI_ARTERY_KEYS) {
        const entry = report.arteres[side]?.[artery];
        if (!entry) throw new Error("fixture: every artery is filled in");
        const withEntry = (next: object | undefined): ReportWithArteries =>
          ({
            ...report,
            arteres: { ...report.arteres, [side]: { ...report.arteres[side], [artery]: next } },
          }) as ReportWithArteries;
        const variants: [string, ReportWithArteries][] = [["removed", withEntry(undefined)]];
        for (const key of Object.keys(entry)) {
          const value = (entry as unknown as Row)[key];
          // The VSM is printed for every artery that carries one.
          variants.push([key, withEntry({ ...entry, [key]: changed(key, value) })]);
        }
        for (const [label, mutated] of variants) {
          const textMoved = (await printed(mutated, inputs)) !== baselineText;
          const digestMoved = computeInputsDigest(mutated, inputs) !== baselineDigest;
          if (textMoved) {
            expect(digestMoved, `arteres.${side}.${artery} ${label}`).toBe(true);
          }
          if ((PDF_ARTERY_FIELDS as readonly string[]).includes(label)) {
            expect(textMoved, `arteres.${side}.${artery}.${label} should print`).toBe(true);
          }
        }
      }
    }
  }, 120_000);

  // Second, independent angle: record which properties the generator actually
  // reads. Whatever it touches must be a declared (hence digested) field.
  it("the generator reads no property outside the declared lists", async () => {
    const recording = <T extends object>(target: T, seen: Set<string>): T =>
      new Proxy(target, {
        get(object, key, receiver) {
          if (typeof key === "string") seen.add(key);
          return Reflect.get(object, key, receiver);
        },
        ownKeys(object) {
          // Enumerating the row would read "everything": make that a failure.
          seen.add("<all keys enumerated>");
          return Reflect.ownKeys(object);
        },
      });
    const seen = {
      patient: new Set<string>(),
      riskFactors: new Set<string>(),
      settings: new Set<string>(),
      report: new Set<string>(),
      artery: new Set<string>(),
    };
    const arteres = Object.fromEntries(
      MI_SIDES.map((side) => [
        side,
        Object.fromEntries(
          MI_ARTERY_KEYS.map((artery) => {
            const entry = report.arteres[side]?.[artery];
            return [artery, entry && recording(entry, seen.artery)];
          }),
        ),
      ]),
    );
    const watchedReport = recording({ ...report, arteres }, seen.report);
    const watchedPatient = recording(inputs.patient, seen.patient);
    for (const draft of [false, true]) {
      await buildReportPdf(
        watchedPatient,
        recording(inputs.riskFactors, seen.riskFactors),
        watchedReport,
        recording(inputs.settings, seen.settings),
        { draft },
      );
      buildReportPdfFilename(watchedPatient, watchedReport, { draft });
    }
    expect([...seen.patient].sort()).toEqual([...PDF_PATIENT_FIELDS].sort());
    expect([...seen.riskFactors].sort()).toEqual([...RISK_FACTOR_KEYS].sort());
    expect([...seen.settings].sort()).toEqual([...PDF_SETTINGS_FIELDS].sort());
    expect([...seen.report].sort()).toEqual([...PDF_REPORT_FIELDS, "arteres"].sort());
    expect([...seen.artery].sort()).toEqual([...PDF_ARTERY_FIELDS].sort());
  });

  it("normalises what the PDF prints identically", () => {
    const digest = (overrides: Partial<PdfInputs>) =>
      computeInputsDigest(report, { ...inputs, ...overrides });
    // No risk-factor entry prints like an entry with nothing ticked.
    const noneTicked = Object.fromEntries(RISK_FACTOR_KEYS.map((key) => [key, 0]));
    expect(digest({ riskFactors: undefined })).toBe(
      digest({ riskFactors: { ...inputs.riskFactors, ...noneTicked } }),
    );
    // A newer entry with the same ticks prints the same line.
    expect(
      digest({ riskFactors: { ...inputs.riskFactors, id: 99, created_at: "2030-01-01 00:00:00" } }),
    ).toBe(baselineDigest);
    // Empty and absent letterhead values both print nothing; the machine
    // description is trimmed before printing.
    const settings = inputs.settings;
    expect(digest({ settings: { ...settings, mindray_service_date: null } })).toBe(
      digest({ settings: { ...settings, mindray_service_date: "" as unknown as null } }),
    );
    expect(
      digest({ settings: { ...settings, mindray_characteristics: `  ${settings.mindray_characteristics} ` } }),
    ).toBe(baselineDigest);
  });

  it("exposes as context exactly the patient, risk-factor and settings values it digests", () => {
    const context = pdfContextOf(inputs);
    expect(Object.keys(context.patient).sort()).toEqual([...PDF_PATIENT_FIELDS].sort());
    expect(Object.keys(context.risk_factors).sort()).toEqual([...PDF_RISK_FACTOR_FIELDS].sort());
    expect(Object.keys(context.settings).sort()).toEqual([...PDF_SETTINGS_FIELDS].sort());
    const canonical = canonicalPdfInputs(report, inputs);
    for (const group of [context.patient, context.settings]) {
      for (const value of Object.values(group)) {
        if (value !== "") expect(canonical).toContain(JSON.stringify(value));
      }
    }
    expect(context.risk_factors).toMatchObject({ diabetes: 1, hypertension: 1, obesity: 0 });
  });
});
