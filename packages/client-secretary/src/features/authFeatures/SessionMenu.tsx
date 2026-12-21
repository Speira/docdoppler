import { useRouter } from '@tanstack/react-router'
import { LogOut } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { AuthHelper, LOGIN_PATH } from './AuthHelper'
import { sessionStore } from './sessionStore'
import { useSession } from './useSession'
import { Button } from '#/components/ui/button'

/** Header control: who is signed in, as what, and the way out. */
export function SessionMenu() {
  const session = useSession()
  const router = useRouter()
  const { t } = useTranslation()
  if (session.status !== 'authenticated') return null

  const { user } = session
  return (
    <div className="flex items-center gap-3">
      <div className="hidden text-right leading-tight sm:block">
        <p className="text-sm font-medium">{AuthHelper.displayName(user)}</p>
        <p className="row-meta text-xs">{t(AuthHelper.roleLabel(user.role))}</p>
      </div>
      <Button
        type="button"
        size="sm"
        variant="secondary"
        aria-label={t('Se déconnecter ({{name}}, {{role}})', {
          name: AuthHelper.displayName(user),
          role: t(AuthHelper.roleLabel(user.role)),
        })}
        onClick={() => {
          // The session ends when this navigation goes through — a form with
          // unsaved edits gets to ask first (see AuthHelper.enterLogin).
          sessionStore.requestSignOut()
          void router.navigate({ to: LOGIN_PATH })
        }}
      >
        <LogOut />
        <span className="hidden sm:inline">{t('Déconnexion')}</span>
      </Button>
    </div>
  )
}
