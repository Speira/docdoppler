import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import type { NextFunction, Request, Response } from "express";

// Security headers, set by hand (no helmet). See the README's "Security"
// section for what each one is for.

/**
 * Policy for the SPA. Everything comes from this server and nothing else:
 * no CDN, no remote font, no remote API (the app is local-only).
 *
 * Scripts: `'self'` plus the SHA-256 of each inline script found in the built
 * shell — never `'unsafe-inline'`. TanStack Start's shell carries two inline
 * scripts (its hydration bootstrap and the scroll-restoration snippet); they
 * are static per build, so they are allowed by hash (`shellPolicyReader`).
 *
 * Styles: `'unsafe-inline'` is needed — the shell has a `style="…"` attribute
 * and the UI libraries (toasts, dialogs) insert `<style>` elements at runtime.
 */
export function spaContentSecurityPolicy(inlineScriptHashes: readonly string[] = []): string {
  const scripts = ["'self'", ...inlineScriptHashes.map((hash) => `'sha256-${hash}'`)];
  return [
    "default-src 'self'",
    `script-src ${scripts.join(" ")}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/** Without any inline script: what every response gets unless a route says otherwise. */
export const SPA_CONTENT_SECURITY_POLICY = spaContentSecurityPolicy();

// A browser hashes the script text *after* HTML parsing, which is not always
// the bytes of the file: newlines are normalised to LF and a NUL character
// becomes U+FFFD. The second one is not theoretical — TanStack Start's
// bootstrap script contains a raw NUL (in the root match id), and hashing the
// file's bytes as-is gets that script blocked and the app never hydrates.
function asParsedByBrowser(scriptText: string): string {
  return scriptText.replace(/\r\n?/g, "\n").replace(/\0/g, "\uFFFD");
}

/** Base64 SHA-256 of every inline `<script>` (one without `src`) in an HTML document. */
export function inlineScriptHashes(html: string): string[] {
  const hashes: string[] = [];
  for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const [, attributes, body] = match;
    if (/\bsrc\s*=/i.test(attributes) || body === "") continue;
    hashes.push(createHash("sha256").update(asParsedByBrowser(body), "utf8").digest("base64"));
  }
  return hashes;
}

/**
 * The policy for the shell file at `shellPath`, recomputed when the file
 * changes (a rebuild needs no restart). A missing or unreadable shell gets
 * the hash-less policy.
 */
export function shellPolicyReader(shellPath: string): () => string {
  let cached: { stamp: string; policy: string } | undefined;
  return () => {
    try {
      const stats = statSync(shellPath);
      const stamp = `${stats.mtimeMs}:${stats.size}`;
      if (cached?.stamp !== stamp) {
        cached = {
          stamp,
          policy: spaContentSecurityPolicy(inlineScriptHashes(readFileSync(shellPath, "utf8"))),
        };
      }
      return cached.policy;
    } catch {
      return SPA_CONTENT_SECURITY_POLICY;
    }
  };
}

/** JSON responses load nothing at all. */
export const API_CONTENT_SECURITY_POLICY = "default-src 'none'; frame-ancestors 'none'";

/** The PDF is rendered by the browser's own viewer, which a `default-src 'none'` can break. */
export const PDF_CONTENT_SECURITY_POLICY = "frame-ancestors 'none'";

/**
 * HSTS, sent on HTTPS responses only (a browser ignores it over plain HTTP
 * anyway, and development stays header-free).
 *
 * - 30 days: long enough to cover a holiday, short enough that a decision to
 *   go back to plain HTTP, or a forgotten browser, sorts itself out.
 * - No `includeSubDomains`, no `preload`: the host is a LAN address or a bare
 *   machine name; there are no subdomains and no public registration.
 *
 * What it really does here: browsers do not record HSTS for an IP-address
 * host at all, nor for a connection whose certificate they do not trust
 * (the "accept the risk" path). It takes effect only where the app is opened
 * by *name* and the certificate was imported — and there it also removes the
 * "continue anyway" button on a later certificate error, which is the point.
 */
export const STRICT_TRANSPORT_SECURITY = "max-age=2592000";

/** On every response, whatever the route. */
export function securityHeaders(req: Request, res: Response, next: NextFunction): void {
  // `trust proxy` is off, so `secure` is the socket's own state (TLS or not),
  // never a forwarded header.
  if (req.secure) res.setHeader("Strict-Transport-Security", STRICT_TRANSPORT_SECURITY);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  // Same-origin navigations keep their referrer (it never leaves this
  // server); nothing is sent to any other origin.
  res.setHeader("Referrer-Policy", "same-origin");
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  res.setHeader("Content-Security-Policy", SPA_CONTENT_SECURITY_POLICY);
  next();
}

/** API responses hold patient data: never stored by a browser or a proxy. */
export function apiHeaders(_req: Request, res: Response, next: NextFunction): void {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Security-Policy", API_CONTENT_SECURITY_POLICY);
  next();
}
