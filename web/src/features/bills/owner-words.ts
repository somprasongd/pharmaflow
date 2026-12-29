import type { OwnerListItem, OwnerListPerson } from '@/api/api.gen.schemas'
import { thaiDay } from '@/local/clock'
import { formatDate, formatDateTime, isReady } from '@/ui/dates'
import { UNKNOWN } from '@/ui/unknown'
import { sellerOf } from './queue-entry'

// What the list for the owner says (test/scenarios/BIL-01.md, from S220 on). It blames nobody: a name that a seller put on a bill proves nothing about whose it is.

export const personOf = (id: number | null, name: string | null) => sellerOf({ sellerId: id, sellerName: name }, false)
export const giverOf = ({ staffId, staffName }: Pick<OwnerListPerson, 'staffId' | 'staffName'>) => (staffId === null ? `${UNKNOWN}ว่าใคร` : personOf(staffId, staffName))
export const claimed = 'คนขายใส่ชื่อนี้ ยังไม่มีการยืนยัน'

/** The server may know more topics than this page, and none is left out. */
export const whatOf = ({ topic, line }: OwnerListItem) => (topic === 'below_cost' ? `ขายต่ำกว่าทุน รายการที่ ${line}` : topic === 'in_date' ? `ยืนยันว่าของยังไม่หมดอายุ รายการที่ ${line}` : (topic as string) !== 'discount' ? 'เรื่องที่หน้านี้ยังไม่มีคำอธิบาย' : line === null ? 'ส่วนลดท้ายบิล' : `ราคาของรายการที่ ${line}`)
/** Nobody could compare the price that somebody set, so it may be higher than the normal one, or the same. */
export const isNotCompared = ({ topic, line, amountSatang }: OwnerListItem) => topic === 'discount' && line !== null && amountSatang === null
/** Only when it is not of the day of the sale, or nobody knows that day. */
export const cameWords = ({ soldAt, receivedAt }: OwnerListItem) => (soldAt !== null && formatDate(soldAt) === formatDate(receivedAt) ? undefined : `มาถึงเซิร์ฟเวอร์ ${formatDateTime(receivedAt)}`)

/** With the names of GET /api/owner-list, and the bill that is open. */
export type Filters = { from: string; to: string; staffId: string; sellerId: string; bill: string }
const isId = (value: string) => /^[1-9]\d{0,14}$/.test(value)
/** Anybody can type something else there. */
export function filtersIn(search: string): Filters {
  const typed = new URLSearchParams(search)
  const its = (name: keyof Filters, isRight: (value: string) => boolean) => { const value = typed.get(name) ?? ''; return isRight(value) ? value : '' }
  return { from: its('from', isReady), to: its('to', isReady), staffId: its('staffId', isId), sellerId: its('sellerId', isId), bill: its('bill', isId) }
}
export const searchOf = (filters: Filters) => { const its = `${new URLSearchParams(Object.entries(filters).filter(([, value]) => value))}`; return its && `?${its}` }

/** The first of the 7 days that end with to, or with today. The server alone would look at 90. */
export const weekTo = (to: string, now: number) => thaiDay((to ? Date.parse(`${to}T00:00:00+07:00`) : now) - 6 * 86_400_000)
