export class ApiError<TCode extends string = string> extends Error {
  constructor(public readonly code: TCode) {
    super(code)
    this.name = "ApiError"
  }
}

/** Codes any API route can answer since accounts exist (see api-gateway's access gate). */
export type CommonApiErrorCode =
  | "UNAUTHENTICATED"
  | "SESSION_EXPIRED"
  | "FORBIDDEN"

export const commonApiErrorLabels: Record<CommonApiErrorCode, string> = {
  UNAUTHENTICATED:
    "Vous n'êtes plus connecté. Reconnectez-vous puis réessayez : votre saisie est conservée.",
  SESSION_EXPIRED:
    "Votre session a expiré. Reconnectez-vous puis réessayez : votre saisie est conservée.",
  FORBIDDEN: "Cette action n'est pas autorisée pour votre profil.",
}

export function isUnauthenticatedError(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.code === "UNAUTHENTICATED" || error.code === "SESSION_EXPIRED")
  )
}
