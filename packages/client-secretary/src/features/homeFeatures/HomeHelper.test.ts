import { beforeEach, describe, expect, it, vi } from 'vitest'
import { patientService } from '#/services/patient-service'
import { reportService } from '#/services/report-service'
import { settingsService } from '#/services/settings-service'
import { HomeHelper } from './HomeHelper'
import type { PatientListItem } from '#/services/patient-service'

vi.mock('#/services/patient-service', () => ({
  patientService: { listPatients: vi.fn() },
}))
vi.mock('#/services/report-service', () => ({
  reportService: { listReports: vi.fn() },
}))
vi.mock('#/services/settings-service', () => ({
  settingsService: { getSettings: vi.fn() },
}))

function listItem(id: number, latestReportId: number | null): PatientListItem {
  return {
    id,
    first_name: 'Jean',
    last_name: 'Dupont',
    dob: '1985-03-12',
    exam_date: '2026-08-25',
    sex: 'M',
    created_at: '2026-08-25 08:00:00',
    updated_at: '2026-08-25 08:00:00',
    archived_at: null,
    latest_report:
      latestReportId === null
        ? null
        : {
            id: latestReportId,
            exam_date: '2026-08-25',
            created_at: '2026-08-25 10:00:00',
            status: 'validated',
            validated_at: '2026-08-25 10:05:00',
          },
  }
}

describe('HomeHelper.loadStats', () => {
  beforeEach(() => {
    vi.mocked(patientService.listPatients).mockReset()
    vi.mocked(reportService.listReports).mockReset()
    vi.mocked(settingsService.getSettings).mockReset()
    vi.mocked(settingsService.getSettings).mockResolvedValue({ doctor_name: 'Dr Martin' } as never)
  })

  it('counts patients and patients with a report from the list alone', async () => {
    vi.mocked(patientService.listPatients).mockResolvedValue([
      listItem(1, 42),
      listItem(2, null),
      listItem(3, 7),
    ])

    const stats = await HomeHelper.loadStats()

    expect(stats).toEqual({
      patientCount: 3,
      patientsWithReportCount: 2,
      settingsConfigured: true,
    })
  })

  it('makes one patient-list request and no per-patient report lookup', async () => {
    vi.mocked(patientService.listPatients).mockResolvedValue([listItem(1, 42), listItem(2, null)])

    await HomeHelper.loadStats()

    expect(patientService.listPatients).toHaveBeenCalledTimes(1)
    expect(reportService.listReports).not.toHaveBeenCalled()
  })

  it('reports the settings as not configured while the doctor name is blank', async () => {
    vi.mocked(patientService.listPatients).mockResolvedValue([])
    vi.mocked(settingsService.getSettings).mockResolvedValue({ doctor_name: '  ' } as never)

    const stats = await HomeHelper.loadStats()

    expect(stats).toEqual({
      patientCount: 0,
      patientsWithReportCount: 0,
      settingsConfigured: false,
    })
  })
})
