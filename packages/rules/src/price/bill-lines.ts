// What the lines of a bill cost before any discount: the price by quantity goes by all of the same product and unit in the
// bill, however many lines they are on (docs/design/02-flows-rules.md section 2, step 1, which says how the satang go).
import { isObject, isWhole, priceLine, type LineToPrice, type PricedLine } from './line-price'
import { written } from '../written'

/** Which product, and in which unit. Lines with the same two are counted together. */
export interface SoldAs { productId: number; unitId: number }

export type LineOfBill = LineToPrice & SoldAs

const wrong: PricedLine = { totalSatang: null, why: 'wrong_input' }

/** In the order of the lines. A line that does not say of what it is has no price, and no other line counts it. */
export function priceLines(lines: readonly LineOfBill[]): PricedLine[] {
  const priced = lines.map(() => wrong)
  const same = new Map<string, number[]>()
  for (const [i, line] of lines.entries()) {
    if (!isObject(line) || !isWhole(line.productId, 1) || !isWhole(line.unitId, 1)) continue
    const key = `${line.productId} ${line.unitId}`
    same.set(key, [...(same.get(key) ?? []), i])
  }
  for (const its of same.values()) for (const [n, one] of asOne(its.map((i) => lines[i]!)).entries()) priced[its[n]!] = one
  return priced
}

/** Lines of the same product and unit. When one of them may be wrong, so may the price of each, and none has one. */
function asOne(lines: LineOfBill[]): PricedLine[] {
  const quantity = lines.every((l) => isWhole(l.quantity, 1)) ? lines.reduce((n, l) => n + l.quantity, 0) : NaN
  const all = lines.length > 1 && !isAlike(lines) ? wrong : priceLine({ ...lines[0]!, quantity })
  if (all.totalSatang === null) return lines.map(() => all)

  // Each gets its part rounded down. The satang that are left go to the largest rests, of two that are the same to the
  // larger quantity, and then to the first. They are never more than the lines that have a rest.
  const per = BigInt(all.per)
  const parts = lines.map((l, i) => ({ i, quantity: l.quantity, exact: BigInt(all.priceSatang) * BigInt(l.quantity) }))
  const totals = parts.map((p) => p.exact / per)
  const left = Number(BigInt(all.totalSatang) - totals.reduce((a, b) => a + b, 0n))
  const byRest = parts.toSorted((a, b) => Number((b.exact % per) - (a.exact % per)) || b.quantity - a.quantity)
  for (const { i } of byRest.slice(0, left)) totals[i]! += 1n
  return totals.map((total) => (total < 1n ? wrong : { ...all, totalSatang: Number(total) }))
}

/** Whether they say the same about the product and its prices. Of two that differ nobody can tell which one is right. */
function isAlike(lines: LineOfBill[]) {
  const [first, ...others] = lines.map((l) => written([l.product, l.unitRetiredAt, l.prices, l.isMember, l.drugBulkPrice, l.at]))
  return first !== null && others.every((other) => other === first)
}
