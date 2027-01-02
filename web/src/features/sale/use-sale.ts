import { isPharmacistHere, priceLine } from '@pharmaflow/rules'
import { useEffect, useEffectEvent, useMemo, useReducer, useState, useSyncExternalStore } from 'react'
import { isInTime, type Proof, type Proven } from '@/local/approval'
import { approveAs, approversOf, contentOf, gatesOfDrugs, lossesNow, noLosses, stillHeld, toApprove, withDuty, withoutLeft, withPins, type Approved, type CheckPin, type Losses, type PinAnswer } from '@/local/approve'
import { addProduct, isSeller, lotsFor, newCart, plainOf, removeLine, renumbered, sayInDate, sellAs, type Around, type BillDiscount, type Cart, type Did, type LineDiscount } from '@/local/cart'
import { acceptChanges, ceilingNow, checkCart, type Change, type CheckedCart } from '@/local/cart-check'
import type { saleClock } from '@/local/clock'
import { readEntry, type Entry } from '@/local/entry'
import { billRoom, tryBillDiscount, tryPrice, whyNoDiscount, type Tried } from '@/local/give'
import { newIn, nothingNoted, stillNoted, withNoted, type Noted } from '@/local/noted'
import { newKey } from '@/local/new-key'
import { mainIn, mainsOf, shownOf, withReal, withWas, type Mains } from '@/local/added-products'
import { standIns, withMain } from '@/local/merged-products'
import type { NewProduct } from '@/local/new-product'
import type { OpenBill, OpenBills } from '@/local/open-bill'
import type { OtherPaid } from '@/local/paid'
import { catalogueOf, isRefused, type Place, type SaleProduct } from '@/local/products'
import { onDay, type SaleSet, type Till } from '@/local/sale-data'
import type { Saved } from '@/local/sale-store'
import type { GoesOnDuty } from '@/local/unlock-store'
import { UNKNOWN } from '@/ui/unknown'
import { unitNameIn } from './gate-items'
import { clearedWords, cut, formInShort, nameInSale, notPaying, refusals, soldAs, twinsOf, wasWords, whyNot, type NamedInSale } from './sale-words'

/** What the page needs from whoever shows it. It asks no server and keeps nothing itself. */
export interface SaleInput {
  /** As it was kept (sale-store.ts). Give a new one whenever something in it changed. */
  set: Pick<SaleSet, 'shopId' | 'deviceId' | 'settings' | 'products' | 'lots' | 'serverTime' | 'drugs' | 'installation' | 'deviceAddedAt'>
  shop: Pick<Around, 'isShiftOpen' | 'staff' | 'onDuty' | 'posts' | 'blocksOverCeiling' | 'asksPinAgain'>
  /** Who is at this device now, with their rights. */
  person: Around['person']
  /** One for the whole program, which hears from the server. */
  clock: Pick<ReturnType<typeof saleClock>, 'now'>
  /** For a new bill. No other bill has it. Another one, while this is shown: the last bill was sold, and an empty one begins. That one is
   *  needed after every sale: nothing is sold under the number of a bill that was sold. */
  billId: string
  staffName: (id: number) => string | null
  /** Missing: a PIN cannot be checked here, so nobody can confirm a bill. */
  checkPin?: CheckPin | undefined
  /** Whose PIN checkPin can look at. whyNobody: when that is nobody who may confirm a discount, why, and what to do about it. Missing: that of everybody in shop. classify: those of them who may say the legal class of a new product. */
  pins?: { of: readonly number[]; whyNobody?: string | undefined; classify?: readonly { id: number; name: string }[] } | undefined
  /** This person just gave a PIN that counts here, at that time, and isNew: went on duty with it. Then shop says at once that they are. Missing: it ends with this page. */
  onDutyPin?: ((staffId: number, at: number, isNew: GoesOnDuty) => void) | undefined
  /** Where the bill is while this page is away. Missing: it goes with the page. */
  bills?: OpenBills | undefined
  /** Keeps a product that somebody adds while they sell, and gives a set that has it. Missing: none can be added here. */
  onNewProduct?: ((its: NewProduct, isDrug: Promise<boolean>) => Promise<Saved | { is: 'drug' }>) | undefined
}

