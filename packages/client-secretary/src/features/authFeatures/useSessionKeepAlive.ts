import { useEffect } from 'react'

import { authService } from '#/services/auth-service'
import { sessionStore } from './sessionStore'

/** At most one keep-alive call per this interval, and only while the user is active. */
export const KEEP_ALIVE_INTERVAL_MS = 5 * 60_000

/**
 * The server closes a session after a period without *requests*. Writing a
 * long report is activity without requests, so while the user types or clicks
 * this pings the session (rate-limited). A tab left alone sends nothing and
 * still times out. The same call notices a session that has ended and brings
 * up the re-sign-in dialog before the user presses "Enregistrer".
 */
export function useSessionKeepAlive(): void {
  useEffect(() => {
    let lastPing = Date.now()
    let inFlight = false

    const onActivity = () => {
      if (inFlight || Date.now() - lastPing < KEEP_ALIVE_INTERVAL_MS) return
      if (sessionStore.get().status !== 'authenticated') return
      inFlight = true
      lastPing = Date.now()
      authService
        .getSession()
        .then((info) => {
          if (info === null) sessionStore.expired()
        })
        .catch(() => {
          // Server unreachable: the next real request will say so.
        })
        .finally(() => {
          inFlight = false
        })
    }

    window.addEventListener('keydown', onActivity)
    window.addEventListener('pointerdown', onActivity)
    return () => {
      window.removeEventListener('keydown', onActivity)
      window.removeEventListener('pointerdown', onActivity)
    }
  }, [])
}
