import { priceBill, type BillLine, type Finding, type NoDiscount } from '@pharmaflow/rules'
import type { Role } from '@/api/api.gen.schemas'
import { approversOf, waiting } from './approve'
import { isSeller, refuse, setBillDiscount, setPrice, type Around, type BillDiscount, type Cart, type Did, type LineDiscount, type Refusal } from './cart'
import { checkCart, rightToPrice, type CheckedCart } from './cart-check'

// What somebody may take off a price, and what comes of it before it is done (test/scenarios/POS-02.md, from S83 on).
// The rules count all of it, as they do for the bill itself.

/**
 * The largest share that this person gives without approval, in hundredths of a percent. It has to be as limitOf in
 * internal/modules/sale/check.go: the right to go over a ceiling lets others approve, and only an owner has none by it.
 */
export function ceilingOf({ roles, mayExceedDiscount }: { roles: readonly Role[]; mayExceedDiscount: boolean }): number | 'unlimited' {
  if (roles.includes('owner') && mayExceedDiscount) return 'unlimited'
  return roles.includes('pharmacist') ? 1000 : 0
}

/** Why whoever is at the device gives nothing on this bill, however little. null: they may. The server asks for the same right of every price that somebody set (giver_no_right). */
export function whyMayNotGive(cart: Cart, around: Around): 'not_the_seller' | 'no_right' | 'right_unknown' | null {
  if (!isSeller(cart, around)) return 'not_the_seller'
  const right = rightToPrice(around.person.id, around)
  return right ? null : right === null ? 'right_unknown' : 'no_right'
}
/** setPrice, for the page to sell on. */
export function givePrice(cart: Cart, around: Around, key: number, how: LineDiscount): Did {
  const why = whyMayNotGive(cart, around)
  return why ? refuse(cart, why) : setPrice(cart, around, key, how)
}

/** setBillDiscount, for the page to sell on. */
export function giveBillDiscount(cart: Cart, around: Around, how: BillDiscount): Did {
  const why = whyMayNotGive(cart, around)
  return why ? refuse(cart, why) : setBillDiscount(cart, around, how)
}

/** Whether this line waits for somebody who may approve what was given there, or its part of the discount of the bill. */
export const asksFor = (stops: readonly Finding[], line: number) => waiting(stops, 15).some(({ lines }) => lines.includes(line))

/** Whether the discounts together wait for that. A line without a normal price does whatever the bill gives. */
export const asksForBill = (stops: readonly Finding[]) => waiting(stops, 15).some(({ because }) => because !== 'normal_unknown')

/** after: the bill as it would be. approvers: who can approve this then, by what this device knows. null: nobody has to. */
export type Tried = { refused: Refusal } | { refused: null; after: CheckedCart; approvers: number[] | null }
function tried(did: Did, around: Around, asks: (stops: readonly Finding[]) => boolean): Tried {
  if (did.refused) return { refused: did.refused }
  const after = checkCart(did.cart, around)
  return { refused: null, after, approvers: asks(after.stops) ? approversOf(did.cart, around, after).filter(({ confirms }) => asks(confirms)).map(({ staffId }) => staffId) : null }
}
export const tryPrice = (cart: Cart, around: Around, key: number, how: LineDiscount) =>
  tried(givePrice(cart, around, key, how), around, (stops) => asksFor(stops, cart.lines.findIndex((l) => l.key === key)))
export const tryBillDiscount = (cart: Cart, around: Around, how: BillDiscount) => tried(giveBillDiscount(cart, around, how), around, asksForBill)

/** Why nobody can lower the price of this line. null: they can. The rules are asked with the lowest price that there is. */
export function whyNoDiscount(cart: Cart, around: Around, key: number): NoDiscount | null {
  return whyNotLower(checkCart(setPrice(cart, around, key, { price: 1 }).cart, around).checked.priced?.lines[cart.lines.findIndex((l) => l.key === key)])
}
const whyNotLower = (line: BillLine | undefined) => (line?.totalSatang === null && line.why === 'no_discount' ? line.because : null)

/** What a discount at the end of the bill comes off, the most that it can be, and the lines that get none of it. null: a line has no amount. */
export interface BillRoom { fromSatang: number; mostSatang: number; without: { line: number; because: NoDiscount; satang: number }[] }
export function billRoom(cart: Cart, around: Around): BillRoom | null {
  const { bill, checked: { priced } } = checkCart({ ...cart, discount: null }, around)
  if (!priced || priced.totalSatang === null) return null
  const { at, drugBulkPrice, drugItemDiscount, drugBillDiscount } = around
  const its = { ...bill, at, drugBulkPrice, drugItemDiscount, drugBillDiscount, ceiling: null }
  // The same rule closes both, each by its own topic. So the lowest price is refused for what gets nothing here.
  const lowest = priceBill({ ...its, drugItemDiscount: drugBillDiscount, discount: null, lines: bill.lines.map((line) => ({ ...line, overrideSatang: 1 })) }).lines
  const without = priced.lines.flatMap(({ totalSatang }, line) => {
    const because = whyNotLower(lowest[line])
    return because ? [{ line, because, satang: totalSatang ?? 0 }] : []
  })
  const all = priceBill({ ...its, discount: { satang: Number.MAX_SAFE_INTEGER } })
  return { fromSatang: priced.totalSatang - without.reduce((n, { satang }) => n + satang, 0), mostSatang: all.totalSatang === null && all.why === 'discount_too_large' ? all.mostSatang : 0, without }
}
