#!/usr/bin/env bash
# Generates the private key and the self-signed certificate of DocDoppler's
# HTTPS listener. Needs only `openssl` (>= 1.1.1); uses no network.
#
#   make-cert.sh [options] <LAN_IP> [<name> ...]
#
#   <LAN_IP>      the clinic machine's fixed address on the LAN, e.g. 192.168.1.20
#   <name> ...    more names the app will be opened by: a host name (clinic-pc,
#                 clinic-pc.local) or another IP address. The address typed in
#                 the browser MUST be one of these, or the browser refuses.
#
#   --out DIR     where to write docdoppler.crt and docdoppler.key
#                 (default: ./docdoppler-tls)
#   --days N      validity in days, 1-825 (default: 730, about two years)
#   --force       overwrite an existing key/certificate in DIR. Every browser
#                 that trusted the old certificate must then trust the new one.
#   --no-name-constraints
#                 leave out the nameConstraints extension (see README.md,
#                 "What is in the certificate") — only if a browser rejects
#                 the certificate because of it.
#   --show FILE   print fingerprint, names and expiry of an existing
#                 certificate, generate nothing (same as show-cert.sh FILE)
#
# Why about two years: a renewal is a manual visit (new file to trust on each
# computer), so not shorter; a self-signed certificate cannot be revoked, so a
# copied key stays usable until expiry, and Apple platforms refuse server
# certificates valid for more than 825 days — so not longer.
#
# Install and trust procedure: README.md in this directory.

set -euo pipefail
umask 077

DEFAULT_DAYS=730
MAX_DAYS=825

die() { echo "make-cert: $*" >&2; exit 1; }
usage() { sed -n '2,29p' "$0" | sed 's/^# \{0,1\}//'; }

command -v openssl >/dev/null 2>&1 || die "openssl is not installed."

show() {
  local cert=$1
  [ -r "$cert" ] || die "cannot read \"$cert\"."
  openssl x509 -in "$cert" -noout >/dev/null 2>&1 || die "\"$cert\" is not a PEM certificate."
  echo "Certificate:  $cert"
  echo "SHA-256:      $(openssl x509 -in "$cert" -noout -fingerprint -sha256 | cut -d= -f2)"
  echo "Names:        $(openssl x509 -in "$cert" -noout -ext subjectAltName 2>/dev/null | sed -n '2p' | sed 's/^ *//')"
  echo "Valid from:   $(openssl x509 -in "$cert" -noout -startdate | cut -d= -f2)"
  echo "Valid until:  $(openssl x509 -in "$cert" -noout -enddate | cut -d= -f2)"
  if openssl x509 -in "$cert" -noout -checkend 0 >/dev/null; then
    if openssl x509 -in "$cert" -noout -checkend $((30 * 86400)) >/dev/null; then
      echo "Status:       valid"
    else
      echo "Status:       EXPIRES WITHIN 30 DAYS - renew now (README.md, \"Renewal\")"
    fi
  else
    echo "Status:       EXPIRED - renew now (README.md, \"Renewal\")"
    return 2
  fi
}

out_dir=./docdoppler-tls
days=$DEFAULT_DAYS
force=0
constraints=1
names=()

while [ $# -gt 0 ]; do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    --out) [ $# -ge 2 ] || die "--out needs a directory."; out_dir=$2; shift 2 ;;
    --days) [ $# -ge 2 ] || die "--days needs a number."; days=$2; shift 2 ;;
    --force) force=1; shift ;;
    --no-name-constraints) constraints=0; shift ;;
    --show) [ $# -ge 2 ] || die "--show needs a certificate file."; show "$2"; exit $? ;;
    --) shift; while [ $# -gt 0 ]; do names+=("$1"); shift; done ;;
    -*) die "unknown option \"$1\" (see --help)." ;;
    *) names+=("$1"); shift ;;
  esac
done

