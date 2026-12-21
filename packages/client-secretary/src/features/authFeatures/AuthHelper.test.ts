import { beforeEach, describe, expect, it, vi } from 'vitest'

import { AuthHelper } from './AuthHelper'
import { sessionStore } from './sessionStore'
import { authService, LoginError } from '#/services/auth-service'
import type { SessionInfo } from '#/services/auth-service'
import type * as AuthServiceModule from '#/services/auth-service'

vi.mock('#/services/auth-service', async (importOriginal) => {
  const original = await importOriginal<typeof AuthServiceModule>()
  return {
    ...original,
    authService: {
      getSession: vi.fn(),
      getStatus: vi.fn(),
      login: vi.fn(),
      logout: vi.fn(),
    },
  }
})

const doctor: SessionInfo = {
  user: { id: 1, username: 'dr.martin', display_name: 'Dr Martin', role: 'doctor' },
  session: { expires_at: '2026-12-21T09:30:00.000Z', idle_timeout_minutes: 30 },
}

async function redirectOf(run: () => Promise<void>): Promise<Record<string, unknown> | null> {
  try {
    await run()
    return null
  } catch (thrown) {
    return (thrown as { options: Record<string, unknown> }).options
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  sessionStore.reset()
})

describe('AuthHelper.safeRedirect', () => {
  it.each(['/patients', '/patients/12', '/patients?reportFilter=with', '/reports/3#conclusion'])(
    'keeps the in-app target %s',
    (target) => {
      expect(AuthHelper.safeRedirect(target)).toBe(target)
    },
  )

  it.each([
    'https://evil.example/',
    '//evil.example/patients',
    '/\\evil.example',
    'patients',
    'javascript:alert(1)',
    '/login',
    '/login?redirect=/patients',
    '/login/',
    '/patients\n/x',
    '',
    '/',
    undefined,
    null,
    12,
    ['/patients'],
  ])('drops %j', (target) => {
    expect(AuthHelper.safeRedirect(target)).toBeUndefined()
  })
})

describe('AuthHelper.requireSession', () => {
  it('sends an anonymous visitor to the sign-in screen, remembering the URL', async () => {
    vi.mocked(authService.getSession).mockResolvedValue(null)
    const options = await redirectOf(() =>
      AuthHelper.requireSession({ href: '/patients/12?tab=x' }),
    )
    expect(options).toMatchObject({
      to: '/login',
      search: { redirect: '/patients/12?tab=x' },
      replace: true,
    })
  })

  it('does not carry a redirect for the home page', async () => {
    vi.mocked(authService.getSession).mockResolvedValue(null)
    const options = await redirectOf(() => AuthHelper.requireSession({ href: '/' }))
    expect(options).toMatchObject({ to: '/login', search: { redirect: undefined } })
  })

  it('lets a signed-in user through and asks the server only once', async () => {
    vi.mocked(authService.getSession).mockResolvedValue(doctor)
    await Promise.all([
      AuthHelper.requireSession({ href: '/patients' }),
      AuthHelper.requireSession({ href: '/settings' }),
    ])
    await AuthHelper.requireSession({ href: '/' })
    expect(authService.getSession).toHaveBeenCalledTimes(1)
    expect(sessionStore.get()).toEqual({ status: 'authenticated', user: doctor.user })
  })

  it('keeps the page when the session has expired (the dialog handles it)', async () => {
    sessionStore.signedIn(doctor.user)
    sessionStore.expired()
    expect(await redirectOf(() => AuthHelper.requireSession({ href: '/patients' }))).toBeNull()
  })

  it('surfaces a server that cannot be reached instead of guessing', async () => {
    vi.mocked(authService.getSession).mockRejectedValue(new Error('network'))
    await expect(AuthHelper.requireSession({ href: '/patients' })).rejects.toThrow('network')
    expect(sessionStore.get().status).toBe('unknown')
  })
})