/** What was put in, taken out or put together last. key: its line. */
interface Said { text: string; line: number | null }
/** The title of what says so. Nothing that is told after it takes its place. */
export const notScannedIn = 'ยังไม่ได้ใส่สินค้าที่ยิง'
/** What was told from since on, for a dialog that covers the page: that what was scanned is not in the bill, and the last other thing. */
export function toldSince(troubles: readonly Trouble[], since: number) {
  const told = troubles.filter(({ id }) => id >= since)
  return [told.find(({ title }) => title === notScannedIn), told.find(({ title }) => title !== notScannedIn)].filter((its) => its !== undefined)
}
/** Something did not go as whoever sells may think. It stays until somebody closes it, whatever is scanned next. */
export interface Trouble { id: number; kind: 'block' | 'warn'; title: string; text?: string; choices?: { code: string; places: readonly Place[]; quantity: number }; /** A barcode that the shop does not have. */ missing?: { code: string; quantity: number } }
/** For the page to pay on: a bill, and what it was checked with. All that sell in bill-store.ts needs, but for the money. */
export interface ToPay { set: Till; around: Now; checked: CheckedCart; approvals: readonly Proven[] }
/** again: just before it is kept, with the time and the data of then. null: it is not as it was shown any more, and the page to sell on says what
 *  changed. others: what is paid in other ways than cash, as what is left for cash may be rounded in another way now. renew: what is in the cart goes on as another bill, as this one was kept before with something else. round: for the labels (roundOf in open-bill.ts). */
export interface Payment extends ToPay { again: (others: readonly OtherPaid[]) => ToPay | null; renew: () => void; round?: string }
type Now = Omit<Around, 'products'> & Pick<ReturnType<typeof onDay>, 'products' | 'cashRounding' | 'payChannels'>
interface State {
  cart: Cart; said: Said | null; troubles: readonly Trouble[]; nextId: number
  /** Of the products in the bill, as they were known last. */
  names: ReadonlyMap<number, string>
  /** Those that hold for this bill as it is now. They have the answers about health in them: never keep or log them. */
  approvals: readonly Proven[]
  lost: Losses
  /** Warnings that whoever sells took note of. Of health too: never keep or log them. */
  noted: Noted
  /** Pharmacists who went on duty here with a PIN. It ends with this page, and has nobody while onDutyPin keeps them. */
  onDuty: readonly number[]
  /** When each person last gave a PIN here for a bill of their own. It ends with this page too. */
  pins: Readonly<Record<number, number>>
}
/** With what people did here with their PIN. */
const withState = <Its extends Around>(its: Its, { onDuty, pins }: Pick<State, 'onDuty' | 'pins'>) => withPins(withDuty(its, onDuty), pins)

const unusedNote = (typed: string) => `ไม่ได้ใช้ "${cut(typed)}" ที่พิมพ์ค้างไว้`
const tell = (state: State, trouble: Omit<Trouble, 'id'>): State => ({ ...state, nextId: state.nextId + 1, troubles: [{ ...trouble, id: state.nextId }, ...state.troubles] })

/** Every line looks through all lots there are, which takes too long in a shop with thousands. adds: a product that is not in the cart yet. */
const withLotsOf = <Its extends Around>(its: Its, { lines }: Cart, adds: number[] = []): Its =>
  ({ ...its, lots: lotsFor(its.lots, new Set([...adds, ...lines.map((l) => l.productId)]), lines.flatMap((l) => l.picked?.map((p) => p.lotId) ?? [])) })

/**
 * The lots that are shown now are seen, so that it is told when they get worse. A bill with nothing in it is anybody's, so nothing is noted of it.
 * An approval goes as soon as it does not hold for the bill (whyLost), and does not come back when the bill is as it was again.
 */
function settle(now: State, its: Now): State {
  const isEmpty = !now.cart.lines.length
  const known = withState(its, now)
  const { cart, checked } = checkCart(now.cart, withLotsOf(known, now.cart))
  const next = isEmpty && !isSeller(now.cart, its) ? newCart(now.cart.id, its) : cart
  const stay = withoutLeft(now.approvals, known.onDuty)
  const { approvals, lost } = isEmpty ? { approvals: now.approvals.length ? [] : now.approvals, lost: noLosses } : stillHeld(stay, checked.seal, stay === now.approvals ? now.lost : { ...now.lost, drugs: 'unsure' }, its.at)
  const noted = isEmpty ? nothingNoted : stillNoted(now.noted, checked.seal)
  const news = next.lines.flatMap(({ productId }) => {
    const product = its.products.get(productId)
    return product && now.names.get(productId) !== nameInSale(product) ? [[productId, nameInSale(product)] as const] : []
  })
  if (next === now.cart && approvals === now.approvals && lost === now.lost && noted === now.noted && !news.length) return now
  return { ...now, cart: next, approvals, lost, noted, names: news.length ? new Map([...now.names, ...news]) : now.names }
}

