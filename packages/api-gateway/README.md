# api-gateway

Local HTTP server for the clinic app: the JSON API under `/api`, and the built
`client-secretary` frontend on every other URL — one process, one port. Runs on
`http://127.0.0.1:3000` by default.

## Running

| Command | From | What it does |
| --- | --- | --- |
| `pnpm start` | repo root or this package | Production start: `tsx src/server.ts`, no file watcher. Serves the API **and** the built frontend. Runs until stopped (Ctrl+C / SIGTERM closes the HTTP server, then the SQLite file). |
| `pnpm build` | repo root | Type-checks the API (`tsc --noEmit`), then builds the frontend (`vite build` in `client-secretary`, output `packages/client-secretary/dist/client`). |
| `pnpm build` | this package | API pre-flight check only: `tsc --noEmit`. There is no compiled output for the API — see below. |
| `pnpm dev` | this package | Development: `tsx watch src/server.ts`, restarts on change. |
| `pnpm test` | this package (root runs every package's tests) | vitest. |
| `pnpm --filter @speira-docdoppler/api-gateway run users -- <command>` | anywhere in the repo | Account management CLI (create, passwd, disable, enable, unlock, list) — see "Accounts". |
| `pnpm --filter @speira-docdoppler/api-gateway run audit -- tail` | anywhere in the repo | Read-only view of the audit log — see "Audit log". Keep the word `run`: plain `pnpm audit` is pnpm's own dependency audit. |

Install on the clinic machine: `pnpm install` once from the repo root, then
`pnpm build && pnpm start`.

**Why no compiled `dist/`:** `tsconfig.json` is `noEmit`, and the workspace
dependency `@speira-docdoppler/shared-labels` exports TypeScript source
(`main: ./src/index.ts`) with `.js`-suffixed relative imports, which plain
`node` cannot resolve. `src/` also reads `db/schema.sql` and `assets/fonts/`
relative to the source files. Running the sources through `tsx` (the same
loader as `pnpm dev`, minus the watcher) avoids a bundler and an asset-copy
step, so `tsx` is a runtime `dependency`, not a dev one.

### Serving the frontend (since 2026-12-21)

`pnpm start` serves the `client-secretary` SPA build from `STATIC_DIR`
(`src/app.ts`, `mountFrontend`). No extra dependency — `express.static` plus a
fallback:

- `/api/*` — the JSON API. An unknown path is `404 {"error":"NOT_FOUND"}`,
  never HTML.
- `/worklist` — unprefixed alias of `/api/worklist`, kept because the DICOM
  bridge's default `BRIDGE_WORKLIST_URL` (validated on site) points at it.
  Served **only to this machine** (see "Worklist for the DICOM bridge").
- `/assets/*` and any other file of the build — served as-is. Hashed files
  under `/assets` get `Cache-Control: public, max-age=31536000, immutable`;
  everything else `no-cache`. A missing file (any path with an extension) is a
  JSON 404, not the shell.
- every other `GET`/`HEAD` (`/`, `/patients`, `/reports/12`, …) — the SPA shell
  `_shell.html`, `Cache-Control: no-cache`, so a rebuilt frontend is picked up
  on the next page load. The client-side router then renders the page.

The shell and the files under `/assets` are served **without a session** — they
contain no patient data, and the sign-in screen is part of them. Everything
that holds data is under `/api` and needs a session (see "Authentication").

If the build is missing the server still starts (a warning is logged) and page
URLs answer `503` with a plain-text message naming `pnpm build`; the API keeps
working. Building later needs no restart.

The browser is normally **not** on this machine (secretary and doctor each use
their own computer on the LAN): start with `HOST=0.0.0.0` (or the LAN address)
and open `http://<server-address>:<PORT>/` from the other computers. The
frontend only uses relative `/api/...` URLs, so nothing depends on `localhost`.

**No CORS headers are sent** (the previous `Access-Control-Allow-Origin: *` is
gone). Page and API share one origin in production, and in development the
vite dev server proxies `/api` to this process, so the browser never makes a
cross-origin request. Consequence: a tool running in a browser on another
origin can no longer call the API; server-side callers (the bridge, curl) are
unaffected.

`createApp(db)` without `{ staticDir }` is API-only (what the tests use).

### Environment variables

All optional. An empty value counts as unset. They are validated at startup
(`src/config.ts`); an invalid value prints one `[api-gateway] …` line and exits
with code 1 before anything is opened.

| Variable | Default | Meaning |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | Interface to listen on — an IP address or host name. The default is reachable from this machine only; set `HOST=0.0.0.0` (or the machine's LAN address) to let other machines on the clinic LAN reach the API. **Before the 2026-12-07 change the server listened on all interfaces.** |
| `PORT` | `3000` | TCP port, integer 1–65535. Changing it also means changing the bridge's `BRIDGE_WORKLIST_URL` and, in development, the frontend's `API_PROXY_TARGET`. |
| `DATA_DIR` | `packages/api-gateway/data/` | Directory holding the database file `docdoppler.sqlite3`. Created if missing; must be writable. Prefer an absolute path: a relative one resolves against the process working directory, which is `packages/api-gateway` when started through `pnpm start` (even from the repo root). |
| `DB_PATH` | — | Full path of the SQLite file; wins over `DATA_DIR` when both are set. Must be a file on disk (not `:memory:`, not a directory). |
| `STATIC_DIR` | `packages/client-secretary/dist/client/` | Directory holding the built frontend (the one containing `_shell.html`). Must be a directory path — a URL or an `.html` file is rejected, and an existing path that is not a directory stops startup. A missing directory is only a warning (see above). Relative values resolve like `DATA_DIR`. |

| `SESSION_COOKIE_SECURE` | `false` | `true`/`false` (or `1`/`0`). Adds `Secure` to the session cookie and switches its name to `__Host-docdoppler_session`. **Must be `true` as soon as the app is served over HTTPS, and must stay `false` while it is plain HTTP** — a `Secure` cookie is never sent back over HTTP, so nobody could sign in. |
| `SESSION_IDLE_MINUTES` | `30` | A session with no request for this long is closed. 1–1440. Must not exceed `SESSION_MAX_HOURS`. |
| `SESSION_MAX_HOURS` | `12` | A session is closed this long after sign-in, however active. 1–168. |
| `LOGIN_MAX_FAILURES` | `5` | Consecutive failed sign-ins before an account is locked. 1–100. |
| `LOGIN_LOCKOUT_MINUTES` | `15` | How long a locked account stays locked. 1–1440. |

Example: `HOST=0.0.0.0 PORT=8080 DATA_DIR=/srv/docdoppler pnpm start`.

The `users` and `audit` commands read the same `DATA_DIR` / `DB_PATH` — run
them with the environment the server runs with, or they will look at another
database (they print the path they opened, and refuse to create a new file).

Startup also fails with a clear message when the data directory cannot be
created/written, the database cannot be opened, the port is already in use, or
`HOST` is not an address of this machine.

## Authentication, roles, audit (since 2026-12-21, roadmap B1–B4)

Two people use the app — one secretary, one doctor — each from their own
computer. Everything under `/api` except sign-in needs a session; what a
session may do depends on its account's role.

### Accounts

Roles: `secretary` and `doctor`. There is **no sign-up screen, no account UI
and no password reset by e-mail**: accounts live in the `users` table and are
managed on the clinic machine with the CLI, by whoever administers it.

```bash
# same DATA_DIR / DB_PATH as the server — see deploy/systemd/README.md for the
# exact command on an installed machine
pnpm --filter @speira-docdoppler/api-gateway run users -- create dr.martin --role doctor --name "Dr Martin"
pnpm --filter @speira-docdoppler/api-gateway run users -- create accueil --role secretary --name "Secrétariat"
pnpm --filter @speira-docdoppler/api-gateway run users -- list
```

| Command | Effect |
| --- | --- |
| `create <username> --role secretary\|doctor [--name "…"]` | New account. `--name` is what the header shows (defaults to the user name). |
| `passwd <username>` | New password; closes the account's open sessions and clears a lockout. This is the "forgotten password" procedure. |
| `disable <username>` | Sign-in refused, open sessions closed at once. |
| `enable <username>` | Sign-in allowed again; also clears a lockout. |
| `unlock <username>` | Clears a lockout without touching the password. |
| `list` | User name, role, state (`active` / `locked` / `disabled`), displayed name. |

- The password is typed twice at a **hidden prompt**. It is never an argument,
  never read from a pipe (the command refuses when stdin is not a terminal),
  never printed or logged.
- Rules: at least **10 characters**, at most 256, nothing else (no composition
  rules). User names: 2–32 of `a-z 0-9 . _ -`, case-insensitive.
- Accounts are never deleted (a database trigger refuses it), only disabled, so
  audit entries always resolve to an account.
- Each command is written to the audit log (`ACCOUNT_*`, role `cli`).
- **No account yet:** the server starts normally and logs a warning;
  `GET /api/auth/status` answers `{"setup_required": true}` and the sign-in
  screen tells the user that the administrator must create the accounts.

Passwords are hashed with Node's built-in **scrypt** (`src/auth/passwords.ts`,
no dependency): N = 2^17, r = 8, p = 1 (OWASP's current minimum, ≈128 MiB and a
few hundred ms per sign-in), 16-byte random salt per account, constant-time
comparison. The stored string carries its parameters
(`scrypt$N$r$p$salt$key`), so the cost can be raised later without
invalidating existing accounts.

### Sessions and the cookie

Sign-in creates a random 256-bit token. The browser gets it in a cookie; the
`sessions` table stores **only its SHA-256**, so a copy of the database or of
a backup is not a usable session.

| Cookie attribute | Value |
| --- | --- |
| Name | `docdoppler_session` (`__Host-docdoppler_session` when `SESSION_COOKIE_SECURE=true`) |
| `HttpOnly` | always — page scripts cannot read it |
| `SameSite=Strict` | always — no other site can make the browser send it |
| `Path=/`, no `Domain` | bound to this exact host |
| `Secure` | only when `SESSION_COOKIE_SECURE=true` |
| `Max-Age` | the absolute lifetime (`SESSION_MAX_HOURS`) |

A session ends: after `SESSION_IDLE_MINUTES` without a request (every
authenticated request restarts that clock); `SESSION_MAX_HOURS` after sign-in;
on sign-out; when the account is disabled or its password changed; when the
same browser signs in again (a new token every time). The first request made
with an expired session answers `401 SESSION_EXPIRED` (and writes one
`SESSION_EXPIRED` audit entry); later ones `401 UNAUTHENTICATED`. Expired rows
are deleted when presented, at each sign-in, and every 15 minutes by the
server.

### Auth endpoints

| Route | Access | Answer |
| --- | --- | --- |
| `GET /api/auth/status` | public | `200 { "setup_required": boolean }` — true when no account exists. |
| `POST /api/auth/login` | public | Body `{ "username", "password" }`. `200 { user: { id, username, display_name, role }, session: { expires_at, idle_timeout_minutes } }` + the cookie. `400 CREDENTIALS_REQUIRED` (missing/empty/oversized field), `401 INVALID_CREDENTIALS`, `429 TOO_MANY_ATTEMPTS` with `Retry-After` (seconds). |
| `GET /api/auth/me` | any session | Same body as a successful login. `401` without a session. |
| `POST /api/auth/logout` | any session | `204`, session deleted server-side, cookie cleared. |

Sign-in protection:

- **Lockout:** `LOGIN_MAX_FAILURES` consecutive wrong passwords lock the
  account for `LOGIN_LOCKOUT_MINUTES` (stored in the database, so a restart
  does not lift it). While locked even the right password answers `429`.
  `users unlock` lifts it.
- **Per address:** at most 20 sign-in attempts per client address per 5 minutes
  (in memory), whatever the user name.
- **No account enumeration:** an unknown user name, a disabled account and a
  wrong password all answer `401 INVALID_CREDENTIALS`, all cost one scrypt
  computation, and an unknown name is "locked" after the same number of
  failures (in memory) — so neither the answer nor its timing nor a lockout
  says whether a user name exists.
- Known limit: anyone on the LAN can lock an account by guessing wrong five
  times. With two users on one site this was accepted; `users unlock` is the
  remedy.

### Role matrix

Declared in **one table**, `src/auth/policy.ts` (`API_POLICIES`,
`ROOT_POLICIES`), and enforced by one gate in front of every router
(`src/auth/gate.ts`). Route handlers contain no role check. **Default deny:** a
request that matches no line of the table is refused before any router sees it
(`401` without a session, `404 NOT_FOUND` with one), and
`src/auth/policy.test.ts` fails if a route is mounted without a line, or a line
has no route.

| Route | Anonymous | Secretary | Doctor |
| --- | --- | --- | --- |
| `GET /api/auth/status`, `POST /api/auth/login` | yes | yes | yes |
| `GET /api/auth/me`, `POST /api/auth/logout` | 401 | yes | yes |
| `GET /api/patients`, `GET /api/patients/:id` | 401 | yes | yes |
| `POST /api/patients`, `PATCH /api/patients/:id` | 401 | yes | yes |
| `POST /api/patients/:id/archive`, `…/restore` | 401 | yes | yes |
| `POST /api/patients/:id/risk-factors` | 401 | yes | yes |
| `GET /api/patients/:id/reports`, `GET /api/reports/:id/pdf` | 401 | yes | yes |
| `POST /api/patients/:id/reports` | 401 | **403** | yes |
| `GET /api/settings` | 401 | yes | yes |
| `PUT /api/settings` | 401 | **403** | yes |
| `GET /api/worklist` | 401 | yes | yes |
| `GET /worklist` (no prefix) | this machine only, see below | — | — |
| static files, SPA shell | yes | yes | yes |

Error codes added by the gate: `401 UNAUTHENTICATED`, `401 SESSION_EXPIRED`,
`403 FORBIDDEN` (role), `403 CROSS_ORIGIN_REFUSED` and `415 JSON_REQUIRED`
(CSRF guard, below). To change who may do what, edit the table — and the
frontend's mirror, `client-secretary/src/features/authFeatures/permissions.ts`.

### Worklist for the DICOM bridge

The Python bridge calls the unprefixed `GET /worklist` with no credentials,
from this same machine. Rule (`createLocalMachineGate`,
`src/security/local-address.ts`): the request is served only when the **TCP
peer address** is loopback (`127.0.0.0/8`, `::1`) or one of this machine's own
interface addresses — read at each request, IPv4-mapped IPv6 handled.
Anything else answers `403 FORBIDDEN`.

- A process on this machine that connects to the machine's LAN address arrives
  *from* that LAN address, so both `http://localhost:3000/worklist` and
  `http://<CLINIC_IP>:3000/worklist` work for the bridge.
- `X-Forwarded-For` is never read to decide who the caller is (`trust proxy` is
  off). The reverse holds too: a request that carries `X-Forwarded-For`,
  `Forwarded`, `X-Real-IP` or `Via` is **refused**, because behind a reverse
  proxy on this machine every caller would look local.
  **If a reverse proxy is ever put in front of the API, it must not forward
  `/worklist`.**
- `GET /api/worklist` is the same data for a signed-in user.
- Any local process (any OS account on the clinic machine) can read the
  worklist this way. That is the accepted trade-off for a credential-less
  bridge; it is no wider than what those accounts could read from the bridge's
  own traffic.

### CSRF

No token is used. Three things together make a forged request fail
(`csrfGuard`, `src/auth/gate.ts`):

1. The cookie is `SameSite=Strict`: a page on another *site* cannot make the
   browser attach it, whatever the request.
2. No CORS header is ever sent and preflights are not answered, so a page on
   another origin cannot send `Content-Type: application/json` or read any
   answer.
3. Every state-changing `/api` request (`POST`/`PUT`/`PATCH`/`DELETE`,
   sign-in included) is refused when
   - the browser says it comes from elsewhere: `Sec-Fetch-Site` other than
     `same-origin` (sent on HTTPS and localhost), or an `Origin` whose host is
     not the request's `Host` (sent with every non-GET request, plain HTTP
     included) → `403 CROSS_ORIGIN_REFUSED`;
   - it has a body or a content type that is not `application/json` →
     `415 JSON_REQUIRED` (HTML forms can only send urlencoded, multipart or
     text/plain).

