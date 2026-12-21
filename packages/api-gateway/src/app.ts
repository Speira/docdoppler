import path from "node:path";
import express, {
  Router,
  type Express,
  type Request,
  type Response,
  type NextFunction,
} from "express";
import type Database from "better-sqlite3";
import { createPatientsRouter } from "./routes/patients.js";
import { createPatientReportsRouter, createReportsRouter } from "./routes/reports.js";
import { createWorklistRouter } from "./routes/worklist.js";
import { createSettingsRouter } from "./routes/settings.js";
import { createAuthRouter } from "./routes/auth.js";
import { isMachineCaller, sessionOf } from "./auth/context.js";
import { createAccessGate, createLocalMachineGate, csrfGuard } from "./auth/gate.js";
import type { GateDeps } from "./auth/gate.js";
import { API_POLICIES, ROOT_POLICIES } from "./auth/policy.js";
import type { ScryptParams } from "./auth/passwords.js";
import { DEFAULT_AUTH_SETTINGS, type AuthSettings } from "./config.js";
import {
  createErrorHandler,
  createRequestLogger,
  type LogLine,
} from "./security/errors.js";
import { apiHeaders, securityHeaders, shellPolicyReader } from "./security/headers.js";

/** File name of the SPA shell emitted by `vite build` (TanStack Start SPA mode). */
export const SPA_SHELL_FILE = "_shell.html";

export const FRONTEND_BUILD_COMMAND = "pnpm build";

export type AppOptions = {
  /**
   * Absolute path of the built frontend (`client-secretary/dist/client`).
   * When omitted the app is API-only: no static files, no SPA fallback.
   */
  staticDir?: string;
  /**
   * False when the unprefixed, credential-less routes (`ROOT_POLICIES`, i.e.
   * `/worklist` for the DICOM bridge) are served by the loopback-only listener
   * instead (`worklist-app.ts`, when TLS is on): this app then answers 404 on
   * those paths. Default true.
   */
  localMachineRoutes?: boolean;
  /** Session and lockout settings; defaults to `DEFAULT_AUTH_SETTINGS`. */
  auth?: Partial<AuthSettings>;
  /** Clock, in Unix milliseconds — replaced in tests to move time forward. */
  now?: () => number;
  /** Cost of the decoy password hash (tests lower it). */
  scryptParams?: ScryptParams;
  /** Where request and error lines go; defaults to the process output. */
  log?: LogLine;
};

/** API prefix every route of `apiMounts` lives under. */
export const API_MOUNT_PATH = "/api";

export type RouteMount = { path: string; router: Router };

type ApiDeps = GateDeps & { scryptParams?: ScryptParams };

/**
 * Every router of the API with its mount path below `/api`. Exported so that
 * `auth/policy.test.ts` can list the real routes and check each one against
 * the access table.
 */
export function apiMounts(deps: ApiDeps): RouteMount[] {
  const { db } = deps;
  return [
    { path: "/auth", router: createAuthRouter(deps) },
    { path: "/patients", router: createPatientsRouter(db) },
    { path: "/patients/:id/reports", router: createPatientReportsRouter(db) },
    { path: "/reports", router: createReportsRouter(db) },
    { path: "/worklist", router: createWorklistRouter(db) },
    { path: "/settings", router: createSettingsRouter(db) },
  ];
}

/** Routers mounted at the root, outside `/api` (see `ROOT_POLICIES`). */
export function rootMounts(db: Database.Database): RouteMount[] {
  // Unprefixed alias kept for the DICOM worklist bridge, whose default
  // BRIDGE_WORKLIST_URL (validated on site) is http://localhost:3000/worklist.
  return [{ path: "/worklist", router: createWorklistRouter(db) }];
}

function notFound(req: Request, res: Response): void {
  res.status(404).json({ error: "NOT_FOUND" });
}

