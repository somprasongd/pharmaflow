// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, useState } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { GoodsReceipt, GoodsReceiptConfirm, GoodsReceiptDetails, GoodsReceiptLine, GoodsReceiptNewPrice, GoodsReceiptPriceResult, GoodsReceiptUnit, GoodsReceiptUnitPrice, GoodsReceiptUnusual } from '@/api/api.gen.schemas'
import { choose, click, described, mount } from '@/ui/testing'
import { ReceiptsPage } from './receipts-page'
import { ReceivePage } from './receive-page'

// Every product, supplier, name and number here is made up.
const tablet: GoodsReceiptUnit = { unitId: 1, unitName: 'เม็ด', unitFactor: 1, baseUnit: 'เม็ด' }
const box: GoodsReceiptUnit = { unitId: 2, unitName: 'กล่อง', unitFactor: 10, baseUnit: 'เม็ด' }
const bottle: GoodsReceiptUnit = { unitId: 4, unitName: 'ขวด', unitFactor: 1, baseUnit: 'ขวด' }
const line = (rest: Partial<GoodsReceiptLine> = {}): GoodsReceiptLine => ({ productId: 1, ...box, qty: 9, freeQty: 1, unitPrice: null, lineTotal: 10000, lineDiscount: 0, lotNo: 'MADE-UP-L1', madeOn: null, expiresOn: '2099-12-31', ...rest })
/** For a box that costs 100.00 now. */
const typed = (rest: Partial<GoodsReceiptNewPrice> = {}): GoodsReceiptNewPrice => ({ productId: 1, ...box, seenSatang: 10000, priceSatang: 11000, ...rest })
const none = { seen: 'made-up', unusual: [], unchecked: [], atConfirm: [] }
const fromOther = { status: 409, body: { code: 'price_changed', message: 'ราคาขายหรือหน่วยเปลี่ยนไป' } }

let receipt: GoodsReceipt
let asks: GoodsReceiptUnitPrice[]
let replaced: GoodsReceiptUnit | undefined
let unusual: GoodsReceiptUnusual[]
let unchecked: GoodsReceipt['checks']['bill']['unchecked']
/** Of a price that differs, when the prices that were seen are sent. */
let becomes: GoodsReceiptPriceResult
let sent: { what: string; body: GoodsReceiptConfirm & { details: GoodsReceiptDetails } }[]
/** Once, instead of the answer. */
let replies: Record<string, { status: number; body: unknown } | 'no answer' | undefined>

