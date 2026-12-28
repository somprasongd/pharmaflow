import type { KeptBill } from './bill'
import type { Cart } from './cart'
import { readCart } from './cart-read'
import { cartKeeper, readKept } from './cart-store'
import { goesWith, type Mark } from './forget'
import type { SaleSet, Till } from './sale-data'
import { isSame } from './sale-store'

// The bill that is being sold, while the page to sell on is away because the screen is locked, and whether it is being paid
// (test/scenarios/POS-01.md, S39 and S40). It may have answers about health in it, so all of it is in memory alone and never in a log.
// cart-store.ts keeps the rest of it on this device, for when the page is closed.

/** names: of its products, also of those that this device does not have any more. */
export interface OpenBill { cart: Cart; names: ReadonlyMap<number, string> }
/** How a payment ended. back: nothing was sold, and the bill goes on. */
export type Paid = 'sold' | 'back'
/** A bill that is kept, for whoever is there to see. again: it was kept before, and is not sold twice. otherwise: it was kept before with other goods,
 *  and what is in the cart is not sold. left: a page that was closed kept it, and nobody saw it. isMore: something else came into the cart while nobody knew that it was sold.
 *  isLess: something of the bill went out of the cart then. */
export interface JustSold { bill: KeptBill; how: 'sold' | 'again' | 'otherwise' | 'left'; isMore: boolean; isLess: boolean }

/** Why a payment sold nothing, or that nobody knows, in words for whoever comes after the page to pay on went away. */
export interface Unsaid { kind: 'block' | 'warn' | 'unknown'; title: string; text: string }

/** Of what a page that was closed left. missing: the goods that did not come back. others: how many more bills wait. */
export interface LeftOut { missing: readonly string[]; isDiscountGone: boolean; others: number }

