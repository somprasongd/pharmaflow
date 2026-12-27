// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import file from '../../../test/cases/sale-set.json'
import { every, keepSaleData, type Held } from './sale-pull'
import { saleStore } from './sale-store'
import { openStore } from './store'

const mine = { shopId: file.set.shopId }
const sent = (position: number, more = {}) => ({ ...file.set, position, ...more })
const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
const revoked = () => answer({ code: 'device_revoked' }, 401)
const no = (name: string) => () => { throw new DOMException('', name) }

const server = vi.fn<typeof fetch>()
let [last, stops] = [0, [] as (() => void)[]]
beforeEach(() => { last++; localStorage.clear(); server.mockReset(); vi.stubGlobal('fetch', server); vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] }) })
afterEach(() => { for (const stop of stops.splice(0)) stop(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

/** A tab of this browser. Every one opens the store by itself. */
function tab(shopId = mine.shopId) {
  const opened = openStore({ name: `p${last}` })
  const told: Held[] = []
  const stop = keepSaleData({ store: saleStore(opened), shopId, tell: (held) => told.push(held) })
  stops.push(stop)
  return { stop, told, db: opened.db, now: () => ({ at: told.at(-1)!.set?.position ?? null, pull: told.at(-1)!.pull }), see: (at: number | null, pull: object | null) => vi.waitFor(() => expect({ at: told.at(-1)!.set?.position ?? null, pull: told.at(-1)!.pull }).toEqual({ at, pull })) }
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
  await vi.waitFor(() => expect(server).toHaveBeenCalledTimes(1))
  expect(server.mock.calls[0]).toMatchObject(['/api/sale-set', { cache: 'no-store' }])
  server.mockImplementation(async () => answer(sent(6)))
  dispatchEvent(new Event('online'))
  dispatchEvent(new Event('online'))
  vi.advanceTimersByTime(every)
  await new Promise((done) => setTimeout(done, 20))
  expect(server).toHaveBeenCalledTimes(1)
  first(answer(sent(5)))
  await its.see(6, saved)
  expect(server).toHaveBeenCalledTimes(2) // once more for the net, however often it came
  server.mockImplementation(async () => answer(sent(7)))
  vi.advanceTimersByTime(every - 1)
  expect(server).toHaveBeenCalledTimes(2)
  vi.advanceTimersByTime(1)
  await its.see(7, saved)
  const late = waiting()
  vi.advanceTimersByTime(every)
  await vi.waitFor(() => expect(server).toHaveBeenCalledTimes(4))
  its.stop()
  const { length } = its.told
  late(answer(sent(8)))
  dispatchEvent(new Event('online'))
  vi.advanceTimersByTime(every * 3)
  await new Promise((done) => setTimeout(done, 20))
  expect([server.mock.calls.length, its.told.length, server.mock.calls[3]![1]!.signal!.aborted, vi.getTimerCount()]).toEqual([4, length, true, 0])
  expect(await its.db.table('sale').get('set 1')).toMatchObject({ position: 7 })
})

test('OFF-01/S52 OFF-01/S53 without an answer that is right the set before stays, and it asks no more often', async () => {
  server.mockImplementation(async () => answer(sent(5)))
  const its = tab()
  await its.see(5, saved)
  for (const [said, told] of [
    [async () => { throw new TypeError('net') }, { is: 'no_answer' }], [async () => new Response('<html>', { status: 502 }), { is: 'no_answer' }], [async () => answer({ code: 'signed_out' }, 401), { is: 'signed_out' }],
    [async () => answer(sent(6, { productCount: 99 })), { is: 'refused', because: 'wrong', wrong: [{ what: 'set', id: null, name: null, because: 'not_all', where: '.productCount' }] }],
  ] as const) {
    server.mockReset()
    server.mockImplementation(said)
    vi.advanceTimersByTime(every)
    await vi.waitFor(() => expect(server).toHaveBeenCalledTimes(1))
    await its.see(5, told)
    vi.advanceTimersByTime(every - 1)
    expect(server).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1)
    await vi.waitFor(() => expect(server).toHaveBeenCalledTimes(2))
    await its.see(5, told)
  }
})

test('OFF-01/S51 an old answer from before the server was restored, which comes after the new one, does not come back', async () => {
  const late = waiting()
  const slow = tab()
  await vi.waitFor(() => expect(server).toHaveBeenCalledTimes(1))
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
  expect(await Promise.all(one.db.tables.map((each) => each.count()))).toEqual([0, 0, 0])
  server.mockImplementation(async () => answer(sent(6, { deviceId: 99 })))
  const late = waiting()
  dispatchEvent(new Event('online')) // the first tab asks as the old device
  await vi.waitFor(() => expect(one.now().at).toBe(6))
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
  await vi.waitFor(() => expect(server).toHaveBeenCalledTimes(2))
  await new Promise((done) => setTimeout(done, 20))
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
  await vi.waitFor(() => expect(its.told.at(-1)?.isLasting).toBe(true))
  its.db.close({ disableAutoOpen: false })
  vi.spyOn(indexedDB, 'open').mockImplementation(no('QuotaExceededError'))
  const full = { is: 'failed', because: 'no_room', error: 'QuotaExceededError' }
  dispatchEvent(new StorageEvent('storage', { key: 'pharmaflow-sale-forget', newValue: null })) // it reads again
  await vi.waitFor(() => expect(its.told.at(-1)!.store).toEqual(full))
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
  await vi.waitFor(() => expect(its.told.at(-1)).toEqual({ set: null, store: { is: 'broken' }, pull: null, isLasting: false }))
  say(answer(sent(5)))
  await its.see(5, saved)
  expect(its.told.at(-1)!.store).toBeNull()
})
