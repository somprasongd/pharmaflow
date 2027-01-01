// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { BillAddedProduct, BillLine, Product, ProductDetails, ProductUnit } from '@/api/api.gen.schemas'
import { rowOf } from '@/features/catalog/central-copy'
import { choose, click, mount, settled, until } from '@/ui/testing'
import { Program } from './program'

// The whole program with a server that is made up, as is everybody and everything in it. 2 is what the shop has, 3 a drug.
const product = (id: number, tradeName: string, details: Partial<ProductDetails> = {}, more: Partial<Product> = {}): Product => ({
  id, version: 5, canSell: true, cannotSellBecause: [], needsPharmacist: false, checkedAt: null, checkedBy: null, conditionText: null, classConflict: null, pictureId: null, pictureToCheck: false, shop: { version: 1, storagePlace: null, reorderPoint: null, isQuick: false, suspendedBecause: null },
  details: { kind: 'other', legalClass: null, tradeName, nameTh: null, genericName: null, strengthText: null, dosageForm: null, bottleMl: null, route: null, isKit: false, ingredientsKnown: 'unknown', ingredients: [], manufacturer: null, registrationNo: null, baseUnit: 'ชิ้น', ...details }, ...more,
})
const unit = (id: number, name: string, factor = 1): ProductUnit => ({ id, name, factor, isBase: factor === 1, barcodes: [] })
const line = (n: number, addedProduct?: BillAddedProduct, more: Partial<BillLine> = {}): BillLine => ({
  line: n, name: `Made-up till ${n}`, unitName: 'ชิ้น', qty: 2, qtyBase: null, setPriceSatang: null, totalSatang: 5000, discountSatang: 0, lots: [], check: { serverTotalSatang: 5000, serverDiscountSatang: 0, ...(addedProduct && { addedProduct, hasBarcode: 'Made-up main' }) }, ...more,
})
const asDrug = { classSaid: { legalClass: 'dangerous', saidAt: null, saidBy: 'สมมติ หนึ่ง' } }
const free: BillAddedProduct = { canMerge: true, nextWhys: [] }
const into: BillAddedProduct = { canMerge: false, nextWhys: [], productId: 9, mergedInto: { productId: 2, tradeName: 'Made-up main', unitName: 'กล่อง', factor: 12 } }

