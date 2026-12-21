Client Secretary

This package from the DocDoppler app is meant to be used by Secretary, the goal is to manage the patients who will be treated for Echodoppler

# How it runs

This is a **single-page app** (TanStack Start in SPA mode, since 2026-12-21).
Nothing is rendered on a server at runtime: every loader, `beforeLoad` and
redirect runs in the browser.

## Development (two processes)

```bash
# from the repo root, once — never a plain `pnpm install` in this package
pnpm install --frozen-lockfile

cd packages/api-gateway && pnpm dev        # API on http://127.0.0.1:3000
cd packages/client-secretary && pnpm dev   # vite on http://localhost:3001
```

Open `http://localhost:3001`. The vite dev server proxies `/api` to the API
(`server.proxy` in `vite.config.ts`), so the browser only ever talks to one
origin and the API needs no CORS headers. The proxy target defaults to
`http://127.0.0.1:3000`; override it when the API runs elsewhere:

```bash
API_PROXY_TARGET=http://127.0.0.1:8080 pnpm dev
```

If pages show "Une erreur inattendue est survenue.", the API is not running or
the proxy target is wrong.

## Production build

```bash
pnpm build   # from the repo root: API type-check + this package's `vite build`
pnpm start   # api-gateway serves the API and this build on one port
```

`vite build` writes `dist/client/`: `_shell.html` (the SPA shell, prerendered
from the root route only — header, footer, no page content) and hashed files
under `assets/`. `api-gateway` serves that directory and answers every page URL
with the shell — see `packages/api-gateway/README.md`, "Serving the frontend".
`dist/server/` is a build by-product used to prerender the shell; nothing runs
it afterwards.

## Calling the API

All API URLs come from one place, `src/services/api-base.ts`:

```ts
import { apiUrl } from '#/services/api-base'

fetch(apiUrl('/patients'))          // → /api/patients
apiUrl(`/reports/${id}/pdf`)        // → /api/reports/12/pdf (PDF links)
```

The base is the **relative** path `/api` on purpose: the secretary and the
doctor open the app from their own computers on the clinic LAN, so the browser
is usually not on the server machine. Never write a host name (`localhost`,
an IP) into a service or a link.

Consequences of SPA mode to keep in mind when adding routes:

- Loaders run in the browser only, so relative `fetch` URLs are fine and
  `window`/`document` are available — but the shell is still prerendered once
  at build time from `__root.tsx`, so the root layout (`SiteHeader`,
  `SiteFooter`) must not touch browser globals during render.
- Frontend page routes and API routes share names (`/patients`, `/reports/…`,
  `/settings`); the `/api` prefix is what tells them apart. Do not add a page
  route under `/api` or named `/worklist`.
- No server functions / server routes (`createServerFn`, `server.handlers`):
  there is no Start server in production.

## Sign-in, session and roles (since 2026-12-21)

Server rules (accounts, cookie, role matrix, error codes) are in
`packages/api-gateway/README.md`, "Authentication, roles, audit". Everything
frontend-side lives in `src/features/authFeatures/` plus two services.

**API calls.** Services no longer call `fetch` themselves: they go through
`apiRequest` in `src/services/api-client.ts` (JSON, same-origin so the session
cookie travels, errors as `ApiError(code)`). `src/services/auth-service.ts`
wraps `/api/auth/*`. Three codes can now come back from any call and have
French labels shared by every service (`commonApiErrorLabels` in
`api-error.ts`): `UNAUTHENTICATED`, `SESSION_EXPIRED`, `FORBIDDEN`.

**Session state** is one small store outside React, `sessionStore.ts`
(`unknown` → `anonymous` | `authenticated` | `expired`), read in components
with `useSession()` / `useCan(permission)` (`useSession.ts`). It asks
`GET /api/auth/me` once per page load.

**Guard.** Every screen lives under the pathless layout route
`routes/_app.tsx` (files named `_app.*.tsx`; the `_app` segment is not part of
any URL), whose `beforeLoad` calls `AuthHelper.requireSession`: no session →
redirect to `/login?redirect=<path asked for>`. Only `routes/login.tsx` is
outside it. **A new screen must be created as `_app.<name>.tsx`** —
`routes/routes.test.ts` fails otherwise. The guard is deliberately not on the
root route: the root is prerendered into the shell at build time, and its
`beforeLoad` is not something to rely on at the first page load. After sign-in
the user lands on the path first asked for; `AuthHelper.safeRedirect` only
accepts a path of this app (never `//host`, a full URL, or `/login` itself).

