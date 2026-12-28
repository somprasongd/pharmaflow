// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import file from '../../../test/cases/sale-set.json'
import { settled, until } from '@/ui/testing'
import { saleStore, type Asked } from './sale-store'
import { again, keepSeries, soon, type Numbers } from './series-pull'
import { seriesStore } from './series-store'
import { openStore, versions } from './store'

const who = { shopId: file.set.shopId, code: 'A' }
const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
/** As the server gives them (internal/modules/sale/series.go): one to each key, and the one that was given last is the last. */
const given = (series: string, isLast = true, more = {}) => answer({ shopId: file.set.shopId, deviceId: file.set.deviceId, series, isLast, ...more })
const server = vi.fn<(asked: { store: string; held: string | null }) => Promise<Response>>()
const asks = () => server.mock.calls.map(([{ store, held }]) => [store, held] as const)
let [last, stops] = [0, [] as (() => void)[]]
beforeEach(() => {
  last++
  server.mockReset()
  vi.stubGlobal('fetch', ((url: string, init: RequestInit) => {
    expect([url, init.method, init.cache]).toEqual(['/api/bill-series', 'POST', 'no-store'])
    return Promise.race([server(JSON.parse(init.body as string)), new Promise((_, no) => init.signal!.addEventListener('abort', () => no(init.signal!.reason)))])
  }) as typeof fetch)
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
})
afterEach(() => { for (const stop of stops.splice(0)) stop(); vi.useRealTimers(); vi.unstubAllGlobals() })

/** A page to sell on, in a tab of this browser. */
function tab(within?: number, code = who.code) {
  const opened = openStore({ name: `s${last}` })
  const sale = saleStore(opened)
  const told: Numbers[] = []
  const stop = keepSeries({ store: seriesStore(opened), who: { ...who, code }, tell: (numbers) => told.push(numbers), within })
  stops.push(stop)
  const take = async (more = {}) => expect(await sale.take({ ...file.set, ...more }, (await sale.asking()) as Asked)).toEqual({ is: 'saved' })
  return { told, stop, take, sale, db: opened.db, see: (series: string | null, ask: object | null) => until(() => expect(told.at(-1)).toEqual({ series, ask })) }
}
const taken = (series: string) => ({ is: 'taken', series })
/** Answers only when it is told to. */
function waiting() {
  let say!: (its: Response) => void
  server.mockImplementationOnce(() => new Promise((done) => { say = done }))
  return (its: Response) => say(its)
}