Why point 3 was added to the design's "SameSite + JSON only": `SameSite`
compares *sites*, and a site ignores the port — another web application on the
same host (`http://<CLINIC_IP>:8080`) is "same site" and its requests would
carry the cookie. Two routes (`archive`, `restore`) take no body, so "must be
JSON" alone would not stop a bodiless cross-origin `POST` from there. The
`Origin`/`Host` comparison does. Non-browser callers (curl, the bridge, tests)
send neither header and are unaffected; they hold no ambient cookie.

In development the vite dev server proxies `/api` and keeps the browser's
`Host` (`localhost:3001`), which matches the `Origin` — do not add
`changeOrigin: true` to that proxy.

GET requests are never state-changing in this API; keep it that way.

### Audit log

Table `audit_log`, **append-only**: `BEFORE UPDATE` and `BEFORE DELETE`
triggers (`ensureAuditLogAppendOnly`, `src/db/index.ts`) abort any change,
whatever code issues it.

| Column | Content |
| --- | --- |
| `id`, `at` | sequence, UTC timestamp (`2026-12-21T09:00:00.000Z`) |
| `user_id`, `username`, `role` | who, **as they were at that time** (copied, not joined). All empty for an unknown caller; role `machine` for the local bridge; role `cli` for the `users` command (then `username` is the account that was changed). |
| `action` | one code from `AUDIT_ACTIONS` (`src/audit/audit.ts`) |
| `patient_id`, `report_id` | when the action concerns one |
| `outcome` | `success`, `failure` or `denied` |
| `client_address` | the TCP peer address (never a header) |