let me: { id: number; rights: string[] }
let lines: BillLine[]
let products: Record<number, Product>
let units: Record<number, ProductUnit[]>
/** What the server says to a merge. Undefined: the answer is lost. Whatever it says, isTaken tells whether it did it. */
let answer: () => Promise<[status: number, body: unknown] | undefined>
let isTaken: boolean
let sent: [path: string, body: unknown][]
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })
const refuse = (status: number, code: string, more = {}) => { isTaken = false; answer = async () => [status, { code, message: `คำของ ${code}`, ...more }] }
beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  me = { id: 1, rights: ['sell', 'refund', 'edit-products', 'edit-prices'] }
  lines = [line(1), line(2, free)]
  products = { 2: product(2, 'Made-up main'), 3: product(3, 'Made-up drug', { kind: 'drug', legalClass: 'dangerous' }, { checkedAt: '2026-12-01T00:00:00Z', checkedBy: 'สมมติ เภสัชกร' }), 4: product(4, 'Made-up main case') }
  units = { 2: [unit(21, 'ชิ้น'), unit(22, 'กล่อง', 12)], 3: [unit(31, 'แผง')], 4: [unit(41, 'ลัง')] }
  isTaken = true
  answer = async () => [200, { isNowDrug: false }]
  sent = []
  vi.stubGlobal('fetch', async (path: string, { method, body }: RequestInit = {}) => {
    const { pathname, searchParams } = new URL(path, 'http://made-up')
    const [, id, what] = /^\/api\/products\/(\d+)\/?([\w-]*)$/.exec(pathname) ?? []
    if (path === '/api/me') return reply(200, { name: `สมมติ ${me.id}`, roles: ['owner'], shopId: 1, shop: 'ร้านสมมติ', device: 'หน้าร้าน', deviceCode: 'A', idleSeconds: 600, theme: 'mangosteen', colorMode: 'light', ...me })
    if (method === 'POST' && pathname.endsWith('/merge')) {
      sent.push([path, JSON.parse(body as string)])
      const its = await answer()
      if (isTaken) lines = lines.map((each) => (pathname.includes(`/lines/${each.line}/`) ? line(each.line, into) : each))
      if (!its) throw new TypeError('made-up')
      return reply(...its)
    }
    if (pathname === '/api/bills') return reply(200, { bills: [] })
    if (pathname.endsWith('/returns')) return reply(200, { why: null, paidSatang: 0, leftSatang: 0, cashStepSatang: 25, lines: [], returns: [] })
    const bill = { billId: 5, no: 'RX-5', series: 'A', listedAt: '2026-12-28T03:00:00Z', soldAt: '2026-12-28T03:00:00Z', receivedAt: '2026-12-28T03:01:00Z', deviceId: 1, deviceName: 'เครื่องสมมติ', sellerId: 2, sellerName: 'สมมติ สอง', totalSatang: 10000, itemCount: 2, methods: ['cash'] }
    if (pathname === '/api/bills/5') return reply(200, { bill, roundingSatang: 0, lines, payments: [], ...(me.rights.includes('refund') && { reasons: [{ why: 'new_barcode_taken', line: 2 }] }) })
    if (pathname === '/api/bill-queue') return reply(200, { entries: [{ ...bill, ref: 'made-up', since: bill.receivedAt, lastClosing: null, serverTotalSatang: 10000, reasonCounts: [{ why: 'new_barcode_taken', lines: 1, isOfBill: false }], reasons: [{ why: 'new_barcode_taken', line: 2 }], lines: [], lineCount: 2, kept: [] }] })
    if (pathname === '/api/products') return reply(200, { products: Object.values(products).filter((each) => (searchParams.get('q') ? each.details.tradeName.includes(searchParams.get('q')!) : searchParams.getAll('ids').includes(`${each.id}`)) && (searchParams.get('status') === 'not_in_shop') === !each.shop).map(rowOf) })
    if (id && what === 'units') return reply(200, { version: products[Number(id)]!.version, units: units[Number(id)] })
    if (id && !what) return reply(200, products[Number(id)])
    return reply(503, { code: 'busy', message: 'ไม่ว่าง' })
  })
})
afterEach(() => { vi.unstubAllGlobals() })

const settle = () => act(settled)
const top = () => [...document.querySelectorAll('[role=dialog]')].at(-1)
const says = () => top()?.textContent ?? ''
const button = (name: string) => [...top()?.querySelectorAll('button') ?? []].find((each) => each.textContent === name || each.getAttribute('aria-label') === name)
const push = async (name: string) => { await click(button(name) ?? expect.fail(`no ${name} in ${says()}`)); await settle() }
const [ask, merge] = ['เป็นสินค้าเดียวกับ…', 'รวมเป็นตัวเดียวกัน']
const offered = (id: number, { tradeName, strengthText, baseUnit } = products[id]!.details, unitSaid = strengthText === null) => `${tradeName} ${strengthText ?? 'ความแรงไม่ทราบ'}${unitSaid ? ` · หน่วยฐาน ${baseUnit}` : ''}ชื่อเดียวกับสินค้าที่มีบาร์โค้ดนี้`
const rows = () => [...document.querySelectorAll('[role=dialog] tbody tr')]
async function open(path = '/sale/bills?bill=5') {
  history.replaceState(null, '', path)
  await mount(<Program />)
  await settle()
}
/** Opens the bill, and chooses one that is offered. */
async function pick(id = 2) {
  if (id !== 2) lines = lines.map((each) => (each.check?.hasBarcode ? { ...each, check: { ...each.check, hasBarcode: products[id]!.details.tradeName } } : each))
  await open()
  await push(ask)
  await until(async () => { await settle(); expect(button(offered(id))).toBeDefined() })
  await push(offered(id))
}
const take = async (id: number) => { await choose(top()!.querySelector('select')!, `${id}`); await settle() }

