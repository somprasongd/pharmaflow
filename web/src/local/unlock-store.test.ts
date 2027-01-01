// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import file from '../../../test/cases/sale-set.json'
import pins from '../../../test/cases/sealed-pin.json'
import bills from '../../../test/cases/sent-bill.json'
import { settled, until } from '@/ui/testing'
import { answerOf } from './approve'
import { thaiTime } from './clock'
import { forgetter, owed } from './forget'
import { saleStore, type Asked } from './sale-store'
import { seriesStore, type AskedSeries } from './series-store'
import { openStore, versions } from './store'
import { every, most, pause, unlockStore } from './unlock-store'
import { keepUnlockData, look, wait } from './unlock-sync'

// Every name and number is made up.
const [minute, day] = [60_000, 86_400_000]
const issued = Date.parse('2026-12-01T10:00:00+07:00')
const { shopId, deviceId } = file.set
const { salt, value, pin: right } = pins.checks.find((c) => c.fits)!
const wrong = pins.checks.find((c) => !c.fits && c.pin)!.pin
const role = (validUntil: string | null = null, its = 'assistant') => ({ role: its, validUntil })
const person = (id: number, more = {}) => ({ id, name: `คนสมมติ ${id}`, roles: [role()], rights: [{ right: 'sell', validUntil: null }], idleSeconds: 120, pinCheck: { salt, value }, ...more })
const data = (more = {}) => ({ deviceId, issuedAt: new Date(issued).toISOString(), expiresAt: new Date(issued + 7 * day).toISOString(), key: pins.key, people: [person(1), person(2)], ...more })

let [last, stops] = [0, [] as (() => void)[]]
/** The clock of the device, which somebody may set, and the time that really goes by. */
let [clock, real] = [issued, 0]
const goOn = (ms: number) => { clock += ms; real += ms }
beforeEach(() => { last++; [clock, real] = [issued, 0]; localStorage.clear() })
afterEach(() => { for (const stop of stops.splice(0)) stop(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers() })

/** A page of this browser. One that is opened later knows nothing of the ticks of the one before. */
function open() {
  const opened = openStore({ name: `u${last}` })
  stops.push(() => opened.db.close())
  const [sale, series, from] = [saleStore(opened), seriesStore(opened), real]
  const store = unlockStore(opened, { device: () => clock, ticks: () => real - from })
  const pull = async (more = {}) => expect(await sale.take({ ...file.set, ...more }, (await sale.asking()) as Asked)).toEqual({ is: 'saved' })
  const number = async (code = 'A') => { const who = { shopId, code }; expect(await series.take({ shopId, deviceId, series: code, isLast: true }, (await series.asking(who)) as AskedSeries, who)).toMatchObject({ is: 'taken' }) }
  const ask = async () => { const asked = await store.asking(); if (!asked || 'is' in asked) throw new Error(JSON.stringify(asked)); return asked }
  const rows = (table: string) => opened.db.table<Record<string, unknown>>(table).toArray()
  const events = async () => (await rows('events')).map((e) => JSON.parse(e.text as string) as Record<string, unknown>).toSorted((a, b) => (a.seq as number) - (b.seq as number))
  return { ...store, sale, db: opened.db, pull, number, ask, rows, events }
}
/** With the clocks that the program itself has. */
const ofPage = () => { const its = openStore({ name: `u${last}` }); stops.push(() => its.db.close()); return unlockStore(its) }
async function ready(more = {}) {
  const page = open()
  await page.pull()
  await page.number()
  expect(await page.take(data(more), await page.ask())).toBe('kept')
  return page
}
type Page = ReturnType<typeof open>
const miss = async (page: Page, times: number, id = 1) => { let is; for (let i = 0; i < times; i++) is = await page.unlock(id, wrong); return is }

test('OFF-01/S223 each state has its own answer, and only open unlocks', async () => {
  const bare = open()
  expect(await bare.unlock(1, right)).toEqual({ is: 'no_data' })
  const page = await ready({ people: [person(1), person(2, { pinCheck: null }), person(3, { roles: [role('2026-11-30')] })] })
  expect(await Promise.all([2, 3, 4].map(async (id) => (await page.unlock(id, right)).is))).toEqual(['no_pin', 'no_role', 'no_role'])
  expect(await page.unlock(1, wrong)).toEqual({ is: 'wrong', left: most - 1 })
  for (const odd of ['', '12345', `${right}0`]) expect(await page.unlock(2, odd)).toEqual({ is: 'no_pin' })
  expect(await page.unlock(1, right.slice(1))).toEqual({ is: 'wrong', left: most - 2 })
  await page.db.table('series').where('key').notEqual('store').delete()
  expect(await page.unlock(1, right)).toEqual({ is: 'no_series' })
  await page.sale.noteOut()
  expect([await page.unlock(1, right), await page.now(1)]).toEqual([{ is: 'no_data' }, { is: 'no_data' }])
  await page.pull()
  vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) })
  expect(await page.unlock(1, right)).toEqual({ is: 'cannot', because: 'crypto' })
  vi.unstubAllGlobals()
  page.db.close()
  expect(await page.unlock(1, right)).toMatchObject({ is: 'cannot' })
  expect(await open().rows('events')).toEqual([])
})
test('OFF-01/S224 a role or a right counts until its last day is over in Thai time, also while the screen is open, and asking counts no try', async () => {
  const page = await ready({ people: [person(1, { roles: [role('2026-12-01'), role('2026-12-02', 'manager'), role('2026-11-30', 'owner')], rights: [{ right: 'sell', validUntil: null }, { right: 'refund', validUntil: '2026-12-01' }, { right: 'view-cost', validUntil: '2026-11-30' }] })] })
  await miss(page, most - 1)
  expect(await page.unlock(1, right)).toEqual({ is: 'open', person: { id: 1, name: 'คนสมมติ 1', idleSeconds: 120, roles: ['assistant', 'manager'], rights: ['sell', 'refund'] } })
  goOn(14 * 60 * minute - 1)
  expect(await page.now(1)).toMatchObject({ person: { rights: ['sell', 'refund'] } })
  goOn(1)
  expect(await page.now(1)).toMatchObject({ is: 'open', person: { roles: ['manager'], rights: ['sell'] } })
  goOn(day)
  expect([await page.now(1), await page.unlock(1, right)]).toEqual([{ is: 'no_role' }, { is: 'no_role' }])
  expect((await page.rows('unlock')).map((r) => r.key)).toEqual(['set'])
})
test('OFF-01/S225 it is good for 7 days by the time of the server, and a clock that is set back gives no more', async () => {
  clock = issued - 400 * day
  const page = await ready()
  goOn(6 * day)
  expect(await page.now(1)).toMatchObject({ is: 'open' })
  clock -= 30 * day
  goOn(day - 1)
  expect(await page.now(1)).toMatchObject({ is: 'open' })
  const later = open()
  clock -= 30 * day
  expect(await later.now(1)).toMatchObject({ is: 'open' })
  goOn(1)
  expect(await later.unlock(1, right)).toEqual({ is: 'expired' })
  clock = issued - 400 * day
  expect([await page.now(1), await open().unlock(1, right)]).toEqual([{ is: 'expired' }, { is: 'expired' }])
})
test('OFF-01/S225 also when the clock was ahead when the data came and was set right then, and the server gives nothing new', async () => {
  clock += 30 * day
  await ready()
  clock -= 30 * day
  for (let i = 0; i < 20; i++) {
    expect(await open().asking()).toMatchObject({ deviceId })
    goOn(day / 3)
  }
  expect((await open().now(1)).is).toBe('open')
  goOn(day / 3)
  expect(await open().unlock(1, right)).toEqual({ is: 'expired' })
})

