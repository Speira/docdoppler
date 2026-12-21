import { SessionExpiredDialog } from './SessionExpiredDialog'
import { SignOutFailedDialog } from './SignOutFailedDialog'
import { useSessionKeepAlive } from './useSessionKeepAlive'

/** Mounted once at the root: keeps an active session alive, handles an ended one and a failed sign-out. */
export function SessionWatcher() {
  useSessionKeepAlive()
  return (
    <>
      <SessionExpiredDialog />
      <SignOutFailedDialog />
    </>
  )
}
