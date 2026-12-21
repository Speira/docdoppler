import { useSyncExternalStore } from 'react'

import { sessionCan } from './permissions'
import { sessionStore } from './sessionStore'
import type { Permission, SessionState } from './types'

export function useSession(): SessionState {
  return useSyncExternalStore(
    sessionStore.subscribe,
    sessionStore.get,
    sessionStore.getServerSnapshot,
  )
}

/** Whether the signed-in user's role is offered this action. */
export function useCan(permission: Permission): boolean {
  return sessionCan(useSession(), permission)
}

/** True after a "Déconnexion" that did not reach the server — the session is still open. */
export function useSignOutFailed(): boolean {
  return useSyncExternalStore(
    sessionStore.subscribe,
    sessionStore.hasSignOutFailed,
    sessionStore.getServerSignOutFailed,
  )
}
