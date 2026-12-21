import http from "node:http";
import https from "node:https";
import type Database from "better-sqlite3";
import { createApp, type AppOptions } from "./app.js";
import type { ServerConfig } from "./config.js";
import type { TlsMaterial } from "./security/tls.js";
import { createWorklistApp } from "./worklist-app.js";

// Which sockets the process opens, and what each one serves.
//
//   TLS off (development, the default):
//     http://HOST:PORT        everything: /api, the frontend, and the
//                             unprefixed /worklist for this machine only.
//   TLS on (TLS_CERT_FILE + TLS_KEY_FILE):
//     https://HOST:PORT       /api and the frontend. No unprefixed /worklist
//                             (404): the only credential-less route is taken
//                             off the LAN-facing socket altogether.
//     http://127.0.0.1:WORKLIST_HTTP_PORT
//                             GET /worklist for the DICOM bridge, nothing else.
//
// TLS is terminated here, in the Node process — never by a reverse proxy,
// which would hide the client addresses the audit log and the sign-in rate
// limit rely on. Nothing answers plain HTTP on the LAN when TLS is on: there
// is no redirect listener, so a password can never be sent in clear to a
// port that "helpfully" redirects.

/** Always loopback, never configurable: this listener must not be reachable from the LAN. */
export const WORKLIST_LISTENER_HOST = "127.0.0.1";

export type Listener = {
  role: "main" | "worklist";
  scheme: "http" | "https";
  host: string;
  port: number;
  server: http.Server | https.Server;
};

export type ListenerConfig = Pick<ServerConfig, "host" | "port" | "worklistHttpPort">;

/**
 * Builds the servers without binding them (the caller calls `listen`).
 * `tls` undefined → one plain-HTTP server, exactly the historical behaviour.
 */
export function createListeners(
  db: Database.Database,
  config: ListenerConfig,
  appOptions: Omit<AppOptions, "localMachineRoutes">,
  tls?: Pick<TlsMaterial, "cert" | "key">,
): Listener[] {
  if (tls === undefined) {
    return [
      {
        role: "main",
        scheme: "http",
        host: config.host,
        port: config.port,
        server: http.createServer(createApp(db, appOptions)),
      },
    ];
  }
  const main = https.createServer(
    // TLS 1.2 is the floor (also Node's default, stated so that it cannot
    // drift): every browser in use speaks 1.3, nothing here needs 1.0/1.1.
    { cert: tls.cert, key: tls.key, minVersion: "TLSv1.2" },
    createApp(db, { ...appOptions, localMachineRoutes: false }),
  );
  const worklist = http.createServer(
    createWorklistApp(db, { now: appOptions.now, log: appOptions.log }),
  );
  return [
    { role: "main", scheme: "https", host: config.host, port: config.port, server: main },
    {
      role: "worklist",
      scheme: "http",
      host: WORKLIST_LISTENER_HOST,
      port: config.worklistHttpPort,
      server: worklist,
    },
  ];
}
