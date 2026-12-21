import type { Request, Response } from "express";
import {
  ANONYMOUS_ACTOR,
  MACHINE_ACTOR,
  type AuditAction,
  type AuditActor,
  type AuditEntry,
  type AuditOutcome,
} from "../audit/audit.js";
import type { ActiveSession } from "../db/sessions.js";
import type { PublicUser } from "../db/users.js";
import { normalizeAddress } from "../security/local-address.js";

// What the access gate learned about the caller, carried on `res.locals` for
// the handlers (which never read the cookie themselves).

type Locals = {
  session?: ActiveSession;
  machine?: boolean;
  routePattern?: string;
};

function locals(res: Response): Locals {
  return res.locals as Locals;
}

export function setSession(res: Response, session: ActiveSession): void {
  locals(res).session = session;
}

export function sessionOf(res: Response): ActiveSession | undefined {
  return locals(res).session;
}

/** Marks the request as the local machine-to-machine worklist call. */
export function setMachineCaller(res: Response): void {
  locals(res).machine = true;
}

export function isMachineCaller(res: Response): boolean {
  return locals(res).machine === true;
}

export function setRoutePattern(res: Response, pattern: string): void {
  locals(res).routePattern = pattern;
}

export function routePatternOf(res: Response): string | undefined {
  return locals(res).routePattern;
}

/** The TCP peer address — never taken from a header. */
export function clientAddressOf(req: Request): string {
  return normalizeAddress(req.socket.remoteAddress);
}

export function actorFromUser(user: PublicUser): AuditActor {
  return { userId: user.id, username: user.username, role: user.role };
}

export function actorOf(res: Response): AuditActor {
  const session = sessionOf(res);
  if (session) return actorFromUser(session.user);
  return locals(res).machine ? MACHINE_ACTOR : ANONYMOUS_ACTOR;
}

/** An audit entry for the current request's caller. */
export function auditEntry(
  req: Request,
  res: Response,
  action: AuditAction,
  ids: { patientId?: number | null; reportId?: number | null } = {},
  outcome: AuditOutcome = "success",
): AuditEntry {
  return {
    action,
    outcome,
    actor: actorOf(res),
    patientId: ids.patientId,
    reportId: ids.reportId,
    clientAddress: clientAddressOf(req),
  };
}
