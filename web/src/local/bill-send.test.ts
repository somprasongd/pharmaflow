// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import file from '../../../test/cases/sent-bill.json'
import { settled, until } from '@/ui/testing'
import { first, keepSending } from './bill-send'
import { billStore, type Queue } from './bill-store'
import { addProduct, newCart } from './cart'
import { checkCart } from './cart-check'
import { onDay } from './sale-data'
import { saleStore, type Asked } from './sale-store'
import { seriesStore, type AskedSeries } from './series-store'
import { openStore } from './store'

// Every name and number is made up.
const noon = Date.parse('2026-12-01T10:15:00+07:00')
const here = { shopId: 1, deviceId: 7 }
const product = { id: 2, fingerprint: 'made-up', tradeName: 'ของสมมติ', nameTh: null, genericName: null, otherNames: [], strengthText: null, dosageForm: null, cannotSellBecause: [], timesSold: null,
  product: { kind: 'household', needsPharmacist: false, namedLikeDrug: false, isInfantFormula: false, legalClass: null, hasIngredient: false },
  units: [{ id: 2, name: 'ชิ้น', factor: 1, retiredAt: null, barcodes: [], prices: [{ kind: 'retail', minQty: 1, satang: 1200, isTotal: false, isCancelled: false, startsAt: 0 }] }] }
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
const down = async (): Promise<Response> => { throw new TypeError('net') }

/** The server of the shop: it keeps each event once. says: in place of that, for one bill. */
let server: { bills: Map<string, { total: number }>; asked: { event: string; seq: string; series: string | null }[]; most: number; says?: ((event: string) => Promise<Response> | undefined) | undefined }
const events = () => server.asked.map((a) => a.event)
const has = () => [...server.bills.keys()]
let now = 0
async function take(url: string, init: RequestInit) {
  const query = new URL(url, 'http://made.up').searchParams
  const event = query.get('event')!
  server.asked.push({ event, seq: query.get('seq')!, series: query.get('series') })
  server.most = Math.max(server.most, ++now)
  try {
    const content = JSON.parse(await (init.body as Blob).text()) as { total: number }
    const said = server.says?.(event)
    if (said) return await Promise.race([said, new Promise<never>((_, no) => init.signal!.addEventListener('abort', () => no(init.signal!.reason)))])
    const result = server.bills.has(event) ? 'same' : 'recorded'
    if (result === 'recorded') server.bills.set(event, content)
    return answer({ result, billId: 1, checks: 0 })
  } finally { now-- }
}
/** As the browser has it: one at a time, and the next one when that is over. */
function madeLocks() {
  const waiting: (() => void)[] = []
  let isHeld = false
  return { request: (_: string, { signal }: { signal: AbortSignal }, act: () => Promise<void>) => new Promise<void>((done, no) => {
    const go = () => { isHeld = true; void act().then(() => { isHeld = false; done(); waiting.shift()?.() }) }
    signal.addEventListener('abort', () => { const at = waiting.indexOf(go); if (at >= 0) { waiting.splice(at, 1); no(signal.reason as Error) } })
    if (isHeld) waiting.push(go); else go()
  }) }
}

let [last, stops] = [0, [] as (() => void)[]]
beforeEach(() => {
  last++
  localStorage.clear()
  server = { bills: new Map(), asked: [], most: 0 }
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => (url.startsWith('/api/bills?') ? take(url, init) : down()))
  Object.defineProperty(navigator, 'locks', { value: madeLocks(), configurable: true })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
})
afterEach(() => { for (const stop of stops.splice(0)) stop(); vi.useRealTimers(); vi.unstubAllGlobals() })

const set = ({ sellable = 1000, ...more }: { sellable?: number } = {}) => ({ ...here, epoch: 'a', position: 5, serverTime: noon, products: [product], productCount: 1, lotCount: 1, shop: file.bill.shop,
  lots: [{ id: 2, productId: 2, expiresOn: '2099-12-31', sellable, quarantined: 0, toDestroy: 0 }], settings: { drugBulkPrice: true, drugItemDiscount: true, drugBillDiscount: true, needsShift: false }, ...more })
