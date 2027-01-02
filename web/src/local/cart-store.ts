import { isOfDevice, isOfOther, isSameHere, originOf, originTables, type Here } from './origin'
import { isBill, type KeptBill } from './bill'
import { isObject, isWhole, notAsked, onlyGiven, onlySeen, type Cart, type CartLine } from './cart'
import { readCart } from './cart-read'
import { newKey } from './new-key'
import { mainIn, mainsOf } from './added-products'
import type { OpenBill } from './open-bill'
import { tillIn, type SaleSet } from './sale-data'
import { isSame, type TillRow } from './sale-store'
import { openStore, type Failed } from './store'

// Keeps the bill that is being sold on this device, so that it is there when the page was closed (test/scenarios/OFF-01.md, from S181 on). It
// goes with the data to sell with (belongTo in sale-store.ts). Each row is one bill, and stays until it is over: with a bill of the
// same id it was sold, and without one it was not.

/** tab: of the page that has it open. at: by the clock of this device. after: a bill that was sold before with goods that are still in this one. round: for the labels (roundOf in open-bill.ts), and tells nothing of anybody. hadCustomer: somebody chose one, and not who. hadPrescription: the same. */
interface Row extends Here { id: string; tab: string; at: number; cart: unknown; names: unknown; round?: string | undefined; hadCustomer?: boolean; hadPrescription?: boolean; after?: string | undefined; waits?: Waits | undefined }
/** Of a bill that was put aside (test/scenarios/POS-08.md). by: who did. mark: another one each time. isLeft: nobody did, and its page was closed. */
export interface Waits { by: number | null; at: number; mark: string; isLeft?: boolean }
/** Of no page, so that none takes, writes or clears it as its own. */
const noTab = ''
export type WaitingRow = Row
export const mostWaiting = 30
/** other_tab: another one has this bill now, which can only be without HTTPS. */
export type CartTrouble = Failed['because'] | 'other_tab'
/** A bill of a page that was closed, which nobody has seen yet. */
export interface SoldCart { row: Row; bill: KeptBill }
/** What a page that was closed left. isUnsure: there is a bill of it that nobody can read. after: see Row. others: how many more there are. areWaiting: those are with the bills that wait now. */
export interface LeftCarts { sold: SoldCart[]; open: LeftCart | null; others: number; areWaiting: boolean }
export interface LeftCart { row: Row; isUnsure: boolean; after: KeptBill | null }
/** taken: it does not wait any more. unsure: nobody knows whether what is open was sold. missing: nothing of it can come back, so it still waits. */
export type NotMoved = CartTrouble | 'taken' | 'full' | 'unsure' | 'other_till' | { missing: string[] }
/** put: the one that waits from now on. back: what of the bill came back, with where it was. null: none was asked for. */
export interface Moved { put: Row | null; back: (LeftCart & { its: ReturnType<typeof readKept> & { open: OpenBill } }) | null }
export const hasMoved = (x: NotMoved | Moved): x is Moved => typeof x === 'object' && 'back' in x
/** Nobody can tell what was left. latest: the last bill that this device sold, when at least that can be read. */
export interface Unread { is: 'unread'; latest: KeptBill | null }

/** The bills that somebody threw away while they could not be deleted. */
const thrownKey = 'pharmaflow-cart-thrown'
const thrown = () => { try { return listOf(JSON.parse(localStorage.getItem(thrownKey) ?? '[]')) } catch { return [] } }

const isDay = (x: unknown) => typeof x === 'string' && /^\d{4}-\d\d-\d\d$/.test(x)
const listOf = (x: unknown) => (Array.isArray(x) ? (x as unknown[]) : [])
const onlyThere = (its: object) => Object.fromEntries(Object.entries(its).filter(([, x]) => x !== undefined))
/** Each field is named here, so that a new one is not kept by itself. Never who takes the drug, what they answered, or that somebody confirmed anything (ADR 0039). */
export const formOf = ({ version, id, sellerId, lines, discount, seen }: Cart) => ({
  version, id, sellerId, discount: onlyGiven(discount), seen: seen.map(onlySeen),
  lines: lines.map(({ productId, unitId, quantity, given, picked, newLotExpiresOn, was, saw }) => onlyThere({
    productId, unitId, quantity, given: onlyGiven(given), picked: picked && picked.map((p) => ({ lotId: p.lotId, quantity: p.quantity })), newLotExpiresOn: isDay(newLotExpiresOn) ? newLotExpiresOn : null, was,
    saw: saw && { unitId: saw.unitId, quantity: saw.quantity, among: saw.among, satang: saw.satang, isOther: saw.isOther },
    // Does not compile once a line has a field that nobody decided about here.
  } satisfies Record<Exclude<keyof CartLine, 'key'>, unknown>)),
})

