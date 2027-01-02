// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import Dexie from 'dexie'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { settled, until } from '@/ui/testing'
import { keptFor, spacing, type AskedCustomers } from './customer-store'
import { keepForgetting, owed } from './forget'
import { saleStore } from './sale-store'
import { openStore, roomFrom } from './store'

// Every name and phone here is made up.
const here = { shopId: 1, deviceId: 7 }
const [saved, noList, sees] = [{ is: 'saved' }, { is: 'no_list', because: 'not_come' }, ['sell', 'view-customers']]
const one = (n: number, name: string, phone: string | null = null) => ({ key: `k${n}`, name, phone })
const some = [one(1, 'สมชาย สมมติ', '0800000001'), one(2, 'Made Up', '685000000'), one(3, 'น้ำ สมมติ')]
const sent = (more = {}) => ({ ...here, version: 'v1', serverTime: '2026-06-15T05:00:00Z', customers: some, ...more })
const start = Date.UTC(2026, 5, 15, 5)
const at = (ms: number) => vi.setSystemTime(start + ms)

let last = 0
function open(name = `c${++last}`) {
  const opened = openStore({ name })
  const store = saleStore(opened)
  /** Also when nothing is due. */
  const ask = async (): Promise<AskedCustomers> => ((await store.customers.asking()) ?? (await opened.db.table('customers').get('head'))) as AskedCustomers
  const keep = async (given: unknown) => store.customers.take(given, await ask())
  const names = async (typed: string, who = here) => { const its = await store.customers.find(who, sees, typed); return its.is === 'searched' ? its.customers.map(({ key }) => key).join(' ') : its }
  return { ...store, ask, keep, names, db: opened.db, count: () => opened.db.table('customers').count() }
}
async function filled(name?: string) {
  const store = open(name)
  await store.belongTo(here)
  expect(await store.keep(sent())).toEqual(saved)
  return store
}
beforeEach(() => { localStorage.clear(); vi.useFakeTimers({ toFake: ['Date'] }); at(0) })
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

