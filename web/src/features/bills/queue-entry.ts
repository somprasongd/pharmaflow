import type { BillQueueEntry, BillQueueKept, BillQueueLine } from '@/api/api.gen.schemas'
import { formatDateTime } from '@/ui/dates'
import { bahtOf } from '@/ui/money'
import { UNKNOWN } from '@/ui/unknown'
import { isUnchecked } from './queue-words'

// What the page says of one entry of the queue. A device can send any number, so nothing here takes one for right.

const satang = (n: number | null) => (n === null ? UNKNOWN : !Number.isSafeInteger(n) ? 'มากเกินกว่าจะแสดง' : n < 0 ? `-${bahtOf(-n)}` : bahtOf(n))
export const nameOf = ({ no }: Pick<BillQueueEntry, 'no'>) => `บิล ${no ?? `${UNKNOWN}เลข`}`

/** isOfDevice: the server did not record who sold, so the name is of whoever has that number now. */
export const sellerOf = ({ sellerId, sellerName }: Pick<BillQueueKept, 'sellerId' | 'sellerName'>, isOfDevice: boolean) =>
  `${sellerName ?? (sellerId === null ? UNKNOWN : `${UNKNOWN}ชื่อ (เลข ${sellerId})`)}${isOfDevice && sellerId !== null ? ' ตามที่เครื่องแจ้ง ยังไม่ยืนยัน' : ''}`

export const factsOf = (e: BillQueueEntry): [string, string][] => [
  ['ขายเมื่อ', formatDateTime(e.soldAt)],
  ['เครื่อง', e.deviceName || UNKNOWN],
  ['คนขาย', sellerOf(e, e.billId === null)],
  ...(e.totalSatang !== null && e.totalSatang === e.serverTotalSatang ? [['ยอด', satang(e.totalSatang)]] : [['ยอดของเครื่อง', satang(e.totalSatang)], ['ยอดของเซิร์ฟเวอร์', satang(e.serverTotalSatang)]]) as [string, string][],
]
export const keptWords = (k: BillQueueKept) =>
  `มาถึง ${formatDateTime(k.receivedAt)} จาก ${k.deviceName || UNKNOWN} · ${k.isReadable ? `${nameOf(k)} · ขายเมื่อ ${formatDateTime(k.soldAt)} · คนขาย ${sellerOf(k, true)} · ยอด ${satang(k.totalSatang)}` : `อ่านเนื้อหาไม่ได้ ขนาด ${k.bytes.toLocaleString('en-US')} ไบต์`}`

const sum = (total: number | null, discount: number | null) => `${satang(total)}${discount === 0 ? '' : ` ส่วนลดท้ายบิล ${satang(discount)}`}`
export function lineWords(l: BillQueueLine) {
  const [ofDevice, ofServer] = [sum(l.totalSatang, l.discountSatang), sum(l.serverTotalSatang, l.serverDiscountSatang)]
  return `${l.name || UNKNOWN} ${l.qty.toLocaleString('en-US')} ${l.unitName || UNKNOWN} · ${ofDevice === ofServer && l.totalSatang !== null ? `ยอด ${ofDevice}` : `เครื่อง ${ofDevice} · เซิร์ฟเวอร์ ${ofServer}`}`
}

/** Every kind of reason once, those that nobody looked at last. */
export const whysOf = ({ kept, reasonCounts }: BillQueueEntry) => [...new Set([...kept, ...reasonCounts].map(({ why }) => why))].toSorted((a, b) => Number(isUnchecked(a)) - Number(isUnchecked(b)))
/** Nothing else is known of it. What this program does not know counts as something else. */
export const isOnlyUnchecked = (e: BillQueueEntry) => e.billId !== null && e.reasonCounts.length > 0 && whysOf(e).every(isUnchecked)

const placeOf = ({ lines, isOfBill }: BillQueueEntry['reasonCounts'][number]) => [isOfBill && 'ทั้งบิล', lines > 0 && `${lines.toLocaleString('en-US')} บรรทัด`].filter(Boolean).join(' และ ')
/** Each kind with where it is. */
export const countsOf = (e: BillQueueEntry) => whysOf(e).map((why): [why: string, where: string] => {
  const [count, kept] = [e.reasonCounts.find((each) => each.why === why), e.kept.filter((each) => each.why === why).length]
  return [why, [count && placeOf(count), kept && `${kept.toLocaleString('en-US')} ฉบับที่เก็บไว้`].filter(Boolean).join(' และ ')]
})
/** The kinds of which there is more, or in another place, than in what somebody saw before. */
export const addedTo = (was: BillQueueEntry, now: BillQueueEntry) => {
  const before = new Map(countsOf(was))
  return countsOf(now).flatMap(([why, where]) => (before.get(why) === where ? [] : [why]))
}