**`/login`** (`routes/login.tsx` → `Login.tsx`, `LoginForm.tsx`): Identifiant,
Mot de passe, one generic error ("Identifiant ou mot de passe incorrect." —
never which field), the lockout message with the delay taken from
`Retry-After`, and the "Aucun compte n'existe encore" state when
`GET /api/auth/status` says `setup_required`.

**Header** (`components/site-header.tsx` + `SessionMenu.tsx`): the navigation
and, on the right, the user's displayed name, role ("Secrétaire" / "Médecin")
and "Déconnexion". Before sign-in the header shows the logo only.
"Déconnexion" navigates to `/login` *first* and the session is ended when that
navigation goes through (`AuthHelper.enterLogin`) — so a form with unsaved
edits still gets its "Quitter sans enregistrer ?" dialog, and choosing to stay
leaves the user signed in.

**A session that ends while the app is open.** Any API call answering 401
moves the store to `expired`; the app does **not** navigate. Instead
`SessionExpiredDialog` (mounted once by `SessionWatcher` in the root) opens
over the current page with the sign-in form, the user name prefilled. Nothing
is unmounted, so a half-typed patient file or report is intact behind the
dialog; after signing in again the user presses "Enregistrer" once more. The
failed save itself shows "Votre session a expiré. Reconnectez-vous puis
réessayez : votre saisie est conservée." Screens whose *loader* failed for the
same reason are reloaded after sign-in (`router.invalidate()`).
`usePatientUnsavedGuard` is unchanged and still does its job for the one way
out of that dialog, "Quitter vers l'écran de connexion", which is an ordinary
navigation. Known gap: a PDF link opened in a new tab after the session ended
shows the API's JSON 401, not this dialog.

**Keep-alive** (`useSessionKeepAlive.ts`): the server's idle timeout counts
requests, and writing a long report makes none. While the user types or
clicks, the app calls `GET /api/auth/me` at most once every 5 minutes; an
untouched tab sends nothing and times out normally.

**Roles** — the server decides (403 `FORBIDDEN`); `permissions.ts` mirrors the
restricted actions so the interface does not offer them:

| Permission | Doctor | Secretary |
| --- | --- | --- |
| `report.create` | "Nouveau rapport" in the patient list and the file's report history; the report builder | actions hidden; `/reports/$patientId` typed by hand shows "Rédaction réservée au médecin" (`RestrictedNotice`) |
| `report.editDraft` | "Enregistrer le brouillon"; "Reprendre le brouillon" in the list and the history | hidden — she sees the "Brouillon" chip only |
| `report.previewDraft` | "Aperçu PDF (brouillon)" | hidden (the API answers 403) |
| `report.validate` | "Valider le compte rendu" | hidden |
| `settings.edit` | editable settings | same screen read-only: one disabled `<fieldset>`, a "Consultation seule" note, no save button |

Everything else (patients, risk factors, archive/restore, reading reports and
PDFs) is offered to both. A forbidden action attempted anyway (stale tab,
hand-made request) surfaces as "Cette action n'est pas autorisée pour votre
profil." in the screen's usual error toast. Keep `permissions.ts` in step with
`api-gateway/src/auth/policy.ts`.

**Dev server.** Sign-in works through the vite proxy as-is (cookie on
`localhost:3001`). Do not add `changeOrigin: true` to the `/api` proxy: the
API compares the browser's `Origin` with `Host` and would refuse every write.

**Fonts — self-hosted (since 2026-12-21).** Fraunces (headings,
`.display-title`) and Manrope (everything else) are committed as woff2 in
`src/assets/fonts/` and declared by `@font-face` rules at the top of
`src/styles.css`; Vite fingerprints them into `dist/client/assets/`. Nothing is
fetched from Google or anywhere else at runtime — the app is local-only, and
the API's Content-Security-Policy (`font-src 'self'`) would block it anyway.

