// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { BillReturnRequest } from '@/api/api.gen.schemas'
import { settled, until } from '@/ui/testing'
import { rest } from './bill-send'
import { billStore } from './bill-store'
import { addProduct, newCart } from './cart'
import { checkCart } from './cart-check'
import { keepAskingForReturns, keepSendingShifts } from './event-send'
import { returnStore, type ToReturn } from './return-store'
import { onDay } from './sale-data'
import { saleStore, type Asked } from './sale-store'
import { seriesStore, type AskedSeries } from './series-store'
import type { ShiftRow, What } from './shift'
import { shiftStore } from './shift-store'
import { openStore } from './store'

// Every name and number is made up. One piece costs 12.10, which is 12.00 in cash.
const noon = Date.parse('2026-12-01T10:15:00+07:00')
const here = { shopId: 1, deviceId: 7 }
const product = { id: 2, fingerprint: 'made-up', tradeName: 'ของสมมติ', nameTh: null, genericName: null, otherNames: [], strengthText: null, dosageForm: null, cannotSellBecause: [], timesSold: null,
  product: { kind: 'household', needsPharmacist: false, namedLikeDrug: false, isInfantFormula: false, legalClass: null, hasIngredient: false },
  units: [{ id: 2, name: 'ชิ้น', factor: 1, retiredAt: null, barcodes: [], prices: [{ kind: 'retail', minQty: 1, satang: 1210, isTotal: false, isCancelled: false, startsAt: 0 }] }] }
const shop = (JSON.parse(readFileSync(join(import.meta.dirname, '../../../test/cases/sent-bill.json'), 'utf8')) as { bill: { shop: object } }).bill.shop
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const set = (more = {}) => ({ ...here, epoch: 'a', position: 5, serverTime: noon, installation: 'one', deviceAddedAt: 50, products: [product], productCount: 1, lotCount: 1, shop,
  lots: [{ id: 2, productId: 2, expiresOn: '2099-12-31', sellable: 1000, quarantined: 0, toDestroy: 0 }], settings: { drugBulkPrice: true, drugItemDiscount: true, drugBillDiscount: true, needsShift: null, cashRounding: 25 }, ...more })

let [last, stops] = [0, [] as (() => void)[]]
/** What the server was asked, each with its key, and the texts of the events that it got. says: null is that nothing comes. */
let [asked, events]: [{ key: string; url: string; body: BillReturnRequest }[], string[]] = [[], []]
let says: (n: number, body: BillReturnRequest) => Response | Promise<Response> | null
const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
const recorded = ({ amountSatang }: BillReturnRequest) => answer({ returnId: 1, no: 'RF-สมมติ-1', amountSatang, at: '2026-12-01T03:15:00Z' })
const problem = (status: number, code: string, more = {}) => answer({ code, message: 'ข้อความสมมติ', ...more }, status)
beforeEach(() => {
  last++
  ;[asked, events, says] = [[], [], (_, body) => recorded(body)]
  vi.stubGlobal('fetch', async (url: string, { body, headers }: { body: string; headers: Record<string, string> }) => {
    if (url === '/api/shift-events') { const its = (JSON.parse(body) as { events: string[] }).events; events.push(...its); return answer({ results: its.map(() => 'ok') }) }
    const key = headers['Idempotency-Key']!
    asked.push({ key, url, body: JSON.parse(body) as BillReturnRequest })
    const its = await says(Number(key.slice(-6)), JSON.parse(body) as BillReturnRequest)
    if (!its) throw new TypeError('net')
    return its
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
})
afterEach(() => { for (const stop of stops.splice(0)) stop(); Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true }); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })
const pass = async (ms: number) => { vi.advanceTimersByTime(ms); await settled() }

