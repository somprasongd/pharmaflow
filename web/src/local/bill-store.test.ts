// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import Dexie from 'dexie'
import { rulesVersion } from '@pharmaflow/rules'
import { readFileSync } from 'node:fs'
import { afterEach, expect, onTestFinished, test, vi } from 'vitest'
import { until } from '@/ui/testing'
import file from '../../../test/cases/sent-bill.json'
import { mostApprovals, reasonsToSend, toSend, type Proven } from './approval'
import { approveAs, toApprove } from './approve'
import type { KeptBill } from './bill'
import { billStore } from './bill-store'
import { addProduct, newCart, pickLots, removeLine, sayInDate, sellAs, setAnswer, setBillDiscount, setBoxDay, setNames, setPrescription, setPrice, type Around, type Cart, type Did } from './cart'
import { checkCart, type CheckedCart } from './cart-check'
import { keepSendingCustomers } from './event-send'
import { keepForgetting } from './forget'
import { lostCustomers, newCustomerStore } from './new-customer'
import type { OtherPaid } from './paid'
import { sealed, sealOf } from './prescription'
import { onDay, type ProductInShop, type SaleChange, type SaleSet } from './sale-data'
import { saleStore, type Asked } from './sale-store'
import { seriesStore, type AskedSeries } from './series-store'
import { openStore, versions } from './store'
import { unlockStore } from './unlock-store'

// Every name and number here is made up.
const day = 86_400_000
const noon = Date.parse('2026-12-01T10:15:00+07:00')
const here = { shopId: 1, deviceId: 7 }
const code = 'A'
const me = { shopId: here.shopId, code }
const price = (satang: number) => ({ kind: 'retail' as const, minQty: 1, satang, isTotal: false, isCancelled: false, startsAt: 0 })
const unit = (id: number, name: string, factor: number, satang: number) => ({ id, name, factor, retiredAt: null, barcodes: [], prices: [price(satang)] })
const none = { nameTh: null, genericName: null, otherNames: [], strengthText: null, dosageForm: null, cannotSellBecause: [], timesSold: null }
const goods = { kind: 'household', needsPharmacist: false, namedLikeDrug: false, isInfantFormula: false, legalClass: null, hasIngredient: false }
const products: ProductInShop[] = [
  { ...none, id: 1, fingerprint: 'made-up-1', tradeName: 'ยาสมมติ ก', product: { ...goods, kind: 'drug', legalClass: 'general' }, units: [unit(1, 'เม็ด', 1, 1000)] },
  { ...none, id: 2, fingerprint: 'made-up-2', tradeName: 'ของสมมติ ข', product: goods, units: [unit(2, 'ชิ้น', 1, 1200), unit(3, 'กล่อง', 10, 9000)] },
]
const lot = (id: number, productId: number, sellable: number, expiresOn = '2099-12-31') => ({ id, productId, expiresOn, sellable, quarantined: 0, toDestroy: 0 })
const set = (more: Partial<SaleSet> = {}): SaleSet => ({
  ...here, epoch: 'a', position: 5, serverTime: noon, products, lots: [lot(1, 1, 10), lot(2, 2, 30), lot(3, 2, 70, '2100-12-31')], shop: file.bill.shop,
  settings: { drugBulkPrice: true, drugItemDiscount: true, drugBillDiscount: true, needsShift: false }, ...more,
})
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

let last = 0
function open(name = `b${++last}`) {
  const opened = openStore({ name })
  const [sale, bills, series] = [saleStore(opened), billStore(opened), seriesStore(opened)]
  const ask = async () => (await sale.asking()) as Asked
  const take = async (more: Partial<SaleSet> = {}, asked?: Asked) => {
    const its = set(more)
    expect(await sale.take({ ...its, productCount: its.products.length, lotCount: its.lots.length }, asked ?? await ask())).toEqual({ is: 'saved' })
  }
  /** As the server answers to what is asked with: only products of which something is not the same any more. */
  const change = async (more: Partial<SaleChange> = {}, asked?: Asked) => {
    const its = set()
    return sale.change({ ...its, position: 6, products: [], lots: [], goneProducts: [], productCount: its.products.length, lotCount: its.lots.length, ...more }, asked ?? await ask())
  }
  const kept = async (shopId = 1) => { const is = await sale.read({ shopId }); if (is.is !== 'ready') throw new Error(JSON.stringify(is)); return is }
  const left = async (shopId = 1) => (await kept(shopId)).lots.map((l) => l.sellable)
  const dump = async () => JSON.stringify(await Promise.all(opened.db.tables.map((t) => t.toArray())))
  const askSeries = async (who = me) => { const is = await series.asking(who); if (is.is !== 'asking') throw new Error(JSON.stringify(is)); return is }
  /** As the server answers: to what is asked now, unless asked says to what. */
  const give = async (its: string, more = {}, asked?: AskedSeries, who = me) => series.take({ ...here, series: its, isLast: true, ...more }, asked ?? await askSeries(who), who)
  return { name, db: opened.db, sale, bills, series, askSeries, give, ask, take, change, kept, left, dump }
}
type Page = ReturnType<typeof open>
async function ready() {
  const page = open()
  await page.take()
  expect(await page.give('A')).toEqual({ is: 'taken', series: 'A' })
  return page
}

const ok = ({ cart, refused }: Did) => { expect(refused).toBeNull(); return cart }
const things = (n: number) => (cart: Cart, around: Around) => ok(addProduct(cart, around, 2, 2, n))
/** The first bill of a page has the place after that of its shift (PAY-03/S41). */
const placeOf = (n: number) => n + 1
/** As a page does it: what it holds, a cart, what was checked and approved, and the money. */
async function ready2pay(page: Page, event: number, fill = things(1), at = noon) {
  const its = await page.kept()
  const around = { ...onDay(its, '2026-12-01'), at, person: { id: 1, seesCost: false, ceiling: 0, sellerPinAt: at }, isShiftOpen: true, staff: [{ id: 1, mayDispense: false, mayOverrideSafety: false, mayExceedDiscount: true }], onDuty: [], posts: [], isOnCredit: false }
  const cart = fill(newCart(uuid(event), around), around)
  const { checked: { seal } } = checkCart(cart, around)
  const checked = checkCart(cart, around, [{ seal: seal!, staffId: 1, gates: [15] }])
  return { set: its, code, around, checked, tendered: checked.checked.priced?.totalSatang ?? 0 }
}
const sell = async (page: Page, event: number, fill = things(1), at = noon) => page.bills.sell(await ready2pay(page, event, fill, at))
const soldBill = async (...of: Parameters<typeof sell>) => { const is = await sell(...of); if (is.is !== 'sold') throw new Error(JSON.stringify(is)); return is.bill }
const list = async (page: Page, who = here) => { const all = await page.bills.list(who); if ('is' in all) throw new Error(all.is); return all }
const numbers = async (page: Page) => (await list(page)).bills.map((b) => [b.seq, b.no])
const no = (n: number, period = '2569-12', series = 'A') => `RX-${period}-${series}-${String(n).padStart(6, '0')}`
afterEach(() => { vi.restoreAllMocks() })

