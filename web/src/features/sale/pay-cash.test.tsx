// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { act } from 'react'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import type { KeptBill } from '@/local/bill'
import { keepSending } from '@/local/bill-send'
import type { billStore } from '@/local/bill-store'
import { keepSendingShifts } from '@/local/event-send'
import { newKey } from '@/local/new-key'
import { openBills, type OpenBill } from '@/local/open-bill'
import { saleStore, type Asked } from '@/local/sale-store'
import type { Numbers } from '@/local/series-pull'
import { every } from '@/local/sale-pull'
import type { What } from '@/local/shift'
import { shiftStore } from '@/local/shift-store'
import { openStore } from '@/local/store'
import { codeOf, price, setOf, thing } from '@/samples/sale'
import { choose, click, find, mount, pass, press, scan, settled, until } from '@/ui/testing'
import { moneyOf, whyNoBill, type Unsold } from './pay-words'
import { TillPage } from './till-page'
import { timeOf, whyNoPay } from './till-words'

/** For the next sale, and once: what its answer waits for, before the store is asked or after it kept the bill. When that fails, no answer comes. */
const slow = vi.hoisted((): { before?: (() => Promise<void>) | undefined; after?: (() => Promise<void>) | undefined } => ({}))
vi.mock('@/local/bill-store', async (original) => {
  const real = await original<{ billStore: typeof billStore }>()
  return { ...real, billStore: (opened: Parameters<typeof billStore>[0]) => {
    const its = real.billStore(opened)
    return { ...its, sell: async (sale: Parameters<typeof its.sell>[0]) => {
      const { before, after } = slow
      slow.before = slow.after = undefined
      await before?.()
      const sold = await its.sell(sale)
      await after?.()
      return sold
    } }
  } }
})

