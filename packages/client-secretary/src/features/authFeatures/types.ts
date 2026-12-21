import type { SessionUser } from '#/services/auth-service'

/**
 * What this browser tab knows about its session.
 *
 * - `unknown`: not asked yet (first load, and the prerendered shell).
 * - `anonymous`: the server says there is no session → the sign-in screen.
 * - `authenticated`: signed in.
 * - `expired`: was signed in, then an API call came back 401. The page is
 *   kept as it is (typed data included) and a re-sign-in dialog is shown on
 *   top of it — see `SessionExpiredDialog`.
 */
export type SessionState =
  | { status: 'unknown' }
  | { status: 'anonymous' }
  | { status: 'authenticated'; user: SessionUser }
  | { status: 'expired'; user: SessionUser }

/** Actions the interface shows or hides by role. The server decides; this mirrors it. */
export type Permission =
  | 'report.create'
  | 'report.editDraft'
  | 'report.previewDraft'
  | 'report.validate'
  | 'settings.edit'
