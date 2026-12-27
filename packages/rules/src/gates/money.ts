// Gates 14 and 15: below cost, and a discount over the ceiling of the seller.
import { isObject, isWhole } from '../price/line-price'
import type { PricedBill } from '../price/bill-discount'
import { perLine, say, type Finding, type SaleBill, type SaleFacts, type SaleLine } from './sale'

/** Who may not see costs gets nothing at all, not even that the cost is not known. */
export function costGate(bill: SaleBill, { seesCost }: SaleFacts, priced: PricedBill): Finding[] {
  if (seesCost !== true) return []
  return perLine(14, bill.lines.map((line, i) => {
    const total = priced.totalSatang === null ? null : priced.lines[i]!.totalSatang
    if (!isCost(line.cost) || !isWhole(line.baseUnits, 1)) return [say('unknown', 'cost_unknown', null)]
    if (total === null) return [say('unknown', 'price_unknown', null)]
    const paid = BigInt(total - (priced.lines[i]!.shareSatang ?? 0))
    const isBelow = paid * BigInt(line.cost.baseUnits) < BigInt(line.cost.satang) * BigInt(line.quantity) * BigInt(line.baseUnits)
    return isBelow ? [say('warning', 'below_cost', null)] : []
  }))
}

const isCost = (cost: SaleLine['cost']): cost is NonNullable<SaleLine['cost']> => cost !== null && isObject(cost) && isWhole(cost.satang, 0) && isWhole(cost.baseUnits, 1)

export function discountGate(priced: PricedBill): Finding[] {
  if (priced.totalSatang === null) return [{ gate: 15, ...say('unknown', 'no_total', 'nobody'), lines: priced.lines.flatMap((l, i) => (l.totalSatang === null ? [i] : [])) }]
  const { ask } = priced
  const ofLines = perLine(15, priced.lines.map((_, i) => ask.filter((a) => a.line === i).map((a) => say('blocked', a.why, 'owner_or_pharmacist'))))
  return ask.some((a) => a.line === null) ? [...ofLines, { gate: 15, ...say('blocked', 'bill_over_ceiling', 'owner_or_pharmacist'), lines: [] }] : ofLines
}