// The whole way of a bill, with the store of the program and a server that is made up. Every name, price and number is too (samples/sale.tsx).
const [code, till] = [codeOf(1), { shopId: 1, deviceId: 1 }]
/** What there is costs so much. */
const costs = (...prices: ReturnType<typeof price>[]) => [thing(1, 'Demo Alpha (สมมติ)', {}, prices)]
const set = (products = costs(price(4_500))) => { const its = setOf(products, setOf().lots.slice(0, 1)); return { ...its, serverTime: Date.now(), productCount: 1, lotCount: 1 } }
const down = async (): Promise<Response> => { throw new TypeError('net') }
const server = { says: vi.fn<() => Promise<Response>>(), series: vi.fn<() => Promise<Response>>() }
let ahead = 0
// Time only goes on when a test says so.
beforeEach(() => {
  localStorage.clear()
  slow.before = slow.after = undefined
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('fetch', (async (url: string) => (url === '/api/sale-set' ? server.says() : url === '/api/bill-series' ? server.series() : new Response('{}', { status: url.endsWith('changes') ? 422 : 503 }))) as typeof fetch)
  server.says.mockReset().mockImplementation(async () => new Response(JSON.stringify(set())))
  server.series.mockReset().mockImplementation(async () => new Response(JSON.stringify({ ...till, series: 'A', isLast: true })))
  const real = Date.now
  ahead = 0
  vi.spyOn(Date, 'now').mockImplementation(() => real() + ahead)
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance'] })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

const text = () => document.body.textContent
const dialog = () => document.querySelector('[role=dialog]')?.textContent ?? ''
const shows = (check: () => void | Promise<void>) => until(async () => { await act(async () => {}); await check() })
const see = (words: string) => shows(() => expect(text()).toContain(words))
const button = (name: string) => [...document.querySelectorAll('button')].find((each) => each.textContent.startsWith(name))!
const total = () => find('[aria-label=ต้องชำระ]').lastChild!.textContent
const money = () => find<HTMLInputElement>('[role=dialog] input')
/** Another tab of this browser. */
function tab() {
  const opened = openStore()
  onTestFinished(() => opened.db.close())
  return { sale: saleStore(opened), put: (bill: { id: string }) => opened.db.table('bills').add(bill), series: () => opened.db.table('numbers').count(), kept: async () => (await opened.db.table<KeptBill>('bills').toArray()).toSorted((a, b) => a.seq - b.seq) }
}
async function selling(bills = openBills()) {
  const page = <TillPage {...till} deviceCode="A" bills={bills} person={{ id: 1, seesCost: false, ceiling: 0, sellerPinAt: null }} staffName={() => null} />
  const show = await mount(page)
  await see('ค้นหาหรือยิง Barcode')
  const { sale, kept, put, series } = tab()
  return { bills, sale, kept, put, lock: () => show(null), unlock: () => show(page), ready: () => shows(async () => { expect(await series()).toBe(1); expect(text()).toContain('ค้นหาหรือยิง Barcode'); expect(text()).not.toContain('ชุดเลขบิล') }) }
}
/** Scans C and presses F4. */
async function paying(bills?: ReturnType<typeof openBills>) {
  const page = await selling(bills)
  await page.ready()
  await scan(code)
  await press('F4')
  expect(dialog()).toContain('รับเงินสด')
  return page
}
/** The next bill is not kept, as there is no room. */
function full() {
  const real = IDBObjectStore.prototype.add
  const its = vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(function (this: IDBObjectStore, value) {
    const request = real.call(this, value)
    if (this.name !== 'bills') return request
    its.mockRestore()
    request.addEventListener('success', () => { Object.defineProperty(this.transaction, 'error', { value: new DOMException('', 'QuotaExceededError') }); this.transaction.abort() })
    return request
  })
}
/** Pays, but the store does not answer before go. Meanwhile the screen was locked, and whoever came back took the bill to sell on. */
async function withoutAnswer(when: keyof typeof slow) {
  const page = await paying()
  let go: (() => void) | undefined
  slow[when] = () => new Promise((done) => { go = done })
  await press('Enter')
  await page.lock()
  await page.unlock()
  await page.ready()
  await click(button('ยังไม่ได้รับเงิน กลับมาขายต่อ'))
  return { ...page, go: () => act(async () => { go?.(); await settled() }) }
}
const isSold = () => shows(() => expect(dialog()).toContain('เริ่มบิลใหม่'))

test('PAY-01/S1 PAY-01/S3 scan, F4, Enter and Enter sell one bill for just what it costs, and the next one begins with another number', async () => {
  const { kept } = await paying()
  expect([money().value, document.activeElement === money(), (await kept()).length]).toEqual(['45.00', true, 0])
  await press('Enter')
  await isSold()
  const [bill] = await kept()
  expect(bill!.content).toMatchObject({ total: 4_500, payments: [{ amount: 4_500, tendered: 4_500, change: 0 }] })
  for (const words of [bill!.no, 'เงินทอน0.00']) expect(dialog()).toContain(words)
  for (const words of ['ของที่ใส่เพิ่ม', 'ของที่ลดหรือเอาออก']) expect(dialog()).not.toContain(words)
  await press('Enter')
  await pass(20)
  expect([dialog(), total(), document.activeElement?.getAttribute('role')]).toEqual(['', '0.00', 'combobox'])
  // The net is away from here on.
  vi.stubGlobal('fetch', async () => { throw new TypeError('net') })
  await scan(code)
  await press('F4')
  await press('Enter')
  await isSold()
  const all = await kept()
  expect([all.map((b) => b.seq), new Set(all.map((b) => b.id)).size]).toEqual([[2, 3], 2]) // the first place is of the shift (PAY-03/S41)
})
const line = () => find('[data-slot=till-status]').textContent
test('PAY-03/S55 PAY-03/S43 the line says that a shift is open and nobody counted, then since when it is, never how much, and when none could be opened', async () => {
  const { kept } = await paying()
  const quiet = line()
  const none = 'ยังไม่เปิดรอบขาย'
  expect(quiet.endsWith(none)).toBe(true)
  // Both are sent for real, and the server never keeps what is of the shift.
  const events: string[] = []
  vi.stubGlobal('fetch', (async (url: string, { body }: { body: string }) => {
    if (url.startsWith('/api/bills?')) return new Response('{"result":"recorded","billId":1,"checks":0}')
    if (url !== '/api/shift-events') return new Response('{}', { status: 503 })
    const its = (JSON.parse(body) as { events: string[] }).events
    events.push(...its)
    return new Response(JSON.stringify({ results: its.map(() => 'not_kept') }))
  }) as typeof fetch)
  for (const stop of [keepSending(), keepSendingShifts()]) onTestFinished(stop)
  await press('Enter') // no more presses than before
  await isSold()
  await shows(async () => expect([new Set(events).size, (await kept())[0]!.state]).toEqual([1, 'sent']))
  const uncounted = quiet.replace(none, 'รอบขาย ยังไม่นับเงิน')
  await act(settled)
  await shows(() => expect(line()).toBe(uncounted))
  await pass(11_000)
  expect(line()).toBe(uncounted) // what waits of the shift is no bill
  const opened = openStore()
  onTestFinished(() => opened.db.close())
  const shifts = shiftStore(opened)
  const is = await shifts.now()
  if (is.is !== 'open') throw new Error(is.is)
  const does = (what: What) => act(async () => { expect(await shifts.add({ till, id: newKey(), shiftId: is.shift.id, staffId: 1, at: Date.now(), what })).toMatchObject({ is: 'added' }) })
  await does({ kind: 'count', amountSatang: 54_500 })
  await shows(() => expect(line()).toBe(uncounted.replace('ยังไม่นับเงิน', `เปิด ${timeOf(is.shift.openedAt)}`)))
  await does({ kind: 'close', amountSatang: 54_500 })
  await shows(() => expect(line()).toBe(quiet))
  await press('Enter')
  await pass(20)
  const real = IDBObjectStore.prototype.add
  const broken = vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(function (this: IDBObjectStore, value) { if (this.name === 'shifts') throw new Error('made up'); return real.call(this, value) })
  await scan(code)
  for (const key of ['F4', 'Enter']) await press(key)
  await isSold()
  broken.mockRestore()
  await shows(() => expect(line()).toBe(quiet.replace(none, 'เปิดรอบขายไม่ได้ ขายต่อได้')))
})
test('PAY-01/S2 PAY-01/S3 the change is there at once, too little says how much is missing, and what is no such amount sells nothing', async () => {
  const { kept } = await paying()
  for (const [typed, words] of [['40', 'ขาด 5.00'], ['', 'ใส่จำนวนเงินที่รับ'], ['ก', 'อ่านจำนวนเงินไม่ได้'], ['10045.01', 'มากกว่ายอดเกิน'], [code, 'อ่านจำนวนเงินไม่ได้']] as const) {
    await choose(money(), typed)
    expect(dialog()).toContain(words)
    await press('Enter')
    await settled()
    expect([(await kept()).length, dialog().includes('รับเงินสด')]).toEqual([0, true])
  }
  await click(button('100'))
  expect([dialog().includes('เงินทอน55.00'), document.activeElement === money()]).toEqual([true, true])
  await press('Enter')
  await isSold()
  expect([(await kept())[0]!.content.payments, dialog().includes('รับเงินสด100.00'), dialog().includes('เงินทอน55.00')]).toEqual([[{ method: 'cash', channel: 'เงินสด', amount: 4_500, reference: null, confirmedBy: null, tendered: 10_000, change: 5_500 }], true, true])
})

test('PAY-01/S3 the money of a bill of before, of one with more than cash, and of one that is damaged', () => {
  const cash = { amount: 100, tendered: 500, change: 400 }
  const paid = { ...cash, method: 'cash', channel: '', reference: null, confirmedBy: null }
  const all = [{ cash }, { payments: [paid, { ...paid, method: 'card', tendered: null, change: null }] }, { payments: [paid, paid] }, {}, { payments: [{ ...paid, change: null }] }]
  expect(all.map((content) => Object.values(moneyOf({ content } as unknown as KeptBill)))).toEqual([[500, 400], [500, 400], [1_000, 800], [null, null], [500, null]])
})

test('PAY-01/S3 money that is no money at all is not known, and the page stays', () => {
  const paid = { method: 'cash', tendered: 500, change: 400 }
  for (const payments of [null, 'cash', 5, {}, [null], [paid, null], [paid, 'cash'], [{ ...paid, tendered: '500', change: undefined }]]) expect(moneyOf({ content: { payments } } as unknown as KeptBill), JSON.stringify(payments)).toEqual({ tendered: null, change: null })
  expect(moneyOf({ content: { cash: 'x' } } as unknown as KeptBill)).toEqual({ tendered: null, change: null })
})

test('PAY-01/S4 a price that began since the press to pay is not taken at the old amount, and the page says what changed', async () => {
  const at = Date.now() + 3_600_000
  server.says.mockImplementation(async () => new Response(JSON.stringify(set(costs(price(4_500), price(6_000, { startsAt: at }))))))
  const { kept } = await paying()
  ahead = 2 * 3_600_000
  await press('Enter')
  await shows(() => expect(dialog()).toContain('ตรวจก่อนรับเงิน'))
  for (const words of ['บิลนี้ยังไม่ได้ขาย', '60.00']) expect(dialog()).toContain(words)
  expect([await kept(), total()]).toEqual([[], '60.00'])
})
test('PAY-01/S4 what another tab has kept since is shown, or said to be missing, and nothing is sold', async () => {
  const { kept, sale } = await paying()
  // Not by Dexie, so that the page does not hear of it.
  const db = await new Promise<IDBDatabase>((done) => { const open = indexedDB.open('pharmaflow'); open.onsuccess = () => done(open.result) })
  const products = db.transaction('products', 'readwrite').objectStore('products')
  products.getAll().onsuccess = ({ target }) => { for (const each of (target as IDBRequest<{ units: { prices: { satang: number }[] }[] }[]>).result) { for (const unit of each.units) for (const p of unit.prices) p.satang = 6_000; products.put(each) } }
  db.close()
  await press('Enter')
  for (let i = 0; i < 10; i++) { await act(settled); await pass(250) }
  await shows(() => expect(dialog()).toContain('ยังไม่ได้ขาย อย่าเพิ่งรับเงิน'))
  expect(dialog()).toContain('เพิ่งเปลี่ยน')
  await act(async () => { await sale.take(set(costs(price(6_000))), (await sale.asking()) as Asked) })
  await shows(() => expect(total()).toBe('60.00'))
  await click(button('ลองอีกครั้ง'))
  await shows(() => expect(dialog()).toContain('ตรวจก่อนรับเงิน'))
  expect([dialog().includes('60.00'), await kept()]).toEqual([true, []])
})

test('PAY-01/S5 a bill that was kept before is shown and not sold twice, and what else is in the cart goes on as a new one', async () => {
  const first = await paying()
  const open = first.bills.of(till) as OpenBill
  await press('Enter')
  await isSold()
  await first.lock()
  const again = openBills()
  again.keep(till, open)
  const second = await selling(again)
  await second.ready()
  await press('F4')
  await press('Enter')
  await shows(() => expect(dialog()).toContain('ไม่ได้ขายซ้ำ'))
  expect([(await second.kept()).length, total()]).toEqual([1, '0.00'])
  await second.lock()
  const other = openBills()
  other.keep(till, open)
  const third = await selling(other)
  await third.ready()
  await scan(code)
  await press('F4')
  await press('Enter')
  await shows(() => expect(dialog()).toContain('ของในตะกร้ายังไม่ได้ขาย'))
  const [bill] = await third.kept()
  expect([dialog().includes(bill!.no), dialog().includes(`${bill!.content.lines[0]!.name} 1 `), total()]).toEqual([true, true, '90.00'])
  await press('Enter')
  await press('F4')
  await press('Enter')
  await isSold()
  expect((await third.kept()).map((b) => b.content.total)).toEqual([4_500, 9_000])
})

test('PAY-01/S6 a store that fails says that nothing is sold, and the next press sells it once', async () => {
  const { kept } = await paying()
  full()
  await press('Enter')
  await shows(() => expect(dialog()).toContain('ยังไม่ได้ขาย อย่าเพิ่งรับเงิน'))
  expect([dialog().includes('พื้นที่ของเครื่องนี้เต็ม'), await kept(), total()]).toEqual([true, [], '45.00'])
  await press('Enter')
  await isSold()
  expect(await kept()).toHaveLength(1)
})
const unknown = 'ไม่รู้ว่าบิลนี้ขายแล้วหรือยัง'
test('PAY-01/S6 a bill that was taken back before the store answered is not said to be unsold when the store fails then', async () => {
  const { kept, go } = await withoutAnswer('before')
  await press('F4')
  full()
  await press('Enter')
  await shows(() => expect(dialog()).toContain(unknown))
  expect([dialog().includes('ยังไม่ได้ขาย'), dialog().includes('พื้นที่ของเครื่องนี้เต็ม'), await kept()]).toEqual([false, true, []])
  await press('Enter')
  await isSold()
  await press('Enter')
  // The first one is not sold twice, and nobody has to see it again.
  await go()
  expect([dialog(), (await kept()).length]).toEqual(['', 1])
})
test('PAY-01/S6 without an answer nobody knows, also when the store fails at the next press', async () => {
  const { kept } = await paying()
  slow.before = async () => { throw new Error('made up') }
  await press('Enter')
  await shows(() => expect(dialog()).toContain(unknown))
  full()
  await press('Enter')
  await shows(() => expect(dialog()).toContain('พื้นที่ของเครื่องนี้เต็ม'))
  expect([dialog().includes(unknown), dialog().includes('ยังไม่ได้ขาย'), await kept()]).toEqual([true, false, []])
  await press('Enter')
  await isSold()
  expect(await kept()).toHaveLength(1)
})
test('PAY-01/S6 a bill that nobody can read is not said to be unsold, and what is in the cart can be sold as a new one', async () => {
  const { bills, put, kept } = await paying()
  const { id } = (bills.of(till) as OpenBill).cart
  await put({ id })
  await press('Enter')
  await shows(() => expect(dialog()).toContain(unknown))
  expect([dialog().includes('อ่านไม่ได้'), dialog().includes('ยังไม่ได้ขาย')]).toEqual([true, false])
  await click(button('กลับไปที่บิล'))
  expect(total()).toBe('45.00')
  await press('F4')
  await press('Enter')
  await isSold()
  expect((await kept()).filter((b) => b.id !== id).map((b) => b.content.total)).toEqual([4_500])
})
const refused = (['may_not_pay', 'money_short', 'bill_wrong', 'data_changed', 'lots_changed', 'number_unknown', 'other_till', 'unreadable'] as const).map((because): Unsold => ({ is: 'refused', because }))
const failed = (['newer_page', 'no_answer', 'no_room', 'storage'] as const).map((because): Unsold => ({ is: 'failed', because, error: '' }))
test('PAY-01/S6 every answer has its own words, and what nobody knows is not said to be unsold', () => {
  const all = [...refused, ...failed]
  expect(all.map((its) => whyNoBill(its, false).text).filter((words, i, those) => those.indexOf(words) !== i)).toEqual([])
  for (const its of all) expect(whyNoBill(its, false).title, JSON.stringify(its)).toBe(its !== 'unsure' && its.is === 'refused' && its.because === 'unreadable' ? 'ไม่รู้ว่าบิลนี้ขายแล้วหรือยัง' : 'ยังไม่ได้ขาย อย่าเพิ่งรับเงิน')
  for (const its of [...failed, 'unsure' as const]) expect(JSON.stringify(whyNoBill(its, true))).not.toContain('ยังไม่ได้ขาย')
})

test('PAY-01/S7 without numbers, or before the first set after somebody signed in, the page says why, takes no money, and goes on by itself', async () => {
  const { series } = server
  series.mockImplementation(async () => new Response(JSON.stringify({ code: 'locked' }), { status: 401 }))
  const { sale } = await selling()
  await see('เครื่องนี้ยังไม่มีชุดเลขบิล')
  await scan(code)
  await press('F4')
  expect([dialog(), total(), button('ไปรับเงิน').disabled]).toEqual(['', '45.00', true])
  series.mockImplementation(async () => new Response(JSON.stringify({ ...till, series: 'A', isLast: true })))
  await act(async () => { dispatchEvent(new Event('online')) })
  await shows(() => expect(button('ไปรับเงิน').disabled).toBe(false))
  // Another tab shows the sign-in screen while the net is away.
  server.says.mockImplementation(down)
  await act(async () => { await sale.noteOut() })
  await see('รอข้อมูลขายชุดแรกหลังเข้าใช้ร้าน')
  await see('เน็ตหลุด')
  expect([text().includes('ขายต่อได้'), button('ไปรับเงิน').disabled, total()]).toEqual([false, true, '45.00'])
  // And now with the net: it asks at once.
  server.says.mockImplementation(async () => new Response(JSON.stringify(set())))
  await act(async () => { await sale.noteOut() })
  await shows(() => expect(button('ไปรับเงิน').disabled).toBe(false))
  expect(total()).toBe('45.00')
})
test('PAY-01/S7 each reason that there are no numbers says something else, and none that the shop can sell on', () => {
  const asks: Numbers['ask'][] = [null, { is: 'no_answer' }, { is: 'signed_out' }, { is: 'locked' }, { is: 'may_not_sell' }, { is: 'revoked' }, { is: 'server_error' }, { is: 'used_up', says: 'ข้อความสมมติ' }, { is: 'failed', because: 'storage', error: '' }]
  const all = [whyNoPay({ series: 'A', ask: null }, true), ...asks.map((ask) => whyNoPay({ series: null, ask }, false))].map((each) => each!.text)
  expect([new Set(all).size, all.some((each) => each.includes('ขายต่อได้')), whyNoPay({ series: 'A', ask: { is: 'no_answer' } }, false)]).toEqual([10, false, null])
})

test('PAY-01/S9 two presses at once neither pay nor go past the result, and one a moment later does', async () => {
  const { kept, ready } = await selling()
  await ready()
  await scan(code)
  button('ไปรับเงิน').focus()
  await press('Enter')
  await press('Enter', { after: 150 })
  await press('Enter', { after: 100, repeat: true })
  await act(settled)
  expect([dialog().includes('รับเงินสด'), await kept()]).toEqual([true, []])
  await pass(300)
  await act(async () => { for (const _ of [1, 2]) money().form!.requestSubmit() })
  await isSold()
  await press('Enter', { after: 150 })
  await press('Enter', { after: 400, repeat: true })
  expect([dialog().includes('เริ่มบิลใหม่'), (await kept()).length]).toEqual([true, 1])
  await press('Enter')
  expect(dialog()).toBe('')
})
test('PAY-01/S10 a scan pays nothing, leaves the money as it is, does not go past the result, and is said not to be in the bill', async () => {
  const { kept } = await paying()
  await choose(money(), '50')
  await scan(code)
  await act(settled)
  expect([money().value, dialog().includes('ยังไม่ได้ใส่สินค้าที่ยิง'), await kept()]).toEqual(['50', true, []])
  await press('Enter')
  await isSold()
  // It is still not in any bill.
  expect(dialog()).toContain('ยังไม่ได้ใส่สินค้าที่ยิง')
  await press('Enter')
  await scan(code)
  await press('F4')
  await press('Enter')
  await isSold()
  expect(dialog()).not.toContain('ยังไม่ได้ใส่สินค้าที่ยิง')
  await scan(code)
  expect([dialog().includes('เริ่มบิลใหม่'), dialog().includes('ยังไม่ได้ใส่สินค้าที่ยิง')]).toEqual([true, true])
  // As slow as a person.
  for (const key of [...code, 'Enter']) await press(key, { after: 100 })
  expect([dialog().includes('เริ่มบิลใหม่'), (await kept()).length, total()]).toEqual([true, 2, '0.00'])
})

test('PAY-01/S11 a lock before the press leaves the bill, and one while it is kept ends with one bill that whoever comes back sees', async () => {
  const { bills, kept, lock, unlock, ready } = await paying()
  await lock()
  await unlock()
  await ready()
  expect([dialog(), total(), bills.of(till)]).toMatchObject(['', '45.00', { cart: { lines: [{ quantity: 1 }] } }])
  await press('F4')
  await choose(money(), '100')
  await pass(300)
  await act(async () => { money().form!.requestSubmit() })
  await lock()
  await until(() => expect(bills.justSold()?.how).toBe('sold'))
  expect([(await kept()).length, bills.of(till)]).toEqual([1, null])
  for (const _ of [1, 2]) {
    await unlock()
    await isSold()
    expect(dialog()).toContain('เงินทอน55.00')
    await lock()
  }
  await unlock()
  await pass(300)
  await press('Enter')
  await see('ค้นหาหรือยิง Barcode')
  expect([dialog(), total(), (await kept()).length]).toEqual(['', '0.00', 1])
})
test('PAY-01/S11 when it could not be kept while the screen was locked, whoever comes back sees why, until it is paid', async () => {
  const { kept, lock, unlock, ready } = await paying()
  let go: (() => void) | undefined
  slow.before = () => new Promise((done) => { go = done })
  full()
  await press('Enter')
  await lock()
  await act(async () => { go?.(); await settled() })
  await unlock()
  await ready()
  for (const words of ['ยังไม่ได้ขาย อย่าเพิ่งรับเงิน', 'พื้นที่ของเครื่องนี้เต็ม']) expect(text()).toContain(words)
  expect([dialog(), total(), await kept()]).toEqual(['', '45.00', []])
  await press('F4')
  await press('Enter')
  await isSold()
  expect([text()!.includes('ยังไม่ได้ขาย'), (await kept()).length]).toEqual([false, 1])
})
test('PAY-01/S10 no scanner goes past the result while the page to sell on is not shown yet, and a person does', async () => {
  const { lock, unlock } = await paying()
  await press('Enter')
  await isSold()
  await lock()
  server.says.mockImplementation(down)
  await unlock()
  await act(settled)
  await pass(1_000)
  expect(document.querySelector('[role=combobox]')).toBeNull()
  for (const after of [5, 100]) {
    for (const key of [...code, 'Enter']) await press(key, { after })
    expect(dialog(), `${after}`).toContain('เริ่มบิลใหม่')
  }
  await press('Enter', { after: 600 })
  expect(dialog()).toBe('')
})
test.each([false, true])('PAY-01/S12 what came into the cart before the answer is said not to be in the bill, also with the page to pay on open again: %s', async (isPaying) => {
  const { kept, go } = await withoutAnswer('after')
  await scan(code)
  expect(total()).toBe('90.00')
  if (isPaying) await press('F4')
  expect(dialog().includes('รับเงินสด')).toBe(isPaying)
  await go()
  expect([...document.querySelectorAll('[role=dialog]')].map((each) => each.textContent.includes('ของที่ใส่เพิ่มหลังกดรับเงินไม่อยู่ในบิลนี้'))).toEqual([true])
  expect([dialog().includes('ยอด45.00'), total(), (await kept()).length]).toEqual([true, '0.00', 1])
  await press('Enter', { after: 600 })
  expect(dialog()).toBe('')
})
test.each(['ลด', 'เอา'])('PAY-01/S25 what went out of the cart before the answer is said to be sold in the bill: %s', async (what) => {
  const page = await paying()
  await press('Escape')
  await scan(code)
  await press('F4')
  let go: (() => void) | undefined
  slow.after = () => new Promise((done) => { go = done })
  await press('Enter')
  await page.lock()
  await page.unlock()
  await page.ready()
  await click(button('ยังไม่ได้รับเงิน กลับมาขายต่อ'))
  await click(find(`[aria-label^="${what} Demo Alpha"]`))
  expect(total()).toBe(what === 'ลด' ? '45.00' : '0.00')
  await act(async () => { go?.(); await settled() })
  expect(dialog()).toContain('ของที่ลดหรือเอาออกหลังกดรับเงินขายไปในบิลนี้แล้ว')
  expect([dialog().includes('ของที่ใส่เพิ่ม'), dialog().includes('ยอด90.00'), find('[aria-label=ของในบิลนี้]').textContent.includes(' 2 ')]).toEqual([false, true, true])
})
test('PAY-01/S26 why the bill was not kept goes with the last of its goods, and is not there for the next customer', async () => {
  const { lock, unlock, ready } = await paying()
  let go: (() => void) | undefined
  slow.before = () => new Promise((done) => { go = done })
  full()
  await press('Enter')
  await lock()
  await act(async () => { go?.(); await settled() })
  await unlock()
  await ready()
  expect(text()).toContain('ยังไม่ได้ขาย อย่าเพิ่งรับเงิน')
  await click(find('[aria-label^="เอา Demo Alpha"]'))
  await scan(code)
  expect([total(), text().includes('ยังไม่ได้ขาย')]).toEqual(['45.00', false])
})
test('PAY-01/S17 another device while the bill is being kept is told that nobody knows whether it was sold', async () => {
  const bills = openBills()
  const at = (its: typeof till, deviceCode: string) => <TillPage {...its} deviceCode={deviceCode} bills={bills} person={{ id: 1, seesCost: false, ceiling: 0, sellerPinAt: null }} staffName={() => null} />
  const show = await mount(at(till, 'A'))
  const isReady = () => shows(() => { expect(document.querySelector('[role=combobox]')).toBeTruthy(); expect(text()).not.toContain('ชุดเลขบิล') })
  await isReady()
  await scan(code)
  await press('F4')
  slow.before = () => new Promise(() => {})
  await press('Enter')
  const other = { shopId: 2, deviceId: 5 }
  server.says.mockImplementation(async () => new Response(JSON.stringify({ ...set(), ...other })))
  await show(null)
  await act(async () => bills.forget({ gone: null, but: other }))
  await show(at(other, 'B'))
  await see('ไม่รู้ว่าของ 1 รายการในบิลเดิมขายแล้วหรือยัง')
  expect([dialog(), text().includes('ในบิลเดิมยังไม่ได้ขาย')]).toEqual(['', false])
})

/** The bill stays unsure in one of two ways: no answer came at all, or whoever came back after a lock took it to sell on. */
const doubts = {
  'no answer': async () => {
    const page = await paying()
    slow.after = async () => { throw new Error('no answer') }
    await press('Enter')
    await shows(() => expect(dialog()).toContain('ไม่รู้ว่าบิลนี้ขายแล้วหรือยัง'))
    await press('Escape')
    return page
  },
  'a lock': () => withoutAnswer('after'),
}
const goes = {
  'another device': async () => { server.says.mockImplementation(async () => new Response(JSON.stringify({ ...set(), deviceId: 9 }))); await pass(every) },
  'a revoked one': async () => { server.says.mockImplementation(async () => new Response(JSON.stringify({ code: 'device_revoked', message: 'สมมติ' }), { status: 401 })); await pass(every) },
  'one without its data': async () => { server.says.mockImplementation(down); await tab().sale.belongTo(null) },
}
test.each(Object.entries(goes).flatMap(([what, go]) => Object.entries(doubts).map(([why, doubt]) => [what, why, go, doubt] as const)))('PAY-01/S17 the open page of %s does not say that a bill was not sold when nobody knows: %s', async (_, __, go, doubt) => {
  const { kept } = await doubt()
  expect([dialog(), total(), (await kept()).length]).toEqual(['', '45.00', 1])
  await go()
  await see('ไม่รู้ว่าของ 1 รายการในบิลเดิมขายแล้วหรือยัง')
  expect(text()).not.toContain('ยังไม่ได้ขาย')
})
test('PAY-01/S17 whoever loads an old page again is not told that the goods were not sold when nobody knows', async () => {
  // The cart is on this page alone, so it is asked about at all.
  const real = IDBObjectStore.prototype.put
  vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, ...its: Parameters<typeof real>) {
    if (this.name === 'carts') throw new DOMException('', 'QuotaExceededError')
    return real.apply(this, its)
  })
  await doubts['no answer']()
  await act(async () => { indexedDB.open('pharmaflow', 1000); await settled() })
  await see('จบการขายที่หน้านี้ไม่ได้')
  await click(button('โหลดหน้าใหม่'))
  expect([dialog().includes('ไม่รู้ว่าของ 1 รายการในตะกร้าขายแล้วหรือยัง'), dialog().includes('ยังไม่ได้ขาย')]).toEqual([true, false])
})
test.each([true, false])('PAY-01/S26 why a bill was not kept does not come to the next customer when the cart was empty before the answer: goods scanned before it %s', async (isBefore) => {
  full()
  const { go, kept } = await withoutAnswer('before')
  await click(find('[aria-label^="เอา Demo Alpha"]'))
  if (isBefore) await scan(code)
  await go()
  if (!isBefore) await scan(code)
  expect([total(), dialog(), text().includes('ยังไม่ได้ขาย'), text().includes('พื้นที่ของเครื่องนี้เต็ม'), await kept()]).toEqual(['45.00', '', false, false, []])
})

