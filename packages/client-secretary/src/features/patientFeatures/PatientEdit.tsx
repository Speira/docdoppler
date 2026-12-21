import { Link, useNavigate } from '@tanstack/react-router'
import {
  Archive,
  ArchiveRestore,
  ChevronDown,
  Eye,
  FilePen,
  FilePlus,
  FileText,
  LoaderCircle,
} from 'lucide-react'
import { Suspense, use, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { PatientEditHelper } from './PatientEditHelper'
import { PatientEditorFrame } from './PatientEditorFrame'
import { PatientListHelper } from './PatientListHelper'
import { usePatientForm } from './usePatientForm'
import { usePatientUnsavedGuard } from './usePatientUnsavedGuard'
import type { LoadedPatient } from './PatientEditHelper'
import { useCan } from '#/features/authFeatures/useSession'
import { formatUtcTimestampFR } from '#/lib/date'
import { apiErrorMessage } from '#/services/patient-service'
import {
  reportApiErrorMessage,
  reportService,
} from '#/services/report-service'
import type { ReportPage } from '#/services/report-service'
import { formatSex } from '#/lib/sex'
import { Button } from '#/components/ui/button'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '#/components/ui/alert-dialog'

type Translate = ReturnType<typeof useTranslation>['t']

export function PatientEdit({
  id,
  loadedPatientPromise,
  reportsPromise,
}: {
  id: number
  loadedPatientPromise: Promise<LoadedPatient>
  reportsPromise: Promise<ReportPage>
}) {
  return (
    <Suspense fallback={<PatientEditSkeleton />}>
      <PatientEditForm
        id={id}
        loadedPatientPromise={loadedPatientPromise}
        reportsPromise={reportsPromise}
      />
    </Suspense>
  )
}

function PatientEditSkeleton() {
  return (
    <div className="page-wrap space-y-6 py-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="h-3 w-24 animate-pulse rounded-md bg-secondary" />
          <div className="mt-2 h-9 w-64 animate-pulse rounded-md bg-secondary" />
          <div className="mt-2 h-4 w-72 animate-pulse rounded-md bg-secondary" />
        </div>
        <div className="h-9 w-40 animate-pulse rounded-md bg-secondary" />
      </div>
      <div className="h-28 animate-pulse rounded-2xl bg-secondary" />
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="h-96 animate-pulse rounded-2xl bg-secondary" />
        <div className="h-96 animate-pulse rounded-2xl bg-secondary" />
      </div>
    </div>
  )
}

function PatientEditForm({
  id,
  loadedPatientPromise,
  reportsPromise,
}: {
  id: number
  loadedPatientPromise: Promise<LoadedPatient>
  reportsPromise: Promise<ReportPage>
}) {
  const loaded = use(loadedPatientPromise)
  const reportPage = use(reportsPromise)
  const { t } = useTranslation()
  const navigate = useNavigate()
  const [baseline, setBaseline] = useState(loaded.values)
  // Local once loaded: restoring flips the file back to editable in place,
  // without reloading the route (and blanking the screen) for one flag.
  const [archivedAt, setArchivedAt] = useState(loaded.archivedAt)
  const [changingArchiveState, setChangingArchiveState] = useState(false)
  // Set just before a deliberate departure (after archiving) so the
  // unsaved-changes guard doesn't challenge it.
  const bypassUnsavedGuard = useRef(false)
  const patientName = PatientListHelper.formatFullName(baseline)

  const form = usePatientForm(baseline, async (values) => {
    try {
      await PatientEditHelper.updatePatient(id, values)
      setBaseline(values)
      form.reset(values)
      toast.success(
        PatientListHelper.formatFullName({
          first_name: values.first_name.trim(),
          last_name: values.last_name.trim(),
        }),
        { description: t('Patient mis à jour') },
      )
    } catch (error) {
      toast.error(t('Échec de la mise à jour'), {
        description: t(apiErrorMessage(error)),
      })
    }
  })

  const guard = usePatientUnsavedGuard(form, bypassUnsavedGuard)

  const handleArchive = async () => {
    setChangingArchiveState(true)
    try {
      await PatientEditHelper.archivePatient(id)
      toast.success(patientName, {
        description: t('Patient archivé — sa fiche et ses rapports sont conservés'),
      })
      bypassUnsavedGuard.current = true
      navigate({ to: '/patients' })
    } catch (error) {
      toast.error(t("Échec de l'archivage"), {
        description: t(apiErrorMessage(error)),
      })
      setChangingArchiveState(false)
    }
  }

  const handleRestore = async () => {
    setChangingArchiveState(true)
    try {
      await PatientEditHelper.restorePatient(id)
      setArchivedAt(null)
      toast.success(patientName, { description: t('Patient restauré') })
    } catch (error) {
      toast.error(t('Échec de la restauration'), {
        description: t(apiErrorMessage(error)),
      })
    } finally {
      setChangingArchiveState(false)
    }
  }

  const archived = archivedAt !== null

  return (
    <PatientEditorFrame
      form={form}
      guard={guard}
      eyebrow={t('Fiche patient')}
      // The saved name, not the live field value: the page title should not
      // rewrite itself letter by letter while the name is being corrected.
      title={patientName}
      titleBadge={
        archived ? (
          <span className="status-chip status-chip--archived">{t('Archivé')}</span>
        ) : undefined
      }
      subtitle={
        <>
          {t('Dossier n° {{id}}', { id })}
          {' · '}
          {t('{{dob}} · {{age}} ans · {{sex}}', {
            dob: PatientListHelper.formatDate(baseline.dob),
            age: PatientListHelper.calculateAge(baseline.dob),
            sex: formatSex(baseline.sex, t),
          })}
        </>
      }
      afterForm={
        <ReportHistory
          patientId={id}
          initialPage={reportPage}
          archived={archived}
          t={t}
        />
      }
      secondaryAction={
        <ArchivePatientButton
          patientName={patientName}
          reportCount={reportPage.total}
          archiving={changingArchiveState}
          onArchive={handleArchive}
          t={t}
        />
      }
      readOnly={
        archivedAt !== null
          ? {
              notice: (
                <>
                  <Archive aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
                  <p role="status">
                    {t(
                      'Patient archivé le {{date}}. La fiche est en lecture seule et ses rapports restent consultables ; restaurez le patient pour la modifier ou rédiger un nouveau rapport.',
                      { date: PatientEditHelper.formatReportDate(archivedAt) },
                    )}
                  </p>
                </>
              ),
              action: (
                <Button
                  type="button"
                  disabled={changingArchiveState}
                  aria-busy={changingArchiveState}
                  onClick={handleRestore}
                >
                  <ArchiveRestore />
                  {t('Restaurer le patient')}
                </Button>
              ),
            }
          : undefined
      }
      discard={{
        onConfirm: () => form.reset(baseline),
        title: t('Annuler les modifications ?'),
        description: t(
          'Les champs seront réinitialisés à leur dernière valeur enregistrée.',
        ),
        cancelLabel: t('Continuer la saisie'),
        confirmLabel: t('Réinitialiser'),
      }}
      leave={{
        title: t('Quitter sans enregistrer ?'),
        description: t(
          'Ces modifications seront perdues si vous quittez cette fiche sans enregistrer.',
        ),
        cancelLabel: t('Rester sur la page'),
        confirmLabel: t('Quitter sans enregistrer'),
      }}
    />
  )
}

/**
 * Archiving replaces deletion (2026-12-21): nothing is destroyed. The patient
 * leaves the working list and the scanner's worklist, the file becomes
 * read-only, and every report stays readable — the confirmation says so in as
 * many words, because the panel below this bar lists those reports and the
 * button used to delete them. It is not styled as a destructive action for
 * the same reason: it is reversible from the archived patients list.
 */
function ArchivePatientButton({
  patientName,
  reportCount,
  archiving,
  onArchive,
  t,
}: {
  patientName: string
  reportCount: number
  archiving: boolean
  onArchive: () => void
  t: Translate
}) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button type="button" variant="ghost" disabled={archiving}>
          <Archive />
          {t('Archiver le patient')}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {t('Archiver le patient {{name}} ?', { name: patientName })}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {reportCount === 0
              ? t(
                  "Rien n'est supprimé : la fiche et ses antécédents sont conservés. Le patient quitte la liste des patients et la liste de travail de l'échographe, et sa fiche passe en lecture seule. Vous pourrez le restaurer à tout moment depuis les patients archivés.",
                )
              : t(
                  "Rien n'est supprimé : la fiche, ses antécédents et ses {{total}} rapport{{plural}} sont conservés et restent consultables. Le patient quitte la liste des patients et la liste de travail de l'échographe, et sa fiche passe en lecture seule. Vous pourrez le restaurer à tout moment depuis les patients archivés.",
                  {
                    total: reportCount,
                    plural: PatientListHelper.pluralSuffix(reportCount),
                  },
                )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('Annuler')}</AlertDialogCancel>
          <AlertDialogAction disabled={archiving} onClick={onArchive}>
            <Archive />
            {t('Archiver le patient')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

function ReportHistory({
  patientId,
  initialPage,
  archived,
  t,
}: {
  patientId: number
  initialPage: ReportPage
  /** An archived file takes no new report; the existing ones stay listed. */
  archived: boolean
  t: Translate
}) {
  const [reports, setReports] = useState(initialPage.items)
  const [total, setTotal] = useState(initialPage.total)
  const [loadingMore, setLoadingMore] = useState(false)
  // A second guard next to `disabled`: a double-click can fire twice before
  // React has re-rendered the button as disabled.
  const inFlight = useRef(false)
  // Fixed at mount, so the live region below stays mounted after the last
  // page loads and can still announce the final count.
  const [initialCount] = useState(initialPage.items.length)

  // Only the doctor writes a report; the history itself is open to both roles.
  const canCreateReport = useCan('report.create')
  const canEditDraft = useCan('report.editDraft')
  // One draft per patient: while there is one, "new report" reopens it.
  const hasDraft = reports.some((report) => report.status === 'draft')
  const hasMore = PatientEditHelper.hasMoreReports(reports.length, total)
  const showPager = total > initialCount

  const loadMore = async () => {
    if (inFlight.current) return
    inFlight.current = true
    setLoadingMore(true)
    try {
      const page = await PatientEditHelper.loadMoreReports(patientId, reports.length)
      setReports((loaded) => PatientEditHelper.appendReports(loaded, page.items))
      setTotal(page.total)
    } catch (error) {
      toast.error(t('Échec du chargement des rapports'), {
        description: t(reportApiErrorMessage(error)),
      })
    } finally {
      inFlight.current = false
      setLoadingMore(false)
    }
  }

  return (
    <section
      aria-labelledby="patient-reports-title"
      className="island-shell overflow-hidden rounded-2xl"
    >
      <div
        className="flex flex-wrap items-center justify-between gap-3 border-b p-4"
        style={{ borderColor: 'var(--line)' }}
      >
        <div>
          <h2 id="patient-reports-title" className="island-kicker">
            {t('Historique des rapports')}
          </h2>
          <p className="row-meta mt-1 text-sm">
            {total === 0
              ? t('Aucun rapport pour ce patient.')
              : t('{{total}} rapport{{plural}} enregistré{{plural}}', {
                  total,
                  plural: PatientListHelper.pluralSuffix(total),
                })}
          </p>
        </div>
        {!archived && canCreateReport && (
          <Button asChild size="sm" variant="secondary">
            <Link
              to="/reports/$patientId"
              params={{ patientId: String(patientId) }}
            >
              {hasDraft ? <FilePen /> : <FilePlus />}
              {hasDraft ? t('Reprendre le brouillon') : t('Nouveau rapport')}
            </Link>
          </Button>
        )}
      </div>

      {reports.length === 0 ? (
        <p className="row-meta flex items-center gap-2 px-4 py-6 text-sm">
          <FileText aria-hidden="true" className="h-4 w-4" />
          {archived
            ? t("Aucun compte rendu n'a été rédigé pour ce patient.")
            : t('Le premier compte rendu apparaîtra ici une fois rédigé.')}
        </p>
      ) : (
        <ul>
          {reports.map((report) => (
            <li
              key={report.id}
              className="report-row flex flex-wrap items-center justify-between gap-3 px-4 py-2.5"
            >
              <div>
                <p className="flex flex-wrap items-center gap-2 text-sm font-semibold tabular-nums">
                  {t('Examen du {{date}}', {
                    date: PatientListHelper.formatDate(report.exam_date),
                  })}
                  <span
                    className={
                      report.status === 'validated'
                        ? 'status-chip status-chip--ready'
                        : 'status-chip status-chip--draft'
                    }
                  >
                    {report.status === 'validated' ? t('Validé') : t('Brouillon')}
                  </span>
                </p>
                <p className="row-meta text-xs tabular-nums">
                  {report.status === 'validated' && report.validated_at
                    ? t('Validé le {{date}} par {{name}}', {
                        date: formatUtcTimestampFR(report.validated_at),
                        name: report.validated_by_name ?? '—',
                      })
                    : t('Rédigé le {{date}} — en attente de validation par le médecin', {
                        date: PatientEditHelper.formatReportDate(report.created_at),
                      })}
                </p>
              </div>
              {report.status === 'validated' ? (
                <Button asChild size="sm" variant="secondary">
                  <a
                    href={reportService.reportPdfUrl(report.id)}
                    target="_blank"
                    rel="noreferrer"
                    aria-label={t('Voir le rapport (nouvel onglet)')}
                  >
                    <Eye />
                    {t('Voir le rapport')}
                  </a>
                </Button>
              ) : (
                // A draft has no PDF. The doctor reopens it (unless the file
                // is archived, which freezes it); the secretary only sees it.
                canEditDraft &&
                !archived && (
                  <Button asChild size="sm" variant="secondary">
                    <Link
                      to="/reports/$patientId"
                      params={{ patientId: String(patientId) }}
                    >
                      <FilePen />
                      {t('Reprendre le brouillon')}
                    </Link>
                  </Button>
                )
              )}
            </li>
          ))}
        </ul>
      )}

      {showPager && (
        <div
          className="flex flex-wrap items-center justify-between gap-3 border-t p-3"
          style={{ borderColor: 'var(--line)' }}
        >
          <p className="row-meta text-xs" role="status" aria-live="polite">
            {t('{{shown}} rapport{{plural}} affiché{{plural}} sur {{total}}', {
              shown: reports.length,
              plural: PatientListHelper.pluralSuffix(reports.length),
              total,
            })}
          </p>
          {hasMore && (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={loadMore}
              disabled={loadingMore}
              aria-busy={loadingMore}
            >
              {loadingMore ? (
                <>
                  <LoaderCircle className="animate-spin" />
                  {t('Chargement des rapports…')}
                </>
              ) : (
                <>
                  <ChevronDown />
                  {t('Voir plus de rapports ({{remaining}} restants)', {
                    remaining: PatientEditHelper.remainingReportCount(
                      reports.length,
                      total,
                    ),
                  })}
                </>
              )}
            </Button>
          )}
        </div>
      )}
    </section>
  )
}