test('OFF-01/S226 five wrong ones of one person pause only that one, also in a new page', async () => {
  const page = await ready()
  await miss(page, 2)
  expect(await miss(open(), 2)).toEqual({ is: 'wrong', left: 1 })
  expect(await open().unlock(1, wrong)).toEqual({ is: 'paused', until: clock + pause })
  goOn(minute)
  expect(await open().unlock(1, right)).toEqual({ is: 'paused', until: clock + pause - minute })
  expect(await page.unlock(2, right)).toMatchObject({ is: 'open' })
  goOn(pause - minute)
  expect(await open().unlock(1, wrong)).toEqual({ is: 'wrong', left: most - 1 })
  expect(await page.unlock(1, right)).toMatchObject({ is: 'open' })
  expect(await page.unlock(1, wrong)).toEqual({ is: 'wrong', left: most - 1 })
})
test('OFF-01/S226 tabs at once get no more tries together, and a try that was cut off counts', async () => {
  const page = await ready()
  const digest = vi.spyOn(crypto.subtle, 'digest')
  const all = await Promise.all(Array.from({ length: 12 }, (_, i) => [page, open(), open()][i % 3]!.unlock(1, wrong)))
  expect([all.filter((is) => is.is === 'wrong').length, digest.mock.calls.length]).toEqual([most - 1, most])
  digest.mockImplementation(() => new Promise(() => {}))
  for (let i = 0; i < most; i++) void page.unlock(2, wrong)
  await until(async () => expect((await page.rows('unlock')).find((r) => r.staffId === 2)?.tries).toBe(most))
  expect(await open().unlock(2, right)).toMatchObject({ is: 'paused' })
})
test('OFF-01/S227 a clock that is set forward ends no pause of an open page, and one that is set back makes none longer', async () => {
  const page = await ready()
  await miss(page, most)
  clock += day
  goOn(minute)
  expect(await page.unlock(1, right)).toEqual({ is: 'paused', until: clock + pause - minute })
  expect(await open().unlock(1, right)).toEqual({ is: 'paused', until: clock + pause - minute })
  clock -= 300 * day
  const later = open()
  expect(await later.unlock(1, right)).toEqual({ is: 'paused', until: clock + pause })
  goOn(pause - 1)
  expect(await open().unlock(1, right)).toEqual({ is: 'paused', until: clock + 1 })
  goOn(1)
  expect(await later.unlock(1, right)).toMatchObject({ is: 'open' })
})
test('OFF-01/S227 nor when somebody tries during the pause and sets the clock forward again and again', async () => {
  const page = await ready()
  // As in a browser: the clock says whole milliseconds, and the ticks do not.
  real += 0.7
  await miss(page, most)
  let gone = 0
  for (let i = 0; i < 3; i++) {
    clock += 1500; real += 1500.4; gone += 1500.4
    expect(await page.unlock(1, wrong)).toMatchObject({ is: 'paused' })
    clock += pause
    expect(await page.unlock(1, wrong)).toMatchObject({ is: 'paused' })
  }
  real += pause - gone - 1
  expect(await page.unlock(1, right)).toMatchObject({ is: 'paused' })
  real += 1.1
  expect(await page.unlock(1, right)).toMatchObject({ is: 'open' })
})
test('OFF-01/S227 nor in a tab that was open and where that person did not try yet', async () => {
  const [page, other] = [await ready(), open()]
  await miss(page, most)
  await settled()
  clock += pause
  expect(await other.unlock(1, wrong)).toMatchObject({ is: 'paused' })
  await settled()
  clock += pause
  expect(await page.unlock(1, wrong)).toMatchObject({ is: 'paused' })
})
test('OFF-01/S227 nor in a store that the same page opens later', async () => {
  await ready()
  vi.useFakeTimers({ toFake: ['performance', 'Date'], now: issued })
  const first = ofPage()
  for (let i = 0; i < most; i++) await first.unlock(1, wrong)
  vi.setSystemTime(issued + pause)
  expect(await ofPage().unlock(1, wrong)).toMatchObject({ is: 'paused' })
})

