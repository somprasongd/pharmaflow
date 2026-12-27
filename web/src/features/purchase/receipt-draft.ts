import type { FieldProblem, GoodsReceiptDetails, GoodsReceiptLine, GoodsReceiptNewPrice, GoodsReceiptUnit, GoodsReceiptVoiding, TaxMode } from '@/api/api.gen.schemas'
import { countOf, same } from '@/ui/answers'
import { formatDate, formatDateTime, isDay } from '@/ui/dates'
import { bahtOf, satangOf } from '@/ui/money'
import { codeOf } from '@/ui/scan'
import { UNKNOWN } from '@/ui/unknown'
import { asKept } from './supplier-forms'

// A draft as it stands in the fields. Empty: not known.

type Typed = 'qty' | 'freeQty' | 'unitPrice' | 'lineTotal' | 'lineDiscount' | 'lotNo' | 'madeOn' | 'expiresOn'
export type LineDraft = Record<Typed, string> & {
  key: string
  productId: number
  /** As the person saw it. Only a person puts another one here. */
  unit: GoodsReceiptUnit | null
  /** The one of the two that the page worked out from the other. */
  worked?: 'unitPrice' | 'lineTotal'
}
/** A price that the shop may ask from now on for one of a unit. unit, seenSatang: what stood beside the field then, and only a person puts others here. */
export type PriceDraft = { productId: number; unit: GoodsReceiptUnit; seenSatang: number | null; typed: string }
type Head = 'billNo' | 'receivedOn' | 'dueOn' | 'vatRate' | 'billDiscount' | 'billTotal'
export type ReceiptDraft = Record<Head, string> & { supplierId: number | null; taxMode: TaxMode; lines: LineDraft[]; /** Also of a product whose line was taken out: it may come back. */ prices: PriceDraft[] }

export const headNames: Record<Head | 'supplierId' | 'taxMode', string> = {
  supplierId: 'ผู้ขาย', billNo: 'เลขที่บิลผู้ขาย', receivedOn: 'วันที่รับ', dueOn: 'ครบกำหนดจ่าย', taxMode: 'ภาษีในบิลนี้', vatRate: 'อัตรา VAT ของบิล (%)', billDiscount: 'ส่วนลดท้ายบิล', billTotal: 'ยอดท้ายบิลผู้ขาย',
}
export const taxModes: [TaxMode, string][] = [['unknown', UNKNOWN], ['none', 'ไม่มี VAT'], ['included', 'ราคารวม VAT แล้ว'], ['added', 'VAT แยกท้ายบิล']]

/** crypto.randomUUID is only there with https or on this machine, and the shop may use neither. */
export function newKey() {
  const hex = [...crypto.getRandomValues(new Uint8Array(16))].map((each, i) => (i === 6 ? (each & 15) | 64 : i === 8 ? (each & 63) | 128 : each).toString(16).padStart(2, '0')).join('')
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-')
}

const blank: Record<Typed, string> = { qty: '', freeQty: '', unitPrice: '', lineTotal: '', lineDiscount: '', lotNo: '', madeOn: '', expiresOn: '' }
let made = 0
export const lineOf = (productId: number, unit: GoodsReceiptUnit | null): LineDraft => ({ ...blank, key: `${++made}`, productId, unit })
export const unitText = ({ unitName, unitFactor, baseUnit }: GoodsReceiptUnit) => `${unitName} (${unitFactor.toLocaleString('en-US')} ${baseUnit})`

/** Where a price stands: nobody says that a tablet has one tablet. */
export const priceUnit = (unit: GoodsReceiptUnit) => (unit.unitName === unit.baseUnit ? unit.unitName : unitText(unit))
/** The whole unit and not only its id: one that got another name meanwhile must not look like the one that was typed in. */
export const unitKey = (unit: GoodsReceiptUnit) => JSON.stringify([unit.unitId, unit.unitName, unit.unitFactor, unit.baseUnit])
/** The new prices of the products in the draft, in the order of the server. */
export const pricesOf = ({ lines, prices }: ReceiptDraft) => prices.filter((each) => lines.some(({ productId }) => productId === each.productId)).toSorted((a, b) => a.unit.unitId - b.unit.unitId)
/** One for each unit. Nothing typed is no new price. */
export const withPrice = (prices: PriceDraft[], next: PriceDraft) => [...prices.filter(({ unit }) => unit.unitId !== next.unit.unitId), ...(next.typed.trim() ? [next] : [])]

