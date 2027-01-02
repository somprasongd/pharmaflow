// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { readFileSync } from 'node:fs'
import { act } from 'react'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import { saleClock } from '@/local/clock'
import { keepSending, rest } from '@/local/bill-send'
import { drugSet } from '@/local/drug-sample'
import { openBills, type OpenBills } from '@/local/open-bill'
import { every, type Held } from '@/local/sale-pull'
import type { Numbers } from '@/local/series-pull'
import { openStore } from '@/local/store'
import { formatDateTime } from '@/ui/dates'
import type { SaleSet } from '@/local/sale-data'
import type { saleStore } from '@/local/sale-store'
import { Round } from '@/ui/round'
import { choose, click, find, mount, scan, settled, until } from '@/ui/testing'
import { TillPage } from './till-page'
import { notesOf, whyNothing } from './till-words'

const reading = vi.hoisted((): { until?: Promise<void> | undefined; go: () => void } => ({ go: () => {} }))
vi.mock('@/local/sale-store', async (original) => {
  const real = await original<{ saleStore: typeof saleStore }>()
  return { ...real, saleStore: (opened: Parameters<typeof saleStore>[0]) => { const its = real.saleStore(opened); return { ...its, read: async (...who: Parameters<typeof its.read>) => { await reading.until; return its.read(...who) } } } }
})

// Every name, price and number is made up (test/cases/sale-set.json). C costs 10.00 for one.
type Sent = { units: { prices: { satang: number | null }[] }[] }
const file = JSON.parse(readFileSync(`${import.meta.dirname}/../../../../test/cases/sale-set.json`, 'utf8')) as { set: { deviceId: number; products: Sent[] } }
const [minute, code] = [60_000, '2000000000022']
const said = (more = {}) => new Response(JSON.stringify({ ...file.set, serverTime: new Date(server.time()).toISOString(), ...more }))
const dearer = () => file.set.products.map((each) => ({ ...each, units: each.units.map((unit) => ({ ...unit, prices: unit.prices.map((price) => ({ ...price, satang: price.satang && price.satang * 2 })) })) }))
const down = async () => { throw new TypeError('net') }
const refuses = (its: string) => async () => new Response(JSON.stringify({ code: its }), { status: 401 })
const server = { says: vi.fn<typeof fetch>(), series: vi.fn<() => Promise<Response>>(), drugs: vi.fn<() => Promise<Response>>(), bills: vi.fn<() => Promise<Response>>(), time: () => start }

/** The time stands still in all that the page shows and the tests expect, or a minute could pass between the two. Not near the end of a minute, as the page counts on by itself. */
const start = Date.UTC(2026, 11, 24, 7, 5, 10)
/** The clock of this device is this much ahead of the server. */
let ahead = 0
beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('fetch', ((url: string, init) => {
    // Only what changed is asked for in sale-pull.test.ts. Here all of it comes each time.
    if (url === '/api/sale-set/changes') return Promise.resolve(new Response('{}', { status: 422 }))
    if (url === '/api/bill-series') return server.series()
    if (url.startsWith('/api/bills?')) return server.bills()
    return url.startsWith('/api/sale-set/drugs') ? server.drugs() : server.says(url, init)
  }) as typeof fetch)
  server.says.mockReset().mockImplementation(async () => said())
  // With numbers for bills, or nothing can be sold on.
  server.series.mockReset().mockImplementation(async () => new Response(JSON.stringify({ shopId: 1, deviceId: file.set.deviceId, series: 'A', isLast: true })))
  server.drugs.mockReset().mockImplementation(async () => new Response(JSON.stringify(drugSet({ deviceId: file.set.deviceId }))))
  ahead = 0
  vi.spyOn(Date, 'now').mockImplementation(() => start + ahead)
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

const page = (shopId = 1, bills?: OpenBills, onNumbers?: (numbers: Numbers) => void) => <TillPage shopId={shopId} deviceCode="A" onNumbers={onNumbers} bills={bills} person={{ id: 1, seesCost: false, ceiling: 0, sellerPinAt: null }} staffName={() => null} />
const text = () => document.body.textContent
/** Once React has drawn what came. */
const shows = (check: () => void) => until(async () => { await act(async () => {}); check() })
const see = (words: string) => shows(() => { expect(text()).toContain(words) })
const isGone = (words: string) => shows(() => { expect(text()).not.toContain(words) })
const button = (name: string) => [...document.querySelectorAll('button')].find((each) => each.textContent === name)
const pass = (ms: number) => act(async () => { vi.advanceTimersByTime(ms) })
const canSell = () => !!document.querySelector('[role=combobox]')
const total = () => find('[aria-label=ต้องชำระ]').lastChild!.textContent
const clockAt = (by: number) => formatDateTime(new Date(server.time() + by).toISOString())
const titles = () => find('p.sr-only').textContent
/** Opens the page while the server answers, closes it, and lets the server go down. */
async function openedBefore() {
  const show = await mount(page())
  await see('ค้นหาหรือยิง Barcode')
  await act(settled)
  await show(null)
  server.says.mockImplementation(down)
  return () => show(page())
}

test('OFF-01/S121 OFF-01/S126 the page asks for numbers by itself, tells what came of it, and sells into the cart without them', async () => {
  server.series.mockImplementation(refuses('locked'))
  const told: Numbers[] = []
  const show = await mount(page(1, undefined, (numbers) => told.push(numbers)))
  await see('ค้นหาหรือยิง Barcode')
  await until(() => expect(told.at(-1)).toEqual({ series: null, ask: { is: 'locked' } }))
  await scan(code)
  expect(total()).toBe('10.00')
  server.series.mockImplementation(async () => new Response(JSON.stringify({ shopId: 1, deviceId: file.set.deviceId, series: 'A2', isLast: true })))
  dispatchEvent(new Event('online'))
  await until(() => expect(told.at(-1)).toEqual({ series: 'A2', ask: { is: 'taken', series: 'A2' } }))
  expect(total()).toBe('10.00')
  await show(null)
})

