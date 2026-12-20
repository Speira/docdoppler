/**
 * Base path of the HTTP API, relative on purpose: the page and the API share
 * one origin (Express serves both in production; the vite dev server proxies
 * `/api` in development), so the app works from any machine on the clinic LAN
 * without knowing the server's address. Never put a host name here.
 */
export const API_BASE_PATH = "/api"

/** URL of an API resource, e.g. `apiUrl("/patients/3")` → `/api/patients/3`. */
export function apiUrl(path: string): string {
  return `${API_BASE_PATH}${path}`
}
