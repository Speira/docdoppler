import { describe, expect, it } from "vitest"

import { API_BASE_PATH, apiUrl } from "#/services/api-base"
import { reportService } from "#/services/report-service"

describe("apiUrl", () => {
  it("is relative, so it follows whichever machine served the page", () => {
    expect(API_BASE_PATH).toBe("/api")
    expect(apiUrl("/patients/3")).toBe("/api/patients/3")
  })

  it("is what the PDF links are built from", () => {
    expect(reportService.reportPdfUrl(12)).toBe("/api/reports/12/pdf")
  })
})
