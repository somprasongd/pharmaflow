// Gates 11 and 12: there is not enough, or what is taken has expired or may have.
import { isDay, isLine, isLot, takeLots, type LineToTake, type LotInShop } from '../lots/take-lots'
import { isObject, isWhole } from '../price/line-price'
import { isDrugOrHerbal } from './kind'
import { perLine, say, type Finding, type SaleBill, type SaleFacts } from './sale'

const of = (gate: number, outcome: 'blocked' | 'unknown' | 'warning', because: string) => ({ gate, ...say(outcome, because, 'seller') })

/** A line that is wrong is named, and the others are checked without it. */
export function stockGates(bill: SaleBill, { today, lots }: SaleFacts, toTake: LineToTake[]): Finding[] {
  const right = toTake.filter(isLine)
  const taken = takeLots({ today, lots, lines: right })
  const all = bill.lines.map(({ product, newLotExpiresOn: day = null }, i) => {
    // Also when there is enough: this box is what the buyer gets.
    const box = day !== null && (!isDay(day) || (isDay(today) && day < today)) ? [of(12, 'blocked', 'new_lot_expired')] : []
    const line = toTake[i]!
    if (!isLine(line)) return [...box, of(11, 'unknown', isLine({ ...line, picked: null }) ? 'picked_wrong' : 'quantity_wrong')]
    if (!taken.lines && taken.why === 'wrong_input') return box
    const n = right.indexOf(line)
    const its = lots.filter((l) => isLot(l) && l.productId === line.productId)
    const hasNoDay = taken.lines ? taken.lines[n]!.some((l) => l.expiresOn === null) : its.some((l) => l.expiresOn === null && l.sellable > 0) // which ones is not known while something is short
    const short = (taken.lines ? [] : taken.short).filter((s) => s.line === n).flatMap((s) => {
      const [blocked, ofLot] = s.lotId === null ? [null, null] : whyPicked(s.lotId, line.productId, lots, today)
      if (blocked) return [blocked]
      const left = whyLeft(its, line.productId, lots, taken.wrongLots, today)
      if (ofLot && day === null) return [of(12, 'blocked', ofLot)]
      if (left && day === null && !isInDate(bill, line.productId, right)) return [of(12, !isDrugOrHerbal(product) && product.hasIngredient === false ? 'warning' : 'blocked', left)]
      return box.length ? [] : [of(11, 'warning', its.some(isHeld) ? 'short_some_held' : 'short')]
    })
    return [...box, ...short, ...(hasNoDay ? [of(12, 'warning', 'lot_day_unknown')] : [])]
  })
  const whole = !taken.lines && taken.why === 'wrong_input' ? [{ gate: 11, ...say('unknown', 'wrong_input', 'nobody'), lines: [] }] : []
  return [...whole, ...[11, 12].flatMap((gate) => perLine(gate, all.map((told) => told.flatMap(({ gate: its, ...one }) => (its === gate ? [one] : [])))))]
}

const isPast = (lot: LotInShop, today: string) => lot.expiresOn !== null && lot.expiresOn < today
const isHeld = (lot: LotInShop) => lot.quarantined + lot.toDestroy > 0

/** Whether whoever sells said it of all that the bill has of this product, also over more lines. */
function isInDate({ sellerId, inDate }: SaleBill, productId: number, lines: LineToTake[]) {
  if (!inDate || inDate.by !== sellerId || !Array.isArray(inDate.items)) return false
  const inBill = lines.filter((l) => l.productId === productId).reduce((n, l) => n + l.quantity, 0)
  return inDate.items.some((one) => isObject(one) && one.productId === productId && isWhole(one.quantity, inBill))
}

/** The box in hand may be one that cannot be sold, so the seller has to say that it is not, or read the day on it, even when a good lot is named: that one has too few. */
function whyLeft(its: LotInShop[], productId: number, lots: SaleFacts['lots'], wrongLots: number[], today: string) {
  const mayBeOfIt = (at: number) => lots[at]?.productId === productId || !isWhole(lots[at]?.productId as number, 1)
  return its.some((l) => isPast(l, today) && l.sellable) ? 'short_some_expired' : wrongLots.some(mayBeOfIt) ? 'short_some_lot_wrong' : its.some(isHeld) ? 'short_some_held' : null
}

/** What stops this lot whatever the box says, or else why the day on the box is needed. */
function whyPicked(id: number, productId: number, lots: SaleFacts['lots'], today: string): [ReturnType<typeof of> | null, string | null] {
  const [lot, ...more] = lots.filter((l) => isObject(l) && l.id === id)
  if (!lot) return [null, 'picked_lot_not_here']
  if (more.length || !isLot(lot)) return [null, 'picked_lot_wrong']
  if (lot.productId !== productId) return [of(12, 'blocked', 'picked_lot_of_another_product'), null]
  if (isPast(lot, today)) return [of(12, 'blocked', 'picked_lot_expired'), null]
  if (isHeld(lot)) return [of(11, 'blocked', 'picked_lot_held'), null]
  return [null, lot.sellable ? null : 'picked_lot_empty']
}