function createApiRouter(deps: ApiDeps): Router {
  const api = Router();
  api.use(apiHeaders);
  api.use(csrfGuard);
  // Session + role, from the one access table. Nothing below runs for a
  // request the table does not allow — including body parsing.
  api.use(createAccessGate(deps, API_POLICIES, API_MOUNT_PATH));
  api.use(express.json());
  for (const mount of apiMounts(deps)) api.use(mount.path, mount.router);
  // An unknown API path is a JSON 404 — it must never fall through to the SPA
  // shell, or a client would receive HTML where it expects JSON.
  api.use(notFound);
  return api;
}

function missingBuildMessage(staticDir: string): string {
  return (
    "DocDoppler : l'interface n'a pas encore été construite.\n\n" +
    `The frontend build was not found in ${staticDir}.\n` +
    `Run \`${FRONTEND_BUILD_COMMAND}\` from the repository root, then reload this page ` +
    "(no restart needed). The API itself is running under /api.\n"
  );
}

// Serves the built frontend: hashed files under /assets are cached for a year,
// everything else (the shell above all) is revalidated on every load so a new
// build is picked up immediately.
function mountFrontend(app: Express, staticDir: string): void {
  const assetsDir = path.join(staticDir, "assets") + path.sep;
  // The shell's inline scripts are allowed by hash, see security/headers.ts.
  const shellPolicy = shellPolicyReader(path.join(staticDir, SPA_SHELL_FILE));

  app.use(
    express.static(staticDir, {
      index: false,
      setHeaders: (res, filePath) => {
        res.setHeader(
          "Cache-Control",
          filePath.startsWith(assetsDir)
            ? "public, max-age=31536000, immutable"
            : "no-cache",
        );
      },
    }),
  );

  // SPA fallback: any page URL (/patients, /reports/12, …) gets the shell and
  // the client-side router takes over. A path with a file extension that
  // express.static did not find is a missing file, not a page.
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.method !== "GET" && req.method !== "HEAD") return next();
    if (path.extname(req.path) !== "") return next();
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Content-Security-Policy", shellPolicy());
    res.sendFile(SPA_SHELL_FILE, { root: staticDir }, (error) => {
      if (!error) return;
      if (res.headersSent) return next(error);
      res.status(503).type("text/plain").send(missingBuildMessage(staticDir));
    });
  });
}

export function createApp(db: Database.Database, options: AppOptions = {}): Express {
  const app: Express = express();
  app.disable("x-powered-by");
  // `trust proxy` stays off: addresses come from the socket, never a header.

  const log: LogLine = options.log ?? ((line) => console.log(`[api-gateway] ${line}`));
  const deps: ApiDeps = {
    db,
    settings: { ...DEFAULT_AUTH_SETTINGS, ...options.auth },
    now: options.now ?? Date.now,
    scryptParams: options.scryptParams,
  };

  app.use(securityHeaders);
  app.use(
    [API_MOUNT_PATH, ...ROOT_POLICIES.map((policy) => policy.path)],
    createRequestLogger(log, (res) => {
      const session = sessionOf(res);
      if (session) return String(session.user.id);
      return isMachineCaller(res) ? "machine" : "-";
    }),
  );

  // No CORS headers: the frontend is served from this same origin in
  // production, and in development the vite dev server proxies /api here, so
  // the browser never makes a cross-origin call. Not answering preflights also
  // means a page from another origin cannot write to the API.

  app.use(API_MOUNT_PATH, createApiRouter(deps));

  // Credential-less, but only for a caller on this machine (the DICOM bridge).
  for (const mount of rootMounts(db)) {
    if (options.localMachineRoutes === false) {
      // Not on this listener: a JSON 404, never the SPA shell.
      app.use(mount.path, apiHeaders, notFound);
    } else {
      app.use(mount.path, apiHeaders, createLocalMachineGate(deps, ROOT_POLICIES), mount.router);
    }
  }

  if (options.staticDir !== undefined) mountFrontend(app, options.staticDir);

  app.use(notFound);
  app.use(createErrorHandler(log));

  return app;
}
