// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import pins from '../../../test/cases/sealed-pin.json'
import file from '../../../test/cases/sent-bill.json'
import { settled, until } from '@/ui/testing'
import type { Proof } from './approval'
import { first, keepSending, look, rest, sendBillsOnce } from './bill-send'
import { billStore, type Queue } from './bill-store'
import { addProduct, newCart, setPrescription } from './cart'
import { checkCart } from './cart-check'
import { sealed, type PrescriptionSaid } from './prescription'
import { onDay } from './sale-data'
import { between, forAnswer } from './event-first'
import { keepSendingEvents } from './event-send'
import { keepSaleData } from './sale-pull'
import { saleStore, type Asked } from './sale-store'
import { seriesStore, type AskedSeries } from './series-store'
import { openStore } from './store'
import { unlockStore } from './unlock-store'

// Every name and number is made up.
const day = 86_400_000
const noon = Date.parse('2026-12-01T10:15:00+07:00')
const here = { shopId: 1, deviceId: 7 }
const product = { id: 2, fingerprint: 'made-up', tradeName: 'ของสมมติ', nameTh: null, genericName: null, otherNames: [], strengthText: null, dosageForm: null, cannotSellBecause: [], timesSold: null,
  product: { kind: 'household', needsPharmacist: false, namedLikeDrug: false, isInfantFormula: false, legalClass: null, hasIngredient: false },
  units: [{ id: 2, name: 'ชิ้น', factor: 1, retiredAt: null, barcodes: [], prices: [{ kind: 'retail', minQty: 1, satang: 1200, isTotal: false, isCancelled: false, startsAt: 0 }] }] }
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
const down = async (): Promise<Response> => { throw new TypeError('net') }

/** The server of the shop: it keeps each event once. says: in place of that, for one bill. */
let server: { bills: Map<string, { total: number }>; asked: { event: string; seq: string; series: string | null }[]; most: number; says?: ((event: string) => Promise<Response> | undefined) | undefined; hears?: ((ids: string[]) => Promise<Response>) | undefined; order?: string[]; shifts?: ((ids: string[]) => Promise<Response>) | undefined; isAway?: boolean; me?: (() => Promise<Response>) | undefined; clocks: (string | null)[] }
const events = () => server.asked.map((a) => a.event)
const has = () => [...server.bills.keys()]
let now = 0
async function take(url: string, init: RequestInit) {
  const query = new URL(url, 'http://made.up').searchParams
  const event = query.get('event')!
  server.order?.push(event)
  server.asked.push({ event, seq: query.get('seq')!, series: query.get('series') })
  server.clocks.push(query.get('clock'))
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
/** What happened to the screen, when the test says what becomes of it, and to the shifts. */
async function hear({ body, signal }: RequestInit, says: (ids: string[]) => Promise<Response>) {
  const ids = (JSON.parse(body as string) as { events: string[] }).events.map((text) => (JSON.parse(text) as { eventId: string }).eventId)
  const said = await Promise.race([says(ids), new Promise<never>((_, no) => signal!.addEventListener('abort', () => no(signal!.reason)))])
  server.order?.push(...ids)
  return said
}
/** What happened to the shifts, when that is not what the test is about. */
const took = async ({ body }: RequestInit) => answer({ results: (JSON.parse(body as string) as { events: string[] }).events.map(() => 'ok') })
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
/** Those that the sender waits for. The store has some too, for when it does not answer. */
const timers = new Set<unknown>()
beforeEach(() => {
  last++
  localStorage.clear()
  server = { bills: new Map(), asked: [], most: 0, clocks: [] }
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
    if (server.isAway) return down()
    if (url === '/api/me') return server.me?.() ?? Promise.resolve(answer({ code: 'locked' }, 401))
    if (url === '/api/shift-events') return server.shifts ? hear(init, server.shifts) : took(init)
    return url.startsWith('/api/bills?') ? take(url, init) : url === '/api/device/events' && server.hears ? hear(init, server.hears) : down()
  })
  Object.defineProperty(navigator, 'locks', { value: madeLocks(), configurable: true })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
  timers.clear()
  const { setTimeout: begin, clearTimeout: end } = globalThis
  Object.assign(globalThis, {
    setTimeout: (act: (...its: unknown[]) => void, ms?: number, ...its: unknown[]) => {
      const timer = begin(() => { timers.delete(timer); act(...its) }, ms)
      if (/\/(bill-send|event-first)\.ts/.test(new Error().stack!.split('\n')[2]!)) timers.add(timer) // who called this
      return timer
    },
    clearTimeout: (timer?: ReturnType<typeof begin>) => { timers.delete(timer); end(timer) },
  })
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
  async function sell(n: number, proof?: Proof | null, said?: PrescriptionSaid) {
    const its = await sale.read({ shopId: here.shopId })
    if (its.is !== 'ready') throw new Error(its.is)
    const around = { ...onDay(its, '2026-12-01'), at: noon, person: { id: 1, seesCost: false, ceiling: 0, sellerPinAt: noon }, isShiftOpen: true, staff: [], onDuty: [], posts: [], isOnCredit: false }
    const { cart: bare } = addProduct(newCart(uuid(n), around), around, 2, 2, n)
    const cart = said ? setPrescription(bare, around, await sealed(bare.id, said), [1]).cart : bare
    const checked = checkCart(cart, around)
    expect(await bills.sell({ set: its, code: 'A', around, checked, tendered: 1200 * n, ...(proof && { approvals: [{ seal: checked.checked.seal!, staffId: 2, gates: [15], proof }] }) })).toMatchObject({ is: 'sold' })
  }
  const queue = async () => { const its = await bills.queue(); if ('is' in its) throw new Error(its.is); return its }
  const start = () => { const stop = keepSending({ opened: openStore({ name: `send${last}` }) }); stops.push(stop); return stop }
  const states = async () => ((await opened.db.table('bills').toArray()) as { state: string }[]).map((b) => b.state)
  const left = async () => { const its = await sale.read({ shopId: here.shopId }); return its.is === 'ready' ? its.lots[0]!.sellable : null }
  const shows = (want: Partial<Queue>) => until(async () => expect(await queue()).toMatchObject(want))
  return { db: opened.db, sale, bills, series, pull, number, sell, queue, start, states, left, shows }
}
async function ready() { const page = tab(); await page.pull(); await page.number(); return page }
/** Until the sender has done all that it can and waits for the clock. Its own timer says so: what it kept before that can be read a moment too early,
 *  and to count turns (settled) for each of many waits takes a busy machine longer than a test may take. */
