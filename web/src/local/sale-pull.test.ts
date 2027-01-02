// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { Dexie } from 'dexie'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import file from '../../../test/cases/sale-set.json'
import { settled, until } from '@/ui/testing'
import { saleClock } from './clock'
import { spacing } from './customer-store'
import { drugSet } from './drug-sample'
import { forgetter } from './forget'
import { labelSet, ofProduct } from './label-sample'
import { every, keepSaleData, wholeEvery, type Held } from './sale-pull'
import { readSent, type SaleSet } from './sale-data'
import { saleStore, type Asked, type Kept } from './sale-store'
import { seriesStore, type AskedSeries } from './series-store'
import { openStore } from './store'

const mine = { shopId: file.set.shopId }
const sent = (position: number, more = {}) => ({ ...file.set, position, ...more })
const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
const revoked = () => answer({ code: 'device_revoked' }, 401)
const no = (name: string) => () => { throw new DOMException('', name) }

const nothing = { point: null, sent: [], products: null, sinceWhole: NaN }

/** customers: as labels. */
const customers = vi.fn<typeof fetch>()
/** labels: only the tests about them say that it answers. server: all of a set. changes: only what changed, which it does not take unless a test says so, and then all of it is asked for. */
const [server, drugs, labels, changes] = [vi.fn<typeof fetch>(), vi.fn<typeof fetch>(), vi.fn<typeof fetch>(), vi.fn<typeof fetch>()]
let [last, stops] = [0, [] as (() => void)[]]
beforeEach(() => { last++; localStorage.clear(); server.mockReset(); drugs.mockReset().mockImplementation(async () => answer({}, 503)); labels.mockReset().mockImplementation(async () => answer({}, 503)); changes.mockReset().mockImplementation(async () => answer({}, 422)); customers.mockReset().mockImplementation(async () => answer({}, 503)); vi.stubGlobal('fetch', ((url: string, init) => (url.startsWith('/api/sale-set/drugs') ? drugs : url.startsWith('/api/sale-set/labels') ? labels : url.startsWith('/api/sale-set/customers') ? customers : url === '/api/sale-set/changes' ? changes : server)(url, init)) as typeof fetch); vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] }) })
afterEach(() => { for (const stop of stops.splice(0)) stop(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

/** A tab of this browser. Every one opens the store by itself. */
function tab(shopId = mine.shopId, more: { wait?: number; within?: number; hear?: (server: number) => void } = { wait: 0 }) {
  const opened = openStore({ name: `p${last}` })
  const told: Held[] = []
  const stop = keepSaleData({ store: saleStore(opened), shopId, tell: (held) => told.push(held), ...more })
  stops.push(stop)
  return { stop, told, db: opened.db, now: () => ({ at: told.at(-1)!.set?.position ?? null, pull: told.at(-1)!.pull }), see: (at: number | null, pull: object | null) => until(() => expect({ at: told.at(-1)!.set?.position ?? null, pull: told.at(-1)!.pull }).toEqual({ at, pull })) }
}
const saved = { is: 'saved' }
/** Answers only when it is told to. */
function waiting() {
  let say!: (its: Response) => void
  server.mockImplementationOnce(() => new Promise((done) => { say = done }))
  return (its: Response) => say(its)
}

test('OFF-01/S53 it asks at the beginning, every five minutes and when the net is back, one after the other, and stops', async () => {
  const first = waiting()
  const its = tab()
  await until(() => expect(server).toHaveBeenCalledTimes(1))
  expect(server.mock.calls[0]).toMatchObject(['/api/sale-set', { cache: 'no-store' }])
  server.mockImplementation(async () => answer(sent(6)))
  dispatchEvent(new Event('online'))
  dispatchEvent(new Event('online'))
  vi.advanceTimersByTime(every)
  await settled()
  expect(server).toHaveBeenCalledTimes(1)
  first(answer(sent(5)))
  await its.see(6, saved)
  expect(server).toHaveBeenCalledTimes(2) // once more for the net, however often it came
  server.mockImplementation(async () => answer(sent(7)))
  vi.advanceTimersByTime(every - 1)
  await settled()
  expect(server).toHaveBeenCalledTimes(2)
  vi.advanceTimersByTime(1)
  await its.see(7, saved)
  const late = waiting()
  vi.advanceTimersByTime(every)
  await until(() => expect(server).toHaveBeenCalledTimes(4))
  its.stop()
  const { length } = its.told
  late(answer(sent(8)))
  dispatchEvent(new Event('online'))
  vi.advanceTimersByTime(every * 3)
  await settled()
  expect([server.mock.calls.length, its.told.length, server.mock.calls[3]![1]!.signal!.aborted, vi.getTimerCount()]).toEqual([4, length, true, 0])
  expect(await its.db.table('sale').get('set 2')).toMatchObject({ position: 7 })
})

test('OFF-01/S52 OFF-01/S53 OFF-01/S212 without an answer that is right the set before stays, and it asks no more often', async () => {
  server.mockImplementation(async () => answer(sent(5)))
  const its = tab()
  await its.see(5, saved)
  for (const [said, told] of [
    [async () => { throw new TypeError('net') }, { is: 'no_answer' }], [async () => new Response('<html>', { status: 502 }), { is: 'no_answer' }], [async () => new Response('', { status: 503 }), { is: 'no_answer' }], [async () => answer({}, 504), { is: 'no_answer' }],
    [async () => new Response('<html>', { status: 500 }), { is: 'server_error' }], [async () => new Response('<html>'), { is: 'server_error' }], [async () => answer({ code: 'database_unavailable' }, 503), { is: 'server_error' }], [async () => answer({ code: 'signed_out' }, 401), { is: 'signed_out' }],
    [async () => answer(sent(6, { productCount: 99 })), { is: 'refused', because: 'wrong', wrong: [{ what: 'set', id: null, name: null, because: 'not_all', where: '.productCount' }] }],
    [async () => answer({}), { is: 'refused', because: 'wrong', wrong: [{ what: 'set', id: null, name: null, because: 'not_right', where: '.shopId' }] }],
    [async () => new Response(`${'['.repeat(200_000)}${']'.repeat(200_000)}`), { is: 'refused', because: 'wrong', wrong: [{ what: 'set', id: null, name: null, because: 'not_right', where: '' }] }],
  ] as const) {
    server.mockReset()
    server.mockImplementation(said)
    vi.advanceTimersByTime(every)
    await until(() => expect(server).toHaveBeenCalledTimes(1))
    await its.see(5, told)
    vi.advanceTimersByTime(every - 1)
    await settled()
    expect(server).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1)
    await until(() => expect(server).toHaveBeenCalledTimes(2))
    await its.see(5, told)
  }
})

test('OFF-01/S51 an old answer from before the server was restored, which comes after the new one, does not come back', async () => {
  const late = waiting()
  const slow = tab()
  await until(() => expect(server).toHaveBeenCalledTimes(1))
  server.mockImplementation(async () => answer(sent(2, { epoch: 'restored' })))
  const quick = tab()
  await quick.see(2, saved)
  late(answer(sent(900)))
  await slow.see(2, saved)
  expect([server.mock.calls.length, quick.now().at]).toEqual([3, 2])
})

test('OFF-01/S54 a device that was revoked forgets, in every tab, and one that signed in since does not', async () => {
  server.mockImplementation(async () => answer(sent(5)))
  const [one, other] = [tab(), tab()]
  await one.see(5, saved)
  await other.see(5, saved)
  server.mockImplementation(async () => revoked())
  dispatchEvent(new Event('online'))
  await one.see(null, { is: 'revoked', left: null })
  await other.see(null, { is: 'revoked', left: null })
  // server: only which database the bills here are of (origin.ts).
  expect(await Promise.all(one.db.tables.filter(({ name }) => name !== 'server').map((each) => each.count()))).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])
  server.mockImplementation(async () => answer(sent(6, { deviceId: 99 })))
  const late = waiting()
  dispatchEvent(new Event('online')) // the first tab asks as the old device
  await until(() => expect(one.now().at).toBe(6))
  late(revoked())
  await one.see(6, saved)
  expect(await one.db.table('sale').get('till')).toMatchObject({ deviceId: 99 })
})

test('OFF-01/S54 what could not be cleared is not sold from in any tab or later page, and is cleared before it asks again', async () => {
  server.mockImplementation(async () => answer(sent(5)))
  const [one, other] = [tab(), tab()]
  await one.see(5, saved)
  await other.see(5, saved)
  other.stop()
  const later = tab()
  await later.see(5, saved)
  vi.spyOn(IDBObjectStore.prototype, 'clear').mockImplementation(no('UnknownError'))
  server.mockImplementation(async () => revoked())
  const left = { is: 'failed', because: 'storage', error: 'UnknownError' }
  dispatchEvent(new Event('online'))
  await one.see(null, { is: 'revoked', left })
  one.stop()
  later.stop()
  server.mockReset()
  server.mockImplementation(async () => answer(sent(6, { deviceId: 99 })))
  const opened = tab()
  await opened.see(null, { is: 'revoked', left })
  expect([opened.told.some(({ set }) => set), server.mock.calls.length]).toEqual([false, 0])
  vi.restoreAllMocks()
  vi.advanceTimersByTime(every)
  await opened.see(6, saved)
})