const opened = () => { const its = openStore({ name: `r${last}` }); stops.push(() => its.db.close()); return its }
/** As when somebody unlocked the screen. */
const start = (keep = keepAskingForReturns) => { const stop = keep({ opened: openStore({ name: `r${last}` }) }); stops.push(stop); return stop }
function tab() {
  const its = opened()
  const [sale, store, series, shifts, returns] = [saleStore(its), billStore(its), seriesStore(its), shiftStore(its), returnStore(its)]
  const pull = async (more = {}) => expect(await sale.take(set(more), (await sale.asking()) as Asked)).toEqual({ is: 'saved' })
  const number = async (letters = 'A') => { const me = { shopId: 1, code: 'A' }; expect(await series.take({ ...here, series: letters, isLast: true }, (await series.asking(me)) as AskedSeries, me)).toMatchObject({ is: 'taken' }) }
  async function sell(n: number) {
    const kept = await sale.read(here)
    if (kept.is !== 'ready') throw new Error(kept.is)
    const around = { ...onDay(kept, '2026-12-01'), at: noon + n, person: { id: 1, seesCost: false, ceiling: 0, sellerPinAt: noon }, isShiftOpen: null, staff: [], onDuty: [], posts: [], isOnCredit: false }
    const is = await store.sell({ set: kept, code: 'A', around, checked: checkCart(addProduct(newCart(uuid(n), around), around, 2, 2, 1).cart, around), tendered: 5000, others: [] })
    if (is.is !== 'sold') throw new Error(JSON.stringify(is))
    return is.bill
  }
  const does = (id: number, what: What, shiftId: string | null) => shifts.add({ till: here, id: uuid(id), shiftId, staffId: 1, at: noon + id, what })
  const view = async () => { const is = await shifts.view(true); if ('is' in is) throw new Error(is.error); return is }
  const row = async (id: number) => (await its.db.table<ShiftRow, string>('shifts').get(uuid(id)))!
  const untold = async () => { const is = await returns.untold(); if ('is' in is) throw new Error(is.error); return is.map((r) => [Number(r.id.slice(-6)), r.outcome.is]) }
  return { its, db: its.db, sale, pull, number, sell, does, view, row, untold, returns, shifts }
}
/** One bill was sold here for 12.00 in cash, which opened the shift. */
async function ready() { const page = tab(); await page.pull(); await page.number(); await page.sell(1); return page }
const typed = 'เหตุผลที่พิมพ์'
/** Gives back 10.00 in cash and 5.00 in another way. n: its key, and its bill. */
const toReturn = (n: number, more: Partial<ToReturn> = {}): ToReturn => ({ till: here, id: uuid(n), billId: n, billNo: `RX-สมมติ-${more.billId ?? n}`, staffId: 3, at: noon + n, ...more,
  asks: { reason: typed, isVoid: false, amountSatang: 1500, lines: [{ line: 1, qty: 2, lotId: 77, condition: 'unchecked' }], payments: [{ method: 'cash', channel: null, amountSatang: 1000 }, { method: 'transfer', channel: 'ช่องทางสมมติ', amountSatang: 500 }], ...more.asks } })
const notAsked = (code: string) => ({ is: 'refused', because: { code } })
const returned = { is: 'returned', no: 'RF-สมมติ-1', amountSatang: 1500 }
const text = async (page: ReturnType<typeof tab>) => JSON.stringify(await page.db.table('shifts').toArray())

test('BIL-03/S30 it is here with its number before it is asked, and the next bill has the number after it', async () => {
  const page = await ready()
  let before: ShiftRow | undefined
  says = async (n, body) => { before = await page.row(n); return recorded(body) }
  expect(await page.returns.giveBack(toReturn(20))).toEqual(returned)
  expect(before).toMatchObject({ kind: 'return', series: 'A', seq: 3, back: { asks: asked[0]!.body } })
  expect(asked).toEqual([{ key: uuid(20), url: '/api/bills/20/returns', body: { ...toReturn(20).asks, series: 'A', seq: 3, staffId: 3, epoch: 'a' } }])
  expect(await page.sell(2)).toMatchObject({ seq: 4, no: 'RX-2569-12-A-000002' })
})
test('BIL-03/S30 what cannot be kept is not asked and uses no number', async () => {
  const page = await ready()
  const real = IDBObjectStore.prototype.add
  const broken = vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(function (this: IDBObjectStore, value, key) { if (this.name === 'shifts') throw new DOMException('', 'QuotaExceededError'); return real.call(this, value, key) })
  expect(await page.returns.giveBack(toReturn(20))).toEqual({ is: 'unknown', because: 'no_room' })
  broken.mockRestore()
  expect([asked, await page.untold(), (await page.view()).unknownReturns]).toEqual([[], [], 0])
  expect(await page.sell(2)).toMatchObject({ seq: 3 })
})
test('BIL-03/S30 BIL-03/S37 nothing is asked for another till, without a series, or when the sums are off', async () => {
  const page = await ready()
  expect(await page.returns.giveBack(toReturn(20, { till: { shopId: 1, deviceId: 8 } }))).toEqual(notAsked('other_till'))
  expect(await page.returns.giveBack(toReturn(20, { asks: { ...toReturn(20).asks, amountSatang: 1600 } }))).toEqual(notAsked('wrong'))
  await page.db.table('numbers').clear()
  await page.db.table('series').clear()
  expect(await page.returns.giveBack(toReturn(20))).toEqual(notAsked('number_unknown'))
  expect([asked, await page.untold()]).toEqual([[], []])
})

