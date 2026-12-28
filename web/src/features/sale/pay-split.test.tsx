// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { readFileSync } from 'node:fs'
import { IDBFactory } from 'fake-indexeddb'
import { act } from 'react'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import type { KeptBill } from '@/local/bill'
import type { billStore } from '@/local/bill-store'
import { openBills } from '@/local/open-bill'
import type { PayChannel, SaleSettings } from '@/local/sale-data'
import { every } from '@/local/sale-pull'
import { openStore } from '@/local/store'
import { codeOf, people, price, setOf, staffName, thing } from '@/samples/sale'
import { choose, click, find, mount, pass, press, scan, settled, until } from '@/ui/testing'
import { isLikeCard, waysOf } from './pay-words'
import { TillPage } from './till-page'

/** For the next sale, and once: what its answer waits for after the store kept the bill. When that fails, no answer comes. */
const slow = vi.hoisted((): { after?: (() => Promise<void>) | undefined } => ({}))
vi.mock('@/local/bill-store', async (original) => {
  const real = await original<{ billStore: typeof billStore }>()
  return { ...real, billStore: (opened: Parameters<typeof billStore>[0]) => {
    const its = real.billStore(opened)
    return { ...its, sell: async (sale: Parameters<typeof its.sell>[0]) => { const { after } = slow; slow.after = undefined; const sold = await its.sell(sale); await after?.(); return sold } }
  } }
})