const asleep = () => until(() => expect(timers.size).toBeGreaterThan(0))
const next = async () => { await asleep(); vi.runOnlyPendingTimers() }
/** The next try, however long it waits. Not longer, as the store does not wait for ever either. */
const later = async () => { vi.runOnlyPendingTimers(); await settled() }
/** The time between two tries of what goes before a bill. */
const pause = async () => { await asleep(); vi.advanceTimersByTime(between) }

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
  expect(server.asked).toEqual([1, 1, 2, 3, 4].map((n) => ({ event: uuid(n), seq: String(n + 1), series: 'A' }))) // the first place is of the shift (PAY-03/S41)
  expect(server.bills.get(uuid(2))).toEqual(((await page.db.table('bills').get(uuid(2))) as { content: object }).content)
})
test('BIL-01/S79 a bill that waits here from before there were payments goes as it was kept', async () => {
  const page = await ready()
  await page.sell(1)
  const cash = { amount: 1200, tendered: 1200, change: 0 }
  await page.db.table('bills').update(uuid(1), ({ content }: { content: Record<string, unknown> }) => { delete content.payments; delete content.rounding; content.cash = cash })
  page.start()
  await until(() => expect(has()).toEqual([uuid(1)]))
  expect(server.bills.get(uuid(1))).toMatchObject({ total: 1200, cash })
  expect(server.bills.get(uuid(1))).not.toHaveProperty('payments')
  await page.shows({ waiting: 0, stuck: [], needsPeople: false })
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
/** Whether a bill still waits. If so, the sender waits for the clock by now. */
const isLeft = (page: ReturnType<typeof tab>) => until(async () => { const { waiting } = await page.queue(); if (waiting) expect(timers.size).toBeGreaterThan(0); return waiting > 0 })
/** Until nothing is left that waits, or it takes too many tries. */
async function through(page: ReturnType<typeof tab>, most: number) {
  for (let n = 0; n < most && (await isLeft(page)); n++) vi.runOnlyPendingTimers()
  await settled()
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
/** Moves the clock that nobody can set, and lets it look. */
function resting() {
  const clock = vi.spyOn(performance, 'now')
  let at = 0
  clock.mockImplementation(() => at)
  onTestFinished(() => clock.mockRestore())
  return async (ms: number) => { at += ms; vi.advanceTimersByTime(look); await settled() }
}
test('OFF-01/S157 when the server records no new bill for a while, those that were set apart go by themselves after that, and it is asked now and then only', async () => {
  const pass = resting()
  const page = await ready()
  await page.sell(1)
  page.start()
  await page.shows({ waiting: 0 })
  server.says = (event) => (server.bills.has(event) ? undefined : broken())
  for (const n of [2, 3, 4]) await page.sell(n)
  await settled()
  await through(page, 30)
  const told = (await page.queue()).stuck
  expect(told).toHaveLength(3)
  server.asked = []
  for (let n = 1; n <= 6; n++) {
    await pass(rest - 1)
    expect(events()).toHaveLength(n - 1)
    await pass(1)
    await until(() => expect(events()).toHaveLength(n))
    await settled()
    expect(await page.queue()).toMatchObject({ waiting: 0, stuck: told, because: null })
  }
  expect(events()).toEqual([2, 3, 4, 2, 3, 4].map(uuid)) // each has its turn
  server.says = (event) => (event === uuid(3) ? broken() : undefined)
  await pass(rest)
  await page.shows({ waiting: 0, stuck: [told[1]!] })
  expect(has()).toEqual([1, 2, 4].map(uuid))
})
test.each([['no answer', down, 1], ['an error', broken, 2]] as const)('OFF-01/S157 when the server goes away again (%s) while those that were set apart go, it is not asked for all that are left, and they go the next time', async (_, says, most) => {
  const pass = resting()
  const page = await ready()
  await page.sell(1)
  page.start()
  await page.shows({ waiting: 0 })
  server.says = (event) => (server.bills.has(event) ? undefined : broken())
  for (const n of [2, 3, 4, 5, 6]) await page.sell(n)
  await settled()
  await through(page, 50)
  await page.shows({ waiting: 0 })
  expect((await page.queue()).stuck).toHaveLength(5)
  server.asked = []
  server.says = (event) => (event === uuid(2) ? undefined : says())
  await pass(rest)
  await until(() => expect(has()).toEqual([1, 2].map(uuid)))
  await settled()
  expect(events()).toEqual([2, 3, 4].slice(0, 1 + most).map(uuid))
  server.says = undefined
  await pass(rest)
  await page.shows({ stuck: [] })
  expect(has().toSorted()).toEqual([1, 2, 3, 4, 5, 6].map(uuid))
})
test('OFF-01/S146 a bill that the server refused does not go again by itself, however long it takes', async () => {
  const pass = resting()
  const page = await ready()
  await page.sell(1)
  server.says = async () => answer({ code: 'bill_not_kept' }, 409)
  page.start()
  await page.shows({ stuck: [{ no: 'RX-2569-12-A-000001', why: 'not_kept', isSeen: false }] })
  for (let n = 0; n < 3; n++) await pass(rest)
  await page.sell(2) // also when something else goes
  await until(() => expect(events()).toHaveLength(2))
  await pass(rest)
  expect(events()).toEqual([1, 2].map(uuid))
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
    await next()
    await asleep()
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
test('OFF-01/S212 a proxy that says that the server is away is told as no answer, and the bill goes once the server is there', async () => {
  const page = await ready()
  await page.sell(1)
  server.says = async () => new Response('<html>', { status: 502 })
  page.start()
  await page.shows({ waiting: 1, because: 'no_answer', needsPeople: false })
  server.says = async () => answer({ code: 'database_unavailable' }, 503)
  await later()
  await page.shows({ waiting: 1, because: 'server_error' })
  server.says = undefined
  await later()
  await page.shows({ waiting: 0, because: null })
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
test('OFF-01/S152 after a restore all of them go again, once the series is known, and none is off the lots twice', async () => {
  const page = await ready()
  for (const n of [1, 2]) await page.sell(n)
  page.start()
  await page.shows({ waiting: 0 })
  await page.pull({ sellable: 997, serverTime: noon + 1 })
  expect([await page.states(), await page.left()]).toEqual([['settled', 'settled'], 997])
  // The backup was made between the two, and this browser was signed in then.
  server.bills.delete(uuid(2))
  server.asked = []
  await page.sell(3)
  await until(() => expect(events()).toHaveLength(1))
  server.bills.delete(uuid(3))
  await page.pull({ epoch: 'b', sellable: 999 })
  await settled()
  expect([events(), await page.states(), await page.left(), (await page.queue()).needsPeople]).toEqual([[uuid(3)], ['again', 'again', 'waiting'], 996, false])
  await page.number('A')
  await until(() => expect(has()).toEqual([1, 2, 3].map(uuid)))
  await page.shows({ waiting: 0, otherServer: 0 })
  expect([await page.states(), await page.left()]).toEqual([['settled', 'sent', 'sent'], 994])
  await page.pull({ epoch: 'b', sellable: 994 })
  expect([await page.states(), await page.left()]).toEqual([['settled', 'settled', 'settled'], 994])
})
test('OFF-01/S152 what the server said before the restore does not count after it', async () => {
  const page = await ready()
  await page.sell(1)
  await page.bills.mark(here, uuid(1), 'stuck', noon, { why: 'kept' })
  const bill = { ...(await page.db.table('bills').get(uuid(1))) } as Queue['ready'][number]
  await page.pull({ epoch: 'b' })
  expect([await page.bills.mark(here, uuid(1), 'sent', noon, { epoch: bill.epoch }), await page.bills.isNext(bill), await page.states()]).toEqual([{ is: 'refused', because: 'other_server' }, false, ['waiting']])
  expect((await page.queue()).stuck).toEqual([])
})
test('OFF-01/S152 a bill that the server could not record is told again after a restore, also when somebody said that they know', async () => {
  const page = await ready()
  await page.sell(1)
  server.says = async () => answer({ result: 'kept', billId: null, checks: 1 })
  page.start()
  await page.shows({ stuck: [{ no: 'RX-2569-12-A-000001', why: 'kept', isSeen: false }] })
  await page.bills.see()
  await page.shows({ stuck: [{ no: 'RX-2569-12-A-000001', why: 'kept', isSeen: true }], needsPeople: false })
  await page.pull({ epoch: 'b' })
  await page.shows({ stuck: [], needsPeople: false })
  await page.number('A')
  await page.shows({ stuck: [{ no: 'RX-2569-12-A-000001', why: 'kept', isSeen: false }], needsPeople: true })
  expect(events()).toEqual([1, 1].map(uuid))
})
test('OFF-01/S152 a bill that goes after a restore and whose answer is lost stays off the lots until a set that knows it', async () => {
  const page = await ready()
  await page.sell(1)
  page.start()
  await page.shows({ waiting: 0 })
  await page.pull({ sellable: 999, serverTime: noon + 1 })
  server.bills.clear()
  let isLost = false
  server.says = (event) => { if (isLost) return undefined; isLost = true; server.bills.set(event, { total: 1200 }); return down() }
  await page.pull({ epoch: 'b', sellable: 1000 })
  await page.number('A')
  await page.shows({ because: 'no_answer' })
  await later()
  await page.shows({ waiting: 0 })
  expect([await page.states(), await page.left()]).toEqual([['sent'], 999])
  await page.pull({ epoch: 'b', sellable: 999 })
  expect([await page.states(), await page.left()]).toEqual([['settled'], 999])
})
test('OFF-01/S152 when two tabs send the same bill after a restore, it is off the lots at once, whichever of them the server hears first', async () => {
  Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true }) // as without HTTPS
  const page = await ready()
  await page.sell(1)
  const stop = page.start()
  await page.shows({ waiting: 0 })
  await page.pull({ sellable: 999, serverTime: noon + 1 })
  stop()
  server.bills.clear()
  const say: ((its: Response) => void)[] = []
  server.says = () => new Promise((done) => say.push(done))
  await page.pull({ epoch: 'b', sellable: 1000 })
  await page.number('A')
  for (const _ of [1, 2]) page.start()
  await until(() => expect(say).toHaveLength(2))
  say[0]!(answer({ result: 'same', billId: 1, checks: 0 }))
  await until(async () => expect(await page.states()).toEqual(['sent']))
  say[1]!(answer({ result: 'recorded', billId: 1, checks: 0 }))
  await settled()
  expect([await page.states(), await page.left()]).toEqual([['sent'], 999])
  await page.pull({ epoch: 'b', sellable: 999 })
  expect([await page.states(), await page.left()]).toEqual([['settled'], 999])
})
test('OFF-01/S152 also when the browser was closed before the answer', async () => {
  const page = await ready()
  await page.sell(1)
  let stop = page.start()
  await page.shows({ waiting: 0 })
  await page.pull({ sellable: 999, serverTime: noon + 1 })
  server.bills.clear()
  server.says = (event) => { server.bills.set(event, { total: 1200 }); return new Promise(() => {}) }
  await page.pull({ epoch: 'b', sellable: 1000 })
  await page.number('A')
  await until(() => expect(has()).toEqual([uuid(1)]))
  stop()
  server.says = undefined
  stop = page.start()
  await page.shows({ waiting: 0 })
  expect([await page.states(), await page.left()]).toEqual([['sent'], 999])
})
test('OFF-01/S152 also when the server was restored before this device knows it: the bill that it is asked with is recorded there once, and is off the lots once', async () => {
  const page = await ready()
  await page.sell(1)
  page.start()
  await page.shows({ waiting: 0 })
  await page.pull({ sellable: 999, serverTime: noon + 1 })
  server.bills.clear()
  server.says = (event) => (event === uuid(2) ? broken() : undefined)
  await page.sell(2)
  await page.shows({ because: 'server_error' })
  await through(page, 10)
  await page.shows({ waiting: 0, stuck: [{ no: 'RX-2569-12-A-000002', why: 'server_error', isSeen: false }] })
  expect([has(), await page.states()]).toEqual([[uuid(1)], ['sent', 'stuck']])
  server.says = undefined
  await page.pull({ epoch: 'b', sellable: 1000 }) // it was asked for before
  expect(await page.left()).toBe(997)
  await page.number('A')
  await until(() => expect(has()).toEqual([1, 2].map(uuid)))
  await page.shows({ waiting: 0, stuck: [] })
  expect([await page.states(), await page.left()]).toEqual([['sent', 'sent'], 997])
})
test('OFF-01/S153 fifty bills while the server is down, with the browser closed in between, are all there once and with the right money', async () => {
  let page = await ready()
  server.says = down
  let stop = page.start()
  for (let n = 1; n <= 50; n++) {
    await page.sell(n)
    if (n !== 20) continue
    stop()
    page.db.close()
    page = tab()
    stop = page.start()
  }
  await page.shows({ waiting: 50, because: 'no_answer' })
  let isLost = false
  server.says = (event) => { if (event !== uuid(30) || isLost) return undefined; isLost = true; server.bills.set(event, { total: 36_000 }); return down() }
  await later()
  await page.shows({ waiting: 21 })
  await settled()
  await later()
  await page.shows({ waiting: 0 })
  expect(has()).toEqual(Array.from({ length: 50 }, (_, i) => uuid(i + 1)))
  expect([...server.bills.values()].reduce((sum, { total }) => sum + total, 0)).toBe(1200 * 1275)
})
test('OFF-01/S154 once a bill was sent the set is asked for again, not more than once a minute, and it is off the lots once', async () => {
  const page = await ready()
  let asks = 0
  // The server had the bill already when it was asked first, and this device does not know that yet.
  const its = () => ({ ...here, epoch: 'a', position: 6 + asks, serverTime: new Date(noon).toISOString(), products: [{ ...product, units: product.units.map((u) => ({ ...u, prices: [{ ...u.prices[0]!, startsAt: new Date(0).toISOString() }] })) }], productCount: 1, lotCount: 1, shop: file.bill.shop,
    lots: [{ id: 2, productId: 2, expiresOn: '2099-12-31', sellable: 999, quarantined: 0, toDestroy: 0 }], settings: { drugBulkPrice: true, drugItemDiscount: true, drugBillDiscount: true, needsShift: false } })
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
    if (url.startsWith('/api/bills?')) return take(url, init)
    if (url === '/api/shift-events') return took(init)
    if (url === '/api/sale-set/changes') return Promise.resolve(answer({}, 422))
    return url === '/api/sale-set' ? (asks++, Promise.resolve(answer(its()))) : down()
  })
  await page.sell(1)
  const opened = openStore({ name: `send${last}` })
  stops.push(() => opened.db.close(), keepSaleData({ store: saleStore(opened), shopId: 1, tell: () => {} }))
  await until(async () => expect([asks, await page.left()]).toEqual([1, 998]))
  page.start()
  await until(async () => expect(await page.states()).toEqual(['sent']))
  await settled()
  expect([asks, await page.left()]).toEqual([1, 998])
  vi.advanceTimersByTime(60_000)
  await until(async () => expect([asks, await page.left(), await page.states()]).toEqual([2, 999, ['settled']]))
  vi.advanceTimersByTime(120_000)
  await settled()
  expect(asks).toBe(2)
})
test.each([['server was behind', [-400, 0], [1, 1]], ['server is ahead', [0, 0], [400, 1]], ['device was behind', [0, -400], [1, 1]], ['device is ahead', [0, 0], [1, 400]]] as const)('OFF-01/S155 while the clock of the %s no bill that was sent is deleted, and it goes once both say that 30 days are over', async (_, begins, then) => {
  const page = await ready()
  const clock = vi.spyOn(Date, 'now')
  onTestFinished(() => clock.mockRestore())
  let n = 0
  /** Another bill is sent, at this day by the server and by this device. Gives whether the first one is kept. */
  async function on([byServer, byDevice]: readonly [number, number]) {
    clock.mockReturnValue(noon + byDevice * day)
    await page.pull({ serverTime: noon + byServer * day })
    await page.sell(++n)
    await page.shows({ waiting: 0 })
    await page.pull({ serverTime: noon + byServer * day })
    return has().length === n && !!(await page.db.table('bills').get(uuid(1)))
  }
  page.start()
  expect([await on(begins), await on(then), await on([29, 29]), await on([40, 40])]).toEqual([true, true, true, false])
})
/** The first bill was sent and is off the lots, and then the clock of the server goes 400 days ahead. */
async function ahead() {
  const page = await ready()
  await page.sell(1)
  page.start()
  await page.shows({ waiting: 0 })
  await page.pull({ serverTime: noon + 1 })
  expect(await page.states()).toEqual(['settled'])
  await page.pull({ serverTime: noon + 400 * day })
  return page
}
test('OFF-01/S155 the clock of the server alone deletes no bill either when another one is set apart', async () => {
  const page = await ahead()
  server.says = (event) => (event === uuid(2) ? broken() : undefined)
  await page.sell(2)
  await settled()
  await through(page, 10)
  await page.shows({ stuck: [{ no: 'RX-2569-12-A-000002', why: 'server_error', isSeen: false }] })
  expect(await page.states()).toEqual(['settled', 'stuck'])
})
test('OFF-01/S155 nor when the server turns out to have been restored', async () => {
  const page = await ahead()
  await page.sell(2)
  await page.shows({ waiting: 0 })
  await page.pull({ serverTime: noon + 400 * day })
  server.bills.clear() // so it records the second one anew when it is asked with that
  server.says = (event) => (event === uuid(3) ? broken() : undefined)
  await page.sell(3)
  await settled()
  await through(page, 10)
  await until(() => expect(has()).toEqual([uuid(2)]))
  await settled()
  expect((await page.states())[0]).toBe('settled')
})
test('OFF-01/S155 a bill of another database stays however long ago it was sent, as nobody knows whether the server of now has it', async () => {
  const page = await ready()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(noon)
  onTestFinished(() => clock.mockRestore())
  await page.sell(1)
  page.start()
  await page.shows({ waiting: 0 })
  await page.pull({ serverTime: noon + 1 })
  await page.sale.noteOut()
  // The answer to one that was on its way comes while nobody knows which server it is.
  clock.mockReturnValue(noon + 40 * day)
  await page.bills.mark(here, uuid(1), 'sent', noon + 40 * day)
  expect(await page.states()).toEqual(['settled'])
  await page.pull({ epoch: 'b', serverTime: noon + 40 * day })
  await page.number('A')
  await page.sell(2)
  await until(() => expect(has()).toEqual([1, 2].map(uuid)))
  await page.shows({ waiting: 0, otherServer: 1 })
  expect(await page.states()).toEqual(['settled', 'sent'])
})

/** What a server says of itself and of this device. */
const its = { installation: 'one', deviceAddedAt: 100 }
async function known() { const page = tab(); await page.pull(its); await page.number(); return page }
test('OFF-01/S159 after a restore all bills go again also when somebody had to sign in, and also when it was restored twice', async () => {
  const page = await known()
  for (const n of [1, 2]) await page.sell(n)
  page.start()
  await page.shows({ waiting: 0 })
  await page.pull({ ...its, sellable: 997, serverTime: noon + 1 })
  server.says = down
  for (const n of [3, 4]) await page.sell(n)
  await page.shows({ because: 'no_answer' })
  // Only the first one is in the backup.
  server.bills.delete(uuid(2))
  server.says = undefined
  server.asked = []
  for (const epoch of ['b', 'c']) {
    await page.sale.noteOut()
    await page.pull({ ...its, epoch, sellable: 999 })
  }
  await later()
  expect([events(), await page.states(), await page.left()]).toEqual([[], ['again', 'again', 'waiting', 'waiting'], 992])
  await page.shows({ waiting: 4, otherServer: 0, left: { all: 0, unsent: 0 }, needsPeople: false })
  await page.number()
  await later()
  await page.shows({ waiting: 0, needsPeople: false })
  expect([events(), has(), await page.left()]).toEqual([[1, 2, 3, 4].map(uuid), [1, 2, 3, 4].map(uuid), 990])
  await page.pull({ ...its, epoch: 'c', sellable: 990 })
  expect([await page.states(), await page.left()]).toEqual([['settled', 'settled', 'settled', 'settled'], 990])
})
test('OFF-01/S167 a bill tells each time which data it was sold with, also after more of it came and the server was restored twice', async () => {
  const page = await known()
  await page.sell(1)
  await page.pull({ ...its, serverTime: noon + 1 })
  for (const n of [2, 3]) await page.sell(n)
  await page.db.table('bills').update(uuid(3), (b: { soldWith?: object }) => { delete b.soldWith }) // from before that was kept
  const said: string[] = []
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
    if (url === '/api/shift-events') return took(init)
    const query = new URL(url, 'http://made.up').searchParams
    said.push(`${query.get('seq')} ${query.get('epoch')} ${query.get('setAt')}`)
    return take(url, init)
  })
  const all = ['2 a 2026-12-01T03:15:00.000Z', '3 a 2026-12-01T03:15:00.001Z', '4 null null']
  page.start()
  await page.shows({ waiting: 0 })
  expect(said).toEqual(all)
  for (const epoch of ['b', 'c']) await page.pull({ ...its, epoch, serverTime: noon + day })
  said.length = 0
  await page.number()
  await page.shows({ waiting: 0 })
  expect(said).toEqual(all)
  expect(server.bills.get(uuid(1))).not.toHaveProperty('soldWith')
})
test.each([true, false])('OFF-01/S160 no bill goes to another installation with the same shop and device, it is told once, and nothing waits for it (signed in anew: %s)', async (isNew) => {
  const page = await known()
  await page.sell(1)
  const stop = page.start()
  await page.shows({ waiting: 0 })
  stop()
  for (const n of [2, 3]) await page.sell(n)
  if (isNew) await page.sale.noteOut()
  await page.pull({ installation: 'two', deviceAddedAt: 100, epoch: 'new' })
  await page.number()
  page.start()
  await settled()
  expect([events(), await page.left()]).toEqual([[uuid(1)], 1000])
  await page.shows({ waiting: 0, otherServer: 0, elsewhere: 0, left: { all: 3, unsent: 2 }, unsent: 2, needsPeople: true })
  await page.sell(4)
  await until(() => expect(has()).toEqual([1, 4].map(uuid)))
  await page.bills.seeLeft()
  await page.sell(5)
  await page.shows({ waiting: 0 })
  expect([await tab().queue(), await page.states()]).toMatchObject([{ left: { all: 0, unsent: 0 }, otherServer: 0, unsent: 0, needsPeople: false }, ['sent', 'waiting', 'waiting', 'sent', 'sent']])
  // Back at the first one.
  await page.sale.noteOut()
  await page.pull(its)
  await page.number()
  await until(() => expect(has()).toEqual([1, 4, 5, 2, 3].map(uuid)))
  await page.shows({ waiting: 0, left: { all: 2, unsent: 0 } })
})
test('OFF-01/S160 only bills that came after somebody was told are told again', async () => {
  const page = await known()
  for (const n of [1, 2]) await page.sell(n)
  const two = { installation: 'two', deviceAddedAt: 100, epoch: 'new' }
  const go = async (where: object) => { await page.sale.noteOut(); await page.pull(where) }
  await go(two)
  expect(await page.queue()).toMatchObject({ left: { all: 2, unsent: 2 }, unsent: 2 })
  await page.bills.seeLeft()
  expect(await page.queue()).toMatchObject({ left: { all: 0, unsent: 0 }, unsent: 0, needsPeople: false })
  await go(its)
  expect(await page.queue()).toMatchObject({ waiting: 2, unsent: 2 }) // of this server again, so they count
  await page.sell(3)
  await go(two)
  expect(await page.queue()).toMatchObject({ left: { all: 1, unsent: 1 }, unsent: 1, needsPeople: true })
})
test('OFF-01/S165 after somebody had to sign in nothing is sold before a set says which server it is, and without that all goes on', async () => {
  const page = await known()
  await page.sell(1) // no server answers here, as nothing is sent
  await page.sale.noteOut()
  await expect(page.sell(2)).rejects.toThrow("to match object { is: 'sold' }")
  expect(await page.states()).toEqual(['waiting'])
  await page.pull({ installation: 'two', deviceAddedAt: 100, epoch: 'new' })
  await page.number()
  await page.sell(2)
  page.start()
  await until(() => expect(has()).toEqual([uuid(2)]))
  await page.shows({ waiting: 0, left: { all: 1, unsent: 1 } })
  expect(await page.db.table('bills').get(uuid(2))).toMatchObject({ no: 'RX-2569-12-A-000002' }) // none was used up
})
test('OFF-01/S166 what another device sent before a restore is told until somebody knows, apart from what it did not send', async () => {
  const page = await known()
  const stop = page.start()
  for (const n of [1, 2]) await page.sell(n)
  await page.shows({ waiting: 0 })
  stop()
  await page.pull({ ...its, serverTime: noon + 1 })
  await page.sell(3)
  const other = { ...here, deviceId: 8 }
  for (const epoch of ['b', 'c']) { // and once more after another restore
    await page.sale.noteOut()
    await page.pull({ ...its, ...other, epoch })
    expect(await page.queue()).toMatchObject({ elsewhere: 1, sentElsewhere: 2, unsent: 3, needsPeople: true })
    await page.bills.seeSent()
    expect([await page.queue(), await page.states()]).toMatchObject([{ elsewhere: 1, sentElsewhere: 0, unsent: 1 }, ['again', 'again', 'waiting']])
  }
})
test('OFF-01/S161 what another installation had goes when both clocks say that 30 days are over, and never what it did not have', async () => {
  const page = await known()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(noon)
  onTestFinished(() => clock.mockRestore())
  for (const n of [1, 2, 3, 4, 5]) await page.sell(n)
  for (const n of [1, 3]) await page.bills.mark(here, uuid(n), 'sent', noon)
  await page.bills.mark(here, uuid(4), 'stuck', noon, { why: 'kept' })
  let n = 5
  page.start()
  /** Another bill is sent, at this day by the server and by this device. Gives which of the first five are left. */
  async function on(byServer: number, byDevice: number) {
    clock.mockReturnValue(noon + byDevice * day)
    await page.sale.noteOut()
    await page.pull({ installation: 'two', deviceAddedAt: 100, epoch: 'new', serverTime: noon + byServer * day })
    await page.number()
    await page.sell(++n)
    await until(() => expect(has()).toContain(uuid(n)))
    await page.shows({ waiting: 0 })
    return ((await page.db.table('bills').toCollection().primaryKeys()) as string[]).filter((id) => id <= uuid(5)).map((id) => Number(id.slice(-2)))
  }
  expect([await on(29, 29), await on(400, 29), await on(29, 400), await on(400, 400)]).toEqual([[1, 2, 3, 4, 5], [1, 2, 3, 4, 5], [1, 2, 3, 4, 5], [2, 4, 5]])
})
test.each([['restored', { ...its, epoch: 'b' }, 2, 0], ['installed anew', { installation: 'two', deviceAddedAt: 100, epoch: 'b' }, 0, 2]] as const)('OFF-01/S162 bills from before there was a number get it from their server, and then it counts for them (%s)', async (_, then, sent, left) => {
  const page = await ready()
  for (const n of [1, 2]) await page.sell(n)
  await page.db.table('bills').update(uuid(1), (b: { epoch?: string }) => { delete b.epoch })
  await page.sale.noteOut()
  await page.pull(its) // the program was brought up to date
  await page.sale.noteOut()
  await page.pull(then)
  await page.number()
  page.start()
  await settled()
  expect([has(), await page.queue(), await page.states()]).toMatchObject([[1, 2].slice(0, sent).map(uuid), { waiting: 0, otherServer: 0, left: { all: left } }, left ? ['waiting', 'waiting'] : ['sent', 'sent']])
})
test('OFF-01/S162 bills from before there was a number stay and are told when the server is another one already', async () => {
  const page = await ready()
  for (const n of [1, 2]) await page.sell(n)
  await page.sale.noteOut()
  await page.pull({ ...its, epoch: 'b' })
  await page.number()
  page.start()
  await settled()
  expect([events(), await page.queue(), await page.states()]).toMatchObject([[], { otherServer: 2, left: { all: 0 }, needsPeople: true }, ['waiting', 'waiting']])
})
test.each([['another device', { deviceId: 8 }, 'B'], ['a new device with its number and its code', {}, 'A']] as const)('OFF-01/S163 after a restore the bills of a device do not go as %s, are told, and go once it is back', async (_, who, code) => {
  const page = await known()
  for (const n of [1, 2]) await page.sell(n)
  await page.sale.noteOut()
  await page.pull({ ...its, epoch: 'b', ...who, deviceAddedAt: 200 })
  await page.number(code, { ...here, ...who })
  page.start()
  await settled()
  expect([events(), await page.states()]).toEqual([[], ['waiting', 'waiting']])
  await page.shows({ waiting: 0, elsewhere: 2, otherServer: 0, unsent: 2, needsPeople: true })
  if (code === 'A') {
    await page.sell(3)
    await until(() => expect(has()).toEqual([uuid(3)]))
  }
  await page.sale.noteOut()
  await page.pull({ ...its, epoch: 'b' })
  await page.number()
  await until(() => expect(has().toSorted()).toEqual((code === 'A' ? [1, 2, 3] : [1, 2]).map(uuid)))
  await page.shows({ waiting: 0, elsewhere: 0, needsPeople: false })
})

/** The server is there, and hears of nothing by itself: event-send.ts waits for its next turn. */
async function withApprover() {
  const page = await ready()
  const store = unlockStore(openStore({ name: `send${last}` }))
  const { salt, value, pin } = pins.checks.find((c) => c.fits)!
  const person = { id: 2, name: 'คนสมมติ', roles: [{ role: 'owner', validUntil: null }], rights: [], idleSeconds: 120, pinCheck: { salt, value } }
  expect(await store.take({ deviceId: here.deviceId, issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + day).toISOString(), key: pins.key, people: [person] }, (await store.asking()) as Parameters<typeof store.take>[1])).toBe('kept')
  const approve = async () => { const is = await store.approve(2, pin, { content: 'เนื้อหาสมมติ', at: noon }); if (is.is !== 'approved') throw new Error(is.is); return is.proof }
  /** Gives the event of the approval. */
  const sellApproved = async (n: number) => { const proof = await approve(); await page.sell(n, proof); return proof.event }
  server.order = []
  const kept = async (n: number) => ((await page.db.table('bills').get(uuid(n))) as { content: object }).content
  return { ...page, approve, sellApproved, kept, seals: async () => (await page.db.table('events').toArray()).filter((e: { text?: string }) => e.text).length }
}
const all = (is: string) => async (ids: string[]) => answer({ results: ids.map(() => is) })
/** Its time is that of the test. */
const madeTimeouts = () => { const spy = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => { const late = new AbortController(); setTimeout(() => late.abort(), ms); return late.signal }); onTestFinished(() => spy.mockRestore()) }