const oldUnit = { kind: 'warn' as const, title: 'จำนวนในบิลยังเป็นของหน่วยเดิม นับใหม่ก่อนขาย' }
const tooMuch = 'ยังรับเงินไม่ได้ เพราะจำนวนมากเกินไปเมื่อนับเป็นหน่วยของร้าน'
/** With the main product in place of each that is the same as it. Whoever sells is told once of another name or unit, of lines that became one, and of what does not hold any more. */
function turnMain(before: State, around: Now, mains: Mains): State {
  const { cart, turned, cleared, tooMany } = withMain(before.cart, around, mains)
  const [old, over] = [before.troubles.find(({ title }) => title === tooMuch), tooMany.map(({ productId, unitId, quantity }) => {
    const [unit, main] = [before.cart.seen.find((s) => s.productId === productId)!.units.find(({ id }) => id === unitId)!, mainIn(mains, productId)!]
    return `${before.names.get(productId) ?? `สินค้าเลข ${productId}`} ${quantity.toLocaleString('en-US')} ${unit.name} เท่ากับ ${(quantity * unit.factor).toLocaleString('en-US')} ${around.products.get(main.product)!.units.find(({ id }) => id === main.unit)!.name}`
  }).join(' · ')]
  const text = over && `${over} · บรรทัดหนึ่งขายได้ไม่เกิน 9,999 ลดจำนวน แล้วขายที่เหลือในบิลอื่น`
  const left = (old?.text ?? '') === text ? before : { ...before, troubles: before.troubles.filter((each) => each !== old) }
  const now = text && left !== before ? tell(left, { kind: 'block', title: tooMuch, text }) : left
  if (cart === now.cart) return now
  const words = turned.map(({ from, to, into }) => {
    const [seen, its] = [now.cart.seen.find((s) => s.productId === from.productId), around.products.get(to.productId)!]
    const names = [now.names.get(from.productId) ?? `สินค้าเลข ${from.productId}`, nameInSale(its)]
    const units = [seen, its].map((each, i) => each?.units.find(({ id }) => id === [from, to][i]!.unitId)?.name ?? '')
    const [was, is] = names.map((name, i) => (units[0] === units[1] ? name : `${name} ${[from, to][i]!.quantity.toLocaleString('en-US')} ${units[i]}`))
    return was === is && into === null ? [] : [`${was} เป็น ${is}${into === null ? '' : ' รวมกับบรรทัดที่มีอยู่'}`]
  })
  const told = [...new Set(words.flat())].join(' · ')
  const next = told ? tell({ ...now, cart }, { kind: 'warn', title: 'สินค้าในบิลเป็นตัวเดียวกับสินค้าของร้าน', text: told }) : { ...now, cart }
  return cleared.length ? tell(next, { kind: 'warn', title: clearedWords(cleared), text: [[...new Set(cleared.flatMap(({ key }) => turned.flatMap(({ from, to }) => (from.key === key ? [nameInSale(around.products.get(to.productId)!)] : []))))].join(' · '), wasWords(cleared)].filter(Boolean).join(' · ') }) : next
}

/** What the prescription was for and is not any more, although nobody took it out. Whoever sells has to say it again (notFor in cart.ts), also of what is sold without one. */
function tellUncovered(before: State, now: State): State {
  const gone = before.cart.prescription?.keys.filter((key) => !now.cart.prescription?.keys.includes(key)) ?? []
  const names = before.cart.lines.flatMap(({ key, productId }) => (gone.includes(key) ? [before.names.get(productId) ?? `สินค้าเลข ${productId}`] : []))
  return names.length ? tell(now, { kind: 'warn', title: 'ใบสั่งยาไม่ครอบสินค้าที่เปลี่ยนไป', text: `${[...new Set(names)].join(' · ')} · ถ้าอยู่ในใบสั่ง ให้เปิดใบสั่งยาแล้วเลือกใหม่` }) : now
}
/** With what the server made of the new products in it. Whoever sells is told of another name, as that is on the receipt. */
function turnReal(now: State, { products }: Now): State {
  const cart = withReal(now.cart, products)
  const names = new Set(cart.lines.flatMap((l, i) => {
    const [before, after] = [now.cart.lines[i]!, l].map(({ productId }) => { const its = products.get(productId); return its ? nameInSale(its) : '' })
    return before && after && before !== after ? [`${before} เป็น ${after}`] : []
  }))
  const uncounted = now.cart.lines.filter((l, i) => l.productId !== cart.lines[i]!.productId && l.quantity === cart.lines[i]!.quantity && products.get(l.productId)?.units.some(({ id, factor }) => id === l.unitId && factor !== 1))
  const next = uncounted.length ? tell({ ...now, cart }, { ...oldUnit, text: `เปลี่ยนเป็นหน่วยเล็กที่สุดแล้วเกิน 9,999 · ${uncounted.map(({ productId, quantity }) => `${nameInSale(products.get(productId)!)} ${quantity.toLocaleString('en-US')}`).join(' · ')}` }) : { ...now, cart }
  return names.size ? tell(next, { kind: 'warn', title: 'ชื่อสินค้าในบิลเปลี่ยนตามรายการของร้าน', text: [...names].join(' · ') }) : next
}

