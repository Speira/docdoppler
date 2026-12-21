import { SessionExpiredDialog } from './SessionExpiredDialog'
import { useSessionKeepAlive } from './useSessionKeepAlive'

/** Mounted once at the root: keeps an active session alive, handles an ended one. */
export function SessionWatcher() {
  useSessionKeepAlive()
  return <SessionExpiredDialog />
}