const newPrices = () => receipt.details.newPrices ?? []
/** As the server: what is empty is not there. */
function state() {
  const units = asks.filter(({ productId }) => receipt.details.lines.some((l) => l.productId === productId))
  const stale = newPrices().flatMap((p) => {
    const now = units.find(({ unit }) => unit.unitId === p.unitId)
    const isSame = now && now.priceSatang === p.seenSatang && now.unit.unitName === p.unitName && now.unit.unitFactor === p.unitFactor
    return isSame ? [] : [{ unitId: p.unitId, unitNow: now?.unit ?? replaced ?? null }]
  })
  return { version: receipt.version, warnings: receipt.warnings, unitChanges: [], checks: { bill: none, lines: receipt.details.lines.map(() => ({ ...none, unusual, unchecked })) }, ...(units.length > 0 && { unitPrices: units }), ...(stale.length > 0 && { stalePrices: stale }) }
}
function save(details: GoodsReceiptDetails) {
  const { newPrices: prices = newPrices(), ...rest } = details
  receipt.details = { ...rest, ...(prices.length > 0 && { newPrices: prices }) }
  receipt.version += 1
}
function answer(path: string, body?: (typeof sent)[number]['body']): { status: number; body: unknown } {
  const what = path.split('/')[4]
  if (path.startsWith('/api/goods-receipts/1')) {
    if (!body) return { status: 200, body: { ...receipt, ...state() } }
    if (body.version !== receipt.version) return { status: 409, body: { code: 'changed', message: 'มีคนแก้ข้อมูลนี้ไปก่อน' } }
    if (what === 'change') save(body.details)
    if (what !== 'confirm') return { status: 200, body: state() }
    if (state().stalePrices) return fromOther
    Object.assign(receipt, { status: 'confirmed', receiptNo: 'RC-2569-12-A-000001', priceOutcomes: newPrices().map(({ unitId, seenSatang, priceSatang }) => ({ unitId, outcome: seenSatang === priceSatang ? 'same' : body.seenPrices ? becomes : 'proposed' })) })
    return { status: 200, body: { receiptNo: receipt.receiptNo, isAgain: false, warnings: receipt.warnings, priceOutcomes: receipt.priceOutcomes } }
  }
  if (path === '/api/barcode') return { status: 200, body: { product: { id: 1, tradeName: 'Made-up A', baseUnit: 'เม็ด', cannotSellBecause: [] }, unitId: 2, unit: 'กล่อง', factor: 10, isConfirmed: true } }
  if (path === '/api/products-to-receive') return { status: 200, body: { products: [{ id: 1, tradeName: 'Made-up A', strengthText: null, units: [tablet, box] }, { id: 2, tradeName: 'Made-up B', strengthText: null, units: [bottle] }] } }
  return { status: 200, body: { id: 1, version: 1, creditDays: null, isRetired: false, licenseStatus: 'valid', licenses: [], details: { name: 'สมมติ ค้าส่ง' } } }
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  receipt = { id: 1, version: 1, status: 'draft', receiptNo: null, isMoneyHidden: false, warnings: { license: 'valid', isSupplierRetired: false, sameBills: [] }, unitChanges: [], checks: { bill: none, lines: [] },
    details: { supplierId: 1, billNo: 'MADE-UP 1', receivedOn: '2026-12-01', dueOn: null, taxMode: 'none', vatRate: null, billDiscount: 0, billTotal: null, lines: [line()] } }
  asks = [{ productId: 1, unit: tablet, priceSatang: null }, { productId: 1, unit: box, priceSatang: 10000 }]
  replaced = undefined
  unusual = []
  unchecked = []
  becomes = 'set'
  sent = []
  replies = {}
  vi.stubGlobal('fetch', async (path: string, { method, body }: RequestInit) => {
    const { pathname } = new URL(path, 'http://shop.test')
    const read = method === 'POST' ? JSON.parse(body as string) as (typeof sent)[number]['body'] : undefined
    const what = read ? pathname.split('/')[4] ?? '' : ''
    if (read) sent.push({ what, body: read })
    const own = replies[what]
    if (what) delete replies[what]
    const reply = own ?? structuredClone(answer(pathname, read))
    if (reply === 'no answer') throw new TypeError('Failed to fetch')
    return new Response(JSON.stringify(reply.body), { status: reply.status })
  })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

function Pages({ maySet }: { maySet: boolean }) {
  const [done, setDone] = useState(false)
  if (done) return <ReceiptsPage title="ใบรับ" mayReceive search="?receipt=1" onSearch={() => {}} />
  return <ReceivePage title="รับเข้า" search="?draft=1" onSearch={() => {}} shopId={1} mayAdd={false} maySetPrices={maySet} adder={() => null} onConfirmed={() => setDone(true)} />
}
const settle = (time = 50) => act(async () => { await vi.advanceTimersByTimeAsync(time) })
const saved = async () => { await settle(1_100); await settle() }
async function open(maySet = true) {
  await mount(<QueryClientProvider client={new QueryClient()}><Pages key={sent.length} maySet={maySet} /></QueryClientProvider>)
  await settle()
  await settle()
}
const text = () => document.body.textContent
const dialog = () => document.querySelector('[role=dialog]')?.textContent
const nameOf = (each: Element) => each.getAttribute('aria-label') ?? each.textContent
const buttons = (name: string) => [...document.querySelectorAll('button')].filter((each) => nameOf(each) === name)
async function push(name: string) {
  const one = buttons(name).at(-1)
  if (!one) throw new Error(`no button ${name} in ${[...document.querySelectorAll('button')].map(nameOf).join()}`)
  one.focus()
  await click(one)
  await settle()
  await settle()
}
const fields = (label: string) => [...document.querySelectorAll('label')].filter((each) => each.textContent === label).map((each) => document.getElementById(each.htmlFor) as HTMLInputElement)
function field(label: string) {
  const [found] = fields(label)
  if (!found) throw new Error(`no field ${label} in ${[...document.querySelectorAll('label')].map((each) => each.textContent).join()}`)
  return found
}
const said = (label: string) => described(field(label)).join(' ')
const [perTablet, perBox] = ['ราคาขายใหม่ เม็ด', 'ราคาขายใหม่ กล่อง (10 เม็ด)']
const [check, confirm] = ['ตรวจครั้งสุดท้ายและรับเข้า', 'รับเข้า 1 บรรทัด']
const isOff = (name: string) => !!buttons(name)[0]?.hasAttribute('data-disabled')
const bodies = (what: string) => sent.filter((each) => each.what === what).map(({ body }) => body)

test('BUY-01/S100 every unit has a field next to what it costs now, one set for all lots, and a draft keeps them', async () => {
  receipt.details.lines.push(line({ lotNo: 'MADE-UP-L2' }))
  await open()
  expect(said(perTablet)).toBe('ตอนนี้ ยังไม่ตั้ง')
  expect(said(perBox)).toBe('ตอนนี้ 100.00')
  expect(fields(perBox)).toHaveLength(1)
  expect(text()).toContain('ราคาขายของสินค้านี้อยู่ที่บรรทัด 1')
  await choose(field(perTablet), '12.50')
  await saved()
  const kept = { productId: 1, ...tablet, seenSatang: null, priceSatang: 1250 }
  expect(receipt.details.newPrices).toEqual([kept])
  await push('เอาบรรทัด 1. Made-up A ความแรงไม่ทราบ ออก')
  await saved()
  expect([receipt.details.lines.length, receipt.details.newPrices, field(perTablet).value]).toEqual([1, [kept], '12.50'])
  document.body.replaceChildren()
  await open()
  expect(field(perTablet).value).toBe('12.50')
})

test.each([['0', 'มากกว่า 0'], ['-5', 'มากกว่า 0'], ['12.505', 'ไม่เกิน 2 ตำแหน่ง'], ['1000000.01', 'ไม่เกิน 1,000,000 บาท'], ['2000000000022', 'น่าจะเป็นเลขบาร์โค้ด']])('BUY-01/S101 %s is no price, and is said at the field', async (value, message) => {
  await open()
  await choose(field(perBox), value)
  await saved()
  expect(said(perBox)).toContain(message)
  expect([field(perBox).value, bodies('change')]).toEqual([value, []])
  await choose(field(perBox), '1,000,000')
  await saved()
  expect(receipt.details.newPrices).toEqual([typed({ priceSatang: 100_000_000 })])
})

test.each(['', '110.00'])('BUY-01/S101 a box that is scanned in the field is no price: %s', async (was) => {
  await open()
  await choose(field(perBox), was)
  field(perBox).focus()
  let at = performance.now() + 1_000
  for (const key of [...'2000000000022', 'Enter']) {
    const target = document.activeElement as HTMLInputElement
    const down = Object.defineProperty(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }), 'timeStamp', { value: (at += 5) })
    await act(async () => { target.dispatchEvent(down) })
    if (key.length === 1) await choose(target, target.value + key)
  }
  await saved()
  expect([field(perBox).value, fields('จำนวนซื้อ').length]).toEqual([was, 2])
  expect(receipt.details.newPrices ?? []).toEqual(was ? [typed()] : [])
})