test.each<[string, () => Response | null, string]>([
  ['nothing comes', () => null, 'no_answer'], ['nobody is here', () => problem(401, 'locked'), 'not_in'], ['this person may not', () => problem(403, 'forbidden'), 'not_told'], ['no such bill', () => problem(404, 'not_found'), 'not_told'],
  ['the key is used', () => problem(409, 'request_reused'), 'not_told'], ['it fails', () => problem(500, 'internal'), 'server_error'], ['it is busy', () => problem(503, 'busy'), 'server_error'], ['a proxy answers', () => new Response('<p>', { status: 502 }), 'no_answer'],
  ['an answer of something else', () => answer({}), 'server_error'],
])('BIL-03/S31 PAY-03/S143 nobody knows when %s, and the very same is asked until somebody does, also on a new page', async (_what, first, because) => {
  const page = await ready()
  says = first
  expect(await page.returns.giveBack(toReturn(20))).toEqual({ is: 'unknown', because })
  expect(await page.view()).toMatchObject({ unknownReturns: 1, netSatang: 1200 })
  expect(await page.returns.giveBack(toReturn(20))).toEqual({ is: 'unknown', because })
  page.db.close()
  says = (_, body) => recorded(body)
  const next = tab()
  start()
  await until(async () => expect(await next.untold()).toEqual([[20, 'returned']]))
  expect(new Set(asked.map((each) => JSON.stringify(each))).size).toBe(1)
  expect(await next.view()).toMatchObject({ unknownReturns: 0, netSatang: 200 })
  const n = asked.length
  expect([await next.returns.giveBack(toReturn(20)), asked.length]).toEqual([returned, n])
})
test('BIL-03/S31 one that the server never answers keeps no other one waiting, and it goes again by itself', async () => {
  const page = await ready()
  says = () => problem(500, 'internal')
  await page.returns.giveBack(toReturn(20))
  await page.returns.giveBack(toReturn(21))
  says = (n, body) => (n === 20 ? problem(500, 'internal') : recorded(body))
  start()
  await until(async () => { await pass(60_000); expect(await page.untold()).toEqual([[20, 'unknown'], [21, 'returned']]) })
  says = (n, body) => (n === 20 ? problem(404, 'not_found') : recorded(body))
  const n = asked.length
  await until(async () => { await pass(60_000); expect(asked.length).toBeGreaterThan(n) })
  says = (_, body) => recorded(body)
  await until(async () => { await pass(rest); expect(await page.untold()).toEqual([[20, 'returned'], [21, 'returned']]) })
})