test.each([['add', 'bills'], ['put', 'numbers']] as const)('OFF-01/S90 nothing is left of a sale that fails at %s to %s, and the next one gets its number', async (method, table) => {
  const page = await ready()
  const it = await ready2pay(page, 1)
  const real = IDBObjectStore.prototype[method]
  vi.spyOn(IDBObjectStore.prototype, method).mockImplementation(function (this: IDBObjectStore, value) {
    const request = real.call(this, value)
    if (this.name !== table) return request
    vi.mocked(IDBObjectStore.prototype[method]).mockRestore()
    request.addEventListener('success', () => { Object.defineProperty(this.transaction, 'error', { value: new DOMException('', 'QuotaExceededError') }); this.transaction.abort() })
    return request
  })
  expect(await page.bills.sell(it)).toEqual({ is: 'failed', because: 'no_room', error: 'QuotaExceededError' })
  expect([await numbers(page), await page.left()]).toEqual([[], [10, 30, 70]])
  expect(await page.bills.sell(it)).toMatchObject({ is: 'sold', isAgain: false, bill: { seq: placeOf(1), no: no(1), state: 'waiting' } })
  expect([await numbers(page), await page.left()]).toEqual([[[placeOf(1), no(1)]], [10, 29, 70]])
})
test('OFF-01/S90 what may not be paid, too little money, a wrong event and lots that are gone write nothing', async () => {
  const page = await ready()
  const it = await ready2pay(page, 1, things(20))
  const wrong = { ...it, checked: { ...it.checked, bill: { ...it.checked.bill, id: 'bill-1' } } }
  const before = await page.dump()
  const all: [object, string][] = [[{ ...it, checked: { ...it.checked, mayPay: false } }, 'may_not_pay'], [wrong, 'bill_wrong'], [{ ...it, around: { ...it.around, at: NaN } }, 'bill_wrong'],
    ...[23_999, 24_000.5, -1, NaN, '24000', null].map((tendered): [object, string] => [{ ...it, tendered }, 'money_short'])]
  for (const [one, because] of all) expect(await page.bills.sell(one as typeof it)).toEqual({ is: 'refused', because })
  expect(await page.dump()).toBe(before)
  await soldBill(page, 2, things(20))
  expect(await page.bills.sell(it)).toEqual({ is: 'refused', because: 'lots_changed' })
  expect([await numbers(page), await page.left()]).toEqual([[[placeOf(1), no(1)]], [10, 10, 70]])
})
test('OFF-01/S90 what was checked before the shop changed one of these products does not finish the sale, and other news does not stop it', async () => {
  const page = await ready()
  const it = await ready2pay(page, 1)
  const [other, its] = products as [ProductInShop, ProductInShop]
  const priced = { ...its, units: [unit(2, 'ชิ้น', 1, 1300), its.units[1]!] }
  const later = lot(2, 2, 30, '2099-06-30')
  const all: Partial<SaleSet>[] = [{ products: [other, { ...its, cannotSellBecause: ['stopped'] }] }, { products: [other, priced] }, { products: [other], lots: [lot(1, 1, 10)] }, { settings: { ...set().settings, needsShift: true } }, { lots: [lot(1, 1, 10), later] }]
  for (const [i, more] of all.entries()) {
    await page.take({ position: 6 + i, ...more })
    const before = await page.dump()
    expect(await page.bills.sell(it), String(i)).toEqual({ is: 'refused', because: 'data_changed' })
    expect(await page.dump()).toBe(before)
  }
  const shop = { ...file.bill.shop, phone: '000' }
  await page.take({ position: 20, shop, products: [{ ...other, cannotSellBecause: ['stopped'], units: [] }, its], lots: [lot(2, 2, 25), lot(4, 2, 5)] })
  expect(await page.bills.sell(it)).toMatchObject({ is: 'sold', isAgain: false, bill: { no: no(1), content: { total: 1200, shop } } })
})