function tab() {
  const opened = openStore({ name: `send${last}` })
  const [sale, bills, series] = [saleStore(opened), billStore(opened), seriesStore(opened)]
  stops.push(() => opened.db.close())
  const pull = async (more = {}) => expect(await sale.take(set(more), (await sale.asking()) as Asked)).toEqual({ is: 'saved' })
  const number = async (its = 'A', who = here) => { const me = { shopId: who.shopId, code: its.charAt(0) }; expect(await series.take({ ...who, series: its, isLast: true }, (await series.asking(me)) as AskedSeries, me)).toMatchObject({ is: 'taken' }) }
  async function sell(n: number) {
    const its = await sale.read({ shopId: here.shopId })
    if (its.is !== 'ready') throw new Error(its.is)
    const around = { ...onDay(its, '2026-12-01'), at: noon, person: { id: 1, seesCost: false, ceiling: 0, sellerPinAt: noon }, isShiftOpen: true, staff: [], onDuty: [], posts: [], isOnCredit: false }
    const { cart } = addProduct(newCart(uuid(n), around), around, 2, 2, n)
    const checked = checkCart(cart, around)
    expect(await bills.sell({ set: its, code: 'A', around, checked, tendered: 1200 * n })).toMatchObject({ is: 'sold' })
  }
  const queue = async () => { const its = await bills.queue(); if ('is' in its) throw new Error(its.is); return its }
  const start = () => { const stop = keepSending({ opened: openStore({ name: `send${last}` }) }); stops.push(stop); return stop }
  const states = async () => ((await opened.db.table('bills').toArray()) as { state: string }[]).map((b) => b.state)
  const left = async () => { const its = await sale.read({ shopId: here.shopId }); return its.is === 'ready' ? its.lots[0]!.sellable : null }
  const shows = (want: Partial<Queue>) => until(async () => expect(await queue()).toMatchObject(want))
  return { db: opened.db, sale, bills, series, pull, number, sell, queue, start, states, left, shows }
}
async function ready() { const page = tab(); await page.pull(); await page.number(); return page }
/** The next try, however long it waits. Not longer, as the store does not wait for ever either. */
const later = async () => { vi.runOnlyPendingTimers(); await settled() }