const quantity = () => find<HTMLInputElement>('[aria-label="ใส่สินค้า"] li input')
/** As a mouse does: the button takes the focus before the click, unless the page keeps that. */
async function pressButton() {
  await act(async () => { if (button('ไปรับเงิน').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))) button('ไปรับเงิน').focus() })
  await click(button('ไปรับเงิน'))
  await pass(300)
}
test.each([['F4', () => press('F4')], ['the button', pressButton]] as const)('PAY-01/S24 %s pays for the quantity that stands in the field, and opens nothing when that is none', async (_, goPay) => {
  const { kept, ready } = await selling()
  await ready()
  await scan(code)
  await act(async () => quantity().focus())
  await choose(quantity(), 'x')
  await goPay()
  expect([dialog(), text()!.includes('ไม่ได้เปลี่ยนตะกร้า'), total()]).toEqual(['', true, '45.00'])
  await act(async () => quantity().focus())
  await choose(quantity(), '5')
  await goPay()
  expect([dialog().includes('รับเงินสด'), money().value]).toEqual([true, '225.00'])
  await press('Enter')
  await isSold()
  expect((await kept()).map(({ content: { total: all, lines } }) => [all, lines[0]!.qty])).toEqual([[22_500, 5]])
})
test('PAY-01/S24 F4 over a price that nobody took yet says so there, and words left in the search stop nothing', async () => {
  const { ready } = await selling()
  await ready()
  await scan(code)
  await click(find('[aria-label^="แก้ราคาหรือส่วนลด"]'))
  await pass(20)
  await choose(money(), '40')
  for (const _ of [1, 2]) await press('F4')
  expect([dialog().includes('แก้ราคาหรือส่วนลด'), dialog().split('ยังไม่ได้เปิดหน้ารับเงิน').length]).toEqual([true, 2])
  await press('Enter')
  await pass(20)
  await choose(find<HTMLInputElement>('[role=combobox]'), 'zz')
  await press('F4')
  expect([dialog().includes('รับเงินสด'), money().value, text()!.includes('ยังไม่ได้เปิดหน้ารับเงิน')]).toEqual([true, '40.00', false])
})

