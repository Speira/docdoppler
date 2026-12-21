import { apiUrl } from "#/services/api-base"
import { apiRequest } from "#/services/api-client"
import { ApiError } from "#/services/api-error"

export type Role = "secretary" | "doctor"

export interface SessionUser {
  id: number
  username: string
  display_name: string
  role: Role
}

export interface SessionInfo {
  user: SessionUser
  session: { expires_at: string; idle_timeout_minutes: number }
}

export type LoginErrorCode =
  | "INVALID_CREDENTIALS"
  | "CREDENTIALS_REQUIRED"
  | "TOO_MANY_ATTEMPTS"
  | "UNKNOWN_ERROR"

/** A refused sign-in. `retryAfterSeconds` is set for TOO_MANY_ATTEMPTS. */
export class LoginError extends ApiError<LoginErrorCode> {
  constructor(
    code: LoginErrorCode,
    public readonly retryAfterSeconds: number | null = null,
  ) {
    super(code)
    this.name = "LoginError"
  }
}

const LOGIN_ERROR_CODES: readonly string[] = [
  "INVALID_CREDENTIALS",
  "CREDENTIALS_REQUIRED",
  "TOO_MANY_ATTEMPTS",
]

export class AuthService {
  /** Public: whether at least one account exists on the server. */
  getStatus(): Promise<{ setup_required: boolean }> {
    return apiRequest("/auth/status", { skipUnauthorizedHandling: true })
  }

  /** The current session, or `null` when the browser has none. */
  async getSession(): Promise<SessionInfo | null> {
    try {
      return await apiRequest<SessionInfo>("/auth/me", { skipUnauthorizedHandling: true })
    } catch (error) {
      if (
        error instanceof ApiError &&
        (error.code === "UNAUTHENTICATED" || error.code === "SESSION_EXPIRED")
      ) {
        return null
      }
      throw error
    }
  }

  async login(username: string, password: string): Promise<SessionInfo> {
    // Written out rather than through apiRequest: the Retry-After header of a
    // lockout answer is needed to tell the user how long to wait.
    const response = await fetch(apiUrl("/auth/login"), {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    })
    const body = await response.json().catch(() => undefined)
    if (!response.ok) {
      const code: LoginErrorCode = LOGIN_ERROR_CODES.includes(body?.error)
        ? body.error
        : "UNKNOWN_ERROR"
      const retryAfter = Number(response.headers.get("Retry-After"))
      throw new LoginError(
        code,
        Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : null,
      )
    }
    return body as SessionInfo
  }

  async logout(): Promise<void> {
    await apiRequest<undefined>("/auth/logout", {
      method: "POST",
      skipUnauthorizedHandling: true,
    })
  }
}

export const authService = new AuthService()
