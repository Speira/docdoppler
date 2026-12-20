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

/** File name of the SPA shell emitted by `vite build` (TanStack Start SPA mode). */
export const SPA_SHELL_FILE = "_shell.html";

export const FRONTEND_BUILD_COMMAND = "pnpm build";

export type AppOptions = {
  /**
   * Absolute path of the built frontend (`client-secretary/dist/client`).
   * When omitted the app is API-only: no static files, no SPA fallback.
   */
  staticDir?: string;
};

function notFound(req: Request, res: Response): void {
  res.status(404).json({ error: "NOT_FOUND" });
}

function createApiRouter(db: Database.Database): Router {
  const api = Router();
  api.use("/patients", createPatientsRouter(db));
  api.use("/patients/:id/reports", createPatientReportsRouter(db));
  api.use("/reports", createReportsRouter(db));
  api.use("/worklist", createWorklistRouter(db));
  api.use("/settings", createSettingsRouter(db));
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
    res.sendFile(SPA_SHELL_FILE, { root: staticDir }, (error) => {
      if (!error) return;
      if (res.headersSent) return next(error);
      res.status(503).type("text/plain").send(missingBuildMessage(staticDir));
    });
  });
}

export function createApp(db: Database.Database, options: AppOptions = {}): Express {
  const app: Express = express();
  app.use(express.json());

  // No CORS headers: the frontend is served from this same origin in
  // production, and in development the vite dev server proxies /api here, so
  // the browser never makes a cross-origin call. Not answering preflights also
  // means a page from another origin cannot write to the API.

  app.use("/api", createApiRouter(db));

  // Unprefixed alias kept for the DICOM worklist bridge, whose default
  // BRIDGE_WORKLIST_URL (validated on site) is http://localhost:3000/worklist.
  app.use("/worklist", createWorklistRouter(db));

  if (options.staticDir !== undefined) mountFrontend(app, options.staticDir);

  app.use(notFound);

  return app;
}