test('OFF-01/S229 bills and locks share one order, also in two tabs at once, and no number of a bill is left out', async () => {
  const page = await ready()
  const { noteLock } = unlockStore(openStore({ name: page.name }))
  expect(await noteLock()).toBe(true)
  await soldBill(page, 1)
  const its = await Promise.all([2, 3, 4].map((n) => ready2pay(page, n)))
  expect((await Promise.all(its.flatMap((it) => [page.bills.sell(it), noteLock()]))).map((is) => (typeof is === 'object' ? is.is : is))).toEqual(['sold', true, 'sold', true, 'sold', true])
  const locks = (await page.db.table<{ seq: number }>('events').toArray()).map(({ seq }) => seq)
  expect((await numbers(page)).map(([, each]) => each)).toEqual([1, 2, 3, 4].map((n) => no(n)))
  const shifts = (await page.db.table<{ seq: number }>('shifts').toArray()).map(({ seq }) => seq)
  expect([...(await numbers(page)).map(([seq]) => seq as number), ...locks, ...shifts].toSorted((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9])
  await page.db.table('bills').clear()
  await page.db.table('events').filter(({ seq }) => seq !== Math.max(...locks)).delete()
  await page.db.table('numbers').toCollection().modify({ seq: 5 })
  expect(await sell(page, 5)).toEqual({ is: 'refused', because: 'number_unknown' })
})

test('OFF-01/S91 OFF-01/S92 two tabs at once get numbers one after the other, and the same bill only one', async () => {
  const one = await ready()
  const tabs = [one, open(one.name)]
  const events = Array.from({ length: 10 }, (_, i) => i + 1)
  const all = await Promise.all(events.map(async (n) => tabs[n % 2]!.bills.sell(await ready2pay(tabs[n % 2]!, n))))
  expect(all.map((is) => is.is)).toEqual(events.map(() => 'sold'))
  expect(await numbers(one)).toEqual(events.map((n) => [placeOf(n), no(n)]))
  const same = await ready2pay(one, 11)
  const both = await Promise.all(tabs.map((tab) => tab.bills.sell(same)))
  expect(both).toMatchObject([{ bill: { no: no(11) } }, { bill: { no: no(11) } }])
  expect(both.map((is) => is.is === 'sold' && is.isAgain).toSorted()).toEqual([false, true])
  expect([(await numbers(one)).length, await one.left()]).toEqual([11, [10, 19, 70]])
})
test('OFF-01/S92 the same bill again is the one that was kept, also when nothing is left to sell', async () => {
  const page = await ready()
  const it = await ready2pay(page, 1, things(100))
  const first = await page.bills.sell(it)
  expect(await page.left()).toEqual([10, 0, 0])
  expect(await page.bills.sell({ ...it, tendered: 0, checked: { ...it.checked, mayPay: false } })).toEqual({ ...first, isAgain: true })
  const again = await ready2pay(page, 1, things(100), noon + day) // checked anew, with nothing left
  expect(await page.bills.sell({ ...again, tendered: 200_000 })).toEqual({ ...first, isAgain: true })
  expect([await numbers(page), await page.left()]).toEqual([[[placeOf(1), no(1)]], [10, 0, 0]])
})
test('OFF-01/S92 the same bill with other goods, another price or another discount is no sale, and says which bill there is', async () => {
  const page = await ready()
  const bill = await soldBill(page, 1, things(2))
  const before = await page.dump()
  const two = things(2)
  const all: ((cart: Cart, around: Around) => Cart)[] = [
    things(5), (cart, around) => ok(addProduct(two(cart, around), around, 1, 1, 1)), (cart, around) => ok(addProduct(cart, around, 2, 3, 2)), (cart, around) => ok(setPrice(two(cart, around), around, 1, { price: 1100 })),
    (cart, around) => ok(setBillDiscount(two(cart, around), around, { satang: 100 })), (cart, around) => ok(pickLots(two(cart, around), around, 1, [{ lotId: 3, quantity: 2 }])), (cart, around) => ok(setBoxDay(two(cart, around), around, 1, '2098-01-31')),
  ]
  for (const [i, fill] of all.entries()) expect(await sell(page, 1, fill), String(i)).toEqual({ is: 'sold_otherwise', bill })
  expect(await page.dump()).toBe(before)
  expect(await sell(page, 1, (cart, around) => ok(pickLots(two(cart, around), around, 1, [{ lotId: 2, quantity: 2 }])))).toEqual({ is: 'sold', bill, isAgain: true })
})

test('OFF-01/S93 numbers begin anew with the Thai month, go on in a page opened later, and never go back with the clock', async () => {
  let page = await ready()
  const steps: [string, string][] = [
    ['2026-12-31T23:59:59+07:00', no(1)], ['2027-01-01T00:00:00+07:00', no(1, '2570-01')], ['2027-01-31T23:00:00+07:00', no(2, '2570-01')], ['2027-02-01T01:00:00+07:00', no(1, '2570-02')],
    ['2027-01-15T10:00:00+07:00', no(2, '2570-02')], ['2020-05-15T10:00:00+07:00', no(3, '2570-02')], ['2027-02-02T10:00:00+07:00', no(4, '2570-02')],
  ]
  for (const [i, [time, want]] of steps.entries()) {
    expect(await soldBill(page, i + 1, things(1), Date.parse(time)), time).toMatchObject({ seq: placeOf(i + 1), no: want, content: { no: want } })
    page.db.close()
    page = open(page.name)
  }
  expect(await numbers(page)).toEqual(steps.map(([, want], i) => [placeOf(i + 1), want]))
})

const unknown = { is: 'refused', because: 'number_unknown' }
const other = { is: 'refused', because: 'other_till' }
test('OFF-01/S94 without a series nothing is sold, and what cannot be right or is for another device gives none', async () => {
  const page = open()
  await page.take()
  const before = await page.dump()
  expect([await sell(page, 1), await page.dump()]).toEqual([unknown, before])
  const wrong = { is: 'refused', because: 'wrong' }
  for (const more of [{ series: 'B' }, { series: 'AA' }, { series: 'A1' }, { series: 'A02' }, { series: '' }, { series: 3 }, { isLast: undefined }, { isLast: 'yes' }, { shopId: null }]) expect(await page.give('A', more), JSON.stringify(more)).toEqual(wrong)
  for (const more of [{ deviceId: 8 }, { shopId: 2 }]) expect(await page.give('A', more)).toEqual(other)
  for (const sent of [null, 'A', []]) expect(await page.series.take(sent, await page.askSeries(), me)).toEqual(wrong)
  expect(await sell(page, 1)).toEqual(unknown)
  await page.give('A')
  expect(await soldBill(page, 1)).toMatchObject({ seq: placeOf(1), no: no(1) })
})
test('OFF-01/S94 OFF-01/S123 the series is only for its device, also before the set of the other one came, and goes on when that is back', async () => {
  const page = await ready()
  await soldBill(page, 1)
  const as = async (its: string) => page.bills.sell({ ...(await ready2pay(page, 2)), code: its })
  const before = await page.dump()
  expect([await as('B'), await page.series.asking({ ...me, code: 'B' }), await page.series.asking({ ...me, shopId: 2 }), await page.dump()]).toEqual([other, { ...(await page.askSeries()), held: null, series: null, isNeeded: true }, { is: 'none' }, before])
  await page.take({ deviceId: 8 })
  expect(await as('B')).toEqual(unknown)
  await page.give('B', { deviceId: 8 }, undefined, { ...me, code: 'B' })
  expect(await as('B')).toMatchObject({ bill: { deviceId: 8, series: 'B', seq: placeOf(1), no: no(1, '2569-12', 'B') } })
  await page.sale.belongTo(null)
  await page.take()
  expect(await soldBill(page, 3)).toMatchObject({ deviceId: 7, series: 'A', seq: placeOf(2), no: no(2) })
})

test('OFF-01/S121 OFF-01/S127 two tabs ask at once with one key, and what they sell has each number once', async () => {
  const one = open()
  await one.take()
  const tabs = [one, open(one.name)] as const
  const asked = await Promise.all(tabs.map((tab) => tab.askSeries()))
  expect(asked[0]).toEqual(asked[1])
  expect(asked[0]).toMatchObject({ held: null, series: null, isNeeded: true, store: expect.stringMatching(/^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/) })
  const both = await Promise.all(tabs.map((tab, i) => tab.give('A2', {}, asked[i])))
  expect(both.map((is) => is.is).toSorted()).toEqual(['refused', 'taken'])
  await one.give('A2')
  const events = [1, 2, 3, 4]
  await Promise.all(events.map(async (n) => soldBill(tabs[n % 2]!, n)))
  expect((await list(one)).bills.map((b) => [b.series, b.seq, b.no])).toEqual(events.map((n) => ['A2', placeOf(n), no(n, '2569-12', 'A2')]))
})
test('OFF-01/S122 OFF-01/S123 after another browser was this device the next bill is of a new series, and the old one goes on until then', async () => {
  const one = await ready()
  const second = open(one.name)
  for (const n of [1, 2]) await soldBill(one, n)
  const asked = await one.askSeries()
  expect(asked).toMatchObject({ held: 'A', series: 'A', isNeeded: false })
  // Nobody was: all of it stays as it is.
  const before = await one.dump()
  expect([await one.give('A'), await one.dump()]).toEqual([{ is: 'taken', series: 'A' }, before])
  // Two tabs hear at once that somebody was, and once more before the new key got anything.
  for (const early of [asked, null]) {
    const its = early ?? await one.askSeries()
    const both = await Promise.all([one, second].map((tab) => tab.give('A', { isLast: false }, its)))
    expect(both.map((is) => 'because' in is && is.because).toSorted()).toEqual(['changed', 'replaced'])
    expect(await one.give('A', {}, its)).toEqual({ is: 'refused', because: 'changed' })
  }
  const anew = await one.askSeries()
  expect(await second.askSeries()).toEqual(anew)
  expect(anew).toMatchObject({ held: null, series: 'A', isNeeded: true })
  expect(anew.store).not.toBe(asked.store)
  expect(await soldBill(one, 3)).toMatchObject({ series: 'A', seq: placeOf(3), no: no(3) }) // the net is away
  await one.give('A3')
  expect(await soldBill(second, 4)).toMatchObject({ series: 'A3', seq: 1, no: no(1, '2569-12', 'A3') })
  expect((await list(one)).bills.map((b) => [b.series, b.seq])).toEqual([['A', placeOf(1)], ['A', placeOf(2)], ['A', placeOf(3)], ['A3', 1]])
})
test('OFF-01/S123 the last number does not come from the bills: it goes on without them, and in a series that is used again', async () => {
  const page = await ready()
  for (const n of [1, 2]) await soldBill(page, n)
  await page.give('A12') // the server was restored, and gave another one
  expect(await soldBill(page, 3)).toMatchObject({ series: 'A12', seq: 1 })
  await page.db.table('bills').clear()
  await page.give('A')
  expect(await soldBill(page, 4)).toMatchObject({ series: 'A', seq: placeOf(3), no: no(3) })
  await page.give('A12')
  expect(await soldBill(page, 5)).toMatchObject({ series: 'A12', seq: 2, no: no(2, '2569-12', 'A12') })
})
test('OFF-01/S124 an answer to what was asked before the epoch, the series, the key or the device was another one changes nothing', async () => {
  const page = await ready()
  await soldBill(page, 1)
  const early = await page.askSeries()
  await page.take({ epoch: 'b' })
  const changed = { is: 'refused', because: 'changed' }
  const refuses = async (want: object) => { const before = await page.dump(); expect([await page.give('A', {}, early), await page.give('A9', { isLast: false }, early), await page.dump()]).toEqual([want, want, before]) }
  await refuses(changed)
  expect(await page.askSeries()).toMatchObject({ held: 'A', series: 'A', isNeeded: true })
  await page.give('A13') // somebody else could have used A
  expect(await page.askSeries()).toMatchObject({ held: 'A13', isNeeded: false })
  await page.take({ epoch: 'a' })
  await refuses(changed)
  await page.give('A13', { isLast: false })
  await refuses(changed)
  expect(await soldBill(page, 2)).toMatchObject({ series: 'A13', seq: 1 })
  await page.take({ deviceId: 8 })
  await refuses(other)
})
test('OFF-01/S125 without a last number that can be read no bill gets one, and a new key asks as one that has nothing', async () => {
  const at = [here.shopId, here.deviceId, 'A']
  const damages: ((page: Page) => Promise<unknown>)[] = [
    (page) => page.db.table('numbers').delete(at), ...[{ seq: 'x' }, { seq: 0 }, { n: null }, { period: '' }, { n: 0.5 }].map((damage) => (page: Page) => page.db.table('numbers').update(at, damage)),
    (page) => page.db.table('series').update('1 7', { series: 'x' }),
  ]
  for (const [i, damage] of damages.entries()) for (const isAsked of [false, true]) {
    const page = await ready()
    await soldBill(page, 1)
    const { store } = await page.askSeries()
    await damage(page)
    if (!isAsked) expect(await sell(page, 2), String(i)).toEqual(unknown)
    const asked = await page.askSeries()
    expect(asked, String(i)).toMatchObject({ held: null, series: null, isNeeded: true })
    expect(asked.store).not.toBe(store)
    expect([await sell(page, 2), (await page.askSeries()).store]).toEqual([unknown, asked.store])
    await page.give('A2')
    expect(await soldBill(page, 2)).toMatchObject({ series: 'A2', seq: 1 })
  }
  const page = await ready()
  await page.db.table('series').update('store', { store: null })
  expect(await page.askSeries()).toMatchObject({ held: null, series: 'A', isNeeded: true })
})
test('OFF-01/S125 a last number that is lower than a bill gives none, and it comes right by itself', async () => {
  // The first ones were sent long ago, and are not here any more.
  for (const damage of [{ seq: 1 }, { n: 1 }, { seq: 1, n: 1 }, { seq: 2, n: 2 }]) {
    const page = await ready()
    for (const n of [1, 2, 3]) await soldBill(page, n)
    await page.db.table('bills').bulkDelete([uuid(1), uuid(2)])
    const { store } = await page.askSeries()
    await page.db.table('numbers').update([here.shopId, here.deviceId, 'A'], damage)
    expect(await sell(page, 4), JSON.stringify(damage)).toEqual(unknown)
    const asked = await page.askSeries()
    expect([asked.held, asked.series, asked.store === store]).toEqual([null, null, false])
    await page.give('A2')
    expect(await soldBill(page, 4)).toMatchObject({ series: 'A2', seq: 1, no: no(1, '2569-12', 'A2') })
  }
})
test('OFF-01/S125 OFF-01/S127 an old bill whose number is damaged keeps the first series from beginning at 1, and no other', async () => {
  const content = { no: null }
  for (const damage of [{ no: null }, { content }, { no: null, content }]) {
    const page = await ready()
    await soldBill(page, 1)
    await page.db.table('numbers').clear()
    await page.db.table('bills').update(uuid(1), { series: undefined, ...damage })
    expect((await page.askSeries()).held).toBeNull()
    expect([await page.give('A'), await page.give('A2')], JSON.stringify(damage)).toEqual([{ is: 'refused', because: 'replaced' }, { is: 'taken', series: 'A2' }])
  }
})
test('OFF-01/S127 bills from before there were series stay, say none, and give no number twice', async () => {
  const name = `b${++last}`
  const old = openStore({ name, versions: versions.slice(0, 3) })
  const page = await ready()
  const { series: _, ...bill } = await soldBill(page, 1)
  await old.db.table('bills').add(bill)
  await old.db.table('sale').put({ key: 'till', ...here, last: { code, seq: 1, period: '2569-12', n: 1 } })
  old.db.close()
  const now = open(name)
  await now.take()
  expect([(await list(now)).bills, await now.left()]).toEqual([[bill], [10, 29, 70]])
  expect(await sell(now, 2)).toEqual(unknown)
  const { store } = await now.askSeries()
  expect(await now.give('A')).toEqual({ is: 'refused', because: 'replaced' })
  expect((await now.askSeries()).store).not.toBe(store)
  await now.give('A2')
  expect(await soldBill(now, 2)).toMatchObject({ series: 'A2', seq: placeOf(1), no: no(1, '2569-12', 'A2') })
  expect(await now.bills.mark(here, bill.id, 'sent', noon)).toEqual({ is: 'marked' })
  expect((await list(now)).bills.map((b) => [b.series, b.state])).toEqual([[undefined, 'sent'], ['A2', 'waiting']])
})

const byCard = (amount: number, more: Partial<OtherPaid> = {}): OtherPaid => ({ method: 'card', channel: 'บัตรสมมติ', amount, reference: null, ...more })
test('PAY-01/S42 other ways that pay too much, nothing or in no known way, too many of them, and too little cash with them write nothing', async () => {
  const page = await ready()
  const it = { ...await ready2pay(page, 1), tendered: 0 }
  const before = await page.dump()
  const all: [OtherPaid[], string][] = [[[byCard(1201)], 'bill_wrong'], [[byCard(1200), byCard(0)], 'bill_wrong'], [[byCard(1300), byCard(-100)], 'bill_wrong'], [[byCard(1200, { method: 'sham' as 'card' })], 'bill_wrong'], [[byCard(1200, { channel: ' ' })], 'bill_wrong'],
    [[byCard(1200, { reference: 'x'.repeat(101) })], 'bill_wrong'], [Array.from({ length: 10 }, () => byCard(1)), 'bill_wrong'], [Array.from({ length: 11 }, (_, i) => byCard(i ? 1 : 1190)), 'bill_wrong'], [[byCard(1199)], 'money_short']]
  for (const [others, because] of all) expect(await page.bills.sell({ ...it, others }), JSON.stringify(others)).toEqual({ is: 'refused', because })
  expect(await page.dump()).toBe(before)
  expect(await page.bills.sell({ ...it, others: Array.from({ length: 10 }, () => byCard(120)) })).toMatchObject({ is: 'sold', bill: { content: { rounding: 0, payments: { length: 10 } } } })
})
const whole = (cart: Cart, around: Around) => ok(setBillDiscount(ok(setBoxDay(ok(pickLots(ok(addProduct(cart, around, 1, 1, 2)), around, 1, [{ lotId: 1, quantity: 2 }])), around, 1, '2099-12-31')), around, { satang: 100 }))
test('OFF-01/S95 a bill is just as the one that the server takes, with no reason but the gates that have no rule yet', async () => {
  const page = await ready()
  const it = await ready2pay(page, 1, whole)
  const is = await page.bills.sell({ ...it, tendered: 2000 })
  const want = { ...file.bill, rulesVersion, soldAt: '2026-12-01T10:15:00.000+07:00', approvals: [], checked: { lines: [{ gates: [], known: 0 }], asked: 'none' } } // the server has no other with these names, and no data of drugs are here
  expect(is).toMatchObject({ is: 'sold', bill: { id: uuid(1), ...here } })
  expect((await list(page)).bills[0]!.content).toEqual(want)
})
test('OFF-01/S95 just enough money, lots that the rule chose, who set a price, a box in hand, and too few', async () => {
  const page = await ready()
  const many = await soldBill(page, 1, (cart, around) => ok(setPrice(ok(addProduct(ok(addProduct(cart, around, 2, 3, 4)), around, 1, 1, 1)), around, 1, { price: 8000 })))
  expect(many.content).toMatchObject({ discount: null, total: 33_000, rounding: 0, payments: [{ method: 'cash', amount: 33_000, tendered: 33_000, change: 0 }], lines: [
    { product: 2, unitName: 'กล่อง', factor: 10, qty: 4, from: 'override', normal: 36_000, override: 8000, overrideBy: 1, total: 32_000, discount: null, picked: [{ lot: 2, qty: 30 }, { lot: 3, qty: 10 }], onBox: null },
    { product: 1, from: 'retail', normal: 1000, override: null, overrideBy: null, total: 1000, picked: [{ lot: 1, qty: 1 }] }] })
  expect((await soldBill(page, 2, (cart, around) => ok(setBoxDay(things(1)(cart, around), around, 1, '2098-01-31')))).content.lines).toMatchObject([{ picked: null, onBox: '2098-01-31' }])
  expect(await page.left()).toEqual([9, 0, 59])
  const short = await soldBill(page, 3, (cart, around) => ok(addProduct(things(60)(cart, around), around, 1, 1, 2)))
  expect(short.content.lines).toMatchObject([{ qty: 60, picked: null }, { picked: [{ lot: 1, qty: 2 }] }])
  expect(await page.left()).toEqual([7, 0, 0])
  const picked = await soldBill(page, 4, (cart, around) => ok(pickLots(ok(addProduct(cart, around, 1, 1, 15)), around, 1, [{ lotId: 1, quantity: 15 }])))
  expect(picked).toMatchObject({ content: { lines: [{ qty: 15, picked: [{ lot: 1, qty: 15 }] }] }, took: [{ lotId: 1, quantity: 7 }] })
  expect(await page.left()).toEqual([0, 0, 0])
})

/** One line, with this day on the box. */
const boxOf = (productId: number, quantity: number, onBox: string | null, lotId?: number) => (cart: Cart, around: Around) => {
  const [now, key] = [ok(addProduct(cart, around, productId, productId === 1 ? 1 : 2, quantity)), cart.nextKey]
  return ok(setBoxDay(lotId ? ok(pickLots(now, around, key, [{ lotId, quantity }])) : now, around, key, onBox))
}
test('POS-02/S173 POS-02/S175 OFF-01/S95 the lots that the screen says of a line are those in the bill', async () => {
  for (const [what, fill, want] of ([
    ['no day on the box', boxOf(1, 1, null), ['1x1']],
    ['the day of the lot', boxOf(1, 1, '2099-06-30'), ['1x1']],
    ['another day', boxOf(1, 1, '2099-07-31'), null],
    ['a lot of no known day', boxOf(2, 2, '2098-01-31'), ['3x2']],
    ['the day of one of two lots', boxOf(1, 3, '2099-06-30'), null],
    ['both lots', boxOf(1, 3, null), ['1x2', '2x1']],
    ['a lot that somebody picked, and another day', boxOf(1, 2, '2098-01-31', 2), ['2x2']],
    ['one that somebody picked, with too few in it', boxOf(1, 20, null, 2), ['2x20']],
    ['too few', boxOf(1, 20, null), null],
  ] as [string, typeof whole, string[] | null][])) {
    const page = await ready()
    await page.take({ position: 9, lots: [lot(1, 1, 2, '2099-06-30'), lot(2, 1, 9, '2099-07-31'), { ...lot(3, 2, 20), expiresOn: null }] })
    const it = await ready2pay(page, 1, fill)
    const is = await page.bills.sell(it)
    if (is.is !== 'sold') throw new Error(`${what}: ${JSON.stringify(is)}`)
    const [onScreen] = it.checked.lots.values()
    expect([is.bill.content.lines[0]!.picked?.map((p) => `${p.lot}x${p.qty}`) ?? null, onScreen?.map((p) => `${p.lotId}x${p.quantity}`) ?? null], what).toEqual([want, want])
  }
})
test('POS-02/S185 a bill that may have been sold is the same one after somebody else took it over, without the day on the box', async () => {
  const page = await ready()
  const it = await ready2pay(page, 1, (cart, around) => ok(setBoxDay(things(1)(cart, around), around, 1, '2098-01-31')))
  expect(await page.bills.sell(it)).toMatchObject({ is: 'sold', isAgain: false })
  const around = { ...it.around, person: { ...it.around.person, id: 2 }, staff: [1, 2].map((id) => ({ id, mayDispense: false, mayOverrideSafety: false, mayExceedDiscount: true })) }
  expect(await page.bills.sell({ ...it, around, checked: checkCart(sellAs(it.checked.cart, around), around) })).toMatchObject({ is: 'sold', isAgain: true, bill: { content: { lines: [{ onBox: '2098-01-31' }] } } })
  const typed = ok(setBoxDay(sellAs(it.checked.cart, around), around, 1, '2097-12-31')) // who sells on looked at the box again
  expect(await page.bills.sell({ ...it, around, checked: checkCart(typed, around) })).toMatchObject({ is: 'sold', isAgain: true, bill: { content: { lines: [{ onBox: '2098-01-31' }] } } })
  expect(await numbers(page)).toHaveLength(1)
})

test('BIL-01/S235 a bill says who said that goods had not expired, and only of the lines that could not be sold without it', async () => {
  const page = await ready()
  const [drug, its] = products as [ProductInShop, ProductInShop]
  const careful = { ...its, product: { ...goods, kind: 'supplement', hasIngredient: true } }
  const [expired, enough] = [lot(6, 2, 3, '2026-11-30'), lot(7, 2, 50)]
  const all = [{ productId: 2, quantity: 12, held: [] }]
  // Line 1 has enough. Lines 2 and 3 are of the product of which all has expired.
  const said = (cart: Cart, around: Around) => ok(sayInDate(ok(addProduct(ok(addProduct(ok(addProduct(cart, around, 1, 1, 1)), around, 2, 2, 2)), around, 2, 3, 1)), around, all))
  const box = (...keys: number[]) => (cart: Cart, around: Around) => keys.reduce((now, key) => ok(setBoxDay(now, around, key, '2099-12-31')), said(cart, around))
  for (const [i, [what, product, lots, fill, want]] of ([
    ['all of the product', careful, [expired], said, { by: 1, lines: [2, 3] }],
    ['a day on one box', careful, [expired], box(3), { by: 1, lines: [2] }],
    ['a day on each box', careful, [expired], box(2, 3), undefined],
    ['a day on each box, and a lot that is held', careful, [expired, { ...lot(8, 2, 0), quarantined: 4 }], (cart, around) => ok(sayInDate(box(2, 3)(cart, around), around, [{ ...all[0]!, held: [{ lotId: 8, quantity: 4 }] }])), { by: 1, lines: [2, 3] }],
    ['goods that came since', careful, [expired, enough], said, undefined],
    ['it was taken out', careful, [expired], (cart, around) => [2, 3].reduce((now, key) => ok(removeLine(now, around, key)), said(cart, around)), undefined],
    ['goods that are only warned of', its, [expired], said, undefined],
    ['nobody said anything', careful, [enough], things(1), undefined],
  ] as [string, ProductInShop, SaleSet['lots'], typeof said, { by: number; lines: number[] } | undefined][]).entries()) {
    await page.take({ position: 10 + i, products: [drug, product], lots: [lot(1, 1, 100), ...lots] })
    const { content } = await soldBill(page, i + 1, fill)
    expect([content.inDate, Object.hasOwn(content, 'inDate')], what).toEqual([want, !!want])
  }
  expect(names({ by: 1, lines: [1] })).toEqual(names(file.inDate))
})

/** All that a page gives, with a field that nobody knows yet in each object of it. */
const salted = <T>(x: T): T => {
  if (x instanceof Map) return new Map([...x].map(([key, value]) => [key, salted(value)])) as T
  if (Array.isArray(x)) return x.map(salted) as T
  return typeof x === 'object' && x ? { ...Object.fromEntries(Object.entries(x).map(([name, value]) => [name, salted(value)])), newField: 'ความลับสมมติ' } as T : x
}
const names = (x: unknown): unknown => (Array.isArray(x) ? x.map(names) : typeof x === 'object' && x ? Object.fromEntries(Object.entries(x).map(([name, value]) => [name, names(value)])) : null)
test('OFF-01/S96 no answer, name, seal, warning or cost gets into anything that is kept, nor a field that is new', async () => {
  const page = await ready()
  const it = await ready2pay(page, 1, (cart, around) => {
    const asked = ok(setNames(whole(cart, around), around, { receiver: 'ผู้รับสมมติ', buyer: 'ผู้ซื้อสมมติ', isForAnother: true }))
    const allergic = ok(setAnswer(asked, around, 'allergies', { is: 'yes', these: [{ text: 'แพ้สมมติ' }] }))
    return ok(setAnswer(ok(setAnswer(allergic, around, 'pregnancy', { is: 'yes' })), around, 'age', { is: 'yes', years: 77, months: null }))
  })
  expect(it.checked).toMatchObject({ mayPay: true, bill: { answers: { pregnancy: { is: 'yes' } } } })
  // No drug can be sold yet, so what an approval has of one is put in.
  const seal = { ...it.checked.checked.seal!, drugs: { 'ยาในการยืนยันสมมติ': 1 }, warnings: ['คำเตือนในการยืนยันสมมติ'] }
  const checked: CheckedCart = { ...it.checked, checked: { ...it.checked.checked, seal }, costs: [{ costSatang: 777, profitSatang: 1 }] }
  const approvals: Proven[] = [{ seal: it.checked.checked.seal!, staffId: 1, gates: [15], reason: 'แพ้สมมติ', proof: { event: uuid(2), ...toApprove(it.checked.cart, it.around, 1, checkCart(it.checked.cart, it.around))! } }]
  expect(await page.bills.sell({ ...it, ...salted({ checked, around: it.around, set: it.set, approvals }) })).toMatchObject({ is: 'sold' })
  const [{ content, ...row }] = (await list(page)).bills as [Awaited<ReturnType<typeof soldBill>>]
  expect(names(content)).toEqual(names({ ...file.bill, approvals: file.approvals, checked: { ...file.checked, lines: [{ gates: [], known: 0 }] } }))
  expect(content.checked, 'BIL-01/S200 no answer with a new field can be read').toEqual({ lines: [{ gates: [], known: 0 }], asked: 'none' })
  expect(names(JSON.parse(content.approvals![0]!.content))).toEqual(names(JSON.parse(file.approvals[0]!.content)))
  expect(row).toEqual({ id: uuid(1), ...here, series: 'A', seq: placeOf(1), no: no(1), epoch: 'a', soldWith: { epoch: 'a', at: noon }, state: 'waiting', took: [{ lotId: 1, quantity: 2 }], sentAt: null })
  const all = await page.dump()
  expect(all).not.toMatch(/ความลับสมมติ|newField|ผู้รับสมมติ|ผู้ซื้อสมมติ|แพ้สมมติ|pregnancy|answers|seal|history|cost/i)
  const parts = Object.values(seal).flatMap((part) => (typeof part === 'string' ? [part] : Array.isArray(part) ? part : Object.keys(part ?? {}))).filter((part) => part.length > 4)
  expect(parts).toEqual(expect.arrayContaining([seal.whole, seal.answers, 'ยาในการยืนยันสมมติ', 'คำเตือนในการยืนยันสมมติ']))
  for (const part of parts) expect(all).not.toContain(JSON.stringify(part).slice(1, -1))
})

/** The bill of the example, and what its seller approves in it. */
async function approvedBill(page: Page) {
  const it = await ready2pay(page, 1, whole)
  const { cart } = it.checked
  const shown = checkCart(cart, it.around)
  const its = toApprove(cart, it.around, 1, shown)!
  const { approval, refused } = approveAs(cart, it.around, 1, shown, { event: uuid(2), ...its })
  expect(refused).toBeNull()
  return { it: { ...it, tendered: 2000 }, its, approval: approval as Proven }
}
test('OFF-01/S282 OFF-01/S284 what is approved is the text that the server has as its example, and the bill has that very text', async () => {
  const page = await ready()
  const { it, its, approval } = await approvedBill(page)
  expect(its).toEqual({ content: file.approvals[0]!.content, at: noon })
  expect(await page.bills.sell({ ...it, approvals: [approval] })).toMatchObject({ is: 'sold', bill: { content: { approvals: file.approvals } } })
  expect((await list(page)).bills[0]!.content.approvals).toEqual(file.approvals)
})
test('OFF-01/S284 an approval that is lost by the time of the payment is not in the bill, nor one without a PIN', async () => {
  const page = await ready()
  const { it, approval } = await approvedBill(page)
  const { proof: _, ...bare } = approval
  const lost = { ...approval, seal: { ...approval.seal, money: 'another' } }
  expect(await page.bills.sell({ ...it, approvals: [lost, bare as Proven] })).toMatchObject({ is: 'sold', bill: { content: { approvals: [] } } })
})
test('BIL-01/S272 BIL-01/S273 why somebody went past gate 6 or 7 waits next to the bill and not in it, and goes once the server has it, and no page of before sends that bill', async () => {
  const page = await ready()
  const { it, approval } = await approvedBill(page)
  const [reason, event] = ['เหตุผลสมมติ', approval.proof.event]
  const past: Proven = { ...approval, gates: [4, 6, 7, 15], reason }
  const is = await page.bills.sell({ ...it, approvals: [past] })
  const want = [{ event, gates: [6, 7], code: null, text: reason }]
  if (is.is !== 'sold') throw new Error(is.is)
  expect([is.bill.reasons, (await list(page)).bills[0]!.reasons, JSON.stringify(is.bill.content).includes(reason)]).toEqual([want, want, false])
  const { seal } = past
  expect(reasonsToSend([past], seal, [{ code: 'made_up', words: reason }])).toEqual([{ event, gates: [6, 7], code: 'made_up', text: null }])
  const lost = { ...seal, answers: 'another' }
  for (const [what, all, now] of [['no reason', [approval], seal], ['another gate', [{ ...past, gates: [4, 15] }], seal], ['lost since', [past], lost]] as const) expect(reasonsToSend(all, now), what).toEqual([])
  for (const why of ['not_kept', 'server_error'] as const) {
    await page.bills.mark(here, uuid(1), 'stuck', noon, { why })
    expect((await list(page)).bills[0]!.reasons, why).toEqual(want)
  }
  const row = (await page.db.table('bills').get(uuid(1))) as object
  for (const [state, why] of [['sent'], ['settled'], ['stuck', 'kept'], ['stuck', 'other']] as const) {
    await page.db.table('bills').put(row)
    expect(await page.bills.mark(here, uuid(1), state, noon, why && { why })).toEqual({ is: 'marked' })
    expect(await page.dump(), `${state} ${why}`).not.toMatch(/เหตุผลสมมติ|"reasons"/)
  }
  const old = openStore({ name: page.name, versions: versions.slice(0, 16) }) // of before there were reasons
  expect(await old.inOne('r', [old.db.table('bills')], () => old.db.table('bills').count())).toMatchObject({ is: 'failed', because: 'newer_page' })
})
test('CUS-02/S32 a page from before there were customers lets go when a newer one opens, and the bill that it kept is sent and sold after by that one', async () => {
  const name = `b${++last}`
  const old = openStore({ name, versions: versions.slice(0, versions.findIndex((v) => 'customers' in v)) })
  const page = await ready()
  const bill = await soldBill(page, 1)
  await old.inOne('rw', [old.db.table('bills')], () => old.db.table('bills').add(bill))
  const heard = vi.fn()
  old.watch(['bills'], heard)
  await until(() => expect(heard).toHaveBeenCalledTimes(1))
  const now = open(name) // while the old page is still there
  await now.take()
  await until(() => expect(heard).toHaveBeenCalledTimes(2))
  expect(await old.inOne('r', [old.db.table('bills')], () => old.db.table('bills').count())).toMatchObject({ is: 'failed', because: 'newer_page' })
  expect((await list(now)).bills).toEqual([bill])
  await now.give('A2')
  expect(await soldBill(now, 2)).toMatchObject({ state: 'waiting' })
  expect((await list(now)).bills).toHaveLength(2)
})
test('BIL-01/S276 once this browser is of another shop, device or installation, or of none, the reasons go and the bills stay', async () => {
  const others = { revoked: async (page: Page) => page.sale.belongTo(null), device: async (page: Page) => page.take({ deviceId: 8 }), shop: async (page: Page) => page.take({ shopId: 2 }), installed: async (page: Page) => page.take({ epoch: 'b', installation: uuid(92) }) }
  for (const [what, leave] of Object.entries(others)) {
    const page = open()
    await page.take({ installation: uuid(91) })
    await page.give('A')
    const { it, approval } = await approvedBill(page)
    expect(await page.bills.sell({ ...it, approvals: [{ ...approval, gates: [6], reason: 'เหตุผลสมมติ' }] })).toMatchObject({ is: 'sold' })
    const row = async () => (await page.db.table('bills').get(uuid(1))) as KeptBill
    const before = await row()
    await page.bills.mark(here, uuid(1), 'stuck', noon, { why: 'server_error' })
    await page.take({ installation: uuid(91), epoch: 'a2' }) // the same device, after the server was put back
    expect([before.reasons?.length, (await row()).reasons], what).toEqual([1, before.reasons])
    await leave(page)
    expect([(await page.dump()).includes('เหตุผลสมมติ'), (await row()).content], what).toEqual([false, before.content])
  }
})
test('OFF-01/S285 with more approvals than the server reads the last ones go, and the bill is sold', async () => {
  const page = await ready()
  const { it, approval } = await approvedBill(page)
  const approvals = Array.from({ length: mostApprovals + 2 }, (_, i) => ({ ...approval, proof: { ...approval.proof, event: uuid(i + 10) } }))
  const is = await page.bills.sell({ ...it, approvals })
  expect(is.is === 'sold' && is.bill.content.approvals!.map((a) => a.event)).toEqual(approvals.slice(2).map((a) => a.proof.event))
  expect(toSend(approvals, null)).toEqual([])
  expect(readFileSync(`${import.meta.dirname}/../../../internal/modules/sale/approvals.go`, 'utf8')).toMatch(new RegExp(`mostApprovals\\s+= ${mostApprovals}\\b`))
})

test('OFF-01/S97 what was sold stays off the lots until a set that was asked for after the server had the bill', async () => {
  const page = await ready()
  await soldBill(page, 1, things(4))
  await soldBill(page, 2, things(3))
  const left = async () => (await page.left())[1]
  await page.take({ position: 6 })
  expect(await left()).toBe(23)
  const early = await page.ask() // on its way while the bill is
  await page.bills.mark(here, uuid(1), 'sent', noon)
  await page.bills.mark(here, uuid(2), 'stuck', noon)
  await page.take({ position: 7 }, early)
  expect(await left()).toBe(23)
  const later = [lot(1, 1, 10), lot(2, 2, 26), lot(3, 2, 70, '2100-12-31')] // without the four
  await page.take({ position: 8, lots: later })
  expect(await left()).toBe(23)
  await page.bills.mark(here, uuid(1), 'sent', noon) // the same answer once more
  expect([await left(), (await list(page)).bills.map((b) => b.state)]).toEqual([23, ['settled', 'stuck']])
  await page.take({ shopId: 2, deviceId: 9 })
  expect(await page.left(2)).toEqual([10, 30, 70])
})
test('OFF-01/S97 a bill that has to be sent again meanwhile, or is of another shop, stays off the lots', async () => {
  const page = await ready()
  await soldBill(page, 1, things(4))
  await page.bills.mark(here, uuid(1), 'sent', noon)
  const early = await page.ask()
  await page.bills.mark(here, uuid(1), 'waiting', noon)
  await page.take({ position: 6 }, early)
  const now = async () => (await list(page)).bills.map((b) => b.state)
  expect([await now(), await page.left()]).toEqual([['waiting'], [10, 26, 70]])
  await page.bills.mark(here, uuid(1), 'sent', noon)
  await page.take({ shopId: 2, deviceId: 9 })
  expect(await now()).toEqual(['sent'])
})

test('OFF-01/S114 what was sold is taken off once and not given back, whatever became of the bill when only what changed comes', async () => {
  const page = await ready()
  const left = async () => (await page.left())[1]
  const states = async () => (await list(page)).bills.map((b) => b.state)
  const asIs = (await page.ask()).products
  for (const n of [1, 2, 3]) await soldBill(page, n, things(n))
  // Not sent, stuck, and on its way: the server knows of none.
  await page.bills.mark(here, uuid(2), 'stuck', noon)
  const early = await page.ask()
  await page.bills.mark(here, uuid(1), 'sent', noon)
  expect([await page.change({}, early), await left(), await states()]).toEqual([{ is: 'saved' }, 24, ['sent', 'stuck', 'waiting']])
  // The server has the first one, and so its product is not the same any more.
  const now = { products: [{ ...products[1]!, fingerprint: 'sold-1' }], lots: [lot(2, 2, 29), lot(3, 2, 70, '2100-12-31')] }
  expect([(await page.ask()).products, await page.change(now)]).toEqual([asIs, { is: 'saved' }])
  expect([await left(), await states()]).toEqual([24, ['settled', 'stuck', 'waiting']])
  expect([await page.change(now), await left()]).toEqual([{ is: 'saved' }, 24])
})
test('OFF-01/S114 the lots that came already had the bill out of them, and do not come again: it is not taken off twice', async () => {
  const page = await ready()
  await soldBill(page, 1, things(4))
  // The server kept the bill, and this device does not know yet.
  await page.take({ position: 6, lots: [lot(1, 1, 10), lot(2, 2, 26), lot(3, 2, 70, '2100-12-31')] })
  expect((await page.left())[1]).toBe(22)
  await page.bills.mark(here, uuid(1), 'sent', noon)
  expect([await page.change({ position: 7 }), (await page.left())[1]]).toEqual([{ is: 'saved' }, 26])
  expect((await soldBill(page, 2, things(26))).took).toEqual([{ lotId: 2, quantity: 26 }])
})
test('OFF-01/S114 an answer that is not kept, or is for another shop, ends no bill', async () => {
  const page = await ready()
  await soldBill(page, 1, things(4))
  await page.bills.mark(here, uuid(1), 'sent', noon)
  for (const more of [{ lotCount: 9 }, { epoch: 'b' }, { shopId: 2 }]) expect(await page.change(more)).toMatchObject({ is: 'refused' })
  expect([(await list(page)).bills[0]!.state, (await page.left())[1]]).toEqual(['sent', 26])
})

test('OFF-01/S98 a bill stays with its till and is not deleted before it was sent and 30 days are over', async () => {
  const page = await ready()
  const old = await ready2pay(page, 9)
  for (const n of [1, 2, 3, 4]) await soldBill(page, n)
  await page.bills.mark(here, uuid(1), 'sent', noon)
  await page.bills.mark(here, uuid(2), 'stuck', noon)
  await page.take({ position: 6 })
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60 * day) // it has to be over for this device too
  onTestFinished(() => clock.mockRestore())
  const events = async () => (await list(page)).bills.map((b) => b.id)
  await page.bills.mark(here, uuid(3), 'sent', noon + 30 * day)
  expect(await events()).toEqual([1, 2, 3, 4].map(uuid))
  await page.bills.mark(here, uuid(3), 'sent', noon + 30 * day + 1)
  expect(await events()).toEqual([2, 3, 4].map(uuid))
  await page.take({ shopId: 2, deviceId: 9 })
  expect(await page.bills.sell(old)).toEqual({ is: 'refused', because: 'other_till' })
  expect([(await list(page, { shopId: 2, deviceId: 9 })).bills, await events()]).toEqual([[], [2, 3, 4].map(uuid)])
})
test('OFF-01/S98 a bill that was sent long ago stays while the lots still have what it took', async () => {
  const page = await ready()
  for (const n of [1, 2]) await soldBill(page, n)
  await page.bills.mark(here, uuid(1), 'sent', noon)
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60 * day) // so that nothing else keeps the bill
  onTestFinished(() => clock.mockRestore())
  await page.bills.mark(here, uuid(2), 'sent', noon + 60 * day)
  expect([await numbers(page), await page.left()]).toEqual([[[placeOf(1), no(1)], [placeOf(2), no(2)]], [10, 28, 70]])
})
test('OFF-01/S98 only a bill of this till is marked, and it is told when there is none', async () => {
  const page = await ready()
  await soldBill(page, 1)
  const before = await page.dump()
  expect(await page.bills.mark(here, uuid(2), 'sent', noon)).toEqual({ is: 'refused', because: 'no_such_bill' })
  for (const who of [{ ...here, shopId: 2 }, { ...here, deviceId: 8 }]) expect(await page.bills.mark(who, uuid(1), 'sent', noon)).toEqual({ is: 'refused', because: 'other_till' })
  expect(await page.dump()).toBe(before)
  expect(await page.bills.mark(here, uuid(1), 'sent', noon)).toEqual({ is: 'marked' })
})
test('OFF-01/S98 whatever is damaged in a bill, the next one gets the number after it', async () => {
  const content = { no: null }
  const all: object[] = [{ no: null }, { content }, { seq: null }, { series: 'A7' }, { series: null }, { no: null, seq: 'x' }, { no: null, content }, { no: null, content, seq: null, series: 3 }]
  for (const [i, damage] of all.entries()) {
    const page = await ready()
    for (const n of [1, 2, 3]) await soldBill(page, n)
    await page.db.table('bills').update(uuid(3), damage)
    await page.give('A') // somebody signed in
    expect(await soldBill(page, 4), String(i)).toMatchObject({ seq: placeOf(4), no: no(4) })
    expect((await list(page)).unreadable, String(i)).toEqual([uuid(3)])
  }
})
test('OFF-01/S98 one bill that cannot be read is told, and hides no other and stops no number', async () => {
  const page = await ready()
  const it = await ready2pay(page, 1)
  await page.bills.sell(it)
  await soldBill(page, 2)
  await page.db.table('bills').update(uuid(1), { content: null, took: 'none' })
  await page.db.table('bills').add({ id: 'broken' })
  expect(await list(page)).toMatchObject({ bills: [{ id: uuid(2) }], unreadable: [uuid(1), 'broken'] })
  expect(await page.bills.sell(it)).toEqual({ is: 'refused', because: 'unreadable' })
  expect(await soldBill(page, 3)).toMatchObject({ seq: placeOf(3), no: no(3) })
  await page.give('A')
  expect(await soldBill(page, 4)).toMatchObject({ seq: placeOf(4), no: no(4) })
})

