import { Router, type Request, type Response } from "express";
import type Database from "better-sqlite3";
import {
  createPatient,
  getPatient,
  listPatients,
  updatePatient,
  archivePatient,
  restorePatient,
  isArchived,
  type PatientRow,
  getLatestRiskFactors,
  createRiskFactorsEntry,
} from "../db/patients.js";
import { recordAudit, runAudited } from "../audit/audit.js";
import { auditEntry } from "../auth/context.js";
import {
  validateCreatePatient,
  validateUpdatePatient,
  validateRiskFactorsEntry,
  validatePatientListQuery,
} from "../validation/patients.js";

function parsePatientId(rawId: string): number | undefined {
  const id = Number(rawId);
  return Number.isInteger(id) ? id : undefined;
}

/**
 * The one code path behind both `POST /:id/archive` and `POST /:id/restore`.
 *
 * The audit entry (PATIENT_ARCHIVE / PATIENT_RESTORE) is written here, in the
 * same transaction as the state change, and only when the call really changed
 * something — both routes are idempotent, and a no-op is not an event.
 */
function changeArchiveState(
  db: Database.Database,
  action: "archive" | "restore",
  req: Request,
  res: Response,
): void {
  const id = parsePatientId(req.params.id as string);
  const before = id === undefined ? undefined : getPatient(db, id);
  if (id === undefined || !before) {
    res.status(404).json({ error: "PATIENT_NOT_FOUND" });
    return;
  }
  const after = runAudited(
    db,
    () =>
      (action === "archive" ? archivePatient(db, id) : restorePatient(db, id)) as PatientRow,
    (patient) =>
      isArchived(before) === isArchived(patient)
        ? null
        : auditEntry(
            req,
            res,
            action === "archive" ? "PATIENT_ARCHIVE" : "PATIENT_RESTORE",
            { patientId: id },
          ),
  );
  res.status(200).json(after);
}

export function createPatientsRouter(db: Database.Database): Router {
  const router = Router();

  router.post("/", (req: Request, res: Response) => {
    const result = validateCreatePatient(req.body);
    if (!result.valid) {
      res.status(400).json({ error: result.error });
      return;
    }
    const patient = runAudited(
      db,
      () => createPatient(db, result.data),
      (created) => auditEntry(req, res, "PATIENT_CREATE", { patientId: created.id }),
    );
    res.status(201).json(patient);
  });

  router.get("/", (req: Request, res: Response) => {
    const result = validatePatientListQuery(req.query);
    if (!result.valid) {
      res.status(400).json({ error: result.error });
      return;
    }
    const patients = listPatients(db, result.data);
    // One entry per list call, not one per row.
    recordAudit(db, auditEntry(req, res, "PATIENT_LIST"));
    res.status(200).json(patients);
  });

  router.get("/:id", (req: Request, res: Response) => {
    const id = parsePatientId(req.params.id as string);
    const patient = id === undefined ? undefined : getPatient(db, id);
    if (!patient) {
      res.status(404).json({ error: "PATIENT_NOT_FOUND" });
      return;
    }
    const riskFactors = getLatestRiskFactors(db, id as number) ?? null;
    recordAudit(db, auditEntry(req, res, "PATIENT_READ", { patientId: patient.id }));
    res.status(200).json({ ...patient, riskFactors });
  });

  router.patch("/:id", (req: Request, res: Response) => {
    const id = parsePatientId(req.params.id as string);
    const existing = id === undefined ? undefined : getPatient(db, id);
    if (id === undefined || !existing) {
      res.status(404).json({ error: "PATIENT_NOT_FOUND" });
      return;
    }
    if (isArchived(existing)) {
      res.status(409).json({ error: "PATIENT_ARCHIVED" });
      return;
    }
    const result = validateUpdatePatient(req.body);
    if (!result.valid) {
      res.status(400).json({ error: result.error });
      return;
    }
    const patient = runAudited(
      db,
      () => updatePatient(db, id, result.data),
      () => auditEntry(req, res, "PATIENT_UPDATE", { patientId: id }),
    );
    res.status(200).json(patient);
  });

  // There is deliberately no DELETE route: a patient file and its reports are
  // medical records. Archiving hides the patient from the working lists and
  // freezes the file; restoring undoes it. Both are idempotent.
  router.post("/:id/archive", (req: Request, res: Response) => {
    changeArchiveState(db, "archive", req, res);
  });

  router.post("/:id/restore", (req: Request, res: Response) => {
    changeArchiveState(db, "restore", req, res);
  });

  router.post("/:id/risk-factors", (req: Request, res: Response) => {
    const id = parsePatientId(req.params.id as string);
    const existing = id === undefined ? undefined : getPatient(db, id);
    if (id === undefined || !existing) {
      res.status(404).json({ error: "PATIENT_NOT_FOUND" });
      return;
    }
    if (isArchived(existing)) {
      res.status(409).json({ error: "PATIENT_ARCHIVED" });
      return;
    }
    const result = validateRiskFactorsEntry(req.body);
    if (!result.valid) {
      res.status(400).json({ error: result.error });
      return;
    }
    const entry = runAudited(
      db,
      () => createRiskFactorsEntry(db, id, result.data),
      () => auditEntry(req, res, "RISK_FACTORS_ADD", { patientId: id }),
    );
    res.status(201).json(entry);
  });

  return router;
}
