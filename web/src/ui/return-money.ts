import type { BillLine, BillPayment, BillReturn, BillReturnable, BillReturnedPayment, BillReturnLine, BillReturns } from '@/api/api.gen.schemas'
import { countOf } from './answers'
import { called, count, methods, satang } from './said'
import { UNKNOWN } from './unknown'

// What a customer gets back, before anybody asks for it (test/scenarios/BIL-03.md, S41 to S48, S57 to S59 and S99), for the page of bills and for a device without its server. The server reckons it again.

/** What counts of a bill and its lines here. The page of bills has all of them, and a device without its server only this much. */
export type Goods = Pick<BillLine, 'line' | 'name' | 'unitName' | 'qty' | 'qtyBase' | 'totalSatang'>
export type Paid = Pick<BillPayment, 'method' | 'channel' | 'amountSatang'>
export type ToGive = Pick<BillReturns, 'paidSatang' | 'cashStepSatang' | 'lines'> & { returns: readonly Pick<BillReturn, 'amountSatang' | 'payments'>[] }

/** How a line is counted: in the unit that was sold, of per base units. When nobody can tell how many those are, only in the base unit. */
export interface Unit { name: string; per: number }
export const base = 'หน่วยฐาน'
function unitIn({ unitName, qty, qtyBase }: Pick<BillLine, 'unitName' | 'qty' | 'qtyBase'>): Unit {
  const per = qty > 0 && qtyBase !== null ? qtyBase / qty : NaN
  return unitName.trim() && Number.isSafeInteger(per) && per > 0 ? { name: unitName, per } : { name: base, per: 1 }
}
/** What a line is called, and how it is counted. One product may be there twice, for another price, so then it also says which line. */
export const goodsOf = (lines: readonly Goods[]) => (n: number) => {
  const its = lines.find(({ line }) => line === n)
  const name = called(its?.name ?? null) || `รายการที่ ${n} ${UNKNOWN}ชื่อ`
  const isTwice = its && lines.some((each) => each !== its && called(each.name) === name)
  return { name: isTwice ? `${name} (รายการที่ ${n}: ${count(its.qty)} ${called(its.unitName)} ยอด ${satang(its.totalSatang)})` : name, unit: its ? unitIn(its) : { name: base, per: 1 } }
}
/** How many of a line are not back yet and cannot come back now, as they are in no lot. */
export const stuckOf = ({ why, qtyBase, lacksQty, returnedNoLotQty = 0 }: BillReturnable) => Math.max(0, (lacksQty || (why ? qtyBase ?? Infinity : 0)) - returnedNoLotQty)
/** Why that is, and what to do. */
export const whyStuck = (its: BillReturnable) => (its.why === 'line_not_in_stock' ? 'ไม่เคยตัดสต็อก จึงคืนในโปรแกรมไม่ได้ และรับของเข้าไม่ช่วย ให้ถามเจ้าของก่อนจ่ายเงินคืน'
  : its.why && its.why !== 'goods_not_received' ? `คืนไม่ได้ (${its.why})` : `${its.why && !its.returnedNoLotQty ? '' : `${count(stuckOf(its))} ${base}`}ขายไปก่อนรับของเข้า ให้รับของเข้าก่อนแล้วจึงคืนส่วนนี้`)
/** 15 tablets of strips of 10: 1 strip and 5, and always how many base units that is. */
export function qtyWords(qty: number, { name, per }: Unit) {
  const [whole, rest] = [Math.floor(qty / per), qty % per]
  if (per === 1) return `${count(qty)} ${name}`
  return whole ? `${count(whole)} ${name}${rest ? ` กับ ${count(rest)} ${base}` : ''} (${count(qty)} ${base})` : `${count(qty)} ${base}`
}
/** What somebody typed in the unit of per, in base units. Null: nothing. Undefined: that cannot come back. */
export function qtyIn(typed: string, per: number, left: number) {
  const n = countOf(typed)
  return n ? (n * per <= left ? n * per : undefined) : n === 0 ? undefined : n
}

/** All that can still come back. */
export const restOf = ({ lines }: Pick<BillReturns, 'lines'>) => lines.flatMap(({ line, lots }) => lots.filter(({ leftQty }) => leftQty > 0).map((lot) => ({ line, lot })))

