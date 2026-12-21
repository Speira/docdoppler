import { patientService } from '#/services/patient-service'
import { settingsService } from '#/services/settings-service'

export interface HomeStats {
  patientCount: number
  patientsWithReportCount: number
  settingsConfigured: boolean
}

export class HomeHelper {
  static async loadStats(): Promise<HomeStats> {
    const [patients, settings] = await Promise.all([
      patientService.listPatients(),
      settingsService.getSettings(),
    ])
    // The list already says whether each patient has a report — no
    // per-patient request (each one would be a line in the audit log).
    const patientsWithReportCount = patients.filter(
      (patient) => patient.latest_report !== null,
    ).length

    return {
      patientCount: patients.length,
      patientsWithReportCount,
      settingsConfigured: settings.doctor_name.trim().length > 0,
    }
  }
}