test('OFF-01/S56 OFF-01/S57 a page that is opened without the server finds and scans, and says how old the data is', async () => {
  const open = await openedBefore()
  ahead = 125 * minute
  // What the browser says of the net does not count.
  expect(navigator.onLine).toBe(true)
  await open()
  await see('ใช่ไหม')
  await click(button('ใช่ เปิดหน้าขาย')!)
  expect(titles()).toBe('เน็ตหลุด ขายต่อได้')
  expect(text()).toContain('ติดต่อเซิร์ฟเวอร์ไม่ได้มา 2 ชั่วโมง 5 นาที')
  expect(text()).toMatch(/ราคาและยอดคงเหลือ ณ \d+ \S+ 25\d\d \d\d:\d\d/)
  await scan(code)
  expect(total()).toBe('10.00')
  await choose(find<HTMLInputElement>('[role=combobox]'), 'sommut c')
  await see('รูปแบบยา ยาเม็ด')
  ahead += 60 * minute
  await pass(15_000)
  expect(text()).toContain('ติดต่อเซิร์ฟเวอร์ไม่ได้มา 3 ชั่วโมง 5 นาที')
})

test('OFF-01/S56 OFF-01/S57 a new set that comes during a sale keeps the cart and has its price, also after the net is gone', async () => {
  await mount(page())
  await see('ค้นหาหรือยิง Barcode')
  await scan(code)
  expect([total(), titles()]).toEqual(['10.00', ''])
  server.says.mockImplementation(async () => said({ position: 6, products: dearer() }))
  await pass(every)
  await shows(() => { expect(total()).toBe('20.00') })
  server.says.mockImplementation(down)
  await pass(every)
  await see('เน็ตหลุด ขายต่อได้')
  expect(total()).toBe('20.00')
  server.says.mockImplementation(refuses('signed_out'))
  await pass(every)
  await see('เครื่องนี้ไม่ได้เข้าใช้ร้านอยู่ ขายจากข้อมูลเดิมได้')
  expect(titles()).not.toContain('เน็ตหลุด')
  server.says.mockImplementation(async () => said({ position: 7, products: dearer() }))
  await pass(every)
  await isGone('เครื่องนี้ไม่ได้เข้าใช้ร้านอยู่')
  expect([total(), titles()]).toEqual(['20.00', ''])
})

test('OFF-01/S115 a server that says that it is wrong or busy is not a lost net, and the page still sells', async () => {
  await mount(page())
  await see('ค้นหาหรือยิง Barcode')
  for (const [status, title] of [[500, 'เซิร์ฟเวอร์ตอบว่าผิดพลาด ขายต่อได้'], [429, 'ยังไม่ได้ข้อมูลใหม่ ขายต่อได้']] as const) {
    server.says.mockImplementation(async () => new Response('{}', { status }))
    await pass(every)
    await see(title)
    expect([titles(), canSell()]).toEqual([title, true])
  }
})
test('OFF-01/S118 drugs that cannot be asked for are told, and nothing says that they were checked', async () => {
  server.drugs.mockImplementation(async () => new Response('{}', { status: 500 }))
  await mount(page())
  await see('ดึงข้อมูลตัวยาไม่ได้')
  expect(text()).toContain('เครื่องนี้ยังไม่มีข้อมูลตัวยา จึงตรวจยาไม่ได้')
  for (const [says, title] of [[down, 'เน็ตหลุด ขายต่อได้'], [refuses('signed_out'), 'เครื่องนี้ไม่ได้เข้าใช้ร้านอยู่ ขายจากข้อมูลเดิมได้']] as const) {
    server.says.mockImplementation(says)
    await pass(every)
    await see(title)
    expect([titles().includes('ดึงข้อมูลตัวยาไม่ได้'), text().includes('เครื่องนี้ยังไม่มีข้อมูลตัวยา จึงตรวจยาไม่ได้')]).toEqual([true, true])
  }
  server.says.mockImplementation(async () => said())
  server.drugs.mockImplementation(async () => new Response(JSON.stringify(drugSet({ deviceId: file.set.deviceId }))))
  await pass(every)
  await isGone('ดึงข้อมูลตัวยาไม่ได้')
  server.drugs.mockImplementation(down)
  await pass(every)
  await see('ตรวจยาจากข้อมูลเดิม ซึ่งอาจไม่ล่าสุด')
  expect([titles(), canSell()]).toEqual(['ดึงข้อมูลตัวยาไม่ได้', true])
})

test('OFF-01/S58 without a set it says why and what to do, and asks at once when somebody presses', async () => {
  let answer!: () => void
  server.says.mockImplementationOnce(() => new Promise((_, no) => { answer = () => no(new TypeError('net')) }))
  await mount(page())
  await see('กำลังดึงข้อมูลขายครั้งแรก')
  // The words come before the page asks.
  await until(() => expect(answer).toBeTypeOf('function'))
  answer()
  await see('ยังไม่มีข้อมูลขายในเครื่องนี้')
  expect([text().includes('ติดต่อเซิร์ฟเวอร์ไม่ได้'), canSell()]).toEqual([true, false])
  server.says.mockImplementation(async () => said({ products: file.set.products.map((each) => ({ ...each, units: null })) }))
  await click(button('ลองใหม่')!)
  await see('สินค้าที่อ่านไม่ได้: Made-up A, Made-up B, Sommut C และอีก 2 รายการ')
  expect([!!button('โหลดหน้าใหม่'), canSell()]).toEqual([true, false])
  server.says.mockImplementation(async () => said())
  await pass(every)
  await see('ค้นหาหรือยิง Barcode')
  server.says.mockImplementation(refuses('device_revoked'))
  await pass(every)
  await see('เครื่องนี้ถูกเพิกถอนแล้ว')
  expect(canSell()).toBe(false)
})

