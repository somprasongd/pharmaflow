// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, useState } from 'react'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import type { GoodsReceipt, GoodsReceiptChecked, GoodsReceiptDetails, GoodsReceiptLine, GoodsReceiptUnit, GoodsReceiptWarnings } from '@/api/api.gen.schemas'
import { Round } from '@/ui/round'
import { choose, click, described, mount, press } from '@/ui/testing'
import { ReceiptsPage } from './receipts-page'
import { ReceivePage } from './receive-page'

// Every product, supplier and number here is made up.
type Reply = { status: number; body?: unknown } | 'no answer'
type Sent = { path: string; key: string | null; body: { version: number; details: GoodsReceiptDetails; sameBills?: number[]; line?: number | null; seen?: string } }
let receipts: GoodsReceipt[]
let keys: Record<string, number>
/** Instead of what the server would say to this path, once each. after: the server does it all the same. */
let replies: Record<string, (Reply | { after: Reply } | Promise<Reply>)[]>
let sent: Sent[]
let checksOf: (line: GoodsReceiptLine, index: number) => Partial<GoodsReceiptChecked>
let warnings: GoodsReceiptWarnings
let units: GoodsReceiptUnit[]

const tablet: GoodsReceiptUnit = { unitId: 1, unitName: 'เม็ด', unitFactor: 1, baseUnit: 'เม็ด' }
const box: GoodsReceiptUnit = { unitId: 2, unitName: 'กล่อง', unitFactor: 10, baseUnit: 'เม็ด' }
const line = (rest: Partial<GoodsReceiptLine> = {}): GoodsReceiptLine => ({ productId: 1, ...box, qty: 10, freeQty: 0, unitPrice: null, lineTotal: 10000, lineDiscount: 0, lotNo: 'MADE-UP-L1', madeOn: null, expiresOn: '2099-12-31', ...rest })
const bill = (rest: Partial<GoodsReceiptDetails> = {}): GoodsReceiptDetails => ({ supplierId: 1, billNo: 'MADE-UP 1', receivedOn: '2026-12-01', dueOn: null, taxMode: 'none', vatRate: null, billDiscount: 0, billTotal: null, lines: [line()], ...rest })
const checked = (rest: Partial<GoodsReceiptChecked> = {}): GoodsReceiptChecked => ({ seen: 'made-up', unusual: [], unchecked: [], atConfirm: [], ...rest })
const odd = (check: 'cost' | 'quantity' | 'changed' | 'total', acceptedBy: string | null = null) => ({ check, acceptedBy, acceptedAt: acceptedBy && '2026-12-01T03:00:00Z' })
function save(one: GoodsReceipt, details: GoodsReceiptDetails) {
  if (JSON.stringify(one.details) !== JSON.stringify(details)) one.version += 1
  one.details = details
}
function begin(details: GoodsReceiptDetails, rest: Partial<GoodsReceipt> = {}) {
  const one: GoodsReceipt = { id: receipts.length + 1, version: 1, status: 'draft', receiptNo: null, details, isMoneyHidden: false, warnings, unitChanges: [], checks: { bill: checked(), lines: [] }, ...rest }
  receipts.push(one)
  return one
}
const stateOf = (one: GoodsReceipt) => ({
  version: one.version, warnings,
  unitChanges: one.details.lines.flatMap((l, i) => {
    const now = units.find(({ unitId }) => unitId === l.unitId)
    return l.unitId !== null && (now?.baseUnit !== l.baseUnit || now?.unitFactor !== l.unitFactor) ? [{ line: i, was: { unitId: l.unitId, unitName: l.unitName, unitFactor: l.unitFactor, baseUnit: l.baseUnit }, now: now ?? null }] : []
  }),
  checks: { bill: one.checks.bill, lines: one.details.lines.map((l, i) => checked(checksOf(l, i))) },
})
const changed: Reply = { status: 409, body: { code: 'changed', message: 'มีคนแก้ข้อมูลนี้ไปก่อน' } }

function answer(url: URL, body: Sent['body'] | undefined, key: string | null): Reply {
  const [, id, what] = /^\/api\/goods-receipts\/(\d+)\/?(\w*)/.exec(url.pathname) ?? []
  const one = receipts.find((each) => `${each.id}` === id)
  if (url.pathname === '/api/goods-receipts' && body) {
    const isNew = !keys[key ?? '']
    keys[key ?? ''] ??= begin(body.details).id
    return { status: 200, body: { id: keys[key ?? ''], isNew, status: 'draft', state: {} } }
  }
  if (url.pathname === '/api/goods-receipts') return { status: 200, body: { receipts: receipts.filter(({ status }) => status === url.searchParams.get('status')).map(({ id: each, status, receiptNo, details: { billNo, receivedOn } }) => ({ id: each, status, receiptNo, billNo, receivedOn, supplierName: 'สมมติ ค้าส่ง' })) } }
  if (id && !one) return { status: 404, body: { code: 'receipt_not_found', message: 'ไม่พบใบรับนี้' } }
  if (one && !body) return { status: 200, body: { ...one, ...stateOf(one) } }
  if (one && body) {
    if (body.version !== one.version && JSON.stringify(body.details) !== JSON.stringify(one.details)) return changed
    if (what === 'change') save(one, body.details)
    if (what === 'confirm') { const isAgain = one.status === 'confirmed'; Object.assign(one, { status: 'confirmed', receiptNo: 'RC-2569-12-A-000001' }); return { status: 200, body: { receiptNo: one.receiptNo, isAgain, warnings } } }
    if (what === 'discard') { receipts = receipts.filter((each) => each !== one); return { status: 204 } }
    return { status: 200, body: stateOf(one) }
  }
  if (url.pathname === '/api/barcode') return url.searchParams.get('code') === '2000000000022' ? { status: 200, body: { product: { id: 1, tradeName: 'Made-up A', baseUnit: 'เม็ด', cannotSellBecause: [] }, unitId: 2, unit: 'กล่อง', factor: 10, isConfirmed: true } } : { status: 404, body: { code: 'barcode_not_found', message: 'ไม่พบ' } }
  if (url.pathname === '/api/products-to-receive') return { status: 200, body: { products: [{ id: 1, tradeName: 'Made-up A', strengthText: null, units }] } }
  if (url.pathname === '/api/products') return { status: 200, body: { products: url.searchParams.get('status') ? [] : [{ id: 1, tradeName: 'Made-up A', strengthText: null, nameTh: null, genericName: null, cannotSellBecause: [] }] } }
  if (url.pathname === '/api/suppliers' && body) return { status: 200, body: { id: 1, isNew: true, isRetired: false } }
  if (url.pathname === '/api/suppliers') return { status: 200, body: { suppliers: [] } }
  return { status: 200, body: { id: 1, version: 1, creditDays: 30, isRetired: false, licenseStatus: 'valid', licenses: [], details: { name: 'สมมติ ค้าส่ง' } } }
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  receipts = []
  keys = {}
  replies = {}
  sent = []
  checksOf = () => ({})
  warnings = { license: 'valid', isSupplierRetired: false, sameBills: [] }
  units = [tablet, box]
  vi.stubGlobal('fetch', async (path: string, { method, body, headers }: RequestInit) => {
    const url = new URL(path, 'http://shop.test')
    const typed = method === 'POST' ? JSON.parse(body as string) as Sent['body'] : undefined
    const key = new Headers(headers).get('Idempotency-Key')
    if (typed) sent.push({ path, key, body: typed })
    const own = await replies[`${method} ${url.pathname}`]?.shift()
    const isAfter = typeof own === 'object' && 'after' in own
    const real = !own || isAfter ? structuredClone(answer(url, typed, key)) : undefined
    const reply = own ? (isAfter ? own.after : own) : real
    if (!reply || reply === 'no answer') throw new TypeError('Failed to fetch')
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), { status: reply.status })
  })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