test('POS-03/S200 only the line of what a device added has the words and the button, and only for who may', async () => {
  await open()
  expect(rows().map((row) => [row.textContent.includes('เครื่องเพิ่มเอง ยังไม่มีในรายการสินค้า'), row.textContent.includes('ไม่ได้ตัดสต็อก และไม่ตัดย้อนหลัง'), row.textContent.includes(ask)])).toEqual([[false, false, false], [true, true, true]])
  me = { id: 1, rights: ['sell', 'refund'] }
  await act(async () => document.dispatchEvent(new Event('visibilitychange')))
  await settle()
  expect([button(ask), says().includes('ให้คนที่แก้สินค้าได้กดรวมที่บิลนี้')]).toEqual([undefined, true])
})

test('POS-03/S201 POS-03/S202 POS-03/S204 what has the barcode is offered and nothing is chosen, and one press merges the line that was pressed', async () => {
  products[2]!.details.strengthText = 'ใหญ่'
  await open()
  await push(ask)
  await until(async () => { await settle(); expect(button(offered(2))).toBeDefined() })
  expect([says().includes('Made-up till 2 เป็นของเดียวกับ'), says().includes('บาร์โค้ดที่ใส่มาตอนขายเป็นของ Made-up main'), top()!.querySelectorAll('li').length, button(merge)]).toEqual([true, true, 1, undefined])
  await push(offered(2))
  expect([...top()!.querySelectorAll('tbody')].map((each) => [...each.querySelectorAll('td')][0]?.textContent)).toEqual(['Made-up till 2', 'ไม่ทราบ', 'อื่น ๆ · ไม่ใช่ยา', 'ชิ้น (หน่วยฐาน)', 'ไม่ทราบ', 'ชิ้น 25.00'])
  expect([button(merge)!.hasAttribute('data-disabled'), says().includes('บิลถัดไป')]).toEqual([true, false])
  await take(22)
  for (const words of ['Made-up main ใหญ่ หน่วย กล่อง', 'บิลถัดไปของสินค้านี้จากเครื่องนั้นลงที่ตัวนี้', 'ไม่ตัดสต็อกย้อนหลัง', 'ยังต้องปิดที่คิวตรวจบิล']) expect(says()).toContain(words)
  await push(merge)
  expect(sent).toEqual([['/api/bills/5/lines/2/merge', { intoId: 2, intoVersion: 5, unitId: 22 }]])
  expect([document.querySelectorAll('[role=dialog]').length, rows()[1]!.textContent.includes('รวมเข้ากับ Made-up main หน่วย กล่อง แล้ว'), button(ask)]).toEqual([1, true, undefined])
  expect(top()!.contains(document.activeElement)).toBe(true)
  await push('เปิดดู Made-up main')
  expect([location.pathname, says().startsWith('Made-up main')]).toEqual(['/catalog/products', true])
})

test.each([
  ['a drug into none', asDrug, 2, 'จะไม่นับเป็นยา', /จะนับเป็นยา|เข้าคิวตรวจ จน|ไม่ตรงกับ/, true], ['none into a drug', {}, 3, 'จะนับเป็นยา', /จะไม่นับเป็นยา/, false], ['none into a drug, for the next bills', {}, 3, 'ขายไม่ตรงกับประเภทยาของ Made-up drug', /ไม่มีเภสัชกรยืนยัน/, false],
  ['a drug into one of another class', { classSaid: { ...asDrug.classSaid, legalClass: 'controlled' } }, 3, 'ขายไม่ตรงกับประเภทยาของ Made-up drug', /นับเป็นยา/, true],
  ['a drug into one of the same', asDrug, 3, 'บิลถัดไปของสินค้านี้', /นับเป็นยา|เข้าคิวตรวจ จน|ไม่ตรงกับ/, false], ['a drug that no pharmacist confirmed', asDrug, 6, 'บิลถัดไปที่ขายเป็นยาอาจยังเข้าคิวตรวจ', /จะนับเป็นยา/, true],
] as const)('POS-03/S203 before the press it says what it will count as: %s', async (_, more, id, words, not, isForPharmacist) => {
  if (isForPharmacist) me.rights.push('classify-drugs')
  products[6] = product(6, 'Made-up drug to confirm', { kind: 'drug', legalClass: 'dangerous' })
  units[6] = [unit(61, 'แผง')]
  lines = [line(2, free, more)]
  await pick(id)
  await take(units[id]![0]!.id)
  expect([says().includes(words), not.test(says()), button(merge) !== undefined, sent]).toEqual([true, false, true, []])
})