test('OFF-01/S286 a bill from before there were approvals goes byte for byte as it was kept, and waits for nothing', async () => {
  const page = await withApprover()
  await page.sellApproved(1)
  await page.db.table('bills').update(uuid(1), ({ content }: { content: Record<string, unknown> }) => { delete content.approvals })
  const before = JSON.stringify(await page.kept(1))
  server.hears = () => new Promise(() => {})
  page.start()
  await until(() => expect(has()).toEqual([uuid(1)]))
  expect([JSON.stringify(server.bills.get(uuid(1))), before.includes('approvals'), server.order]).toEqual([before, false, [uuid(1)]])
})
test('BIL-01/S273 a reason goes with its bill each time that it is tried, and a bill without one is byte for byte as it was kept', async () => {
  const page = await withApprover()
  for (const n of [1, 2]) await page.sell(n)
  const reasons = [{ event: uuid(9), gates: [6], code: null, text: 'เหตุผลสมมติ' }]
  await page.db.table('bills').update(uuid(1), { reasons })
  const [withReasons, without] = [JSON.stringify({ ...(await page.kept(1)), reasons }), JSON.stringify(await page.kept(2))]
  const bodies: string[] = []
  const fetched = globalThis.fetch
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => { if (url.startsWith('/api/bills?')) bodies.push(await (init.body as Blob).text()); return fetched(url, init) })
  server.says = down
  page.start()
  await until(() => expect(bodies).toHaveLength(1))
  await asleep()
  expect(await page.db.table('bills').get(uuid(1))).toMatchObject({ state: 'waiting', reasons })
  server.says = undefined
  await until(async () => { await later(); expect(await page.states()).toEqual(['sent', 'sent']) })
  expect(bodies).toEqual([withReasons, withReasons, without])
  expect((await page.db.table('bills').get(uuid(1))) as object).not.toHaveProperty('reasons')
})
test('OFF-01/S287 what was approved is on the server before its bill, also when only the bill has its turn, and is not sent twice', async () => {
  const page = await withApprover()
  const event = await page.sellApproved(1)
  server.says = down
  page.start()
  await until(async () => { await later(); expect(events()).toHaveLength(1) })
  ;[server.says, server.hears, server.order] = [undefined, all('ok'), []]
  await later()
  await until(() => expect(server.order).toEqual([event, uuid(1)]))
  expect([await page.seals(), server.bills.get(uuid(1))]).toEqual([0, await page.kept(1)])
  // The server is busy, and once more it is not.
  let isBusy = true
  server.hears = (ids) => { const is = isBusy; isBusy = false; return is ? Promise.resolve(answer({ code: 'busy' }, 503)) : all('later')(ids) }
  const second = await page.sellApproved(2)
  await until(async () => { await later(); expect(server.order!.slice(2)).toEqual([second, second, uuid(2)]) })
})
test('OFF-01/S287 when the net comes back for both at once the bill still waits for the answer', async () => {
  Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true }) // each kind has its own, and here there is one for all
  const page = await withApprover()
  const event = await page.sellApproved(1)
  const waits: (() => void)[] = []
  server.hears = async (ids) => { await new Promise<void>((done) => { waits.push(done) }); return all('ok')(ids) }
  stops.push(keepSendingEvents({ opened: openStore({ name: `send${last}` }) }))
  page.start()
  await until(() => expect(waits).toHaveLength(2))
  await settled()
  expect(events()).toEqual([])
  for (const done of waits) done()
  await until(() => expect(server.order).toEqual([event, event, uuid(1)]))
})
test.each([['an error', async () => answer({}, 400)], ['not kept', all('not_kept')], ['nothing that is known', all('?')]] as const)('OFF-01/S288 a bill goes also when what was approved does not get through (%s)', async (_, hears) => {
  const page = await withApprover()
  await page.sellApproved(1)
  server.hears = hears
  page.start()
  await until(async () => { vi.advanceTimersByTime(between); await settled(); expect(has()).toEqual([uuid(1)]) })
  expect([await page.seals(), server.order!.length <= 3]).toEqual([1, true])
})
const step = async (ms: number) => { await settled(); vi.advanceTimersByTime(ms); await settled() }
test('OFF-01/S288 with no answer at all a bill waits seven seconds, the next ones do not, and none goes before a lower one', async () => {
  madeTimeouts()
  const page = await withApprover()
  for (const n of [1, 2, 3]) await page.sellApproved(n)
  await page.sell(4)
  server.hears = () => new Promise(() => {})
  page.start()
  await step(forAnswer)
  await step(between)
  await step(forAnswer - 1)
  expect([has(), 2 * forAnswer + between]).toEqual([[], 7_000])
  await step(1)
  await until(() => expect(has()).toEqual([1, 2, 3, 4].map(uuid)))
  // That is over once the server itself was away.
  ;[server.says, server.hears, server.order] = [down, all('ok'), []]
  const event = await page.sellApproved(5)
  await until(() => expect(events().at(-1)).toBe(uuid(5)))
  await settled()
  server.says = undefined
  await until(async () => { await later(); expect(has()).toContain(uuid(5)) })
  expect(server.order!.slice(-2)).toEqual([event, uuid(5)])
})
test('OFF-01/S288 OFF-01/S292 of bills that are sold one by one only the first waits for a server that is silent, until that has what was approved', async () => {
  madeTimeouts()
  const page = await withApprover()
  const silent = await page.sellApproved(1)
  server.hears = () => new Promise(() => {})
  page.start()
  for (const ms of [forAnswer, between, forAnswer]) await step(ms)
  await until(() => expect(has()).toEqual([uuid(1)]))
  await page.sellApproved(2)
  await until(() => expect(has()).toEqual([1, 2].map(uuid)))
  // event-send.ts got the first one through, so the server is not silent any more.
  await page.db.table('events').delete(silent)
  server.hears = all('ok')
  const third = await page.sellApproved(3)
  await until(() => expect(server.order!.slice(-2)).toEqual([third, uuid(3)]))
})
test.each([[500, {}], [503, { code: 'busy' }], [401, { code: 'signed_out' }]])('OFF-01/S293 after a time in which the server said nothing of what was approved and %i to the bill, each bill goes after what was approved in it', async (status, body) => {
  madeTimeouts()
  const page = await withApprover()
  const sold = [await page.sellApproved(1), await page.sellApproved(2), await page.sellApproved(3)]
  ;[server.hears, server.says] = [() => new Promise(() => {}), async () => answer(body, status)]
  page.start()
  for (const ms of [forAnswer, between, forAnswer]) await step(ms)
  await until(() => expect(events()).toEqual([uuid(1)]))
  await settled()
  ;[server.hears, server.says, server.order] = [all('ok'), undefined, []]
  await until(async () => { await later(); expect(has()).toHaveLength(3) })
  for (const [i, event] of sold.entries()) expect(server.order.slice(0, server.order.indexOf(uuid(i + 1)))).toContain(event)
})
test('OFF-01/S289 a PIN that did not fit changes nothing of the bill that was sold', async () => {
  const page = await withApprover()
  await page.sellApproved(1)
  const before = await page.kept(1)
  server.hears = all('enter_pin')
  page.start()
  await page.shows({ waiting: 0, stuck: [] })
  expect([server.bills.get(uuid(1)), await page.kept(1)]).toEqual([before, before])
  await expect(page.approve()).rejects.toThrow('go_online')
})
const revoked = async () => answer({ code: 'device_revoked' }, 401)
test('OFF-01/S290 when the device was revoked the seal goes and the bill stays, and it can go without', async () => {
  const page = await withApprover()
  await page.sellApproved(1)
  ;[server.hears, server.says] = [revoked, revoked]
  page.start()
  await until(async () => { await later(); expect(await page.queue()).toMatchObject({ waiting: 1, because: 'revoked' }) })
  expect(await page.seals()).toBe(0)
  ;[server.hears, server.says] = [() => new Promise(() => {}), undefined]
  await until(async () => { await later(); expect(has()).toEqual([uuid(1)]) })
  expect(server.bills.get(uuid(1))).toMatchObject({ approvals: [{ staff: 2, gates: [15], content: 'เนื้อหาสมมติ' }] })
})
test('OFF-01/S290 after a restore, and when what was approved cannot go any more, the bill goes again and waits for nothing', async () => {
  const page = await withApprover()
  const event = await page.sellApproved(1)
  server.hears = all('ok')
  page.start()
  await until(() => expect(server.order).toEqual([event, uuid(1)]))
  await page.shows({ waiting: 0 })
  ;[server.bills, server.order, server.hears] = [new Map(), [], () => new Promise(() => {})]
  await page.pull({ epoch: 'b' })
  await page.number()
  await until(async () => { await later(); expect(has()).toEqual([uuid(1)]) })
  expect([server.order, server.bills.get(uuid(1))]).toEqual([[uuid(1)], await page.kept(1)])
  const lost = await page.sellApproved(2)
  await page.db.table('events').update(lost, { text: undefined })
  await until(() => expect(has()).toEqual([1, 2].map(uuid)))
})

