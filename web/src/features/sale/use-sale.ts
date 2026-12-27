import { priceLine, type Approval } from '@pharmaflow/rules'
import { useEffect, useEffectEvent, useMemo, useReducer, useState } from 'react'
import { approveAs, approversOf, lostBy, withDuty, withPins, type Approved, type CheckPin, type Lost } from '@/local/approve'
import { addProduct, isSeller, lotsFor, newCart, type Around, type Cart, type Did } from '@/local/cart'
import { acceptChanges, checkCart, type Change, type CheckedCart } from '@/local/cart-check'
import type { saleClock } from '@/local/clock'
import { readEntry, type Entry } from '@/local/entry'
import { catalogueOf, type Place, type SaleProduct } from '@/local/products'
import { onDay, type SaleSet } from '@/local/sale-data'
import { productName, UNKNOWN } from '@/ui/unknown'
import { refusals, whyNot } from './sale-words'

/** What the page needs from whoever shows it. It asks no server and keeps nothing itself. */
export interface SaleInput {
  /** As it was kept (sale-store.ts). Give a new one whenever something in it changed. */
  set: Pick<SaleSet, 'settings' | 'products' | 'lots' | 'serverTime'>
  shop: Pick<Around, 'isShiftOpen' | 'staff' | 'onDuty' | 'posts'>
  /** Who is at this device now, with their rights. */
  person: Around['person']
  /** One for the whole program, which hears from the server. */
  clock: Pick<ReturnType<typeof saleClock>, 'now'>
  /** For a new bill. No other bill has it. */
  billId: string
  staffName: (id: number) => string | null
  /** Missing: a PIN cannot be checked here yet (issue 304), so nobody can confirm a bill. */
  checkPin?: CheckPin | undefined
}

/** What was put in, taken out or put together last. key: its line. */
interface Said { text: string; line: number | null }
/** Something did not go as whoever sells may think. It stays until somebody closes it, whatever is scanned next. */
export interface Trouble { id: number; kind: 'block' | 'warn'; title: string; text?: string; choices?: { places: readonly Place[]; quantity: number } }
type Now = Omit<Around, 'products'> & Pick<ReturnType<typeof onDay>, 'products'>
interface State {
  cart: Cart; said: Said | null; troubles: readonly Trouble[]; nextId: number
  /** Of this bill as it is now, with the lots of then. They have the answers about health in them: never keep or log them. */
  approvals: readonly (Approval & Pick<CheckedCart['checked'], 'taken'>)[]
  /** Why the last ones do not count any more. */
  lost: Lost | null
  /** Pharmacists who went on duty here with a PIN. It ends with this page: nothing keeps it yet. */
  onDuty: readonly number[]
  /** When each person last gave a PIN here for a bill of their own. It ends with this page too. */
  pins: Readonly<Record<number, number>>
}
/** With what people did here with their PIN. */
const withState = <Its extends Around>(its: Its, { onDuty, pins }: Pick<State, 'onDuty' | 'pins'>) => withPins(withDuty(its, onDuty), pins)

const unusedNote = (typed: string) => `ไม่ได้ใช้ "${typed}" ที่พิมพ์ค้างไว้`
const tell = (state: State, trouble: Omit<Trouble, 'id'>): State => ({ ...state, nextId: state.nextId + 1, troubles: [{ ...trouble, id: state.nextId }, ...state.troubles] })

/** Every line looks through all lots there are, which takes too long in a shop with thousands. adds: a product that is not in the cart yet. */
const withLotsOf = <Its extends Around>(its: Its, { lines }: Cart, adds: number[] = []): Its =>
  ({ ...its, lots: lotsFor(its.lots, new Set([...adds, ...lines.map((l) => l.productId)]), lines.flatMap((l) => l.picked?.map((p) => p.lotId) ?? [])) })

/**
 * The lots that are shown now are seen, so that it is told when they get worse. A bill with nothing in it is anybody's.
 * An approval goes as soon as the bill is not what was approved, and does not come back when it is so again.
 */
