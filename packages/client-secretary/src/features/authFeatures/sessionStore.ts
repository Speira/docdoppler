import { onUnauthorized } from '#/services/api-client'
import { authService } from '#/services/auth-service'
import type { SessionUser } from '#/services/auth-service'
import type { SessionState } from './types'

// The tab's session state, outside React so that route guards (`beforeLoad`)
// and the API client can read and change it. Components read it through
// `useSession`.

const UNKNOWN: SessionState = { status: 'unknown' }

let state: SessionState = UNKNOWN
let pending: Promise<SessionState> | null = null
let signOutRequested = false
const listeners = new Set<() => void>()

function set(next: SessionState): void {
  state = next
  for (const listener of listeners) listener()
}

export const sessionStore = {
  get: (): SessionState => state,

  /** What the prerendered shell (and hydration) sees: never a user. */
  getServerSnapshot: (): SessionState => UNKNOWN,

  subscribe: (listener: () => void): (() => void) => {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  },

  /**
   * The session as the server sees it, asked once per page load and then
   * remembered; concurrent callers share one request.
   */
  ensure(): Promise<SessionState> {
    if (state.status !== 'unknown') return Promise.resolve(state)
    pending ??= authService
      .getSession()
      .then((info) => {
        // A sign-in may have completed while this was in flight.
        if (state.status === 'unknown') {
          set(info ? { status: 'authenticated', user: info.user } : { status: 'anonymous' })
        }
        return state
      })
      .finally(() => {
        pending = null
      })
    return pending
  },

  signedIn(user: SessionUser): void {
    set({ status: 'authenticated', user })
  },

  signedOut(): void {
    set({ status: 'anonymous' })
  },

  /** An API call answered 401: keep the page, ask to sign in again. */
  expired(): void {
    if (state.status === 'authenticated') set({ status: 'expired', user: state.user })
  },

  // "Déconnexion" first navigates to /login, so that a form with unsaved
  // edits can object; the sign-out itself happens when that navigation is
  // allowed through (see AuthHelper.enterLogin).
  requestSignOut(): void {
    signOutRequested = true
  },
  cancelSignOutRequest(): void {
    signOutRequested = false
  },
  consumeSignOutRequest(): boolean {
    const requested = signOutRequested
    signOutRequested = false
    return requested
  },

  /** Tests only. */
  reset(): void {
    pending = null
    signOutRequested = false
    set(UNKNOWN)
  },
}

onUnauthorized(() => sessionStore.expired())
