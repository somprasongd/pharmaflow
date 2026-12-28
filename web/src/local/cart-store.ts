import { originOf, originTables, isOfDevice, isOfOther } from './origin'
import { isBill, type KeptBill } from './bill'
import { isObject, isWhole, notAsked, type Cart } from './cart'
import { readCart } from './cart-read'
import { newKey } from './new-key'
import type { OpenBill } from './open-bill'
import { tillIn, type SaleSet, type Till } from './sale-data'
import { isSame, type TillRow } from './sale-store'
import { openStore, type Failed } from './store'

// Keeps the bill that is being sold on this device, so that it is there when the page was closed (test/scenarios/OFF-01.md, from S181 on). It
// goes with the data to sell with (belongTo in sale-store.ts). Each row is one bill, and stays until it is over: with a bill of the
// same id it was sold, and without one it was not.

/** tab: of the page that has it open. at: by the clock of this device. */
interface Row extends Till { id: string; tab: string; at: number; cart: unknown; names: unknown; installation?: string | undefined; deviceAddedAt?: number | undefined }
/** other_tab: another one has this bill now, which can only be without HTTPS. */
export type CartTrouble = Failed['because'] | 'other_tab'
/** What a page that was closed left. sold: not seen by anybody yet. isUnsure: there is a bill of it that nobody can read. others: how many more there are. */
export interface LeftCarts { sold: { row: Row; bill: KeptBill } | null; open: { row: Row; isUnsure: boolean } | null; others: number }
const nothing: LeftCarts = { sold: null, open: null, others: 0 }

const isDay = (x: unknown) => typeof x === 'string' && /^\d{4}-\d\d-\d\d$/.test(x)
const listOf = (x: unknown) => (Array.isArray(x) ? (x as unknown[]) : [])
/** Each field is named here, so that a new one is not kept by itself. Never who takes the drug, what they answered, or that somebody confirmed anything (ADR 0039). */
const formOf = ({ version, id, sellerId, lines, discount, seen }: Cart) => ({
  version, id, sellerId, discount, seen,
  lines: lines.map(({ productId, unitId, quantity, given, picked, newLotExpiresOn }) => ({ productId, unitId, quantity, given, picked, newLotExpiresOn: isDay(newLotExpiresOn) ? newLotExpiresOn : null })),
})

/** What can be sold on. missing: lines that did not come back, by the name of the product. products: null when it does not matter what the device has now. */
export function readKept({ id, cart, names }: Pick<Row, 'id' | 'cart' | 'names'>, products: SaleSet['products'] | null): { open: OpenBill | null; missing: string[]; isDiscountGone: boolean } {
  const its = isObject(cart) ? cart : {}
  const known = new Map(listOf(names).filter((x): x is [number, string] => Array.isArray(x) && isWhole(x[0], 1) && typeof x[1] === 'string'))
  const base = { version: its.version, id, sellerId: its.sellerId, discount: null, inDate: null, ...notAsked }
  const all = listOf(its.lines).map((line, i) => {
    const productId = isObject(line) ? line.productId : null
    const seen = listOf(its.seen).find((s) => isObject(s) && s.productId === productId)
    // By itself, so that one that is damaged takes no other with it.
    const [right] = readCart({ ...base, nextKey: 2, lines: [{ ...(line as object), key: 1 }], seen: [seen] }).cart?.lines ?? []
    const isHere = right && (!products || products.some((p) => p.id === right.productId && p.units.some((u) => u.id === right.unitId)))
    return isHere ? { right, seen } : { missing: known.get(productId as number) ?? `บรรทัดที่ ${i + 1} ไม่ทราบชื่อ` }
  })
  const [good, missing] = [all.flatMap((each) => ('right' in each ? each : [])), all.flatMap((each) => each.missing ?? [])]
  if (!good.length) return { open: null, missing: missing.length ? missing : known.size ? [...known.values()] : ['ทั้งตะกร้า ไม่ทราบชื่อ'], isDiscountGone: false }
  const whole = { ...base, nextKey: good.length + 1, lines: good.map(({ right }, i) => ({ ...right, key: i + 1 })), seen: [...new Set(good.map(({ seen }) => seen))] }
  // An amount off the bill was for all of it (withoutAmount in cart.ts).
  const isFor = !missing.length || !isObject(its.discount) || !isObject(its.discount.how) || !('satang' in its.discount.how)
  const withIts = isFor ? readCart({ ...whole, discount: its.discount ?? null }).cart : null
  return { open: { cart: withIts ?? readCart(whole).cart!, names: known }, missing, isDiscountGone: !withIts && its.discount != null }
}

const nameOf = (tab: unknown) => `pharmaflow-cart ${String(tab)}`
function using() {
  const { db, inOne } = openStore()
  return { inOne, carts: db.table<Row, string>('carts'), bills: db.table<KeptBill, string>('bills'), sale: db.table<TillRow, string>('sale'), origin: originTables(db) }
}