test('OFF-01/S58 the data of another shop is not sold from', async () => {
  const show = await mount(page())
  await see('ค้นหาหรือยิง Barcode')
  server.says.mockImplementation(down)
  await show(page(2))
  await see('ข้อมูลขายในเครื่องนี้เป็นของสาขาอื่น')
  await see('ติดต่อเซิร์ฟเวอร์ไม่ได้')
  expect(canSell()).toBe(false)
})

const failed = (because: 'no_room' | 'storage' | 'no_answer' | 'newer_page') => ({ is: 'failed', because, error: 'Secret' }) as const
test('OFF-01/S58 OFF-01/S115 every reason has its own words', () => {
  const its: Partial<Held>[] = [
    {}, { pull: { is: 'no_answer' } }, { pull: { is: 'signed_out' } }, { pull: { is: 'busy' } }, { pull: { is: 'server_error' } }, { store: { is: 'other' }, pull: { is: 'no_answer' } }, { store: { is: 'broken' } }, { pull: failed('no_room') }, { store: failed('storage') }, { store: failed('no_answer') }, { store: failed('newer_page') },
    { pull: { is: 'refused', because: 'wrong', wrong: [{ what: 'set', id: null, name: null, because: 'not_all', where: '.lotCount' }] } }, { pull: { is: 'revoked', left: null } }, { pull: { is: 'revoked', left: failed('storage') } },
  ]
  its.push({ store: { is: 'other' }, pull: { is: 'saved' } }, { store: { is: 'broken' }, pull: { is: 'saved' } }, { pull: { is: 'saved' } }, { pull: { is: 'refused', because: 'other_till' } })
  const all = its.map((held) => whyNothing({ set: null, store: null, pull: null, isLasting: null, ...held }))
  expect(new Set(all.map(({ title, text: words }) => title + words)).size).toBe(its.length)
  expect(JSON.stringify(all)).not.toMatch(/Secret|lotCount/)
  // Whatever came of asking, it is not said to be going on, and there is something to press.
  for (const [i, { pull }] of its.entries()) if (pull) expect([all[i]!.text.includes('กำลังดึง'), !!all[i]!.can], JSON.stringify(pull)).toEqual([false, true])
})

test('OFF-01/S59 a store that breaks leaves what was read, and the page says not to close it', async () => {
  await mount(page())
  await see('ค้นหาหรือยิง Barcode')
  await scan(code)
  vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => { throw new DOMException('', 'QuotaExceededError') })
  await pass(every)
  await see('พื้นที่ของเครื่องนี้เต็ม ขายต่อได้ แต่อย่าปิดหน้านี้')
  await scan(code)
  expect([total(), text().includes('แล้วอาจไม่มีข้อมูลขาย')]).toEqual(['20.00', true])
})

test.each([
  [-3 * 60 * minute, 'นาฬิกาของเครื่องนี้ช้ากว่าเซิร์ฟเวอร์', 'ต่างกัน 3 ชั่วโมง'], [49 * 60 * minute, 'นาฬิกาของเครื่องนี้เร็วกว่าเซิร์ฟเวอร์', 'ต่างกัน 2 วัน 1 ชั่วโมง'],
])('OFF-01/S60 a clock that is off by %d says so', async (by, title, words) => {
  ahead = by
  await mount(page())
  await see(title)
  expect(text()).toContain(words)
  expect(text()).toContain(`เครื่องนี้บอก ${clockAt(by)} เซิร์ฟเวอร์บอก ${clockAt(0)}`)
  expect(text()).toContain('เทียบกับนาฬิกาจริงก่อน ถ้าเครื่องนี้ผิด ให้ตั้งเครื่องนี้ให้ตรง')
})

test('OFF-01/S60 a clock that was set back, and a server whose time goes back, are said', async () => {
  await mount(page())
  await see('ค้นหาหรือยิง Barcode')
  server.says.mockImplementation(down)
  ahead = 180 * minute
  await pass(every)
  await see('ติดต่อเซิร์ฟเวอร์ไม่ได้มา 3 ชั่วโมง')
  ahead = 120 * minute
  await pass(every)
  await see('ติดต่อเซิร์ฟเวอร์ไม่ได้มานานเท่าใดไม่ทราบ')
  expect(titles()).toBe('เน็ตหลุด ขายต่อได้ · นาฬิกาของเครื่องนี้ถูกตั้งถอย')
  server.says.mockImplementation(async () => said({ serverTime: new Date(server.time() - 26 * 60 * minute).toISOString() }))
  await pass(every)
  await see('ถอยไป 1 วัน 2 ชั่วโมง')
})

test('OFF-01/S61 without the time of the server a person says that the day is right, and a scanner cannot', async () => {
  const open = await openedBefore()
  ahead = 800 * 24 * 60 * minute
  await open()
  await see('ใช่ไหม')
  const wrong = find('h1').textContent
  await act(async () => button('ใช่ เปิดหน้าขาย')!.focus())
  await scan(code)
  expect(canSell()).toBe(false)
  ahead = 0
  await pass(15_000)
  expect(find('h1').textContent).not.toBe(wrong)
  expect(find('h1').textContent).toContain(`${new Date(Date.now() + 7 * 60 * minute).getUTCFullYear() + 543}`)
  server.says.mockImplementation(async () => said())
  await pass(every)
  await see('ค้นหาหรือยิง Barcode')
})