test('BUY-01/S102 the profit is of the costs that the server sent, and of the price as it is typed', async () => {
  receipt.costs = [10000] // of 10 boxes with the free one
  await open()
  expect(said(perBox)).toBe('ตอนนี้ 100.00 · กำไร 90.00 (90.0%)')
  // The one of the price now would look like that of what is typed.
  await choose(field(perBox), '0')
  expect(said(perBox)).not.toContain('กำไร')
  await choose(field(perBox), '8')
  expect(said(perBox)).toContain('ขาดทุน 2.00 (25.0%)')
  await choose(field(perTablet), '1.25')
  expect(said(perTablet)).toContain('กำไร 0.25 (20.0%)')
  await choose(field('จำนวนซื้อ'), '4')
  expect(said(perBox)).toBe('ตอนนี้ 100.00 · กำไรจะคิดใหม่เมื่อบันทึกร่าง')
  receipt.costs = [null]
  await saved()
  expect(said(perBox)).toContain('ไม่ทราบกำไร เพราะไม่ทราบทุน')
})

test('BUY-01/S102 the profit is of all lots of this product, and of no other product', async () => {
  receipt.details.lines = [line(), line({ productId: 2, ...bottle, qty: 5, freeQty: 0, lineTotal: 25000 }), line({ qty: 4, freeQty: 1, lineTotal: 8000 })]
  receipt.costs = [10000, 25000, 8000] // of 100 tablets, 5 bottles and 50 tablets
  asks.push({ productId: 2, unit: bottle, priceSatang: 8000 })
  await open()
  expect(said(perBox)).toBe('ตอนนี้ 100.00 · กำไร 88.00 (88.0%)')
  expect(said('ราคาขายใหม่ ขวด')).toBe('ตอนนี้ 80.00 · กำไร 30.00 (37.5%)')
  expect([fields(perBox).length, fields('ราคาขายใหม่ ขวด').length]).toEqual([1, 1])
})

