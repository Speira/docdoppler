import { Link } from '@tanstack/react-router'
import {
  Archive,
  ArrowLeft,
  BadgeCheck,
  ExternalLink,
  Eye,
  FileCheck,
  RefreshCw,
  Save,
  TriangleAlert,
} from 'lucide-react'
import { Fragment, Suspense, use, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ReactNode } from 'react'
import { toast } from 'sonner'
import {
  RISK_FACTOR_KEYS,
  RISK_FACTOR_LABELS,
  REPORT_SECTION_LABELS,
  REPORT_FIELD_LABELS,
  MI_ARTERY_KEYS,
  MI_ARTERY_LABELS,
  MI_SIDES,
  MI_SIDE_LABELS,
  SPECTRE_OPTIONS,
  AORTE_BAND_LABELS,
} from '@speira-docdoppler/shared-labels'
import type { MiArteryKey, MiSide } from '@speira-docdoppler/shared-labels'

import { DerivedValueField } from './DerivedValueField'
import { ReportBuilderHelper } from './ReportBuilderHelper'
import { ValidateReportDialog } from './ValidateReportDialog'
import { proposedAorteBand, proposedFlux, switchesFrom } from './derived'
import { computeIpsPreview, isPressureOutOfRange } from './ips'
import { useReportBuilderForm } from './useReportBuilderForm'
import { useReportUnsavedGuard } from './useReportUnsavedGuard'
import {
  arteryFluxEnteredKey,
  arteryFluxSourceKey,
  arterySpectreKey,
  arteryVsmKey,
} from './types'
import type { ReportBuilderFormApi } from './useReportBuilderForm'
import type { ReportBuilderTextFieldName } from './types'
import { RestrictedNotice } from '#/features/authFeatures/RestrictedNotice'
import { useCan } from '#/features/authFeatures/useSession'
import { UnsavedChangesDialog } from '#/features/patientFeatures/UnsavedChangesDialog'
import { reportApiErrorMessage, reportService } from '#/services/report-service'
import type { ReportRecord } from '#/services/report-service'
import type { PatientWithRiskFactors } from '#/services/patient-service'
import type { ClinicSettingsRecord } from '#/services/settings-service'
import { formatDateFR, formatUtcTimestampFR } from '#/lib/date'
import { formatSex } from '#/lib/sex'
import { cn } from '#/lib/utils'
import { Button } from '#/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '#/components/ui/card'
import { Input } from '#/components/ui/input'
import { Label } from '#/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '#/components/ui/select'
import { Textarea } from '#/components/ui/textarea'

// A field label is either a single French string or the parts of a composite
// one ("Artère poplitée — Gauche — Spectre"): in the membres inférieurs matrix
// the artery name and the side live in the table headers, so each control
// carries the full, unambiguous wording in a visually-hidden <Label>.
type FieldLabel = string | Array<string>

function useFieldLabel(label: FieldLabel): string {
  const { t } = useTranslation()
  return Array.isArray(label)
    ? label.map((part) => t(part)).join(' — ')
    : t(label)
}

function fieldErrorMessage(errors: unknown[]): string {
  return errors
    .map((error) =>
      typeof error === 'string'
        ? error
        : (error as { message: string }).message,
    )
    .join(', ')
}

export function ReportBuilder({
  patientId,
  patientPromise,
  settingsPromise,
  draftPromise,
}: {
  patientId: number
  patientPromise: Promise<PatientWithRiskFactors>
  settingsPromise: Promise<ClinicSettingsRecord>
  /** The patient's draft to reopen; resolves to null to start a new report. */
  draftPromise: Promise<ReportRecord | null>
}) {
  return (
    <Suspense fallback={<ReportBuilderSkeleton />}>
      <ReportBuilderGate
        patientId={patientId}
        patientPromise={patientPromise}
        settingsPromise={settingsPromise}
        draftPromise={draftPromise}
      />
    </Suspense>
  )
}

/**
 * An archived patient takes no new report (the API answers PATIENT_ARCHIVED),
 * so the builder is not offered at all: better a clear way back to the file
 * than a long form whose submit is bound to fail. The links to this screen
 * are hidden for archived patients; this covers a bookmarked or typed URL.
 */
