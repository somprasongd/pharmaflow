// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { afterEach, expect, test, vi } from 'vitest'
import type { LabelSet } from '@/api/api.gen.schemas'
import file from '../../../test/cases/sale-set.json'
import { labelSet, ofProduct, someLabel } from './label-sample'
import { shopOnLabel } from './label-shop'
import { spacing } from './label-store'
import type { SaleSet } from './sale-data'
import { saleStore } from './sale-store'
import { openStore, versions } from './store'

const here = { shopId: 1, deviceId: 7 }
const saved = { is: 'saved' }
const unclear = { is: 'refused', because: 'unclear' }
/** What is sold: 1 has two labels and one to choose, 2 none, and 9 is not sold here. */
const sold = (keys: Record<number, string | null | undefined> = { 1: 'k1', 2: 'k2', 9: null }, more = {}) =>
  ({ ...here, epoch: 'a', serverTime: 1_000, products: Object.entries(keys).map(([id, labelKey]) => ({ id: Number(id), labelKey })), ...more }) as unknown as SaleSet
let [last, later] = [0, 0]
function open(options: Parameters<typeof openStore>[0] = {}) {
  const opened = openStore({ name: `l${++last}`, ...options })
  const store = saleStore(opened)
  const ask = async (set = sold(), central: number | null = null) => {
    const asked = await store.labels.asking(set, central)
    if (!asked || 'is' in asked) throw new Error('nothing is due')
    return asked
  }
  /** Of a set that is later than what is here, so that it is due. */
  const keep = async (given: unknown) => store.labels.take(given, await ask(sold(undefined, { serverTime: ++later * 1e10 })))
  return { ...store, ask, keep, db: opened.db }
}
async function filled() {
  const store = open()
  await store.belongTo(here)
  expect(await store.labels.take(labelSet(), await store.ask())).toEqual(saved)
  return store
}
/** asOf: whenever the server said so. */
const asOf = expect.any(Number) as number
const known = { is: 'known', asOf, labels: [someLabel('LBL-90001'), someLabel('LBL-90002')], toChoose: [someLabel('LBL-90003')], noneBecause: null }
const none = { is: 'known', asOf, labels: [], toChoose: [], noneBecause: 'no_label' }
const unknown = (because: string) => ({ is: 'unknown', because })
afterEach(() => { vi.restoreAllMocks() })