const settle = (time = 50) => act(async () => { await vi.advanceTimersByTimeAsync(time) })
/** Long enough that the draft saves itself. */
const saved = async () => { await settle(1_100); await settle() }
let address: string
let confirmed: number[]
let shop = 1
let mayAdd = false
function Address() {
  const [search, setSearch] = useState(address)
  const go = (next: string) => { address = next; setSearch(next) }
  const [done, setDone] = useState<number>()
  if (done) return <ReceiptsPage title="ใบรับ" mayReceive search={`?receipt=${done}`} onSearch={go} />
  return <ReceivePage title="รับเข้า" search={search} onSearch={go} shopId={shop} mayAdd={mayAdd} maySetPrices adder={() => null} onConfirmed={(id) => { confirmed.push(id); setDone(id) }} />
}
async function open(search = '') {
  address = search
  confirmed = []
  const show = await mount(<QueryClientProvider client={new QueryClient()}><Address /></QueryClientProvider>)
  await settle()
  return show
}
const text = () => document.body.textContent
function button(name: string) {
  const found = [...document.querySelectorAll('button')].findLast((each) => (each.getAttribute('aria-label') ?? each.textContent) === name)
  if (!found) throw new Error(`no button ${name} in ${[...document.querySelectorAll('button')].map((each) => each.textContent).join()}`)
  return found
}
const isOff = (name: string) => button(name).hasAttribute('data-disabled')
const push = async (name: string) => { button(name).focus(); await click(button(name)); await settle() }
/** The fields with this name, from the top. */
const fields = (label: string) => [...document.querySelectorAll('label')].filter((each) => each.textContent === label).map((each) => document.getElementById(each.htmlFor) as HTMLInputElement)
function field(label: string, at = 0) {
  const found = fields(label)[at]
  if (!found) throw new Error(`no field ${label}`)
  return found
}
const type = (label: string, value: string, at = 0) => choose(field(label, at), value)
const scanned = async (code: string) => { await type('ยิง Barcode หรือค้นสินค้าที่มีในร้าน', code); field('ยิง Barcode หรือค้นสินค้าที่มีในร้าน').focus(); await press('Enter'); await settle() }
let clock = 0
/** Keys in the field that has the focus, so many milliseconds apart. */
async function strike(typed: string[], gap: number) {
  clock = Math.max(clock, performance.now()) + 300
  for (const key of typed) {
    const at = (clock += gap)
    const target = document.activeElement as HTMLInputElement
    const down = Object.defineProperty(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }), 'timeStamp', { value: at })
    await act(async () => { target.dispatchEvent(down) })
    if (key.length === 1 && !down.defaultPrevented) await choose(target, target.value + key)
    document.activeElement?.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true, cancelable: true }))
  }
  await settle()
}
const gun = (code: string) => strike([...code, 'Enter'], 5)
const changes = () => sent.filter(({ path }) => path.endsWith('/change'))
const check = 'ตรวจครั้งสุดท้ายและรับเข้า'

test('BUY-01/S21 a new draft whose answer was lost begins once', async () => {
  await open()
  replies['POST /api/goods-receipts'] = [{ after: 'no answer' }]
  await push('เริ่มรับเข้าใบใหม่')
  expect(text()).toContain('ไม่ทราบว่าเริ่มใบใหม่แล้วหรือยัง')
  await push('เริ่มรับเข้าใบใหม่')
  expect(sent[0]?.key).toMatch(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/)
  expect(sent[1]?.key).toBe(sent[0]?.key)
  expect([receipts.length, address]).toEqual([1, '?draft=1'])
  expect(sent[0]?.body.details).toMatchObject({ billDiscount: null, taxMode: 'unknown', lines: [] })
})

test('BUY-01/S22 BUY-01/S23 BUY-01/S25 a supplier by name, a box by its barcode, and it saves itself', async () => {
  begin(bill({ supplierId: null, billDiscount: null, lines: [] }))
  await open('?draft=1')
  await type('ค้นผู้ขายด้วยชื่อ', 'สมมติ ค้าส่ง')
  await settle(400)
  await settle()
  await push('เพิ่มผู้ขายใหม่ชื่อ “สมมติ ค้าส่ง”')
  await push('เพิ่มผู้ขาย')
  await scanned('2000000000022')
  expect(field('จำนวนซื้อ')).toBe(document.activeElement)
  await type('จำนวนซื้อ', '3')
  expect(text()).toContain('ยังไม่ได้บันทึก จะบันทึกเมื่อหยุดพิมพ์')
  expect(changes()).toHaveLength(0)
  await saved()
  expect(text()).toContain('บันทึกร่างแล้ว')
  expect(changes()).toHaveLength(1)
  expect(receipts[0]?.details).toMatchObject({ supplierId: 1, billDiscount: null, lines: [{ ...box, qty: 3, freeQty: null, lineTotal: null, lineDiscount: null, lotNo: null }] })
  expect(localStorage.length + sessionStorage.length).toBe(0)

  await scanned('2000000000039')
  expect(text()).toContain('เลข 2000000000039 ไม่มีในร้าน')
  expect(field('จำนวนซื้อ').value).toBe('3')
  await type('ยิง Barcode หรือค้นสินค้าที่มีในร้าน', 'Made-up')
  await settle(400)
  await settle()
  await push('Made-up A ความแรงไม่ทราบ')
  expect(fields('หน่วย').map((each) => each.value)).toEqual([JSON.stringify([2, 'กล่อง', 10, 'เม็ด']), ''])
  await push('ดูบิลแล้ว ไม่มีแถมและส่วนลดอื่น ใส่ 0')
  await saved()
  expect(text()).toContain('ใส่ก่อน: หน่วย จำนวนซื้อ และแถมของบรรทัด 2 (ไม่มีแถมใส่ 0)')
  expect(receipts[0]?.details).toMatchObject({ billDiscount: 0, lines: [{ freeQty: 0, lineDiscount: 0 }, { unitId: null, freeQty: 0 }] })
})

test('BUY-01/S24 one amount is worked out from the other, and what was typed stays', async () => {
  begin(bill({ lines: [line({ qty: 3, lineTotal: null })] }))
  await open('?draft=1')
  await type('ยอดรวมบรรทัด', '100.00')
  expect([field('ราคาต่อหน่วย').value, field('ยอดรวมบรรทัด').value]).toEqual(['33.33', '100.00'])
  await type('จำนวนซื้อ', '4')
  expect([field('ราคาต่อหน่วย').value, field('ยอดรวมบรรทัด').value]).toEqual(['25.00', '100.00'])
  await type('ราคาต่อหน่วย', '24')
  await type('จำนวนซื้อ', '5')
  expect([field('ราคาต่อหน่วย').value, field('ยอดรวมบรรทัด').value]).toEqual(['24', '100.00'])
  await type('ยอดรวมบรรทัด', '')
  await type('ราคาต่อหน่วย', '1.15')
  await saved()
  expect(receipts[0]?.details.lines[0]).toMatchObject({ qty: 5, unitPrice: 115, lineTotal: 575 })
  await type('ยอดรวมบรรทัด', 'x')
  await saved()
  expect(text()).toContain('ยังไม่ได้บันทึก เพราะมีช่องที่ต้องแก้')
  expect(changes()).toHaveLength(1)
})

test('BUY-01/S26 no answer: nothing is lost, and what did arrive is no change by somebody else', async () => {
  begin(bill())
  await open('?draft=1')
  replies['POST /api/goods-receipts/1/change'] = [{ after: 'no answer' }]
  await type('เลขที่บิลผู้ขาย', 'MADE-UP 2')
  await saved()
  expect(text()).toContain('ไม่ทราบว่าบันทึกแล้วหรือยัง')
  await type('Lot', 'MADE-UP-L2')
  await push('ลองใหม่ตอนนี้')
  await saved()
  expect(text()).not.toContain('มีคน')
  expect(receipts[0]?.details).toMatchObject({ billNo: 'MADE-UP 2', lines: [{ lotNo: 'MADE-UP-L2' }] })
})

test.each([['เก็บตามจอนี้ แทนของคนอื่น', 'MINE', 10], ['ใช้ของคนอื่น ทิ้งที่พิมพ์บนจอนี้', 'THEIRS', 7]])('BUY-01/S26 somebody else saved first: %s', async (choice, billNo, qty) => {
  const one = begin(bill())
  await open('?draft=1')
  save(one, bill({ billNo: 'THEIRS', lines: [line({ qty: 7 })] }))
  await type('เลขที่บิลผู้ขาย', 'MINE')
  await saved()
  expect(text()).toContain('เลขที่บิลผู้ขาย: คนอื่นบันทึก THEIRS จอนี้ MINE')
  expect(text()).toContain('บรรทัด 1: Made-up A ความแรงไม่ทราบ ซื้อ คนอื่นบันทึก 7 จอนี้ 10เลือกก่อน')
  await type('Lot', 'MADE-UP-L2')
  await saved()
  expect(one.details.billNo).toBe('THEIRS')
  expect(changes()).toHaveLength(1)
  await push(choice)
  await saved()
  expect([field('เลขที่บิลผู้ขาย').value, one.details.billNo, one.details.lines[0]?.qty]).toEqual([billNo, billNo, qty])
})

test('BUY-01/S25 leaving sends what is not saved yet, and an answer that never came is still known after', async () => {
  begin(bill())
  await open('?draft=1')
  replies['POST /api/goods-receipts/1/change'] = [{ status: 500, body: {} }]
  await type('เลขที่บิลผู้ขาย', 'MADE-UP 3')
  await push('ดูร่างทั้งหมด')
  expect(changes()).toHaveLength(1)
  expect(text()).toContain('บิล MADE-UP 3 ยังบันทึกไม่ครบ')
  await push('สมมติ ค้าส่ง')
  expect(field('เลขที่บิลผู้ขาย').value).toBe('MADE-UP 3')
  await push('ลองใหม่ตอนนี้')
  await saved()
  expect(receipts[0]?.details.billNo).toBe('MADE-UP 3')
})