function settle(now: State, its: Now, isEdit = false): State {
  const isEmpty = !now.cart.lines.length
  const { cart, checked } = checkCart(now.cart, withLotsOf(withState(its, now), now.cart))
  const next = isEmpty && !isSeller(now.cart, its) ? newCart(now.cart.id, its) : cart
  const approvals = isEmpty ? [] : now.approvals.filter((a) => a.seal === checked.seal)
  const gone = now.approvals.find((a) => !approvals.includes(a))
  const lost = isEmpty ? null : gone ? (isEdit ? 'bill' : lostBy(gone.taken, checked.taken)) : now.lost
  return next === now.cart && !gone && lost === now.lost ? now : { ...now, cart: next, approvals: gone ? approvals : now.approvals, lost }
}

export function useSale({ set, shop, person, clock, billId }: SaleInput) {
  const look = () => ({ ...clock.now(), set })
  const [time, setTime] = useState(look)
  // New data never counts with an older time.
  if (time.set !== set) setTime(look())
  const day = useMemo(() => onDay(set, time.today), [set, time.today])
  const catalogue = useMemo(() => catalogueOf(day.products.values()), [day])
  const around = useMemo((): Now => ({ ...day, ...shop, person, at: time.at, isOnCredit: false }), [day, shop, person, time.at])
  // One after the other, each with the cart of the one before, also when two scans come before the page is drawn again.
  const [state, act] = useReducer((now: State, next: (now: State) => State) => next(now), null, (): State =>
    settle({ cart: newCart(billId, around), said: null, troubles: [], nextId: 1, approvals: [], lost: null, onDuty: [], pins: {} }, around))
  const { cart, approvals, onDuty, pins } = state

  useEffect(() => act((now) => settle(now, around)), [around])
  const lookAgain = useEffectEvent(() => setTime(look()))
  // A price may begin and a lot expire while nobody does anything. A browser lets the timer of a hidden page wait.
  useEffect(() => {
    const again = () => lookAgain()
    const timer = setInterval(again, 15_000)
    document.addEventListener('visibilitychange', again)
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', again) }
  }, [])

  /** what: for the refusal, such as the name of the product. said: of the cart after it. adds: the product that comes in. note: to be told either way. */
  function run(what: string, command: (cart: Cart, around: Around) => Did, said?: (did: Did, before: Cart) => Said | null, adds?: number, note = '') {
    // A price may have begun since the page looked last.
    const now = look()
    const its = { ...around, at: now.at, today: now.today }
    setTime(now)
    act((before) => {
      const did = command(before.cart, withLotsOf(its, before.cart, adds === undefined ? [] : [adds]))
      if (did.refused) return tell(before, { kind: 'block', title: `ไม่ได้เปลี่ยนตะกร้า: ${refusals[did.refused]}`, text: note ? `${what} · ${note}` : what })
      const next = settle({ ...before, cart: did.cart, said: said ? said(did, before.cart) : before.said }, its, true)
      return note ? tell(next, { kind: 'warn', title: `ใส่ ${what}`, text: note }) : next
    })
  }

  const nameOf = (productId: number) => { const product = around.products.get(productId); return product ? productName(product) : `สินค้าเลข ${productId} ชื่อ${UNKNOWN}` }

  function add(product: Pick<SaleProduct, 'id' | 'tradeName' | 'strengthText'>, unit: { id: number; name: string }, quantity: number, note?: string) {
    const what = `${productName(product)} ${quantity.toLocaleString('en-US')} ${unit.name}`
    run(what, (its, now) => addProduct(its, now, product.id, unit.id, quantity), (did, before) => {
      const line = did.cart.lines.find((l) => l !== before.lines.find(({ key }) => key === l.key))
      return { text: `ใส่ ${what}${line && line.quantity !== quantity ? ` · ในบิลเป็น ${line.quantity.toLocaleString('en-US')} ${unit.name}` : ''}`, line: line?.key ?? null }
    }, product.id, note)
  }

  /** unused: what somebody typed before a scan, and nobody can tell what for. */
  function take(entry: Entry, unused = '') {
    const note = unused && unusedNote(unused)
    const warn = (trouble: Omit<Trouble, 'id'>) => act((now) => tell(now, { ...trouble, text: [trouble.text, note].filter(Boolean).join(' · ') }))
    if (entry.is === 'wrong_quantity') return warn({ kind: 'warn', title: 'ยังไม่ได้ใส่ เพราะอ่านจำนวนหน้า * ไม่ได้', text: `อ่านได้ ${entry.typed} จำนวนต้องเป็น 1 ถึง 9,999` })
    const scanned = catalogue.scan(entry.is === 'code' ? entry.code : entry.words)
    const { quantity } = entry
    if (scanned.is === 'unknown') return warn({ kind: 'warn', title: `ไม่พบ Barcode ${scanned.code}`, text: 'ไม่มีเลขนี้ในสินค้าของร้าน จึงยังไม่ได้ใส่ในบิล' })
    if (scanned.is === 'choose') return warn({ kind: 'warn', title: 'Barcode นี้มีหลายรายการ เลือกให้ตรงกับของในมือ', choices: { places: scanned.places, quantity } })
    const { product, unit, because } = scanned.place
    if (scanned.is === 'refused') return warn({ kind: 'block', title: `ยังไม่ได้ใส่ ${productName(product)} (${unit.name})`, text: whyNot(product, because) })
    add(product, unit, quantity, note)
  }

  /** What a product costs that somebody found by its name: in its smallest unit that has a price. The seller changes it in the cart. */
  function offerOf({ id }: SaleProduct, quantity: number) {
    const its = around.products.get(id)
    const all = (its?.units ?? []).filter(({ retiredAt }) => retiredAt === null || retiredAt > around.at).toSorted((a, b) => a.factor - b.factor)
      .map((unit) => ({ unit, priced: priceLine({ product: its!.product, unitRetiredAt: unit.retiredAt, prices: unit.prices, quantity, isMember: false, drugBulkPrice: around.drugBulkPrice, at: around.at }) }))
    return all.find(({ priced }) => priced.totalSatang !== null) ?? all[0]
  }

  const close = (id: number) => act((now) => ({ ...now, troubles: now.troubles.filter((each) => each.id !== id) }))
  const forBill = (its: Now) => withLotsOf(withState(its, { onDuty, pins }), cart)
  const result = useMemo(() => checkCart(cart, withLotsOf(withState(around, { onDuty, pins }), cart), approvals), [cart, around, approvals, onDuty, pins])

  /** Whoever sells saw these changes. */
  function accept(shown: readonly Change[]) {
    const { refused } = acceptChanges(cart, forBill(around), shown)
    if (!refused) run('', (its, now) => acceptChanges(its, now, shown))
    return refused
  }
  /** The PIN of this person was right, for what the panel showed when they began with it. */
  function approve(staffId: number, shown: CheckedCart): Approved {
    const now = look()
    const its = { ...around, at: now.at, today: now.today }
    setTime(now)
    const did = approveAs(cart, forBill(its), staffId, shown, approvals)
    const { goesOnDuty, approval, refused } = did
    if (!refused) act((before) => settle({
      ...before, lost: null, pins: staffId === cart.sellerId ? { ...before.pins, [staffId]: now.at } : before.pins, onDuty: goesOnDuty ? [...before.onDuty, staffId] : before.onDuty, approvals: approval ? [...before.approvals, { ...approval, taken: shown.checked.taken }] : before.approvals,
    }, its))
    return did
  }
  const approvers = () => approversOf(cart, forBill(around), result, approvals)

  /** A scan while something is open over the page. It is not in the bill, and nobody may think that it is. */
  const refuseScan = (_: string, before: string) => act((now) => tell(now, { kind: 'warn', title: 'ยังไม่ได้ใส่สินค้าที่ยิง', text: `ยิงขณะแผงตรวจก่อนรับเงินเปิดอยู่ ปิดแผงแล้วยิงใหม่${before.trim() && ` · ${unusedNote(before.trim())}`}` }))
  /** keys: of a scanner. before: what stood in the search. */
  function takeScan(keys: string, before: string) {
    const whole = readEntry(before + keys, true)
    // A quantity that waits there is for what comes next, wherever the focus is. Or the scanner stopped for a moment in the middle.
    const isWhole = /[*๕]\s*$/.test(before) || (whole.is === 'code' && catalogue.scan(whole.code).is !== 'unknown')
    take(isWhole ? whole : readEntry(keys, true), isWhole ? '' : before.trim())
  }
  return { ...state, around, catalogue, result, run, add, take, takeScan, refuseScan, offerOf, nameOf, close, accept, approve, approvers, lookAgain: () => setTime(look()) }
}
export type Sale = ReturnType<typeof useSale>
