import { beforeEach, describe, expect, it } from "vitest";
import supertest from "supertest";
import express from "express";
import type Database from "better-sqlite3";
import type { Express } from "express";
import { createApp } from "../app.js";
import { hashPassword, verifyPassword } from "../auth/passwords.js";
import { DEFAULT_AUTH_SETTINGS } from "../config.js";
import { hashToken } from "../db/sessions.js";
import { createConnection } from "../db/index.js";
import { setDisabled, setPasswordHash, type UserRow } from "../db/users.js";
import {
  createUserWithPassword,
  TEST_PASSWORD,
  TEST_SCRYPT_PARAMS,
} from "../testing/auth.js";
import { createAuthRouter, LOGIN_ATTEMPTS_PER_ADDRESS } from "./auth.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

describe("authentication", () => {
  let db: Database.Database;
  let app: Express;
  let clock: number;

  const login = (username: string, password: string = TEST_PASSWORD) =>
    supertest(app).post("/api/auth/login").send({ username, password });

  const cookieOf = (response: supertest.Response): string => {
    const header = response.headers["set-cookie"] as unknown as string[] | undefined;
    const cookie = header?.find((value) => value.startsWith("docdoppler_session="));
    if (!cookie) throw new Error("no session cookie in the response");
    return cookie.split(";")[0];
  };

  const audit = () =>
    db
      .prepare("SELECT action, outcome, user_id, username, role FROM audit_log ORDER BY id")
      .all() as { action: string; outcome: string; user_id: number | null; username: string | null; role: string | null }[];

  beforeEach(async () => {
    db = createConnection(":memory:");
    clock = Date.parse("2026-12-21T09:00:00Z");
    app = createApp(db, {
      now: () => clock,
      scryptParams: TEST_SCRYPT_PARAMS,
      log: () => {},
    });
    await createUserWithPassword(db, "dr.martin", "doctor");
    await createUserWithPassword(db, "accueil", "secretary");
  });

  describe("GET /api/auth/status", () => {
    it("says when no account exists yet, without a session", async () => {
      const emptyDb = createConnection(":memory:");
      const emptyApp = createApp(emptyDb, { log: () => {} });
      const response = await supertest(emptyApp).get("/api/auth/status");
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ setup_required: true });

      // The server is up and still refuses everything else.
      expect((await supertest(emptyApp).get("/api/patients")).status).toBe(401);
      const attempt = await supertest(emptyApp)
        .post("/api/auth/login")
        .send({ username: "admin", password: "admin-admin-admin" });
      expect(attempt.status).toBe(401);
    });

    it("says nothing more once accounts exist", async () => {
      const response = await supertest(app).get("/api/auth/status");
      expect(response.body).toEqual({ setup_required: false });
    });
  });

  describe("POST /api/auth/login", () => {
    it("opens a session and returns the user, never the hash", async () => {
      const response = await login("dr.martin");
      expect(response.status).toBe(200);
      expect(response.body.user).toEqual({
        id: expect.any(Number),
        username: "dr.martin",
        display_name: "dr.martin",
        role: "doctor",
      });
      expect(response.body.session.idle_timeout_minutes).toBe(30);
      expect(response.body.session.expires_at).toBe("2026-12-21T09:30:00.000Z");
      expect(JSON.stringify(response.body)).not.toContain("scrypt");

      const me = await supertest(app).get("/api/auth/me").set("Cookie", cookieOf(response));
      expect(me.status).toBe(200);
      expect(me.body.user.role).toBe("doctor");
    });

    it("sets an HttpOnly, SameSite=Strict, Path=/ cookie — not Secure by default", async () => {
      const response = await login("dr.martin");
      const [cookie] = response.headers["set-cookie"] as unknown as string[];
      expect(cookie).toMatch(/^docdoppler_session=[A-Za-z0-9_-]{43}; /);
      expect(cookie).toContain("HttpOnly");
      expect(cookie).toContain("SameSite=Strict");
      expect(cookie).toContain("Path=/");
      expect(cookie).toContain(`Max-Age=${12 * 3600}`);
      expect(cookie).not.toContain("Secure");
      expect(cookie).not.toContain("Domain");
    });

    it("adds Secure and the __Host- prefix when SESSION_COOKIE_SECURE is on", async () => {
      const secureApp = createApp(db, {
        auth: { cookieSecure: true },
        scryptParams: TEST_SCRYPT_PARAMS,
        log: () => {},
      });
      const response = await supertest(secureApp)
        .post("/api/auth/login")
        .send({ username: "dr.martin", password: TEST_PASSWORD });
      const [cookie] = response.headers["set-cookie"] as unknown as string[];
      expect(cookie).toMatch(/^__Host-docdoppler_session=/);
      expect(cookie).toContain("; Secure");

      const me = await supertest(secureApp)
        .get("/api/auth/me")
        .set("Cookie", cookie.split(";")[0]);
      expect(me.status).toBe(200);
    });

    it("stores only a hash of the token", async () => {
      const response = await login("dr.martin");
      const token = cookieOf(response).split("=")[1];
      const rows = db.prepare("SELECT token_hash FROM sessions").all() as { token_hash: string }[];
      expect(rows).toEqual([{ token_hash: hashToken(token) }]);
      expect(rows[0].token_hash).not.toContain(token);
    });

    it("ignores case and surrounding spaces in the user name", async () => {
      expect((await login("  Dr.Martin ")).status).toBe(200);
    });

    it("answers a wrong password and an unknown user identically", async () => {
      const wrong = await login("dr.martin", "not-the-password");
      const unknown = await login("nobody", "not-the-password");
      for (const response of [wrong, unknown]) {
        expect(response.status).toBe(401);
        expect(response.body).toEqual({ error: "INVALID_CREDENTIALS" });
        expect(response.headers["set-cookie"]).toBeUndefined();
      }
    });

    it("refuses a disabled account like an unknown one", async () => {
      const user = db.prepare("SELECT id FROM users WHERE username = 'accueil'").get() as { id: number };
      setDisabled(db, user.id, true);
      const response = await login("accueil");
      expect(response.status).toBe(401);
      expect(response.body).toEqual({ error: "INVALID_CREDENTIALS" });
    });

    it.each([
      {},
      { username: "dr.martin" },
      { password: TEST_PASSWORD },
      { username: "", password: TEST_PASSWORD },
      { username: "dr.martin", password: "" },
      { username: 12, password: TEST_PASSWORD },
      { username: "x".repeat(65), password: TEST_PASSWORD },
      { username: "dr.martin", password: "x".repeat(257) },
    ])("rejects the incomplete body %j", async (body) => {
      const response = await supertest(app).post("/api/auth/login").send(body);
      expect(response.status).toBe(400);
      expect(response.body).toEqual({ error: "CREDENTIALS_REQUIRED" });
    });

    it("gives every sign-in a new token and ends the browser's previous session", async () => {
      const first = cookieOf(await login("dr.martin"));
      const second = await supertest(app)
        .post("/api/auth/login")
        .set("Cookie", first)
        .send({ username: "accueil", password: TEST_PASSWORD });
      expect(cookieOf(second)).not.toBe(first);
      expect((await supertest(app).get("/api/auth/me").set("Cookie", first)).status).toBe(401);
      const me = await supertest(app).get("/api/auth/me").set("Cookie", cookieOf(second));
      expect(me.body.user.role).toBe("secretary");
    });

    it("never stores what was typed as the user name of an unknown account", async () => {
      await login("MonMotDePasseTapeAuMauvaisEndroit", "x-x-x-x-x-x");
      expect(JSON.stringify(db.prepare("SELECT * FROM audit_log").all())).not.toMatch(
        /MotDePasse/i,
      );
      expect(audit()).toEqual([
        { action: "LOGIN_FAILURE", outcome: "failure", user_id: null, username: null, role: null },
      ]);
    });
  });

  describe("lockout", () => {
    it("locks an account for 15 minutes after 5 consecutive failures", async () => {
      for (let attempt = 0; attempt < 5; attempt++) {
        expect((await login("dr.martin", "wrong-password")).status).toBe(401);
      }
      const locked = await login("dr.martin");
      expect(locked.status).toBe(429);
      expect(locked.body).toEqual({ error: "TOO_MANY_ATTEMPTS" });
      expect(locked.headers["retry-after"]).toBe("900");
      expect(locked.headers["set-cookie"]).toBeUndefined();

      clock += 14 * MINUTE;
      expect((await login("dr.martin")).status).toBe(429);
      clock += MINUTE + 1;
      expect((await login("dr.martin")).status).toBe(200);

      expect(audit().map((row) => `${row.action}/${row.outcome}`)).toEqual([
        "LOGIN_FAILURE/failure",
        "LOGIN_FAILURE/failure",
        "LOGIN_FAILURE/failure",
        "LOGIN_FAILURE/failure",
        "LOGIN_FAILURE/failure",
        "ACCOUNT_LOCKED/success",
        "LOGIN_FAILURE/denied",
        "LOGIN_FAILURE/denied",
        "LOGIN_SUCCESS/success",
      ]);
    });

    it("counts consecutive failures only: a success resets the counter", async () => {
      for (let attempt = 0; attempt < 4; attempt++) await login("dr.martin", "wrong-password");
      expect((await login("dr.martin")).status).toBe(200);
      for (let attempt = 0; attempt < 4; attempt++) await login("dr.martin", "wrong-password");
      expect((await login("dr.martin")).status).toBe(200);
    });

    it("does not lock the other account", async () => {
      for (let attempt = 0; attempt < 5; attempt++) await login("dr.martin", "wrong-password");
      expect((await login("accueil")).status).toBe(200);
    });

    it("locks an unknown user name the same way, so lockout reveals nothing", async () => {
      const statuses: number[] = [];
      for (let attempt = 0; attempt < 6; attempt++) {
        statuses.push((await login("nobody", "wrong-password")).status);
      }
      expect(statuses).toEqual([401, 401, 401, 401, 401, 429]);
    });

    it("honours a configured threshold and duration", async () => {
      const strictApp = createApp(db, {
        auth: { lockoutThreshold: 2, lockoutMs: 60_000 },
        now: () => clock,
        scryptParams: TEST_SCRYPT_PARAMS,
        log: () => {},
      });
      const attempt = (password: string) =>
        supertest(strictApp).post("/api/auth/login").send({ username: "accueil", password });
      await attempt("wrong-password");
      await attempt("wrong-password");
      const locked = await attempt(TEST_PASSWORD);
      expect(locked.status).toBe(429);
      expect(locked.headers["retry-after"]).toBe("60");
    });

    it("evaluates no more than the threshold of parallel guesses", async () => {
      // Fewer than the per-address limit, more than the lockout threshold.
      const guesses = 12;
      const responses = await Promise.all(
        Array.from({ length: guesses }, (_, index) => login("dr.martin", `wrong-${index}`)),
      );
      const statuses = responses.map((response) => response.status).sort();
      expect(statuses).toEqual([...Array(5).fill(401), ...Array(guesses - 5).fill(429)]);

      // Exactly five were checked against the password; the rest met the lock.
      const outcomes = audit().map((row) => `${row.action}/${row.outcome}`);
      expect(outcomes.filter((entry) => entry === "LOGIN_FAILURE/failure")).toHaveLength(5);
      expect(outcomes.filter((entry) => entry === "ACCOUNT_LOCKED/success")).toHaveLength(1);
      expect(outcomes.filter((entry) => entry === "LOGIN_FAILURE/denied")).toHaveLength(guesses - 5);
      expect(outcomes.indexOf("ACCOUNT_LOCKED/success")).toBe(5);

      const row = db
        .prepare("SELECT failed_logins, locked_until FROM users WHERE username = 'dr.martin'")
        .get() as { failed_logins: number; locked_until: number | null };
      expect(row).toEqual({ failed_logins: 0, locked_until: clock + 15 * MINUTE });
      expect(db.prepare("SELECT COUNT(*) AS n FROM sessions").get()).toEqual({ n: 0 });
    });

    it("bounds parallel guesses on an unknown user name the same way", async () => {
      const responses = await Promise.all(
        Array.from({ length: 12 }, (_, index) => login("nobody", `wrong-${index}`)),
      );
      const statuses = responses.map((response) => response.status).sort();
      expect(statuses).toEqual([...Array(5).fill(401), ...Array(7).fill(429)]);
    });

    it("limits sign-in attempts per client address, whatever the user name", async () => {
      for (let attempt = 0; attempt < LOGIN_ATTEMPTS_PER_ADDRESS; attempt++) {
        await login(`someone-${attempt}`, "wrong-password");
      }
      const blocked = await login("dr.martin");
      expect(blocked.status).toBe(429);
      expect(blocked.body).toEqual({ error: "TOO_MANY_ATTEMPTS" });
      expect(Number(blocked.headers["retry-after"])).toBeGreaterThan(0);

      clock += 5 * MINUTE + 1;
      expect((await login("dr.martin")).status).toBe(200);
    });
  });

  describe("account changed while the password was being verified", () => {
    // The real router behind a JSON parser, with a password check that lets
    // the test act at the exact moment scrypt would be running.
    let duringVerify: () => void;
    let evaluations: number;
    let direct: Express;

    const directLogin = (username: string, password: string = TEST_PASSWORD) =>
      supertest(direct).post("/login").send({ username, password });

    const martin = () =>
      db.prepare("SELECT * FROM users WHERE username = 'dr.martin'").get() as UserRow;
    const sessionCount = () =>
      (db.prepare("SELECT COUNT(*) AS n FROM sessions").get() as { n: number }).n;

    beforeEach(() => {
      duringVerify = () => {};
      evaluations = 0;
      direct = express();
      direct.use(express.json());
      direct.use(
        createAuthRouter({
          db,
          settings: DEFAULT_AUTH_SETTINGS,
          now: () => clock,
          scryptParams: TEST_SCRYPT_PARAMS,
          verify: async (password, stored) => {
            evaluations += 1;
            const matches = await verifyPassword(password, stored);
            duringVerify();
            return matches;
          },
        }),
      );
    });

    it("opens a session when nothing changed", async () => {
      const response = await directLogin("dr.martin");
      expect(response.status).toBe(200);
      expect(sessionCount()).toBe(1);
    });

    it("refuses the right password when the account was disabled meanwhile", async () => {
      duringVerify = () => setDisabled(db, martin().id, true);
      const response = await directLogin("dr.martin");
      expect(response.status).toBe(401);
      expect(response.body).toEqual({ error: "INVALID_CREDENTIALS" });
      expect(response.headers["set-cookie"]).toBeUndefined();
      expect(sessionCount()).toBe(0);
      expect(audit().map((row) => `${row.action}/${row.outcome}`)).toEqual([
        "LOGIN_FAILURE/failure",
      ]);
    });

    it("refuses the old password when it was changed meanwhile", async () => {
      const replacement = await hashPassword("un-nouveau-mot-de-passe", TEST_SCRYPT_PARAMS);
      duringVerify = () => setPasswordHash(db, martin().id, replacement);
      const response = await directLogin("dr.martin");
      expect(response.status).toBe(401);
      expect(response.body).toEqual({ error: "INVALID_CREDENTIALS" });
      expect(response.headers["set-cookie"]).toBeUndefined();
      expect(sessionCount()).toBe(0);
      // The caller did not guess wrong against the current password.
      expect(martin().failed_logins).toBe(0);

      duringVerify = () => {};
      expect((await directLogin("dr.martin", "un-nouveau-mot-de-passe")).status).toBe(200);
    });

    it("refuses the right password when the account was locked meanwhile", async () => {
      duringVerify = () => {
        db.prepare("UPDATE users SET locked_until = ? WHERE username = 'dr.martin'").run(
          clock + 10 * MINUTE,
        );
      };
      const response = await directLogin("dr.martin");
      expect(response.status).toBe(429);
      expect(response.body).toEqual({ error: "TOO_MANY_ATTEMPTS" });
      expect(response.headers["retry-after"]).toBe("600");
      expect(response.headers["set-cookie"]).toBeUndefined();
      expect(sessionCount()).toBe(0);
      // The lock set by the other process is left as it is.
      expect(martin().locked_until).toBe(clock + 10 * MINUTE);
      expect(audit().map((row) => `${row.action}/${row.outcome}`)).toEqual([
        "LOGIN_FAILURE/denied",
      ]);
    });

    it("checks at most the threshold of parallel guesses against the real hash", async () => {
      const responses = await Promise.all(
        Array.from({ length: 12 }, (_, index) => directLogin("dr.martin", `wrong-${index}`)),
      );
      expect(evaluations).toBe(5);
      expect(responses.filter((response) => response.status === 401)).toHaveLength(5);
      expect(responses.filter((response) => response.status === 429)).toHaveLength(7);
    });

    it("gives no session to the right password sent among parallel wrong ones once locked", async () => {
      // The right password is one of 12 parallel attempts, in no known order.
      // Either it was evaluated before the fifth failure (a session, and the
      // counter restarts) or the account was locked first (no session) — but
      // never a session for an attempt that started after the lock.
      const responses = await Promise.all([
        ...Array.from({ length: 11 }, (_, index) => directLogin("dr.martin", `wrong-${index}`)),
        directLogin("dr.martin"),
      ]);
      const opened = responses.filter((response) => response.status === 200).length;
      expect(sessionCount()).toBe(opened);
      expect(opened).toBeLessThanOrEqual(1);
      const order = audit().map((row) => `${row.action}/${row.outcome}`);
      const lockedAt = order.indexOf("ACCOUNT_LOCKED/success");
      expect(lockedAt).toBeGreaterThan(-1);
      expect(order.slice(lockedAt + 1)).not.toContain("LOGIN_SUCCESS/success");
      expect(order.slice(lockedAt + 1)).not.toContain("LOGIN_FAILURE/failure");
    });
  });

  describe("session lifetime", () => {
    it("ends after 30 idle minutes, and says so once", async () => {
      const cookie = cookieOf(await login("dr.martin"));
      clock += 29 * MINUTE;
      expect((await supertest(app).get("/api/auth/me").set("Cookie", cookie)).status).toBe(200);
      // Activity restarted the idle clock.
      clock += 29 * MINUTE;
      expect((await supertest(app).get("/api/patients").set("Cookie", cookie)).status).toBe(200);

      clock += 30 * MINUTE;
      const expired = await supertest(app).get("/api/patients").set("Cookie", cookie);
      expect(expired.status).toBe(401);
      expect(expired.body).toEqual({ error: "SESSION_EXPIRED" });
      expect((expired.headers["set-cookie"] as unknown as string[])[0]).toContain("Max-Age=0");

      const after = await supertest(app).get("/api/patients").set("Cookie", cookie);
      expect(after.body).toEqual({ error: "UNAUTHENTICATED" });
      expect(audit().filter((row) => row.action === "SESSION_EXPIRED")).toHaveLength(1);
      expect(db.prepare("SELECT COUNT(*) AS n FROM sessions").get()).toEqual({ n: 0 });
    });

    it("ends 12 hours after sign-in however active", async () => {
      const cookie = cookieOf(await login("dr.martin"));
      for (let elapsed = 0; elapsed < 12 * HOUR - 20 * MINUTE; elapsed += 20 * MINUTE) {
        clock += 20 * MINUTE;
        const response = await supertest(app).get("/api/auth/me").set("Cookie", cookie);
        expect(response.status).toBe(200);
      }
      clock += 20 * MINUTE;
      const expired = await supertest(app).get("/api/auth/me").set("Cookie", cookie);
      expect(expired.status).toBe(401);
    });

    it("reports the time left, capped by the absolute limit", async () => {
      const cookie = cookieOf(await login("dr.martin"));
      // 28 × 25 min = 11 h 40 of steady use: idle would allow 21:10, the
      // absolute limit says 21:00.
      for (let step = 0; step < 28; step++) {
        clock += 25 * MINUTE;
        await supertest(app).get("/api/auth/me").set("Cookie", cookie);
      }
      const me = await supertest(app).get("/api/auth/me").set("Cookie", cookie);
      expect(me.body.session.expires_at).toBe("2026-12-21T21:00:00.000Z");
    });

    it("removes other expired sessions at the next sign-in", async () => {
      await login("accueil");
      clock += 31 * MINUTE;
      await login("dr.martin");
      expect(db.prepare("SELECT COUNT(*) AS n FROM sessions").get()).toEqual({ n: 1 });
    });

    it("closes the sessions of an account as soon as it is disabled", async () => {
      const cookie = cookieOf(await login("accueil"));
      const user = db.prepare("SELECT id FROM users WHERE username = 'accueil'").get() as { id: number };
      setDisabled(db, user.id, true);
      expect((await supertest(app).get("/api/auth/me").set("Cookie", cookie)).status).toBe(401);
    });
  });

  describe("POST /api/auth/logout", () => {
    it("ends the session on the server and clears the cookie", async () => {
      const cookie = cookieOf(await login("dr.martin"));
      const response = await supertest(app).post("/api/auth/logout").set("Cookie", cookie);
      expect(response.status).toBe(204);
      expect((response.headers["set-cookie"] as unknown as string[])[0]).toMatch(
        /^docdoppler_session=; Max-Age=0/,
      );
      // The old token is dead even if a client kept it.
      expect((await supertest(app).get("/api/auth/me").set("Cookie", cookie)).status).toBe(401);
      expect(audit().at(-1)).toMatchObject({ action: "LOGOUT", username: "dr.martin" });
    });

    it("needs a session", async () => {
      expect((await supertest(app).post("/api/auth/logout")).status).toBe(401);
    });
  });

  describe("CSRF guard on state-changing requests", () => {
    let cookie: string;
    beforeEach(async () => {
      cookie = cookieOf(await login("dr.martin"));
    });
    const patient = { first_name: "Jean", last_name: "Dupont", dob: "1958-03-12", sex: "M" };

    it.each([
      ["application/x-www-form-urlencoded", "first_name=Jean"],
      ["text/plain", JSON.stringify(patient)],
      ["multipart/form-data; boundary=x", "--x--"],
    ])("refuses a %s body", async (contentType, body) => {
      const response = await supertest(app)
        .post("/api/patients")
        .set("Cookie", cookie)
        .set("Content-Type", contentType)
        .send(body);
      expect(response.status).toBe(415);
      expect(response.body).toEqual({ error: "JSON_REQUIRED" });
      expect(db.prepare("SELECT COUNT(*) AS n FROM patients").get()).toEqual({ n: 0 });
    });

    it("refuses a request the browser marks as coming from another origin", async () => {
      const created = await supertest(app).post("/api/patients").set("Cookie", cookie).send(patient);
      const host = "127.0.0.1:3000";
      for (const headers of [
        { Origin: "http://evil.example" },
        { Origin: "http://127.0.0.1:8080" },
        { Origin: "null" },
        { "Sec-Fetch-Site": "cross-site" },
        { "Sec-Fetch-Site": "same-site" },
      ]) {
        const response = await supertest(app)
          .post(`/api/patients/${created.body.id}/archive`)
          .set("Host", host)
          .set("Cookie", cookie)
          .set(headers);
        expect(response.status).toBe(403);
        expect(response.body).toEqual({ error: "CROSS_ORIGIN_REFUSED" });
      }
      const row = db.prepare("SELECT archived_at FROM patients").get() as { archived_at: string | null };
      expect(row.archived_at).toBeNull();
    });

    it("accepts the app's own origin, with or without a body", async () => {
      const host = "192.168.1.20:3000";
      const created = await supertest(app)
        .post("/api/patients")
        .set("Host", host)
        .set("Origin", `http://${host}`)
        .set("Cookie", cookie)
        .send(patient);
      expect(created.status).toBe(201);
      const archived = await supertest(app)
        .post(`/api/patients/${created.body.id}/archive`)
        .set("Host", host)
        .set("Origin", `http://${host}`)
        .set("Sec-Fetch-Site", "same-origin")
        .set("Content-Type", "application/json")
        .set("Cookie", cookie);
      expect(archived.status).toBe(200);
    });

    it("applies to sign-in too", async () => {
      const response = await supertest(app)
        .post("/api/auth/login")
        .set("Origin", "http://evil.example")
        .send({ username: "dr.martin", password: TEST_PASSWORD });
      expect(response.status).toBe(403);
    });

    it("leaves reads alone", async () => {
      const response = await supertest(app)
        .get("/api/patients")
        .set("Cookie", cookie)
        .set("Origin", "http://evil.example");
      expect(response.status).toBe(200);
    });
  });
});