test('OFF-01/S121 it asks by itself as soon as there is a set, and not again while nothing is new', async () => {
  server.mockImplementation(async () => given('A2'))
  const page = tab()
  vi.advanceTimersByTime(again)
  await settled()
  expect([asks(), page.told.at(-1)]).toEqual([[], { series: null, ask: null }])
  await page.take()
  await page.see('A2', taken('A2'))
  await page.take({ position: 900 })
  vi.advanceTimersByTime(again * 3)
  dispatchEvent(new Event('online'))
  await settled()
  expect(asks()).toEqual([[expect.any(String), null]])
})
test('OFF-01/S121 OFF-01/S122 two tabs that ask at once end with one key and one series, also when both hear that another browser was here', async () => {
  const names = new Map<string, string>()
  server.mockImplementation(async ({ store }) => { if (!names.has(store)) names.set(store, `A${names.size + 2}`); return given(names.get(store)!, names.size !== 1 || !isReplaced) })
  let isReplaced = false
  const first = [tab(), tab()]
  await first[0]!.take()
  for (const each of first) await each.see('A2', taken('A2'))
  expect(names.size).toBe(1)
  for (const each of first) each.stop()
  isReplaced = true
  const both = [tab(), tab()]
  for (const each of both) await each.see('A3', taken('A3'))
  await settled()
  expect([names.size, both.map((each) => each.told.at(-1)!.series), await both[0]!.db.table('series').get('store')]).toEqual([2, ['A3', 'A3'], { key: 'store', store: [...names.keys()][1] }])
})
test('OFF-01/S122 each page that opens asks once with what it holds, and only with a new key when it is not the last one', async () => {
  server.mockImplementation(async () => given('A'))
  const page = tab()
  await page.take()
  await page.see('A', taken('A'))
  page.stop()
  const next = tab()
  await next.see('A', taken('A'))
  next.stop()
  server.mockImplementation(async ({ held }) => (held ? given('A', false) : given('A3')))
  const back = tab()
  await back.see('A3', taken('A3'))
  const [key, anew] = [asks()[0]![0], asks()[3]![0]]
  expect(anew).not.toBe(key)
  expect(asks()).toEqual([[key, null], [key, 'A'], [key, 'A'], [anew, null]])
})
test('OFF-01/S124 another epoch asks by itself with what it holds, and an answer from before it is not kept', async () => {
  server.mockImplementation(async () => given('A'))
  const page = tab()
  await page.take()
  await page.see('A', taken('A'))
  const early = waiting()
  const slow = tab()
  await until(() => expect(asks()).toHaveLength(2))
  server.mockImplementation(async () => given('A13'))
  await page.take({ epoch: 'restored' })
  await page.see('A13', taken('A13'))
  early(given('A'))
  await slow.see('A13', taken('A13'))
  expect(asks().map(([, held]) => held)).toEqual([null, 'A', 'A', 'A13'])
  expect(await page.db.table('series').get(`${file.set.shopId} ${file.set.deviceId}`)).toMatchObject({ series: 'A13', epoch: 'restored' })
})
test('OFF-01/S124 what comes after the page is gone changes nothing', async () => {
  const late = waiting()
  const page = tab()
  await page.take()
  await until(() => expect(asks()).toHaveLength(1))
  page.stop()
  const { length } = page.told
  late(given('A'))
  dispatchEvent(new Event('online'))
  vi.advanceTimersByTime(again)
  await settled()
  expect([asks().length, page.told.length, vi.getTimerCount(), await page.db.table('numbers').count()]).toEqual([1, length, 0, 0])
})
test('OFF-01/S125 a last number that is gone gets a new key and series without anybody asking for it', async () => {
  server.mockImplementation(async ({ held }) => given(held ?? `A${asks().length + 1}`))
  const page = tab()
  await page.take()
  await page.see('A2', taken('A2'))
  await page.db.table('numbers').clear()
  await page.take({ position: 900 })
  await page.see('A3', taken('A3'))
  expect([asks().map(([, held]) => held), new Set(asks().map(([store]) => store)).size]).toEqual([[null, null], 2])
})