test('BUY-01/S27 a unit that changed is only taken by a person', async () => {
  begin(bill())
  units = [{ ...tablet, baseUnit: 'แผง', unitName: 'แผง' }, { ...box, baseUnit: 'แผง' }]
  await open('?draft=1')
  expect(text()).toContain('ตอนคีย์หน่วยเป็น กล่อง (10 เม็ด)')
  expect(field('หน่วย').value).toContain('เม็ด')
  await type('Lot', 'MADE-UP-L2')
  await saved()
  expect(changes()[0]?.body.details.lines[0]?.baseUnit).toBe('เม็ด')
  expect(isOff(check)).toBe(true)
  await push('ตรวจจำนวนแล้ว ใช้ กล่อง (10 แผง)')
  await saved()
  expect(receipts[0]?.details.lines[0]).toMatchObject({ unitId: 2, baseUnit: 'แผง', qty: 10 })
  expect(isOff(check)).toBe(false)
})

test('BUY-01/S27 a unit that is not used any more needs another one', async () => {
  begin(bill())
  units = [tablet]
  await open('?draft=1')
  expect(text()).toContain('ตอนนี้เลิกใช้หน่วยนี้แล้ว เลือกหน่วยใหม่และตรวจจำนวน จึงจะรับเข้าได้')
  expect(isOff(check)).toBe(true)
  await type('หน่วย', JSON.stringify([1, 'เม็ด', 1, 'เม็ด']))
  await saved()
  expect(isOff(check)).toBe(false)
})

const dialog = () => document.querySelector('[role=dialog]')?.textContent
const before = (id: number) => ({ id, status: 'confirmed' as const, receiptNo: `RC-2569-11-A-00000${id}`, supplierName: 'สมมติ ค้าส่ง', billNo: 'MADE-UP 1', receivedOn: '2026-11-01' })

test('BUY-01/S28 BUY-01/S29 all is said before, every bill was seen, and no answer is not done', async () => {
  begin(bill({ billDiscount: null, lines: [line({ lotNo: null }), line({ lineTotal: null })] }))
  warnings = { license: 'expired', isSupplierRetired: true, sameBills: [before(7), before(8)] }
  await open('?draft=1')
  await push(check)
  for (const said of ['RC-2569-11-A-000007', 'RC-2569-11-A-000008', 'หมดอายุแล้ว', 'เลิกใช้แล้ว', 'ทุนของทุกบรรทัดที่ยอดไม่เป็น 0 จะเป็น “ไม่ทราบ”', 'Lot หรือวันหมดอายุของบรรทัด 1: ขึ้นงานค้าง', 'ส่วนลดของบรรทัด 2']) expect(dialog()).toContain(said)
  expect(dialog()).toContain('ดูที่กล่องแล้วใส่ตอนนี้ อย่าเดา') // it can be filled in later, but that is no reason to leave it
  replies['POST /api/goods-receipts/1/confirm'] = [{ status: 409, body: { code: 'same_bill', message: 'เลขบิลนี้รับเข้าแล้ว' } }, { after: 'no answer' }]
  warnings = { ...warnings, sameBills: [before(9), before(8), before(7)] }
  await push('รับเข้า 2 บรรทัด')
  expect(dialog()).toContain('ยังไม่ได้รับเข้า มีใบรับของบิลเดียวกันเพิ่มมา')
  expect(dialog()).toContain('RC-2569-11-A-000009')
  await push('รับเข้า 2 บรรทัด')
  expect(dialog()).toContain('ไม่ทราบว่ารับเข้าแล้วหรือยัง')
  expect(confirmed).toEqual([])
  await push('ส่งยืนยันอีกครั้ง')
  expect(confirmed).toEqual([1])
  expect(text()).toContain('รับเข้าแล้ว ดูได้อย่างเดียว')
  expect(text()).not.toContain('ยังเป็นร่าง')
  expect(sent.filter(({ path }) => path.endsWith('/confirm')).map(({ body }) => body)).toEqual([{ version: 1, sameBills: [7, 8] }, { version: 1, sameBills: [9, 8, 7] }, { version: 1, sameBills: [9, 8, 7] }])
})

test('BUY-02/S18 BUY-02/S19 each line is accepted by itself, and only as it was saved', async () => {
  const yes = new Set<number>()
  begin(bill({ lines: [line(), line({ lotNo: 'MADE-UP-L2' })] }))
  checksOf = (_, i) => ({ seen: `line ${i}`, unusual: [odd('quantity', yes.has(i) ? 'สมมติ หนึ่ง' : null)], unchecked: ['price'], compared: { lastCost: 10000, lastQty: 100, mostQty: 10, priceSatang: null, priceFactor: null } })
  await open('?draft=1')
  expect(text()).toContain('จำนวนมากกว่าที่เคยรับมาก')
  expect(text()).toContain('ตรวจไม่ได้ เพราะไม่มีข้อมูลพอ: ราคาขายเทียบทุน')
  expect(text()).toContain('ทุนครั้งก่อน 100.00 ต่อ 100 เม็ด')
  expect(text()).not.toContain('ผ่าน')
  expect(text()).toContain('เหลือ 2 จุด')
  await type('Lot', 'MADE-UP-L3')
  expect(isOff('บรรทัด 1 ถูกต้องแล้ว')).toBe(true)
  await saved()
  yes.add(0)
  await push('บรรทัด 1 ถูกต้องแล้ว')
  expect(sent.at(-1)).toMatchObject({ path: '/api/goods-receipts/1/accept', body: { version: 2, line: 0, seen: 'line 0' } })
  expect(text()).toContain('สมมติ หนึ่ง ยืนยันว่าถูกต้องเมื่อ')
  expect(text()).toContain('เหลือ 1 จุด')
  replies['POST /api/goods-receipts/1/accept'] = [changed]
  await push('บรรทัด 2 ถูกต้องแล้ว')
  expect(text()).toContain('มีคนแก้ข้อมูลนี้ไปก่อน')
  expect(isOff(check)).toBe(true)
})

test('BUY-02/S18 BUY-02/S20 who may not see costs hears of them only when they confirm', async () => {
  begin(bill())
  checksOf = () => ({ atConfirm: ['cost'] })
  await open('?draft=1')
  expect(text()).toContain('ยังไม่ได้ตรวจ จะตรวจตอนกดยืนยันรับเข้า: ทุนเทียบครั้งก่อน')
  expect(text()).not.toContain('ใช้เทียบ')
  await push(check)
  replies['POST /api/goods-receipts/1/confirm'] = [{ status: 409, body: { code: 'unusual', message: 'มีข้อผิดปกติที่ยังไม่มีใครยืนยัน' } }]
  checksOf = () => ({ unusual: [odd('changed')] })
  await push('รับเข้า 1 บรรทัด')
  expect(document.querySelector('[role=dialog]')).toBeNull()
  expect(text()).toContain('ไม่มีอะไรเข้าสต็อก')
  expect(text()).toContain('ตัวเลขต่างจากที่ตรวจไปแล้ว')
  expect(confirmed).toEqual([])
})

test('BUY-01/S31 a draft that somebody else saved says who goes on with it, and sends nothing more', async () => {
  const one = begin(bill())
  await open('?draft=1')
  save(one, bill({ billNo: 'THEIRS', lines: [line({ lineTotal: null })] }))
  one.isMoneyHidden = true
  replies['POST /api/goods-receipts/1/change'] = [{ status: 403, body: { code: 'receipt_of_other', message: 'ร่างนี้มีคนอื่นบันทึกล่าสุด' } }]
  await type('Lot', 'MADE-UP-L2')
  await saved()
  await saved()
  expect(text()).toContain('ให้คนที่บันทึกล่าสุด หรือเจ้าของและเภสัชกรที่เห็นทุนทำต่อ')
  expect(field('Lot').value).toBe('MADE-UP-L2')
  expect(changes()).toHaveLength(1)
  await push('ดูร่างทั้งหมด')
  await push('สมมติ ค้าส่ง')
  expect(text()).toContain('คุณทำร่างนี้ต่อไม่ได้')
  expect(document.querySelector('input')).toBeNull()
})

test.each([['จำนวนซื้อ', '3'], ['แถม', ''], ['ราคาต่อหน่วย', '33.33'], ['ยอดรวมบรรทัด', '100.00'], ['ส่วนลดบรรทัด', '0.00'], ['ส่วนลดท้ายบิล', '0.00'], ['ยอดท้ายบิลผู้ขาย', '']])('BUY-01/S33 the next box is scanned in %s', async (label, was) => {
  begin(bill({ lines: [line({ qty: 3, freeQty: null, lineTotal: null })] }))
  await open('?draft=1')
  await type('ยอดรวมบรรทัด', '100.00')
  await saved()
  field(label).focus()
  await gun('2000000000022')
  expect(field(label).value).toBe(was)
  expect(fields('จำนวนซื้อ').map((each) => each.value)).toEqual(['3', ''])
  expect(document.activeElement).toBe(field('จำนวนซื้อ', 1))
  await gun('2000000000039')
  expect(text()).toContain('เลข 2000000000039 ไม่มีในร้าน')
  await saved()
  expect(receipts[0]?.details).toMatchObject({ billDiscount: 0, billTotal: null, lines: [{ qty: 3, freeQty: null, unitPrice: 3333, lineTotal: 10000, lineDiscount: 0 }, { ...box, qty: null }] })
  // What was worked out is still worked out.
  await type('จำนวนซื้อ', '4')
  expect(field('ราคาต่อหน่วย').value).toBe('25.00')
})

