import { useRouter } from '@tanstack/react-router'
import { LogOut } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { AuthHelper, LOGIN_PATH } from './AuthHelper'
import { sessionStore } from './sessionStore'
import { useSignOutFailed } from './useSession'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '#/components/ui/alert-dialog'
import { Button } from '#/components/ui/button'

/**
 * Shown when "Déconnexion" could not reach the server (unreachable, 5xx). The
 * session is then still valid on the server and its cookie still in this
 * browser, so the interface must not pretend otherwise: the user stays signed
 * in, is told so, and can retry.
 */
export function SignOutFailedDialog() {
  const failed = useSignOutFailed()
  const router = useRouter()
  const { t } = useTranslation()
  const [retrying, setRetrying] = useState(false)

  const retry = async () => {
    if (retrying) return
    setRetrying(true)
    try {
      // A failure re-opens this dialog through the store.
      if (await AuthHelper.signOut()) await router.navigate({ to: LOGIN_PATH })
    } finally {
      setRetrying(false)
    }
  }

  return (
    <AlertDialog
      // Kept open while a retry is in flight, so the outcome is never silent.
      open={failed || retrying}
      onOpenChange={(open) => {
        if (!open && !retrying) sessionStore.dismissSignOutFailure()
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('La déconnexion a échoué')}</AlertDialogTitle>
          <AlertDialogDescription>
            {t(
              "Le serveur n'a pas confirmé la déconnexion : votre session est toujours ouverte sur ce poste. Réessayez avant de quitter l'ordinateur. Si le problème persiste, ne laissez pas ce poste sans surveillance et prévenez la personne qui administre l'application.",
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={retrying}>{t('Rester connecté')}</AlertDialogCancel>
          <Button
            type="button"
            disabled={retrying}
            onClick={() => {
              void retry()
            }}
          >
            <LogOut />
            {retrying ? t('Déconnexion…') : t('Réessayer la déconnexion')}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