test.each([
  ['สมชาย', 'k1'], ['สมมติ สม', 'k3 k1'], ['สมมติชาย', ''], ['ชายสมมติ', 'k1'], ['made', 'k2'], ['UP ma', 'k2'], ['นํ้า', 'k3'], ['ไม่มีใคร', ''],
  ['0001', 'k1'], ['๐๐๐๑', 'k1'], ['0000', 'k2'], ['080-000-0001', 'k1'], ['+66 80 000 0001', 'k1'], ['800000001', 'k1'], ['080\u00a0000\u00a00001\u200b', 'k1'], ['+685 000000', 'k2'], ['685000000', 'k2'], ['0685000000', ''],
])('CUS-02/S26 %s finds "%s"', async (typed, want) => {
  const store = await filled()
  expect(await store.names(typed)).toBe(want)
})
test('CUS-02/S26 CUS-02/S27 at most 20 in their order, only the end of a phone, and when they came. Too little typed is not that nobody was found', async () => {
  const store = await filled()
  expect(await store.customers.find(here, sees, 'สมมติ')).toEqual({ is: 'searched', asOf: start, isMore: false, customers: [{ key: 'k3', name: 'น้ำ สมมติ', phoneEnd: null }, { key: 'k1', name: 'สมชาย สมมติ', phoneEnd: '0001' }] })
  for (const typed of ['', 'ก', 'ก ข', '000', '00001', '08000000', '-', 'ก'.repeat(101), '0'.repeat(16), `+${'1'.repeat(16)}`]) expect(await store.customers.find(here, sees, typed), typed).toEqual({ is: 'not_enough' })
  await store.keep(sent({ version: 'v2', customers: Array.from({ length: 21 }, (_, i) => one(i, `สมมติ ${String(40 - i)}`)) }))
  expect(await store.customers.find(here, sees, 'สมมติ')).toMatchObject({ isMore: true, customers: Array.from({ length: 20 }, (_, i) => ({ name: `สมมติ ${20 + i}` })) })
})
test('CUS-02/S24 all of them take the place of those before, also in a page that is opened later, and nothing else that was sent is kept', async () => {
  const store = await filled()
  expect(await store.keep(sent({ version: 'v2', customers: [{ ...one(4, 'คนใหม่ สมมติ', '0800000004'), allergies: ['SECRET'] }] }))).toEqual(saved)
  const later = open(`c${last}`)
  expect([await later.names('สมมติ'), JSON.stringify(await later.db.table('customers').toArray()).includes('SECRET')]).toEqual(['k4', false])
})
test('CUS-02/S24 CUS-02/S25 what is wrong, what does not fit and what another tab was first with leaves what was here, whole', async () => {
  const store = await filled()
  for (const [more, where] of [[{ customers: [one(1, 'ก', '12')] }, '.customers.0.phone'], [{ customers: [one(1, ' ')] }, '.customers.0.name'], [{ serverTime: 'x' }, '.serverTime'], [{ customers: null, version: 'v9' }, '.version']] as const) {
    expect(await store.keep(sent({ version: 'v2', ...more }))).toEqual({ is: 'refused', because: 'wrong', where })
  }
  const asked = await store.ask()
  let puts = 0
  const { put } = IDBObjectStore.prototype
  vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, ...row) { if (++puts === 2) throw new DOMException('', 'QuotaExceededError'); return put.apply(this, row) })
  expect(await store.customers.take(sent({ version: 'v2', customers: [] }), asked)).toMatchObject({ is: 'failed', because: 'no_room' })
  vi.restoreAllMocks()
  expect(await store.names('สมมติ')).toBe('k3 k1')
  await store.keep(sent({ customers: null }))
  expect(await store.customers.take(sent({ version: 'v2', customers: [] }), asked)).toEqual({ is: 'refused', because: 'unclear' })
  await store.db.table('customers').delete('list')
  expect([await store.names('สมมติ'), await store.customers.asking()]).toMatchObject([{ is: 'no_list', because: 'unread' }, { version: null }])
})
test.each<[string, (store: ReturnType<typeof open>) => Promise<unknown>]>([
  ['another device', (s) => s.belongTo({ ...here, deviceId: 8 })], ['another shop', (s) => s.belongTo({ ...here, shopId: 2 })], ['a device that was revoked', (s) => s.belongTo(null)],
])('CUS-02/S28 %s has none, and an answer that comes late is not kept', async (_, leave) => {
  const store = await filled()
  const asked = await store.ask()
  await leave(store)
  expect([await store.count(), await store.names('สมมติ'), await store.customers.take(sent(), { ...asked, mark: null })]).toEqual([0, noList, { is: 'refused', because: 'other_till' }])
})
test('CUS-02/S28 what could not be cleared is not searched, nor for another device', async () => {
  const store = await filled()
  expect(await store.names('สมมติ', { ...here, deviceId: 8 })).toEqual(noList)
  localStorage.setItem(owed, JSON.stringify({ gone: here, but: null }))
  expect([await store.names('สมมติ'), await store.count()]).toEqual([noList, 2])
})
test('CUS-02/S29 after 30 days without the server nobody is found, also while they cannot be cleared, and each answer begins them anew', async () => {
  const store = await filled()
  at(keptFor - 1)
  expect(await store.names('สมมติ')).toBe('k3 k1')
  await store.keep(sent({ customers: null }))
  at(2 * keptFor - 2)
  expect(await store.names('สมมติ')).toBe('k3 k1')
  at(2 * keptFor - 1)
  const clear = vi.spyOn(IDBObjectStore.prototype, 'clear').mockImplementation(() => { throw new DOMException('', 'UnknownError') })
  expect([await store.names('สมมติ'), await store.count(), await store.customers.asking()]).toMatchObject([noList, 2, { version: null }])
  clear.mockRestore()
  expect([await store.names('สมมติ'), await store.count()]).toEqual([noList, 0])
})
test('CUS-02/S29 they go by themselves, whatever page is open', async () => {
  const store = await filled('pharmaflow')
  at(keptFor)
  const keeper = keepForgetting()
  try { await until(async () => expect(await store.count()).toBe(0)) } finally { keeper.stop() }
})
test.each([['30 days on, and back', keptFor - 1, 60_000, false], ['more than 5 minutes', 3_600_000, 3_600_000 - 300_001, false], ['5 minutes', 3_600_000, 3_600_000 - 300_000, true], ['before they came', 0, -300_001, false]])('CUS-02/S30 the clock is set back, %s', async (_, seen, then, isFound) => {
  const store = await filled()
  at(seen)
  await store.customers.tidy()
  at(then)
  expect([await store.names('สมมติ'), await store.count()]).toEqual(isFound ? ['k3 k1', 2] : [noList, 0])
  await store.keep(sent())
  expect(await store.names('สมมติ')).toBe('k3 k1')
})
test('CUS-02/S31 whoever may not see customers hears the same, whether there are some or none', async () => {
  for (const store of [await filled(), open()]) for (const typed of ['สมมติ', 'ก']) expect(await store.customers.find(here, ['sell', 'view-allergies'], typed)).toEqual({ is: 'no_right' })
})
/** As a damaged disk: what is in these rows cannot be read, and the rest can. */
function unreadable(...keys: string[]) {
  const isIt = (store: IDBObjectStore, key: unknown) => { if (store.name === 'customers' && (key === undefined || keys.includes(key as string))) throw new DOMException('', 'UnknownError') }
  for (const name of ['get', 'getAll', 'openCursor'] as const) {
    const was = IDBObjectStore.prototype[name] as (...its: unknown[]) => unknown
    vi.spyOn(IDBObjectStore.prototype, name).mockImplementation(function (this: IDBObjectStore, ...its: unknown[]) { isIt(this, its[0] ?? undefined); return was.apply(this, its) } as never)
  }
}
const gone: [string, (store: ReturnType<typeof open>) => Promise<unknown>][] = [['another device', (s) => s.belongTo({ ...here, deviceId: 8 })], ['another shop', (s) => s.belongTo({ ...here, shopId: 2 })], ['revoked', (s) => s.belongTo(null)]]
test.each(gone.flatMap(([what, leave]) => [['head'], ['list'], ['head', 'list']].map((keys) => [what, keys.join(' and '), keys, leave] as const)))('CUS-02/S33 %s while the %s cannot be read: the customers go all the same', async (_, __, keys, leave) => {
  const store = await filled()
  unreadable(...keys)
  expect([await leave(store), await store.count()]).toEqual([saved, 0])
})
test.each([['list', { customers: 7 }], ['head', { got: 'x' }], ['head', { shopId: null }]])('CUS-02/S33 a damaged %s %o finds nobody, and all of them are asked for', async (key, damage) => {
  const store = await filled()
  await store.db.table('customers').update(key, damage)
  expect([await store.names('สมมติ'), await store.customers.asking()]).toMatchObject([{ is: 'no_list' }, { version: null }])
  expect([await store.keep(sent()), await store.names('สมมติ')]).toEqual([saved, 'k3 k1'])
})
test('CUS-02/S34 nothing is due for 15 minutes after they came, or after the server said that they are the same', async () => {
  const store = await filled()
  at(spacing - 1)
  expect(await store.customers.asking()).toBeNull()
  at(spacing)
  expect(await store.customers.asking()).toMatchObject({ version: 'v1' })
  await store.keep(sent({ customers: null }))
  expect(await store.customers.asking()).toBeNull()
})
test('CUS-02/S36 how late it is is kept each 5 minutes, no picture goes for it on a full disk, and the page that is open sees a clock that is set back', async () => {
  const store = await filled()
  const put = vi.spyOn(IDBObjectStore.prototype, 'put')
  const give = vi.fn(async () => true)
  roomFrom(give)
  try {
    at(299_999)
    await store.customers.tidy()
    expect(put).not.toHaveBeenCalled()
    at(300_000)
    await store.customers.tidy()
    expect(put).toHaveBeenCalledTimes(1)
    put.mockImplementation(() => { throw new DOMException('', 'QuotaExceededError') })
    at(900_000)
    expect([await store.customers.tidy(), await store.names('สมมติ'), give.mock.calls.length]).toEqual([null, 'k3 k1', 0])
    at(900_000 - 300_001)
    expect(await store.names('สมมติ')).toEqual(noList)
  } finally { roomFrom(null) }
})