test('BUY-01/S33 what a person typed, fast or slow or put in at once, stays', async () => {
  begin(bill())
  await open('?draft=1')
  for (const [label, value, gap] of [['จำนวนซื้อ', '1000000', 5], ['ยอดรวมบรรทัด', '10000000', 5], ['ยอดรวมบรรทัด', '9999999.99', 5], ['จำนวนซื้อ', '120', 200]] as const) {
    await type(label, '')
    field(label).focus()
    await strike([...value, 'Enter'], gap)
    expect(field(label).value).toBe(value)
  }
  await type('ส่วนลดบรรทัด', '1,250.50')
  field('ส่วนลดบรรทัด').focus()
  await strike(['Enter'], 5)
  await saved()
  expect(receipts[0]?.details.lines).toMatchObject([{ qty: 120, lineTotal: 999999999, lineDiscount: 125050 }])
  expect(text()).not.toContain('บาร์โค้ด')
})

test.each([['จำนวนซื้อ', '2000000000022'], ['จำนวนซื้อ', '32000000000022'], ['แถม', '20000009'], ['ส่วนลดบรรทัด', '0.002000000000022'], ['ราคาต่อหน่วย', '00123457']])('BUY-01/S33 a code that came into %s in another way is said and not saved: %s', async (label, value) => {
  begin(bill())
  await open('?draft=1')
  await type(label, value)
  await saved()
  expect(text()).toContain('น่าจะเป็นเลขบาร์โค้ด')
  expect(changes()).toHaveLength(0)
})

test('BUY-01/S33 a lot number and a bill number may be long, and are only pointed out', async () => {
  begin(bill())
  await open('?draft=1')
  field('Lot').focus()
  await type('Lot', '')
  await gun('2000000000022')
  expect(text()).toContain('ยาวเท่าเลขบาร์โค้ด')
  await saved()
  expect(receipts[0]?.details.lines).toMatchObject([{ lotNo: '2000000000022' }])
})

const found = (rest: { isConfirmed?: boolean; cannotSellBecause?: string[] }): Reply => ({ status: 200, body: { product: { id: 1, tradeName: 'Made-up A', baseUnit: 'เม็ด', cannotSellBecause: rest.cannotSellBecause ?? [] }, unitId: 2, unit: 'กล่อง', factor: 10, isConfirmed: rest.isConfirmed ?? true } })

test('BUY-01/S23 a barcode that nobody confirmed is taken with a warning, and a product that is not sold here is not', async () => {
  begin(bill({ lines: [] }))
  await open('?draft=1')
  replies['GET /api/barcode'] = [found({ isConfirmed: false }), found({ cannotSellBecause: ['not_in_shop'] })]
  await scanned('2000000000022')
  expect(text()).toContain('ยังไม่มีใครยืนยันเลข 2000000000022 กับกล่องจริง')
  expect(fields('จำนวนซื้อ')).toHaveLength(1)
  await scanned('2000000000022')
  expect(text()).toContain('สาขานี้ยังไม่ได้เปิดขาย Made-up A')
  expect(fields('จำนวนซื้อ')).toHaveLength(1)
})

test.each([
  ['less the discount of the bill', bill({ billDiscount: 1050, lines: [line({ lineDiscount: 500 }), line({ lineTotal: 5000 })] }), '145.00', '134.50'],
  ['not known with a line that is not', bill({ billDiscount: 1050, lines: [line(), line({ lineTotal: null })] }), 'ไม่ทราบ', 'ไม่ทราบ'],
  ['not known without the discount of the bill', bill({ billDiscount: null }), '100.00', 'ไม่ทราบ'],
])('BUY-01/S28 the total is %s', async (_, details, lines, all) => {
  begin(details)
  await open('?draft=1')
  expect(text()).toContain(`รวมทุกบรรทัด${lines}หลังส่วนลดท้ายบิล${all}`)
  await push(check)
  expect(dialog()).toContain(`ยอดหลังส่วนลด${all}`)
})

const every = 'ทุนของทุกบรรทัดที่ยอดไม่เป็น 0 จะเป็น “ไม่ทราบ”'
// The same cases as costsOf of the server. costs is what it gives, and only to who may see costs.
test.each<[string, Partial<GoodsReceiptDetails>, (number | null)[] | undefined, string[], string[]]>([
  ['the tax of the bill', { taxMode: 'unknown' }, undefined, [`ไม่ทราบภาษีในบิลนี้: ${every}`], ['บิลมี VAT']],
  ['the discount of the bill', { billDiscount: null }, undefined, [`ไม่ทราบส่วนลดท้ายบิล: ${every}`], ['บิลมี VAT']],
  ['one line', { lines: [line(), line({ lineDiscount: null })] }, [10000, null], ['ทุนของบรรทัด 2 จะเป็น “ไม่ทราบ”', 'ไม่ทราบยอดหรือส่วนลดของบรรทัด 2: ทุนของบรรทัดนั้น'], [every]],
  ['one line, and a discount to share', { billDiscount: 100, lines: [line(), line({ lineTotal: null })] }, [null, null], ['ทุนของบรรทัด 1, 2 จะเป็น “ไม่ทราบ”', `ไม่ทราบยอดหรือส่วนลดของบรรทัด 2: มีส่วนลดท้ายบิลที่ต้องแบ่ง ${every}`], []],
  ['the VAT of the shop, with a rate on the bill', { taxMode: 'included', vatRate: 700 }, [null], ['ทุนของบรรทัด 1 จะเป็น “ไม่ทราบ”', `ถ้าร้านยังไม่ได้ตั้งว่าจด VAT หรือไม่ ${every}`], ['ไม่ได้ใส่อัตรา']],
  ['the VAT of the shop, for who sees no costs', { taxMode: 'added', vatRate: 700 }, undefined, [`ถ้าร้านยังไม่ได้ตั้งว่าจด VAT หรือไม่ ${every}`], ['ตามข้อมูลตอนนี้']],
  ['the rate of the shop too', { taxMode: 'included' }, undefined, [`จะใช้อัตราที่ร้านตั้งไว้ · ถ้าร้านยังไม่ได้ตั้งว่าจด VAT หรือไม่ หรือยังไม่ได้ตั้งอัตรา ${every}`], []],
  ['the VAT of the shop, when only a line of 0 has a cost', { taxMode: 'included', vatRate: 700, lines: [line({ lineTotal: 0 }), line()] }, [0, null], ['ทุนของบรรทัด 2 จะเป็น', 'ถ้าร้านยังไม่ได้ตั้งว่าจด VAT หรือไม่'], []],
  ['nothing', { taxMode: 'included', vatRate: 700 }, [9346], [], ['จะเป็น “ไม่ทราบ”']],
  ['nothing with the rate of the shop', { taxMode: 'included' }, [9346], ['จะใช้อัตราที่ร้านตั้งไว้'], ['จะเป็น “ไม่ทราบ”']],
])('BUY-01/S28 a cost will not be known because of %s', async (_, details, costs, said, notSaid) => {
  begin(bill(details), costs && { costs })
  await open('?draft=1')
  await push(check)
  for (const each of said) expect(dialog()).toContain(each)
  for (const each of notSaid) expect(dialog()).not.toContain(each)
})

const confirms = () => sent.filter(({ path }) => path.endsWith('/confirm'))

test('BUY-01/S34 what somebody else changed is looked at before the goods come in', async () => {
  const one = begin(bill())
  await open('?draft=1')
  save(one, bill({ lines: [line({ qty: 100, lotNo: 'MADE-UP-L9' })] }))
  await push(check)
  expect(dialog()).toBeUndefined()
  expect(text()).toContain('มีคนแก้ร่างนี้ไปก่อน จอนี้ยังเป็นค่าก่อนแก้')
  expect(text()).toContain('ซื้อ คนอื่นบันทึก 100 จอนี้ 10 · Lot คนอื่นบันทึก MADE-UP-L9 จอนี้ MADE-UP-L1')
  expect([field('จำนวนซื้อ').value, isOff(check)]).toEqual(['10', true])
  await saved()
  expect(changes()).toHaveLength(0)
  await push('ดูแล้ว ใช้ค่าล่าสุดนี้')
  expect(field('จำนวนซื้อ').value).toBe('100')
  await push(check)
  await push('รับเข้า 1 บรรทัด')
  expect(confirms().map(({ body }) => body.version)).toEqual([2])
  expect(confirmed).toEqual([1])
})

test('BUY-01/S34 what changed while the dialog is open is not confirmed with the next press', async () => {
  const one = begin(bill())
  await open('?draft=1')
  await push(check)
  save(one, bill({ lines: [line({ qty: 100 })] }))
  replies['POST /api/goods-receipts/1/confirm'] = [{ status: 409, body: { code: 'same_bill', message: 'เลขบิลนี้รับเข้าแล้ว' } }]
  await push('รับเข้า 1 บรรทัด')
  expect(dialog()).toBeUndefined()
  expect(text()).toContain('ยังไม่ได้รับเข้า ไม่มีอะไรเข้าสต็อก')
  expect(text()).toContain('ซื้อ คนอื่นบันทึก 100 จอนี้ 10')
  expect([isOff(check), confirmed]).toEqual([true, []])
})

