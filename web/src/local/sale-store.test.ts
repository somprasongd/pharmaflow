// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { priceLine } from '@pharmaflow/rules'
import { afterEach, expect, test, vi } from 'vitest'
import { until } from '@/ui/testing'
import { addProduct, newCart, type Around } from './cart'
import { checkCart } from './cart-check'
import { catalogueOf } from './products'
import { firstChannels, formKey, forms, onDay, readSet, type ProductInShop, type SaleChange, type SaleSet } from './sale-data'
import { saleStore, type Asked } from './sale-store'
import { openStore, versions } from './store'

// Every name and number here is made up.
const [noon, day] = [Date.UTC(2026, 5, 15, 5), 86_400_000]
const here = { shopId: 1, deviceId: 7 }
const price = (satang: number | null, more = {}) => ({ kind: 'retail' as const, minQty: 1, satang, isTotal: false, isCancelled: false, startsAt: 0, ...more })
const product = (id: number, more: Partial<ProductInShop> = {}): ProductInShop => ({
  id, fingerprint: `made-up-${id}`, tradeName: `Madeupol ${id}`, nameTh: null, genericName: null, otherNames: [], strengthText: null, dosageForm: null, cannotSellBecause: [], timesSold: null,
  product: { kind: 'household', needsPharmacist: false, namedLikeDrug: false, isInfantFormula: null, legalClass: null, hasIngredient: null },
  units: [{ id: id * 10, name: 'ชิ้น', factor: 1, retiredAt: null, barcodes: [{ barcode: '2000000000022', isConfirmed: true }], prices: [price(1200), price(900, { startsAt: noon + day }), price(1000)] }], ...more,
})
const lot = (id: number, productId: number, more = {}) => ({ id, productId, expiresOn: '2026-06-15' as string | null, sellable: 5, quarantined: 0, toDestroy: 0, ...more })
const settings = { drugBulkPrice: null, drugItemDiscount: false, drugBillDiscount: null, needsShift: false }
const shop = { name: 'ร้านสมมติ', legalName: 'สมมติ จำกัด', addressShort: null, taxAddress: null, phone: '00', licenseNo: null, taxId: null, taxBranch: null, vatRegistered: false, vatRate: null }
const set = (more: Partial<SaleSet> = {}): SaleSet => ({ ...here, epoch: 'a', position: 5, serverTime: noon, settings, shop, products: [product(1), product(2)], lots: [lot(1, 1), lot(2, 2, { expiresOn: null })], ...more })
const change = (more: Partial<SaleChange> = {}): SaleChange => ({ ...set({ position: 6, products: [], lots: [] }), goneProducts: [], productCount: 2, lotCount: 2, ...more })
const all = (kept: SaleSet) => ({ is: 'ready', ...kept })

let last = 0
function open(options: Parameters<typeof openStore>[0] = {}) {
  const opened = openStore({ name: `t${++last}`, ...options })
  const store = saleStore(opened)
  /** As the server sends it. at: when it was asked, or only now. */
  const replace = async (given: unknown, at?: Asked) => {
    const asked = at ?? await store.asking()
    const { products, lots } = (given ?? {}) as Partial<SaleSet>
    return 'is' in asked ? asked : store.take(given && { ...given, productCount: products?.length, lotCount: lots?.length }, asked)
  }
  const changing = async (given: unknown, at?: Asked) => {
    const asked = at ?? await store.asking()
    return 'is' in asked ? asked : store.change(given, asked)
  }
  return { ...store, replace, change: changing, db: opened.db }
}
const before = async (store: ReturnType<typeof open>) => (await store.asking()) as Asked
async function filled(options = {}) {
  const store = open(options)
  await store.belongTo(here)
  expect(await store.replace(set())).toEqual({ is: 'saved' })
  return store
}
afterEach(() => { vi.restoreAllMocks() })

