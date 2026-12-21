import { ExternalLink } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { SourceTag } from './DerivedValueField'
import { derivedSummary } from './derived'
import type { DerivationSwitches } from './types'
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
 * that the software derived, each with its source, states what validating
 * means, and only then offers the action. Nothing here can be edited: to
 * change a value the doctor goes back to the form.
 */
export function ValidateReportDialog({
  report,
  switches,
  riskFactorLine,
  validating,
  onCancel,
  onConfirm,
}: {
  /** The saved draft to validate; null keeps the dialog closed. */
  report: ReportRecord | null
  switches: DerivationSwitches
  /** The "Bilan vasculaire" line as the patient file gives it today. */
  riskFactorLine: string
  validating: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  const { t } = useTranslation()
  const rows = report ? derivedSummary(report) : []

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

          <section aria-labelledby="validation-fixed-title" className="space-y-1">
            <h3 id="validation-fixed-title" className="font-semibold">
              {t('Mentions ajoutées automatiquement')}
            </h3>
            <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
              <li>
                {t('Bilan vasculaire (fiche patient) : {{line}}', { line: riskFactorLine })}
              </li>
              <li>
                {switches.printReferenceNotes
                  ? t('Les « Repères » (valeurs seuils, texte fixe) sont imprimés sous chaque région renseignée.')
                  : t('Les « Repères » ne sont pas imprimés (désactivés dans les Paramètres).')}
              </li>
              <li>
                {t('En-tête, paragraphe Technique et unité « mm » du diamètre aortique : selon les Paramètres du cabinet.')}
              </li>
            </ul>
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

          <p className="rounded-lg border border-primary/30 bg-primary/5 px-3 py-2.5 font-medium">
            {t(
              'En validant, je confirme avoir vérifié l’ensemble du contenu de ce compte rendu, y compris les valeurs calculées ci-dessus. Le PDF est alors établi et conservé tel quel ; le compte rendu validé ne peut plus être modifié.',
            )}
          </p>
        </div>

        <AlertDialogFooter>
          <AlertDialogCancel disabled={validating}>{t('Annuler')}</AlertDialogCancel>
          <AlertDialogAction
            disabled={validating}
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
