import { billStore } from './bill-store'
import { newCustomerStore } from './new-customer'
import { every, keeping, keepSaleData } from './sale-pull'
import { saleStore } from './sale-store'
import { keepSeries } from './series-pull'
import { seriesStore, type Who } from './series-store'
import { openStore } from './store'

// No bill goes before a set says whose browser this is and of which server, and the server said which series it uses (origin.ts). The page to
// sell on asks for both. This does when nobody opens that page (test/scenarios/OFF-01.md, S164). The customers that were added here wait for the set too (CUS-02.md, S64).

/** How often it looks whether there is something to ask. */
export const look = 15_000
/** For the page to sell on, which asks by itself, to be there first. */
const soon = 1_000
/** When a set was asked for last, by a clock that nobody sets. Not of one screen: people lock and unlock it all day. */
let askedAt = -Infinity

/** While somebody who may sell has this device unlocked. It asks until bills may go, and then as often as the page to sell on would, as
 *  only that tells that the server was restored. Without bills it asks once for the customers that wait, and else nothing. Gives what stops it. */
export function keepReady(who: Who, { opened = openStore() }: { opened?: ReturnType<typeof openStore> } = {}) {
  const [bills, customers] = [billStore(opened), newCustomerStore(opened)]
  /** Null: nothing waits. */
  const whether = async () => { const is = await bills.isReady(); return is === null && (await customers.isHeld()) ? false : is }
  let isStopped = false
  let stopAsking: (() => void) | undefined

  function ask() {
    let isPulled = false
    let stopSeries: (() => void) | undefined
    const stopSale = keepSaleData({ store: saleStore(opened), shopId: who.shopId, tell: ({ pull }) => {
      if (pull?.is !== 'saved' || isPulled) return
      isPulled = true
      askedAt = performance.now()
      void next()
    } })
    const stop = stopAsking = () => { stopSale(); stopSeries?.(); stopAsking = undefined }
    async function next() {
      const isReady = await whether()
      if (stopAsking !== stop) return
      if (isReady === true || isReady === null) stop()
      else stopSeries ??= keepSeries({ store: seriesStore(opened), who, tell: ({ ask: its }) => { if (its?.is === 'taken') void next() } })
    }
  }

  async function turn() {
    // The page to sell on does it.
    if (keeping() > (stopAsking ? 1 : 0)) { askedAt = performance.now(); return stopAsking?.() }
    if (stopAsking) return
    const isReady = await whether()
    if (isStopped || stopAsking || typeof isReady !== 'boolean' || (isReady && performance.now() - askedAt < every)) return
    ask()
  }
  const [first, timer] = [setTimeout(() => void turn(), soon), setInterval(() => void turn(), look)]
  return () => { isStopped = true; clearTimeout(first); clearInterval(timer); stopAsking?.(); opened.db.close() }
}
