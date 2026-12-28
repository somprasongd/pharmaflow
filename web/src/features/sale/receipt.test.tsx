// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { act } from 'react'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import type { KeptBill } from '@/local/bill'
import { openBills } from '@/local/open-bill'
import { receiptStore } from '@/local/receipt'
import { formKey } from '@/local/sale-data'
import { openStore } from '@/local/store'
import { codeOf, people, setOf, staffName } from '@/samples/sale'
import { click, find, mount, pass, press, scan, settled, until } from '@/ui/testing'
import { ourDay, TillPage } from './till-page'

// The page to sell on and the store as they are, with a server and a page to print on that are made up. So is every name, price and number.
const till = { shopId: 1, deviceId: 1 }
let set: ReturnType<typeof setOf>
/** What came on paper each time. */
let out: string[]
const paper = () => document.querySelector('.paper')?.textContent ?? ''
const print = vi.fn<() => void>()
beforeEach(() => {
  localStorage.clear()
  out = []
  // As a browser: the page is told before whatever is printed.
  print.mockReset().mockImplementation(() => { dispatchEvent(new Event('beforeprint')); out.push(paper()) })
  vi.stubGlobal('print', print)
  set = { ...setOf(), serverTime: Date.now() }
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('fetch', (async (url: string) => (url === '/api/sale-set' ? Response.json({ ...set, productCount: set.products.length, lotCount: set.lots.length }) : url === '/api/bill-series' ? Response.json({ ...till, series: 'A', isLast: true }) : new Response('', { status: 503 }))) as typeof fetch)
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance'] })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

const dialog = () => [...document.querySelectorAll('[role=dialog]')].at(-1)?.textContent ?? ''
const shows = (check: () => void | Promise<void>) => until(async () => { await act(async () => {}); await check() })
const button = (name: string) => [...document.querySelectorAll('button')].find((each) => each.textContent.startsWith(name) && (name !== 'ใบเสร็จ' || each.textContent === name))!
const preview = () => find('[aria-label^=ตัวอย่างใบเสร็จ]').textContent

async function open(who = 0) {
  const [bills, day] = [openBills(), ourDay()]
  day.tell(true)
  const show = await mount(<TillPage {...till} deviceCode="A" person={people[who]!} staffName={staffName} bills={bills} day={day} />)
  const { db } = openStore()
  onTestFinished(() => db.close())
  await shows(async () => { expect(await db.table('numbers').count()).toBe(1); expect(button('ใบเสร็จล่าสุด')).toBeDefined(); expect(document.body.textContent).not.toContain('ชุดเลขบิล') })
  return { db, close: () => show(null), kept: () => db.table<KeptBill>('bills').toArray() }
}
async function sell() {
  await scan(codeOf(1))
  await press('F4')
  await press('Enter')
  await shows(() => expect(dialog()).toContain('เริ่มบิลใหม่'))
}
async function receipt(from = 'ใบเสร็จ') {
  await pass(300)
  await click(button(from))
  await shows(() => expect(dialog()).not.toContain('กำลังอ่านบิล'))
}
async function printed(times: number) {
  await click(button('พิมพ์'))
  await shows(() => { expect(print).toHaveBeenCalledTimes(times); expect(button('พิมพ์').hasAttribute('aria-disabled')).toBe(false) })
}

test('BIL-02/S1 BIL-02/S2 the receipt is one more button: Enter still begins the next bill, also after it, and a scan or a press too soon opens and prints nothing', async () => {
  const { kept } = await open()
  await sell()
  await click(button('ใบเสร็จ'))
  expect(dialog()).toContain('เริ่มบิลใหม่')
  await receipt()
  expect(preview()).toContain('ใบเสร็จรับเงิน')
  await scan(codeOf(1))
  await shows(() => expect(dialog()).toContain('ยังไม่ได้ใส่สินค้าที่ยิง'))
  expect([print.mock.calls.length, !!preview()]).toEqual([0, true])
  await press('Escape')
  await pass(20)
  expect([dialog().includes('เริ่มบิลใหม่'), document.activeElement === button('เริ่มบิลใหม่')]).toEqual([true, true])
  await press('Enter')
  await shows(() => expect(document.querySelector('[role=dialog]')).toBeNull())
  await sell()
  expect(await kept()).toHaveLength(2)
})

test('BIL-02/S3 BIL-02/S4 BIL-02/S6 BIL-02/S8 the first receipt is no copy, and every one after it is, also when the page was loaded again and the shop has another name', async () => {
  const { close, db } = await open()
  await sell()
  await receipt()
  expect(preview()).not.toContain('สำเนา')
  let wasKept: Promise<KeptBill | undefined> | undefined
  print.mockImplementationOnce(() => { dispatchEvent(new Event('beforeprint')); out.push(paper()); wasKept = db.table<KeptBill>('bills').toCollection().first() })
  await printed(1)
  expect((await wasKept)?.hasReceipt).toBe(true)
  expect(out[0]).toContain('ร้านสมมติ')
  expect(out[0]).not.toContain('สำเนา')
  expect([preview().includes('สำเนา'), dialog().includes('ไม่รู้ว่ากระดาษออกหรือไม่'), document.body.textContent.includes('พิมพ์แล้ว')]).toEqual([true, true, false])
  await printed(2)
  await press('Escape')
  await receipt()
  expect(preview()).toContain('สำเนา')
  await press('Escape')
  await press('Enter')
  await close()
  expect(await db.table('sale').update(formKey, { shop: { ...set.shop, name: 'ชื่อใหม่สมมติ' } })).toBe(1)
  await open(1)
  await receipt('ใบเสร็จล่าสุด')
  await printed(3)
  for (const each of out.slice(1)) expect(each).toMatch(/ร้านสมมติ.*สำเนา/)
  await press('Escape')
  await scan(codeOf(1))
  expect(button('ใบเสร็จล่าสุด')).toBeUndefined()
})

test('BIL-02/S3 the last bill is of the last series and of this very device, and one that nobody can read is told', async () => {
  const { db, kept } = await open()
  await receipt('ใบเสร็จล่าสุด')
  expect(dialog()).toContain('เครื่องนี้ยังไม่มีบิล')
  await press('Escape')
  await sell()
  const [bill] = await kept()
  const period = bill!.no.slice(0, 10)
  const add = (series: string, n: number, more: object = {}) => { const no = `${period}-${series}-${`${n}`.padStart(6, '0')}`; return db.table('bills').add({ ...bill, id: `${no}${JSON.stringify(more)}`, series, seq: n, no, content: { ...bill!.content, no }, ...more }) }
  for (const [series, n] of [['A2', 9], ['A10', 1], ['A10', 2]] as const) await add(series, n)
  await add('A10', 3, { shopId: 2 })
  await add('A10', 4, { deviceId: 2 })
  await add('A11', 5, { installation: 'other' })
  const { last } = receiptStore(openStore())
  expect(await last({ ...till, installation: 'this' })).toMatchObject({ is: 'found', bill: { no: `${period}-A10-000002` } })
  await add('A12', 1, { content: null })
  expect(await last(till)).toEqual({ is: 'unread' })
})

test('BIL-02/S5 what cannot be kept is printed as a copy, and so is a bill that is not here any more', async () => {
  const { db } = await open()
  await sell()
  await receipt()
  await db.table('bills').clear()
  await printed(1)
  expect(out[0]).toContain('สำเนา')
  const { isFirst } = receiptStore({ ...openStore(), inOne: async () => ({ is: 'failed', because: 'storage', error: '' }) })
  expect(await isFirst('any')).toBe(false)
})

test('BIL-02/S4 of two tabs that print at once only one has the first', async () => {
  const { kept } = await open()
  await sell()
  const [{ id } = { id: '' }] = await kept()
  expect((await Promise.all([1, 2].map(() => receiptStore(openStore()).isFirst(id)))).toSorted()).toEqual([false, true])
})

test.each([['does nothing', () => {}], ['fails', () => { throw new Error('made up') }]])('BIL-02/S6 the bill is kept and the next one is sold when the browser %s', async (_, happens) => {
  const { kept } = await open()
  await sell()
  await receipt()
  print.mockImplementation(happens)
  await printed(1)
  expect(dialog()).toContain('เบราว์เซอร์ไม่เปิดหน้าต่างพิมพ์')
  await press('Escape')
  await press('Enter')
  await sell()
  expect((await kept()).map(({ content }) => content.total)).toEqual([4_500, 4_500])
})

test('BIL-02/S7 the menu of the browser prints no receipt, and nothing is printed for somebody who is gone', async () => {
  const { close } = await open()
  await sell()
  await receipt()
  expect(paper()).toContain('ยังไม่ใช่ใบเสร็จ')
  await printed(1)
  expect([paper().includes('ยังไม่ใช่ใบเสร็จ'), paper().includes('ร้านสมมติ')]).toEqual([true, false])
  await act(async () => { button('พิมพ์').click() })
  await close()
  await settled()
  expect(print).toHaveBeenCalledOnce()
})

test.each([true, null])('BIL-02/S13 when the bill says %s about VAT there is nothing to print', async (vatRegistered) => {
  set = { ...set, shop: { ...set.shop, vatRegistered } }
  await open()
  await sell()
  await receipt()
  expect([dialog().includes('ออกใบเสร็จของบิลนี้ไม่ได้'), button('พิมพ์'), document.querySelector('.paper')]).toEqual([true, undefined, null])
})

test('BIL-02/S14 80 mm at first, and then what somebody chose on this device, also when nothing can be kept', async () => {
  await open()
  await sell()
  await receipt()
  const chosen = () => find('[role=radio][aria-checked=true]').textContent
  const choose = (name: string) => click([...document.querySelectorAll<HTMLElement>('[role=radio]')].find((each) => each.textContent === name)!)
  expect(chosen()).toBe('80 มม.')
  await choose('58 มม.')
  await press('Escape')
  await receipt()
  expect([chosen(), !!document.querySelector('[aria-label="ตัวอย่างใบเสร็จ 58 มม."]')]).toEqual(['58 มม.', true])
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new DOMException('', 'QuotaExceededError') })
  await choose('A4')
  await printed(1)
  expect([chosen(), out.length]).toEqual(['A4', 1])
})
