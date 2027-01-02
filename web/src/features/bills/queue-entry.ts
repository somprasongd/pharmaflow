import type { BillQueueEntry, BillQueueKept, BillQueueLine } from '@/api/api.gen.schemas'
import { formatDateTime } from '@/ui/dates'
import { called, satang } from '@/ui/said'
import { UNKNOWN } from '@/ui/unknown'
import { expiredByThen, isUnchecked, type Words, wordsOf } from './queue-words'

// What the page says of one entry of the queue. A device can send any number, so nothing here takes one for right.

export const nameOf = ({ no }: Pick<BillQueueEntry, 'no'>) => `บิล ${called(no) || `${UNKNOWN}เลข`}`
/** What tells what an entry is, also of one that was closed. */
type Of = { billId: number | null; kept: { why: string }[] }
const isOfReturn = (why: string) => why.startsWith('return_')
/** Nothing here is a bill: these are returns that a device made alone, and none could be recorded. */
export const isOnlyReturns = ({ billId, kept }: Of) => billId === null && kept.length > 0 && kept.every(({ why }) => isOfReturn(why))
/** A return with the same event was recorded, so its goods and money may be in already. */
export const hasRecorded = (e: Of) => isOnlyReturns(e) && e.kept.some(({ why }) => why === 'return_other')
export const entryName = (e: Of & Pick<BillQueueEntry, 'no'>) => (isOnlyReturns(e) ? `ใบคืนของ${nameOf(e)}` : nameOf(e))
const cashOf = (n: number | undefined) => satang(n ?? null)
/** Each return that something waits about once, with what was paid in cash and what it is about. */
export const returnsIn = ({ reasons, lines }: BillQueueEntry) => [...new Set(reasons.flatMap(({ returnNo }) => returnNo ?? []))].map((no) => {
  const its = reasons.filter(({ returnNo }) => returnNo === no)
  return { no, cash: cashOf(its[0]?.returnedCashSatang), about: its.map(({ why, line, qty }) => [
    line !== undefined && `บรรทัดที่ ${line} ${called(lines.find((each) => each.line === line)?.name ?? '') || UNKNOWN}`, wordsOf(why)[0], qty !== undefined && `${qty.toLocaleString('en-US')} หน่วยฐาน`].filter(Boolean).join(' · ')) }
})
/** What a reason says next to the others of its bill. Every page takes the words from here, so that no two say something else of one bill. */
export const wordsIn = ({ reasonCounts, kept = [] }: { reasonCounts: { why: string }[]; kept?: { why: string }[] }, why: string): Words => (why === 'expired_when_sold' && reasonCounts.some((each) => each.why === 'sold_at_wrong') ? expiredByThen
  : isOfReturn(why) && kept.some((each) => each.why === 'return_other') ? [wordsOf(why)[0], wordsOf('return_other')[1]] : wordsOf(why))

/** isOfDevice: the server did not record who sold, so this is as the device says. */
export const sellerOf = ({ sellerId, sellerName }: Pick<BillQueueKept, 'sellerId' | 'sellerName'>, isOfDevice: boolean) =>
  `${called(sellerName) || (sellerId === null ? UNKNOWN : `${UNKNOWN}ชื่อ (เลข ${sellerId})`)}${isOfDevice && sellerId !== null ? ' ตามที่เครื่องแจ้ง ยังไม่ยืนยัน' : ''}`

