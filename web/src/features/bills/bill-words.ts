import type { BillCostPart, BillInList, BillLine, BillLot, BillPayment, SalesScope } from '@/api/api.gen.schemas'
import { withDigits } from '@/ui/answers'
import { formatDate, formatDateTime, isReady } from '@/ui/dates'
import { bahtOf } from '@/ui/money'
import { kinds, legalClasses, type Options } from '@/ui/product-words'
import { called, count, methods, satang } from '@/ui/said'
import { isNumber } from '@/ui/scan'
import { UNKNOWN } from '@/ui/unknown'

// What the list of bills and one bill say (test/scenarios/BIL-01.md, from S150 on). A device can send anything, so nothing here takes a value for right.

export type LookFor = 'no' | 'product' | 'barcode'
export const lookFor: [LookFor, string][] = [['no', 'ท้ายเลขบิล'], ['product', 'ชื่อสินค้า'], ['barcode', 'บาร์โค้ด']]
/** What somebody most likely looks for. isCode: a scanner read it, or it is all digits. The number of a bill ends with six digits, or a few more. */
export function likely(q: string, isCode: boolean): LookFor {
  const text = withDigits(q)
  if (/^\d{1,7}$/.test(text) || /^[A-Z\d-]*-\d{6,}$/i.test(text)) return 'no'
  return isCode || isNumber(text) ? 'barcode' : 'product'
}

/** What a page says of whose bills it has: own to who sees only theirs, nothing to who sees all, and anybody when the server did not say which. */
export const ofScope = (scope: SalesScope | undefined, own: string, anybody: string) => (scope === 'all' ? '' : scope === 'own' ? own : anybody)
/** Of the prescription of a bill. sees: who may not is told how much is missing and nothing else. */
export type PaperRights = { sees: boolean; fills: boolean; /** Who is here, and on which device. Not there: nobody knows. */ me?: { id: number; device: string } | undefined }
/** As the server decides it. */
export const paperRights = (has: (right: 'view-health' | 'open-health-when-needed' | 'edit-drug-register') => boolean, me?: PaperRights['me']): PaperRights => ({ me, sees: has('view-health') || has('open-health-when-needed'), fills: has('view-health') && has('edit-drug-register') })

const methodOf = (method: string | null) => methods.find(([each]) => each === method)?.[1] ?? `วิธี${UNKNOWN}`
export const paidBy = ({ methods: all }: BillInList) => all.map(methodOf).join(' + ')

/** Without days in the answer, every day was looked at. isDefault: nobody chose the days. */
export const rangeWords = ({ from, to }: { from?: string; to?: string }, isDefault: boolean) => { const days = `${formatDate(from ?? null)} ถึง ${formatDate(to ?? null)}`; return !from || !to ? 'บิลทุกวัน' : isDefault ? `บิล 90 วันล่าสุด (${days})` : `บิลวันที่ ${days}` }

/** With the names of GET /api/bills, and the bill that is open. What is searched is never in the address: it may be the name of a product. */
export type Filters = { from: string; to: string; method: string; deviceId: string; sellerId: string; waiting: string; bill: string }
const isId = (value: string) => /^[1-9]\d{0,14}$/.test(value)
/** Only what this person may ask for. Anybody can type something else there. */
export function filtersIn(search: string, { mayRefund, mayManage }: { mayRefund: boolean; mayManage: boolean }): Filters {
  const typed = new URLSearchParams(search)
  const its = (name: keyof Filters, isRight: (value: string) => boolean) => { const value = typed.get(name) ?? ''; return isRight(value) ? value : '' }
  return {
    from: its('from', isReady), to: its('to', isReady), method: its('method', (value) => methods.some(([each]) => each === value)),
    deviceId: its('deviceId', (value) => mayManage && isId(value)), sellerId: its('sellerId', (value) => mayManage && isId(value)), waiting: its('waiting', (value) => mayRefund && value === 'true'), bill: its('bill', isId),
  }
}
export const searchOf = (filters: Filters) => { const its = `${new URLSearchParams(Object.entries(filters).filter(([, value]) => value))}`; return its && `?${its}` }

