// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { settled, until } from '@/ui/testing'
import file from '../../../test/cases/sent-bill.json'
import { keepSending, rest, watchQueue } from './bill-send'
import { billStore } from './bill-store'
import { addProduct, newCart } from './cart'
import { checkCart } from './cart-check'
import { between } from './event-first'
import { give, screenUrl } from './event-give'
import { keepSendingShifts, most, sendLast, watchUnsent } from './event-send'
import type { OtherPaid } from './paid'
import { onDay } from './sale-data'
import { saleStore, type Asked } from './sale-store'
import { seriesStore, type AskedSeries } from './series-store'
import type { ShiftRow, What } from './shift'
import { shiftStore, watchShift, type ShiftSeen } from './shift-store'
import { openStore } from './store'
import { unlockStore } from './unlock-store'

// Every name and number is made up. One piece costs 12.10, which is 12.00 in cash.
const [day, noon] = [86_400_000, Date.parse('2026-12-01T10:15:00+07:00')]
const here = { shopId: 1, deviceId: 7 }
const product = { id: 2, fingerprint: 'made-up', tradeName: 'ของสมมติ', nameTh: null, genericName: null, otherNames: [], strengthText: null, dosageForm: null, cannotSellBecause: [], timesSold: null,
  product: { kind: 'household', needsPharmacist: false, namedLikeDrug: false, isInfantFormula: false, legalClass: null, hasIngredient: false },
  units: [{ id: 2, name: 'ชิ้น', factor: 1, retiredAt: null, barcodes: [], prices: [{ kind: 'retail', minQty: 1, satang: 1210, isTotal: false, isCancelled: false, startsAt: 0 }] }] }
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const set = (more = {}) => ({ ...here, epoch: 'a', position: 5, serverTime: noon, installation: 'one', deviceAddedAt: 50, products: [product], productCount: 1, lotCount: 1, shop: file.bill.shop,
  lots: [{ id: 2, productId: 2, expiresOn: '2099-12-31', sellable: 1000, quarantined: 0, toDestroy: 0 }], settings: { drugBulkPrice: true, drugItemDiscount: true, drugBillDiscount: true, needsShift: null, cashRounding: 25 }, ...more })

