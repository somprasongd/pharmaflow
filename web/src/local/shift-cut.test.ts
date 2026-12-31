// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { settled, until } from '@/ui/testing'
import counted from '../../../test/cases/count-later.json'
import one from '../../../test/cases/shift-cut.json'
import whole from '../../../test/cases/shift-settle.json'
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
const product = (satang: number, i: number) => ({ id: i + 2, fingerprint: 'made-up', tradeName: 'ของสมมติ', nameTh: null, genericName: null, otherNames: [], strengthText: null, dosageForm: null, cannotSellBecause: [], timesSold: null,
  product: { kind: 'household', needsPharmacist: false, namedLikeDrug: false, isInfantFormula: false, legalClass: null, hasIngredient: false },
  units: [{ id: i + 2, name: 'ชิ้น', factor: 1, retiredAt: null, barcodes: [], prices: [{ kind: 'retail', minQty: 1, satang, isTotal: false, isCancelled: false, startsAt: 0 }] }] })
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const set = (cutoffs: unknown, prices: number[]) => ({ ...here, epoch: 'a', position: 5, serverTime: at('08:00'), installation: 'one', deviceAddedAt: 50, products: prices.map(product), productCount: prices.length, lotCount: prices.length, shop: file.bill.shop,
  lots: prices.map((_, i) => ({ id: i + 2, productId: i + 2, expiresOn: '2099-12-31', sellable: 1000, quarantined: 0, toDestroy: 0 })), settings: { drugBulkPrice: true, drugItemDiscount: true, drugBillDiscount: true, needsShift: null, cashRounding: 25, cutoffs } })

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
  const pull = async (cutoffs: unknown, prices = [1210]) => expect(await sale.take(set(cutoffs, prices), (await sale.asking()) as Asked)).toEqual({ is: 'saved' })
  const number = async () => { const me = { shopId: 1, code: 'A' }; expect(await series.take({ ...here, series: 'A', isLast: true }, (await series.asking(me)) as AskedSeries, me)).toMatchObject({ is: 'taken' }) }
  async function tries(n: number, when: number, id = 2, tendered = 5000) {
    const kept = await sale.read(here)
    if (kept.is !== 'ready') throw new Error(kept.is)
    const around = { ...onDay(kept, thaiDay(when)), at: when, person: { id: 3, seesCost: false, ceiling: 0, sellerPinAt: when }, isShiftOpen: null, staff: [], onDuty: [], posts: [], isOnCredit: false }
    return store.sell({ set: kept, code: 'A', around, checked: checkCart(addProduct(newCart(uuid(n), around), around, id, id, 1).cart, around), tendered, others: [] })
  }
  const sell = async (n: number, when: number, ...what: number[]) => { const is = await tries(n, when, ...what); if (is.is !== 'sold') throw new Error(JSON.stringify(is)); return is.bill }
  const view = async (sees = true) => { const is = await shifts.view(sees); if ('is' in is) throw new Error(is.error); return is }
  const open = async () => { const { seen } = await view(); if (seen.is !== 'open') throw new Error(seen.is); return seen.shift }
  const does = async (what: What, when: number, shiftId?: string | null) => shifts.add({ till: here, id: uuid(500 + when % 499), shiftId: shiftId === undefined ? (await open()).id : shiftId, staffId: 3, at: when, what })
  /** Of cash. Until the server says so nobody knows whether that was given, and the same again asks once more. */
  const gives = async (n: number, when: number, satang: number, isKnown: boolean | 'refused') => {
    vi.stubGlobal('fetch', async () => { if (!isKnown) throw new TypeError('net'); return isKnown === 'refused' ? new Response('{"code":"changed"}', { status: 409 }) : new Response(JSON.stringify({ returnId: n, no: `RF-สมมติ-${n}`, amountSatang: satang, at: '2026-12-01T03:15:00Z' })) })
    const asks = { reason: 'สมมติ', isVoid: false, amountSatang: satang, lines: [], payments: [{ method: 'cash' as const, channel: null, amountSatang: satang }] }
    expect(await returnStore(its).giveBack({ till: here, id: uuid(n), billId: n, billNo: null, staffId: 3, at: when, asks })).toMatchObject({ is: isKnown === 'refused' ? isKnown : isKnown ? 'returned' : 'unknown' })
  }
  const rows = async () => (await its.db.table<ShiftRow, string>('shifts').toArray()).toSorted((a, b) => a.seq - b.seq)
  /** What happened, in order: the bills by their numbers, and each cut with the time of the shop. */
  async function story() {
    const bills = await its.db.table<{ id: string; seq: number }, string>('bills').toArray()
    const all = [...bills.map((b) => ({ seq: b.seq, is: `bill ${Number(b.id.slice(-3))}` })), ...(await rows()).map((r) => ({ seq: r.seq, is: r.cut ? `cut ${new Date(r.cut.at + 7 * 3_600_000).toISOString().slice(8, 16).replace('T', ' ')}` : r.kind }))].toSorted((a, b) => a.seq - b.seq)
    expect(all.map((each) => each.seq)).toEqual(all.map((_, i) => i + 1))
    return all.map((each) => each.is).join(', ')
  }
  return { untold: returnStore(its).untold, db: its.db, store, shifts, pull, number, tries, sell, view, open, does, gives, rows, story }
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
test.each([['cash_in', cash], ['cash_out', { ...cash, kind: 'cash_out' }]] as [string, What][])('PAY-08/S47 PAY-08/S59 %s after the time goes into the next shift, though the screen showed the one before', async (kind, what) => {
  const page = await ready()
  await page.sell(1, at('12:00'))
  const before = await page.open()
  expect(await page.does(what, at('18:01'), before.id)).toMatchObject({ is: 'added' })
  expect(await page.story()).toBe(`open, bill 1, cut 01 18:00, ${kind}`)
  const [, , its] = await page.rows()
  expect([its!.shiftId === (await page.open()).id, its!.shiftId === before.id, (await page.open()).floatSatang]).toEqual([true, false, null])
})
test.each(['count', 'close'] as const)('PAY-08/S48 a count (%s) is not kept for either shift once the time is over', async (kind) => {
  const page = await ready()
  await page.sell(1, at('12:00'))
  const before = await page.open()
  expect(await page.does({ kind, amountSatang: 0 }, at('18:01'), before.id)).toEqual({ is: 'refused', because: 'not_open' })
  expect(await page.story()).toBe('open, bill 1, cut 01 18:00')
  expect((await page.open()).cut?.shiftId).toBe(before.id)
  // And one before that time closes it as ever, once the one before is counted (S91).
  const other = await page.open()
  await page.does({ kind: 'settle', amountSatang: 0, isClosing: false }, at('18:09'))
  await page.sell(2, at('18:10'))
  expect(await page.does({ kind, amountSatang: 0 }, at('18:11'), other.id)).toMatchObject({ is: 'added' })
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
  await page.gives(701, at('09:00', 1), 1000, 'refused')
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
test.each([['before', false], ['after', true]])('BIL-03/S54 a return whose outcome came after the cut, and %s somebody counted, is of the shift that was cut, and the next one lacks nothing', async (_when, isCounted) => {
  const page = await ready()
  await page.sell(1, at('12:00'))
  await page.gives(701, at('17:58'), 1000, false)
  expect(await page.untold()).toMatchObject([{ over: null }])
  await page.shifts.cut(at('18:00'))
  if (isCounted) expect(await page.does(settle(5000), at('18:10'))).toMatchObject({ is: 'added' })
  await page.gives(701, at('18:11'), 1000, true)
  expect(await page.untold()).toMatchObject([{ over: 'cut', cashSatang: 1000, outcome: { is: 'returned' } }])
  expect((await page.view()).expectedSatang).toBe(isCounted ? 4000 : null)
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

// Somebody counts the whole drawer once for the shifts that were cut.
const settle = (amountSatang: number, more = {}) => ({ kind: 'settle', amountSatang, isClosing: false, ...more }) as const
const text = (row: ShiftRow | undefined) => JSON.parse(row!.text) as Record<string, unknown>
/** A shift with 500.00 in it at first, one sale, and one after the cut. */
async function waits() {
  const page = await ready()
  await page.does({ kind: 'open', amountSatang: 50_000 }, at('09:00'), null)
  await page.sell(1, at('12:00'))
  const before = await page.open()
  await page.sell(2, at('18:05'))
  return { page, before }
}
interface Step { do: string; satang?: number; rounding?: number; for?: number[]; removed?: number; isClosing?: boolean; isUnknown?: boolean; isStillUnknown?: boolean; isExpectedUnknown?: boolean; isSilent?: boolean }
interface End { float?: number | null; expected?: number | null; counted?: number | null; difference?: number | null; unpaid?: number }
// A device counts for all that wait, so it never does what isServerOnly has.
const cases = (counted.cases as { name: string; float: number | null; steps: Step[]; shifts: End[]; isServerOnly?: boolean }[]).filter((c) => !c.isServerOnly)
test.each(cases)('PAY-08/S70 PAY-08/S96 PAY-08/S97 PAY-08/S98 PAY-08/S103 $name: the device says what the server does', async ({ float, steps, shifts }) => {
  const page = tab()
  const prices = steps.flatMap((s) => (s.do === 'sell' ? [s.satang! - (s.rounding ?? 0)] : []))
  await page.pull(atSix, prices.length ? prices : undefined)
  await page.number()
  let [now, sold, asked, later] = [at('12:00'), 0, 0, 0]
  const unknown: [n: number, satang: number][] = []
  await page.does({ kind: 'open', amountSatang: float }, now, null)
  for (const [i, { do: does, satang = 0, ...more }] of steps.entries()) {
    now += 60_000
    if (does === 'sell') await page.sell(++sold, now, sold + 1, satang)
    else if (does === 'return') { await page.gives(1_700 + ++asked, now, satang, !more.isUnknown); if (more.isUnknown) unknown.push([1_700 + asked, satang]) }
    else if (does === 'in' || does === 'out') await page.does({ kind: `cash_${does}`, amountSatang: satang, reason: 'สมมติ' }, now)
    else if (does === 'count') {
      // No page counts one shift while another waits. What is kept may still have that.
      const floatSatang = satang - (await page.view()).netSatang!
      await page.does({ kind: 'cash_in', amountSatang: satang, reason: 'สมมติ' }, now)
      await page.db.table('shifts').where('id').equals((await page.rows()).at(-1)!.id).modify({ kind: 'count', floatSatang, text: JSON.stringify({ unknownReturns: more.isSilent ? [] : unknown.map(([n]) => uuid(n)) }) })
    }
    else if (does === 'cut') {
      now = at('18:00', Math.ceil((now - at('18:00')) / day))
      expect(await page.shifts.cut(now)).toEqual({ isCut: true })
      // What the device does not know yet of a shift that was cut is in the drawer and in what should be there.
      later = unknown.reduce((sum, [, each]) => sum + each, 0)
    } else {
      const cut = shifts[Math.max(...more.for!) - 1]!
      const { uncounted, netSatang, cutSatang, mark } = await page.view()
      expect([uncounted.length, cutSatang]).toEqual([more.for!.length, cut.expected === null || more.isExpectedUnknown ? null : cut.expected! + later])
      expect(satang - netSatang!).toBe(cut.counted! + later)
      if (cut.expected !== null && !more.isExpectedUnknown) expect(satang - cutSatang! - netSatang!).toBe(cut.difference)
      const what = settle(satang, { isClosing: !!more.isClosing, ...(more.removed && { removedSatang: more.removed }), reason: 'สมมติ' })
      expect(await page.shifts.add({ till: here, id: uuid(900 + i), shiftId: (await page.open()).id, staffId: 3, at: now, what, seesExpected: true, mark })).toMatchObject({ is: 'added' })
      expect(text((await page.rows()).findLast((r) => r.later))['unknownReturns'] ?? []).toHaveLength(unknown.length)
      if (!more.isStillUnknown) for (const [n, amount] of unknown.splice(0)) await page.gives(n, now, amount, true)
    }
  }
  const { seen, uncounted, expectedSatang } = await page.view()
  expect(uncounted).toEqual([])
  const end = shifts.at(-1)!
  if (steps.at(-1)!.isClosing) expect(seen.is).toBe('none')
  else expect([seen, expectedSatang]).toMatchObject([{ is: 'open', shift: { floatSatang: end.float } }, end.expected])
})
test('PAY-08/S91 PAY-08/S92 PAY-08/S93 while a shift waits only the whole drawer is counted, and then all is as ever, or no shift is open and the next bill opens one', async () => {
  const { page, before } = await waits()
  for (const kind of ['count', 'close'] as const) expect(await page.does({ kind, amountSatang: 0 }, at('18:06'))).toEqual({ is: 'refused', because: 'waits' })
  expect(await page.story()).toBe('open, bill 1, cut 01 18:00, bill 2')
  await page.does(settle(52_400), at('18:07'))
  expect(await page.view()).toMatchObject({ uncounted: [], isCounted: true, expectedSatang: 52_400, seen: { is: 'open', shift: { floatSatang: 51_200, cut: { shiftId: before.id } } } })
  expect(await page.does({ kind: 'count', amountSatang: 52_400 }, at('18:08'))).toMatchObject({ is: 'added' })
  await page.shifts.cut(at('18:00', 1))
  await page.sell(3, at('18:01', 1))
  await page.does(settle(53_600, { isClosing: true }), at('18:02', 1))
  expect(await page.view()).toMatchObject({ seen: { is: 'none' }, uncounted: [] })
  await page.sell(4, at('18:03', 1))
  expect([await page.story(), (await page.open()).isByProgram]).toEqual(['open, bill 1, cut 01 18:00, bill 2, count, count, cut 02 18:00, bill 3, close, open, bill 4', true])
})
test('PAY-08/S95 PAY-08/S97 the device tells no sum to whoever may not see it, and what it cannot know is not 0', async () => {
  const { page } = await waits()
  for (const its of [await page.view(false), (await page.does(settle(1, { reason: 'สมมติ' }), at('18:06')), await page.view(false))]) {
    for (const sum of ['netSatang', 'expectedSatang', 'cutSatang', 'returnedSatang']) expect(its).not.toHaveProperty(sum)
    expect(its).toMatchObject({ seen: { shift: { floatSatang: null } } })
  }
  // A bill of the shift that is cut next is gone.
  await page.shifts.cut(at('18:00', 1))
  await page.sell(3, at('18:01', 1))
  await page.db.table('bills').delete(uuid(2))
  expect(await page.view()).toMatchObject({ cutSatang: null, netSatang: 1200 })
  expect(await page.shifts.add({ till: here, id: uuid(990), shiftId: (await page.open()).id, staffId: 3, at: at('18:02', 1), what: settle(9_000), seesExpected: true })).toMatchObject({ is: 'added' })
  expect((await page.open()).floatSatang).toBe(7_800)
})
test('PAY-08/S97 with something gone of one of those that wait nobody knows how much there should be, though it is known what was there at first', async () => {
  const { page } = await waits()
  await page.shifts.cut(at('18:00', 1))
  expect((await page.view()).cutSatang).toBe(52_400)
  await page.db.table('bills').delete(uuid(2))
  expect((await page.view()).cutSatang).toBeNull()
})
test('PAY-08/S94 PAY-08/S99 PAY-08/S100 a sum that nobody saw, one that is off without a reason and one from before another cut are not kept', async () => {
  const { page } = await waits()
  const [{ mark }, { id: shiftId }] = [await page.view(), await page.open()]
  const adds = (when: string, more: object, days = 0) => page.shifts.add({ till: here, id: uuid(990), shiftId, staffId: 3, at: at(when, days), what: settle(52_300), seesExpected: true, ...more })
  expect(await adds('18:06', { mark })).toEqual({ is: 'refused', because: 'wrong' })
  await page.sell(3, at('18:07'))
  expect(await adds('18:08', { mark })).toEqual({ is: 'refused', because: 'changed' })
  expect(await adds('18:01', {}, 1)).toEqual({ is: 'refused', because: 'not_open' })
  const { uncounted } = await page.view()
  expect([await page.story(), uncounted.length]).toEqual(['open, bill 1, cut 01 18:00, bill 2, bill 3, cut 02 18:00', 2])
})
test.each([['settle', true], ['settle', false], ['close', true], ['close', false]] as const)('PAY-08/S71 a return of a shift that was counted, whose outcome comes while somebody counts for %s, is something new (they see the sums: %s), and one that was refused is not', async (kind, seesExpected) => {
  const page = await ready()
  await page.does({ kind: 'open', amountSatang: 50_000 }, at('09:00'), null)
  for (const n of [701, 702]) await page.gives(n, at('12:00'), 1_000, false)
  await page.sell(1, at('18:05'))
  await page.does(settle(52_400), at('18:07'))
  if (kind === 'settle') await page.shifts.cut(at('18:00', 1))
  const [when, { id: shiftId }] = [at('18:08', kind === 'settle' ? 1 : 0), await page.open()]
  const adds = (id: number, { mark, netSatang: net = null, expectedSatang = null }: Awaited<ReturnType<typeof page.view>>) => page.shifts.add({ till: here, id: uuid(id), shiftId, staffId: 3, at: when, seesExpected, mark,
    what: kind === 'settle' ? settle(52_400, { reason: 'สมมติ' }) : { kind, amountSatang: 52_400, reason: 'สมมติ', shownExpectedSatang: seesExpected ? expectedSatang : null, shownCashSatang: seesExpected ? net : null } })
  const before = await page.view(seesExpected)
  await page.gives(702, when, 1_000, 'refused')
  expect((await page.view()).mark).toBe(before.mark)
  await page.gives(701, when, 1_000, true)
  expect(await adds(991, before)).toEqual({ is: 'refused', because: 'changed' })
  expect(await adds(992, await page.view(seesExpected))).toMatchObject({ is: 'added' })
})
test.each([['nobody', null, 51_400], ['nobody (and there is a count during the shift)', null, 51_400, 52_400], ['somebody', 51_200, 51_400], ['somebody (and there is a count during the shift)', 51_200, 51_400, 52_400]] as [string, number | null, number, number?][])('PAY-08/S72 PAY-08/S70 %s said what was in the drawer after a shift was closed with a return that nobody knows about, and the count tells of it', async (_, amountSatang, expected, counts) => {
  const page = await ready()
  await page.does({ kind: 'open', amountSatang: 50_000 }, at('09:00'), null)
  await page.sell(1, at('12:00'))
  await page.gives(701, at('12:01'), 1_000, false)
  await page.does({ kind: 'close', amountSatang: 51_200 }, at('12:02'))
  if (amountSatang) await page.does({ kind: 'open', amountSatang }, at('12:03'), null)
  await page.sell(2, at('12:04'))
  if (counts) await page.does({ kind: 'count', amountSatang: counts }, at('12:05'))
  await page.sell(3, at('18:01')) // after the cut
  expect((await page.view()).cutSatang).toBe(amountSatang || counts ? 52_400 : null)
  await page.does(settle(53_600), at('18:02'))
  expect([text((await page.rows()).at(-1))['unknownReturns'], (await page.view()).expectedSatang]).toEqual([[uuid(701)], 53_600])
  const { mark } = await page.view()
  await page.gives(701, at('18:03'), 1_000, true)
  expect([(await page.view()).expectedSatang, (await page.view()).mark === mark]).toEqual([expected + 1_200, false])
})
test('PAY-08/S75 whatever happens in whatever order, the device says what is in the drawer and what is gone from it, or that it does not know', async () => {
  let [told, toldGone] = [0, 0]
  for (let seed = 1; seed <= 12; seed++) {
    last++
    const [page, story, unknown] = [tab(), [] as string[], [] as number[]]
    await page.pull(atSix)
    await page.number()
    let [random, now, drawer, gone, cuts, isTold, within] = [seed, at('12:00'), 50_000, 0, 0, false, [] as number[]]
    const oneOf = (n: number) => (random = (random * 48_271) % 2_147_483_647) % n // the same ones every time
    for (let n = 1; n <= 30; n++) {
      now += 60_000
      const [{ seen, uncounted }, what] = [await page.view(), oneOf(10)]
      const open = seen.is === 'open' ? seen.shift : null
      const add = async (its: What) => {
        story.push(`${its.kind} ${'amountSatang' in its ? its.amountSatang : ''}`)
        expect(await page.shifts.add({ till: here, id: uuid(9_000 + n), shiftId: open?.id ?? null, staffId: 3, at: now, what: its }), story.join(', ')).toMatchObject({ is: 'added' })
      }
      if (seed % 3 === 0 && isTold && !gone) { drawer -= 70; gone += 70; story.push('70 gone') }
      if (unknown.length && !oneOf(4)) {
        const [id, isGiven] = [unknown.shift()!, oneOf(3) > 0]
        await page.gives(id, now, 1_000, isGiven || 'refused')
        if (isGiven) drawer -= 1_000
        if (isGiven && within.includes(id)) gone += 1_000
        story.push(`${id} ${isGiven ? 'given' : 'refused'}`)
      } else if (what < 3) {
        unknown.push(2_000 + n)
        await page.gives(2_000 + n, now, 1_000, false)
        story.push(`return ${2_000 + n}`)
      } else if (!open && what < 6) {
        // Whoever says it while the money of a return is there still has it in that, until the next count that tells the float (BIL-03/S54).
        await add({ kind: 'open', amountSatang: drawer })
        ;[gone, within] = [0, [...unknown]]
      } else if (!open || what < 5) {
        await page.sell(n, now)
        drawer += 1_200
        story.push('sale')
      } else if (what === 5) {
        const kind = oneOf(2) ? 'cash_in' : 'cash_out'
        await add({ kind, amountSatang: 500, reason: 'สมมติ' })
        drawer += kind === 'cash_in' ? 500 : -500
      } else if (what < 8) {
        now = at('18:00', cuts++)
        story.push(JSON.stringify(await page.shifts.cut(now))) // not one with nothing in it
      } else {
        const isClosing = !oneOf(3)
        await add(uncounted.length ? settle(drawer, { isClosing }) : { kind: isClosing ? 'close' : 'count', amountSatang: drawer })
        if (uncounted.length || open.floatSatang === null) [gone, within] = [0, []]
      }
      const { seen: then, uncounted: waiting, cutSatang, netSatang, expectedSatang } = await page.view()
      const should = then.is !== 'open' ? null : waiting.length ? (cutSatang == null || netSatang == null ? null : cutSatang + netSatang) : expectedSatang ?? null
      isTold = should !== null
      if (should === null) continue
      expect(should - drawer, `${seed}: ${story.join(', ')}`).toBe(gone)
      told++
      if (gone) toldGone++
    }
  }
  expect([told > 100, toldGone > 20], `${told} ${toldGone}`).toEqual([true, true])
})
test('PAY-08/S101 two tabs at once, and a second press, count once', async () => {
  const [{ page }, other] = [await waits(), tab()]
  const [{ mark }, { id: shiftId }] = [await page.view(), await page.open()]
  const add = (its: ReturnType<typeof tab>, id: number) => its.shifts.add({ till: here, id: uuid(id), shiftId, staffId: 3, at: at('18:06'), what: settle(52_400), seesExpected: true, mark })
  const all = await Promise.all([add(page, 991), add(other, 992)])
  expect(all.map((is) => is.is).toSorted()).toEqual(['added', 'refused'])
  const id = all[0].is === 'added' ? 991 : 992
  expect(await add(page, id)).toEqual({ is: 'added', shiftId })
  expect(await page.does(settle(52_400), at('18:07'))).toEqual({ is: 'refused', because: 'not_open' })
  expect(await page.story()).toBe('open, bill 1, cut 01 18:00, bill 2, count')
})
test('PAY-08/S102 PAY-08/S103 PAY-08/S104 without a server the count waits after the cut, as test/cases/shift-settle.json has it, with every return that nobody knows about, and the same text again', async () => {
  const { page, before } = await waits()
  await page.gives(701, at('18:06'), 1_000, false)
  const what = settle(52_300, { pieces: [{ valueSatang: 50_000, qty: 1 }, { valueSatang: 100, qty: 23 }], reason: 'สมมติ', removedSatang: 2_000 })
  await page.does(what, at('18:07'))
  const [open, cut, , sent] = await page.rows()
  const all = await page.shifts.toSend()
  expect('is' in all ? [] : all.map((r) => r.text)).toEqual([open!.text, cut!.text, sent!.text])
  expect(sent!.text.replace(sent!.id, uuid(2)).replace('"staffId":3', '"staffId":1').replace(cut!.shiftId, uuid(902)).replace(before.id, uuid(901))).toBe(whole.text)
  // What was taken out is so once, and is told without the reason.
  expect(await page.view(false)).toMatchObject({ moved: [{ kind: 'cash_out', amountSatang: 2_000, reason: 'นำออกตอนนับเงินทั้งลิ้นชัก' }] })
  expect((await page.view()).expectedSatang).toBe(50_300)
  // Those of shifts that were counted before, and that still nobody knows about, are in the drawer of the next counts too.
  const returns = [[701, 1_000], [702, 500], [703, 200]] as const
  for (const days of [1, 2]) {
    await page.shifts.cut(at('18:00', days))
    await page.gives(...[returns[days]![0], at('18:01', days), returns[days]![1]] as const, false)
    await page.does(settle(50_300), at('18:02', days))
    expect(text((await page.rows()).at(-1))).toMatchObject({ settles: [expect.any(String)], unknownReturns: returns.slice(0, days + 1).map(([n]) => uuid(n)) })
  }
  expect((await page.open()).floatSatang).toBe(50_300)
  // The last one is of this shift, so it is in its sum and not in what was there at first.
  for (const [n, satang] of returns) await page.gives(n, at('18:03', 2), satang, true)
  expect([(await page.open()).floatSatang, (await page.view()).expectedSatang]).toEqual([48_800, 48_600])
})