test.each(['find', 'tidy', 'take'] as const)('POS-04/S24 CUS-02/S65 nothing comes of the customers here as somebody does this, and what the page sells with is written all the same: %s', async (what) => {
  const store = await filled()
  let free!: () => void
  const isHeld = store.db.transaction('rw', 'customers', () => Dexie.waitFor(new Promise<void>((done) => { free = done }), 60_000))
  await until(() => expect(free).toBeTruthy())
  const holds = vi.spyOn(store.db, 'transaction')
  let isOver = false
  const waits = Promise.resolve(what === 'find' ? store.customers.find(here, sees, '0001') : what === 'tidy' ? store.customers.tidy() : store.customers.take(sent({ version: 'v2' }), { mark: 'unread', version: null })).finally(() => { isOver = true })
  await settled()
  try {
    await store.db.transaction('rw', ['sale', 'server', 'bills'], async () => { const row = await store.db.table('sale').get('till') as object; await store.db.table('sale').put(row) })
    expect(isOver).toBe(false)
  } finally { free(); await isHeld }
  expect(await waits).toEqual(what === 'find' ? expect.objectContaining({ is: 'searched' }) : what === 'tidy' ? null : saved)
  // Also when they get stuck only between two steps.
  const together = (holds.mock.calls as unknown as [string, { name: string }[]][]).map(([, tables]) => tables.map((its) => its.name ?? its)).filter((names) => names.includes('customers'))
  expect(together).toEqual(together.map(() => ['customers']))
  expect(together.length).toBeGreaterThan(0)
})

