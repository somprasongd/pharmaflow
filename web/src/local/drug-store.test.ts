// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { afterEach, expect, test, vi } from 'vitest'
import file from '../../../test/cases/sale-set.json'
import { until } from '@/ui/testing'
import { drugSet, interactions, patientTopics } from './drug-sample'
import { saleStore } from './sale-store'
import { openStore, versions } from './store'

const here = { shopId: 1, deviceId: 7 }
const saved = { is: 'saved' }
let last = 0
function open(options: Parameters<typeof openStore>[0] = {}) {
  const opened = openStore({ name: `d${++last}`, ...options })
  const store = saleStore(opened)
  const keep = async (given: unknown) => store.drugs.take(given, await asking(store))
  return { ...store, sale: store, keep, db: opened.db }
}
async function asking({ drugs }: ReturnType<typeof saleStore>) {
  const asked = await drugs.asking()
  if ('is' in asked) throw new Error(asked.error)
  return asked
}
async function filled() {
  const store = open()
  await store.belongTo(here)
  expect(await store.keep(drugSet())).toEqual(saved)
  return store
}
afterEach(() => { vi.restoreAllMocks() })

test('OFF-01/S86 all of it takes the place of the one before, and comes back in a page that is opened later', async () => {
  const store = await filled()
  expect(await open({ name: `d${last}` }).drugs.read(here)).toEqual(drugSet())
  const next = drugSet({ version: 'v2', centralVersion: 3, data: { ...drugSet().data!, products: [], conditions: [] } })
  expect([await store.keep(next), await store.drugs.read(here), await store.db.table('drugs').count()]).toEqual([saved, next, 1])
})
test('OFF-01/S86 the same version: the data stays, and only a newer release of the central data is noted', async () => {
  const store = await filled()
  expect([await store.keep(drugSet({ data: null })), await store.keep(drugSet({ data: null, centralVersion: 3 }))]).toEqual([saved, saved])
  expect(await store.drugs.read(here)).toEqual(drugSet({ centralVersion: 3 }))
  expect(await store.keep(drugSet({ data: null, version: 'v9' }))).toEqual({ is: 'refused', because: 'wrong', where: '.version' })
  expect(await store.drugs.read(here)).toEqual(drugSet({ centralVersion: 3 }))
})
test('OFF-01/S86 what is wrong is not kept, nor what cannot be written, and the one before stays', async () => {
  const store = await filled()
  expect(await store.keep(drugSet({ version: 'v2', data: { ...drugSet().data!, ingredients: [] } }))).toMatchObject({ is: 'refused', because: 'wrong' })
  vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => { throw new DOMException('', 'QuotaExceededError') })
  expect(await store.keep(drugSet({ version: 'v2' }))).toEqual({ is: 'failed', because: 'no_room', error: 'QuotaExceededError' })
  vi.restoreAllMocks()
  expect(await store.drugs.read(here)).toEqual(drugSet())
})
test('OFF-01/S86 a tab that asked before another one kept or cleared does not put the old one over it, whatever the versions are', async () => {
  const [store, name] = [await filled(), `d${last}`]
  const other = open({ name })
  const early = await asking(store.sale)
  await other.keep(drugSet({ version: 'v2' }))
  const unclear = { is: 'refused', because: 'unclear' }
  expect([await store.drugs.take(drugSet({ version: 'v0' }), early), await store.drugs.take(drugSet({ data: null }), early), await store.drugs.read(here)]).toEqual([unclear, unclear, drugSet({ version: 'v2' })])
  // There and back: the version is the one that it knew, and the one that it asked for is still older.
  const between = await asking(store.sale)
  await other.keep(drugSet({ version: 'v3' }))
  await other.keep(drugSet({ version: 'v2' }))
  expect(await store.drugs.take(drugSet({ version: 'v0' }), between)).toEqual(unclear)
  const beforeClear = await asking(store.sale)
  await other.belongTo(null)
  await other.belongTo(here)
  expect([await store.drugs.take(drugSet({ version: 'v0' }), beforeClear), await store.drugs.read(here)]).toEqual([unclear, null])
})
test.each([['another shop', { shopId: 2, deviceId: 7 }], ['another device', { shopId: 1, deviceId: 8 }], ['nobody any more', null]])('OFF-01/S86 for %s it goes with the set to sell with, and one that comes late is not kept', async (_, next) => {
  const store = await filled()
  const early = await asking(store.sale)
  expect(await store.drugs.read(next ?? { shopId: 1, deviceId: 9 })).toBeNull()
  await store.belongTo(next)
  expect([await store.drugs.take(drugSet(), early), await store.db.table('drugs').count(), (await asking(store.sale)).version]).toEqual([{ is: 'refused', because: 'other_till' }, 0, null])
})
test('OFF-01/S86 it is told to who watches, and a set to sell with that comes does not take it away', async () => {
  const store = open()
  await store.belongTo(here)
  const told = vi.fn()
  store.watch(told)
  await until(() => expect(told).toHaveBeenCalledTimes(1))
  await store.keep(drugSet())
  await until(() => expect(told).toHaveBeenCalledTimes(2))
  const asked = await store.sale.asking()
  if ('is' in asked) throw new Error(asked.error)
  expect(await store.sale.take({ ...file.set, ...here }, asked)).toEqual(saved)
  expect(await store.drugs.read(here)).toEqual(drugSet())
})