test('OFF-01/S54 another tab that is told drops what it holds at once', async () => {
  server.mockImplementation(async () => answer(sent(5)))
  const its = tab()
  await its.see(5, saved)
  localStorage.setItem('pharmaflow-sale-forget', '1')
  dispatchEvent(new StorageEvent('storage', { key: 'pharmaflow-sale-forget', newValue: '1' }))
  expect(its.now().at).toBeNull()
  localStorage.removeItem('pharmaflow-sale-forget')
  dispatchEvent(new StorageEvent('storage', { key: 'pharmaflow-sale-forget', newValue: null }))
  await its.see(5, saved)
})

test('OFF-01/S54 a set of another shop is not given, and goes when the server says so', async () => {
  server.mockImplementation(async () => answer(sent(5)))
  const old = tab()
  await old.see(5, saved)
  const say = waiting()
  const its = tab(77)
  await until(() => expect(server).toHaveBeenCalledTimes(2))
  await settled()
  expect(its.told.some(({ set }) => set)).toBe(false)
  say(answer(sent(1, { shopId: 77 })))
  await its.see(1, saved)
  await old.see(null, saved)
})

test('OFF-01/S55 a store that says no any more is told, and what was read is still there', async () => {
  const persist = vi.fn(async () => true)
  vi.stubGlobal('navigator', { storage: { persist } })
  server.mockImplementation(async () => answer(sent(5)))
  const its = tab()
  await its.see(5, saved)
  await until(() => expect(its.told.at(-1)?.isLasting).toBe(true))
  its.db.close({ disableAutoOpen: false })
  vi.spyOn(indexedDB, 'open').mockImplementation(no('QuotaExceededError'))
  const full = { is: 'failed', because: 'no_room', error: 'QuotaExceededError' }
  dispatchEvent(new StorageEvent('storage', { key: 'pharmaflow-sale-forget', newValue: null })) // it reads again
  await until(() => expect(its.told.at(-1)!.store).toEqual(full))
  dispatchEvent(new Event('online'))
  await its.see(5, full)
  server.mockImplementation(async () => revoked()) // it still has to hear this
  dispatchEvent(new Event('online'))
  await its.see(null, { is: 'revoked', left: full })
  expect(persist).toHaveBeenCalledTimes(1)
})
test('OFF-01/S55 half a set is not given, and all of it comes back', async () => {
  server.mockImplementation(async () => answer(sent(5)))
  const first = tab()
  await first.see(5, saved)
  first.stop()
  await first.db.table('lots').limit(1).delete()
  const say = waiting()
  const its = tab()
  await until(() => expect(its.told.at(-1)).toEqual({ set: null, store: { is: 'broken' }, pull: null, isLasting: false }))
  // It reads what is kept and asks the server at the same time, so either may be first.
  await until(() => expect(server).toHaveBeenCalledTimes(2))
  say(answer(sent(5)))
  await its.see(5, saved)
  expect(its.told.at(-1)!.store).toBeNull()
})

/** The store cannot be opened any more, until the mocks are restored. */
function breakStore({ db }: ReturnType<typeof tab>) {
  db.close({ disableAutoOpen: false })
  vi.spyOn(indexedDB, 'open').mockImplementation(no('QuotaExceededError'))
}
const down = async () => { throw new TypeError('net') }
const ways: [string, (its: ReturnType<typeof tab>) => void, object][] = [
  ['the rest of the answer is wrong', () => {}, { products: 7 }], ['nothing can be cleared', () => { vi.spyOn(IDBObjectStore.prototype, 'clear').mockImplementation(no('UnknownError')) }, {}],
  ['the store cannot be opened', breakStore, {}],
]
test.each(ways.flatMap(([way, breaks, more]) => [{ shopId: 77 }, { deviceId: 99 }].map((who) => [Object.keys(who)[0], way, breaks, { ...more, ...who }] as const)))('OFF-01/S54 another %s, and %s: the set before is not given any more, there or in a page that is opened later', async (_, __, breaks, more) => {
  server.mockImplementation(async () => answer(sent(5)))
  const its = tab()
  await its.see(5, saved)
  breaks(its)
  server.mockImplementation(async () => answer(sent(6, more)))
  dispatchEvent(new Event('online'))
  await until(() => expect(its.now().at).toBeNull())
  await settled()
  expect(its.now()).not.toEqual({ at: null, pull: saved })
  its.stop()
  vi.restoreAllMocks()
  server.mockImplementation(down)
  const later = tab()
  await later.see(null, { is: 'no_answer' })
  await settled()
  expect([later.told.some(({ set }) => set), await later.db.table('products').count(), localStorage.length]).toEqual([false, 0, 0])
})

test('OFF-01/S54 the store breaks as an old device hears late that it was revoked: the set of the new one stays, also in a page that is opened later', async () => {
  server.mockImplementation(async () => answer(sent(5)))
  const [one, other] = [tab(), tab()]
  await one.see(5, saved)
  await other.see(5, saved)
  server.mockImplementation(async () => answer(sent(6, { deviceId: 99 })))
  const late = waiting()
  dispatchEvent(new Event('online'))
  await until(() => expect(one.now().at).toBe(6))
  breakStore(one)
  late(revoked())
  await until(() => expect(localStorage.length).toBe(1))
  await settled()
  expect(one.now().at).toBe(6)
  one.stop()
  other.stop()
  vi.restoreAllMocks()
  server.mockImplementation(down)
  const later = tab()
  await later.see(6, { is: 'no_answer' })
  expect([await later.db.table('products').count(), localStorage.length]).toEqual([5, 0])
})

test('OFF-01/S54 nothing can be marked or cleared: this tab still does not sell from it', async () => {
  server.mockImplementation(async () => answer(sent(5)))
  const its = tab()
  await its.see(5, saved)
  vi.stubGlobal('localStorage', { getItem: no('SecurityError'), setItem: no('SecurityError'), removeItem: no('SecurityError') })
  vi.spyOn(IDBObjectStore.prototype, 'clear').mockImplementation(no('UnknownError'))
  server.mockImplementation(async () => revoked())
  dispatchEvent(new Event('online'))
  await its.see(null, { is: 'revoked', left: { is: 'failed', because: 'storage', error: 'UnknownError' } })
  await settled()
  expect(its.now().at).toBeNull()
})

/** A store that answers as it is told. */
function madeUp(more: Partial<ReturnType<typeof saleStore>>) {
  const told: Held[] = []
  const whole = { ...saleStore(openStore({ name: `p${last}` })), ...more }
  stops.push(keepSaleData({ store: whole, shopId: 1, tell: (now) => told.push(now) }))
  return told
}
test.each([['revoked', revoked, {}], ['kept', () => answer(sent(5)), { asking: async () => ({ ...nothing, till: null }) }]])('OFF-01/S54 while others are always first it asks once more, not again and again, and says so: %s', async (_, said, more) => {
  const first = { is: 'refused' as const, because: 'other_till' as const }
  server.mockImplementation(async () => said())
  const told = madeUp({ asking: async () => ({ ...nothing, till: { shopId: 1, deviceId: 7 } }), belongTo: async () => first, take: async () => first, ...more })
  await until(() => expect(told.at(-1)!.pull).toEqual(first))
  await settled()
  expect(server).toHaveBeenCalledTimes(2)
})
test('OFF-01/S55 what was read earlier and comes later does not take the place of what was read since', async () => {
  const answers: ((kept: Kept) => void)[] = []
  let again!: () => void
  server.mockImplementation(down)
  const told = madeUp({ read: () => new Promise((done) => { answers.push(done) }), watch: (tell) => { again = tell; tell(); return () => {} } })
  again()
  answers[1]!({ is: 'none' })
  answers[0]!({ is: 'ready', ...(sent(5) as never as SaleSet) })
  await settled()
  expect(told.some(({ set }) => set)).toBe(false)
})

test('OFF-01/S55 a store that comes back without the net gives the set, and it is not read again and again', async () => {
  server.mockImplementation(async () => answer(sent(5)))
  const first = tab()
  await first.see(5, saved)
  first.stop()
  breakStore(first)
  server.mockImplementation(down)
  changes.mockImplementation(down)
  const its = tab()
  await its.see(null, { is: 'no_answer' })
  await until(() => expect(its.told.at(-1)!.store).toMatchObject({ because: 'no_room' }))
  await settled()
  vi.restoreAllMocks()
  await settled()
  const reads = vi.spyOn(IDBObjectStore.prototype, 'getAll')
  vi.advanceTimersByTime(every)
  await until(() => expect(its.told.at(-1)).toMatchObject({ set: { position: 5 }, store: null }))
  await settled()
  // Before the server is asked only the products are read, for their fingerprints.
  const count = () => reads.mock.contexts.filter((each) => (each as IDBObjectStore).name === 'lots').length
  expect(count()).toBe(1)
  vi.advanceTimersByTime(every)
  await settled()
  expect(count()).toBe(1)
})
test('OFF-01/S55 a set of another shop is told apart from none', async () => {
  server.mockImplementation(async () => answer(sent(5)))
  await tab().see(5, saved)
  server.mockImplementation(down)
  const its = tab(77)
  await its.see(null, { is: 'no_answer' })
  await until(() => expect(its.told.at(-1)!.store).toEqual({ is: 'other' }))
})