test('CUS-02/S65 this browser becomes another device while they are kept: nobody of the one before stays', async () => {
  const store = await filled()
  const { put } = IDBObjectStore.prototype
  let moves: Promise<unknown> | undefined
  // After what was here went, and before this is kept.
  vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, ...row) { if (this.name === 'customers') moves ??= openStore({ name: store.db.name }).db.table('sale').put({ key: 'till', ...here, deviceId: 8 }); return put.apply(this, row) })
  expect(await store.keep(sent({ version: 'v2' }))).toEqual({ is: 'refused', because: 'other_till' })
  await moves
  expect(await store.count()).toBe(0)
})

const family = { ...one(1, 'สมชาย สมมติ', '0800000001'), files: [one(4, 'ชายเก่า สมมติ', '0800000044'), one(5, 'คนเก่า สมมติ')] }
test.each([
  ['ชายเก่า', 'ชายเก่า สมมติ'], ['080-000-0044', 'ชายเก่า สมมติ'], ['0044', 'ชายเก่า สมมติ'], ['คนเก่า', 'คนเก่า สมมติ'], ['เก่า', 'ชายเก่า สมมติ'], ['สมชาย', undefined], ['ชาย', undefined], ['0001', undefined],
])('CUS-02/S72 %s finds the main file once, and says by which file: %s', async (typed, foundAs) => {
  const store = await filled()
  await store.keep(sent({ version: 'v2', customers: [family] }))
  expect(await store.customers.find(here, sees, typed)).toEqual({ is: 'searched', asOf: start, isMore: false, customers: [{ key: 'k1', name: 'สมชาย สมมติ', phoneEnd: '0001', ...(foundAs && { foundAs }) }] })
})
test('CUS-02/S77 what an older page kept has no files, so all of them are asked for at once and not only after a while, and are searched until then', async () => {
  const store = await filled()
  await store.db.table('customers').update('list', { hasFiles: undefined })
  expect([await store.customers.asking(), await store.names('สมมติ')]).toMatchObject([{ version: null }, 'k3 k1'])
  // None of these has a file in it, and nothing says so but that this page kept them.
  expect([await store.keep(sent()), await store.customers.asking()]).toEqual([saved, null])
  at(spacing)
  expect(await store.customers.asking()).toMatchObject({ version: 'v1' })
})
test('CUS-02/S79 a phone that could not be compared, as nothing here can be read, is kept and it is said', async () => {
  const store = await filled()
  const added = async (name: string) => (await store.customers.add(here, sees, { name, phone: '', by: 1, at: start }) as { key: string }).key
  const keys = [await added('คนใหม่ สมมติ'), await added('ไม่มีเบอร์ สมมติ')]
  await store.db.table('newCustomers').toCollection().modify({ state: 'refused' })
  const { get } = IDBObjectStore.prototype
  let fails = 1
  vi.spyOn(IDBObjectStore.prototype, 'get').mockImplementation(function (this: IDBObjectStore, ...its) { if (this.name === 'sale' && fails-- > 0) throw new DOMException('', 'UnknownError'); return get.apply(this, its) })
  expect([await store.customers.fix(sees, keys[0]!, 'คนใหม่ สมมติ', '0800000001', false), fails]).toEqual([{ is: 'not_compared' }, expect.any(Number)])
  expect(fails).toBeLessThan(1)
  fails = 1
  expect(await store.customers.fix(sees, keys[1]!, 'ไม่มีเบอร์ สมมติ', '', false)).not.toEqual({ is: 'not_compared' })
})
test('CUS-02/S73 CUS-02/S74 files that are wrong are not kept, and the others go with the list: not for who may not see them, not after 30 days and not for another device', async () => {
  const store = await filled()
  expect(await store.keep(sent({ version: 'v2', customers: [{ ...family, files: [one(4, 'ก', '12')] }] }))).toEqual({ is: 'refused', because: 'wrong', where: '.customers.0.files.0.phone' })
  const left = async () => JSON.stringify(await store.db.table('customers').toArray()).includes('ชายเก่า')
  for (const go of [async () => { at(keptFor); await store.customers.tidy() }, () => store.belongTo({ ...here, deviceId: 8 })]) {
    at(0)
    await store.keep(sent({ version: 'v2', customers: [family] }))
    expect([await store.customers.find(here, ['sell'], 'ชายเก่า'), await left()]).toEqual([{ is: 'no_right' }, true])
    await go()
    expect([await store.names('ชายเก่า'), await left()]).toEqual([noList, false])
  }
})
