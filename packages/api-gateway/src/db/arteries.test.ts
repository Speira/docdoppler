import { describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ensureNoDeleteTriggers } from "./index.js";
import { saveArteries, getArteriesForReport, getArteriesForReports } from "./arteries.js";
import type { Spectre } from "@speira-docdoppler/shared-labels";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function makeDb(): Database.Database {
  const db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  db.exec(readFileSync(path.join(__dirname, "schema.sql"), "utf8"));
  db.prepare(
    "INSERT INTO patients (id, first_name, last_name, dob, sex) VALUES (1, 'Jean', 'Dupont', '1958-03-12', 'M')",
  ).run();
  db.prepare(
    "INSERT INTO reports (id, patient_id, doctor_name, exam_date) VALUES (1, 1, 'Dr Martin', '2026-08-13')",
  ).run();
  return db;
}

describe("report arteries", () => {
  it("round-trips what was entered, keyed by side and artery", () => {
    const db = makeDb();
    saveArteries(db, 1, {
      droite: {
        afc: { vsm: 90, spectre: "triphasique", flux: "laminaire", flux_source: "computed" },
        afs: { vsm: null, spectre: "monophasique", flux: "", flux_source: "entered" },
      },
    });
    expect(getArteriesForReport(db, 1)).toEqual({
      droite: {
        afc: { vsm: 90, spectre: "triphasique", flux: "laminaire", flux_source: "computed" },
        afs: { vsm: null, spectre: "monophasique", flux: "", flux_source: "entered" },
      },
    });
  });

  it("empties — never deletes — the row of an artery cleared while editing a draft", () => {
    const db = makeDb();
    ensureNoDeleteTriggers(db);
    saveArteries(db, 1, {
      droite: {
        afc: { vsm: 90, spectre: "triphasique", flux: "laminaire", flux_source: "computed" },
        afs: { vsm: null, spectre: "diphasique", flux: "", flux_source: "computed" },
      },
    });
    saveArteries(db, 1, {
      droite: {
        afc: { vsm: 85, spectre: "monophasique", flux: "amortie", flux_source: "computed" },
      },
    });
    expect(getArteriesForReport(db, 1)).toEqual({
      droite: {
        afc: { vsm: 85, spectre: "monophasique", flux: "amortie", flux_source: "computed" },
      },
    });
    expect(getArteriesForReports(db, [1]).get(1)?.droite?.afs).toBeUndefined();
    // The cleared artery's row is still there, empty.
    expect(
      db.prepare("SELECT vsm, spectre, flux FROM report_arteries WHERE artery = 'afs'").get(),
    ).toEqual({ vsm: null, spectre: "", flux: "" });
  });

  it("keeps an artery that only carries a Flux the doctor typed", () => {
    const db = makeDb();
    saveArteries(db, 1, {
      gauche: { poplitee: { vsm: null, spectre: "", flux: "turbulent", flux_source: "entered" } },
    });
    expect(getArteriesForReport(db, 1).gauche?.poplitee?.flux).toBe("turbulent");
  });

  it("writes no row for an artery with neither spectre nor vsm", () => {
    const db = makeDb();
    saveArteries(db, 1, {
      droite: {
        afc: { vsm: null, spectre: "triphasique", flux: "", flux_source: "computed" },
        poplitee: { vsm: null, spectre: "", flux: "", flux_source: "computed" },
      },
    });
    const count = db
      .prepare("SELECT COUNT(*) AS n FROM report_arteries WHERE report_id = 1")
      .get() as { n: number };
    expect(count.n).toBe(1);
    expect(getArteriesForReport(db, 1).droite?.poplitee).toBeUndefined();
  });

  it("returns an empty object for a report with no arteries", () => {
    const db = makeDb();
    expect(getArteriesForReport(db, 1)).toEqual({});
  });

  it("keeps its rows: neither the patient, the report nor the row can be deleted", () => {
    const db = makeDb();
    ensureNoDeleteTriggers(db);
    saveArteries(db, 1, { droite: { afc: { vsm: null, spectre: "triphasique", flux: "", flux_source: "computed" } } });
    expect(() => db.prepare("DELETE FROM patients WHERE id = 1").run()).toThrow(
      /never deleted/,
    );
    expect(() => db.prepare("DELETE FROM reports WHERE id = 1").run()).toThrow(
      /never deleted/,
    );
    expect(() => db.prepare("DELETE FROM report_arteries").run()).toThrow(
      /never deleted/,
    );
    const count = db
      .prepare("SELECT COUNT(*) AS n FROM report_arteries")
      .get() as { n: number };
    expect(count.n).toBe(1);
  });

  it("rejects a spectre outside the allowed set", () => {
    const db = makeDb();
    expect(() =>
      // Deliberately outside the Spectre union — exercises the DB's own
      // CHECK constraint, not the (separate) request-level validation.
      saveArteries(db, 1, { droite: { afc: { vsm: null, spectre: "bruit" as Spectre, flux: "", flux_source: "computed" } } }),
    ).toThrow();
  });

  it("groups arteries for several reports in one read", () => {
    const db = makeDb();
    db.prepare(
      "INSERT INTO reports (id, patient_id, doctor_name, exam_date) VALUES (2, 1, 'Dr Martin', '2026-08-14')",
    ).run();
    saveArteries(db, 1, { droite: { afc: { vsm: null, spectre: "triphasique", flux: "", flux_source: "computed" } } });
    saveArteries(db, 2, { gauche: { afs: { vsm: null, spectre: "diphasique", flux: "", flux_source: "computed" } } });
    const grouped = getArteriesForReports(db, [1, 2]);
    expect(grouped.get(1)?.droite?.afc?.spectre).toBe("triphasique");
    expect(grouped.get(2)?.gauche?.afs?.spectre).toBe("diphasique");
  });
});