function ReportBuilderGate({
  patientId,
  patientPromise,
  settingsPromise,
  draftPromise,
}: {
  patientId: number
  patientPromise: Promise<PatientWithRiskFactors>
  settingsPromise: Promise<ClinicSettingsRecord>
  /** The patient's draft to reopen; resolves to null to start a new report. */
  draftPromise: Promise<ReportRecord | null>
}) {
  const patient = use(patientPromise)
  const { t } = useTranslation()
  const canCreateReport = useCan('report.create')

  // Same idea for a role that may not write reports (the API answers 403
  // FORBIDDEN): the links here are hidden for the secretary, this covers a
  // typed or bookmarked URL.
  if (!canCreateReport) {
    return (
      <RestrictedNotice
        title={t('Rédaction réservée au médecin')}
        description={t(
          'Votre profil permet de consulter les comptes rendus existants depuis la fiche du patient, pas d’en rédiger un nouveau.',
        )}
      />
    )
  }

  if (ReportBuilderHelper.isArchived(patient)) {
    return (
      <div className="page-wrap py-16">
        <div className="island-shell mx-auto flex max-w-md flex-col items-center gap-3 rounded-2xl px-6 py-12 text-center">
          <span className="row-meta" aria-hidden="true">
            <Archive className="h-7 w-7" />
          </span>
          <h1 className="display-title text-xl font-bold">
            {t('Patient archivé')}
          </h1>
          <p className="row-meta max-w-sm text-sm">
            {t(
              '{{name}} est archivé : aucun nouveau rapport ne peut être rédigé. Ses rapports existants restent consultables depuis sa fiche, où il peut aussi être restauré.',
              {
                name: `${patient.last_name.toUpperCase()} ${patient.first_name}`,
              },
            )}
          </p>
          <Button asChild size="sm" variant="secondary" className="mt-1">
            <Link
              to="/patients/$patientId"
              params={{ patientId: String(patientId) }}
            >
              <ArrowLeft />
              {t('Ouvrir la fiche patient')}
            </Link>
          </Button>
        </div>
      </div>
    )
  }

  return (
    <ReportBuilderView
      // The view keeps patient, settings and draft in state: never let one
      // patient's state survive a move to another patient's report.
      key={patientId}
      patientId={patientId}
      patientPromise={patientPromise}
      settingsPromise={settingsPromise}
      draftPromise={draftPromise}
    />
  )
}

function ReportBuilderSkeleton() {
  const { t } = useTranslation()
  return (
    <div className="page-wrap py-8">
      <p className="text-muted-foreground">{t('Chargement du dossier…')}</p>
    </div>
  )
}

function TextField({
  form,
  name,
  label,
  required,
}: {
  form: ReportBuilderFormApi
  name: ReportBuilderTextFieldName
  label: string
  required?: boolean
}) {
  const { t } = useTranslation()
  return (
    <form.Field name={name}>
      {(field) => (
        <div className="grid gap-2">
          <Label htmlFor={field.name}>
            {t(label)} {required && <span className="text-destructive">*</span>}
          </Label>
          <Input
            id={field.name}
            name={field.name}
            value={field.state.value}
            onBlur={field.handleBlur}
            onChange={(e) => field.handleChange(e.target.value)}
            aria-invalid={!field.state.meta.isValid}
            aria-describedby={
              !field.state.meta.isValid ? `${field.name}-error` : undefined
            }
          />
          {!field.state.meta.isValid && (
            <p id={`${field.name}-error`} className="text-sm text-destructive">
              {fieldErrorMessage(field.state.meta.errors)}
            </p>
          )}
        </div>
      )}
    </form.Field>
  )
}

function NumberField({
  form,
  name,
  label,
  className,
  labelClassName,
}: {
  form: ReportBuilderFormApi
  name: ReportBuilderTextFieldName
  label: FieldLabel
  className?: string
  labelClassName?: string
}) {
  const labelText = useFieldLabel(label)
  return (
    <form.Field name={name}>
      {(field) => (
        <div className={cn('grid content-start gap-2', className)}>
          <Label htmlFor={field.name} className={labelClassName}>
            {labelText}
          </Label>
          <Input
            id={field.name}
            name={field.name}
            type="number"
            step="any"
            value={field.state.value}
            onBlur={field.handleBlur}
            onChange={(e) => field.handleChange(e.target.value)}
            aria-invalid={!field.state.meta.isValid}
            aria-describedby={
              !field.state.meta.isValid ? `${field.name}-error` : undefined
            }
          />
          {!field.state.meta.isValid && (
            <p id={`${field.name}-error`} className="text-sm text-destructive">
              {fieldErrorMessage(field.state.meta.errors)}
            </p>
          )}
        </div>
      )}
    </form.Field>
  )
}

// Radix Select throws on an empty SelectItem value, so "not examined" travels
// as a sentinel and is converted back to '' at the form-state boundary.
const SPECTRE_NONE = '__none__'

