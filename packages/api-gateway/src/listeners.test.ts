import http from "node:http";
import https from "node:https";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type Database from "better-sqlite3";
import { sessionCookieName } from "./auth/cookie.js";
import { SPA_SHELL_FILE } from "./app.js";
import { createConnection } from "./db/index.js";
import { createListeners, WORKLIST_LISTENER_HOST, type Listener } from "./listeners.js";
import { STRICT_TRANSPORT_SECURITY } from "./security/headers.js";
import { createTestCertificate, type TestCertificate } from "./security/test-certificate.js";
import { createUserWithPassword, TEST_PASSWORD, TEST_SCRYPT_PARAMS } from "./testing/auth.js";

// Real sockets on 127.0.0.1 with ephemeral ports: what is under test is which
// listener answers what, and over which protocol — supertest alone cannot
// tell HTTP from HTTPS. The certificate is generated at test time.

type Answer = {
  status: number;
  headers: http.IncomingHttpHeaders;
  text: string;
  json: () => unknown;
};

function request(
  url: string,
  options: https.RequestOptions & { body?: unknown } = {},
): Promise<Answer> {
  const { body, ...requestOptions } = options;
  const payload = body === undefined ? undefined : JSON.stringify(body);
  const client = url.startsWith("https:") ? https : http;
  return new Promise((resolve, reject) => {
    const req = client.request(
      url,
      {
        agent: false,
        ...requestOptions,
        headers: {
          ...(payload === undefined ? {} : { "content-type": "application/json" }),
          ...requestOptions.headers,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            text,
            json: () => JSON.parse(text) as unknown,
          });
        });
      },
    );
    req.on("error", reject);
    req.end(payload);
  });
}

