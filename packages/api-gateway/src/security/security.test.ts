import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import supertest from "supertest";
import express from "express";
import type { NextFunction, Request, Response } from "express";
import type Database from "better-sqlite3";
import { createApp, SPA_SHELL_FILE } from "../app.js";
import { createLocalMachineGate } from "../auth/gate.js";
import { ROOT_POLICIES } from "../auth/policy.js";
import { DEFAULT_AUTH_SETTINGS } from "../config.js";
import { createConnection } from "../db/index.js";
import { createUserWithPassword, signedIn, TEST_SCRYPT_PARAMS } from "../testing/auth.js";
import { approvalFor } from "../testing/reports.js";
import { createErrorHandler } from "./errors.js";
import {
  API_CONTENT_SECURITY_POLICY,
  PDF_CONTENT_SECURITY_POLICY,
  inlineScriptHashes,
  spaContentSecurityPolicy,
  SPA_CONTENT_SECURITY_POLICY,
} from "./headers.js";
import { isOwnAddress, normalizeAddress } from "./local-address.js";
import { FailureTracker, WindowLimiter } from "./rate-limit.js";

describe("security headers", () => {
  let staticDir: string;
  let db: Database.Database;
  let app: express.Express;

  beforeAll(() => {
    staticDir = mkdtempSync(path.join(os.tmpdir(), "docdoppler-headers-"));
    writeFileSync(path.join(staticDir, SPA_SHELL_FILE), "<!doctype html><html></html>");
    db = createConnection(":memory:");
    app = createApp(db, { staticDir, log: () => {} });
  });
  afterAll(() => rmSync(staticDir, { recursive: true, force: true }));

  const common = (headers: Record<string, string>) => {
    expect(headers["x-content-type-options"]).toBe("nosniff");
    expect(headers["x-frame-options"]).toBe("DENY");
    expect(headers["referrer-policy"]).toBe("same-origin");
    expect(headers["content-security-policy"]).toContain("frame-ancestors 'none'");
    expect(headers["x-powered-by"]).toBeUndefined();
  };

  it("protects the SPA shell: scripts from this server only, no inline, no remote origin", async () => {
    const response = await supertest(app).get("/patients");
    expect(response.status).toBe(200);
    common(response.headers);
    const policy = response.headers["content-security-policy"];
    expect(policy).toBe(SPA_CONTENT_SECURITY_POLICY);
    expect(policy.split("; ")).toContain("script-src 'self'");
    expect(policy.split("; ")).toContain("connect-src 'self'");
    expect(policy.split("; ")).toContain("font-src 'self'");
    expect(policy).not.toMatch(/https?:|\*/);
  });

  it("allows the shell's own inline scripts by hash — never 'unsafe-inline' or 'unsafe-eval'", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "docdoppler-csp-"));
    try {
      const bootstrap = "self.$_TSR={h(){}}";
      const shell =
        `<!doctype html><html><head><script>${bootstrap}</script></head>` +
        `<body><script type="module" async src="/assets/index-abc.js"></script></body></html>`;
      writeFileSync(path.join(dir, SPA_SHELL_FILE), shell);
      const shellApp = createApp(createConnection(":memory:"), { staticDir: dir, log: () => {} });

      const expected = createHash("sha256").update(bootstrap).digest("base64");
      const first = await supertest(shellApp).get("/");
      const scriptSrc = (first.headers["content-security-policy"] as string)
        .split("; ")
        .find((directive) => directive.startsWith("script-src"));
      expect(scriptSrc).toBe(`script-src 'self' 'sha256-${expected}'`);
      expect(scriptSrc).not.toContain("unsafe");

      // A rebuild changes the inline script: the policy follows without a restart.
      writeFileSync(
        path.join(dir, SPA_SHELL_FILE),
        shell.replace(bootstrap, "self.$_TSR={h(){},rebuilt:true}"),
      );
      const second = await supertest(shellApp).get("/patients/3");
      expect(second.headers["content-security-policy"]).not.toBe(
        first.headers["content-security-policy"],
      );
      expect(second.headers["content-security-policy"]).not.toContain(expected);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("hashes inline scripts only, exactly as written", () => {
    const html =
      '<script src="/a.js"></script><script class="$tsr" id="x">a();\n b()</script>' +
      "<SCRIPT>c()</SCRIPT><script></script>";
    expect(inlineScriptHashes(html)).toEqual([
      createHash("sha256").update("a();\n b()").digest("base64"),
      createHash("sha256").update("c()").digest("base64"),
    ]);
    expect(spaContentSecurityPolicy(["AAA="])).toContain("script-src 'self' 'sha256-AAA='");
  });

  it("hashes what the browser will have parsed: NUL → U+FFFD, CRLF → LF", () => {
    // Seen in the real shell: `i:"__root__\0"` inside TanStack's bootstrap.
    const html = '<script>x={i:"__root__\0"};\r\ny()\rz()</script>';
    expect(inlineScriptHashes(html)).toEqual([
      createHash("sha256").update('x={i:"__root__\uFFFD"};\ny()\nz()').digest("base64"),
    ]);
  });

  it.each([
    ["an authenticated read", () => signedIn(app, db).get("/api/patients"), 200],
    ["a 401", () => supertest(app).get("/api/patients"), 401],
    ["a JSON 404", () => signedIn(app, db).get("/api/nope"), 404],
    ["the sign-in status", () => supertest(app).get("/api/auth/status"), 200],
    ["the bridge worklist", () => supertest(app).get("/worklist?date=2026-08-12"), 200],
  ])("marks %s as never stored, with a locked-down policy", async (_label, call, status) => {
    const response = await call();
    expect(response.status).toBe(status);
    common(response.headers);
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(response.headers["content-security-policy"]).toBe(API_CONTENT_SECURITY_POLICY);
  });

  it("serves the PDF uncached, unframeable, with a policy its viewer can live with", async () => {
    const doctor = signedIn(app, db);
    const patient = await doctor
      .post("/api/patients")
      .send({ first_name: "Jean", last_name: "Dupont", dob: "1958-03-12", sex: "M" });
    const report = await doctor
      .post(`/api/patients/${patient.body.id}/reports`)
      .send({ doctor_name: "Dr. Martin", exam_date: "2026-08-13" });
    // A PDF exists only for a validated report.
    await doctor.post(`/api/reports/${report.body.id}/validate`).send(approvalFor(db, report.body.id));
    const pdf = await doctor.get(`/api/reports/${report.body.id}/pdf`);
    expect(pdf.status).toBe(200);
    expect(pdf.headers["cache-control"]).toBe("no-store");
    expect(pdf.headers["content-security-policy"]).toBe(PDF_CONTENT_SECURITY_POLICY);
    expect(pdf.headers["x-frame-options"]).toBe("DENY");
  });
});