test('OFF-01/S129 OFF-01/S123 whoever leaves the shop account loses no bill and no number, and the same device goes on counting', async () => {
  const page = open('pharmaflow')
  await page.take()
  await page.give('A')
  for (const n of [1, 2, 3, 4]) await soldBill(page, n)
  for (const [n, state] of [[2, 'sent'], [3, 'stuck'], [4, 'sent']] as const) await page.bills.mark(here, uuid(n), state, noon)
  await page.take({ position: 6 })
  const stays = async () => Promise.all(['bills', 'series', 'numbers'].map((name) => page.db.table(name).toArray()))
  const before = await stays()
  expect(before.map((rows) => rows.length)).toEqual([4, 2, 1])
  const its = keepForgetting()
  onTestFinished(its.stop)
  its.signedOut()
  await until(async () => expect(await page.sale.read(here)).toEqual({ is: 'none' }))
  expect(await stays()).toEqual(before)
  await page.take({ position: 7 })
  expect(await soldBill(page, 5)).toMatchObject({ seq: placeOf(5), no: no(5) }) // also before the server answers for the numbers
  expect((await list(page)).bills.map((b) => b.state)).toEqual(['waiting', 'settled', 'stuck', 'settled', 'waiting'])
})

test('PAY-01/S13 a lot that was put in quarantine since the bill was checked has to be seen first, also after somebody said that what is in hand is in date', async () => {
  const page = await ready()
  const [, its] = products as [ProductInShop, ProductInShop]
  const careful = { ...its, product: { ...goods, kind: 'supplement', hasIngredient: true } }
  const expired = lot(6, 2, 3, '2026-11-30')
  const inHand = (cart: Cart, around: Around) => { const now = things(2)(cart, around); return ok(sayInDate(now, around, checkCart(now, around).inHand)) }
  const all: [Partial<SaleSet>, typeof inHand][] = [[{ lots: [lot(2, 2, 1)] }, things(2)], [{ products: [products[0]!, careful], lots: [expired] }, inHand]]
  for (const [i, [more, fill]] of all.entries()) {
    await page.take({ position: 10 + i * 10, ...more })
    const it = await ready2pay(page, 1, fill)
    expect(it.checked.mayPay).toBe(true)
    await page.take({ position: 11 + i * 10, ...more, lots: [...more.lots!, { ...lot(5, 2, 0), quarantined: 4 }] })
    const before = await page.dump()
    expect(await page.bills.sell(it), String(i)).toEqual({ is: 'refused', because: 'lots_changed' })
    expect([await page.dump() === before, (await ready2pay(page, 1, fill)).checked.mayPay]).toEqual([true, false])
  }
})
test('PAY-01/S13 what comes and goes all day does not stop a sale: other sales, goods that came in, and lots of other products', async () => {
  const page = await ready()
  const [some, tooMany] = [await ready2pay(page, 1, things(2)), await ready2pay(page, 2, (cart, around) => ok(addProduct(cart, around, 1, 1, 15)))]
  await soldBill(page, 3, things(5))
  await page.take({ position: 9, lots: [{ ...lot(1, 1, 12) }, lot(2, 2, 20), lot(3, 2, 70, '2100-12-31'), lot(7, 2, 40)] })
  expect(await page.bills.sell(some)).toMatchObject({ is: 'sold' })
  // It took all that there was, and more came since.
  expect(await page.bills.sell(tooMany)).toMatchObject({ is: 'sold', bill: { took: [{ lotId: 1, quantity: 10 }] } })
  const held = await ready2pay(page, 4, things(1))
  await page.take({ position: 12, lots: [{ ...lot(1, 1, 0), quarantined: 12 }, lot(2, 2, 8)] })
  expect(await page.bills.sell(held)).toMatchObject({ is: 'sold' })
})