test('BUY-01/S34 what somebody else saved does not come on the screen by itself', async () => {
  const one = begin(bill())
  await open('?draft=1')
  checksOf = () => ({ unusual: [odd('quantity')] })
  await push(check)
  save(one, bill({ lines: [line({ qty: 100 })] }))
  replies['POST /api/goods-receipts/1/accept'] = ['no answer']
  await push('บรรทัด 1 ถูกต้องแล้ว')
  await settle(11_000)
  expect(field('จำนวนซื้อ').value).toBe('10')
  expect(text()).toContain('ซื้อ คนอื่นบันทึก 100 จอนี้ 10')
})

// The tone mark after the vowel, a space too many, and a character that nobody sees.
test.each(['answer', 'no answer'])('BUY-01/S34 what the server writes in another way is no change by somebody else: %s', async (how) => {
  const one = begin(bill())
  await open('?draft=1')
  if (how === 'no answer') replies['POST /api/goods-receipts/1/change'] = [{ after: 'no answer' }]
  await type('เลขที่บิลผู้ขาย', 'น\u0E33\u0E48\u200B  ก')
  await settle(1_100)
  one.details = { ...one.details, billNo: 'น\u0E48\u0E33 ก' }
  if (how === 'no answer') await push('ลองใหม่ตอนนี้')
  await saved()
  await push(check)
  expect(text()).not.toContain('มีคน')
  expect(dialog()).toContain('ยืนยันรับเข้า')
  expect(changes()).toHaveLength(1)
})

test('BUY-01/S34 the same person saves and confirms at once, however the server writes it', async () => {
  const one = begin(bill())
  await open('?draft=1')
  await type('Lot', 'made-up-l2')
  await settle(1_100)
  one.details = { ...one.details, lines: [line({ lotNo: 'MADE-UP-L2 IN ANOTHER WAY' })] }
  await push(check)
  expect(dialog()).toContain('ยืนยันรับเข้า')
})

test.each(['วันที่รับ', 'ครบกำหนดจ่าย', 'วันผลิต', 'วันหมดอายุ'])('BUY-01/S35 a day that is none is said at %s and not saved', async (label) => {
  begin(bill({ dueOn: '2026-12-15', lines: [line({ madeOn: '2026-01-01' })] }))
  await open('?draft=1')
  const errorAt = () => field(label).getAttribute('aria-describedby')?.split(' ').map((id) => document.getElementById(id)?.textContent).join(' ')
  const was = field(label).value
  for (const typed of ['0002-12-01', '2569-12-01', '20260-12-01']) {
    // happy-dom keeps no year of five digits, and a browser does.
    if (typed.startsWith('20260')) await act(async () => { Object.defineProperty(field(label), 'value', { configurable: true, get: () => typed, set: () => {} }).dispatchEvent(new Event('input', { bubbles: true })) })
    else await type(label, typed)
    await saved()
    expect(errorAt()).toContain('ใส่วัน เดือน และปีให้ครบ')
    expect(text()).toContain('ยังไม่ได้บันทึก เพราะมีช่องที่ต้องแก้')
  }
  // Only a part of it: the browser says that the field is empty, and that this is wrong.
  Reflect.deleteProperty(field(label), 'value')
  await type(label, was)
  expect(errorAt()).not.toContain('ให้ครบ')
  Object.defineProperty(field(label), 'validity', { configurable: true, value: { badInput: true } })
  await type(label, '')
  await saved()
  expect(errorAt()).toContain('ใส่วัน เดือน และปีให้ครบ')
  expect(changes()).toHaveLength(0)
  // Emptied all the way it is not known.
  Object.defineProperty(field(label), 'validity', { configurable: true, value: { badInput: false } })
  await act(async () => { field(label).focus(); field(label).blur() })
  await saved()
  expect(errorAt()).not.toContain('ให้ครบ')
  expect(changes()).toHaveLength(1)
})

test('BUY-01/S36 a box is scanned with the focus nowhere, on a button and after a button is gone', async () => {
  begin(bill({ lines: [line(), line({ lotNo: 'MADE-UP-L2' })] }))
  const yes = new Set<number>()
  checksOf = (_, i) => ({ unusual: i === 0 ? [odd('quantity', yes.has(0) ? 'สมมติ หนึ่ง' : null)] : [] })
  await open('?draft=1')
  expect(document.activeElement).toBe(document.body)
  await gun('2000000000022')
  expect(fields('จำนวนซื้อ')).toHaveLength(3)
  await saved()
  yes.add(0)
  await push('บรรทัด 1 ถูกต้องแล้ว')
  expect(document.activeElement).not.toBe(document.body)
  await gun('2000000000039')
  expect(text()).toContain('เลข 2000000000039 ไม่มีในร้าน')
  await push('เอาบรรทัด 3. Made-up A ความแรงไม่ทราบ ออก')
  await gun('2000000000022')
  expect(fields('จำนวนซื้อ')).toHaveLength(3)
  button('ดูร่างทั้งหมด').focus()
  await gun('2000000000022')
  expect(fields('จำนวนซื้อ')).toHaveLength(4)
})

test('BUY-01/S36 a scanner presses no button, and scans nothing behind a dialog', async () => {
  begin(bill())
  checksOf = () => ({ unusual: [odd('quantity')] })
  await open('?draft=1')
  button('บรรทัด 1 ถูกต้องแล้ว').focus()
  let isStopped = false
  const watch = (event: Event) => { isStopped = (event as KeyboardEvent).key === 'Enter' && event.defaultPrevented }
  document.addEventListener('keydown', watch)
  await strike([...'MADE-UP', 'Enter'], 5)
  expect(isStopped).toBe(true)
  await strike(['Enter'], 300)
  expect(isStopped).toBe(false)
  document.removeEventListener('keydown', watch)
  await push('ทิ้งร่างนี้')
  await gun('2000000000022')
  expect(fields('จำนวนซื้อ')).toHaveLength(1)
})

test('BUY-02/S19 what was accepted is not said beside a value that came after', async () => {
  begin(bill())
  checksOf = () => ({ unusual: [odd('quantity', 'สมมติ หนึ่ง')] })
  await open('?draft=1')
  expect(text()).toContain('สมมติ หนึ่ง ยืนยันว่าถูกต้องเมื่อ')
  replies['POST /api/goods-receipts/1/change'] = ['no answer']
  await type('จำนวนซื้อ', '900')
  expect(text()).not.toContain('ยืนยันว่าถูกต้องเมื่อ')
  await saved()
  expect(text()).not.toContain('ยืนยันว่าถูกต้องเมื่อ')
  expect(text()).toContain('ที่เคยยืนยันไว้เป็นของค่าก่อนแก้')
})

/** An answer that comes when the test says so. */
function later() {
  const answers: ((reply: Reply) => void)[] = []
  const reply = new Promise<Reply>((done) => { answers.push(done) })
  return { reply, come: (one: Reply) => answers[0]?.(one) }
}
const inRound = async () => {
  address = '?draft=1'
  confirmed = []
  const show = await mount(<Round key="before"><Address /></Round>)
  await settle()
  let times = 0
  return async () => { await show(<Round key={`after ${++times}`}><Address /></Round>); await settle() }
}
const beforeLock = 'ก่อนล็อกจอมีที่พิมพ์ไว้ในร่างนี้ และอาจยังไม่ได้บันทึก'

test('BUY-01/S37 with the lock nothing more is sent, and whoever comes back is told', async () => {
  begin(bill())
  const lock = await inRound()
  const { reply, come } = later()
  replies['POST /api/goods-receipts/1/change'] = [reply]
  await type('Lot', 'MADE-UP-L2')
  await settle(1_100)
  await type('จำนวนซื้อ', '12')
  await lock()
  come({ status: 500, body: {} })
  await saved()
  await settle(11_000)
  expect(changes()).toHaveLength(1)
  expect(field('จำนวนซื้อ').value).toBe('10')
  expect(text()).toContain(beforeLock)
})

test.each([['typed just now', false], ['saved before', true]])('BUY-01/S37 locked with what was %s', async (_, isSaved) => {
  begin(bill())
  const lock = await inRound()
  await type('จำนวนซื้อ', '12')
  if (isSaved) await saved()
  await lock()
  await saved()
  expect(changes()).toHaveLength(isSaved ? 1 : 0)
  expect(field('จำนวนซื้อ').value).toBe(isSaved ? '12' : '10')
  expect(text()?.includes(beforeLock)).toBe(!isSaved)
})

test('BUY-01/S25 what was typed during a save is sent once more after the page closes', async () => {
  begin(bill())
  await open('?draft=1')
  const { reply, come } = later()
  replies['POST /api/goods-receipts/1/change'] = [reply]
  await type('Lot', 'MADE-UP-L2')
  await settle(1_100)
  await type('Lot', 'MADE-UP-L3')
  await push('ดูร่างทั้งหมด')
  come({ status: 200, body: { ...stateOf(receipts[0]!), version: 1 } })
  await saved()
  expect(changes()).toHaveLength(2)
  expect(receipts[0]?.details.lines[0]?.lotNo).toBe('MADE-UP-L3')
})