describe("final error handler", () => {
  const SECRET = "Quetzalcoatl-1931-07-09";

  function appThatThrows(error: unknown, lines: string[]) {
    const app = express();
    app.get("/boom", () => {
      throw error;
    });
    app.get("/async-boom", async () => {
      throw error;
    });
    app.use(createErrorHandler((line) => lines.push(line)));
    return app;
  }

  it("answers 500 with a fixed code — no message, no stack, no path", async () => {
    const lines: string[] = [];
    const app = appThatThrows(new Error(`cannot encode "${SECRET}"`), lines);
    for (const url of ["/boom", "/async-boom"]) {
      const response = await supertest(app).get(url);
      expect(response.status).toBe(500);
      expect(response.body).toEqual({ error: "INTERNAL_ERROR" });
      expect(response.text).not.toContain(SECRET);
      expect(response.text).not.toMatch(/at |\.ts|node_modules|Error/);
    }
  });

  it("logs where it happened but not the message", async () => {
    const lines: string[] = [];
    const error = Object.assign(new TypeError(`bad value ${SECRET}`), { code: "E_SOMETHING" });
    await supertest(appThatThrows(error, lines)).get("/boom");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("TypeError");
    expect(lines[0]).toContain("code=E_SOMETHING");
    expect(lines[0]).toContain("security.test.ts");
    expect(lines[0]).not.toContain(SECRET);
  });

  it("turns malformed JSON into a 400 code without echoing the body", async () => {
    const db = createConnection(":memory:");
    const lines: string[] = [];
    const app = createApp(db, { log: (line) => lines.push(line) });
    const response = await signedIn(app, db)
      .post("/api/patients")
      .set("Content-Type", "application/json")
      .send(`{"last_name": "${SECRET}"`);
    expect(response.status).toBe(400);
    expect(response.body).toEqual({ error: "INVALID_JSON" });
    expect(response.text + lines.join("\n")).not.toContain(SECRET);
  });

  it("answers an oversized body with 413", async () => {
    const db = createConnection(":memory:");
    const app = createApp(db, { log: () => {} });
    const response = await signedIn(app, db)
      .post("/api/patients")
      .send({ first_name: "x".repeat(200_000) });
    expect(response.status).toBe(413);
    expect(response.body).toEqual({ error: "PAYLOAD_TOO_LARGE" });
  });

  it("does not parse a body before the caller is authenticated", async () => {
    const app = createApp(createConnection(":memory:"), { log: () => {} });
    const response = await supertest(app)
      .post("/api/patients")
      .set("Content-Type", "application/json")
      .send("{ not json");
    expect(response.status).toBe(401);
  });
});