test('OFF-01/S228 what cannot be kept does not unlock, and leaves no place taken', async () => {
  const page = await ready()
  const before = await page.rows('numbers')
  const add = vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(() => { throw new DOMException('', 'QuotaExceededError') })
  expect(await page.unlock(1, right)).toMatchObject({ is: 'cannot' })
  add.mockRestore()
  const encrypt = crypto.subtle.encrypt.bind(crypto.subtle)
  vi.spyOn(crypto.subtle, 'encrypt').mockImplementation(async (...all) => { await page.sale.belongTo(null); return encrypt(...all) })
  expect(await page.unlock(1, right)).toEqual({ is: 'no_data' })
  expect([await page.rows('events'), await page.rows('numbers')]).toEqual([[], before])
})
test('OFF-01/S228 a right PIN of which nothing can be kept is no wrong try, and each time says why', async () => {
  const page = await ready()
  await miss(page, 2)
  const add = vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(() => { throw new DOMException('', 'QuotaExceededError') })
  for (let i = 0; i < most + 1; i++) expect(await page.unlock(1, right)).toEqual({ is: 'cannot', because: 'no_room' })
  add.mockRestore()
  const encrypt = vi.spyOn(crypto.subtle, 'encrypt').mockRejectedValue(new Error('made up'))
  for (let i = 0; i < most + 1; i++) expect(await page.unlock(1, right)).toEqual({ is: 'cannot', because: 'crypto' })
  encrypt.mockRestore()
  expect(await page.unlock(1, wrong)).toEqual({ is: 'wrong', left: most - 3 })
  expect(await page.unlock(1, right)).toMatchObject({ is: 'open' })
})
test('OFF-01/S229 tabs at once get places one after the other, each sealed for its own', async () => {
  const page = await ready()
  const encrypt = vi.spyOn(crypto.subtle, 'encrypt')
  const all = await Promise.all([page.unlock(1, right), open().unlock(2, right), open().noteLock(), page.unlock(1, right), open().noteLock()])
  expect(all.map((is) => (typeof is === 'object' ? is.is : is))).toEqual(['open', 'open', true, 'open', true])
  const events = await page.events()
  expect(events.map((e) => [e.series, e.seq])).toEqual([1, 2, 3, 4, 5].map((seq) => ['A', seq]))
  const sealed = encrypt.mock.calls.map(([how]) => new TextDecoder().decode((how as AesGcmParams).additionalData as Uint8Array))
  for (const e of events) if (e.kind === 'unlock') expect(sealed).toContain(['unlock', deviceId, e.eventId, e.seq].join('\n'))
  expect(await page.rows('numbers')).toMatchObject([{ seq: 5, n: 0, period: '' }])
})
test('OFF-01/S229 a last number that is behind an event gives nothing, and the device asks for another series', async () => {
  const page = await ready()
  for (let i = 0; i < 2; i++) await page.noteLock()
  await page.db.table('numbers').toCollection().modify({ seq: 1 })
  expect([await page.unlock(1, right), await page.unlock(1, right)]).toEqual([{ is: 'no_series' }, { is: 'no_series' }])
  expect([(await page.events()).length, await page.rows('series')]).toEqual([2, [{ key: 'store', store: expect.any(String) }]])
})
test('OFF-01/S230 a lock is kept in its place, and one that cannot be kept says so and does not fail', async () => {
  const page = await ready()
  expect(await page.noteLock()).toBe(true)
  expect(await page.events()).toEqual([{ eventId: expect.stringMatching(/^[\da-f-]{36}$/), series: 'A', seq: 1, kind: 'lock', at: '2026-12-01T10:00:00.000+07:00' }])
  await page.db.table('series').clear()
  expect(await page.noteLock()).toBe(false)
  page.db.close()
  expect(await page.noteLock()).toBe(false)
})
test('OFF-01/S307 OFF-01/S310 an unlock with the server is kept in its place without a PIN, and not once the screen was locked or when nothing can be kept', async () => {
  const page = await ready()
  await page.noteLock()
  expect([await page.noteOpened(2, () => true), await page.noteOpened(1, () => false)]).toEqual([true, false])
  expect((await page.events())[1]).toEqual({ eventId: expect.any(String) as string, series: 'A', seq: 2, at: expect.any(String) as string, kind: 'opened', staffId: 2 })
  expect(await page.rows('events')).toHaveLength(2)
  await page.db.table('series').where('key').notEqual('store').delete()
  expect(await page.noteOpened(2, () => true)).toBe(false)
  page.db.close()
  expect(await page.noteOpened(2, () => true)).toBe(false)
})
test('OFF-01/S231 the PIN is nowhere but in the seal, and the seal only in the event', async () => {
  const says = (['log', 'info', 'warn', 'error', 'debug'] as const).map((how) => vi.spyOn(console, how))
  const page = await ready()
  const told = [await page.unlock(1, wrong), await page.unlock(1, right), await page.now(1)]
  const [{ sealedPin, ...event }] = (await page.events()) as [Record<string, unknown>]
  expect(atob(sealedPin as string)).toHaveLength(65 + 6 + 16)
  expect(event).toEqual({ eventId: expect.any(String), series: 'A', seq: 1, kind: 'unlock', at: expect.any(String), staffId: 1, keyId: pins.key.id })
  vi.spyOn(crypto.subtle, 'encrypt').mockRejectedValue(new Error(right))
  told.push(await page.unlock(1, right))
  expect(told.at(-1)).toEqual({ is: 'cannot', because: 'crypto' })
  const others = JSON.stringify([told, { ...localStorage }, says.map((s) => s.mock.calls), await page.rows('unlock'), event])
  for (const secret of [right, wrong, sealedPin as string]) expect(others).not.toContain(secret)
  expect(JSON.stringify(await page.rows('events'))).not.toContain(right)
})

