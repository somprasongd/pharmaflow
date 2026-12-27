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

/** Made once, above the lock. There is one page to sell on at a device, so there is one bill. */
export function openBills() {
  let its: (Till & OpenBill) | null = null
  let paying: { id: string } | null = null
  const sold = new Set<string>()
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
    comeBack() { paying = null; tell() },
    stateOf,
    watch(watcher: () => void) { watchers.add(watcher); return () => { watchers.delete(watcher) } },
  }
}
export type OpenBills = ReturnType<typeof openBills>
