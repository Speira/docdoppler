import { ExternalLink, TriangleAlert } from 'lucide-react'
import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { SourceTag } from './DerivedValueField'
import { ReportBuilderHelper } from './ReportBuilderHelper'
import { derivedSummary } from './derived'
import { reportService } from '#/services/report-service'
import type { ReportRecord } from '#/services/report-service'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '#/components/ui/alert-dialog'

/**
 * The doctor's explicit validation. It lists every value of the SAVED draft
 * that the software derived, each with its source, then what the PDF takes
 * from outside the report — the patient's identity, the risk factors and the
 * clinic settings, exactly as the server sent them with this draft
 * (`report.pdf_context`, the data its `inputs_digest` covers) — states what
 * validating means, and only then offers the action. Nothing here can be
 * edited: to change a value the doctor goes back to the form.
 *
 * `reviewRequired`: that outside data changed since the doctor last saw this
 * draft (or a validation was just refused for it). The dialog then says so
 * and asks for an explicit confirmation that the up-to-date preview was read.
 *
 * Mount it with a `key` per draft revision so the confirmation starts unticked.
 */
export function ValidateReportDialog({
  report,
  reviewRequired,
  validating,
  onCancel,
  onConfirm,
}: {
  /** The saved draft to validate; null keeps the dialog closed. */
  report: ReportRecord | null
  reviewRequired: boolean
  validating: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  const { t } = useTranslation()
  const reviewedId = useId()
  const [reviewed, setReviewed] = useState(false)
  const rows = report ? derivedSummary(report) : []
  const context = report?.pdf_context ?? null
  const lines = context ? ReportBuilderHelper.contextLines(context) : null
  const blocked = validating || !context || (reviewRequired && !reviewed)

  return (
    <AlertDialog
      open={report !== null}
      onOpenChange={(open) => {
        if (!open && !validating) onCancel()
      }}
    >
      <AlertDialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl">
        <AlertDialogHeader>
          <AlertDialogTitle>{t('Valider le compte rendu ?')}</AlertDialogTitle>
          <AlertDialogDescription>
            {t(
              'Vérifiez les valeurs calculées ou déduites par le logiciel avant de valider. Pour en corriger une, annulez et modifiez-la dans le formulaire.',
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>

        <div className="space-y-4 text-sm">
          <section aria-labelledby="validation-derived-title" className="space-y-2">
            <h3 id="validation-derived-title" className="font-semibold">
              {t('Valeurs calculées ou déduites de ce compte rendu')}
            </h3>
            {rows.length === 0 ? (
              <p className="text-muted-foreground">
                {t('Aucune : ce compte rendu ne contient ni IPS, ni qualification aortique, ni mention de flux.')}
              </p>
            ) : (
              <ul className="divide-y rounded-lg border">
                {rows.map((row) => (
                  <li
                    key={row.key}
                    className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 px-3 py-2"
                  >
                    <div className="min-w-0">
                      <p className="font-medium">{t(row.label)}</p>
                      <p className="text-xs text-muted-foreground">
                        {row.source === 'computed'
                          ? t('Calculé par le logiciel — {{origin}}', { origin: row.origin })
                          : t('Saisi par le médecin (le calcul n’est pas utilisé)')}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-base font-semibold tabular-nums">
                        {row.value ?? t('non imprimé')}
                      </span>
                      <SourceTag source={row.source} />
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-labelledby="validation-fixed-title" className="space-y-2">
            <h3 id="validation-fixed-title" className="font-semibold">
              {t('Données reprises de la fiche du patient et des Paramètres')}
            </h3>
            {reviewRequired && (
              <p
                role="alert"
                className="flex items-start gap-2 rounded-lg border border-amber-500/50 bg-amber-500/10 px-3 py-2.5 font-medium"
              >
                <TriangleAlert aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
                <span>
                  {t(
                    'La fiche du patient, ses antécédents ou les paramètres du cabinet ont été modifiés depuis votre dernière relecture. Les données ci-dessous sont celles en vigueur maintenant : relisez-les, ainsi que l’aperçu PDF, avant de valider.',
                  )}
                </span>
              </p>
            )}
            {lines && context ? (
              <dl className="divide-y rounded-lg border">
                <div className="px-3 py-2">
                  <dt className="text-xs text-muted-foreground">{t('Patient(e)')}</dt>
                  <dd className="font-medium">{lines.identity}</dd>
                </div>
                <div className="px-3 py-2">
                  <dt className="text-xs text-muted-foreground">
                    {t('Bilan vasculaire (antécédents de la fiche patient)')}
                  </dt>
                  <dd className="font-medium">
                    {lines.riskFactors ?? t('Aucun antécédent renseigné.')}
                  </dd>
                </div>
                <div className="px-3 py-2">
                  <dt className="text-xs text-muted-foreground">
                    {t('En-tête (Paramètres du cabinet en vigueur)')}
                  </dt>
                  <dd className="font-medium">
                    {lines.letterhead.length === 0
                      ? t('Non renseigné : en-tête générique.')
                      : lines.letterhead.map((line) => <p key={line}>{line}</p>)}
                  </dd>
                </div>
                <div className="px-3 py-2">
                  <dt className="text-xs text-muted-foreground">
                    {t('Technique (échographe, Paramètres du cabinet en vigueur)')}
                  </dt>
                  <dd className="font-medium">
                    {lines.machine ?? t('Non renseigné : mention générique.')}
                  </dd>
                </div>
                <div className="px-3 py-2">
                  <dt className="text-xs text-muted-foreground">{t('Repères')}</dt>
                  <dd className="font-medium">
                    {context.settings.print_reference_notes === 1
                      ? t('Les « Repères » (valeurs seuils, texte fixe) sont imprimés sous chaque région renseignée.')
                      : t('Les « Repères » ne sont pas imprimés (désactivés dans les Paramètres).')}
                  </dd>
                </div>
              </dl>
            ) : (
              <p role="alert" className="text-destructive">
                {t(
                  'Les données de la fiche du patient et des Paramètres n’ont pas pu être chargées : rechargez la page avant de valider.',
                )}
              </p>
            )}
            <p className="text-xs text-muted-foreground">
              {t('L’unité « mm » est ajoutée au diamètre aortique saisi sans unité.')}{' '}
              {t(
                'Si ces données sont modifiées par un autre poste avant votre validation, celle-ci sera refusée et vous devrez relire le compte rendu.',
              )}
            </p>
            {report && (
              <p className="pt-1">
                <a
                  href={reportService.draftPdfUrl(report.id)}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 font-medium"
                >
                  <ExternalLink aria-hidden="true" className="h-3.5 w-3.5" />
                  {t('Relire l’aperçu PDF du brouillon (nouvel onglet)')}
                </a>
              </p>
            )}
          </section>

          {reviewRequired && (
            <label
              htmlFor={reviewedId}
              className="flex items-start gap-2 rounded-lg border px-3 py-2.5 font-medium"
            >
              <input
                id={reviewedId}
                type="checkbox"
                className="mt-1"
                checked={reviewed}
                disabled={validating}
                onChange={(event) => setReviewed(event.target.checked)}
              />
              <span>
                {t(
                  'J’ai relu les données à jour ci-dessus et l’aperçu PDF du brouillon.',
                )}
              </span>
            </label>
          )}

          <p className="rounded-lg border border-primary/30 bg-primary/5 px-3 py-2.5 font-medium">
            {t(
              'En validant, je confirme avoir vérifié l’ensemble du contenu de ce compte rendu, y compris les valeurs calculées ci-dessus. Le PDF est alors établi et conservé tel quel ; le compte rendu validé ne peut plus être modifié.',
            )}
          </p>
        </div>

        <AlertDialogFooter>
          <AlertDialogCancel disabled={validating}>{t('Annuler')}</AlertDialogCancel>
          <AlertDialogAction
            disabled={blocked}
            onClick={(event) => {
              // Keep the dialog open until the server has answered.
              event.preventDefault()
              onConfirm()
            }}
          >
            {validating ? t('Validation…') : t('Valider le compte rendu')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