// The page to sell on, the page to pay on and the store as they are, with a server that is made up. Every name, price and number is too.
const till = { shopId: 1, deviceId: 1 }
const bank: PayChannel = { name: 'ธนาคารสมมติ', method: 'transfer', needsReference: true }
const wallet: PayChannel = { name: 'กระเป๋าสมมติ', method: 'other', needsReference: false }
let sent: ReturnType<typeof setOf>
/** What the server says from now on. */
function says(satang: number, settings: Partial<SaleSettings> = {}) {
  const its = setOf([thing(1, 'Demo Alpha (สมมติ)', {}, [price(satang)])], setOf().lots.slice(0, 1))
  sent = { ...its, serverTime: Date.now(), settings: { ...its.settings, cashRounding: 0, payChannels: [], ...settings } }
}
beforeEach(() => {
  localStorage.clear()
  slow.after = undefined
  says(4_500)
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('fetch', (async (url: string) => (url === '/api/sale-set' ? new Response(JSON.stringify({ ...sent, productCount: 1, lotCount: 1 })) : url === '/api/bill-series' ? new Response(JSON.stringify({ ...till, series: 'A', isLast: true })) : new Response('{}', { status: url.endsWith('changes') ? 422 : 503 }))) as typeof fetch)
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance'] })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

const text = () => document.body.textContent
const dialog = () => document.querySelector('[role=dialog]')?.textContent ?? ''
const shows = (check: () => void | Promise<void>) => until(async () => { await act(async () => {}); await check() })
const button = (name: string) => [...document.querySelectorAll('button')].find((each) => each.textContent.startsWith(name))!
const cash = () => document.querySelector<HTMLInputElement>('[data-cash]')
/** The amount of each other way, and its reference where there is a field for that. */
const others = () => [...document.querySelectorAll('[data-paid]')].map((each) => [each.getAttribute('aria-label'), ...[...each.querySelectorAll('input')].map(({ value }) => value)])
const field = (name: string, at = 0) => document.querySelectorAll<HTMLInputElement>(`[data-paid][aria-label="${name}"] input`)[at]!
const alt = (n: number, more = {}) => press(`${n}`, { alt: true, code: `Digit${n}`, ...more })
const isSold = () => shows(() => expect(dialog()).toContain('เริ่มบิลใหม่'))
const names = (x: unknown): unknown => (Array.isArray(x) ? x.map(names) : typeof x === 'object' && x ? Object.fromEntries(Object.entries(x).map(([name, value]) => [name, names(value)])) : null)

/** Scans one and presses F4. */
async function paying() {
  const bills = openBills()
  const of = (who: number) => <TillPage {...till} deviceCode="A" person={people[who]!} staffName={staffName} bills={bills} />
  const show = await mount(of(1))
  const { db } = openStore()
  onTestFinished(() => db.close())
  await shows(async () => { expect(await db.table('numbers').count()).toBe(1); expect(text()).toContain('ค้นหาหรือยิง Barcode'); expect(text()).not.toContain('ชุดเลขบิล') })
  await scan(codeOf(1))
  await press('F4')
  expect(dialog()).toContain('รับเงินสด')
  const kept = async () => (await db.table<KeptBill>('bills').toArray()).map(({ content }) => content)
  return { kept, db, lock: () => show(null), unlock: () => show(of(1)), as: (who: number) => show(of(who)) }
}
const paid = (method: string, channel: string, amount: number, reference: string | null = null) => ({ method, channel, amount, reference, confirmedBy: 2, tendered: null, change: null })
const inCash = (amount: number, tendered = amount) => ({ method: 'cash', channel: 'เงินสด', amount, reference: null, confirmedBy: null, tendered, change: tendered - amount })

test.each([[1, 'promptpay', 'พร้อมเพย์'], [2, 'transfer', 'โอนเงิน'], [3, 'card', 'บัตร']] as const)('PAY-01/S40 PAY-01/S44 PAY-01/S46 PAY-01/S47 PAY-05/S21 Alt+%i and Enter pay all of it by %s in a shop that named no way itself, and nothing is said of cash', async (n, method, channel) => {
  says(4_510, { cashRounding: 100 })
  const { kept } = await paying()
  await alt(n)
  expect([others(), cash(), dialog().includes('ดูว่าเงินเข้าจริงแล้วก่อนกดรับเงิน')]).toEqual([[[channel, '45.10']], null, true])
  await press('Enter')
  await isSold()
  expect(await kept()).toMatchObject([{ total: 4_510, rounding: 0, payments: [paid(method, channel, 4_510)] }])
  for (const words of ['เงินสด', 'เงินทอน', 'ปัดเศษ', 'ไม่ทราบ']) expect(dialog()).not.toContain(words)
  expect(dialog()).toContain(`${channel}45.10`)
})
test('PAY-02/S10 a way with a number of PromptPay sells as before, and nothing of the number is in the bill or on the page', async () => {
  const promptpayId = '0800001234'
  says(4_500, { payChannels: [{ name: 'พร้อมเพย์สมมติ', method: 'promptpay', needsReference: false, promptpayId }] })
  const { kept, db } = await paying()
  expect(JSON.stringify(await Promise.all(db.tables.map((each) => each.toArray())))).toContain(promptpayId) // in the set, for later
  await alt(1)
  expect(text()).not.toContain(promptpayId)
  await press('Enter')
  await isSold()
  expect(await kept()).toMatchObject([{ payments: [paid('promptpay', 'พร้อมเพย์สมมติ', 4_500)] }])
  expect(JSON.stringify(await db.table('bills').toArray()) + text()).not.toContain(promptpayId)
})
test('PAY-01/S40 PAY-01/S43 PAY-01/S44 with the mouse, in a way of the shop: twice on it is one payment, another one takes its place, and out of the bill it is cash again', async () => {
  says(4_500, { payChannels: [wallet, bank, { ...bank, name: 'วิธีใหม่สมมติ', method: 'sham' }] })
  const { kept } = await paying()
  expect([...find('[aria-label=จ่ายวิธีอื่น]').querySelectorAll('button')].map((each) => each.textContent)).toEqual([wallet.name, bank.name])
  for (const name of [bank.name, bank.name]) { await pass(300); await click(button(name)) }
  expect(others()).toEqual([[bank.name, '45.00', '']])
  await pass(300)
  await click(button(wallet.name))
  expect(others()).toEqual([[wallet.name, '45.00']])
  await pass(300)
  await click(find(`[aria-label="เอา ${wallet.name} ออก"]`))
  expect([others(), cash()!.value, document.activeElement === cash()]).toEqual([[], '45.00', true])
  await pass(300)
  await click(button(wallet.name))
  await pass(300)
  await click(button('รับเงิน'))
  await act(async () => { find('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) })
  await isSold()
  expect(await kept()).toMatchObject([{ payments: [paid('other', wallet.name, 4_500)] }])
})
// 45.00, of which 20.00 came in cash. The third one: what comes after two other ways that are there already.
test.each([[1, []], [2, []], [2, [['บัตร', '5']]]] as const)('PAY-01/S43 cash that somebody typed stays when a way is chosen again, or another one: Alt+%i after %j', async (n, first) => {
  const { kept } = await paying()
  for (const [name, amount] of first) { await alt(3); await choose(field(name), amount) }
  await choose(cash()!, '20')
  const rest = first.length ? '20.00' : '25.00'
  await alt(1)
  for (const _ of [1, 2]) {
    await alt(n)
    expect([others(), cash()!.value, dialog().includes('เงินทอน0.00')]).toEqual([[...first, [n === 1 ? 'พร้อมเพย์' : 'โอนเงิน', rest]], '20', true])
  }
  await press('Enter')
  await press('Enter')
  await isSold()
  expect(((await kept())[0] as { payments: object[] }).payments.at(-1)).toEqual(inCash(2_000))
})
test('PAY-01/S42 PAY-01/S43 an amount that is too much or empty is made right by choosing a way again, and what is left keeps the focus when one is taken out', async () => {
  await paying()
  await alt(1)
  for (const [typed, n, name] of [['450', 2, 'โอนเงิน'], ['', 2, 'โอนเงิน'], ['', 1, 'พร้อมเพย์']] as const) {
    await choose([...document.querySelectorAll<HTMLInputElement>('[data-paid] input')].at(-1)!, typed)
    await alt(n)
    expect(others()).toEqual([[name, '45.00']])
  }
  await choose(field('พร้อมเพย์'), '20')
  await alt(3)
  await choose(field('พร้อมเพย์'), '45')
  await pass(300)
  await click(find('[aria-label="เอา บัตร ออก"]'))
  expect([others(), document.activeElement === field('พร้อมเพย์')]).toEqual([[['พร้อมเพย์', '45']], true])
})
test('PAY-01/S40 a press just after the page came chooses nothing, and Alt with a number that is held down or has no way types nothing', async () => {
  await paying()
  await alt(1, { after: 100 })
  await click(button('บัตร'))
  expect(others()).toEqual([])
  const isStopped: boolean[] = []
  const hear = (event: KeyboardEvent) => isStopped.push(event.defaultPrevented)
  addEventListener('keydown', hear)
  await alt(1)
  await alt(2, { repeat: true })
  await alt(9)
  removeEventListener('keydown', hear)
  expect([others(), isStopped]).toEqual([[['พร้อมเพย์', '45.00']], [true, true, true]])
})
test('PAY-01/S45 the Enter of a slow scanner in the field for the reference does not close the bill', async () => {
  says(4_500, { payChannels: [bank] })
  const { kept } = await paying()
  await alt(1)
  await act(async () => field(bank.name, 1).focus())
  for (const key of ['1', '2', '3', 'Enter', 'Enter']) await press(key, { after: 60 })
  await act(settled)
  expect([await kept(), document.activeElement === button('รับเงิน')]).toEqual([[], true])
  await press('Enter')
  await isSold()
})
test('PAY-01/S44 a shop whose ways this page does not know has cash alone', async () => {
  says(4_500, { payChannels: [{ ...bank, method: 'sham' }] })
  await paying()
  expect([document.querySelector('[aria-label=จ่ายวิธีอื่น]'), dialog().includes('พร้อมเพย์')]).toEqual([null, false])
})
test('PAY-01/S40 PAY-01/S49 a scanner chooses no way to pay and changes no amount', async () => {
  await paying()
  await press('Insert')
  await alt(1, { after: 5 })
  await press('1', { alt: true, code: 'Numpad1' })
  expect(others()).toEqual([])
  await alt(1)
  await choose(field('พร้อมเพย์'), '20')
  await scan(codeOf(1))
  expect([others(), cash()!.value, dialog().includes('ยังไม่ได้ใส่สินค้าที่ยิง')]).toEqual([[['พร้อมเพย์', '20']], '25.00', true])
})

test('PAY-01/S41 PAY-01/S45 PAY-01/S47 PAY-05/S20 PAY-05/S21 a bill that is paid in two ways and rounded, from the scan to what is sent: cash is rounded and not the total', async () => {
  says(10_050, { cashRounding: 100, payChannels: [bank] })
  const { kept } = await paying()
  for (const words of ['ยอดบิล100.50', 'ปัดเศษ-0.50', 'รับเป็นเงินสด100.00']) expect(dialog()).toContain(words)
  await alt(1)
  await choose(field(bank.name), '50.25')
  for (const words of ['ยอดบิล100.50', 'ปัดเศษ-0.25', 'เหลือรับเป็นเงินสด50.00', 'ยังไม่ได้ใส่เลขอ้างอิง', 'ห้ามใส่เลขบัตรหรือเลขบัญชี']) expect(dialog()).toContain(words)
  await choose(field(bank.name, 1), ' REF-สมมติ ')
  expect(dialog()).not.toContain('ยังไม่ได้ใส่เลขอ้างอิง')
  // Enter goes to the cash first, which nobody took yet.
  await press('Enter')
  await act(settled)
  expect([document.activeElement === cash(), cash()!.value, await kept()]).toEqual([true, '50.00', []])
  await choose(cash()!, '49')
  expect(dialog()).toContain('ขาด 1.00')
  await act(async () => field(bank.name).focus())
  await press('Enter')
  expect(document.activeElement === cash()).toBe(true)
  await choose(cash()!, '100')
  await press('Enter')
  await isSold()
  const [bill] = await kept()
  expect(bill).toMatchObject({ total: 10_050, rounding: -25, payments: [paid('transfer', bank.name, 5_025, 'REF-สมมติ'), inCash(5_000, 10_000)] })
  // What the server takes, as POST /api/bills says it in api/openapi.yaml: every name of this file and no other.
  const file = JSON.parse(readFileSync(`${import.meta.dirname}/../../../../test/cases/sent-bill.json`, 'utf8')) as { bill: { payments: object[] } }
  const [each] = file.bill.payments
  expect(names({ ...bill, discount: null, lines: [] })).toEqual(names({ ...file.bill, discount: null, lines: [], payments: [each, each], approvals: [] }))
  for (const words of ['ยอด100.50', 'ปัดเศษ-0.25', `${bank.name}50.25อ้างอิง REF-สมมติ`, 'รับเงินสด100.00', 'เงินทอน50.00']) expect(dialog()).toContain(words)
})
test('PAY-01/S41 PAY-01/S45 cash that is not enough stays, the way that comes after it takes the rest, and a missing reference stops nothing', async () => {
  says(4_500, { payChannels: [bank] })
  const { kept } = await paying()
  await choose(cash()!, '20')
  await alt(1)
  expect([others(), cash()!.value]).toEqual([[[bank.name, '25.00', '']], '20'])
  await press('Enter')
  await press('Enter')
  await isSold()
  expect(await kept()).toMatchObject([{ payments: [paid('transfer', bank.name, 2_500), inCash(2_000)] }])
})
test('PAY-01/S42 too much in another way, an amount that is none and too many payments sell nothing and say why', async () => {
  const { kept } = await paying()
  await alt(1)
  for (const [typed, words] of [['45.01', 'เกินยอดไป 0.01'], ['', 'ใส่ยอดที่รับทาง พร้อมเพย์'], ['0', 'ใส่ยอดที่รับทาง พร้อมเพย์'], ['ก', 'ใส่ยอดที่รับทาง พร้อมเพย์']] as const) {
    await choose(field('พร้อมเพย์'), typed)
    expect(dialog()).toContain(words)
    await pass(300)
    await act(async () => { find<HTMLFormElement>('form').requestSubmit() })
    await act(settled)
    expect([await kept(), dialog().includes('รับเงิน')]).toEqual([[], true])
  }
  await choose(field('พร้อมเพย์'), '1')
  for (let i = 0; i < 9; i++) {
    await pass(300)
    await click(button('บัตร'))
    await choose([...document.querySelectorAll<HTMLInputElement>('[data-paid] input')].at(-1)!, '1')
  }
  expect([others().length, dialog().includes('ไม่เกิน 10 รายการ')]).toEqual([10, true])
})

const of = (content: object) => waysOf({ content } as unknown as KeptBill)
test('PAY-01/S47 what a kept bill says of its payments, also one of before and one that is damaged', () => {
  const [none, card] = [{ others: [], hasCash: true }, paid('card', 'บัตรสมมติ', 100)]
  expect(of({ cash: { amount: 1, tendered: 1, change: 0 } })).toEqual({ ...none, rounding: 0 })
  expect(of({ rounding: -25, payments: [inCash(100), card] })).toEqual({ others: [{ channel: 'บัตรสมมติ', amount: 100, reference: null }], hasCash: true, rounding: -25 })
  expect(of({ rounding: 0, payments: [{ ...card, channel: 5, amount: '100' }] })).toEqual({ others: [{ channel: 'ช่องทางไม่ทราบ', amount: null, reference: null }], hasCash: false, rounding: 0 })
  for (const payments of [undefined, null, 'card', [], [null], [card, 'cash'], [{ ...card, method: 5 }]]) expect(of({ payments }), JSON.stringify(payments)).toEqual({ ...none, rounding: null })
})
test('PAY-01/S48 paid again in another way after no answer came, it is one bill, and what is shown is how the first one was paid', async () => {
  const { kept } = await paying()
  slow.after = async () => { throw new Error('made up') }
  await alt(1)
  await press('Enter')
  await shows(() => expect(dialog()).toContain('ไม่รู้ว่าบิลนี้ขายแล้วหรือยัง'))
  await click(find('[aria-label="เอา พร้อมเพย์ ออก"]'))
  await choose(cash()!, '100')
  await press('Enter')
  await isSold()
  for (const words of ['ไม่ได้ขายซ้ำ', 'บิลที่เก็บจริงจ่ายตามข้างล่าง', 'พร้อมเพย์45.00']) expect(dialog()).toContain(words)
  expect([dialog().includes('รับเงินสด'), await kept()]).toMatchObject([false, [{ payments: [paid('promptpay', 'พร้อมเพย์', 4_500)] }]])
})
test.each([[true], [false]])('PAY-01/S48 the answer to the payment before comes while somebody takes the money again, and the page says that it is not of this one. Pressed already: %s', async (isPressed) => {
  const { kept, lock, unlock } = await paying()
  let go: (() => void) | undefined
  slow.after = () => new Promise((done) => { go = done })
  await choose(cash()!, '100')
  await press('Enter')
  await until(() => expect(go).toBeTruthy())
  await lock()
  await unlock()
  await shows(() => expect(text()).toContain('กลับมาขายต่อ'))
  await click(button('ยังไม่ได้รับเงิน กลับมาขายต่อ'))
  await press('F4')
  await alt(1)
  let second: (() => void) | undefined
  if (isPressed) {
    slow.after = () => new Promise((done) => { second = done })
    await press('Enter')
    await until(() => expect(second).toBeTruthy())
  }
  await act(async () => { go!(); await settled() })
  await act(async () => { second?.(); await settled() })
  await isSold()
  for (const words of ['ไม่ได้ขายซ้ำ', 'ไม่ใช่ที่เพิ่งกด', 'รับเงินสด100.00', 'เงินทอน55.00']) expect(dialog()).toContain(words)
  expect(await kept()).toHaveLength(1)
})
test('PAY-01/S51 what somebody typed before the page to pay on went away is told once, and how much it was only to them', async () => {
  const { kept, lock, unlock, as } = await paying()
  const words = 'เงินที่ลูกค้าโอนหรือรูดแล้ว อย่ารับซ้ำ'
  // Cash alone is not told.
  await choose(cash()!, '20')
  await press('Escape')
  await shows(() => expect(dialog()).toBe(''))
  expect(text()).not.toContain(words)
  await press('F4')
  await alt(1)
  await choose(field('พร้อมเพย์'), '20')
  await press('Escape')
  await shows(() => expect(text()).toContain(words))
  expect(text()).toContain('พร้อมเพย์ 20.00')
  await click(button('รับทราบ'))
  expect(text()).not.toContain(words)
  await press('F4')
  await alt(3)
  await lock()
  await as(0)
  await shows(() => expect(text()).toContain(words))
  expect([text().includes('บัตร'), text().includes('ถามคนที่รับเงินก่อน')]).toEqual([false, true])
  await unlock()
  await shows(() => expect(text()).toContain('บัตร 45.00'))
  await press('F4')
  await press('Escape')
  await shows(() => expect(dialog()).toBe(''))
  expect([text().includes(words), await kept()]).toEqual([false, []])
})
test('PAY-01/S49 a lock while a bill with two payments is kept ends with one bill, and whoever comes back sees both', async () => {
  const { kept, lock, unlock } = await paying()
  let go: (() => void) | undefined
  slow.after = () => new Promise((done) => { go = done })
  await alt(3)
  await choose(field('บัตร'), '20')
  await press('Enter')
  await press('Enter')
  await until(() => expect(go).toBeTruthy())
  await lock()
  await act(async () => { go?.(); await settled() })
  await unlock()
  await isSold()
  for (const words of ['บัตร20.00', 'รับเงินสด25.00']) expect(dialog()).toContain(words)
  expect(dialog()).not.toContain('ไม่ใช่ที่เพิ่งกด')
  expect(await kept()).toHaveLength(1)
})

test('PAY-05/S20 with rounding a bill in cash is still F4, Enter and Enter, and what was rounded off is kept apart from the total', async () => {
  says(4_510, { cashRounding: 50 })
  const { kept } = await paying()
  expect([cash()!.value, dialog().includes('ยอดบิล45.10ปัดเศษ-0.10รับเป็นเงินสด45.00')]).toEqual(['45.00', true])
  await press('Enter')
  await isSold()
  expect(await kept()).toMatchObject([{ total: 4_510, rounding: -10, payments: [inCash(4_500)] }])
  await press('Enter')
  expect(dialog()).toBe('')
})
test.each([[true], [false]])('PAY-05/S22 when the shop rounds in another way since, nothing is sold for what was shown, also when the page did not read it yet: %s', async (isRead) => {
  says(4_510, { cashRounding: 50 })
  const { kept, db } = await paying()
  if (isRead) {
    await alt(1)
    await choose(field('พร้อมเพย์'), '20')
    await press('Enter')
    says(4_510, { cashRounding: 0 })
    await pass(every)
    await shows(async () => expect((await db.table('sale').toArray()).some((row) => (row as { settings?: SaleSettings }).settings?.cashRounding === 0)).toBe(true))
    await act(settled)
    await press('Enter')
    await shows(() => expect(dialog()).toContain('ร้านเปลี่ยนการปัดเศษเงินสดตอนที่กดไปรับเงิน'))
    expect([dialog().includes('บิลนี้ยังไม่ได้ขาย'), await kept()]).toEqual([true, []])
    // PAY-01/S51: what the customer transferred already is told here too.
    for (const words of ['อย่ารับซ้ำ', 'พร้อมเพย์ 20.00']) expect(dialog()).toContain(words)
    await pass(1_000)
    await click(button('ไปรับเงิน 45.10'))
    expect(cash()!.value).toBe('45.10')
    return
  }
  // Not by Dexie, so that the page does not hear of it.
  const raw = await new Promise<IDBDatabase>((done) => { const open = indexedDB.open('pharmaflow'); open.onsuccess = () => done(open.result) })
  const rows = raw.transaction('sale', 'readwrite').objectStore('sale')
  rows.getAll().onsuccess = ({ target }) => { for (const row of (target as IDBRequest<{ settings?: SaleSettings }[]>).result) if (row.settings) { row.settings.cashRounding = 0; rows.put(row) } }
  raw.close()
  await press('Enter')
  for (let i = 0; i < 10; i++) { await act(settled); await pass(250) }
  await shows(() => expect(dialog()).toContain('ยังไม่ได้ขาย อย่าเพิ่งรับเงิน'))
  expect(await kept()).toEqual([])
  // No cash, so nothing to round.
  await alt(1)
  await press('Enter')
  await isSold()
  expect(await kept()).toHaveLength(1)
})
test.each([[undefined, true], [10, true], [0, false]])('PAY-05/S23 a step of %s: nothing is rounded, and that nobody knows is said: %s', async (cashRounding, isSaid) => {
  says(4_510, { cashRounding })
  await paying()
  expect([cash()!.value, dialog().includes('ไม่ทราบว่าร้านปัดเศษเงินสดหรือไม่'), dialog().includes('ปัดเศษ-')]).toEqual(['45.10', isSaid, false])
})

const isSaid = () => dialog().includes('ยังไม่ได้เลือก พร้อมเพย์')
// The ways that were chosen before, and what somebody does about it.
test.each([[[], 'พอดี'], [[], 'choose'], [[], '100'], [[2], 'choose']] as const)('PAY-05/S44 a way that was pressed too soon, after %j: that is said, and Enter keeps no bill before somebody chooses again: %s', async (first, then) => {
  const { kept } = await paying()
  for (const n of first) await alt(n)
  await alt(1, { after: 100 })
  expect([others().map(([name]) => name), isSaid()]).toEqual([first.map(() => 'โอนเงิน'), true])
  await press('Enter')
  // A scanner changes the field for cash, and puts it back.
  if (!first.length) await scan(codeOf(1))
  await press('Enter')
  await pass(300)
  await click(button('รับเงิน'))
  await act(settled)
  expect([await kept(), isSaid()]).toEqual([[], true])
  if (then === 'choose') await alt(1)
  else if (then === '100') await choose(cash()!, '100')
  else await click(button(then))
  expect(isSaid()).toBe(false)
  await press('Enter')
  await isSold()
  expect(await kept()).toMatchObject([{ payments: [then === 'choose' ? paid('promptpay', 'พร้อมเพย์', 4_500) : inCash(4_500, then === '100' ? 10_000 : 4_500)] }])
})
test('PAY-05/S44 the same way twice in a hurry was meant once, and nothing is said', async () => {
  const { kept } = await paying()
  await alt(1)
  await alt(1, { after: 100 })
  expect(dialog()).not.toContain('ยังไม่ได้เลือก')
  await press('Enter')
  await isSold()
  expect(await kept()).toMatchObject([{ payments: [paid('promptpay', 'พร้อมเพย์', 4_500)] }])
})
const tooSoon = async (how: 'Alt' | 'click', n: 1 | 2) => { if (how === 'Alt') return alt(n, { after: 100 }); await pass(100); return click(button(n === 1 ? 'พร้อมเพย์' : 'โอนเงิน')) }
test.each(['Alt', 'click'] as const)('PAY-05/S44 a way chosen too soon by %s, just after the page came: neither Enter nor the button keeps a bill in cash', async (how) => {
  const { kept } = await paying()
  await tooSoon(how, 1)
  await pass(300)
  await click(button('รับเงิน'))
  await act(async () => cash()!.focus())
  await press('Enter')
  await act(settled)
  expect([await kept(), isSaid()]).toEqual([[], true])
  await click(button('พร้อมเพย์'))
  await press('Enter')
  await isSold()
  expect(await kept()).toMatchObject([{ payments: [paid('promptpay', 'พร้อมเพย์', 4_500)] }])
})
// What somebody does to the way that was there already.
test.each([['Alt', 'remove'], ['Alt', 'edit'], ['click', 'remove'], ['click', 'edit']] as const)('PAY-05/S44 another way chosen too soon by %s stays unpaid and said after %s', async (how, then) => {
  const { kept } = await paying()
  await alt(2)
  await tooSoon(how, 1)
  await pass(300)
  if (then === 'remove') await click(find('[aria-label="เอา โอนเงิน ออก"]'))
  else await choose(field('โอนเงิน'), '20')
  for (const _ of [1, 2, 3]) await press('Enter')
  await click(button('รับเงิน'))
  await act(settled)
  expect([await kept(), isSaid()]).toEqual([[], true])
  await alt(1)
  expect([others(), isSaid()]).toEqual([then === 'remove' ? [['พร้อมเพย์', '45.00']] : [['โอนเงิน', '20'], ['พร้อมเพย์', '25.00']], false])
})
test('PAY-05/S44 the same cash typed again says that it is cash, and a code that was scanned does not', async () => {
  const { kept } = await paying()
  await alt(1, { after: 100 })
  // As a browser does it: each key changes the field.
  const type = async (typed: string, after: number) => { for (const [i, key] of [...typed].entries()) { await press(key, { after: i ? after : 300 }); cash()!.value = ''; await choose(cash()!, typed.slice(0, i + 1)) } }
  await type(codeOf(1), 5)
  await press('Enter', { after: 5 })
  expect([cash()!.value, isSaid()]).toEqual(['45.00', true])
  await type('45.00', 120)
  expect([cash()!.value, isSaid()]).toEqual(['45.00', false])
  await press('Enter')
  await isSold()
  expect(await kept()).toMatchObject([{ payments: [inCash(4_500)] }])
})
test('PAY-05/S44 the second press of two that lands on another way was meant once', async () => {
  await paying()
  await alt(2)
  await click(button('พร้อมเพย์'), { detail: 2 })
  expect([others(), isSaid()]).toEqual([[['โอนเงิน', '45.00']], false])
  // Out of the bill, and at once the same way again: that is a choice, and was not taken.
  await pass(300)
  await click(find('[aria-label="เอา โอนเงิน ออก"]'))
  await alt(2, { after: 100 })
  expect([others(), dialog().includes('ยังไม่ได้เลือก โอนเงิน')]).toEqual([[], true])
})
// The numbers that everybody tests cards with. No card has them.
test.each([['4111 1111 1111 1111', true], ['REF ๔๑๑๑-๑๑๑๑-๑๑๑๑-๑๑๑๑', true], ['378282246310005', true], ['4222222222222', true], ['6304000000000000000', true], ['4111111111111112', false], ['000000000000', false], ['00000000000000000000', false], ['REF-สมมติ 1111', false],
  ['4111.1111.1111.1111', true], ['4111/1111_1111–1111', true], ['4111 - 1111 · 1111 • 1111', true], ['4111 1111 1111 1111 12/28', true], ['4111111111111111 123', true], ['สมมติ 004512, 4111-1111-1111-1111 12/28 CVV 123', true],
  ['41111111111111110000', false], ['REF4111111111111111', false], ['4111111111111111A', false], ['4111 1111 ก 1111 1111', false]])('PAY-05/S45 whether %s may be the number of a card: %s', (typed, is) => {
  expect(isLikeCard(typed)).toBe(is)
})
test('PAY-05/S45 the number of a card in the field for the reference is warned of beside it and not kept, and the bill is sold', async () => {
  says(4_500, { payChannels: [bank] })
  const { kept } = await paying()
  await alt(1)
  await choose(field(bank.name, 1), '4111 1111 1111 1111')
  expect(find('[data-paid]').textContent).toMatch(/อย่าใส่เลขบัตร.*ใส่แค่ท้ายเลขแทนได้.*รับเงินได้/)
  await act(async () => field(bank.name).focus())
  await press('Enter')
  await isSold()
  expect([await kept(), dialog().includes('4111')]).toMatchObject([[{ payments: [paid('transfer', bank.name, 4_500)] }], false])
})

test('POS-02/S144 Tab goes from the amount to the reference, and only then to the button that takes the way out', async () => {
  says(4_500, { payChannels: [bank] })
  await paying()
  await alt(1)
  expect(document.activeElement).toBe(field(bank.name))
  await press('Tab')
  expect(document.activeElement).toBe(field(bank.name, 1))
  await press('Tab')
  expect(document.activeElement).toBe(find(`[aria-label="เอา ${bank.name} ออก"]`))
})
