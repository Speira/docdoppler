import { beforeEach, describe, expect, it } from "vitest";
import supertest from "supertest";
import type Database from "better-sqlite3";
import { createApp } from "../app.js";
import { tailAudit } from "../audit/audit.js";
import { verifyPassword } from "../auth/passwords.js";
import { createConnection } from "../db/index.js";
import { createSession } from "../db/sessions.js";
import { getUserByUsername, registerFailedLogin, type UserRow } from "../db/users.js";
import { signedIn, TEST_SCRYPT_PARAMS } from "../testing/auth.js";
import { formatAuditRow, runAuditCommand } from "./audit-commands.js";
import { cliArguments, CliError } from "./shared.js";
import { runUsersCommand } from "./users-commands.js";

const PASSWORD = "un-mot-de-passe-solide";

describe("users CLI", () => {
  let db: Database.Database;
  let output: string[];

  const run = (args: string[], password: string = PASSWORD) =>
    runUsersCommand(args, {
      db,
      askPassword: async () => password,
      print: (line) => output.push(line),
      scryptParams: TEST_SCRYPT_PARAMS,
    });
  const user = (name: string) => getUserByUsername(db, name) as UserRow;

  beforeEach(() => {
    db = createConnection(":memory:");
    output = [];
  });

  it("creates an account whose password is hashed, never printed", async () => {
    await run(["create", "Dr.Martin", "--role", "doctor", "--name", "Dr Martin"]);
    const created = user("dr.martin");
    expect(created).toMatchObject({ role: "doctor", display_name: "Dr Martin", disabled: 0 });
    expect(created.password_hash).toMatch(/^scrypt\$/);
    expect(await verifyPassword(PASSWORD, created.password_hash)).toBe(true);
    expect(output.join("\n")).not.toContain(PASSWORD);
    expect(JSON.stringify(db.prepare("SELECT * FROM users").all())).not.toContain(PASSWORD);
  });

  it("accepts the options in any position", async () => {
    await run(["create", "--role", "secretary", "accueil"]);
    expect(user("accueil").role).toBe("secretary");
  });

  it("the created account can sign in through the API", async () => {
    await run(["create", "accueil", "--role", "secretary"]);
    const app = createApp(db, { scryptParams: TEST_SCRYPT_PARAMS, log: () => {} });
    const response = await supertest(app)
      .post("/api/auth/login")
      .send({ username: "accueil", password: PASSWORD });
    expect(response.status).toBe(200);
    expect(response.body.user.role).toBe("secretary");
  });

  it.each([
    [["create", "accueil"], /--role must be one of/],
    [["create", "accueil", "--role", "admin"], /--role must be one of/],
    [["create", "--role", "doctor"], /Invalid user name/],
    [["create", "a", "--role", "doctor"], /Invalid user name/],
    [["create", "jean dupont", "--role", "doctor"], /Invalid user name|Unexpected/],
    [["create", "accueil", "--role", "doctor", "extra"], /Unexpected argument/],
    [["create", "accueil", "--role", "doctor", "--password", "x"], /Unexpected argument/],
    [["passwd", "nobody"], /No account named/],
    [["frobnicate"], /Usage/],
    [[], /Usage/],
  ])("refuses %j", async (args, message) => {
    await expect(run(args)).rejects.toThrow(message);
    await expect(run(args)).rejects.toBeInstanceOf(CliError);
    expect(db.prepare("SELECT COUNT(*) AS n FROM users").get()).toEqual({ n: 0 });
  });

  it("refuses a password shorter than 10 characters, and a duplicate user name", async () => {
    await expect(run(["create", "accueil", "--role", "secretary"], "123456789")).rejects.toThrow(
      /at least 10/,
    );
    await run(["create", "accueil", "--role", "secretary"]);
    await expect(run(["create", "ACCUEIL", "--role", "doctor"])).rejects.toThrow(/already exists/);
  });

  it("passwd replaces the password and closes the account's sessions", async () => {
    await run(["create", "accueil", "--role", "secretary"]);
    createSession(db, user("accueil").id, Date.now());
    await run(["passwd", "accueil"], "un-autre-mot-de-passe");
    expect(await verifyPassword(PASSWORD, user("accueil").password_hash)).toBe(false);
    expect(await verifyPassword("un-autre-mot-de-passe", user("accueil").password_hash)).toBe(true);
    expect(db.prepare("SELECT COUNT(*) AS n FROM sessions").get()).toEqual({ n: 0 });
  });

  it("disable closes sessions and blocks sign-in; enable restores it", async () => {
    await run(["create", "accueil", "--role", "secretary"]);
    const app = createApp(db, { scryptParams: TEST_SCRYPT_PARAMS, log: () => {} });
    const login = () =>
      supertest(app).post("/api/auth/login").send({ username: "accueil", password: PASSWORD });
    createSession(db, user("accueil").id, Date.now());

    await run(["disable", "accueil"]);
    expect(user("accueil").disabled).toBe(1);
    expect(db.prepare("SELECT COUNT(*) AS n FROM sessions").get()).toEqual({ n: 0 });
    expect((await login()).status).toBe(401);

    await run(["enable", "accueil"]);
    expect((await login()).status).toBe(200);
  });

  it("unlock clears a lockout", async () => {
    await run(["create", "accueil", "--role", "secretary"]);
    registerFailedLogin(db, user("accueil").id, Date.now(), 1, 60_000);
    expect(user("accueil").locked_until).not.toBeNull();
    await run(["unlock", "accueil"]);
    expect(user("accueil")).toMatchObject({ locked_until: null, failed_logins: 0 });
  });

  it("list shows name, role and state — no hash", async () => {
    await run(["list"]);
    expect(output.join("\n")).toMatch(/No account yet/);
    output = [];
    await run(["create", "accueil", "--role", "secretary", "--name", "Mme Accueil"]);
    await run(["create", "dr.martin", "--role", "doctor"]);
    await run(["disable", "accueil"]);
    registerFailedLogin(db, user("dr.martin").id, Date.now(), 1, 60_000);
    output = [];
    await run(["list"]);
    const text = output.join("\n");
    expect(text).toMatch(/accueil\s+secretary\s+disabled\s+Mme Accueil/);
    expect(text).toMatch(/dr\.martin\s+doctor\s+locked/);
    expect(text).not.toContain("scrypt");
  });

  it("there is no way to delete an account", async () => {
    await run(["create", "accueil", "--role", "secretary"]);
    await expect(run(["delete", "accueil"])).rejects.toThrow(/Usage/);
    expect(() => db.prepare("DELETE FROM users").run()).toThrow(/never deleted/);
  });

  it("traces account management in the audit log, attributed to the CLI", async () => {
    await run(["create", "accueil", "--role", "secretary"]);
    await run(["passwd", "accueil"]);
    await run(["disable", "accueil"]);
    await run(["enable", "accueil"]);
    await run(["unlock", "accueil"]);
    expect(tailAudit(db).map((row) => [row.action, row.username, row.role])).toEqual([
      ["ACCOUNT_CREATE", "accueil", "cli"],
      ["ACCOUNT_PASSWORD_CHANGE", "accueil", "cli"],
      ["ACCOUNT_DISABLE", "accueil", "cli"],
      ["ACCOUNT_ENABLE", "accueil", "cli"],
      ["ACCOUNT_UNLOCK", "accueil", "cli"],
    ]);
  });
});

