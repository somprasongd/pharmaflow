import type { KeptBill } from './bill'
import type { Cart } from './cart'
import { readCart } from './cart-read'
import { cartKeeper, readKept, type SoldCart } from './cart-store'
import { goesWith, type Mark } from './forget'
import { isSameHere, type Here } from './origin'
import type { OtherPaid } from './paid'
import { isSame, type SaleSet } from './sale-data'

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

/** Of what a page that was closed left. missing: the goods that did not come back. others: how many more bills wait.
 *  latest: nobody could read what was left, and this is the last bill that was sold here, if that can be read. */
export interface LeftOut { missing: readonly string[]; isDiscountGone: boolean; others: number; latest?: KeptBill | null }
/** For the bill that comes back. partly: some of it was sold before, in the bill with this number. */
export interface Words { unsold: Unsaid; unsure: Unsaid; partly: (no: string, goods: readonly string[]) => Unsaid }

export interface Taken { id: string; by: number; all: readonly Pick<OtherPaid, 'channel' | 'amount'>[] }

/** Made once, above the lock. There is one page to sell on at a device, so there is one bill. */
export function openBills() {
  let its: (Here & OpenBill) | null = null
  type Attempt = { id: string; isOld: boolean }
  let paying: Attempt | null = null
  /** Payments that did not end yet. isOld: somebody began another one of the same bill since. */
  const attempts = new Set<Attempt>()
  /** What somebody typed on the page to pay on that did not come in cash. In memory alone, and gone once it was seen, paid or thrown away. */
  let taken: Taken | null = null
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
  let brought: { till: Here; isDone: boolean; done: Promise<void> } | null = null
  /** Those of a closed page that are told after the one that is told now. */
  let untold: SoldCart[] = []
  /** The cart with this id has goods in it that this bill sold before. word: says so once the page was closed, until the last of them is out. */
  let follows: { id: string; bill: KeptBill; word?: Unsaid } | null = null
  const inBoth = ({ lines }: Cart) => { const all = follows?.bill.content.lines; return lines.filter((l) => all?.some(({ product }) => product === l.productId)).map((l) => l.productId) }
  let leftOut: LeftOut | null = null
  /** How often the data of this device went from this browser. */
  let forgets = 0
  const left = ({ cart: { id, lines } }: OpenBill) => ({ lines: lines.length, isUnsure: unsure.has(id) || paying?.id === id })
  const stateOf = (id: string) => (sold.has(id) ? 'sold' : paying?.id === id ? 'paying' : null)
  /** What is not over yet. Until then the page is not loaded again. */
  const now = () => (last ? 'sold' : paying ? 'paying' : its ? 'open' : null)
  function tellNext() {
    const [was, open] = [untold.shift(), its]
    if (!was) return
    const { open: then } = readKept(was.row, null)
    its = then && { ...brought!.till, ...then }
    bills.tellSold(was.bill, follows?.bill.id === was.bill.id ? 'otherwise' : 'left')
    sold.add(was.bill.id)
    its = open
    tell()
  }
  async function bringBack(mine: NonNullable<typeof brought>, { products }: Pick<SaleSet, 'products'>, words: Words) {
    // What this page has itself comes first.
    if (now()) return
    const before = forgets
    const found = await disk.open(mine.till)
    if (before !== forgets || brought !== mine || now()) return
    if ('is' in found) { leftOut = { missing: [], isDiscountGone: false, others: 0, latest: found.latest }; return }
    const { sold: all, open, others } = found
    const back = open && readKept(open.row, products)
    if (back?.open) {
      const { cart, names } = back.open
      its = { ...mine.till, cart, names }
      if (open!.isUnsure) unsure.add(cart.id)
      // Not that of a cart that went with another installation.
      follows = open!.after && { id: cart.id, bill: open!.after }
      const again = follows ? inBoth(cart) : []
      if (follows && again.length) follows.word = words.partly(follows.bill.no, again.map((id) => names.get(id) ?? ''))
      unsaid = open!.isUnsure || !follows?.word ? { id: cart.id, ...(open!.isUnsure ? words.unsure : words.unsold) } : null
    }
    if (back?.missing.length || back?.isDiscountGone || others) leftOut = { missing: back?.missing ?? [], isDiscountGone: !!back?.isDiscountGone, others }
    untold = all
    tellNext()
  }
  const bills = {
    now,
    /** Whether something is lost when this page is closed now. What is kept on the device comes back. */
    wouldGo: () => (last !== null && !disk.has(last.bill.id)) || (its !== null && !disk.isKept(its.cart)),
    whyNotKept: disk.trouble,
    /** What a page that was closed left comes here. Once for a shop and a device, before the page to sell on begins a bill. words: of the bill that comes back. */
    bringBack(set: Here & Pick<SaleSet, 'products'>, words: Words) {
      const { shopId, deviceId, installation, deviceAddedAt } = set
      if (brought && isSameHere(brought.till, set)) {
        // The set before may not have said it yet.
        brought.till.installation ??= installation
        brought.till.deviceAddedAt ??= deviceAddedAt
        return brought.done
      }
      const mine = { till: { shopId, deviceId, installation, deviceAddedAt }, isDone: false, done: Promise.resolve() }
      brought = mine
      // The numbers are the same, so nobody said that it goes (forget).
      if (its && isSame(its, set) && !isSameHere(its, set)) {
        gone = left(its)
        forgotten.add(its.cart.id)
        its = null
      }
      return (mine.done = bringBack(mine, set, words).finally(() => { mine.isDone = true; tell() }))
    },
    isBrought: (till: Here) => !!brought?.isDone && isSameHere(brought.till, till),
    leftOut: () => leftOut,
    seeLeftOut() { leftOut = null; tell() },
    /** With nothing in it there is no bill to go on with. Returns how many lines went with the bill of another shop or device.
     *  isUnsure: the same for whether nobody knows that those were not sold. */
    keep({ shopId, deviceId, installation, deviceAddedAt }: Here, { cart, names }: OpenBill) {
      const here = { shopId, deviceId, installation, deviceAddedAt }
      const [before, followed] = [now(), follows]
      // With the last of it out, what comes next is for somebody else.
      if (!cart.lines.length) {
        emptied = cart.id
        if (unsaid?.id === cart.id) unsaid = null
        if (taken?.id === cart.id) taken = null
      }
      if (follows?.id === cart.id && !inBoth(cart).length) follows = null
      const went = its && !isSameHere(its, here) ? left(its) : lost
      if (went.lines) gone = went
      its = cart.lines.length && !sold.has(cart.id) && !forgotten.has(cart.id) ? { ...here, cart, names } : null
      lost = none
      if (cart.lines.length && last?.how === 'otherwise' && cart.id !== last.bill.id && (follows?.id !== cart.id || follows.bill.id !== last.bill.id)) follows = { id: cart.id, bill: last.bill }
      if (brought && !sold.has(cart.id) && !forgotten.has(cart.id)) disk.keep(here, { cart, names }, follows?.id === cart.id && inBoth(cart).length ? follows.bill.id : undefined)
      if (now() !== before || went.lines || follows !== followed) tell()
      return went
    },
    /** null: there is none of this shop and this device. wrong: where it cannot be read. */
    of(here: Here): OpenBill | { wrong: string } | null {
      if (!its || !isSameHere(its, here)) return null
      const { cart, wrong } = readCart(its.cart)
      return cart ? { cart, names: its.names } : { wrong }
    },
    /** What the next page tells of another device stays. */
    clear() { its = null; void disk.drop(); tell() },
    /** Somebody wants the page without what is in the cart. False: it may come back, so nothing was thrown away. */
    async throwAway() {
      if (its && !(await disk.throwAway(its.cart.id))) return false
      its = null
      tell()
      return true
    },
    gone: () => gone,
    seeGone() { gone = null; lost = none; tell() },
    /** Nobody knows whether what is in the cart was sold. */
    isOpenUnsure: () => !!its && left(its).isUnsure,
    /** The goods in the cart go on as another bill, as nobody can read the one with this number. */
    renumber(id: string, next: string) { if (taken?.id === id) taken = { ...taken, id: next }; if (follows?.id === id) follows = { ...follows, id: next } },
    /** The data of a device goes from this browser (forget.ts), and with it what is here of that device. */
    forget(mark: Mark) {
      if (brought && goesWith(mark, brought.till)) { forgets++; leftOut = null }
      untold = untold.filter(({ bill }) => !goesWith(mark, bill))
      if (!mark.but) { lost = none; gone = null }
      if (its && goesWith(mark, its)) {
        forgotten.add(its.cart.id)
        if (mark.but) lost = left(its)
        if (unsaid?.id === its.cart.id) unsaid = null
        taken = null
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
      const mine = { id, isOld: false }
      for (const each of attempts) if (each.id === id) each.isOld = true
      attempts.add(mine)
      unsaid = null
      taken = null
      if (emptied === id) emptied = null
      paying = mine
      tell()
      try {
        if (await open() !== 'sold') return
        sold.add(id)
        if (its?.cart.id === id) its = null
      } finally {
        attempts.delete(mine)
        if (paying === mine) paying = null
        tell()
      }
    },
    /** Somebody sees that the page to pay on is gone, and it never said how it ended. When it still says sold, that counts.
     *  isUnsold: that page itself says that nothing was sold. */
    comeBack(isUnsold = false) { if (paying && !isUnsold) unsure.add(paying.id); paying = null; tell() },
    /** Each time that something else is typed. Told only once no page to pay on is there. */
    take(id: string, by: number, all: Taken['all']) { taken = all.length ? { id, by, all: all.map(({ channel, amount }) => ({ channel, amount })) } : null },
    takenOf: (id: string) => (taken?.id === id && !stateOf(id) ? taken : null),
    seeTaken() { taken = null; tell() },
    /** No answer came to a payment of this bill, so it may have been sold. */
    doubt(id: string) { unsure.add(id) },
    isUnsure: (id: string) => unsure.has(id),
    /** For a page that is gone. It stays until the bill is paid again, or has nothing in it. */
    leaveWord(id: string, { kind, title, text }: Unsaid) { if (forgotten.has(id) || emptied === id) return; unsaid = { id, kind, title, text }; tell() },
    wordOf: (id: string) => (unsaid?.id === id ? unsaid : null),
    /** Which goods in the cart were sold before. It stays when the bill goes to the payment and comes back. */
    soldBefore: (id: string) => (follows?.id === id ? (follows.word ?? null) : null),

    /** As soon as it is kept, before the payment ends, also when no page is there. It stays until somebody saw it: they have to give the change.
     *  isHere: the page that took the money is still open. */
    tellSold(bill: KeptBill, as: JustSold['how'], isHere = true) {
      if (!isHere && forgotten.has(bill.id)) return
      // The page that is gone took other money than whoever began to take it again since, and it is that which counts.
      const how = as === 'sold' && !isHere && [...attempts].some(({ id, isOld }) => id === bill.id && isOld) ? 'again' : as
      if (taken?.id === bill.id && how !== 'otherwise') taken = null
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
    see() { if (last) void disk.drop(last.bill.id); last = null; tellNext(); tell() },
    stateOf,
    watch(watcher: () => void) { watchers.add(watcher); return () => { watchers.delete(watcher) } },
  }
  return bills
}
export type OpenBills = ReturnType<typeof openBills>
