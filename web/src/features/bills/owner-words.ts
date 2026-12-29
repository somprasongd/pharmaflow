import type { OwnerListItem, OwnerListPerson } from '@/api/api.gen.schemas'
import { thaiDay } from '@/local/clock'
import { formatDate, formatDateTime, isReady } from '@/ui/dates'
import { called } from '@/ui/said'
import { UNKNOWN } from '@/ui/unknown'
import { sellerOf } from './queue-entry'

// What the list for the owner says (test/scenarios/BIL-01.md, from S220 on). It blames nobody: a name that a seller put on a bill proves nothing about whose it is.

export const personOf = (id: number | null, name: string | null) => sellerOf({ sellerId: id, sellerName: name }, false)
export const giverOf = ({ staffId, staffName }: Pick<OwnerListPerson, 'staffId' | 'staffName'>) => (staffId === null ? `${UNKNOWN}ว่าใคร` : personOf(staffId, staffName))
/** Of an override the server looked at the PIN, and only says that it does not hold, never why. */
export const claimOf = ({ topic }: Pick<OwnerListPerson, 'topic'>) => (topic === 'override' ? 'เซิร์ฟเวอร์ยืนยันไม่ได้ว่าเป็นคนนี้' : 'คนขายใส่ชื่อนี้ ยังไม่มีการยืนยัน')

/** The server may know more topics than this page, and none is left out. */
export const whatOf = ({ topic, line, productName }: OwnerListItem) => (topic === 'new_product' ? `เพิ่มสินค้าใหม่ ${called(productName ?? '') || `${UNKNOWN}ชื่อ`} รายการที่ ${line}` : topic === 'below_cost' ? `ขายต่ำกว่าทุน รายการที่ ${line}` : topic === 'in_date' ? `ยืนยันว่าของยังไม่หมดอายุ รายการที่ ${line}` : topic === 'override' ? topics.override! : (topic as string) !== 'discount' ? 'เรื่องที่หน้านี้ยังไม่มีคำอธิบาย' : line === null ? 'ส่วนลดท้ายบิล' : `ราคาของรายการที่ ${line}`)
/** Nobody could compare the price that somebody set, so it may be higher than the normal one, or the same. */
export const isNotCompared = ({ topic, line, amountSatang }: OwnerListItem) => topic === 'discount' && line !== null && amountSatang === null
/** Only when it is not of the day of the sale, or nobody knows that day. */
export const cameWords = ({ soldAt, receivedAt }: Pick<OwnerListItem, 'soldAt' | 'receivedAt'>) => (soldAt !== null && formatDate(soldAt) === formatDate(receivedAt) ? undefined : `มาถึงเซิร์ฟเวอร์ ${formatDateTime(receivedAt)}`)

/** What can be chosen, by the names that the server has for it. */
export const topics: Partial<Record<string, string>> = { discount: 'ลดหรือแก้ราคา', override: 'ขายต่อทั้งที่ถูกกั้น', in_date: 'ยืนยันว่ายังไม่หมดอายุ', below_cost: 'ขายต่ำกว่าทุน', new_product: 'เพิ่มสินค้าจากหน้าขาย' }

/** With the names of GET /api/owner-list, and the bill that is open. */
export type Filters = { from: string; to: string; staffId: string; sellerId: string; topic: string; bill: string }
const isId = (value: string) => /^[1-9]\d{0,14}$/.test(value)
/** Anybody can type something else there. Who may not see costs gets no word of that topic. */
export function filtersIn(search: string, seesCosts: boolean): Filters {
  const typed = new URLSearchParams(search)
  const its = (name: keyof Filters, isRight: (value: string) => boolean) => { const value = typed.get(name) ?? ''; return isRight(value) ? value : '' }
  const topic = its('topic', (value) => Object.hasOwn(topics, value) && (seesCosts || value !== 'below_cost'))
  return { from: its('from', isReady), to: its('to', isReady), staffId: topic === 'below_cost' ? '' : its('staffId', isId), sellerId: its('sellerId', isId), topic, bill: its('bill', isId) }
}
export const searchOf = (filters: Filters) => { const its = `${new URLSearchParams(Object.entries(filters).filter(([, value]) => value))}`; return its && `?${its}` }

/** The first of the 7 days that end with to, or with today. The server alone would look at 90. */
export const weekTo = (to: string, now: number) => thaiDay((to ? Date.parse(`${to}T00:00:00+07:00`) : now) - 6 * 86_400_000)