/** Whoever locks and unlocks the screen, without the server. */
async function withScreen() {
  const page = await withApprover()
  const store = unlockStore(openStore({ name: `send${last}` }))
  const { pin } = pins.checks.find((c) => c.fits)!
  const lock = async () => expect(await store.noteLock()).toBe(true)
  const unlock = async () => expect(await store.unlock(2, pin)).toMatchObject({ is: 'open' })
  type Row = { id: string; seq: number }
  const rows: Row[] = []
  /** All that has a number here, in its order. What the server took is gone from here, so this is asked before. */
  const numbered = async () => { for (const table of ['events', 'shifts', 'bills']) for (const row of (await page.db.table<Row>(table).toArray())) if (!rows.some(({ id }) => id === row.id)) rows.push(row); return rows.toSorted((a, b) => a.seq - b.seq).map(({ id }) => id) }
  ;[server.shifts, server.hears] = [all('ok'), all('ok')]
  return { ...page, lock, unlock, numbered }
}
const isBill = (id: string) => id.startsWith(uuid(0).slice(0, -3))
/** What reached the server, each thing once. */
const reached = () => [...new Set(server.order)]
/** Each bill came after all that has a lower number, and the bills came in their order. */
function isInOrder(numbered: string[]) {
  const [came, bills] = [reached(), numbered.filter(isBill)]
  expect(came.filter(isBill)).toEqual(bills)
  for (const bill of bills) expect(came.slice(0, came.indexOf(bill))).toEqual(expect.arrayContaining(numbered.slice(0, numbered.indexOf(bill))))
}