const { content } = bills.approvals[0]!
/** By the time of the sale: the clock of the device is two days behind it. */
const toApprove = { content, at: issued + 2 * day }
test('OFF-01/S279 an approval is an event in the one order, bound to its hash and to no place, and nobody has the screen after it', async () => {
  const page = await ready()
  const encrypt = vi.spyOn(crypto.subtle, 'encrypt')
  await page.unlock(1, right)
  const is = await page.approve(2, right, toApprove)
  await page.noteLock()
  const [, its, lock] = (await page.events()) as [object, Record<string, unknown>, object]
  expect(is).toEqual({ is: 'approved', proof: { event: its.eventId, ...toApprove } })
  expect(its).toEqual({ eventId: expect.stringMatching(/^[\da-f-]{36}$/), series: 'A', seq: 2, at: '2026-12-03T10:00:00.000+07:00', kind: 'approve', staffId: 2, keyId: pins.key.id, contentHash: expect.any(String), sealedPin: expect.any(String) })
  expect([Buffer.from(its.contentHash as string, 'base64').toString('hex'), atob(its.sealedPin as string).length]).toEqual([bills.contentHashes[0], 65 + 6 + 16])
  expect(Buffer.from((encrypt.mock.calls[1]![0] as AesGcmParams).additionalData as Uint8Array).toString().split('\n')).toEqual(['approve', String(deviceId), its.eventId, '', bills.contentHashes[0]])
  expect(lock).toMatchObject({ seq: 3, kind: 'lock' })
})
const say = async (page: Page, id: number, pin: string) => { const is = await page.approve(id, pin, toApprove); const its = answerOf(is, clock); return [is.is, typeof its === 'object' && 'proof' in its ? 'right' : its] }
test('OFF-01/S280 an approval has the answers of an unlock, which a screen can show, and both count the same tries of one person', async () => {
  expect(await say(open(), 1, right)).toEqual(['no_data', 'cannot'])
  const page = await ready({ people: [person(1), person(2), person(3, { pinCheck: null }), person(4, { roles: [role('2026-11-30')] })] })
  expect([await say(page, 3, right), await say(page, 4, right), await say(page, 5, right)]).toEqual([['no_pin', 'cannot'], ['no_role', 'cannot'], ['no_role', 'cannot']])
  await miss(page, 2)
  expect([await say(page, 1, wrong), await page.unlock(1, wrong)]).toEqual([['wrong', 'wrong'], { is: 'wrong', left: 1 }])
  expect(await say(page, 1, wrong)).toEqual(['paused', { pausedSeconds: pause / 1000 }])
  goOn(minute + 1)
  expect([await page.unlock(1, right), await say(page, 1, right), await say(page, 2, right)]).toMatchObject([{ is: 'paused' }, ['paused', { pausedSeconds: 240 }], ['approved', 'right']])
  goOn(pause)
  await miss(page, most - 1)
  expect(await say(page, 1, right)).toEqual(['approved', 'right'])
  expect(await page.unlock(1, wrong)).toEqual({ is: 'wrong', left: most - 1 })
  goOn(7 * day)
  expect(await say(page, 1, right)).toEqual(['expired', 'cannot'])
})
test('OFF-01/S280 nobody can approve who has to go to the server first, nor without a series or a store, and none of that counts as a wrong one', async () => {
  const page = await ready()
  await page.db.table('unlock').put({ key: 'online 2', online: 2 })
  expect(await say(page, 2, right)).toEqual(['go_online', 'cannot'])
  const [series, numbers] = [await page.rows('series'), await page.rows('numbers')]
  await Promise.all(['series', 'numbers'].map((table) => page.db.table(table).clear()))
  expect(await say(page, 1, right)).toEqual(['no_series', 'cannot'])
  await Promise.all([page.db.table('series').bulkPut(series), page.db.table('numbers').bulkPut(numbers)])
  const add = vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(() => { throw new DOMException('', 'QuotaExceededError') })
  expect(await page.approve(1, right, toApprove)).toEqual({ is: 'cannot', because: 'no_room' })
  add.mockRestore()
  expect([await page.events(), await page.unlock(1, wrong)]).toEqual([[], { is: 'wrong', left: most - 1 }])
  page.db.close()
  expect(await say(page, 1, right)).toEqual(['cannot', 'cannot'])
})
test('OFF-01/S281 the PIN of an approval is nowhere but in the seal of its event', async () => {
  const says = (['log', 'info', 'warn', 'error', 'debug'] as const).map((how) => vi.spyOn(console, how))
  const page = await ready()
  const told: unknown[] = [await page.approve(1, wrong, toApprove), await page.approve(1, right, toApprove)]
  const [{ sealedPin, ...event }] = (await page.events()) as [Record<string, unknown>]
  vi.spyOn(crypto.subtle, 'encrypt').mockRejectedValue(new Error(right))
  told.push(await page.approve(1, right, toApprove))
  expect(told.at(-1)).toEqual({ is: 'cannot', because: 'crypto' })
  const others = JSON.stringify([told, { ...localStorage }, says.map((s) => s.mock.calls), await page.rows('unlock'), event])
  for (const secret of [right, wrong, sealedPin as string]) expect(others).not.toContain(secret)
  expect(JSON.stringify(await Promise.all(page.db.tables.map((each) => each.toArray())))).not.toContain(right)
})

test('OFF-01/S222 the data and the counts go with the device, the shop and the installation, and events stay', async () => {
  const other = { installation: 'y' }
  for (const go of [(p: Page) => p.sale.belongTo(null), (p: Page) => p.pull({ deviceId: 99 }), (p: Page) => p.pull({ shopId: 99 }), (p: Page) => p.pull(other)]) {
    last++
    const page = await ready()
    await page.unlock(1, right)
    await miss(page, 1, 2)
    const late = { ...(await page.ask().catch(() => null)), shopId, deviceId, installation: file.set.installation, deviceAddedAt: file.set.deviceAddedAt, outs: 0 }
    await go(page)
    expect([await page.rows('unlock'), (await page.rows('events')).length, await page.take(data(), late)]).toEqual([[], 1, 'changed'])
    expect(await page.unlock(1, right)).toEqual({ is: 'no_data' })
  }
})
test('OFF-01/S222 what has to go and is still here unlocks nothing', async () => {
  const page = await ready()
  localStorage.setItem(owed, JSON.stringify({ gone: { shopId, deviceId }, but: null }))
  expect([await page.unlock(1, right), await page.now(1), await page.asking()]).toEqual([{ is: 'no_data' }, { is: 'no_data' }, null])
})
const no = () => { throw new DOMException('', 'QuotaExceededError') }
test('OFF-01/S244 nor when the browser cannot even keep that it has to go', async () => {
  const page = await ready()
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: no, removeItem: no })
  const clear = vi.spyOn(IDBObjectStore.prototype, 'clear').mockImplementation(no)
  const { forget } = forgetter(page.sale)
  expect(await forget({ gone: { shopId, deviceId }, but: null })).toMatchObject({ is: 'failed' })
  expect([await page.unlock(1, right), await page.now(1), await page.asking()]).toEqual([{ is: 'no_data' }, { is: 'no_data' }, null])
  clear.mockRestore()
  await forget({ gone: { shopId, deviceId }, but: null })
  expect(await page.rows('unlock')).toEqual([])
})
test('OFF-01/S245 a PIN is looked at once more when other data came meanwhile', async () => {
  const page = await ready()
  const encrypt = crypto.subtle.encrypt.bind(crypto.subtle)
  let its = { people: [person(1)] }
  const seal = vi.spyOn(crypto.subtle, 'encrypt').mockImplementation(async (...all) => { await page.askAnew(); expect(await page.take(data(its), await page.ask())).toBe('kept'); seal.mockImplementation(encrypt); return encrypt(...all) })
  expect(await page.unlock(1, right)).toMatchObject({ is: 'open' })
  expect(await page.events()).toHaveLength(1)
  its = { people: [person(1, { pinCheck: { salt, value: (value + 1) % 256 } })] }
  seal.mockImplementation(async (...all) => { await page.askAnew(); await page.take(data(its), await page.ask()); return encrypt(...all) })
  expect(await page.unlock(1, right)).toEqual({ is: 'wrong', left: most - 1 })
  expect(await page.events()).toHaveLength(1)
})
test('OFF-01/S246 it says who could unlock it now, with a name and roles only', async () => {
  expect(await open().people()).toEqual({ is: 'no_data' })
  const page = await ready({ people: [person(1, { roles: [role(), role('2026-11-30', 'owner')] }), person(2, { pinCheck: null }), person(3, { roles: [role('2026-11-30')] }), person(4), person(5)] })
  await page.db.table('unlock').put({ key: 'online 4', online: 4 })
  expect(await page.people()).toEqual({ is: 'people', people: [1, 5].map((id) => ({ id, name: `คนสมมติ ${id}`, roles: ['assistant'] })) })
  goOn(7 * day)
  expect(await page.people()).toEqual({ is: 'expired' })
})
test('OFF-01/S291 POS-07/S25 it says who may approve a bill today, with the rights that the gates ask for and nothing of a PIN', async () => {
  expect(await open().approvers()).toEqual({ is: 'no_data' })
  const [discount, dispense, override] = ['exceed-discount-limit', 'dispense-controlled', 'override-safety-gate'].map((its) => (validUntil: string | null = null) => ({ right: its, validUntil }))
  const page = await ready({ people: [person(1), person(2, { rights: [discount!('2026-12-01'), { right: 'view-cost', validUntil: null }] }), person(3, { rights: [dispense!()], pinCheck: null }), person(4, { rights: [discount!('2026-11-30')] }), person(5, { rights: [discount!(), dispense!(), override!()] }), person(6, { rights: [discount!()], roles: [role('2026-11-30')] })] })
  await page.db.table('unlock').put({ key: 'online 5', online: 5 })
  const [two, ...others] = [{ id: 2, mayDispense: false, mayOverrideSafety: false, mayExceedDiscount: true, shut: null }, { id: 3, mayDispense: true, mayOverrideSafety: false, mayExceedDiscount: false, shut: 'no_pin' }, { id: 5, mayDispense: true, mayOverrideSafety: true, mayExceedDiscount: true, shut: 'go_online' }].map((its) => ({ ...its, name: `คนสมมติ ${its.id}` }))
  expect(await page.approvers()).toEqual({ is: 'people', people: [two, ...others] })
  goOn(14 * 60 * minute) // it is the next day in Thailand
  expect(await page.approvers()).toEqual({ is: 'people', people: others })
  goOn(7 * day)
  expect(await page.approvers()).toEqual({ is: 'expired' })
})