const baht = (satang: number | null) => (satang === null ? '' : bahtOf(satang))
const text = (value: string | number | null) => `${value ?? ''}`
/** Who voided a receipt, when and why. */
export const voidedText = ({ by, at, reason }: GoodsReceiptVoiding) => `ยกเลิกโดย ${by ?? UNKNOWN} เมื่อ ${formatDateTime(at)} เหตุผล: ${reason}`
export const hasVAT = (mode: TaxMode) => mode === 'included' || mode === 'added'

export const draftOf = (d: GoodsReceiptDetails): ReceiptDraft => ({
  supplierId: d.supplierId, billNo: text(d.billNo), receivedOn: text(d.receivedOn), dueOn: text(d.dueOn), taxMode: d.taxMode, vatRate: baht(d.vatRate), billDiscount: baht(d.billDiscount), billTotal: baht(d.billTotal),
  lines: d.lines.map((l) => ({
    ...lineOf(l.productId, l.unitId === null ? null : { unitId: l.unitId, unitName: l.unitName ?? '', unitFactor: l.unitFactor ?? 0, baseUnit: l.baseUnit ?? '' }),
    qty: text(l.qty), freeQty: text(l.freeQty), unitPrice: baht(l.unitPrice), lineTotal: baht(l.lineTotal), lineDiscount: baht(l.lineDiscount), lotNo: text(l.lotNo), madeOn: text(l.madeOn), expiresOn: text(l.expiresOn),
  })),
  prices: (d.newPrices ?? []).map(({ productId, unitId, unitName, unitFactor, baseUnit, seenSatang, priceSatang }) => ({ productId, unit: { unitId, unitName, unitFactor, baseUnit }, seenSatang, typed: bahtOf(priceSatang) })),
})

/** Said under a text that may be right all the same. */
export const codeHint = (typed: string) => (/^\d{12,14}$/.test(codeOf(typed)) ? 'ยาวเท่าเลขบาร์โค้ด ดูว่าไม่ได้ยิงผิดช่อง' : undefined)
/** As the server has it: the most that a price can be. */
const mostPrice = 100_000_000
const words = (typed: string) => asKept('', typed) || null