/** Made once, above the lock. There is one page to sell on at a device, so there is one bill. */
export function openBills() {
  let its: (Till & OpenBill) | null = null
  let paying: { id: string } | null = null
  const sold = new Set<string>()
  const unsure = new Set<string>()
  let last: JustSold | null = null
  /** Of bills that went with their device. Nobody sees again what came of them, but for whoever still has the page open that took the money. */
  const forgotten = new Set<string>()
  /** Lines of a bill that went as somebody signed in as another device. The next page tells it. */
  const none = { lines: 0, isUnsure: false }
  let lost = none
  /** The same once a page has told it, until somebody closes that. */
  let gone: typeof none | null = null
  /** The bill that had nothing in it last. What still comes of it is not for the next customer, who gets the same number. */
  let emptied: string | null = null
  let unsaid: (Unsaid & { id: string }) | null = null
  const watchers = new Set<() => void>()
  const tell = () => { for (const watcher of watchers) watcher() }
  const disk = cartKeeper(tell)
  /** For which shop and device it was asked what a closed page left. Until then nothing is kept on the device. */
  let brought: { till: Till; isDone: boolean; done: Promise<void> } | null = null
  let leftOut: LeftOut | null = null
  /** How often data went from this browser. */
  let forgets = 0
  const left = ({ cart: { id, lines } }: OpenBill) => ({ lines: lines.length, isUnsure: unsure.has(id) || paying?.id === id })
  const stateOf = (id: string) => (sold.has(id) ? 'sold' : paying?.id === id ? 'paying' : null)
  /** What is not over yet. Until then the page is not loaded again. */
  const now = () => (last ? 'sold' : paying ? 'paying' : its ? 'open' : null)
  async function bringBack(set: Pick<SaleSet, 'shopId' | 'deviceId' | 'products'>, words: Record<'unsold' | 'unsure', Unsaid>) {
    // What this page has itself comes first.
    if (now()) return
    const [{ shopId, deviceId }, before] = [set, forgets]
    const { sold: was, open, others } = await disk.open({ shopId, deviceId })
    if (before !== forgets || now()) return
    if (was) {
      const { open: then } = readKept(was.row, null)
      its = then && { shopId, deviceId, ...then }
      bills.tellSold(was.bill, 'left')
      sold.add(was.bill.id)
      its = null
    }
    const back = open && readKept(open.row, set.products)
    if (back?.open) {
      its = { shopId, deviceId, ...back.open }
      if (open!.isUnsure) unsure.add(its.cart.id)
      unsaid = { id: its.cart.id, ...words[open!.isUnsure ? 'unsure' : 'unsold'] }
    }
    if (back?.missing.length || back?.isDiscountGone || others) leftOut = { missing: back?.missing ?? [], isDiscountGone: !!back?.isDiscountGone, others }
  }
  const bills = {
    now,
    /** Whether something is lost when this page is closed now. What is kept on the device comes back. */
    wouldGo: () => (last !== null && !disk.has(last.bill.id)) || (its !== null && !disk.isKept(its.cart)),
    whyNotKept: disk.trouble,
    /** What a page that was closed left comes here. Once for a shop and a device, before the page to sell on begins a bill. words: of the bill that comes back. */
    bringBack(set: Parameters<typeof bringBack>[0], words: Parameters<typeof bringBack>[1]) {
      if (brought && isSame(brought.till, set)) return brought.done
      const mine = { till: { shopId: set.shopId, deviceId: set.deviceId }, isDone: false, done: Promise.resolve() }
      brought = mine
      return (mine.done = bringBack(set, words).finally(() => { mine.isDone = true; tell() }))
    },
    isBrought: (till: Till) => !!brought?.isDone && isSame(brought.till, till),
    leftOut: () => leftOut,
    seeLeftOut() { leftOut = null; tell() },
    /** With nothing in it there is no bill to go on with. Returns how many lines went with the bill of another shop or device.
     *  isUnsure: the same for whether nobody knows that those were not sold. */
    keep({ shopId, deviceId }: Till, { cart, names }: OpenBill) {
      const before = now()
      // With the last of it out, what comes next is for somebody else.
      if (!cart.lines.length) {
        emptied = cart.id
        if (unsaid?.id === cart.id) unsaid = null
      }
      const went = its && !isSame(its, { shopId, deviceId }) ? left(its) : lost
      if (went.lines) gone = went
      its = cart.lines.length && !sold.has(cart.id) && !forgotten.has(cart.id) ? { shopId, deviceId, cart, names } : null
      lost = none
      if (brought && !sold.has(cart.id) && !forgotten.has(cart.id)) disk.keep({ shopId, deviceId }, { cart, names })
      if (now() !== before || went.lines) tell()
      return went
    },
    /** null: there is none of this shop and this device. wrong: where it cannot be read. */
    of({ shopId, deviceId }: Till): OpenBill | { wrong: string } | null {
      if (its?.shopId !== shopId || its.deviceId !== deviceId) return null
      const { cart, wrong } = readCart(its.cart)
      return cart ? { cart, names: its.names } : { wrong }
    },
    /** What the next page tells of another device stays. */
    clear() { its = null; disk.drop(); tell() },
    gone: () => gone,
    seeGone() { gone = null; lost = none; tell() },
    /** Nobody knows whether what is in the cart was sold. */
    isOpenUnsure: () => !!its && left(its).isUnsure,
    /** The data of a device goes from this browser (forget.ts), and with it what is here of that device. */
    forget(mark: Mark) {
      forgets++
      if (brought && goesWith(mark, brought.till)) leftOut = null
      if (!mark.but) { lost = none; gone = null }
      if (its && goesWith(mark, its)) {
        forgotten.add(its.cart.id)
        if (mark.but) lost = left(its)
        if (unsaid?.id === its.cart.id) unsaid = null
        its = null
      }
      if (last && goesWith(mark, last.bill)) last = null
      tell()
    },
    /** The page to sell on goes away. */
    leave() { if (last && forgotten.has(last.bill.id)) { last = null; tell() } },

    /** Until open ends, or somebody says that it is over, the bill is not changed and not paid again. What it ends with counts, also when no page is there. */
    async pay(id: string, open: () => Promise<Paid>) {
      if (stateOf(id)) return
      const mine = { id }
      unsaid = null
      if (emptied === id) emptied = null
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
    /** For a page that is gone. It stays until the bill is paid again, or has nothing in it. */
    leaveWord(id: string, { kind, title, text }: Unsaid) { if (forgotten.has(id) || emptied === id) return; unsaid = { id, kind, title, text }; tell() },
    wordOf: (id: string) => (unsaid?.id === id ? unsaid : null),

    /** As soon as it is kept, before the payment ends, also when no page is there. It stays until somebody saw it: they have to give the change.
     *  isHere: the page that took the money is still open. */
    tellSold(bill: KeptBill, how: JustSold['how'], isHere = true) {
      if (!isHere && forgotten.has(bill.id)) return
      const here = its?.cart.id === bill.id ? its.cart.lines.map((l) => ({ product: l.productId, unit: l.unitId, qty: l.quantity })) : []
      const { lines } = bill.content
      type Goods = Pick<(typeof lines)[number], 'product' | 'unit' | 'qty'>
      const count = (all: readonly Goods[], { product, unit }: Goods) => all.reduce((n, l) => (l.product === product && l.unit === unit ? n + l.qty : n), 0)
      const hasMore = (these: readonly Goods[], those: readonly Goods[]) => how !== 'otherwise' && these.some((l) => count(these, l) > count(those, l))
      // A cart with nothing in it is not here. Somebody took all of it out only when they had the bill back before.
      const isCompared = here.length > 0 || (unsure.has(bill.id) && !forgotten.has(bill.id))
      last = { bill, how, isMore: hasMore(here, lines), isLess: isCompared && hasMore(lines, here) }
      tell()
    },
    /** A payment of it that nobody knew the end of did sell it. The page to sell on is still there. */
    tellFound(bill: KeptBill) { bills.tellSold(bill, 'again'); sold.add(bill.id); if (its?.cart.id === bill.id) its = null; tell() },
    justSold: () => last,
    see() { if (last) disk.drop(last.bill.id); last = null; tell() },
    stateOf,
    watch(watcher: () => void) { watchers.add(watcher); return () => { watchers.delete(watcher) } },
  }
  return bills
}
export type OpenBills = ReturnType<typeof openBills>