test('BUY-01/S102 who gets no costs reads nothing about them', async () => {
  await open(false)
  await choose(field('เสนอราคาขาย กล่อง (10 เม็ด)'), '110')
  await saved()
  await push(check)
  expect(dialog()).toContain('100.00 → 110.00')
  const prices = document.querySelector('[role=group][aria-label="ราคาขายใหม่ของ Made-up A ความแรงไม่ทราบ"]')?.textContent
  expect(prices).toContain('ตอนนี้ 100.00')
  for (const shown of [prices, document.querySelector('[role=dialog] [aria-label="ราคาขายใหม่"]')?.textContent]) expect(shown).not.toMatch(/กำไร|ทุน/)
})

test.each([
  [true, 'set', 'ราคาขาย 2 หน่วยจะเปลี่ยนทันทีที่รับเข้า', 'ตั้งราคาแล้ว'],
  // The right came after the page was opened: the price must not change, as it said.
  [false, 'set', 'ราคาขายใหม่ 2 หน่วยเป็นข้อเสนอ ราคาขายยังไม่เปลี่ยน', 'เป็นข้อเสนอ ราคาขายไม่เปลี่ยน'],
  // The right went after the page was opened.
  [true, 'proposed', 'ราคาขาย 2 หน่วยจะเปลี่ยนทันทีที่รับเข้า', 'เป็นข้อเสนอ ราคาขายไม่เปลี่ยน'],
] as const)('BUY-01/S103 all is said before, what was shown is sent, and what came of it is said: %s %s', async (maySet, outcome, before, after) => {
  const prices = [typed({ ...tablet, seenSatang: null, priceSatang: 90000 }), typed()]
  receipt.details.newPrices = prices
  unusual = [{ check: 'price', acceptedBy: 'สมมติ หนึ่ง', acceptedAt: '2026-12-01T03:00:00Z', prices: [{ unit: tablet, priceSatang: 90000, isNew: true }] }]
  becomes = outcome
  await open(maySet)
  await push(check)
  expect(dialog()).toContain(before)
  const rows = [...document.querySelectorAll('[role=dialog] [aria-label="ราคาขายใหม่"] li')].map((each) => each.textContent)
  expect(rows[0]).toContain('Made-up A ความแรงไม่ทราบ · เม็ด: ยังไม่ตั้ง → 900.00')
  expect(rows[0]).toContain('ผิดปกติ · สมมติ หนึ่ง รับทราบแล้ว')
  expect(rows[1]).toContain('Made-up A ความแรงไม่ทราบ · กล่อง (10 เม็ด): 100.00 → 110.00')
  expect(rows[1]).not.toContain('ผิดปกติ')
  await push(confirm)
  expect(bodies('confirm')).toEqual([{ version: 1, sameBills: [], ...(maySet && { seenPrices: prices }) }])
  expect(text()).toContain('รับเข้าแล้ว ดูได้อย่างเดียว')
  expect(text()).toContain(`กล่อง (10 เม็ด): 100.00 → 110.00${after}`)
})