/** What to send, and what cannot be sent as it was typed. The fields have the names of the server. */
export function detailsOf(draft: ReceiptDraft): { details: GoodsReceiptDetails; wrong: FieldProblem[] } {
  const wrong: FieldProblem[] = []
  const read = (as: (typed: string) => number | null | undefined, most: number, message: string) => (field: string, typed: string) => {
    const value = as(typed)
    // The server refuses too much. This says why it may be so much, also when the digits stand after another number.
    const isCode = /\d{8}$/.test(codeOf(typed)) && (value === undefined || (value ?? 0) > most || typed.trim().startsWith('0'))
    if (value === undefined || isCode) wrong.push({ field: `details.${field}`, message: isCode ? 'น่าจะเป็นเลขบาร์โค้ด ลบแล้วใส่ค่าของช่องนี้ และยิงกล่องอีกครั้ง' : message })
    return value ?? null
  }
  const money = read(satangOf, 1_000_000_000, 'ใส่จำนวนเงิน เช่น 120.50 หรือเว้นว่างถ้าไม่ทราบ')
  const priceWrong = 'ใส่ราคามากกว่า 0 ไม่เกิน 1,000,000 บาท ทศนิยมไม่เกิน 2 ตำแหน่ง หรือลบทั้งช่อง'
  const asPrice = read(satangOf, mostPrice, priceWrong)
  const price = (field: string, typed: string) => {
    const value = asPrice(field, typed) ?? 0
    if ((value < 1 || value > mostPrice) && !wrong.some((each) => each.field === `details.${field}`)) wrong.push({ field: `details.${field}`, message: priceWrong })
    return value
  }
  const day = (field: string, typed: string) => {
    if (!typed) return null
    // Also a year that is only half typed, such as 0002, and one of the Buddhist era. The server takes the same years.
    if (isDay(typed) && typed > '2000' && typed < '2400') return typed
    wrong.push({ field: `details.${field}`, message: 'ใส่วัน เดือน และปีให้ครบ ปีเป็น ค.ศ. 4 หลัก เช่น 2027 หรือเว้นว่างทั้งช่องถ้าไม่ทราบ' })
    return null
  }
  const count = read(countOf, 1_000_000, 'ใส่จำนวนเต็ม เช่น 12 หรือเว้นว่างถ้าไม่ทราบ')
  const details: GoodsReceiptDetails = {
    supplierId: draft.supplierId, billNo: words(draft.billNo), receivedOn: day('receivedOn', draft.receivedOn), dueOn: day('dueOn', draft.dueOn), taxMode: draft.taxMode,
    vatRate: hasVAT(draft.taxMode) ? read(satangOf, 10_000, 'ใส่อัตราเป็นเปอร์เซ็นต์ เช่น 7 หรือเว้นว่าง')('vatRate', draft.vatRate) : null,
    billDiscount: money('billDiscount', draft.billDiscount), billTotal: money('billTotal', draft.billTotal),
    lines: draft.lines.map((l, i): GoodsReceiptLine => ({
      productId: l.productId, unitId: l.unit?.unitId ?? null, unitName: l.unit?.unitName ?? null, unitFactor: l.unit?.unitFactor ?? null, baseUnit: l.unit?.baseUnit ?? null,
      qty: count(`lines.${i}.qty`, l.qty), freeQty: count(`lines.${i}.freeQty`, l.freeQty),
      unitPrice: money(`lines.${i}.unitPrice`, l.unitPrice), lineTotal: money(`lines.${i}.lineTotal`, l.lineTotal), lineDiscount: money(`lines.${i}.lineDiscount`, l.lineDiscount),
      lotNo: words(l.lotNo), madeOn: day(`lines.${i}.madeOn`, l.madeOn), expiresOn: day(`lines.${i}.expiresOn`, l.expiresOn),
    })),
    // Always there: without it the server keeps those that were taken out.
    newPrices: pricesOf(draft).map(({ productId, unit: { unitId, unitName, unitFactor, baseUnit }, seenSatang, typed }, i): GoodsReceiptNewPrice => ({ productId, unitId, unitName, unitFactor, baseUnit, seenSatang, priceSatang: price(`newPrices.${i}.priceSatang`, typed) })),
  }
  return { details, wrong }
}
/** What the server sent, so that it can be compared with what this page sends. */
export const asSent = (details: GoodsReceiptDetails) => detailsOf(draftOf(details)).details

function work(line: LineDraft, target: 'unitPrice' | 'lineTotal') {
  const [qty, from] = [countOf(line.qty), satangOf(target === 'lineTotal' ? line.unitPrice : line.lineTotal)]
  if (!qty || from === null || from === undefined) return ''
  return bahtOf(target === 'lineTotal' ? from * qty : Math.floor((2 * from + qty) / (2 * qty)))
}

/** Puts what somebody typed in a line, and works out the price or the amount from the other. What a person typed there never changes. */
export function typedIn(line: LineDraft, part: Partial<LineDraft>): LineDraft {
  const next = { ...line, ...part }
  const typed = 'unitPrice' in part ? 'unitPrice' : 'lineTotal' in part ? 'lineTotal' : undefined
  if (!typed && !('qty' in part)) return next
  if (typed === next.worked) delete next.worked
  const target = next.worked ?? (!next.lineTotal && next.unitPrice ? 'lineTotal' : !next.unitPrice && next.lineTotal ? 'unitPrice' : undefined)
  if (!target || target === typed) return next
  next[target] = work(next, target)
  if (next[target]) next.worked = target
  else delete next.worked
  return next
}

