import type Database from "better-sqlite3";

export interface ClinicSettingsRow {
  id: number;
  doctor_name: string;
  professional_membership: string;
  rpps_number: string;
  adeli_number: string;
  address: string;
  mindray_service_date: string | null;
  mindray_characteristics: string;
  updated_at: string;
  /** 1 = propose the aorta band from the diameter (0/1, like every stored flag). */
  propose_aorte_band: number;
  /** 1 = propose the Flux clause from the spectre. */
  propose_flux: number;
  /** 1 = print the "Repères" reference notes under each region. */
  print_reference_notes: number;
}

export const SETTINGS_SWITCHES = [
  "propose_aorte_band",
  "propose_flux",
  "print_reference_notes",
] as const;

export type SettingsSwitch = (typeof SETTINGS_SWITCHES)[number];

export interface UpdateClinicSettingsInput {
  doctor_name: string;
  professional_membership: string;
  rpps_number: string;
  adeli_number: string;
  address: string;
  mindray_service_date: string | null;
  mindray_characteristics: string;
  /** Absent = leave the switch as it is (an older client does not send them). */
  propose_aorte_band?: boolean;
  propose_flux?: boolean;
  print_reference_notes?: boolean;
}

export function getSettings(db: Database.Database): ClinicSettingsRow {
  return db
    .prepare("SELECT * FROM clinic_settings WHERE id = 1")
    .get() as ClinicSettingsRow;
}

export function updateSettings(
  db: Database.Database,
  input: UpdateClinicSettingsInput,
): ClinicSettingsRow {
  db.prepare(
    `UPDATE clinic_settings SET
       doctor_name = ?,
       professional_membership = ?,
       rpps_number = ?,
       adeli_number = ?,
       address = ?,
       mindray_service_date = ?,
       mindray_characteristics = ?,
       updated_at = datetime('now')
     WHERE id = 1`,
  ).run(
    input.doctor_name,
    input.professional_membership,
    input.rpps_number,
    input.adeli_number,
    input.address,
    input.mindray_service_date,
    input.mindray_characteristics,
  );
  for (const name of SETTINGS_SWITCHES) {
    const value = input[name];
    if (value === undefined) continue;
    db.prepare(`UPDATE clinic_settings SET ${name} = ? WHERE id = 1`).run(value ? 1 : 0);
  }
  return getSettings(db);
}