test('OFF-01/S27 OFF-01/S28 OFF-01/S30 a whole set takes the place of the one before, and comes back as it was', async () => {
  const store = open()
  expect(await store.read(here)).toEqual({ is: 'none' })
  await store.belongTo(here)
  expect([await store.read(here), await store.change(change())]).toEqual([{ is: 'none' }, { is: 'refused', because: 'needs_all' }])
  await store.replace(set())
  expect(await store.read(here)).toEqual(all(set()))
  const next = set({ position: 9, serverTime: noon + 1, products: [product(3)], lots: [] })
  const asked = await before(store)
  expect([await store.replace(next), await store.read(here)]).toEqual([{ is: 'saved' }, all(next)])
  expect([await store.replace(set(), asked), await store.read(here)]).toEqual([{ is: 'refused', because: 'older' }, all(next)])
  await store.replace(set({ epoch: 'b' })) // the server was restored
  expect(await store.read(here)).toEqual(all(set({ epoch: 'b' })))
})

const [saved, older] = [{ is: 'saved' }, { is: 'refused', because: 'older' }]
test.each<[string, Partial<SaleSet>, object, object]>([
  ['the same position, and later', { serverTime: noon + 1 }, saved, saved], ['the same position, and earlier', { serverTime: noon - 1 }, older, saved],
  ['further, while the clock of the server went back', { position: 6, serverTime: noon - 1 }, saved, saved], ['less far, and later', { position: 4, serverTime: noon + 1 }, older, saved],
  ['another epoch', { epoch: 'old', position: 99, serverTime: noon + 1 }, { is: 'refused', because: 'unclear' }, saved],
])('OFF-01/S51 %s: whether it is kept when another tab kept one meanwhile, and when none did', async (_, more, meanwhile, alone) => {
  const store = open()
  const [asked, its] = [await before(store), set({ ...more, products: [product(3)], lots: [] })]
  await store.replace(set())
  expect([await store.replace(its, asked), await store.read(here)]).toEqual([meanwhile, all(meanwhile === saved ? its : set())])
  await store.replace(set())
  expect([await store.replace(its), await store.read(here)]).toEqual([alone, all(its)])
})
test('OFF-01/S54 what the server says of another device clears what was here, also when nothing new can be kept, and a late answer does not', async () => {
  const store = await filled()
  const [asked, other] = [await before(store), { shopId: 2, deviceId: 8 }]
  vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(says('QuotaExceededError'))
  expect(await store.replace(set(other))).toMatchObject({ is: 'failed' })
  vi.restoreAllMocks()
  expect([await store.read(other), await store.read({ shopId: 1 })]).toEqual([{ is: 'none' }, { is: 'other' }])
  await store.replace(set(other))
  expect([await store.replace(set(), asked), await store.belongTo(null, asked.till)]).toEqual([{ is: 'refused', because: 'other_till' }, { is: 'refused', because: 'other_till' }])
  expect(await store.read({ shopId: 2 })).toEqual(all(set(other)))
})

test('OFF-01/S28 OFF-01/S110 OFF-01/S112 only what changed goes onto the set that it was asked with, or all has to be asked for again', async () => {
  const store = await filled()
  const changed = change({ serverTime: noon + 9, settings: { ...settings, needsShift: null }, products: [product(3), product(1, { timesSold: 4 })], lots: [lot(1, 1), lot(3, 3)], goneProducts: [2, 99] })
  expect(await store.change(changed)).toEqual({ is: 'saved' })
  const now = all(set({ position: 6, serverTime: noon + 9, settings: changed.settings, products: [product(1, { timesSold: 4 }), product(3)], lots: [lot(1, 1), lot(3, 3)] }))
  expect(await store.read(here)).toEqual(now)
  for (const more of [{ epoch: 'b' }, { productCount: 3 }, { lotCount: 1 }]) expect(await store.change(change(more))).toEqual({ is: 'refused', because: 'needs_all' })
  expect(await store.read(here)).toEqual(now)
})

