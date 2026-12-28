import type { Finding, NoDiscount } from '@pharmaflow/rules'
import type { Role } from '@/api/api.gen.schemas'
import { approversOf, waiting } from './approve'
import { refuse, setPrice, type Around, type Cart, type Did, type LineDiscount, type Refusal } from './cart'
import { checkCart, rightToPrice, type CheckedCart } from './cart-check'

// What somebody may take off a price, and what comes of it before it is done (test/scenarios/POS-02.md, from S83 on).
// The rules count all of it, as they do for the bill itself.

/**
 * The largest share that this person gives without approval, in hundredths of a percent. It has to be as limitOf in
 * internal/modules/sale/check.go: the right to go over a ceiling lets others approve, and only an owner has none by it.
 * Who does not have that right gives nothing alone here (ceilingNow in cart-check.ts).
 */
export function ceilingOf({ roles, mayExceedDiscount }: { roles: readonly Role[]; mayExceedDiscount: boolean }): number | 'unlimited' {
  if (roles.includes('owner') && mayExceedDiscount) return 'unlimited'
  return roles.includes('pharmacist') ? 1000 : 0
}

/** setPrice, for the page to sell on. Somebody else may approve less, but no approval is for more than normal: that needs the right to change a price. */
export function givePrice(cart: Cart, around: Around, key: number, how: LineDiscount): Did {
  const did = setPrice(cart, around, key, how)
  if (did.refused || !checkCart(did.cart, around).raised.includes(key)) return did
  return refuse(cart, rightToPrice(around.person.id, around) === null ? 'right_unknown' : 'no_right')
}

/** Whether this line waits for somebody who may approve what was given there, or its part of the discount of the bill. */
export const asksFor = (stops: readonly Finding[], line: number) => waiting(stops, 15).some(({ lines }) => lines.includes(line))

/** after: the bill as it would be. approvers: who can approve this line then, by what this device knows. null: nobody has to. */
export type Tried = { refused: Refusal } | { refused: null; after: CheckedCart; approvers: number[] | null }

export function tryPrice(cart: Cart, around: Around, key: number, how: LineDiscount): Tried {
  const did = givePrice(cart, around, key, how)
  if (did.refused) return { refused: did.refused }
  const after = checkCart(did.cart, around)
  const line = did.cart.lines.findIndex((l) => l.key === key)
  const approvers = asksFor(after.stops, line) ? approversOf(did.cart, around, after).filter(({ confirms }) => asksFor(confirms, line)).map(({ staffId }) => staffId) : null
  return { refused: null, after, approvers }
}

/** Why nobody can lower the price of this line. null: they can. The rules are asked with the lowest price that there is. */
export function whyNoDiscount(cart: Cart, around: Around, key: number): NoDiscount | null {
  const line = checkCart(setPrice(cart, around, key, { price: 1 }).cart, around).checked.priced?.lines[cart.lines.findIndex((l) => l.key === key)]
  return line?.totalSatang === null && line.why === 'no_discount' ? line.because : null
}