There is **no free-text column** and no way to pass one: no patient name, no
birth date, no clinical content, nothing typed by a user. What is typed as the
user name of a failed sign-in is not stored either (people do type their
password in the wrong field) — a failure against an existing account records
that account, a failure against an unknown name records no name.

| Action | Written when |
| --- | --- |
| `LOGIN_SUCCESS` | sign-in |
| `LOGIN_FAILURE` | wrong password / unknown or disabled account (`failure`); attempt on a locked account (`denied`) |
| `ACCOUNT_LOCKED` | the failure that locks an account |
| `LOGOUT` | sign-out |
| `SESSION_EXPIRED` | first request presenting an expired session |
| `ACCESS_DENIED` | a `403`: wrong role (with the target patient/report id), or `/worklist` from another machine (at most 5 entries per address per 5 min) |
| `PATIENT_LIST` | `GET /api/patients` — one entry per call, not per row |
| `PATIENT_READ` | `GET /api/patients/:id` |
| `PATIENT_CREATE`, `PATIENT_UPDATE` | create, edit |
| `PATIENT_ARCHIVE`, `PATIENT_RESTORE` | only when the state really changed (both routes are idempotent) |
| `RISK_FACTORS_ADD` | new risk-factors entry |
| `REPORT_LIST` | `GET /api/patients/:id/reports` — one entry per call |
| `REPORT_CREATE` | new report |
| `REPORT_PDF` | PDF generated/downloaded |
| `SETTINGS_UPDATE` | clinic settings saved |
| `WORKLIST_READ` | `/api/worklist` (a user) or `/worklist` (role `machine`) |
| `ACCOUNT_CREATE`, `ACCOUNT_PASSWORD_CHANGE`, `ACCOUNT_DISABLE`, `ACCOUNT_ENABLE`, `ACCOUNT_UNLOCK` | the `users` CLI |

