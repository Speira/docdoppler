import { describe, expect, it } from "vitest";
import supertest from "supertest";
import type { Router } from "express";
import { apiMounts, createApp, rootMounts, type RouteMount } from "../app.js";
import { DEFAULT_AUTH_SETTINGS } from "../config.js";
import { createConnection } from "../db/index.js";
import type { Role } from "../db/users.js";
import { sessionCookieFor, signedIn } from "../testing/auth.js";
import {
  API_POLICIES,
  findPolicy,
  ROOT_POLICIES,
  type HttpMethod,
  type RoutePolicy,
} from "./policy.js";

type Layer = { route?: { path: string; methods: Record<string, boolean> } };

function joinPath(mount: string, route: string): string {
  const joined = `${mount}${route === "/" ? "" : route}`;
  return joined === "" ? "/" : joined;
}

/** Every `METHOD /path` actually registered on the given routers. */
function mountedRoutes(mounts: RouteMount[]): string[] {
  const routes: string[] = [];
  for (const mount of mounts) {
    const stack = (mount.router as Router & { stack: Layer[] }).stack;
    for (const layer of stack) {
      if (!layer.route) continue;
      for (const method of Object.keys(layer.route.methods)) {
        routes.push(`${method.toUpperCase()} ${joinPath(mount.path, layer.route.path)}`);
      }
    }
  }
  return routes.sort();
}

function declared(policies: readonly RoutePolicy[]): string[] {
  return policies.map((policy) => `${policy.method} ${policy.path}`).sort();
}

const deps = () => ({
  db: createConnection(":memory:"),
  settings: DEFAULT_AUTH_SETTINGS,
  now: Date.now,
});

describe("access table ↔ mounted routes", () => {
  it("finds the real routes (guards the walker itself)", () => {
    const routes = mountedRoutes(apiMounts(deps()));
    expect(routes).toContain("GET /patients/:id");
    expect(routes).toContain("POST /patients/:id/reports");
    expect(routes).toContain("GET /reports/:id/pdf");
    expect(routes.length).toBeGreaterThanOrEqual(17);
  });

  it("declares a policy for every route mounted under /api, and nothing else", () => {
    // Fails when a route is added without a line in API_POLICIES (it would be
    // unreachable anyway: the gate refuses what the table does not list), and
    // when a line outlives its route.
    expect(declared(API_POLICIES)).toEqual(mountedRoutes(apiMounts(deps())));
  });

  it("declares a policy for every route mounted at the root, and nothing else", () => {
    expect(declared(ROOT_POLICIES)).toEqual(mountedRoutes(rootMounts(deps().db)));
  });

  it("has no duplicate line", () => {
    for (const policies of [API_POLICIES, ROOT_POLICIES]) {
      expect(new Set(declared(policies)).size).toBe(policies.length);
    }
  });

  it("only sign-in is public, and only the root worklist is machine-local", () => {
    expect(
      API_POLICIES.filter((policy) => policy.access === "public").map(
        (policy) => `${policy.method} ${policy.path}`,
      ),
    ).toEqual(["GET /auth/status", "POST /auth/login"]);
    expect(API_POLICIES.some((policy) => policy.access === "local-machine")).toBe(false);
    expect(ROOT_POLICIES.every((policy) => policy.access === "local-machine")).toBe(true);
  });
});

describe("findPolicy", () => {
  it("matches parameters, ignores a trailing slash, follows GET for HEAD", () => {
    expect(findPolicy(API_POLICIES, "GET", "/patients/12")?.path).toBe("/patients/:id");
    expect(findPolicy(API_POLICIES, "GET", "/patients/")?.path).toBe("/patients");
    expect(findPolicy(API_POLICIES, "HEAD", "/settings")?.method).toBe("GET");
  });

  it("refuses what is not listed", () => {
    expect(findPolicy(API_POLICIES, "DELETE", "/patients/12")).toBeUndefined();
    expect(findPolicy(API_POLICIES, "GET", "/Patients")).toBeUndefined();
    expect(findPolicy(API_POLICIES, "GET", "/patients/12/reports/3")).toBeUndefined();
    expect(findPolicy(API_POLICIES, "OPTIONS", "/patients")).toBeUndefined();
  });
});

