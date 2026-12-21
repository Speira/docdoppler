import { useRouter } from '@tanstack/react-router'
import { ShieldAlert } from 'lucide-react'
import { Suspense, use } from 'react'
import { useTranslation } from 'react-i18next'

import { LoginForm } from './LoginForm'
import logoInline from '#/assets/logo-inline.png'

export function Login({
  statusPromise,
  redirectTo,
}: {
  statusPromise: Promise<{ setup_required: boolean }>
  /** Already validated (`AuthHelper.safeRedirect`): a path of this app, or nothing. */
  redirectTo: string | undefined
}) {
  const { t } = useTranslation()
  const router = useRouter()

  return (
    <div className="page-wrap py-12">
      <div className="island-shell rise-in mx-auto flex max-w-sm flex-col gap-6 rounded-2xl p-6 sm:p-8">
        <div className="flex flex-col items-center gap-3 text-center">
          <img src={logoInline} alt="DocDoppler" className="h-10 w-auto" />
          <h1 className="display-title text-2xl font-bold text-primary">
            {t('Connexion')}
          </h1>
          <p className="row-meta text-sm">
            {t('Accès réservé au personnel du cabinet.')}
          </p>
        </div>
        <Suspense fallback={<p className="row-meta text-center text-sm">{t('Chargement…')}</p>}>
          <LoginBody
            statusPromise={statusPromise}
            onSignedIn={() => {
              // A plain history push: the target is a path + query string
              // that was captured from this app's own router.
              router.history.push(redirectTo ?? '/')
            }}
          />
        </Suspense>
      </div>
    </div>
  )
}

function LoginBody({
  statusPromise,
  onSignedIn,
}: {
  statusPromise: Promise<{ setup_required: boolean }>
  onSignedIn: () => void
}) {
  const status = use(statusPromise)
  const { t } = useTranslation()

  if (status.setup_required) {
    return (
      <div
        role="status"
        className="flex flex-col items-center gap-3 rounded-xl border p-4 text-center"
        style={{ borderColor: 'var(--line)' }}
      >
        <ShieldAlert className="h-6 w-6 text-primary" aria-hidden="true" />
        <h2 className="font-semibold">{t("Aucun compte n'existe encore")}</h2>
        <p className="row-meta text-sm">
          {t(
            "La connexion sera possible dès que l'administrateur aura créé les comptes du cabinet sur le poste serveur. Rechargez ensuite cette page.",
          )}
        </p>
      </div>
    )
  }

  return <LoginForm idPrefix="login" onSignedIn={onSignedIn} />
}