const bill = (seq: number, state: string) => ({ id: `b${seq}`, ...here, seq, no: `RX-2569-06-A-00000${seq}`, state, content: { lines: [{ satang: 1200 }] }, took: [{ lotId: 1, quantity: 2 }], sentAt: null })
test('OFF-01/S86 the store of the version before gets a place for it, and the bills that were not sent, their number and the set stay as they were', async () => {
  const [name, tables] = [`d${++last}`, ['bills', 'lots', 'products', 'sale']]
  const old = openStore({ name, versions: versions.slice(0, 2) })
  await old.inOne('rw', tables.map((t) => old.db.table(t)), async () => {
    await old.db.table('bills').bulkAdd([bill(1, 'waiting'), bill(2, 'stuck'), bill(3, 'sent')])
    await old.db.table('sale').bulkAdd([{ key: 'till', ...here, last: { code: 'A', period: '2569-06', n: 3, seq: 3 } }, { key: 'set 2', ...here, products: 1, lots: 1 }])
    await old.db.table('products').add({ id: 1 })
    await old.db.table('lots').add({ id: 1, productId: 1 })
  })
  const dump = (db: typeof old.db) => Promise.all(tables.map((t) => db.table(t).toArray()))
  const before = await dump(old.db)
  old.db.close()
  const store = open({ name })
  expect([await dump(store.db), await store.db.table('drugs').count(), before[0]!.length]).toEqual([before, 0, 3])
  expect(await store.keep(drugSet())).toEqual(saved)
  expect(await dump(store.db)).toEqual(before)
})

test('OFF-01/S348 what an older page kept without the interactions is used, and asked for whole once, whatever comes', async () => {
  const { interactions: _, ...older } = drugSet().data!
  for (const [name, comes, kept] of [['some', { ...older, interactions }, interactions], ['none', drugSet().data!, { rules: [], gaps: [] }], ['a server that does not send them', older, null]] as const) {
    const store = await filled()
    await store.db.table('drugs').toCollection().modify((row: { data: object }) => { row.data = older })
    const [asked, before] = [await asking(store.sale), await store.drugs.read(here)]
    // Not the version of the server, or it would send nothing, and an open page would go on with what it has.
    expect([asked.version === 'v1', before && 'data' in before && [before.data, before.version === 'v1']], name).toEqual([false, [older, false]])
    expect(await store.drugs.take({ ...drugSet(), data: comes }, asked), name).toEqual(saved)
    expect([(await asking(store.sale)).version, await store.drugs.read(here)], name).toEqual(['v1', { ...drugSet(), data: { ...older, interactions: kept } }])
  }
})
test('OFF-01/S355 what an older page kept without one part or without several is used, and asked for whole once', async () => {
  const { interactions: _, patientTopics: __, ...oldest } = drugSet().data!
  for (const [name, older] of [['one', { ...oldest, interactions }], ['two', oldest]] as const) {
    const store = await filled()
    await store.db.table('drugs').toCollection().modify((row: { data: object }) => { row.data = older })
    const [asked, before] = [await asking(store.sale), await store.drugs.read(here)]
    expect([asked.version === 'v1', before && 'data' in before && before.data], name).toEqual([false, older])
    const whole = drugSet({ data: { ...drugSet().data!, interactions, patientTopics } })
    expect(await store.drugs.take(whole, asked), name).toEqual(saved)
    expect([(await asking(store.sale)).version, await store.drugs.read(here)], name).toEqual(['v1', whole])
  }
})
