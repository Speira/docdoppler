import { Calculator, PencilLine, RotateCcw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { DERIVED_LABEL_MAX_LENGTH } from '@speira-docdoppler/shared-labels'

import { differsFromProposal } from './derived'
import type { ReportBuilderFormApi } from './useReportBuilderForm'
import type { DerivedEnteredKey, DerivedSourceKey } from './types'
import { cn } from '#/lib/utils'
import { Button } from '#/components/ui/button'
import { Input } from '#/components/ui/input'
import { Label } from '#/components/ui/label'

function fieldErrorMessage(errors: unknown[]): string {
  return errors
    .map((error) =>
      typeof error === 'string' ? error : (error as { message: string }).message,
    )
    .join(', ')
}

/** The small tag that says where the value on screen comes from. */
export function SourceTag({ source }: { source: 'computed' | 'entered' }) {
  const { t } = useTranslation()
  return (
    <span
      className={cn(
        'source-tag',
        source === 'computed' ? 'source-tag--computed' : 'source-tag--entered',
      )}
    >
      {source === 'computed' ? (
        <Calculator aria-hidden="true" />
      ) : (
        <PencilLine aria-hidden="true" />
      )}
      {source === 'computed' ? t('calculé') : t('saisi')}
    </span>
  )
}

/**
 * One derived value of the report (an IPS, the aorta band, a Flux clause),
 * shown BEFORE saving and open to the doctor's correction.
 *
 * - `calculé`: the software's live proposal, read-only, with "Modifier".
 * - `saisi`: the doctor's own value in an input (empty = nothing printed).
 *   It is never recomputed; when the calculation gives something else, the
 *   field says so and offers "Reprendre le calcul".
 *
 * `proposal` is the value the calculation gives right now (already formatted),
 * or null when there is none — inputs missing, or the proposal switched off
 * in the clinic settings (`proposalsEnabled` false).
 */
export function DerivedValueField({
  form,
  sourceName,
  enteredName,
  label,
  proposal,
  proposalsEnabled = true,
  numeric = false,
  suggestions,
  className,
  labelClassName,
}: {
  form: ReportBuilderFormApi
  sourceName: DerivedSourceKey
  enteredName: DerivedEnteredKey
  /** Full, unambiguous wording — also the input's accessible name. */
  label: string
  proposal: string | null
  proposalsEnabled?: boolean
  numeric?: boolean
  suggestions?: ReadonlyArray<string>
  className?: string
  labelClassName?: string
}) {
  const { t } = useTranslation()
  const listId = suggestions ? `${enteredName}-suggestions` : undefined

  return (
    <form.Field name={sourceName}>
      {(source) => (
        <form.Field name={enteredName}>
          {(entered) => {
            const isEntered = source.state.value === 'entered'
            const differs = differsFromProposal(entered.state.value, proposal, numeric)
            return (
              <div className={cn('grid content-start gap-1.5', className)}>
                <Label
                  htmlFor={isEntered ? entered.name : undefined}
                  className={labelClassName}
                >
                  {label}
                </Label>
                {isEntered ? (
                  <>
                    <div className="flex flex-wrap items-center gap-2">
                      <Input
                        id={entered.name}
                        name={entered.name}
                        type={numeric ? 'number' : 'text'}
                        step={numeric ? 'any' : undefined}
                        list={listId}
                        maxLength={numeric ? undefined : DERIVED_LABEL_MAX_LENGTH}
                        className="min-w-0 flex-1 basis-24"
                        value={entered.state.value}
                        onBlur={entered.handleBlur}
                        onChange={(e) => entered.handleChange(e.target.value)}
                        aria-invalid={!entered.state.meta.isValid}
                        aria-describedby={`${entered.name}-status`}
                      />
                      <SourceTag source="entered" />
                    </div>
                    {suggestions && (
                      <datalist id={listId}>
                        {suggestions.map((suggestion) => (
                          <option key={suggestion} value={suggestion} />
                        ))}
                      </datalist>
                    )}
                    {!entered.state.meta.isValid && (
                      <p className="text-sm text-destructive">
                        {fieldErrorMessage(entered.state.meta.errors)}
                      </p>
                    )}
                    <div
                      id={`${entered.name}-status`}
                      className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs"
                    >
                      {entered.state.value.trim() === '' && (
                        <span className="text-muted-foreground">
                          {t('Champ vide : rien ne sera imprimé.')}
                        </span>
                      )}
                      {proposal !== null && differs && (
                        <span className="text-amber-700 dark:text-amber-500">
                          {t('Valeur calculée : {{value}} — différente de votre saisie.', {
                            value: proposal,
                          })}
                        </span>
                      )}
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="h-7 px-2 text-xs"
                        onClick={() => {
                          source.handleChange('computed')
                          entered.handleChange('')
                        }}
                      >
                        <RotateCcw />
                        {proposal !== null
                          ? t('Reprendre le calcul')
                          : t('Annuler ma saisie')}
                      </Button>
                    </div>
                  </>
                ) : (
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="text-base font-semibold tabular-nums">
                      {proposal ?? '—'}
                    </span>
                    {proposal !== null ? (
                      <SourceTag source="computed" />
                    ) : (
                      <span className="text-xs text-muted-foreground">
                        {proposalsEnabled
                          ? t('rien à proposer')
                          : t('proposition désactivée (Paramètres)')}
                      </span>
                    )}
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-7 px-2 text-xs"
                      aria-label={t('Modifier : {{label}}', { label })}
                      onClick={() => {
                        // Start from the proposal, so a small correction is a small edit.
                        entered.handleChange(proposal ?? '')
                        source.handleChange('entered')
                      }}
                    >
                      <PencilLine />
                      {proposal !== null ? t('Modifier') : t('Saisir')}
                    </Button>
                  </div>
                )}
              </div>
            )
          }}
        </form.Field>
      )}
    </form.Field>
  )
}