test('PAY-05/S5 PAY-05/S6 PAY-01/S44 PAY-05/S23 PAY-02/S9 a set from before the shop could round cash is of use and says that this is not known, and what the shop sets comes with the changes', async () => {
  const store = await filled()
  const rounds = async () => { const kept = await store.read(here); if (kept.is !== 'ready') return null; const now = onDay(kept, '2026-06-15'); return [now.cashRounding, now.payChannels, kept.products.length] }
  expect(await rounds()).toEqual([null, firstChannels, 2])
  const bank = { name: 'ธนาคารสมมติ', method: 'transfer', needsReference: true }
  for (const [position, cashRounding] of [[6, 25], [7, 0], [8, 100]] as const) {
    expect(await store.change(change({ position, settings: { ...settings, cashRounding, payChannels: [bank, { ...bank, method: 'sham' }] } }))).toEqual(saved)
    expect(await rounds()).toEqual([cashRounding, [bank], 2])
  }
  // PAY-02/S9 the number of PromptPay, none, and a server that does not know of it. What a page does not know is left out, as the number is by a page from before.
  for (const its of [{ promptpayId: '0800000000' }, { promptpayId: null }, {}]) {
    const promptpay = { ...bank, method: 'promptpay', ...its }
    expect([await store.change(change({ position: 8, settings: { ...settings, cashRounding: 100, payChannels: [Object.assign({ newer: 1 }, promptpay)] } })), await rounds()]).toEqual([saved, [100, [promptpay], 2]])
  }
  // As an older server says it, or an older page in another tab keeps it.
  expect([await store.change(change({ position: 9 })), await rounds()]).toEqual([saved, [null, firstChannels, 2]])
  // Of a newer server. The shop named its own ways, so those that every shop has do not come in their place.
  expect([await store.change(change({ position: 10, settings: { ...settings, cashRounding: 10, payChannels: [{ ...bank, method: 'sham' }] } })), await rounds()]).toEqual([saved, [null, [], 2]])
  expect(readSet(set({ settings: { ...settings, cashRounding: 0.25 } })).wrong).toMatchObject([{ where: '.settings.cashRounding' }])
})

const [wrongUnit, right] = [(more: object) => set({ products: [product(1, { units: [{ ...product(1).units[0]!, ...more }] })], lots: [] }), product(1)]
const about = (id: number | null, where: string, because = 'not_right', what = 'product') => ({ what, id, name: what === 'product' && id ? `Madeupol ${id}` : null, because, where })
test.each<[string, unknown, object]>([
  ['two with one number', set({ products: [right, right], lots: [] }), about(1, '.id', 'twice')],
  ['a unit in two products', set({ products: [right, product(2, { units: right.units })], lots: [] }), about(2, '.units.0.id', 'twice')],
  ['two lots with one number', set({ lots: [lot(1, 1), lot(1, 2)] }), about(1, '.id', 'twice', 'lot')],
  ['a lot of no product', set({ lots: [lot(1, 9)] }), about(1, '.productId', 'no_such_product', 'lot')],
  ['a part of a satang', wrongUnit({ prices: [price(1200), price(0.5)] }), about(1, '.units.0.prices.1.satang')],
  ['a price of 0', wrongUnit({ prices: [price(0)] }), about(1, '.units.0.prices.0.satang')],
  ['a barcode that is confirmed as text', wrongUnit({ barcodes: [{ barcode: '2000000000022', isConfirmed: 'false' }] }), about(1, '.units.0.barcodes.0.isConfirmed')],
  ['a field that was not sent', set({ products: [{ ...right, dosageForm: undefined } as never], lots: [] }), about(1, '.dosageForm')],
  ['a kind that is no text', set({ products: [{ ...right, product: { ...right.product, kind: 7 } } as never], lots: [] }), about(1, '.product.kind')],
  ['a day that there is not', set({ lots: [lot(1, 1, { expiresOn: '2026-02-30' })] }), about(1, '.expiresOn', 'not_right', 'lot')],
  ['less than nothing', set({ lots: [lot(1, 1, { sellable: -1 })] }), about(1, '.sellable', 'not_right', 'lot')],
  ['a time that is text', set({ serverTime: '2026-06-15' as never }), about(null, '.serverTime', 'not_right', 'set')],
  ['no list', { ...set(), lots: undefined }, about(null, '.lots', 'not_right', 'set')], ['nothing', null, about(null, '', 'not_right', 'set')],
])('OFF-01/S29 nothing is taken with %s', async (_, wrong, told) => {
  const store = await filled()
  expect(await store.replace(wrong)).toEqual({ is: 'refused', because: 'wrong', wrong: [told] })
  expect(await store.read(here)).toEqual(all(set()))
})
test('OFF-01/S29 a change has to be right too, alone and with what is kept, and a cost is never kept', async () => {
  const store = await filled()
  expect(await store.change(change({ lots: [lot(3, 9)], lotCount: 3 }))).toEqual({ is: 'refused', because: 'wrong', wrong: [about(3, '.productId', 'no_such_product', 'lot')] })
  expect(await store.change(change({ lots: [lot(1, 1), lot(1, 1)] }))).toMatchObject({ wrong: [about(1, '.id', 'twice', 'lot')] })
  expect(await store.read(here)).toEqual(all(set()))
  const cost = { satang: 987_654_321, baseUnits: 1 }
  await store.change(change({ products: [{ ...right, cost, units: [{ ...right.units[0]!, cost }] } as never], lots: [{ ...lot(1, 1), cost } as never] }))
  expect(JSON.stringify(await Promise.all(store.db.tables.map((t) => t.toArray())))).not.toMatch(/cost|987654321/)
})