- Four files, the variable fonts Google Fonts served on 2026-12-21 for
  `Fraunces:opsz,wght@9..144,500;9..144,700` (v40) and
  `Manrope:wght@400;500;600;700;800` (v23), `latin` and `latin-ext` subsets
  only: `fraunces-latin.woff2`, `fraunces-latin-ext.woff2`,
  `manrope-latin.woff2`, `manrope-latin-ext.woff2`. Other scripts (Cyrillic,
  Greek, Vietnamese) fall back to the system font.
- The `unicode-range`s are Google's, so a browser downloads `latin-ext` only
  when a page shows such a character (e.g. a patient name with `ř` or `ő`).
- Fraunces is declared at 500 and 700 only, as before; its optical-size axis
  is inside the file and applied automatically (`font-optical-sizing: auto`).
- Licence: both are SIL Open Font License 1.1 — `OFL-Fraunces.txt` and
  `OFL-Manrope.txt` sit next to the files, with the copyright lines read from
  the fonts' own name tables.
- `src/no-remote-urls.test.ts` fails the test run if a `http(s)://` URL appears
  in any `src/**/*.css`, as a string literal in application code, or — when a
  build is present — in `dist/client/_shell.html` or as a `url()`/`@import`
  target of the built CSS. Run `pnpm build` before `pnpm test` to exercise the
  build half (it is skipped when there is no `dist/client`).

**Patient list data (since 2026-12-21).** `GET /api/patients` returns each
patient with `latest_report` (`{ id, exam_date, created_at, status, validated_at } | null`), typed
`PatientListItem` in `services/patient-service.ts`. The list
(`PatientListHelper.listPatientsWithReportStatus`) and the home stats
(`HomeHelper.loadStats`) are built from that single request. Never add a
per-patient request to a list screen: each API read is an audit-log entry.

## Patient archive (since 2026-12-21)

A patient is never deleted from the UI or the API — the old "Supprimer le
patient" button is now **"Archiver le patient"**. Archiving keeps the file and
every report; see `packages/api-gateway/README.md` "Archive and restore" for
the server rules.

- **Patient file** (`features/patientFeatures/PatientEdit.tsx`): the archive
  button sits where delete was, in the action bar, as a plain (not red)
  action; its confirmation says nothing is removed and returns to the list.
  An archived file opens **read-only**: `PatientEditorFrame`'s `readOnly` prop
  wraps the form in one `<fieldset disabled>` and swaps Annuler/Enregistrer
  for a notice ("Patient archivé le …") plus **"Restaurer le patient"**; an
  "Archivé" chip (`.status-chip--archived`) sits beside the name; the report
  history stays, without "Nouveau rapport". Restoring flips the file back to
  editable in place. `PatientEditHelper.loadPatient` returns
  `{ values, archivedAt }`.
- **Patient list** (`PatientList.tsx`): the existing filter select has a
  fourth entry, **"Patients archivés"** (`?reportFilter=archived` — the URL
  parameter and the `ReportStatusFilter` type keep their older names). It
  swaps the table for the archived list (`GET /api/patients?archived=true`),
  so the route's `loaderDeps` re-runs the loader only when the filter crosses
  that line. Archived rows show "Archivé le …", keep "Voir rapport", and offer
  **"Restaurer"** instead of "Nouveau rapport"; a restored row leaves the
  table at once (local state, no reload). "Tous les patients", the header
  count and the home-page stats mean active patients only.
- **Report builder**: `/reports/$patientId` for an archived patient shows a
  "Patient archivé" notice with a link to the file instead of the form
  (`ReportBuilderGate`).
- API errors `PATIENT_ARCHIVED` (409) and `ARCHIVED_FILTER_INVALID` have French
  labels in `services/patient-service.ts` / `report-service.ts`.

## Report drafts, validation and calculated values (since 2026-12-21)

Server rules and error codes: `packages/api-gateway/README.md`, "Reports".
Everything below is in `features/reportFeatures/` unless stated.

**Lifecycle in the builder** (`ReportBuilder.tsx`, `/reports/$patientId`):

- The route loader also loads the patient's draft
  (`ReportBuilderHelper.loadDraft` — no request at all for a secretary). A
  draft reopens with its stored values (`valuesFromReport`); otherwise the
  form starts from the defaults.
- "Enregistrer le brouillon" → `ReportBuilderHelper.saveDraft` (`POST` the
  first time, `PUT` afterwards — the `PUT` carries the `revision` this screen
  last received). After each save the form is **reset from the server's
  answer**, so the screen shows what is stored and is no longer dirty.