const classify = (validUntil: string | null = null) => ({ right: 'classify-drugs', validUntil })
test('POS-03/S104 it says who may say the class of a drug today, also when that is all that they may', async () => {
  const page = await ready({ people: [person(1), person(2, { rights: [classify()] }), person(3, { rights: [classify('2026-11-30')] }), person(4, { rights: [classify()], roles: [role('2026-11-30')] }), person(5, { rights: [{ right: 'dispense-controlled', validUntil: null }] })] })
  const its = await page.approvers()
  expect(its.is === 'people' && its.people.map(({ id, mayClassify }) => [id, mayClassify])).toEqual([[2, true], [5, undefined]])
})

const server = vi.fn<() => Promise<Response>>()
function keep() { const stop = keepUnlockData({ opened: openStore({ name: `u${last}` }) }); stops.push(stop); return stop }
function byHand() {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance', 'Date'], now: issued })
  server.mockReset().mockImplementation(async () => new Response(JSON.stringify(data())))
  vi.stubGlobal('fetch', (url: string) => { expect(url).toBe('/api/device/offline'); return server() })
  dispatchEvent(new Event('online'))
}
const asked = async (times: number) => { await until(() => expect(server.mock.calls.length).toBeGreaterThanOrEqual(times)); await settled(); expect(server).toHaveBeenCalledTimes(times) }