test('OFF-01/S370 OFF-01/S376 the labels of one product come back whole and in order, also in a page that is opened later, and no other text is read', async () => {
  await filled()
  const page = open({ name: `l${last}` })
  const read = vi.spyOn(IDBObjectStore.prototype, 'get')
  expect([await page.labels.read(sold(), 1), await page.labels.read(sold(), 2)]).toEqual([known, none])
  expect(read.mock.calls.flat().filter((key) => String(key).startsWith('text'))).toEqual(['text LBL-90001', 'text LBL-90002', 'text LBL-90003'])
})
test('OFF-01/S370 only one part comes: it goes with the other one that is here, and what was withdrawn is gone', async () => {
  const store = await filled()
  expect((await store.ask(sold({ 1: 'new' })))).toMatchObject({ haveTexts: 't1', haveProducts: 'p1' })
  expect(await store.keep(labelSet({ texts: null, productsVersion: 'p2', products: [ofProduct(1, ['LBL-90004'])] }))).toEqual(saved)
  expect([await store.labels.read(sold(), 1), await store.labels.read(sold(), 2)]).toEqual([{ ...known, labels: [someLabel('LBL-90004')], toChoose: [] }, unknown('other_product')])
  const next = someLabel('LBL-90004', { release: 3, howToUse: 'ข้อความสมมติใหม่' })
  expect(await store.keep(labelSet({ textsVersion: 't2', texts: [next], productsVersion: 'p2', products: null }))).toEqual(saved)
  expect([await store.labels.read(sold(), 1), await store.db.table('labels').count()]).toEqual([{ ...known, labels: [next], toChoose: [] }, 2])
})
test('OFF-01/S381 what the shop chose comes with the labels, and a set from before anybody could choose is as if nobody did', async () => {
  const store = await filled()
  const chosen = [{ code: 'LBL-90003', audience: 'child' as const, symptom: 'อาการสมมติ', version: 1 }]
  expect(await store.keep(labelSet({ productsVersion: 'p2', products: [ofProduct(1, ['LBL-90001', 'LBL-90002'], ['LBL-90003'], { chosen })] }))).toEqual(saved)
  expect(await store.labels.read(sold(), 1)).toEqual({ ...known, chosen })
  const { chosen: _, ...before } = ofProduct(1, ['LBL-90001', 'LBL-90002'], ['LBL-90003'])
  expect(await store.keep(labelSet({ productsVersion: 'p3', products: [before as never] }))).toEqual(saved)
  expect(await store.labels.read(sold(), 1)).toEqual(known)
})
test.each<[string, Partial<LabelSet>, string]>([
  ['chosen, and not one of the product', { products: [ofProduct(1, ['LBL-90001'], [], { chosen: [{ code: 'LBL-90002', audience: 'any', symptom: null, version: 1 }] })] }, '.products.0.chosen'],
  ['chosen for whom is not said', { products: [ofProduct(1, ['LBL-90001'], [], { chosen: [{ code: 'LBL-90001', audience: null as never, symptom: null, version: 1 }] })] }, '.products.0.chosen.0.audience'],
  ['a code without its text', { products: [ofProduct(2), ofProduct(1, ['LBL-90001', 'LBL-99999'])] }, '.products.1'],
  ['one to choose without its text', { products: [ofProduct(1, [], ['LBL-99999'])] }, '.products.0'],
  ['new texts without one that a product here has', { textsVersion: 't2', texts: [someLabel('LBL-90001')], productsVersion: 'p1', products: null }, '.products.0'],
  ['new products with a code that the texts here do not have', { textsVersion: 't1', texts: null, products: [ofProduct(1, ['LBL-99999'])] }, '.products.0'],
  ['texts that are not here', { textsVersion: 't9', texts: null }, '.textsVersion'], ['products that are not here', { productsVersion: 'p9', products: null }, '.productsVersion'],
  ['a text twice', { texts: [...labelSet().texts!, someLabel('LBL-90001')] }, '.texts'], ['a product twice', { products: [ofProduct(1), ofProduct(1)] }, '.products'],
  ['a reason beside a label', { products: [ofProduct(1, ['LBL-90001'], [], { noneBecause: 'kit' })] }, '.products.0.noneBecause'], ['none, and no reason', { products: [ofProduct(1, [], [], { noneBecause: null })] }, '.products.0.noneBecause'],
  ['a reason that this page does not know', { products: [ofProduct(1, [], [], { noneBecause: 'x' as never })] }, '.products.0.noneBecause'], ['no key', { products: [{ ...ofProduct(1), labelKey: undefined as never }] }, '.products.0.labelKey'],
  ['for whom is not said', { texts: [someLabel('LBL-90001', { audience: null as never })] }, '.texts.0.audience'], ['a line without words', { texts: [someLabel('LBL-90001', { lines: [{ field: 'dose', text: ' ' }] })] }, '.texts.0.lines.0.text'],
])('OFF-01/S371 %s: nothing of it is kept, and all of before stays', async (_, wrong, where) => {
  const store = await filled()
  expect(await store.keep(labelSet({ textsVersion: 't2', productsVersion: 'p2', ...wrong }))).toEqual({ is: 'refused', because: 'wrong', where })
  expect([await store.labels.read(sold(), 1), await store.labels.read(sold(), 2), await store.db.table('labels').count()]).toEqual([known, none, 5])
})
test('OFF-01/S371 no room, also in the middle: both parts of before stay. With a text gone it asks for all', async () => {
  const store = await filled()
  const next = labelSet({ textsVersion: 't2', texts: ['LBL-90001', 'LBL-90002', 'LBL-90003'].map((code) => someLabel(code, { release: 3 })), productsVersion: 'p2' })
  vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => { throw new DOMException('', 'QuotaExceededError') }) // the texts are in by then
  expect(await store.keep(next)).toEqual({ is: 'failed', because: 'no_room', error: 'QuotaExceededError' })
  vi.restoreAllMocks()
  expect([await store.labels.read(sold(), 1), await store.db.table('labels').count()]).toEqual([known, 5])
  await store.db.table('labels').delete('text LBL-90002')
  expect([await store.labels.read(sold(), 1), await store.labels.read(sold(), 2)]).toEqual([unknown('unread'), none])
  const asked = await store.ask()
  expect([asked.haveTexts, asked.haveProducts]).toEqual([undefined, undefined])
  expect([await store.labels.take(labelSet(), asked), await store.labels.read(sold(), 1)]).toEqual([saved, known])
})
test('OFF-01/S371 what says which product has which cannot be read: all is asked for and takes its place, and until then nothing is told', async () => {
  const store = await filled()
  await store.db.table('labels').update('labels 1', { products: null })
  expect(await store.labels.read(sold(), 1)).toEqual(unknown('unread'))
  const asked = await store.ask()
  expect([asked.mark, asked.haveTexts, asked.haveProducts]).toEqual(['unread', undefined, undefined])
  expect(await store.labels.take(labelSet({ texts: null }), asked)).toMatchObject({ because: 'wrong' })
  expect([await store.labels.take(labelSet(), asked), await store.labels.read(sold(), 1), await store.labels.asking(sold(), null)]).toEqual([saved, known, null])
})
test('OFF-01/S376 it says when the server last said so, also when nothing was new then', async () => {
  const store = await filled()
  expect(await store.labels.read(sold(), 1)).toMatchObject({ asOf: 1_000 })
  const day = sold(undefined, { serverTime: 9e10 })
  const asked = await store.ask(day)
  expect(await store.labels.read(day, 1)).toMatchObject({ asOf: 1_000 })
  await store.labels.take(labelSet({ texts: null, products: null }), asked)
  expect([await store.labels.read(day, 1), await store.labels.read(day, 2)]).toMatchObject([{ asOf: 9e10 }, { asOf: 9e10, noneBecause: 'no_label' }])
})
test('OFF-01/S372 what was asked for before another tab kept or cleared something is not kept, nor what is of another device', async () => {
  const store = await filled()
  const early = await store.ask(sold({ 1: 'new' }))
  await open({ name: `l${last}` }).keep(labelSet({ productsVersion: 'p2' }))
  expect(await store.labels.take(labelSet({ productsVersion: 'p0', products: [] }), early)).toEqual(unclear)
  expect(await store.keep(labelSet({ deviceId: 8 }))).toEqual({ is: 'refused', because: 'other_till' })
  const before = await store.ask(sold({ 1: 'new' }))
  await store.belongTo({ shopId: 1, deviceId: 9 })
  expect([await store.db.table('labels').count(), await store.labels.take(labelSet(), before), await store.labels.read(sold(), 1)]).toEqual([0, { is: 'refused', because: 'other_till' }, unknown('not_kept')])
  await store.belongTo(here)
  await store.keep(labelSet())
  expect(await store.labels.read({ ...sold(), deviceId: 9 }, 1)).toEqual(unknown('not_kept'))
  await store.belongTo(null)
  expect(await store.db.table('labels').count()).toBe(0)
})
test('OFF-01/S373 the store of the version before gets a place for them, and all that was in it stays as it was', async () => {
  const [name, tables] = [`l${++last}`, ['bills', 'carts', 'lots', 'numbers', 'products', 'sale', 'shifts']]
  const old = openStore({ name, versions: versions.slice(0, versions.findIndex((v) => 'labels' in v)) })
  await old.inOne('rw', tables.map((t) => old.db.table(t)), async () => {
    const of = { ...here, series: 'A' }
    await old.db.table('bills').bulkAdd(['waiting', 'stuck'].map((state, i) => ({ id: `b${i}`, ...of, seq: i, no: `RX-${i}`, state, content: { lines: [{ satang: 1200 }] } })))
    await old.db.table('carts').add({ id: 'c', ...here, lines: [1] })
    await old.db.table('numbers').add({ ...of, seq: 2 })
    await old.db.table('shifts').add({ id: 's', ...of, seq: 3 })
    await old.db.table('sale').bulkAdd([{ key: 'till', ...here }, { key: 'set 2', ...here, products: 1, lots: 1 }])
    await old.db.table('products').add({ id: 1 })
    await old.db.table('lots').add({ id: 1, productId: 1 })
  })
  const dump = (db: typeof old.db) => Promise.all(tables.map((t) => db.table(t).toArray()))
  const before = await dump(old.db)
  old.db.close()
  const store = open({ name })
  expect([await dump(store.db), await store.db.table('labels').count(), before.every((rows) => rows.length > 0)]).toEqual([before, 0, true])
  expect([await store.keep(labelSet()), await dump(store.db)]).toEqual([saved, before])
})
test('OFF-01/S375 they are due when something may be another, and otherwise two to four hours later, by the clock of the server', async () => {
  const store = open()
  await store.belongTo(here)
  for (const [random, after] of [[0, spacing], [0.999, spacing * 1.999]] as const) {
    vi.spyOn(Math, 'random').mockReturnValue(random)
    await store.labels.take(labelSet(), await store.ask(sold({ 1: 'k1', 2: 'k2' }, { epoch: `b${random}` }), 3))
    await store.labels.take(labelSet(), await store.ask(sold(), 3))
    vi.restoreAllMocks()
    const isDue = async (keys = {}, more = {}, central: number | null = 3) => (await store.labels.asking(sold({ 1: 'k1', 2: 'k2', 9: null, ...keys }, more), central)) !== null
    expect([await isDue(), await isDue({}, { serverTime: 999 + after }), await isDue({}, {}, null), await isDue({ 2: null }), await isDue({ 8: null })], 'nothing').toEqual([false, false, false, false, false])
    for (const [name, keys, more, central] of [['a new product', { 3: 'k3' }, {}], ['one that is sold now', { 9: 'k9' }, {}], ['another product now', { 1: 'other' }, {}], ['a set from before there were keys', { 1: undefined }, {}],
      ['a release of the central data', {}, {}, 4], ['another database', {}, { epoch: 'b' }], ['later', {}, { serverTime: 1_001 + after }], ['the clock of the server was put back', {}, { serverTime: 999 }]] as const) expect(await isDue(keys, more, central), name).toBe(true)
  }
})
test('OFF-01/S377 what this device does not know is not that there is no label', async () => {
  const store = open()
  await store.belongTo(here)
  expect(await store.labels.read(sold(), 1)).toEqual(unknown('not_kept'))
  await store.keep(labelSet())
  // Either set may be the older one: with 5 mg in one and 10 mg in the other the keys differ.
  for (const [name, set, id] of [['a new product', sold({ 3: 'k3' }), 3], ['another product now', sold({ 1: 'other' }), 1], ['none before, and another product now', sold({ 2: 'other' }), 2], ['not sold any more', sold({ 1: null }), 1], ['a set from before there were keys', sold({ 1: undefined }), 1],
    ['not in the set', sold({}), 1], ['another database', sold(undefined, { epoch: 'b' }), 1]] as const) expect(await store.labels.read(set, id), name).toEqual(unknown('other_product'))
  vi.spyOn(IDBObjectStore.prototype, 'get').mockImplementation(() => { throw new DOMException('', 'UnknownError') })
  expect(await store.labels.read(sold(), 1)).toEqual(unknown('unread'))
})
test('OFF-01/S386 with another choice of the shop in one of the sets the labels are still there, and it says that it does not know which one was chosen', async () => {
  const store = open()
  await store.belongTo(here)
  const chosen = [{ code: 'LBL-90002', audience: 'any' as const, symptom: null, version: 1 }]
  await store.keep(labelSet({ products: [ofProduct(1, ['LBL-90001', 'LBL-90002'], ['LBL-90003'], { labelKey: 'k1.a', chosen }), ofProduct(2, ['LBL-90002'], [], { labelKey: 'k2.a', chosen })] }))
  const second = { is: 'known', asOf, labels: [someLabel('LBL-90002')], toChoose: [], noneBecause: null }
  for (const [name, first, told] of [['the same', 'k1.a', { ...known, chosen }], ['another one was chosen', 'k1.b', { ...known, chosen: null }], ['kept before anybody chose', 'k1', { ...known, chosen: null }], ['another product with the same choice', 'other.a', unknown('other_product')], ['not sold any more', null, unknown('other_product')]] as const) {
    const set = sold({ 1: first, 2: 'k2.a' }, { serverTime: later * 1e10 })
    expect([await store.labels.read(set, 1), await store.labels.read(set, 2)], name).toEqual([told, { ...second, chosen }])
    expect((await store.labels.asking(set, null)) !== null, name).toBe(first !== 'k1.a' && first !== null)
  }
})
test('OFF-01/S388 a page from before anybody could choose kept the labels of a product with a choice: this device does not know it, and asks once for all', async () => {
  const store = open()
  await store.belongTo(here)
  const chosen = [{ code: 'LBL-90001', audience: 'adult' as const, symptom: null, version: 1 }]
  const its = labelSet({ products: [ofProduct(1, ['LBL-90001', 'LBL-90002'], ['LBL-90003'], { labelKey: 'k1.a', chosen }), ofProduct(2)] })
  await store.keep(its)
  const set = sold({ 1: 'k1.a', 2: 'k2' }, { serverTime: later * 1e10 })
  expect(await store.labels.asking(set, null)).toBe(null)
  await store.db.table('labels').where('key').startsWith('labels').modify((row: { products: { chosen?: unknown }[] }) => { for (const p of row.products) delete p.chosen })
  expect([await store.labels.read(set, 1), await store.labels.read(set, 2)]).toEqual([{ ...known, chosen: null }, none])
  const asked = await store.ask(set)
  expect([asked.haveTexts, asked.haveProducts]).toEqual([undefined, undefined])
  expect([await store.labels.take(its, asked), await store.labels.read(set, 1), await store.labels.asking(set, null)]).toEqual([saved, { ...known, chosen }, null])
})

