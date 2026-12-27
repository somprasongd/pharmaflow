import type { Cart } from './cart'
import { readCart } from './cart-read'
import type { Till } from './sale-data'

// The bill that is being sold, while the page to sell on is away because the screen is locked (test/scenarios/POS-01.md, S39). It
// may have answers about health in it, so it is in memory alone and never in a log. Issue 359 is about a browser that closes.

/** names: of its products, also of those that this device does not have any more. */
export interface OpenBill { cart: Cart; names: ReadonlyMap<number, string> }

/** Made once, above the lock. There is one page to sell on at a device, so there is one bill. */
export function openBills() {
  let its: (Till & OpenBill) | null = null
  return {
    /** With nothing in it there is no bill to go on with. */
    keep({ shopId, deviceId }: Till, { cart, names }: OpenBill) { its = cart.lines.length ? { shopId, deviceId, cart, names } : null },
    /** null: there is none of this shop and this device. wrong: where it cannot be read. */
    of({ shopId, deviceId }: Till): OpenBill | { wrong: string } | null {
      if (its?.shopId !== shopId || its.deviceId !== deviceId) return null
      const { cart, wrong } = readCart(its.cart)
      return cart ? { cart, names: its.names } : { wrong }
    },
    clear() { its = null },
  }
}
export type OpenBills = ReturnType<typeof openBills>