export const unitOf = ({ unitName }: Pick<BillLine, 'unitName'>) => called(unitName) || `หน่วย${UNKNOWN}`
/** Without a price that somebody set, the price is what the total is for the quantity. */
export function priceOf({ setPriceSatang: set, totalSatang: total, qty, unitName }: BillLine) {
  if (set !== null) return `${satang(set)} ตั้งเอง`
  if (total === null) return UNKNOWN
  return qty > 0 && total % qty === 0 ? satang(total / qty) : `${satang(total)} ต่อ ${count(qty)} ${unitOf({ unitName })}`
}
const lotName = ({ lotNo, expiresOn }: Pick<BillLot, 'lotNo' | 'expiresOn'>) => `Lot ${called(lotNo) || UNKNOWN} หมดอายุ ${formatDate(expiresOn)}`
/** That the server took it, never what the device showed: that of a bill without the server is not known (S315). */
function changeOf({ isCorrected, change }: BillLot) {
  if (!change) return isCorrected ? ' · มีคนแก้ Lot นี้หลังรับเข้า เลขและวันหมดอายุเหมือนตอนเซิร์ฟเวอร์ตัดสต็อก' : ''
  const { was, takenAt, correctedAt } = change
  const then = `ตอนเซิร์ฟเวอร์ตัดสต็อกเมื่อ ${formatDateTime(takenAt)}`
  return ` · มีคนแก้ Lot นี้ล่าสุดเมื่อ ${formatDateTime(correctedAt)} · ${was ? `${then} เป็น ${lotName(was)}` : `${UNKNOWN}ว่า${then} เป็นค่าใด เพราะบอกไม่ได้ว่าตัดก่อนหรือหลังมีคนแก้`}`
}
const lotOf = (lot: BillLot) => `${lot.filledAt ? `เติมของที่ขาดเมื่อ ${formatDateTime(lot.filledAt)} จาก ` : ''}${lotName(lot)} จำนวน ${count(lot.qty)} หน่วยฐาน${changeOf(lot)}`
export function lotsOf({ lots, qtyBase }: BillLine) {
  const [later, sold] = [true, false].map((isLater) => lots.filter(({ filledAt }) => !!filledAt === isLater)) as [BillLot[], BillLot[]]
  const left = qtyBase === null ? null : qtyBase - sold.reduce((n, { qty }) => n + qty, 0)
  return [...sold.map(lotOf), ...(left === null ? [`${UNKNOWN}ว่าตัดครบหรือไม่`] : left > 0 ? [`ตอนขายไม่ได้ตัดจาก Lot ใด ${count(left)} หน่วยฐาน`] : []), ...later.map(lotOf)]
}
const wordIn = (options: Options, code: string | undefined) => options.find(([each]) => each === code)?.[1] ?? (called(code ?? null) || UNKNOWN)
/** What somebody said at the till that the product is, and what it is now, to compare (test/scenarios/POS-03.md, S112). What it is now only for who sees why a bill waits. */
export function classWords({ classSaid: said, check }: BillLine) {
  const { kindNow: kind, legalClassNow, hasBarcode } = check ?? {}
  const now = kind === undefined ? UNKNOWN : [wordIn(kinds, kind), ...(kind === 'drug' ? [wordIn(legalClasses, legalClassNow)] : [])].join(' · ')
  return [
    ...(said ? [`ระบุที่หน้าขายว่าเป็น ${wordIn(legalClasses, said.legalClass)} โดย ${called(said.saidBy) || UNKNOWN} เมื่อ ${formatDateTime(said.saidAt)}`] : []),
    ...(check && (said || kind !== undefined) ? [`${hasBarcode ? 'สินค้าที่มีบาร์โค้ดนี้' : 'สินค้านี้'}ตอนนี้เป็น ${now}`] : []),
  ]
}
/** In satang as text, with up to 6 decimals. All of them are told. */
export function costOf(text: string | null | undefined) {
  const [, minus = '', whole, part = ''] = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text ?? '') ?? []
  return whole === undefined ? UNKNOWN : `${minus}${bahtOf(Number(whole))}${part.replace(/0+$/, '')}`
}
/** Why the cost is not only that of the lots at the sale. */
export const costNotes = (part: BillCostPart | undefined) => [
  ...(part?.laterQty ? [`เติมทุนของ ${count(part.laterQty)} หน่วยฐานที่รู้ Lot ทีหลัง`] : []),
  ...(part?.returnedQty ? [`ไม่รวม ${count(part.returnedQty)} หน่วยฐานที่คืนก่อนรับเข้า`] : []),
]
export const payWords = ({ method, channel, amountSatang, tenderedSatang, changeSatang, confirmerId, confirmerName }: BillPayment) => [
  `${called(channel) || methodOf(method)} ${satang(amountSatang)}`,
  ...(method === 'cash' || tenderedSatang !== null || changeSatang !== null ? [`รับมา ${satang(tenderedSatang)}`, `เงินทอน ${satang(changeSatang)}`] : []),
  ...(method === 'cash' ? [] : [`คนยืนยันว่าเงินเข้า ${called(confirmerName) || (confirmerId === null ? UNKNOWN : `${UNKNOWN}ชื่อ (เลข ${confirmerId})`)}`]),
].join(' · ')