test('OFF-01/S220 it comes by itself once there is a set, and again only when it is old or somebody new has a PIN', async () => {
  byHand()
  server.mockImplementation(async () => new Response(JSON.stringify(data({ people: [person(1, { pinCheck: null })] }))))
  const page = open()
  const stop = keep()
  await settled()
  await page.pull()
  await asked(1)
  stop()
  keep(); keep()
  vi.advanceTimersByTime(every - look)
  await asked(1)
  server.mockImplementation(async () => new Response(JSON.stringify(data())))
  await page.unlockedOnline(1)
  await until(async () => expect((await page.rows('unlock'))[0]).toMatchObject({ set: { people: [{ pinCheck: { salt } }, {}] } }))
  await settled()
  const before = server.mock.calls.length
  await page.unlockedOnline(1)
  await asked(before)
  vi.advanceTimersByTime(every)
  await until(() => expect(server.mock.calls.length).toBeGreaterThan(before))
})
test('OFF-01/S220 data that came while the clock was ahead is due once that is set right, also after another look at it', async () => {
  clock += 30 * day
  const page = await ready()
  expect(await page.asking()).toBeNull()
  clock -= 30 * day
  await open().now(1)
  expect(await open().asking()).toMatchObject({ deviceId })
  expect(await page.take(data(), await page.ask())).toBe('kept')
  expect(await open().asking()).toBeNull()
})
test('OFF-01/S220 an order to ask again that comes while an answer is awaited is not lost, and an older answer does not take the place of a newer one', async () => {
  const none = { people: [person(1, { pinCheck: null })] }
  const page = await ready(none)
  await page.unlockedOnline(1)
  const early = await page.ask()
  await page.unlockedOnline(1)
  expect(await page.take(data(none), early)).toBe('kept')
  const [late, newer] = [await page.ask(), await page.ask()]
  expect(await page.take(data(), newer)).toBe('kept')
  expect(await page.take(data(none), late)).toBe('changed')
  expect([await page.asking(), await page.unlock(1, right)]).toMatchObject([null, { is: 'open' }])
})
test('OFF-01/S220 nor is it when the program itself is asking, which asks once more at once', async () => {
  byHand()
  const none = JSON.stringify(data({ people: [person(1, { pinCheck: null })] }))
  const held: ((answer: Response) => void)[] = []
  server.mockImplementationOnce(() => new Promise((done) => { held.push(done) }))
  const page = open()
  await page.pull()
  expect(await page.take(JSON.parse(none), await page.ask())).toBe('kept')
  await page.unlockedOnline(1)
  keep()
  await asked(1)
  await page.unlockedOnline(1)
  await settled()
  held[0]!(new Response(none))
  await asked(2)
  expect(await page.asking()).toBeNull()
})
test('OFF-01/S221 what is here stays when nothing right comes, and it does not ask again at once', async () => {
  const page = await ready()
  byHand()
  vi.setSystemTime(issued + every)
  const all: (() => Promise<Response>)[] = [async () => { throw new TypeError('net') }, ...[502, 500, 401].map((status) => async () => new Response('{}', { status })), ...[{}, data({ people: [person(1), person(2, { name: 5 })] }), data({ key: null })].map((body) => async () => new Response(JSON.stringify(body)))]
  keep()
  await asked(1)
  onTestFinished(() => { dispatchEvent(new Event('online')) })
  for (const [i, bad] of all.entries()) {
    await page.db.table('unlock').put({ key: 'due', id: `${i}` })
    server.mockReset().mockImplementation(bad)
    dispatchEvent(new Event('online'))
    await asked(1)
    vi.advanceTimersByTime(wait - look)
    await asked(1)
    vi.advanceTimersByTime(look)
    await asked(2)
    expect((await page.rows('unlock')).find((r) => r.key === 'set'), String(i)).toMatchObject({ set: { people: [{ id: 1 }, { id: 2, name: 'คนสมมติ 2' }] } })
  }
})
test('OFF-01/S243 when the net comes back while it still waits for an answer that never comes, it asks again at once', async () => {
  const page = await ready()
  byHand()
  await page.askAnew()
  const held: (() => void)[] = []
  server.mockImplementationOnce(() => new Promise((_, fail) => { held.push(() => fail(new TypeError('net'))) }))
  keep()
  dispatchEvent(new Event('online')) // it did not come in a test before this one
  await asked(1)
  dispatchEvent(new Event('online'))
  await settled()
  held[0]!()
  await asked(2)
  await until(async () => expect(await page.asking()).toBeNull())
})
test('OFF-01/S237 what a page of before kept is still there, and unlocking goes on from its numbers', async () => {
  const old = openStore({ name: `u${last}`, versions: versions.slice(0, -1) })
  const number = { shopId, deviceId, series: 'A', seq: 8, period: '2569-12', n: 8 }
  await old.inOne('rw', ['sale', 'server', 'series', 'numbers', 'carts'].map((t) => old.db.table(t)), async () => {
    await old.db.table('sale').put({ key: 'till', shopId, deviceId })
    await old.db.table('server').put({ key: 'origin', shopId, deviceId, epoch: 'a', outs: 0, isOut: false })
    await old.db.table('series').put({ key: `${shopId} ${deviceId}`, series: 'A', of: 'made-up', epoch: 'a' })
    await old.db.table('numbers').put(number)
    await old.db.table('carts').put({ id: 'made-up' })
  })
  const page = open()
  expect(await page.take(data(), await page.ask())).toBe('kept')
  expect(await page.unlock(1, right)).toMatchObject({ is: 'open' })
  expect([await page.rows('numbers'), (await page.rows('carts')).length]).toEqual([[{ ...number, seq: 9 }], 1])
  expect(await old.inOne('r', [old.db.table('sale')], async () => true)).toMatchObject({ because: 'newer_page' })
})

test('SYS-04/S11 who is in charge can be read without a server, and what is not known is not nobody', async () => {
  const charge = { staffId: 1, type: 'in_charge', startsOn: '2026-01-01', endsOn: null, notifiedOn: null }
  const stands = { staffId: 2, type: 'substitute', startsOn: '2026-12-05', endsOn: '2026-12-09', notifiedOn: '2026-12-01' }
  expect(await open().posts()).toBeNull()
  const page = await ready() // of a server from before
  expect(await page.posts()).toBeNull()
  const take = async (posts: unknown) => { goOn(every); return page.take(data({ posts }), await page.ask()) }
  expect([await take([{ ...charge, noticeRef: 'not kept' }, stands]), await page.posts(), await open().posts()]).toEqual(['kept', [charge, stands], [charge, stands]])
  for (const odd of [null, {}, [{ ...charge, type: 'helper' }], [{ ...charge, startsOn: null }], [charge, { ...stands, staffId: 0 }], [{ ...charge, endsOn: undefined }], [{ ...stands, notifiedOn: 'x' }]]) expect(await take(odd)).toBe('wrong')
  expect(await page.posts()).toEqual([charge, stands])
  expect([await take([]), await page.posts()]).toEqual(['kept', []])
  await page.db.table('unlock').where('key').equals('set').modify((row: { shopId: number }) => { row.shopId++ }) // of another shop
  expect(await page.posts()).toBeNull()
  expect([await take([charge]), await page.posts()]).toEqual(['kept', [charge]])
  goOn(7 * day)
  expect(await page.posts()).toBeNull()
})