const turnWords = { put: 'พักบิลแล้ว', back: 'เรียกบิลกลับมาแล้ว', swapped: 'เรียกบิลกลับมาแล้ว บิลที่อยู่บนจอพักไว้แทน' }
/** What the last press to pay said was of the bill before, as was what people confirmed or noted. back: one that waited, in place of an empty one. */
const nextBill = (now: State, id: string, its: Now, back: OpenBill | null = null, text = '') => settle({ ...now, cart: newCart(id, its), ...back, approvals: [], lost: noLosses, noted: nothingNoted, said: text ? { text, line: null } : null, troubles: now.troubles.filter(({ title }) => title !== notPaying.typing && title !== notPaying.failed) }, its)

/** What this device knows on that day, and the products of the set that nobody can read. Those are not sold, and all others are. */
function readDay(set: SaleInput['set'], today: string) {
  const day = onDay(set, today)
  // One that the server has by now is found as that, and stays here for the bills that have it.
  const catalogue = catalogueOf(shownOf(day.products))
  for (const { id } of catalogue.wrong) day.products.delete(id)
  return { day, catalogue, mains: mainsOf(set.products), unread: set.products.length - day.products.size }
}

/** A new page: with the bill that was open here, if there is one. */
function begin({ bills, set, billId }: SaleInput, its: Now): State {
  const [kept, empty] = [bills?.of(set) ?? null, { cart: newCart(billId, its), names: new Map(), said: null, troubles: [], nextId: 1, approvals: [], lost: noLosses, noted: nothingNoted, onDuty: [], pins: {} }]
  if (kept && 'wrong' in kept) return tell(empty, { kind: 'block', title: 'เปิดบิลที่ค้างไว้ไม่ได้ จึงเริ่มบิลใหม่', text: `ใส่สินค้าใหม่ทั้งหมด · ข้อมูลของบิลผิดที่ ${cut(kept.wrong)}` })
  return settle({ ...empty, ...kept }, its)
}

