import { useRouter } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import { LOGIN_PATH } from './AuthHelper'
import { LoginForm } from './LoginForm'
import { useSession } from './useSession'
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogHeader,
  AlertDialogTitle,
} from '#/components/ui/alert-dialog'

/**
 * Shown over the current page when an API call found the session ended.
 * Nothing is navigated and nothing is unmounted, so a half-typed patient
 * file or report is still there, intact, once the user has signed in again —
 * they then press "Enregistrer" a second time. Screens that failed to load
 * for the same reason are reloaded after sign-in (`router.invalidate`).
 */
export function SessionExpiredDialog() {
  const session = useSession()
  const router = useRouter()
  const { t } = useTranslation()
  if (session.status !== 'expired') return null

  return (
    <AlertDialog open>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('Votre session a expiré')}</AlertDialogTitle>
          <AlertDialogDescription>
            {t(
              "Reconnectez-vous pour continuer. La page reste ouverte : ce que vous avez saisi n'est pas perdu, mais n'est pas encore enregistré.",
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <LoginForm
          idPrefix="relogin"
          defaultUsername={session.user.username}
          onSignedIn={() => {
            void router.invalidate()
          }}
        />
        <button
          type="button"
          className="row-meta mx-auto text-sm underline underline-offset-4"
          onClick={() => {
            // Goes through the unsaved-changes guard like any other departure.
            void router.navigate({ to: LOGIN_PATH })
          }}
        >
          {t("Quitter vers l'écran de connexion")}
        </button>
      </AlertDialogContent>
    </AlertDialog>
  )
}
