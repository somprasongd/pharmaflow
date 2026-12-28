// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import file from '../../../test/cases/sale-set.json'
import pins from '../../../test/cases/sealed-pin.json'
import { settled, until } from '@/ui/testing'
import { first, longest, rest } from './bill-send'
import { keepSendingEvents, most, sendLast, watchUnsent } from './event-send'
import { saleStore, type Asked } from './sale-store'
import { seriesStore, type AskedSeries } from './series-store'
import { openStore, versions } from './store'
import { unlockStore, type Unsent } from './unlock-store'

// Every name and number is made up.
const { shopId, deviceId } = file.set
const { salt, value, pin } = pins.checks.find((c) => c.fits)!
const person = (id: number) => ({ id, name: `คนสมมติ ${id}`, roles: [{ role: 'assistant', validUntil: null }], rights: [], idleSeconds: 120, pinCheck: { salt, value } })
const data = () => ({ deviceId, issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86_400_000).toISOString(), key: pins.key, people: [person(1), person(2)] })

let [last, stops] = [0, [] as (() => void)[]]
/** What the server was sent, the texts of each request, and what it says to one. Null: nothing comes. */
let bodies: string[][] = []
let says: (texts: string[]) => unknown[] | Response | null = (texts) => texts.map(() => 'ok')
beforeEach(() => {
  last++
  localStorage.clear()
  ;[bodies, says] = [[], (texts) => texts.map(() => 'ok')]
  vi.stubGlobal('fetch', async (url: string, { body }: { body: string }) => {
    expect(url).toBe('/api/device/events')
    const { events } = JSON.parse(body) as { events: string[] }
    bodies.push(events)
    const its = says(events)
    if (!its) throw new TypeError('net')
    return its instanceof Response ? its : new Response(JSON.stringify({ results: its }))
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
})
afterEach(() => { for (const stop of stops.splice(0)) stop(); vi.useRealTimers(); vi.unstubAllGlobals() })

const opened = () => { const its = openStore({ name: `e${last}` }); stops.push(() => its.db.close()); return its }
const start = () => { const stop = keepSendingEvents({ opened: openStore({ name: `e${last}` }) }); stops.push(stop); return stop }
const pull = async (more = {}) => { const sale = saleStore(opened()); expect(await sale.take({ ...file.set, ...more }, (await sale.asking()) as Asked)).toEqual({ is: 'saved' }) }
async function ready() {
  const its = opened()
  const [store, series, who] = [unlockStore(its), seriesStore(its), { shopId, code: 'A' }]
  await pull()
  await series.take({ shopId, deviceId, series: 'A', isLast: true }, (await series.asking(who)) as AskedSeries, who)
  const take = async () => { await store.askAnew(); expect(await store.take(data(), (await store.asking()) as Parameters<typeof store.take>[1])).toBe('kept') }
  await take()
  /** Somebody, or null for a lock. */
  const happens = async (...all: (number | null)[]) => { for (const id of all) if (id) expect(await store.unlock(id, pin)).toMatchObject({ is: 'open' }); else expect(await store.noteLock()).toBe(true) }
  const rows = async () => (await its.db.table('events').toArray() as { seq: number; text?: string }[]).toSorted((a, b) => a.seq - b.seq)
  const unsent = () => store.unsent() as Promise<Unsent>
  return { ...store, its, take, happens, rows, unsent, seqs: async () => (await rows()).map(({ seq }) => seq) }
}
const seqOf = (text: string) => (JSON.parse(text) as { seq: number }).seq
const sent = () => bodies.map((texts) => texts.map(seqOf))
const asked = async (times: number) => { await until(() => expect(bodies.length).toBeGreaterThanOrEqual(times)); await settled(); expect(bodies).toHaveLength(times) }
const pass = async (ms: number) => { vi.advanceTimersByTime(ms); await settled() }
const broken = () => new Response('{"code":"internal"}', { status: 500 })

/** openapi.yaml says these in words, or in a line of its own. */
const [, api] = readFileSync(join(import.meta.dirname, '../../../api/openapi.yaml'), 'utf8').split('\n    DeviceEvents:\n') as [string, string]
const known = /DeviceEventResult:\s+type: string\s+enum: \[([^\]]+)\]/.exec(api)![1]!.split(', ')

test('OFF-01/S232 all go by themselves in their order, not more at once than the server takes, each as the server reads it', async () => {
  const page = await ready()
  await page.happens(1, null, 2, ...Array.from({ length: most }, () => null))
  start()
  await until(async () => expect(await page.rows()).toEqual([]))
  expect(sent()).toEqual([Array.from({ length: most }, (_, i) => i + 1), [most + 1, most + 2, most + 3]])
  expect(most).toBe(Number(/maxItems: (\d+)/.exec(api)![1]))
  const [unlock, lock] = bodies[0]!.map((text) => JSON.parse(text) as Record<string, unknown>)
  const both = { eventId: expect.stringMatching(/^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/), series: 'A', at: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}\+07:00$/) }
  expect([unlock, lock]).toEqual([{ ...both, seq: 1, kind: 'unlock', staffId: 1, keyId: pins.key.id, sealedPin: expect.any(String) }, { ...both, seq: 2, kind: 'lock' }])
  expect(atob(unlock!.sealedPin as string)).toHaveLength(65 + 6 + 16)
  await page.happens(null) // while it runs
  await asked(3)
})
test('OFF-01/S232 two tabs that both send get one outcome', async () => {
  const page = await ready()
  await page.happens(1, 2)
  says = (texts) => texts.map((_, i) => (i ? 'enter_pin' : 'ok'))
  start(); start()
  await until(async () => expect(await page.rows()).toEqual([]))
  await settled()
  expect(await page.unsent()).toEqual({ waiting: 0, notKept: 0, lost: [], goOnline: [2] })
})
test('OFF-01/S233 what is sent again is the very same text, also after the program was closed', async () => {
  const page = await ready()
  await page.happens(1, null)
  says = () => null
  const stop = start()
  await asked(1)
  await pass(first)
  stop()
  says = (texts) => texts.map(() => 'ok')
  start()
  await asked(3)
  expect(bodies[0]).toHaveLength(2)
  expect([bodies[1], bodies[2]]).toEqual([bodies[0], bodies[0]])
})
test('OFF-01/S234 while nothing gets through it asks less and less often, also when more happens, and at once when the net is back', async () => {
  const page = await ready()
  await page.happens(1)
  const all = [null, broken(), new Response('<html>', { status: 502 }), new Response('<html>'), new Response('{"results":[]}'), new Response('{"results":["ok","ok"]}')]
  says = () => all[bodies.length - 1]!
  start()
  for (let i = 0; i < all.length - 1; i++) {
    await asked(i + 1)
    if (i === 1) await page.happens(null)
    await pass(first * 2 ** i - 1)
    await asked(i + 1)
    await pass(1)
  }
  await asked(all.length)
  expect((await page.rows()).every((e) => e.text)).toBe(true)
  says = (texts) => texts.map(() => 'ok')
  dispatchEvent(new Event('online'))
  await until(async () => expect(await page.rows()).toEqual([]))
})
test('OFF-01/S234 several with which the server fails keep none of the others here', async () => {
  const page = await ready()
  await page.happens(null, null, null, null, null, null)
  const bad = [1, 2, 5]
  says = (texts) => (texts.some((text) => bad.includes(seqOf(text))) ? broken() : texts.map(() => 'ok'))
  start()
  for (let i = 0; i < 40; i++) await pass(60_000 / 8)
  expect(await page.seqs()).toEqual(bad)
  const before = bodies.length
  await pass(longest)
  await pass(longest)
  expect(bodies.length).toBeLessThanOrEqual(before + 2)
  says = (texts) => texts.map(() => 'ok')
  await pass(longest)
  expect(await page.seqs()).toEqual([])
})
test('OFF-01/S235 each does what the server said of it, also when bad ones are next to each other', async () => {
  const page = await ready()
  const all = ['not_kept', 'not_kept', ...known.filter((is) => is !== 'not_kept'), 'made_up', null, 'not_kept']
  await page.happens(...all.map((_, i) => 1 + (i % 2)))
  says = (texts) => texts.map((text) => all[seqOf(text) - 1])
  const stop = start()
  const stay = all.flatMap((is, i) => (is && known.includes(is) && is !== 'not_kept' ? [] : [i + 1]))
  await until(async () => expect(await page.seqs()).toEqual(stay))
  expect((await page.rows()).every((e) => e.text)).toBe(true)
  expect(await page.unsent()).toMatchObject({ waiting: 5, notKept: 3, lost: [] })
  await pass(rest - 1)
  expect(bodies).toHaveLength(1)
  await pass(1)
  expect(sent()[1]).toEqual(stay)
  stop()
  says = (texts) => texts.map(() => 'kept')
  start()
  await until(async () => expect(await page.rows()).toEqual([]))
})
test('OFF-01/S235 OFF-01/S236 of all that the server says only enter_pin is ever to be seen here', async () => {
  for (const is of known.filter((each) => each !== 'not_kept')) {
    last++
    const page = await ready()
    await page.happens(1)
    says = (texts) => texts.map(() => is)
    const told: Unsent[] = []
    stops.push(watchUnsent(opened(), (its) => told.push(its)))
    start()
    await until(async () => expect(await page.rows()).toEqual([]))
    await until(() => expect(told.at(-1)?.waiting).toBe(0))
    const isBad = is === 'enter_pin'
    expect([is, told.at(-1), (await page.now(1)).is, (await page.unlock(1, pin)).is]).toEqual([is, { waiting: 0, notKept: 0, lost: [], goOnline: isBad ? [1] : [] }, ...Array(2).fill(isBad ? 'go_online' : 'open')])
  }
})
test('OFF-01/S236 whoever has to enter it again does so with the server, also in a new page and with new data, and nobody else', async () => {
  const page = await ready()
  await page.its.db.table('carts').put({ id: 'made-up' })
  await page.happens(1, 2)
  says = (texts) => texts.map((_, i) => (i ? 'ok' : 'enter_pin'))
  start()
  await until(async () => expect(await page.rows()).toEqual([]))
  await page.take()
  const later = unlockStore(opened())
  for (let i = 0; i < 6; i++) expect(await later.unlock(1, pin)).toEqual({ is: 'go_online' })
  expect([await later.unlock(2, pin), await page.its.db.table('carts').count()]).toMatchObject([{ is: 'open' }, 1])
  await later.unlockedOnline(1)
  expect(await later.asking()).toMatchObject({ deviceId }) // the PIN in it may be the old one
  expect(await later.unlock(1, pin)).toMatchObject({ is: 'open' })
})
test('OFF-01/S236 an answer that comes after that person unlocked with the server bars nobody, and one to what they did since does', async () => {
  const page = await ready()
  await page.happens(1, 1)
  const waits: (() => void)[] = []
  says = (texts) => texts.map(() => 'enter_pin')
  const now = globalThis.fetch
  vi.stubGlobal('fetch', async (...its: Parameters<typeof fetch>) => { await new Promise<void>((done) => { waits.push(done) }); return now(...its) })
  start()
  await settled()
  await page.unlockedOnline(1)
  waits.pop()!()
  await until(async () => expect(await page.rows()).toEqual([]))
  expect((await page.unsent()).goOnline).toEqual([])
  await page.happens(1)
  await settled()
  waits.pop()!()
  await until(async () => expect((await page.unsent()).goOnline).toEqual([1]))
})
test('OFF-01/S241 sending them before leaving ends in time also when no answer ever comes', async () => {
  const page = await ready()
  await page.happens(1)
  vi.stubGlobal('fetch', () => new Promise(() => {}))
  await sendLast(20, openStore({ name: `e${last}` }))
  expect((await page.unsent()).waiting).toBe(1)
})
test('OFF-01/S240 a device that was revoked has no sealed PIN any more, and still knows who, when and which one', async () => {
  const page = await ready()
  await page.happens(1, null)
  const [{ sealedPin }] = (await page.rows()).map((e) => JSON.parse(e.text!) as { sealedPin: string }) as [{ sealedPin: string }]
  says = () => new Response('{"code":"device_revoked"}', { status: 401 })
  start()
  await until(async () => expect(await page.unsent()).toEqual({ waiting: 0, notKept: 0, lost: [{ staffId: 1, at: expect.any(String), series: 'A', seq: 1 }, { staffId: null, at: expect.any(String), series: 'A', seq: 2 }], goOnline: [] }))
  expect(JSON.stringify(await page.rows())).not.toContain(sealedPin)
  await pass(rest)
  expect(bodies).toHaveLength(1)
})
test('OFF-01/S240 OFF-01/S242 what is of another device, shop or installation is never sent, and has no sealed PIN once this one is known', async () => {
  for (const other of [{ deviceId: 99 }, { shopId: 99 }, { installation: 'y' }]) {
    last++
    bodies = []
    const page = await ready()
    await page.happens(1, null)
    await saleStore(opened()).noteOut() // somebody has to sign in
    const stop = start()
    await settled()
    expect((await page.rows()).every((e) => e.text)).toBe(true)
    await pull(other)
    await settled()
    expect([bodies, (await page.unsent()).lost.length, (await page.rows()).some((e) => 'text' in e)]).toEqual([[], 2, false])
    stop()
  }
})