describe("listeners", () => {
  let pair: TestCertificate;
  let db: Database.Database;
  let open: Listener[] = [];
  let logged: string[];

  beforeAll(() => {
    pair = createTestCertificate({ names: ["127.0.0.1", "localhost"] });
  });

  async function start(
    tls: boolean,
    staticDir?: string,
  ): Promise<Record<Listener["role"], string>> {
    db = createConnection(":memory:");
    logged = [];
    open = createListeners(
      db,
      { host: "127.0.0.1", port: 0, worklistHttpPort: 0 },
      {
        staticDir,
        auth: { cookieSecure: tls },
        scryptParams: TEST_SCRYPT_PARAMS,
        log: (line) => logged.push(line),
      },
      tls ? { cert: Buffer.from(pair.certPem), key: Buffer.from(pair.keyPem) } : undefined,
    );
    const urls = {} as Record<Listener["role"], string>;
    for (const listener of open) {
      await new Promise<void>((resolve, reject) => {
        listener.server.once("error", reject);
        listener.server.listen(0, listener.host, resolve);
      });
      const { port } = listener.server.address() as AddressInfo;
      urls[listener.role] = `${listener.scheme}://127.0.0.1:${port}`;
    }
    return urls;
  }

  afterEach(async () => {
    await Promise.all(
      open.map(
        ({ server }) =>
          new Promise<void>((resolve) => {
            server.close(() => resolve());
            server.closeAllConnections();
          }),
      ),
    );
    open = [];
  });

  function addPatient(): void {
    db.prepare(
      `INSERT INTO patients (first_name, last_name, dob, sex, exam_date, accession_number)
       VALUES ('Test', 'Patient', '1960-01-01', 'F', '2026-12-21', '20261221-001')`,
    ).run();
  }

  describe("TLS off", () => {
    it("opens one plain-HTTP listener that serves everything, as before", async () => {
      const urls = await start(false);
      expect(open.map(({ role, scheme }) => [role, scheme])).toEqual([["main", "http"]]);
      addPatient();

      const status = await request(`${urls.main}/api/auth/status`);
      expect(status.status).toBe(200);
      expect(status.headers["strict-transport-security"]).toBeUndefined();

      const worklist = await request(`${urls.main}/worklist?date=2026-12-21`);
      expect(worklist.status).toBe(200);
      expect(worklist.json()).toHaveLength(1);
      expect(worklist.headers["strict-transport-security"]).toBeUndefined();
    });
  });

  describe("TLS on", () => {
    it("opens an HTTPS main listener and a loopback-only plain-HTTP worklist listener", async () => {
      await start(true);
      expect(open.map(({ role, scheme, host }) => [role, scheme, host])).toEqual([
        ["main", "https", "127.0.0.1"],
        ["worklist", "http", WORKLIST_LISTENER_HOST],
      ]);
      expect(WORKLIST_LISTENER_HOST).toBe("127.0.0.1");
    });

    it("keeps the worklist listener on loopback whatever HOST is", () => {
      const listeners = createListeners(
        createConnection(":memory:"),
        { host: "0.0.0.0", port: 3000, worklistHttpPort: 3080 },
        { log: () => {} },
        { cert: Buffer.from(pair.certPem), key: Buffer.from(pair.keyPem) },
      );
      expect(listeners.map(({ host, port }) => `${host}:${port}`)).toEqual([
        "0.0.0.0:3000",
        "127.0.0.1:3080",
      ]);
    });

    it("completes a verified handshake (certificate and its 127.0.0.1 name) and sends HSTS", async () => {
      const urls = await start(true);
      // `ca` = the certificate itself, verification on: no rejectUnauthorized:false anywhere.
      const response = await request(`${urls.main}/api/auth/status`, { ca: pair.certPem });
      expect(response.status).toBe(200);
      expect(response.headers["strict-transport-security"]).toBe(STRICT_TRANSPORT_SECURITY);
      expect(STRICT_TRANSPORT_SECURITY).toMatch(/^max-age=\d+$/);
      expect(response.headers["x-content-type-options"]).toBe("nosniff");
      expect(response.headers["content-security-policy"]).not.toContain("upgrade-insecure-requests");
    });

    it("is refused by a client that does not trust the certificate", async () => {
      const urls = await start(true);
      await expect(request(`${urls.main}/api/auth/status`)).rejects.toThrow(
        /self[- ]signed certificate/i,
      );
    });

    it("signs in over HTTPS with a Secure, __Host- cookie that then works", async () => {
      const urls = await start(true);
      await createUserWithPassword(db, "dr.tls", "doctor");
      const login = await request(`${urls.main}/api/auth/login`, {
        method: "POST",
        ca: pair.certPem,
        body: { username: "dr.tls", password: TEST_PASSWORD },
      });
      expect(login.status).toBe(200);
      const cookie = String(login.headers["set-cookie"]?.[0]);
      expect(cookie).toMatch(new RegExp(`^${sessionCookieName({ cookieSecure: true })}=`));
      expect(cookie).toContain("; Secure");
      expect(login.headers["strict-transport-security"]).toBe(STRICT_TRANSPORT_SECURITY);

      const me = await request(`${urls.main}/api/auth/me`, {
        ca: pair.certPem,
        headers: { cookie: cookie.split(";")[0] },
      });
      expect(me.status).toBe(200);
    });

    it("does not serve the credential-less /worklist on the HTTPS listener", async () => {
      const urls = await start(true);
      addPatient();
      const response = await request(`${urls.main}/worklist?date=2026-12-21`, {
        ca: pair.certPem,
      });
      expect(response.status).toBe(404);
      expect(response.json()).toEqual({ error: "NOT_FOUND" });
      expect(response.text).not.toContain("Patient");
      // The session-protected route is still there.
      const api = await request(`${urls.main}/api/worklist?date=2026-12-21`, { ca: pair.certPem });
      expect(api.status).toBe(401);
      expect(db.prepare("SELECT COUNT(*) AS n FROM audit_log").get()).toEqual({ n: 0 });
    });

    it("answers /worklist on HTTPS with a JSON 404 even with the frontend mounted — never the shell", async () => {
      const staticDir = mkdtempSync(path.join(os.tmpdir(), "docdoppler-listeners-"));
      try {
        writeFileSync(path.join(staticDir, SPA_SHELL_FILE), "<!doctype html><title>shell</title>");
        const urls = await start(true, staticDir);
        const page = await request(`${urls.main}/patients`, { ca: pair.certPem });
        expect(page.status).toBe(200);
        expect(page.text).toContain("shell");
        expect(page.headers["strict-transport-security"]).toBe(STRICT_TRANSPORT_SECURITY);

        const worklist = await request(`${urls.main}/worklist?date=2026-12-21`, {
          ca: pair.certPem,
        });
        expect(worklist.status).toBe(404);
        expect(worklist.headers["content-type"]).toMatch(/json/);
        // The loopback listener has no frontend at all.
        expect((await request(`${urls.worklist}/patients`)).status).toBe(404);
      } finally {
        rmSync(staticDir, { recursive: true, force: true });
      }
    });

    it("serves GET /worklist on the loopback listener, as the machine, with its audit entry", async () => {
      const urls = await start(true);
      addPatient();
      const response = await request(`${urls.worklist}/worklist?date=2026-12-21`);
      expect(response.status).toBe(200);
      expect(response.json()).toMatchObject([{ last_name: "Patient", accession_number: "20261221-001" }]);
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.headers["strict-transport-security"]).toBeUndefined();
      expect(
        db.prepare("SELECT action, outcome, role, client_address FROM audit_log").all(),
      ).toEqual([
        { action: "WORKLIST_READ", outcome: "success", role: "machine", client_address: "127.0.0.1" },
      ]);
      expect(logged).toContain("GET /worklist 200 user=machine");

      const bad = await request(`${urls.worklist}/worklist?date=nope`);
      expect(bad.status).toBe(400);
    });

    it.each([
      ["GET", "/"],
      ["GET", "/patients"],
      ["GET", "/api/auth/status"],
      ["GET", "/api/worklist?date=2026-12-21"],
      ["GET", "/api/patients"],
      ["POST", "/api/auth/login"],
      ["POST", "/worklist"],
      ["DELETE", "/worklist"],
      ["GET", "/worklist/extra"],
      ["GET", "/assets/index.js"],
    ])("answers 404 to %s %s on the loopback listener", async (method, path) => {
      const urls = await start(true);
      addPatient();
      const response = await request(`${urls.worklist}${path}`, {
        method,
        body: method === "POST" ? { username: "x", password: "y" } : undefined,
      });
      expect(response.status).toBe(404);
      expect(response.json()).toEqual({ error: "NOT_FOUND" });
      expect(response.headers["set-cookie"]).toBeUndefined();
    });

    it("still refuses a proxied request on the loopback listener, and records it", async () => {
      const urls = await start(true);
      const response = await request(`${urls.worklist}/worklist?date=2026-12-21`, {
        headers: { "x-forwarded-for": "192.0.2.7" },
      });
      expect(response.status).toBe(403);
      expect(db.prepare("SELECT action, outcome FROM audit_log").all()).toEqual([
        { action: "ACCESS_DENIED", outcome: "denied" },
      ]);
    });

    it("drops a plain-HTTP request sent to the HTTPS port, and keeps serving", async () => {
      const urls = await start(true);
      const plain = urls.main.replace("https:", "http:");
      await expect(request(`${plain}/api/auth/status`)).rejects.toThrow();
      const response = await request(`${urls.main}/api/auth/status`, { ca: pair.certPem });
      expect(response.status).toBe(200);
    });
  });
});
