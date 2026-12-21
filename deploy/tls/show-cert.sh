#!/usr/bin/env bash
# Prints the SHA-256 fingerprint, names and expiry of DocDoppler's TLS
# certificate. Exit code 2 when it has expired.
#
#   show-cert.sh                      the installed one (/etc/docdoppler/tls/docdoppler.crt)
#   show-cert.sh FILE                 a certificate file
#   show-cert.sh --connect HOST:PORT  the one a running server presents, e.g.
#                                     show-cert.sh --connect 192.168.1.20:3000
#                                     (usable from the other computer, to
#                                     compare with what was written down)
#
# The certificate is public: no special rights are needed to read it.

set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)

if [ "${1:-}" = "-h" ] || [ "${1:-}" = "--help" ]; then
  sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'
  exit 0
fi

if [ "${1:-}" = "--connect" ]; then
  [ $# -eq 2 ] || { echo "show-cert: --connect needs HOST:PORT." >&2; exit 1; }
  tmp=$(mktemp)
  trap 'rm -f "$tmp"' EXIT
  # No verification on purpose: the point is to read what is presented.
  if ! openssl s_client -connect "$2" </dev/null 2>/dev/null | openssl x509 -out "$tmp" 2>/dev/null; then
    echo "show-cert: no TLS certificate obtained from $2 (server down, wrong port, or plain HTTP)." >&2
    exit 1
  fi
  echo "Presented by: $2"
  exec "$here/make-cert.sh" --show "$tmp"
fi

exec "$here/make-cert.sh" --show "${1:-/etc/docdoppler/tls/docdoppler.crt}"
