import type { AuditAction } from "../audit/audit.js";
import type { Role } from "../db/users.js";

// THE access table. Every route the server exposes is declared here with who
// may call it; `createAccessGate` (gate.ts) enforces it in front of the
// routers, and a request that matches no line is refused before any router
// sees it (default deny). `policy.test.ts` fails when a route is mounted
// without a line here, or a line names a route that does not exist.
//
// Route handlers contain no role checks of their own — change access here.

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/**
 * - `public`: no session needed (sign-in itself).
 * - a list of roles: a session whose account has one of them.
 * - `local-machine`: no session, but only from this machine's own addresses
 *   (the DICOM worklist bridge) — see local-address.ts.
 */
export type Access = "public" | "local-machine" | readonly Role[];

export interface RoutePolicy {
  method: HttpMethod;
  /** Express-style pattern. API routes are relative to `/api`. */
  path: string;
  access: Access;
  /**
   * Audit actions this route writes on success — documentation checked by
   * tests; the entry itself is written by the handler, inside the same
   * transaction as the change.
   */
  audit: readonly AuditAction[];
  /** What the `:id` segment designates, for the "access denied" audit entry. */
  subject?: "patient" | "report";
}

const STAFF: readonly Role[] = ["secretary", "doctor"];
const DOCTOR_ONLY: readonly Role[] = ["doctor"];

/** Routes mounted under `/api`. */
export const API_POLICIES: readonly RoutePolicy[] = [
  // Sign-in
  { method: "GET", path: "/auth/status", access: "public", audit: [] },
  { method: "POST", path: "/auth/login", access: "public", audit: ["LOGIN_SUCCESS"] },
  { method: "GET", path: "/auth/me", access: STAFF, audit: [] },
  { method: "POST", path: "/auth/logout", access: STAFF, audit: ["LOGOUT"] },

  // Patient files: both roles read, create, edit, archive and restore.
  { method: "GET", path: "/patients", access: STAFF, audit: ["PATIENT_LIST"] },
  { method: "POST", path: "/patients", access: STAFF, audit: ["PATIENT_CREATE"] },
  { method: "GET", path: "/patients/:id", access: STAFF, audit: ["PATIENT_READ"], subject: "patient" },
  { method: "PATCH", path: "/patients/:id", access: STAFF, audit: ["PATIENT_UPDATE"], subject: "patient" },
  { method: "POST", path: "/patients/:id/archive", access: STAFF, audit: ["PATIENT_ARCHIVE"], subject: "patient" },
  { method: "POST", path: "/patients/:id/restore", access: STAFF, audit: ["PATIENT_RESTORE"], subject: "patient" },
  { method: "POST", path: "/patients/:id/risk-factors", access: STAFF, audit: ["RISK_FACTORS_ADD"], subject: "patient" },

  // Reports: both roles read the history and download a VALIDATED report's PDF
  // (the secretary prints and sends it). Everything about a draft — writing,
  // reopening, previewing, validating — is the doctor's alone.
  { method: "GET", path: "/patients/:id/reports", access: STAFF, audit: ["REPORT_LIST"], subject: "patient" },
  { method: "POST", path: "/patients/:id/reports", access: DOCTOR_ONLY, audit: ["REPORT_CREATE"], subject: "patient" },
  { method: "GET", path: "/patients/:id/reports/draft", access: DOCTOR_ONLY, audit: ["REPORT_READ"], subject: "patient" },
  { method: "PUT", path: "/reports/:id", access: DOCTOR_ONLY, audit: ["REPORT_UPDATE"], subject: "report" },
  { method: "POST", path: "/reports/:id/validate", access: DOCTOR_ONLY, audit: ["REPORT_VALIDATE"], subject: "report" },
  { method: "GET", path: "/reports/:id/pdf", access: STAFF, audit: ["REPORT_PDF"], subject: "report" },
  { method: "GET", path: "/reports/:id/draft-pdf", access: DOCTOR_ONLY, audit: ["REPORT_DRAFT_PDF"], subject: "report" },

  // Clinic settings: both roles read (the letterhead defaults), only the doctor edits.
  { method: "GET", path: "/settings", access: STAFF, audit: [] },
  { method: "PUT", path: "/settings", access: DOCTOR_ONLY, audit: ["SETTINGS_UPDATE"] },

  // Worklist through the API: a session like everything else.
  { method: "GET", path: "/worklist", access: STAFF, audit: ["WORKLIST_READ"] },
];

/** Routes mounted at the root, outside `/api`. */
export const ROOT_POLICIES: readonly RoutePolicy[] = [
  // The DICOM bridge's URL (BRIDGE_WORKLIST_URL), called without credentials.
  { method: "GET", path: "/worklist", access: "local-machine", audit: ["WORKLIST_READ"] },
];

function segmentsOf(path: string): string[] {
  return path.split("/").filter((segment) => segment !== "");
}

function matches(pattern: string[], actual: string[]): boolean {
  if (pattern.length !== actual.length) return false;
  return pattern.every(
    (segment, index) => segment.startsWith(":") || segment === actual[index],
  );
}

/**
 * The policy line for a request, or undefined (= refused). `path` is the URL
 * path below the mount point, without the query string. Matching is exact and
 * case-sensitive, so it is never more permissive than Express's own routing.
 * HEAD is answered by GET handlers and follows the GET line.
 */
export function findPolicy(
  policies: readonly RoutePolicy[],
  method: string,
  path: string,
): RoutePolicy | undefined {
  const wanted = method === "HEAD" ? "GET" : method;
  const actual = segmentsOf(path);
  return policies.find(
    (policy) => policy.method === wanted && matches(segmentsOf(policy.path), actual),
  );
}

export function roleMayAccess(policy: RoutePolicy, role: Role): boolean {
  return Array.isArray(policy.access) && policy.access.includes(role);
}

/** The value of the pattern's `:id` segment when it is a plain integer. */
export function subjectId(policy: RoutePolicy, path: string): number | null {
  const index = segmentsOf(policy.path).indexOf(":id");
  const raw = index === -1 ? undefined : segmentsOf(path)[index];
  return raw !== undefined && /^\d{1,15}$/.test(raw) ? Number(raw) : null;
}
