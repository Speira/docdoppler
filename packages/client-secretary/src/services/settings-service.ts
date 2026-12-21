import { apiRequest } from "#/services/api-client"
import { ApiError, commonApiErrorLabels } from "#/services/api-error"
import type { CommonApiErrorCode } from "#/services/api-error"

export interface ClinicSettingsRecord {
  id: number
  doctor_name: string
  professional_membership: string
  rpps_number: string
  adeli_number: string
  address: string
  mindray_service_date: string | null
  mindray_characteristics: string
  updated_at: string
}

export interface UpdateSettingsInput {
  doctor_name: string
  professional_membership: string
  rpps_number: string
  adeli_number: string
  address: string
  mindray_service_date: string | null
  mindray_characteristics: string
}

export type SettingsApiErrorCode =
  | "SETTINGS_FIELD_INVALID"
  | "MINDRAY_SERVICE_DATE_INVALID"
  | "UNKNOWN_ERROR"
  | CommonApiErrorCode

export const settingsApiErrorLabels: Record<SettingsApiErrorCode, string> = {
  SETTINGS_FIELD_INVALID: "Une valeur des paramètres est invalide.",
  MINDRAY_SERVICE_DATE_INVALID: "La date de mise en service est invalide.",
  UNKNOWN_ERROR: "Une erreur inattendue est survenue.",
  ...commonApiErrorLabels,
}

export function settingsApiErrorMessage(error: unknown): string {
  return error instanceof ApiError && error.code in settingsApiErrorLabels
    ? settingsApiErrorLabels[error.code as SettingsApiErrorCode]
    : settingsApiErrorLabels.UNKNOWN_ERROR
}

function request<T>(path: string, init?: RequestInit): Promise<T> {
  return apiRequest<T, SettingsApiErrorCode>(path, init)
}

export class SettingsService {
  getSettings(): Promise<ClinicSettingsRecord> {
    return request<ClinicSettingsRecord>("/settings")
  }

  updateSettings(input: UpdateSettingsInput): Promise<ClinicSettingsRecord> {
    return request<ClinicSettingsRecord>("/settings", {
      method: "PUT",
      body: JSON.stringify(input),
    })
  }
}

export const settingsService = new SettingsService()