const post = (staffId: number, startsOn = '2026-01-01') => ({ staffId, type: 'in_charge' as const, startsOn, endsOn: null, notifiedOn: null })
test('OFF-01/S389 OFF-01/S390 a label of the shop is here like the others, and of a product to choose for again nothing is said to be chosen, also with one that may still be used', async () => {
  const store = await filled()
  const own = someLabel('OWN-5', { isChecked: true, sources: [] })
  const chosen = [{ code: 'OWN-5', audience: 'adult' as const, symptom: null, version: 1 }]
  const its = (isToChooseAgain: boolean) => labelSet({ textsVersion: `t${isToChooseAgain}`, productsVersion: `p${isToChooseAgain}`, texts: [own, someLabel('LBL-90001')], products: [ofProduct(1, ['OWN-5', 'LBL-90001'], [], { chosen, isToChooseAgain }), ofProduct(2, ['LBL-90001'])] })
  for (const [isAgain, told] of [[false, { chosen }], [true, { chosen: null, isToChooseAgain: true }], [false, { chosen }]] as const) {
    expect(await store.keep(its(isAgain))).toEqual(saved)
    const [one, two] = [await store.labels.read(sold(), 1), await store.labels.read(sold(), 2)]
    expect(one).toMatchObject({ labels: [own, someLabel('LBL-90001')], ...told })
    expect('isToChooseAgain' in one).toBe(isAgain)
    expect(two).not.toHaveProperty('chosen')
  }
})

