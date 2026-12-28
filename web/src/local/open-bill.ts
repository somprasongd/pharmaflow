import type { KeptBill } from './bill'
import type { Cart } from './cart'
import { readCart } from './cart-read'
import type { Till } from './sale-data'

// The bill that is being sold, while the page to sell on is away because the screen is locked, and whether it is being paid
// (test/scenarios/POS-01.md, S39 and S40). It may have answers about health in it, so it is in memory alone and never in a log.
// Issue 359 is about a browser that closes.

/** names: of its products, also of those that this device does not have any more. */
export interface OpenBill { cart: Cart; names: ReadonlyMap<number, string> }
/** How a payment ended. back: nothing was sold, and the bill goes on. */
export type Paid = 'sold' | 'back'
/** A bill that is kept, for whoever is there to see. again: it was kept before, and is not sold twice. otherwise: it was kept before with other goods,
 *  and what is in the cart is not sold. isMore: something else came into the cart while nobody knew that it was sold. */
export interface JustSold { bill: KeptBill; how: 'sold' | 'again' | 'otherwise'; isMore: boolean }

/** Why a payment sold nothing, or that nobody knows, in words for whoever comes after the page to pay on went away. */
export interface Unsaid { kind: 'block' | 'warn' | 'unknown'; title: string; text: string }

/** Made once, above the lock. There is one page to sell on at a device, so there is one bill. */
export function openBills() {
  let its: (Till & OpenBill) | null = null
  let paying: { id: string } | null = null
  const sold = new Set<string>()
  const unsure = new Set<string>()
  let last: JustSold | null = null
  let unsaid: (Unsaid & { id: string }) | null = null
  const watchers = new Set<() => void>()
  const tell = () => { for (const watcher of watchers) watcher() }
  const stateOf = (id: string) => (sold.has(id) ? 'sold' : paying?.id === id ? 'paying' : null)
  return {
    /** With nothing in it there is no bill to go on with. Returns how many lines went with the bill of another shop or device. */
    keep({ shopId, deviceId }: Till, { cart, names }: OpenBill) {
      const gone = its && (its.shopId !== shopId || its.deviceId !== deviceId) ? its.cart.lines.length : 0
      its = cart.lines.length && !sold.has(cart.id) ? { shopId, deviceId, cart, names } : null
      return gone
    },
    /** null: there is none of this shop and this device. wrong: where it cannot be read. */
    of({ shopId, deviceId }: Till): OpenBill | { wrong: string } | null {
      if (its?.shopId !== shopId || its.deviceId !== deviceId) return null
      const { cart, wrong } = readCart(its.cart)
      return cart ? { cart, names: its.names } : { wrong }
    },
    clear() { its = null },

    /** Until open ends, or somebody says that it is over, the bill is not changed and not paid again. What it ends with counts, also when no page is there. */
    async pay(id: string, open: () => Promise<Paid>) {
      if (stateOf(id)) return
      const mine = { id }
      unsaid = null
      paying = mine
      tell()
      try {
        if (await open() !== 'sold') return
        sold.add(id)
        if (its?.cart.id === id) its = null
      } finally {
        if (paying === mine) paying = null
        tell()
      }
    },
    /** Somebody sees that the page to pay on is gone, and it never said how it ended. When it still says sold, that counts. */
    comeBack() { if (paying) unsure.add(paying.id); paying = null; tell() },
    /** No answer came to a payment of this bill, so it may have been sold. */
    doubt(id: string) { unsure.add(id) },
    isUnsure: (id: string) => unsure.has(id),
    /** For a page that is gone. It stays until the bill is paid again. */
    leaveWord(id: string, { kind, title, text }: Unsaid) { unsaid = { id, kind, title, text }; tell() },
    wordOf: (id: string) => (unsaid?.id === id ? unsaid : null),

    /** As soon as it is kept, before the payment ends, also when no page is there. It stays until somebody saw it: they have to give the change. */
    tellSold(bill: KeptBill, how: JustSold['how']) {
      const now = its?.cart.id === bill.id ? its.cart.lines : []
      const { lines } = bill.content
      last = { bill, how, isMore: how !== 'otherwise' && now.some((l, i) => l.productId !== lines[i]?.product || l.unitId !== lines[i].unit || l.quantity !== lines[i].qty) }
      tell()
    },
    justSold: () => last,
    see() { last = null; tell() },
    stateOf,
    watch(watcher: () => void) { watchers.add(watcher); return () => { watchers.delete(watcher) } },
  }
}
export type OpenBills = ReturnType<typeof openBills>
