import os from "node:os";
import { describe, expect, it } from "vitest";
import supertest from "supertest";
import type { NextFunction, Request, Response } from "express";
import { createApp } from "../app.js";
import { DEFAULT_AUTH_SETTINGS } from "../config.js";
import { createConnection } from "../db/index.js";
import { createLocalMachineGate } from "./gate.js";
import { hostnameOfHostHeader, isLocalHostHeader } from "./local-host.js";
import { ROOT_POLICIES } from "./policy.js";

const interfaces = {
  lo: [{ address: "127.0.0.1" }, { address: "::1" }],
  eth0: [{ address: "192.168.1.20" }, { address: "fe80::a1b2:c3d4%eth0" }],
} as unknown as ReturnType<typeof os.networkInterfaces>;

/** A non-loopback address of the machine running the tests, if it has one. */
function ownLanAddress(): { address: string; family: string } | undefined {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const entry of list ?? []) {
      // Link-local IPv6 needs a zone to be reachable; not a usable URL host.
      if (!entry.internal && !entry.address.startsWith("fe80:")) return entry;
    }
  }
  return undefined;
}

describe("Host header of a local-machine request", () => {
  it.each([
    ["localhost", "localhost"],
    ["localhost:3000", "localhost"],
    ["LOCALHOST:3000", "localhost"],
    ["127.0.0.1:3000", "127.0.0.1"],
    ["192.168.1.20", "192.168.1.20"],
    ["[::1]:3000", "::1"],
    ["[::1]", "::1"],
    ["[FE80::A1B2:C3D4]:3000", "fe80::a1b2:c3d4"],
    ["evil.example:3000", "evil.example"],
  ])("reads the host name of %s", (header, hostname) => {
    expect(hostnameOfHostHeader(header)).toBe(hostname);
  });

  it.each([undefined, "", " ", "::1", "[::1", "[::1]x", "localhost:port", "a b", "user@localhost", "localhost:3000:1", "localhost/", "[]"])(
    "reads no host name from the malformed value %s",
    (header) => {
      expect(hostnameOfHostHeader(header)).toBeUndefined();
    },
  );

  it.each([
    "localhost",
    "localhost:3000",
    "127.0.0.1:3000",
    "127.0.0.53:3000",
    "[::1]:3000",
    "192.168.1.20:3000",
    "192.168.1.20",
    "[fe80::a1b2:c3d4]:3000",
  ])("accepts %s as this machine", (header) => {
    expect(isLocalHostHeader(header, interfaces)).toBe(true);
  });

  it.each([
    undefined,
    "",
    "evil.example",
    "evil.example:3000",
    "localhost.evil.example:3000",
    "127.0.0.1.evil.example:3000",
    "localhost.",
    "192.168.1.21:3000",
    "10.0.0.1",
    "[fe80::1]:3000",
    "[::ffff:127.0.0.1]:3000",
    "docdoppler:3000",
    "0.0.0.0:3000",
    "2130706433:3000",
    "0x7f.0.0.1:3000",
  ])("refuses %s", (header) => {
    expect(isLocalHostHeader(header, interfaces)).toBe(false);
  });
});

describe("local-machine gate of the unprefixed /worklist", () => {
  function runGate(remoteAddress: string, headers: Record<string, string>) {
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
    const audit = db.prepare("SELECT action, outcome FROM audit_log").all();
    return { result, audit };
  }

  const worklist = () =>
    supertest(createApp(createConnection(":memory:"), { log: () => {} })).get(
      "/worklist?date=2026-08-12",
    );

  it.each(["localhost:3000", "127.0.0.1:3000", "[::1]:3000", "localhost"])(
    "serves the bridge's request addressed to %s",
    async (host) => {
      expect(runGate("127.0.0.1", { host }).result.passed).toBe(true);
      const response = await worklist().set("Host", host);
      expect(response.status).toBe(200);
      expect(response.body).toEqual([]);
    },
  );

  it("serves the request as urllib sends it", async () => {
    const response = await worklist()
      .set("Host", "localhost:3000")
      .set("User-Agent", "Python-urllib/3.12")
      .set("Accept-Encoding", "identity")
      .set("Connection", "close");
    expect(response.status).toBe(200);
  });

  it("serves a request addressed to one of this machine's own interface addresses", (context) => {
    const own = ownLanAddress();
    if (!own) return context.skip();
    const host = own.family === "IPv6" ? `[${own.address}]:3000` : `${own.address}:3000`;
    // The bridge pointed at the LAN address arrives from that same address.
    expect(runGate(own.address, { host }).result.passed).toBe(true);
    expect(runGate("127.0.0.1", { host }).result.passed).toBe(true);
  });

  it.each([
    "evil.example",
    "evil.example:3000",
    "rebind.attacker.example:3000",
    "localhost.attacker.example:3000",
    "127.0.0.1.attacker.example:3000",
    "192.0.2.77:3000",
    "",
  ])("answers 403 to a local connection whose Host is %j (DNS rebinding)", async (host) => {
    const { result, audit } = runGate("127.0.0.1", { host });
    expect(result.passed).toBe(false);
    expect(result.status).toBe(403);
    expect(result.body).toEqual({ error: "FORBIDDEN" });
    expect(audit).toEqual([{ action: "ACCESS_DENIED", outcome: "denied" }]);

    if (host !== "") {
      const response = await worklist().set("Host", host);
      expect(response.status).toBe(403);
      expect(response.body).toEqual({ error: "FORBIDDEN" });
    }
  });

  it.each([
    ["Origin", "http://localhost:3000"],
    ["Origin", "http://evil.example"],
    ["Origin", "null"],
    ["Sec-Fetch-Site", "same-origin"],
    ["Sec-Fetch-Site", "none"],
    ["Sec-Fetch-Mode", "cors"],
    ["Sec-Fetch-Mode", "navigate"],
    ["Sec-Fetch-Dest", "empty"],
  ])("answers 403 to a browser request (%s: %s), even same-origin", async (header, value) => {
    const { result } = runGate("127.0.0.1", {
      host: "localhost:3000",
      [header.toLowerCase()]: value,
    });
    expect(result.passed).toBe(false);
    expect(result.status).toBe(403);

    const response = await worklist().set("Host", "localhost:3000").set(header, value);
    expect(response.status).toBe(403);
    expect(response.body).toEqual({ error: "FORBIDDEN" });
  });

  it.each(["x-forwarded-for", "forwarded", "x-real-ip", "via"])(
    "still refuses the proxy header %s on an otherwise valid request",
    (header) => {
      const { result } = runGate("127.0.0.1", { host: "localhost:3000", [header]: "192.0.2.77" });
      expect(result.status).toBe(403);
    },
  );

  it("still refuses another machine, whatever Host it claims", () => {
    expect(runGate("192.0.2.77", { host: "localhost:3000" }).result.status).toBe(403);
    expect(runGate("192.0.2.77", { host: "127.0.0.1:3000" }).result.status).toBe(403);
  });

  it("lets a request without any Host header reach the address check", () => {
    // Not something a browser can send; Node refuses it on HTTP/1.1 anyway.
    expect(runGate("127.0.0.1", {}).result.passed).toBe(true);
    expect(runGate("192.0.2.77", {}).result.status).toBe(403);
  });

  it("does not apply to /api/worklist, which the signed-in SPA calls from a browser", async () => {
    const response = await supertest(createApp(createConnection(":memory:"), { log: () => {} }))
      .get("/api/worklist?date=2026-08-12")
      .set("Sec-Fetch-Site", "same-origin");
    expect(response.status).toBe(401);
  });
});
