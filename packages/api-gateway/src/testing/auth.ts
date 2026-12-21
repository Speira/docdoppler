import supertest from "supertest";
import type Database from "better-sqlite3";
import type { Express } from "express";
import { hashPassword, type ScryptParams } from "../auth/passwords.js";
import { sessionCookieName } from "../auth/cookie.js";
import { DEFAULT_AUTH_SETTINGS } from "../config.js";
import { createSession } from "../db/sessions.js";
import { createUser, getUserByUsername, type Role, type UserRow } from "../db/users.js";

// Test-only helpers: accounts and sessions written straight to the database,
// so route tests do not pay for a password hash on every request.

/** Cheap scrypt cost for tests that really sign in. Never used by the app. */
export const TEST_SCRYPT_PARAMS: ScryptParams = { N: 1024, r: 8, p: 1 };

export const TEST_PASSWORD = "mot-de-passe-de-test";

/** A stored hash no password can match — for accounts that never sign in by password. */
const UNUSABLE_HASH = "!";

export function testUsername(role: Role): string {
  return `test-${role}`;
}

/** The test account of a role, created on first use (no usable password). */
export function ensureTestUser(db: Database.Database, role: Role): UserRow {
  return (
    getUserByUsername(db, testUsername(role)) ??
    createUser(db, {
      username: testUsername(role),
      display_name: role === "doctor" ? "Dr Test" : "Secrétaire Test",
      role,
      password_hash: UNUSABLE_HASH,
    })
  );
}

/** An account that can sign in through `POST /api/auth/login` with `password`. */
export async function createUserWithPassword(
  db: Database.Database,
  username: string,
  role: Role,
  password: string = TEST_PASSWORD,
): Promise<UserRow> {
  return createUser(db, {
    username,
    display_name: username,
    role,
    password_hash: await hashPassword(password, TEST_SCRYPT_PARAMS),
  });
}

/** Opens a session for the role's test account; returns the `Cookie` header value. */
export function sessionCookieFor(
  db: Database.Database,
  role: Role = "doctor",
  now: number = Date.now(),
): string {
  const user = ensureTestUser(db, role);
  const token = createSession(db, user.id, now);
  return `${sessionCookieName(DEFAULT_AUTH_SETTINGS)}=${token}`;
}

/**
 * A supertest client already signed in as `role` (doctor by default — the role
 * allowed everything). Use it wherever a test used to call `supertest(app)`.
 */
export function signedIn(app: Express, db: Database.Database, role: Role = "doctor") {
  // `supertest(app)` rather than `supertest.agent(app)`: no cookie jar, so the
  // session only exists because this header says so.
  const cookie = sessionCookieFor(db, role);
  const client = supertest(app);
  return {
    get: (url: string) => client.get(url).set("Cookie", cookie),
    post: (url: string) => client.post(url).set("Cookie", cookie),
    put: (url: string) => client.put(url).set("Cookie", cookie),
    patch: (url: string) => client.patch(url).set("Cookie", cookie),
    delete: (url: string) => client.delete(url).set("Cookie", cookie),
    options: (url: string) => client.options(url).set("Cookie", cookie),
    head: (url: string) => client.head(url).set("Cookie", cookie),
    cookie,
  };
}