export const factsOf = (e: BillQueueEntry): [string, string][] => (isOnlyReturns(e) ? [
  ['คืนเมื่อ', formatDateTime(e.soldAt)], ['เครื่อง', called(e.deviceName) || UNKNOWN], ['คนคืน', sellerOf(e, true)], ['ยอดที่คืน', satang(e.totalSatang)], ['เงินสดที่จ่าย', cashOf(e.kept[0]?.returnedCashSatang)],
] : [
  ['ขายเมื่อ', formatDateTime(e.soldAt)],
  ['เครื่อง', called(e.deviceName) || UNKNOWN],
  ['คนขาย', sellerOf(e, e.billId === null)],
  ...(e.totalSatang !== null && e.totalSatang === e.serverTotalSatang ? [['ยอด', satang(e.totalSatang)]] : [['ยอดของเครื่อง', satang(e.totalSatang)], ['ยอดของเซิร์ฟเวอร์', satang(e.serverTotalSatang)]]) as [string, string][],
])
export const keptWords = (k: BillQueueKept) =>
  `มาถึง ${formatDateTime(k.receivedAt)} จาก ${called(k.deviceName) || UNKNOWN} · ${k.isReadable ? isOfReturn(k.why) ? `ใบคืนของ${nameOf(k)} · คืนเมื่อ ${formatDateTime(k.soldAt)} · คนคืน ${sellerOf(k, true)} · ยอดที่คืน ${satang(k.totalSatang)} · เงินสดที่จ่าย ${cashOf(k.returnedCashSatang)}` : `${nameOf(k)} · ขายเมื่อ ${formatDateTime(k.soldAt)} · คนขาย ${sellerOf(k, true)} · ยอด ${satang(k.totalSatang)}` : `อ่านเนื้อหาไม่ได้ ขนาด ${k.bytes.toLocaleString('en-US')} ไบต์`}`

const sum = (total: number | null, discount: number | null) => `${satang(total)}${discount === 0 ? '' : ` ส่วนลดท้ายบิล ${satang(discount)}`}`
export function lineWords(l: BillQueueLine) {
  const [ofDevice, ofServer] = [sum(l.totalSatang, l.discountSatang), sum(l.serverTotalSatang, l.serverDiscountSatang)]
  return `${called(l.name) || UNKNOWN} ${l.qty.toLocaleString('en-US')} ${called(l.unitName) || UNKNOWN} · ${ofDevice === ofServer && l.totalSatang !== null ? `ยอด ${ofDevice}` : `เครื่อง ${ofDevice} · เซิร์ฟเวอร์ ${ofServer}`}`
}

/** Every kind of reason once, those that nobody looked at last. */
export const whysOf = ({ kept, reasonCounts }: { kept: { why: string }[]; reasonCounts: { why: string }[] }) => [...new Set([...kept, ...reasonCounts].map(({ why }) => why))].toSorted((a, b) => Number(isUnchecked(a)) - Number(isUnchecked(b)))
/** Nothing else is known of it. What this program does not know counts as something else. */
export const isOnlyUnchecked = (e: BillQueueEntry) => e.billId !== null && e.reasonCounts.length > 0 && whysOf(e).every(isUnchecked)

const placeOf = ({ lines, isOfBill }: BillQueueEntry['reasonCounts'][number]) => [isOfBill && 'ทั้งบิล', lines > 0 && `${lines.toLocaleString('en-US')} บรรทัด`].filter(Boolean).join(' และ ')
/** More lines have it than are shown, so another return may have it too. */
const isCut = ({ reasons }: BillQueueEntry, { why, lines }: BillQueueEntry['reasonCounts'][number]) => isOfReturn(why) && lines > new Set(reasons.flatMap((each) => (each.why === why ? each.line ?? [] : []))).size
export const mayHaveMoreReturns = (e: BillQueueEntry) => e.reasonCounts.some((count) => isCut(e, count))
/** Each kind with where it is. */
export const countsOf = (e: BillQueueEntry) => whysOf(e).map((why): [why: string, where: string] => {
  const [count, kept] = [e.reasonCounts.find((each) => each.why === why), e.kept.filter((each) => each.why === why).length]
  const returns = returnsIn({ ...e, reasons: e.reasons.filter((each) => each.why === why) }).map(({ no }) => `ใบคืน ${no}`).join(', ')
  return [why, [count && isCut(e, count) ? `${placeOf(count)} ${returns ? `เห็นเฉพาะ${returns} อาจมีใบคืนอื่น` : 'ยังไม่เห็นว่าเป็นใบคืนใด'}` : returns || (count && placeOf(count)), kept && `${kept.toLocaleString('en-US')} ฉบับที่เก็บไว้`].filter(Boolean).join(' และ ')]
})
/** The kinds of which there is more, or in another place, than in what somebody saw before. */
export const addedTo = (was: BillQueueEntry, now: BillQueueEntry) => {
  const before = new Map(countsOf(was))
  return countsOf(now).flatMap(([why, where]) => (before.get(why) === where ? [] : [why]))
}
