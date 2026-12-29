// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { Blob } from 'node:buffer' // the store of the tests can copy only this one
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import file from '../../../test/cases/sent-bill.json'
import { settled, until } from '@/ui/testing'
import { billStore } from './bill-store'
import { addProduct, newCart } from './cart'
import { checkCart } from './cart-check'
import { forgetter, owed } from './forget'
import { labelSet } from './label-sample'
import { first, gap, keepPictures, longest } from './picture-pull'
import { fullFor, pictureStore } from './picture-store'
import { onDay, type SaleSet } from './sale-data'
import { saleStore, type Asked } from './sale-store'
import { seriesStore, type AskedSeries } from './series-store'
import { openStore } from './store'

// Every name and number is made up, and no picture is real: each says which number it has.
const noon = Date.parse('2026-12-01T10:15:00+07:00')
const here = { shopId: 1, deviceId: 7 }
const product = (id: number, pictureId?: number, more = {}) => ({ id, fingerprint: `made-up-${id}-${pictureId}`, tradeName: `ของสมมติ ${id}`, nameTh: null, genericName: null, otherNames: [], strengthText: null, dosageForm: null, cannotSellBecause: [], timesSold: null, ...(pictureId && { pictureId }), ...more,
  product: { kind: 'household', needsPharmacist: false, namedLikeDrug: false, isInfantFormula: false, legalClass: null, hasIngredient: false },
  units: [{ id, name: 'ชิ้น', factor: 1, retiredAt: null, barcodes: [], prices: [{ kind: 'retail', minQty: 1, satang: 1200, isTotal: false, isCancelled: false, startsAt: 0 }] }] })
const settings = { drugBulkPrice: true, drugItemDiscount: true, drugBillDiscount: true, needsShift: false, showPictures: true }
const two = [product(1, 11), product(2, 12)]

let [last, asked, stops] = [0, [] as number[], [] as (() => void)[]]
/** What the server says for a picture, in place of it. */
let says: (id: number, signal: AbortSignal) => Promise<Response> | undefined
const answer = (text: string, type: string, status = 200) => ({ status, blob: async () => new Blob([text], { type }) }) as unknown as Response
const picture = (id: number) => answer(`picture ${id}`, 'image/jpeg')
const no = (code: string, status: number) => async () => answer(JSON.stringify({ code }), 'application/json', status)
/** Answers when the test says so. As in a browser, nothing comes any more once nobody waits. */
function waiting(only?: number) {
  let its: { id: number; signal: AbortSignal; answer: () => void } | undefined
  says = (id, signal) => only !== undefined && id !== only ? undefined : new Promise((done, fail) => { its = { id, signal, answer: () => done(picture(id)) }; signal.addEventListener('abort', () => fail(signal.reason as Error)) })
  return () => until(async () => { await vi.advanceTimersByTimeAsync(gap); if (!its) throw new Error('nothing was asked'); return its })
}
const full = () => { throw new DOMException('', 'QuotaExceededError') }

