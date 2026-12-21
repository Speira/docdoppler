import { describe, expect, it } from "vitest";
import { createConnection } from "./index.js";
import { createPatient } from "./patients.js";
import {
  computeIps,
  countReportsByPatient,
  createReport,
  getReport,
  listReportSummaries,
  listReportsByPatient,
} from "./reports.js";
import type { CreateReportInput } from "./reports.js";
import type { Spectre } from "@speira-docdoppler/shared-labels";
import { createValidatedReport } from "../testing/reports.js";

const MINIMAL_INPUT: CreateReportInput = {
  doctor_name: "Dr. Martin",
  exam_date: "2026-08-13",
  correspondant_dossier: "",
  indication: "",
  tsa_imt_droit: null,
  tsa_imt_gauche: null,
  tsa_aci_acc_ratio_droit: null,
  tsa_aci_acc_ratio_gauche: null,
  tsa_findings_text: "",
  aorte_diametre: "",
  aorte_anevrisme: false,
  aorte_anevrisme_diametre_mm: null,
  aorte_findings_text: "",
  mi_pression_cheville_droite: null,
  mi_pression_cheville_gauche: null,
  mi_pression_bras_droit: null,
  mi_pression_bras_gauche: null,
  mi_findings_text: "",
  mi_arteres: {},
  conclusion: "",
};

const FULL_INPUT: CreateReportInput = {
  ...MINIMAL_INPUT,
  correspondant_dossier: "Dr. Petit",
  indication: "Bilan vasculaire (tabagisme, hypertension)",
  tsa_imt_droit: 0.62,
  tsa_imt_gauche: 0.64,
  tsa_aci_acc_ratio_droit: 0.81,
  tsa_aci_acc_ratio_gauche: 0.81,
  tsa_findings_text: "Plaque athéromateuse modérée",
  aorte_diametre: "14 à 18 mm",
  aorte_anevrisme: true,
  aorte_anevrisme_diametre_mm: 34,
  aorte_findings_text: "Anévrisme fusiforme sous-rénal",
  mi_pression_cheville_droite: 120,
  mi_pression_cheville_gauche: 130,
  mi_pression_bras_droit: 130,
  mi_pression_bras_gauche: 140,
  mi_findings_text: "Athéromatose diffuse",
  conclusion: "Athéromatose polyvasculaire.",
};

function makePatient(db: ReturnType<typeof createConnection>) {
  return createPatient(db, {
    first_name: "Jean",
    last_name: "Dupont",
    dob: "1958-03-12",
    sex: "M",
    exam_date: "2026-08-13",
  });
}