/** For one page, as long as it is open. tell: whenever trouble or isKept may say something else. Nothing is opened before it is used. */
export function cartKeeper(tell: () => void) {
  const tab = newKey()
  const { locks } = navigator as { locks?: LockManager }
  let holding: Promise<void> | undefined
  /** Until this page is gone, so that the others know that its bill is open. */
  const hold = () => (holding ??= new Promise((done) => {
    if (!locks) return done()
    locks.request(nameOf(tab), () => { done(); return new Promise(() => {}) }).catch(() => done())
  }))
  /** Without HTTPS nobody can tell, so none. Then the bill comes to the page that was opened last, and the one before hears it. */
  const openTabs = async () => new Set((await locks?.query().catch(() => null))?.held?.map(({ name }) => name))

  let its: ReturnType<typeof using> | undefined
  const use = () => (its ??= using())

  let last = Promise.resolve()
  /** One after the other. */
  function next(act: () => Promise<void>) { last = last.then(act).catch(() => { /* Then it is not in kept. */ }) }
  /** What is kept of each bill of this page. */
  const kept = new Map<string, Cart>()
  let wanted: OpenBill | null = null
  let trouble: CartTrouble | null = null

  /** Those of these rows that were never sold go. In a transaction. */
  async function clear(rows: Row[]) {
    const { carts, bills } = use()
    const sales = await bills.bulkGet(rows.map(({ id }) => id))
    const gone = rows.flatMap(({ id }, i) => (isBill(sales[i]) ? [] : [id]))
    await carts.bulkDelete(gone)
    return gone
  }

  return {
    /** Nobody waits for it. Of several that come while one is written only the last counts. */
    keep({ shopId, deviceId }: Till, open: OpenBill) {
      wanted = open
      next(async () => {
        if (wanted !== open) return
        const { cart, names } = open
        const { inOne, carts, bills, sale, origin } = use()
        await hold()
        const done = await inOne('rw', [carts, bills, sale, origin.server], async () => {
          if (!isSame(await sale.get('till'), { shopId, deviceId })) return 'other_till' as const
          const all = await carts.toArray()
          if (all.some((r) => r.id === cart.id && r.tab !== tab)) return 'other_tab' as const
          const gone = await clear(all.filter((r) => r.tab === tab && (r.id !== cart.id || !cart.lines.length)))
          const from = await originOf(origin)
          if (cart.lines.length) await carts.put({ id: cart.id, shopId, deviceId, tab, at: Date.now(), cart: formOf(cart), names: cart.lines.flatMap(({ productId }) => { const name = names.get(productId); return name === undefined ? [] : [[productId, name]] }), installation: from?.installation, deviceAddedAt: from?.deviceAddedAt })
          return gone
        })
        const isDone = Array.isArray(done)
        if (isDone) { for (const id of done) kept.delete(id); if (cart.lines.length) kept.set(cart.id, cart) }
        trouble = isDone || done === 'other_till' ? null : done === 'other_tab' ? done : done.because
        tell()
      })
    },
    /** Somebody saw what came of this bill. Without an id: all of this page that was not sold is over. */
    drop(id?: string) {
      if (!its) return
      const { inOne, carts, bills } = its
      if (id === undefined) wanted = null
      next(async () => {
        await inOne('rw', [carts, bills], async () => {
          const mine = (await carts.toArray()).filter((r) => r.tab === tab && (id === undefined || r.id === id))
          await (id === undefined ? clear(mine) : carts.bulkDelete(mine.map((r) => r.id)))
        })
        if (id === undefined) kept.clear()
        else kept.delete(id)
        tell()
      })
    },
    /** What a page left that is not open any more. It is of this one from now on. */
    async open(who: Till): Promise<LeftCarts> {
      await hold()
      const { inOne, carts, bills, origin } = use()
      const before = await inOne('r', [carts], () => carts.toArray())
      if ('is' in before) return nothing
      const others = await openTabs()
      // Only of these: one that is not among them came since.
      const closed = new Set(before.flatMap((r) => (others.has(nameOf(r.tab)) ? [] : [r.tab])))
      const done = await inOne('rw', [carts, bills, origin.server], async (): Promise<LeftCarts> => {
        const [from, all] = [await originOf(origin), (await carts.toArray()).filter((r) => closed.has(r.tab))]
        // Whose it was cannot be read: it is of this one, or it would have gone with the data of the other.
        const here = all.filter((r) => !tillIn(r) || isSame(r, who)).toSorted((a, b) => (Number(b.at) || 0) - (Number(a.at) || 0))
        const strange = here.filter((r) => tillIn(r) && (isOfOther(r, from) || !isOfDevice(r, from)))
        await carts.bulkDelete(strange.map(({ id }) => id))
        const rows = here.filter((r) => !strange.includes(r))
        const sales: unknown[] = await bills.bulkGet(rows.map(({ id }) => id))
        const [sold, open] = [sales.findIndex(isBill), sales.findIndex((bill) => !isBill(bill))]
        const mine = [sold, open].flatMap((i) => rows[i] ?? [])
        await carts.bulkPut(mine.map((r) => ({ ...r, tab })))
        return { sold: sold < 0 ? null : { row: rows[sold]!, bill: sales[sold] as KeptBill }, open: open < 0 ? null : { row: rows[open]!, isUnsure: sales[open] !== undefined }, others: Math.max(0, sales.filter((bill) => !isBill(bill)).length - 1) }
      })
      if ('is' in done) return nothing
      // It is not told once more to this page, and closing it loses nothing.
      if (done.sold) kept.set(done.sold.bill.id, {} as Cart)
      return done
    },
    /** Also when it changed since, as what was sold is in the bill. */
    has: (id: string) => kept.has(id),
    isKept: (cart: Cart) => kept.get(cart.id) === cart,
    /** Why the bill as it is now is not kept. */
    trouble: () => trouble,
  }
}