test.each([[409, 'amount_changed', { amountSatang: 900 }], [409, 'too_many', { line: 1 }], [409, 'asked_before', {}], [422, 'invalid', { fields: [{ name: 'reason', message: 'สมมติ' }] }], [403, 'needs_pharmacist', {}]])('BIL-03/S32 BIL-03/S35 PAY-03/S143 PAY-03/S145 %d %s is that nothing came back: the number is given up, and it is asked no more', async (status, code, more) => {
  const page = await ready()
  says = () => problem(status, code, more)
  const refused = { is: 'refused', because: { code, message: 'ข้อความสมมติ', ...more } }
  expect(await page.returns.giveBack(toReturn(20))).toEqual(refused)
  expect(await page.returns.giveBack(toReturn(20))).toEqual(refused)
  start()
  start(keepSendingShifts)
  await until(() => expect(events).toHaveLength(2))
  expect(asked).toHaveLength(1)
  const { shiftId } = await page.row(20)
  expect(JSON.parse(events[1]!)).toEqual({ eventId: uuid(20), shiftId, series: 'A', seq: 3, kind: 'unused', at: '2026-12-01T10:15:00.020+07:00', staffId: 3, epoch: 'a', setAt: new Date(noon).toISOString() })
  await until(async () => expect(await page.view()).toMatchObject({ unknownReturns: 0, unsent: 0, netSatang: 1200 }))
  expect(await text(page)).not.toMatch(new RegExp(`${typed}|lotId|"asks"|"unused":`))
  await page.pull({ epoch: 'b' })
  await page.number()
  await until(() => expect(events.filter((each) => each === events[1])).toHaveLength(2))
})
test('BIL-03/S31 one that gets no answer at all and one that is damaged keep no other one waiting', async () => {
  const page = await ready()
  says = () => null
  for (const n of [20, 21, 22]) await page.returns.giveBack(toReturn(n))
  await page.db.table<ShiftRow, string>('shifts').where('id').equals(uuid(21)).modify((r) => { delete r.back!.asks })
  says = (n, body) => (n === 20 ? null : recorded(body))
  start()
  await until(async () => { await pass(60_000); expect(await page.untold()).toEqual([[20, 'unknown'], [21, 'unknown'], [22, 'returned']]) })
})
test('BIL-03/S31 pressed in two tabs while the page asks by itself, one waits for the other and it is asked once', async () => {
  const [page, other] = [await ready(), tab()]
  let line: Promise<unknown> = Promise.resolve()
  const request = (name: string, ...more: unknown[]) => { const act = more.at(-1) as () => Promise<unknown>; return name === 'pharmaflow-return' ? (line = line.then(act)) : act() }
  Object.defineProperty(navigator, 'locks', { value: { request }, configurable: true })
  start()
  says = async (_, body) => { await settled(); return recorded(body) }
  expect(await Promise.all([page.returns.giveBack(toReturn(20)), other.returns.giveBack(toReturn(20))])).toEqual([returned, returned])
  await settled()
  expect([asked.length, (await page.view()).netSatang]).toEqual([1, 200])
})
test('BIL-03/S32 a refusal that cannot be kept is not told as one, as it is asked again', async () => {
  const page = await ready()
  let broken: { mockRestore: () => void } | undefined
  // Only what comes after the answer is not kept.
  says = () => { broken = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => { throw new DOMException('', 'QuotaExceededError') }); return problem(409, 'amount_changed') }
  expect(await page.returns.giveBack(toReturn(20))).toEqual({ is: 'unknown', because: 'no_room' })
  broken!.mockRestore()
  expect(await page.untold()).toEqual([[20, 'unknown']])
  says = (_, body) => recorded(body)
  expect(await page.returns.giveBack(toReturn(20))).toEqual(returned)
})
test('BIL-03/S35 once it is back nothing is left of what was typed and what came back, and nothing is written to the console', async () => {
  const page = await ready()
  const said = (['log', 'info', 'warn', 'error'] as const).map((how) => vi.spyOn(console, how))
  says = () => null
  await page.returns.giveBack(toReturn(20))
  expect(await text(page)).toContain(typed)
  says = (_, body) => recorded(body)
  await page.returns.giveBack(toReturn(20))
  expect(await text(page)).not.toMatch(new RegExp(`${typed}|lotId|"asks"|"unused"`))
  expect(await page.row(20)).toMatchObject({ seq: 3, staffId: 3, at: noon + 20, amountSatang: 1000, sentTo: 'a', text: '', back: { billId: 20, amountSatang: 1500, no: 'RF-สมมติ-1' } })
  for (const each of said) expect(each).not.toHaveBeenCalled()
})
test('BIL-03/S36 what became of it is there until somebody saw it, and until then nobody begins anew with that bill', async () => {
  const page = await ready()
  says = () => null
  await page.returns.giveBack(toReturn(20))
  await page.returns.see(uuid(20))
  expect(await page.untold()).toEqual([[20, 'unknown']])
  says = (_, body) => recorded(body)
  expect(await page.returns.giveBack(toReturn(21, { billId: 20 }))).toEqual({ is: 'refused', because: { code: 'look_first' } })
  expect(await page.returns.giveBack(toReturn(22))).toEqual(returned)
  start()
  await until(async () => expect(await tab().untold()).toEqual([[20, 'returned'], [22, 'returned']]))
  expect(await page.returns.giveBack(toReturn(21, { billId: 20 }))).toMatchObject({ is: 'refused' })
  await page.returns.see(uuid(20))
  expect(await page.untold()).toEqual([[22, 'returned']])
  expect(await page.returns.giveBack(toReturn(21, { billId: 20 }))).toEqual(returned)
})
test.each([['device', { deviceId: 8 }], ['shop', { shopId: 2 }], ['installation', { installation: 'two', epoch: 'b' }]])('BIL-03/S37 one of another %s is not asked for here, and goes on when that is back', async (_what, other) => {
  const page = await ready()
  says = () => null
  await page.returns.giveBack(toReturn(20))
  await page.pull(other)
  ;[asked, says] = [[], (_, body) => recorded(body)]
  start()
  await pass(60_000)
  expect([asked, await page.untold(), await page.returns.giveBack(toReturn(20))]).toMatchObject([[], [], { is: 'unknown' }])
  await page.pull()
  await until(async () => expect(await page.untold()).toEqual([[20, 'returned']]))
})