- **Draft saved elsewhere** (`409 REPORT_CHANGED` on save — another tab or
  computer): the form is **not** reset. A persistent alert above the action
  bar says the save was refused and what was typed is still on screen but not
  stored; "Charger la version enregistrée" asks for confirmation, then
  `ReportBuilderHelper.reload` replaces patient, settings and draft with the
  server's. Never discard the doctor's input without that explicit step.
- "Aperçu PDF (brouillon)" is a link to `reportService.draftPdfUrl(id)`,
  enabled only for a saved draft with no unsaved change — the preview is
  rendered from the database, not from the screen.
- "Valider le compte rendu" saves first, then opens `ValidateReportDialog`
  with the saved report: final IPS / aorta band / Flux values each tagged
  calculé or saisi, then what the PDF takes from outside the report —
  patient identity, risk-factor line, letterhead, machine, whether Repères
  print — and the statement. That outside data is `report.pdf_context`, sent
  by the server with the draft in the same answer as `inputs_digest`
  (`ReportBuilderHelper.contextLines` words it); do not rebuild it from the
  patient/settings the page loaded earlier. Confirming calls `validate` with
  the report's `revision` **and** `inputs_digest`.
- **Validation refused** (`409 REPORT_CHANGED`: the patient file, risk
  factors, settings or draft moved since): nothing was issued; the builder
  reloads patient, settings and draft, shows a persistent alert, and the next
  dialog carries a warning plus a checkbox ("J’ai relu les données à jour…")
  that must be ticked before "Valider" is enabled (`reviewRequired`). The same
  warning + checkbox appear when a save answer's `pdf_context` differs from
  the previous one (`ReportBuilderHelper.contextChanged`).
- A preview is **not** required before validating (decision 2026-12-21): the
  preview opens by plain navigation in a new tab, so the page cannot know
  which state was previewed; the dialog's own data and the server check carry
  the guarantee instead.
- `ReportBuilderView` keeps patient and settings in state (they can be
  reloaded) and is keyed by `patientId`.
- Once validated the whole form sits in one `<fieldset disabled>`, the action
  bar is gone, and a banner shows "Validé le … par …"
  (`formatUtcTimestampFR` in `lib/date.ts` — server timestamps are UTC) with
  the link to the stored PDF.
- Unsaved changes: `useReportUnsavedGuard` (router blocker + `beforeunload`)
  with the patient form's `UnsavedChangesDialog`.

**Calculated values** — IPS per side, aorta band, Flux per artery:

- Each is two form fields, `<name>_source` (`'computed' | 'entered'`) and
  `<name>_entered` (text); key helpers and types in `types.ts`.
- `DerivedValueField.tsx` renders one: computed → the live proposal with a
  "calculé" tag and "Modifier"; entered → an input (empty = print nothing),
  a "saisi" tag, the proposal when it differs, and "Reprendre le calcul".
  Switching back to computed is always explicit.
- Proposals come from `derived.ts` (`proposedAorteBand`, `proposedFlux`,
  using `classifyAorteDiameter` / `fluxForSpectre` from `shared-labels`, the
  same functions as the server) and `ips.ts` (`computeIpsPreview`). They are a
  preview: for a computed value the server recomputes at save and nothing is
  sent; for an entered one `payloadFor` sends source + value.
- The clinic switches (`switchesFrom(settings)`) turn the band / Flux
  proposals off; the field then says so and still accepts an entered value.
  They are edited in `/settings` ("Valeurs proposées dans les comptes rendus",
  `settingsFeatures/SettingsForm.tsx`, doctor only).
- The band field appears once a diameter is typed and the Flux field once a
  spectre is chosen: without them the server stores neither.

**Lists.** `PatientListHelper` carries `latestReportStatus`;
`reportChipState` gives the chip (Aucun rapport / Brouillon / Validé, CSS
`.status-chip--draft` and `.patient-row[data-report='draft']`) and
`viewableReportId` is non-null only for a validated report — never link to
`/reports/:id/pdf` for a draft (the API answers 409 `REPORT_NOT_VALIDATED`).
The patient file's "Historique des rapports" shows the same chip per line,
"Validé le … par …", the PDF link for validated reports and "Reprendre le
brouillon" for the doctor. A draft counts as "Avec rapport" in the list filter
and the home count.