const online = () => dispatchEvent(new Event('online'))
test('OFF-01/S62 a net that comes and goes asks once, a minute after the last time, and at once while there is no set', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance'] })
  const comes = async (times: number) => { await until(() => { vi.advanceTimersByTime(0); expect(server).toHaveBeenCalledTimes(times) }); await settled(); expect(server).toHaveBeenCalledTimes(times) }
  server.mockImplementation(async () => { throw new TypeError('net') })
  const its = tab(mine.shopId, {})
  await its.see(null, { is: 'no_answer' })
  server.mockImplementation(async () => answer(sent(5)))
  online()
  await its.see(5, saved)
  await comes(2)
  for (let i = 0; i < 5; i++) { online(); vi.advanceTimersByTime(10_000) }
  await settled()
  expect(server).toHaveBeenCalledTimes(2)
  vi.advanceTimersByTime(9_999)
  await settled()
  expect(server).toHaveBeenCalledTimes(2)
  vi.advanceTimersByTime(1)
  await comes(3)
  vi.advanceTimersByTime(70_000)
  await settled()
  expect(server).toHaveBeenCalledTimes(3) // however often it came
  online()
  await comes(4)
  // The round of five minutes comes first, and does for what waits.
  vi.advanceTimersByTime(140_000)
  online()
  await comes(5)
  online()
  vi.advanceTimersByTime(32_000)
  await comes(6)
  vi.advanceTimersByTime(50_000)
  await settled()
  expect(server).toHaveBeenCalledTimes(6)
  online()
  its.stop()
  expect(vi.getTimerCount()).toBe(0)
})

test('OFF-01/S60 the time is heard from every answer that says whose it is, also when the rest is wrong, and from no other', async () => {
  const hear = vi.fn<(server: number) => void>()
  server.mockImplementation(async () => answer(sent(5, { productCount: 99 })))
  const its = tab(mine.shopId, { hear })
  await until(() => expect(its.now().pull).toMatchObject({ is: 'refused' }))
  expect(hear.mock.calls).toEqual([[Date.UTC(2026, 5, 15, 5)]])
  for (const says of [revoked, () => answer({}), () => new Response('<html>', { status: 502 })]) {
    server.mockImplementation(async () => says())
    const { length } = its.told
    vi.advanceTimersByTime(every)
    await until(() => expect(its.told.length).toBeGreaterThan(length))
  }
  expect(hear).toHaveBeenCalledTimes(1)
})

