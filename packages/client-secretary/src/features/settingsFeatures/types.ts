export type SettingsFormValues = {
  doctor_name: string
  professional_membership: string
  rpps_number: string
  adeli_number: string
  address: string
  mindray_service_date: string
  mindray_characteristics: string
  propose_aorte_band: boolean
  propose_flux: boolean
  print_reference_notes: boolean
}

/** The three report switches, for the controls that bind to one of them. */
export type SettingsSwitchName =
  | 'propose_aorte_band'
  | 'propose_flux'
  | 'print_reference_notes'

export type SettingsTextFieldName = Exclude<
  keyof SettingsFormValues,
  SettingsSwitchName
>