/** What the lines come to, without a VAT that the bill adds. Null: not known. */
export function sumOf({ lines, billDiscount }: GoodsReceiptDetails) {
  const known = lines.flatMap((l) => (l.lineTotal === null || l.lineDiscount === null ? [] : l.lineTotal - l.lineDiscount))
  if (known.length < lines.length || lines.length === 0) return { lines: null, all: null }
  const sum = known.reduce((a, b) => a + b, 0)
  return { lines: sum, all: billDiscount === null ? null : sum - billDiscount }
}

/** What must be known before the goods come in. 0 is an answer, and empty is none. */
export function neededIn({ supplierId, receivedOn, lines }: GoodsReceiptDetails) {
  const numbers = lines.flatMap(({ unitId, qty, freeQty }, i) => (unitId === null || qty === null || freeQty === null ? [i + 1] : [])).join(', ')
  return [supplierId === null && headNames.supplierId, !receivedOn && headNames.receivedOn, numbers && `หน่วย จำนวนซื้อ และแถมของบรรทัด ${numbers} (ไม่มีแถมใส่ 0)`].filter(Boolean).join(' · ')
}

const noAmount = (l: GoodsReceiptLine) => l.lineTotal === null || l.lineDiscount === null
/**
 * What is not known and does not stop the goods, and what comes of that. When a cost is unknown: costsOf in
 * internal/modules/purchase/cost.go. costs: what the server works out now, only for who may see costs. Without them
 * this page does not know what the shop said about VAT, so it says what it depends on.
 */
export function missingIn({ billNo, dueOn, taxMode, vatRate, billDiscount, lines }: GoodsReceiptDetails, costs?: (number | null)[]): string[] {
  const numbers = (is: (line: GoodsReceiptLine, index: number) => boolean) => lines.flatMap((line, i) => (is(line, i) ? [i + 1] : [])).join(', ')
  const [noValue, noLot, noCost] = [numbers(noAmount), numbers((l) => l.lotNo === null || l.expiresOn === null), numbers((_, i) => costs?.[i] === null)]
  const all = [taxMode === 'unknown' && headNames.taxMode, billDiscount === null && headNames.billDiscount].filter(Boolean).join('และ')
  const everyLine = 'ทุนของทุกบรรทัดที่ยอดไม่เป็น 0 จะเป็น “ไม่ทราบ”'
  // A line of 0 costs 0 whatever the tax is, so only another one shows that the server knows enough about it.
  const isTaxKnown = !!costs && lines.some((l, i) => typeof costs[i] === 'number' && !noAmount(l) && l.lineTotal !== l.lineDiscount)
  const tax = [vatRate === null && 'ไม่ได้ใส่อัตรา VAT ของบิล จะใช้อัตราที่ร้านตั้งไว้', !isTaxKnown && `ถ้าร้านยังไม่ได้ตั้งว่าจด VAT หรือไม่${vatRate === null ? ' หรือยังไม่ได้ตั้งอัตรา' : ''} ${everyLine}`].filter(Boolean).join(' · ')
  return [
    noCost && `ตามข้อมูลตอนนี้ ทุนของบรรทัด ${noCost} จะเป็น “ไม่ทราบ”`,
    all && `ไม่ทราบ${all}: ${everyLine}`,
    hasVAT(taxMode) && tax && `บิลมี VAT: ${tax}`,
    noValue && `ไม่ทราบยอดหรือส่วนลดของบรรทัด ${noValue}: ${billDiscount ? `มีส่วนลดท้ายบิลที่ต้องแบ่ง ${everyLine}` : 'ทุนของบรรทัดนั้นจะเป็น “ไม่ทราบ”'}`,
    noLot && `ไม่มีเลข Lot หรือวันหมดอายุของบรรทัด ${noLot}: ขึ้นงานค้างจนกว่าจะเติม ถ้าไม่รู้วันหมดอายุ โปรแกรมกันการขายยาหมดอายุให้ไม่ได้ ดูที่กล่องแล้วใส่ตอนนี้ อย่าเดา`,
    !billNo && 'ไม่มีเลขที่บิล: เตือนไม่ได้ถ้ารับบิลนี้ซ้ำ',
    !dueOn && 'ไม่ทราบวันครบกำหนดจ่าย',
  ].filter((each) => typeof each === 'string' && each !== '') as string[]
}

