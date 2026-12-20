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
 * AUDIT HOOK (roadmap B2): this is the single place where the audit-log entry
 * for an archive or a restore is to be written, once accounts exist to say who
 * did it — after the state change below, and only when the call really changed
 * something (`isArchived(before) !== isArchived(after)`; both are idempotent).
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
  const after = (
    action === "archive" ? archivePatient(db, id) : restorePatient(db, id)
  ) as PatientRow;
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
    res.status(201).json(createPatient(db, result.data));
  });

  router.get("/", (req: Request, res: Response) => {
    const result = validatePatientListQuery(req.query);
    if (!result.valid) {
      res.status(400).json({ error: result.error });
      return;
    }
    res.status(200).json(listPatients(db, result.data));
  });

  router.get("/:id", (req: Request, res: Response) => {
    const id = parsePatientId(req.params.id as string);
    const patient = id === undefined ? undefined : getPatient(db, id);
    if (!patient) {
      res.status(404).json({ error: "PATIENT_NOT_FOUND" });
      return;
    }
    res
      .status(200)
      .json({ ...patient, riskFactors: getLatestRiskFactors(db, id as number) ?? null });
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
    const patient = updatePatient(db, id, result.data);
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
    res.status(201).json(createRiskFactorsEntry(db, id, result.data));
  });

  return router;
}