test('OFF-01/S30 half a set is never given', async () => {
  const store = await filled()
  await store.db.table('products').delete(2)
  expect([await store.read(here), await store.change(change())]).toEqual([{ is: 'broken' }, { is: 'refused', because: 'needs_all' }])
})
test('OFF-01/S30 OFF-01/S32 OFF-01/S33 a browser that keeps nothing says why, and is told once it does', async () => {
  vi.spyOn(indexedDB, 'open').mockImplementation(says('SecurityError'))
  const failed = { is: 'failed', because: 'storage', error: 'SecurityError' }
  const store = open()
  const told = vi.fn()
  store.watch(told)
  await until(() => expect(told).toHaveBeenCalledTimes(1))
  expect([await store.read(here), await store.belongTo(here), await store.replace(set())]).toEqual([failed, failed, failed])
  vi.restoreAllMocks() // now it does, and another tab was first
  await open({ name: `t${last}` }).belongTo(here)
  await until(() => expect(told.mock.calls.length).toBeGreaterThan(1))
})

test.each([['another shop', { shopId: 2, deviceId: 7 }], ['another device', { shopId: 1, deviceId: 8 }], ['nobody any more', null]])('OFF-01/S31 for %s the data goes, a bill stays, and data that comes late is not kept', async (_, next) => {
  const store = await filled()
  await store.db.table('bills').add({ id: 'b1' })
  await store.belongTo(here)
  expect(await store.read(here)).toEqual(all(set()))
  if (next) expect(await store.read(next)).toEqual({ is: 'other' })
  const asked = await before(store)
  await store.belongTo(next)
  expect([await store.replace(set(), asked), await store.change(change())]).toEqual([{ is: 'refused', because: 'other_till' }, { is: 'refused', because: 'other_till' }])
  expect(await store.read(here)).toEqual({ is: next ? 'other' : 'none' })
  expect(await Promise.all(['products', 'lots', 'bills'].map((name) => store.db.table(name).toArray()))).toEqual([[], [], [{ id: 'b1' }]])
})