const shown = (value: string) => value || UNKNOWN
const partsOf = ({ productId, unit, ...l }: LineDraft, nameOf: (product: number) => string): [string, string][] => [
  ['สินค้า', nameOf(productId)], ['หน่วย', unit ? unitText(unit) : UNKNOWN], ['ซื้อ', shown(l.qty)], ['แถม', shown(l.freeQty)], ['ราคา', shown(l.unitPrice)], ['ยอด', shown(l.lineTotal)], ['ส่วนลด', shown(l.lineDiscount)],
  ['Lot', shown(l.lotNo)], ['ผลิต', formatDate(l.madeOn || null)], ['หมดอายุ', formatDate(l.expiresOn || null)],
]
function lineSays(there: LineDraft | undefined, here: LineDraft | undefined, nameOf: (product: number) => string) {
  const [theirs, mine] = [there && partsOf(there, nameOf), here && partsOf(here, nameOf)]
  if (there && theirs && mine) return `${nameOf(there.productId)} ${theirs.flatMap(([name, value], i) => (value === mine[i]?.[1] ? [] : `${name} คนอื่นบันทึก ${value} จอนี้ ${mine[i]?.[1]}`)).join(' · ')}`
  return `มีเฉพาะที่${theirs ? 'คนอื่นบันทึก' : 'จอนี้'} ${(theirs ?? mine ?? []).map((part) => part.join(' ')).join(' · ')}`
}

/** Also what it was typed next to: with the same price that may be all that differs. */
const priceSays = (one?: PriceDraft) => (one ? `${one.typed} (เดิม ${one.seenSatang === null ? 'ยังไม่ตั้ง' : bahtOf(one.seenSatang)})` : 'ไม่มี')
/** here: what mine comes to when it is sent, so 110 is 110.00. */
function priceDifferences(there: PriceDraft[], here: PriceDraft[], mine: PriceDraft[], nameOf: (product: number) => string) {
  const of = (all: PriceDraft[], id: number) => all.find(({ unit }) => unit.unitId === id)
  return [...new Map([...there, ...here].map((each) => [each.unit.unitId, each]))].filter(([id]) => !same(of(there, id), of(here, id)))
    .map(([id, { productId, unit }]) => `ราคาขายใหม่ ${nameOf(productId)} ${priceUnit(unit)}: คนอื่นบันทึก ${priceSays(of(there, id))} จอนี้ ${priceSays(of(mine, id))}`)
}

/** Everything in which what somebody else saved is not as on this screen. */
export function differences(theirs: GoodsReceiptDetails, mine: ReceiptDraft, nameOf: (product: number) => string): string[] {
  const [there, here] = [draftOf(theirs), draftOf(detailsOf(mine).details)]
  const say = (name: keyof typeof headNames, { [name]: value }: ReceiptDraft) => {
    if (name === 'taxMode') return taxModes.find(([mode]) => mode === value)?.[1] ?? UNKNOWN
    return name === 'receivedOn' || name === 'dueOn' ? formatDate(value as string || null) : shown(text(value))
  }
  const heads = (Object.keys(headNames) as (keyof typeof headNames)[]).filter((name) => there[name] !== here[name])
    .map((name) => (name === 'supplierId' ? 'ผู้ขายเป็นคนละราย' : `${headNames[name]}: คนอื่นบันทึก ${say(name, there)} จอนี้ ${say(name, mine)}`))
  const lines = Array.from({ length: Math.max(theirs.lines.length, mine.lines.length) }, (_, i) => i)
    .filter((i) => !same({ ...there.lines[i], key: '' }, { ...here.lines[i], key: '' }))
    .map((i) => `บรรทัด ${i + 1}: ${lineSays(there.lines[i], here.lines[i], nameOf)}`)
  return [...heads, ...lines, ...priceDifferences(there.prices, here.prices, pricesOf(mine), nameOf)]
}