test('POS-03/S147 a bill that stays as it was seen is kept with the lots that somebody picked, though the set has neither the product nor its lots any more', async () => {
  const page = await ready()
  const sale = await ready2pay(page, 1, (cart, around) => ok(pickLots(things(2)(cart, around), around, 1, [{ lotId: 3, quantity: 2 }])))
  await page.take({ products: [products[0]!], lots: [lot(1, 1, 10)], position: 6 })
  expect(await page.bills.sell(sale)).toMatchObject({ is: 'refused', because: 'data_changed' })
  const around = { ...sale.around, products: new Map([...sale.around.products].map(([id, its]) => [id, id === 2 ? { ...its, isStandIn: true as const } : its])) }
  expect(await page.bills.sell({ ...sale, around })).toMatchObject({ is: 'sold', bill: { content: { total: 2_400, lines: [{ product: 2, qty: 2, picked: [{ lot: 3, qty: 2 }] }] } } })
})
const addCustomer = async (page: Page) => page.sale.customers.add(await page.kept(), ['view-customers'], { name: 'ลูกค้าสมมติ ก', phone: '', by: 1, at: noon })
test('CUS-02/S58 nothing comes of the customers that were added here, and all who read them wait: prices, a bill with its shift and what tells a screen do not', async () => {
  const page = await ready()
  expect(await addCustomer(page)).toMatchObject({ is: 'saved' })
  vi.stubGlobal('fetch', async () => new Response('', { status: 503 }))
  const told = vi.fn()
  // Each is open before, as in a page that is there: Dexie looks at all tables when it opens one.
  const tabs = [1, 2, 3].map(() => openStore({ name: page.name }))
  await Promise.all(tabs.map(({ db }) => db.open()))
  const queue = newCustomerStore(tabs[0]!)
  let free!: () => void
  const isHeld = page.db.transaction('rw', 'newCustomers', () => Dexie.waitFor(new Promise<void>((done) => { free = done }), 60_000))
  const stop = keepSendingCustomers({ opened: tabs[1]! })
  const waiting = Promise.all([queue.stuck(true), queue.unsent(), queue.toSend(), queue.tidy(day), addCustomer(page)])
  const isOver = vi.fn()
  void waiting.then(isOver)
  onTestFinished(() => { free(); stop(); vi.unstubAllGlobals() })
  await new Promise((done) => setTimeout(done, 50)) // All of them have asked by now.
  const stopWatching = tabs[2]!.watch(['sale', 'bills'], told)
  await until(() => expect(told).toHaveBeenCalledTimes(1))
  await page.take({ position: 6 })
  await until(() => expect(told.mock.calls.length).toBeGreaterThan(1))
  expect([(await soldBill(page, 1)).no, await page.db.table('shifts').count(), isOver.mock.calls.length]).toEqual([no(1), 1, 0])
  stopWatching()
  free()
  await isHeld
  expect(await waiting).toMatchObject([{ n: 0 }, 1, [{}], undefined, { is: 'saved' }])
})
test('CUS-02/S52 a server that was installed anew: who was not sent goes, the number is told, and the bills stay', async () => {
  localStorage.removeItem(lostCustomers)
  const page = await ready()
  await page.take({ installation: uuid(91) })
  await soldBill(page, 1)
  expect(await addCustomer(page)).toMatchObject({ is: 'saved' })
  await page.take({ epoch: 'b', installation: uuid(92) })
  expect([await page.db.table('newCustomers').count(), localStorage.getItem(lostCustomers), await page.db.table('bills').count()]).toEqual([0, '1', 1])
})