describe("reports data access", () => {
  it("creates a report and returns the full row", () => {
    const db = createConnection(":memory:");
    const patient = makePatient(db);
    const report = createReport(db, patient.id, FULL_INPUT);
    expect(report.id).toBeTypeOf("number");
    expect(report.patient_id).toBe(patient.id);
    expect(report.doctor_name).toBe("Dr. Martin");
    expect(report.correspondant_dossier).toBe("Dr. Petit");
    expect(report.tsa_findings_text).toBe("Plaque athéromateuse modérée");
    expect(report.aorte_anevrisme).toBe(1);
    expect(report.aorte_anevrisme_diametre_mm).toBe(34);
    expect(report.created_at).toBeTruthy();
  });

  it("computes IPS as ankle pressure / higher of the two brachial pressures", () => {
    const db = createConnection(":memory:");
    const patient = makePatient(db);
    // Worked example confirmed by the doctor: bras droit 130, bras gauche 140
    // -> reference 140 for both sides; cheville droite 120 -> 0,86; cheville
    // gauche 130 -> 0,93.
    const report = createReport(db, patient.id, FULL_INPUT);
    expect(report.mi_ips_droit).toBe(0.86);
    expect(report.mi_ips_gauche).toBe(0.93);
  });

  it("leaves IPS null when any of the four pressures is missing", () => {
    const db = createConnection(":memory:");
    const patient = makePatient(db);
    const report = createReport(db, patient.id, {
      ...MINIMAL_INPUT,
      mi_pression_cheville_droite: 120,
    });
    expect(report.mi_ips_droit).toBeNull();
    expect(report.mi_ips_gauche).toBeNull();
  });

  it("gets a report by id", () => {
    const db = createConnection(":memory:");
    const patient = makePatient(db);
    const created = createReport(db, patient.id, FULL_INPUT);
    const found = getReport(db, created.id);
    expect(found?.doctor_name).toBe("Dr. Martin");
  });

  it("returns undefined for an unknown report id", () => {
    const db = createConnection(":memory:");
    expect(getReport(db, 999)).toBeUndefined();
  });

  it("lists a patient's reports newest first", () => {
    const db = createConnection(":memory:");
    const patient = makePatient(db);
    const first = createValidatedReport(db, patient.id, MINIMAL_INPUT);
    const second = createReport(db, patient.id, {
      ...MINIMAL_INPUT,
      doctor_name: "Dr. Leroy",
    });
    const rows = listReportsByPatient(db, patient.id);
    expect(rows.map((r) => r.id)).toEqual([second.id, first.id]);
  });

  it("returns an empty array when a patient has no reports", () => {
    const db = createConnection(":memory:");
    const patient = makePatient(db);
    expect(listReportsByPatient(db, patient.id)).toEqual([]);
  });

  it("does not list another patient's reports", () => {
    const db = createConnection(":memory:");
    const patientA = makePatient(db);
    const patientB = createPatient(db, {
      first_name: "Alice",
      last_name: "Martin",
      dob: "1980-01-01",
      sex: "F",
      exam_date: "2026-08-13",
    });
    createReport(db, patientA.id, MINIMAL_INPUT);
    expect(listReportsByPatient(db, patientB.id)).toEqual([]);
  });

  it("stores arteries with the report and returns them on read", () => {
    const db = createConnection(":memory:");
    const patient = makePatient(db);
    const report = createReport(db, patient.id, {
      ...MINIMAL_INPUT,
      mi_arteres: {
        droite: { afc: { vsm: 90, spectre: "triphasique" } },
        gauche: { afs: { vsm: null, spectre: "monophasique" } },
      },
    });
    expect(report.arteres.droite?.afc).toEqual({
      vsm: 90,
      spectre: "triphasique",
      flux: "laminaire",
      flux_source: "computed",
    });
    expect(getReport(db, report.id)?.arteres.gauche?.afs?.spectre).toBe("monophasique");
    expect(listReportsByPatient(db, patient.id)[0].arteres.droite?.afc?.vsm).toBe(90);
  });

  it("writes no report at all when an artery is invalid", () => {
    const db = createConnection(":memory:");
    const patient = makePatient(db);
    expect(() =>
      createReport(db, patient.id, {
        ...MINIMAL_INPUT,
        // Deliberately outside the Spectre union — bypasses validateArteries
        // to exercise the DB's own CHECK constraint as defense in depth.
        mi_arteres: { droite: { afc: { vsm: null, spectre: "bruit" as Spectre } } },
      }),
    ).toThrow();
    expect(listReportsByPatient(db, patient.id)).toHaveLength(0);
  });
});