test('PAY-03/S143 PAY-03/S84 only the cash that went back leaves the drawer, the shift is then another one than before, and one that is gone makes the sum unknown', async () => {
  const page = await ready()
  const before = await page.view()
  says = () => null
  await page.returns.giveBack(toReturn(20))
  expect(await page.view()).toMatchObject({ netSatang: 1200, unknownReturns: 1 })
  const seen = await page.view()
  says = (_, body) => recorded(body)
  await page.returns.giveBack(toReturn(20))
  const now = await page.view()
  expect([now.netSatang, new Set([before.mark, seen.mark, now.mark]).size]).toEqual([200, 3])
  const { shiftId } = await page.row(20)
  const closing: What = { kind: 'close', amountSatang: 200, shownExpectedSatang: null, shownCashSatang: 1200 }
  expect(await page.shifts.add({ till: here, id: uuid(30), shiftId, staffId: 1, at: noon + 30, what: closing, seesExpected: true, mark: seen.mark })).toEqual({ is: 'refused', because: 'changed' })
  await page.db.table('shifts').delete(uuid(20))
  expect(await page.view()).toMatchObject({ netSatang: null, because: 'gap' })
})
test.each<[string, () => Response | null, number]>([['the server had it', () => recorded(toReturn(20).asks), 50_200], ['it refused that', () => problem(409, 'amount_changed'), 51_200], ['nobody knows', () => null, 51_200]])('PAY-03/S150 a count while nobody knows says which return that is, and then %s: what should be there is what is', async (_what, then, expected) => {
  const page = await ready()
  says = () => null
  await page.returns.giveBack(toReturn(20))
  const { shiftId } = await page.row(20)
  expect(await page.does(30, { kind: 'count', amountSatang: 51_200 }, shiftId)).toMatchObject({ is: 'added' })
  expect(JSON.parse((await page.row(30)).text)).toMatchObject({ seq: 4, unknownReturns: [uuid(20)] })
  says = then
  await page.returns.giveBack(toReturn(20))
  expect(await page.view()).toMatchObject({ seen: { shift: { floatSatang: 50_000 } }, expectedSatang: expected })
  // The float is known now, so no other count makes it.
  await page.does(31, { kind: 'count', amountSatang: expected }, shiftId)
  expect((await page.row(31)).text).not.toContain('unknownReturns')
})
test('PAY-03/S144 a shift with one that nobody knows can be closed, and what is known later is not of the next one', async () => {
  const page = await ready()
  says = () => null
  await page.returns.giveBack(toReturn(20))
  const { shiftId } = await page.row(20)
  expect(await page.does(30, { kind: 'close', amountSatang: 1200 }, shiftId)).toMatchObject({ is: 'added' })
  expect(await page.view()).toMatchObject({ seen: { is: 'none' }, unknownReturns: 1 })
  await page.sell(2)
  says = (_, body) => recorded(body)
  expect(await page.returns.giveBack(toReturn(20))).toEqual(returned)
  expect(await page.view()).toMatchObject({ netSatang: 1200, unknownReturns: 0 })
})
test('PAY-03/S148 one while no shift is open opens none and is in none', async () => {
  const page = tab()
  await page.pull()
  await page.number()
  says = () => problem(409, 'nothing_left')
  expect(await page.returns.giveBack(toReturn(19))).toMatchObject({ is: 'refused' })
  says = (_, body) => recorded(body)
  expect(await page.returns.giveBack(toReturn(20))).toEqual(returned)
  expect((await page.view()).seen).toEqual({ is: 'none' })
  await page.sell(1)
  expect(await page.view()).toMatchObject({ netSatang: 1200 })
  start(keepSendingShifts)
  await until(() => expect(events.length).toBeGreaterThan(0))
  expect(JSON.parse(events[0]!)).toMatchObject({ kind: 'unused', shiftId: null, seq: 1 })
})
