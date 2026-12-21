const dateFormatterFR = new Intl.DateTimeFormat('fr-FR', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
})

const DATE_TIME_OPTIONS: Intl.DateTimeFormatOptions = {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
}

const dateTimeFormatterFR = new Intl.DateTimeFormat('fr-FR', DATE_TIME_OPTIONS)

/**
 * A timestamp as SQLite's `datetime('now')` writes it — UTC, `YYYY-MM-DD
 * HH:MM:SS` — shown as local date and time ("21/12/2026 18:45"). Unlike
 * cutting the date part off, this stays right around midnight. `timeZone`
 * is for tests; the browser's own zone is used otherwise.
 */
export function formatUtcTimestampFR(
  timestamp: string,
  timeZone?: string,
): string {
  const date = new Date(`${timestamp.replace(' ', 'T')}Z`)
  if (Number.isNaN(date.getTime())) return timestamp
  const formatter = timeZone
    ? new Intl.DateTimeFormat('fr-FR', { ...DATE_TIME_OPTIONS, timeZone })
    : dateTimeFormatterFR
  return formatter.format(date)
}

export function formatDateFR(isoDate: string): string {
  const [year, month, day] = isoDate.split('-').map(Number)
  return dateFormatterFR.format(new Date(year, month - 1, day))
}