Not recorded: `401`s without a session and sign-in attempts refused by the
per-address limit (both are what a flood produces, and the table cannot be
trimmed); requests that failed validation or found nothing (`400`, `404`,
`409`); reading the clinic settings.

**An action that cannot be traced does not happen.** Every state change runs
in one SQLite transaction with its audit entry (`runAudited`): if the insert
fails the change is rolled back and the request answers `500`. Reads write
their entry before the response is sent, the PDF before its first byte.

Known noise: the frontend's patient list and home page ask
`GET /api/patients/:id/reports?limit=1` once per patient to show the report
status, so one page view writes one `REPORT_LIST` entry per patient. The cure
is to return the latest report id with the patient list (one call) — not done
here.

Reading it (no UI):

```bash
pnpm --filter @speira-docdoppler/api-gateway run audit -- tail              # last 50
pnpm --filter @speira-docdoppler/api-gateway run audit -- tail --n 500
pnpm --filter @speira-docdoppler/api-gateway run audit -- tail --patient 12
```

One line per entry, oldest first: time, `username#id`, role, action, outcome,
`patient=`, `report=`, address. Read-only. Retention: nothing is ever removed
(the triggers forbid it); the table is part of the SQLite file and therefore
of the backups.

### Security headers and error handling

Set by hand in `src/security/headers.ts` (no helmet), on every response:

