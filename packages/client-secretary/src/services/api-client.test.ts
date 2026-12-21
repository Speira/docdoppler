import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { sessionStore } from "#/features/authFeatures/sessionStore"
import { apiRequest, onUnauthorized } from "#/services/api-client"
import { ApiError, isUnauthenticatedError } from "#/services/api-error"
import { authService, LoginError } from "#/services/auth-service"
import { apiErrorMessage, patientService } from "#/services/patient-service"
import { reportApiErrorMessage } from "#/services/report-service"
import { settingsApiErrorMessage, settingsService } from "#/services/settings-service"

function respond(status: number, body?: unknown, headers: Record<string, string> = {}) {
  return new Response(body === undefined ? null : JSON.stringify(body), { status, headers })
}

const fetchMock = vi.fn<typeof fetch>()
const doctor = { id: 1, username: "dr.martin", display_name: "Dr Martin", role: "doctor" } as const

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal("fetch", fetchMock)
  sessionStore.reset()
})
afterEach(() => vi.unstubAllGlobals())

describe("apiRequest", () => {
  it("calls the relative /api URL as JSON, same-origin", async () => {
    fetchMock.mockResolvedValue(respond(200, [{ id: 1 }]))
    await expect(apiRequest("/patients")).resolves.toEqual([{ id: 1 }])
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe("/api/patients")
    expect(init?.credentials).toBe("same-origin")
    expect(init?.headers).toMatchObject({ "Content-Type": "application/json" })
  })

  it("turns an error answer into ApiError(code)", async () => {
    fetchMock.mockResolvedValue(respond(404, { error: "PATIENT_NOT_FOUND" }))
    await expect(apiRequest("/patients/9")).rejects.toMatchObject({ code: "PATIENT_NOT_FOUND" })
  })

  it("accepts an empty 204", async () => {
    fetchMock.mockResolvedValue(respond(204))
    await expect(apiRequest("/auth/logout", { method: "POST" })).resolves.toBeUndefined()
  })

  it("notifies listeners on 401, once per failed call, and still rejects", async () => {
    const listener = vi.fn()
    const stop = onUnauthorized(listener)
    fetchMock.mockResolvedValue(respond(401, { error: "SESSION_EXPIRED" }))
    const error = await apiRequest("/patients").catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(ApiError)
    expect(isUnauthenticatedError(error)).toBe(true)
    expect(listener).toHaveBeenCalledTimes(1)
    stop()
    await apiRequest("/patients").catch(() => undefined)
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it("does not treat a 403 as a lost session", async () => {
    const listener = vi.fn()
    const stop = onUnauthorized(listener)
    fetchMock.mockResolvedValue(respond(403, { error: "FORBIDDEN" }))
    await expect(apiRequest("/settings", { method: "PUT" })).rejects.toMatchObject({
      code: "FORBIDDEN",
    })
    expect(listener).not.toHaveBeenCalled()
    stop()
  })
})

describe("a session that ends while the app is open", () => {
  it("moves a signed-in tab to `expired` on any 401 — the page is not left", async () => {
    sessionStore.signedIn(doctor)
    fetchMock.mockResolvedValue(respond(401, { error: "SESSION_EXPIRED" }))
    await expect(patientService.updatePatient(3, { first_name: "Jean" })).rejects.toBeInstanceOf(
      ApiError,
    )
    expect(sessionStore.get()).toEqual({ status: "expired", user: doctor })
  })

  it("survives a burst of parallel 401s", async () => {
    sessionStore.signedIn(doctor)
    fetchMock.mockImplementation(async () => respond(401, { error: "UNAUTHENTICATED" }))
    await Promise.allSettled([
      patientService.listPatients(),
      settingsService.getSettings(),
      patientService.getPatient(1),
    ])
    expect(sessionStore.get().status).toBe("expired")
  })

  it("leaves an anonymous tab anonymous", async () => {
    sessionStore.signedOut()
    fetchMock.mockResolvedValue(respond(401, { error: "UNAUTHENTICATED" }))
    await patientService.listPatients().catch(() => undefined)
    expect(sessionStore.get()).toEqual({ status: "anonymous" })
  })

  it("tells the user their typed data is kept, on every form's error path", () => {
    for (const message of [apiErrorMessage, reportApiErrorMessage, settingsApiErrorMessage]) {
      expect(message(new ApiError("SESSION_EXPIRED"))).toMatch(/votre saisie est conservée/)
      expect(message(new ApiError("UNAUTHENTICATED"))).toMatch(/Reconnectez-vous/)
    }
  })

  it("has a clear message for a forbidden action", () => {
    for (const message of [apiErrorMessage, reportApiErrorMessage, settingsApiErrorMessage]) {
      expect(message(new ApiError("FORBIDDEN"))).toBe(
        "Cette action n'est pas autorisée pour votre profil.",
      )
    }
  })
})

describe("authService", () => {
  it("getSession is null without a session and does not raise the expired dialog", async () => {
    sessionStore.signedIn(doctor)
    fetchMock.mockResolvedValue(respond(401, { error: "UNAUTHENTICATED" }))
    await expect(authService.getSession()).resolves.toBeNull()
    expect(sessionStore.get().status).toBe("authenticated")
  })

  it("getSession rethrows anything that is not a 401", async () => {
    fetchMock.mockResolvedValue(respond(500, { error: "INTERNAL_ERROR" }))
    await expect(authService.getSession()).rejects.toMatchObject({ code: "INTERNAL_ERROR" })
  })

  it("login posts the credentials as JSON and returns the session", async () => {
    const info = { user: doctor, session: { expires_at: "x", idle_timeout_minutes: 30 } }
    fetchMock.mockResolvedValue(respond(200, info))
    await expect(authService.login("dr.martin", "secret-secret")).resolves.toEqual(info)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe("/api/auth/login")
    expect(init?.method).toBe("POST")
    expect(JSON.parse(String(init?.body))).toEqual({
      username: "dr.martin",
      password: "secret-secret",
    })
  })

  it("login reports a wrong password without touching the session state", async () => {
    sessionStore.signedIn(doctor)
    fetchMock.mockResolvedValue(respond(401, { error: "INVALID_CREDENTIALS" }))
    const error = await authService.login("dr.martin", "x").catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(LoginError)
    expect((error as LoginError).code).toBe("INVALID_CREDENTIALS")
    expect(sessionStore.get().status).toBe("authenticated")
  })

  it("login carries the lockout delay", async () => {
    fetchMock.mockResolvedValue(
      respond(429, { error: "TOO_MANY_ATTEMPTS" }, { "Retry-After": "900" }),
    )
    const error = (await authService.login("dr.martin", "x").catch((caught: unknown) => caught)) as LoginError
    expect(error.code).toBe("TOO_MANY_ATTEMPTS")
    expect(error.retryAfterSeconds).toBe(900)
  })

  it("login maps anything unexpected to UNKNOWN_ERROR", async () => {
    fetchMock.mockResolvedValue(respond(500, { error: "INTERNAL_ERROR" }))
    await expect(authService.login("a", "b")).rejects.toMatchObject({ code: "UNKNOWN_ERROR" })
  })
})
