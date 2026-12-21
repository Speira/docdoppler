import type Database from "better-sqlite3";
import { AUDIT_TAIL_DEFAULT, AUDIT_TAIL_MAX, tailAudit, type AuditRow } from "../audit/audit.js";
import { CliError } from "./shared.js";

export const AUDIT_USAGE = `Usage: audit tail [--n N] [--patient ID]

  Prints the most recent audit-log entries, oldest first (read-only).
  --n N         how many entries (default ${AUDIT_TAIL_DEFAULT}, at most ${AUDIT_TAIL_MAX})
  --patient ID  only the entries about this patient id`;

function integerOption(args: string[], name: string): number | undefined {
  const index = args.indexOf(name);
  if (index === -1) return undefined;
  const raw = args[index + 1];
  if (raw === undefined || !/^\d+$/.test(raw) || Number(raw) < 1) {
    throw new CliError(`${name} needs a positive whole number.`);
  }
  args.splice(index, 2);
  return Number(raw);
}

export function formatAuditRow(row: AuditRow): string {
  const who =
    row.username !== null
      ? `${row.username}#${row.user_id ?? "-"}`
      : row.role === "machine"
        ? "(local bridge)"
        : "(unknown)";
  return [
    row.at,
    who.padEnd(22),
    (row.role ?? "-").padEnd(9),
    row.action.padEnd(24),
    row.outcome.padEnd(7),
    `patient=${row.patient_id ?? "-"}`.padEnd(14),
    `report=${row.report_id ?? "-"}`.padEnd(13),
    row.client_address || "-",
  ].join(" ");
}

export function runAuditCommand(
  args: string[],
  db: Database.Database,
  print: (line: string) => void,
): void {
  const rest = [...args];
  if (rest.shift() !== "tail") throw new CliError(AUDIT_USAGE);
  const limit = integerOption(rest, "--n");
  const patientId = integerOption(rest, "--patient");
  if (rest.length > 0) throw new CliError(`Unexpected argument "${rest[0]}".\n\n${AUDIT_USAGE}`);
  const rows = tailAudit(db, { limit, patientId });
  if (rows.length === 0) {
    print("No audit entry.");
    return;
  }
  for (const row of rows) print(formatAuditRow(row));
}
