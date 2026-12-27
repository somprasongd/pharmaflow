import { priceLine } from '@pharmaflow/rules'
import { useEffect, useEffectEvent, useMemo, useReducer, useState } from 'react'
import { addProduct, isSeller, lotsFor, newCart, type Around, type Cart, type Did } from '@/local/cart'
import { checkCart } from '@/local/cart-check'
import type { saleClock } from '@/local/clock'
import { readEntry, type Entry } from '@/local/entry'
import { catalogueOf, type Place, type SaleProduct } from '@/local/products'
import { onDay, type SaleSet } from '@/local/sale-data'
import { productName, UNKNOWN } from '@/ui/unknown'
import { clearedWords, refusals, whyNot } from './sale-words'

/** What the page needs from whoever shows it. It asks no server and keeps nothing itself. */
export interface SaleInput {
  /** As it was kept (sale-store.ts). Give a new one whenever something in it changed. */
  set: Pick<SaleSet, 'settings' | 'products' | 'lots' | 'serverTime'>
  shop: Pick<Around, 'isShiftOpen' | 'staff' | 'onDuty' | 'posts'>
  /** Who is at this device now, with their rights. */
  person: Around['person']
  /** One for the whole program, which hears from the server. */
  clock: Pick<ReturnType<typeof saleClock>, 'now' | 'off'>
  /** For a new bill. No other bill has it. */
  billId: string
  /** A bill that was kept, as when the screen was locked. Only read at the start. */
  kept?: Cart | null
  /** With every new cart, to keep it. */
  onCart?: (cart: Cart) => void
  staffName: (id: number) => string | null
}

/** What was put in, taken out or put together last. key: its line. */
interface Said { text: string; line: number | null; undo?: { productId: number; unitId: number; quantity: number } }
/** Something did not go as whoever sells may think. It stays until somebody closes it, whatever is scanned next. */
export interface Trouble { id: number; kind: 'block' | 'warn'; title: string; text?: string; choices?: { places: readonly Place[]; quantity: number } }
type Now = Omit<Around, 'products'> & Pick<ReturnType<typeof onDay>, 'products'>
interface State { cart: Cart; said: Said | null; troubles: readonly Trouble[]; nextId: number; /** Also of what this device does not have any more. */ names: ReadonlyMap<number, string> }

const tell = (state: State, trouble: Omit<Trouble, 'id'>): State => ({ ...state, nextId: state.nextId + 1, troubles: [{ ...trouble, id: state.nextId }, ...state.troubles] })

/** Every line looks through all lots there are, which takes too long in a shop with thousands. adds: a product that is not in the cart yet. */
const withLotsOf = <Its extends Around>(its: Its, { lines }: Cart, adds: number[] = []): Its =>
  ({ ...its, lots: lotsFor(its.lots, new Set([...adds, ...lines.map((l) => l.productId)]), lines.flatMap((l) => l.picked?.map((p) => p.lotId) ?? [])) })

/** The lots that are shown now are seen, so that it is told when they get worse. A bill with nothing in it is anybody's. */
function settle(now: State, its: Now): State {
  const known = now.cart.lines.flatMap(({ productId }) => { const product = its.products.get(productId); return product ? [[productId, productName(product)] as const] : [] })
  const isNew = known.some(([id, name]) => now.names.get(id) !== name)
  const next = !now.cart.lines.length && !isSeller(now.cart, its) ? newCart(now.cart.id, its) : checkCart(now.cart, withLotsOf(its, now.cart)).cart
  return next === now.cart && !isNew ? now : { ...now, cart: next, names: isNew ? new Map([...now.names, ...known]) : now.names }
}

