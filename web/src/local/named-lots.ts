import { takeLots, type PickedLot } from '@pharmaflow/rules'
import type { Around } from './cart'
import type { CheckedCart } from './cart-check'

/** took: all that leaves the lots here. picks: what the bill says of each line. A line that is short takes what there is, as on the server,
 *  and only names lots that somebody picked. So does one with a box in hand of another day than the lots that the rule chose: that may be of a lot
 *  that nobody received yet. The screen says what this says (CheckedCart.lots). */
export function lotsOf({ bill, checked: { taken } }: Pick<CheckedCart, 'bill' | 'checked'>, { lots, today }: Pick<Around, 'lots' | 'today'>): { took: PickedLot[]; picks: (PickedLot[] | null)[] } | null {
  const short = taken && !taken.lines && taken.why === 'short' ? taken.short : []
  const lines = bill.lines.map(({ productId, quantity, baseUnits, picked }, i) => {
    const missing = (lotId: number | null) => short.filter((s) => s.line === i && s.lotId === lotId).reduce((n, s) => n + s.missing, 0)
    const inHand = picked && picked.map((p) => ({ lotId: p.lotId, quantity: p.quantity - missing(p.lotId) })).filter((p) => p.quantity > 0)
    return { productId, quantity: inHand ? inHand.reduce((n, p) => n + p.quantity, 0) : quantity * baseUnits - missing(null), picked: inHand }
  })
  const some = takeLots({ today, lots, lines: lines.filter((l) => l.quantity > 0) })
  if (!some.lines) return null
  const all = [...some.lines]
  const each = lines.map((l) => (l.quantity > 0 ? all.shift()! : []).map(({ lotId, quantity }) => ({ lotId, quantity })))
  const isOfDay = (chosen: PickedLot[], day: string | null) => day === null || chosen.every(({ lotId }) => [null, day].includes(lots.find(({ id }) => id === lotId)!.expiresOn))
  const picks = bill.lines.map(({ picked, newLotExpiresOn }, i) => picked?.map(({ lotId, quantity }) => ({ lotId, quantity })) ?? (short.some((s) => s.line === i) || !isOfDay(each[i]!, newLotExpiresOn) ? null : each[i]!))
  return { took: [...sumOf(each.flat())].map(([lotId, quantity]) => ({ lotId, quantity })), picks }
}

export function sumOf(all: readonly PickedLot[]) {
  const sum = new Map<number, number>()
  for (const { lotId, quantity } of all) sum.set(lotId, (sum.get(lotId) ?? 0) + quantity)
  return sum
}
