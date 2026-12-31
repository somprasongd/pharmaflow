import type { BillLine, BillPayment, BillReturn, BillReturnable, BillReturnedPayment, BillReturns } from '@/api/api.gen.schemas'
export { comesTo, inCoins, refundedOf } from '@/local/return-money'
import { countOf } from '@/ui/answers'
import { called, satang } from '@/ui/said'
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
/** What a line is called, and how it is counted. One product may be there twice, for another price, so then it also says which line. */
export const goodsOf = (lines: BillLine[]) => (n: number) => {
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
export const restOf = ({ lines }: BillReturns) => lines.flatMap(({ line, lots }) => lots.filter(({ leftQty }) => leftQty > 0).map((lot) => ({ line, lot })))

/** Back in the ways that they paid, less what went back before. Null: nobody can tell from the bill and its returns what is left of which way. */
export function asPaid(payments: readonly BillPayment[], returns: readonly BillReturn[], amount: number): BillReturnedPayment[] | null {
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
