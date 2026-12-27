// Gates 11 and 12: there is not enough, or what is taken has expired or may have.
import { isDay, isLine, isLot, takeLots, type LineToTake } from '../lots/take-lots'
import { isObject, isWhole } from '../price/line-price'
import { perLine, say, type Finding, type SaleBill, type SaleFacts } from './sale'

const of = (gate: number, outcome: 'blocked' | 'unknown' | 'warning', because: string) => ({ gate, ...say(outcome, because, 'seller') })

/** A line that is wrong is named, and the others are checked without it. */
export function stockGates(bill: SaleBill, { today, lots }: SaleFacts, toTake: LineToTake[]): Finding[] {
  const right = toTake.filter(isLine)
  const taken = takeLots({ today, lots, lines: right })
  const all = bill.lines.map(({ newLotExpiresOn: day = null }, i) => {
    // Also when there is enough: this box is what the buyer gets.
    const box = day !== null && (!isDay(day) || (isDay(today) && day < today)) ? [of(12, 'blocked', 'new_lot_expired')] : []
    const line = toTake[i]!
    if (!isLine(line)) return [...box, of(11, 'unknown', isLine({ ...line, picked: null }) ? 'picked_wrong' : 'quantity_wrong')]
    if (!taken.lines && taken.why === 'wrong_input') return box
    const n = right.indexOf(line)
    const its = lots.filter((l) => isLot(l) && l.productId === line.productId)
    const hasNoDay = taken.lines ? taken.lines[n]!.some((l) => l.expiresOn === null) : its.some((l) => l.expiresOn === null && l.sellable > 0) // which ones is not known while something is short
    const short = (taken.lines ? [] : taken.short).filter((s) => s.line === n).flatMap((s) => {
      const [blocked, needsDay] = s.lotId === null ? [null, whyLeft(s.expired, line.productId, lots, taken.wrongLots)] : whyPicked(s.lotId, line.productId, lots, today)
      if (blocked) return [blocked]
      if (needsDay && day === null) return [of(12, 'blocked', needsDay)]
      return box.length ? [] : [of(11, 'warning', s.keptApart ? 'short_some_held' : 'short')]
    })
    return [...box, ...short, ...(hasNoDay ? [of(12, 'warning', 'lot_day_unknown')] : [])]
  })
  const whole = !taken.lines && taken.why === 'wrong_input' ? [{ gate: 11, ...say('unknown', 'wrong_input', 'nobody'), lines: [] }] : []
  return [...whole, ...[11, 12].flatMap((gate) => perLine(gate, all.map((told) => told.flatMap(({ gate: its, ...one }) => (its === gate ? [one] : [])))))]
}

/** The box in hand may be what has expired, so the seller has to read the day on it, even when some of it is still good. */
function whyLeft(expired: number, productId: number, lots: SaleFacts['lots'], wrongLots: number[]) {
  const mayBeOfIt = (at: number) => lots[at]?.productId === productId || !isWhole(lots[at]?.productId as number, 1)
  return expired ? 'short_some_expired' : wrongLots.some(mayBeOfIt) ? 'short_some_lot_wrong' : null
}

/** What stops this lot whatever the box says, or else why the day on the box is needed. */
function whyPicked(id: number, productId: number, lots: SaleFacts['lots'], today: string): [ReturnType<typeof of> | null, string | null] {
  const [lot, ...more] = lots.filter((l) => isObject(l) && l.id === id)
  if (!lot) return [null, 'picked_lot_not_here']
  if (more.length || !isLot(lot)) return [null, 'picked_lot_wrong']
  if (lot.productId !== productId) return [of(12, 'blocked', 'picked_lot_of_another_product'), null]
  if (lot.expiresOn !== null && lot.expiresOn < today) return [of(12, 'blocked', 'picked_lot_expired'), null]
  if (lot.quarantined + lot.toDestroy) return [of(11, 'blocked', 'picked_lot_held'), null]
  return [null, lot.sellable ? null : 'picked_lot_empty']
}