const same = (id: number, strengthText: string | null, baseUnit: string) => { products[id] = product(id, 'Made-up main', { strengthText, baseUnit }) }
test('POS-03/S201 two of the same name are told apart before anybody chooses', async () => {
  same(2, 'ใหญ่', 'ชิ้น'); same(3, 'เล็ก', 'ชิ้น'); same(4, 'เล็ก', 'ลัง'); same(5, null, 'ชิ้น')
  await open()
  await push(ask)
  await until(async () => { await settle(); expect(button(offered(2))).toBeDefined() })
  expect([...top()!.querySelectorAll('li button')].map((each) => each.textContent)).toEqual([offered(2), offered(3, undefined, true), offered(4, undefined, true), offered(5)])
})
test.each([[asDrug, {}], [{}, { isBarcodeOfDrug: true }], [{}, {}]])('POS-03/S203 a pharmacist who merges what is or may be a drug into what is none reads what it will be: %j %j', async (more, its) => {
  me.rights.push('classify-drugs')
  lines = [line(2, { ...free, ...its }, more)]
  await pick()
  await take(21)
  const is = more === asDrug || 'isBarcodeOfDrug' in its
  expect([says().includes('จะไม่นับเป็นยา'), says().includes('ตัวนี้จะขายไม่ได้จนกว่าเภสัชกรยืนยัน'), says().includes('อื่น ๆ · ไม่ใช่ยาอื่น')]).toEqual([is, is, !is])
  expect(says().includes('ยังไม่ได้ยืนยันว่าไม่ใช่ยา')).toBe('isBarcodeOfDrug' in its)
})

test.each([true, false])('POS-03/S236 who may not classify drugs merges it into the drug, and reads that it waits once it is split: %s', async (isBarcodeOfDrug) => {
  lines = [line(2, { ...free, isBarcodeOfDrug })]
  await pick(3)
  await take(31)
  expect([button(merge) !== undefined, says().includes('ตัวนี้จะขายไม่ได้จนกว่าเภสัชกรยืนยัน')]).toEqual([true, isBarcodeOfDrug])
})
test('POS-03/S204 POS-03/S205 POS-03/S235 POS-03/S236 one that is there without being merged leads to its page, and one that cannot be made says what to do', async () => {
  lines = [line(1, { canMerge: false, nextWhys: [] }), line(2, { canMerge: false, nextWhys: ['new_class_differs', 'new_barcode_of_drug'], productId: 4 }, { check: { serverTotalSatang: null, serverDiscountSatang: null, barcodeOfDrug: 'Made-up drug', addedProduct: { canMerge: false, nextWhys: ['new_class_differs', 'new_barcode_of_drug'], productId: 4 } } }), line(3, { ...into, nextWhys: ['new_class_no_right', 'new_class_unproven'] })]
  await open()
  expect([rows()[0]!.textContent.includes('ให้เพิ่มสินค้าเองที่หน้าสินค้า'), rows()[1]!.textContent.includes('ให้รวมที่หน้าสินค้า'), button(ask)]).toEqual([true, true, undefined])
  const tells = (words: string) => rows().map((row) => row.textContent.includes(words))
  expect([tells('ขายไม่ตรงกับประเภทยา'), tells('บาร์โค้ดที่เครื่องส่งเป็นของยา'), tells('ตอนเพิ่มสินค้านี้เป็นของ Made-up drug'), tells('ยังไม่มีเภสัชกรยืนยันประเภทยา')]).toEqual([[false, true, false], [false, true, false], [false, true, false], [false, false, true]])
  await push('เปิดดูสินค้านี้')
  expect([location.pathname, says().startsWith('Made-up main case')]).toEqual(['/catalog/products', true])
})

