// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { settled, until } from '@/ui/testing'
import one from '../../../test/cases/shift-cut.json'
import file from '../../../test/cases/sent-bill.json'
import { keepSending } from './bill-send'
import { billStore } from './bill-store'
import { addProduct, newCart } from './cart'
import { checkCart } from './cart-check'
import { thaiDay } from './clock'
import { returnStore } from './return-store'
import { onDay, type Cutoffs } from './sale-data'
import { saleStore, type Asked } from './sale-store'
import { seriesStore, type AskedSeries } from './series-store'
import type { ShiftRow, What } from './shift'
import { shiftStore } from './shift-store'
import { openStore, versions } from './store'

// Every name and number is made up. Each sale is 12.10, which is 12.00 in cash. The shop cuts its shifts at 18:00 on every day but for what a test says.
const [day, here] = [86_400_000, { shopId: 1, deviceId: 7 }]
/** Of 1 December, a Tuesday, or so many days later. */
const at = (time: string, days = 0) => Date.parse(`2026-12-01T${time}:00+07:00`) + days * day
const [long, everyDay] = [at('00:00', -30), [1, 2, 3, 4, 5, 6, 7]]
const time = (hour: number, since = long, weekdays = everyDay) => ({ minute: hour * 60, weekdays, since })
const plan = (mode: Cutoffs['mode'], ...times: Cutoffs['times']): Cutoffs => ({ mode, times })
const atSix = plan('cut', time(18))
const product = { id: 2, fingerprint: 'made-up', tradeName: 'ของสมมติ', nameTh: null, genericName: null, otherNames: [], strengthText: null, dosageForm: null, cannotSellBecause: [], timesSold: null,
  product: { kind: 'household', needsPharmacist: false, namedLikeDrug: false, isInfantFormula: false, legalClass: null, hasIngredient: false },
  units: [{ id: 2, name: 'ชิ้น', factor: 1, retiredAt: null, barcodes: [], prices: [{ kind: 'retail', minQty: 1, satang: 1210, isTotal: false, isCancelled: false, startsAt: 0 }] }] }
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const set = (cutoffs: unknown) => ({ ...here, epoch: 'a', position: 5, serverTime: at('08:00'), installation: 'one', deviceAddedAt: 50, products: [product], productCount: 1, lotCount: 1, shop: file.bill.shop,
  lots: [{ id: 2, productId: 2, expiresOn: '2099-12-31', sellable: 1000, quarantined: 0, toDestroy: 0 }], settings: { drugBulkPrice: true, drugItemDiscount: true, drugBillDiscount: true, needsShift: null, cashRounding: 25, cutoffs } })