**Error labels.** `REPORT_DRAFT_EXISTS`, `REPORT_ALREADY_VALIDATED`,
`REPORT_NOT_VALIDATED`, `REPORT_REVISION_REQUIRED`,
`REPORT_INPUTS_DIGEST_REQUIRED`, `REPORT_CHANGED` have
French labels in `services/report-service.ts`.

## Pressure bounds in the report form (since 2026-12-21)

The four systolic pressures have two independent checks, both in
`features/reportFeatures/ips.ts`:

- **Blocking** (form schema in `consts.ts`, mirrors the API's
  `PRESSURE_OUT_OF_RANGE`): a typed value must be > 0 and ≤ 400 mmHg
  (`PRESSURE_MAX_MMHG`) — "La pression doit être supérieure à 0 mmHg." /
  "La pression ne peut pas dépasser 400 mmHg.". An empty field stays allowed.
- **Advisory, unchanged**: the amber "Valeur inhabituelle — vérifier la
  saisie" below 60 or above 300, which never blocks saving.

`computeIpsPreview` shows "—" (never `Infinity`/`NaN`) for a zero, negative or
non-finite pressure, like the server's `computeIps`.

## Styling

This project uses [Tailwind CSS](https://tailwindcss.com/) for styling.

### Removing Tailwind CSS

If you prefer not to use Tailwind CSS:

1. Remove the demo pages in `src/routes/demo/`
2. Replace the Tailwind import in `src/styles.css` with your own styles
3. Remove `tailwindcss()` from the plugins array in `vite.config.ts`
4. Remove `@tailwindcss/vite` and `tailwindcss` from `package.json`

## Linting & Formatting

This project uses [eslint](https://eslint.org/) and [prettier](https://prettier.io/) for linting and formatting. Eslint is configured using [tanstack/eslint-config](https://tanstack.com/config/latest/docs/eslint). The following scripts are available:

```bash
pnpm lint
pnpm format
pnpm check
```

## Shadcn

Add components using the latest version of [Shadcn](https://ui.shadcn.com/).

```bash
pnpm dlx shadcn@latest add button
```

# Apollo Client Integration

This add-on integrates Apollo Client with TanStack Start to provide modern streaming SSR support for GraphQL data fetching.

## Dependencies

The following packages are automatically installed:

- `@apollo/client` - Apollo Client core
- `@apollo/client-integration-tanstack-start` - TanStack Start integration
- `graphql` - GraphQL implementation

## Configuration

### 1. GraphQL Endpoint

Configure your GraphQL API endpoint in `src/router.tsx`:

```tsx
// Configure Apollo Client
const apolloClient = new ApolloClient({
  cache: new InMemoryCache(),
  link: new HttpLink({
    uri: 'https://your-graphql-api.example.com/graphql', // Update this!
  }),
})
```

You can use environment variables by creating a `.env.local` file:

```bash
VITE_GRAPHQL_ENDPOINT=https://your-api.com/graphql
```

The default configuration already uses this pattern:

```tsx
uri: import.meta.env.VITE_GRAPHQL_ENDPOINT ||
  'https://your-graphql-api.example.com/graphql'
```

## Usage Patterns

### Pattern 1: Loader with preloadQuery (Recommended for SSR)

Use `preloadQuery` in route loaders for optimal streaming SSR performance:

```tsx
import { gql, TypedDocumentNode } from '@apollo/client'
import { useReadQuery } from '@apollo/client/react'
import { createFileRoute } from '@tanstack/react-router'

const MY_QUERY: TypedDocumentNode<{
  posts: { id: string; title: string; content: string }[]
}> = gql`
  query GetData {
    posts {
      id
      title
      content
    }
  }
`

export const Route = createFileRoute('/my-route')({
  component: RouteComponent,
  loader: ({ context: { preloadQuery } }) => {
    const queryRef = preloadQuery(MY_QUERY, {
      variables: {},
    })
    return { queryRef }
  },
})

function RouteComponent() {
  const { queryRef } = Route.useLoaderData()
  const { data } = useReadQuery(queryRef)

  return <div>{/* render your data */}</div>
}
```

### Pattern 2: useSuspenseQuery

Use `useSuspenseQuery` directly in components with automatic suspense support:

```tsx
import { gql, TypedDocumentNode } from '@apollo/client'
import { useSuspenseQuery } from '@apollo/client/react'
import { createFileRoute } from '@tanstack/react-router'

const MY_QUERY: TypedDocumentNode<{
  posts: { id: string; title: string }[]
}> = gql`
  query GetData {
    posts {
      id
      title
    }
  }
`

export const Route = createFileRoute('/my-route')({
  component: RouteComponent,
})

function RouteComponent() {
  const { data } = useSuspenseQuery(MY_QUERY)

  return <div>{/* render your data */}</div>
}
```

### Pattern 3: Manual Refetching

```tsx
import { useQueryRefHandlers, useReadQuery } from '@apollo/client/react'

function MyComponent() {
  const { queryRef } = Route.useLoaderData()
  const { refetch } = useQueryRefHandlers(queryRef)
  const { data } = useReadQuery(queryRef)

  return (
    <div>
      <button onClick={() => refetch()}>Refresh</button>
      {/* render data */}
    </div>
  )
}
```

## Important Notes

### SSR Optimization

The integration automatically handles:

- Query deduplication across server and client
- Streaming SSR with `@defer` directive support
- Proper cache hydration

## Learn More

- [Apollo Client Documentation](https://www.apollographql.com/docs/react)
- [@apollo/client-integration-tanstack-start](https://www.npmjs.com/package/@apollo/client-integration-tanstack-start)

## Demo

Visit `/demo/apollo-client` in your application to see a working example of Apollo Client integration.

## Routing

This project uses [TanStack Router](https://tanstack.com/router) with file-based routing. Routes are managed as files in `src/routes`.

### Adding A Route

To add a new route to your application just add a new file in the `./src/routes` directory.

TanStack will automatically generate the content of the route file for you.

Now that you have two routes you can use a `Link` component to navigate between them.

### Adding Links

To use SPA (Single Page Application) navigation you will need to import the `Link` component from `@tanstack/react-router`.

```tsx
import { Link } from '@tanstack/react-router'
```

Then anywhere in your JSX you can use it like so:

```tsx
<Link to="/about">About</Link>
```

This will create a link that will navigate to the `/about` route.

More information on the `Link` component can be found in the [Link documentation](https://tanstack.com/router/v1/docs/framework/react/api/router/linkComponent).

### Using A Layout

In the File Based Routing setup the layout is located in `src/routes/__root.tsx`. Anything you add to the root route will appear in all the routes. The route content will appear in the JSX where you render `{children}` in the `shellComponent`.

Here is an example layout that includes a header:

```tsx
import { HeadContent, Scripts, createRootRoute } from '@tanstack/react-router'

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: 'utf-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      { title: 'My App' },
    ],
  }),
  shellComponent: ({ children }) => (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body>
        <header>
          <nav>
            <Link to="/">Home</Link>
            <Link to="/about">About</Link>
          </nav>
        </header>
        {children}
        <Scripts />
      </body>
    </html>
  ),
})
```

More information on layouts can be found in the [Layouts documentation](https://tanstack.com/router/latest/docs/framework/react/guide/routing-concepts#layouts).

## Data Fetching

There are multiple ways to fetch data in your application. You can use TanStack Query to fetch data from a server. But you can also use the `loader` functionality built into TanStack Router to load the data for a route before it's rendered.

For example:

```tsx
import { createFileRoute } from '@tanstack/react-router'

export const Route = createFileRoute('/people')({
  loader: async () => {
    const response = await fetch('https://swapi.dev/api/people')
    return response.json()
  },
  component: PeopleComponent,
})

function PeopleComponent() {
  const data = Route.useLoaderData()
  return (
    <ul>
      {data.results.map((person) => (
        <li key={person.name}>{person.name}</li>
      ))}
    </ul>
  )
}
```

Loaders simplify your data fetching logic dramatically. Check out more information in the [Loader documentation](https://tanstack.com/router/latest/docs/framework/react/guide/data-loading#loader-parameters).

# Learn More

You can learn more about all of the offerings from TanStack in the [TanStack documentation](https://tanstack.com).

For TanStack Start specific documentation, visit [TanStack Start](https://tanstack.com/start).