test('POS-03/S230 POS-03/S233 POS-03/S234 it says when another thing is made than the line says, why the next bills wait, and why only a pharmacist may', async () => {
  lines = [line(1, { ...into, nextWhys: ['new_product_differs'] }), line(2, { ...free, makesOther: { tradeName: 'Made-up other', unitName: 'ลัง', priceSatang: 70000 } })]
  await open()
  expect(rows().map((row) => [row.textContent.includes('ชื่อ หน่วย หรือราคาเหมือนบิลนี้ยังเข้าคิวตรวจ'), row.textContent.includes('สินค้าที่จะรวมคือ Made-up other หน่วย ลัง ราคา 700.00 บาท')])).toEqual([[true, false], [false, true]])
  isTaken = false
  answer = async () => [403, { code: 'pharmacist_only', message: 'ให้เภสัชกรที่มีเลขใบประกอบทำ เพราะบาร์โค้ดสมมติ' }]
  await push(ask)
  await until(async () => { await settle(); expect(button(offered(2))).toBeDefined() })
  await push(offered(2))
  expect([says().includes('Made-up other เป็นของเดียวกับ'), says().includes('1 ลัง ของ Made-up other เท่ากับหน่วยใด'), says().includes('ลัง 700.00'), says().includes('Made-up till 2')]).toEqual([true, true, true, false])
  await take(21)
  await push(merge)
  expect([says().includes('ให้เภสัชกรที่มีเลขใบประกอบทำเพราะบาร์โค้ดสมมติ'), button(merge)]).toEqual([true, undefined])
})

test.each([['product_exists', 409], ['line_has_product', 409], ['not_added', 409], ['cannot_be_made', 409], ['bill_unreadable', 409], ['line_not_found', 404], ['forbidden', 403]] as const)('POS-03/S206 what is about the line or the right ends it, and the line says why: %s', async (code, status) => {
  refuse(status, code)
  await pick()
  await take(21)
  await push(merge)
  expect([document.querySelectorAll('[role=dialog]').length, rows()[1]!.textContent.includes(`ยังไม่ได้รวม · คำของ ${code}`), says().includes('ให้เจ้าของปรับสิทธิ์')]).toEqual([1, true, code === 'forbidden'])
})

test('POS-03/S206 a main product that is not sold here is offered and can be opened', async () => {
  products[4]!.shop = null
  refuse(409, 'main_not_ready', { shops: ['ร้านสมมติ'] })
  await pick(4)
  await take(41)
  await push(merge)
  expect(says()).toContain('ร้านสมมติ ยังขาย Made-up main case ความแรงไม่ทราบ หน่วย ลัง ไม่ได้')
  await push('เปิดดูตัวนั้น')
  expect([location.pathname, says().startsWith('Made-up main case')]).toEqual(['/catalog/products', true])
})

test('POS-03/S206 a drug into something else is for a pharmacist, and what somebody changed is loaded again', async () => {
  lines = [line(2, free, asDrug)]
  await pick()
  expect([says().includes('ให้เภสัชกรที่มีเลขใบประกอบทำ'), button(merge)]).toEqual([true, undefined])
  await push('ปิด')
  lines = [line(2, free)]
  refuse(409, 'changed')
  await push('ปิด')
  await act(async () => history.back())
  await pick()
  await take(21)
  products[2]!.version = 6
  await push(merge)
  expect(says()).toContain('มีคนแก้ข้อมูลไปก่อน')
  answer = async () => [200, { isNowDrug: false }]
  await push(merge)
  expect(sent.map(([, body]) => (body as { intoVersion: number }).intoVersion)).toEqual([5, 6])
})

test('POS-03/S207 two presses send one request', async () => {
  let come: (() => void) | undefined
  answer = async () => { await new Promise<void>((done) => { come = done }); return [200, { isNowDrug: false }] }
  await pick()
  await take(21)
  const its = button(merge)!
  await act(async () => { its.click(); its.click() })
  await click(its)
  come?.()
  await settle()
  expect([sent.length, rows()[1]!.textContent.includes('รวมเข้ากับ Made-up main')]).toEqual([1, true])
})