test('OFF-01/S60 after the time of the server went back, a page that is opened later does not have this device follow it', async () => {
  const show = await mount(page())
  await see('ค้นหาหรือยิง Barcode')
  server.says.mockImplementation(async () => said({ serverTime: new Date(server.time() - 24 * 60 * minute).toISOString() }))
  await pass(every)
  await see('เวลาของเซิร์ฟเวอร์ถอยหลัง')
  await show(null)
  await show(page())
  await see('เทียบกับนาฬิกาจริงก่อน')
  expect(text()).toContain(`เครื่องนี้บอก ${clockAt(0)} เซิร์ฟเวอร์บอก ${clockAt(-24 * 60 * minute)}`)
  expect(text()).toContain('ถ้าเซิร์ฟเวอร์ผิด อย่าตั้งเครื่องนี้ตาม ให้แจ้งเจ้าของร้าน')
})

test.each([['of 1970', '1970-01-02T00:00:00Z'], ['that is missing', undefined]])('OFF-01/S61 a time of the server %s is none: the day is still asked for, and nothing is kept', async (_, serverTime) => {
  const open = await openedBefore()
  ahead = 400 * 24 * 60 * minute
  const kept = localStorage.getItem('pharmaflow-sale-clock')
  server.says.mockImplementation(async () => said({ serverTime }))
  await open()
  await see('ใช่ไหม')
  expect([canSell(), localStorage.getItem('pharmaflow-sale-clock')]).toEqual([false, kept])
})

test('OFF-01/S61 a day before that of the data, or another one than is shown, cannot be said to be right', async () => {
  const open = await openedBefore()
  localStorage.clear()
  ahead = -400 * 24 * 60 * minute
  await open()
  await see('นาฬิกาของเครื่องนี้อยู่ก่อนเวลาของข้อมูลขาย')
  expect([button('ใช่ เปิดหน้าขาย'), canSell()]).toEqual([undefined, false])
  expect(text()).toContain(clockAt(ahead))
  ahead = 0
  await pass(15_000)
  await see('ใช่ไหม')
  for (const to of [-400, 3]) {
    ahead = to * 24 * 60 * minute
    await click(button('ใช่ เปิดหน้าขาย')!)
    expect(canSell(), `${to}`).toBe(false)
    ahead = 0
    await pass(15_000)
  }
  await click(button('ใช่ เปิดหน้าขาย')!)
  expect(canSell()).toBe(true)
})

test('OFF-01/S58 a browser that is signed in to another shop says so, and does not say that it is asking', async () => {
  await mount(page(2))
  await see('เครื่องนี้เข้าใช้อีกสาขาอยู่')
  await pass(every)
  await act(settled)
  await see('เครื่องนี้เข้าใช้อีกสาขาอยู่')
  expect([text().includes('กำลังดึง'), canSell(), !!button('ลองใหม่')]).toEqual([false, false, true])
})

test.each([['another device', async () => said({ deviceId: 9 }), true], ['a revoked one', refuses('device_revoked'), false]] as const)('OFF-01/S64 a bill that begins anew because this is %s says so, until somebody closes it', async (_, says, sells) => {
  await mount(page())
  await see('ค้นหาหรือยิง Barcode')
  await scan(code)
  server.says.mockImplementation(says)
  await pass(every)
  await see('บิลที่ขายค้างอยู่เริ่มใหม่')
  expect(text()).toContain('ของ 1 รายการในบิลเดิมยังไม่ได้ขาย')
  await shows(() => { expect(canSell()).toBe(sells) })
  if (sells) expect(total()).toBe('0.00')
  await click(find('[aria-label="ปิดข้อความ บิลที่ขายค้างอยู่เริ่มใหม่"]'))
  expect(text()).not.toContain('บิลที่ขายค้างอยู่เริ่มใหม่')
  // Nothing was in this one.
  server.says.mockImplementation(async () => said({ deviceId: 10 }))
  await pass(every)
  await act(settled)
  await shows(() => { expect(canSell()).toBe(true) })
  expect(text()).not.toContain('บิลที่ขายค้างอยู่เริ่มใหม่')
})
test('POS-01/S39 a bill that waited behind the lock of another device is told as gone, each time', async () => {
  const bills = openBills()
  const show = await mount(page(1, bills))
  for (const deviceId of [9, 10]) {
    await see('ค้นหาหรือยิง Barcode')
    await scan(code)
    await show(null)
    server.says.mockImplementation(async () => said({ deviceId }))
    await show(page(1, bills))
    await see('ของ 1 รายการในบิลเดิมยังไม่ได้ขาย')
    expect(bills.of({ shopId: 1, deviceId })).toBeNull()
  }
  // Revoked, and the same number of lines as what is still told.
  await scan(code)
  server.says.mockImplementation(refuses('device_revoked'))
  await pass(every)
  await shows(() => { expect(canSell()).toBe(false) })
  expect(bills.of({ shopId: 1, deviceId: 10 })).toBeNull()
})

