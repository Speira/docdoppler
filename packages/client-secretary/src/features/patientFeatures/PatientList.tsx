import { Link } from '@tanstack/react-router'
import {
  Archive,
  ArchiveRestore,
  Eye,
  FilePen,
  FilePlus,
  Search,
  SearchX,
  UserPlus,
  UsersRound,
  X,
} from 'lucide-react'
import { Suspense, use, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { useCan } from '#/features/authFeatures/useSession'
import { PatientListHelper } from './PatientListHelper'
import type {
  ExamDaySection,
  PatientListEmptyState,
  PatientWithReportStatus,
  ReportChipState,
  ReportStatusFilter,
} from './PatientListHelper'
import { apiErrorMessage } from '#/services/patient-service'
import { reportService } from '#/services/report-service'
import { formatSex } from '#/lib/sex'
import { Button } from '#/components/ui/button'
import { Input } from '#/components/ui/input'
import { Label } from '#/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from '#/components/ui/select'
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '#/components/ui/table'

type Translate = ReturnType<typeof useTranslation>['t']

const COLUMN_COUNT = 4

const SECTION_LABELS: Record<ExamDaySection, string> = {
  today: "Aujourd'hui",
  upcoming: 'À venir',
  past: 'Précédents',
}

export function PatientList({
  patientsPromise,
  reportFilter,
  onReportFilterChange,
}: {
  patientsPromise: Promise<PatientWithReportStatus[]>
  reportFilter: ReportStatusFilter
  onReportFilterChange: (filter: ReportStatusFilter) => void
}) {
  return (
    <Suspense fallback={<PatientListSkeleton />}>
      <PatientListView
        patientsPromise={patientsPromise}
        reportFilter={reportFilter}
        onReportFilterChange={onReportFilterChange}
      />
    </Suspense>
  )
}

function PatientListSkeleton() {
  return (
    <div className="page-wrap space-y-6 py-8">
      <div className="flex items-start justify-between gap-4">
        <div>
          <div className="h-9 w-40 animate-pulse rounded-md bg-secondary" />
          <div className="mt-2 h-4 w-56 animate-pulse rounded-md bg-secondary" />
        </div>
        <div className="h-9 w-40 animate-pulse rounded-md bg-secondary" />
      </div>
      <div className="island-shell overflow-hidden rounded-2xl">
        <div
          className="flex flex-col gap-3 border-b p-4 sm:flex-row"
          style={{ borderColor: 'var(--line)' }}
        >
          <div className="h-9 flex-1 animate-pulse rounded-md bg-secondary" />
          <div className="h-9 animate-pulse rounded-md bg-secondary sm:w-52" />
        </div>
        <div className="space-y-3 p-4">
          {Array.from({ length: 6 }, (_, i) => (
            <div
              key={i}
              className="h-12 w-full animate-pulse rounded-md bg-secondary"
            />
          ))}
        </div>
      </div>
    </div>
  )
}

function PatientListView({
  patientsPromise,
  reportFilter,
  onReportFilterChange,
}: {
  patientsPromise: Promise<PatientWithReportStatus[]>
  reportFilter: ReportStatusFilter
  onReportFilterChange: (filter: ReportStatusFilter) => void
}) {
  const loadedPatients = use(patientsPromise)
  const { t } = useTranslation()
  const [query, setQuery] = useState('')
  const archivedView = PatientListHelper.isArchivedView(reportFilter)
  // A restored patient leaves the archived list at once, without reloading
  // (and re-suspending) the whole table; the next load confirms it.
  const [restoredIds, setRestoredIds] = useState<ReadonlySet<number>>(new Set())
  const [restoringId, setRestoringId] = useState<number | null>(null)

  const patients = useMemo(
    () =>
      archivedView
        ? loadedPatients.filter((patient) => !restoredIds.has(patient.id))
        : loadedPatients,
    [loadedPatients, archivedView, restoredIds],
  )

  async function restore(patient: PatientWithReportStatus) {
    setRestoringId(patient.id)
    try {
      await PatientListHelper.restorePatient(patient.id)
      setRestoredIds((ids) => new Set(ids).add(patient.id))
      toast.success(PatientListHelper.formatFullName(patient), {
        description: t('Patient restauré'),
      })
    } catch (error) {
      toast.error(t('Échec de la restauration'), {
        description: t(apiErrorMessage(error)),
      })
    } finally {
      setRestoringId(null)
    }
  }

  const rows = useMemo(() => {
    const byStatus = PatientListHelper.filterByReportStatus(patients, reportFilter)
    return PatientListHelper.filterPatients(byStatus, query)
  }, [patients, reportFilter, query])

  const groups = useMemo(
    () => PatientListHelper.groupByExamDay(rows, PatientListHelper.todayIso()),
    [rows],
  )

  const filtersActive = PatientListHelper.hasActiveFilters(query, reportFilter)

  function clearFilters() {
    setQuery('')
    onReportFilterChange('all')
  }

  return (
    <div className="page-wrap space-y-6 py-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="display-title text-3xl font-bold text-primary">
            {t('Patients')}
          </h1>
          <p className="row-meta mt-1 text-sm" aria-live="polite">
            {archivedView && query.trim() === ''
              ? t('{{total}} patient{{plural}} archivé{{plural}}', {
                  total: patients.length,
                  plural: PatientListHelper.pluralSuffix(patients.length),
                })
              : filtersActive
              ? t('{{shown}} patient{{plural}} sur {{total}}', {
                  shown: rows.length,
                  plural: PatientListHelper.pluralSuffix(rows.length),
                  total: patients.length,
                })
              : t('{{total}} patient{{plural}} enregistré{{plural}}', {
                  total: patients.length,
                  plural: PatientListHelper.pluralSuffix(patients.length),
                })}
          </p>
        </div>
        <Button asChild>
          <Link to="/patients/add">
            <UserPlus />
            {t('Nouveau patient')}
          </Link>
        </Button>
      </div>

      <div className="island-shell overflow-hidden rounded-2xl">
        <div
          className="flex flex-col gap-3 border-b p-4 sm:flex-row sm:items-center"
          style={{ borderColor: 'var(--line)' }}
        >
          <div className="relative sm:flex-1">
            <Label htmlFor="patient-search" className="sr-only">
              {t('Rechercher un patient')}
            </Label>
            <Search
              aria-hidden="true"
              className="row-meta pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2"
            />
            <Input
              id="patient-search"
              type="search"
              className="pr-9 pl-9"
              placeholder={t('Nom, prénom ou numéro de dossier')}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {query !== '' && (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={t('Effacer la recherche')}
                className="absolute top-1/2 right-1 -translate-y-1/2"
                onClick={() => setQuery('')}
              >
                <X />
              </Button>
            )}
          </div>
          <Select
            value={reportFilter}
            onValueChange={(value) =>
              onReportFilterChange(PatientListHelper.parseReportFilter(value))
            }
          >
            <SelectTrigger className="sm:w-52" aria-label={t('Filtrer les patients')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t('Tous les patients')}</SelectItem>
              <SelectItem value="with">{t('Avec rapport')}</SelectItem>
              <SelectItem value="without">{t('Sans rapport')}</SelectItem>
              <SelectSeparator />
              <SelectItem value="archived">{t('Patients archivés')}</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <Table>
          <TableCaption className="sr-only">
            {archivedView
              ? t('Patients archivés, avec la date de leur examen et leur rapport.')
              : t('Patients du cabinet, avec la date de leur examen et leur rapport.')}
          </TableCaption>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead scope="col" className="island-kicker py-3 pl-4 whitespace-normal">
                {t('Patient')}
              </TableHead>
              <TableHead scope="col" className="island-kicker py-3 whitespace-normal">
                {t("Date de l'examen")}
              </TableHead>
              <TableHead
                scope="col"
                className="island-kicker hidden py-3 whitespace-normal lg:table-cell"
              >
                {t('Rapport')}
              </TableHead>
              <TableHead scope="col" className="island-kicker py-3 pr-4 text-right whitespace-normal">
                {t('Actions')}
              </TableHead>
            </TableRow>
          </TableHeader>
          {rows.length === 0 && (
            <TableBody>
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={COLUMN_COUNT} className="p-0">
                  <EmptyState
                    state={PatientListHelper.emptyState(
                      patients.length,
                      query,
                      reportFilter,
                    )}
                    onClearFilters={clearFilters}
                    t={t}
                  />
                </TableCell>
              </TableRow>
            </TableBody>
          )}
          {/* One <tbody> per exam-day section: the rowgroup header tells
              assistive tech which section each row belongs to. */}
          {groups.map((group) => (
            <TableBody key={group.section}>
              <TableRow className="patient-section hover:bg-transparent">
                <TableHead
                  scope="rowgroup"
                  colSpan={COLUMN_COUNT}
                  className="island-kicker h-auto py-2 pl-4"
                >
                  {t(SECTION_LABELS[group.section])}
                  <span className="ml-1.5 tabular-nums">· {group.patients.length}</span>
                </TableHead>
              </TableRow>
              {group.patients.map((patient) => (
                <PatientRow
                  key={patient.id}
                  patient={patient}
                  restoring={restoringId === patient.id}
                  onRestore={restore}
                  t={t}
                />
              ))}
            </TableBody>
          ))}
        </Table>
      </div>
    </div>
  )
}

function PatientRow({
  patient,
  restoring,
  onRestore,
  t,
}: {
  patient: PatientWithReportStatus
  restoring: boolean
  onRestore: (patient: PatientWithReportStatus) => void
  t: Translate
}) {
  // Writing, reopening and validating a report are the doctor's actions; the
  // secretary opens the PDF of a validated one. A draft has no PDF to open.
  const canCreateReport = useCan('report.create')
  const canEditDraft = useCan('report.editDraft')
  const chip = PatientListHelper.reportChipState(patient)
  const viewableReportId = PatientListHelper.viewableReportId(patient)
  // An archived file is read-only: its reports can still be opened, but no new
  // one is started from here — the only other action is putting it back.
  const archived = patient.archived_at !== null

  return (
    <TableRow className="patient-row" data-report={REPORT_ROW_STATE[chip]}>
      <TableCell className="py-2.5 pl-4 whitespace-normal">
        <Link
          to="/patients/$patientId"
          params={{ patientId: String(patient.id) }}
          className="row-link py-0.5"
        >
          <span className="row-link__name block text-[0.9375rem] leading-snug font-semibold">
            {PatientListHelper.formatFullName(patient)}
          </span>
          <span className="row-meta mt-0.5 block text-xs">
            {t('{{dob}} · {{age}} ans · {{sex}}', {
              dob: PatientListHelper.formatDate(patient.dob),
              age: PatientListHelper.calculateAge(patient.dob),
              sex: formatSex(patient.sex, t),
            })}
            <span className="ml-2 tabular-nums opacity-70">
              {t('Dossier n° {{id}}', { id: patient.id })}
            </span>
          </span>
        </Link>
        {patient.archived_at !== null && (
          <p className="row-meta mt-0.5 text-xs tabular-nums">
            {t('Archivé le {{date}}', {
              date: PatientListHelper.formatDate(patient.archived_at.slice(0, 10)),
            })}
          </p>
        )}
        <div className="mt-1.5 flex items-center gap-2 lg:hidden">
          <ReportStatusChip state={chip} t={t} />
        </div>
      </TableCell>
      <TableCell className="py-2.5 text-sm tabular-nums">
        {PatientListHelper.formatDate(patient.exam_date)}
      </TableCell>
      <TableCell className="hidden py-2.5 lg:table-cell">
        <ReportStatusChip state={chip} t={t} />
      </TableCell>
      <TableCell className="py-2.5 pr-4 text-right">
        <div className="flex justify-end gap-1">
          {viewableReportId !== null && (
            <Button asChild size="sm" variant="secondary">
              <a
                href={reportService.reportPdfUrl(viewableReportId)}
                target="_blank"
                rel="noreferrer"
                aria-label={t('Voir rapport (nouvel onglet)')}
              >
                <Eye />
                <span className="hidden sm:inline">{t('Voir rapport')}</span>
              </a>
            </Button>
          )}
          {archived ? (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={restoring}
              aria-busy={restoring}
              aria-label={t('Restaurer {{name}}', {
                name: PatientListHelper.formatFullName(patient),
              })}
              onClick={() => onRestore(patient)}
            >
              <ArchiveRestore />
              <span className="hidden sm:inline">{t('Restaurer')}</span>
            </Button>
          ) : chip === 'draft' ? (
            // The draft is the doctor's to finish; the secretary just sees the chip.
            canEditDraft && (
              <Button asChild size="sm" variant="secondary">
                <Link
                  to="/reports/$patientId"
                  params={{ patientId: String(patient.id) }}
                  aria-label={t('Reprendre le brouillon')}
                >
                  <FilePen />
                  <span className="hidden sm:inline">{t('Reprendre le brouillon')}</span>
                </Link>
              </Button>
            )
          ) : chip === 'validated' ? (
            canCreateReport && (
              <Button asChild size="icon-sm" variant="ghost">
                <Link
                  to="/reports/$patientId"
                  params={{ patientId: String(patient.id) }}
                  aria-label={t('Nouveau rapport')}
                  title={t('Nouveau rapport')}
                >
                  <FilePlus />
                </Link>
              </Button>
            )
          ) : (
            canCreateReport && (
              <Button asChild size="sm" variant="secondary">
                <Link
                  to="/reports/$patientId"
                  params={{ patientId: String(patient.id) }}
                  aria-label={t('Nouveau rapport')}
                >
                  <FilePlus />
                  <span className="hidden sm:inline">{t('Nouveau rapport')}</span>
                </Link>
              </Button>
            )
          )}
        </div>
      </TableCell>
    </TableRow>
  )
}

// The rail in the row's left gutter follows the same three states.
const REPORT_ROW_STATE: Record<ReportChipState, string> = {
  none: 'pending',
  draft: 'draft',
  validated: 'ready',
}

const REPORT_CHIP: Record<ReportChipState, { className: string; label: string }> = {
  none: { className: 'status-chip status-chip--pending', label: 'Aucun rapport' },
  draft: { className: 'status-chip status-chip--draft', label: 'Brouillon' },
  validated: { className: 'status-chip status-chip--ready', label: 'Validé' },
}

function ReportStatusChip({ state, t }: { state: ReportChipState; t: Translate }) {
  return (
    <span className={REPORT_CHIP[state].className}>{t(REPORT_CHIP[state].label)}</span>
  )
}

function EmptyState({
  state,
  onClearFilters,
  t,
}: {
  state: PatientListEmptyState
  onClearFilters: () => void
  t: Translate
}) {
  const isEmptyPractice = state === 'no-patients'
  const isEmptyArchive = state === 'no-archived'

  return (
    <div className="flex flex-col items-center gap-3 px-6 py-14 text-center">
      <span className="row-meta" aria-hidden="true">
        {isEmptyPractice ? (
          <UsersRound className="h-7 w-7" />
        ) : isEmptyArchive ? (
          <Archive className="h-7 w-7" />
        ) : (
          <SearchX className="h-7 w-7" />
        )}
      </span>
      <p className="text-base font-semibold">
        {isEmptyPractice
          ? t('Aucun patient enregistré')
          : isEmptyArchive
            ? t('Aucun patient archivé')
            : t('Aucun patient trouvé')}
      </p>
      <p className="row-meta max-w-sm text-sm">
        {isEmptyPractice
          ? t('Créez la première fiche patient pour commencer le suivi du cabinet.')
          : isEmptyArchive
            ? t(
                'Un patient archivé depuis sa fiche apparaît ici. Sa fiche et ses rapports sont conservés et il peut être restauré à tout moment.',
              )
            : t('Aucun patient ne correspond à la recherche ou au filtre en cours.')}
      </p>
      {isEmptyPractice ? (
        <Button asChild size="sm" className="mt-1">
          <Link to="/patients/add">
            <UserPlus />
            {t('Nouveau patient')}
          </Link>
        </Button>
      ) : (
        <Button
          type="button"
          size="sm"
          variant="secondary"
          className="mt-1"
          onClick={onClearFilters}
        >
          <X />
          {isEmptyArchive ? t('Revenir aux patients actifs') : t('Effacer les filtres')}
        </Button>
      )}
    </div>
  )
}