test.each([['at once', 'add'], ['while it writes', 'add'], ['at the end', 'put']] as const)('OFF-01/S27 OFF-01/S32 no room %s: it is told, and the set before stays', async (when, method) => {
  const store = await filled()
  const real = IDBObjectStore.prototype[method]
  const full = new DOMException('', 'QuotaExceededError')
  vi.spyOn(IDBObjectStore.prototype, method).mockImplementation(function (this: IDBObjectStore, value) {
    if (when === 'at once' && value.id === 4) throw full
    const request = real.call(this, value)
    const fail = () => { Object.defineProperty(this.transaction, 'error', { value: full }); this.transaction.abort() }
    if (method === 'put') request.addEventListener('success', fail)
    else if (value.id === 4) fail() // the request only says that it was aborted
    return request
  })
  expect(await store.replace(set({ position: 9, products: [product(3), product(4)], lots: [] }))).toEqual({ is: 'failed', because: 'no_room', error: 'QuotaExceededError' })
  expect(await store.read(here)).toEqual(all(set()))
})

const says = (name: string) => () => { throw new DOMException('', name) }
test('OFF-01/S27 OFF-01/S32 a full disk, of which the browser only says why later', async () => {
  const store = await filled() // as Chrome 159 does it
  vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementationOnce(function (this: IDBObjectStore) {
    Object.defineProperty(this.transaction, 'error', { value: new DOMException('', 'UnknownError') })
    store.db.close({ disableAutoOpen: false })
    vi.spyOn(indexedDB, 'open').mockImplementationOnce(says('AbortError')).mockImplementationOnce(says('QuotaExceededError'))
    throw new DOMException('', 'AbortError')
  })
  expect(await store.replace(set({ position: 9 }))).toEqual({ is: 'failed', because: 'no_room', error: 'QuotaExceededError' })
  expect(await store.read(here)).toEqual(all(set()))
})

test('OFF-01/S33 another tab is told when a set is kept, changed or cleared', async () => {
  const [one, name] = [await filled(), `t${last}`]
  const told: unknown[] = []
  const other = open({ name })
  const stop = other.watch(async () => { const r = await other.read(here); told.push(r.is === 'ready' ? r.position : r.is) })
  await until(() => expect(told).toEqual([5]))
  await one.change(change())
  await until(() => expect(told).toEqual([5, 6]))
  await one.belongTo(null)
  await until(() => expect(told).toEqual([5, 6, 'none']))
  stop()
})

test('OFF-01/S110 a change has the lots of its products all anew, and it is all kept or nothing of it', async () => {
  const store = await filled()
  await store.replace(set({ lots: [lot(1, 1), lot(2, 2), lot(4, 1), lot(5, 2)] }))
  const more = change({ products: [product(1, { fingerprint: 'new' })], lots: [lot(4, 1, { sellable: 9 }), lot(6, 1)], lotCount: 4 })
  const real = IDBObjectStore.prototype.put
  vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value) { return this.name === 'sale' ? says('QuotaExceededError')() : real.call(this, value) })
  expect(await store.change(more)).toMatchObject({ is: 'failed', because: 'no_room' })
  expect(await store.read(here)).toMatchObject({ position: 5, products: [product(1), product(2)], lots: [1, 2, 4, 5].map((id) => ({ id, sellable: 5 })) })
  vi.restoreAllMocks()
  expect(await store.change(more)).toEqual(saved)
  expect(await store.read(here)).toEqual(all(set({ position: 6, products: [product(1, { fingerprint: 'new' }), product(2)], lots: [lot(2, 2), lot(4, 1, { sellable: 9 }), lot(5, 2), lot(6, 1)] })))
  expect((await before(store)).products).toEqual([{ id: 1, fingerprint: 'new' }, { id: 2, fingerprint: 'made-up-2' }])
})
test('OFF-01/S111 an answer does not go onto another set than it was asked with, also when all numbers of that are the same', async () => {
  const store = await filled()
  const asked = await before(store)
  const unclear = { is: 'refused', because: 'unclear' }
  await store.replace(set({ products: [product(1, { fingerprint: 'other' }), product(2)] }))
  expect(await store.change(change(), asked)).toEqual(unclear)
  const again = await before(store)
  expect([await store.change(change(), again), await store.change(change({ position: 7 }), again)]).toEqual([saved, unclear])
  expect(await store.read(here)).toMatchObject({ position: 6, products: [{ fingerprint: 'other' }, {}] })
})
test('OFF-01/S113 it knows how long ago the last whole set came, and not when an older page kept it', async () => {
  const store = await filled()
  const since = async () => (await before(store)).sinceWhole
  await store.change(change({ serverTime: noon + 5 }))
  await store.change(change({ serverTime: noon + 9 }))
  expect(await since()).toBe(9)
  await store.replace(set({ serverTime: noon + 20 }))
  expect(await since()).toBe(0)
  await store.db.table('sale').where('key').equals('set 2').modify((row) => { delete row.mark; delete row.wholeAt })
  expect([await since(), await store.read(here)]).toEqual([NaN, all(set({ serverTime: noon + 20 }))])
})
test('OFF-01/S117 a form of the set that is new comes with a version of the store that is new, so no older page still writes', () => {
  const since = Object.entries(forms)
  expect(since.at(-1)![0]).toBe(formKey)
  expect(since.every(([, version], i) => version <= versions.length && version > (since[i - 1]?.[1] ?? 0))).toBe(true)
})

