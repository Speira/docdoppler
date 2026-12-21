import os from "node:os";
import { isOwnAddress } from "../security/local-address.js";

// What a request to the credential-less `/worklist` must look like, beyond
// coming from a local socket: addressed to this machine *by address*, and not
// sent by a browser.
//
// The socket address alone does not stop DNS rebinding. A web page opened in a
// browser on the clinic machine can have its own host name re-resolved to
// 127.0.0.1 or to the machine's LAN address; its requests then arrive from a
// local address and are same-origin from the page's point of view, so it can
// read the answer. What such a request cannot do is name this machine in its
// `Host` header: the browser puts the page's host name there.

type Interfaces = ReturnType<typeof os.networkInterfaces>;

/**
 * The host part of a `Host` header, lower-cased, without port or brackets:
 * `localhost:3000` → `localhost`, `[::1]:3000` → `::1`. Undefined when the
 * value is not a plain `host[:port]`.
 */
export function hostnameOfHostHeader(header: string | undefined): string | undefined {
  if (header === undefined) return undefined;
  const value = header.trim().toLowerCase();
  if (value === "") return undefined;

  if (value.startsWith("[")) {
    const bracketed = /^\[([0-9a-f:.]+)\](?::\d{1,5})?$/.exec(value);
    return bracketed ? bracketed[1] : undefined;
  }
  const plain = /^([a-z0-9._-]+)(?::\d{1,5})?$/.exec(value);
  return plain ? plain[1] : undefined;
}

/**
 * True when the `Host` header names this machine: `localhost`, a loopback
 * address, or one of its own interface addresses. Any other name — including
 * one that currently resolves here — is refused.
 */
export function isLocalHostHeader(
  header: string | undefined,
  interfaces: Interfaces = os.networkInterfaces(),
): boolean {
  const hostname = hostnameOfHostHeader(header);
  if (hostname === undefined) return false;
  if (hostname === "localhost") return true;
  // An IPv4-mapped or zoned form is never what a client writes in a URL, and
  // `isOwnAddress` would normalise it: only plain addresses are accepted.
  if (hostname.includes("%") || hostname.startsWith("::ffff:")) return false;
  return isOwnAddress(hostname, interfaces);
}

/**
 * Headers only a browser sends. `Origin` comes with every cross-origin and
 * every non-GET request; the `Sec-Fetch-*` family with every request made
 * from a secure context (HTTPS, or http://localhost). The bridge sends none.
 */
export const BROWSER_HEADERS = [
  "origin",
  "sec-fetch-site",
  "sec-fetch-mode",
  "sec-fetch-dest",
] as const;