test('OFF-01/S391 a page that did not know of choosing again kept it: of a product with a choice this device does not know it, and asks once for all', async () => {
  const store = open()
  await store.belongTo(here)
  const chosen = [{ code: 'LBL-90001', audience: 'adult' as const, symptom: null, version: 1 }]
  const its = labelSet({ products: [ofProduct(1, ['LBL-90001', 'LBL-90002'], ['LBL-90003'], { labelKey: 'k1.a', chosen }), ofProduct(2)] })
  await store.keep(its)
  const set = sold({ 1: 'k1.a', 2: 'k2' }, { serverTime: later * 1e10 })
  await store.db.table('labels').where('key').startsWith('labels').modify((row: { products: { isToChooseAgain?: unknown }[] }) => { for (const p of row.products) delete p.isToChooseAgain })
  expect([await store.labels.read(set, 1), await store.labels.read(set, 2)]).toEqual([{ ...known, chosen: null }, none])
  const asked = await store.ask(set)
  expect([asked.haveTexts, asked.haveProducts]).toEqual([undefined, undefined])
  expect([await store.labels.take(its, asked), await store.labels.read(set, 1), await store.labels.asking(set, null)]).toEqual([saved, { ...known, chosen }, null])
})

test('OFF-01/S378 the shop and who is on duty, and what is missing', async () => {
  const at = Date.parse('2026-12-29T05:00:00Z')
  const people = [1, 2, 3].map((id) => ({ id, name: `สมมติ ${id}`, mayDispense: true, mayOverrideSafety: true, mayExceedDiscount: false, shut: null }))
  const store = (on: number[] | null, more: { posts?: null; people?: null } = {}) => ({
    duty: async () => ({ posts: more.posts === null ? null : [post(1), post(2), post(3, '2027-01-01')], on: on && on.map((staffId) => ({ staffId, since: 1, seen: 1 })) }),
    approvers: async () => (more.people === null ? { is: 'expired' as const } : { is: 'people' as const, people }),
  })
  const set = { shop: { ...file.set.shop, name: 'ร้านสมมติ', addressShort: '1 ถนนสมมติ', phone: '000' } }
  const shop = { name: 'ร้านสมมติ', address: '1 ถนนสมมติ', phone: '000' }
  const one = { id: 1, name: 'สมมติ 1' }
  expect(await shopOnLabel(store([2, 3, 1]), set, at)).toEqual({ ...shop, pharmacists: [{ id: 2, name: 'สมมติ 2' }, one], missing: [] })
  for (const [name, its, pharmacists] of [['nobody', store([]), []], ['only one who does not count today', store([3]), []], ['who is on duty is not known', store(null), null], ['who is in charge is not known', store([1], { posts: null }), null], ['the names are not known', store([1], { people: null }), null]] as const) {
    expect(await shopOnLabel(its, set, at), name).toEqual({ ...shop, pharmacists, missing: ['pharmacists'] })
  }
  expect(await shopOnLabel(store([1]), { shop: { ...set.shop, addressShort: null, taxAddress: 'ที่อยู่ภาษีสมมติ', phone: null } }, at)).toEqual({ ...shop, address: null, phone: null, pharmacists: [one], missing: ['address', 'phone'] })
  expect((await shopOnLabel(store([1]), null, at)).missing).toEqual(['name', 'address', 'phone'])
})

