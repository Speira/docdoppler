import { patientService } from '#/services/patient-service'
import type { PatientRecord } from '#/services/patient-service'
import { formatDateFR } from '#/lib/date'

const COMBINING_DIACRITICS = /[̀-ͯ]/g

function foldAccents(value: string): string {
  return value.normalize('NFD').replace(COMBINING_DIACRITICS, '').toLowerCase()
}

/**
 * `latestReportId` is the patient's most recent report, whatever its state;
 * `latestReportStatus` says whether that report is still a draft (no PDF yet)
 * or validated (its PDF can be opened). Null together when there is none.
 */
export type PatientWithReportStatus = PatientRecord & {
  latestReportId: number | null
  latestReportStatus: 'draft' | 'validated' | null
}

/** What the list's chip says about a patient's latest report. */
export type ReportChipState = 'none' | 'draft' | 'validated'

/**
 * The list's one filter control. `all`/`with`/`without` narrow the active
 * patients by report status; `archived` swaps the list for the archived
 * patients, which the API serves separately and which appear nowhere else.
 * The name (and the `?reportFilter=` URL parameter) predate `archived`.
 */
export type ReportStatusFilter = 'all' | 'with' | 'without' | 'archived'

export type ExamDaySection = 'today' | 'upcoming' | 'past'

export type ExamDayGroup<T> = { section: ExamDaySection; patients: T[] }

// Base sensitivity: "martin" sorts with "Martin" and "Élise" with "Elise",
// which SQLite's byte-wise ORDER BY does not do.
const nameCollator = new Intl.Collator('fr', { sensitivity: 'base' })

function compareNames(a: PatientRecord, b: PatientRecord): number {
  return (
    nameCollator.compare(a.last_name, b.last_name) ||
    nameCollator.compare(a.first_name, b.first_name) ||
    a.id - b.id
  )
}

/**
 * Why the table body has no rows: nothing has been recorded yet, or the
 * current search/filter combination excludes everything. The two need
 * different copy and different recovery actions.
 */
export type PatientListEmptyState = 'no-patients' | 'no-archived' | 'no-matches'

export class PatientListHelper {
  /** Whether a filter value needs the archived list rather than the active one. */
  static isArchivedView(filter: ReportStatusFilter): boolean {
    return filter === 'archived'
  }

  static async listPatientsWithReportStatus(
    { archived = false }: { archived?: boolean } = {},
  ): Promise<PatientWithReportStatus[]> {
    // One request for the whole list: the API returns each patient's latest
    // report with the row. Never go back to one report lookup per patient —
    // every such call is a line in the audit log.
    const patients = await patientService.listPatients({ archived })
    return patients.map(({ latest_report, ...patient }) => ({
      ...patient,
      latestReportId: latest_report?.id ?? null,
      latestReportStatus: latest_report?.status ?? null,
    }))
  }

  static reportChipState(
    patient: Pick<PatientWithReportStatus, 'latestReportStatus'>,
  ): ReportChipState {
    return patient.latestReportStatus ?? 'none'
  }

  /** The latest report's PDF can be opened only once it is validated. */
  static viewableReportId(
    patient: Pick<PatientWithReportStatus, 'latestReportId' | 'latestReportStatus'>,
  ): number | null {
    return patient.latestReportStatus === 'validated' ? patient.latestReportId : null
  }

  static filterPatients<T extends PatientRecord>(patients: T[], query: string): T[] {
    const q = foldAccents(query.trim())
    if (!q) return patients
    return patients.filter(
      (p) =>
        foldAccents(p.first_name).includes(q) ||
        foldAccents(p.last_name).includes(q) ||
        String(p.id).includes(q),
    )
  }

  static filterByReportStatus(
    patients: PatientWithReportStatus[],
    filter: ReportStatusFilter,
  ): PatientWithReportStatus[] {
    // `archived` selects which list was loaded, not rows within it.
    if (filter === 'all' || filter === 'archived') return patients
    return patients.filter((p) =>
      filter === 'with' ? p.latestReportId !== null : p.latestReportId === null,
    )
  }

  static parseReportFilter(value: unknown): ReportStatusFilter {
    return value === 'with' || value === 'without' || value === 'archived'
      ? value
      : 'all'
  }

  /**
   * The list's only ordering: today's patients first (the day's work), then
   * upcoming exams soonest first, then past exams most recent first. Patients
   * sharing a day are alphabetical. Empty sections are left out, so the
   * caller renders exactly what it gets.
   */
  static groupByExamDay<T extends PatientRecord>(
    patients: T[],
    today: string,
  ): ExamDayGroup<T>[] {
    const sections: Record<ExamDaySection, T[]> = { today: [], upcoming: [], past: [] }
    for (const patient of patients) {
      // ISO dates compare correctly as plain strings.
      if (patient.exam_date === today) sections.today.push(patient)
      else if (patient.exam_date > today) sections.upcoming.push(patient)
      else sections.past.push(patient)
    }

    sections.today.sort(compareNames)
    sections.upcoming.sort(
      (a, b) => a.exam_date.localeCompare(b.exam_date) || compareNames(a, b),
    )
    sections.past.sort(
      (a, b) => b.exam_date.localeCompare(a.exam_date) || compareNames(a, b),
    )

    return (['today', 'upcoming', 'past'] as const)
      .map((section) => ({ section, patients: sections[section] }))
      .filter((group) => group.patients.length > 0)
  }

  /**
   * Today as `yyyy-mm-dd` in local time. `toISOString()` would give the UTC
   * day, which in France is still yesterday until 01:00 or 02:00.
   */
  static todayIso(now: Date = new Date()): string {
    const month = String(now.getMonth() + 1).padStart(2, '0')
    const day = String(now.getDate()).padStart(2, '0')
    return `${now.getFullYear()}-${month}-${day}`
  }

  static hasActiveFilters(query: string, filter: ReportStatusFilter): boolean {
    return query.trim() !== '' || filter !== 'all'
  }

  static emptyState(
    totalCount: number,
    query: string,
    filter: ReportStatusFilter,
  ): PatientListEmptyState {
    if (totalCount === 0 && query.trim() === '') {
      if (filter === 'all') return 'no-patients'
      // The archive itself is empty — not a search that found nothing in it.
      if (filter === 'archived') return 'no-archived'
    }
    return 'no-matches'
  }

  /** Puts an archived patient back on the active list and the worklist. */
  static async restorePatient(id: number): Promise<void> {
    await patientService.restorePatient(id)
  }

  /** French plural mark for the counts rendered next to a number. */
  static pluralSuffix(count: number): '' | 's' {
    return count > 1 ? 's' : ''
  }

  /** "DUPONT Jean" — surname first and capitalised, the way a paper file is labelled. */
  static formatFullName(patient: Pick<PatientRecord, 'first_name' | 'last_name'>): string {
    return `${patient.last_name.toUpperCase()} ${patient.first_name}`.trim()
  }

  static formatDate(isoDate: string): string {
    return formatDateFR(isoDate)
  }

  static calculateAge(dob: string): number {
    const [year, month, day] = dob.split('-').map(Number)
    const birth = new Date(year, month - 1, day)
    const today = new Date()
    let age = today.getFullYear() - birth.getFullYear()
    const hasHadBirthdayThisYear =
      today.getMonth() > birth.getMonth() ||
      (today.getMonth() === birth.getMonth() && today.getDate() >= birth.getDate())
    if (!hasHadBirthdayThisYear) age -= 1
    return age
  }
}