describe("log hygiene (roadmap B4, API half)", () => {
  // Deliberately unmistakable values: if any of them shows up in anything the
  // process writes, the test fails.
  const IDENTITY = {
    first_name: "Xénophane-Prénom",
    last_name: "ZYXWVUTSRQ-Nom",
    dob: "1907-03-29",
    sex: "F",
    exam_date: "2026-08-13",
  };
  const CLINICAL = "Sténose-serrée-texte-libre-qwertz";
  const PASSWORD = "mot-de-passe-jamais-journalisé";
  const FORBIDDEN = [
    "Xénophane",
    "ZYXWVUTSRQ",
    "1907-03-29",
    "1907",
    "29/03/1907",
    CLINICAL,
    PASSWORD,
    "qwertz",
    "docdoppler_session=",
  ];

  let captured: string[];
  let spies: ReturnType<typeof vi.spyOn>[];

  beforeEach(() => {
    captured = [];
    const capture = (...args: unknown[]) => {
      captured.push(args.map(String).join(" "));
    };
    spies = (["log", "info", "warn", "error", "debug"] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(capture),
    );
    spies.push(
      vi.spyOn(process.stdout, "write").mockImplementation((chunk: unknown) => {
        captured.push(String(chunk));
        return true;
      }),
    );
  });
  afterEach(() => spies.forEach((spy) => spy.mockRestore()));

  it("never writes a name, a birth date, clinical text, a password or a token", async () => {
    const db = createConnection(":memory:");
    // Default logger on purpose: this is what runs in production.
    const app = createApp(db, { scryptParams: TEST_SCRYPT_PARAMS });
    await createUserWithPassword(db, "dr.martin", "doctor", PASSWORD);

    await supertest(app).post("/api/auth/login").send({ username: "dr.martin", password: "x" + PASSWORD });
    await supertest(app).post("/api/auth/login").send({ username: IDENTITY.last_name, password: PASSWORD });
    const login = await supertest(app)
      .post("/api/auth/login")
      .send({ username: "dr.martin", password: PASSWORD });
    const cookie = (login.headers["set-cookie"] as unknown as string[])[0].split(";")[0];
    const call = (method: "get" | "post" | "patch" | "put", url: string) =>
      supertest(app)[method](url).set("Cookie", cookie);

    const patient = (await call("post", "/api/patients").send(IDENTITY)).body;
    await call("get", "/api/patients");
    await call("get", `/api/patients/${patient.id}`);
    await call("patch", `/api/patients/${patient.id}`).send({ first_name: IDENTITY.first_name });
    await call("post", `/api/patients/${patient.id}/risk-factors`).send({ avc: true });
    const report = (
      await call("post", `/api/patients/${patient.id}/reports`).send({
        doctor_name: "Dr. Martin",
        exam_date: "2026-08-13",
        indication: CLINICAL,
        conclusion: CLINICAL,
      })
    ).body;
    await call("get", `/api/patients/${patient.id}/reports`);
    await call("post", `/api/reports/${report.id}/validate`).send(approvalFor(db, report.id));
    const pdf = await call("get", `/api/reports/${report.id}/pdf`);
    expect(pdf.status).toBe(200);
    await call("get", "/api/worklist?date=2026-08-13");
    await supertest(app).get("/worklist?date=2026-08-13");
    // Identity in a URL, a query string and a broken body.
    await call("get", `/api/patients/${encodeURIComponent(IDENTITY.last_name)}`);
    await call("get", `/api/patients?archived=${encodeURIComponent(IDENTITY.last_name)}`);
    await call("get", `/api/${encodeURIComponent(IDENTITY.last_name)}`);
    await call("post", "/api/patients")
      .set("Content-Type", "application/json")
      .send(`{"last_name":"${IDENTITY.last_name}"`);
    await call("post", "/api/patients").send({ ...IDENTITY, dob: "not-a-date-" + IDENTITY.dob });
    // A server error while handling identified data.
    db.exec("DROP TABLE audit_log");
    const failed = await call("get", `/api/patients/${patient.id}`);
    expect(failed.status).toBe(500);

    const output = captured.join("\n");
    expect(output).toContain("POST /api/patients 201");
    expect(output).toContain("GET /api/patients/:id 200");
    expect(output).toContain("GET /worklist 200 user=machine");
    expect(output).toMatch(/GET \/api\/reports\/:id\/pdf 200 user=\d+/);
    expect(output).toContain("(unmatched)");
    expect(output).toMatch(/error GET \/api\/patients\/:id SqliteError/);
    for (const secret of FORBIDDEN) expect(output, secret).not.toContain(secret);
    expect(output).not.toMatch(/%[0-9A-F]{2}/i);
  });
});