const inSet = (its: ReturnType<typeof tab>) => its.told.at(-1)!.set?.drugs?.version ?? null
const seeDrugs = (its: ReturnType<typeof tab>, version: string | null, drugPull: object | undefined) => until(() => expect([inSet(its), its.told.at(-1)!.drugPull]).toEqual([version, drugPull]))
const asked = () => drugs.mock.calls.map(([url]) => url)
const drugsHere = (more = {}) => drugSet({ deviceId: file.set.deviceId, ...more })
const gives = (more = {}) => async () => answer(drugsHere(more))
test('OFF-01/S87 what drugs are checked with is asked for after each set, with the version that is here, and is there again without the net', async () => {
  server.mockImplementation(async () => { expect(drugs).toHaveBeenCalledTimes(server.mock.calls.length - 1); return answer(sent(5)) })
  drugs.mockImplementation(gives())
  const its = tab()
  await seeDrugs(its, 'v1', saved)
  drugs.mockImplementation(gives({ data: null }))
  online()
  await until(() => expect(asked()).toEqual(['/api/sale-set/drugs', '/api/sale-set/drugs?have=v1']))
  await seeDrugs(its, 'v1', saved)
  its.stop()
  server.mockImplementation(down)
  const later = tab()
  await later.see(5, { is: 'no_answer' })
  await settled()
  expect([inSet(later), later.told.at(-1)!.drugPull, drugs.mock.calls.length]).toEqual(['v1', undefined, 2]) // nobody asked twice of a server that is down
})
test.each<[string, () => Promise<Response>, object]>([
  ['no net', down, { is: 'no_answer' }], ['a page of something else', async () => new Response('<html>'), { is: 'server_error' }], ['the device is asking already', async () => answer({ code: 'sale_set_busy' }, 429), { is: 'busy' }], ['nobody signed in any more', async () => answer({ code: 'signed_out' }, 401), { is: 'signed_out' }],
  ['a wrong answer', gives({ data: { conditions: 7 } }), { is: 'refused', because: 'wrong', where: '.data.conditions' }], ['another device', gives({ deviceId: 99 }), { is: 'refused', because: 'other_till' }],
])('OFF-01/S87 %s: the set to sell with is kept all the same, and the drugs of before stay', async (_, says, told) => {
  server.mockImplementation(async () => answer(sent(5)))
  drugs.mockImplementation(says)
  const its = tab()
  await its.see(5, saved)
  await seeDrugs(its, null, told)
  drugs.mockImplementation(gives())
  online()
  await seeDrugs(its, 'v1', saved)
  drugs.mockImplementation(says)
  server.mockImplementation(async () => answer(sent(6)))
  online()
  await its.see(6, saved)
  await seeDrugs(its, 'v1', told)
})
test('OFF-01/S87 a wrong set to sell with does not keep the drugs away, and one that cannot be read does not take the other away', async () => {
  server.mockImplementation(async () => answer(sent(5)))
  drugs.mockImplementation(gives())
  const its = tab()
  await seeDrugs(its, 'v1', saved)
  server.mockImplementation(async () => answer(sent(6, { productCount: 99 })))
  drugs.mockImplementation(gives({ version: 'v2' }))
  online()
  await seeDrugs(its, 'v2', saved)
  const real = IDBObjectStore.prototype.get
  vi.spyOn(IDBObjectStore.prototype, 'get').mockImplementation(function (this: IDBObjectStore, key) { return this.name === 'drugs' ? no('UnknownError')() : real.call(this, key) })
  server.mockImplementation(async () => answer(sent(7)))
  const later = tab()
  await later.see(7, saved)
  await its.see(7, expect.anything() as object)
  await settled()
  expect([inSet(its), inSet(later), later.told.at(-1)!.drugPull]).toEqual(['v2', null, { is: 'failed', because: 'storage', error: 'UnknownError' }])
})
test('OFF-01/S87 while others are always first it asks once more, and then the next time', async () => {
  server.mockImplementation(async () => answer(sent(5)))
  const other = saleStore(openStore({ name: `p${last}` })).drugs
  let n = 0
  drugs.mockImplementation(async () => { await other.take(drugsHere({ version: `o${++n}` }), await other.asking() as never); return answer(drugsHere()) })
  const its = tab()
  await seeDrugs(its, 'o2', { is: 'refused', because: 'unclear' })
  await settled()
  expect(asked()).toEqual(['/api/sale-set/drugs', '/api/sale-set/drugs?have=o1'])
})
test('OFF-01/S87 the set to sell with does not wait for drugs that do not come', async () => {
  server.mockImplementation(async () => answer(sent(5)))
  drugs.mockImplementation((_, init) => new Promise((_done, fail) => { init!.signal!.addEventListener('abort', () => fail(new DOMException('', 'AbortError'))) }))
  const its = tab()
  await until(() => expect(drugs).toHaveBeenCalledTimes(1))
  server.mockImplementation(async () => answer(sent(6)))
  online()
  await its.see(6, saved)
  await until(() => expect(drugs).toHaveBeenCalledTimes(2))
  its.stop()
  expect(drugs.mock.calls.map(([, init]) => init!.signal!.aborted)).toEqual([true, true])
})
test('OFF-01/S86 OFF-01/S87 a device that was revoked between the two forgets both, and drugs of another device are not given', async () => {
  server.mockImplementation(async () => answer(sent(5)))
  drugs.mockImplementation(gives())
  const its = tab()
  await seeDrugs(its, 'v1', saved)
  drugs.mockImplementation(async () => { server.mockImplementation(async () => revoked()); return revoked() })
  online()
  await its.see(null, { is: 'revoked', left: null })
  expect(await its.db.table('drugs').count()).toBe(0)
  server.mockImplementation(async () => answer(sent(6, { deviceId: 99 })))
  drugs.mockImplementation(down)
  online()
  await its.see(6, saved)
  await settled()
  expect(inSet(its)).toBeNull()
})
test('OFF-01/S87 while nobody is signed in the drugs are not asked for, and those of before stay', async () => {
  server.mockImplementation(async () => answer(sent(5)))
  drugs.mockImplementation(gives())
  const its = tab()
  await seeDrugs(its, 'v1', saved)
  server.mockImplementation(async () => answer({ code: 'signed_out' }, 401))
  online()
  await its.see(5, { is: 'signed_out' })
  await settled()
  expect([inSet(its), drugs.mock.calls.length]).toEqual(['v1', 1])
})
test('OFF-01/S87 no room for the drugs: that is told, and the set to sell with is kept', async () => {
  server.mockImplementation(async () => answer(sent(5)))
  drugs.mockImplementation(gives())
  const its = tab()
  await seeDrugs(its, 'v1', saved)
  const real = IDBObjectStore.prototype.put
  vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value) { return this.name === 'drugs' ? no('QuotaExceededError')() : real.call(this, value) })
  server.mockImplementation(async () => answer(sent(6)))
  drugs.mockImplementation(gives({ version: 'v2' }))
  online()
  await its.see(6, saved)
  await seeDrugs(its, 'v1', { is: 'failed', because: 'no_room', error: 'QuotaExceededError' })
})
const labelsHere = (more = {}) => labelSet({ deviceId: file.set.deviceId, products: file.set.products.flatMap((p) => (p.labelKey ? [{ ...ofProduct(p.id, ['LBL-90001']), labelKey: p.labelKey }] : [])), ...more })
const labelsAsked = () => labels.mock.calls.map(([url]) => url)
const seeLabels = (its: ReturnType<typeof tab>, times: number, labelPull: object | undefined) => until(() => expect([labels.mock.calls.length, its.told.at(-1)!.labelPull]).toEqual([times, labelPull]))
/** What this device says of a product, for the set that the page holds. */
const labelOf = (its: ReturnType<typeof tab>, id = 3) => saleStore(openStore({ name: `p${last}` })).labels.read(its.told.at(-1)!.set!, id)
const nextRound = async (its: ReturnType<typeof tab>, position: number, more = {}) => { server.mockImplementation(async () => answer(sent(position, { serverTime: `2026-06-15T05:00:${10 + position}Z`, ...more }))); online(); await its.see(position, saved); await settled() }
test('OFF-01/S374 OFF-01/S375 the labels come after the rest, and again only when a product, the central data or the time says so, with the versions that are here', async () => {
  server.mockImplementation(async () => { expect(labels).toHaveBeenCalledTimes(0); return answer(sent(5)) })
  drugs.mockImplementation(gives())
  labels.mockImplementation(async () => { expect(drugs).toHaveBeenCalledTimes(1); return answer(labelsHere()) })
  const its = tab()
  await seeLabels(its, 1, saved)
  expect(await labelOf(its)).toMatchObject({ is: 'known', labels: [{ code: 'LBL-90001' }] })
  await nextRound(its, 6, { products: file.set.products.map((p) => ({ ...p, tradeName: `Made-up ${p.id}`, fingerprint: `other-${p.id}` })) })
  expect(labelsAsked()).toEqual(['/api/sale-set/labels'])
  // 10 mg now in the set to sell with, and still 5 mg in the labels that are here.
  const other = { products: file.set.products.map((p) => (p.id === 3 ? { ...p, labelKey: 'other' } : p)) }
  labels.mockImplementation(down)
  await nextRound(its, 7, other)
  await seeLabels(its, 2, { is: 'no_answer' })
  expect([labelsAsked()[1], await labelOf(its), await labelOf(its, 2)]).toEqual(['/api/sale-set/labels?haveTexts=t1&haveProducts=p1', { is: 'unknown', because: 'other_product' }, expect.objectContaining({ is: 'known' })])
  labels.mockImplementation(async () => answer(labelsHere({ texts: null, productsVersion: 'p2', products: labelsHere().products!.map((p) => (p.id === 3 ? { ...p, labelKey: 'other' } : p)) })))
  await nextRound(its, 8, other)
  await seeLabels(its, 3, saved)
  expect(await labelOf(its)).toMatchObject({ is: 'known' })
  labels.mockImplementation(async () => answer(labelsHere({ texts: null, productsVersion: 'p2', products: null })))
  // Four hours after the round before: the wait is two to four, by chance.
  await nextRound(its, 9, { ...other, serverTime: '2026-06-15T09:00:20Z' })
  await seeLabels(its, 4, saved)
  await nextRound(its, 10, { ...other, serverTime: '2026-06-15T09:05:00Z' })
  expect(labels).toHaveBeenCalledTimes(4)
  // A label may be withdrawn in it.
  drugs.mockImplementation(gives({ data: null, centralVersion: 9 }))
  await nextRound(its, 11, { ...other, serverTime: '2026-06-15T09:10:00Z' })
  await seeLabels(its, 5, saved)
})
/** As the server sends them. All are made up. */
const customersHere = (more = {}) => ({ shopId: file.set.shopId, deviceId: file.set.deviceId, version: 'c1', serverTime: '2026-06-15T05:00:00Z', customers: [{ key: 'k1', name: 'ลูกค้าสมมติ ก', phone: '0800000001' }], ...more })
const seeCustomers = (its: ReturnType<typeof tab>, times: number, customerPull: object | undefined) => until(() => expect([customers.mock.calls.length, its.told.at(-1)!.customerPull]).toEqual([times, customerPull]))
/** So much later, by the clock of this device. */
const muchLater = (ms: number) => { const at = Date.now() + ms; vi.spyOn(Date, 'now').mockImplementation(() => at) }
const findHere = (its: ReturnType<typeof tab>) => saleStore(openStore({ name: `p${last}` })).customers.find(its.told.at(-1)!.set!, ['view-customers'], '0001')
test('CUS-02/S24 the customers come last in each round, with the version that is here, and a revoked device has none', async () => {
  server.mockImplementation(async () => answer(sent(5)))
  drugs.mockImplementation(gives())
  labels.mockImplementation(async () => { expect(customers).toHaveBeenCalledTimes(0); return answer(labelsHere()) })
  customers.mockImplementation(async () => { expect(labels).toHaveBeenCalledTimes(1); return answer(customersHere()) })
  const its = tab()
  await seeCustomers(its, 1, saved)
  customers.mockImplementation(async () => answer(customersHere({ customers: null, serverTime: '2026-06-15T05:05:00Z' })))
  muchLater(spacing)
  await nextRound(its, 6)
  await seeCustomers(its, 2, saved)
  expect(customers.mock.calls.map(([url]) => url)).toEqual(['/api/sale-set/customers', '/api/sale-set/customers?have=c1'])
  expect(await findHere(its)).toEqual({ is: 'searched', customers: [{ key: 'k1', name: 'ลูกค้าสมมติ ก', phoneEnd: '0001' }], isMore: false, asOf: Date.parse('2026-06-15T05:05:00Z') })
  const { set } = its.told.at(-1)!
  customers.mockImplementation(async () => revoked())
  muchLater(spacing)
  server.mockImplementationOnce(async () => answer(sent(7))).mockImplementation(async () => revoked())
  online()
  await its.see(null, { is: 'revoked', left: null })
  expect(await saleStore(openStore({ name: `p${last}` })).customers.find(set!, ['view-customers'], '0001')).toEqual({ is: 'no_list', because: 'not_come' })
})
test.each<[string, () => Promise<Response>, object]>([
  ['no net', down, { is: 'no_answer' }], ['a server of before', async () => answer({ code: 'not_found' }, 404), { is: 'server_error' }], ['it is asking already', async () => answer({ code: 'sale_set_busy' }, 429), { is: 'busy' }],
  ['it fails', async () => answer({ code: 'internal' }, 500), { is: 'server_error' }], ['a wrong answer', async () => answer(customersHere({ version: 'c2', customers: [{ key: 'k2' }] })), { is: 'refused', because: 'wrong', where: '.customers.0.name' }],
  ['a full disk', async () => {
    const { put } = IDBObjectStore.prototype
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, ...row) { if (this.name === 'customers') throw new DOMException('', 'QuotaExceededError'); return put.apply(this, row) })
    return answer(customersHere({ version: 'c2' }))
  }, { is: 'failed', because: 'no_room', error: 'QuotaExceededError' }],
])('CUS-02/S25 %s: the rest is as new as ever, and the customers of before can be found', async (_, says, told) => {
  server.mockImplementation(async () => answer(sent(5)))
  drugs.mockImplementation(gives())
  labels.mockImplementation(async () => answer(labelsHere()))
  customers.mockImplementation(async () => answer(customersHere()))
  const its = tab()
  await seeCustomers(its, 1, saved)
  customers.mockImplementation(says)
  muchLater(spacing)
  await nextRound(its, 6)
  await seeCustomers(its, 2, told)
  await nextRound(its, 6)
  expect(customers).toHaveBeenCalledTimes(2) // CUS-02/S34
  expect([its.now(), its.told.at(-1)!.drugPull, its.told.at(-1)!.labelPull, await labelOf(its), await findHere(its)]).toMatchObject([{ at: 6, pull: saved }, saved, saved, { is: 'known' }, { is: 'searched', customers: [{ key: 'k1' }] }])
})
test.each([{ installation: 'two' }, { deviceAddedAt: 60 }])('CUS-02/S28 a server with the same numbers that is another one, or gave them to another device, does not get the customers of before: %o', async (other) => {
  server.mockImplementation(async () => answer(sent(5, { installation: 'one', deviceAddedAt: 50 })))
  customers.mockImplementation(async () => answer(customersHere()))
  const its = tab()
  await seeCustomers(its, 1, saved)
  customers.mockImplementation(down)
  muchLater(spacing)
  await nextRound(its, 6, { installation: 'one', deviceAddedAt: 50 })
  await seeCustomers(its, 2, { is: 'no_answer' })
  expect(await its.db.table('customers').count()).toBe(2)
  await nextRound(its, 7, { installation: 'one', deviceAddedAt: 50, ...other })
  await seeCustomers(its, 3, { is: 'no_answer' })
  expect(await its.db.table('customers').count()).toBe(0)
})
test('CUS-02/S33 the customers here cannot be read: each round of prices is kept all the same, and then all of them come again', async () => {
  server.mockImplementation(async () => answer(sent(5)))
  customers.mockImplementation(async () => answer(customersHere()))
  const its = tab()
  await seeCustomers(its, 1, saved)
  for (const name of ['get', 'getAll', 'openCursor'] as const) {
    const was = IDBObjectStore.prototype[name] as (...args: unknown[]) => never
    vi.spyOn(IDBObjectStore.prototype, name).mockImplementation(function (this: IDBObjectStore, ...args: unknown[]) { if (this.name === 'customers') throw new DOMException('', 'UnknownError'); return was.apply(this, args) })
  }
  customers.mockImplementation(down)
  for (const position of [6, 7, 8]) await nextRound(its, position)
  vi.restoreAllMocks()
  customers.mockImplementation(async () => answer(customersHere()))
  await nextRound(its, 9)
  await until(() => expect(its.told.at(-1)!.customerPull).toEqual(saved))
  expect([customers.mock.calls.at(-1)![0], await findHere(its)]).toMatchObject(['/api/sale-set/customers', { is: 'searched', customers: [{ key: 'k1' }] }])
})
test('CUS-02/S33 nothing comes of the customers here: each round of prices is kept and told all the same', async () => {
  server.mockImplementation(async () => answer(sent(5)))
  customers.mockImplementation(async () => answer(customersHere()))
  const its = tab()
  await seeCustomers(its, 1, saved)
  let free!: () => void
  const isHeld = its.db.transaction('rw', 'customers', () => Dexie.waitFor(new Promise<void>((done) => { free = done }), 60_000))
  try { for (const position of [6, 7, 8]) await nextRound(its, position) } finally { free(); await isHeld }
  expect(await findHere(its)).toMatchObject({ is: 'searched' })
})
test.each(['nothing comes of', 'nobody can read', 'there is no room for'])('CUS-02/S48 %s the customers that were added here: each round of prices is kept and told all the same', async (what) => {
  server.mockImplementation(async () => answer(sent(5)))
  const its = tab()
  await its.see(5, saved)
  const add = () => saleStore(openStore({ name: `p${last}` })).customers.add(its.told.at(-1)!.set!, ['view-customers'], { name: 'ลูกค้าสมมติ ข', phone: '', by: 1, at: Date.now() })
  expect(await add()).toMatchObject(saved)
  customers.mockImplementation(async () => answer(customersHere()))
  let free = undefined as (() => void) | undefined
  const isHeld = what === 'nothing comes of' ? its.db.transaction('rw', 'newCustomers', () => Dexie.waitFor(new Promise<void>((done) => { free = done }), 60_000)) : undefined
  const broken = what === 'nobody can read' ? ['get', 'getAll', 'getAllKeys', 'count', 'openCursor'] as const : what === 'there is no room for' ? ['add', 'put'] as const : []
  for (const name of broken) {
    const was = IDBObjectStore.prototype[name] as (...args: unknown[]) => never
    vi.spyOn(IDBObjectStore.prototype, name).mockImplementation(function (this: IDBObjectStore, ...args: unknown[]) { if (this.name === 'newCustomers') throw new DOMException('', name === 'add' || name === 'put' ? 'QuotaExceededError' : 'UnknownError'); return was.apply(this, args) })
  }
  try {
    for (const position of [6, 7, 8]) await nextRound(its, position)
    if (broken.length) expect((await add()).is).toBe(what === 'nobody can read' ? 'saved' : 'failed')
    if (broken.length) await until(async () => expect(await findHere(its)).toMatchObject({ is: 'searched', customers: [{ key: 'k1' }] })) // they come after the prices
  } finally { free?.(); await isHeld }
})
test('CUS-02/S25 the next round of prices does not wait for the customers', async () => {
  server.mockImplementation(async () => answer(sent(5)))
  customers.mockImplementation((_, options) => new Promise((__, fail) => { options!.signal!.addEventListener('abort', () => fail(new DOMException('', 'AbortError'))) }))
  const its = tab()
  await until(() => expect(customers).toHaveBeenCalledTimes(1))
  await nextRound(its, 6)
  await until(() => expect(customers).toHaveBeenCalledTimes(2))
  expect(its.told.at(-1)!.customerPull).toBeUndefined()
})
test.each<[string, () => Promise<Response>, object]>([
  ['no net', down, { is: 'no_answer' }], ['the device is asking already', async () => answer({ code: 'labels_busy' }, 429), { is: 'busy' }], ['it fails', async () => answer({ code: 'internal' }, 500), { is: 'server_error' }],
  ['a wrong answer', async () => answer(labelsHere({ textsVersion: 't2', texts: [] })), { is: 'refused', because: 'wrong', where: '.products.0' }],
])('OFF-01/S374 %s: the rest is kept all the same, the labels of before stay, and it asks again the next time', async (_, says, told) => {
  drugs.mockImplementation(gives())
  labels.mockImplementation(async () => answer(labelsHere()))
  server.mockImplementation(async () => answer(sent(5)))
  const its = tab()
  await seeLabels(its, 1, saved)
  labels.mockImplementation(says)
  await nextRound(its, 6, { serverTime: '2026-06-16T05:00:00Z' })
  await seeLabels(its, 2, told)
  await seeDrugs(its, 'v1', saved)
  expect(await labelOf(its)).toMatchObject({ is: 'known' })
  await nextRound(its, 7, { serverTime: '2026-06-16T05:05:00Z' })
  await seeLabels(its, 3, told)
})
test('OFF-01/S374 the set to sell with does not wait for labels that do not come, and without a server nobody asks for them', async () => {
  server.mockImplementation(async () => answer(sent(5)))
  drugs.mockImplementation(gives())
  labels.mockImplementation((_, init) => new Promise((_done, fail) => { init!.signal!.addEventListener('abort', () => fail(new DOMException('', 'AbortError'))) }))
  const its = tab()
  await until(() => expect(labels).toHaveBeenCalledTimes(1))
  server.mockImplementation(async () => answer(sent(6)))
  online()
  await its.see(6, saved)
  await until(() => expect(labels).toHaveBeenCalledTimes(2))
  for (const says of [down, async () => answer({ code: 'signed_out' }, 401)]) {
    server.mockImplementation(says)
    online()
    await until(() => expect(its.now().pull).toEqual({ is: says === down ? 'no_answer' : 'signed_out' }))
    await settled()
  }
  expect(labels).toHaveBeenCalledTimes(2)
})
/** Product 3 with a choice of the shop, and the others as they were. */
const chose = (mark: string) => (id: number, key: string | null | undefined) => (id === 3 ? `${key}.${mark}` : key)
const goodsAfter = (mark: string) => ({ products: file.set.products.map((p) => ({ ...p, labelKey: chose(mark)(p.id, p.labelKey) })) })
const labelsAfter = (mark: string, more = {}) => labelsHere({ products: labelsHere().products!.map((p) => ({ ...p, labelKey: chose(mark)(p.id, p.labelKey), ...(p.id === 3 && { chosen: [{ code: 'LBL-90001', audience: 'any', symptom: null, version: 1 }] }) })), ...more })
test('OFF-01/S374 OFF-01/S386 a pharmacist chose a label and then the labels do not come: those of before are still there for both products, and it asks until they come', async () => {
  drugs.mockImplementation(gives())
  server.mockImplementation(async () => answer(sent(5, goodsAfter('a'))))
  labels.mockImplementation(async () => answer(labelsAfter('a')))
  const its = tab()
  await seeLabels(its, 1, saved)
  const both = async () => (await Promise.all([labelOf(its), labelOf(its, 2)])).map((here) => (here.is === 'known' ? [here.labels.map(({ code }) => code), here.chosen === null ? 'not known' : (here.chosen?.length ?? 0)] : here.because))
  expect(await both()).toEqual([[['LBL-90001'], 1], [['LBL-90001'], 0]])
  labels.mockImplementation(down)
  for (const n of [1, 2]) {
    await nextRound(its, 5 + n, goodsAfter('b'))
    await seeLabels(its, 1 + n, { is: 'no_answer' })
    expect(await both()).toEqual([[['LBL-90001'], 'not known'], [['LBL-90001'], 0]])
  }
  labels.mockImplementation(async () => answer(labelsAfter('b', { texts: null, productsVersion: 'p2' })))
  await nextRound(its, 8, goodsAfter('b'))
  await seeLabels(its, 4, saved)
  expect(await both()).toEqual([[['LBL-90001'], 1], [['LBL-90001'], 0]])
})
test.each<[string, () => Promise<Response>, object]>([['do not come', down, { is: 'no_answer' }], ['are being asked for already', async () => answer({ code: 'drugs_busy' }, 429), { is: 'busy' }]])('OFF-01/S374 the drugs %s: the labels are asked for all the same', async (_, says, told) => {
  server.mockImplementation(async () => answer(sent(5)))
  drugs.mockImplementation(says)
  labels.mockImplementation(async () => answer(labelsHere()))
  const its = tab()
  await seeLabels(its, 1, saved)
  expect([its.told.at(-1)!.drugPull, (await labelOf(its)).is]).toEqual([told, 'known'])
})
test('OFF-01/S375 another tab got the labels since this one could not: it does not ask, and does not say any more that it could not', async () => {
  server.mockImplementation(async () => answer(sent(5)))
  drugs.mockImplementation(gives())
  labels.mockImplementation(async () => answer({ code: 'labels_busy' }, 429))
  const its = tab()
  await seeLabels(its, 1, { is: 'busy' })
  const other = saleStore(openStore({ name: `p${last}` })).labels
  expect(await other.take(labelsHere(), (await other.asking(its.told.at(-1)!.set!, drugSet().centralVersion)) as never)).toEqual(saved)
  await nextRound(its, 6)
  await seeLabels(its, 1, saved)
})
test('OFF-01/S372 another tab keeps labels meanwhile: it asks once more. A device that was revoked forgets them too', async () => {
  server.mockImplementation(async () => answer(sent(5)))
  drugs.mockImplementation(gives())
  const other = saleStore(openStore({ name: `p${last}` })).labels
  const its = tab()
  labels.mockImplementation(async () => { const before = await other.asking({ ...its.told.at(-1)!.set!, epoch: `o${labels.mock.calls.length}` }, null); await other.take(labelsHere(), before as never); return answer(labelsHere()) })
  await seeLabels(its, 2, { is: 'refused', because: 'unclear' })
  labels.mockImplementation(async () => { server.mockImplementation(async () => revoked()); return revoked() })
  online()
  await its.see(null, { is: 'revoked', left: null })
  expect(await its.db.table('labels').count()).toBe(0)
})
test('OFF-01/S55 a page that is closed while it waits does not leave the store open', async () => {
  const late = waiting()
  const its = tab()
  await until(() => expect(server).toHaveBeenCalledTimes(1))
  its.stop()
  its.db.close()
  late(answer(sent(5)))
  const opened = openStore({ name: `p${last}` })
  const store = saleStore(opened)
  let read!: (kept: Kept) => void
  const reads = vi.fn(() => new Promise<Kept>((done) => { read = done }))
  const stop = keepSaleData({ store: { ...store, read: reads }, shopId: mine.shopId, tell: () => {}, wait: 0 })
  await until(() => expect(reads).toHaveBeenCalled())
  stop()
  opened.db.close()
  read({ is: 'ready', ...(sent(5) as never as SaleSet) })
  await settled()
  const early = openStore({ name: `p${last}` })
  keepSaleData({ store: saleStore(early), shopId: mine.shopId, tell: () => {} })()
  early.db.close()
  await settled()
  expect([its.db, opened.db, early.db].map((db) => db.isOpen())).toEqual([false, false, false])
  expect([await store.asking(), opened.db.isOpen()]).toEqual([{ is: 'failed', because: 'storage', error: 'AbortError' }, false])
})