// The role matrix as approved, written out independently of the table so a
// change to either one shows up here.
const BOTH: Role[] = ["secretary", "doctor"];
const MATRIX: [HttpMethod, string, Role[]][] = [
  ["GET", "/auth/me", BOTH],
  ["POST", "/auth/logout", BOTH],
  ["GET", "/patients", BOTH],
  ["POST", "/patients", BOTH],
  ["GET", "/patients/:id", BOTH],
  ["PATCH", "/patients/:id", BOTH],
  ["POST", "/patients/:id/archive", BOTH],
  ["POST", "/patients/:id/restore", BOTH],
  ["POST", "/patients/:id/risk-factors", BOTH],
  ["GET", "/patients/:id/reports", BOTH],
  ["POST", "/patients/:id/reports", ["doctor"]],
  ["GET", "/patients/:id/reports/draft", ["doctor"]],
  ["PUT", "/reports/:id", ["doctor"]],
  ["POST", "/reports/:id/validate", ["doctor"]],
  ["GET", "/reports/:id/pdf", BOTH],
  ["GET", "/reports/:id/draft-pdf", ["doctor"]],
  ["GET", "/settings", BOTH],
  ["PUT", "/settings", ["doctor"]],
  ["GET", "/worklist", BOTH],
];

describe("role matrix, enforced over HTTP", () => {
  const db = createConnection(":memory:");
  const app = createApp(db, { log: () => {} });
  const lower = (method: HttpMethod) =>
    method.toLowerCase() as "get" | "post" | "put" | "patch" | "delete";
  const url = (path: string) => `/api${path.replace(":id", "999999")}`;

  it("covers every non-public line of the table", () => {
    expect(MATRIX.map(([method, path]) => `${method} ${path}`).sort()).toEqual(
      declared(API_POLICIES.filter((policy) => policy.access !== "public")),
    );
  });

  it.each(MATRIX)("%s %s without a session → 401", async (method, path) => {
    const response = await supertest(app)[lower(method)](url(path));
    expect(response.status).toBe(401);
    expect(response.body).toEqual({ error: "UNAUTHENTICATED" });
  });

  it.each(MATRIX)("%s %s with a made-up cookie → 401", async (method, path) => {
    const response = await supertest(app)
      [lower(method)](url(path))
      .set("Cookie", `docdoppler_session=${"A".repeat(43)}`);
    expect(response.status).toBe(401);
  });

  for (const role of BOTH) {
    it.each(MATRIX)(`%s %s as ${role}`, async (method, path, allowed) => {
      // /auth/logout would end the shared session: give it its own.
      const response = await supertest(app)
        [lower(method)](url(path))
        .set("Cookie", sessionCookieFor(db, role));
      if (allowed.includes(role)) {
        // Past the gate: whatever the handler answers (404 for the made-up
        // id, 400 for the missing body…), it is not a refusal.
        expect([401, 403]).not.toContain(response.status);
      } else {
        expect(response.status).toBe(403);
        expect(response.body).toEqual({ error: "FORBIDDEN" });
      }
    });
  }

  it("a secretary cannot create a report or change the settings, and nothing is written", async () => {
    const secretary = signedIn(app, db, "secretary");
    const patient = await secretary
      .post("/api/patients")
      .send({ first_name: "Jean", last_name: "Dupont", dob: "1958-03-12", sex: "M" });
    expect(patient.status).toBe(201);

    const report = await secretary
      .post(`/api/patients/${patient.body.id}/reports`)
      .send({ doctor_name: "Dr. Martin", exam_date: "2026-08-13" });
    expect(report.status).toBe(403);
    expect((db.prepare("SELECT COUNT(*) AS n FROM reports").get() as { n: number }).n).toBe(0);

    const settings = await secretary.put("/api/settings").send({ doctor_name: "Dr Intrus" });
    expect(settings.status).toBe(403);
    const read = await secretary.get("/api/settings");
    expect(read.status).toBe(200);
    expect(read.body.doctor_name).toBe("");
  });

  it("refuses a route that exists in no policy line even with a session (default deny)", async () => {
    const response = await signedIn(app, db).delete("/api/patients/1");
    expect(response.status).toBe(404);
    expect(response.body).toEqual({ error: "NOT_FOUND" });
  });

  it("does not tell an anonymous caller which paths exist", async () => {
    const response = await supertest(app).get("/api/definitely-not-a-route");
    expect(response.status).toBe(401);
  });
});