const moved = 'นาฬิกาของเครื่องนี้เปลี่ยนไประหว่างเปิดหน้านี้'
test('OFF-01/S138 OFF-01/S139 a slow clock that is put right without the server is told with the time that the page goes by, until the server answers', async () => {
  ahead = -3 * 60 * minute
  await mount(page())
  await see('นาฬิกาของเครื่องนี้ช้ากว่าเซิร์ฟเวอร์')
  expect(text()).toContain('เป็นเวลาตอนติดต่อครั้งล่าสุด ต่างกัน 3 ชั่วโมง')
  const then = clockAt(ahead)
  server.says.mockImplementation(down)
  ahead = 0
  await pass(every)
  await see('เน็ตหลุด ขายต่อได้')
  expect(titles()).toBe(`เน็ตหลุด ขายต่อได้ · นาฬิกาของเครื่องนี้ช้ากว่าเซิร์ฟเวอร์ · ${moved}`)
  expect(text()).toContain(`เครื่องนี้บอก ${then}`)
  expect(text()).toContain('เดินหน้าไปราว 3 ชั่วโมง')
  expect(text()).toContain(`ตอนนี้โปรแกรมใช้เวลา ${clockAt(3 * 60 * minute)}`)
  server.says.mockImplementation(async () => said())
  await pass(every)
  await isGone(moved)
  expect(titles()).toBe('')
})
test('OFF-01/S139 a clock that is before what the server said last says that this one is of now', async () => {
  await mount(page())
  await see('ค้นหาหรือยิง Barcode')
  server.says.mockImplementation(down)
  ahead = -3 * 60 * minute
  await pass(every)
  await see('เวลาเซิร์ฟเวอร์ตอนติดต่อครั้งล่าสุด กับเวลาของเครื่องนี้ตอนนี้ ต่างกัน')
  expect(titles()).not.toContain(moved)
})

const goesOn = /ขายต่อได้|ขายจากข้อมูลเดิมได้|จบบิลนี้ก่อน/
const states: Partial<Held>[] = [{ pull: { is: 'no_answer' } }, { pull: { is: 'signed_out' } }, { pull: { is: 'busy' } }, { pull: { is: 'server_error' } }, { pull: failed('no_room') }, { store: failed('storage') }, { store: failed('no_answer') }, { pull: { is: 'refused', because: 'wrong', wrong: [] } }]
const notes = (held: Partial<Held>, isAsked?: boolean) => notesOf({ set: {} as SaleSet, store: null, pull: null, isLasting: null, ...held }, saleClock(), isAsked)
test.each(states)('OFF-01/S140 OFF-01/S142 what is wrong is told, and that the shop can sell on only when it can: %j', (held) => {
  expect(JSON.stringify(notes(held))).toMatch(goesOn)
  const asked = notes(held, true)
  expect([asked.length, goesOn.test(JSON.stringify(asked))]).toEqual([notes(held).length, false])
  // The store is gone for an old page, whatever else there is.
  const old = notes({ pull: failed('newer_page'), ...held, store: failed('newer_page') })
  expect(old).toContainEqual(expect.objectContaining({ kind: 'block', title: 'หน้านี้เป็นโปรแกรมรุ่นเก่า จบการขายที่หน้านี้ไม่ได้', can: 'load' }))
  expect(JSON.stringify(old)).not.toMatch(goesOn)
})
test('OFF-01/S140 while the day has to be said to be right, no words on the page say that it sells', async () => {
  const open = await openedBefore()
  await open()
  await see('ใช่ไหม')
  expect(titles()).toBe('เน็ตหลุด')
  expect(text()).not.toMatch(goesOn)
  await click(button('ใช่ เปิดหน้าขาย')!)
  expect(titles()).toBe('เน็ตหลุด ขายต่อได้')
})

/** Whether the browser loads the page again without asking. */
const leaves = () => dispatchEvent(new Event('beforeunload', { cancelable: true }))
test('OFF-01/S141 OFF-01/S142 an old page with something in the cart asks before it loads again, and the browser does too', async () => {
  const reload = vi.spyOn(location, 'reload').mockImplementation(() => {})
  await mount(page())
  await see('ค้นหาหรือยิง Barcode')
  await act(async () => { indexedDB.open('pharmaflow', 1000); await settled() })
  await see('จบการขายที่หน้านี้ไม่ได้')
  expect([leaves(), titles().includes('ขายต่อได้')]).toEqual([true, false])
  await click(button('โหลดหน้าใหม่')!)
  expect(reload).toHaveBeenCalledTimes(1) // Nothing was in the cart.
  await scan(code)
  expect([total(), leaves()]).toEqual(['10.00', false])
  await click(button('โหลดหน้าใหม่')!)
  await see('มีของ 1 รายการที่ยังไม่ได้ขาย')
  await click(button('กลับไปที่ตะกร้า')!)
  await isGone('มีของ 1 รายการที่ยังไม่ได้ขาย')
  expect([total(), leaves(), reload.mock.calls.length]).toEqual(['10.00', false, 1])
  await click(button('โหลดหน้าใหม่')!)
  reload.mockImplementation(() => { expect(leaves()).toBe(true) }) // Somebody said so already.
  await click(button('ทิ้งของในตะกร้าแล้วโหลดใหม่')!)
  expect(reload).toHaveBeenCalledTimes(2)
})