/** The first two may hand over drugs, and the first is in charge of the shop until that day. */
const [mayDispense, year] = [{ rights: [{ right: 'dispense-controlled', validUntil: null }] }, { type: 'in_charge', startsOn: '2026-01-01', endsOn: null, notifiedOn: null }]
const withPosts = (more = {}) => ready({ people: [person(1, mayDispense), person(2, mayDispense), person(3)], posts: [{ ...year, staffId: 1 }, { ...year, staffId: 3 }], ...more })
/** They give their PIN, and go on duty with it. */
const goes = async (page: Page, id = 1) => { await page.fits(id, right); return page.goOnDuty(id, clock) }
const dutyOf = async (page: Page) => { const its = await page.duty(); if ('is' in its) throw new Error(its.because); return its.on }
test('SYS-04/S31 SYS-04/S33 whoever is on duty is so in every tab and after the page is opened anew, and only their number and the time are kept', async () => {
  expect(await dutyOf(open())).toBeNull() // nothing is known of this browser, which is not nobody
  const page = await withPosts()
  expect(await dutyOf(page)).toEqual([])
  expect([await page.fits(1, right), await page.goOnDuty(1, clock)]).toEqual([{ is: 'approved', proof: null }, { is: 'on' }])
  goOn(minute)
  expect([await page.goOnDuty(1, clock, false), await dutyOf(open())]).toEqual([{ is: 'on' }, [{ staffId: 1, since: issued, seen: issued + minute }]])
  const row = (await page.rows('unlock')).find((r) => r.duty)!
  expect(Object.keys(row).toSorted()).toEqual(['deviceAddedAt', 'deviceId', 'duty', 'epoch', 'event', 'installation', 'key', 'seen', 'shopId', 'since', 'staffId'])
  expect((await page.events()).map((e) => e.eventId)).toEqual([row.event])
  goOn(every)
  expect([await page.take(data({ people: [person(1)] }), await page.ask()), await dutyOf(page)]).toEqual(['kept', [{ staffId: 1, since: issued, seen: issued + minute }]])
  expect([await open().goOffDuty(1, clock), await dutyOf(page)]).toEqual([null, []])
  // Somebody else said meanwhile that they left.
  await page.goOnDuty(1, clock, false)
  expect(await dutyOf(page)).toEqual([])
})
const left = async () => { const its = await open().duty(); return 'is' in its ? its : its.leftAt }
test('LBL-01/S34 when somebody last went off duty here is known in every tab, also after the server heard of it, and not on another device', async () => {
  const page = await withPosts()
  await goes(page)
  expect(await left()).toBeUndefined()
  // Nobody was, so nobody left.
  await page.goOffDuty(3, clock)
  expect(await left()).toBeUndefined()
  await page.goOffDuty(1, clock + 5)
  expect(await left()).toBe(clock + 5)
  await page.db.table('unlock').where('key').startsWith('duty').delete()
  await page.db.table('events').clear()
  expect(await left()).toBe(clock + 5)
  await page.pull({ deviceId: deviceId + 1 })
  expect(await left()).toBeUndefined()
})
test.each([
  ['another shop', async (page: Page) => page.pull({ shopId: shopId + 1 }), false],
  ['another device', async (page: Page) => page.pull({ deviceId: deviceId + 1 }), false],
  ['a new installation with the same numbers', async (page: Page) => page.pull({ installation: 'made-up-other' }), false],
  ['a device that is not allowed any more', async (page: Page) => page.sale.noteOut(), false],
  ['a database that was put back', async (page: Page) => page.db.table('server').toCollection().modify((row: { epoch?: unknown }) => { row.epoch = 'made-up' }), false],
  ['the same device', async (page: Page) => page.pull(), true],
])('SYS-04/S32 with %s the duty goes, or stays only when nothing changed', async (_, becomes, stays) => {
  const page = await withPosts()
  await goes(page)
  expect(await dutyOf(page)).toHaveLength(1)
  await becomes(page)
  expect([(await dutyOf(page))?.length ?? 0, (await dutyOf(open()))?.length ?? 0]).toEqual(stays ? [1, 1] : [0, 0])
})
test('SYS-04/S35 only a pharmacist whom the list of the shop names today goes on duty', async () => {
  const page = await withPosts({ posts: [{ ...year, staffId: 1, endsOn: '2026-12-01' }, { ...year, staffId: 3 }] })
  const all = () => Promise.all([1, 2, 3].map(async (id) => (await goes(page, id)).is))
  expect(await all()).toEqual(['on', 'not_in_charge', 'not_in_charge'])
  await page.goOffDuty(1, clock)
  goOn(day)
  expect([await all(), await dutyOf(page)]).toEqual([['not_in_charge', 'not_in_charge', 'not_in_charge'], []])
  const old = await ready({ people: [person(1, mayDispense)] }) // a server that says nothing of posts
  expect(await goes(old)).toEqual({ is: 'not_in_charge' })
})
test('SYS-04/S35 a PIN to go on duty counts with the others, and a right one does not end the count', async () => {
  const page = await withPosts()
  await miss(page, 2)
  expect(await page.fits(1, wrong)).toEqual({ is: 'wrong', left: most - 3 })
  expect(await page.fits(1, right)).toEqual({ is: 'approved', proof: null })
  expect(await page.fits(1, wrong)).toEqual({ is: 'wrong', left: most - 4 })
  expect((await page.fits(1, wrong)).is).toBe('paused')
  expect([(await page.fits(1, right)).is, (await page.unlock(1, right)).is, (await page.fits(2, right)).is]).toEqual(['paused', 'paused', 'approved'])
  expect(await page.rows('events')).toEqual([])
})
test('SYS-04/S33 what cannot be written is not on duty, and what cannot be removed still is', async () => {
  const page = await withPosts()
  page.db.close()
  expect([await page.goOnDuty(1, clock), await page.goOffDuty(1, clock), await dutyOf(open())]).toMatchObject([{ is: 'cannot' }, { is: 'cannot' }, []])
})

