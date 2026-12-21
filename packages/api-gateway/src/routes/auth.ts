import { Router, type Request, type Response } from "express";
import type Database from "better-sqlite3";
import { ANONYMOUS_ACTOR, recordAudit, type AuditActor } from "../audit/audit.js";
import {
  actorFromUser,
  auditEntry,
  clientAddressOf,
  sessionOf,
} from "../auth/context.js";
import {
  clearSessionCookie,
  readSessionToken,
  setSessionCookie,
} from "../auth/cookie.js";
import { LoginQueue, LoginQueueFullError } from "../auth/login-queue.js";
import {
  DEFAULT_SCRYPT_PARAMS,
  hashPassword,
  PASSWORD_MAX_LENGTH,
  verifyPassword,
  type ScryptParams,
} from "../auth/passwords.js";
import type { AuthSettings } from "../config.js";
import {
  createSession,
  deleteExpiredSessions,
  deleteSession,
  deleteSessionByToken,
  findSession,
  type ActiveSession,
} from "../db/sessions.js";
import {
  clearFailedLogins,
  countUsers,
  getUserById,
  getUserByUsername,
  isLocked,
  normalizeUsername,
  registerFailedLogin,
  toPublicUser,
} from "../db/users.js";
import { FailureTracker, WindowLimiter } from "../security/rate-limit.js";

export type AuthRouterDeps = {
  db: Database.Database;
  settings: AuthSettings;
  now: () => number;
  /** Cost of the decoy hash computed for unknown user names. */
  scryptParams?: ScryptParams;
  /** Password check. Replaced only by tests, to act while it is running. */
  verify?: typeof verifyPassword;
};

/** Sign-in attempts allowed per client address, whatever the user name. */
export const LOGIN_ATTEMPTS_PER_ADDRESS = 20;
export const LOGIN_ATTEMPTS_WINDOW_MS = 5 * 60_000;

const USERNAME_INPUT_MAX_LENGTH = 64;

function sessionBody(session: ActiveSession, settings: AuthSettings) {
  return {
    user: session.user,
    session: {
      expires_at: new Date(session.expiresAt).toISOString(),
      idle_timeout_minutes: Math.round(settings.sessionIdleMs / 60_000),
    },
  };
}