type Whole = ReturnType<typeof sent>
const had = (call = -1) => (JSON.parse(changes.mock.calls.at(call)![1]!.body as string) as { products: { id: number; fingerprint: string }[] }).products
/** As the server compares it: by the fingerprints that came. */
function changed(now: Whole, its = had()) {
  const [then, ids] = [new Map(its.map((p) => [p.id, p.fingerprint])), new Set(now.products.map((p) => p.id))]
  const products = now.products.filter((p) => then.get(p.id) !== p.fingerprint)
  return { ...now, products, lots: now.lots.filter((l) => products.some((p) => p.id === l.productId)), goneProducts: [...then.keys()].filter((id) => !ids.has(id)) }
}
const [one, , three] = file.set.products
/** 1 has another name, 2 is gone, 3 lost two lots, and the rest are as they were. */
const next = (position = 6, more = {}) => {
  const products = [{ ...one!, fingerprint: 'new-1', tradeName: 'Made-up A2' }, { ...three!, fingerprint: 'new-3' }, ...file.set.products.slice(3)]
  return sent(position, { products, lots: file.set.lots.slice(0, 1), productCount: products.length, lotCount: 1, ...more }) as Whole
}
const names = (its: ReturnType<typeof tab>) => its.told.at(-1)!.set?.products.map((p) => p.tradeName)
const calls = () => [server.mock.calls.length, changes.mock.calls.length]
async function sells(more?: Parameters<typeof tab>[1]) {
  server.mockImplementation(async () => answer(sent(5)))
  const its = tab(mine.shopId, more)
  await its.see(5, saved)
  return its
}