test('OFF-01/S295 when the net is back each bill goes after all that has a lower number, with an approval and without, and in its order', async () => {
  const page = await withScreen()
  await page.unlock()
  await page.sell(1)
  await page.sellApproved(2)
  await page.lock()
  await page.unlock()
  await page.sell(3)
  await page.lock()
  const numbered = await page.numbered()
  page.start()
  await page.shows({ waiting: 0 })
  expect(numbered).toHaveLength(9) // with the shift and the approval
  isInOrder(numbered)
})
test('OFF-01/S295 a lock alone goes before the bill after it', async () => {
  const page = await withScreen()
  await page.lock()
  await page.sell(1)
  const numbered = await page.numbered()
  page.start()
  await page.shows({ waiting: 0 })
  expect(numbered).toHaveLength(3) // with the shift
  isInOrder(numbered)
})
test('OFF-01/S296 hundreds of events between the bills go together, and not one by one for each bill', async () => {
  const page = await withScreen()
  for (let n = 1; n <= 25; n++) { for (let i = 0; i < 8; i++) await page.lock(); await page.sell(n) }
  let asks = 0
  server.hears = (ids) => { asks++; return all('ok')(ids) }
  const numbered = await page.numbered()
  page.start()
  await page.shows({ waiting: 0 })
  isInOrder(numbered)
  expect(asks).toBeLessThanOrEqual(11) // 200 of them, 20 at once
})
test('OFF-01/S296 a server that takes a part at a time, and fails in between, gets all of it before the bill', async () => {
  const page = await withScreen()
  for (let i = 0; i < 90; i++) await page.lock()
  await page.sell(1)
  let asks = 0
  server.hears = (ids) => (asks++ % 2 ? all('ok')(ids) : broken())
  const numbered = await page.numbered()
  page.start()
  await until(async () => { await step(between); expect(has()).toEqual([uuid(1)]) })
  isInOrder(numbered)
})
test('OFF-01/S297 what happens to the screen while a bill is on its way does not hold it up, and goes before the next one', async () => {
  const page = await withScreen()
  await page.sell(1)
  let say!: () => void
  server.says = (event) => (event === uuid(1) ? new Promise((done) => { say = () => { server.bills.set(event, { total: 1200 }); done(answer({ result: 'recorded', billId: 1, checks: 0 })) } }) : undefined)
  page.start()
  await until(() => expect(events()).toEqual([uuid(1)]))
  await page.lock()
  await page.unlock()
  await page.sell(2)
  await settled()
  const numbered = await page.numbered()
  say()
  await page.shows({ waiting: 0 })
  isInOrder(numbered)
  expect(reached().slice(-4)).toEqual(numbered.slice(-4))
})
const answers = [['an error', async () => answer({}, 400), 2], ['not kept', all('not_kept'), 1], ['no answer', () => new Promise<Response>(() => {}), 2]] as const
test.each((['hears', 'shifts'] as const).flatMap((kind) => answers.map(([name, says, asks]) => [kind, name, says, asks] as const)))('OFF-01/S298 when the server only fails with one kind (%s: %s) all bills go, only the first one waits, and the other kind still goes first', async (kind, _, says, most) => {
  madeTimeouts()
  const page = await withScreen()
  await page.lock()
  await page.sell(1)
  await page.sell(2)
  let asks = 0
  server[kind] = (ids) => { asks++; return says(ids) }
  const [numbered, { length: shifts }] = [await page.numbered(), await page.db.table('shifts').toArray()]
  expect([numbered.length, shifts]).toEqual([4, 1])
  page.start()
  for (const ms of [forAnswer, between, forAnswer]) await step(ms)
  await until(() => expect(has()).toEqual([1, 2].map(uuid)))
  await page.sell(3) // no sale waits either
  await until(() => expect(has()).toHaveLength(3))
  expect(asks).toBe(most)
  const other = kind === 'hears' ? numbered[1]! : numbered[0]!
  expect(server.order!.indexOf(other)).toBeLessThan(server.order!.indexOf(uuid(1)))
  expect(server.order!.indexOf(other)).toBeGreaterThanOrEqual(0)
})
function afterAMinute() {
  const before = performance.now.bind(performance)
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => before() + 61_000)
  onTestFinished(() => clock.mockRestore())
}
/** A server that is there, and cannot take what goes first now. */
const busy = async () => answer({ code: 'busy' }, 503)
test.each((['hears', 'shifts'] as const).flatMap((kind) => [1, 3].map((rounds) => [kind, rounds] as const)))('OFF-01/S304 while the server is busy with %s for %i rounds no bill goes, no sale waits, and then all goes in order', async (kind, rounds) => {
  const page = await withScreen()
  await page.lock()
  for (const n of [1, 2, 3]) await page.sell(n)
  server[kind] = busy
  page.start()
  for (let round = 1; round <= rounds; round++) {
    await pause()
    await until(async () => expect(await page.queue()).toMatchObject({ times: round, because: 'server_error' }))
    expect(events()).toEqual([])
    if (round < rounds) await next()
  }
  await page.sell(4)
  const numbered = await page.numbered()
  server[kind] = all('ok')
  await later()
  await page.shows({ waiting: 0 })
  expect(await page.states()).toEqual(Array(4).fill('sent'))
  isInOrder(numbered)
})
test.each(['hears', 'shifts'] as const)('OFF-01/S304 PAY-03/S52 a server that stays busy with %s gets the bills after three rounds, tries once more with the next one, and then asks again after a minute', async (kind) => {
  const page = await withScreen()
  await page.lock()
  for (const n of [1, 2, 3]) await page.sell(n)
  let asks = 0
  server[kind] = () => { asks++; return busy() }
  page.start()
  for (let round = 1; round <= 3; round++) {
    await pause()
    await until(async () => expect(await page.queue()).toMatchObject({ waiting: 3, times: round }))
    expect(events()).toEqual([])
    await next()
  }
  await pause()
  await until(() => expect(has()).toEqual([uuid(1)]))
  await settled()
  expect([has(), asks]).toEqual([[uuid(1)], 9])
  await pause()
  await until(() => expect(has()).toEqual([1, 2, 3].map(uuid)))
  expect([asks, await page.states()]).toEqual([10, Array(3).fill('sent')])
  await page.sell(4)
  await until(() => expect(has()).toHaveLength(4))
  expect(asks).toBe(10)
  afterAMinute()
  await page.sell(5)
  await until(() => expect(asks).toBe(11))
  await pause()
  await until(() => expect(has()).toHaveLength(5))
})
test.each(['hears', 'shifts'] as const)('OFF-01/S304 OFF-01/S147 a first bill that never gets through does not hold the good ones for ever while the server stays busy with %s', async (kind) => {
  const page = await withScreen()
  await page.lock()
  for (const n of [1, 2, 3]) await page.sell(n)
  server[kind] = busy
  server.says = (id) => (id === uuid(1) ? broken() : undefined)
  page.start()
  for (let round = 1; round <= 8; round++) {
    for (let n = 0; n < 4 && (await isLeft(page)); n++) await pause()
    if (await isLeft(page)) await next()
  }
  await until(() => expect(has()).toEqual([2, 3].map(uuid)))
  expect(await page.states()).toEqual(['stuck', 'sent', 'sent'])
})
test('OFF-01/S306 what the server does not keep of a shift goes again with a bill, not more than once a minute, and the bills do not wait', async () => {
  const page = await withScreen()
  let asks = 0
  server.shifts = (ids) => { asks++; return all('not_kept')(ids) }
  await page.sell(1)
  page.start()
  await until(() => expect(has()).toEqual([uuid(1)]))
  await page.sell(2)
  await until(() => expect(has()).toHaveLength(2))
  expect(asks).toBe(1)
  afterAMinute()
  await page.sell(3)
  await until(() => expect(has()).toHaveLength(3))
  expect([asks, await page.db.table('shifts').count()]).toEqual([2, 1])
})
test('OFF-01/S304 when the server is back while the first bill goes without, the next ones do not', async () => {
  const page = await withScreen()
  await page.lock()
  for (const n of [1, 2, 3]) await page.sell(n)
  const locked = (await page.db.table<{ id: string }>('events').toArray()).map(({ id }) => id)
  const heard: [string[], string[]][] = []
  server.hears = busy
  server.says = () => { server.hears = (ids) => { heard.push([ids, events()]); return all('ok')(ids) }; return undefined }
  page.start()
  for (let round = 1; round <= 3; round++) { await pause(); await until(async () => expect(await page.queue()).toMatchObject({ times: round })); await next() }
  await pause()
  await page.shows({ waiting: 0 })
  expect(heard).toEqual([[locked, [uuid(1)]]]) // between the first bill and the second one
  expect(events()).toEqual([1, 2, 3].map(uuid))
})
test.each([['at once', 0], ['after the second try', 1], ['after two rounds', 2]])('OFF-01/S299 a server that comes back %s gets what goes first before the bill', async (_, rounds) => {
  const page = await withScreen()
  await page.unlock()
  await page.sell(1)
  await page.lock()
  await page.sell(2)
  const numbered = await page.numbered()
  server.isAway = true
  page.start()
  await asleep() // the first try, which finds nobody
  for (let n = 0; n < rounds; n++) {
    await pause() // the second try, and then nothing is sent
    await until(async () => expect(await page.queue()).toMatchObject({ waiting: 2, times: n + 1, because: 'no_answer' }))
    if (n < rounds - 1) await next()
  }
  server.isAway = false
  await until(async () => { await later(); expect(has()).toHaveLength(2) })
  isInOrder(numbered)
})
test.each([['no answer', down], ['an error', broken]] as const)('OFF-01/S299 the bill waits while the server fails with everything (%s), and goes in the fourth round when it is only the question that fails', async (_, says) => {
  const page = await withScreen()
  await page.lock()
  await page.sell(1)
  ;[server.hears, server.me] = [says, says]
  page.start()
  for (let round = 1; round <= 3; round++) {
    await pause()
    await until(async () => expect(await page.queue()).toMatchObject({ waiting: 1, times: round }))
    expect(events()).toEqual([])
    await next()
  }
  await pause()
  await until(() => expect(has()).toEqual([uuid(1)]))
})
test('OFF-01/S300 before a bill that failed twice is said to be the one that is bad the server is asked, and none goes in front of it while that is away', async () => {
  const page = await ready()
  for (const n of [1, 2]) await page.sell(n)
  server.says = (event) => (event === uuid(1) ? broken() : undefined)
  page.start()
  await page.shows({ because: 'server_error' })
  await later()
  await until(() => expect(events()).toEqual([1, 1].map(uuid)))
  await settled()
  server.me = down
  await later()
  await page.shows({ because: 'no_answer' })
  expect(events()).toEqual([1, 1].map(uuid))
  server.me = undefined
  await later()
  await page.shows({ waiting: 0 })
  expect(events()).toEqual([1, 1, 1, 2, 1].map(uuid))
})
test('OFF-01/S303 each time a bill goes it says what the clock of the device says then, and is the same bill', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(noon)
  onTestFinished(() => clock.mockRestore())
  const page = await ready()
  await page.sell(1)
  const { fetch: real } = globalThis
  const sent: string[] = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => { if (url.startsWith('/api/bills?')) sent.push(await (init.body as Blob).text()); return real(url, init) })
  server.says = down
  page.start()
  await page.shows({ because: 'no_answer' })
  clock.mockReturnValue(noon - 600_000)
  server.says = undefined
  await later()
  await page.shows({ waiting: 0 })
  expect(server.clocks).toEqual(['2026-12-01T10:15:00.000+07:00', '2026-12-01T10:05:00.000+07:00'])
  expect([sent[1], server.asked[1]]).toEqual([sent[0], server.asked[0]])
  expect(JSON.parse(sent[0]!)).toEqual(((await page.db.table('bills').get(uuid(1))) as { content: object }).content)
})
const once = (within?: number, stopped = new AbortController().signal) => sendBillsOnce(stopped, within, openStore({ name: `send${last}` }))
test('BIL-01/S277 the one try before leaving sends all in order, after what has a lower number, and each once', async () => {
  const page = await withScreen()
  await page.unlock()
  await page.sellApproved(1)
  await page.lock()
  await page.sell(2)
  const numbered = await page.numbered()
  await once()
  isInOrder(numbered)
  expect([events(), (await page.queue()).unsent]).toEqual([[1, 2].map(uuid), 0])
  await once()
  expect(events()).toHaveLength(2)
})
test('BIL-01/S277 BIL-01/S279 it ends at the first bill that does not get through, in time without an answer, and with the box', async () => {
  const page = await ready()
  for (const n of [1, 2]) await page.sell(n)
  await page.db.table('bills').update(uuid(1), { reasons: [{ event: uuid(9), gates: [6], code: null, text: 'เหตุผลสมมติ' }] })
  server.says = broken
  await once()
  expect([events(), await page.states()]).toEqual([[uuid(1)], ['waiting', 'waiting']])
  server.says = () => new Promise<Response>(() => {})
  await once(20) // which may end before the bill went
  const before = events().length
  const gone = new AbortController()
  const going = once(60_000, gone.signal)
  await until(() => expect(events()).toHaveLength(before + 1))
  gone.abort()
  await going
  expect([await page.states(), (await page.queue()).withReasons]).toEqual([['waiting', 'waiting'], 1])
  server.says = (event) => (event === uuid(1) ? Promise.resolve(answer({ result: 'kept', billId: null, checks: 1 })) : undefined)
  await once()
  expect([await page.states(), (await page.queue()).unsent, (await page.queue()).withReasons]).toEqual([['stuck', 'sent'], 0, 0])
})