test('BUY-01/S103 a price that stays, one that cannot be checked, and a bill that came before are said', async () => {
  receipt.details.newPrices = [typed({ ...tablet, seenSatang: null, priceSatang: 1250 }), typed({ priceSatang: 10000 })]
  receipt.warnings.sameBills = [{ id: 7, status: 'confirmed', supplierName: 'สมมติ ค้าส่ง', receiptNo: 'RC-2569-12-A-000009', billNo: 'MADE-UP 1', receivedOn: '2026-12-01' }]
  unchecked = ['price']
  await open()
  await push(check)
  expect(dialog()).toContain('ราคาขาย 1 หน่วยจะเปลี่ยนทันทีที่รับเข้า')
  // The prices may be many, and the button is there without reading to their end.
  expect(dialog()).toMatch(/อย่ารับซ้ำ.*ราคาขาย 1 หน่วย/s)
  const rows = [...document.querySelectorAll('[role=dialog] [aria-label="ราคาขายใหม่"] li')].map((each) => each.textContent)
  expect(rows[1]).toContain('เท่าราคาตอนนี้')
  for (const row of rows) expect(row).toContain('ตรวจราคาไม่ได้ เพราะไม่มีข้อมูลพอ')
  await push(confirm)
  expect(text()).toContain('เม็ด: ยังไม่ตั้ง → 12.50ตั้งราคาแล้ว')
  expect(text()).toContain('กล่อง (10 เม็ด): 100.00 → 100.00เท่าราคาเดิม')
})

test('BUY-01/S103 without a new price nothing about prices is said or sent', async () => {
  await open()
  await push(check)
  expect(document.querySelector('[role=dialog] [aria-label="ราคาขายใหม่"]')).toBeNull()
  await push(confirm)
  expect(bodies('confirm')).toEqual([{ version: 1, sameBills: [] }])
})

const change = () => { asks[1] = { productId: 1, unit: box, priceSatang: 12000 } }
test.each(['when it is opened', 'at the last check', 'when it is confirmed'])('BUY-01/S104 another price meanwhile, known %s, is taken or not by a person', async (when) => {
  receipt.details.newPrices = [typed()]
  if (when === 'when it is opened') change()
  await open()
  if (when === 'at the last check') change()
  if (when !== 'when it is opened') await push(check)
  if (when === 'when it is confirmed') { change(); await push(confirm) }
  expect(dialog()).toBeUndefined()
  // The button that was pressed is off now, far below what is to be decided.
  if (when !== 'when it is opened') expect(document.activeElement?.getAttribute('aria-label')).toBe('ราคาขายใหม่ของ Made-up A ความแรงไม่ทราบ')
  expect(text()).toContain('ตอนคีย์ กล่อง (10 เม็ด) ขาย 100.00')
  expect(text()).toContain('ตอนนี้ กล่อง (10 เม็ด) ขาย 120.00')
  expect(isOff(check)).toBe(true)
  // Another price is no answer to what it said.
  await choose(field(perBox), '115')
  await saved()
  expect(bodies('change').at(-1)?.details.newPrices).toEqual([typed({ priceSatang: 11500 })])
  expect(isOff(check)).toBe(true)
  await push('ใช้ราคาใหม่ 115 ต่อ')
  // The button went, and the keyboard is still at the prices.
  expect(document.activeElement?.getAttribute('aria-label')).toBe('ราคาขายใหม่ของ Made-up A ความแรงไม่ทราบ')
  await saved()
  await push(check)
  await push(confirm)
  expect(bodies('confirm').at(-1)?.seenPrices).toEqual([typed({ seenSatang: 12000, priceSatang: 11500 })])
  expect(text()).toContain('ตั้งราคาแล้ว')
})