test.each([['did', true, 'รวมเข้ากับ Made-up main หน่วย กล่อง แล้ว'], ['did not do', false, 'ไม่ทราบว่ารวมแล้วหรือยัง']] as const)('POS-03/S207 without an answer nobody is told that it is merged or not, until the bill says what the server %s', async (_, isDone, words) => {
  answer = async () => undefined
  isTaken = isDone
  lines.push(line(3, free))
  await pick()
  await take(22)
  await push(merge)
  expect(says()).toContain('ไม่ทราบว่ารวมแล้วหรือยัง')
  await push('ปิด')
  expect([document.querySelectorAll('[role=dialog]').length, rows().map((row) => row.textContent.includes(words)), rows()[1]!.textContent.includes(ask)]).toEqual([1, [false, true, false], !isDone])
})

const unknown = () => rows().map((row) => row.textContent.includes('ไม่ทราบว่ารวมแล้วหรือยัง'))
const askFor = async (row: number) => { await click([...rows()[row]!.querySelectorAll('button')].find((each) => each.textContent === ask)!); await settle() }
test('POS-03/S207 that nobody knows stays while somebody looks again or asks for another line, until the server answers', async () => {
  answer = async () => undefined
  isTaken = false
  lines.push(line(3, free))
  await pick()
  await take(22)
  await push(merge)
  await push('ปิด')
  await askFor(1)
  await push('ไม่รวม')
  expect(unknown()).toEqual([false, true, false])
  await askFor(2)
  await push(offered(2))
  await take(22)
  await push(merge)
  await push('ปิด')
  expect(unknown()).toEqual([false, true, true])
  refuse(409, 'main_not_ready', { shops: ['ร้านสมมติ'] })
  await askFor(1)
  await push(offered(2))
  await take(22)
  await push(merge)
  await push('ไม่รวม')
  expect(unknown()).toEqual([false, false, true])
})

test('POS-03/S207 what somebody else merged meanwhile is told, and is not merged again', async () => {
  refuse(409, 'merged')
  await pick()
  await take(21)
  lines = [line(1), line(2, into)]
  await push(merge)
  expect([document.querySelectorAll('[role=dialog]').length, sent.length, rows()[1]!.textContent.includes('รวมเข้ากับ Made-up main หน่วย กล่อง แล้ว'), button(ask)]).toEqual([1, 1, true, undefined])
})

test.each([['another person', { id: 2, rights: ['sell', 'refund', 'edit-products'] }], ['no right any more', { id: 1, rights: ['sell', 'refund'] }]])('POS-03/S208 with %s the choice closes and nothing is sent', async (_, next) => {
  await pick()
  await take(21)
  me = next
  await act(async () => document.dispatchEvent(new Event('visibilitychange')))
  await settle()
  expect([button(merge), document.body.textContent.includes('ซึ่งจะใช้ขายต่อ'), sent, button(ask) === undefined]).toEqual([undefined, false, [], next.id === 1])
  me = { id: next.id, rights: ['sell', 'refund', 'edit-products'] }
  await act(async () => document.dispatchEvent(new Event('visibilitychange')))
  await settle()
  expect([document.body.textContent.includes('ตัวนี้ จากหน้าขาย'), document.body.textContent.includes('เป็นของเดียวกับเลือก'), document.querySelectorAll('[role=dialog]').length <= 1]).toEqual([false, false, true])
})

test('POS-03/S209 the queue opens the bill and says which button there is', async () => {
  await open('/sale/bill-queue')
  await click([...document.querySelectorAll('button')].find((each) => each.textContent === 'ดูรายการ')!)
  await settle()
  expect(says()).toContain(ask)
  let come: (() => void) | undefined
  const server = fetch
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => { if (path !== '/api/bill-queue/close') return server(path, init); await new Promise<void>((done) => { come = done }); return reply(503, { code: 'busy', message: 'ไม่ว่าง' }) })
  await choose(top()!.querySelector('input')!, 'ดูแล้วสมมติ')
  await push('ปิดรายการนี้')
  await push('เปิดบิลนี้')
  expect([come !== undefined, location.pathname]).toEqual([true, '/sale/bill-queue'])
  come?.()
  await settle()
  await push('เปิดบิลนี้')
  expect([location.pathname + location.search, button(ask) !== undefined]).toEqual(['/sale/bills?bill=5', true])
})
