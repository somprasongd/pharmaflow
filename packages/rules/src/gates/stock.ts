// Gates 11 and 12: there is not enough, or what is left has expired.
import { isDay, type ShortLine, type TakenLots } from '../lots/take-lots'
import { perLine, say, type Finding, type SaleBill } from './sale'

export function stockGates(bill: SaleBill, today: string, taken: TakenLots): Finding[] {
  if (!taken.lines && taken.why === 'wrong_input') return [{ gate: 11, ...say('unknown', 'wrong_input', 'nobody'), lines: [] }]
  const short = taken.lines ? [] : taken.short
  const all = bill.lines.map(({ newLotExpiresOn: day = null }, i) => {
    const isGood = day !== null && isDay(day) && day >= today
    // Also when there is enough: this box is what the buyer gets.
    const box = day === null || isGood ? [] : [{ gate: 12, ...say('blocked', 'new_lot_expired', 'seller') }]
    return [...box, ...(box.length ? [] : short.filter((s) => s.line === i).map((s) => whyShort(s, isGood)))]
  })
  return [11, 12].flatMap((gate) => perLine(gate, all.map((told) => told.flatMap(({ gate: of, ...one }) => (of === gate ? [one] : [])))))
}

/** The box in hand may be what has expired, so the seller has to read the day on it, even when some of it is still good. */
function whyShort({ lotId, expired, keptApart }: ShortLine, isNewLot: boolean) {
  if (lotId !== null) {
    if (expired) return { gate: 12, ...say('blocked', 'picked_lot_expired', 'seller') }
    if (keptApart) return { gate: 11, ...say('blocked', 'picked_lot_held', 'seller') }
  } else if (expired && !isNewLot) return { gate: 12, ...say('blocked', 'short_some_expired', 'seller') }
  return { gate: 11, ...say('warning', keptApart ? 'short_some_held' : 'short', 'seller') }
}
