import type { NextFunction, Request, RequestHandler, Response } from "express";
import type Database from "better-sqlite3";
import { recordAudit } from "../audit/audit.js";
import type { AuthSettings } from "../config.js";
import { findSession } from "../db/sessions.js";
import { isOwnAddress, PROXY_HEADERS } from "../security/local-address.js";
import { WindowLimiter } from "../security/rate-limit.js";
import {
  actorFromUser,
  auditEntry,
  clientAddressOf,
  setMachineCaller,
  setRoutePattern,
  setSession,
} from "./context.js";
import { clearSessionCookie, readSessionToken } from "./cookie.js";
import { findPolicy, roleMayAccess, subjectId, type RoutePolicy } from "./policy.js";

export type GateDeps = {
  db: Database.Database;
  settings: AuthSettings;
  now: () => number;
};

const STATE_CHANGING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * CSRF guard for the API, in front of everything else. The session cookie is
 * SameSite=Strict and the server sends no CORS headers; on top of that a
 * state-changing request is refused when
 *
 * - the browser says it comes from another origin (`Sec-Fetch-Site`, sent on
 *   HTTPS/localhost, or `Origin` ≠ `Host`, sent on every non-GET request even
 *   over plain HTTP) — SameSite alone treats another port of the same host as
 *   "same site", this does not;
 * - it carries a body that is not JSON — the only bodies an HTML form can
 *   send cross-origin without a preflight are urlencoded, multipart and
 *   text/plain.
 *
 * Non-browser callers (curl, the tests) send neither header and are not CSRF
 * vectors: they have no ambient cookie.
 */
export function csrfGuard(req: Request, res: Response, next: NextFunction): void {
  if (!STATE_CHANGING.has(req.method)) return next();

  const fetchSite = req.headers["sec-fetch-site"];
  if (fetchSite !== undefined && fetchSite !== "same-origin") {
    res.status(403).json({ error: "CROSS_ORIGIN_REFUSED" });
    return;
  }
  const origin = req.headers.origin;
  if (origin !== undefined) {
    let originHost: string | undefined;
    try {
      originHost = new URL(origin).host;
    } catch {
      originHost = undefined;
    }
    if (originHost === undefined || originHost !== req.headers.host) {
      res.status(403).json({ error: "CROSS_ORIGIN_REFUSED" });
      return;
    }
  }

  const contentType = req.headers["content-type"];
  const hasBody =
    req.headers["transfer-encoding"] !== undefined ||
    Number(req.headers["content-length"] ?? 0) > 0;
  const isJson = /^application\/json\s*(;|$)/i.test(contentType ?? "");
  if ((hasBody || contentType !== undefined) && !isJson) {
    res.status(415).json({ error: "JSON_REQUIRED" });
    return;
  }
  next();
}

/**
 * The single enforcement point of the access table for one mount point.
 * Order: find the policy line (none → refused), then the session, then the
 * role. Handlers behind it can rely on `sessionOf(res)` being set for every
 * non-public route.
 */
export function createAccessGate(
  { db, settings, now }: GateDeps,
  policies: readonly RoutePolicy[],
  mountPath: string,
): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    const token = readSessionToken(req, settings);
    const lookup =
      token === undefined
        ? ({ state: "none" } as const)
        : findSession(db, token, now(), settings);
    if (lookup.state === "active") setSession(res, lookup.session);

    const policy = findPolicy(policies, req.method, req.path);
    if (policy) setRoutePattern(res, `${mountPath}${policy.path}`);

    if (lookup.state === "expired") {
      // Written once: the session row is gone after this lookup.
      recordAudit(db, {
        action: "SESSION_EXPIRED",
        outcome: "success",
        actor: actorFromUser(lookup.user),
        clientAddress: clientAddressOf(req),
      });
    }
    if (token !== undefined && lookup.state !== "active") clearSessionCookie(res, settings);

    if (policy?.access === "public") return next();

    if (lookup.state !== "active") {
      // Also the answer for a path that matches no policy line: an anonymous
      // caller learns nothing about which routes exist.
      res.status(401).json({
        error: lookup.state === "expired" ? "SESSION_EXPIRED" : "UNAUTHENTICATED",
      });
      return;
    }
    if (!policy) {
      // Default deny: no line in the table, no route — even if a router
      // behind this gate would have answered.
      res.status(404).json({ error: "NOT_FOUND" });
      return;
    }
    if (!roleMayAccess(policy, lookup.session.user.role)) {
      const id = subjectId(policy, req.path);
      recordAudit(
        db,
        auditEntry(
          req,
          res,
          "ACCESS_DENIED",
          {
            patientId: policy.subject === "patient" ? id : null,
            reportId: policy.subject === "report" ? id : null,
          },
          "denied",
        ),
      );
      res.status(403).json({ error: "FORBIDDEN" });
      return;
    }
    next();
  };
}

/**
 * Gate for the unprefixed, credential-less routes used by the DICOM bridge:
 * served only to a connection opened from this machine. A request carrying a
 * reverse-proxy header is refused too — behind a proxy on this machine every
 * request would look local, and that must fail closed rather than open the
 * worklist to the whole LAN.
 */
export function createLocalMachineGate(
  { db, now }: GateDeps,
  policies: readonly RoutePolicy[],
): RequestHandler {
  // A machine that is refused over and over must not be able to fill the
  // append-only log: a few entries per address per window, then silence.
  const deniedLog = new WindowLimiter(5, 5 * 60_000);

  return (req: Request, res: Response, next: NextFunction): void => {
    // Mounted on the route's own path, so the full path is rebuilt here.
    const policy = findPolicy(policies, req.method, `${req.baseUrl}${req.path}`);
    if (!policy || policy.access !== "local-machine") {
      res.status(404).json({ error: "NOT_FOUND" });
      return;
    }
    setRoutePattern(res, policy.path);

    const proxied = PROXY_HEADERS.some((header) => req.headers[header] !== undefined);
    if (proxied || !isOwnAddress(req.socket.remoteAddress)) {
      const address = clientAddressOf(req);
      if (deniedLog.hit(address, now()).allowed) {
        recordAudit(db, auditEntry(req, res, "ACCESS_DENIED", {}, "denied"));
      }
      res.status(403).json({ error: "FORBIDDEN" });
      return;
    }
    setMachineCaller(res);
    next();
  };
}