/** The line over the page. */
const line = () => [...document.querySelectorAll('[data-slot=till-status] > p > span')].map((part) => part.textContent).join(' · ')
/** What stopped the last bill, as it is in the store of this device. Each time counts, also when it is the same again. */
let times = 0
const because = (db: ReturnType<typeof openStore>['db'], is: string | null) => act(async () => { await db.table('server').put({ key: 'trouble', because: is, times: ++times }); await settled() })
test('OFF-01/S213 one line says that the server is there and how old the data is, and is the only place that says that it is away', async () => {
  await mount(page())
  await see('ค้นหาหรือยิง Barcode')
  await shows(() => expect([line(), titles()]).toEqual([`ต่อเซิร์ฟเวอร์ได้ · ข้อมูลขายล่าสุด ${clockAt(0)}`, '']))
  for (const says of [down, async () => new Response('<html>', { status: 502 })]) {
    server.says.mockImplementation(says)
    await pass(every)
    await shows(() => expect(titles()).toBe('เน็ตหลุด ขายต่อได้'))
    expect(line()).toMatch(/^เน็ตหลุด ขายต่อได้ · ข้อมูลขายล่าสุด .* · ติดต่อเซิร์ฟเวอร์ไม่ได้มา ไม่ถึง 1 นาที/)
    expect([text().split('ติดต่อเซิร์ฟเวอร์ไม่ได้มา').length, text().includes('ไม่ใช่เน็ตหลุด'), canSell()]).toEqual([2, false, true])
    server.says.mockImplementation(async () => said())
    await pass(every)
    await shows(() => expect(line()).toContain('ต่อเซิร์ฟเวอร์ได้'))
  }
})
test('OFF-01/S216 POS-02/S143 the page to sell on still asks the browser to keep the data, and says nothing of it when it does not promise', async () => {
  const persist = vi.fn(async () => false)
  vi.stubGlobal('navigator', { storage: { persist } })
  await mount(page())
  await see('ค้นหาหรือยิง Barcode')
  await shows(() => expect(line()).toContain('ต่อเซิร์ฟเวอร์ได้'))
  expect([persist.mock.calls.length, titles(), text().includes('ถาวร')]).toEqual([1, '', false])
})
const away = /^เน็ตหลุด ขายต่อได้ · /, there = /^ต่อเซิร์ฟเวอร์ได้ · /
/** A page that sells, with a bill that waits, and the store of this device. */
async function withBill() {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance'] })
  await mount(page())
  await shows(() => { expect(canSell()).toBe(true); expect(line()).toMatch(there) })
  const { db } = openStore()
  onTestFinished(() => db.close())
  await act(async () => { await db.table('bills').add(bill(1, 'waiting')); await settled() })
  return db
}
test.each<[string, () => Promise<Response>, string, boolean]>([
  ['the server failed', async () => new Response(JSON.stringify({ code: 'database_unavailable' }), { status: 503 }), 'ไม่ใช่เน็ตหลุด', false],
  ['the server was busy', async () => new Response('{}', { status: 429 }), 'เซิร์ฟเวอร์กำลังส่งข้อมูล', false],
  ['nobody was signed in', refuses('signed_out'), 'เครื่องนี้ไม่ได้เข้าใช้ร้านอยู่', false],
  ['what came could not be read', async () => said({ products: [{}] }), 'อ่านข้อมูลจากเซิร์ฟเวอร์ไม่ได้', true],
])('OFF-01/S218 a bill that does not get through for ten seconds says that the server is away, also after %s', async (_, says, words, stays) => {
  const db = await withBill()
  server.says.mockImplementation(says)
  await pass(every)
  await see(words)
  expect(line()).toMatch(there)
  await because(db, 'no_answer')
  await pass(10_000)
  expect(line()).toMatch(away)
  expect([titles().startsWith('เน็ตหลุด ขายต่อได้'), text().includes(words)]).toEqual([true, stays])
  await because(db, null)
  await shows(() => { expect(line()).toMatch(there); expect(text()).toContain(words) })
})
test('OFF-01/S218 it is away once more while the same bill waits, and what is wrong with the store here is no answer of the server', async () => {
  const db = await withBill()
  const isAway = async () => { await because(db, 'no_answer'); await pass(10_000); expect(line()).toMatch(away) }
  await isAway()
  await pass(minute)
  await shows(() => expect(line()).toMatch(there))
  await isAway()
  await because(db, 'storage')
  expect(line()).toMatch(away)
  await because(db, 'server_error')
  await shows(() => expect(line()).toMatch(there))
})
test('OFF-01/S219 the page finds out within a minute that the server is back, asks once in a minute until then, and the line stays as it is', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance'] })
  await mount(page())
  await shows(() => { expect(canSell()).toBe(true); expect(line()).toMatch(there) })
  await act(settled)
  const asked = () => server.says.mock.calls.length
  const before = asked()
  await pass(every - 1)
  expect(asked()).toBe(before)
  server.says.mockImplementation(down)
  await pass(1)
  await shows(() => expect(line()).toMatch(away))
  const first = asked()
  for (let i = 1; i <= 8; i++) {
    await pass(minute)
    await act(settled)
    expect(line()).toMatch(away)
    expect(asked() - first).toBeLessThanOrEqual(i + 1)
  }
  expect(asked() - first).toBeGreaterThanOrEqual(7)
  server.says.mockImplementation(async () => said())
  await pass(minute)
  await shows(() => expect(line()).toMatch(there))
})
/** The page is opened with two bills that somebody has to look at, while what sends the bills does. Gives how often it tried one. */
async function withStuck(says: () => Promise<Response>, sends: () => Promise<Response>) {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance'] })
  const open = await openedBefore()
  const { db } = openStore()
  onTestFinished(() => db.close())
  await db.table('bills').bulkAdd([bill(1, 'stuck', { why: 'server_error' }), bill(2, 'stuck', { why: 'not_kept' })])
  server.says.mockImplementation(says)
  server.bills.mockReset().mockImplementation(sends)
  onTestFinished(keepSending())
  await open()
  await act(settled)
  return () => server.bills.mock.calls.length
}
const wrong = async () => new Response(JSON.stringify({ code: 'internal' }), { status: 500 })
test('OFF-01/S219 bills that are set apart without an answer do not say that the server is there', async () => {
  const sent = await withStuck(down, down)
  const asked = server.says.mock.calls.length
  for (let at = 5; at <= 240; at += 5) {
    await pass(5_000)
    await act(settled)
    expect(line(), `${at}`).toMatch(/^เน็ตหลุด/)
  }
  expect(sent()).toBe(6) // Three times each, and then they are set apart.
  expect(server.says.mock.calls.length - asked).toBeGreaterThanOrEqual(3)
  expect(server.says.mock.calls.length - asked).toBeLessThanOrEqual(5)
})
/** In steps, as the store of this device is given up after 10 seconds without an answer. And as long as they can be, as each takes a while. */
const goOn = async (ms: number) => { for (let at = 0; at <= ms; at += 9_000) { await pass(9_000); await act(settled) } }
// Apart from the one before: a test that takes longer than it may is cut off within act, and then the page stays empty in all those after it.
test('OFF-01/S219 one of the bills that were set apart that the server takes says that it is there', async () => {
  const sent = await withStuck(down, down)
  await goOn(2 * minute)
  expect(sent()).toBe(6)
  expect(line()).toMatch(/^เน็ตหลุด/)
  // Only the bill hears of it.
  server.says.mockImplementation(() => new Promise(() => {}))
  server.bills.mockImplementation(async () => new Response(JSON.stringify({ result: 'recorded' })))
  await goOn(rest)
  await shows(() => expect(line()).toMatch(there))
})
test.each([['the server fails with', wrong], ['nothing answers', down]])('OFF-01/S219 with the net, two bills that %s do not say that it is away, and are still told', async (_, sends) => {
  const sent = await withStuck(async () => said(), sends)
  for (let at = 5; at <= 120; at += 5) {
    await pass(5_000)
    await act(settled)
    expect(line(), `${at}`).toMatch(there)
  }
  expect([sent(), text().includes('มีบิล 2 ใบที่ต้องให้คนดู')]).toEqual([6, true])
})
test('OFF-01/S118 that there is no data of drugs is told until there is some, whoever hears of the server first', async () => {
  const none = 'เครื่องนี้ยังไม่มีข้อมูลตัวยา จึงตรวจยาไม่ได้'
  server.drugs.mockImplementation(down)
  const open = await openedBefore()
  await open()
  await see('ใช่ไหม')
  await click(button('ใช่ เปิดหน้าขาย')!)
  await see(none)
  const { db } = openStore()
  onTestFinished(() => db.close())
  await because(db, 'no_answer')
  await because(db, null)
  await shows(() => expect(line()).toMatch(there))
  expect(text()).toContain(none)
  let come!: (its: Response) => void
  server.drugs.mockImplementation(() => new Promise((done) => { come = done }))
  server.says.mockImplementation(async () => said())
  await pass(every)
  await shows(() => expect(come).toBeTruthy())
  expect(text()).toContain(none)
  await act(async () => { come(new Response(JSON.stringify(drugSet({ deviceId: file.set.deviceId })))); await settled() })
  await isGone(none)
})
test('OFF-01/S214 OFF-01/S215 bills that wait are counted once they waited for a while, apart from those that need somebody, and are not read out', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] })
  await mount(page())
  await shows(() => { expect(canSell()).toBe(true); expect(line()).toContain('ต่อเซิร์ฟเวอร์ได้') })
  const { db } = openStore()
  onTestFinished(() => db.close())
  const add = (...its: object[]) => act(async () => { await db.table('bills').bulkAdd(its); await settled() })
  const quiet = line()
  await add(bill(1, 'waiting'))
  await because(db, 'no_answer')
  await pass(9_999)
  expect(line()).toBe(quiet)
  await pass(1)
  expect(line()).toMatch(/^เน็ตหลุด ขายต่อได้ · รอส่ง 1 บิล · /)
  const said1 = titles()
  await add(bill(2, 'waiting'), bill(3, 'stuck', { why: 'not_kept' }))
  await see('รอส่ง 2 บิล')
  expect([said1, titles()]).toEqual(['เน็ตหลุด ขายต่อได้', 'เน็ตหลุด ขายต่อได้ · มีบิล 1 ใบที่ต้องให้คนดู'])
  // One got through, which the data to sell with does not know.
  await act(async () => { await db.table('bills').update('1', { state: 'sent' }); await settled() })
  await because(db, null)
  await shows(() => expect(line()).toMatch(/^ต่อเซิร์ฟเวอร์ได้ · รอส่ง 1 บิล · /))
  await act(async () => { await db.table('bills').update('2', { state: 'sent' }); await settled() })
  await shows(() => expect(line()).toBe(quiet))
})