test('OFF-01/S34 OFF-01/S117 a newer page changes the store: bills stay, and an old page lets go, says so and writes nothing', async () => {
  const [old, name] = [await filled(), `t${last}`]
  await old.db.table('bills').add({ id: 'b1' })
  const told = vi.fn()
  old.watch(told)
  await until(() => expect(told).toHaveBeenCalledTimes(1))
  const next = openStore({ name, versions: [...versions, { bills: 'id,status', drafts: 'id', lots: null }] })
  expect(await next.db.table('bills').toArray()).toEqual([{ id: 'b1' }])
  await until(() => expect(told).toHaveBeenCalledTimes(2))
  const newer = { is: 'failed', because: 'newer_page', error: expect.any(String) }
  const again = open({ name }) // the old page, loaded once more
  for (const page of [old, again]) expect([await page.read(here), await page.replace(set({ position: 9 }))]).toEqual([newer, newer])
  expect([next.db.backendDB().version, next.db.backendDB().objectStoreNames.contains('lots')]).toEqual([(versions.length + 1) * 10, false])
})
test('OFF-01/S34 something else in the way: no answer is told, and it goes on once that lets go', async () => {
  const name = `t${last + 1}`
  const other = await new Promise<IDBDatabase>((done) => { const r = indexedDB.open(name, 5); r.onsuccess = () => done(r.result) })
  const store = open({ wait: 20 })
  expect(await store.read(here)).toEqual({ is: 'failed', because: 'no_answer', error: 'TimeoutError' })
  other.close()
  await until(async () => expect(await store.read(here)).toEqual({ is: 'none' }))
})