let [last, stops] = [0, [] as (() => void)[]]
/** What the server was sent, the texts of each request, and what it says to one. Null: nothing comes. */
let [bodies, bills]: [string[][], string[]] = [[], []]
let says: (texts: string[]) => unknown[] | Response | Promise<Response> | null
let takesBill: () => Response
const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
beforeEach(() => {
  last++
  localStorage.clear()
  ;[bodies, bills, says, takesBill] = [[], [], (texts) => texts.map(() => 'ok'), () => answer({ result: 'recorded', billId: 1, checks: 0 })]
  vi.stubGlobal('fetch', async (url: string, { body, signal }: { body: string; signal: AbortSignal }) => {
    if (url.startsWith('/api/bills?')) { bills.push(new URL(url, 'http://made.up').searchParams.get('event')!); return takesBill() }
    if (url === '/api/me') return answer({ code: 'locked' }, 401)
    expect(url).toBe('/api/shift-events')
    const { events } = JSON.parse(body) as { events: string[] }
    bodies.push(events)
    const its = await Promise.race([says(events), new Promise<never>((_, no) => signal.addEventListener('abort', () => no(signal.reason as Error)))])
    if (!its) throw new TypeError('net')
    return Array.isArray(its) ? answer({ results: its }) : its
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
})
afterEach(() => { for (const stop of stops.splice(0)) stop(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

const opened = () => { const its = openStore({ name: `s${last}` }); stops.push(() => its.db.close()); return its }
const start = () => { const stop = keepSendingShifts({ opened: openStore({ name: `s${last}` }) }); stops.push(stop); return stop }
function tab() {
  const its = opened()
  const [sale, store, series, shifts] = [saleStore(its), billStore(its), seriesStore(its), shiftStore(its)]
  const pull = async (more = {}) => expect(await sale.take(set(more), (await sale.asking()) as Asked)).toEqual({ is: 'saved' })
  const number = async (who = here, letters = 'A') => { const me = { shopId: who.shopId, code: 'A' }; expect(await series.take({ ...who, series: letters, isLast: true }, (await series.asking(me)) as AskedSeries, me)).toMatchObject({ is: 'taken' }) }
  async function toSell(n: number, { others = [], tendered = 5000, person = 1, at = noon + n }: { others?: OtherPaid[]; tendered?: number; person?: number; at?: number } = {}) {
    const { till: whose } = (await sale.whose()) as { till: typeof here }
    const kept = await sale.read(whose)
    if (kept.is !== 'ready') throw new Error(kept.is)
    const around = { ...onDay(kept, '2026-12-01'), at, person: { id: person, seesCost: false, ceiling: 0, sellerPinAt: noon }, isShiftOpen: null, staff: [], onDuty: [], posts: [], isOnCredit: false }
    return { set: kept, code: 'A', around, checked: checkCart(addProduct(newCart(uuid(n), around), around, 2, 2, 1).cart, around), tendered, others }
  }
  const sell = async (n: number, how = {}) => { const is = await store.sell(await toSell(n, how)); if (is.is !== 'sold') throw new Error(JSON.stringify(is)); return is.bill }
  const now = async () => { const is = await shifts.now(); if (is.is === 'failed') throw new Error(is.error); return is }
  const open = async () => { const is = await now(); if (is.is !== 'open') throw new Error(is.is); return is.shift }
  const net = async () => { const is = await shifts.net((await open()).id); return 'satang' in is ? is.satang : is }
  /** Somebody does this to the shift that is open. id: of the event. */
  const does = async (id: number, what: What, shiftId?: string) => shifts.add({ till: here, id: uuid(id), shiftId: shiftId ?? (what.kind === 'open' ? null : (await open()).id), staffId: 3, at: noon + id, what })
  const rows = async () => (await its.db.table<ShiftRow, string>('shifts').toArray()).toSorted((a, b) => a.seq - b.seq)
  return { its, db: its.db, sale, store, shifts, pull, number, toSell, sell, now, open, net, does, rows }
}
async function ready() { const page = tab(); await page.pull(); await page.number(); return page }
const card: OtherPaid[] = [{ method: 'card', channel: 'บัตรสมมติ', amount: 1210, reference: null }]
const added = { is: 'added' }
const refused = (because: string) => ({ is: 'refused', because })
const seqOf = (text: string) => (JSON.parse(text) as { seq: number }).seq
const sent = () => bodies.map((texts) => texts.map(seqOf))
const pass = async (ms: number) => { vi.advanceTimersByTime(ms); await settled() }

test.each([['cash', {}], ['only a card', { others: card, tendered: 0 }]])('PAY-03/S41 the first bill opens a shift just before it, whoever took the money opened it, and the next one goes into it (%s)', async (_, how) => {
  const page = await ready()
  const bill = await page.sell(1, { ...how, person: 4 })
  const next = await page.sell(2, how)
  expect([bill.seq, bill.no, next.seq, next.no]).toEqual([2, 'RX-2569-12-A-000001', 3, 'RX-2569-12-A-000002'])
  const [row, ...more] = await page.rows()
  expect(more).toEqual([])
  expect(JSON.parse(row!.text)).toEqual({ eventId: row!.id, shiftId: row!.shiftId, series: 'A', seq: 1, kind: 'open', at: '2026-12-01T10:15:00.001+07:00', staffId: 4, epoch: 'a', setAt: new Date(noon).toISOString(), amountSatang: null, isByProgram: true })
  expect(await page.open()).toEqual({ id: row!.shiftId, openedAt: noon + 1, staffId: 4, isByProgram: true, floatSatang: null })
})

/** The next write to this table fails so. */
function breaks(table: string, because: string, method: 'add' | 'put' = 'add') {
  const real = IDBObjectStore.prototype[method]
  vi.spyOn(IDBObjectStore.prototype, method).mockImplementation(function (this: IDBObjectStore, value, key) {
    if (this.name !== table) return real.call(this, value, key)
    vi.mocked(IDBObjectStore.prototype[method]).mockRestore()
    const request = real.call(this, value, key)
    request.addEventListener('success', () => { Object.defineProperty(this.transaction, 'error', { value: new DOMException('', because) }); this.transaction.abort() })
    return request
  })
}
test.each([['shifts', 'add'], ['shifts', 'put'], ['bills', 'add']] as const)('PAY-03/S42 with no room for one of the two (%s, %s) neither is there, and both are the next time', async (table, method) => {
  const page = await ready()
  const it = await page.toSell(1)
  breaks(table, 'QuotaExceededError', method)
  expect(await page.store.sell(it)).toMatchObject({ is: 'failed', because: 'no_room' })
  expect([await page.rows(), await page.db.table('bills').count(), await page.now()]).toEqual([[], 0, { is: 'none' }])
  expect(await page.sell(1)).toMatchObject({ seq: 2 })
  expect(await page.rows()).toHaveLength(1)
})
test('PAY-03/S43 a shift that cannot be opened stops no bill, the page is told, also when it is opened later, and the next bill opens one', async () => {
  const page = await ready()
  breaks('shifts', 'UnknownError')
  expect(await page.sell(1)).toMatchObject({ seq: 1, no: 'RX-2569-12-A-000001', isNoShift: true })
  expect([await page.rows(), await page.now(), await tab().now()]).toEqual([[], { is: 'left_out' }, { is: 'left_out' }])
  await page.sell(2)
  expect([await page.net(), (await page.now()).is]).toEqual([1200, 'open'])
  // It is there, and cannot be read: the bill is kept, and what the page hears is not that there is none.
  const { toArray } = Object.getPrototypeOf(page.db.table('shifts')) as { toArray: (this: { name: string }) => Promise<unknown> }
  const broken = vi.spyOn(Object.getPrototypeOf(page.db.table('shifts')) as { toArray: typeof toArray }, 'toArray').mockImplementation(function (this: { name: string }) { return this.name === 'shifts' ? Promise.reject(new Error('made up')) : toArray.call(this) })
  expect(await page.sell(3)).toMatchObject({ isNoShift: true })
  const seen: ShiftSeen[] = []
  stops.push(watchShift(page.its, (is) => seen.push(is)))
  await until(() => expect(seen).toEqual([{ is: 'unread' }]))
  broken.mockRestore()
  expect(await page.net()).toBe(2400)
})
test('PAY-03/S56 with nothing of the shifts to be read or written, not even how many there are, bills and locks go on without the server, and no place is given twice', async () => {
  const page = await ready()
  await page.sell(1)
  await page.does(10, { kind: 'count', amountSatang: 5 })
  const [real, fails] = [IDBTransaction.prototype.objectStore, () => { throw new DOMException('', 'UnknownError') }]
  const all = Object.fromEntries(['add', 'put', 'get', 'getAll', 'count', 'openCursor', 'index'].map((name) => [name, { value: fails }]))
  const broken = vi.spyOn(IDBTransaction.prototype, 'objectStore').mockImplementation(function (this: IDBTransaction, name) { const its = real.call(this, name); return name === 'shifts' ? Object.defineProperties(its, all) : its })
  expect(await page.shifts.now()).toMatchObject({ is: 'failed', because: 'storage' })
  expect([await page.sell(2), await page.sell(3)]).toMatchObject([{ seq: 4, no: 'RX-2569-12-A-000002', isNoShift: true }, { seq: 5, no: 'RX-2569-12-A-000003' }])
  expect(await unlockStore(page.its).noteLock()).toBe(true)
  broken.mockRestore()
  await page.does(11, { kind: 'count', amountSatang: 5 })
  expect((await page.rows()).map((r) => r.seq)).toEqual([1, 3, 7])
  // The last number is damaged, and only the event of the shift has the place after it.
  await page.db.table('numbers').toCollection().modify({ seq: 6 })
  expect(await page.store.sell(await page.toSell(4))).toEqual(refused('number_unknown'))
})
test.each([['one that was used before', ['A', 'A12', 'A']], ['a lower one', ['A5', 'A3']]])('PAY-03/S57 after this device went back to %s and closed its shifts the next bills are all in one new shift', async (_, series) => {
  const page = tab()
  await page.pull()
  let n = 0
  for (const [i, its] of series.entries()) {
    if (i) await page.db.table('series').clear()
    await page.number(here, its)
    await page.sell(++n)
    await page.does(50 + i, { kind: 'close', amountSatang: 0 })
  }
  for (let i = 0; i < 3; i++) await page.sell(++n)
  expect((await page.rows()).filter((r) => r.kind === 'open')).toHaveLength(series.length + 1)
  expect((await page.now()).is).toBe('open')
})
test('PAY-03/S58 a damaged row of the shift is told and stops no bill, and what it says goes to the server as it was', async () => {
  const page = await ready()
  await page.sell(1)
  const [row] = await page.rows()
  await page.db.table('shifts').update(row!.id, { at: null })
  expect(await page.now()).toEqual({ is: 'unread' })
  await page.sell(2)
  expect(await page.now()).toEqual({ is: 'unread' })
  start()
  await until(() => expect(bodies.flat()).toContain(row!.text))
  expect(bodies.flat()).toHaveLength(2)
  await page.db.table('shifts').update(row!.id, { at: noon })
  await page.does(10, { kind: 'close', amountSatang: 0 })
  await page.db.table('shifts').update(uuid(10), { amountSatang: 'x' })
  expect(await page.now()).toEqual({ is: 'unread' })
  // It is of another device, and says nothing of this one.
  await page.db.table('shifts').update(uuid(10), { deviceId: 8 })
  expect((await page.now()).is).toBe('open')
})
test('PAY-03/S44 PAY-03/S45 two tabs that sell first at once get one shift, the same bill again opens none, and it is open after a lock, for another person and in a page opened later', async () => {
  const [page, other] = [await ready(), tab()]
  const [a, b] = [await page.toSell(1), await other.toSell(2)]
  expect((await Promise.all([page.store.sell(a), other.store.sell(b)])).map((is) => is.is)).toEqual(['sold', 'sold'])
  const shift = await page.open()
  expect(await page.store.sell(a)).toMatchObject({ is: 'sold', isAgain: true })
  expect(await unlockStore(page.its).noteLock()).toBe(true)
  page.db.close()
  const later = tab()
  await later.sell(3, { person: 9 })
  expect([await later.open(), (await later.rows()).length, await later.net()]).toEqual([shift, 1, 3600])
  await later.does(10, { kind: 'close', amountSatang: 3600 })
  const [c, d] = [await later.toSell(4), await other.toSell(5)]
  await Promise.all([later.store.sell(c), other.store.sell(d)])
  expect((await later.rows()).map((r) => r.kind)).toEqual(['open', 'close', 'open'])
})

test('PAY-03/S46 what does not fit the shift that is open now, or is no amount, is not kept, and the same press again is there once', async () => {
  const page = await ready()
  expect(await page.does(1, { kind: 'count', amountSatang: 5 }, uuid(99))).toEqual(refused('not_open'))
  expect(await page.does(2, { kind: 'open', amountSatang: 50_000 })).toMatchObject(added)
  const { id, floatSatang, isByProgram } = await page.open()
  expect([floatSatang, isByProgram]).toEqual([50_000, false])
  const before = await page.rows()
  expect(await page.does(3, { kind: 'open', amountSatang: null })).toEqual(refused('is_open'))
  const reason = 'ซื้อของสมมติ'
  const wrong: What[] = [{ kind: 'count', amountSatang: -1 }, { kind: 'close', amountSatang: 1.5 }, { kind: 'cash_in', amountSatang: 0, reason }, { kind: 'cash_out', amountSatang: 5, reason: ' ' }, { kind: 'cash_out', amountSatang: 5, reason: 'ก'.repeat(2700) }]
  for (const what of wrong) expect(await page.does(4, what), what.kind).toEqual(refused('wrong'))
  expect(await page.shifts.add({ till: { ...here, deviceId: 8 }, id: uuid(5), shiftId: id, staffId: 3, at: noon, what: { kind: 'count', amountSatang: 5 } })).toEqual(refused('other_till'))
  expect(await page.rows()).toEqual(before)
  for (let i = 0; i < 2; i++) expect(await page.does(6, { kind: 'cash_out', amountSatang: 700, reason })).toEqual({ is: 'added', shiftId: id })
  const other = tab()
  const both = await Promise.all([page, other].map((each, i) => each.does(7 + i, { kind: 'close', amountSatang: 0 }, id)))
  expect(both.map((is) => ('because' in is ? is.because : is.is)).toSorted()).toEqual(['added', 'not_open'])
  expect([await page.now(), await page.shifts.net(id), (await page.rows()).map(({ seq, kind }) => [seq, kind])]).toEqual([{ is: 'none' }, refused('not_open'), [[1, 'open'], [2, 'cash_out'], [3, 'close']]])
  expect(await page.sell(9)).toMatchObject({ seq: 5 })
  expect((await page.open()).id).not.toBe(id)
})
test('PAY-03/S47 the cash of a shift is what bills left in the drawer and people moved, and nobody knows it once something of it is gone or damaged', async () => {
  const page = await ready()
  await page.sell(1)
  await page.does(10, { kind: 'close', amountSatang: 0 })
  await page.does(11, { kind: 'open', amountSatang: 100 })
  expect(await page.net()).toBe(0)
  await page.sell(2)
  await page.sell(3, { others: card, tendered: 0 })
  await page.sell(4, { others: [{ ...card[0]!, amount: 1000 }], tendered: 1000 }) // 2.10 is left, which is 2.00
  await page.does(12, { kind: 'cash_in', amountSatang: 5000, reason: 'เงินทอนสมมติ' })
  await page.does(13, { kind: 'cash_out', amountSatang: 300, reason: 'ซื้อของสมมติ' })
  expect(await page.net()).toBe(1200 + 0 + 200 + 5000 - 300)
  const damages: [string, number, object | null][] = [['bills', 2, null], ['bills', 2, { content: null }], ['bills', 3, { content: { no: 'RX-2569-12-A-000003', total: 1210, lines: [{}], payments: [{ method: 'cash', amount: 'x' }] } }], ['shifts', 12, null], ['shifts', 13, { amountSatang: null }]]
  for (const [table, n, damage] of damages) {
    const row: unknown = await page.db.table(table).get(uuid(n))
    await (damage ? page.db.table(table).update(uuid(n), damage) : page.db.table(table).delete(uuid(n)))
    expect(await page.net(), `${table} ${n}`).toBeNull()
    await page.db.table(table).put(row)
  }
  expect(await page.net()).toBe(6100)
})
test('PAY-03/S48 the first count says what was in the drawer at first when nobody knew, and only then', async () => {
  const page = await ready()
  await page.sell(1)
  await page.db.table('bills').update(uuid(1), { content: null })
  await page.does(10, { kind: 'count', amountSatang: 51_200 })
  expect((await page.open()).floatSatang).toBeNull()
  await page.does(11, { kind: 'close', amountSatang: 0 })
  await page.sell(2)
  await page.does(12, { kind: 'count', amountSatang: 51_200 })
  expect((await page.open()).floatSatang).toBe(50_000)
  await page.sell(3)
  await page.does(13, { kind: 'count', amountSatang: 1 })
  expect([(await page.open()).floatSatang, await page.net()]).toEqual([50_000, 2400])
})
test.each(['a bill of the shift', 'a bill that no shift counted'])('PAY-03/S49 bills that were sent long ago go also when nobody closed their shift, and its cash is not known from then on (%s)', async (which) => {
  const page = await ready()
  const isCounted = which === 'a bill of the shift'
  await page.does(10, { kind: 'open', amountSatang: 500 })
  if (!isCounted) breaks('bills', 'UnknownError')
  await page.sell(1)
  await page.sell(2)
  expect([await page.net(), await page.db.table('bills').filter((b: { isNoShift?: true }) => !!b.isNoShift).count()]).toEqual([2400, isCounted ? 0 : 1])
  await page.store.mark(here, uuid(1), 'sent', noon)
  await page.pull({ position: 6 })
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 31 * day)
  await page.store.mark(here, uuid(2), 'sent', noon + 31 * day)
  expect(await page.db.table('bills').toCollection().primaryKeys()).toEqual([uuid(2)])
  expect([await page.net(), (await page.open()).floatSatang]).toEqual([null, 500])
  // What the next shift has is all there.
  await page.does(11, { kind: 'close', amountSatang: 0 })
  await page.sell(3)
  expect(await page.net()).toBe(1200)
})

/** openapi.yaml says these in words. */
const [, api] = readFileSync(join(import.meta.dirname, '../../../api/openapi.yaml'), 'utf8').split('\n    ShiftEvents:\n') as [string, string]
test('PAY-03/S50 all go by themselves in their order, not more at once than the server takes, as it reads them, and the same text again', async () => {
  const page = await ready()
  await page.sell(1)
  await page.does(10, { kind: 'count', amountSatang: 5, pieces: [{ valueSatang: 5, qty: 1 }] })
  for (let i = 0; i < most; i++) await page.does(100 + i, { kind: 'cash_in', amountSatang: 1, reason: 'สมมติ' })
  await page.does(11, { kind: 'close', amountSatang: 5, pieces: null, reason: null, removedSatang: 1, shownExpectedSatang: null, shownCashSatang: 51 })
  const texts = (await page.rows()).map((r) => r.text)
  says = () => null
  start()
  await until(() => expect(bodies).toHaveLength(1))
  says = (all) => all.map(() => 'ok')
  await pass(5000)
  await until(() => expect(bodies).toHaveLength(3))
  expect(bodies).toEqual([texts.slice(0, most), texts.slice(0, most), texts.slice(most)])
  expect(most).toBe(Number(/maxItems: (\d+)/.exec(api)![1]))
  for (const name of new Set(texts.flatMap((text) => Object.keys(JSON.parse(text) as object)))) expect(api.split('ShiftEventResults:')[0]).toMatch(new RegExp(`\\b${name}\\b`))
  await pass(rest)
  expect(bodies).toHaveLength(3)
})
test('PAY-03/S51 what the server does not keep stays here and goes again later, next to each other or not, and all others go', async () => {
  const page = await ready()
  await page.sell(1)
  for (const n of [10, 11, 12, 13]) await page.does(n, { kind: 'count', amountSatang: n })
  const bad = [1, 3, 4] // the places of the shift, and of the first two counts
  says = (all) => all.map((text) => (bad.includes(seqOf(text)) ? 'not_kept' : seqOf(text) === 5 ? 'kept' : 'ok'))
  start()
  await until(() => expect(sent()).toEqual([[1, 3, 4, 5, 6]]))
  await settled()
  await page.does(14, { kind: 'count', amountSatang: 14 })
  await until(() => expect(sent()).toEqual([[1, 3, 4, 5, 6], [7]]))
  await settled()
  says = (all) => all.map(() => 'ok')
  await pass(rest)
  await until(() => expect(bodies.slice(2).flat().map(seqOf).toSorted()).toEqual(bad))
  await pass(rest)
  expect(bodies.slice(2).flat()).toHaveLength(3)
})
test.each([['nothing', () => null], ['503', () => answer({ code: 'unavailable' }, 503)], ['500', () => answer({ code: 'internal' }, 500)], ['401', () => answer({ code: 'signed_out' }, 401)], ['401 revoked', () => answer({ code: 'device_revoked' }, 401)]])('PAY-03/S51 PAY-03/S52 when the server answers with %s nothing is lost, it waits longer each time, and bills go all the same', async (_, fails) => {
  const page = await ready()
  await page.sell(1)
  says = fails
  start()
  await until(() => expect(bodies).toHaveLength(1))
  await settled()
  for (const [ms, times] of [[4999, 1], [1, 2], [9999, 2], [1, 3]] as const) { await pass(ms); await until(() => expect(bodies).toHaveLength(times)) }
  says = (all) => all.map(() => 'ok')
  await pass(20_000)
  await until(() => expect(sent()).toEqual([[1], [1], [1], [1]]))
})
test.each([['nothing', () => null], ['401', () => answer({ code: 'signed_out' }, 401)], ['401 revoked', () => answer({ code: 'device_revoked' }, 401)]])('PAY-03/S52 OFF-01/S298 when the server answers %s to what is of the shift, the first bill goes after a second try and the next one at once', async (_, fails) => {
  const page = await ready()
  await page.sell(1)
  says = fails
  stops.push(keepSending({ opened: openStore({ name: `s${last}` }) }))
  await until(() => expect(bodies).toHaveLength(1))
  await settled()
  expect(bills).toEqual([])
  await pass(between)
  await until(() => expect([bodies.length, bills]).toEqual([2, [uuid(1)]]))
  await page.sell(2)
  await until(() => expect([bodies.length, bills]).toEqual([2, [uuid(1), uuid(2)]]))
})
test('PAY-03/S52 an answer that never comes keeps no bill waiting for long, and bills that do not go keep no event', async () => {
  const page = await ready()
  await page.sell(1)
  says = () => new Promise<Response>(() => {})
  const stop = start()
  // This limit is of the real clock. A machine that takes longer to say who is there makes the bill wait for its next turn, again and again.
  const stopBills = keepSending({ opened: openStore({ name: `s${last}` }), within: 500 })
  stops.push(stopBills)
  await until(async () => { await pass(between); expect(bills).toEqual([uuid(1)]) })
  stop()
  bodies.length = 0
  says = (all) => all.map(() => 'ok')
  takesBill = () => answer({ code: 'internal' }, 500)
  await page.sell(2)
  start()
  await until(() => expect([bodies.length, bills.length]).toEqual([1, 2]))
})

const other = { shopId: 2, deviceId: 9, deviceAddedAt: 70 }
test.each([
  ['revoked', null],
  ['another shop', other],
  ['another device with the same number', { deviceAddedAt: 70, epoch: 'b' }],
  ['another installation', { installation: 'two', epoch: 'b' }],
  ['nobody can tell', { installation: undefined, deviceAddedAt: undefined, epoch: 'b' }],
] as const)('PAY-03/S53 what waits is never sent for another one, and no shift goes on there (%s)', async (_, then) => {
  const page = await ready()
  await page.sell(1)
  const before = await page.rows()
  await page.sale.noteOut()
  expect(await page.now()).toEqual({ is: 'none' })
  start()
  if (!then) await page.sale.belongTo(null)
  else {
    await page.pull(then)
    await page.number({ ...here, ...('shopId' in then && then) })
    expect(await page.now()).toEqual({ is: 'none' })
    await page.sell(2)
    await until(() => expect(bodies.flat()).toHaveLength(1))
  }
  await settled()
  const old = before[0]!
  expect(bodies.flat()).not.toContain(old.text)
  expect((await page.rows()).find((r) => r.id === old.id)?.text).toBe(old.text)
  // And when it is that device again it goes on.
  await page.sale.noteOut()
  await page.pull({ position: 9 })
  await page.number()
  await until(() => expect(bodies.flat()).toContain(old.text))
  expect((await page.open()).id).toBe(old.shiftId)
})
test('PAY-03/S54 after the server was restored all go once more, but not before it said which numbers this device uses, and an answer from before does not count', async () => {
  const page = await ready()
  await page.sell(1)
  await page.does(10, { kind: 'count', amountSatang: 5 })
  start()
  await until(() => expect(sent()).toEqual([[1, 3]]))
  await settled()
  const [shift, texts] = [await page.open(), bodies[0]]
  let come: ((its: Response) => void) | undefined
  says = () => new Promise((done) => { come = done })
  await page.does(11, { kind: 'cash_in', amountSatang: 7, reason: 'สมมติ' })
  await until(() => expect(sent()).toEqual([[1, 3], [4]]))
  await page.pull({ epoch: 'b' })
  says = (all) => all.map(() => 'ok')
  come!(answer({ results: ['ok'] }))
  await settled()
  expect([bodies.length, await page.open()]).toEqual([2, shift])
  await page.number()
  await until(() => expect(sent()).toEqual([[1, 3], [4], [1, 3, 4]]))
  expect(bodies[2]!.slice(0, 2)).toEqual(texts)
})

/** What the dialog gets, for whoever may see how much there should be, or not. */
const viewOf = async (page: ReturnType<typeof tab>, sees = true) => { const its = await page.shifts.view(sees); if ('is' in its) throw new Error(its.error); return its }
/** All that it says, without the key of the shift: that is random, and may have the digits of any sum in it. */
const saidIn = (its: unknown, shiftId: string) => JSON.stringify(its).replaceAll(shiftId, '')
test('PAY-03/S62 PAY-03/S65 PAY-03/S71 who may not see how much there should be gets nothing that says it, and who may hears why nobody knows', async () => {
  const page = await ready()
  await page.sell(1)
  expect(await viewOf(page)).toMatchObject({ seen: { shift: { floatSatang: null } }, isCounted: false, expectedSatang: null, because: 'no_float' })
  const { id: shiftId } = await page.open()
  const count = (id: number, amountSatang: number, seesExpected: boolean) => page.shifts.add({ till: here, id: uuid(id), shiftId, staffId: 3, at: noon + id, what: { kind: 'count', amountSatang }, seesExpected })
  expect(await count(10, 51_200, true)).toEqual({ is: 'added', shiftId, expectedSatang: null })
  await page.does(11, { kind: 'cash_out', amountSatang: 60_000, reason: 'ฝากธนาคารสมมติ' })
  expect(await viewOf(page)).toMatchObject({ seen: { shift: { floatSatang: 50_000 } }, isCounted: true, expectedSatang: -8_800, moved: [{ kind: 'cash_out', amountSatang: 60_000, reason: 'ฝากธนาคารสมมติ', staffId: 3 }] })
  // With what they counted, a float that comes of it says how much there should be.
  const hidden = await viewOf(page, false)
  expect([saidIn(hidden, shiftId).includes('expected'), saidIn(hidden, shiftId).includes('50000'), hidden.isCounted, hidden.seen]).toMatchObject([false, false, true, { shift: { floatSatang: null } }])
  expect([await count(12, 0, false), await count(13, 0, true)]).toEqual([{ is: 'added', shiftId }, { is: 'added', shiftId, expectedSatang: -8_800 }])
  await page.db.table('shifts').update(uuid(11), { amountSatang: 'x' })
  expect(await viewOf(page)).toMatchObject({ seen: { is: 'open' }, moved: [], isShort: true, expectedSatang: null, because: 'gap' })
})
test.each(['somebody', 'the program'])('PAY-03/S70 after %s opened a shift past a damaged one, that one stays, and does not come back as the open one once it can be read', async (who) => {
  const page = await ready()
  await page.sell(1)
  const [old] = await page.rows()
  await page.db.table('shifts').update(old!.id, { at: null })
  await page.sell(2)
  expect((await page.now()).is).toBe('unread')
  if (who === 'somebody') {
    expect(await page.does(10, { kind: 'open', amountSatang: 100 })).toMatchObject(added)
    const mine = await page.open()
    expect(mine).toMatchObject({ staffId: 3, isByProgram: false, floatSatang: 100 })
    expect(await page.does(11, { kind: 'open', amountSatang: null })).toEqual(refused('is_open'))
    await page.sell(3)
    expect([(await viewOf(page)).expectedSatang, (await page.rows()).length]).toEqual([1300, 3])
    await page.does(12, { kind: 'close', amountSatang: 0 })
    await page.sell(4)
  }
  const newest = (await page.rows()).findLast((r) => r.kind === 'open')!
  if (who === 'somebody') expect((await page.open()).id).toBe(newest.shiftId)
  await page.db.table('shifts').update(old!.id, { at: noon })
  expect((await page.open()).id).toBe(newest.shiftId)
  await page.db.table('shifts').update(newest.id, { seq: null })
  expect((await page.now()).is).toBe('unread')
})
test.each([['damaged', { content: null }], ['gone', null]])('PAY-03/S72 a bill that no shift counts and that is %s leaves the cash of the shift not known, and not that of the next one', async (_, damage) => {
  const page = await ready()
  await page.does(10, { kind: 'open', amountSatang: 0 })
  breaks('shifts', 'UnknownError', 'put')
  await page.sell(1)
  expect(await page.db.table('bills').get(uuid(1))).toMatchObject({ isNoShift: true })
  expect(await page.net()).toBe(1200)
  await (damage ? page.db.table('bills').update(uuid(1), damage) : page.db.table('bills').delete(uuid(1)))
  expect(await page.net()).toBeNull()
  await page.does(11, { kind: 'close', amountSatang: 0 })
  await page.does(12, { kind: 'open', amountSatang: 0 })
  await page.sell(2)
  expect(await page.net()).toBe(1200)
})
test('PAY-03/S73 before this browser leaves the shop what happened to the shifts goes once more, and what did not is counted, also once somebody has to sign in', async () => {
  const page = await ready()
  await page.sell(1)
  await page.does(10, { kind: 'count', amountSatang: 5 })
  says = () => null
  await sendLast(5_000, openStore({ name: `s${last}` }))
  expect([sent(), await page.shifts.unsent()]).toEqual([[[1, 3]], { all: 2, left: 0 }])
  says = (all) => all.map((text) => (seqOf(text) === 1 ? 'ok' : 'not_kept'))
  await sendLast(5_000, openStore({ name: `s${last}` }))
  await page.sale.noteOut()
  expect([sent().length, await page.shifts.unsent()]).toEqual([2, { all: 1, left: 0 }])
  // One more is of another installation. Once somebody was told of it only the one that may still go is counted, and both stay.
  await page.db.table('shifts').add({ ...(await page.rows())[1]!, id: uuid(20), seq: 90, installation: 'before' })
  expect(await page.shifts.unsent()).toEqual({ all: 2, left: 1 })
  await page.shifts.seeLeft()
  expect([await page.shifts.unsent(), (await page.rows()).length]).toEqual([{ all: 1, left: 0 }, 3])
})

test('PAY-03/S80 PAY-03/S82 PAY-03/S84 a shift is closed only with the sums that whoever closes it saw, and with a reason when the cash is off', async () => {
  const page = await ready()
  await page.does(10, { kind: 'open', amountSatang: 50_000 })
  await page.sell(1)
  const { id: shiftId } = await page.open()
  const before = await viewOf(page)
  expect(before).toMatchObject({ netSatang: 1200, expectedSatang: 51_200, unsent: 1 })
  const right = { kind: 'close' as const, amountSatang: 51_200, reason: null, removedSatang: null, shownExpectedSatang: 51_200, shownCashSatang: 1200 }
  const close = (its: Partial<typeof right> | object = {}, more = {}) => page.shifts.add({ till: here, id: uuid(20), shiftId, staffId: 3, at: noon, seesExpected: true, mark: before.mark, what: { ...right, ...its }, ...more })
  const hidden = await viewOf(page, false)
  expect([hidden.mark, saidIn(hidden, shiftId).includes('1200'), 'netSatang' in hidden]).toEqual([before.mark, false, false])
  for (const its of [{ amountSatang: 51_100 }, { amountSatang: 51_100, reason: ' ' }, { removedSatang: 51_201 }, { removedSatang: -1 }, { removedSatang: 0.5 }]) expect(await close(its)).toEqual(refused('wrong'))
  expect([await close({ shownExpectedSatang: 51_100 }), await close({ shownCashSatang: null })]).toEqual([refused('changed'), refused('changed')])
  // Also when what came is no cash.
  await page.sell(2, { others: card, tendered: 0 })
  const none = { shownExpectedSatang: null, shownCashSatang: null }
  expect([await close(), await close(none, { seesExpected: false })]).toEqual([refused('changed'), refused('changed')])
  expect((await page.rows()).map((r) => r.kind)).toEqual(['open'])
  // A bill of it is gone: nobody knows, so nobody is asked why, and nothing is shown as 0.
  await page.db.table('bills').delete(uuid(1))
  const gone = await viewOf(page)
  expect(gone).toMatchObject({ netSatang: null, expectedSatang: null, because: 'gap' })
  expect(await close({ shownExpectedSatang: 0, shownCashSatang: 0 }, { mark: gone.mark })).toEqual(refused('changed'))
  expect(await close(none, { mark: gone.mark })).toEqual({ is: 'added', shiftId })
  expect(await viewOf(page)).toMatchObject({ seen: { is: 'none' }, unsent: 2 })
})
test('PAY-03/S85 a bill that is being kept goes into the shift first, and closing it waits for whoever closes it to see that', async () => {
  const [page, seller] = [await ready(), tab()]
  await page.does(10, { kind: 'open', amountSatang: 0 })
  const [bill, { id: shiftId }, seen] = [await seller.toSell(1), await page.open(), await viewOf(page)]
  const close = (at: typeof seen) => page.shifts.add({ till: here, id: uuid(20), shiftId, staffId: 3, at: noon, seesExpected: true, mark: at.mark, what: { kind: 'close', amountSatang: 1200, reason: 'สมมติ', shownExpectedSatang: at.expectedSatang ?? null, shownCashSatang: at.netSatang ?? null } })
  const [sold, closed] = await Promise.all([seller.store.sell(bill), close(seen)])
  expect([sold.is, closed]).toEqual(['sold', refused('changed')])
  expect(await close(await viewOf(page))).toMatchObject(added)
  expect((await page.rows()).map((r) => [r.kind, r.seq])).toEqual([['open', 1], ['close', 3]])
})
test('PAY-03/S87 a shift that cannot be read is not closed', async () => {
  const page = await ready()
  await page.does(10, { kind: 'open', amountSatang: 0 })
  const [{ id }, row] = [await page.open(), (await page.rows())[0]!]
  await page.db.table('shifts').add({ ...row, id: uuid(30), seq: 90, kind: 'made-up' })
  expect(await page.does(11, { kind: 'close', amountSatang: 0 }, id)).toEqual(refused('not_open'))
  expect(await page.now()).toEqual({ is: 'unread' })
  // It goes to the server as well, so it counts as what waits.
  expect([(await viewOf(page)).unsent, await page.shifts.toSend()]).toEqual([2, expect.objectContaining({ length: 2 })])
})
test('PAY-03/S86 PAY-03/S88 what was noted of bills without a shift goes once none needs it, and after closing nobody is told that no shift could be opened', async () => {
  const page = await ready()
  const noted = async () => (await page.db.table<{ key: string }, string>('server').where('key').startsWith('apart ').primaryKeys()).map((key) => key.replace('apart ', ''))
  const without = async (n: number) => { breaks('shifts', 'UnknownError', 'put'); await page.sell(n) }
  await page.db.table('server').put({ ...here, key: 'apart made-up', id: 'made-up', deviceId: 8, series: 'A', seq: 1 })
  breaks('shifts', 'UnknownError')
  await page.sell(1)
  expect([await page.now(), await noted()]).toEqual([{ is: 'left_out' }, [uuid(1), 'made-up']])
  await page.sell(2)
  expect(await noted()).toEqual(['made-up'])
  await without(3)
  await page.does(10, { kind: 'count', amountSatang: 5 })
  expect([await noted(), await page.net()]).toEqual([[uuid(3), 'made-up'], 2400])
  await page.does(11, { kind: 'close', amountSatang: 0 })
  expect([await noted(), await page.now(), await tab().now()]).toEqual([['made-up'], { is: 'none' }, { is: 'none' }])
  breaks('shifts', 'UnknownError')
  await page.sell(4)
  expect(await page.now()).toEqual({ is: 'left_out' })
  await page.sell(5)
  expect(await page.net()).toBe(1200)
})
test('OFF-01/S294 whoever stops watching is told nothing more, also of what was being read then', async () => {
  const page = opened()
  await page.db.open()
  for (const watch of [watchQueue, watchShift, watchUnsent]) {
    const [atOnce, later, goesOn] = [vi.fn(), vi.fn(), vi.fn()]
    watch(page, atOnce)()
    const stop = watch(page, later)
    await Promise.resolve() // It begins to read.
    stop()
    stops.push(watch(page, goesOn))
    await until(() => expect(goesOn).toHaveBeenCalled())
    await settled()
    expect([atOnce, later].map((its) => its.mock.calls.length), watch.name).toEqual([0, 0])
  }
  // Nor that it cannot be read.
  const [tell, unread] = [vi.fn(), vi.fn()]
  const broken = { ...page, inOne: async () => ({ is: 'failed' as const, because: 'storage' as const, error: 'made up' }) }
  const stop = watchQueue(broken, tell, unread)
  await Promise.resolve()
  stop()
  await settled()
  expect([tell.mock.calls.length, unread.mock.calls.length]).toEqual([0, 0])
  stops.push(watchQueue(broken, tell, unread))
  await until(() => expect(unread).toHaveBeenCalledTimes(1))
})

test('PAY-08/S43 what happened to the cash goes with what the clock of the device says now, and what happened to the screen as before', async () => {
  const given: { events: string[]; clock?: string }[] = []
  vi.stubGlobal('fetch', async (_: string, { body }: { body: string }) => { given.push(JSON.parse(body) as typeof given[number]); return answer({ results: ['ok'] }) })
  const store = { toSend: async () => [], answered: async () => [], watchEvents: () => () => { /* Nothing comes. */ } }
  for (const url of ['/api/shift-events', screenUrl]) await give(url, store, [{ id: 'a', text: 'x' }], new AbortController().signal)
  expect(given).toEqual([{ events: ['x'], clock: expect.stringMatching(/\+07:00$/) as string }, { events: ['x'] }])
  expect(Math.abs(Date.parse(given[0]!.clock!) - Date.now())).toBeLessThan(60_000)
})
