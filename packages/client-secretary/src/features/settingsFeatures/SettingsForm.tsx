import { Lock, Save } from 'lucide-react'
import { Suspense, use } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { SettingsHelper } from './SettingsHelper'
import { useSettingsForm } from './useSettingsForm'
import type { SettingsFormApi } from './useSettingsForm'
import type { SettingsSwitchName, SettingsTextFieldName } from './types'
import { useCan } from '#/features/authFeatures/useSession'
import { settingsApiErrorMessage } from '#/services/settings-service'
import type { ClinicSettingsRecord } from '#/services/settings-service'
import { Button } from '#/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '#/components/ui/card'
import { Input } from '#/components/ui/input'
import { Label } from '#/components/ui/label'
import { Switch } from '#/components/ui/switch'

function fieldErrorMessage(errors: unknown[]): string {
  return errors
    .map((error) => (typeof error === 'string' ? error : (error as { message: string }).message))
    .join(', ')
}

function TextField({
  form,
  name,
  label,
  type = 'text',
}: {
  form: SettingsFormApi
  name: SettingsTextFieldName
  label: string
  type?: string
}) {
  const { t } = useTranslation()
  return (
    <form.Field name={name}>
      {(field) => (
        <div className="grid gap-2">
          <Label htmlFor={field.name}>{t(label)}</Label>
          <Input
            id={field.name}
            name={field.name}
            type={type}
            value={field.state.value}
            onBlur={field.handleBlur}
            onChange={(e) => field.handleChange(e.target.value)}
            aria-invalid={!field.state.meta.isValid}
            aria-describedby={!field.state.meta.isValid ? `${field.name}-error` : undefined}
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

// One of the three report switches: a labelled toggle with a sentence saying
// exactly what turning it off removes.
function SwitchField({
  form,
  name,
  label,
  description,
}: {
  form: SettingsFormApi
  name: SettingsSwitchName
  label: string
  description: string
}) {
  const { t } = useTranslation()
  return (
    <form.Field name={name}>
      {(field) => (
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <Label htmlFor={field.name}>{t(label)}</Label>
            <p
              id={`${field.name}-description`}
              className="mt-1 text-sm text-muted-foreground"
            >
              {t(description)}
            </p>
          </div>
          <Switch
            id={field.name}
            name={field.name}
            checked={field.state.value}
            onCheckedChange={(checked) => field.handleChange(checked)}
            onBlur={field.handleBlur}
            aria-describedby={`${field.name}-description`}
            className="mt-0.5"
          />
        </div>
      )}
    </form.Field>
  )
}

export function SettingsForm({
  settingsPromise,
}: {
  settingsPromise: Promise<ClinicSettingsRecord>
}) {
  return (
    <Suspense fallback={<SettingsFormSkeleton />}>
      <SettingsFormView settingsPromise={settingsPromise} />
    </Suspense>
  )
}

function SettingsFormSkeleton() {
  const { t } = useTranslation()
  return (
    <div className="page-wrap py-8">
      <p className="text-muted-foreground">{t('Chargement des paramètres…')}</p>
    </div>
  )
}

function SettingsFormView({
  settingsPromise,
}: {
  settingsPromise: Promise<ClinicSettingsRecord>
}) {
  const settings = use(settingsPromise)
  const { t } = useTranslation()
  // Only the doctor edits the clinic identity (the API answers 403 FORBIDDEN
  // otherwise); the secretary sees the same screen, read-only.
  const canEdit = useCan('settings.edit')

  const form = useSettingsForm(SettingsHelper.defaultValuesFrom(settings), async (values) => {
    try {
      await SettingsHelper.saveSettings(values)
      form.reset(values)
      toast.success(t('Paramètres enregistrés'))
    } catch (error) {
      toast.error(t('Échec de l’enregistrement'), {
        description: t(settingsApiErrorMessage(error)),
      })
    }
  })

  return (
    <div className="page-wrap space-y-6 py-8">
      <div>
        <h1 className="display-title text-3xl font-bold text-primary">
          {t('Paramètres du cabinet')}
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {t(
            'Ces informations, facultatives, servent de valeurs par défaut pour l’en-tête et le paragraphe Technique des comptes rendus — elles restent modifiables sur chaque rapport.',
          )}
        </p>
      </div>

      <form
        onSubmit={async (e) => {
          e.preventDefault()
          e.stopPropagation()
          if (!canEdit) return
          await form.handleSubmit()
        }}
        className="space-y-6"
      >
        {!canEdit && (
          <p
            role="note"
            className="island-shell row-meta flex items-center gap-2 rounded-xl px-4 py-3 text-sm"
          >
            <Lock aria-hidden="true" className="h-4 w-4 shrink-0" />
            {t('Consultation seule : seul le médecin peut modifier les paramètres du cabinet.')}
          </p>
        )}

        {/* One disabled fieldset makes every field read-only at once. */}
        <fieldset disabled={!canEdit} className="m-0 min-w-0 space-y-6 border-0 p-0">
          <Card>
            <CardHeader>
              <CardTitle className="text-primary">{t('Identité du médecin')}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <TextField form={form} name="doctor_name" label="Nom du médecin" />
                <TextField
                  form={form}
                  name="professional_membership"
                  label="Appartenance professionnelle"
                />
                <TextField form={form} name="rpps_number" label="Numéro RPPS" />
                <TextField form={form} name="adeli_number" label="Numéro Adeli" />
              </div>
              <TextField form={form} name="address" label="Adresse du cabinet" />
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-primary">{t('Appareil Mindray')}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <TextField
                  form={form}
                  name="mindray_service_date"
                  label="Date de mise en service"
                  type="date"
                />
                <TextField
                  form={form}
                  name="mindray_characteristics"
                  label="Caractéristiques de l’appareil"
                />
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-primary">
                {t('Valeurs proposées dans les comptes rendus')}
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-5">
              <p className="text-sm text-muted-foreground">
                {t(
                  'Le logiciel peut proposer certaines mentions à partir de ce que vous saisissez. Une proposition reste modifiable sur chaque compte rendu et n’est imprimée qu’après votre validation. Ces réglages s’appliquent aux brouillons et aux prochains comptes rendus ; un compte rendu déjà validé ne change pas.',
                )}
              </p>
              <SwitchField
                form={form}
                name="propose_aorte_band"
                label="Proposer la qualification du diamètre aortique"
                description="« Normal », « Ectasie » ou « Anévrisme », d’après le diamètre saisi. Désactivé : aucune qualification n’est proposée ; vous pouvez toujours en saisir une."
              />
              <SwitchField
                form={form}
                name="propose_flux"
                label="Proposer la mention du flux d’après le spectre"
                description="« laminaire » pour un spectre triphasique, « amortie » pour un spectre monophasique. Désactivé : aucune mention de flux n’est proposée ; vous pouvez toujours en saisir une."
              />
              <SwitchField
                form={form}
                name="print_reference_notes"
                label="Imprimer les « Repères »"
                description="Rappel des valeurs seuils (texte fixe) sous chaque région du compte rendu. Désactivé : ces rappels ne sont plus imprimés."
              />
            </CardContent>
          </Card>
        </fieldset>

        {canEdit && (
          <div className="flex justify-end gap-2">
            <form.Subscribe
              selector={(state) =>
                [state.canSubmit, state.isSubmitting, state.isDirty] as const
              }
            >
              {([canSubmit, isSubmitting, isDirty]) => (
                <Button
                  type="submit"
                  disabled={!canSubmit || !isDirty}
                  className="bg-primary text-primary-foreground hover:bg-primary/90"
                >
                  <Save />
                  {isSubmitting ? t('Enregistrement…') : t('Enregistrer')}
                </Button>
              )}
            </form.Subscribe>
          </div>
        )}
      </form>
    </div>
  )
}