describe("local-machine rule for the unprefixed /worklist", () => {
  const interfaces = {
    lo: [{ address: "127.0.0.1" }, { address: "::1" }],
    eth0: [{ address: "192.168.1.20" }, { address: "fe80::a1b2:c3d4%eth0" }],
  } as unknown as ReturnType<typeof os.networkInterfaces>;

  it.each([
    "127.0.0.1",
    "127.0.0.53",
    "::1",
    "::ffff:127.0.0.1",
    "192.168.1.20",
    "::ffff:192.168.1.20",
    "fe80::a1b2:c3d4",
    "FE80::A1B2:C3D4%eth0",
  ])("accepts this machine's own address %s", (address) => {
    expect(isOwnAddress(address, interfaces)).toBe(true);
  });

  it.each([
    "192.168.1.21",
    "::ffff:192.168.1.21",
    "192.168.1.200",
    "10.0.0.1",
    "fe80::1",
    "",
    undefined,
    "localhost",
    "127.0.0.1.evil.example",
    "::ffff:1.2.3.4",
  ])("refuses the other address %s", (address) => {
    expect(isOwnAddress(address, interfaces)).toBe(false);
  });

  it("normalises IPv4-mapped IPv6 and drops what is not an address", () => {
    expect(normalizeAddress("::ffff:192.168.1.31")).toBe("192.168.1.31");
    expect(normalizeAddress("not an ip")).toBe("");
  });

  function runGate(remoteAddress: string, headers: Record<string, string> = {}) {
    const db = createConnection(":memory:");
    const gate = createLocalMachineGate(
      { db, settings: DEFAULT_AUTH_SETTINGS, now: Date.now },
      ROOT_POLICIES,
    );
    const req = {
      method: "GET",
      baseUrl: "/worklist",
      path: "/",
      headers,
      socket: { remoteAddress },
    } as unknown as Request;
    const result: { status?: number; body?: unknown; passed: boolean } = { passed: false };
    const res = {
      locals: {},
      status(code: number) {
        result.status = code;
        return this;
      },
      json(body: unknown) {
        result.body = body;
        return this;
      },
    } as unknown as Response;
    gate(req, res, (() => {
      result.passed = true;
    }) as NextFunction);
    return { result, db };
  }

  it("lets a loopback caller through", () => {
    expect(runGate("::ffff:127.0.0.1").result.passed).toBe(true);
  });

  it("answers 403 to another machine of the LAN, and records it", () => {
    const { result, db } = runGate("192.0.2.77");
    expect(result.passed).toBe(false);
    expect(result.status).toBe(403);
    expect(result.body).toEqual({ error: "FORBIDDEN" });
    expect(db.prepare("SELECT action, outcome, client_address FROM audit_log").all()).toEqual([
      { action: "ACCESS_DENIED", outcome: "denied", client_address: "192.0.2.77" },
    ]);
  });

  it("does not trust X-Forwarded-For to make a remote caller local", () => {
    const { result } = runGate("192.0.2.77", { "x-forwarded-for": "127.0.0.1" });
    expect(result.status).toBe(403);
  });

  it.each(["x-forwarded-for", "forwarded", "x-real-ip", "via"])(
    "refuses a local connection that carries the proxy header %s",
    async (header) => {
      // Behind a reverse proxy on this machine every caller looks local.
      expect(runGate("127.0.0.1", { [header]: "192.0.2.77" }).result.status).toBe(403);
      const app = createApp(createConnection(":memory:"), { log: () => {} });
      const response = await supertest(app).get("/worklist?date=2026-08-12").set(header, "192.0.2.77");
      expect(response.status).toBe(403);
    },
  );

  it("/api/worklist needs a session even from this machine", async () => {
    const app = createApp(createConnection(":memory:"), { log: () => {} });
    expect((await supertest(app).get("/api/worklist?date=2026-08-12")).status).toBe(401);
    expect((await supertest(app).get("/worklist?date=2026-08-12")).status).toBe(200);
  });

  it("serves nothing else without credentials at the root", async () => {
    const app = createApp(createConnection(":memory:"), { log: () => {} });
    expect((await supertest(app).post("/worklist").send({})).status).toBe(404);
    expect((await supertest(app).get("/worklist/anything")).status).toBe(404);
  });
});