const bill = (seq: number, state: string, more = {}) => { const no = `RX-2569-12-A-00000${seq}`; return { id: `${seq}`, shopId: 1, deviceId: file.set.deviceId, series: 'A', seq, no, state, content: { no, total: 0, lines: [{}] }, took: [], sentAt: null, ...more } }
test('OFF-01/S146 the page says when somebody has to look at a bill, and nothing of those that only wait', async () => {
  await mount(page())
  await shows(() => expect(canSell()).toBe(true))
  const { db } = openStore()
  onTestFinished(() => db.close())
  await db.table('bills').add(bill(1, 'waiting'))
  await act(settled)
  expect(text()).not.toContain('มีบิล')
  await db.table('bills').bulkAdd([bill(2, 'stuck', { why: 'kept' }), bill(3, 'waiting', { deviceId: 99 }), bill(4, 'waiting', { epoch: 'made-up' })])
  await db.table('bills').add(bill(5, 'stuck', { why: 'not_kept', deviceId: 99 }))
  for (const words of ['มีบิล 1 ใบที่ต้องให้คนดู', 'RX-2569-12-A-000005', 'มีบิล 1 ใบที่เซิร์ฟเวอร์บันทึกไม่ได้', 'RX-2569-12-A-000002', 'มีบิล 1 ใบของเครื่องหรือสาขาอื่นที่ยังไม่ได้ส่ง', 'มีบิล 1 ใบจากฐานข้อมูลเดิมของเซิร์ฟเวอร์']) await see(words)
  expect([canSell(), text().includes('ส่งเอง')]).toEqual([true, false])
  // The server has that one and tells the owner, so it is told here once. The one that is only here stays.
  await click(button('รับทราบ')!)
  await shows(() => expect(text()).not.toContain('มีบิล 1 ใบที่เซิร์ฟเวอร์บันทึกไม่ได้'))
  expect([text().includes('มีบิล 1 ใบที่ต้องให้คนดู'), await db.table('bills').get('2')]).toMatchObject([true, { state: 'stuck', isSeen: true }])
  await db.table('bills').add(bill(6, 'stuck', { why: 'other' }))
  await see('มีบิล 1 ใบที่เซิร์ฟเวอร์บันทึกไม่ได้')
})
test('POS-07/S103 the page says that a bill with a prescription waits for a newer server, and sells on', async () => {
  server.says.mockImplementation(async () => said({ settings: { drugBulkPrice: true, drugItemDiscount: false, drugBillDiscount: false, needsShift: null } }))
  await mount(page())
  await shows(() => expect(canSell()).toBe(true))
  const { db } = openStore()
  onTestFinished(() => db.close())
  await db.table('bills').add(bill(1, 'waiting', { prescription: { patientName: 'ผู้ป่วยสมมติ' } }))
  for (const words of ['มีบิล 1 ใบที่มีใบสั่งยาและยังส่งไม่ได้', 'RX-2569-12-A-000001']) await see(words)
  expect([canSell(), text().includes('ที่ต้องให้คนดู'), text().includes('ผู้ป่วยสมมติ')]).toEqual([true, false, false])
})
test('OFF-01/S160 the page says once how many bills are of another installation, and sells all the time', async () => {
  await mount(page())
  await shows(() => expect(canSell()).toBe(true))
  const { db } = openStore()
  onTestFinished(() => db.close())
  const of = { epoch: 'made-up', installation: 'before', deviceAddedAt: 1 }
  await db.table('bills').bulkAdd([bill(1, 'waiting', of), bill(2, 'sent', of), bill(3, 'waiting', of), bill(4, 'stuck', { why: 'kept' })])
  await see('มีบิล 3 ใบของระบบที่ติดตั้งไว้เดิม')
  expect([canSell(), text().includes('ในนั้นมี 2 ใบที่ระบบเดิมยังไม่ได้รับ'), text().includes('จากฐานข้อมูลเดิม'), text().includes('ขายต่อได้ อย่าล้างข้อมูลของเบราว์เซอร์')]).toEqual([true, true, false, true])
  await click([...document.querySelectorAll('button')].filter((b) => b.textContent === 'รับทราบ').at(-1)!)
  await shows(() => expect(text()).not.toContain('ของระบบที่ติดตั้งไว้เดิม'))
  expect([canSell(), text().includes('มีบิล 1 ใบที่เซิร์ฟเวอร์บันทึกไม่ได้'), await db.table('bills').count()]).toEqual([true, true, 4]) // the other one is not taken for told
})
test('OFF-01/S166 the page says of bills that another device sent before a restore, until somebody knows', async () => {
  await mount(page())
  await shows(() => expect(canSell()).toBe(true))
  const { db } = openStore()
  onTestFinished(() => db.close())
  await db.table('bills').bulkAdd([bill(1, 'again', { deviceId: 99 }), bill(2, 'waiting', { deviceId: 99 }), bill(3, 'again', { deviceId: 99 })])
  await see('มีบิล 2 ใบของเครื่องหรือสาขาอื่นที่เคยส่งแล้วก่อนกู้เซิร์ฟเวอร์')
  await click(button('รับทราบ')!)
  await shows(() => expect(text()).not.toContain('ที่เคยส่งแล้วก่อนกู้เซิร์ฟเวอร์'))
  expect(text()).toContain('มีบิล 1 ใบของเครื่องหรือสาขาอื่นที่ยังไม่ได้ส่ง')
})
const steps = <Round><TillPage shopId={1} deviceCode="A" person={{ id: 1, seesCost: false, ceiling: 0, sellerPinAt: null }} staffName={() => null} firstSteps={{ rights: ['edit-products'], onGo: () => {}, hasPost: async () => true }} /></Round>
test('SYS-03/S117 what a new shop still has to do is told once the server answered, and not known when it is away', async () => {
  const [todo, unsure] = ['ไปเพิ่มสินค้า', 'ไม่ทราบว่าร้านทำครบก่อนเริ่มขายแล้วหรือยัง']
  server.says.mockImplementation(async () => said({ products: [], lots: [], productCount: 0, lotCount: 0 }))
  const show = await mount(steps)
  await see(todo)
  await act(settled)
  await show(null)
  let fails!: (why: Error) => void
  server.says.mockImplementation(() => new Promise((_, no) => { fails = no }))
  await show(steps)
  await see('ใช่ไหม')
  await click(button('ใช่ เปิดหน้าขาย')!)
  await see('ค้นหาหรือยิง Barcode')
  expect([text().includes(todo), text().includes(unsure)]).toEqual([false, false])
  fails(new TypeError('net'))
  await see(unsure)
  expect(text()).not.toContain(todo)
})
test('SYS-03/S116 what was just done is not told once more while the page still reads what the server sent', async () => {
  server.says.mockImplementation(async () => said({ products: [], lots: [], productCount: 0, lotCount: 0 }))
  const show = await mount(steps)
  await see('ไปเพิ่มสินค้า')
  await show(null)
  ahead = minute
  onTestFinished(() => { reading.until = undefined })
  server.says.mockImplementation(async () => {
    reading.until ??= new Promise((done) => { reading.go = done }) // from here on the page reads what was kept only when the test says so
    return said({ position: 6, serverTime: new Date(start + minute).toISOString() })
  })
  await show(steps)
  await see('ต่อเซิร์ฟเวอร์ได้')
  await act(settled)
  expect([canSell(), text().includes('ไปเพิ่มสินค้า')]).toEqual([true, false])
  reading.go()
  await isGone('ยังไม่มีสินค้าในเครื่องนี้')
  expect(text()).not.toContain('ไปเพิ่มสินค้า')
})