export function useSale({ set, shop, person, clock, billId, kept, onCart }: SaleInput) {
  const look = () => ({ ...clock.now(), off: clock.off() })
  const [time, setTime] = useState(look)
  const day = useMemo(() => onDay(set, time.today), [set, time.today])
  const catalogue = useMemo(() => catalogueOf(day.products.values()), [day])
  const around = useMemo((): Now => ({ ...day, ...shop, person, at: time.at, isOnCredit: false }), [day, shop, person, time.at])
  // One after the other, each with the cart of the one before, also when two scans come before the page is drawn again.
  const [state, act] = useReducer((now: State, next: (now: State) => State) => next(now), null, (): State =>
    settle({ cart: kept ?? newCart(billId, around), said: null, troubles: [], nextId: 1, names: new Map() }, around))
  const { cart, names } = state

  useEffect(() => act((now) => settle(now, around)), [around])
  const keep = useEffectEvent((its: Cart) => onCart?.(its))
  useEffect(() => keep(cart), [cart])

  /** what: for the refusal, such as the name of the product. said: of the cart after it. adds: the product that comes in. */
  function run(what: string, command: (cart: Cart, around: Around) => Did, said?: (did: Did, before: Cart) => Said | null, adds?: number) {
    // A price may have begun since the page looked last.
    const now = look()
    const its = { ...around, at: now.at, today: now.today }
    setTime(now)
    act((before) => {
      const did = command(before.cart, withLotsOf(its, before.cart, adds === undefined ? [] : [adds]))
      if (did.refused) return tell(before, { kind: 'block', title: `ไม่ได้เปลี่ยนตะกร้า: ${refusals[did.refused]}`, text: what })
      const after = settle({ ...before, cart: did.cart, said: said ? said(did, before.cart) : before.said }, its)
      return did.cleared.length ? tell(after, { kind: 'warn', title: clearedWords(did.cleared), text: what }) : after
    })
  }

  const nameOf = (productId: number) => { const product = around.products.get(productId); return product ? productName(product) : (names.get(productId) ?? `สินค้าเลข ${productId} ชื่อ${UNKNOWN}`) }

  function add(product: Pick<SaleProduct, 'id' | 'tradeName' | 'strengthText'>, unit: { id: number; name: string }, quantity: number) {
    const what = `${productName(product)} ${quantity.toLocaleString('en-US')} ${unit.name}`
    run(what, (its, now) => addProduct(its, now, product.id, unit.id, quantity), (did, before) => {
      const line = did.cart.lines.find((l) => l !== before.lines.find(({ key }) => key === l.key))
      return { text: `ใส่ ${what}${line && line.quantity !== quantity ? ` · ในบิลเป็น ${line.quantity.toLocaleString('en-US')} ${unit.name}` : ''}`, line: line?.key ?? null }
    }, product.id)
  }

  /** unused: what somebody typed before a scan, and nobody can tell what for. */
  function take(entry: Entry, unused = '') {
    const note = unused && `ไม่ได้ใช้ "${unused}" ที่พิมพ์ค้างไว้`
    const warn = (trouble: Omit<Trouble, 'id'>) => act((now) => tell(now, { ...trouble, text: [trouble.text, note].filter(Boolean).join(' · ') }))
    if (entry.is === 'wrong_quantity') return warn({ kind: 'warn', title: 'ยังไม่ได้ใส่ เพราะอ่านจำนวนหน้า * ไม่ได้', text: `อ่านได้ ${entry.typed} จำนวนต้องเป็น 1 ถึง 9,999` })
    const scanned = catalogue.scan(entry.is === 'code' ? entry.code : entry.words)
    const { quantity } = entry
    if (scanned.is === 'unknown') return warn({ kind: 'warn', title: `ไม่พบ Barcode ${scanned.code}`, text: 'ไม่มีเลขนี้ในสินค้าของร้าน จึงยังไม่ได้ใส่ในบิล' })
    if (scanned.is === 'choose') return warn({ kind: 'warn', title: 'Barcode นี้มีหลายรายการ เลือกให้ตรงกับของในมือ', choices: { places: scanned.places, quantity } })
    const { product, unit, because } = scanned.place
    if (scanned.is === 'refused') return warn({ kind: 'block', title: `ยังไม่ได้ใส่ ${productName(product)} (${unit.name})`, text: whyNot(product, because) })
    add(product, unit, quantity)
    if (note) warn({ kind: 'warn', title: `ใส่ ${productName(product)} จำนวน ${quantity.toLocaleString('en-US')}` })
  }

  /** What a product costs that somebody found by its name: in its smallest unit that has a price. The seller changes it in the cart. */
  function offerOf({ id }: SaleProduct, quantity: number) {
    const its = around.products.get(id)
    const all = (its?.units ?? []).filter(({ retiredAt }) => retiredAt === null || retiredAt > around.at).toSorted((a, b) => a.factor - b.factor)
      .map((unit) => ({ unit, priced: priceLine({ product: its!.product, unitRetiredAt: unit.retiredAt, prices: unit.prices, quantity, isMember: false, drugBulkPrice: around.drugBulkPrice, at: around.at }) }))
    return all.find(({ priced }) => priced.totalSatang !== null) ?? all[0]
  }

  const close = (id: number) => act((now) => ({ ...now, troubles: now.troubles.filter((each) => each.id !== id) }))
  const miss = (keys: string) => act((now) => tell(now, { kind: 'warn', title: `ยิง ${keys} ขณะมีกล่องเปิดอยู่`, text: 'ยังไม่ได้ใส่ในบิล ปิดกล่องแล้วยิงใหม่' }))
  const result = useMemo(() => checkCart(cart, withLotsOf(around, cart)), [cart, around])
  /** keys: of a scanner. before: what stood in the search. */
  function takeScan(keys: string, before: string) {
    const whole = readEntry(before + keys, true)
    // A quantity that waits there is for what comes next, wherever the focus is. Or the scanner stopped for a moment in the middle.
    const isWhole = /[*๕]\s*$/.test(before) || (whole.is === 'code' && catalogue.scan(whole.code).is !== 'unknown')
    if (isWhole) take(whole)
    else take(readEntry(keys, true), before.trim())
  }
  return { ...state, around, catalogue, off: time.off, result, run, add, take, takeScan, offerOf, nameOf, close, miss }
}
export type Sale = ReturnType<typeof useSale>
