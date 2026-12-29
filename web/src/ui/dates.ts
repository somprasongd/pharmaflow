import { UNKNOWN } from './unknown'

const iso = /^(\d{4}-\d{2}-\d{2})(T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d+)?)?(Z|[+-]([01]\d|2[0-3]):?[0-5]\d))?$/

/** Date.parse alone is not enough: it reads "Lot 5" as May, and 31 February as 3 March. */
function timeOf(value: string | null) {
  const [, day] = iso.exec(value ?? '') ?? []
  const start = Date.parse(`${day}T00:00:00Z`)
  if (!value || Number.isNaN(start) || !new Date(start).toISOString().startsWith(`${day}T`)) return NaN
  return Date.parse(value)
}

/** A day that there is, with four digits for the year. */
export const isDay = (value: string) => value.length === 10 && !Number.isNaN(timeOf(value))

const thai = (options: Intl.DateTimeFormatOptions) => {
  const format = new Intl.DateTimeFormat('th-TH-u-ca-buddhist-nu-latn', { timeZone: 'Asia/Bangkok', ...options })
  return (value: string | null) => {
    const time = timeOf(value)
    return Number.isNaN(time) ? UNKNOWN : format.format(time)
  }
}

// All of these take a real day (2027-08-31) or an ISO time with a zone. Anything else is unknown.

/** 24 ธ.ค. 2569 */
export const formatDate = thai({ dateStyle: 'medium' })
/** 08/70, as printed on a drug label. */
export const formatExpiry = thai({ month: '2-digit', year: '2-digit' })

const dayAndTime = thai({ dateStyle: 'medium', timeStyle: 'short' })
/** 24 ธ.ค. 2569 14:05. A day without a time shows only the day. */
export const formatDateTime = (value: string | null) => (value?.includes('T') ? dayAndTime : formatDate)(value)

/** 14:05, of a day that is known. */
export const formatTime = thai({ timeStyle: 'short' })

/** For under a field with a day: its year is not the Buddhist one, which would show as a year far away. Undefined when the year is not like that. */
export const wrongYear = (day: string) => (day > '2400' ? 'ปีในช่องนี้เป็น ค.ศ. เช่น 2027 คือ พ.ศ. 2570' : undefined)
/** A day that is ready to be asked for: while somebody types a year, it is one from long ago. */
export const isReady = (day: string) => isDay(day) && day >= '2000' && !wrongYear(day)
