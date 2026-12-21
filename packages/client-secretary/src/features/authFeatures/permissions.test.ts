import { describe, expect, it } from 'vitest'

import { roleCan, sessionCan } from './permissions'
import type { SessionUser } from '#/services/auth-service'

const user = (role: SessionUser['role']): SessionUser => ({
  id: 1,
  username: 'x',
  display_name: '',
  role,
})

describe('role mirroring', () => {
  it('the doctor is offered everything', () => {
    expect(roleCan('doctor', 'report.create')).toBe(true)
    expect(roleCan('doctor', 'settings.edit')).toBe(true)
  })

  it('the secretary is not offered report creation or settings editing', () => {
    expect(roleCan('secretary', 'report.create')).toBe(false)
    expect(roleCan('secretary', 'settings.edit')).toBe(false)
  })

  it('everything about a draft report is the doctor\'s alone', () => {
    for (const permission of [
      'report.editDraft',
      'report.previewDraft',
      'report.validate',
    ] as const) {
      expect(roleCan('doctor', permission)).toBe(true)
      expect(roleCan('secretary', permission)).toBe(false)
    }
  })

  it('offers nothing restricted before the role is known', () => {
    expect(sessionCan({ status: 'unknown' }, 'report.create')).toBe(false)
    expect(sessionCan({ status: 'anonymous' }, 'settings.edit')).toBe(false)
  })

  it('keeps the role while the re-sign-in dialog is up', () => {
    expect(sessionCan({ status: 'expired', user: user('doctor') }, 'report.create')).toBe(true)
    expect(sessionCan({ status: 'expired', user: user('secretary') }, 'report.create')).toBe(
      false,
    )
  })
})
