import { createHash, randomBytes } from "node:crypto";
import type Database from "better-sqlite3";
import type { PublicUser, Role } from "./users.js";

// Server-side sessions. The browser holds an opaque random token in a cookie;
// the database holds only its SHA-256, so reading the database (or a backup)
// does not give a usable session. Times are Unix milliseconds.

const TOKEN_BYTES = 32;

export type SessionLimits = { sessionIdleMs: number; sessionMaxMs: number };

export interface ActiveSession {
  id: number;
  user: PublicUser;
  createdAt: number;
  lastSeenAt: number;
  /** When the session ends if it is not used again (idle or absolute limit, whichever is first). */
  expiresAt: number;
}

export type SessionLookup =
  | { state: "active"; session: ActiveSession }
  /** The token named a session that has just ended; it has been removed. */
  | { state: "expired"; user: PublicUser }
  | { state: "none" };

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Opens a session and returns the token to put in the cookie (never stored). */
export function createSession(db: Database.Database, userId: number, now: number): string {
  const token = randomBytes(TOKEN_BYTES).toString("base64url");
  db.prepare(
    "INSERT INTO sessions (token_hash, user_id, created_at, last_seen_at) VALUES (?, ?, ?, ?)",
  ).run(hashToken(token), userId, now, now);
  return token;
}

type SessionJoinRow = {
  id: number;
  created_at: number;
  last_seen_at: number;
  user_id: number;
  username: string;
  display_name: string;
  role: Role;
  disabled: 0 | 1;
};

function expiryOf(createdAt: number, lastSeenAt: number, limits: SessionLimits): number {
  return Math.min(createdAt + limits.sessionMaxMs, lastSeenAt + limits.sessionIdleMs);
}

/**
 * Resolves a cookie token. An active session has its idle clock restarted
 * (`touch: false` reads it without doing so); an expired one, or one whose
 * account was disabled, is deleted.
 */
export function findSession(
  db: Database.Database,
  token: string,
  now: number,
  limits: SessionLimits,
  { touch = true }: { touch?: boolean } = {},
): SessionLookup {
  const row = db
    .prepare(
      `SELECT s.id, s.created_at, s.last_seen_at, u.id AS user_id, u.username,
              u.display_name, u.role, u.disabled
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?`,
    )
    .get(hashToken(token)) as SessionJoinRow | undefined;
  if (!row) return { state: "none" };

  const user: PublicUser = {
    id: row.user_id,
    username: row.username,
    display_name: row.display_name,
    role: row.role,
  };
  if (row.disabled === 1 || expiryOf(row.created_at, row.last_seen_at, limits) <= now) {
    db.prepare("DELETE FROM sessions WHERE id = ?").run(row.id);
    return row.disabled === 1 ? { state: "none" } : { state: "expired", user };
  }
  const lastSeenAt = touch ? now : row.last_seen_at;
  if (touch) {
    db.prepare("UPDATE sessions SET last_seen_at = ? WHERE id = ?").run(now, row.id);
  }
  return {
    state: "active",
    session: {
      id: row.id,
      user,
      createdAt: row.created_at,
      lastSeenAt,
      expiresAt: expiryOf(row.created_at, lastSeenAt, limits),
    },
  };
}

export function deleteSession(db: Database.Database, sessionId: number): void {
  db.prepare("DELETE FROM sessions WHERE id = ?").run(sessionId);
}

export function deleteSessionByToken(db: Database.Database, token: string): void {
  db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hashToken(token));
}

/** Removes every session past its idle or absolute limit. Returns how many. */
export function deleteExpiredSessions(
  db: Database.Database,
  now: number,
  limits: SessionLimits,
): number {
  return db
    .prepare("DELETE FROM sessions WHERE created_at <= ? OR last_seen_at <= ?")
    .run(now - limits.sessionMaxMs, now - limits.sessionIdleMs).changes;
}
