import { UNKNOWN } from './unknown'

const thai = (options: Intl.DateTimeFormatOptions) => {
  const format = new Intl.DateTimeFormat('th-TH-u-ca-buddhist-nu-latn', { timeZone: 'Asia/Bangkok', ...options })
  return (value: string | null) => {
    const time = value ? Date.parse(value) : NaN
    return Number.isNaN(time) ? UNKNOWN : format.format(time)
  }
}

/** 24 ธ.ค. 2569 */
export const formatDate = thai({ dateStyle: 'medium' })
/** 24 ธ.ค. 2569 14:05 */
export const formatDateTime = thai({ dateStyle: 'medium', timeStyle: 'short' })
/** 08/70, as printed on a drug label. */
export const formatExpiry = thai({ month: '2-digit', year: '2-digit' })