/** What the same keys give when the computer is set to Thai. */
const inThai = (code: string) => [...code].map((key) => ({ '#': '๒', ']': 'ล', E: 'ฎ', 0: 'จ', 1: 'ๅ', 2: '/', 3: '-', 9: 'ต', A: 'ฤ', F: 'โ', P: 'ญ', '-': 'ข' })[key] ?? key).join('')
const search = 'ยิง Barcode หรือค้นสินค้าที่มีในร้าน'
/** Holds back the answer about the next box. */
function heldAnswer() {
  let give: ((reply: Reply) => void) | undefined
  const held = new Promise<Reply>((done) => { give = done });
  (replies['GET /api/barcode'] ??= []).push(held)
  return async (reply: Reply = found({})) => { give?.(reply); await settle() }
}

test.each([['จำนวนซื้อ', '10'], ['ยอดรวมบรรทัด', '100.00'], ['ยอดท้ายบิลผู้ขาย', ''], [search, '']])('BUY-01/S38 with a Thai keyboard a box is scanned in %s', async (label, was) => {
  begin(bill())
  await open('?draft=1')
  field(label).focus()
  await gun(inThai('2000000000022'))
  expect([field(label).value, fields('จำนวนซื้อ').map((each) => each.value)]).toEqual([was, ['10', '']])
  field(label).focus()
  await gun(inThai('2000000000039'))
  expect([field(label).value, text()?.includes('เลข 2000000000039 ไม่มีในร้าน')]).toEqual([was, true])
  await saved()
  expect(receipts[0]?.details.lines).toMatchObject([{ qty: 10, lineTotal: 10000 }, { ...box, qty: null }])
})

test('BUY-01/S38 with a Thai keyboard: nowhere, a code with letters, a word and the wrong field', async () => {
  begin(bill())
  await open('?draft=1')
  await gun(inThai('2000000000022'))
  expect(fields('จำนวนซื้อ')).toHaveLength(2)
  for (const code of ['PFA-000123', inThai('PFA-000123')]) {
    replies['GET /api/barcode'] = [{ status: 422, body: { code: 'invalid', message: 'ข้อมูลยังไม่ถูกต้อง', fields: [{ field: 'code', message: 'เลขบาร์โค้ดไม่ถูกต้อง' }] } }]
    field('จำนวนซื้อ').focus()
    await gun(code)
    expect([field('จำนวนซื้อ').value, text()?.includes('PFA-000123: เลขบาร์โค้ดไม่ถูกต้อง')]).toEqual(['10', true])
    await push('ดูแล้ว: PFA-000123')
  }
  field(search).focus()
  await gun('ยาแก้ไอ')
  expect(field(search).value).toBe('ยาแก้ไอ')
  for (const label of ['Lot', 'เลขที่บิลผู้ขาย']) {
    await type(label, '')
    expect(text()).not.toContain('ยาวเท่าเลขบาร์โค้ด')
    field(label).focus()
    await gun(inThai('2000000000022'))
    expect(text()).toContain('ยาวเท่าเลขบาร์โค้ด')
    await type(label, '')
  }
  await type('แถม', inThai('2000000000022'))
  expect(text()).toContain('น่าจะเป็นเลขบาร์โค้ด')
})

test('BUY-01/S39 a box without an answer yet holds back the last check, also one that came during it', async () => {
  begin(bill())
  await open('?draft=1')
  const answerBox = heldAnswer()
  await gun('2000000000022')
  expect([isOff(check), text()?.includes('รอคำตอบของกล่องที่ยิง 1 กล่อง')]).toEqual([true, true])
  await answerBox()
  await type('จำนวนซื้อ', '1', 1)
  await type('แถม', '0', 1)
  await saved()

  let look: ((reply: Reply) => void) | undefined
  replies['GET /api/goods-receipts/1'] = [new Promise<Reply>((done) => { look = done })]
  await push(check)
  const answerLate = heldAnswer()
  await gun('2000000000022')
  look?.(answer(new URL('http://shop.test/api/goods-receipts/1'), undefined, null))
  await settle()
  expect(dialog()).toBeUndefined()
  await answerLate()
  expect(fields('จำนวนซื้อ')).toHaveLength(3)
  await type('จำนวนซื้อ', '2', 2)
  await type('แถม', '0', 2)
  await saved()
  await push(check)
  await push('รับเข้า 3 บรรทัด')
  expect([confirmed, receipts[0]?.details.lines.map(({ qty }) => qty)]).toEqual([[1], [10, 1, 2]])
})

test('BUY-01/S39 a line that is not saved is never left out of what is confirmed', async () => {
  begin(bill())
  await open('?draft=1')
  await push(check)
  await type('Lot', 'MADE-UP-L9')
  await push('รับเข้า 1 บรรทัด')
  expect([confirms(), dialog()]).toEqual([[], undefined])
})

test('BUY-01/S39 BUY-01/S40 a box that nobody knows is scanned again or seen, and each warning stays', async () => {
  begin(bill())
  await open('?draft=1')
  replies['GET /api/barcode'] = ['no answer', found({ isConfirmed: false })]
  await gun('2000000000039')
  await gun('2000000000022')
  await type('จำนวนซื้อ', '1', 1)
  await type('แถม', '0', 1)
  await type(search, 'Made-up')
  await saved()
  await push('Made-up A ความแรงไม่ทราบ')
  expect(text()).toContain('ไม่ทราบว่าเลข 2000000000039 คือสินค้าใด')
  expect(text()).toContain('ยังไม่มีใครยืนยันเลข 2000000000022 กับกล่องจริง')
  await push('เอาบรรทัด 3. Made-up A ความแรงไม่ทราบ ออก')
  await saved()
  expect([isOff(check), text()?.includes('มีกล่องที่ยิงแล้วไม่ทราบว่าคือสินค้าใด')]).toEqual([true, true])
  await gun('2000000000039')
  expect([isOff(check), text()?.includes('ไม่ทราบว่าเลข'), text()?.includes('เลข 2000000000039 ไม่มีในร้าน')]).toEqual([false, false, true])
  await push('ดูแล้ว: 2000000000022')
  expect([text()?.includes('ยังไม่มีใครยืนยันเลข'), text()?.includes('เลข 2000000000039 ไม่มีในร้าน')]).toEqual([false, true])
})

test('BUY-01/S39 whoever leaves before the answers finds the line and the warning', async () => {
  begin(bill())
  await open('?draft=1')
  const [first, second] = [heldAnswer(), heldAnswer()]
  await gun('2000000000022')
  await gun('2000000000039')
  await push('ดูร่างทั้งหมด')
  await first()
  await second({ status: 404, body: { code: 'barcode_not_found', message: 'ไม่พบ' } })
  await saved()
  await push('สมมติ ค้าส่ง')
  expect([fields('จำนวนซื้อ').length, text()?.includes('เลข 2000000000039 ไม่มีในร้าน'), receipts[0]?.details.lines.length]).toEqual([2, true, 2])
})

test.each<[string, () => Promise<unknown> | void, () => HTMLElement]>([
  ['types on', () => strike(['7'], 300), () => field('แถม')],
  ['goes to another field', () => field('Lot').focus(), () => field('Lot')],
  ['does nothing', () => {}, () => field('จำนวนซื้อ', 1)],
])('BUY-01/S41 the answer comes late and the person %s', async (_, meanwhile, place) => {
  begin(bill())
  await open('?draft=1')
  field('แถม').focus()
  const answerBox = heldAnswer()
  await gun('2000000000022')
  await act(async () => { await meanwhile() })
  await answerBox()
  expect(fields('จำนวนซื้อ')).toHaveLength(2)
  expect(document.activeElement).toBe(place())
})

test.each([[20, 'พบ 20 รายการ'], [21, 'แสดง 20 รายการแรก ยังมีอีก']])('BUY-01/S42 of %i that were found it says: %s', async (count, words) => {
  begin(bill({ supplierId: null }))
  await open('?draft=1')
  const some = Array.from({ length: count }, (_, i) => ({ id: i + 1, tradeName: `Made-up ${i}`, name: `สมมติ ${i}`, cannotSellBecause: [] }))
  replies['GET /api/products'] = [{ status: 200, body: { products: some } }]
  replies['GET /api/suppliers'] = [{ status: 200, body: { suppliers: some } }]
  for (const [label, typed] of [[search, 'Made-up'], ['ค้นผู้ขายด้วยชื่อ', 'สมมติ']] as const) {
    await type(label, typed)
    await settle(400)
    await settle()
    const list = [...document.querySelectorAll('ul')].find((each) => each.getAttribute('aria-label') === `ผลของ ${label}`)
    expect([list?.children.length, list?.parentElement?.textContent?.includes(words)]).toEqual([20, true])
  }
})

