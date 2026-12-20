import { Link } from '@tanstack/react-router'
import { ArrowLeft, Save } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'

import { PatientForm } from './PatientForm'
import { UnsavedChangesDialog } from './UnsavedChangesDialog'
import type { PatientEditorDialogCopy } from './types'
import type { PatientFormApi } from './usePatientForm'
import type { PatientUnsavedGuard } from './usePatientUnsavedGuard'
import { Button } from '#/components/ui/button'

/**
 * Everything the create and edit screens share: the page header, the form
 * itself, the action bar and both confirmation dialogs. The two screens differ
 * only in their copy, in what they do on submit, and in the extras they slot
 * in (`afterForm` carries the report history, `secondaryAction` the archive
 * button, `readOnly` the archived state) — so those are the only props, and
 * the chrome cannot drift apart between them again.
 *
 * Order is header → form → action bar → `afterForm`. Archiving lives *in* the
 * action bar rather than in a strip of its own further down: placed after the
 * report history it would read as though it acted on the reports, when it
 * acts on the file being edited (and keeps every report).
 *
 * Within the bar that action is pinned far left, away from Enregistrer, but
 * rendered last in the DOM so keyboard focus reaches it only after both
 * everyday actions — tabbing out of the last field must not land on it.
 *
 * `readOnly` (an archived patient): every field is disabled through one
 * native `<fieldset disabled>`, and the bar shows `readOnly.notice` and
 * `readOnly.action` instead of Annuler / Enregistrer. The API refuses edits
 * to an archived patient anyway; this makes the screen say so up front.
 */
export function PatientEditorFrame({
  form,
  eyebrow,
  title,
  subtitle,
  guard,
  discard,
  leave,
  afterForm,
  secondaryAction,
  titleBadge,
  readOnly,
}: {
  form: PatientFormApi
  eyebrow: string
  title: string
  subtitle: React.ReactNode
  guard: PatientUnsavedGuard
  discard: PatientEditorDialogCopy & { onConfirm: () => void }
  leave: PatientEditorDialogCopy
  afterForm?: React.ReactNode
  secondaryAction?: React.ReactNode
  /** Shown beside the title — the "Archivé" state chip. */
  titleBadge?: React.ReactNode
  readOnly?: { notice: React.ReactNode; action: React.ReactNode }
}) {
  const { t } = useTranslation()
  // The "reset the form" confirmation is pure chrome, so the frame owns it;
  // the screens only supply the copy and what resetting means for them.
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const actionsLabel = t('Actions sur la fiche patient')

  return (
    <div className="page-wrap space-y-6 py-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="island-kicker">{eyebrow}</p>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
            <h1 className="display-title text-3xl font-bold text-primary">
              {title}
            </h1>
            {titleBadge}
          </div>
          <p className="row-meta mt-1 text-sm">{subtitle}</p>
        </div>
        <Button asChild variant="outline">
          <Link to="/patients">
            <ArrowLeft />
            {t('Retour à la liste')}
          </Link>
        </Button>
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault()
          e.stopPropagation()
          if (readOnly) return
          form.handleSubmit()
        }}
      >
        {/* A disabled fieldset disables every control inside it natively,
            Radix radios and checkboxes included (they render as buttons). */}
        <fieldset disabled={readOnly !== undefined} className="min-w-0">
          <PatientForm form={form} />
        </fieldset>

        {readOnly ? (
          <div
            role="group"
            aria-label={actionsLabel}
            className="form-actionbar island-shell mt-6 flex flex-wrap items-center justify-between gap-3 rounded-2xl p-3"
          >
            <div className="row-meta flex min-w-0 flex-1 basis-64 items-start gap-2 pl-1 text-sm">
              {readOnly.notice}
            </div>
            {readOnly.action}
          </div>
        ) : (
          <div
            role="group"
            aria-label={actionsLabel}
            className="form-actionbar island-shell mt-6 flex flex-wrap items-center justify-end gap-3 rounded-2xl p-3"
          >
            {/* `isValid`, not `canSubmit`: TanStack Form also drives `canSubmit`
              false for the entire in-flight `isSubmitting` window (its own
              double-submit guard), so keying this message off it flashed
              "Complétez les champs requis" on every successful save while the
              request was pending, even with perfectly valid data. `isValid`
              reflects only the field values, so it stays true through a
              submit — the message now only fires for genuinely incomplete or
              invalid fields, which is the only case it's meant to describe. */}
            <form.Subscribe
              selector={(state) => [state.isValid, state.isDirty] as const}
            >
              {([isValid, isDirty]) =>
                !isValid && isDirty ? (
                  <p className="text-sm text-destructive" role="status">
                    {t('Complétez les champs requis pour enregistrer.')}
                  </p>
                ) : null
              }
            </form.Subscribe>
            <div className="flex gap-2">
              <form.Subscribe selector={(state) => state.isDirty}>
                {(isDirty) => (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={!isDirty}
                    onClick={() => setConfirmDiscard(true)}
                  >
                    {t('Annuler')}
                  </Button>
                )}
              </form.Subscribe>
              <form.Subscribe
                selector={(state) =>
                  [state.canSubmit, state.isSubmitting, state.isDirty] as const
                }
              >
                {([canSubmit, isSubmitting, isDirty]) => (
                  <Button type="submit" disabled={!canSubmit || !isDirty}>
                    <Save />
                    {isSubmitting ? t('Enregistrement…') : t('Enregistrer')}
                  </Button>
                )}
              </form.Subscribe>
            </div>
            {/* Last in the DOM, first on screen: `order-first` keeps it visually
              separated from Enregistrer while `mr-auto` holds the gap open. */}
            {secondaryAction && (
              <div className="order-first mr-auto">{secondaryAction}</div>
            )}
          </div>
        )}
      </form>

      {afterForm}

      <UnsavedChangesDialog
        open={confirmDiscard}
        onOpenChange={setConfirmDiscard}
        onConfirm={() => {
          discard.onConfirm()
          setConfirmDiscard(false)
        }}
        title={discard.title}
        description={discard.description}
        cancelLabel={discard.cancelLabel}
        confirmLabel={discard.confirmLabel}
      />
      <UnsavedChangesDialog
        open={guard.status === 'blocked'}
        onOpenChange={(open) => {
          if (!open) guard.reset?.()
        }}
        onConfirm={() => guard.proceed?.()}
        title={leave.title}
        description={leave.description}
        cancelLabel={leave.cancelLabel}
        confirmLabel={leave.confirmLabel}
      />
    </div>
  )
}