| Header | Value | Why |
| --- | --- | --- |
| `X-Content-Type-Options` | `nosniff` | no MIME guessing |
| `X-Frame-Options` + CSP `frame-ancestors 'none'` | `DENY` | the app cannot be framed (clickjacking) |
| `Referrer-Policy` | `same-origin` | URLs (which contain patient ids) are never sent to another origin |
| `Cross-Origin-Opener-Policy`, `Cross-Origin-Resource-Policy` | `same-origin` | no other origin can hold a handle on, or embed, these responses |
| `Cache-Control` on `/api/*` and `/worklist` | `no-store` | patient data is not kept in a browser or proxy cache — PDFs included |
| `Content-Security-Policy` on `/api/*` | `default-src 'none'; frame-ancestors 'none'` | a JSON answer loads nothing (the PDF answer has only `frame-ancestors 'none'`, so the browser's PDF viewer works) |
| `Content-Security-Policy` on pages | see below | |
| `X-Powered-By` | removed | |

CSP of the SPA shell:

```
default-src 'self'; script-src 'self' 'sha256-…' 'sha256-…'; style-src 'self' 'unsafe-inline';
img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none';
base-uri 'none'; form-action 'self'; frame-ancestors 'none'
```

- **Scripts: no `'unsafe-inline'`, no `'unsafe-eval'`.** The built shell
  (`_shell.html`) contains two inline scripts emitted by TanStack Start — its
  hydration bootstrap (`$_TSR`, with the route manifest) and the
  scroll-restoration snippet — and the app does not start without the first.
  They are static per build, so the server reads the shell, hashes each inline
  script and allows exactly those hashes (`shellPolicyReader`; recomputed when
  the file changes, so a rebuild needs no restart). The hash is taken on the
  text as a browser parses it: the bootstrap contains a raw NUL character that
  HTML parsing turns into U+FFFD — hashing the file's bytes blocks the script
  (found with headless Chromium, covered by a test).
- **Styles: `'unsafe-inline'`.** The shell has a `style="…"` attribute and the
  UI libraries insert `<style>` elements at runtime (toasts, dialogs).
- **Nothing remote.** `connect-src`, `font-src`, `style-src` are `'self'`: the
  page cannot call, or load from, any other host — which is the local-only
  rule, now enforced by the browser. Side effect: `client-secretary`'s
  `styles.css` starts with an `@import` of Google Fonts (Fraunces, Manrope);
  that request is now **blocked**, the fonts fall back to Georgia / the system
  font, and the browser console shows one CSP error per page load. Self-host
  the two fonts or drop the import (not done here).

Errors (`src/security/errors.ts`): the last middleware answers any unhandled
error with `500 {"error":"INTERNAL_ERROR"}` — never a stack trace, a message or
a path. Malformed JSON is `400 INVALID_JSON`, a body over 100 kB
`413 PAYLOAD_TOO_LARGE`. The server log gets the error's class, its `code` and
the stack frames, but **not its message**, which can quote request data.

Request log (stdout, one line per `/api` or `/worklist` request):

```
[api-gateway] GET /api/patients/:id 200 user=2
[api-gateway] GET /worklist 200 user=machine
```

Method, route **pattern** (never the URL or the query string), status, user id
— nothing else. `src/security/security.test.ts` ("log hygiene") drives every
route with an unmistakable fake identity, clinical text and password and
asserts none of it appears in anything the process writes.

### Hardening checklist (roadmap B3)

- [x] Binds to `127.0.0.1` unless `HOST` says otherwise
- [x] No CORS headers, preflights unanswered
- [x] Session cookie `HttpOnly`, `SameSite=Strict`; `Secure` by configuration
- [x] Passwords: scrypt, per-user salt, constant-time comparison
- [x] Account lockout + per-address limit on sign-in; no account enumeration
- [x] One access table, default deny, test for unlisted routes
- [x] CSRF: `SameSite` + `Origin`/`Sec-Fetch-Site` check + JSON-only bodies
- [x] Security headers, CSP without inline/eval scripts, `no-store` on data
- [x] No stack trace or internal message to the client
- [x] Logs carry ids and route patterns only
- [x] Append-only audit log, written transactionally
- [ ] HTTPS (next task) — then `SESSION_COOKIE_SECURE=true` and an HSTS header
- [ ] `pnpm audit` in a script or CI (roadmap B9)

### Tests

Route tests sign in through one helper, `src/testing/auth.ts`:
`signedIn(app, db)` (doctor) or `signedIn(app, db, "secretary")` returns a
client with a session cookie, used where tests called `supertest(app)`.
Accounts and sessions are written straight to the database, so no test pays for
a real password hash unless it tests sign-in (those pass a cheap scrypt cost
through `createApp(db, { scryptParams })`). `createApp` also accepts `now`
(clock), `auth` (settings) and `log`.

### Schema and migration

Three tables — `users`, `sessions`, `audit_log` — are created by `schema.sql`
(`CREATE TABLE IF NOT EXISTS`, which runs on every connection), and
`ensureAuditLogAppendOnly` adds the triggers `audit_log_no_update`,
`audit_log_no_delete` and `users_no_delete` (`IF NOT EXISTS`). An existing
database is therefore upgraded on the next start, with no existing row touched;
it then has **no account**, so the next step is `users create`.
`src/db/auth-migration.test.ts` runs this against a database built from the
pre-change schema (`src/db/fixtures/schema-pre-auth.sql`, frozen).

## HTTP API

Every route below is mounted under **`/api`** (since 2026-12-21; they were at
the root before). `GET /worklist` alone is also still answered without the
prefix, to this machine only.

**Every route below needs a session** (cookie from `POST /api/auth/login`) and
can therefore also answer `401 UNAUTHENTICATED` / `401 SESSION_EXPIRED`, and
`403 FORBIDDEN` when the role is not allowed — see "Role matrix" above. Those
codes are not repeated per route.

All bodies are JSON. All errors are `{ "error": "CODE_NAME" }` — no message text, no French; the frontend maps codes to French labels.

## Patients

### `POST /api/patients`

Create a patient.

Body (`exam_date` optional, everything else required):

```json
{
  "first_name": "Jean",
  "last_name": "Dupont",
  "dob": "1958-03-12",
  "sex": "M",
  "exam_date": "2026-09-01"
}
```

`sex` is `"M"`, `"F"` or `"O"` (other — the DICOM code, shown as "Autre" in the UI). `dob` is `YYYY-MM-DD`, must be a real calendar date, not in the future. `exam_date` is `YYYY-MM-DD`, must be a real calendar date; if omitted, defaults server-side to today's date. Unlike `dob`, it may be in the future (advance bookings). `accession_number` is generated server-side (`YYYYMMDD-NNN`, sequenced per `exam_date`) and cannot be set by the caller.

- `201` → the created patient row: `{ id, first_name, last_name, dob, sex, exam_date, accession_number, created_at, updated_at, archived_at }` (`archived_at` is `null` for an active patient, see "Archive and restore" below)
- `400` → `FIRST_NAME_REQUIRED` | `LAST_NAME_REQUIRED` | `DOB_REQUIRED` | `DOB_INVALID` | `DOB_IN_FUTURE` | `SEX_REQUIRED` | `SEX_INVALID` | `EXAM_DATE_INVALID`

### `GET /api/patients`

List patients, ordered by `last_name` then `first_name`. **Active patients
only by default** — archived ones are a separate list.

Query param (optional):

- `archived` — `false`, empty or absent: active patients (`archived_at` is
  `null`). `true`: archived patients only. There is no "both" value; ask twice.

- `200` → `[{ id, first_name, last_name, dob, sex, exam_date, accession_number, created_at, updated_at, archived_at }, ...]`
- `400` → `ARCHIVED_FILTER_INVALID` (any other value, or the parameter repeated)

The frontend's home-page counts are built from the default list, so they count
active patients only.

### `GET /api/patients/:id`

- `200` → the patient row plus `riskFactors`: the most recent risk-factors entry (see below), or `null` if the patient has none yet. Works the same for an archived patient (`archived_at` is then set).
- `404` → `PATIENT_NOT_FOUND`

### `PATCH /api/patients/:id`

Partial update — send only the fields that changed. Same field rules as create, except `exam_date` is never defaulted here — omit it to leave it unchanged.

Body: any subset of `{ first_name, last_name, dob, sex, exam_date }`.

- `200` → the updated patient row
- `404` → `PATIENT_NOT_FOUND`
- `409` → `PATIENT_ARCHIVED` (an archived patient is read-only until restored; checked before the body is validated)
- `400` → same codes as create, for whichever field was sent and is invalid

### Archive and restore (since 2026-12-21)

**There is no delete endpoint, for anything.** `DELETE /api/patients/:id`
existed until 2026-12-21 and hard-deleted the patient with every report,
artery row and risk-factors entry (`ON DELETE CASCADE`); it was removed. Any
`DELETE` request now gets `404 NOT_FOUND`. A patient is **archived** instead:

#### `POST /api/patients/:id/archive`

No body. Sets `archived_at` (UTC, `YYYY-MM-DD HH:MM:SS`). Idempotent — archiving
an already archived patient changes nothing and keeps the original date.

- `200` → the patient row, `archived_at` set
- `404` → `PATIENT_NOT_FOUND`

#### `POST /api/patients/:id/restore`

No body. Clears `archived_at`. Idempotent — restoring an active patient
changes nothing.

- `200` → the patient row, `archived_at: null`
- `404` → `PATIENT_NOT_FOUND`

What archiving does, and does not do:

| | Active | Archived |
| --- | --- | --- |
| `GET /api/patients` (default) | listed | not listed (`?archived=true` lists it) |
| `GET /worklist` | listed on its exam date | **never listed** — it must not reappear on the scanner |
| `GET /api/patients/:id`, `GET …/reports`, `GET /api/reports/:id/pdf` | readable | readable, unchanged |
| `PATCH /api/patients/:id`, `POST …/risk-factors`, `POST …/reports` | allowed | `409 PATIENT_ARCHIVED` |

Nothing is removed from the database by archiving, and nothing else can remove
it either: as defence in depth, `ensureNoDeleteTriggers` (`src/db/index.ts`)
installs a `BEFORE DELETE` trigger on `patients`, `risk_factors`, `reports`
and `report_arteries` that aborts the statement (`… rows are never deleted
(medical record)`), whatever code issues it. The foreign keys are still
declared `ON DELETE CASCADE` — turning them into `RESTRICT` would mean
rebuilding `reports` and `risk_factors` on the live database — but the cascade
can no longer start. To remove rows by hand (e.g. test patients before go-live)
the triggers must be dropped first, deliberately, in `sqlite3`; they come back
at the next start.

An existing database is upgraded on the next start: `ensureArchivedAtColumn`
adds the nullable column (every existing patient stays active) and the
triggers are created with `IF NOT EXISTS`. No data is rewritten.

Both roles may archive and restore. The audit entry (`PATIENT_ARCHIVE` /
`PATIENT_RESTORE`) is written in `changeArchiveState`
(`src/routes/patients.ts`) — the single code path behind the two routes — in
the same transaction as the change, and only when the state really changed.

## Risk factors

Risk-factors entries are **append-only** — each call creates a new dated entry; there is no update/delete for a past entry, and no endpoint to list the full history (only the latest, via `GET /api/patients/:id`).

### `POST /api/patients/:id/risk-factors`

Body: any subset of the boolean fields below. Omitted fields default to `false`.

```json
{
  "diabetes": true,
  "hypertension": false,
  "cholesterol": false,
  "obesity": false,
  "vertigo": false,
  "carotid_bruit": false,
  "avc": false,
  "smoking": false
}
```

- `201` → the created entry: `{ id, patient_id, diabetes, hypertension, cholesterol, obesity, vertigo, carotid_bruit, avc, smoking, created_at, updated_at }` (booleans come back as `0`/`1`, matching SQLite storage)
- `404` → `PATIENT_NOT_FOUND`
- `409` → `PATIENT_ARCHIVED`
- `400` → `RISK_FACTOR_VALUE_INVALID` (a field was sent with a non-boolean value)

## Reports

Reports are **append-only** — each call creates a new report; there is no
update/delete endpoint, and a patient can accumulate multiple reports over
time (re-exams). `exam_date` here is independent of the patient's
`exam_date` — it's snapshotted at report creation, not looked up live.

### `POST /api/patients/:id/reports`

**Doctor only** (`403 FORBIDDEN` for the secretary).

Arterial-only scope (TSA / aorte abdominale / membres inférieurs) — see
`docs/report-module.md`'s 2026-08-17 revision note for why this replaced the
original carotide/artère+veine membre sup/inf shape.

Body (`doctor_name` and `exam_date` required, everything else optional):

```json
{
  "doctor_name": "Dr. Martin",
  "exam_date": "2026-08-13",
  "correspondant_dossier": "Dr. Petit",
  "indication": "Bilan vasculaire (tabagisme, hypertension)",
  "tsa": {
    "imt_droit": 0.62,
    "imt_gauche": 0.64,
    "aci_acc_ratio_droit": 0.81,
    "aci_acc_ratio_gauche": 0.81,
    "findings_text": "Plaques athéromateuses bilatérales…"
  },
  "aorte_abdominale": {
    "diametre": "14 à 18 mm",
    "findings_text": "Anévrisme fusiforme sous-rénal…"
  },
  "membres_inferieurs": {
    "pression_cheville_droite": 120,
    "pression_cheville_gauche": 130,
    "pression_bras_droit": 130,
    "pression_bras_gauche": 140,
    "findings_text": "Athéromatose diffuse…",
    "arteres": {
      "droite": {
        "afc": { "vsm": 90, "spectre": "triphasique" },
        "afs": { "spectre": "monophasique" }
      },
      "gauche": {}
    }
  },
  "conclusion": "Athéromatose polyvasculaire."
}
```

Omitted top-level or nested fields default to `""` (text), `null` (numbers),
or `false` (`aorte_abdominale.anevrisme`).

`membres_inferieurs.arteres` is optional and structures per-artery findings:
`{ [side]: { [artery]: { vsm, spectre } } }`, `side` one of `droite`/`gauche`,
`artery` one of `afc`/`afs`/`poplitee`/`tibiale_anterieure`/
`tibiale_posterieure`/`fibulaire` (see `docs/report-module.md`'s 2026-09-01
"structured per-artery entry" revision). An omitted side, an omitted artery,
or `spectre: ""` all mean "not examined" — sparse input in, sparse rows
stored. `spectre` must be `""`, `monophasique`, `diphasique`, or
`triphasique`; `vsm` must be a number or omitted. An unknown side/artery key,
an invalid `spectre`, a non-numeric `vsm`, or an array anywhere in the shape
→ `400 REPORT_FIELD_INVALID` (the existing code, no new one). Flux is never
sent — it's derived server-side (PDF) from `spectre` via `fluxForSpectre`.

`aorte_abdominale.anevrisme` and `anevrisme_diametre_mm` are **deprecated as of
2026-09-01** and no longer sent by the report builder or rendered in the PDF —
the aorta's Normal/Ectasie/Anévrisme band is derived from `diametre` instead
(see `docs/report-module.md`). They are still accepted and still stored, so the
columns keep whatever past reports recorded; do not send them in new clients.

Each of the four `membres_inferieurs` pressures is optional (omit it or send
`null` for "not measured"), but a provided one must be a finite number
**> 0 and ≤ 400 mmHg** (`PRESSURE_MAX_MMHG`, `src/validation/reports.ts`) —
otherwise `400 PRESSURE_OUT_OF_RANGE`. `0` is refused, not read as "not
measured". A non-number (a string, `true`, …) is `400 REPORT_FIELD_INVALID` as
for every other numeric field. The bound is a typo/unit guard, not a clinical
threshold; the form's amber "valeur inhabituelle" hint (< 60 or > 300) is a
separate, non-blocking nudge inside that range.

IPS (`mi_ips_droit`/`mi_ips_gauche`) is **not** an input — the server computes
it per side (ankle ÷ higher of the two brachial pressures, confirmed formula,
see `docs/report-module.md`) and returns it in the response. A side's IPS
needs **that side's ankle pressure plus both arm pressures**; the other ankle
is not required, so one side can have an IPS while the other is `null`.
`computeIps` (`src/db/reports.ts`) returns `null` — never `Infinity` or `NaN` —
when one of those three values is missing, zero, negative or not finite.

- `201` → the created report row: `{ id, patient_id, doctor_name, exam_date, correspondant_dossier, indication, tsa_imt_droit, tsa_imt_gauche, tsa_aci_acc_ratio_droit, tsa_aci_acc_ratio_gauche, tsa_findings_text, aorte_diametre, aorte_anevrisme, aorte_anevrisme_diametre_mm, aorte_findings_text, mi_pression_cheville_droite, mi_pression_cheville_gauche, mi_pression_bras_droit, mi_pression_bras_gauche, mi_ips_droit, mi_ips_gauche, mi_findings_text, conclusion, created_at, arteres }` (`aorte_anevrisme` comes back as `0`/`1`, matching SQLite storage; `arteres` is the same sparse `{ [side]: { [artery]: { vsm, spectre } } }` shape as the request, reflecting only the artery rows actually stored, and is appended after `created_at` since `createReport` returns `{ ...row, arteres }`)
- `404` → `PATIENT_NOT_FOUND`
- `409` → `PATIENT_ARCHIVED` (no new report for an archived patient; restore it first)
- `400` → `DOCTOR_NAME_REQUIRED` | `EXAM_DATE_REQUIRED` | `EXAM_DATE_INVALID` | `REPORT_FIELD_INVALID` | `PRESSURE_OUT_OF_RANGE`

### `GET /api/patients/:id/reports`

Paginated and **slim**: a patient file accumulates reports for years, so this
endpoint returns only what a list view renders and never the artery join. Read
one full report with `GET /api/reports/:id/pdf`, or `getReport` in-process.

Query params (both optional):

- `limit` — default `10`, hard maximum `100`. A value above the maximum is
  **clamped** (a legitimate ask the server declines to fully honour); `0`,
  negative, fractional or non-numeric values are **rejected**. An empty value
  (`?limit=`) counts as absent.
- `offset` — default `0`. Same rules, except `0` is valid. An offset past the
  end returns an empty `items` array, not an error.

- `200` → `{ items, total, limit, offset }`, newest first (`created_at DESC, id DESC`).
  Each item is `{ id, patient_id, exam_date, created_at }` — nothing else, and no `arteres`.
  `total` is the patient's full report count, independent of the page, so a caller
  can show a real count and work out whether more rows exist
  (`offset + items.length < total`). `limit` echoes the value actually applied
  after clamping.
- `400` → `REPORT_PAGINATION_INVALID`
- `404` → `PATIENT_NOT_FOUND` (checked before the query is validated, matching `POST`)

### `GET /api/reports/:id/pdf`

- `200` → `Content-Type: application/pdf`, the rendered report: a letterhead
  (doctor identity left, clinic address right — sourced from `clinic_settings`,
  see the Settings section below) → INDICATION → TECHNIQUE → RÉSULTATS (TSA /
  Aorte abdominale / Membres inférieurs) → CONCLUSION, plus patient identity
  and risk factors. TECHNIQUE is built from `mindray_characteristics` +
  `mindray_service_date`; if both are unset it falls back to a generic
  sentence. RÉSULTATS **omits any region with no data entered** (header, fields
  and reference note); if all three are empty it prints "Aucun résultat
  renseigné.". Membres inférieurs prints each side's IPS followed by one
  indented line per examined artery (name in bold, VSM/Spectre/derived Flux in
  regular text) — see `docs/report-module.md`'s 2026-09-01 "structured
  per-artery entry" revision; the four raw pressures no longer print. Multi-page
  reports repeat the patient identity at the top of each continuation page and
  carry a `Page n/N` footer. Dates render dd/mm/yyyy.
- `404` → `REPORT_NOT_FOUND`

The PDF embeds **Liberation Sans** from `assets/fonts/` (SIL OFL, committed —
no runtime download) rather than a pdf-lib built-in font: the built-ins are
CP1252-only and throw on `≥`, `≤`, `→`, which the doctor's free text contains.
Don't swap it back to `StandardFonts`. See `docs/report-module.md`'s
2026-09-01 revision.

## Settings

Clinic identity settings are a **singleton** — always exactly one row
(`id` pinned to 1), pre-seeded by `schema.sql`. No create/delete endpoint;
`PUT` always updates the same row. Used to populate the report PDF's
letterhead and TECHNIQUE paragraph (see `docs/report-module.md`'s
2026-08-24 revision).

### `GET /api/settings`

- `200` → `{ id: 1, doctor_name, professional_membership, rpps_number, adeli_number, address, mindray_service_date, mindray_characteristics, updated_at }` — all string fields default to `""` and `mindray_service_date` defaults to `null` until first saved.

### `PUT /api/settings`

**Doctor only** (`403 FORBIDDEN` for the secretary; she can still `GET`).

Body: any subset omitted defaults to `""` (or `null` for `mindray_service_date`) — this is a full replace, not a partial patch.

```json
{
  "doctor_name": "Dr Pembele",
  "professional_membership": "Membre de la société française de radiologie",
  "rpps_number": "12345678901",
  "adeli_number": "939912345",
  "address": "6 avenue Yuri Gagarine 93270 Sevran",
  "mindray_service_date": "2020-03-01",
  "mindray_characteristics": "Mindray Resona 7, sonde linéaire L14-5"
}
```

- `200` → the updated settings row (same shape as `GET`)
- `400` → `SETTINGS_FIELD_INVALID` (a text field wasn't a string) | `MINDRAY_SERVICE_DATE_INVALID` (malformed or not a real calendar date; omit or send `""`/`null` to clear it)

## Worklist

### `GET /worklist?date=YYYY-MM-DD` (also `GET /api/worklist?date=…`)

Read-only, used by the standalone `packages/dicom-bridge` DICOM SCP (see its
README) — nothing in this app calls it. `date` must be a real calendar date.

Access differs by path: `/worklist` needs no session but answers only this
machine (`403 FORBIDDEN` otherwise); `/api/worklist` needs a session. See
"Worklist for the DICOM bridge".

- `200` → **active** patients whose `exam_date` matches, ordered by `created_at`: `[{ id, first_name, last_name, dob, sex, exam_date, accession_number, created_at, updated_at, archived_at, additional_patient_history }, ...]` (empty array if none match). Archived patients are never returned (`archived_at` is therefore always `null` here), so they do not appear on the scanner; restoring one brings it back.
  - `additional_patient_history` — the patient's latest risk-factors entry as one French line (`"Diabète, HTA, Tabagisme"`), built by `formatRiskFactorList` from `shared-labels` — the same text and order as the report PDF's "Bilan vasculaire" line. `null` when no factor is set. The bridge maps it to DICOM `AdditionalPatientHistory` (0010,21B0).
- `400` → `DATE_INVALID` (missing, malformed, or calendar-invalid date)

## Out of scope (do not assume these exist)

Sign-up, a user-management screen, password reset by e-mail, 2FA, an audit-log viewer (accounts and the audit log are handled by the two CLI commands). Deleting anything (a patient, a risk-factors entry, a report — patients are archived instead, see "Archive and restore"), editing a past risk-factors entry, listing full risk-factors history, editing a past report, search/filter on the patient list beyond `?archived=`. Wiring patient creation into the DICOM worklist bridge is also out of scope here — see `docs/dicom-worklist-bridge.md`.

IPS/ABI calculation is implemented (see the Reports section above) — the formula was confirmed with the doctor, this is not out of scope.