test('OFF-01/S144 OFF-01/S145 bills go by themselves in their order, as they were kept, and one whose answer was lost is there once', async () => {
  const page = await ready()
  for (const n of [1, 2]) await page.sell(n)
  let isLost = true
  server.says = (event) => { if (event !== uuid(1) || !isLost) return undefined; isLost = false; server.bills.set(event, { total: 1200 }); return down() }
  page.start()
  await page.shows({ waiting: 2, because: 'no_answer', needsPeople: false })
  await page.sell(3) // while it waits, and no sale waits for it
  await later()
  await page.shows({ waiting: 0, because: null, needsPeople: false })
  await page.sell(4)
  await until(() => expect(has()).toHaveLength(4))
  expect(server.asked).toEqual([1, 1, 2, 3, 4].map((n) => ({ event: uuid(n), seq: String(n), series: 'A' })))
  expect(server.bills.get(uuid(2))).toEqual(((await page.db.table('bills').get(uuid(2))) as { content: object }).content)
})
test.each([['kept', () => answer({ result: 'kept', billId: null, checks: 1 })], ['other', () => answer({ result: 'other', billId: 1, checks: 1 })], ['not_kept', () => answer({ code: 'bill_not_kept' }, 409)]] as const)('OFF-01/S146 a bill that the server does not take (%s) stays, is not taken for sent, and the next ones go', async (why, says) => {
  const page = await ready()
  for (const n of [1, 2]) await page.sell(n)
  server.says = (event) => (event === uuid(1) ? Promise.resolve(says()) : undefined)
  const stop = page.start()
  await page.shows({ waiting: 0, stuck: [{ no: 'RX-2569-12-A-000001', why, isSeen: false }], needsPeople: true })
  await page.sell(3)
  await until(() => expect(has()).toEqual([uuid(2), uuid(3)]))
  await later()
  expect([events().filter((e) => e === uuid(1)).length, (await page.states())[0]]).toEqual([1, 'stuck'])
  stop()
  server.says = undefined
  page.start() // people may have looked at what waited there
  await settled()
  expect(has().includes(uuid(1))).toBe(why === 'not_kept')
})
const broken = async () => answer({}, 500)
/** Until nothing is left that waits, or it takes too many tries. */
async function through(page: ReturnType<typeof tab>, most: number) {
  for (let n = 0; n < most && (await page.queue()).waiting; n++) await later()
}
test('OFF-01/S147 a bill that fails each time is set apart after three tries, once the server took another one', async () => {
  const page = await ready()
  for (const n of [1, 2, 3]) await page.sell(n)
  server.says = (event) => (event === uuid(1) ? broken() : undefined)
  page.start()
  await page.shows({ because: 'server_error' })
  await later()
  expect([events(), await page.queue()]).toMatchObject([[1, 1].map(uuid), { waiting: 3, stuck: [], because: 'server_error', needsPeople: false }])
  await later()
  await page.shows({ waiting: 0, stuck: [{ no: 'RX-2569-12-A-000001', why: 'server_error', isSeen: false }], needsPeople: true })
  expect([events(), has()]).toEqual([[1, 1, 1, 2, 1, 3].map(uuid), [2, 3].map(uuid)])
})
test.each([[[1, 2]], [[1, 3]], [[1, 2, 3, 4]], [[2, 4, 6]], [[1, 2, 3, 5, 6]], [[6]]])('OFF-01/S147 however many bills fail each time and wherever they are (%j of 6), all others are sent and each of those is told once', async (bad) => {
  const page = await ready()
  for (let n = 1; n <= 6; n++) await page.sell(n)
  server.says = (event) => (bad.map(uuid).includes(event) ? (event === uuid(bad[0]!) ? broken() : down()) : undefined)
  page.start()
  await until(() => expect(events().length).toBeGreaterThan(0))
  await settled()
  await through(page, 30)
  expect([has().toSorted(), (await page.queue()).stuck.map((b) => b.no.slice(-1))]).toEqual([[1, 2, 3, 4, 5, 6].filter((n) => !bad.includes(n)).map(uuid), bad.map(String)])
  const { length } = events()
  await page.sell(7)
  await until(() => expect(has()).toContain(uuid(7)))
  await later()
  expect(events().slice(length)).toEqual([uuid(7)]) // none of the bad ones again
})
test('OFF-01/S147 also when the server fails from now on with one that it took before', async () => {
  const page = await ready()
  await page.sell(1)
  page.start()
  await page.shows({ waiting: 0 })
  server.says = (event) => ([1, 2, 3].map(uuid).includes(event) ? broken() : undefined)
  for (const n of [2, 3, 4]) await page.sell(n)
  await settled()
  await through(page, 30)
  expect([has(), (await page.queue()).stuck.map((b) => b.no.slice(-1))]).toEqual([[1, 4].map(uuid), ['2', '3']])
})
test('OFF-01/S147 while the server is down it is asked twice at most each time, no bill is set apart, and then all go in their order', async () => {
  const page = await ready()
  for (let n = 1; n <= 6; n++) await page.sell(n)
  server.says = (event) => (event === uuid(1) ? undefined : broken())
  page.start()
  await until(() => expect(has()).toEqual([uuid(1)])) // and then it went away
  await settled()
  server.says = broken
  for (let n = 0; n < 15; n++) {
    const { length } = events()
    await later()
    expect(events().length - length).toBeLessThanOrEqual(2)
  }
  expect(await page.queue()).toMatchObject({ waiting: 5, stuck: [], needsPeople: false })
  server = { ...server, asked: [], says: undefined }
  await later()
  await page.shows({ waiting: 0, stuck: [] })
  expect(events()).toEqual([2, 3, 4, 5, 6].map(uuid))
})
test('OFF-01/S148 without a right answer nothing is sent for good, it tries again later and later, and nobody is told', async () => {
  const page = await ready()
  await page.sell(1)
  const says = [down, async () => new Response('<html>'), async () => new Response('<html>', { status: 409 }), async () => answer({}, 503), async () => answer({ code: 'signed_out' }, 401), async () => answer({ result: 'new' }), down, down]
  server.says = () => says[events().length - 1]?.()
  page.start()
  for (const [i, wait] of [5, 10, 20, 40, 80, 160, 300, 300].entries()) {
    await until(() => expect(events()).toHaveLength(i + 1))
    await settled()
    expect([await page.states(), (await page.queue()).needsPeople]).toEqual([['waiting'], false])
    vi.advanceTimersByTime(wait * 1000 - 1)
    await settled()
    expect(events()).toHaveLength(i + 1)
    vi.advanceTimersByTime(1)
  }
  await page.shows({ waiting: 0, because: null })
  server.says = down
  await page.sell(2)
  await page.shows({ because: 'no_answer' })
  server.says = undefined
  vi.advanceTimersByTime(first - 1)
  dispatchEvent(new Event('online'))
  await page.shows({ waiting: 0 })
})
test('OFF-01/S148 the net that comes back while the last answer is still waited for counts too', async () => {
  const page = await ready()
  await page.sell(1)
  let fail!: () => void
  server.says = () => new Promise((_, no) => { fail = () => no(new TypeError('net')) })
  page.start()
  await until(() => expect(events()).toHaveLength(1))
  dispatchEvent(new Event('online'))
  server.says = undefined
  fail()
  await page.shows({ waiting: 0 })
})
test('OFF-01/S149 a bill only goes while this browser is surely the device that made it, and it stays until then', async () => {
  const page = await ready()
  await page.sell(1)
  await page.sale.noteOut() // the sign-in screen is there, and the answer to it may be lost
  page.start()
  await settled()
  expect([events(), await page.queue()]).toMatchObject([[], { waiting: 1 }])
  const other = { ...here, deviceId: 8 }
  await page.pull(other)
  await page.number('B', other)
  await settled()
  expect([events(), await page.queue()]).toMatchObject([[], { waiting: 0, elsewhere: 1, needsPeople: true }])
  await page.sale.noteOut()
  await page.pull()
  await until(() => expect(has()).toEqual([uuid(1)]))
})
test('OFF-01/S149 the bills of a device that was revoked stay, are not sent as the new one, and each is told in one place', async () => {
  const page = await ready()
  for (const n of [1, 2, 3, 4]) await page.sell(n)
  await page.bills.mark(here, uuid(3), 'stuck', noon, { why: 'not_kept' })
  await page.bills.mark(here, uuid(4), 'stuck', noon, { why: 'kept' }) // which the server has
  server.says = async () => answer({ code: 'device_revoked' }, 401)
  page.start()
  await page.shows({ waiting: 2, unsent: 3, because: 'revoked', needsPeople: true })
  server.says = undefined
  await page.sale.noteOut()
  const other = { ...here, deviceId: 8 }
  await page.pull(other)
  await page.number('B', other)
  await later()
  expect([events(), await page.queue()]).toMatchObject([[uuid(1)], { waiting: 0, elsewhere: 2, stuck: [{ why: 'not_kept' }, { why: 'kept' }], unsent: 3, because: null }])
})
test('OFF-01/S149 somebody who signs in as another device while bills go stops the ones that are left', async () => {
  const page = await ready()
  for (const n of [1, 2, 3]) await page.sell(n)
  let say!: (its: Response) => void
  server.says = (event) => (event === uuid(2) ? new Promise((done) => { say = done }) : undefined)
  page.start()
  await until(() => expect(events()).toHaveLength(2))
  await page.sale.noteOut()
  say(answer({ result: 'recorded', billId: 2, checks: 0 }))
  await settled()
  expect([events(), await page.states()]).toEqual([[1, 2].map(uuid), ['sent', 'sent', 'waiting']])
})
test('OFF-01/S150 of two tabs only one sends, and when that is closed in the middle the other one goes on', async () => {
  const page = await ready()
  for (const n of [1, 2, 3]) await page.sell(n)
  server.says = (event) => (event === uuid(2) ? new Promise(() => {}) : undefined)
  const [stop] = [page.start(), page.start()]
  await until(() => expect(events()).toHaveLength(2))
  await settled()
  expect(events()).toEqual([1, 2].map(uuid))
  server.says = undefined
  stop()
  await page.shows({ waiting: 0 })
  expect([events(), server.most, has()]).toEqual([[1, 2, 2, 3].map(uuid), 1, [1, 2, 3].map(uuid)])
})

test('OFF-01/S151 when somebody had to sign in and the database is another one, no bill of the old one goes into it or off its lots', async () => {
  const page = await ready()
  for (const n of [1, 2]) await page.sell(n)
  await page.sale.noteOut()
  await page.pull({ epoch: 'new' })
  await page.number('A')
  page.start()
  await settled()
  expect([events(), await page.states(), await page.left()]).toEqual([[], ['waiting', 'waiting'], 1000])
  await page.shows({ waiting: 0, otherServer: 2, needsPeople: true })
  await page.sell(3)
  await until(() => expect(has()).toEqual([uuid(3)]))
  expect(await page.bills.list(here)).toMatchObject({ bills: [{ epoch: 'a' }, { epoch: 'a' }, { epoch: 'new' }] })
})