test('OFF-01/S110 OFF-01/S118 after a whole set it asks for only what changed, keeps the same as all of it would be, and then asks for the drugs', async () => {
  const its = await sells()
  changes.mockImplementation(async () => answer(changed(next())))
  drugs.mockImplementation(gives())
  online()
  await its.see(6, saved)
  expect(had()).toEqual(file.set.products.map(({ id, fingerprint }) => ({ id, fingerprint })))
  expect(changes.mock.calls[0]).toMatchObject(['/api/sale-set/changes', { method: 'POST', cache: 'no-store' }])
  await seeDrugs(its, 'v1', saved)
  const { is: _, drugs: __, ...kept } = { is: 0, ...its.told.at(-1)!.set! }
  // These two are kept apart, as they stay when the rest is cleared (origin.ts).
  const { installation, deviceAddedAt } = (await its.db.table('server').get('origin')) as SaleSet
  Object.assign(kept, { installation, deviceAddedAt })
  expect(kept).toEqual(readSent(next()).data)
  changes.mockImplementation(async () => answer(changed(next(7, { settings: { ...file.set.settings, needsShift: true } }))))
  online()
  await its.see(7, saved)
  expect([had().find((p) => p.id === one!.id), its.told.at(-1)!.set!.settings.needsShift, calls()]).toEqual([{ id: one!.id, fingerprint: 'new-1' }, true, [1, 2]])
})

test('OFF-01/S422 what the shop wants stricter is kept, changes with what only changed, and does not stay when a set comes without it', async () => {
  const its = await sells()
  const kept = async () => { const { blocksOverCeiling, asksPinAgain } = ((await its.db.table('sale').get('set 2')) as SaleSet).settings; return [blocksOverCeiling, asksPinAgain] }
  expect(await kept()).toEqual([false, false])
  for (const [i, now] of [[true, false], [false, true], [undefined, undefined]].entries()) {
    const [blocksOverCeiling, asksPinAgain] = now
    changes.mockImplementation(async () => answer(changed(next(6 + i, { settings: { ...file.set.settings, blocksOverCeiling, asksPinAgain } }))))
    online()
    await its.see(6 + i, saved)
    // A page that is opened later reads what is kept.
    const later = tab()
    await until(() => expect(later.told.at(-1)!.set).toBeTruthy())
    const { settings } = later.told.find(({ set }) => set)!.set!
    later.stop()
    expect([await kept(), [settings.blocksOverCeiling, settings.asksPinAgain]]).toEqual([now, now])
  }
})

test('OFF-01/S111 another tab was first: it asks for what changed once more, and not for all of it', async () => {
  const [slow, quick] = [await sells(), await sells()]
  const before = calls()
  let say!: () => void
  changes.mockImplementationOnce(() => new Promise((done) => { const late = changed(sent(5)); say = () => done(answer(late)) }))
  changes.mockImplementation(async () => answer(changed(next())))
  online() // the first tab waits, and the other one gets its answer
  await until(() => expect(slow.now().at).toBe(6))
  say()
  await until(() => expect(calls()[1]).toBe(before[1]! + 3))
  await settled()
  await slow.see(6, saved)
  await quick.see(6, saved)
  expect([names(slow)![0], calls()]).toEqual(['Made-up A2', [before[0], before[1]! + 3]])
})
test.each([['a shop', { shopId: 77 }], ['a device', { deviceId: 99 }]])('OFF-01/S111 what changed for %s that is another one goes onto nothing', async (_, who) => {
  const its = await sells()
  server.mockImplementation(down)
  changes.mockImplementation(async () => answer(changed(next(6, who))))
  online()
  await its.see(null, { is: 'no_answer' })
  expect([await its.db.table('products').count(), await its.db.table('lots').count()]).toEqual([0, 0])
})
test('OFF-01/S111 a device that was revoked hears it also when it asks for what changed', async () => {
  const its = await sells()
  changes.mockImplementation(async () => revoked())
  online()
  await its.see(null, { is: 'revoked', left: null })
  expect(calls()).toEqual([1, 1])
})

test.each<[string, () => Response]>([
  ['fewer products than there are', () => answer({ ...changed(next()), productCount: 9 })], ['another count of lots', () => answer({ ...changed(next()), lotCount: 2 })], ['no counts', () => answer({ ...changed(next()), lotCount: undefined })],
  ['something that cannot be read', () => answer({ ...changed(next()), products: [{ id: 1 }] })], ['another epoch', () => answer(changed(next(1, { epoch: 'restored' })))],
  ['no', () => answer({ code: 'invalid' }, 422)], ['that there is no such thing', () => answer({}, 404)],
])('OFF-01/S111 OFF-01/S112 the server says %s: all of it comes in the same round', async (_, says) => {
  const its = await sells()
  const all = next(7, { epoch: 'restored' })
  server.mockImplementation(async () => answer(all))
  changes.mockImplementation(async () => says())
  online()
  await its.see(7, saved)
  expect([its.told.some(({ set }) => set?.position === 6 || set?.position === 1), calls()]).toEqual([false, [2, 1]])
})
test('OFF-01/S112 while all of it is wrong too, the set before stays, and it does not go on asking', async () => {
  const its = await sells()
  server.mockImplementation(async () => answer(next(6, { productCount: 9 })))
  changes.mockImplementation(async () => answer({}))
  online()
  await its.see(5, { is: 'refused', because: 'wrong', wrong: [{ what: 'set', id: null, name: null, because: 'not_all', where: '.productCount' }] })
  await settled()
  expect(calls()).toEqual([2, 1])
})