/** As the browser has it: one tab at a time, and the next one when that lets go. */
function withLocks() {
  let [waiting, isHeld]: [(() => void)[], boolean] = [[], false]
  Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: (_: string, { signal }: { signal: AbortSignal }, act: () => Promise<void>) => new Promise<void>((done) => {
    const go = () => { if (signal.aborted) return waiting.shift()?.(); isHeld = true; void act().then(() => { isHeld = false; done(); waiting.shift()?.() }) }
    if (isHeld) waiting.push(go); else go()
  }) } })
  stops.push(() => { Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined }) })
}
test('OFF-01/S262 only the tab that has the lock sends, also after ten minutes, and what the server did not keep goes again after its own ten', async () => {
  withLocks()
  const page = await ready()
  await page.happens(1)
  says = (texts) => texts.map(() => 'not_kept')
  start(); start(); start()
  await asked(1)
  await pass(rest - 1000)
  await page.happens(2)
  await asked(2)
  await pass(1000)
  expect(sent()).toEqual([[1], [2], [1]])
  await pass(rest - 1000)
  expect(sent()).toEqual([[1], [2], [1], [2]])
})
test('OFF-01/S262 a tab whose page is too old lets the new one send at once', async () => {
  withLocks()
  const page = await ready()
  start()
  await settled()
  const newer = openStore({ name: `e${last}`, versions: [...versions, { more: 'id' }] })
  stops.push(keepSendingEvents({ opened: newer }))
  await unlockStore(newer).noteLock()
  await asked(1)
  expect(await page.noteLock()).toBe(false)
})
test('OFF-01/S264 what is of another device says so, and stops nobody who has the same number here', async () => {
  const page = await ready()
  await page.happens(1)
  const [its] = await page.its.db.table<Record<string, unknown>>('events').toArray()
  await page.its.db.table('events').bulkPut([{ ...its, text: undefined }, { ...its, id: 'made-up', shopId: 99, text: undefined }])
  await page.its.db.table('unlock').put({ key: 'online 2', online: 2, shopId: 99, deviceId })
  expect((await page.unsent()).lost.map((e) => e.isElsewhere)).toEqual([undefined, true])
  expect([(await page.unsent()).goOnline, await page.unlock(2, pin)]).toMatchObject([[], { is: 'open' }])
})
test('OFF-01/S264 an answer about a PIN from before somebody unlocked with the server asks for new data', async () => {
  const page = await ready()
  await page.happens(1)
  await page.unlockedOnline(1)
  expect(await page.asking()).toBeNull()
  says = () => ['enter_pin']
  start()
  await until(async () => expect(await page.asking()).toMatchObject({ due: expect.any(String) }))
  expect((await page.unsent()).goOnline).toEqual([])
})
test('OFF-01/S279 an approval goes by itself like an unlock, as the server reads it', async () => {
  const page = await ready()
  await page.happens(1)
  expect(await page.approve(2, pin, { content: 'เนื้อหาสมมติ', at: Date.now() })).toMatchObject({ is: 'approved' })
  start()
  await until(async () => expect(await page.rows()).toEqual([]))
  const its = JSON.parse(bodies.flat()[1]!) as object
  expect(its).toMatchObject({ kind: 'approve', series: 'A', seq: 2, staffId: 2 })
  for (const name of Object.keys(its)) expect(api).toMatch(new RegExp(`\\b${name}\\b`))
})
test('OFF-01/S289 a PIN of an approval that did not fit bars that person until they unlock with the server', async () => {
  const page = await ready()
  const approve = () => page.approve(1, pin, { content: 'เนื้อหาสมมติ', at: Date.now() })
  await approve()
  says = (texts) => texts.map(() => 'enter_pin')
  const stop = start()
  await until(async () => expect((await page.unsent()).goOnline).toEqual([1]))
  expect([await approve(), await page.unlock(1, pin), await page.unlock(2, pin)]).toMatchObject([{ is: 'go_online' }, { is: 'go_online' }, { is: 'open' }])
  stop()
  await page.unlockedOnline(1)
  expect(await approve()).toMatchObject({ is: 'approved' })
})