test('OFF-01/S128 after a restore the device has another code: it asks until it has a series of that one, and says why it has none', async () => {
  server.mockImplementation(async () => given('A'))
  const before = tab()
  await before.take()
  await before.see('A', taken('A'))
  before.stop()
  const number = { shopId: file.set.shopId, deviceId: file.set.deviceId, series: 'A', seq: 7, period: '2569-12', n: 7 }
  await before.db.table('numbers').put(number)
  await before.take({ epoch: 'restored' })
  server.mockImplementation(async () => { throw new TypeError('net') })
  const page = tab(undefined, 'B')
  await page.see(null, { is: 'no_answer' })
  server.mockImplementation(async () => given('B11'))
  dispatchEvent(new Event('online'))
  await page.see('B11', taken('B11'))
  expect(asks().slice(1).every(([, held]) => held === null)).toBe(true)
  expect(await page.db.table('numbers').toArray()).toEqual([number, { ...number, series: 'B11', seq: 0, period: '', n: 0 }])
  page.stop()
  const next = tab(undefined, 'B')
  await next.see('B11', taken('B11'))
  expect(asks().at(-1)![1]).toBe('B11')
})
test('OFF-01/S126 a device that was revoked, or a store that cannot be used any more, has no series to sell with', async () => {
  server.mockImplementation(async () => given('A'))
  const page = tab()
  await page.take()
  await page.see('A', taken('A'))
  const newer = openStore({ name: `s${last}`, versions: [...versions, { more: 'id' }] })
  await newer.db.table('bills').count()
  await page.see(null, { is: 'failed', because: 'newer_page', error: 'VersionError' })
  newer.db.close()
  for (const status of [401, 409]) {
    last++
    server.mockImplementation(async () => given('A'))
    const back = tab()
    await back.take()
    await back.see('A', taken('A'))
    server.mockReset().mockImplementation(async () => answer({ code: 'device_revoked' }, status))
    await back.take({ epoch: 'b' })
    await back.see(null, { is: 'revoked' })
    server.mockReset().mockImplementation(async () => { throw new TypeError('net') })
    vi.advanceTimersByTime(again)
    await until(() => expect(server).toHaveBeenCalled())
    await back.sale.belongTo(null)
    await settled()
    await back.see(null, { is: 'revoked' })
  }
})
test('OFF-01/S126 OFF-01/S121 OFF-01/S212 each reason has its own name, a series stays through them, and it asks again by itself', async () => {
  const says = 'ข้อความสมมติ ขอได้อีกในราว 5 ชั่วโมง'
  const all: [() => Promise<Response>, object][] = [
    [async () => { throw new TypeError('net') }, { is: 'no_answer' }], [async () => answer({ code: 'signed_out' }, 401), { is: 'signed_out' }], [async () => answer({ code: 'locked' }, 401), { is: 'locked' }],
    [async () => answer({ code: 'forbidden' }, 403), { is: 'may_not_sell' }], [async () => answer({ code: 'series_used_up', message: says }, 409), { is: 'used_up', says }],
    [async () => answer({}, 503), { is: 'no_answer' }], [async () => answer({ code: 'database_unavailable' }, 503), { is: 'server_error' }], [async () => answer(null, 500), { is: 'server_error' }], [async () => new Response('<html>', { status: 502 }), { is: 'no_answer' }], [async () => new Response('<html>', { status: 403 }), { is: 'server_error' }],
    [async () => given('B'), { is: 'refused', because: 'wrong' }], [async () => answer({}), { is: 'refused', because: 'wrong' }], [async () => given('A', true, { deviceId: 99 }), { is: 'refused', because: 'other_till' }],
  ]
  const page = tab()
  server.mockImplementation(all[0]![0])
  await page.take()
  for (const has of [null, 'A']) {
    if (has) {
      server.mockImplementation(async () => given('A'))
      vi.advanceTimersByTime(again)
      await page.see('A', taken('A'))
      page.stop()
    }
    server.mockImplementation(all[0]![0])
    const its = has ? tab() : page
    await its.see(has, all[0]![1])
    await settled()
    for (const [said, ask] of all) {
      server.mockReset().mockImplementation(said)
      vi.advanceTimersByTime(again)
      await until(() => expect(server).toHaveBeenCalledTimes(1))
      await its.see(has, ask)
      vi.advanceTimersByTime(again - 1)
      await settled()
      expect(server).toHaveBeenCalledTimes(1)
      vi.advanceTimersByTime(1)
      await until(() => expect(server).toHaveBeenCalledTimes(2))
      await settled()
    }
  }
})
test('OFF-01/S126 OFF-01/S121 a server that never answers, a net that is back, and a store that cannot be used', async () => {
  server.mockImplementation(() => new Promise(() => {}))
  const page = tab(20)
  await page.take()
  await page.see(null, { is: 'no_answer' })
  server.mockImplementation(async () => given('A'))
  dispatchEvent(new Event('online'))
  await page.see('A', taken('A'))
  page.db.close()
  const next = tab()
  next.db.close()
  await next.see(null, { is: 'failed', because: 'storage', error: 'AbortError' })
})
test('PAY-01/S8 a store that could not be used for a moment gives the same series back in seconds', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] })
  server.mockImplementation(async () => given('A'))
  const page = tab()
  await page.take()
  await page.see('A', taken('A'))
  vi.spyOn(page.db, 'transaction').mockImplementationOnce(() => { throw new DOMException('', 'UnknownError') })
  vi.advanceTimersByTime(again)
  await until(() => expect(page.told.at(-1)).toMatchObject({ series: null, ask: { is: 'failed', because: 'storage' } }))
  vi.advanceTimersByTime(soon)
  await page.see('A', taken('A'))
})
