import type { NextFunction, Request, Response } from "express";
import { routePatternOf } from "../auth/context.js";

export type LogLine = (line: string) => void;

type HttpishError = { status?: unknown; statusCode?: unknown; type?: unknown; code?: unknown };

function statusOf(error: unknown): number | undefined {
  const { status, statusCode } = (error ?? {}) as HttpishError;
  const value = typeof status === "number" ? status : statusCode;
  return typeof value === "number" && value >= 400 && value < 600 ? value : undefined;
}

// Stack frames only: the first line of a stack repeats the error message,
// which can quote request data (a JSON parse error quotes the body).
function framesOf(error: unknown): string {
  if (!(error instanceof Error) || typeof error.stack !== "string") return "";
  return error.stack
    .split("\n")
    .filter((line) => /^\s+at /.test(line))
    .slice(0, 8)
    .map((line) => line.trim())
    .join(" | ");
}

/**
 * Last middleware of the app. The client only ever gets a fixed code — never
 * a stack trace, an error message or a file path. The log gets the error's
 * class, its code and where it was thrown, but not its message.
 */
export function createErrorHandler(log: LogLine) {
  return (error: unknown, req: Request, res: Response, next: NextFunction): void => {
    if (res.headersSent) {
      // Too late to change the answer; let Express cut the connection.
      next(error);
      return;
    }
    const status = statusOf(error);
    if (status !== undefined && status < 500) {
      // Raised by the JSON body parser: malformed JSON, body too large, …
      const code =
        status === 413 ? "PAYLOAD_TOO_LARGE" : status === 400 ? "INVALID_JSON" : "BAD_REQUEST";
      res.status(status).json({ error: code });
      return;
    }
    const name = error instanceof Error ? error.name : typeof error;
    const code = (error as HttpishError | null)?.code;
    log(
      `error ${req.method} ${routePatternOf(res) ?? "(unmatched)"} ${name}` +
        `${typeof code === "string" ? ` code=${code}` : ""} at ${framesOf(error) || "?"}`,
    );
    res.status(500).json({ error: "INTERNAL_ERROR" });
  };
}

/**
 * One line per API request: method, route *pattern* (`/api/patients/:id`,
 * never the URL or its query string), status, user id. Nothing that
 * identifies a patient can reach this line.
 */
export function createRequestLogger(
  log: LogLine,
  userIdOf: (res: Response) => string,
) {
  return (req: Request, res: Response, next: NextFunction): void => {
    res.on("finish", () => {
      log(
        `${req.method} ${routePatternOf(res) ?? "(unmatched)"} ${res.statusCode} user=${userIdOf(res)}`,
      );
    });
    next();
  };
}