beforeEach(() => {
  last++
  localStorage.clear()
  ;[asked, says] = [[], () => undefined]
  vi.stubGlobal('fetch', async (url: string, { signal }: { signal: AbortSignal }) => { const id = Number(/^\/api\/files\/product_picture\/(\d+)$/.exec(url)?.[1]); asked.push(id); return says(id, signal) ?? picture(id) })
  Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
})
afterEach(() => { for (const stop of stops.splice(0)) stop(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

let position = 0
const setOf = (products: { id: number }[] = two, more = {}) => ({ ...here, epoch: 'a', position: ++position, serverTime: new Date(noon + position).toISOString(), products, productCount: products.length, lotCount: 1, shop: file.bill.shop, lots: [{ id: 2, productId: (products[1] ?? products[0])!.id, expiresOn: '2099-12-31', sellable: 1000, quarantined: 0, toDestroy: 0 }], settings, ...more })
const opening = () => openStore({ name: `pic${last}` })
function tab() {
  const kept = (main = opening()) => pictureStore(main, openStore({ name: `pic${last}-pictures`, versions: [{ pictures: 'id, [id+size]', about: 'key' }], mayGiveRoom: false }))
  const main = opening()
  const [sale, bills, series, store] = [saleStore(main), billStore(main), seriesStore(main), kept(main)]
  stops.push(() => { main.db.close(); store.db.close() })
  const pull = async (products?: { id: number }[], more = {}) => sale.take(setOf(products, more), (await sale.asking()) as Asked)
  const held = async (who: { shopId: number } = here) => { const its = await sale.read(who); if (its.is !== 'ready') throw new Error(its.is); return its }
  return {
    sale, bills, store, pull, held, db: main.db,
    async number(its = 'A') { const me = { shopId: 1, code: 'A' }; expect(await series.take({ ...here, series: its, isLast: true }, (await series.asking(me)) as AskedSeries, me)).toMatchObject({ is: 'taken' }) },
    async sell(n = 1) {
      const its = await held()
      const around = { ...onDay(its, '2026-12-01'), at: noon, person: { id: 1, seesCost: false, ceiling: 0, sellerPinAt: noon }, isShiftOpen: true, staff: [], onDuty: [], posts: [], isOnCredit: false }
      const { cart } = addProduct(newCart(`00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, around), around, 2, 2, 1)
      return bills.sell({ set: its, code: 'A', around, checked: checkCart(cart, around), tendered: 1200 })
    },
    /** What the page to sell on gets for each of these products. */
    async reads(set: SaleSet, ...ids: number[]) { return Promise.all(ids.map(async (id) => (await store.read(set, id))?.text() ?? null)) },
    ids: async () => (await store.db.table('pictures').toCollection().primaryKeys()) as number[],
    start(limit?: number) { const own = opening(); const its = keepPictures({ main: own, store: kept(own), ...(limit && { limit }) }); stops.push(its.stop); return its },
  }
}
type Tab = ReturnType<typeof tab>
async function filled(products?: { id: number }[]) { const page = tab(); expect(await page.pull(products)).toEqual({ is: 'saved' }); return page }
/** Lets the pauses between two pictures go by. */
const goOn = async (times = 8) => { for (let i = 0; i < times; i++) { await settled(); await vi.advanceTimersByTimeAsync(gap) } await settled() }
const has = (page: Tab, ...ids: number[]) => until(async () => { await vi.advanceTimersByTimeAsync(gap); expect(await page.ids()).toEqual(ids) })
async function loaded(products?: { id: number }[]) { const page = await filled(products); const its = page.start(); const over = its.whileOpen(); await has(page, 11, 12); return { page, its, over } }

test('OFF-01/S406 one after the other, quick buttons first and then what sells most, and what is here is not asked for again', async () => {
  const page = await filled([product(1, 11), product(2, 12, { timesSold: 3 }), product(3, 13, { isQuick: true }), product(4), product(5, 15, { timesSold: 9 })])
  const its = page.start()
  await goOn(2)
  expect(asked).toEqual([]) // nobody has the screen yet
  its.whileOpen()
  await has(page, 11, 12, 13, 15)
  expect(asked).toEqual([13, 15, 12, 11])
  its.stop()
  page.start().whileOpen()
  await page.pull([product(1, 11), product(2, 12), product(3, 13), product(4), product(5, 15)])
  await goOn(3)
  expect(asked).toHaveLength(4)
})
test('OFF-01/S406 another picture takes the place of the one before, one that went or waits goes, and those of the others stay', async () => {
  const { page } = await loaded()
  asked = []
  await page.pull([product(1, 21), product(2, 12)])
  await has(page, 12, 21)
  expect([asked, await page.reads(await page.held(), 1, 2)]).toEqual([[21], ['picture 21', 'picture 12']])
  await page.pull([product(1), product(2, 12)])
  await has(page, 12)
  expect([asked, await page.reads(await page.held(), 1, 2)]).toEqual([[21], [null, 'picture 12']])
})
test('OFF-01/S407 while a bill waits none is asked for, the one on its way stops, and it goes on when the bill is there', async () => {
  const page = await filled()
  await page.number()
  const late = waiting()
  page.start().whileOpen()
  const its = await late()
  expect(await page.sell()).toMatchObject({ is: 'sold' })
  await until(() => expect(its.signal.aborted).toBe(true))
  its.answer()
  await goOn(3)
  expect([asked, await page.ids()]).toEqual([[11], []])
  says = () => undefined
  const { ready, at } = (await page.bills.queue()) as { ready: { id: string }[]; at: number }
  await page.bills.mark(here, ready[0]!.id, 'sent', at)
  await has(page, 11, 12)
})
test('OFF-01/S408 what does not come goes last and waits longer each time, whatever is wrong with it, and holds up none of the others', async () => {
  const page = await filled([11, 12, 13, 14, 15].map((id) => product(id, id)))
  const wrong: Record<number, () => Promise<Response>> = { 11: no('not_found', 404), 12: async () => answer('<html>', 'text/html'), 14: no('files_unavailable', 503) }
  says = (id) => wrong[id]?.()
  page.start().whileOpen()
  await until(() => expect(asked).toEqual([11]))
  await settled()
  await vi.advanceTimersByTimeAsync(first - 1)
  expect(asked).toEqual([11])
  await vi.advanceTimersByTimeAsync(1)
  await until(() => expect(asked).toEqual([11, 12]))
  await settled()
  await vi.advanceTimersByTimeAsync(first * 2 - 1)
  expect(asked).toEqual([11, 12])
  await until(async () => { await vi.advanceTimersByTimeAsync(gap); expect(await page.ids()).toEqual([13, 15]) })
  expect(asked.slice(0, 5)).toEqual([11, 12, 13, 14, 15])
  // The net is away, for hours.
  says = async () => { throw new TypeError('net') }
  const pass = async (times: number) => { const { length } = asked; for (let i = 0; i < times; i++) { await settled(); await vi.advanceTimersByTimeAsync(longest) } await settled(); return asked.length - length }
  await pass(12)
  expect([await pass(5), document.body.textContent]).toEqual([5, ''])
  says = () => undefined
  dispatchEvent(new Event('online'))
  await has(page, 11, 12, 13, 14, 15)
})
test('OFF-01/S409 without the net each product has its own picture or none, as the set says, also before the old one is thrown away', async () => {
  const { page, its } = await loaded([product(1, 11), product(2, 12), product(3)])
  its.stop()
  says = async () => { throw new TypeError('net') }
  expect(await page.reads(await page.held(), 1, 2, 3, 99)).toEqual(['picture 11', 'picture 12', null, null])
  expect((await page.store.read(await page.held(), 1))!.type).toBe('image/jpeg')
  // They change places.
  await page.pull([product(1, 12), product(2), product(3, 13)])
  expect(await page.reads(await page.held(), 1, 2, 3)).toEqual(['picture 12', null, null])
})
test('OFF-01/S409 after the server was restored a number may be the picture of another product: none of before is shown, and all come again', async () => {
  const { page, its } = await loaded()
  its.stop()
  await page.pull(two, { epoch: 'restored' })
  expect(await page.reads(await page.held(), 1, 2)).toEqual([null, null])
  says = async (id) => answer(`restored ${id}`, 'image/png')
  page.start().whileOpen()
  await until(async () => { await vi.advanceTimersByTimeAsync(gap); expect(await page.reads(await page.held(), 1, 2)).toEqual(['restored 11', 'restored 12']) })
})

/** The disk is full until the pictures are gone. */
function fillDisk() {
  let isFull = true
  const { add, put, clear } = IDBObjectStore.prototype
  vi.spyOn(IDBObjectStore.prototype, 'clear').mockImplementation(function (this: IDBObjectStore) { if (this.name === 'pictures') isFull = false; return clear.call(this) })
  vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(function (this: IDBObjectStore, ...its) { return isFull ? full() : add.apply(this, its) })
  vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, ...its) { return isFull ? full() : put.apply(this, its) })
}
test('OFF-01/S410 the disk is full: the pictures go, the bill is kept once and at the first try, and no picture comes for a day', async () => {
  const { page } = await loaded()
  await page.number()
  asked = []
  fillDisk()
  expect(await page.sell()).toMatchObject({ is: 'sold', isAgain: false })
  vi.restoreAllMocks()
  expect([await page.db.table('bills').count(), await page.ids(), await page.reads(await page.held(), 1)]).toEqual([1, [], [null]])
  await page.bills.mark(here, '00000000-0000-4000-8000-000000000001', 'sent', noon)
  await goOn(3)
  expect(asked).toEqual([])
  const now = Date.now()
  vi.spyOn(Date, 'now').mockReturnValue(now + fullFor)
  page.start().whileOpen()
  await has(page, 11, 12)
})
test.each<[string, (page: Tab) => Promise<unknown>, object]>([
  ['the set to sell with', (page) => page.pull([product(1, 11), product(2, 12), product(3)]), { is: 'saved' }],
  ['the labels', async (page) => page.sale.labels.take(labelSet(), (await page.sale.labels.asking(await page.held(), null)) as never), { is: 'saved' }],
  ['the numbers of bills', (page) => page.number('A2').then(() => ({ is: 'taken' })), { is: 'taken' }],
])('OFF-01/S410 the disk is full for %s: the pictures go and it is kept, and the bills stay', async (_, write, done) => {
  const { page } = await loaded()
  await page.number()
  await page.sell()
  fillDisk()
  expect(await write(page)).toEqual(done)
  vi.restoreAllMocks()
  await goOn(2)
  expect([await page.ids(), await page.db.table('bills').count()]).toEqual([[], 1])
})
test('OFF-01/S410 the disk is full for a picture: all of them go, nothing else is touched, and it does not begin again', async () => {
  const page = await filled()
  const put = IDBObjectStore.prototype.put
  vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value: { id?: number }, ...its) { return this.name === 'pictures' && value.id === 12 ? full() : put.call(this, value, ...its) })
  const before = await page.held()
  page.start().whileOpen()
  await until(async () => { await vi.advanceTimersByTimeAsync(gap); expect([asked, await page.ids()]).toEqual([[11, 12], []]) })
  await page.pull([product(1, 11), product(2, 12), product(3, 13)])
  await goOn(3)
  expect([asked, before.products.length, (await page.held()).products.length]).toEqual([[11, 12], 2, 3])
})
test('OFF-01/S410 there is an end to how much is kept, but not for quick buttons', async () => {
  const page = await filled([product(1, 11), product(2, 12), product(3, 13)])
  page.start('picture 11'.length * 2).whileOpen()
  await has(page, 11, 12)
  await goOn(3)
  expect(asked).toEqual([11, 12])
  await page.pull([product(1, 11), product(2, 12), product(3, 13, { isQuick: true }), product(4, 14)])
  await has(page, 11, 12, 13)
  await goOn(3)
  expect(asked).toEqual([11, 12, 13])
})
test('OFF-01/S410 the store of the pictures cannot be opened: the shop sells, and there are no pictures', async () => {
  const page = await filled()
  await page.number()
  const { open } = IDBFactory.prototype
  vi.spyOn(IDBFactory.prototype, 'open').mockImplementation(function (this: IDBFactory, name, ...its) { if (name.endsWith('-pictures')) throw new DOMException('', 'UnknownError'); return open.call(this, name, ...its) })
  page.start().whileOpen()
  await goOn(3)
  expect([await page.sell(), await page.reads(await page.held(), 1), asked]).toMatchObject([{ is: 'sold' }, [null], []])
})

test.each<[string, (page: Tab) => Promise<unknown>]>([
  ['the shop shows no pictures any more', (page) => page.pull([product(1), product(2)], { settings: { ...settings, showPictures: false } })],
  ['the device was revoked', (page) => page.sale.belongTo(null)],
  ['somebody left the shop account', (page) => forgetter(page.sale).forget({ gone: null, but: null })],
  ['it is of another shop now', (page) => page.pull([product(5)], { shopId: 2, deviceId: 9 })],
  ['it is another device now', (page) => page.sale.belongTo({ shopId: 1, deviceId: 8 })],
])('OFF-01/S411 %s: all pictures go, and the one on its way is not kept', async (_, end) => {
  const { page, over } = await loaded()
  await page.pull([...two, product(3, 13)])
  const late = waiting()
  const its = await late()
  await end(page)
  await has(page)
  its.answer()
  await goOn(2)
  expect([its.id, its.signal.aborted, await page.ids()]).toEqual([13, true, []])
  over()
})
test('OFF-01/S411 what came just when all went is not kept, and nobody has to be signed in for them to go', async () => {
  const page = await filled()
  page.start()
  const { its } = (await page.store.wanted()) as { its: NonNullable<Extract<Awaited<ReturnType<Tab['store']['wanted']>>, { its: unknown }>['its']> }
  const { mark } = (await page.store.tidy(its)) as { mark: number }
  const one = { id: 11, size: 1, data: await picture(11).blob() }
  expect([await page.store.keep(one, mark), await page.ids()]).toEqual([true, [11]])
  await page.sale.belongTo(null)
  await has(page)
  expect([await page.store.keep(one, mark), await page.ids()]).toEqual([false, []])
})
test('OFF-01/S411 what could not be cleared shows no picture, and what was left when the program closed goes when it opens', async () => {
  const { page, its } = await loaded()
  const set = await page.held()
  localStorage.setItem(owed, JSON.stringify({ gone: here, but: null }))
  expect(await page.reads(set, 1, 2)).toEqual([null, null])
  localStorage.clear()
  its.stop()
  await page.sale.belongTo(null)
  expect(await page.ids()).toEqual([11, 12])
  page.start()
  await has(page)
})

test('OFF-01/S412 of two tabs one loads, and the other one goes on with the rest when that one is gone', async () => {
  const waits: (() => void)[] = []
  let isHeld = false
  Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: (_: string, __: object, act: () => Promise<void>) => new Promise<void>((done) => { const go = () => { isHeld = true; void act().then(() => { isHeld = false; done(); waits.shift()?.() }) }; if (isHeld) waits.push(go); else go() }) } })
  const page = await filled([11, 12, 13].map((id) => product(id, id)))
  const late = waiting()
  const [one, other] = [page.start(), page.start()]
  const over = one.whileOpen()
  other.whileOpen()
  ;(await late()).answer()
  await until(async () => expect(await page.ids()).toEqual([11]))
  await goOn(2)
  expect(asked).toEqual([11, 12])
  says = () => undefined
  over()
  one.stop()
  await has(page, 11, 12, 13)
  expect(asked).toEqual([11, 12, 12, 13])
})
test('OFF-01/S412 a locked screen stops it, with the one on its way. What is here stays, and it goes on afterwards', async () => {
  const page = await filled([11, 12, 13].map((id) => product(id, id)))
  const its = page.start()
  const late = waiting(12)
  const over = its.whileOpen()
  const second = await late()
  over()
  second.answer()
  await goOn(3)
  expect([second.signal.aborted, await page.ids(), asked]).toEqual([true, [11], [11, 12]])
  says = () => undefined
  its.whileOpen()
  await has(page, 11, 12, 13)
})
test('OFF-01/S412 a tab that nobody sees loads nothing, and goes on once somebody does', async () => {
  const page = await filled()
  const seen = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  page.start().whileOpen()
  await goOn(3)
  expect(asked).toEqual([])
  const late = waiting()
  seen.mockReturnValue('visible')
  document.dispatchEvent(new Event('visibilitychange'))
  const its = await late()
  seen.mockReturnValue('hidden')
  document.dispatchEvent(new Event('visibilitychange'))
  await goOn(2)
  expect([its.signal.aborted, asked, await page.ids()]).toEqual([true, [11], []])
  says = () => undefined
  seen.mockReturnValue('visible')
  document.dispatchEvent(new Event('visibilitychange'))
  await has(page, 11, 12)
})