test('OFF-01/S35 what can be sold goes by the day of the sale, and one that is not sold has no known stock', () => {
  const lots = [lot(1, 1, { quarantined: 2 }), lot(2, 1, { expiresOn: '2026-06-16', sellable: 3, toDestroy: 1 }), lot(3, 1, { expiresOn: null })]
  const data = set({ products: [product(1), product(2), product(3, { cannotSellBecause: ['suspended'] })], lots })
  const stock = (today: string) => [...onDay(data, today).products.values()].map((p) => p.stock)
  const none = { sellable: 0, expired: 0, keptApart: 0 }
  expect(stock('2026-06-15')).toEqual([{ sellable: 13, expired: 0, keptApart: 3 }, none, null])
  expect(stock('2026-06-16')).toEqual([{ sellable: 8, expired: 5, keptApart: 3 }, none, null])
  expect(stock('1970-01-01')).toEqual([null, null, null])
})
const unitOf = (id: number, name: string, factor: number) => ({ ...right.units[0]!, id, name, factor, barcodes: [] })
test('POS-07/S19 the rules get the form and the smallest unit of a product, and nobody guesses how much is in a bottle', () => {
  const of = (dosageForm: string | null, ...units: ReturnType<typeof unitOf>[]) => {
    const { dosageForm: form, baseUnit, bottleMl } = onDay(readSet(set({ products: [product(1, { dosageForm, units, tradeName: 'Madeupol 60 ml', strengthText: '15 mg/5 mL' })], lots: [] })).data!, '2026-06-15').products.get(1)!.product
    return [form, baseUnit, bottleMl]
  }
  expect(of('tablet', unitOf(1, 'แผง', 10), unitOf(2, ' เม็ด ', 1))).toEqual(['tablet', 'เม็ด', null])
  expect(of('oral_liquid', unitOf(1, 'ขวด', 1))).toEqual(['oral_liquid', 'ขวด', null])
  expect([of(null, unitOf(1, 'แผง', 10)), of('tablet', unitOf(1, 'เม็ด', 1), unitOf(2, 'แผง', 1))]).toEqual([[null, null, null], ['tablet', null, null]])
})
const aroundOf = (data: ReturnType<typeof onDay>): Around => ({ ...data, at: noon, person: { id: 1, seesCost: false, ceiling: 0, sellerPinAt: noon }, isShiftOpen: true, staff: [{ id: 1, mayDispense: false, mayOverrideSafety: false, mayExceedDiscount: false }], onDuty: [], posts: [], isOnCredit: false })
test('OFF-01/S35 the same data is for the search and for the cart, and a price begins at the time of the sale', () => {
  const data = onDay(readSet(set()).data!, '2026-06-15')
  const [place, around] = [catalogueOf(data.products.values()).search('madeupol 1').hits[0]!.product, aroundOf(data)]
  const { cart } = addProduct(newCart('c', around), around, place.id, place.units[0]!.id)
  expect(checkCart(cart, around)).toMatchObject({ mayPay: true, stops: [], checked: { priced: { totalSatang: 1000 } } })
  expect(checkCart(cart, { ...around, at: noon + day }).checked.priced?.totalSatang).toBe(900)
  expect(priceLine({ product: { ...place, ...data.products.get(1)!.product }, unitRetiredAt: null, prices: set().products[0]!.units[0]!.prices, quantity: 1, isMember: false, drugBulkPrice: data.drugBulkPrice, at: noon })).toMatchObject({ totalSatang: 1000 })
  expect([data.drugBulkPrice, data.needsShift]).toEqual([undefined, false])
})

test.each([['a kind', { product: { ...right.product, kind: 'sham' } }], ['a reason', { cannotSellBecause: ['sham'] }]])('OFF-01/S40 %s that this page does not know: only that product cannot be sold, and it is told why', (_, more) => {
  const data = onDay(readSet(set({ products: [product(1, more), product(2, { units: [{ ...product(2).units[0]!, barcodes: [] }] })] })).data!, '2026-06-15')
  const [found, around] = [catalogueOf(data.products.values()), aroundOf(data)]
  expect(found.scan('2000000000022')).toMatchObject({ is: 'refused', place: { because: ['needs_update'] } })
  expect(found.search('madeupol').hits.map((hit) => hit.product.cannotSellBecause)).toEqual(expect.arrayContaining([['needs_update'], []]))
  const [one, two] = [1, 2].map((id) => checkCart(addProduct(newCart('c', around), around, id, id * 10).cart, around))
  expect([one!.mayPay, one!.stops.some((s) => s.because === 'not_for_sale' && s.by === 'nobody'), two!.mayPay]).toEqual([false, true, true])
})
test('OFF-01/S41 a set in another form counts as none, and any whole set takes its place', async () => {
  const store = await filled()
  const rows = store.db.table('sale')
  await rows.put({ ...await rows.get('set 2'), key: 'set 0' })
  await rows.delete('set 2')
  expect([await store.read(here), await store.change(change())]).toEqual([{ is: 'none' }, { is: 'refused', because: 'needs_all' }])
  expect([await store.replace(set({ position: 1 })), await store.read(here)]).toEqual([{ is: 'saved' }, all(set({ position: 1 }))])
  expect(await rows.toCollection().primaryKeys()).toEqual(['set 2', 'till'])
})