test.each(['moved', 'renamed', 'taken out', 'retired'])('BUY-01/S104 a unit that is not as it was: %s', async (how) => {
  receipt.details.newPrices = [typed()]
  // The line itself is of tablets, so only the price is in the way.
  receipt.details.lines = [line(tablet)]
  const now = how === 'renamed' ? { ...box, unitName: 'ลัง' } : { ...box, unitId: 3, unitFactor: 12 }
  // The price of a unit stays when only its name is another.
  const priceSatang = how === 'renamed' ? 10000 : null
  if (how !== 'retired') { replaced = now; asks[1] = { productId: 1, unit: now, priceSatang } } else asks.pop()
  const take = `ใช้ราคาใหม่ 110.00 กับ ${now.unitName} (${now.unitFactor} เม็ด)`
  await open()
  expect(isOff(check)).toBe(true)
  expect(text()).toContain({ retired: 'ตอนนี้เลิกใช้หน่วยนี้แล้ว', renamed: 'ตอนนี้ ลัง (10 เม็ด) ขาย 100.00' }[how] ?? 'ตอนนี้ กล่อง (12 เม็ด) ขาย ยังไม่ตั้ง')
  expect(buttons(take)).toHaveLength(how === 'retired' ? 0 : 1)
  const isTaken = how === 'moved' || how === 'renamed'
  await push(isTaken ? take : 'เอาราคาใหม่ กล่อง (10 เม็ด) ออก')
  await saved()
  expect(receipt.details.newPrices ?? []).toEqual(isTaken ? [typed({ ...now, seenSatang: priceSatang })] : [])
  await push(check)
  await push(confirm)
  expect(receipt.status).toBe('confirmed')
})

test('BUY-01/S105 a price is taken out without its line, also when the first answer was lost', async () => {
  receipt.details.newPrices = [typed({ ...tablet, seenSatang: null, priceSatang: 1250 }), typed()]
  await open()
  replies.change = 'no answer'
  await choose(field(perBox), '')
  await choose(field(perTablet), '13')
  await saved()
  expect(text()).toContain('ไม่ทราบว่าบันทึกแล้วหรือยัง')
  expect(field(perTablet).value).toBe('13')
  await push('ลองใหม่ตอนนี้')
  await saved()
  expect(receipt.details).toMatchObject({ lines: [{ qty: 9 }], newPrices: [{ unitId: 1, priceSatang: 1300 }] })
  await choose(field(perTablet), '')
  await saved()
  expect(bodies('change').at(-1)?.details.newPrices).toEqual([])
})

test.each([['เก็บตามจอนี้ แทนของคนอื่น', 11000], ['ใช้ของคนอื่น ทิ้งที่พิมพ์บนจอนี้', 15000]])('BUY-01/S105 somebody else saved another price first: %s', async (choice, priceSatang) => {
  await open()
  save({ ...receipt.details, newPrices: [typed({ priceSatang: 15000 })] })
  await choose(field(perBox), '110')
  await saved()
  expect(text()).toContain('ราคาขายใหม่ Made-up A ความแรงไม่ทราบ กล่อง (10 เม็ด): คนอื่นบันทึก 150.00 (เดิม 100.00) จอนี้ 110 (เดิม 100.00)')
  expect(field(perBox).value).toBe('110')
  await push(choice)
  await saved()
  expect(receipt.details.newPrices).toEqual([typed({ priceSatang })])
})

test('BUY-01/S106 who accepts a line reads every price that is unusual', async () => {
  unusual = [{ check: 'price', acceptedBy: null, acceptedAt: null, prices: [{ unit: tablet, priceSatang: 90000, isNew: true }, { unit: box, priceSatang: 10000, isNew: false }] }]
  await open()
  expect(text()).toContain('ราคาใหม่ เม็ด 900.00 · ราคาตอนนี้ กล่อง (10 เม็ด) 100.00')
})