describe("in-memory limiters", () => {
  it("WindowLimiter allows `max` hits per window and says when to retry", () => {
    const limiter = new WindowLimiter(2, 1000);
    expect(limiter.hit("a", 0).allowed).toBe(true);
    expect(limiter.hit("a", 100).allowed).toBe(true);
    expect(limiter.hit("a", 200)).toEqual({ allowed: false, retryAfterMs: 800 });
    expect(limiter.hit("b", 200).allowed).toBe(true);
    expect(limiter.hit("a", 1001).allowed).toBe(true);
  });

  it("WindowLimiter stays bounded", () => {
    const limiter = new WindowLimiter(1, 1000, 10);
    for (let n = 0; n < 1000; n++) limiter.hit(`key-${n}`, n);
    expect(limiter.hit("key-999", 1000).allowed).toBe(false);
    expect(limiter.hit("key-0", 1000).allowed).toBe(true);
  });

  it("FailureTracker locks after the threshold and unlocks after the delay", () => {
    const tracker = new FailureTracker(3, 1000);
    tracker.fail("x", 0);
    tracker.fail("x", 1);
    expect(tracker.lockedFor("x", 2)).toBe(0);
    tracker.fail("x", 2);
    expect(tracker.lockedFor("x", 3)).toBe(999);
    expect(tracker.lockedFor("x", 1003)).toBe(0);
    expect(tracker.lockedFor("y", 3)).toBe(0);
  });
});