/** No answer came to the payment, and then everything costs more. Whoever sells presses again, on the page to pay on or after going back to the bill. */
async function dearerSince(when: keyof typeof slow, isBack: boolean) {
  const page = await paying()
  slow[when] = async () => { throw new Error('made up') }
  await press('Enter')
  await shows(() => expect(dialog()).toContain(unknown))
  if (isBack) await click(button('กลับไปที่บิล'))
  await act(async () => { await page.sale.take(set(costs(price(6_000))), (await page.sale.asking()) as Asked) })
  await shows(() => expect(total()).toBe('60.00'))
  await (isBack ? press('F4') : click(button('ลองอีกครั้ง')))
  return page
}
test.each([[false], [true]])('PAY-01/S6 a bill that was kept without an answer is shown as sold when its price changed before the next press, after going back: %s', async (isBack) => {
  const { kept } = await dearerSince('after', isBack)
  await isSold()
  for (const words of ['บิลนี้ขายไปแล้วก่อนหน้านี้', 'ไม่ได้ขายซ้ำ', 'ยอด45.00']) expect(dialog()).toContain(words)
  expect([total(), text().includes('ตรวจก่อนรับเงิน'), text().includes('ยังไม่ได้ขาย')]).toEqual(['0.00', false, false])
  await press('Enter')
  await scan(code)
  await press('F4')
  expect([(await kept()).length, dialog().includes('รับเงินสด')]).toEqual([1, true])
})
test.each([[false], [true]])('PAY-01/S6 one that is not there is not said to be unsold when its price changed, and is sold once, after going back: %s', async (isBack) => {
  const { kept } = await dearerSince('before', isBack)
  await shows(() => expect(dialog()).toContain('ตรวจก่อนรับเงิน'))
  await act(settled)
  expect([dialog().includes(unknown), text().includes('ยังไม่ได้ขาย'), await kept()]).toEqual([true, false, []])
  await pass(1_000)
  await click(button('รับทราบ 1 ข้อที่เปลี่ยน'))
  await pass(1_000)
  await click(button('ไปรับเงิน 60.00'))
  await press('Enter')
  await isSold()
  expect((await kept()).map((b) => b.content.total)).toEqual([6_000])
})