const { lines: _, salt: __, ...patient } = file.prescription
const takes = (takesPrescriptions: boolean) => ({ settings: { ...set().settings, takesPrescriptions } })
test('POS-07/S100 POS-07/S101 the prescription goes last in what is sent, the same each time until the server has it, and its bill is not sent again to find out about the server', async () => {
  const page = tab()
  await page.pull(takes(true))
  await page.number()
  await page.sell(1, null, patient)
  const row = (await page.db.table('bills').get(uuid(1))) as { content: object; prescription: object }
  const bodies: string[] = []
  const fetched = globalThis.fetch
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => { if (url.startsWith('/api/bills?')) bodies.push(await (init.body as Blob).text()); return fetched(url, init) })
  server.says = down
  const stop = page.start()
  await until(() => expect(bodies).toHaveLength(1))
  await asleep()
  stop()
  page.start() // as when the program was closed
  await until(() => expect(bodies).toHaveLength(2))
  server.says = (event) => (event === uuid(2) ? broken() : undefined)
  await until(async () => { await later(); expect(await page.states()).toEqual(['sent']) })
  const want = `${JSON.stringify(row.content).slice(0, -1)},"prescription":${JSON.stringify(row.prescription)}}`
  expect([new Set(bodies), await page.db.table('bills').get(uuid(1))]).toEqual([new Set([want]), expect.not.objectContaining({ prescription: expect.anything() as object })])
  const before = events().length
  await page.sell(2)
  await until(async () => { await later(); expect(events().length).toBeGreaterThan(before + 3) })
  expect(events().slice(before)).not.toContain(uuid(1))
})
test('POS-07/S103 a bill with a prescription stays and is told while the server cannot take that, the others go, and it goes by itself after', async () => {
  const page = tab()
  await page.pull(takes(true))
  await page.number()
  await page.sell(1, null, patient)
  await page.sell(2)
  await page.pull({ ...takes(false), position: 6 })
  page.start()
  await until(() => expect(has()).toEqual([uuid(2)]))
  await page.shows({ waiting: 0, stuck: [{ no: 'RX-2569-12-A-000001', why: 'old_server', isSeen: false }], unsent: 1, needsPeople: true })
  await once()
  expect([events(), await page.states()]).toEqual([[uuid(2)], ['waiting', 'sent']])
  await page.pull({ ...takes(true), position: 7 })
  await until(() => expect(has()).toEqual([uuid(2), uuid(1)]))
  expect(server.bills.get(uuid(1))).toMatchObject({ prescription: patient })
  await page.shows({ stuck: [], unsent: 0, needsPeople: false })
})
