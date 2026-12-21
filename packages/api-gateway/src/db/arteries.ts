import type Database from "better-sqlite3";
import {
  MI_ARTERY_KEYS,
  MI_SIDES,
  type MiArteryKey,
  type MiSide,
  type Spectre,
  type ValueSource,
} from "@speira-docdoppler/shared-labels";

/** One artery as stored and returned: findings plus the final Flux clause. */
export interface ArteryEntry {
  vsm: number | null;
  spectre: Spectre | "";
  /** The Flux clause as printed; `""` prints nothing. */
  flux: string;
  flux_source: ValueSource;
}

/**
 * One artery as received. Without `flux_source` (or with `"computed"`) the
 * Flux clause is the software's proposal; with `"entered"`, `flux` is the
 * doctor's own wording (`""` clears it).
 */
export interface ArteryInput {
  vsm: number | null;
  spectre: Spectre | "";
  flux_source?: ValueSource;
  flux?: string;
}

type BySide<T> = Partial<Record<MiSide, Partial<Record<MiArteryKey, T>>>>;

export type ArteriesBySide = BySide<ArteryEntry>;
export type ArteriesInputBySide = BySide<ArteryInput>;

interface ReportArteryRow extends ArteryEntry {
  report_id: number;
  side: MiSide;
  artery: MiArteryKey;
}

const EMPTY_ENTRY: ArteryEntry = { vsm: null, spectre: "", flux: "", flux_source: "computed" };

// Sparse by design: an artery the doctor did not examine carries nothing. On
// creation it gets no row. A row is never deleted (medical-record guard), so
// an artery cleared while editing a draft keeps an all-empty row instead, and
// every read drops those — callers never see the difference.
function hasData(entry: ArteryEntry): boolean {
  return entry.spectre !== "" || entry.vsm !== null || entry.flux !== "";
}

/**
 * Writes the arteries of a draft: one upsert per artery that has data, and an
 * emptied row for any stored artery that no longer has any. Works for a new
 * report (no rows yet) and for a draft being edited alike.
 */
export function saveArteries(
  db: Database.Database,
  reportId: number,
  arteres: ArteriesBySide,
): void {
  const stored = new Set(
    (
      db
        .prepare("SELECT side, artery FROM report_arteries WHERE report_id = ?")
        .all(reportId) as { side: MiSide; artery: MiArteryKey }[]
    ).map((row) => `${row.side}/${row.artery}`),
  );
  const upsert = db.prepare(
    `INSERT INTO report_arteries (report_id, side, artery, vsm, spectre, flux, flux_source)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (report_id, side, artery) DO UPDATE SET
       vsm = excluded.vsm,
       spectre = excluded.spectre,
       flux = excluded.flux,
       flux_source = excluded.flux_source`,
  );
  for (const side of MI_SIDES) {
    for (const artery of MI_ARTERY_KEYS) {
      const given = arteres[side]?.[artery];
      const entry = given && hasData(given) ? given : undefined;
      if (!entry && !stored.has(`${side}/${artery}`)) continue;
      const row = entry ?? EMPTY_ENTRY;
      upsert.run(reportId, side, artery, row.vsm, row.spectre, row.flux, row.flux_source);
    }
  }
}

function group(rows: ReportArteryRow[]): ArteriesBySide {
  const arteres: ArteriesBySide = {};
  for (const row of rows) {
    const entry: ArteryEntry = {
      vsm: row.vsm,
      spectre: row.spectre,
      flux: row.flux,
      flux_source: row.flux_source,
    };
    if (!hasData(entry)) continue;
    const bySide = (arteres[row.side] ??= {});
    bySide[row.artery] = entry;
  }
  return arteres;
}

const ARTERY_COLUMNS = "report_id, side, artery, vsm, spectre, flux, flux_source";

export function getArteriesForReport(
  db: Database.Database,
  reportId: number,
): ArteriesBySide {
  const rows = db
    .prepare(`SELECT ${ARTERY_COLUMNS} FROM report_arteries WHERE report_id = ?`)
    .all(reportId) as ReportArteryRow[];
  return group(rows);
}

export function getArteriesForReports(
  db: Database.Database,
  reportIds: number[],
): Map<number, ArteriesBySide> {
  const grouped = new Map<number, ArteriesBySide>();
  if (reportIds.length === 0) return grouped;
  const placeholders = reportIds.map(() => "?").join(", ");
  const rows = db
    .prepare(
      `SELECT ${ARTERY_COLUMNS} FROM report_arteries WHERE report_id IN (${placeholders})`,
    )
    .all(...reportIds) as ReportArteryRow[];
  const byId = new Map<number, ReportArteryRow[]>();
  for (const row of rows) {
    const bucket = byId.get(row.report_id);
    if (bucket) bucket.push(row);
    else byId.set(row.report_id, [row]);
  }
  for (const id of reportIds) {
    grouped.set(id, group(byId.get(id) ?? []));
  }
  return grouped;
}
