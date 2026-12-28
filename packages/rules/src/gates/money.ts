// Gates 14 and 15: below cost, and a discount over the ceiling of the seller.
import { isObject, isWhole } from '../price/line-price'
import { withDiscount, type Ask, type BillLine, type BillToPrice, type PricedBill } from '../price/bill-discount'
import { perLine, say, type Finding, type SaleBill, type SaleFacts, type SaleLine } from './sale'

/** What can be said of each line. One without an amount does not hide the others: the discount is as if the bill had only them, and the prices are those of the whole bill. */
export interface Told { lines: (BillLine | null)[]; ask: Ask[] }

export function toldOf(bill: BillToPrice, priced: PricedBill): Told {
  if (priced.totalSatang !== null) return priced
  if (priced.why !== 'line') return { lines: [], ask: [] }
  const rest = priced.lines.flatMap((l, i) => (l.totalSatang === null ? [] : [i]))
  // A share is the same for any of the lines. An amount is for all of them, so it waits.
  const discount = bill.discount && isObject(bill.discount) && 'share' in bill.discount ? bill.discount : null
  const part = withDiscount({ ...bill, discount, lines: rest.map((i) => bill.lines[i]!) }, rest.map((i) => priced.lines[i]!))
  if (part.totalSatang === null) return { lines: [], ask: [] }
  return { lines: priced.lines.map((_, i) => part.lines[rest.indexOf(i)] ?? null), ask: part.ask.flatMap((a) => (a.line === null ? [] : [{ ...a, line: rest[a.line]! }])) }
}

/** Who may not see costs gets nothing at all, not even that the cost is not known. */
export function costGate(bill: SaleBill, { seesCost }: SaleFacts, { lines }: Told): Finding[] {
  if (seesCost !== true) return []
  return perLine(14, bill.lines.map((line, i) => {
    const its = lines[i]
    if (!isCost(line.cost) || !isWhole(line.baseUnits, 1)) return [say('unknown', 'cost_unknown', null)]
    if (!its || its.totalSatang === null) return [say('unknown', 'price_unknown', null)]
    const paid = BigInt(its.totalSatang - (its.shareSatang ?? 0))
    const isBelow = paid * BigInt(line.cost.baseUnits) < BigInt(line.cost.satang) * BigInt(line.quantity) * BigInt(line.baseUnits)
    return isBelow ? [say('warning', 'below_cost', null)] : []
  }))
}

const isCost = (cost: SaleLine['cost']): cost is NonNullable<SaleLine['cost']> => cost !== null && isObject(cost) && isWhole(cost.satang, 0) && isWhole(cost.baseUnits, 1)

/** Over the ceiling the bill goes on and the owner sees it later, unless the shop wants it otherwise. Without an amount nobody can approve anything. */
export function discountGate(priced: PricedBill, { ask }: Told, { blocksOverCeiling }: SaleFacts): Finding[] {
  const over = (why: string) => say(blocksOverCeiling === true ? 'blocked' : 'warning', why, 'owner_or_pharmacist')
  const noTotal = priced.totalSatang === null ? [{ gate: 15, ...say('unknown', 'no_total', 'nobody'), lines: priced.lines.flatMap((l, i) => (l.totalSatang === null ? [i] : [])) }] : []
  const ofLines = perLine(15, priced.lines.map((_, i) => ask.filter((a) => a.line === i).map((a) => over(a.why))))
  return [...noTotal, ...ofLines, ...(ask.some((a) => a.line === null) ? [{ gate: 15, ...over('bill_over_ceiling'), lines: [] }] : [])]
}
