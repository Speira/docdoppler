import type { Request, Response } from "express";
import type { AuthSettings } from "../config.js";

// The session cookie, written by hand (no cookie library): HttpOnly so page
// scripts cannot read it, SameSite=Strict so no other site can make the
// browser send it, Path=/ and no Domain so it is bound to this exact host.
//
// Over HTTPS (SESSION_COOKIE_SECURE=true) it gains `Secure` and the `__Host-`
// name prefix, which browsers only accept from a secure origin with Path=/ and
// no Domain — a plain-HTTP page on the same host can then neither read nor
// overwrite it. The two names differ on purpose: a cookie left over from the
// HTTP period is simply ignored after the switch.

export function sessionCookieName(settings: Pick<AuthSettings, "cookieSecure">): string {
  return settings.cookieSecure ? "__Host-docdoppler_session" : "docdoppler_session";
}

function attributes(settings: AuthSettings): string {
  return `Path=/; HttpOnly; SameSite=Strict${settings.cookieSecure ? "; Secure" : ""}`;
}

export function readSessionToken(req: Request, settings: AuthSettings): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  const name = sessionCookieName(settings);
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator === -1) continue;
    if (part.slice(0, separator).trim() !== name) continue;
    const value = part.slice(separator + 1).trim();
    // Tokens are base64url; anything else is not ours.
    return /^[A-Za-z0-9_-]{20,200}$/.test(value) ? value : undefined;
  }
  return undefined;
}

export function setSessionCookie(res: Response, token: string, settings: AuthSettings): void {
  const maxAge = Math.floor(settings.sessionMaxMs / 1000);
  res.append(
    "Set-Cookie",
    `${sessionCookieName(settings)}=${token}; Max-Age=${maxAge}; ${attributes(settings)}`,
  );
}

export function clearSessionCookie(res: Response, settings: AuthSettings): void {
  res.append(
    "Set-Cookie",
    `${sessionCookieName(settings)}=; Max-Age=0; ${attributes(settings)}`,
  );
}
