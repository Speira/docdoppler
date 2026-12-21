import { createFileRoute, Outlet } from '@tanstack/react-router'

import { AuthHelper } from '#/features/authFeatures/AuthHelper'

// Pathless layout: every screen of the app lives under it (`_app.*.tsx`) and
// therefore needs a session; only `/login` is outside. The guard is here and
// not on the root route because the root is part of the prerendered shell,
// whose `beforeLoad` is not something to rely on at first page load.
// `routes.test.ts` fails if a route is added outside this layout.
export const Route = createFileRoute('/_app')({
  beforeLoad: ({ location, preload }) =>
    AuthHelper.requireSession(location, { preload }),
  component: Outlet,
})
