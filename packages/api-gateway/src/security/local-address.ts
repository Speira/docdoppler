import os from "node:os";
import { isIP } from "node:net";

// Who is on the other end of the socket. Only the TCP peer address is ever
// used — never X-Forwarded-For or any other header, which any client can set.

/** `::ffff:192.168.1.20` → `192.168.1.20`; drops an IPv6 zone (`fe80::1%eth0`). */
export function normalizeAddress(raw: string | undefined): string {
  if (!raw) return "";
  let address = raw.trim().toLowerCase();
  const zone = address.indexOf("%");
  if (zone !== -1) address = address.slice(0, zone);
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(address);
  if (mapped) address = mapped[1];
  return isIP(address) !== 0 ? address : "";
}

export function isLoopbackAddress(address: string): boolean {
  return address === "::1" || /^127\./.test(address);
}

type Interfaces = ReturnType<typeof os.networkInterfaces>;

/**
 * True when `rawAddress` is loopback or one of this machine's own interface
 * addresses — i.e. the connection was opened from this machine. A process on
 * this machine that connects to the machine's LAN address (the bridge does,
 * when the API is bound to it) arrives with that same LAN address as its
 * source. Interfaces are read on every call: an address obtained after
 * startup (DHCP) is honoured, one that was given up is not.
 */
export function isOwnAddress(
  rawAddress: string | undefined,
  interfaces: Interfaces = os.networkInterfaces(),
): boolean {
  const address = normalizeAddress(rawAddress);
  if (address === "") return false;
  if (isLoopbackAddress(address)) return true;
  for (const list of Object.values(interfaces)) {
    for (const entry of list ?? []) {
      if (normalizeAddress(entry.address) === address) return true;
    }
  }
  return false;
}

/** Headers a reverse proxy adds. Their presence means the peer is not the real client. */
export const PROXY_HEADERS = ["x-forwarded-for", "forwarded", "x-real-ip", "via"] as const;