describe('AuthHelper.enterLogin', () => {
  it('shows the sign-in screen to an anonymous visitor', async () => {
    vi.mocked(authService.getSession).mockResolvedValue(null)
    expect(await redirectOf(() => AuthHelper.enterLogin())).toBeNull()
  })

  it('sends a signed-in user back to the app', async () => {
    sessionStore.signedIn(doctor.user)
    expect(await redirectOf(() => AuthHelper.enterLogin())).toMatchObject({ to: '/' })
    expect(authService.logout).not.toHaveBeenCalled()
  })

  it('signs out when reached through "Déconnexion"', async () => {
    sessionStore.signedIn(doctor.user)
    sessionStore.requestSignOut()
    expect(await redirectOf(() => AuthHelper.enterLogin())).toBeNull()
    expect(authService.logout).toHaveBeenCalledTimes(1)
    expect(sessionStore.get()).toEqual({ status: 'anonymous' })
  })

  it('forgets a sign-out the user backed out of (stayed on an unsaved form, then moved on)', async () => {
    sessionStore.signedIn(doctor.user)
    sessionStore.requestSignOut()
    await AuthHelper.requireSession({ href: '/patients' })
    expect(await redirectOf(() => AuthHelper.enterLogin())).toMatchObject({ to: '/' })
    expect(authService.logout).not.toHaveBeenCalled()
  })

  it('a link preload does not cancel a pending sign-out', async () => {
    sessionStore.signedIn(doctor.user)
    sessionStore.requestSignOut()
    await AuthHelper.requireSession({ href: '/patients' }, { preload: true })
    await AuthHelper.enterLogin()
    expect(authService.logout).toHaveBeenCalledTimes(1)
  })

  it('leaves the expired state when the user quits to the sign-in screen', async () => {
    sessionStore.signedIn(doctor.user)
    sessionStore.expired()
    await AuthHelper.enterLogin()
    expect(sessionStore.get()).toEqual({ status: 'anonymous' })
  })
})

describe('AuthHelper.signIn / signOut', () => {
  it('trims the identifier, keeps the password as typed, and records the user', async () => {
    vi.mocked(authService.login).mockResolvedValue(doctor)
    await AuthHelper.signIn('  dr.martin ', ' mot de passe ')
    expect(authService.login).toHaveBeenCalledWith('dr.martin', ' mot de passe ')
    expect(sessionStore.get()).toEqual({ status: 'authenticated', user: doctor.user })
  })

  it('leaves the session untouched when sign-in is refused', async () => {
    vi.mocked(authService.login).mockRejectedValue(new LoginError('INVALID_CREDENTIALS'))
    await expect(AuthHelper.signIn('dr.martin', 'x')).rejects.toBeInstanceOf(LoginError)
    expect(sessionStore.get().status).toBe('unknown')
  })

  it('signs the tab out even when the server call fails', async () => {
    sessionStore.signedIn(doctor.user)
    vi.mocked(authService.logout).mockRejectedValue(new Error('network'))
    await AuthHelper.signOut()
    expect(sessionStore.get()).toEqual({ status: 'anonymous' })
  })
})

describe('AuthHelper.loginErrorMessage', () => {
  it('never says which field was wrong', () => {
    expect(AuthHelper.loginErrorMessage(new LoginError('INVALID_CREDENTIALS'))).toBe(
      'Identifiant ou mot de passe incorrect.',
    )
  })

  it('tells how long a lockout lasts, rounded up to the minute', () => {
    expect(AuthHelper.loginErrorMessage(new LoginError('TOO_MANY_ATTEMPTS', 900))).toBe(
      'Trop de tentatives : la connexion est bloquée. Réessayez dans 15 minutes.',
    )
    expect(AuthHelper.loginErrorMessage(new LoginError('TOO_MANY_ATTEMPTS', 20))).toBe(
      'Trop de tentatives : la connexion est bloquée. Réessayez dans 1 minute.',
    )
    expect(AuthHelper.loginErrorMessage(new LoginError('TOO_MANY_ATTEMPTS'))).toMatch(
      /Réessayez plus tard/,
    )
  })

  it('has a message for an unreachable server', () => {
    expect(AuthHelper.loginErrorMessage(new TypeError('Failed to fetch'))).toMatch(
      /Connexion impossible/,
    )
  })
})

describe('AuthHelper labels', () => {
  it('names the roles in French', () => {
    expect(AuthHelper.roleLabel('secretary')).toBe('Secrétaire')
    expect(AuthHelper.roleLabel('doctor')).toBe('Médecin')
  })

  it('falls back to the user name when no display name was set', () => {
    expect(AuthHelper.displayName({ display_name: ' ', username: 'accueil' })).toBe('accueil')
    expect(AuthHelper.displayName({ display_name: 'Dr Martin', username: 'dr.martin' })).toBe(
      'Dr Martin',
    )
  })
})
