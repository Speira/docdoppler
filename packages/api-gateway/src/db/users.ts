import type Database from "better-sqlite3";

export const ROLES = ["secretary", "doctor"] as const;
export type Role = (typeof ROLES)[number];

export function isRole(value: unknown): value is Role {
  return typeof value === "string" && (ROLES as readonly string[]).includes(value);
}

export interface UserRow {
  id: number;
  username: string;
  display_name: string;
  role: Role;
  password_hash: string;
  disabled: 0 | 1;
  failed_logins: number;
  /** Unix milliseconds; NULL or in the past = not locked. */
  locked_until: number | null;
  created_at: string;
  password_changed_at: string;
}

/** What the API and the session expose about an account — never the hash. */
export interface PublicUser {
  id: number;
  username: string;
  display_name: string;
  role: Role;
}

export function toPublicUser(user: UserRow): PublicUser {
  return {
    id: user.id,
    username: user.username,
    display_name: user.display_name,
    role: user.role,
  };
}

// Lower-case letters, digits, dot, dash, underscore. Kept narrow so that a
// user name can be printed in a terminal and compared without surprises.
const USERNAME_PATTERN = /^[a-z0-9][a-z0-9._-]{1,31}$/;
export const DISPLAY_NAME_MAX_LENGTH = 80;

/** Sign-in is case-insensitive: "Secretaire" and "secretaire" are one account. */
export function normalizeUsername(raw: string): string {
  return raw.trim().toLowerCase();
}

export function isValidUsername(username: string): boolean {
  return USERNAME_PATTERN.test(username);
}

export function countUsers(db: Database.Database): number {
  return (db.prepare("SELECT COUNT(*) AS n FROM users").get() as { n: number }).n;
}

export function listUsers(db: Database.Database): UserRow[] {
  return db.prepare("SELECT * FROM users ORDER BY username").all() as UserRow[];
}

export function getUserByUsername(
  db: Database.Database,
  username: string,
): UserRow | undefined {
  return db
    .prepare("SELECT * FROM users WHERE username = ?")
    .get(normalizeUsername(username)) as UserRow | undefined;
}

export function getUserById(db: Database.Database, id: number): UserRow | undefined {
  return db.prepare("SELECT * FROM users WHERE id = ?").get(id) as UserRow | undefined;
}

export interface CreateUserInput {
  username: string;
  display_name: string;
  role: Role;
  password_hash: string;
}

export function createUser(db: Database.Database, input: CreateUserInput): UserRow {
  const result = db
    .prepare(
      "INSERT INTO users (username, display_name, role, password_hash) VALUES (?, ?, ?, ?)",
    )
    .run(
      normalizeUsername(input.username),
      input.display_name,
      input.role,
      input.password_hash,
    );
  return getUserById(db, Number(result.lastInsertRowid)) as UserRow;
}

function closeSessions(db: Database.Database, userId: number): void {
  db.prepare("DELETE FROM sessions WHERE user_id = ?").run(userId);
}

/** New password: every open session of the account is closed, the lock cleared. */
export function setPasswordHash(
  db: Database.Database,
  userId: number,
  passwordHash: string,
): void {
  db.transaction(() => {
    db.prepare(
      `UPDATE users SET password_hash = ?, password_changed_at = datetime('now'),
         failed_logins = 0, locked_until = NULL
       WHERE id = ?`,
    ).run(passwordHash, userId);
    closeSessions(db, userId);
  })();
}

/** Disabling closes the account's sessions at once; enabling also clears a lock. */
export function setDisabled(db: Database.Database, userId: number, disabled: boolean): void {
  db.transaction(() => {
    if (disabled) {
      db.prepare("UPDATE users SET disabled = 1 WHERE id = ?").run(userId);
      closeSessions(db, userId);
    } else {
      db.prepare(
        "UPDATE users SET disabled = 0, failed_logins = 0, locked_until = NULL WHERE id = ?",
      ).run(userId);
    }
  })();
}

export function isLocked(user: UserRow, now: number): boolean {
  return user.locked_until !== null && user.locked_until > now;
}

/**
 * Counts one failed sign-in. Returns true when this failure is the one that
 * locks the account (the counter then restarts for the next round).
 */
export function registerFailedLogin(
  db: Database.Database,
  userId: number,
  now: number,
  threshold: number,
  lockoutMs: number,
): boolean {
  return db.transaction(() => {
    const row = db
      .prepare("SELECT failed_logins FROM users WHERE id = ?")
      .get(userId) as { failed_logins: number };
    const failures = row.failed_logins + 1;
    if (failures >= threshold) {
      db.prepare(
        "UPDATE users SET failed_logins = 0, locked_until = ? WHERE id = ?",
      ).run(now + lockoutMs, userId);
      return true;
    }
    db.prepare("UPDATE users SET failed_logins = ? WHERE id = ?").run(failures, userId);
    return false;
  })();
}

export function clearFailedLogins(db: Database.Database, userId: number): void {
  db.prepare("UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = ?").run(
    userId,
  );
}
