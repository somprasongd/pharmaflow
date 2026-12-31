// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import type { BillReturnedPayment, BillReturnLine } from '@/api/api.gen.schemas'
import { settled, until } from '@/ui/testing'
import form from '../../../test/cases/offline-return.json'
import money from '../../../test/cases/return-cash.json'
import ofLots from '../../../test/cases/return-lots.json'
import pins from '../../../test/cases/sealed-pin.json'
import { billStore } from './bill-store'
import type { KeptBill } from './bill'
import { keepSending, rest } from './bill-send'
import { addProduct, newCart } from './cart'
import { checkCart } from './cart-check'
import { keepSendingReturns, keepSendingShifts, sendLast } from './event-send'
import { returnHereStore, type ReturnableHere, type ToReturnHere } from './return-here'
import { returnStore } from './return-store'
import { onDay } from './sale-data'
import { saleStore, type Asked } from './sale-store'
import { seriesStore, type AskedSeries } from './series-store'
import type { ShiftRow } from './shift'
import { shiftStore } from './shift-store'
import { openStore, versions } from './store'
import { unlockStore } from './unlock-store'

// Every name and number is made up. Product 1 is a drug and product 2 is none. One piece costs 10.00.
const [noon, day] = [Date.parse('2026-12-01T10:15:00+07:00'), 86_400_000]
const here = { shopId: 1, deviceId: 7 }
const product = (id: number, kind: string) => ({ id, fingerprint: 'made-up', tradeName: `ของสมมติ ${id}`, nameTh: null, genericName: null, otherNames: [], strengthText: null, dosageForm: null, cannotSellBecause: [], timesSold: null,
  product: { kind, needsPharmacist: false, namedLikeDrug: false, isInfantFormula: false, legalClass: null, hasIngredient: false },
  units: [{ id, name: 'ชิ้น', factor: 1, retiredAt: null, barcodes: [], prices: [{ kind: 'retail', minQty: 1, satang: 1000, isTotal: false, isCancelled: false, startsAt: 0 }] }] })
const shop = (JSON.parse(readFileSync(join(import.meta.dirname, '../../../test/cases/sent-bill.json'), 'utf8')) as { bill: { shop: object } }).bill.shop
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const lot = (id: number, productId: number, more = {}) => ({ id, productId, expiresOn: '2099-12-31' as string | null, sellable: 1000, quarantined: 0, toDestroy: 0, ...more })
const settings = { drugBulkPrice: true, drugItemDiscount: true, drugBillDiscount: true, needsShift: null, cashRounding: 25 as number | undefined }
const set = (more = {}) => ({ ...here, epoch: 'a', position: 5, serverTime: noon, installation: 'one', deviceAddedAt: 50, products: [product(1, 'drug'), product(2, 'household')], productCount: 2, lotCount: 3, shop, lots: [lot(1, 1), lot(2, 2), lot(3, 2)], settings, ...more })
/** 3 is a pharmacist, 4 may give money back, and 5 may not. */
const people = [[3, ['refund', 'dispense-controlled']], [4, ['refund']], [5, []]] as const

