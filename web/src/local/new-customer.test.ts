// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { settled, until } from '@/ui/testing'
import { first, rest } from './bill-send'
import { keptFor } from './customer-store'
import { keepSendingCustomers, sendLast } from './event-send'
import { owed } from './forget'
import { lostCustomers, newCustomerStore } from './new-customer'
import { saleStore } from './sale-store'
import { openStore } from './store'

// Every name and phone here is made up.
const here = { shopId: 1, deviceId: 7 }
const [sees, saved] = [['sell', 'view-customers'], { is: 'saved', key: expect.any(String) as string }]
type Sent = { key: string; name: string; phone: string | null; staffId: number | null; at: string }
let [last, stops] = [0, [] as (() => void)[]]
/** The texts of each request, and what the server says to one. Null: nothing comes. */
let bodies: string[][] = []
let says: (all: Sent[]) => unknown[] | Response | null | Promise<unknown[]>
beforeEach(() => {
  last++
  localStorage.clear()
  ;[bodies, says] = [[], (all) => all.map(() => 'ok')]
  vi.stubGlobal('fetch', async (url: string, { body }: { body: string }) => {
    expect(url).toBe('/api/customers/from-till')
    const { customers } = JSON.parse(body) as { customers: string[] }
    bodies.push(customers)
    const its = await says(customers.map((text) => JSON.parse(text) as Sent))
    if (!its) throw new TypeError('net')
    return its instanceof Response ? its : new Response(JSON.stringify({ results: its }))
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
})
afterEach(() => { for (const stop of stops.splice(0)) stop(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

async function till() {
  const opened = openStore({ name: `n${last}` })
  stops.push(() => opened.db.close())
  const store = saleStore(opened)
  await store.belongTo(here)
  const add = (name: string, phone = '', isSure = false, rights = sees) => store.customers.add(here, rights, { name, phone, by: 3, at: Date.UTC(2026, 11, 31, 20), isSure })
  const find = async (typed: string) => { const its = await store.customers.find(here, sees, typed); return its.is === 'searched' ? its.customers.map(({ name }) => name) : its.is === 'no_list' ? [its.because, ...(its.added ?? []).map(({ name }) => name)] : its }
  const list = async (...customers: object[]) => store.customers.take({ ...here, version: `v${Math.random()}`, serverTime: '2026-06-15T05:00:00Z', customers }, { mark: 'unread', version: null })
  const rows = opened.db.table<{ key: string; state: string; name: string; at: number }, string>('newCustomers')
  return { ...store, queue: newCustomerStore(opened), add, find, list, rows, states: async () => (await rows.toArray()).map(({ state }) => state).toSorted() }
}
const start = () => { const stop = keepSendingCustomers({ opened: openStore({ name: `n${last}` }) }); stops.push(stop); return stop }
const pass = async (ms: number) => { vi.advanceTimersByTime(ms); await settled() }
const asked = async (times: number) => { await until(() => expect(bodies.length).toBeGreaterThanOrEqual(times)); await settled(); expect(bodies).toHaveLength(times) }
const are = (its: Awaited<ReturnType<typeof till>>, ...states: string[]) => until(async () => expect(await its.states()).toEqual(states))
const lost = () => localStorage.getItem(lostCustomers)

test('CUS-02/S45 who was added is kept and found at once, without the server and without any list of it', async () => {
  const its = await till()
  expect([await its.add(' ก  สมมติ '), await its.find('สมมติ')]).toEqual([saved, ['not_come', 'ก สมมติ']])
  await its.list({ key: 'k1', name: 'ข สมมติ', phone: null })
  expect([await its.find('สมมติ'), await its.find('ก สมมติ')]).toEqual([['ก สมมติ', 'ข สมมติ'], ['ก สมมติ']])
  vi.setSystemTime(Date.now() + keptFor)
  expect(await its.find('สมมติ')).toEqual(['not_come', 'ก สมมติ'])
  expect(bodies).toEqual([])
  // Nobody without the right adds one, nor a page of another device.
  expect(await its.add('ก สมมติ', '', false, ['sell'])).toEqual({ is: 'no_right' })
  await its.belongTo({ ...here, shopId: 2 })
  expect([await its.add('ค สมมติ'), await its.rows.count()]).toEqual([{ is: 'refused', because: 'other_till' }, 0])
})
test('CUS-02/S46 a phone that somebody has already is said first, with who that is, and another person is kept once that is sure', async () => {
  const its = await till()
  await its.list({ key: 'k1', name: 'แม่ สมมติ', phone: '0800000001' })
  expect([await its.add('ลูก สมมติ', '+66 80-000-0001'), await its.rows.count()]).toEqual([{ is: 'same_phone', isMore: false, customers: [{ key: 'k1', name: 'แม่ สมมติ', phoneEnd: '0001' }] }, 0])
  expect(await its.add('ลูก สมมติ', '+66 80-000-0001', true)).toEqual(saved)
  expect(await its.add('หลาน สมมติ', '0800000001')).toMatchObject({ is: 'same_phone', customers: [{ name: 'แม่ สมมติ' }, { name: 'ลูก สมมติ' }] })
})
test.each([
  ['', '', ['name']], [' - ', '', ['name']], ['ก'.repeat(201), '', ['name']], ['0800000001', '', ['name']], ['…', '', ['name']], ['ก สมมติ', '08000000', ['phone']], ['ก สมมติ', '0'.repeat(16), ['phone']], ['ก สมมติ', '0800000001 ต่อ 2', ['phone']], ['', '12', ['name', 'phone']],
  ['ก\u0007 สมมติ', '', ['name']], ['ก\uFFFD สมมติ', '', ['name']], ['ก สมมติ', `080${'-'.repeat(91)}0000001`, ['phone']], ['ก สมมติ', '0800\u0007000001', ['phone']], ['ก สมมติ', `080${'-'.repeat(90)}0000001`, null],
  ['ก'.repeat(200), '-', null], ['ก สมมติ', '๐๘๐-๐๐๐-๐๐๐๑', null],
])('CUS-02/S47 %s with the phone %s: wrong is %j', async (name, phone, wrong) => {
  const its = await till()
  const did = await its.add(name, phone)
  expect([did.is === 'wrong' ? Object.keys(did.wrong) : null, await its.rows.count()]).toEqual([wrong, wrong ? 0 : 1])
})
test('CUS-02/S49 each goes by itself, with who added them and when, and the same text again when no answer came or the program was closed', async () => {
  const its = await till()
  await its.add('ก สมมติ', '080-000-0001')
  says = () => null
  const stop = start()
  await asked(1)
  expect(JSON.parse(bodies[0]![0]!)).toEqual({ key: saved.key, name: 'ก สมมติ', phone: '080-000-0001', staffId: 3, at: '2027-01-01T03:00:00.000+07:00' })
  await pass(first)
  stop() // The server has them, and this page never heard it.
  says = (all) => all.map(() => 'ok')
  start()
  await are(its, 'sent')
  expect(bodies).toEqual([bodies[0], bodies[0], bodies[0]])
  await its.add('ข สมมติ')
  await asked(4)
})
test('CUS-02/S49 two tabs that send the same at once: both say the same key, and it is over after the first answer', async () => {
  const its = await till()
  await its.add('ก สมมติ')
  const answers: ((all: unknown[]) => void)[] = []
  says = () => new Promise((done) => { answers.push(done) })
  start(); start()
  await asked(2)
  expect(bodies[0]).toEqual(bodies[1])
  answers[0]!(['ok'])
  await are(its, 'sent')
  answers[1]!(['other']) // whatever comes late
  await settled()
  expect([await its.states(), await its.queue.stuck(true), bodies.length]).toEqual([['sent'], { n: 0, customers: [] }, 2])
})
test('CUS-02/S50 what the server never takes waits for somebody, the others go, and what it could not keep goes again', async () => {
  const its = await till()
  for (const name of ['ก สมมติ', 'ข สมมติ', 'ค สมมติ', 'ง สมมติ']) await its.add(name, name === 'ก สมมติ' ? '0800000001' : '')
  const results: Record<string, string> = { 'ก สมมติ': 'refused', 'ข สมมติ': 'other', 'ค สมมติ': 'failed', 'ง สมมติ': 'ok', 'กอ สมมติ': 'ok' }
  says = (all) => all.map(({ name }) => results[name])
  start()
  await are(its, 'other', 'refused', 'sent', 'waiting')
  const stuck = async () => ((await its.queue.stuck(true)) as { customers: { key: string; name: string; mayFix: boolean }[] }).customers.toSorted((a, b) => a.name.localeCompare(b.name))
  const [one, two] = await stuck()
  expect([one, two]).toMatchObject([{ name: 'ก สมมติ', phone: '0800000001', mayFix: true }, { name: 'ข สมมติ', mayFix: false }])
  expect(await its.find('ข สมมติ')).toEqual(['not_come'])
  results['ค สมมติ'] = 'ok'
  await pass(rest)
  await are(its, 'other', 'refused', 'sent', 'sent')
  await pass(10 * rest)
  expect(bodies.map(({ length }) => length)).toEqual([4, 1])
  expect(await its.queue.fix(one!.key, '', '12')).toMatchObject({ wrong: { name: expect.any(String), phone: expect.any(String) } })
  expect(await its.queue.fix(one!.key, 'กอ สมมติ', '')).toBeNull()
  await are(its, 'other', 'sent', 'sent', 'sent')
  expect(JSON.parse(bodies.at(-1)![0]!)).toMatchObject({ key: one!.key, name: 'กอ สมมติ', phone: null })
  expect([await its.queue.drop(one!.key), await its.queue.drop(two!.key), await stuck(), lost()]).toEqual([0, 1, [], null])
})
test('CUS-02/S50 an answer to what somebody changed meanwhile does not count', async () => {
  const its = await till()
  await its.add('ก สมมติ')
  const [waits] = (await its.queue.toSend()) as { id: string; text: string }[]
  await its.rows.toCollection().modify({ name: 'ข สมมติ' })
  await its.queue.answered([waits!], ['refused'])
  expect(await its.states()).toEqual(['waiting'])
})
test('CUS-02/S50 a damaged one is told of, keeps no other back, and can only be thrown away', async () => {
  const its = await till()
  await its.add('ก สมมติ')
  await its.rows.toCollection().modify({ at: NaN }).then(() => its.add('ข สมมติ'))
  start()
  await are(its, 'sent', 'waiting')
  expect([await its.queue.stuck(true), await its.queue.stuck(false)]).toEqual([{ n: 1, customers: [{ key: saved.key, name: 'ก สมมติ', phone: '', mayFix: false }] }, { n: 1 }])
  expect(await its.queue.drop((await its.rows.toArray()).find(({ state }) => state === 'waiting')!.key)).toBe(1)
})
test.each([['another device', { ...here, deviceId: 8 }], ['another shop', { ...here, shopId: 2 }], ['revoked', null]])('CUS-02/S52 %s: what was not sent goes, its number is told, and an answer that comes after that changes nothing', async (_, next) => {
  const its = await till()
  for (const name of ['ก สมมติ', 'ข สมมติ']) await its.add(name)
  await its.queue.answered([((await its.queue.toSend()) as { id: string; text: string }[])[0]!], ['ok'])
  let say!: (all: unknown[]) => void
  says = () => new Promise((done) => { say = done })
  start()
  await asked(1)
  const told = vi.fn()
  addEventListener(lostCustomers, told, { once: true })
  await its.belongTo(next)
  expect([await its.rows.count(), lost(), told.mock.calls.length]).toEqual([0, '1', 1])
  say(['refused'])
  await pass(10 * rest)
  expect([await its.rows.count(), lost(), bodies.length, await its.queue.stuck(true)]).toEqual([0, '1', 1, { n: 0, customers: [] }])
})
test('CUS-02/S52 a lock, no net or a store that cannot be read takes nobody away, and nothing of before goes in the name of the next device', async () => {
  const its = await till()
  await its.add('ก สมมติ')
  await its.noteOut()
  await its.customers.tidy()
  expect([await its.queue.toSend(), await its.rows.count()]).toEqual([[], 1])
  await its.rows.db.table('server').clear()
  localStorage.setItem(owed, JSON.stringify({ gone: here, but: null })) // It has to go, and could not yet.
  expect([await its.queue.toSend(), await its.find('สมมติ'), await its.queue.stuck(true)]).toEqual([[], ['not_come'], { n: 0, customers: [] }])
  localStorage.removeItem(owed)
  const { get } = IDBObjectStore.prototype
  vi.spyOn(IDBObjectStore.prototype, 'get').mockImplementation(function (this: IDBObjectStore, ...row) { if (this.name === 'sale') throw new DOMException('', 'UnknownError'); return get.apply(this, row) })
  await its.customers.tidy()
  expect([await its.rows.count(), lost()]).toEqual([1, null])
})
test('CUS-02/S52 whoever leaves the shop account sends them first', async () => {
  const its = await till()
  await its.add('ก สมมติ')
  expect(await its.queue.unsent()).toBe(1)
  await sendLast(5_000, openStore({ name: `n${last}` }))
  await its.belongTo(null)
  expect([bodies.length, await its.queue.unsent(), lost()]).toEqual([1, 0, null])
})
test.each(['before', 'after'])('CUS-02/S58 this browser becomes another device just %s a customer is written or read: the name neither stays nor goes to the next one', async (when) => {
  const its = await till()
  const next = { ...here, shopId: 2 }
  const { add, getAll } = IDBObjectStore.prototype
  let moves: Promise<unknown> | undefined
  // The transaction of the rows is over before the other one may begin.
  const move = () => { moves ??= openStore({ name: `n${last}` }).db.table('sale').put({ key: 'till', ...next }) }
  vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(function (this: IDBObjectStore, ...row) { if (this.name === 'newCustomers') move(); return add.apply(this, row) })
  if (when === 'before') await its.belongTo(next)
  expect([await its.add('ก สมมติ'), await its.rows.count()]).toEqual([{ is: 'refused', because: 'other_till' }, 0])
  await moves
  vi.restoreAllMocks()
  await its.rows.db.table('sale').put({ key: 'till', ...here })
  expect(await its.add('ข สมมติ')).toEqual(saved)
  moves = undefined
  vi.spyOn(IDBObjectStore.prototype, 'getAll').mockImplementation(function (this: IDBObjectStore, ...row) { if (this.name === 'newCustomers') move(); return getAll.apply(this, row) })
  vi.spyOn(IDBIndex.prototype, 'getAll').mockImplementation(function (this: IDBIndex) { move(); return getAll.call(this.objectStore) as never })
  expect(await its.queue.toSend()).toEqual([])
  await moves
})
test('CUS-02/S53 who was sent is found until the list of the server has them, never twice, and not for longer than 30 days', async () => {
  const its = await till()
  const { key } = (await its.add('ก สมมติ', '0800000001')) as { key: string }
  await its.list({ key, name: 'ก สมมติ', phone: null }) // before its answer came
  expect(await its.find('สมมติ')).toEqual(['ก สมมติ'])
  await its.add('ข สมมติ')
  start()
  await are(its, 'sent', 'sent')
  await its.list()
  expect(await its.find('สมมติ')).toEqual(['ก สมมติ', 'ข สมมติ'])
  // Somebody changed the file since.
  await its.list({ key, name: 'กอ สมมติ', phone: null })
  expect([await its.find('สมมติ'), await its.find('0800000001'), await its.states()]).toEqual([['กอ สมมติ', 'ข สมมติ'], [], ['sent']])
  vi.setSystemTime(Date.now() + keptFor + 1)
  await its.customers.tidy()
  expect([await its.rows.count(), lost()]).toEqual([0, null])
})

test('POS-04/S37 CUS-02/S66 without a list it says that the phone was compared with nobody, and that there are more than 20 of those who were added here', async () => {
  const its = await till()
  expect([await its.add('ก สมมติ', '0800000001'), await its.add('ข สมมติ')]).toEqual([{ ...saved, isNotCompared: true }, saved])
  expect(await its.add('ค สมมติ', '0800000001', true)).toEqual({ ...saved, isNotCompared: true })
  for (let i = 0; i < 18; i++) await its.add(`ง สมมติ ${i}`, '0800000001', true)
  expect(await its.customers.find(here, sees, '0800000001')).toMatchObject({ is: 'no_list', isMore: false, added: { length: 20 } })
  await its.add('จ สมมติ', '0800000001', true)
  expect([await its.customers.find(here, sees, '0800000001'), await its.add('ฉ สมมติ', '0800000001')]).toMatchObject([{ isMore: true, added: { length: 20 } }, { is: 'same_phone', isMore: true }])
  await its.list({ key: 'k1', name: 'ช สมมติ', phone: '0800000002' })
  expect(await its.add('ซ สมมติ', '0800000003')).toEqual(saved)
})
test('CUS-02/S62 a phone that is corrected to that of somebody else is said first, and not when it is only its own', async () => {
  const its = await till()
  await its.list({ key: 'k1', name: 'แม่ สมมติ', phone: '0800000001' })
  const { key } = (await its.add('ลูก สมมติ', '0800000002')) as { key: string }
  await its.rows.update(key, { state: 'refused' })
  const fix = (phone: string, isSure = false) => its.customers.fix(sees, key, 'ลูก สมมติ', phone, isSure)
  expect([await fix('12'), await fix('+66 80-000-0001'), await its.states()]).toMatchObject([{ wrong: {} }, { is: 'same_phone', isMore: false, customers: [{ key: 'k1' }] }, ['refused']])
  expect([await fix('0800000002'), await its.states()]).toEqual([null, ['waiting']])
  await its.rows.update(key, { state: 'refused' })
  expect([await fix('0800000001', true), await its.rows.get(key)]).toMatchObject([null, { state: 'waiting', phone: '0800000001' }])
  expect(await fix('0800000002')).toEqual({ is: 'gone' })
})
test('CUS-02/S63 one that waits for more than 3 days is counted, and neither one that was sent nor one that the server refused', async () => {
  const its = await till()
  for (const name of ['ก สมมติ', 'ข สมมติ', 'ค สมมติ']) await its.add(name)
  const [one, two] = await its.rows.toCollection().primaryKeys()
  await its.rows.update(one!, { state: 'sent' })
  await its.rows.update(two!, { state: 'refused' })
  const since = Date.UTC(2026, 11, 31, 20) + 3 * 86_400_000
  vi.setSystemTime(since)
  expect(await its.queue.stuck(false)).toEqual({ n: 1 })
  vi.setSystemTime(since + 1)
  expect(await its.queue.stuck(false)).toEqual({ n: 1, late: 1 })
})
test('CUS-02/S72 CUS-02/S73 one that was added here and counts as another one by now is nobody else, and its phone is that of the main one', async () => {
  const its = await till()
  const { key } = (await its.add('ลูก สมมติ', '0800000002')) as { key: string }
  await its.rows.update(key, { state: 'sent' })
  const main = { key: 'k1', name: 'แม่ สมมติ', phone: '0800000001' }
  await its.list(main)
  expect(await its.find('สมมติ')).toEqual(['แม่ สมมติ', 'ลูก สมมติ'])
  await its.list({ ...main, files: [{ key, name: 'ลูก สมมติ', phone: '0800000002' }] })
  expect([await its.find('สมมติ'), await its.rows.count()]).toEqual([['แม่ สมมติ'], 0])
  expect(await its.add('หลาน สมมติ', '0800000002')).toMatchObject({ is: 'same_phone', customers: [{ key: 'k1', foundAs: 'ลูก สมมติ' }] })
})
test('CUS-02/S75 a phone that is corrected without a list is kept, and it says that it was compared with nobody', async () => {
  const its = await till()
  const { key } = (await its.add('ลูก สมมติ')) as { key: string }
  for (const [phone, want] of [['0800000002', { is: 'not_compared' }], ['', null]] as const) {
    await its.rows.update(key, { state: 'refused' })
    expect([await its.customers.fix(sees, key, 'ลูก สมมติ', phone, false), await its.states()]).toEqual([want, ['waiting']])
  }
})