test.each([['gives the keys', true], ['is from before labelKey', false]])('OFF-01/S373 a page of the version before kept the set, without the keys: the next page sells from it, and asks once for those products when the server %s', async (_, isNew) => {
  const now = (position: number) => sent(position, { serverTime: `2026-06-15T05:00:0${position}Z`, ...(!isNew && { products: file.set.products.map(({ labelKey: _key, ...p }) => p) }) }) as Whole
  const old = await sells()
  await settled()
  old.stop()
  labels.mockClear()
  // As that page leaves it: with every fingerprint of now.
  await old.db.table('products').toCollection().modify((p) => { delete p.labelKey })
  await old.db.table('sale').where('key').startsWith('set').modify((row) => { delete row.hasKeys })
  drugs.mockImplementation(gives())
  labels.mockImplementation(async () => answer(labelsHere()))
  let say!: () => void
  changes.mockImplementationOnce(() => new Promise((done) => { say = () => done(answer(changed(now(6)))) }))
  const its = tab()
  await until(() => expect([its.now().at, changes.mock.calls.length]).toEqual([5, 1]))
  expect(had()).toEqual([])
  say()
  await its.see(6, saved)
  await seeDrugs(its, 'v1', saved)
  await settled()
  const isHere = async () => (await labelOf(its)).is
  if (isNew) await until(async () => expect(await isHere()).toBe('known'))
  changes.mockImplementation(async () => answer(changed(now(7))))
  online()
  await its.see(7, saved)
  await settled()
  expect([had().length, changed(now(7)).products, calls(), labels.mock.calls.length, await isHere()]).toEqual([5, [], [1, 2], isNew ? 1 : 0, isNew ? 'known' : 'unknown'])
})

test.each([['gives them', true], ['is from before them', false]])('OFF-01/S405 a page of the version before kept the set, without pictures and quick buttons: the next page sells from it, and asks once for all products when the server %s', async (_, isNew) => {
  const now = (position: number) => sent(position, { serverTime: `2026-06-15T05:00:0${position}Z`, products: file.set.products.map(({ pictureId: _picture, isQuick: _quick, ...p }: (typeof file.set.products)[number] & { pictureId?: number; isQuick?: boolean }) => (isNew && p.id === 3 ? { ...p, pictureId: 7, isQuick: true } : p)) }) as Whole
  const old = await sells()
  await settled()
  old.stop()
  // As that page leaves it: with every fingerprint of now, and it knew labelKey.
  await old.db.table('products').toCollection().modify((p) => { delete p.pictureId; delete p.isQuick })
  await old.db.table('sale').where('key').startsWith('set').modify((row) => { row.hasKeys = true })
  let say!: () => void
  changes.mockImplementationOnce(() => new Promise((done) => { say = () => done(answer(changed(now(6)))) }))
  const its = tab()
  await until(() => expect([its.now().at, changes.mock.calls.length]).toEqual([5, 1]))
  expect(had()).toEqual([])
  say()
  await its.see(6, saved)
  const third = (await its.db.table('products').get(3)) as { pictureId?: number; isQuick?: boolean }
  expect([third.pictureId, third.isQuick]).toEqual(isNew ? [7, true] : [undefined, undefined])
  await settled()
  changes.mockImplementation(async () => answer(changed(now(7))))
  online()
  await its.see(7, saved)
  await settled()
  expect([had().length, calls()]).toEqual([5, [1, 2]])
})

test('POS-03/S153 a page of the version before kept the set, without what a product replaces: the next page asks once for all products', async () => {
  const replaces = [{ productId: 90, unitId: 4, factor: 10 }]
  const now = (position: number) => sent(position, { serverTime: `2026-06-15T05:00:0${position}Z`, products: file.set.products.map((p) => (p.id === 3 ? { ...p, replaces } : p)) }) as Whole
  const old = await sells()
  await settled()
  old.stop()
  await old.db.table('sale').where('key').startsWith('set').modify((row) => { row.hasKeys = 2 })
  changes.mockImplementationOnce(async () => answer(changed(now(6))))
  const its = tab()
  await its.see(6, saved)
  expect([had(), ((await its.db.table('products').get(3)) as { replaces?: object }).replaces]).toEqual([[], replaces])
  await settled()
  changes.mockImplementation(async () => answer(changed(now(7))))
  online()
  await its.see(7, saved)
  expect(had()).toHaveLength(5)
})

const laterAt = (position: number) => sent(position, { serverTime: `2026-06-15T05:00:0${position}Z` }) as Whole
test('OFF-01/S428 a page of the version before kept the set, without the numbers on the boxes: the next page sells from it, and asks once for all products', async () => {
  const old = await sells()
  await settled()
  old.stop()
  await old.db.table('lots').toCollection().modify((l) => { delete l.lotNo })
  await old.db.table('sale').where('key').startsWith('set').modify((row) => { row.hasKeys = 3 })
  const numbers = async (its: typeof old) => (await its.db.table<{ lotNo?: string | null }>('lots').toArray()).map(({ lotNo }) => lotNo)
  changes.mockImplementationOnce(async () => answer(changed(laterAt(6))))
  const its = tab()
  expect(await numbers(its)).toEqual([undefined, undefined, undefined])
  await its.see(6, saved)
  expect([had(), await numbers(its)]).toEqual([[], ['L1', null, 'L3']])
  await settled()
  changes.mockImplementation(async () => answer(changed(laterAt(7))))
  online()
  await its.see(7, saved)
  expect([had().length, calls()]).toEqual([5, [1, 2]])
})

const at = (ms: number) => ({ serverTime: new Date(Date.parse(file.set.serverTime) + ms).toISOString() })
test('OFF-01/S113 all of it comes again twelve hours after it did, by the clock of the server, and when that went back', async () => {
  const its = await sells()
  const goes = async (position: number, ms: number, want: number[]) => {
    server.mockImplementation(async () => answer(sent(position, at(ms))))
    changes.mockImplementation(async () => answer(changed(sent(position, at(ms)))))
    online()
    await its.see(position, saved)
    await until(() => expect(calls(), `${position}`).toEqual(want))
    await settled()
  }
  await goes(6, wholeEvery - 1, [1, 1])
  await goes(7, wholeEvery, [1, 2])
  await goes(8, wholeEvery + 1, [2, 3])
  await goes(9, wholeEvery, [2, 4])
  await goes(10, wholeEvery, [3, 5])
  await its.db.table('lots').limit(1).delete()
  await goes(11, wholeEvery, [4, 5])
})
const fingerprints = (length: number) => Array.from({ length }, (_, i) => ({ id: i + 1, fingerprint: 'made-up' }))
async function asks(length: number) {
  server.mockClear()
  changes.mockClear()
  server.mockImplementation(async () => answer(sent(5)))
  const told = madeUp({ asking: async () => ({ ...nothing, till: null, products: fingerprints(length), sinceWhole: 0 }), change: async () => ({ is: 'saved' }), take: async () => ({ is: 'saved' }) })
  changes.mockImplementation(async () => answer(sent(5)))
  await until(() => expect(told.at(-1)!.pull).toEqual(saved))
  return calls()
}
test('OFF-01/S113 with more products than the server takes the fingerprints of, all of it is asked for and nothing else', async () => {
  expect([await asks(20_000), await asks(20_001)]).toEqual([[0, 1], [1, 0]])
})

test.each<[string, () => Promise<Response>, string]>([
  ['it is asking already', async () => answer({ code: 'sale_set_busy' }, 429), 'busy'], ['the server is wrong', async () => answer({ code: 'internal' }, 500), 'server_error'],
  ['something else answers', async () => new Response('<html>'), 'server_error'], ['there is no net', down, 'no_answer'], ['nobody is signed in', async () => answer({ code: 'signed_out' }, 401), 'signed_out'],
])('OFF-01/S115 %s: that is told, the set stays, and the next round asks for what changed', async (_, says, is) => {
  const its = await sells()
  changes.mockImplementation(says)
  drugs.mockClear()
  online()
  await its.see(5, { is })
  await settled()
  expect([calls(), drugs.mock.calls.length]).toEqual([[1, 1], 0])
  changes.mockImplementation(async () => answer(changed(sent(6))))
  server.mockImplementation(async () => answer(sent(6)))
  online()
  await its.see(6, saved)
  expect(calls()).toEqual([1, 2])
})