const kinds = async (page: Page) => (await page.events()).map((e) => e.kind)
test('SYS-04/S50 going on duty is an event with the PIN sealed for it, and one PIN also does for the bill', async () => {
  const page = await withPosts()
  const bound = vi.spyOn(crypto.subtle, 'encrypt')
  expect((await page.approve(1, right, toApprove)).is).toBe('approved')
  goOn(minute)
  expect(await page.goOnDuty(1, issued + 5)).toEqual({ is: 'on' })
  await page.approve(1, right, toApprove)
  expect(await page.goOnDuty(1, clock, false)).toEqual({ is: 'on' })
  expect(await kinds(page)).toEqual(['approve', 'duty', 'approve'])
  const [bill, duty] = await page.events()
  expect(duty).toEqual({ eventId: expect.any(String), series: 'A', seq: (bill!.seq as number) + 1, kind: 'duty', at: thaiTime(issued + 5), staffId: 1, keyId: pins.key.id, sealedPin: expect.any(String) })
  const [params, , typed] = bound.mock.calls[1]!
  expect(Buffer.from((params as AesGcmParams).additionalData as Uint8Array).toString().split('\n')).toEqual(['duty', `${deviceId}`, duty!.eventId, `${duty!.seq as number}`])
  expect(Buffer.from(typed as Uint8Array).toString()).toBe(right)
  // That they are still there, with a PIN.
  goOn(minute)
  expect([await goes(page), (await dutyOf(page))![0]]).toEqual([{ is: 'on' }, { staffId: 1, since: issued + 5, seen: clock }])
  expect(await kinds(page)).toEqual(['approve', 'duty', 'approve', 'duty'])
})
test('SYS-04/S51 leaving is an event without a PIN, once, and it ends no count of wrong ones', async () => {
  const [page, tab] = [await withPosts(), open()]
  await goes(page)
  await miss(page, 2)
  expect([await page.goOffDuty(1, clock), await tab.goOffDuty(1, clock)]).toEqual([null, null])
  expect(await page.events()).toMatchObject([{ kind: 'duty' }, { series: 'A', seq: 2, kind: 'off_duty', at: thaiTime(clock), staffId: 1 }])
  expect(Object.keys((await page.events())[1]!).toSorted()).toEqual(['at', 'eventId', 'kind', 'seq', 'series', 'staffId'])
  expect(await page.fits(1, wrong)).toEqual({ is: 'wrong', left: most - 3 })
})
test.each([['events', 'add'], ['unlock', 'put']] as const)('SYS-04/S52 when %s cannot be written neither the event nor the duty is there', async (table, how) => {
  const page = await withPosts()
  await page.fits(1, right)
  const before = IDBObjectStore.prototype[how]
  const broken = vi.spyOn(IDBObjectStore.prototype, how).mockImplementation(function (this: IDBObjectStore, ...its) { if (this.name === table) throw new DOMException('', 'QuotaExceededError'); return before.apply(this, its) })
  expect((await page.goOnDuty(1, clock)).is).toBe('cannot')
  broken.mockRestore()
  expect([await dutyOf(page), await kinds(page)]).toEqual([[], []])
  await goes(page)
  const removes = vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(() => { throw new DOMException('', 'QuotaExceededError') })
  expect((await page.goOffDuty(1, clock))?.is).toBe('cannot')
  removes.mockRestore()
  expect([(await dutyOf(page))?.length, await kinds(page)]).toEqual([1, ['duty']])
  await page.fits(1, right)
  await page.db.table('series').where('key').notEqual('store').delete()
  expect([await page.goOffDuty(1, clock), await page.goOnDuty(1, clock), (await dutyOf(page))?.length]).toEqual([{ is: 'no_series' }, { is: 'no_series' }, 1])
})
test('SYS-04/S53 a PIN does for one duty of that person, soon after it was typed', async () => {
  const page = await withPosts({ posts: [{ ...year, staffId: 1 }, { ...year, staffId: 2 }] })
  const on = async (id: number) => (await page.goOnDuty(id, clock)).is
  expect([await on(1), await goes(page), await on(1), await on(2)]).toEqual(['cannot', { is: 'on' }, 'cannot', 'cannot'])
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  await page.fits(2, right)
  vi.advanceTimersByTime(10_000)
  vi.useRealTimers()
  expect([await on(2), await kinds(page)]).toEqual(['cannot', ['duty']])
  expect(JSON.stringify([await page.rows('unlock'), await page.rows('events')])).not.toContain(right)
})
test('SYS-04/S54 a duty of a version that sent none is no duty, stops nothing, and takes one PIN', async () => {
  const page = await withPosts()
  await goes(page)
  await page.db.table('unlock').where('key').equals('duty 1').modify((row: { event?: string }) => { delete row.event })
  expect([await dutyOf(page), (await page.duty())]).toMatchObject([[], { posts: [{ staffId: 1 }, { staffId: 3 }] }])
  goOn(minute)
  expect([await goes(page), await dutyOf(page)]).toEqual([{ is: 'on' }, [{ staffId: 1, since: clock, seen: clock }]])
})
test('SYS-04/S55 when the server says that the PIN of a duty was wrong the duty goes, unless they gave another since', async () => {
  const page = await withPosts({ posts: [{ ...year, staffId: 1 }, { ...year, staffId: 2 }] })
  for (const id of [1, 2, 2]) await goes(page, id)
  const hears = async (...results: string[]) => { const its = await page.toSend(); if ('is' in its) throw new Error(its.because); return page.answered(its.slice(0, results.length), results) }
  await hears('ok', 'enter_pin')
  expect((await dutyOf(page))?.map((d) => d.staffId)).toEqual([1, 2])
  await hears('enter_pin')
  expect([(await dutyOf(page))?.map((d) => d.staffId), (await page.unlock(2, right)).is, await kinds(page)]).toEqual([[1], 'go_online', []])
})

const forBoth = { ...toApprove, isDuty: true as const }
test('SYS-04/S72 SYS-04/S75 one PIN for a bill and a duty is one event, sealed for its place and for what is approved', async () => {
  const page = await withPosts()
  const bound = vi.spyOn(crypto.subtle, 'encrypt')
  await miss(page, most - 1)
  const is = await page.approve(1, right, forBoth)
  const [event, ...others] = await page.events()
  expect([is, others]).toEqual([{ is: 'approved', proof: { event: event!.eventId, ...forBoth } }, []])
  const hash = Buffer.from(bills.contentHashes[0]!, 'hex')
  expect(event).toEqual({ eventId: expect.any(String), series: 'A', seq: event!.seq, kind: 'duty_approve', at: thaiTime(toApprove.at), staffId: 1, keyId: pins.key.id, contentHash: hash.toString('base64'), sealedPin: expect.any(String) })
  const [params] = bound.mock.calls[0]!
  expect(Buffer.from((params as AesGcmParams).additionalData as Uint8Array).toString().split('\n')).toEqual(['duty_approve', `${deviceId}`, event!.eventId, `${event!.seq as number}`, bills.contentHashes[0]])
  expect(await dutyOf(open())).toEqual([{ staffId: 1, since: toApprove.at, seen: toApprove.at }])
  // The count of wrong ones begins anew, as after any approval, and the PIN does for no other duty.
  expect([await page.unlock(1, wrong), (await page.goOnDuty(1, clock)).is]).toEqual([{ is: 'wrong', left: most - 1 }, 'cannot'])
  const its = await page.toSend()
  if ('is' in its) throw new Error(its.because)
  await page.answered(its, ['enter_pin'])
  expect([await dutyOf(page), (await page.unlock(1, right)).is]).toEqual([[], 'go_online'])
})
test.each([['events', 'add'], ['unlock', 'put']] as const)('SYS-04/S73 when %s cannot be written there is neither an approval nor a duty', async (table, how) => {
  const page = await withPosts()
  const before = IDBObjectStore.prototype[how]
  const broken = vi.spyOn(IDBObjectStore.prototype, how).mockImplementation(function (this: IDBObjectStore, ...its) { if (this.name === table && (table === 'events' || (its[0] as { duty?: true }).duty)) throw new DOMException('', 'QuotaExceededError'); return before.apply(this, its) })
  const is = await page.approve(1, right, forBoth)
  broken.mockRestore()
  expect([is.is, await dutyOf(page), await kinds(page)]).toEqual(['cannot', [], []])
})
test('SYS-04/S73 nor for who is not in charge, with a wrong PIN, or when nobody waits for it any more', async () => {
  const page = await withPosts()
  expect([(await page.approve(2, right, forBoth)).is, (await page.approve(1, wrong, forBoth)).is, (await page.approve(1, right, forBoth, () => false)).is]).toEqual(['not_in_charge', 'wrong', 'no_data'])
  expect([await dutyOf(page), await kinds(page)]).toEqual([[], []])
})