export function useSale(input: SaleInput & { bills: OpenBills }) {
  const { set, shop, person, clock, bills, pins: pinsOf } = input
  const billId = useSyncExternalStore(bills.watch, () => bills.freeId(input.billId))
  const turn = useSyncExternalStore(bills.watch, bills.turn)
  const look = () => ({ ...clock.now(), set })
  const [time, setTime] = useState(look)
  // New data never counts with an older time.
  if (time.set !== set) setTime(look())
  const { day, catalogue, mains, unread } = useMemo(() => readDay(set, time.today), [set, time.today])
  const fresh = useMemo((): Now => ({ ...day, ...shop, person, at: time.at, isOnCredit: false }), [day, shop, person, time.at])
  // One after the other, each with the cart of the one before, also when two scans come before the page is drawn again.
  const [state, act] = useReducer((now: State, next: (now: State) => State) => next(now), null, () => begin(input, fresh))
  const { cart, names, approvals, onDuty, pins } = state
  const payment = useSyncExternalStore(bills.watch, () => bills.stateOf(cart.id))
  const [bill, setBill] = useState({ billId, turn })
  if (bill.billId !== billId || bill.turn !== turn || (payment === 'sold' && cart.id !== billId)) {
    setBill({ billId, turn })
    const isTurn = bill.turn !== turn
    const back = isTurn ? bills.of(set) : null
    act((now) => nextBill(now, billId, fresh, back && 'cart' in back ? back : null, isTurn && turn.how ? turnWords[turn.how] : ''))
  }

  // Not while some of it may have been sold as the new product: it would look like another sale, and nobody would be told.
  const mayBeSold = useSyncExternalStore(bills.watch, () => bills.mayBeSold(cart.id))
  const mayTurnReal = !payment && !mayBeSold
  const around = useMemo((): Now => (mayTurnReal ? fresh : standIns(cart, names, fresh, mains)), [fresh, mayTurnReal, cart, names, mains])
  useEffect(() => { act((now) => settle(mayTurnReal && now.cart.id === cart.id ? tellUncovered(now, turnReal(turnMain(now, around, mains), around)) : now, around)); bills.ageWaiting(around) }, [around, bills, cart.id, mains, mayTurnReal])
  // Its goods are not here any more, also while it waits for the number of the next one.
  if (payment === 'sold' && cart.id === billId && cart.lines.length) act((now) => nextBill(now, billId, around))
  // It may have been sold before all of it went out. What comes next is for somebody else, who has to get a bill too.
  if (!payment && !cart.lines.length && bills.isUnsure(cart.id)) { const next = newKey(); act((now) => nextBill(now, next, around, null, 'เริ่มบิลใหม่แล้ว')) }
  const lookAgain = useEffectEvent(() => setTime(look()))
  // A price may begin and a lot expire while nobody does anything. A browser lets the timer of a hidden page wait.
  useEffect(() => {
    const again = () => lookAgain()
    const timer = setInterval(again, 15_000)
    document.addEventListener('visibilitychange', again)
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', again) }
  }, [])

  /** With the time of now: a price may have begun since the page looked last. */
  function present(): Now {
    const now = look()
    setTime(now)
    return { ...around, at: now.at, today: now.today }
  }

  /** what: for the refusal, such as the name of the product. whatWent: with what it cleared, when that is something else. said: of the cart after it. adds: the product that comes in. note: to be told either way. */
  function run(what: string, command: (cart: Cart, around: Around) => Did, said?: (did: Did, before: Cart) => Said | null, adds?: number, note = '', whatWent = what) {
    if (bills.stateOf(cart.id)) return warn({ kind: 'block', title: 'ไม่ได้เปลี่ยนตะกร้า เพราะบิลนี้อยู่ที่หน้ารับเงินหรือขายแล้ว', text: note ? `${what} · ${note}` : what })
    const its = present()
    const isSold = bills.mayBeSold(cart.id)
    act((before) => {
      const changed = command(before.cart, withLotsOf(its, before.cart, adds === undefined ? [] : [adds]))
      const did = changed.refused ? changed : { ...changed, cart: withWas(changed.cart, before.cart, its.products, isSold) }
      // The one place for whatever changes a line. The same thing under another number would be paid twice, or nobody would see any more that it was sold.
      const sold = isSold && did.cart.lines.flatMap((l) => (l.quantity > (before.cart.lines.find(({ key }) => key === l.key)?.quantity ?? 0) ? before.cart.lines.filter(({ productId }) => productId === l.was) : []))[0]
      if (sold) return tell(before, { kind: 'block', title: 'ไม่ได้เปลี่ยนตะกร้า: ของนี้อาจขายไปแล้ว', text: `${what} · ${soldAs(nameOf(sold.productId), bills.isUnsure(cart.id))}` })
      if (did.refused) return tell(before, { kind: 'block', title: `ไม่ได้เปลี่ยนตะกร้า: ${refusals[did.refused]}`, text: note ? `${what} · ${note}` : what })
      const next = settle({ ...before, cart: did.cart, said: said ? said(did, before.cart) : before.said }, its)
      const after = did.cleared.length ? tell(next, { kind: 'warn', title: clearedWords(did.cleared), text: [whatWent, wasWords(did.cleared)].filter(Boolean).join(' · ') }) : next
      const told = did.into !== null && !did.cart.prescription?.keys.includes(did.into) ? tellUncovered(before, after) : after
      return note ? tell(told, { kind: 'warn', title: `ใส่ ${what}`, text: note }) : told
    })
  }

  const twins = useMemo(() => twinsOf([...day.products.values()]), [day])
  /** With the form where the name and the strength alone could be another product. */
  const called = (product: NamedInSale) => (twins.has(product.id) ? `${nameInSale(product)} · ${formInShort(product)}` : nameInSale(product))
  const nameOf = (productId: number) => { const product = around.products.get(productId); return product ? called(product) : (names.get(productId) ?? `สินค้าเลข ${productId} ชื่อ${UNKNOWN}`) }

  const unitNameOf = (productId: number, unitId: number) => unitNameIn(cart, productId, unitId)

  function add(product: NamedInSale, unit: { id: number; name: string }, quantity: number, note?: string) {
    const what = `${called(product)} ${quantity.toLocaleString('en-US')} ${unit.name}`
    run(what, (its, now) => addProduct(its, now, product.id, unit.id, quantity), (did, before) => {
      const line = did.cart.lines.find((l) => l !== before.lines.find(({ key }) => key === l.key))
      return { text: `ใส่ ${what}${line && line.quantity !== quantity ? ` · ในบิลเป็น ${line.quantity.toLocaleString('en-US')} ${unit.name}` : ''}`, line: line?.key ?? null }
    }, product.id, note)
  }

  /** Another product in place of a line. First that one goes in, or what was asked of the person would go with the last line. */
  function swap(key: number, { product, unit }: Pick<Place, 'product' | 'unit'>, quantity: number) {
    const what = `${called(product)} ${quantity.toLocaleString('en-US')} ${unit.name}`
    run(what, (its, now) => {
      const both = addProduct(its, now, product.id, unit.id, quantity)
      const out = removeLine(both.cart, now, key)
      // Where it went, so that it is told when the prescription was for the one before and is not for this.
      const into = both.cart.lines.find((l) => l.quantity !== its.lines.find((was) => was.key === l.key)?.quantity)?.key ?? null
      return both.refused ? both : { ...out, into, cleared: [...both.cleared, ...out.cleared] }
    }, () => ({ text: `ใส่ ${what} แทนแล้ว`, line: null }), product.id)
  }

  const warn = (trouble: Omit<Trouble, 'id'>) => act((now) => tell(now, trouble))
  /** Goes in the bill, or says why it does not. */
  function put({ product, unit, because }: Place, quantity: number, note = '') {
    if (!because.length) return add(product, unit, quantity, note)
    warn({ kind: 'block', title: `ยังไม่ได้ใส่ ${called(product)} (${unit.name})`, text: [whyNot(product, because), note].filter(Boolean).join(' · ') })
  }
  /** The main one, when it was found to be the same while its button was still there. */
  const productOf = (id: number) => around.products.get(id) ?? around.products.get(mainIn(mains, id)?.product ?? 0)
  const unitFor = (id: number) => (around.products.has(id) ? undefined : mainIn(mains, id)?.unit)
  /** A quick button. before: what stood in the search. A quantity that waits there is for this one, as for a scan. */
  function press(id: number, before: string) {
    const entry = readEntry(before)
    if (entry.is === 'wrong_quantity') return take(entry)
    const isCount = entry.is === 'words' && !entry.words
    const [quantity, note] = isCount ? [entry.quantity, ''] : [1, unusedNote(before.trim())]
    const product = productOf(id)
    if (!product) return warn({ kind: 'block', title: `ยังไม่ได้ใส่ ${nameOf(id)}`, text: ['เครื่องนี้อ่านข้อมูลของสินค้านี้ไม่ได้', note].filter(Boolean).join(' · ') })
    put({ product, unit: unitOf(product, 1, unitFor(id)), because: product.cannotSellBecause.filter(isRefused) }, quantity, note)
  }
  /** Of a number that is on several, as they are now: that may be other than when it was scanned. */
  function choose(code: string, { product, unit }: Place, quantity: number) {
    const now = catalogue.scan(code)
    const place = (now.is === 'choose' ? now.places : now.is === 'unknown' ? [] : [now.place]).find((each) => each.unit.id === unit.id)
    if (place) put(place, quantity)
    else warn({ kind: 'block', title: `ยังไม่ได้ใส่ ${called(product)} (${unit.name})`, text: 'Barcode นี้ไม่ได้อยู่กับสินค้านี้แล้ว ยิงใหม่อีกครั้ง' })
  }

  /** unused: what somebody typed before a scan, and nobody can tell what for. */
  function take(entry: Entry, unused = '') {
    const note = unused && unusedNote(unused)
    const warnWith = (title: string, text?: string, choices?: Trouble['choices']) => warn({ kind: 'warn', title, text: [text, note].filter(Boolean).join(' · '), ...(choices && { choices }) })
    if (entry.is === 'wrong_quantity') return warnWith('ยังไม่ได้ใส่ เพราะอ่านจำนวนหน้า * ไม่ได้', `อ่านได้ ${cut(entry.typed)} จำนวนต้องเป็น 1 ถึง 9,999`)
    const scanned = catalogue.scan(entry.is === 'code' ? entry.code : entry.words)
    const { quantity } = entry
    if (scanned.is === 'unknown') return warn({ kind: 'warn', title: `ไม่พบ Barcode ${cut(scanned.code)}`, missing: { code: scanned.code, quantity }, text: [`${unread ? `มีสินค้า ${unread} ตัวที่อ่านไม่ได้ จึงไม่ทราบว่าร้านมีเลขนี้หรือไม่` : 'ไม่มีเลขนี้ในสินค้าของร้าน'} จึงยังไม่ได้ใส่ในบิล`, note].filter(Boolean).join(' · ') })
    if (scanned.is === 'choose') return warnWith('Barcode นี้มีหลายรายการ เลือกให้ตรงกับของในมือ', undefined, { code: entry.is === 'code' ? entry.code : entry.words, places: scanned.places, quantity })
    put(scanned.place, quantity, note)
  }

  /** What a product costs that somebody found by its name: in its smallest unit that has a price. The seller changes it in the cart. */
  function offerOf({ id }: SaleProduct, quantity: number, unitId?: number) {
    const its = around.products.get(id)
    const all = (its?.units ?? []).filter((unit) => (unitId === undefined || unit.id === unitId) && (unit.retiredAt === null || unit.retiredAt > around.at)).toSorted((a, b) => a.factor - b.factor)
      .map((unit) => ({ unit, priced: priceLine({ product: its!.product, unitRetiredAt: unit.retiredAt, prices: unit.prices, quantity, isMember: false, drugBulkPrice: around.drugBulkPrice, at: around.at }) }))
    return all.find(({ priced }) => priced.totalSatang !== null) ?? all[0]
  }

  /** What a quick button says: the unit that a press puts in, whatever the quantity, at the price that its line gets then. */
  function quickOffer(id: number, count: number) {
    const product = productOf(id)
    const unit = product && offerOf(product, 1, unitFor(id))?.unit
    return unit && offerOf(product, (plainOf(cart, product.id, unit.id)?.quantity ?? 0) + count, unit.id)
  }

  /** Without a unit the cart refuses it, and says so. */
  const unitOf = (product: SaleProduct, quantity: number, unitId?: number) => offerOf(product, quantity, unitId)?.unit ?? { id: 0, name: `หน่วย${UNKNOWN}`, factor: 1, barcodes: [] }

  const close = (id: number) => act((now) => ({ ...now, troubles: now.troubles.filter((each) => each.id !== id) }))
  /** What it said is not so any more. still: the text of what is. */
  const closeOf = (gone: string, still?: string) => act((now) => {
    const troubles = now.troubles.filter(({ title, text }) => title !== gone || (still !== undefined && text === still))
    return troubles.length < now.troubles.length ? { ...now, troubles } : now
  })
  /** What was said of the bill that was here before. */
  const closeBefore = (since: number) => act((now) => ({ ...now, troubles: now.troubles.filter(({ id }) => id >= since) }))
  const forBill = (its: Now) => withLotsOf(withState(its, { onDuty, pins }), cart)
  const result = useMemo(() => checkCart(cart, withLotsOf(withState(around, { onDuty, pins }), cart), approvals), [cart, around, approvals, onDuty, pins])

  /** What it would come to now. null: not known. */
  const totalOf = (its: Cart) => checkCart(its, withLotsOf(around, its)).checked.priced?.totalSatang ?? null
  /** Whoever sells saw these changes. */
  function accept(shown: readonly Change[]) {
    const { refused } = acceptChanges(cart, forBill(around), shown)
    if (!refused) run('', (its, now) => acceptChanges(its, now, shown))
    return refused
  }
  /** shown: what the panel shows, and only that is what the PIN is for. */
  const checkPin = input.checkPin && ((staffId: number, pin: string, shown: CheckedCart, signal: AbortSignal): Promise<PinAnswer> =>
    input.checkPin!(staffId, pin, toApprove(cart, forBill(present()), staffId, shown, approvals), signal))
  /** The PIN of this person was right, for what the panel showed when they began with it. reason: of health, so never log it, nor keep it with the cart. proof: of that PIN, for the bill. */
  function approve(staffId: number, shown: CheckedCart, reason: string, proof: Proof | null): Approved {
    const its = present()
    const did = approveAs(cart, forBill(its), staffId, shown, proof, approvals, reason)
    const { goesOnDuty, approval, refused } = did
    const { onDutyPin } = input
    if (!refused) onDutyPin?.(staffId, its.at, goesOnDuty && (proof?.isDuty ? 'kept' : true))
    const isOwn = staffId === cart.sellerId
    // Then gate 4 waits for nobody else.
    const isOwnDrug = isOwn && (goesOnDuty || isPharmacistHere(staffId, forBill(its)))
    const gates = approval?.gates ?? []
    if (!refused) act((before) => settle({
      ...before, lost: { drugs: isOwnDrug || gates.some((gate) => gatesOfDrugs.includes(gate)) ? null : before.lost.drugs, discount: gates.includes(15) ? null : before.lost.discount }, pins: isOwn ? { ...before.pins, [staffId]: its.at } : before.pins, onDuty: goesOnDuty && !onDutyPin ? [...before.onDuty, staffId] : before.onDuty, approvals: approval?.proof ? [...before.approvals, approval] : before.approvals,
    }, goesOnDuty ? withDuty(its, [staffId]) : its))
    return did
  }
  /** The bill as it is at this moment, which the screen may not show yet. around: all that it was checked with. */
  function checkNow(): ToPay {
    const its = forBill(present())
    // One may have become too old since the page looked last.
    const held = approvals.filter((a) => isInTime(a, its.at))
    return { set: { shopId: set.shopId, deviceId: set.deviceId }, around: its, checked: checkCart(cart, its, held), approvals: held }
  }
  /** Whoever sells says that what is in hand has not expired, of what the panel showed. The bill after it. null: it is not as it was shown, and nothing was said. */
  function confirmInDate(shown: CheckedCart): ToPay | null {
    if (bills.stateOf(cart.id)) return null
    const { set: till, around: its, checked, approvals: held } = checkNow()
    if (contentOf(checked) !== contentOf(shown)) return null
    const { cart: said, refused } = sayInDate(cart, its, shown.inHand)
    if (refused) return null
    act((before) => settle({ ...before, cart: sayInDate(before.cart, its, shown.inHand).cart }, its))
    return { set: till, around: its, checked: checkCart(said, its, held), approvals: held }
  }
  /** Whoever sells took note of the warnings of this result, with the button to pay. */
  const note = (shown: CheckedCart) => act((now) => ({ ...now, noted: withNoted(shown, now.noted) }))
  /** Those that they have to take note of first. */
  const newOf = (its: CheckedCart) => newIn(its, state.noted)
  /** Whoever is at the device now sells on. What the one before gave has to be accepted then. */
  function takeOver() {
    const its = present()
    act((before) => settle({ ...before, cart: sellAs(before.cart, its), said: { text: 'รับช่วงบิลนี้แล้ว', line: null } }, its))
  }
  /** The same cart as a new bill. An approval was for the one before. */
  const renew = (id: string) => act((before) => settle({ ...before, cart: renumbered(before.cart, id) }, around))
  /** What a price or discount would make of a line, before anybody takes it. */
  const tryOn = (key: number, how: LineDiscount) => byPin(tryPrice(cart, forBill(around), key, how))
  const tryOnBill = (how: BillDiscount) => byPin(tryBillDiscount(cart, forBill(around), how))
  const canPin = (staffId: number) => !pinsOf || pinsOf.of.includes(staffId)
  const byPin = (its: Tried): Tried => (its.refused === null && its.approvers ? { ...its, approvers: its.approvers.filter(canPin) } : its)
  const roomOfBill = () => billRoom(cart, forBill(around))
  const whyNotLower = (key: number) => whyNoDiscount(cart, forBill(around), key)
  const approvers = () => approversOf(cart, forBill(around), result, approvals).filter(({ staffId }) => canPin(staffId))

  /** A scan while something is open over the page. It is not in the bill, and nobody may think that it is. What came is not said: it may be a PIN. */
  const refuseScan = (before = '') => warn({ kind: 'warn', title: notScannedIn, text: `ยิงขณะรับเงินหรือมีกล่องเปิดอยู่ กลับมาที่บิลแล้วยิงใหม่${before.trim() && ` · ${unusedNote(before.trim())}`}` })
  /** keys: of a scanner. before: what stood in the search. */
  function takeScan(keys: string, before: string) {
    const whole = readEntry(before + keys, true)
    // A quantity that waits there is for what comes next, wherever the focus is. Or the scanner stopped for a moment in the middle.
    const isWhole = /[*๕]\s*$/.test(before) || (whole.is === 'code' && catalogue.scan(whole.code).is !== 'unknown')
    take(isWhole ? whole : readEntry(keys, true), isWhole ? '' : before.trim())
  }
  return { ...state, mayBeSold, lost: lossesNow(approvals, state.lost), payment, around, catalogue, unread, result, run, add, swap, choose, take, press, takeScan, refuseScan, offerOf, quickOffer, productOf, unitOf, unitNameOf, nameOf, turn, warn, close, closeOf, closeBefore, accept, checkPin, approve, approvers, tryOn, tryOnBill, roomOfBill, ceiling: ceilingNow(around), whyNotLower, checkNow, confirmInDate, takeOver, renew, note, newOf, totalOf }
}
export type Sale = ReturnType<typeof useSale>
