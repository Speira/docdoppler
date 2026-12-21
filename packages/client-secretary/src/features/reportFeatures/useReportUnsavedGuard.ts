import { useBlocker } from '@tanstack/react-router'

import type { ReportBuilderFormApi } from './useReportBuilderForm'

/**
 * Blocks navigation (and the browser's own unload) while the report builder
 * holds edits that are not in the saved draft — the same protection as the
 * patient form's `usePatientUnsavedGuard`. `enabled` is false once the report
 * is validated: the form is then read-only and has nothing to lose.
 */
export function useReportUnsavedGuard(form: ReportBuilderFormApi, enabled: boolean) {
  return useBlocker({
    shouldBlockFn: () => enabled && form.state.isDirty,
    enableBeforeUnload: () => enabled && form.state.isDirty,
    withResolver: true,
  })
}