const round = async (its: ReturnType<typeof tab>, position: number, pull: object, want: number[]) => {
  const all = [{ at: position, pull }, want]
  online()
  await until(() => expect([its.now(), calls()]).toEqual(all))
  await settled()
  expect([its.now(), calls()]).toEqual(all)
}
const wrongServer = async () => answer({}, 500)
test.each<[string, typeof fetch, string]>([['cut off', down, 'no_answer'], ['answered with an error', wrongServer, 'server_error']])('OFF-01/S119 what changed is %s each time: from the second time on all of it is asked for too', async (_, says, is) => {
  const its = await sells()
  changes.mockImplementation(says)
  server.mockImplementation(async () => answer(sent(6)))
  await round(its, 5, { is }, [1, 1])
  await round(its, 6, saved, [2, 2])
  server.mockImplementation(async () => answer({ code: 'sale_set_busy' }, 429)) // that way fails now, and is still tried
  await round(its, 6, { is: 'busy' }, [3, 3])
  server.mockImplementation(async () => answer(sent(7)))
  await round(its, 7, saved, [4, 4])
  changes.mockImplementation(async () => answer(changed(sent(8))))
  await round(its, 8, saved, [4, 5])
  changes.mockImplementation(says)
  await round(its, 8, { is }, [4, 6]) // counted anew
})
test('OFF-01/S119 a row here that is damaged does not keep the new data away', async () => {
  const its = await sells()
  await its.db.table('products').where('id').equals(one!.id).modify((row) => { delete row.units })
  changes.mockImplementation(async () => answer(changed(sent(6))))
  server.mockImplementation(async () => answer(sent(6)))
  await round(its, 5, { is: 'failed', because: 'storage', error: 'TypeError' }, [1, 1])
  await round(its, 6, saved, [2, 2])
  expect(its.told.at(-1)!.set!.products[0]!.units).toHaveLength(2)
})
const later = (position: number, more = {}) => next(position, { ...at(wholeEvery + position), ...more })
test('OFF-01/S119 after twelve hours all of it fails each time: what changed still comes, as that something may not be sold', async () => {
  const its = await sells()
  changes.mockImplementation(async () => answer(changed(later(6))))
  await round(its, 6, saved, [1, 1])
  for (const [i, says] of [down, wrongServer, async () => answer({}, 429)].entries()) {
    server.mockImplementation(says)
    const products = later(6).products.map((p) => (p.id === three!.id ? { ...p, fingerprint: `suspended-${i}`, cannotSellBecause: ['suspended'], timesSold: i } : p))
    changes.mockImplementation(async () => answer(changed(later(7 + i, { products }))))
    await round(its, 7 + i, saved, [2 + i, 2 + i])
    expect(its.told.at(-1)!.set!.products.find((p) => p.id === three!.id)).toMatchObject({ cannotSellBecause: ['suspended'], timesSold: i })
  }
})
test('OFF-01/S119 a net that was away for many rounds comes back: only what changed is asked for', async () => {
  const its = await sells()
  server.mockImplementation(down)
  changes.mockImplementation(down)
  for (const n of [1, 2, 3, 4]) await round(its, 5, { is: 'no_answer' }, [n, n])
  changes.mockImplementation(async () => answer(changed(next(6, at(wholeEvery * 5)))))
  server.mockImplementation(async () => answer(next(6)))
  await round(its, 6, saved, [4, 5])
  vi.advanceTimersByTime(every - 1)
  await settled()
  expect(calls()).toEqual([4, 5])
})

const hangs: typeof fetch = (_, init) => new Promise((_done, fail) => { const { signal } = init!; signal!.addEventListener('abort', () => fail(signal!.reason as Error)) })
test('OFF-01/S116 a server that never answers is given up in time, whatever was asked, and the next round goes on', async () => {
  server.mockImplementation(hangs)
  const its = tab(mine.shopId, { wait: 0, within: 60 })
  await its.see(null, { is: 'no_answer' })
  server.mockImplementation(async () => answer(sent(5)))
  drugs.mockImplementation(hangs)
  online()
  await its.see(5, saved)
  await seeDrugs(its, null, { is: 'no_answer' })
  changes.mockImplementation(hangs)
  online()
  await its.see(5, { is: 'no_answer' })
  server.mockImplementation(async () => answer(sent(6)))
  online()
  await its.see(6, saved)
  expect(calls()).toEqual([3, 2])
})

test('OFF-01/S117 a tab from before this one was made takes turns with it, and both sell all the time', async () => {
  const its = await sells()
  await its.db.table('bills').add({ id: 'b1', state: 'waiting' })
  // As that one keeps it: all of it, without what is new in the row.
  await its.db.table('sale').where('key').equals('set 2').modify((row) => { delete row.mark; delete row.wholeAt; row.position = 6 })
  await its.see(6, saved)
  server.mockImplementation(async () => answer(sent(7)))
  online()
  await its.see(7, saved)
  expect([calls(), its.told.slice(its.told.findIndex(({ set }) => set)).every(({ set }) => set), await its.db.table('bills').count()]).toEqual([[2, 1], true, 1])
})

/** Another tab, in which somebody leaves the shop account. */
const leave = async () => { const { db, inOne, watch } = openStore({ name: `p${last}` }); stops.push(() => db.close()); return forgetter(saleStore({ db, inOne, watch })).forget({ gone: null, but: null }) }
const counts = (db: ReturnType<typeof tab>['db']) => Promise.all(['sale', 'products', 'lots', 'drugs'].map((name) => db.table(name).count()))

test('OFF-01/S135 what was asked for before everything was cleared, and comes after, is not kept: all of a set, what changed, the drugs and the numbers', async () => {
  const opened = openStore({ name: `p${last}` })
  stops.push(() => opened.db.close())
  const [store, series, who] = [saleStore(opened), seriesStore(opened), { shopId: 1, code: 'A' }]
  // Nothing was here: only that everything was cleared since tells it.
  const early = (await store.asking()) as Asked
  const same = (await store.asking()) as Asked
  expect(await store.take(sent(5), early)).toEqual(saved)
  expect(await store.take(sent(5), same)).toEqual(saved) // another tab that asked at the same time
  const [askedSet, drugsAsked, seriesAsked] = [(await store.asking()) as Asked, { mark: null, version: null }, (await series.asking(who)) as AskedSeries]
  expect(await leave()).toEqual(saved)
  const { deviceId } = file.set
  const answers = [
    await store.take(sent(9), early), await store.take(sent(9), askedSet), await store.change({ ...file.set, position: 9, products: [], lots: [], goneProducts: [] }, askedSet),
    await store.drugs.take(drugSet({ deviceId }), drugsAsked), await series.take({ shopId: 1, deviceId, series: 'A2', isLast: true }, seriesAsked, who),
  ]
  expect(answers).toEqual(answers.map(() => ({ is: 'refused', because: 'other_till' })))
  expect([await counts(opened.db), await opened.db.table('numbers').count()]).toEqual([[0, 0, 0, 0], 0])
  // Asked after it: this counts.
  expect(await store.take(sent(9), (await store.asking()) as Asked)).toEqual(saved)
})
test.each([true, false])('OFF-01/S135 a page that still waits while somebody leaves in another tab keeps nothing of the answer (something was here: %s)', async (isFull) => {
  server.mockImplementation(async () => answer(sent(5)))
  if (isFull) await tab().see(5, saved)
  stops.pop()?.()
  const { calls: { length } } = server.mock
  const late = waiting()
  const its = tab()
  await until(() => expect(server).toHaveBeenCalledTimes(length + 1))
  expect(await leave()).toEqual(saved)
  server.mockImplementation(async () => answer({ code: 'signed_out' }, 401))
  late(answer(sent(6)))
  await its.see(null, { is: 'signed_out' })
  expect([(await counts(its.db)).slice(1), await its.db.table('sale').get('till')]).toEqual([[0, 0, 0], undefined])
})

test('OFF-01/S134 whoever still tries to clear does not take the new set of a tab that is done with it', async () => {
  server.mockImplementation(async () => answer(sent(5)))
  const its = tab()
  await its.see(5, saved)
  const store = saleStore(openStore({ name: `p${last}` }))
  let turn!: () => void
  const waits = new Promise<void>((done) => { turn = done })
  const slow = forgetter({ belongTo: async (...how) => { await waits; return store.belongTo(...how) } }).forget({ gone: null, but: null })
  expect(await leave()).toEqual(saved)
  server.mockImplementation(async () => answer(sent(6, { deviceId: 99 })))
  vi.advanceTimersByTime(every)
  await its.see(6, saved)
  turn()
  expect(await slow).toEqual(saved)
  await settled()
  expect([its.now().at, await its.db.table('products').count()]).toEqual([6, 5])
})

test('OFF-01/S136 the time that comes with the set of another device is not cleared with the one before', async () => {
  const clock = saleClock()
  const [first, second] = [Date.parse('2026-06-15T05:00:00Z'), Date.parse('2026-06-15T04:00:00Z')]
  server.mockImplementation(async () => answer(sent(5)))
  const its = tab(mine.shopId, { wait: 0, hear: (time) => clock.hear(time) })
  await its.see(5, saved)
  expect(clock.bothSaid().server).toBe(first)
  server.mockImplementation(async () => answer(sent(6, { deviceId: 99, serverTime: '2026-06-15T04:00:00Z' })))
  dispatchEvent(new Event('online'))
  await its.see(6, saved)
  expect([clock.bothSaid().server, clock.wentBack()]).toEqual([second, null])
  server.mockImplementation(async () => revoked())
  dispatchEvent(new Event('online'))
  await its.see(null, { is: 'revoked', left: null })
  expect([localStorage.getItem('pharmaflow-sale-clock'), clock.silence()]).toEqual([null, null])
})

test('OFF-01/S143 something in between that does not take what changed is not waited for: all of it comes in the same round', async () => {
  server.mockImplementation(async () => answer(sent(5)))
  const its = tab()
  await its.see(5, saved)
  let position = 5
  for (const [status, told, times] of [[413, saved, 1], [404, saved, 1], [401, { is: 'server_error' }, 0], [429, { is: 'server_error' }, 0]] as const) {
    server.mockReset().mockImplementation(async () => answer(sent(position)))
    changes.mockReset().mockImplementation(async () => answer({ ...file.set, products: [], lots: [], goneProducts: [], position }))
    vi.advanceTimersByTime(every) // a round that goes well
    await until(() => expect(changes).toHaveBeenCalledTimes(1))
    await its.see(position, saved)
    position += times
    server.mockClear()
    changes.mockReset().mockImplementation(async () => new Response('<html>', { status }))
    vi.advanceTimersByTime(every)
    await until(() => expect(changes).toHaveBeenCalledTimes(1))
    await its.see(position, told)
    expect([status, server.mock.calls.length]).toEqual([status, times])
  }
})
