# deploy/tls — HTTPS on the clinic LAN with a self-signed certificate

Without this, passwords, session cookies and patient data cross the clinic
network in clear text: anything on the same Wi-Fi can read them. With it, the
API process itself speaks HTTPS (`TLS_CERT_FILE` / `TLS_KEY_FILE`); nothing
else is installed, nothing uses the Internet, no public authority is involved.

The price of "no public authority": **each of the two computers must be told
once to trust this certificate**, after checking its fingerprint. That is the
whole procedure below.

| File | Role |
|---|---|
| `make-cert.sh` | Generates the private key and the self-signed certificate (`openssl` only) |
| `show-cert.sh` | Prints fingerprint, names and expiry of the installed certificate, or of the one a running server presents |

Status (2026-12-21): the scripts, the API's TLS listener and the certificate
were tested on a development machine with `curl --cacert`, and with Chromium 158
on Linux through an isolated profile. **Not yet done on the clinic machine, and
the Firefox and Windows trust steps below are written from their documentation,
not exercised** — see ["Not verified yet"](#not-verified-yet).

## How it fits together

| | TLS off (development) | TLS on (the clinic) |
|---|---|---|
| `HOST:PORT` | plain HTTP: app, `/api`, `/worklist` (this machine only) | **HTTPS only**: app and `/api`. `/worklist` answers 404 |
| `127.0.0.1:WORKLIST_HTTP_PORT` (3080) | not opened | plain HTTP, `GET /worklist` only, for the DICOM bridge |
| Session cookie | `docdoppler_session` | `__Host-docdoppler_session`, `Secure` |
| `Strict-Transport-Security` | not sent | `max-age=2592000` (30 days) |

- The DICOM bridge is unchanged. It still makes a plain-HTTP call, but to a
  port bound to `127.0.0.1`: the request never leaves the machine, so there is
  nothing on the network to encrypt and nothing on the LAN can reach that port.
  Only `BRIDGE_WORKLIST_URL` changes.
- Nothing answers plain HTTP on the LAN any more — there is deliberately no
  "redirect to https" port. A browser pointed at `http://<CLINIC_IP>:3000/`
  gets a dropped connection ("La connexion a été réinitialisée" in Firefox,
  `ERR_EMPTY_RESPONSE` in Chromium; `curl: (52) Empty reply from server`).
  **Bookmarks must be changed to `https://`.**
- Switching between HTTP and HTTPS changes the cookie's name: everybody signs
  in again once.

## The address in the URL must be in the certificate

A certificate is valid for the names listed in it (its "Subject Alternative
Names"), and for nothing else. If the app is opened as
`https://192.168.1.20:3000/`, the certificate must contain `192.168.1.20`; if
it is opened as `https://clinic-pc:3000/`, it must contain `clinic-pc`.

So the clinic machine's address **must not change**: it needs the DHCP
reservation described in
[`../systemd/README.md`, "5. Network: a fixed address"](../systemd/README.md#5-network-a-fixed-address).
If the address changes anyway, both browsers show a name-mismatch error that no
import can fix: generate a new certificate for the new address
(["Renewal"](#renewal)) — or better, restore the old address.

The server helps: at startup it prints the certificate's names, and warns when
`HOST` is an address the certificate does not contain.

## 1. Generate

On the clinic machine, as `<ADMIN_USER>`, from `/opt/docdoppler`. The directory
`/etc/docdoppler` must exist (systemd README, step 2).

```sh
sudo deploy/tls/make-cert.sh --out /etc/docdoppler/tls <CLINIC_IP>
# with a host name as well, if the app will ever be opened by name:
# sudo deploy/tls/make-cert.sh --out /etc/docdoppler/tls <CLINIC_IP> clinic-pc clinic-pc.local
```

It writes `docdoppler.key` (private key, mode 0600) and `docdoppler.crt`
(certificate — public), then prints:

```
SHA-256:      1C:3F:E9:86:…:C2:66
Names:        IP Address:192.168.1.20
Valid until:  Dec 20 16:28:27 2028 GMT
```

**Write the SHA-256 fingerprint down on paper** (or photograph the screen). It
is what each browser must show before the certificate is trusted.

The script refuses to overwrite an existing key or certificate (`--force` to
replace them — see ["Renewal"](#renewal)); `--help` lists the options.

### What is in the certificate

| Choice | Why |
|---|---|
| ECDSA P-256 key, SHA-256 signature | Supported by every current browser; small and fast |
| No passphrase on the key | The service starts unattended at boot. The file's owner and mode protect it |
| Valid 730 days (`--days`, max 825) | A renewal is a manual visit to both computers, so not shorter. A self-signed certificate cannot be revoked — a copied key stays usable until expiry — and Apple platforms reject server certificates valid for more than 825 days, so not longer |
| `subjectAltName` = the address(es) given | The only names browsers look at |
| `basicConstraints CA:TRUE, pathlen:0` | Firefox only imports a certificate as trusted if it declares itself an authority. It signs nothing but itself |
| `nameConstraints` (critical) limited to the same names | Because it is imported as an authority: a copy of the key must not be usable to impersonate *another* site to the two computers that trust it. `--no-name-constraints` leaves it out — only if a browser rejects the certificate because of it, and say so |
| `extendedKeyUsage serverAuth` | Required by browsers |

## 2. Install

```sh
sudo chown root:docdoppler       /etc/docdoppler/tls
sudo chmod 0750                  /etc/docdoppler/tls
sudo chown root:docdoppler       /etc/docdoppler/tls/docdoppler.crt
sudo chmod 0644                  /etc/docdoppler/tls/docdoppler.crt
sudo chown docdoppler:docdoppler /etc/docdoppler/tls/docdoppler.key
sudo chmod 0400                  /etc/docdoppler/tls/docdoppler.key
sudo ls -l /etc/docdoppler/tls
#   -rw-r--r-- root       docdoppler docdoppler.crt
#   -r-------- docdoppler docdoppler docdoppler.key
```

| Path | Owner, mode | Notes |
|---|---|---|
| `/etc/docdoppler/tls/` | `root:docdoppler`, `0750` | Outside the source tree and outside the database directory: an update, a rollback or a database restore never touches it |
| `…/docdoppler.crt` | `root:docdoppler`, `0644` | Public. This is the file given to the two computers |
| `…/docdoppler.key` | `docdoppler:docdoppler`, `0400` | **Never leaves this machine**, never goes on the USB stick, in an e-mail or in a backup. The API refuses to start if it is readable by group or others |

The DICOM bridge services run under the same account but have the directory
hidden from them (`InaccessiblePaths=` in their units). The key is not in the
database backup; if the disk is lost, generate a new certificate — nothing of
value is tied to the old one.

## 3. Configure

`/etc/docdoppler/api.env`:

```sh
TLS_CERT_FILE=/etc/docdoppler/tls/docdoppler.crt
TLS_KEY_FILE=/etc/docdoppler/tls/docdoppler.key
SESSION_COOKIE_SECURE=true
WORKLIST_HTTP_PORT=3080
```

`/etc/docdoppler/bridge.env` — whatever `HOST` is:

```sh
BRIDGE_WORKLIST_URL=http://127.0.0.1:3080/worklist
```

Then:

```sh
sudo systemctl restart docdoppler-api.service docdoppler-worklist.service
journalctl -u docdoppler-api.service -n 20 --no-pager
```

Expected in the journal:

```
[api-gateway] Listening on https://192.168.1.20:3000
[api-gateway] TLS certificate: SHA-256 1C:3F:…, valid until 2028-12-20T16:28:27.000Z, names: IP Address:192.168.1.20
[api-gateway] Worklist for the DICOM bridge: http://127.0.0.1:3080/worklist (plain HTTP, this machine only — set BRIDGE_WORKLIST_URL to it)
[api-gateway] Sessions: idle 30 min, max 12 h, cookie Secure=true
```

Check from the clinic machine itself (no browser, no trust store involved):

```sh
curl --cacert /etc/docdoppler/tls/docdoppler.crt https://<CLINIC_IP>:3000/api/auth/status   # {"setup_required":…}
curl "http://127.0.0.1:3080/worklist?date=$(date +%F)"                                       # [] or today's patients
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3080/api/auth/status               # 404
deploy/tls/show-cert.sh                                                                      # fingerprint + expiry
```

The firewall needs **no change**: the API port is the same (it now speaks
HTTPS), and 3080 is bound to `127.0.0.1` — do not open it.

The settings are checked together at startup; the service refuses to start,
with one `[api-gateway] Invalid configuration: …` line in the journal, when:

| Situation | Why it is refused |
|---|---|
| Only one of `TLS_CERT_FILE` / `TLS_KEY_FILE` | HTTPS needs both |
| A file is missing, unreadable, not a file, or both name the same file | — |
| The key is readable or writable by group/others | A private key belongs to the service account alone (`chmod 400`) |
| The files are not PEM, the key has a passphrase, or the key is not this certificate's | — |
| TLS on and `SESSION_COOKIE_SECURE=false` | The cookie could be sent in clear. Remove the line or set `true` (it defaults to `true` with TLS) |
| TLS off and `SESSION_COOKIE_SECURE=true` | Browsers never send a `Secure` cookie over `http://`: nobody could sign in |
| `WORKLIST_HTTP_PORT` equal to `PORT` | Two listeners, two ports |

An expired certificate, or one that does not name `HOST`, is a **warning**, not
a refusal: the app must stay reachable while the certificate is being renewed.

## 4. Make each computer trust the certificate

To do **once per computer and per browser** — on the second computer, and on
the clinic machine itself if a browser is used there.

Bring `docdoppler.crt` (**only that file**) to the computer on a USB stick.
Trust is per browser profile / per OS account: do it in the account the person
actually works in.

Whatever the method, the rule is the same: **the SHA-256 fingerprint shown on
that computer must be identical to the one written down in step 1.** If it
differs, stop — it is not the clinic's certificate.

### Preferred: import the certificate

#### Firefox (Linux and Windows)

1. `☰` → **Paramètres** (Settings) → **Vie privée et sécurité** (Privacy &
   Security) → scroll to **Certificats** → **Afficher les certificats…** (View
   Certificates…).
2. Tab **Autorités** (Authorities) → **Importer…** → choose `docdoppler.crt`.
3. In the dialog, **Voir** (View) → compare **Empreinte numérique SHA-256**
   with the paper → close.
4. Tick **Confirmer cette AC pour identifier des sites web** (Trust this CA to
   identify websites) → OK.
5. Open `https://<CLINIC_IP>:3000/`: padlock, no warning.

#### Chrome, Chromium, Edge, Brave on Linux

1. Check the fingerprint of the file:
   `openssl x509 -in docdoppler.crt -noout -fingerprint -sha256`
2. Either, in the browser: `chrome://certificate-manager` (Settings → Privacy
   and security → Security → Manage certificates) → **Local certificates** →
   **Custom / Installed by you** → **Trusted certificates** → **Import** →
   `docdoppler.crt`. (Older versions: tab **Authorities** → **Import** → tick
   "Trust this certificate for identifying websites".)
3. Or, from a terminal, in the user's account (package `nss` on Arch,
   `libnss3-tools` on Debian/Ubuntu) — this is the variant that was tested:

   ```sh
   mkdir -p ~/.pki/nssdb
   certutil -d sql:$HOME/.pki/nssdb -L >/dev/null 2>&1 || certutil -d sql:$HOME/.pki/nssdb -N --empty-password
   certutil -d sql:$HOME/.pki/nssdb -A -t "C,," -n "DocDoppler" -i docdoppler.crt
   certutil -d sql:$HOME/.pki/nssdb -L        # lists: DocDoppler  C,,
   ```
4. Close **all** windows of the browser, reopen, go to
   `https://<CLINIC_IP>:3000/`.

#### Windows (Chrome, Edge — and Firefox, which reads the Windows store by default)

1. Check the fingerprint of the file, in a command prompt:
   `certutil -dump docdoppler.crt` → line `Cert Hash(sha256)` (same digits as
   on the paper, without the colons).
2. Double-click `docdoppler.crt` → **Installer un certificat…** → **Utilisateur
   actuel** (Current User) → **Placer tous les certificats dans le magasin
   suivant** → **Parcourir…** → **Autorités de certification racines de
   confiance** (Trusted Root Certification Authorities) → Suivant → Terminer.
3. Windows shows a security warning naming the certificate
   ("DocDoppler <CLINIC_IP>") → **Oui**.
4. Close all browser windows, reopen, go to `https://<CLINIC_IP>:3000/`.
   If Firefox still warns, use the Firefox steps above.

#### After importing, in any browser

Click the padlock → certificate details → the SHA-256 fingerprint is the one
on the paper. The certificate is limited to the clinic machine's own names
(`nameConstraints`), so trusting it does not let it vouch for any other site.

### Fallback: accept the warning once

If importing is not possible. Weaker: the browser keeps saying "not secure",
and people learn to click through warnings — so be strict about the check.

1. Open `https://<CLINIC_IP>:3000/`. The browser shows a warning
   (Firefox: "Attention : risque probable de sécurité"; Chromium: "Votre
   connexion n'est pas privée").
2. **Before continuing**, display the certificate — Firefox: **Avancé…** →
   **Afficher le certificat**; Chromium: click **Non sécurisé** in the address
   bar → **Le certificat n'est pas valide** — and compare the SHA-256
   fingerprint with the paper, digit by digit.
3. Only if identical — Firefox: **Accepter le risque et poursuivre** (remembered
   for this address until the certificate changes); Chromium: **Paramètres
   avancés** → **Continuer vers le site** (Chromium forgets after a while and
   asks again: compare again).

**Rule for the secretary and the doctor:** once the computer has been set up,
a certificate warning on DocDoppler is never normal. Do not click through it,
do not type a password; call the person who maintains the installation. The
innocent causes are an expired certificate or a changed address — both are
fixed on the clinic machine, not in the browser.

## Checking the certificate later

```sh
deploy/tls/show-cert.sh                              # the installed file
deploy/tls/show-cert.sh --connect <CLINIC_IP>:3000   # what the running server presents (works from any Linux machine)
```

Both print the fingerprint, the names, the expiry date and a status line; the
exit code is 2 once the certificate has expired. The API prints the same
fingerprint and expiry in the journal at every start, and a `WARNING` from 30
days before expiry.

## Renewal

**Put the expiry date in a calendar when the certificate is generated, with a
reminder one month before.** A new certificate is a new fingerprint: every
computer has to trust it again, so plan it as a visit, not as an emergency.

```sh
cd /opt/docdoppler
deploy/tls/show-cert.sh                                               # note the "Names" line
sudo deploy/tls/make-cert.sh --force --out /etc/docdoppler/tls <CLINIC_IP> [same names as before]
# ownership and modes again — step 2 above (the new key is root's until then,
# and the API will not start)
sudo systemctl restart docdoppler-api.service
```

Then, on each computer: remove the old "DocDoppler" certificate where it was
imported (Firefox: Authorities → select → Delete or Distrust; Chromium/Linux:
`certutil -d sql:$HOME/.pki/nssdb -D -n "DocDoppler"`; Windows: `certmgr.msc` →
Trusted Root Certification Authorities → Certificates → delete), and repeat
step 4 with the new file and the new fingerprint. The bridge and the database
are not affected.

### If it lapses

The app keeps running and the API keeps starting (with a warning in the
journal), but each browser shows a certificate-expired error
(Firefox `SEC_ERROR_EXPIRED_CERTIFICATE`, Chromium `NET::ERR_CERT_DATE_INVALID`).

- Opened by IP address: the browser offers "continue anyway". Acceptable for the
  hours it takes to renew, by someone who knows why — not as the new normal.
- Opened by host name with the certificate imported: there may be **no**
  "continue" button, because of HSTS (below). Renew.

The Mindray worklist is not affected by an expired certificate (the bridge
does not use TLS).

## HSTS, and going back to plain HTTP

HTTPS responses carry `Strict-Transport-Security: max-age=2592000` (30 days;
no `includeSubDomains`, no `preload` — the host is a LAN address or a bare
machine name). What it does in practice:

- Browsers **ignore it for IP-address URLs** and for connections whose
  certificate they do not trust. Opened as `https://192.168.1.20:3000/`, it
  has no effect at all.
- Opened by **name** with the certificate imported, the browser then refuses
  plain HTTP to that name (any port) for 30 days after the last visit, and
  removes the "continue anyway" button on certificate errors.

To go back to plain HTTP (not recommended): remove `TLS_CERT_FILE`,
`TLS_KEY_FILE` and `SESSION_COOKIE_SECURE` from `api.env`, point
`BRIDGE_WORKLIST_URL` back at `http://<CLINIC_IP>:3000/worklist`, restart both
services. A browser that opened the app by name will refuse `http://` until
its 30 days run out, or until the site's data is cleared in that browser.

## Not verified yet

- The whole procedure on the clinic machine, under the systemd sandbox (the key
  being readable by the service there is expected — `/etc` is read-only, not
  hidden — but has not been run).
- Firefox import (Linux, Windows) and the Windows certificate store: steps
  written from documentation. Menu labels vary with browser versions.
- That Firefox and Windows accept the `nameConstraints` extension on a
  certificate that is both the authority and the server certificate. OpenSSL
  (curl) and Chromium 158 on Linux do. If one refuses: regenerate with
  `--no-name-constraints` and report it.
- macOS was not looked at (Keychain Access → import → "Always Trust" is the
  equivalent step).