/** What of a bill counts for its money: see BillReturns in api/openapi.yaml. */
interface Back { paidSatang: number | null; cashStepSatang: number; returns: readonly Pick<BillReturn, 'amountSatang'>[] }
type Sold = Pick<BillReturnable, 'line' | 'qtyBase' | 'netSatang' | 'returnedNoLotQty'> & { lots: readonly { returnedQty: number }[] }

/** Null: nobody knows of one of them. */
export const refundedOf = (returns: Back['returns']) => returns.reduce<number | null>((sum, { amountSatang }) => (sum === null || amountSatang === null ? null : sum + amountSatang), 0)
/** What the customer gets when these come back too, in satang, just as comesTo of internal/modules/sale/returns.go. Null: nobody knows. */
export function comesTo({ lines, paidSatang, returns }: Pick<Back, 'paidSatang' | 'returns'> & { lines: readonly Sold[] }, parts: readonly Pick<BillReturnLine, 'line' | 'qty'>[]): number | null {
  const refunded = refundedOf(returns)
  if (paidSatang === null || refunded === null) return null
  let [sum, isAll] = [0, true]
  for (const { line, qtyBase, netSatang, lots, returnedNoLotQty = 0 } of lines) {
    if (!qtyBase || netSatang === null) return null
    const back = lots.reduce((n, { returnedQty }) => n + returnedQty, returnedNoLotQty) + parts.reduce((n, p) => n + (p.line === line ? p.qty : 0), 0)
    sum += Number((BigInt(netSatang) * BigInt(back)) / BigInt(qtyBase)) // rounded down
    isAll &&= back === qtyBase
  }
  return Math.max(0, (isAll || sum > paidSatang ? paidSatang : sum) - refunded) // the cash of before may have been raised by more
}
/** The same money with its cash raised by up, so that there are coins for it, just as cashUp of internal/modules/sale/returns.go. Never more in all than they paid. */
export function inCoins(payments: readonly BillReturnedPayment[], { paidSatang, cashStepSatang: step, returns }: Back) {
  const [cash, all] = [payments.filter(({ method }) => method === 'cash'), payments].map((some) => some.reduce((sum, { amountSatang }) => sum + amountSatang, 0)) as [number, number]
  const [off, refunded] = [cash % step, refundedOf(returns)]
  const up = off && paidSatang !== null && refunded !== null ? Math.max(0, Math.min(step - off, paidSatang - refunded - all)) : 0
  const first = payments.findIndex(({ method }) => method === 'cash')
  return { up, payments: payments.map((each, i) => (i === first ? { ...each, amountSatang: each.amountSatang + up } : each)) }
}

/** Back in the ways that they paid, less what went back before. Null: nobody can tell from the bill and its returns what is left of which way. */
export function asPaid(payments: readonly Paid[], returns: ToGive['returns'], amount: number): BillReturnedPayment[] | null {
  if (!amount) return []
  const ways: BillReturnedPayment[] = []
  for (const { method, channel, amountSatang } of payments) {
    const known = methods.find(([each]) => each === method)?.[0]
    if (!known || amountSatang === null || (channel !== null && !channel.trim())) return null
    const same = ways.find((way) => way.method === known && way.channel === channel)
    if (same) same.amountSatang += amountSatang
    else ways.push({ method: known, channel, amountSatang })
  }
  const before: BillReturnedPayment[] = []
  for (const { method, channel, amountSatang } of returns.flatMap((r) => r.payments)) {
    if (method === null || amountSatang === null) return null
    before.push({ method, channel, amountSatang })
  }
  // A return may not say the channel, or be in a way that nobody paid in. It is taken off what comes nearest, when that is one, or all of it.
  const nearest: ((a: BillReturnedPayment, b: BillReturnedPayment) => boolean)[] = [(a, b) => a.method === b.method && a.channel === b.channel, (a, b) => a.method === b.method, () => true]
  for (const isNear of nearest) for (const back of before) {
    const open = ways.filter((way) => way.amountSatang > 0 && isNear(way, back))
    if (back.amountSatang > 0 && open.length > 1 && back.amountSatang < open.reduce((sum, way) => sum + way.amountSatang, 0)) return null
    for (const way of open) { const some = Math.min(way.amountSatang, back.amountSatang); way.amountSatang -= some; back.amountSatang -= some }
  }
  let left = amount
  const all = ways.flatMap((way) => { const some = Math.min(left, Math.max(0, way.amountSatang)); left -= some; return some > 0 ? [{ ...way, amountSatang: some }] : [] })
  return left ? null : all
}
