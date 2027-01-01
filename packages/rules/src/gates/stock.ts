// Gates 11 and 12: there is not enough, or what is taken has expired or may have.
import { isDay, isLine, isLot, takeLots, type LineToTake, type LotInShop, type PickedLot } from '../lots/take-lots'
import { isObject, isWhole } from '../price/line-price'
import { isPlain } from './kind'
import { perLine, say, type Finding, type InDateItem, type SaleBill, type SaleFacts } from './sale'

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
      if (ofLot && day === null) return [of(12, 'blocked', ofLot)]
      if (box.length) return []
      // A day says nothing of what is held or called back: the number on the box has to be compared too.
      const left = whyLeft(its, line.productId, lots, taken.wrongLots, today).filter((why) => day === null || why === 'short_some_held')
      const held = its.filter(heldOf)
      if (left.length && !isInDate(bill, line.productId, right, today, held)) return left.map((why) => of(12, isPlain(product) && !held.length ? 'warning' : 'blocked', why))
      return [of(11, 'warning', held.length ? 'short_some_held' : 'short')]
    })
    return [...box, ...short, ...(hasNoDay && day === null ? [of(12, 'warning', 'lot_day_unknown')] : [])]
  })
  const whole = !taken.lines && taken.why === 'wrong_input' ? [{ gate: 11, ...say('unknown', 'wrong_input', 'nobody'), lines: [] }] : []
  return [...whole, ...[11, 12].flatMap((gate) => perLine(gate, all.map((told) => told.flatMap(({ gate: its, ...one }) => (its === gate ? [one] : [])))))]
}

const isPast = (lot: LotInShop, today: string) => lot.expiresOn !== null && lot.expiresOn < today
const heldOf = (lot: LotInShop) => lot.quarantined + lot.toDestroy

/** Whether whoever sells said it of all that the bill has of this product, also over more lines. */
function isInDate({ sellerId, inDate }: SaleBill, productId: number, lines: LineToTake[], today: string, held: LotInShop[]) {
  if (!inDate || inDate.by !== sellerId || inDate.on !== today || !Array.isArray(inDate.items)) return false
  const inBill = lines.filter((l) => l.productId === productId).reduce((n, l) => n + l.quantity, 0)
  return inDate.items.some((one) => isObject(one) && one.productId === productId && isWhole(one.quantity, inBill) && Array.isArray(one.held)
    && held.every((l) => (one.held as PickedLot[]).some((h) => isObject(h) && h.lotId === l.id && isWhole(h.quantity, heldOf(l)))))
}

/** What whoever sells may say it of with one press: all that the bill has of each product. held: what may not be sold of it, and the screen has to
 *  name those lots, or nobody can tell the boxes apart. */
export function mayBeSaid({ lines }: SaleBill, findings: readonly Finding[], { lots }: Pick<SaleFacts, 'lots'>): InDateItem[] {
  const thoseWith = (...why: string[]) => new Set(findings.filter((f) => f.outcome === 'blocked' && why.includes(f.because)).flatMap((f) => f.lines.map((i) => lines[i]!.productId)))
  return [...thoseWith('short_some_expired', 'short_some_lot_wrong', 'short_some_held')].map((productId) => ({
    productId, quantity: lines.filter((l) => l.productId === productId).reduce((n, l) => n + l.quantity * l.baseUnits, 0),
    held: lots.filter((l) => isLot(l) && l.productId === productId && heldOf(l) > 0).map((l) => ({ lotId: l.id, quantity: heldOf(l) })),
  }))
}

/** The box in hand may be one that cannot be sold, so the seller has to say that it is not, or read the day on it while nothing is held, even when a good lot is named: that one has too few. */
function whyLeft(its: LotInShop[], productId: number, lots: SaleFacts['lots'], wrongLots: number[], today: string) {
  const mayBeOfIt = (at: number) => lots[at]?.productId === productId || !isWhole(lots[at]?.productId as number, 1)
  return [...(its.some((l) => isPast(l, today) && l.sellable) ? ['short_some_expired'] : []), ...(wrongLots.some(mayBeOfIt) ? ['short_some_lot_wrong'] : []), ...(its.some(heldOf) ? ['short_some_held'] : [])]
}

/** What stops this lot whatever the box says, or else why the day on the box is needed. */
function whyPicked(id: number, productId: number, lots: SaleFacts['lots'], today: string): [ReturnType<typeof of> | null, string | null] {
  const [lot, ...more] = lots.filter((l) => isObject(l) && l.id === id)
  if (!lot) return [null, 'picked_lot_not_here']
  if (more.length || !isLot(lot)) return [null, 'picked_lot_wrong']
  if (lot.productId !== productId) return [of(12, 'blocked', 'picked_lot_of_another_product'), null]
  if (isPast(lot, today)) return [of(12, 'blocked', 'picked_lot_expired'), null]
  if (heldOf(lot)) return [of(11, 'blocked', 'picked_lot_held'), null]
  return [null, lot.sellable ? null : 'picked_lot_empty']
}