let [last, stops] = [0, [] as (() => void)[]]
/** Which addresses the server heard, and the returns that it got, each request with its texts. says: null is that nothing comes. */
let [heard, bodies]: [string[], string[][]] = [[], []]
/** The number of each bill and return, as the server got them. */
let order: number[] = []
let says: (path: string, texts: string[]) => unknown[] | Response | null
const away = (path: string, texts: string[]) => (path === '/api/me' ? null : texts.map(() => 'ok'))
beforeEach(() => {
  last++
  ;[heard, bodies, says, order] = [[], [], away, []]
  vi.stubGlobal('fetch', async (url: string, { body }: { body?: unknown }) => {
    const [path, sent] = [url.split('?')[0]!, JSON.parse(typeof body === 'string' ? body : '{}') as { returns?: string[]; events?: string[] }]
    heard.push(path)
    order.push(...(path === '/api/bills' ? [Number(new URLSearchParams(url.split('?')[1]).get('seq'))] : (sent.returns ?? []).map((text) => (JSON.parse(text) as typeof form).seq)))
    if (sent.returns) bodies.push(sent.returns)
    const its = says(path, sent.returns ?? sent.events ?? [])
    if (!its) throw new TypeError('net')
    return its instanceof Response ? its : new Response(JSON.stringify({ results: its }))
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
})
afterEach(() => { for (const stop of stops.splice(0)) stop(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })
const pass = async (ms: number) => { vi.advanceTimersByTime(ms); await settled() }
const opened = () => { const its = openStore({ name: `h${last}` }); stops.push(() => its.db.close()); return its }
const start = (keep = keepSendingReturns) => stops.push(keep({ opened: openStore({ name: `h${last}` }) }))

const anybody = { staffId: 4, salesScope: 'all' } as const
type Line = { net: number; qty: number; off?: number | null; product?: number; picked?: { lot: number; qty: number }[] | null }
function tab() {
  const its = opened()
  const [sale, store, series, shifts, unlock, returns, online] = [saleStore(its), billStore(its), seriesStore(its), shiftStore(its), unlockStore(its), returnHereStore(its), returnStore(its)]
  const [bills, rows] = [its.db.table<KeptBill, string>('bills'), its.db.table<ShiftRow, string>('shifts')]
  const pull = async (more = {}) => expect(await sale.take(set(more), (await sale.asking()) as Asked)).toEqual({ is: 'saved' })
  const number = async () => { const me = { shopId: 1, code: 'A' }; expect(await series.take({ ...here, series: 'A', isLast: true }, (await series.asking(me)) as AskedSeries, me)).toMatchObject({ is: 'taken' }) }
  const staff = async (salesScope: object = { salesScope: 'all' }) => {
    const { salt, value } = pins.checks.find((c) => c.fits)!
    const all = people.map(([id, rights]) => ({ id, name: `คนสมมติ ${id}`, roles: [{ role: 'assistant', validUntil: null }], rights: rights.map((right) => ({ right, validUntil: null })), idleSeconds: 120, pinCheck: { salt, value }, ...salesScope }))
    await unlock.askAnew()
    expect(await unlock.take({ deviceId: 7, issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + day).toISOString(), key: pins.key, people: all }, (await unlock.asking()) as Parameters<typeof unlock.take>[1])).toBe('kept')
  }
  /** What a bill says of its goods and its money may be put in place of what was sold. */
  async function sell(n: number, lines?: Line[], paid = lines?.reduce((sum, l) => sum + l.net, 0) ?? 0) {
    const kept = await sale.read(here)
    if (kept.is !== 'ready') throw new Error(kept.is)
    const around = { ...onDay(kept, '2026-12-01'), at: noon + n, person: { id: 3, seesCost: false, ceiling: 0, sellerPinAt: noon }, isShiftOpen: null, staff: [], onDuty: [], posts: [], isOnCredit: false }
    const is = await store.sell({ set: kept, code: 'A', around, checked: checkCart(addProduct(newCart(uuid(n), around), around, 2, 2, 2).cart, around), tendered: 5000, others: [] })
    if (is.is !== 'sold') throw new Error(JSON.stringify(is))
    if (lines) {
      const [one, total] = [is.bill.content.lines[0]!, lines.reduce((sum, l) => sum + l.net, 0)]
      const content = { ...is.bill.content, total, rounding: paid - total, payments: [{ ...is.bill.content.payments![0]!, amount: paid }],
        lines: lines.map(({ net, qty, off = 0, product: id = 2, picked = [{ lot: 2, qty }] }) => ({ ...one, product: id, total: net + (off ?? 0), discount: off, qty, picked })) }
      await bills.update(uuid(n), { content })
    }
    return is.bill
  }
  const view = async () => { const is = await shifts.view(true); if ('is' in is) throw new Error(is.error); return is }
  const look = async (n: number) => { const is = await returns.look(uuid(n), noon, anybody); if ('is' in is) throw new Error(JSON.stringify(is)); return is }
  const mark = (n: number, state: 'sent' | 'settled' = 'sent', at = noon, serverId?: number) => store.mark(here, uuid(n), state, at, { serverId })
  return { db: its.db, bills, rows, pull, number, staff, sell, view, look, mark, returns, online, shifts, row: async (n: number) => (await rows.get(uuid(n)))! }
}
async function ready() { const page = tab(); await page.pull(); await page.number(); await page.staff(); return page }
const typed = 'เหตุผลที่พิมพ์'
const cash = (amountSatang: number): BillReturnedPayment[] => (amountSatang ? [{ method: 'cash', channel: null, amountSatang }] : [])
const some = (qty: number, more: Partial<BillReturnLine> = {}): BillReturnLine => ({ line: 1, lotId: null, qty, condition: 'unchecked', ...more })
/** One piece of bill 1 for 10.00 in cash. n: its id. */
const back = (n: number, { asks, ...more }: Partial<Omit<ToReturnHere, 'asks'>> & { asks?: Partial<ToReturnHere['asks']> } = {}): ToReturnHere => {
  const amountSatang = asks?.amountSatang ?? 1000
  return { till: here, id: uuid(n), bill: uuid(1), staffId: 4, at: noon + n, isOpen: () => true, ...more, asks: { reason: typed, isVoid: false, amountSatang, lines: [some(1)], payments: cash(amountSatang), ...asks } }
}
const no = (because: string, more = {}) => ({ is: 'refused', because, ...more })
const yes = (amountSatang = 1000, isAgain = false) => ({ is: 'returned', amountSatang, isAgain })
const left = (its: ReturnableHere) => its.lines.map((l) => l.leftQty)

test('BIL-03/S97 what is left of each line of a bill of this device, its net and its lots', async () => {
  const page = await ready()
  await page.sell(1, [{ net: 1900, off: 100, qty: 3, picked: [{ lot: 2, qty: 1 }, { lot: 3, qty: 2 }] }, { net: 500, off: null, qty: 1, product: 1, picked: [{ lot: 1, qty: 1 }] }], 2400)
  expect(await page.look(1)).toMatchObject({ paidSatang: 2400, cashStepSatang: 25, returns: [], lines: [
    { line: 1, qtyBase: 3, netSatang: 1900, leftQty: 3, lots: [{ lotId: 2, soldQty: 1, leftQty: 1, maySell: 'yes' }, { lotId: 3, soldQty: 2, leftQty: 2, maySell: 'yes' }] }, { line: 2, netSatang: 500, leftQty: 1, lots: [{ lotId: 1, maySell: 'pharmacist' }] }] })
})
test.each<[string, Partial<KeptBill>]>([['another device', { deviceId: 8 }], ['another installation', { installation: 'two' }], ['another database', { epoch: 'b' }], ['something else on the server', { state: 'stuck', why: 'other' }], ['nothing that can be read', { no: 'สมมติ' }]])('BIL-03/S97 a bill of %s needs the server', async (_what, more) => {
  const page = await ready()
  await page.sell(1)
  await page.bills.update(uuid(1), more)
  expect([await page.returns.giveBack(back(20)), await page.returns.giveBack(back(21, { bill: uuid(9) })), await page.rows.count()]).toEqual([no('needs_server'), no('needs_server'), 1])
})
test.each<[string, object]>([['does not add up', { total: 2100 }], ['was paid otherwise', { rounding: 1 }], ['does not say a price', { lines: null }]])('BIL-03/S97 of a bill that %s nobody can tell the money', async (_what, more) => {
  const page = await ready()
  const { content } = await page.sell(1)
  await page.bills.update(uuid(1), { content: { ...content, ...more, lines: 'lines' in more ? content.lines.map((l) => ({ ...l, total: null })) : content.lines } })
  expect(await page.returns.giveBack(back(20))).toEqual(no('amount_unknown'))
})
test('BIL-03/S98 while the server answers, also that nobody is here, it is the one to ask. When it fails it is away', async () => {
  const page = await ready()
  await page.sell(1)
  for (const status of [200, 401]) { says = () => new Response('{"code":"locked"}', { status }); expect(await page.returns.giveBack(back(20))).toEqual(no('server_there')) }
  says = () => new Response('{"code":"internal"}', { status: 500 })
  expect(await page.returns.giveBack(back(20))).toEqual(yes())
})

test.each(money.cases)('BIL-03/S99 as on the server: $name', async ({ paid, step, lines, returns }) => {
  const page = await ready()
  await page.pull({ settings: { ...settings, cashRounding: step === 25 ? 0 : step } })
  await page.sell(1, lines.map(([net, qty]) => ({ net: net!, qty: qty! })), paid)
  let sum = 0
  for (const [i, { line, qty, other, amount, cash: inCash }] of returns.entries()) {
    const of = (n: number) => { const others = other ? [{ method: 'transfer' as const, channel: 'ช่องทางสมมติ', amountSatang: other }] : []; return back(20 + i, { asks: { amountSatang: other + n, lines: [some(qty, { line })], payments: [...others, ...cash(n)] } }) }
    expect(await page.returns.giveBack(of(inCash + 1))).toEqual(no('amount_changed', { amountSatang: amount }))
    if (inCash > 1) expect(await page.returns.giveBack(of(inCash - 1))).toEqual(no('amount_changed', { amountSatang: amount }))
    expect(await page.returns.giveBack(of(inCash))).toEqual(yes(other + inCash))
    sum += other + inCash
  }
  if (returns.length > 1) expect(sum).toBe(paid)
})
test('BIL-03/S99 ways that do not make the amount are refused', async () => {
  const page = await ready()
  await page.sell(1)
  expect(await page.returns.giveBack(back(20, { asks: { payments: cash(900) } }))).toEqual(no('wrong'))
})
test('BIL-03/S100 what this device gave back is not there any more, sent or not', async () => {
  const page = await ready()
  await page.sell(1)
  await page.mark(1)
  await page.returns.giveBack(back(20))
  expect(left(await page.look(1))).toEqual([1])
  await page.rows.update(uuid(20), { sentTo: 'a' })
  expect(await page.returns.giveBack(back(21, { asks: { amountSatang: 2000, lines: [some(2)] } }))).toEqual(no('too_many', { line: 1 }))
  expect(await page.returns.giveBack(back(21))).toEqual(yes())
  expect(left(await page.look(1))).toEqual([0])
})
test('BIL-03/S100 a bill that came back with the server needs it, one that nobody knows is looked at first, and the server is not asked before it has all', async () => {
  const page = await ready()
  for (const n of [1, 2, 3]) { await page.sell(n); await page.mark(n, 'sent', noon, 70 + n) }
  const asks = (n: number, billId: number) => online(page, n, billId, billId - 70)
  says = () => new Response(JSON.stringify({ no: 'RF-RX-2569-12-A-000001-1', amountSatang: 1000 }))
  expect(await asks(30, 71)).toMatchObject({ is: 'returned' })
  says = () => null
  expect(await asks(31, 72)).toMatchObject({ is: 'unknown' })
  const giving = (n: number) => page.returns.giveBack(back(20 + n, { bill: uuid(n) }))
  expect([await giving(1), await giving(2), await giving(3)]).toEqual([no('needs_server'), no('look_first'), yes()])
  expect(await asks(32, 73)).toEqual({ is: 'refused', because: { code: 'still_sending' } })
  await page.rows.update(uuid(23), { sentTo: 'a' })
  expect(await asks(32, 73)).toMatchObject({ is: 'unknown' })
})
test('BIL-03/S111 BIL-03/S114 BIL-03/S115 the list has the bills of this device, the last one first, with what it gave back of each, with the server or without', async () => {
  const page = await ready()
  for (const n of [1, 2, 3]) await page.sell(n)
  await page.mark(1, 'sent', noon, 71)
  await page.bills.add({ ...(await page.bills.get(uuid(3)))!, id: uuid(9), deviceId: 8 })
  says = () => new Response(JSON.stringify({ no: 'RF-RX-2569-12-A-000001-1', amountSatang: 1000 }))
  expect(await page.online.giveBack({ till: here, id: uuid(30), billId: 71, billNo: 'RX-2569-12-A-000001', staffId: 4, at: noon, asks: { reason: typed, amountSatang: 1000, isVoid: false, lines: [some(1)], payments: cash(1000) } })).toMatchObject({ is: 'returned' })
  says = () => null
  for (const n of [31, 32]) expect(await page.returns.giveBack(back(n, { bill: uuid(2) }))).toEqual(yes())
  await page.rows.update(uuid(31), { sentTo: 'a' })
  const list = await page.returns.list(here, anybody)
  expect('is' in list || list.bills.map((b) => [b.bill.id, b.returnedSatang])).toEqual([[uuid(3), null], [uuid(2), 2000], [uuid(1), 1000]])
  expect((await page.look(2)).returns.map((r) => [r.isSent, r.payments])).toEqual([[true, cash(1000)], [false, cash(1000)]])
  expect([await page.returns.isKept(uuid(31)), await page.returns.isKept(uuid(33))]).toEqual([true, false])
  // Its number is only of the server that is there now.
  for (const [n, more] of [[2, { epoch: 'b', serverId: 72 }], [3, { state: 'again', serverId: 73 }]] as const) await page.bills.update(uuid(n), more)
  const now = await page.returns.list(here, anybody)
  expect('is' in now || now.bills.map((b) => b.serverId)).toEqual([undefined, undefined, 71])
})
test.each([['their own', { salesScope: 'own' }], ['nobody knows whose', {}]] as const)('BIL-03/S126 BIL-03/S127 BIL-03/S128 who sees %s bills gets those that they sold, and any other one is as one that is not here', async (_what, scope) => {
  const page = await ready()
  await page.staff(scope)
  for (const n of [1, 2, 3]) await page.sell(n) // all by 3
  const { content, ...bill } = (await page.bills.get(uuid(3)))!
  await page.bills.put({ ...bill, content: { ...content, seller: undefined } } as unknown as KeptBill)
  const seen = async (staffId: number) => { const list = await page.returns.list(here, { staffId, ...scope }); return 'is' in list ? list : list.bills.map((b) => b.bill.id) }
  expect([await seen(3), await seen(4)]).toEqual([[uuid(2), uuid(1)], []])
  for (const id of [1, 3, 9]) expect([await page.returns.look(uuid(id), noon, { staffId: 4, ...scope }), await page.returns.giveBack(back(20, { bill: uuid(id) }))]).toEqual([no('needs_server'), no('needs_server')])
  expect([await page.row(20), await page.returns.giveBack(back(20, { staffId: 3 }))]).toEqual([undefined, yes()])
})
/** Asks the server for one piece of bill n, which it calls billId. */
const online = (page: ReturnType<typeof tab>, n: number, billId: number, bill: number, more = {}) => page.online.giveBack({ till: here, id: uuid(n), billId, billNo: `RX-2569-12-A-00000${bill}`, staffId: 4, at: noon, asks: { reason: typed, amountSatang: 1000, isVoid: false, lines: [some(1)], payments: cash(1000) }, ...more })
test.each<[string, Partial<KeptBill>]>([['its answer was lost', { state: 'waiting' }], ['the server was restored', { state: 'again', serverId: 71 }], ['it is stuck', { state: 'stuck', why: 'not_kept' }]])('BIL-03/S100 a bill is known by its number in both ways when %s, and no other one waits', async (_what, more) => {
  const page = await ready()
  for (const n of [1, 2, 3]) await page.sell(n)
  await page.bills.update(uuid(1), more)
  expect(await page.returns.giveBack(back(20))).toEqual(yes())
  says = () => null
  expect([await online(page, 30, 80, 1), await online(page, 31, 71, 2)]).toMatchObject([{ because: { code: 'still_sending' } }, { is: 'unknown' }])
  await page.bills.update(uuid(2), more)
  expect([await page.returns.giveBack(back(21, { bill: uuid(2) })), await page.returns.giveBack(back(22, { bill: uuid(3) })), await online(page, 32, 82, 2)]).toEqual([no('look_first'), yes(), { is: 'refused', because: { code: 'look_first' } }])
  await page.rows.where('id').equals(uuid(31)).modify((r) => { delete r.back!.billNo }) // of before
  expect(await page.returns.giveBack(back(23))).toEqual(no('look_first'))
})
test('BIL-03/S100 one that the server only keeps for people is told as that, and who looked may go on', async () => {
  const page = await given(2)
  await page.mark(1)
  await page.mark(2)
  says = (path, texts) => (path === '/api/me' ? null : texts.map((text) => (text.includes(uuid(21)) ? 'kept' : 'ok')))
  start()
  await until(async () => expect([(await page.row(21)).sentTo, (await page.row(22)).sentTo]).toEqual(['a', 'a']))
  says = () => null
  expect([await online(page, 30, 71, 1), await online(page, 31, 72, 2), await online(page, 30, 71, 1, { isLooked: true })]).toMatchObject([{ because: { code: 'waits_for_people' } }, { is: 'unknown' }, { is: 'unknown' }])
})
test('BIL-03/S101 it is here with its number, says what the server reads, and the next bill has the number after it', async () => {
  const page = await ready()
  const sold = await page.sell(1)
  expect(await page.returns.giveBack(back(20, { asks: { reason: ` ${typed} ` } }))).toEqual(yes())
  const row = await page.row(20)
  const text = JSON.parse(row.text) as typeof form
  expect(text).toEqual({ eventId: uuid(20), billEventId: uuid(1), billNo: sold.no, series: 'A', seq: 3, at: '2026-12-01T10:15:00.020+07:00', staffId: 4, epoch: 'a', setAt: new Date(noon).toISOString(), reason: typed, amountSatang: 1000, isVoid: false,
    lines: [{ line: 1, lotId: 2, qty: 1, condition: 'unchecked' }], payments: cash(1000) })
  for (const [its, as] of [[text, form], [text.lines[0], form.lines[0]], [text.payments[0], form.payments[0]]] as const) expect(Object.keys(its!)).toEqual(Object.keys(as!))
  expect(await page.bills.get(uuid(1))).toEqual(sold)
  expect(await page.sell(2)).toMatchObject({ seq: 4, no: 'RX-2569-12-A-000002' })
})
test('BIL-03/S102 pressed twice, in two tabs or after the page was closed it is there once, and with something else it is refused', async () => {
  const [page, other] = [await ready(), tab()]
  await page.sell(1)
  const both = await Promise.all([page.returns.giveBack(back(20)), other.returns.giveBack(back(20)), page.returns.giveBack(back(20))])
  expect(both.map((is) => 'isAgain' in is && is.isAgain).toSorted()).toEqual([false, true, true])
  page.db.close()
  says = () => []
  expect(await tab().returns.giveBack(back(20))).toEqual(yes(1000, true))
  for (const more of [{ bill: uuid(2) }, { asks: { amountSatang: 1025 } }, { asks: { lines: [some(2)] } }, { asks: { isVoid: true } }, { asks: { payments: [{ method: 'transfer' as const, channel: null, amountSatang: 1000 }] } }, { asks: { lines: [some(1, { condition: 'unsellable' })] } }])
    expect(await other.returns.giveBack(back(20, more))).toEqual(no('other', { was: { amountSatang: 1000, cashSatang: 1000, lines: [some(1, { lotId: 2 })] } }))
  expect([await other.rows.count(), left(await other.look(1)), (await other.view()).netSatang]).toEqual([2, [1], 1000])
})
test('BIL-03/S103 what cannot be kept is not told as given back, leaves nothing, and uses no number', async () => {
  const page = await ready()
  await page.sell(1)
  const [before, real] = [await page.view(), IDBObjectStore.prototype.put]
  // The number is what is kept last.
  const broken = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value, key) { if (this.name === 'numbers') throw new DOMException('', 'QuotaExceededError'); return real.call(this, value, key) })
  expect(await page.returns.giveBack(back(20))).toMatchObject({ is: 'failed', because: 'no_room' })
  broken.mockRestore()
  expect([await page.view(), await page.row(20)]).toEqual([before, undefined])
  expect(await page.sell(2)).toMatchObject({ seq: 3 })
})
test('BIL-03/S103 nothing is kept while the screen is locked, for another till, by who may not, without what they may do, or without a series', async () => {
  const page = await ready()
  await page.sell(1)
  const is = (more: Partial<ToReturnHere>) => page.returns.giveBack(back(20, more))
  expect([await is({ isOpen: () => false }), await is({ till: { shopId: 1, deviceId: 8 } }), await is({ staffId: 5 }), await is({ staffId: 9 })]).toEqual([no('locked'), no('other_till'), no('no_right'), no('no_right')])
  await page.db.table('series').clear()
  expect(await is({})).toEqual(no('number_unknown'))
  await page.db.table('unlock').clear()
  expect([await is({}), await page.rows.count()]).toEqual([no('no_right'), 1])
})
test('BIL-03/S104 only its cash leaves the shift that is open, at once, and nobody waits for an answer', async () => {
  const page = await ready()
  await page.sell(1)
  await page.returns.giveBack(back(20, { asks: { payments: [...cash(400), { method: 'transfer', channel: null, amountSatang: 600 }] } }))
  expect(await page.view()).toMatchObject({ netSatang: 1600, returnedSatang: 400, unknownReturns: 0 })
})
test('BIL-03/S104 without a shift one is opened just before it, as by a bill', async () => {
  const page = await ready()
  await page.sell(1)
  const { seen } = await page.view()
  await page.shifts.add({ till: here, id: uuid(10), shiftId: seen.is === 'open' ? seen.shift.id : '', staffId: 3, at: noon + 10, what: { kind: 'close', amountSatang: 2000 } })
  expect(await page.returns.giveBack(back(20))).toEqual(yes())
  expect(await page.view()).toMatchObject({ seen: { is: 'open', shift: { isByProgram: true, staffId: 4 } }, netSatang: -1000 })
  expect((await page.rows.toArray()).toSorted((a, b) => a.seq - b.seq).map((r) => [r.seq, r.kind])).toEqual([[1, 'open'], [3, 'close'], [4, 'open'], [5, 'return']])
  expect(await page.sell(2)).toMatchObject({ seq: 6 })
})
test.each<[string, number, object | null, number, boolean]>([
  ['no drug, by anybody', 2, {}, 4, true], ['a drug, by a pharmacist', 1, {}, 3, true], ['a drug, by somebody else', 1, {}, 4, false], ['no expiry known', 2, { expiresOn: null }, 4, true], ['the last day', 2, { expiresOn: '2026-12-01' }, 4, true],
  ['expired', 2, { expiresOn: '2026-11-30' }, 3, false], ['some in quarantine', 2, { quarantined: 1 }, 3, false], ['some to destroy', 2, { toDestroy: 1 }, 3, false], ['a lot that is not here', 2, null, 3, false], ['a kind that nobody knows', 9, {}, 4, false],
])('BIL-03/S105 may it be sold again: %s', async (_what, id, more, staffId, may) => {
  const page = await ready()
  await page.sell(1, [{ net: 2000, qty: 2, product: id }])
  if (more) await page.db.table('lots').update(2, more)
  else await page.db.table('lots').delete(2)
  const is = (n: number, condition: BillReturnLine['condition']) => page.returns.giveBack(back(n, { staffId, asks: { lines: [some(1, { condition })] } }))
  expect(await is(20, 'sellable')).toEqual(may ? yes() : no('may_not_sell', { line: 1 }))
  expect(await is(21, 'unchecked')).toEqual(yes())
})
test('BIL-03/S106 of more lots than one it says which, no more than was sold of it, or that nobody knows', async () => {
  const page = await ready()
  await page.sell(1, [{ net: 5000, qty: 5, picked: [{ lot: 2, qty: 2 }, { lot: 3, qty: 3 }] }])
  const is = (n: number, ...lines: BillReturnLine[]) => page.returns.giveBack(back(n, { asks: { amountSatang: 1000 * lines.reduce((sum, l) => sum + l.qty, 0), lines } }))
  expect([await is(20, some(3, { lotId: 2 })), await is(20, some(1, { lotId: 9 })), await is(20, some(1, { condition: 'sellable' }))]).toEqual([no('too_many', { line: 1 }), no('wrong', { line: 1 }), no('may_not_sell', { line: 1 })])
  expect(await is(20, some(1, { lotId: 2 }), some(1))).toEqual(yes(2000))
  expect((JSON.parse((await page.row(20)).text) as typeof form).lines.map((l) => l.lotId)).toEqual([2, null])
  expect(await is(21, some(2, { lotId: 2 }))).toEqual(no('too_many', { line: 1 }))
  expect(await is(21, some(4))).toEqual(no('too_many', { line: 1 }))
  expect(await is(21, some(3, { lotId: 3 }))).toEqual(yes(3000))
})
test.each(ofLots.cases)('BIL-03/S106 as on the server: $name', async ({ sold, returns }) => {
  const page = await ready()
  await page.sell(1, [{ net: 5000, qty: sold[0]! + sold[1]!, picked: [{ lot: 3, qty: sold[1]! }, { lot: 2, qty: sold[0]! }] }], 5000)
  for (const [i, { lines, left: want }] of returns.entries()) {
    const now = (await page.look(1)).lines[0]!.lots.map((l) => l.leftQty)
    expect(await page.returns.giveBack(back(20 + i, { asks: { lines: [some(now[1]! + 1, { lotId: 2 })] } }))).toEqual(no('too_many', { line: 1 }))
    const [its, all] = [lines.map(([of, qty]) => some(qty!, { lotId: of === null ? null : of! + 2 })), lines.reduce((sum, [, qty]) => sum + qty!, 0)]
    const amountSatang = (5000 * all) / (sold[0]! + sold[1]!)
    expect(await page.returns.giveBack(back(20 + i, { asks: { amountSatang, lines: its.toReversed() } }))).toEqual(yes(amountSatang))
    expect(await page.returns.giveBack(back(20 + i, { asks: { amountSatang, lines: its } }))).toEqual(yes(amountSatang, true))
    expect((JSON.parse((await page.row(20 + i)).text) as typeof form).lines).toEqual(its)
    expect((await page.look(1)).lines[0]).toMatchObject({ returnedNoLotQty: 0, lots: [{ lotId: 3, leftQty: want[1] }, { lotId: 2, leftQty: want[0] }] })
  }
})
test.each<[string, Partial<KeptBill>, Line[]?]>([['nobody said the lot', {}, [{ net: 2000, qty: 2, picked: null }]], ['the server was restored since', { soldWith: { epoch: 'before', at: noon } }]])('BIL-03/S106 it says that the lot is not known when %s', async (_what, more, lines) => {
  const page = await ready()
  await page.sell(1, lines)
  await page.bills.update(uuid(1), more)
  expect(await page.returns.giveBack(back(20, { staffId: 3, asks: { lines: [some(1, { condition: 'sellable' })] } }))).toEqual(no('may_not_sell', { line: 1 }))
  expect(await page.returns.giveBack(back(20))).toEqual(yes())
  expect(JSON.parse((await page.row(20)).text)).toMatchObject({ lines: [{ lotId: null, condition: 'unchecked' }] })
})
const lotsNow = async () => { const its = await saleStore(opened()).read(here); return its.is === 'ready' && its.lots.map((l) => l.sellable) }
test('BIL-03/S107 no lot here has more after it', async () => {
  const page = await ready()
  await page.sell(1)
  const before = await lotsNow()
  await page.returns.giveBack(back(20, { asks: { lines: [some(1, { condition: 'sellable' })] } }))
  expect([before, await lotsNow()]).toEqual([[1000, 998, 1000], [1000, 998, 1000]])
})
test('BIL-03/S108 the whole bill comes back with all that is left, and what cannot be is refused', async () => {
  const page = await ready()
  await page.sell(1, [{ net: 1999, qty: 2 }, { net: 1001, qty: 1 }], 3000)
  const is = (asks: Partial<ToReturnHere['asks']>) => page.returns.giveBack(back(20, { asks }))
  expect(await is({ isVoid: true, amountSatang: 1999, lines: [some(2)] })).toEqual(no('not_whole'))
  for (const asks of [{ lines: [some(1), some(1)] }, { lines: [] }, { lines: [some(0)] }, { reason: ' ' }, { reason: 'ก'.repeat(201) }]) expect(await is(asks)).toEqual(no('wrong'))
  expect(await is({ lines: [some(1, { line: 3 })] })).toEqual(no('wrong', { line: 3 }))
  expect(await is({ isVoid: true, amountSatang: 3000, lines: [some(2), some(1, { line: 2 })], reason: 'ก'.repeat(200) })).toEqual(yes(3000))
})
test('BIL-03/S109 the reason is only in what is sent, and in no answer and no log', async () => {
  const page = await ready()
  const said = (['log', 'info', 'warn', 'error'] as const).map((how) => vi.spyOn(console, how))
  await page.sell(1)
  await page.returns.giveBack(back(20))
  const { text, ...row } = await page.row(20)
  expect([text.includes(typed), JSON.stringify([row, await page.look(1), await page.view(), await page.returns.giveBack(back(20))]).includes(typed)]).toEqual([true, false])
  for (const each of said) expect(each).not.toHaveBeenCalled()
})
test('PAY-08/S49 what comes back after the time to close the shift is of the next one, with the server and without', async () => {
  const later = noon + 8 * 3_600_000
  const cutoffs = { mode: 'cut', times: [{ minute: 18 * 60, weekdays: [1, 2, 3, 4, 5, 6, 7], since: noon - day }] }
  const page = await ready()
  await page.pull({ settings: { ...settings, cutoffs } })
  const kinds = async () => (await page.rows.toArray()).toSorted((a, b) => a.seq - b.seq).map((r) => [r.seq, r.kind, r.shiftId])
  await page.sell(1)
  await page.sell(2)
  await page.mark(2, 'sent', noon, 72)
  expect(await page.returns.giveBack(back(30, { at: later }))).toEqual(yes())
  const [open, cut, its] = await kinds()
  expect([open, cut, its]).toEqual([[1, 'open', open![2]], [4, 'cut', cut![2]], [5, 'return', cut![2]]])
  says = () => new Response(JSON.stringify({ no: 'RF-RX-2569-12-A-000002-1', amountSatang: 1000 }))
  expect(await page.online.giveBack({ till: here, id: uuid(31), billId: 72, billNo: 'RX-2569-12-A-000002', staffId: 4, at: later + day, asks: { reason: typed, amountSatang: 1000, isVoid: false, lines: [some(1)], payments: cash(1000) } })).toMatchObject({ is: 'returned' })
  const [, , , next, withServer] = await kinds()
  expect([next, withServer]).toEqual([[6, 'cut', next![2]], [7, 'return', next![2]]])
  expect((await page.view()).uncounted.map((each) => each.id)).toEqual([open![2], cut![2]])
})
test('PAY-08/S68 one that was kept before the shift was cut stays in that shift when it is asked for once more, and says what became of it', async () => {
  const later = noon + 8 * 3_600_000
  const page = await ready()
  await page.pull({ settings: { ...settings, cutoffs: { mode: 'cut', times: [{ minute: 18 * 60, weekdays: [1, 2, 3, 4, 5, 6, 7], since: noon - day }] } } })
  await page.sell(1)
  expect(await page.returns.giveBack(back(20))).toEqual(yes())
  expect(await page.returns.giveBack(back(20))).toEqual(yes(1000, true))
  expect(await page.shifts.cut(later)).toEqual({ isCut: true })
  expect(await page.returns.giveBack(back(20))).toEqual({ ...yes(1000, true), over: 'cut' })
  const { shiftId } = await page.row(20)
  const { uncounted, netSatang } = await page.view() as Awaited<ReturnType<typeof page.view>> & { netSatang?: number }
  expect([uncounted.map((each) => each.id), netSatang, (await page.rows.toArray()).filter((r) => r.kind === 'return').length]).toEqual([[shiftId], 0, 1])
  await page.rows.add({ ...(await page.row(20)), id: uuid(40), seq: 40, kind: 'close', gave: undefined })
  expect(await page.returns.giveBack(back(20))).toEqual({ ...yes(1000, true), over: 'closed' })
  expect((await page.look(1)).returns.map((r) => r.over)).toEqual(['closed'])
  await page.rows.update(uuid(20), { amountSatang: 0 }) // none of it was cash
  expect((await page.look(1)).returns.map((r) => r.over)).toEqual([null])
})
test('PAY-08/S67 a cut that nobody can read any more says nothing of a return, so goods still come back', async () => {
  const page = await ready()
  await page.sell(1)
  const [open] = await page.rows.toArray()
  await page.rows.add({ ...open!, id: uuid(40), seq: 40, kind: 'cut' })
  expect(await page.returns.giveBack(back(20))).toEqual(yes())
})
test('BIL-03/S110 a page of before lets go of the store, and its bills stay', async () => {
  const old = openStore({ name: `h${last}`, versions: versions.slice(0, 12) })
  stops.push(() => old.db.close())
  await old.db.open()
  await old.db.table('bills').add({ id: uuid(1), state: 'waiting', shopId: 1, deviceId: 7, series: 'A', seq: 1, no: 'RX-2569-12-A-000001' })
  const page = tab()
  expect(await page.bills.count()).toBe(1)
  expect(await old.inOne('r', [old.db.table('shifts')], () => old.db.table('shifts').count())).toMatchObject({ is: 'failed', because: 'newer_page' })
})

