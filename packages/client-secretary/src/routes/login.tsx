import { createFileRoute } from '@tanstack/react-router'

import { AuthHelper } from '#/features/authFeatures/AuthHelper'
import { Login } from '#/features/authFeatures/Login'
import { RouteError } from '#/components/route-error'
import { i18next } from '#/lib/i18n'

export const Route = createFileRoute('/login')({
  validateSearch: (search: Record<string, unknown>): { redirect?: string } => {
    const redirect = AuthHelper.safeRedirect(search.redirect)
    return redirect === undefined ? {} : { redirect }
  },
  beforeLoad: () => AuthHelper.enterLogin(),
  loader: () => ({ status: AuthHelper.loadStatus() }),
  // Always ask again: an account may have been created since the last visit.
  staleTime: 0,
  head: () => ({
    meta: [{ title: i18next.t('Connexion — DocDoppler') }],
  }),
  errorComponent: ({ error }) => <RouteError error={error} />,
  component: RouteComponent,
})

function RouteComponent() {
  const { status } = Route.useLoaderData()
  const { redirect } = Route.useSearch()
  return <Login statusPromise={status} redirectTo={redirect} />
}
