import { apiUrl } from "#/services/api-base"
import { ApiError } from "#/services/api-error"

type UnauthorizedListener = () => void

const unauthorizedListeners = new Set<UnauthorizedListener>()

/**
 * Called whenever an API call comes back 401 — the session ended on the
 * server (idle timeout, absolute lifetime, account disabled). The session
 * store subscribes; services never import it, so the dependency stays
 * one-way (features → services).
 */
export function onUnauthorized(listener: UnauthorizedListener): () => void {
  unauthorizedListeners.add(listener)
  return () => unauthorizedListeners.delete(listener)
}

export interface ApiRequestInit extends RequestInit {
  /** Sign-in calls answer 401 for a wrong password: that is not an expired session. */
  skipUnauthorizedHandling?: boolean
}

/**
 * The one way services call the API: JSON in, JSON out, same origin (the
 * session cookie travels by itself), errors as `ApiError(code)`.
 */
export async function apiRequest<T, TCode extends string = string>(
  path: string,
  init: ApiRequestInit = {},
): Promise<T> {
  const { skipUnauthorizedHandling = false, ...fetchInit } = init
  const response = await fetch(apiUrl(path), {
    ...fetchInit,
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", ...fetchInit.headers },
  })
  const body = response.status === 204 ? undefined : await response.json().catch(() => undefined)
  if (!response.ok) {
    if (response.status === 401 && !skipUnauthorizedHandling) {
      for (const listener of unauthorizedListeners) listener()
    }
    throw new ApiError<TCode>(body?.error ?? "UNKNOWN_ERROR")
  }
  return body as T
}
