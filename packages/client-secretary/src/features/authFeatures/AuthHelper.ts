import { redirect } from '@tanstack/react-router'

import { isUnauthenticatedError } from '#/services/api-error'
import { authService, LoginError } from '#/services/auth-service'
import type { Role, SessionUser } from '#/services/auth-service'
import { sessionStore } from './sessionStore'

export const LOGIN_PATH = '/login'

const ROLE_LABELS: Record<Role, string> = {
  secretary: 'Secrétaire',
  doctor: 'Médecin',
}

export class AuthHelper {
  static roleLabel(role: Role): string {
    return ROLE_LABELS[role]
  }

  /** The name shown in the header: the display name, or the user name when none was set. */
  static displayName(user: Pick<SessionUser, 'display_name' | 'username'>): string {
    return user.display_name.trim() || user.username
  }

  /**
   * Where to go after sign-in. Only a path of this app is accepted: a value
   * that could leave the site (`//host`, `https://…`, a backslash trick) or
   * loop back to the sign-in screen becomes "no target".
   */
  static safeRedirect(value: unknown): string | undefined {
    if (typeof value !== 'string') return undefined
    if (!value.startsWith('/') || value.startsWith('//')) return undefined
    // No backslash (browsers read `/\host` as `//host`) and no control character.
    if (value.includes('\\') || [...value].some((char) => char < ' ')) return undefined
    const path = value.split(/[?#]/)[0]
    if (path === LOGIN_PATH || path.startsWith(`${LOGIN_PATH}/`)) return undefined
    return value === '/' ? undefined : value
  }

  /**
   * Guard for every route except the sign-in screen: no session → sign-in
   * screen, remembering the URL that was asked for. An `expired` session is
   * let through on purpose — the page stays and the re-sign-in dialog is
   * already on screen.
   */
  static async requireSession(
    location: { href: string },
    { preload = false }: { preload?: boolean } = {},
  ): Promise<void> {
    // A real navigation elsewhere drops a pending "Déconnexion" (the user
    // chose to stay on a form with unsaved edits, then moved on).
    if (!preload) sessionStore.cancelSignOutRequest()
    const state = await sessionStore.ensure()
    if (state.status === 'anonymous') {
      throw redirect({
        to: LOGIN_PATH,
        search: { redirect: AuthHelper.safeRedirect(location.href) },
        replace: true,
      })
    }
  }

  /**
   * Guard of the sign-in screen itself. Arriving here through "Déconnexion"
   * ends the session; arriving while signed in goes back to the app — which
   * is also what happens when ending the session failed.
   */
  static async enterLogin(): Promise<void> {
    if (sessionStore.consumeSignOutRequest()) {
      if (await AuthHelper.signOut()) return
      // Sign-out failed: the session is still open, so this falls through to
      // "signed in → back to the app", where the failure dialog is shown.
    }
    const state = await sessionStore.ensure()
    if (state.status === 'authenticated') throw redirect({ to: '/', replace: true })
    // Reached from the re-sign-in dialog's "quit" action.
    if (state.status === 'expired') sessionStore.signedOut()
  }

  static async signIn(username: string, password: string): Promise<SessionUser> {
    const info = await authService.login(username.trim(), password)
    sessionStore.signedIn(info.user)
    return info.user
  }

  /**
   * Ends the session on the server. The tab is signed out only when the
   * server confirms that no session is left: it ended it (204), or it had
   * none any more (`UNAUTHENTICATED` / `SESSION_EXPIRED`).
   *
   * Anything else — server unreachable, a 5xx — leaves the server-side session
   * valid and its cookie in the browser. Showing the sign-in screen then would
   * be a lie: on a shared computer the next person reloading the page would be
   * let straight back in. So the session state is kept, the failure is
   * recorded for `SignOutFailedDialog`, and `false` is returned.
   */
  static async signOut(): Promise<boolean> {
    sessionStore.signOutStarted()
    try {
      await authService.logout()
    } catch (error) {
      if (!isUnauthenticatedError(error)) {
        sessionStore.signOutFailed()
        return false
      }
    }
    sessionStore.signedOut()
    return true
  }

  static loadStatus(): Promise<{ setup_required: boolean }> {
    return authService.getStatus()
  }

  /** French message for a refused sign-in. Never says which of the two fields was wrong. */
  static loginErrorMessage(error: unknown): string {
    if (error instanceof LoginError) {
      if (error.code === 'INVALID_CREDENTIALS') {
        return 'Identifiant ou mot de passe incorrect.'
      }
      if (error.code === 'CREDENTIALS_REQUIRED') {
        return 'Saisissez votre identifiant et votre mot de passe.'
      }
      if (error.code === 'TOO_MANY_ATTEMPTS') {
        const minutes = AuthHelper.retryMinutes(error.retryAfterSeconds)
        return minutes === null
          ? 'Trop de tentatives : la connexion est temporairement bloquée. Réessayez plus tard.'
          : `Trop de tentatives : la connexion est bloquée. Réessayez dans ${minutes} minute${minutes > 1 ? 's' : ''}.`
      }
    }
    return 'Connexion impossible pour le moment. Vérifiez que le serveur est démarré, puis réessayez.'
  }

  static retryMinutes(retryAfterSeconds: number | null): number | null {
    if (retryAfterSeconds === null || retryAfterSeconds <= 0) return null
    return Math.max(1, Math.ceil(retryAfterSeconds / 60))
  }
}
