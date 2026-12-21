import { LogIn } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { AuthHelper } from './AuthHelper'
import type { SessionUser } from '#/services/auth-service'
import { Button } from '#/components/ui/button'
import { Input } from '#/components/ui/input'
import { Label } from '#/components/ui/label'

/**
 * Identifiant + mot de passe. Used by the sign-in screen and by the
 * re-sign-in dialog; `idPrefix` keeps the two sets of field ids apart.
 */
export function LoginForm({
  idPrefix,
  defaultUsername = '',
  disabled = false,
  onSignedIn,
}: {
  idPrefix: string
  defaultUsername?: string
  disabled?: boolean
  onSignedIn: (user: SessionUser) => void
}) {
  const { t } = useTranslation()
  const [username, setUsername] = useState(defaultUsername)
  const [password, setPassword] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const errorId = `${idPrefix}-error`

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    event.stopPropagation()
    if (submitting || disabled) return
    setSubmitting(true)
    setError(null)
    try {
      const user = await AuthHelper.signIn(username, password)
      setPassword('')
      onSignedIn(user)
    } catch (caught) {
      // The password is cleared, the identifier kept: retyping is one field.
      setPassword('')
      setError(AuthHelper.loginErrorMessage(caught))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <form onSubmit={submit} className="grid gap-4" noValidate>
      <div className="grid gap-2">
        <Label htmlFor={`${idPrefix}-username`}>{t('Identifiant')}</Label>
        <Input
          id={`${idPrefix}-username`}
          name="username"
          type="text"
          autoComplete="username"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          autoFocus={defaultUsername === ''}
          required
          disabled={disabled}
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          aria-invalid={error !== null}
          aria-describedby={error !== null ? errorId : undefined}
        />
      </div>
      <div className="grid gap-2">
        <Label htmlFor={`${idPrefix}-password`}>{t('Mot de passe')}</Label>
        <Input
          id={`${idPrefix}-password`}
          name="password"
          type="password"
          autoComplete="current-password"
          autoFocus={defaultUsername !== ''}
          required
          disabled={disabled}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          aria-invalid={error !== null}
          aria-describedby={error !== null ? errorId : undefined}
        />
      </div>
      {error !== null && (
        <p id={errorId} role="alert" className="text-sm text-destructive">
          {t(error)}
        </p>
      )}
      <Button
        type="submit"
        disabled={disabled || submitting || username.trim() === '' || password === ''}
        className="bg-primary text-primary-foreground hover:bg-primary/90"
      >
        <LogIn />
        {submitting ? t('Connexion…') : t('Se connecter')}
      </Button>
    </form>
  )
}