export function createAuthRouter({
  db,
  settings,
  now,
  scryptParams = DEFAULT_SCRYPT_PARAMS,
  verify = verifyPassword,
}: AuthRouterDeps): Router {
  const router = Router();
  const addressLimiter = new WindowLimiter(
    LOGIN_ATTEMPTS_PER_ADDRESS,
    LOGIN_ATTEMPTS_WINDOW_MS,
  );
  const unknownNames = new FailureTracker(settings.lockoutThreshold, settings.lockoutMs);
  const attempts = new LoginQueue();

  // Verifying against this costs the same as verifying a real account's hash,
  // so the response time does not tell whether a user name exists.
  let decoyHash: Promise<string> | undefined;
  const burnDecoy = async (password: string): Promise<void> => {
    decoyHash ??= hashPassword("decoy-password-never-valid", scryptParams);
    await verifyPassword(password, await decoyHash);
  };

  const tooMany = (res: Response, retryAfterMs: number): void => {
    res.setHeader("Retry-After", String(Math.max(1, Math.ceil(retryAfterMs / 1000))));
    res.status(429).json({ error: "TOO_MANY_ATTEMPTS" });
  };

  const auditLogin = (
    req: Request,
    action: "LOGIN_SUCCESS" | "LOGIN_FAILURE" | "ACCOUNT_LOCKED",
    outcome: "success" | "failure" | "denied",
    actor: AuditActor,
  ): void => {
    recordAudit(db, { action, outcome, actor, clientAddress: clientAddressOf(req) });
  };

  // Public: lets the sign-in screen say that no account exists yet.
  router.get("/status", (_req: Request, res: Response) => {
    res.status(200).json({ setup_required: countUsers(db) === 0 });
  });

  router.post("/login", async (req: Request, res: Response) => {
    const limit = addressLimiter.hit(clientAddressOf(req), now());
    if (!limit.allowed) {
      // Not written to the audit log: this refusal is exactly what a flood
      // produces, and the log is append-only.
      tooMany(res, limit.retryAfterMs);
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const { username: rawUsername, password } = body;
    if (
      typeof rawUsername !== "string" ||
      typeof password !== "string" ||
      rawUsername.trim() === "" ||
      password === "" ||
      rawUsername.length > USERNAME_INPUT_MAX_LENGTH ||
      password.length > PASSWORD_MAX_LENGTH
    ) {
      res.status(400).json({ error: "CREDENTIALS_REQUIRED" });
      return;
    }
    const username = normalizeUsername(rawUsername);

    // One attempt at a time per user name — known or not, so that waiting in
    // line says nothing about whether the account exists. See login-queue.ts.
    try {
      await attempts.run(username, () => attempt(req, res, username, password));
    } catch (error) {
      if (!(error instanceof LoginQueueFullError)) throw error;
      // Nothing was evaluated, so nothing is counted or audited.
      tooMany(res, 1000);
    }
  });

  /** One sign-in attempt, run strictly after the previous one for `username`. */
  async function attempt(
    req: Request,
    res: Response,
    username: string,
    password: string,
  ): Promise<void> {
    // Read here, not before queueing: the attempts ahead in the line may have
    // just locked the account.
    const at = now();
    const user = getUserByUsername(db, username);

    // Unknown or disabled: same work, same answers, same lockout as a real
    // account with a wrong password. What was typed as the user name is never
    // stored (people do type their password in the wrong box).
    if (!user || user.disabled === 1) {
      await burnDecoy(password);
      const lockedFor = unknownNames.lockedFor(username, at);
      const actor = user ? actorFromUser(toPublicUser(user)) : ANONYMOUS_ACTOR;
      if (lockedFor > 0) {
        auditLogin(req, "LOGIN_FAILURE", "denied", actor);
        tooMany(res, lockedFor);
        return;
      }
      unknownNames.fail(username, at);
      auditLogin(req, "LOGIN_FAILURE", "failure", actor);
      res.status(401).json({ error: "INVALID_CREDENTIALS" });
      return;
    }

    const actor = actorFromUser(toPublicUser(user));
    if (isLocked(user, at)) {
      // Even the right password is refused while locked.
      await burnDecoy(password);
      auditLogin(req, "LOGIN_FAILURE", "denied", actor);
      tooMany(res, (user.locked_until as number) - at);
      return;
    }

    if (!(await verify(password, user.password_hash))) {
      db.transaction(() => {
        const locked = registerFailedLogin(
          db,
          user.id,
          at,
          settings.lockoutThreshold,
          settings.lockoutMs,
        );
        auditLogin(req, "LOGIN_FAILURE", "failure", actor);
        if (locked) auditLogin(req, "ACCOUNT_LOCKED", "success", actor);
      })();
      res.status(401).json({ error: "INVALID_CREDENTIALS" });
      return;
    }

    // The password matched the hash read *before* scrypt ran. The queue keeps
    // other sign-ins of this process out of that gap, but not the `users` CLI
    // (another process: passwd, disable) — so the account is read again, in
    // the same transaction that opens the session, and the session is refused
    // unless it is still the account that was verified.
    type Outcome =
      | { kind: "session"; token: string; at: number }
      | { kind: "refused" }
      | { kind: "locked"; retryAfterMs: number };
    const outcome = db.transaction((): Outcome => {
      const when = now();
      const current = getUserById(db, user.id);
      if (
        !current ||
        current.disabled === 1 ||
        current.password_hash !== user.password_hash
      ) {
        // Not counted as a failed guess: the account changed, the caller did
        // not guess wrong against its current password.
        auditLogin(req, "LOGIN_FAILURE", "failure", actor);
        return { kind: "refused" };
      }
      if (isLocked(current, when)) {
        auditLogin(req, "LOGIN_FAILURE", "denied", actor);
        return { kind: "locked", retryAfterMs: (current.locked_until as number) - when };
      }
      clearFailedLogins(db, user.id);
      // A new token on every sign-in; whatever session this browser held ends.
      const previous = readSessionToken(req, settings);
      if (previous !== undefined) deleteSessionByToken(db, previous);
      deleteExpiredSessions(db, when, settings);
      const created = createSession(db, user.id, when);
      auditLogin(req, "LOGIN_SUCCESS", "success", actor);
      return { kind: "session", token: created, at: when };
    })();

    if (outcome.kind === "refused") {
      res.status(401).json({ error: "INVALID_CREDENTIALS" });
      return;
    }
    if (outcome.kind === "locked") {
      tooMany(res, outcome.retryAfterMs);
      return;
    }
    setSessionCookie(res, outcome.token, settings);
    const lookup = findSession(db, outcome.token, outcome.at, settings, { touch: false });
    if (lookup.state !== "active") throw new Error("session was not created");
    res.status(200).json(sessionBody(lookup.session, settings));
  }

  router.get("/me", (_req: Request, res: Response) => {
    const session = sessionOf(res) as ActiveSession;
    res.status(200).json(sessionBody(session, settings));
  });

  router.post("/logout", (req: Request, res: Response) => {
    const session = sessionOf(res) as ActiveSession;
    db.transaction(() => {
      deleteSession(db, session.id);
      recordAudit(db, auditEntry(req, res, "LOGOUT"));
    })();
    clearSessionCookie(res, settings);
    res.status(204).end();
  });

  return router;
}