/** Bills 1 to n were sold and one piece of each came back, with the numbers from 21 on. */
async function given(n: number) { const page = await ready(); for (let i = 1; i <= n; i++) { await page.sell(i); expect(await page.returns.giveBack(back(20 + i, { bill: uuid(i) }))).toEqual(yes()) } return page }
const idsOf = (texts: string[]) => texts.map((text) => Number((JSON.parse(text) as { eventId: string }).eventId.slice(-6)))
test('OFF-01/S423 a return goes once its bill is there, after the events before it, and not among those of the shift', async () => {
  const page = await given(2)
  await page.mark(1)
  await page.bills.update(uuid(1), { epoch: 'before' }) // nobody knows whether the server of now has it
  start()
  await settled()
  expect(bodies).toEqual([])
  heard = []
  await page.mark(2)
  await until(async () => expect((await page.row(22)).sentTo).toBe('a'))
  expect([bodies.map(idsOf), heard]).toEqual([[[22]], ['/api/shift-events', '/api/offline-returns']])
  await page.bills.update(uuid(1), { epoch: 'a', state: 'settled' })
  await until(async () => expect((await page.row(21)).sentTo).toBe('a'))
  expect(bodies.map(idsOf)).toEqual([[22], [21]])
})
test('OFF-01/S423 BIL-03/S100 the bill that is sent by itself goes before its return, and is known by the number that the server gave', async () => {
  const page = await given(1)
  says = (path, texts) => (path === '/api/bills' ? new Response(JSON.stringify({ result: 'recorded', billId: 71, checks: 0 })) : texts.map(() => 'ok'))
  heard = []
  start()
  start(keepSending)
  await until(async () => expect((await page.row(21)).sentTo).toBe('a'))
  expect(heard.filter((path) => path === '/api/bills' || path === '/api/offline-returns')).toEqual(['/api/bills', '/api/offline-returns'])
  expect(await page.bills.get(uuid(1))).toMatchObject({ state: 'sent', serverId: 71 })
})
const answers = (path: string, texts: string[]) => (path === '/api/bills' ? new Response(JSON.stringify({ result: 'recorded', billId: 71, checks: 0 })) : texts.map(() => 'ok'))
test.each<[string, (typeof keepSending)[]]>([['all are sent', [keepSending, keepSendingShifts, keepSendingReturns]], ['the bills are sent alone', [keepSending]]])('OFF-01/S423 OFF-01/S295 bills and returns go in the order of their numbers when %s', async (_what, keeps) => {
  const page = await ready()
  for (const n of [1, 2, 3]) await page.sell(n)
  for (const [n, bill] of [[21, 1], [22, 3]] as const) expect(await page.returns.giveBack(back(n, { bill: uuid(bill) }))).toEqual(yes())
  await page.sell(4)
  ;[says, order] = [answers, []]
  for (const keep of keeps) start(keep)
  await until(async () => expect((await page.bills.get(uuid(4)))?.state).toBe('sent'))
  expect([...new Set(order)]).toEqual([2, 3, 4, 5, 6, 7])
})
test('PAY-08/S60 PAY-08/S103 a cut goes after the bill before it, then the return that is of the next shift, and then the bill after both, and a count knows that the money of that is out', async () => {
  const [later, cutoffs] = [8 * 3_600_000, { mode: 'cut', times: [{ minute: 18 * 60, weekdays: [1, 2, 3, 4, 5, 6, 7], since: noon - day }] }]
  const page = await ready()
  await page.pull({ settings: { ...settings, cutoffs } })
  await page.sell(1)
  expect(await page.returns.giveBack(back(21, { at: noon + later }))).toEqual(yes())
  await page.sell(later + 1)
  says = (path, texts) => { if (path === '/api/shift-events') order.push(...texts.map((text) => (JSON.parse(text) as typeof form).seq)); return path === '/api/offline-returns' ? ['kept'] : answers(path, texts) }
  start(keepSending)
  await until(async () => expect((await page.bills.get(uuid(later + 1)))?.state).toBe('sent'))
  const of = (seqs: number[]) => seqs.map((seq) => order.indexOf(seq))
  expect(new Set(order)).toEqual(new Set([1, 2, 3, 4, 5]))
  expect(of([1, 3, 4, 5])).toEqual(of([1, 3, 4, 5]).toSorted((a, b) => a - b))
  expect([order.indexOf(2) < order.indexOf(4), (await page.row(21)).isKept, await page.view()]).toMatchObject([true, true, { netSatang: 1000, returnedSatang: 1000 }])
  const { seen } = await page.view()
  expect(await page.shifts.add({ till: here, id: uuid(90), shiftId: 'shift' in seen ? seen.shift.id : null, staffId: 3, at: noon + later + 2, what: { kind: 'settle', amountSatang: 5000, isClosing: false } })).toMatchObject({ is: 'added' })
  expect([(await page.row(90)).text.includes('unknownReturns'), await page.view()]).toMatchObject([false, { seen: { shift: { floatSatang: 4000 } }, expectedSatang: 5000 }])
})
test('OFF-01/S423 a return that goes before a bill waits for the events before it as well', async () => {
  const page = await given(1)
  await page.mark(1)
  await page.sell(2)
  let isBack = false
  says = (path, texts) => (path === '/api/shift-events' && !isBack ? null : answers(path, texts))
  start(keepSending)
  await until(() => expect(heard).toContain('/api/shift-events'))
  await settled()
  expect(bodies).toEqual([])
  isBack = true
  await until(async () => { await pass(1000); expect((await page.bills.get(uuid(2)))?.state).toBe('sent') })
  expect([...new Set(order)]).toEqual([3, 4])
})
test('OFF-01/S423 a return that the server does not take keeps no bill waiting for ever', async () => {
  const page = await given(1)
  await page.sell(2)
  says = (path, texts) => (path === '/api/offline-returns' ? ['not_kept'] : answers(path, texts))
  start(keepSending)
  await until(async () => { await pass(1000); expect((await page.bills.get(uuid(2)))?.state).toBe('sent') })
})
test('OFF-01/S423 a bill that does not go keeps the returns after it waiting for some minutes while the server is there, and as long as it is away', async () => {
  const page = await given(2)
  await page.mark(2) // the first one still waits, and goes nowhere
  says = away
  start()
  let n = 0
  for (; n < 60; n++) await pass(8_000)
  says = (_, texts) => texts.map(() => 'ok')
  for (; !(await page.row(22)).sentTo && n < 150; n++) await pass(8_000)
  expect(n).toBeGreaterThan(60 + (5 * 60) / 8)
  expect([bodies.map(idsOf), (await page.row(21)).sentTo]).toEqual([[[22]], undefined])
})
test('OFF-01/S423 returns go in their order, also when the first one fails, until the others waited long enough', async () => {
  const page = await given(3)
  for (const n of [1, 2, 3]) await page.mark(n)
  says = (path, texts) => (path === '/api/offline-returns' && texts.some((text) => text.includes(uuid(21))) ? new Response('{"code":"internal"}', { status: 500 }) : texts.map(() => 'ok'))
  start()
  await until(async () => { await pass(5_000); expect(bodies.length).toBeGreaterThan(2) })
  expect(bodies.map(idsOf).slice(0, 3)).toEqual([[21, 22, 23], [21], [21]])
  for (let i = 0; i < 150 && !(await page.row(23)).sentTo; i++) await pass(8_000) // in small steps, as above
  expect((await page.row(23)).sentTo).toBe('a')
  expect((await page.row(21)).sentTo).toBeUndefined()
})
test('OFF-01/S424 one that is damaged, also in which bill it is of, goes and stops no other one', async () => {
  const page = await given(2)
  await page.mark(1)
  await page.mark(2)
  await page.rows.where('id').equals(uuid(21)).modify((r) => { r.gave = { ...r.gave!, bill: null as never } })
  start()
  await until(async () => expect([(await page.row(21)).sentTo, (await page.row(22)).sentTo]).toEqual(['a', 'a']))
})
test('OFF-01/S423 many go eight at once, also just before somebody leaves the shop account', async () => {
  const page = await given(9)
  for (let i = 1; i <= 9; i++) await page.mark(i)
  await sendLast(5000, openStore({ name: `h${last}` }))
  expect(bodies.map((each) => each.length)).toEqual([8, 1])
  expect((await page.view()).unsent).toBe(0)
})
test.each<[string, () => unknown[] | Response | null]>([['no_bill', () => ['no_bill']], ['not_kept', () => ['not_kept']], ['401', () => new Response('{"code":"locked"}', { status: 401 })], ['500', () => new Response('{"code":"internal"}', { status: 500 })], ['nothing', () => null]])('OFF-01/S424 after %s the very same goes again by itself', async (_what, first) => {
  const page = await given(1)
  await page.mark(1)
  says = (path, texts) => (path === '/api/offline-returns' ? first() : texts.map(() => 'ok'))
  start()
  await until(() => expect(bodies.length).toBeGreaterThan(0))
  await settled()
  expect((await page.row(21)).sentTo).toBeUndefined()
  says = (_, texts) => texts.map(() => 'kept')
  await until(async () => { await pass(Array.isArray(first()) ? rest : 4_000); expect((await page.row(21)).sentTo).toBe('a') }) // in small steps, as the store gives up after ten seconds
  expect(new Set(bodies.flat()).size).toBe(1)
  const n = bodies.length
  await pass(rest)
  expect(bodies).toHaveLength(n)
})
test('OFF-01/S424 one that does not get through keeps no other one waiting', async () => {
  const page = await given(2)
  for (const n of [1, 2]) await page.mark(n)
  says = (_, texts) => texts.map((text) => (text.includes(uuid(21)) ? 'no_bill' : 'ok'))
  start()
  await until(async () => expect((await page.row(22)).sentTo).toBe('a'))
  expect((await page.row(21)).sentTo).toBeUndefined()
})
test('OFF-01/S425 after a restore the bill goes first and then the very same, and nothing goes to another installation or as another device', async () => {
  const page = await given(1)
  await page.mark(1)
  start(keepSendingShifts)
  start()
  await until(async () => expect((await page.row(21)).sentTo).toBe('a'))
  await page.pull({ epoch: 'b' })
  await page.number()
  await settled()
  expect(bodies).toHaveLength(1)
  await page.mark(1)
  await until(async () => expect((await page.row(21)).sentTo).toBe('b'))
  expect(bodies[1]).toEqual(bodies[0])
  for (const more of [{ epoch: 'c', installation: 'two' }, { epoch: 'c', deviceId: 8 }]) { await page.pull(more); await settled() }
  expect(bodies).toHaveLength(2)
})
test('OFF-01/S426 one that waits is counted as what waits of the shift, also when somebody has to sign in, and not as one that nobody knows', async () => {
  const page = await given(1)
  await page.rows.filter((r) => r.kind === 'open').modify({ sentTo: 'a' })
  expect([await page.view(), await page.shifts.unsent()]).toMatchObject([{ unsent: 1, unknownReturns: 0 }, { all: 1, left: 0 }])
  expect(await page.shifts.unsent()).not.toHaveProperty('returns')
})
test('OFF-01/S427 a bill stays while a return of it is not sent or not 30 days old, and then what came back goes with it', async () => {
  const page = await given(1)
  await page.sell(2)
  await page.mark(1, 'settled')
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 90 * day)
  onTestFinished(() => clock.mockRestore())
  const later = async (days: number) => { await page.mark(2, 'sent', noon + days * day + 60_000); return (await page.bills.get(uuid(1))) !== undefined }
  expect(await later(40)).toBe(true)
  await page.rows.update(uuid(21), { sentTo: 'a', at: noon + 20 * day })
  expect([await later(40), await later(50)]).toEqual([true, false])
  const row = await page.row(21)
  expect([row, JSON.stringify(row).includes(typed)]).toMatchObject([{ text: '', seq: 3, staffId: 4, amountSatang: 1000, gave: { lines: [] } }, false])
  expect((await page.view()).unsent).toBe(1) // the shift that was opened
})
test('OFF-01/S427 also a bill of another installation stays while a return of it was never sent', async () => {
  const page = await given(1)
  await page.sell(2)
  await page.mark(1)
  await page.bills.update(uuid(1), { installation: 'two', epoch: 'x' })
  await page.rows.update(uuid(21), { installation: 'two', epoch: 'x' })
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 90 * day)
  onTestFinished(() => clock.mockRestore())
  const later = async () => { await page.mark(2, 'sent', noon + 40 * day); return page.bills.count() }
  expect(await later()).toBe(2)
  await page.rows.update(uuid(21), { sentTo: 'x' })
  expect(await later()).toBe(1)
})
