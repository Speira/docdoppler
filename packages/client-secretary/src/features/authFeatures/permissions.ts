import type { Role } from '#/services/auth-service'
import type { Permission, SessionState } from './types'

/**
 * Mirror of the server's access table (`api-gateway/src/auth/policy.ts`) for
 * the two actions that are not open to both roles. It only decides what the
 * interface offers — the API enforces the real rule and answers 403
 * `FORBIDDEN` whatever the interface shows.
 */
const PERMISSIONS: Record<Permission, readonly Role[]> = {
  'report.create': ['doctor'],
  'settings.edit': ['doctor'],
}

export function roleCan(role: Role, permission: Permission): boolean {
  return PERMISSIONS[permission].includes(role)
}

/** False while the role is not known yet: nothing restricted is offered early. */
export function sessionCan(state: SessionState, permission: Permission): boolean {
  return (
    (state.status === 'authenticated' || state.status === 'expired') &&
    roleCan(state.user.role, permission)
  )
}