function SpectreField({
  form,
  name,
  label,
  className,
  labelClassName,
  footer,
}: {
  form: ReportBuilderFormApi
  name: ReportBuilderTextFieldName
  label: FieldLabel
  className?: string
  labelClassName?: string
  /** Rendered under the select, in the same cell: the artery's Flux clause. */
  footer?: (spectre: string) => ReactNode
}) {
  const { t } = useTranslation()
  const labelText = useFieldLabel(label)
  return (
    <form.Field name={name}>
      {(field) => (
        <div className={cn('grid content-start gap-2', className)}>
          <Label htmlFor={field.name} className={labelClassName}>
            {labelText}
          </Label>
          <Select
            value={field.state.value === '' ? SPECTRE_NONE : field.state.value}
            onValueChange={(value) =>
              field.handleChange(value === SPECTRE_NONE ? '' : value)
            }
          >
            <SelectTrigger id={field.name} className="w-full">
              <SelectValue placeholder={t('Non examinée')} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={SPECTRE_NONE}>{t('Non examinée')}</SelectItem>
              {SPECTRE_OPTIONS.map((option) => (
                <SelectItem key={option} value={option}>
                  {t(option)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {footer?.(field.state.value)}
        </div>
      )}
    </form.Field>
  )
}

const FLUX_SUGGESTIONS = ['laminaire', 'amortie'] as const

// The Flux clause of one artery, under its spectre: the proposal follows the
// spectre live; the doctor can replace or clear it. Hidden until a spectre is
// chosen — a Flux has no line to print on without one.
function FluxField({
  form,
  side,
  artery,
  spectre,
  enabled,
}: {
  form: ReportBuilderFormApi
  side: MiSide
  artery: MiArteryKey
  spectre: string
  enabled: boolean
}) {
  const { t } = useTranslation()
  if (spectre === '') return null
  return (
    <div className="flex flex-wrap items-baseline gap-x-2">
      <span className="text-xs font-medium text-muted-foreground">{t('Flux')}</span>
      <DerivedValueField
        form={form}
        sourceName={arteryFluxSourceKey(side, artery)}
        enteredName={arteryFluxEnteredKey(side, artery)}
        label={[t('Flux'), t(MI_ARTERY_LABELS[artery]), t(MI_SIDE_LABELS[side])].join(' — ')}
        proposal={proposedFlux(spectre, enabled)}
        proposalsEnabled={enabled}
        suggestions={FLUX_SUGGESTIONS}
        labelClassName="sr-only"
        className="min-w-0 flex-1"
      />
    </div>
  )
}

function PressureField({
  form,
  name,
  label,
  className,
  labelClassName,
}: {
  form: ReportBuilderFormApi
  name: ReportBuilderTextFieldName
  label: FieldLabel
  className?: string
  labelClassName?: string
}) {
  const { t } = useTranslation()
  const labelText = useFieldLabel(label)
  return (
    <form.Field name={name}>
      {(field) => {
        const value = field.state.value
        const outOfRange =
          field.state.meta.isValid && isPressureOutOfRange(value)
        return (
          <div className={cn('grid content-start gap-2', className)}>
            <Label htmlFor={field.name} className={labelClassName}>
              {labelText}
            </Label>
            <Input
              id={field.name}
              name={field.name}
              type="number"
              step="any"
              value={value}
              onBlur={field.handleBlur}
              onChange={(e) => field.handleChange(e.target.value)}
              aria-invalid={!field.state.meta.isValid}
              aria-describedby={
                !field.state.meta.isValid
                  ? `${field.name}-error`
                  : outOfRange
                    ? `${field.name}-warning`
                    : undefined
              }
            />
            {!field.state.meta.isValid && (
              <p
                id={`${field.name}-error`}
                className="text-sm text-destructive"
              >
                {fieldErrorMessage(field.state.meta.errors)}
              </p>
            )}
            {outOfRange && (
              <p
                id={`${field.name}-warning`}
                className="text-sm text-amber-600 dark:text-amber-500"
              >
                {t('Valeur inhabituelle — vérifier la saisie')}
              </p>
            )}
          </div>
        )
      }}
    </form.Field>
  )
}

function TextAreaField({
  form,
  name,
  label,
}: {
  form: ReportBuilderFormApi
  name: ReportBuilderTextFieldName
  label: string
}) {
  const { t } = useTranslation()
  return (
    <form.Field name={name}>
      {(field) => (
        <div className="grid gap-2">
          <Label htmlFor={field.name}>{t(label)}</Label>
          <Textarea
            id={field.name}
            value={field.state.value}
            onBlur={field.handleBlur}
            onChange={(e) => field.handleChange(e.target.value)}
            placeholder={t('Constatations…')}
          />
        </div>
      )}
    </form.Field>
  )
}

// The whole membres inférieurs card is one Droite | Gauche comparison table:
// pressures, the calculated IPS and the six artery spectres all sit on the same
// three columns (measure — droite — gauche), so the two values the doctor
// actually compares are always side by side on one line. Below `sm` the grid
// collapses to a single column and each control shows its full label instead.
const MI_MATRIX_GRID =
  'grid gap-x-4 sm:grid-cols-[minmax(8rem,1.25fr)_minmax(0,1fr)_minmax(0,1fr)]'
const MI_HEAD_CELL =
  'hidden px-2 pb-1.5 text-xs font-semibold tracking-wide text-muted-foreground uppercase sm:block'
const MI_ROW_LABEL =
  'hidden min-w-0 items-center border-t px-2 py-2.5 text-sm font-medium sm:flex'
const MI_CELL = 'min-w-0 border-t px-2 py-2.5'
// A continuous faint band down the Gauche column: laterality is the error this
// form has to make impossible, and a tint reads faster than a repeated word.
const MI_SIDE_TINT: Record<MiSide, string> = {
  droite: '',
  gauche: 'bg-muted/40',
}
const MI_IPS_FIELD_KEYS: Record<MiSide, 'mi_ips_droit' | 'mi_ips_gauche'> = {
  droite: 'mi_ips_droit',
  gauche: 'mi_ips_gauche',
}

function MiMatrixHead() {
  const { t } = useTranslation()
  return (
    <>
      <div className={MI_HEAD_CELL} />
      {MI_SIDES.map((side) => (
        <div key={side} className={cn(MI_HEAD_CELL, MI_SIDE_TINT[side])}>
          {t(MI_SIDE_LABELS[side])}
        </div>
      ))}
    </>
  )
}

// The IPS row: calculated live from the four pressures and tagged "calculé";
// each side can be replaced by the doctor's own value, which is then kept as
// typed whatever the pressures become.
function IpsRow({ form }: { form: ReportBuilderFormApi }) {
  const { t } = useTranslation()
  return (
    <form.Subscribe
      selector={(state) =>
        [
          state.values.mi_pression_cheville_droite,
          state.values.mi_pression_cheville_gauche,
          state.values.mi_pression_bras_droit,
          state.values.mi_pression_bras_gauche,
        ] as const
      }
    >
      {([chevilleDroite, chevilleGauche, brasDroit, brasGauche]) => {
        const ips: Record<MiSide, number | null> = {
          droite: computeIpsPreview(chevilleDroite, brasDroit, brasGauche),
          gauche: computeIpsPreview(chevilleGauche, brasDroit, brasGauche),
        }
        return (
          <>
            <div className={cn(MI_ROW_LABEL, 'font-semibold')}>{t('IPS')}</div>
            {MI_SIDES.map((side) => (
              <DerivedValueField
                key={side}
                form={form}
                sourceName={`${MI_IPS_FIELD_KEYS[side]}_source`}
                enteredName={`${MI_IPS_FIELD_KEYS[side]}_entered`}
                label={t(REPORT_FIELD_LABELS[MI_IPS_FIELD_KEYS[side]])}
                proposal={ips[side] === null ? null : String(ips[side])}
                numeric
                className={cn(MI_CELL, MI_SIDE_TINT[side])}
                labelClassName="sm:sr-only"
              />
            ))}
          </>
        )
      }}
    </form.Subscribe>
  )
}

// The band printed after the aorta diameter ("27 mm (Ectasie)"): proposed
// live from the diameter, replaceable by the doctor's own wording, or cleared.
function AorteBandField({
  form,
  enabled,
}: {
  form: ReportBuilderFormApi
  enabled: boolean
}) {
  const { t } = useTranslation()
  return (
    <form.Subscribe selector={(state) => state.values.aorte_diametre}>
      {(diametre) =>
        diametre.trim() === '' ? (
          <div className="grid content-start gap-2">
            <p className="text-sm font-medium">{t('Qualification du diamètre')}</p>
            <p className="text-sm text-muted-foreground">
              {t('Saisissez un diamètre : la qualification proposée apparaîtra ici.')}
            </p>
          </div>
        ) : (
          <DerivedValueField
            form={form}
            sourceName="aorte_band_source"
            enteredName="aorte_band_entered"
            label={t('Qualification du diamètre')}
            proposal={proposedAorteBand(diametre, enabled)}
            proposalsEnabled={enabled}
            suggestions={AORTE_BAND_LABELS}
            className="gap-2"
          />
        )
      }
    </form.Subscribe>
  )
}

function ReportBuilderView({
  patientId,
  patientPromise,
  settingsPromise,
  draftPromise,
}: {
  patientId: number
  patientPromise: Promise<PatientWithRiskFactors>
  settingsPromise: Promise<ClinicSettingsRecord>
  /** The patient's draft to reopen; resolves to null to start a new report. */
  draftPromise: Promise<ReportRecord | null>
}) {
  const initialPatient = use(patientPromise)
  const initialSettings = use(settingsPromise)
  const initialDraft = use(draftPromise)
  const { t } = useTranslation()
  const canPreviewDraft = useCan('report.previewDraft')
  const canValidate = useCan('report.validate')
  // Held in state, not read straight from the loader: the secretary edits the
  // patient file from another computer while this screen is open, and a
  // reload (below) must be able to bring the current values in.
  const [patient, setPatient] = useState(initialPatient)
  const [settings, setSettings] = useState(initialSettings)
  const switches = switchesFrom(settings)

  // The saved report: null until the first save, then the draft as the server
  // stored it, then — once — the validated report.
  const [report, setReport] = useState<ReportRecord | null>(initialDraft)
  const [baseline, setBaseline] = useState(() =>
    initialDraft
      ? ReportBuilderHelper.valuesFromReport(initialDraft)
      : ReportBuilderHelper.defaultValuesFor(patient, settings),
  )
  // What the submit is for: a plain save, or a save followed by the
  // validation dialog (which always shows what was just stored).
  const submitIntent = useRef<'save' | 'validate'>('save')
  const [toValidate, setToValidate] = useState<ReportRecord | null>(null)
  const [validating, setValidating] = useState(false)
  const validated = ReportBuilderHelper.isValidated(report)
  // A save was refused because the draft was saved elsewhere since this
  // screen loaded it. What the doctor typed stays in the form, untouched,
  // until they choose to load the stored version.
  const [saveConflict, setSaveConflict] = useState(false)
  const [confirmingReload, setConfirmingReload] = useState(false)
  const [reloading, setReloading] = useState(false)
  // The patient file, risk factors or settings moved since the doctor last
  // saw this draft: the next validation asks for an explicit re-read. `notice`
  // is the same fact on the page itself, once a validation was refused for it.
  const [reviewRequired, setReviewRequired] = useState(false)
  const [changedNotice, setChangedNotice] = useState(false)

  // Brings in what the server holds now. Replaces the form's content: only
  // ever called on the doctor's explicit request, or right after a refused
  // validation (the form then holds nothing unsaved — it was just saved).
  const reloadFromServer = async (): Promise<boolean> => {
    setReloading(true)
    try {
      const fresh = await ReportBuilderHelper.reload(patientId)
      const stored = fresh.draft
        ? ReportBuilderHelper.valuesFromReport(fresh.draft)
        : ReportBuilderHelper.defaultValuesFor(fresh.patient, fresh.settings)
      setPatient(fresh.patient)
      setSettings(fresh.settings)
      setReport(fresh.draft)
      setBaseline(stored)
      form.reset(stored)
      setSaveConflict(false)
      return true
    } catch (error) {
      toast.error(t('Échec du rechargement'), {
        description: t(reportApiErrorMessage(error)),
      })
      return false
    } finally {
      setReloading(false)
    }
  }

  // The page's own identity card and switches follow a change the server
  // just reported; the form is not touched.
  const refreshPatientAndSettings = async () => {
    try {
      const [freshPatient, freshSettings] = await Promise.all([
        ReportBuilderHelper.loadPatient(patientId),
        ReportBuilderHelper.loadSettings(),
      ])
      setPatient(freshPatient)
      setSettings(freshSettings)
    } catch {
      // Display only: the validation dialog shows the server's own values.
    }
  }

  const form = useReportBuilderForm(baseline, async (values) => {
    try {
      const saved = await ReportBuilderHelper.saveDraft(patientId, report, values)
      // The save answer carries what the PDF takes from the patient file and
      // the settings right now. If that differs from what came with the draft
      // before, the doctor has not seen it yet.
      const contextMoved = ReportBuilderHelper.contextChanged(
        report?.pdf_context,
        saved.pdf_context,
      )
      if (contextMoved) {
        setReviewRequired(true)
        void refreshPatientAndSettings()
      }
      // Reload the form from what the server stored, so the screen and the
      // draft cannot differ (and the form is no longer "dirty").
      const stored = ReportBuilderHelper.valuesFromReport(saved)
      setReport(saved)
      setBaseline(stored)
      form.reset(stored)
      setSaveConflict(false)
      if (submitIntent.current === 'validate') {
        setToValidate(saved)
      } else {
        toast.success(t('Brouillon enregistré'))
      }
    } catch (error) {
      if (ReportBuilderHelper.isChangedElsewhere(error)) {
        // Nothing is reset: the form keeps every word the doctor typed.
        setSaveConflict(true)
        toast.error(t('Brouillon modifié ailleurs — rien n’a été enregistré'), {
          description: t(
            'Votre saisie est conservée à l’écran. Voir le message au-dessus des boutons.',
          ),
        })
        return
      }
      toast.error(t('Échec de l’enregistrement du brouillon'), {
        description: t(reportApiErrorMessage(error)),
      })
    }
  })

  const guard = useReportUnsavedGuard(form, !validated)

  const submit = async (intent: 'save' | 'validate') => {
    submitIntent.current = intent
    await form.handleSubmit()
    if (!form.state.isValid) {
      toast.error(t('Formulaire incomplet'), {
        description: t(
          'Certains champs sont invalides ou manquants — faites défiler vers le haut pour les corriger.',
        ),
      })
    }
  }

  const confirmValidation = async () => {
    if (!toValidate || validating) return
    setValidating(true)
    try {
      const done = await ReportBuilderHelper.validate(toValidate)
      const stored = ReportBuilderHelper.valuesFromReport(done)
      setReport(done)
      setBaseline(stored)
      form.reset(stored)
      setToValidate(null)
      setReviewRequired(false)
      setChangedNotice(false)
      toast.success(t('Compte rendu validé'), {
        description: t('Le PDF est établi et conservé.'),
      })
    } catch (error) {
      setToValidate(null)
      if (ReportBuilderHelper.isChangedElsewhere(error)) {
        // Nothing was issued. Bring in the current state (the form holds no
        // unsaved input here: the dialog only opens on a fresh save) and make
        // the next validation an explicit re-read.
        setReviewRequired(true)
        setChangedNotice(true)
        const reloaded = await reloadFromServer()
        toast.error(t('Validation refusée — le compte rendu n’a pas été établi'), {
          description: reloaded
            ? t(
                'La fiche du patient, ses antécédents, les paramètres ou le brouillon ont changé depuis votre relecture. Les données ont été rechargées : relisez puis validez à nouveau.',
              )
            : t(
                'La fiche du patient, ses antécédents, les paramètres ou le brouillon ont changé depuis votre relecture. Rechargez la page, relisez puis validez à nouveau.',
              ),
        })
        return
      }
      toast.error(t('Échec de la validation'), {
        description: t(reportApiErrorMessage(error)),
      })
    } finally {
      setValidating(false)
    }
  }

  const activeRiskFactors = RISK_FACTOR_KEYS.filter(
    (key) => patient.riskFactors?.[key] === 1,
  )

  return (
    <div className="page-wrap space-y-6 py-8">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="display-title text-3xl font-bold text-primary">
            {t('Compte rendu')}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {patient.last_name.toUpperCase()} {patient.first_name}
          </p>
          <p className="mt-2">
            <ReportStateChip report={report} />
          </p>
        </div>
        <Link to="/patients">
          <Button type="button" variant="outline">
            <ArrowLeft />
            {t('Retour')}
          </Button>
        </Link>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-primary">
            {t('Identité et antécédents')}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 text-sm">
          <p>
            {t('Date de naissance')} : {formatDateFR(patient.dob)} (
            {formatSex(patient.sex, t)})
          </p>
          <p>
            {t('Antécédents')} :{' '}
            {activeRiskFactors.length === 0
              ? t('aucun')
              : activeRiskFactors
                  .map((key) => t(RISK_FACTOR_LABELS[key]))
                  .join(', ')}
          </p>
        </CardContent>
      </Card>

      {validated && report && <ValidatedBanner report={report} />}

      <form
        onSubmit={(e) => {
          e.preventDefault()
          e.stopPropagation()
          if (!validated) void submit('save')
        }}
        className="space-y-6"
      >
        {/* One disabled fieldset makes a validated report read-only at once. */}
        <fieldset
          disabled={validated}
          className="m-0 min-w-0 space-y-6 border-0 p-0"
        >
        <Card>
          <CardHeader>
            <CardTitle className="text-primary">{t('Rapport')}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <TextField
                form={form}
                name="doctor_name"
                label="Médecin"
                required
              />
              <form.Field name="exam_date">
                {(field) => (
                  <div className="grid gap-2">
                    <Label htmlFor={field.name}>
                      {t("Date de l'examen")}{' '}
                      <span className="text-destructive">*</span>
                    </Label>
                    <Input
                      id={field.name}
                      name={field.name}
                      type="date"
                      value={field.state.value}
                      onBlur={field.handleBlur}
                      onChange={(e) => field.handleChange(e.target.value)}
                      aria-invalid={!field.state.meta.isValid}
                      aria-describedby={
                        !field.state.meta.isValid
                          ? `${field.name}-error`
                          : undefined
                      }
                    />
                    {!field.state.meta.isValid && (
                      <p
                        id={`${field.name}-error`}
                        className="text-sm text-destructive"
                      >
                        {fieldErrorMessage(field.state.meta.errors)}
                      </p>
                    )}
                  </div>
                )}
              </form.Field>
              <TextField
                form={form}
                name="correspondant_dossier"
                label={REPORT_FIELD_LABELS.correspondant_dossier}
              />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-primary">
              {t(REPORT_SECTION_LABELS.tsa)}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <NumberField
                form={form}
                name="tsa_imt_droit"
                label={REPORT_FIELD_LABELS.tsa_imt_droit}
              />
              <NumberField
                form={form}
                name="tsa_imt_gauche"
                label={REPORT_FIELD_LABELS.tsa_imt_gauche}
              />
              <NumberField
                form={form}
                name="tsa_aci_acc_ratio_droit"
                label={REPORT_FIELD_LABELS.tsa_aci_acc_ratio_droit}
              />
              <NumberField
                form={form}
                name="tsa_aci_acc_ratio_gauche"
                label={REPORT_FIELD_LABELS.tsa_aci_acc_ratio_gauche}
              />
            </div>
            <TextAreaField
              form={form}
              name="tsa_findings_text"
              label={REPORT_FIELD_LABELS.tsa_findings_text}
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-primary">
              {t(REPORT_SECTION_LABELS.aorte_abdominale)}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <NumberField
                form={form}
                name="aorte_diametre"
                label={REPORT_FIELD_LABELS.aorte_diametre}
              />
              <AorteBandField form={form} enabled={switches.proposeAorteBand} />
            </div>
            <TextAreaField
              form={form}
              name="aorte_findings_text"
              label={REPORT_FIELD_LABELS.aorte_findings_text}
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-primary">
              {t(REPORT_SECTION_LABELS.membres_inferieurs)}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-6">
            <section className="space-y-2">
              <h3 className="text-sm font-semibold">
                {t('Pressions systoliques')}
              </h3>
              <div className={MI_MATRIX_GRID}>
                <MiMatrixHead />
                <div className={MI_ROW_LABEL}>{t('Cheville (mmHg)')}</div>
                <PressureField
                  form={form}
                  name="mi_pression_cheville_droite"
                  label={REPORT_FIELD_LABELS.mi_pression_cheville_droite}
                  className={cn(MI_CELL, MI_SIDE_TINT.droite)}
                  labelClassName="sm:sr-only"
                />
                <PressureField
                  form={form}
                  name="mi_pression_cheville_gauche"
                  label={REPORT_FIELD_LABELS.mi_pression_cheville_gauche}
                  className={cn(MI_CELL, MI_SIDE_TINT.gauche)}
                  labelClassName="sm:sr-only"
                />
                <div className={MI_ROW_LABEL}>{t('Bras (mmHg)')}</div>
                <PressureField
                  form={form}
                  name="mi_pression_bras_droit"
                  label={REPORT_FIELD_LABELS.mi_pression_bras_droit}
                  className={cn(MI_CELL, MI_SIDE_TINT.droite)}
                  labelClassName="sm:sr-only"
                />
                <PressureField
                  form={form}
                  name="mi_pression_bras_gauche"
                  label={REPORT_FIELD_LABELS.mi_pression_bras_gauche}
                  className={cn(MI_CELL, MI_SIDE_TINT.gauche)}
                  labelClassName="sm:sr-only"
                />
                <IpsRow form={form} />
              </div>
            </section>

            <section className="space-y-2">
              <h3 className="text-sm font-semibold">
                {t('Spectre et flux par artère')}
              </h3>
              <div className={MI_MATRIX_GRID}>
                <MiMatrixHead />
                {MI_ARTERY_KEYS.map((artery) => (
                  <Fragment key={artery}>
                    <div className={MI_ROW_LABEL}>
                      {t(MI_ARTERY_LABELS[artery])}
                    </div>
                    {MI_SIDES.map((side) => (
                      <SpectreField
                        key={side}
                        form={form}
                        name={arterySpectreKey(side, artery)}
                        label={[
                          MI_ARTERY_LABELS[artery],
                          MI_SIDE_LABELS[side],
                          'Spectre',
                        ]}
                        className={cn(MI_CELL, MI_SIDE_TINT[side])}
                        labelClassName="sm:sr-only"
                        footer={(spectre) => (
                          <FluxField
                            form={form}
                            side={side}
                            artery={artery}
                            spectre={spectre}
                            enabled={switches.proposeFlux}
                          />
                        )}
                      />
                    ))}
                    {artery === 'afc' && (
                      <>
                        <div
                          className={cn(
                            MI_ROW_LABEL,
                            'text-muted-foreground sm:border-t-0 sm:pt-0 sm:pl-6',
                          )}
                        >
                          {t('VSM (cm/s)')}
                        </div>
                        {MI_SIDES.map((side) => (
                          <NumberField
                            key={side}
                            form={form}
                            name={arteryVsmKey(side)}
                            label={['VSM à l’AFC (cm/s)', MI_SIDE_LABELS[side]]}
                            className={cn(
                              MI_CELL,
                              MI_SIDE_TINT[side],
                              'sm:border-t-0 sm:pt-0',
                            )}
                            labelClassName="sm:sr-only"
                          />
                        ))}
                      </>
                    )}
                  </Fragment>
                ))}
              </div>
            </section>

            <TextAreaField
              form={form}
              name="mi_findings_text"
              label={REPORT_FIELD_LABELS.mi_findings_text}
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-primary">
              {t(REPORT_FIELD_LABELS.conclusion)}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <form.Field name="conclusion">
              {(field) => (
                <Textarea
                  id={field.name}
                  value={field.state.value}
                  onBlur={field.handleBlur}
                  onChange={(e) => field.handleChange(e.target.value)}
                  placeholder={t('Résumé de l’examen…')}
                />
              )}
            </form.Field>
          </CardContent>
        </Card>

        </fieldset>

        {!validated && saveConflict && (
          <div
            role="alert"
            className="island-shell flex flex-wrap items-start gap-3 rounded-2xl border border-destructive/50 p-4"
          >
            <TriangleAlert
              aria-hidden="true"
              className="mt-0.5 h-5 w-5 shrink-0 text-destructive"
            />
            <div className="min-w-0 flex-1 basis-72 space-y-1 text-sm">
              <p className="font-semibold">
                {t('Ce brouillon a été modifié ailleurs : votre enregistrement a été refusé.')}
              </p>
              <p>
                {t(
                  'Une version plus récente a été enregistrée depuis un autre onglet ou un autre poste. Rien n’a été écrasé, et votre saisie reste affichée ici mais n’est pas enregistrée. Copiez ce que vous souhaitez garder, puis chargez la version enregistrée pour continuer.',
                )}
              </p>
            </div>
            <Button
              type="button"
              variant="outline"
              disabled={reloading}
              onClick={() => setConfirmingReload(true)}
            >
              <RefreshCw />
              {reloading ? t('Chargement…') : t('Charger la version enregistrée')}
            </Button>
          </div>
        )}

        {!validated && changedNotice && !saveConflict && (
          <div
            role="alert"
            className="island-shell flex items-start gap-3 rounded-2xl border border-amber-500/50 p-4 text-sm"
          >
            <TriangleAlert aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0" />
            <div className="min-w-0 space-y-1">
              <p className="font-semibold">
                {t('La validation a été refusée : rien n’a été établi.')}
              </p>
              <p>
                {t(
                  'La fiche du patient, ses antécédents, les paramètres du cabinet ou le brouillon ont été modifiés depuis votre relecture. Cette page affiche maintenant les données à jour : relisez le compte rendu et son aperçu PDF, puis validez à nouveau.',
                )}
              </p>
            </div>
          </div>
        )}

        {!validated && (
          <div
            role="group"
            aria-label={t('Actions du compte rendu')}
            className="form-actionbar island-shell flex flex-wrap items-center justify-end gap-3 rounded-2xl p-3"
          >
            <form.Subscribe
              selector={(state) => [state.isDirty, state.isSubmitting] as const}
            >
              {([isDirty, isSubmitting]) => {
                const draftId = report?.id ?? null
                return (
                  <>
                    <p
                      className="row-meta mr-auto min-w-0 flex-1 basis-56 pl-1 text-sm"
                      role="status"
                    >
                      {draftId === null
                        ? t('Rien n’est conservé tant que le brouillon n’est pas enregistré.')
                        : isDirty
                          ? t('Modifications non enregistrées.')
                          : t(
                              'Brouillon enregistré — non validé : aucun PDF définitif n’existe encore.',
                            )}
                    </p>
                    {canPreviewDraft &&
                      (draftId !== null && !isDirty ? (
                        <Button asChild variant="outline">
                          <a
                            href={reportService.draftPdfUrl(draftId)}
                            target="_blank"
                            rel="noreferrer"
                            aria-label={t('Aperçu PDF (brouillon), nouvel onglet')}
                          >
                            <Eye />
                            {t('Aperçu PDF (brouillon)')}
                          </a>
                        </Button>
                      ) : (
                        <Button
                          type="button"
                          variant="outline"
                          disabled
                          title={t(
                            'Enregistrez le brouillon pour en voir l’aperçu à jour.',
                          )}
                        >
                          <Eye />
                          {t('Aperçu PDF (brouillon)')}
                        </Button>
                      ))}
                    <Button
                      type="submit"
                      variant="secondary"
                      disabled={isSubmitting || (draftId !== null && !isDirty)}
                    >
                      <Save />
                      {isSubmitting
                        ? t('Enregistrement…')
                        : t('Enregistrer le brouillon')}
                    </Button>
                    {canValidate && (
                      <Button
                        type="button"
                        disabled={isSubmitting}
                        onClick={() => void submit('validate')}
                      >
                        <FileCheck />
                        {t('Valider le compte rendu')}
                      </Button>
                    )}
                  </>
                )
              }}
            </form.Subscribe>
          </div>
        )}
      </form>

      <ValidateReportDialog
        key={toValidate ? `${toValidate.id}-${toValidate.revision}` : 'closed'}
        report={toValidate}
        reviewRequired={reviewRequired}
        validating={validating}
        onCancel={() => setToValidate(null)}
        onConfirm={() => void confirmValidation()}
      />
      <UnsavedChangesDialog
        open={confirmingReload}
        onOpenChange={(open) => {
          if (!open) setConfirmingReload(false)
        }}
        onConfirm={() => {
          setConfirmingReload(false)
          void reloadFromServer()
        }}
        title={t('Charger la version enregistrée ?')}
        description={t(
          'Le formulaire sera remplacé par la version enregistrée du brouillon. Ce que vous avez saisi ici et qui n’a pas été enregistré sera perdu.',
        )}
        cancelLabel={t('Garder ma saisie à l’écran')}
        confirmLabel={t('Charger la version enregistrée')}
      />
      <UnsavedChangesDialog
        open={guard.status === 'blocked'}
        onOpenChange={(open) => {
          if (!open) guard.reset?.()
        }}
        onConfirm={() => guard.proceed?.()}
        title={t('Quitter sans enregistrer ?')}
        description={t(
          'Les modifications de ce compte rendu qui ne sont pas enregistrées dans le brouillon seront perdues.',
        )}
        cancelLabel={t('Rester sur le compte rendu')}
        confirmLabel={t('Quitter sans enregistrer')}
      />
    </div>
  )
}

// Where the report stands, in one chip: not saved yet, draft, or validated.
function ReportStateChip({ report }: { report: ReportRecord | null }) {
  const { t } = useTranslation()
  if (report === null) {
    return (
      <span className="status-chip status-chip--pending">
        {t('Nouveau compte rendu — non enregistré')}
      </span>
    )
  }
  if (report.status === 'validated') {
    return <span className="status-chip status-chip--ready">{t('Validé')}</span>
  }
  return (
    <span className="status-chip status-chip--draft">
      {report.updated_at
        ? t('Brouillon — enregistré le {{date}}', {
            date: formatUtcTimestampFR(report.updated_at),
          })
        : t('Brouillon')}
    </span>
  )
}

// After validation the builder is a read-only record of what was issued,
// with the one thing left to do: open the stored PDF.
function ValidatedBanner({ report }: { report: ReportRecord }) {
  const { t } = useTranslation()
  return (
    <div
      role="status"
      className="island-shell flex flex-wrap items-center justify-between gap-3 rounded-2xl px-4 py-3"
    >
      <div className="flex min-w-0 flex-1 basis-72 items-start gap-2.5">
        <BadgeCheck
          aria-hidden="true"
          className="mt-0.5 h-5 w-5 shrink-0 text-primary"
        />
        <div className="min-w-0 text-sm">
          <p className="font-semibold">
            {t('Validé le {{date}} par {{name}}', {
              date: report.validated_at
                ? formatUtcTimestampFR(report.validated_at)
                : '—',
              name: report.validated_by_name ?? '—',
            })}
          </p>
          <p className="row-meta">
            {t(
              'Ce compte rendu ne peut plus être modifié. Le PDF est le document établi à la validation : il reste identique quelles que soient les modifications ultérieures de la fiche du patient ou des paramètres.',
            )}
          </p>
        </div>
      </div>
      <Button asChild>
        <a
          href={reportService.reportPdfUrl(report.id)}
          target="_blank"
          rel="noreferrer"
          aria-label={t('Ouvrir le PDF validé (nouvel onglet)')}
        >
          <ExternalLink />
          {t('Ouvrir le PDF')}
        </a>
      </Button>
    </div>
  )
}
