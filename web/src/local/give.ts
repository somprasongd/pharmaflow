import { priceBill, type BillLine, type Finding, type NoDiscount } from '@pharmaflow/rules'
import type { Role } from '@/api/api.gen.schemas'
import { approversOf, openOf, waiting } from './approve'
import { refuse, setBillDiscount, setPrice, type Around, type BillDiscount, type Cart, type Did, type LineDiscount, type Refusal } from './cart'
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

/** Whether somebody may approve what was given on this line, or its part of the discount of the bill. */
export const asksFor = (stops: readonly Finding[], line: number) => waiting(stops, 15).some(({ lines }) => lines.includes(line))

/** Whether that is so of the discounts together. A line without a normal price does whatever the bill gives. */
export const asksForBill = (stops: readonly Finding[]) => waiting(stops, 15).some(({ because }) => because !== 'normal_unknown')

/** after: the bill as it would be. approvers: who can approve this then, by what this device knows. null: it is not over what the seller may give. isStopped: nobody pays before that. */
export type Tried = { refused: Refusal } | { refused: null; after: CheckedCart; approvers: number[] | null; isStopped: boolean }
function tried(did: Did, around: Around, asks: (stops: readonly Finding[]) => boolean): Tried {
  if (did.refused) return { refused: did.refused }
  const after = checkCart(did.cart, around)
  return { refused: null, after, isStopped: asks(after.stops), approvers: asks(openOf(after)) ? approversOf(did.cart, around, after).filter(({ confirms }) => asks(confirms)).map(({ staffId }) => staffId) : null }
}
export const tryPrice = (cart: Cart, around: Around, key: number, how: LineDiscount) =>
  tried(givePrice(cart, around, key, how), around, (stops) => asksFor(stops, cart.lines.findIndex((l) => l.key === key)))
export const tryBillDiscount = (cart: Cart, around: Around, how: BillDiscount) => tried(setBillDiscount(cart, around, how), around, asksForBill)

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
  // The same rule closes both, each by its own topic. So the lowest price is refused for what gets nothing here,
  // also where that is the normal price: without one nobody can tell that it is not less.
  const lowest = priceBill({ ...its, drugItemDiscount: drugBillDiscount, discount: null, lines: bill.lines.map((line) => ({ ...line, prices: [], overrideSatang: 1 })) }).lines
  const without = priced.lines.flatMap(({ totalSatang }, line) => {
    const because = whyNotLower(lowest[line])
    return because ? [{ line, because, satang: totalSatang ?? 0 }] : []
  })
  const all = priceBill({ ...its, discount: { satang: Number.MAX_SAFE_INTEGER } })
  return { fromSatang: priced.totalSatang - without.reduce((n, { satang }) => n + satang, 0), mostSatang: all.totalSatang === null && all.why === 'discount_too_large' ? all.mostSatang : 0, without }
}
