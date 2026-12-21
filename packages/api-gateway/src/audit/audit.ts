import { isIP } from "node:net";
import type Database from "better-sqlite3";

// Append-only audit log (roadmap B2): who did what, when, to which patient or
// report id — and nothing else. There is deliberately no free-text column and
// no way to pass one: an entry is a fixed action code, an outcome and ids.
// Patient names, birth dates and clinical content never go here.

export const AUDIT_ACTIONS = [
  // Sign-in
  "LOGIN_SUCCESS",
  "LOGIN_FAILURE",
  "ACCOUNT_LOCKED",
  "LOGOUT",
  "SESSION_EXPIRED",
  // Refusals
  "ACCESS_DENIED",
  // Patient files
  "PATIENT_LIST",
  "PATIENT_READ",
  "PATIENT_CREATE",
  "PATIENT_UPDATE",
  "PATIENT_ARCHIVE",
  "PATIENT_RESTORE",
  "RISK_FACTORS_ADD",
  // Reports
  "REPORT_LIST",
  "REPORT_CREATE",
  "REPORT_PDF",
  // Draft lifecycle: REPORT_CREATE is the creation of a draft; then each
  // reopening, each save, each watermarked preview and the validation itself.
  // REPORT_PDF is a download of the issued (validated) document.
  "REPORT_READ",
  "REPORT_UPDATE",
  "REPORT_DRAFT_PDF",
  "REPORT_VALIDATE",
  // Clinic settings
  "SETTINGS_UPDATE",
  // Worklist (the scanner's list of the day)
  "WORKLIST_READ",
  // Account management by the `users` CLI: user_id/username name the account
  // that was changed, role is "cli".
  "ACCOUNT_CREATE",
  "ACCOUNT_PASSWORD_CHANGE",
  "ACCOUNT_DISABLE",
  "ACCOUNT_ENABLE",
  "ACCOUNT_UNLOCK",
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export const AUDIT_OUTCOMES = ["success", "failure", "denied"] as const;
export type AuditOutcome = (typeof AUDIT_OUTCOMES)[number];

/**
 * Who acted, as they were at that moment. All null for an unknown caller
 * (a failed sign-in with a user name that matches no account). The DICOM
 * bridge's machine-to-machine worklist call is `MACHINE_ACTOR`.
 */
export interface AuditActor {
  userId: number | null;
  username: string | null;
  role: string | null;
}

export const ANONYMOUS_ACTOR: AuditActor = { userId: null, username: null, role: null };
export const MACHINE_ACTOR: AuditActor = { userId: null, username: null, role: "machine" };

export interface AuditEntry {
  action: AuditAction;
  outcome: AuditOutcome;
  actor: AuditActor;
  patientId?: number | null;
  reportId?: number | null;
  clientAddress?: string;
}

export interface AuditRow {
  id: number;
  at: string;
  user_id: number | null;
  username: string | null;
  role: string | null;
  action: AuditAction;
  patient_id: number | null;
  report_id: number | null;
  outcome: AuditOutcome;
  client_address: string;
}

function idOrNull(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : null;
}

/**
 * Writes one entry. Throws when the insert fails — callers must let that
 * propagate so the request fails too: an action that cannot be traced does not
 * happen (state-changing routes write the entry in the same transaction as the
 * change, see `runAudited`).
 */
export function recordAudit(db: Database.Database, entry: AuditEntry): void {
  if (!(AUDIT_ACTIONS as readonly string[]).includes(entry.action)) {
    throw new Error("audit: unknown action code");
  }
  // The address comes from the socket, never from a header; anything that is
  // not an IP address is dropped rather than stored.
  const address = entry.clientAddress ?? "";
  db.prepare(
    `INSERT INTO audit_log
       (user_id, username, role, action, patient_id, report_id, outcome, client_address)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    idOrNull(entry.actor.userId),
    entry.actor.username,
    entry.actor.role,
    entry.action,
    idOrNull(entry.patientId),
    idOrNull(entry.reportId),
    entry.outcome,
    isIP(address) !== 0 ? address : "",
  );
}

/**
 * Runs a state change and its audit entry as one SQLite transaction: if the
 * entry cannot be written the change is rolled back and the error propagates.
 * `entry` receives the result of `change`, and may return null when there is
 * nothing to trace (an idempotent call that changed nothing).
 */
export function runAudited<T>(
  db: Database.Database,
  change: () => T,
  entry: (result: T) => AuditEntry | null,
): T {
  return db.transaction(() => {
    const result = change();
    const audit = entry(result);
    if (audit) recordAudit(db, audit);
    return result;
  })();
}

export const AUDIT_TAIL_DEFAULT = 50;
export const AUDIT_TAIL_MAX = 10_000;

/** Most recent entries, returned oldest first (the order a log is read in). */
export function tailAudit(
  db: Database.Database,
  { limit = AUDIT_TAIL_DEFAULT, patientId }: { limit?: number; patientId?: number } = {},
): AuditRow[] {
  const bounded = Math.max(1, Math.min(AUDIT_TAIL_MAX, Math.trunc(limit)));
  const rows =
    patientId === undefined
      ? db.prepare("SELECT * FROM audit_log ORDER BY id DESC LIMIT ?").all(bounded)
      : db
          .prepare("SELECT * FROM audit_log WHERE patient_id = ? ORDER BY id DESC LIMIT ?")
          .all(patientId, bounded);
  return (rows as AuditRow[]).reverse();
}
