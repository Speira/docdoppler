import { beforeEach, describe, expect, it, vi } from 'vitest'
import { patientService } from '#/services/patient-service'
import { reportService } from '#/services/report-service'
import { PatientListHelper } from './PatientListHelper'
import type { PatientListItem, PatientRecord } from '#/services/patient-service'

vi.mock('#/services/patient-service', () => ({
  patientService: { listPatients: vi.fn(), restorePatient: vi.fn() },
}))
vi.mock('#/services/report-service', () => ({
  reportService: { listReports: vi.fn() },
}))

function patient(id: number, overrides: Partial<PatientRecord> = {}): PatientRecord {
  return {
    id,
    first_name: 'Jean',
    last_name: 'Dupont',
    dob: '1985-03-12',
    exam_date: '2026-08-25',
    sex: 'M',
    created_at: '2026-08-25T00:00:00.000Z',
    updated_at: '2026-08-25T00:00:00.000Z',
    archived_at: null,
    ...overrides,
  }
}

/** A row as `GET /patients` returns it: the patient plus its latest report. */
function listItem(
  id: number,
  latestReportId: number | null,
  overrides: Partial<PatientRecord> = {},
): PatientListItem {
  return {
    ...patient(id, overrides),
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

describe('PatientListHelper.listPatientsWithReportStatus', () => {
  beforeEach(() => {
    vi.mocked(patientService.listPatients).mockReset()
    vi.mocked(reportService.listReports).mockReset()
  })

  it('attaches the latest report id when reports exist', async () => {
    vi.mocked(patientService.listPatients).mockResolvedValue([listItem(1, 42)])

    const result = await PatientListHelper.listPatientsWithReportStatus()

    expect(result).toEqual([{ ...patient(1), latestReportId: 42, latestReportStatus: 'validated' as const }])
  })

  it('sets latestReportId to null when a patient has no reports', async () => {
    vi.mocked(patientService.listPatients).mockResolvedValue([listItem(2, null)])

    const result = await PatientListHelper.listPatientsWithReportStatus()

    expect(result[0].latestReportId).toBeNull()
  })

  it('makes one list request and no per-patient report lookup', async () => {
    vi.mocked(patientService.listPatients).mockResolvedValue([
      listItem(1, 42),
      listItem(2, null),
      listItem(3, 7),
    ])

    await PatientListHelper.listPatientsWithReportStatus()

    expect(patientService.listPatients).toHaveBeenCalledTimes(1)
    expect(reportService.listReports).not.toHaveBeenCalled()
  })

  it('fails as a whole when the list request fails, rather than showing a partial list', async () => {
    vi.mocked(patientService.listPatients).mockRejectedValue(new Error('network'))

    await expect(PatientListHelper.listPatientsWithReportStatus()).rejects.toThrow('network')
  })

  it('asks for active patients by default and archived ones on request', async () => {
    vi.mocked(patientService.listPatients).mockResolvedValue([])

    await PatientListHelper.listPatientsWithReportStatus()
    expect(patientService.listPatients).toHaveBeenLastCalledWith({ archived: false })

    await PatientListHelper.listPatientsWithReportStatus({ archived: true })
    expect(patientService.listPatients).toHaveBeenLastCalledWith({ archived: true })
  })

  it('keeps the archive date and the latest report of an archived patient', async () => {
    const archived = patient(4, { archived_at: '2026-12-21 10:00:00' })
    vi.mocked(patientService.listPatients).mockResolvedValue([
      listItem(4, 7, { archived_at: '2026-12-21 10:00:00' }),
    ])

    const result = await PatientListHelper.listPatientsWithReportStatus({ archived: true })

    expect(result).toEqual([{ ...archived, latestReportId: 7, latestReportStatus: 'validated' }])
  })

  it('carries the status of the latest report: a draft has no PDF to open', async () => {
    const draft = listItem(3, 12)
    vi.mocked(patientService.listPatients).mockResolvedValue([
      { ...draft, latest_report: { ...draft.latest_report!, status: 'draft', validated_at: null } },
      listItem(4, 13),
      listItem(5, null),
    ])

    const [withDraft, withValidated, without] =
      await PatientListHelper.listPatientsWithReportStatus()

    expect(withDraft).toMatchObject({ latestReportId: 12, latestReportStatus: 'draft' })
    expect(PatientListHelper.reportChipState(withDraft)).toBe('draft')
    expect(PatientListHelper.viewableReportId(withDraft)).toBeNull()

    expect(PatientListHelper.reportChipState(withValidated)).toBe('validated')
    expect(PatientListHelper.viewableReportId(withValidated)).toBe(13)

    expect(PatientListHelper.reportChipState(without)).toBe('none')
    expect(PatientListHelper.viewableReportId(without)).toBeNull()
  })

  it('keeps each patient with its own report when the list is mixed', async () => {
    vi.mocked(patientService.listPatients).mockResolvedValue([
      listItem(1, null),
      listItem(2, 99),
    ])

    const result = await PatientListHelper.listPatientsWithReportStatus()

    expect(result).toEqual([
      { ...patient(1), latestReportId: null, latestReportStatus: null },
      { ...patient(2), latestReportId: 99, latestReportStatus: 'validated' },
    ])
  })
})

describe('PatientListHelper.filterByReportStatus', () => {
  const withReport = { ...patient(1), latestReportId: 42, latestReportStatus: 'validated' as const }
  const withoutReport = { ...patient(2), latestReportId: null, latestReportStatus: null }

  it('returns everyone for "all"', () => {
    expect(
      PatientListHelper.filterByReportStatus([withReport, withoutReport], 'all'),
    ).toEqual([withReport, withoutReport])
  })

  it('returns only patients with a report for "with"', () => {
    expect(
      PatientListHelper.filterByReportStatus([withReport, withoutReport], 'with'),
    ).toEqual([withReport])
  })

  it('returns only patients without a report for "without"', () => {
    expect(
      PatientListHelper.filterByReportStatus([withReport, withoutReport], 'without'),
    ).toEqual([withoutReport])
  })

  it('returns the whole (already archived-only) list for "archived"', () => {
    expect(
      PatientListHelper.filterByReportStatus([withReport, withoutReport], 'archived'),
    ).toEqual([withReport, withoutReport])
  })
})

describe('PatientListHelper.parseReportFilter', () => {
  it('accepts "with", "without" and "archived"', () => {
    expect(PatientListHelper.parseReportFilter('with')).toBe('with')
    expect(PatientListHelper.parseReportFilter('without')).toBe('without')
    expect(PatientListHelper.parseReportFilter('archived')).toBe('archived')
  })

  it('defaults anything else to "all"', () => {
    expect(PatientListHelper.parseReportFilter(undefined)).toBe('all')
    expect(PatientListHelper.parseReportFilter('bogus')).toBe('all')
    expect(PatientListHelper.parseReportFilter(null)).toBe('all')
  })
})

describe('PatientListHelper.isArchivedView', () => {
  it('is true for the archived filter only', () => {
    expect(PatientListHelper.isArchivedView('archived')).toBe(true)
    expect(PatientListHelper.isArchivedView('all')).toBe(false)
    expect(PatientListHelper.isArchivedView('with')).toBe(false)
    expect(PatientListHelper.isArchivedView('without')).toBe(false)
  })
})

describe('PatientListHelper.restorePatient', () => {
  it('calls the restore endpoint for that patient', async () => {
    vi.mocked(patientService.restorePatient).mockResolvedValue(patient(5))
    await PatientListHelper.restorePatient(5)
    expect(patientService.restorePatient).toHaveBeenCalledWith(5)
  })
})

describe('PatientListHelper.filterPatients (generic)', () => {
  it('keeps extra fields (e.g. latestReportId) on the filtered results', () => {
    const withReport = { ...patient(1, { first_name: 'Marie' }), latestReportId: 42, latestReportStatus: 'validated' as const }
    expect(PatientListHelper.filterPatients([withReport], 'marie')).toEqual([withReport])
  })
})

describe('PatientListHelper.groupByExamDay', () => {
  const today = '2026-09-11'
  const ids = (groups: { patients: PatientRecord[] }[]) =>
    groups.map((group) => group.patients.map((p) => p.id))

  it('splits patients into today, upcoming and past, in that order', () => {
    const past = patient(1, { exam_date: '2026-09-10' })
    const upcoming = patient(2, { exam_date: '2026-09-12' })
    const onToday = patient(3, { exam_date: today })

    const groups = PatientListHelper.groupByExamDay([past, upcoming, onToday], today)

    expect(groups.map((group) => group.section)).toEqual(['today', 'upcoming', 'past'])
    expect(ids(groups)).toEqual([[3], [2], [1]])
  })

  it('lists upcoming exams soonest first and past exams most recent first', () => {
    const groups = PatientListHelper.groupByExamDay(
      [
        patient(1, { exam_date: '2026-09-30' }),
        patient(2, { exam_date: '2026-09-15' }),
        patient(3, { exam_date: '2026-08-01' }),
        patient(4, { exam_date: '2026-09-01' }),
      ],
      today,
    )

    expect(ids(groups)).toEqual([
      [2, 1],
      [4, 3],
    ])
  })

  it('orders patients sharing an exam day by surname then first name, ignoring case and accents', () => {
    const groups = PatientListHelper.groupByExamDay(
      [
        patient(1, { exam_date: today, last_name: 'martin', first_name: 'Luc' }),
        patient(2, { exam_date: today, last_name: 'Zola', first_name: 'Émile' }),
        patient(3, { exam_date: today, last_name: 'Élise', first_name: 'Anne' }),
        patient(4, { exam_date: today, last_name: 'Dupont', first_name: 'Paul' }),
        patient(5, { exam_date: today, last_name: 'Dupont', first_name: 'anne' }),
      ],
      today,
    )

    expect(ids(groups)).toEqual([[5, 4, 3, 1, 2]])
  })

  it('falls back to the file number for identical names on the same day', () => {
    const groups = PatientListHelper.groupByExamDay(
      [patient(9, { exam_date: today }), patient(4, { exam_date: today })],
      today,
    )

    expect(ids(groups)).toEqual([[4, 9]])
  })

  it('leaves out sections with no patients', () => {
    const groups = PatientListHelper.groupByExamDay(
      [patient(1, { exam_date: '2026-09-01' })],
      today,
    )

    expect(groups.map((group) => group.section)).toEqual(['past'])
    expect(PatientListHelper.groupByExamDay([], today)).toEqual([])
  })

  it('keeps extra fields and does not mutate the input list', () => {
    const later = { ...patient(1, { exam_date: '2026-09-01' }), latestReportId: 42, latestReportStatus: 'validated' as const }
    const sooner = { ...patient(2, { exam_date: '2026-09-05' }), latestReportId: null, latestReportStatus: null }
    const list = [later, sooner]

    const groups = PatientListHelper.groupByExamDay(list, today)

    expect(groups[0].patients).toEqual([sooner, later])
    expect(list).toEqual([later, sooner])
  })
})

describe('PatientListHelper.todayIso', () => {
  it("uses the clinic's local calendar day, not the UTC one", () => {
    // 00:30 local time is still the previous day in UTC for France (UTC+1/+2).
    expect(PatientListHelper.todayIso(new Date(2026, 8, 11, 0, 30))).toBe('2026-09-11')
    expect(PatientListHelper.todayIso(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05')
  })
})

describe('PatientListHelper.hasActiveFilters', () => {
  it('is false for an empty search and the "all" filter', () => {
    expect(PatientListHelper.hasActiveFilters('', 'all')).toBe(false)
    expect(PatientListHelper.hasActiveFilters('   ', 'all')).toBe(false)
  })

  it('is true as soon as a search term or a report filter is set', () => {
    expect(PatientListHelper.hasActiveFilters('dup', 'all')).toBe(true)
    expect(PatientListHelper.hasActiveFilters('', 'with')).toBe(true)
    expect(PatientListHelper.hasActiveFilters('', 'without')).toBe(true)
  })
})

describe('PatientListHelper.emptyState', () => {
  it('reports an empty practice when nothing is recorded and nothing is filtered', () => {
    expect(PatientListHelper.emptyState(0, '', 'all')).toBe('no-patients')
  })

  it('reports a fruitless search when filters are active', () => {
    expect(PatientListHelper.emptyState(0, 'zzz', 'all')).toBe('no-matches')
    expect(PatientListHelper.emptyState(0, '', 'with')).toBe('no-matches')
  })

  it('reports a fruitless search when patients exist but none matched', () => {
    expect(PatientListHelper.emptyState(12, 'zzz', 'all')).toBe('no-matches')
  })

  it('reports an empty archive, as distinct from a search that found nothing in it', () => {
    expect(PatientListHelper.emptyState(0, '', 'archived')).toBe('no-archived')
    expect(PatientListHelper.emptyState(0, '  ', 'archived')).toBe('no-archived')
    expect(PatientListHelper.emptyState(0, 'zzz', 'archived')).toBe('no-matches')
    expect(PatientListHelper.emptyState(3, 'zzz', 'archived')).toBe('no-matches')
  })
})

describe('PatientListHelper.pluralSuffix', () => {
  it('stays singular for 0 and 1, as French does', () => {
    expect(PatientListHelper.pluralSuffix(0)).toBe('')
    expect(PatientListHelper.pluralSuffix(1)).toBe('')
  })

  it('pluralises from 2 upwards', () => {
    expect(PatientListHelper.pluralSuffix(2)).toBe('s')
  })
})

describe('PatientListHelper.formatFullName', () => {
  it('puts the capitalised surname first', () => {
    expect(
      PatientListHelper.formatFullName({ first_name: 'Jean', last_name: 'Dupont' }),
    ).toBe('DUPONT Jean')
  })

  it('uppercases accented surnames without dropping the accent', () => {
    expect(
      PatientListHelper.formatFullName({ first_name: 'Amélie', last_name: 'Léger' }),
    ).toBe('LÉGER Amélie')
  })

  it('trims when a name part is missing', () => {
    expect(PatientListHelper.formatFullName({ first_name: '', last_name: 'Dupont' })).toBe(
      'DUPONT',
    )
  })
})