let [last, stops] = [0, [] as (() => void)[]]
beforeEach(() => {
  last++
  vi.stubGlobal('fetch', async () => { throw new TypeError('net') })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
})
afterEach(() => { for (const stop of stops.splice(0)) stop(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })
const opened = (more = {}) => { const its = openStore({ name: `c${last}`, ...more }); stops.push(() => its.db.close()); return its }

function tab() {
  const its = opened()
  const [sale, store, series, shifts] = [saleStore(its), billStore(its), seriesStore(its), shiftStore(its)]
  const pull = async (cutoffs: unknown) => expect(await sale.take(set(cutoffs), (await sale.asking()) as Asked)).toEqual({ is: 'saved' })
  const number = async () => { const me = { shopId: 1, code: 'A' }; expect(await series.take({ ...here, series: 'A', isLast: true }, (await series.asking(me)) as AskedSeries, me)).toMatchObject({ is: 'taken' }) }
  async function tries(n: number, when: number) {
    const kept = await sale.read(here)
    if (kept.is !== 'ready') throw new Error(kept.is)
    const around = { ...onDay(kept, thaiDay(when)), at: when, person: { id: 3, seesCost: false, ceiling: 0, sellerPinAt: when }, isShiftOpen: null, staff: [], onDuty: [], posts: [], isOnCredit: false }
    return store.sell({ set: kept, code: 'A', around, checked: checkCart(addProduct(newCart(uuid(n), around), around, 2, 2, 1).cart, around), tendered: 5000, others: [] })
  }
  const sell = async (n: number, when: number) => { const is = await tries(n, when); if (is.is !== 'sold') throw new Error(JSON.stringify(is)); return is.bill }
  const view = async (sees = true) => { const is = await shifts.view(sees); if ('is' in is) throw new Error(is.error); return is }
  const open = async () => { const { seen } = await view(); if (seen.is !== 'open') throw new Error(seen.is); return seen.shift }
  const does = async (what: What, when: number, shiftId?: string | null) => shifts.add({ till: here, id: uuid(500 + when % 499), shiftId: shiftId === undefined ? (await open()).id : shiftId, staffId: 3, at: when, what })
  const rows = async () => (await its.db.table<ShiftRow, string>('shifts').toArray()).toSorted((a, b) => a.seq - b.seq)
  /** What happened, in order: the bills by their numbers, and each cut with the time of the shop. */
  async function story() {
    const bills = await its.db.table<{ id: string; seq: number }, string>('bills').toArray()
    const all = [...bills.map((b) => ({ seq: b.seq, is: `bill ${Number(b.id.slice(-3))}` })), ...(await rows()).map((r) => ({ seq: r.seq, is: r.cut ? `cut ${new Date(r.cut.at + 7 * 3_600_000).toISOString().slice(8, 16).replace('T', ' ')}` : r.kind }))].toSorted((a, b) => a.seq - b.seq)
    expect(all.map((each) => each.seq)).toEqual(all.map((_, i) => i + 1))
    return all.map((each) => each.is).join(', ')
  }
  /** Of 10.00 in cash, and what the server says to it. Null: nothing comes. */
  const gives = (n: number, when: number, says: Response | null) => {
    vi.stubGlobal('fetch', async () => { if (!says) throw new TypeError('net'); return says })
    return returnStore(its).giveBack({ till: here, id: uuid(n), billId: n, billNo: null, staffId: 3, at: when, asks: { reason: 'สมมติ', isVoid: false, amountSatang: 1000, lines: [], payments: [{ method: 'cash', channel: null, amountSatang: 1000 }] } })
  }
  return { gives, untold: returnStore(its).untold, db: its.db, store, shifts, pull, number, tries, sell, view, open, does, rows, story }
}
async function ready(cutoffs: unknown = atSix) { const page = tab(); await page.pull(cutoffs); await page.number(); return page }
const cash = { kind: 'cash_in', amountSatang: 700, reason: 'สมมติ' } as const

test('PAY-08/S46 PAY-08/S58 PAY-08/S59 a bill that is paid after the time goes into the next shift, just after the cut, without a server, and nobody knows what was in the drawer', async () => {
  const page = await ready()
  await page.sell(1, at('17:59'))
  const before = await page.open()
  const bill = await page.sell(2, at('18:00'))
  await page.sell(3, at('18:05'))
  expect(await page.story()).toBe('open, bill 1, cut 01 18:00, bill 2, bill 3')
  expect(bill.no).toBe('RX-2569-12-A-000002')
  const { seen, ...view } = await page.view()
  expect(seen).toMatchObject({ is: 'open', shift: { floatSatang: null, staffId: null, openedAt: at('18:00'), cut: { shiftId: before.id, at: at('18:00') } } })
  expect(view).toMatchObject({ netSatang: 2400, expectedSatang: null, because: 'no_float', uncounted: [{ id: before.id, openedAt: at('17:59'), cutAt: at('18:00') }] })
})
test.each([['cash_in', cash], ['cash_out', { ...cash, kind: 'cash_out' }], ['count', { kind: 'count', amountSatang: 5000 }]] as [string, What][])('PAY-08/S47 PAY-08/S59 %s after the time goes into the next shift, though the screen showed the one before', async (kind, what) => {
  const page = await ready()
  await page.sell(1, at('12:00'))
  const before = await page.open()
  expect(await page.does(what, at('18:01'), before.id)).toMatchObject({ is: 'added' })
  expect(await page.story()).toBe(`open, bill 1, cut 01 18:00, ${kind}`)
  const [, , its] = await page.rows()
  expect([its!.shiftId === (await page.open()).id, its!.shiftId === before.id, (await page.open()).floatSatang]).toEqual([true, false, kind === 'count' ? 5000 : null])
})
test('PAY-08/S48 a count to close the shift is not kept for either once the time is over', async () => {
  const page = await ready()
  await page.sell(1, at('12:00'))
  const before = await page.open()
  expect(await page.does({ kind: 'close', amountSatang: 0 }, at('18:01'), before.id)).toEqual({ is: 'refused', because: 'not_open' })
  expect(await page.story()).toBe('open, bill 1, cut 01 18:00')
  expect((await page.open()).cut?.shiftId).toBe(before.id)
  // And one before that time closes it as ever.
  const other = await page.open()
  await page.sell(2, at('18:10'))
  expect(await page.does({ kind: 'close', amountSatang: 0 }, at('18:11'), other.id)).toMatchObject({ is: 'added' })
})
test('PAY-08/S50 PAY-08/S51 tabs that see the time at once, and one that sells then, cut once', async () => {
  const [page, other] = [await ready(), tab()]
  await page.sell(1, at('12:00'))
  expect([await page.shifts.cut(at('17:59')), await page.story()]).toEqual([{ isCut: false }, 'open, bill 1'])
  const all = await Promise.all([page.shifts.cut(at('18:00')), other.shifts.cut(at('18:00')), other.sell(2, at('18:00')), page.shifts.cut(at('18:00'))])
  expect(all.filter((is) => 'isCut' in is && is.isCut).length).toBeLessThan(2)
  expect((await page.story()).match(/cut/g)).toHaveLength(1)
  expect(await page.story()).toContain('cut 01 18:00, bill 2')
})
test('PAY-08/S52 PAY-08/S53 a device that was off cuts once, at the first time, and a shift with nothing in it is not cut again', async () => {
  const page = await ready(plan('cut', time(12), time(18)))
  await page.sell(1, at('12:30'))
  expect(await page.shifts.cut(at('08:00', 3))).toEqual({ isCut: true })
  expect(await page.open()).toMatchObject({ openedAt: at('08:00', 3), cut: { at: at('18:00') } })
  expect([await page.shifts.cut(at('19:00', 5)), (await page.open()).due]).toEqual([{ isCut: false }, undefined])
  await page.sell(2, at('19:01', 5))
  expect((await page.open()).due).toEqual({ at: at('12:00', 6), mode: 'cut' })
  await page.sell(3, at('13:00', 6))
  expect(await page.story()).toBe('open, bill 1, cut 01 18:00, bill 2, cut 07 12:00, bill 3')
  expect((await page.view()).uncounted.map((each) => each.cutAt)).toEqual([at('18:00'), at('12:00', 6)])
})
test('PAY-08/S53 a return that the server refused, and a bill of an installation before, are nothing in a shift', async () => {
  const page = await ready()
  const bill = await page.sell(1, at('12:00'))
  await page.shifts.cut(at('18:00'))
  expect(await page.gives(701, at('09:00', 1), new Response('{"code":"changed"}', { status: 409 }))).toMatchObject({ is: 'refused' })
  await page.db.table('numbers').put({ ...here, series: 'A2', seq: 9, period: '2569-12', n: 9 })
  const no = 'RX-2569-12-A2-000009'
  await page.db.table('bills').add({ ...bill, id: uuid(9), no, content: { ...bill.content, no }, series: 'A2', seq: 9, installation: 'before' })
  expect([await page.shifts.cut(at('18:00', 1)), (await page.open()).due]).toEqual([{ isCut: false }, undefined])
})
test('PAY-08/S52 a bill that had to be kept without a shift does not put off the time that is over', async () => {
  const page = await ready()
  await page.sell(1, at('12:00'))
  const { add } = IDBObjectStore.prototype
  const broken = vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(function (this: IDBObjectStore, value, key) { if (this.name === 'shifts') throw new DOMException('', 'UnknownError'); return add.call(this, value, key) })
  expect((await page.sell(2, at('18:05'))).isNoShift).toBe(true)
  broken.mockRestore()
  await page.sell(3, at('18:10'))
  expect(await page.story()).toBe('open, bill 1, bill 2, cut 01 18:00, bill 3')
  // It is something in the shift all the same.
  await page.db.table('bills').update(uuid(3), { isNoShift: true })
  expect((await page.open()).due).toEqual({ at: at('18:00', 1), mode: 'cut' })
})
test.each([['before', false], ['after', true]])('BIL-03/S54 a return whose outcome came after the cut, and %s somebody counted, is of the shift that was cut', async (_when, isCounted) => {
  const page = await ready()
  await page.sell(1, at('12:00'))
  expect(await page.gives(701, at('17:58'), null)).toMatchObject({ is: 'unknown' })
  expect((await page.untold())).toMatchObject([{ over: null }])
  await page.shifts.cut(at('18:00'))
  if (isCounted) await page.does({ kind: 'count', amountSatang: 5000 }, at('18:10'))
  await page.gives(701, at('18:11'), new Response('{"no":"RF-สมมติ-1","amountSatang":1000}'))
  expect(await page.untold()).toMatchObject([{ over: 'cut', cashSatang: 1000, outcome: { is: 'returned' } }])
})
test('PAY-08/S53 a shift that somebody opened is cut with nothing else in it', async () => {
  const page = await ready()
  await page.does({ kind: 'open', amountSatang: 50_000 }, at('09:00'), null)
  expect(await page.shifts.cut(at('18:00'))).toEqual({ isCut: true })
})
test('PAY-08/S54 a time that somebody saved after it was over cuts from the next day on, and the others go on', async () => {
  const page = await ready(plan('cut', time(18, at('19:00'))))
  await page.sell(1, at('12:00'))
  await page.sell(2, at('20:00'))
  expect([await page.story(), (await page.open()).due]).toEqual(['open, bill 1, bill 2', { at: at('18:00', 1), mode: 'cut' }])
  await page.pull(plan('cut', time(17, at('20:30')), time(21)))
  await page.sell(3, at('21:30'))
  expect(await page.story()).toBe('open, bill 1, bill 2, cut 01 21:00, bill 3')
})
test('PAY-08/S55 a clock that was set back cuts nothing before the last thing in the shift, nor the same time twice', async () => {
  const page = await ready()
  await page.sell(1, at('19:00'))
  expect([await page.shifts.cut(at('18:30')), (await page.open()).due?.at]).toEqual([{ isCut: false }, at('18:00', 1)])
  await page.shifts.cut(at('18:00', 1))
  await page.sell(2, at('17:00', 1))
  await page.sell(3, at('18:01', 1))
  expect(await page.story()).toBe('open, bill 1, cut 02 18:00, bill 2, bill 3')
})
test.each([['nothing', null], ['no time', plan('cut')], ['one that nobody can read', { mode: 'cut', times: [{ minute: 'x' }] }], ['only to tell', plan('remind', time(18))]])('PAY-08/S56 PAY-08/S63 PAY-08/S66 a shop that set %s goes on in the same shift', async (what, cutoffs) => {
  const page = await ready(cutoffs)
  await page.sell(1, at('12:00'))
  await page.sell(2, at('18:05'))
  expect([await page.shifts.cut(at('18:06')), await page.story()]).toEqual([{ isCut: false }, 'open, bill 1, bill 2'])
  // It is told until somebody closes the shift, whatever is sold.
  expect((await page.open()).due).toEqual(what === 'only to tell' ? { at: at('18:00'), mode: 'remind' } : undefined)
})
test('PAY-08/S57 with no room for the bill there is no cut either, and both are there the next time', async () => {
  const page = await ready()
  await page.sell(1, at('12:00'))
  const { add } = IDBObjectStore.prototype
  const full = vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(function (this: IDBObjectStore, value, key) { if (this.name === 'bills') throw new DOMException('', 'QuotaExceededError'); return add.call(this, value, key) })
  expect(await page.tries(2, at('18:05'))).toMatchObject({ is: 'failed', because: 'no_room' })
  full.mockRestore()
  expect(await page.story()).toBe('open, bill 1')
  await page.sell(2, at('18:05'))
  expect(await page.story()).toBe('open, bill 1, cut 01 18:00, bill 2')
})
test('PAY-08/S60 the server gets the cut before the bill after it, as test/cases/shift-cut.json has it, with the clock of the device, and the same text again', async () => {
  const page = await ready()
  await page.sell(1, at('12:00'))
  const [heard, clocks]: [string[], unknown[]] = [[], []]
  let isThere = true
  vi.stubGlobal('fetch', async (url: string, { body }: { body: string }) => {
    if (url === '/api/me') return new Response('{}', { status: 401 })
    if (url.startsWith('/api/bills?')) { heard.push(`bill ${Number(new URL(url, 'http://made.up').searchParams.get('event')!.slice(-3))}`); return new Response('{"result":"recorded","billId":1,"checks":0}') }
    const { events, clock } = JSON.parse(body) as { events: string[]; clock: unknown }
    heard.push(...events)
    clocks.push(clock)
    if (!isThere) { isThere = true; throw new TypeError('net') }
    return new Response(JSON.stringify({ results: events.map(() => 'ok') }))
  })
  // Only bills are sent here, so whatever is of a shift went first for one.
  stops.push(keepSending({ opened: opened() }))
  const hears = (what: string) => until(async () => { vi.advanceTimersByTime(1000); await settled(); expect(heard).toContain(what) })
  await hears('bill 1')
  isThere = false
  await page.sell(2, at('18:05'))
  await hears('bill 2')
  const [open, cut] = await page.rows()
  expect(heard).toEqual([open!.text, 'bill 1', cut!.text, cut!.text, 'bill 2'])
  expect(cut!.text.replace(cut!.id, uuid(1)).replace(open!.shiftId, uuid(901)).replace(cut!.shiftId, uuid(902))).toBe(one.text)
  for (const clock of clocks) expect(clock).toMatch(/^\d{4}-.*\+07:00$/)
})
test('PAY-08/S61 PAY-08/S56 a damaged cut is told, stops no bill and cuts nothing more, and what it says is still sent. A page of before lets go of the store', async () => {
  const page = await ready()
  await page.sell(1, at('12:00'))
  await page.sell(2, at('18:05'))
  await page.db.table('shifts').where('id').equals((await page.rows())[1]!.id).modify({ cut: null })
  expect(await page.shifts.now()).toEqual({ is: 'unread' })
  await page.sell(3, at('18:05', 1))
  expect((await page.rows()).map((r) => r.kind)).toEqual(['open', 'cut'])
  expect(await page.shifts.toSend()).toHaveLength(2)
  const old = opened({ versions: versions.slice(0, 13) })
  expect(await old.inOne('r', [old.db.table('shifts')], () => old.db.table('shifts').count())).toMatchObject({ is: 'failed', because: 'newer_page' })
})
