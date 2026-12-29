import type { BillLine, BillPayment, BillReturn, BillReturnedPayment, BillReturnLine, BillReturns } from '@/api/api.gen.schemas'
import { countOf } from '@/ui/answers'
import { called } from '@/ui/said'
import { UNKNOWN } from '@/ui/unknown'
import { count, methods } from './bill-words'

// What a customer gets back, before anybody asks for it (test/scenarios/BIL-03.md, S41 to S48). The server reckons it again, and refuses what is not the same.

/** How a line is counted: in the unit that was sold, of per base units. When nobody can tell how many those are, only in the base unit. */
export interface Unit { name: string; per: number }
export const base = 'หน่วยฐาน'
function unitIn({ unitName, qty, qtyBase }: Pick<BillLine, 'unitName' | 'qty' | 'qtyBase'>): Unit {
  const per = qty > 0 && qtyBase !== null ? qtyBase / qty : NaN
  return unitName.trim() && Number.isSafeInteger(per) && per > 0 ? { name: unitName, per } : { name: base, per: 1 }
}
/** What a line is called, and how it is counted. */
export const goodsOf = (lines: BillLine[]) => (n: number) => { const its = lines.find(({ line }) => line === n); return { name: called(its?.name ?? null) || `รายการที่ ${n} ${UNKNOWN}ชื่อ`, unit: its ? unitIn(its) : { name: base, per: 1 } } }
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
export const restOf = ({ lines }: BillReturns) => lines.flatMap(({ line, lots }) => lots.filter(({ leftQty }) => leftQty > 0).map((lot) => ({ line, lot })))
export const refundedOf = (returns: readonly BillReturn[]) => returns.reduce((sum, { amountSatang }) => sum + amountSatang, 0)
/** What the customer gets when these come back too, in satang, just as comesTo of internal/modules/sale/returns.go. Null: nobody knows. */
export function comesTo({ lines, paidSatang, returns }: BillReturns, parts: readonly Pick<BillReturnLine, 'line' | 'qty'>[]): number | null {
  if (paidSatang === null) return null
  let [sum, isAll] = [0, true]
  for (const { line, qtyBase, netSatang, lots } of lines) {
    if (!qtyBase || netSatang === null) return null
    const back = lots.reduce((n, { returnedQty }) => n + returnedQty, 0) + parts.reduce((n, p) => n + (p.line === line ? p.qty : 0), 0)
    sum += Number((BigInt(netSatang) * BigInt(back)) / BigInt(qtyBase)) // rounded down
    isAll &&= back === qtyBase
  }
  return (isAll || sum > paidSatang ? paidSatang : sum) - refundedOf(returns)
}

/** Back in the ways that they paid, less what went back in each of them before. Null: the bill does not say enough for that. */
export function asPaid(payments: readonly BillPayment[], returns: readonly BillReturn[], satang: number): BillReturnedPayment[] | null {
  if (!satang) return []
  const ways = new Map<string, BillReturnedPayment>()
  for (const { method, channel, amountSatang } of payments) {
    const known = methods.find(([each]) => each === method)?.[0]
    if (!known || amountSatang === null || (channel !== null && !channel.trim())) return null
    const key = JSON.stringify([known, channel])
    ways.set(key, { method: known, channel, amountSatang: (ways.get(key)?.amountSatang ?? 0) + amountSatang })
  }
  for (const { method, channel, amountSatang } of returns.flatMap((r) => r.payments)) {
    const way = ways.get(JSON.stringify([method, channel]))
    if (way) way.amountSatang -= amountSatang
  }
  let left = satang
  const all = [...ways.values()].flatMap((way) => { const some = Math.min(left, Math.max(0, way.amountSatang)); left -= some; return some > 0 ? [{ ...way, amountSatang: some }] : [] })
  return left ? null : all
}