/** What can be sold on. missing: lines that did not come back, by the name of the product. products: null when it does not matter what the device has now. */
export function readKept({ id, cart, names }: Pick<Row, 'id' | 'cart' | 'names'>, products: SaleSet['products'] | null): { open: OpenBill | null; missing: string[]; isDiscountGone: boolean } {
  const its = isObject(cart) ? cart : {}
  const known = new Map(listOf(names).filter((x): x is [number, string] => Array.isArray(x) && isWhole(x[0], 1) && typeof x[1] === 'string'))
  // One that is sold as another by now is turned into that once the bill is on the screen (withMain).
  const mains = mainsOf(products ?? [])
  const base = { version: its.version, id, sellerId: its.sellerId, discount: null, inDate: null, ...notAsked }
  const all = listOf(its.lines).map((line, i) => {
    const productId = isObject(line) ? line.productId : null
    const seen = listOf(its.seen).find((s) => isObject(s) && s.productId === productId)
    // By itself, so that one that is damaged takes no other with it.
    const [right] = readCart({ ...base, nextKey: 2, lines: [{ ...(line as object), key: 1 }], seen: [seen] }).cart?.lines ?? []
    const isHere = right && (!products || products.some((p) => p.id === right.productId && p.units.some((u) => u.id === right.unitId)) || mainIn(mains, right.productId))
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
  const { db, inOne, watch } = openStore()
  return { inOne, watch, carts: db.table<Row, string>('carts'), bills: db.table<KeptBill, string>('bills'), sale: db.table<TillRow, string>('sale'), origin: originTables(db) }
}

/** A set of another installation may have come since, and this page still has the one before. */
const isNow = (here: Here, till: TillRow | undefined, from: Awaited<ReturnType<typeof originOf>>) => isSame(till, here) && !isOfOther(here, from) && isOfDevice(here, from)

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
  /** The tab that is still in the row of a bill, when this page took it over and could not write that. */
  const claimed = new Map<string, string>()
  const isMine = (r: Row) => r.tab === tab || claimed.get(r.id) === r.tab
  /** Bills that this page put aside. What it still says of one is not kept, or it would take it back. */
  const aside = new Set<string>()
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

  const rowOf = ({ shopId, deviceId, installation, deviceAddedAt }: Here, { cart, names, round, hadCustomer }: OpenBill, after?: string): Row => ({
    shopId, deviceId, installation, deviceAddedAt, id: cart.id, tab, round, hadCustomer: !!hadCustomer, hadPrescription: !!cart.prescription || cart.isPrescriptionGone, after, at: Date.now(), cart: formOf(cart), names: cart.lines.flatMap(({ productId }) => { const name = names.get(productId); return name === undefined ? [] : [[productId, name]] }),
  })

  /** Somebody saw what came of this bill. Without an id: all of this page that was not sold is over. False: it is still there. */
  async function drop(id?: string) {
    if (!its) return true
    const { inOne, carts, bills } = its
    if (id === undefined) wanted = null
    let isGone = false
    next(async () => {
      const done = await inOne('rw', [carts, bills], async () => {
        const mine = (await carts.toArray()).filter((r) => isMine(r) && (id === undefined || r.id === id))
        await (id === undefined ? clear(mine) : carts.bulkDelete(mine.map((r) => r.id)))
      })
      isGone = !done
      if (id === undefined) kept.clear()
      else kept.delete(id)
      tell()
    })
    await last
    return isGone
  }

  return {
    /** Nobody waits for it. Of several that come while one is written only the last counts. */
    keep(here: Here, open: OpenBill, after?: string) {
      wanted = open
      next(async () => {
        const { cart } = open
        if (wanted !== open || aside.has(cart.id)) return
        const { inOne, carts, bills, sale, origin } = use()
        await hold()
        const done = await inOne('rw', [carts, bills, sale, origin.server], async () => {
          const from = await originOf(origin)
          if (!isNow(here, await sale.get('till'), from)) return 'other_till' as const
          const all = await carts.toArray()
          if (all.some((r) => r.id === cart.id && !isMine(r))) return 'other_tab' as const
          const gone = await clear(all.filter((r) => isMine(r) && (r.id !== cart.id || !cart.lines.length)))
          if (cart.lines.length) await carts.put(rowOf(here, open, after))
          return gone
        })
        const isDone = Array.isArray(done)
        if (isDone) { for (const id of done) kept.delete(id); if (cart.lines.length) kept.set(cart.id, cart) }
        trouble = isDone || done === 'other_till' ? null : done === 'other_tab' ? done : done.because
        tell()
      })
    },
    drop,
    isAside: (id: string) => aside.has(id),
    /** Both or neither, in one go: open is put aside, and the one with this id is of this page from now on. */
    async move(here: Here, open: (OpenBill & { after?: string | undefined }) | null, waits: Waits, id: string | null, products: SaleSet['products']) {
      let did = 'storage' as NotMoved | Moved
      next(async () => {
        const { inOne, carts, bills, sale, origin } = use()
        const done = await inOne('rw', [carts, bills, sale, origin.server], async (): Promise<NotMoved | Moved> => {
          const from = await originOf(origin)
          if (!isNow(here, await sale.get('till'), from)) return 'other_till'
          const all = await carts.toArray()
          const waiting = all.filter((r) => r.tab === noTab && isSameHere(r, here))
          const row = waiting.find((r) => r.id === id)
          const sold: unknown = row && await bills.get(row.id)
          if (id !== null && (!row || isBill(sold))) return 'taken'
          const found = row && readKept(row, products)
          if (found && !found.open) return { missing: found.missing }
          if (open) {
            if (all.some((r) => r.id === open.cart.id && !isMine(r))) return 'other_tab'
            if (await bills.get(open.cart.id)) return 'unsure'
            if (!row && waiting.length >= mostWaiting) return 'full'
          }
          const put = open && { ...rowOf(here, open, open.after), tab: noTab, waits }
          if (put) await carts.put(put)
          if (!row || !found?.open) return { put, back: null }
          await carts.put({ ...row, tab, waits: undefined })
          const after = typeof row.after === 'string' ? await bills.get(row.after) : undefined
          return { put, back: { row, isUnsure: sold !== undefined, after: isBill(after) ? after : null, its: { ...found, open: found.open } } }
        })
        did = typeof done === 'object' && 'is' in done ? done.because : done
        if (!hasMoved(did)) return
        if (open) { aside.add(open.cart.id); kept.delete(open.cart.id); claimed.delete(open.cart.id) }
        if (id !== null) aside.delete(id)
      })
      await last
      return did
    },
    /** null: it is gone. */
    async discard(id: string): Promise<NotMoved | null> {
      const { inOne, carts } = use()
      const done = await inOne('rw', [carts], async () => {
        if ((await carts.get(id))?.tab !== noTab) return 'taken' as const
        await carts.delete(id)
        return null
      })
      return done && typeof done === 'object' ? done.because : done
    },
    /** Tells which bills wait for this shop and device, now and whenever a tab changes that. null: nobody can read it. */
    watch(who: () => Here, tellThem: (rows: Row[] | null) => void) {
      const { carts, bills, inOne, watch } = use()
      let n = 0
      return watch(['carts', 'bills'], () => {
        const mine = ++n
        void inOne('r', [carts, bills], async () => {
          const waiting = (await carts.toArray()).filter((r) => r.tab === noTab && isSameHere(r, who()))
          const sales: unknown[] = await bills.bulkGet(waiting.map((r) => r.id))
          return waiting.filter((_, i) => !isBill(sales[i])).toSorted((a, b) => (b.waits?.at ?? 0) - (a.waits?.at ?? 0))
        }).then((rows) => { if (mine === n) tellThem('is' in rows ? null : rows) })
      })
    },
    /** This bill never comes back, also when it cannot be deleted now. False: it may. */
    async throwAway(id: string) {
      try { localStorage.setItem(thrownKey, JSON.stringify([...thrown(), ...kept.keys(), id])) } catch { return drop() }
      void drop()
      return true
    },
    /** What a page left that is not open any more. It is of this one from now on. */
    async open(who: Here): Promise<LeftCarts | Unread> {
      await hold()
      const { inOne, carts, bills, origin } = use()
      const before = await inOne('r', [carts], () => carts.toArray())
      const [others, away] = [await openTabs(), thrown()]
      // Only of these: one that is not among them came since.
      const closed = new Set('is' in before ? [] : before.flatMap((r) => (others.has(nameOf(r.tab)) ? [] : [r.tab])))
      const look = (canWrite: boolean) => inOne(canWrite ? 'rw' : 'r', [carts, bills, origin.server], async () => {
        const [from, all] = [await originOf(origin), (await carts.toArray()).filter((r) => closed.has(r.tab))]
        // Whose it was cannot be read: it is of this one, or it would have gone with the data of the other.
        const here = all.filter((r) => !tillIn(r) || isSame(r, who)).toSorted((a, b) => (Number(b.at) || 0) - (Number(a.at) || 0))
        const strange = here.filter((r) => tillIn(r) && (isOfOther(r, from) || !isOfDevice(r, from)))
        const ours = here.filter((r) => !strange.includes(r) && (!tillIn(r) || isSameHere(r, who)))
        const sales: unknown[] = await bills.bulkGet(ours.map(({ id }) => id))
        const sold = ours.flatMap((row, i): SoldCart[] => { const bill = sales[i]; return isBill(bill) ? [{ row, bill }] : [] })
        const unsold = ours.flatMap((row, i) => (isBill(sales[i]) ? [] : [{ row, isUnsure: sales[i] !== undefined }]))
        const [open, ...rest] = unsold.filter(({ row }) => !away.includes(row.id) && row.tab !== noTab)
        const after = typeof open?.row.after === 'string' ? await bills.get(open.row.after) : undefined
        const mine = [...sold, ...(open ? [open] : [])].map(({ row }) => row)
        const gone = unsold.filter(({ row }) => away.includes(row.id))
        if (canWrite) {
          await carts.bulkDelete([...strange, ...gone.map(({ row }) => row)].map(({ id }) => id))
          await carts.bulkPut(mine.map((r) => ({ ...r, tab })))
          const { shopId, deviceId, installation, deviceAddedAt } = who
          await carts.bulkPut(rest.map(({ row }) => ({ ...row, shopId, deviceId, installation, deviceAddedAt, tab: noTab, waits: { by: null, at: row.at, mark: '', isLeft: true } })))
        }
        return { mine, left: { sold, open: open ? { ...open, after: isBill(after) ? after : null } : null, others: rest.length, areWaiting: canWrite } }
      })
      const written = 'is' in before ? before : await look(true)
      // On a full disk what is there can still be read, and somebody has to see it.
      const done = 'is' in before || !('is' in written) ? written : await look(false)
      if ('is' in done) {
        const all = await inOne('r', [bills], () => bills.toArray())
        const [latest = null] = 'is' in all ? [] : all.filter((b) => isBill(b) && isSameHere(b, who)).toSorted((a, b) => Date.parse(b.content.soldAt) - Date.parse(a.content.soldAt))
        return { is: 'unread', latest }
      }
      if ('is' in written) for (const { id, tab: ofWhom } of done.mine) claimed.set(id, ofWhom)
      else if (away.length) try { localStorage.setItem(thrownKey, JSON.stringify(thrown().filter((id) => !away.includes(id)))) } catch { /* No other bill has that id. */ }
      // It is not told once more to this page, and closing it loses nothing.
      for (const { bill } of done.left.sold) kept.set(bill.id, {} as Cart)
      return done.left
    },
    /** Also when it changed since, as what was sold is in the bill. */
    has: (id: string) => kept.has(id),
    isKept: (cart: Cart) => kept.get(cart.id) === cart,
    /** Why the bill as it is now is not kept. */
    trouble: () => trouble,
  }
}