const patient = { patientName: 'ผู้ป่วยสมมติ', patientYears: 40, patientMonths: null, patientAddress: 'ที่อยู่ผู้ป่วยสมมติ', prescriberName: 'ผู้สั่งสมมติ', prescriberProfession: 'physician', prescriberPlace: 'ที่ทำงานสมมติ', prescriptionNo: 'สมมติ/1234567' }
const takes = (takesPrescriptions?: boolean) => ({ settings: { ...set().settings, takesPrescriptions } })
/** With a bill that has one and a bill after it that has none. */
async function prescribed(more: Partial<SaleSet> = {}) {
  const page = open()
  await page.take({ ...takes(true), ...more })
  await page.give('A')
  const its = await sealed(uuid(1), patient)
  const it = await ready2pay(page, 1, (cart, around) => ok(setPrescription(things(1)(cart, around), around, its, [1])))
  const row = async () => (await page.db.table('bills').get(uuid(1))) as KeptBill
  return { page, its, it, row }
}
test('POS-07/S100 POS-07/S101 POS-07/S102 the prescription waits next to its bill, and goes once the server has the bill, and no page of before sends that bill', async () => {
  const { page, its, it, row } = await prescribed()
  await page.take({ position: 6, ...takes() })
  expect(await page.bills.sell(it), 'S103').toEqual({ is: 'refused', because: 'data_changed' })
  await page.take({ position: 7, ...takes(true) })
  expect(await page.bills.sell(it)).toMatchObject({ is: 'sold' })
  const { prescription, content } = await row()
  const { salt, lines, ...said } = prescription!
  expect([names(prescription), content.prescribed, lines, said]).toEqual([names(file.prescription), { lines: [1], seal: its.seal }, [1], patient])
  expect(content.prescribed!.seal).toBe(await sealOf(uuid(1), salt, said))
  for (const secret of [salt, ...Object.values(patient).filter((x) => typeof x === 'string')]) expect(JSON.stringify(content)).not.toContain(secret)
  for (const why of ['not_kept', 'server_error'] as const) {
    await page.bills.mark(here, uuid(1), 'stuck', noon, { why })
    expect((await row()).prescription, why).toEqual(prescription)
  }
  const before = await row()
  for (const [state, why] of [['sent'], ['settled'], ['stuck', 'kept'], ['stuck', 'other']] as const) {
    await page.db.table('bills').put(before)
    expect(await page.bills.mark(here, uuid(1), state, noon, why && { why })).toEqual({ is: 'marked' })
    expect(await page.dump(), `${state} ${why}`).not.toMatch(/ผู้ป่วยสมมติ|สมมติ\/1234567|"prescription"|"salt"/)
  }
  const old = openStore({ name: page.name, versions: versions.slice(0, -1) })
  expect(await old.inOne('r', [old.db.table('bills')], () => old.db.table('bills').count())).toMatchObject({ is: 'failed', because: 'newer_page' })
})
test('POS-07/S102 once this browser is of another device, or of none, the prescription goes and its bill stays, and until then it is counted', async () => {
  const others = { revoked: async (page: Page) => page.sale.belongTo(null), device: async (page: Page) => page.take({ deviceId: 8 }), installed: async (page: Page) => page.take({ epoch: 'b', installation: uuid(92) }) }
  for (const [what, leave] of Object.entries(others)) {
    const { page, it, row } = await prescribed({ installation: uuid(91) })
    await page.bills.sell(it)
    const before = await row()
    await page.take({ ...takes(true), installation: uuid(91), epoch: 'a2' }) // the same device, after the server was put back
    expect([(await row()).prescription, await page.bills.queue()], what).toMatchObject([before.prescription, { unsent: 1, withPrescriptions: 1, withReasons: 0 }])
    await leave(page)
    expect([(await page.dump()).includes('ผู้ป่วยสมมติ'), (await row()).content, await page.bills.queue()], what).toMatchObject([false, before.content, { withPrescriptions: 0 }])
  }
})
test('POS-07/S105 a tab that still holds a bill that another one had sent does not send it without its prescription, nor makes it wait again', async () => {
  const { page, it, row } = await prescribed()
  await page.bills.sell(it)
  const held = await row()
  expect(await page.bills.isNext(held)).toBe(true)
  await open(page.name).bills.mark(here, uuid(1), 'sent', noon, { epoch: 'a' })
  expect([await page.bills.isNext(held), await page.bills.mark(held, uuid(1), 'stuck', noon, { why: 'server_error', epoch: 'a' }), (await row()).state]).toEqual([false, { is: 'marked' }, 'sent'])
  for (const why of ['kept', 'other'] as const) { // the server has it, and a person has to look at it there
    await page.db.table('bills').put(held)
    await open(page.name).bills.mark(here, uuid(1), 'stuck', noon, { why, epoch: 'a' })
    await page.bills.mark(held, uuid(1), 'stuck', noon, { why: 'server_error', epoch: 'a' })
    const now = await row()
    expect([now.state, now.why, now.prescription, (await page.bills.queue()) as unknown], why).toMatchObject(['stuck', why, undefined, { waiting: 0, unsent: 0 }])
  }
  const { prescription: _, ...without } = held
  await page.db.table('bills').put(without)
  expect([await page.bills.isNext(held), await page.bills.isNext(without)], 'it went with the data of the device, which signed in again').toEqual([false, true])
})