[ ${#names[@]} -ge 1 ] || { usage >&2; exit 1; }
[[ "$days" =~ ^[0-9]+$ ]] && [ "$days" -ge 1 ] && [ "$days" -le "$MAX_DAYS" ] \
  || die "--days must be an integer from 1 to $MAX_DAYS (got \"$days\")."

is_ipv4() {
  local IFS=. part
  [[ "$1" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] || return 1
  for part in $1; do [ "$((10#$part))" -le 255 ] || return 1; done
}
is_ipv6() { [[ "$1" == *:* ]] && [[ "$1" =~ ^[0-9A-Fa-f:.]+$ ]]; }
is_hostname() {
  [ ${#1} -le 253 ] &&
    [[ "$1" =~ ^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$ ]]
}

is_ipv4 "${names[0]}" || is_ipv6 "${names[0]}" \
  || die "the first argument must be the machine's LAN IP address (got \"${names[0]}\")."

san=()
permitted=()
has_dns=0
for name in "${names[@]}"; do
  case "$name" in
    0.0.0.0|::) die "\"$name\" is not an address a browser can open; give the real LAN address." ;;
  esac
  if is_ipv4 "$name"; then
    san+=("IP:$name")
    permitted+=("permitted;IP:$name/255.255.255.255")
  elif is_ipv6 "$name"; then
    san+=("IP:$name")
    permitted+=("permitted;IP:$name/ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff")
  elif [[ "$name" =~ ^[0-9.]+$ ]]; then
    die "\"$name\" looks like an IP address but is not a valid one."
  elif is_hostname "$name"; then
    lower=$(printf '%s' "$name" | tr 'A-Z' 'a-z')
    san+=("DNS:$lower")
    permitted+=("permitted;DNS:$lower")
    has_dns=1
  else
    die "\"$name\" is neither an IP address nor a host name."
  fi
done
# A name constraint only restricts the name types it mentions. Without a DNS
# entry the certificate could still vouch for any host name, so pin the DNS
# type to a name that can never exist (.invalid is reserved, RFC 6761).
[ "$has_dns" -eq 1 ] || permitted+=("permitted;DNS:docdoppler.invalid")

join() { local IFS=,; echo "$*"; }

key="$out_dir/docdoppler.key"
cert="$out_dir/docdoppler.crt"

mkdir -p "$out_dir"
if [ "$force" -ne 1 ]; then
  for existing in "$key" "$cert"; do
    [ ! -e "$existing" ] || die "\"$existing\" already exists. Replacing it invalidates the trust
  already given on each computer; pass --force if that is what you want."
  done
fi

work=$(mktemp -d "$out_dir/.make-cert.XXXXXX")
trap 'rm -rf "$work"' EXIT

# - CA:TRUE, pathlen 0: browsers only let a certificate be imported as a
#   trusted authority if it says it is one (Firefox refuses otherwise). It
#   signs nothing but itself.
# - nameConstraints: because it is an authority, limit what it could ever
#   vouch for to this machine's own names — a copy of the key cannot be used
#   to impersonate another site to the two computers that trust it.
# - extendedKeyUsage serverAuth + subjectAltName: required by every browser.
{
  echo "[req]"
  echo "distinguished_name = dn"
  echo "prompt = no"
  echo "x509_extensions = ext"
  echo "[dn]"
  echo "CN = DocDoppler ${names[0]}"
  echo "O = DocDoppler (certificat local du cabinet)"
  echo "[ext]"
  echo "basicConstraints = critical, CA:TRUE, pathlen:0"
  echo "keyUsage = critical, digitalSignature, keyCertSign"
  echo "extendedKeyUsage = serverAuth"
  echo "subjectKeyIdentifier = hash"
  echo "subjectAltName = $(join "${san[@]}")"
  [ "$constraints" -eq 0 ] || echo "nameConstraints = critical, $(join "${permitted[@]}")"
} > "$work/openssl.cnf"

# ECDSA P-256: supported by every current browser, small, fast handshakes.
# No passphrase: the service starts unattended; the file mode protects it.
openssl ecparam -name prime256v1 -genkey -noout -out "$work/key.pem" 2>/dev/null \
  || die "key generation failed."
openssl req -x509 -new -utf8 -sha256 -key "$work/key.pem" -days "$days" \
  -config "$work/openssl.cnf" -out "$work/cert.pem" \
  || die "certificate generation failed."

chmod 600 "$work/key.pem"
chmod 644 "$work/cert.pem"
mv -f "$work/key.pem" "$key"
mv -f "$work/cert.pem" "$cert"

echo "Private key:  $key  (mode $(stat -c %a "$key" 2>/dev/null || stat -f %Lp "$key") - never copy it off this machine)"
show "$cert"
echo
echo "Write the SHA-256 fingerprint down (or photograph it): it is what each"
echo "computer's browser must show before the certificate is trusted."
echo "Next: README.md, \"Install\"."