// Nothing is laid out here. The button has a height and one line of its own, so without the ! what is long stands over the next one.
test.each(['Made-up with many words '.repeat(6).trim(), `Made-up${'x'.repeat(150)}`])('BUY-01/S120 a long name has all the lines that it needs, and what is said after it: %s', async (tradeName) => {
  begin(bill())
  await open('?draft=1')
  replies['GET /api/products'] = [{ status: 200, body: { products: [] } }, { status: 200, body: { products: [{ id: 2, tradeName, strengthText: null, cannotSellBecause: ['not_in_shop'] }] } }]
  await type(search, 'Made-up')
  await settle(400)
  await settle()
  const one = button(`${tradeName} ความแรงไม่ทราบ · สาขานี้ยังไม่ได้เปิดขาย`)
  expect(['h-auto!', 'whitespace-normal!', 'wrap-anywhere'].filter((each) => !one.classList.contains(each))).toEqual([])
})

const mayLack = 'ก่อนล็อกจอมีกล่องที่ยิงแล้วไม่ทราบผล'
const seenIt = 'ดูแล้ว: กล่องก่อนล็อกจอ'
const none: Reply = { status: 404, body: { code: 'barcode_not_found', message: 'ไม่พบ' } }
/** Whether the browser asks before the page goes away. */
const asksFirst = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }))

test('BUY-01/S43 a box that nobody knows holds back the last check of the next person too, until it was seen', async () => {
  begin(bill())
  const lock = await inRound()
  await gun('2000000000022')
  await type('จำนวนซื้อ', '1', 1)
  await type('แถม', '0', 1)
  await saved()
  await lock()
  expect([text()?.includes(mayLack), isOff(check), asksFirst()]).toEqual([false, false, false])
  replies['GET /api/barcode'] = ['no answer']
  await gun('2000000000039')
  expect(asksFirst()).toBe(true)
  for (const _ of ['the next one', 'the one after']) {
    await lock()
    expect([text()?.includes(mayLack), text()?.includes('2000000000039'), isOff(check), asksFirst()]).toEqual([true, false, true, true])
  }
  await gun('2000000000022')
  await push('เอาบรรทัด 3. Made-up A ความแรงไม่ทราบ ออก')
  await saved()
  expect(isOff(check)).toBe(true)
  await push(seenIt)
  expect([text()?.includes(mayLack), isOff(check), asksFirst()]).toEqual([false, false, false])
  await lock()
  expect([text()?.includes(mayLack), isOff(check)]).toEqual([false, false])
})

test.each<[string, Reply]>([['nothing', 'no answer'], ['a product', found({})], ['no such code', none]])('BUY-01/S43 locked before the answer, which is %s', async (_, reply) => {
  begin(bill())
  const lock = await inRound()
  const [first, second] = [heldAnswer(), heldAnswer()]
  await gun('2000000000022')
  await gun('2000000000039')
  await push('ดูร่างทั้งหมด')
  await lock()
  await first(reply)
  await push('สมมติ ค้าส่ง')
  expect([text()?.includes(mayLack), isOff(check), fields('จำนวนซื้อ').length]).toEqual([true, true, 1])
  await push(seenIt)
  await second(reply)
  await lock()
  expect([text()?.includes(mayLack), isOff(check)]).toEqual([false, false])
})

test('BUY-01/S39 a box that nobody knows since the last check began holds it back', async () => {
  begin(bill())
  await open('?draft=1')
  const { reply, come } = later()
  replies['GET /api/goods-receipts/1'] = [reply]
  await push(check)
  replies['GET /api/barcode'] = ['no answer']
  await gun('2000000000039')
  come(answer(new URL('http://shop.test/api/goods-receipts/1'), undefined, null))
  await settle()
  expect([dialog(), isOff(check)]).toEqual([undefined, true])
  await push('ดูแล้ว: 2000000000039')
  await push(check)
  expect(dialog()).toBeDefined()
})

/** Keys that go down and up again after so many milliseconds. A button acts when Space comes up, if nobody stopped it. */
async function tap(typed: string[], gap: number, held: number) {
  clock = Math.max(clock, performance.now()) + 300
  for (const key of typed) {
    const target = document.activeElement!
    const at = (clock += gap)
    const send = (name: string, timeStamp: number) => target.dispatchEvent(Object.defineProperty(new KeyboardEvent(name, { key, bubbles: true, cancelable: true }), 'timeStamp', { value: timeStamp }))
    await act(async () => {
      const isDown = send('keydown', at)
      if (key === 'Enter' && isDown) (target as HTMLElement).click()
      if (send('keyup', at + held) && isDown && key === ' ') (target as HTMLElement).click()
    })
  }
  await settle(100)
}

test('BUY-01/S44 a scanner presses no button with a space, and a person still does', async () => {
  begin(bill())
  checksOf = () => ({ unusual: [odd('quantity')] })
  await open('?draft=1')
  await gun('2000000000039')
  let clicks = 0
  const count = () => { clicks++ }
  document.addEventListener('click', count)
  for (const name of ['บรรทัด 1 ถูกต้องแล้ว', 'เอาบรรทัด 1. Made-up A ความแรงไม่ทราบ ออก', 'ดูแล้ว: 2000000000039']) {
    for (const code of ['MADE UP', ' MADE-UP', 'MADE-UP ', '  ']) {
      button(name).focus()
      await tap([...code, 'Enter'], 8, 3)
      await tap([...code], 8, 12)
    }
  }
  expect(clicks).toBe(0)
  button('ดูร่างทั้งหมด').addEventListener('click', (event) => event.stopPropagation())
  document.removeEventListener('click', count)
  document.addEventListener('click', count, true)
  for (const [key, held] of [[' ', 5], [' ', 120], ['Enter', 5], ['Enter', 120]] as const) {
    clicks = 0
    button('ดูร่างทั้งหมด').focus()
    await tap([key], 0, held)
    expect([key, held, clicks]).toEqual([key, held, 1])
  }
  document.removeEventListener('click', count, true)
})

test('BUY-01/S45 with a Thai keyboard eight digits in a date are a code', async () => {
  begin(bill())
  await open('?draft=1')
  field('วันหมดอายุ').focus()
  await gun('00000000')
  expect(text()).not.toContain('เลข 00000000 ไม่มีในร้าน')
  await gun(inThai('00000000'))
  expect(text()).toContain('เลข 00000000 ไม่มีในร้าน')
})

test.each(['#', ']E0', 'F'])('BUY-01/S45 the scanner sends %s before the digits', async (mark) => {
  begin(bill())
  await open('?draft=1')
  for (const [index, code] of [`${mark}2000000000022`, inThai(`${mark}2000000000022`)].entries()) {
    field('แถม').focus()
    await gun(code)
    expect(fields('จำนวนซื้อ')).toHaveLength(index + 2)
  }
})

test('BUY-01/S38 the Shift key before a capital letter is not the end of a code', async () => {
  begin(bill())
  await open('?draft=1')
  const struck = [...inThai('PFA-000123')].flatMap((key, i) => (i < 3 ? ['Shift', key] : [key]))
  field(search).focus()
  await strike([...struck, 'Enter'], 5)
  expect(field(search).value).toBe('PFA-000123')
  field('จำนวนซื้อ').focus()
  await strike([...struck, 'Enter'], 5)
  expect(text()).toContain('เลข PFA-000123 ไม่มีในร้าน')
})

test('BUY-01/S46 with an old search what is typed after a scan goes to the new line', async () => {
  begin(bill())
  await open('?draft=1')
  await type(search, 'Made-up')
  field('จำนวนซื้อ').focus()
  await gun('2000000000022')
  await strike(['7'], 300)
  expect(fields('จำนวนซื้อ').map((each) => each.value)).toEqual(['10', '7'])
})

const inList = 'อาจขาดกล่อง'
test('BUY-01/S53 the list says which draft of this shop may lack a box, and the browser asks there too', async () => {
  begin(bill({ billNo: 'MADE-UP 53' }))
  const lock = await inRound()
  await push('ดูร่างทั้งหมด')
  expect([text()?.includes(inList), asksFirst()]).toEqual([false, false])
  await push('สมมติ ค้าส่ง')
  replies['GET /api/barcode'] = ['no answer']
  await gun('2000000000039')
  await push('ดูร่างทั้งหมด')
  expect([text()?.includes(`บิล MADE-UP 53 ${inList}`), asksFirst()]).toEqual([true, true])
  address = ''
  shop = 2
  await lock()
  expect([text()?.includes(inList), asksFirst()]).toEqual([false, false])
  shop = 1
  await lock()
  expect([text()?.includes(`บิล MADE-UP 53 ${inList}`), text()?.includes('2000000000039'), asksFirst()]).toEqual([true, false, true])
  await push('เปิดร่างที่อาจขาดกล่อง')
  await push(seenIt)
  await push('ดูร่างทั้งหมด')
  expect([text()?.includes(inList), asksFirst()]).toEqual([false, false])
})

test.each(['confirmed', 'thrown away'])('BUY-01/S53 a draft that was %s on another device lacks nothing any more', async (how) => {
  const one = begin(bill())
  await open('?draft=1')
  replies['GET /api/barcode'] = ['no answer']
  await gun('2000000000039')
  if (how === 'confirmed') one.status = 'confirmed'
  else receipts = []
  await push('ดูร่างทั้งหมด')
  expect([text()?.includes(inList), asksFirst()]).toEqual([false, false])
})

