import express, { type Express, type Request, type Response } from "express";
import type Database from "better-sqlite3";
import { rootMounts } from "./app.js";
import { isMachineCaller } from "./auth/context.js";
import { createLocalMachineGate } from "./auth/gate.js";
import { ROOT_POLICIES } from "./auth/policy.js";
import { DEFAULT_AUTH_SETTINGS } from "./config.js";
import { createErrorHandler, createRequestLogger, type LogLine } from "./security/errors.js";
import { apiHeaders, securityHeaders } from "./security/headers.js";

// The plain-HTTP side door for the DICOM worklist bridge, used only when the
// main listener is HTTPS.
//
// Why it exists: the bridge (Python, urllib, no credentials — and not ours to
// change here) calls `GET http://…/worklist` from this same machine. It could
// not verify a self-signed certificate, and teaching it to skip verification
// would be worse than what follows. So when TLS is on, server.ts binds this
// app to 127.0.0.1 only: the request never leaves the machine, so there is
// nothing on the wire to encrypt, and nothing on the LAN can reach it.
//
// It serves exactly the routes of `ROOT_POLICIES` (today: GET /worklist),
// behind the same gate as before — peer address must be this machine's,
// proxy headers refused, WORKLIST_READ / ACCESS_DENIED audit entries — and
// answers 404 to everything else: no API, no sign-in, no frontend.

export type WorklistAppOptions = {
  /** Clock, in Unix milliseconds — replaced in tests. */
  now?: () => number;
  /** Where request and error lines go; defaults to the process output. */
  log?: LogLine;
};

export function createWorklistApp(
  db: Database.Database,
  options: WorklistAppOptions = {},
): Express {
  const app: Express = express();
  app.disable("x-powered-by");
  // `trust proxy` stays off here too: the gate reads the socket's address.

  const log: LogLine = options.log ?? ((line) => console.log(`[api-gateway] ${line}`));
  // The local-machine gate uses neither sessions nor cookies; the settings
  // are only part of the dependency type.
  const deps = { db, settings: DEFAULT_AUTH_SETTINGS, now: options.now ?? Date.now };

  app.use(securityHeaders);
  app.use(apiHeaders);
  app.use(createRequestLogger(log, (res) => (isMachineCaller(res) ? "machine" : "-")));

  for (const mount of rootMounts(db)) {
    app.use(mount.path, createLocalMachineGate(deps, ROOT_POLICIES), mount.router);
  }

  app.use((_req: Request, res: Response) => {
    res.status(404).json({ error: "NOT_FOUND" });
  });
  app.use(createErrorHandler(log));
  return app;
}