describe("audit CLI", () => {
  let db: Database.Database;
  let output: string[];
  const run = (args: string[]) => runAuditCommand(args, db, (line) => output.push(line));

  beforeEach(async () => {
    db = createConnection(":memory:");
    output = [];
    const app = createApp(db, { log: () => {} });
    const doctor = signedIn(app, db);
    for (const last_name of ["Un", "Deux"]) {
      const created = await doctor
        .post("/api/patients")
        .send({ first_name: "Jean", last_name, dob: "1958-03-12", sex: "M" });
      await doctor.get(`/api/patients/${created.body.id}`);
    }
  });

  it("prints the latest entries, oldest first", () => {
    run(["tail"]);
    expect(output).toHaveLength(4);
    expect(output[0]).toMatch(
      /^\d{4}-\d{2}-\d{2}T[\d:.]+Z test-doctor#1\s+doctor\s+PATIENT_CREATE\s+success\s+patient=1\s+report=-\s+(127\.0\.0\.1|::1)$/,
    );
    expect(output[3]).toContain("PATIENT_READ");
  });

  it("limits with --n and filters with --patient", () => {
    run(["tail", "--n", "1"]);
    expect(output).toHaveLength(1);
    expect(output[0]).toContain("patient=2");
    output = [];
    run(["tail", "--patient", "1"]);
    expect(output).toHaveLength(2);
    expect(output.every((line) => line.includes("patient=1 "))).toBe(true);
  });

  it("says so when there is nothing", () => {
    run(["tail", "--patient", "99"]);
    expect(output).toEqual(["No audit entry."]);
  });

  it.each([[[]], [["tail", "--n"]], [["tail", "--n", "0"]], [["tail", "--n", "abc"]], [["tail", "x"]], [["delete"]]])(
    "refuses %j",
    (args) => {
      expect(() => run(args)).toThrow(CliError);
    },
  );

  it("is read-only", () => {
    const before = tailAudit(db).length;
    run(["tail"]);
    expect(tailAudit(db)).toHaveLength(before);
  });

  it("labels the local bridge and unknown callers", () => {
    const base = { id: 1, at: "2026-12-21T09:00:00.000Z", user_id: null, username: null, patient_id: null, report_id: null, client_address: "" };
    expect(
      formatAuditRow({ ...base, role: "machine", action: "WORKLIST_READ", outcome: "success" }),
    ).toContain("(local bridge)");
    expect(
      formatAuditRow({ ...base, role: null, action: "LOGIN_FAILURE", outcome: "failure" }),
    ).toContain("(unknown)");
  });
});

describe("cliArguments", () => {
  it("drops the `--` pnpm may pass through", () => {
    expect(cliArguments(["node", "users.ts", "--", "list"])).toEqual(["list"]);
    expect(cliArguments(["node", "users.ts", "list"])).toEqual(["list"]);
  });
});
