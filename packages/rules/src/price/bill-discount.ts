// What a bill costs: its lines, the discount at the end of it shared among them, and whether somebody has to approve what
// the seller gave (docs/design/02-flows-rules.md section 2, steps 2 and 5). Nothing here goes through a fraction.
import { priceLines, type SoldAs } from './bill-lines'
import { isAsDrug, isObject, isWhole } from './line-price'
import { chargeLine, noDiscount, type ChargedLine, type LineToCharge, type NoDiscount } from './line-override'

type OfTheBill = 'isMember' | 'at' | 'drugBulkPrice' | 'drugItemDiscount'
export type LineInBill = Omit<LineToCharge, OfTheBill> & SoldAs

/** Shares are in hundredths of a percent: 750 is 7.5%, and 10000 is all. */
const whole = 10_000

export interface BillToPrice extends Pick<LineToCharge, OfTheBill> {
  lines: readonly LineInBill[]
  /** Whether the shop opened a discount at the end of the bill for drugs. Anything but true counts as closed. */
  drugBillDiscount: boolean | undefined
  /** At the end of the bill: an amount, or a share of the lines that may cost less. */
  discount: { satang: number } | { share: number } | null
  /** The largest share that this seller gives without approval. null: not known, which counts as 0. */
  ceiling: number | 'unlimited' | null | undefined
}

export type BillLine = ChargedLine & {
  /** Its part of the discount of the bill. null: it has none, because there is no such discount or it may not cost less. */
  shareSatang: number | null
  /** Why it has none although the bill has a discount. */
  noShare: NoDiscount | null
  /** null: nobody said, so the price of a member or by quantity may be one that it must not have. */
  isInfantFormula: boolean | null
}

/** What somebody with the right to do so has to approve. line: which one, from 0. null: the discounts of the whole bill. */
export interface Ask { line: number | null; why: 'normal_unknown' | 'over_ceiling' }

export type PricedBill = { lines: BillLine[] } & (
  | { totalSatang: number; ask: Ask[] }
  /** line: one of the lines has no amount, and says why. */
  | { totalSatang: null; why: 'wrong_input' | 'line' }
  | { totalSatang: null; why: 'discount_too_large'; mostSatang: number }
)

export function priceBill(bill: BillToPrice): PricedBill {
  if (!isRight(bill)) return { totalSatang: null, why: 'wrong_input', lines: [] }
  const { isMember, at, drugBulkPrice, drugItemDiscount } = bill
  const all = [...bill.lines].map((line) => ({ ...line, isMember, at, drugBulkPrice, drugItemDiscount })) // what is no line says no product, which is wrong
  const normal = priceLines(all)
  return withDiscount(bill, all.map((line, i): BillLine => ({ ...chargeLine(line, normal[i]!), shareSatang: null, noShare: null, isInfantFormula: line.product?.isInfantFormula ?? null })))
}

/** lines: what those of the bill cost. They may be a part of it, which was priced with all of it. */
export function withDiscount(bill: BillToPrice, lines: BillLine[]): PricedBill {
  const { drugBillDiscount, discount } = bill
  const amounts = lines.flatMap((l) => (l.totalSatang === null ? [] : [BigInt(l.totalSatang)]))
  if (amounts.length < lines.length) return { totalSatang: null, why: 'line', lines }
  const total = sum(amounts)
  if (!isWhole(Number(total), 0)) return { totalSatang: null, why: 'wrong_input', lines }

  const why = bill.lines.map((line) => noDiscount(line.product, drugBillDiscount))
  const values = amounts.map((amount, i) => (why[i] ? 0n : amount))
  // A drug for nothing counts as a gift, which no topic or approval allows (section 12): a satang of it stays.
  const limits = values.map((value, i) => (value && isAsDrug(bill.lines[i]!.product) ? value - 1n : value))
  const most = sum(limits)
  // A share is rounded down, so that it is never more than the seller said or may give.
  const off = !discount ? 0n : 'share' in discount ? (sum(values) * BigInt(discount.share)) / BigInt(whole) : BigInt(discount.satang)
  if (off > most || (most === 0n && isAsked(discount))) return { totalSatang: null, why: 'discount_too_large', mostSatang: Number(most), lines }

  const shares = share(off, values, limits)
  const all = lines.map((l, i): BillLine => (isAsked(discount) ? { ...l, shareSatang: why[i] ? null : Number(shares[i]), noShare: why[i] ?? null } : l))
  return { totalSatang: Number(total - off), ask: toApprove(all, off, values, bill.ceiling), lines: all }
}

/**
 * By value, and exactly off together. The satang that are left go to the largest rests, of two that are the same to the
 * first, and past a line that is at its limit. off is never more than the limits together.
 */
function share(off: bigint, values: bigint[], limits: bigint[]): bigint[] {
  const all = sum(values) || 1n
  const shares = values.map((value) => (off * value) / all)
  const byRest = values.map((value, i) => ({ i, rest: (off * value) % all })).toSorted((a, b) => (a.rest === b.rest ? 0 : a.rest < b.rest ? 1 : -1))
  let left = off - sum(shares)
  while (left > 0n) {
    for (const { i } of byRest) {
      if (left === 0n || shares[i]! >= limits[i]!) continue
      shares[i]! += 1n
      left -= 1n
    }
  }
  return shares
}

/** off is shared by values. */
function toApprove(lines: BillLine[], off: bigint, values: bigint[], ceiling: BillToPrice['ceiling']): Ask[] {
  const isOver = (less: bigint, normal: bigint) => ceiling !== 'unlimited' && less * BigInt(whole) > normal * BigInt(ceiling ?? 0)
  const ask: Ask[] = []
  // What a line gets of the discount counts here before it is rounded, or a discount of just the ceiling would be over it
  // where the satang that are left go. So everything is times all.
  const all = sum(values) || 1n
  // Only what costs less counts for the whole bill: neither a higher price nor a drug at its full price makes room.
  let [less, normal] = [0n, 0n]
  for (const [line, l] of lines.entries()) {
    if (l.totalSatang === null) continue
    if (l.discountSatang === null || l.normal.totalSatang === null) {
      ask.push({ line, why: 'normal_unknown' })
      continue
    }
    const [lower, of] = [BigInt(l.discountSatang) * all + off * values[line]!, BigInt(l.normal.totalSatang) * all]
    if (isOver(lower, of)) ask.push({ line, why: 'over_ceiling' }) // so it is when the override alone is over
    less += lower
    if (lower) normal += of
  }
  if (isOver(less, normal)) ask.push({ line: null, why: 'over_ceiling' })
  return ask
}

const sum = (all: bigint[]) => all.reduce((a, b) => a + b, 0n)

const isAsked = (discount: BillToPrice['discount']) => discount !== null && ('share' in discount ? discount.share : discount.satang) > 0

const isShare = (n: unknown) => isWhole(n as number, 0) && (n as number) <= whole

// The lines say for themselves when they are not right. The data has no types, as in line-price.ts.
function isRight(bill: BillToPrice) {
  if (!isObject(bill) || !Array.isArray(bill.lines)) return false
  const { discount, ceiling } = bill
  if (ceiling !== 'unlimited' && !isShare(ceiling ?? 0)) return false
  if (discount === null) return true
  return isObject(discount) && Object.keys(discount).length === 1 && ('share' in discount ? isShare(discount.share) : isWhole(discount.satang, 0))
}