describe("listReportSummaries", () => {
  function seed(db: ReturnType<typeof createConnection>, count: number) {
    const patient = makePatient(db);
    const ids = [];
    for (let i = 0; i < count; i += 1) {
      ids.push(createValidatedReport(db, patient.id, MINIMAL_INPUT).id);
    }
    return { patient, ids };
  }

  it("returns only the slim projection, never the artery join", () => {
    const db = createConnection(":memory:");
    const patient = makePatient(db);
    createReport(db, patient.id, {
      ...FULL_INPUT,
      mi_arteres: { droite: { afc: { vsm: 90, spectre: "triphasique" } } },
    });

    const [row] = listReportSummaries(db, patient.id, { limit: 10, offset: 0 });

    expect(Object.keys(row).sort()).toEqual([
      "created_at",
      "exam_date",
      "id",
      "patient_id",
      "status",
      "validated_at",
      "validated_by_name",
    ]);
    expect(row).not.toHaveProperty("arteres");
    expect(row).not.toHaveProperty("tsa_findings_text");
    expect(row).not.toHaveProperty("conclusion");
  });

  it("keeps the newest-first ordering of the full list", () => {
    const db = createConnection(":memory:");
    const { patient } = seed(db, 3);

    const summaries = listReportSummaries(db, patient.id, { limit: 10, offset: 0 });

    expect(summaries.map((r) => r.id)).toEqual(
      listReportsByPatient(db, patient.id).map((r) => r.id),
    );
  });

  it("honours limit and offset", () => {
    const db = createConnection(":memory:");
    const { patient } = seed(db, 5);
    const all = listReportSummaries(db, patient.id, { limit: 10, offset: 0 });

    expect(listReportSummaries(db, patient.id, { limit: 2, offset: 0 })).toEqual(
      all.slice(0, 2),
    );
    expect(listReportSummaries(db, patient.id, { limit: 2, offset: 2 })).toEqual(
      all.slice(2, 4),
    );
  });

  it("returns an empty page past the end", () => {
    const db = createConnection(":memory:");
    const { patient } = seed(db, 2);
    expect(listReportSummaries(db, patient.id, { limit: 10, offset: 99 })).toEqual([]);
  });

  it("does not leak another patient's reports", () => {
    const db = createConnection(":memory:");
    const { patient } = seed(db, 2);
    const other = createPatient(db, {
      first_name: "Alice",
      last_name: "Martin",
      dob: "1980-01-01",
      sex: "F",
      exam_date: "2026-08-13",
    });
    expect(listReportSummaries(db, other.id, { limit: 10, offset: 0 })).toEqual([]);
    expect(listReportSummaries(db, patient.id, { limit: 10, offset: 0 })).toHaveLength(2);
  });
});

describe("countReportsByPatient", () => {
  it("counts every report the patient has, not just the current page", () => {
    const db = createConnection(":memory:");
    const patient = makePatient(db);
    for (let i = 0; i < 12; i += 1) createValidatedReport(db, patient.id, MINIMAL_INPUT);

    expect(countReportsByPatient(db, patient.id)).toBe(12);
    expect(listReportSummaries(db, patient.id, { limit: 10, offset: 0 })).toHaveLength(10);
  });

  it("is zero for a patient with no reports", () => {
    const db = createConnection(":memory:");
    expect(countReportsByPatient(db, makePatient(db).id)).toBe(0);
  });
});

describe("computeIps", () => {
  it("divides the ankle pressure by the higher of the two arm pressures", () => {
    expect(computeIps(120, 130, 140)).toBe(0.86);
    expect(computeIps(120, 140, 130)).toBe(0.86);
    expect(computeIps(130, 130, 140)).toBe(0.93);
    expect(computeIps(140, 140, 140)).toBe(1);
  });

  it("returns null when a pressure is missing", () => {
    expect(computeIps(null, 130, 140)).toBeNull();
    expect(computeIps(120, null, 140)).toBeNull();
    expect(computeIps(120, 130, null)).toBeNull();
  });

  it("never returns Infinity or NaN: a zero or negative pressure gives null", () => {
    expect(computeIps(120, 0, 0)).toBeNull();
    expect(computeIps(0, 0, 0)).toBeNull();
    expect(computeIps(120, 0, 140)).toBeNull();
    expect(computeIps(120, 130, 0)).toBeNull();
    expect(computeIps(0, 130, 140)).toBeNull();
    expect(computeIps(120, -130, -140)).toBeNull();
    expect(computeIps(-120, 130, 140)).toBeNull();
  });

  it("returns null for non-finite input", () => {
    expect(computeIps(NaN, 130, 140)).toBeNull();
    expect(computeIps(120, NaN, 140)).toBeNull();
    expect(computeIps(120, 130, Infinity)).toBeNull();
    expect(computeIps(Infinity, 130, 140)).toBeNull();
    expect(computeIps(Infinity, Infinity, Infinity)).toBeNull();
  });

  it("stores a null IPS, not a number, when createReport is handed a zero arm pressure", () => {
    const db = createConnection(":memory:");
    const patient = makePatient(db);
    const report = createReport(db, patient.id, {
      ...FULL_INPUT,
      mi_pression_bras_droit: 0,
      mi_pression_bras_gauche: 0,
    });
    expect(report.mi_ips_droit).toBeNull();
    expect(report.mi_ips_gauche).toBeNull();
  });
});