test('LBL-05/S16 LBL-05/S17 LBL-05/S18 the warnings to tick come with the labels, and a device that kept them before that asks at once and gets no text again', async () => {
  const store = await filled()
  const its = { phrases: [{ code: 'PHR-1', part: 'warning' as const, text: 'คำเตือนกลางสมมติ', marks: [] }], warnings: [{ id: 5, text: 'คำเตือนร้านสมมติ' }] }
  expect(await store.labels.toTick(sold())).toEqual({ phrases: [], warnings: [] })
  const rows = store.db.table('labels')
  const { toTick: _, ...before } = await rows.get('labels 1')
  await rows.put(before)
  expect([await store.labels.toTick(sold()), await store.labels.read(sold(), 1)]).toEqual([null, known])
  const asked = await store.ask()
  expect(asked).toMatchObject({ haveTexts: 't1', haveProducts: 'p1' })
  const same = labelSet({ texts: null, products: null, toTick: its })
  expect(await store.labels.take(same, asked)).toEqual(saved)
  expect([await store.labels.toTick(sold()), await store.labels.asking(sold(), null), await store.labels.read(sold(), 1)]).toEqual([its, null, known])
  expect([await store.labels.toTick(sold(undefined, { epoch: 'b' })), await store.labels.toTick(sold(undefined, { deviceId: 8 }))]).toEqual([null, null])
  expect(await store.keep({ ...same, toTick: { ...its, warnings: [{ id: 5, text: '' }] } })).toMatchObject({ because: 'wrong', where: '.toTick.warnings.0.text' })
  // A server from before it was said does not make it ask again and again.
  expect(await store.keep({ ...same, toTick: undefined })).toEqual(saved)
  expect([await store.labels.toTick(sold()), await store.labels.asking(sold(undefined, { serverTime: later * 1e10 }), null)]).toEqual([null, null])
})
test('LBL-05/S17 a device that has no labels has no warnings to tick', async () => { expect(await open().labels.toTick(sold())).toBeNull() })
