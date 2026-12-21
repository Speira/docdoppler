import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import supertest from "supertest";
import type { Express } from "express";
import type Database from "better-sqlite3";
import { createConnection } from "./db/index.js";
import { createApp, SPA_SHELL_FILE } from "./app.js";
import { signedIn } from "./testing/auth.js";

const SHELL_HTML = "<!doctype html><html><body>shell</body></html>";

const quiet = { log: () => {} };

describe("createApp — API mounting", () => {
  const db = createConnection(":memory:");
  const app = createApp(db, quiet);

  it("serves the API under /api", async () => {
    const response = await signedIn(app, db).get("/api/patients");
    expect(response.status).toBe(200);
    expect(response.body).toEqual([]);
  });

  it("no longer serves API routes at their old unprefixed paths", async () => {
    for (const url of ["/patients", "/settings", "/reports/1/pdf"]) {
      const response = await supertest(app).get(url);
      expect(response.status).toBe(404);
      expect(response.body).toEqual({ error: "NOT_FOUND" });
    }
  });

  it("keeps /worklist unprefixed for the DICOM bridge, and under /api too", async () => {
    // Unprefixed: no session, the caller is this machine (loopback).
    const bridge = await supertest(app).get("/worklist?date=2026-08-12");
    expect(bridge.status).toBe(200);
    expect(bridge.body).toEqual([]);

    const api = await signedIn(app, db).get("/api/worklist?date=2026-08-12");
    expect(api.status).toBe(200);
    expect(api.body).toEqual([]);
  });

  it("answers an unknown /api path with a JSON 404", async () => {
    const response = await signedIn(app, db).get("/api/nope").set("Accept", "text/html");
    expect(response.status).toBe(404);
    expect(response.headers["content-type"]).toMatch(/application\/json/);
    expect(response.body).toEqual({ error: "NOT_FOUND" });
  });

  it("sends no CORS headers and does not answer preflights", async () => {
    const get = await signedIn(app, db)
      .get("/api/patients")
      .set("Origin", "http://evil.example");
    expect(get.status).toBe(200);
    expect(get.headers["access-control-allow-origin"]).toBeUndefined();

    const preflight = await signedIn(app, db)
      .options("/api/patients")
      .set("Origin", "http://evil.example")
      .set("Access-Control-Request-Method", "POST");
    expect(preflight.headers["access-control-allow-origin"]).toBeUndefined();
    expect(preflight.headers["access-control-allow-methods"]).toBeUndefined();
  });
});

describe("createApp — frontend serving", () => {
  let staticDir: string;
  let app: Express;
  let db: Database.Database;

  beforeAll(() => {
    staticDir = mkdtempSync(path.join(os.tmpdir(), "docdoppler-static-"));
    mkdirSync(path.join(staticDir, "assets"));
    writeFileSync(path.join(staticDir, SPA_SHELL_FILE), SHELL_HTML);
    writeFileSync(path.join(staticDir, "assets", "main-abc123.js"), "console.log(1)");
    db = createConnection(":memory:");
    app = createApp(db, { staticDir, ...quiet });
  });

  afterAll(() => {
    rmSync(staticDir, { recursive: true, force: true });
  });

  it.each(["/", "/patients", "/patients/12", "/reports/3", "/settings", "/patients/add?id=4"])(
    "answers the page URL %s with the SPA shell, uncached",
    async (url) => {
      const response = await supertest(app).get(url);
      expect(response.status).toBe(200);
      expect(response.headers["content-type"]).toMatch(/text\/html/);
      expect(response.headers["cache-control"]).toBe("no-cache");
      expect(response.text).toBe(SHELL_HTML);
    },
  );

  it("serves hashed assets with a long immutable cache", async () => {
    const response = await supertest(app).get("/assets/main-abc123.js");
    expect(response.status).toBe(200);
    expect(response.headers["cache-control"]).toBe(
      "public, max-age=31536000, immutable",
    );
  });

  it("answers a missing file with a 404, not the shell", async () => {
    const response = await supertest(app).get("/assets/missing.js");
    expect(response.status).toBe(404);
    expect(response.body).toEqual({ error: "NOT_FOUND" });
  });

  it("never answers an /api path with the shell", async () => {
    const unknown = await signedIn(app, db).get("/api/nope");
    expect(unknown.status).toBe(404);
    expect(unknown.body).toEqual({ error: "NOT_FOUND" });

    const known = await signedIn(app, db).get("/api/patients");
    expect(known.body).toEqual([]);

    // Without a session either: JSON, never the shell.
    const anonymous = await supertest(app).get("/api/patients").set("Accept", "text/html");
    expect(anonymous.status).toBe(401);
    expect(anonymous.body).toEqual({ error: "UNAUTHENTICATED" });
  });

  it("does not answer a non-GET page request with the shell", async () => {
    const response = await supertest(app).post("/patients").send({});
    expect(response.status).toBe(404);
    expect(response.body).toEqual({ error: "NOT_FOUND" });
  });

  it("still serves /worklist as JSON", async () => {
    const response = await supertest(app).get("/worklist?date=2026-08-12");
    expect(response.body).toEqual([]);
  });
});

describe("createApp — frontend build missing", () => {
  it("keeps the API up and explains how to build the frontend", async () => {
    const staticDir = path.join(os.tmpdir(), "docdoppler-static-does-not-exist");
    const db = createConnection(":memory:");
    const app = createApp(db, { staticDir, ...quiet });

    const page = await supertest(app).get("/patients");
    expect(page.status).toBe(503);
    expect(page.headers["content-type"]).toMatch(/text\/plain/);
    expect(page.text).toContain("pnpm build");
    expect(page.text).toContain(staticDir);

    const api = await signedIn(app, db).get("/api/patients");
    expect(api.status).toBe(200);
  });
});