test('BUY-01/S53 the browser asks in the list for a draft that is not all saved', async () => {
  begin(bill())
  await open('?draft=1')
  replies['POST /api/goods-receipts/1/change'] = [{ status: 500, body: {} }]
  await type('Lot', 'MADE-UP-L2')
  await push('ดูร่างทั้งหมด')
  expect([text()?.includes('ยังบันทึกไม่ครบ'), asksFirst()]).toEqual([true, true])
})

const choices = () => [...field('หน่วย').querySelectorAll('option')].map((each) => each.textContent).filter((each) => each.includes('('))

test('BUY-01/S54 a unit that goes while the draft is open is no choice any more', async () => {
  begin(bill())
  units = [tablet, box, { ...box, unitId: 3, unitName: 'แผง' }]
  await open('?draft=1')
  expect(choices()).toHaveLength(3)
  units = [tablet]
  await type('Lot', 'MADE-UP-L2')
  await saved()
  expect(text()).toContain('ตอนนี้เลิกใช้หน่วยนี้แล้ว')
  // The one that stands in the line is still seen.
  expect(choices()).toEqual(['กล่อง (10 เม็ด)', 'เม็ด (1 เม็ด)'])
})

test.each(['another page', 'another draft'])('BUY-01/S55 a new draft does not open over %s', async (where) => {
  begin(bill())
  const show = await open()
  const { reply, come } = later()
  replies['POST /api/goods-receipts'] = [reply]
  await push('เริ่มรับเข้าใบใหม่')
  if (where === 'another draft') await push('สมมติ ค้าส่ง')
  else await show(<p>made-up page</p>)
  come({ status: 200, body: { id: 2, isNew: true, status: 'draft', state: {} } })
  await settle()
  expect(address).toBe(where === 'another draft' ? '?draft=1' : '')
})

test('BUY-01/S22 the day to pay comes from the days of credit when a person asks for it', async () => {
  begin(bill({ receivedOn: '2026-12-15' }))
  await open('?draft=1')
  expect([text()?.includes('วันเครดิต 30 วัน'), field('ครบกำหนดจ่าย').value]).toEqual([true, ''])
  await push('ใช้วันครบกำหนด 14 ม.ค. 2570')
  await saved()
  expect([field('ครบกำหนดจ่าย').value, receipts[0]?.details.dueOn]).toEqual(['2027-01-14', '2027-01-14'])
  expect(text()).not.toContain('ใช้วันครบกำหนด')
})

test('BUY-01/S23 another lot of the same product is a line below it, in its unit and at its price', async () => {
  begin(bill({ lines: [line({ unitPrice: 1000 }), line({ lotNo: 'MADE-UP-L9' })] }))
  await open('?draft=1')
  button('อีก Lot ของตัวนี้') // the last one
  await click([...document.querySelectorAll('button')].find((each) => each.textContent === 'อีก Lot ของตัวนี้')!)
  expect(document.activeElement).toBe(field('จำนวนซื้อ', 1))
  await type('จำนวนซื้อ', '5', 1)
  await saved()
  expect(receipts[0]?.details.lines).toMatchObject([{ lotNo: 'MADE-UP-L1', qty: 10 }, { productId: 1, ...box, qty: 5, unitPrice: 1000, lineTotal: 5000, freeQty: null, lotNo: null, expiresOn: null }, { lotNo: 'MADE-UP-L9' }])
})

test.each(['confirmed', 'thrown away'])('BUY-01/S26 a draft that was %s on another device says so, and what was typed stays', async (how) => {
  const one = begin(bill())
  await open('?draft=1')
  if (how === 'confirmed') { Object.assign(one, { status: 'confirmed', receiptNo: 'RC-2569-12-B-000001' }); replies['POST /api/goods-receipts/1/change'] = [{ status: 409, body: { code: 'receipt_confirmed', message: 'ใบนี้ยืนยันแล้ว' } }] } else receipts = []
  await type('Lot', 'MADE-UP-L2')
  await saved()
  await saved()
  expect(text()).toContain(how === 'confirmed' ? 'ร่างนี้ยืนยันรับเข้าไปแล้ว RC-2569-12-B-000001' : 'ร่างนี้ถูกทิ้งไปแล้ว')
  expect(text()).toContain('ที่พิมพ์ไว้และยังไม่ได้บันทึกยังอยู่บนจอนี้')
  expect([field('Lot').value, isOff(check), changes().length]).toEqual(['MADE-UP-L2', true, 1])
})

const fifty = (from: number, name: string, cannotSellBecause: string[]): Reply => ({ status: 200, body: { products: Array.from({ length: 50 }, (_, i) => ({ id: from + i, tradeName: `${name} ${i}`, strengthText: null, nameTh: null, genericName: null, cannotSellBecause })) } })

test('PRD-01/S44 a product whose strength is not known says so where it is found and in its line, of any kind and before any search', async () => {
  begin(bill())
  await open('?draft=1')
  expect(text()).toContain('1. Made-up A ความแรงไม่ทราบ')
  for (const kind of [null, 'drug', 'supplement', 'household']) {
    replies['GET /api/products'] = [{ status: 200, body: { products: [{ id: 1, tradeName: 'Made-up A', strengthText: null, nameTh: null, genericName: null, kind, cannotSellBecause: [] }] } }]
    await type('ยิง Barcode หรือค้นสินค้าที่มีในร้าน', `Made-up ${kind}`)
    await settle(400)
    await settle()
    expect([...document.querySelectorAll('ul button')].map((each) => each.textContent)).toEqual(['Made-up A ความแรงไม่ทราบ'])
  }
})

test('BUY-01/S73 a short word also finds what is not sold here yet, next to many that are', async () => {
  begin(bill())
  mayAdd = true
  onTestFinished(() => { mayAdd = false })
  await open('?draft=1')
  replies['GET /api/products'] = [fifty(100, 'Made-up here', []), fifty(200, 'Made-up not yet', ['not_in_shop'])]
  await type('ยิง Barcode หรือค้นสินค้าที่มีในร้าน', 'Ma')
  await settle(400)
  await settle()
  const shown = [...document.querySelectorAll('ul button')].map((each) => each.textContent)
  expect([shown.length, shown.filter((each) => each.startsWith('Made-up here')).length, shown.filter((each) => each.startsWith('Made-up not yet')).length]).toEqual([20, 10, 10])
  expect(text()).toContain('แสดง 20 รายการแรก ยังมีอีก')
  const offers = () => [text()?.includes('พิมพ์เพิ่มก่อน จึงจะเพิ่มสินค้าใหม่ได้'), text()?.includes('ไม่มีตัวที่ต้องการ เพิ่มสินค้าใหม่')]
  expect(offers()).toEqual([true, false])
  await type('ยิง Barcode หรือค้นสินค้าที่มีในร้าน', 'Made-up A')
  await settle(400)
  await settle()
  expect(offers()).toEqual([false, true])
})

test('BUY-01/S74 who cannot go on with a draft that may lack a box is not sent there', async () => {
  const one = begin(bill({ billNo: 'MADE-UP 74' }))
  await open('?draft=1')
  replies['GET /api/barcode'] = ['no answer']
  await gun('2000000000039')
  one.isMoneyHidden = true
  await push('ดูร่างทั้งหมด')
  expect([`บิล MADE-UP 74 ${inList}`, 'ให้คนที่บันทึกล่าสุด', 'เปิดร่างที่อาจขาดกล่อง'].map((each) => text()?.includes(each))).toEqual([true, true, false])
})

test('BUY-01/S75 a unit that no line has goes from the choices with the next answer', async () => {
  begin(bill())
  units = [tablet, box, { ...box, unitId: 3, unitName: 'แผง' }]
  await open('?draft=1')
  expect(choices()).toHaveLength(3)
  units = [tablet, box]
  await type('Lot', 'MADE-UP-L2')
  await saved()
  expect(choices()).toEqual(['เม็ด (1 เม็ด)', 'กล่อง (10 เม็ด)'])
})

test('BUY-01/S130 an amount without the tax of the bill says there why the cost is not known, and what to choose', async () => {
  begin(bill({ taxMode: 'unknown', lines: [line({ lineTotal: null, lineDiscount: null })] }))
  await open('?draft=1')
  const said = () => [described(field('ภาษีในบิลนี้')).join(), described(field('ยอดรวมบรรทัด')).join()].map((words) => words.includes('ทุนยังไม่ทราบ'))
  expect(said()).toEqual([false, false])
  await type('ยอดรวมบรรทัด', '100')
  expect(said()).toEqual([true, true])
  expect(described(field('ภาษีในบิลนี้')).join()).toMatch(/ไม่มี VAT.*ราคารวม VAT แล้ว.*VAT แยกท้ายบิล/)
  // It costs 0 with any tax.
  await type('ส่วนลดบรรทัด', '100')
  expect(said()).toEqual([false, false])
  await type('ส่วนลดบรรทัด', '')
  await type('ภาษีในบิลนี้', 'none')
  expect(said()).toEqual([false, false])
})
