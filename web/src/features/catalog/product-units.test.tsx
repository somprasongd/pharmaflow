// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act } from 'react'
import { beforeEach, expect, test, vi } from 'vitest'
import type { Product, ProductBarcode, ProductUnit } from '@/api/api.gen.schemas'
import { choose, click, described, find, mount, press, scan } from '@/ui/testing'
import { ProductsPage } from './products-page'

// Every product here is made up, and so is every barcode: they start with 2, which no pack of a maker does.
type Reply = { status: number; body?: unknown } | 'no answer'
let product: Product
let units: ProductUnit[]
/** What the server says to this path instead, once each. */
let replies: Record<string, Reply[]>
let sent: { path: string; body: Record<string, unknown> }[]
let asked: string[]
let hold: Promise<void> | undefined
/** Only the question which product has a barcode waits for this. */
let holdFound: Promise<void> | undefined
let found: Reply

const [first, second, third] = ['2000000000046', '2000000000022', '2000000000039']
const seenOn = (id: number, barcode: string): ProductBarcode => ({ id, barcode, canScan: true, confirmedAt: '2026-12-24T07:05:00Z', confirmedBy: 'สมมติ คนยิง' })
const unit = (id: number, name: string, factor: number, barcodes: ProductBarcode[] = []): ProductUnit => ({ id, name, factor, isBase: factor === 1, barcodes })
const refused = (status: number, code: string, message: string, rest = {}): Reply => ({ status, body: { code, message, ...rest } })
const taken = (at: object) => refused(409, 'barcode_taken', 'บาร์โค้ดนี้ผูกกับหน่วยอื่นอยู่แล้ว', { at })
const changed = refused(409, 'changed', 'มีคนแก้ข้อมูลนี้ไปก่อน')
const nameless = { nameTh: null, genericName: null, strengthText: null }
const rowOf = (id: number, tradeName: string) => ({ ...nameless, id, tradeName, kind: 'drug', legalClass: 'dangerous', baseUnit: 'เม็ด', storagePlace: null, canSell: true, cannotSellBecause: [], isChecked: true })

/** Does what the server does with the units, as far as the screen shows it. */
function save(path: string, body: { version: number; name?: string; factor?: number; barcode?: string }): Reply {
  if (body.version !== product.version) return changed
  product = { ...product, version: product.version + 1 }
  const [, id, what] = /units\/(\d+)\/(\w+)$/.exec(path) ?? []
  const [, removed] = /barcodes\/(\d+)\/remove$/.exec(path) ?? []
  if (removed) units = units.map((each) => ({ ...each, barcodes: each.barcodes.filter((one) => `${one.id}` !== removed) }))
  else if (what === 'retire') units = units.filter((each) => `${each.id}` !== id)
  else if (what === 'barcodes') units = units.map((each) => (`${each.id}` === id ? { ...each, barcodes: [...each.barcodes.filter((one) => one.barcode !== body.barcode), seenOn(90, body.barcode ?? '')] } : each))
  else if (what === 'change') units = units.map((each) => (`${each.id}` === id ? { ...each, name: body.name ?? '', factor: body.factor ?? 0 } : each))
  else units = [...units, unit(50, body.name ?? '', body.factor ?? 0)]
  return removed || what === 'retire' ? { status: 204 } : { status: 200, body: { id: 50, barcode: body.barcode } }
}

function answer(url: URL): Reply {
  if (url.pathname === '/api/barcode') return found
  if (url.pathname.endsWith('/units')) return { status: 200, body: { version: product.version, units } }
  if (/products\/\d/.test(url.pathname)) return { status: 200, body: url.pathname.endsWith('/1') ? product : { ...product, id: 2, details: { ...product.details, tradeName: 'Other made up' } } }
  const q = url.searchParams.get('q')
  return { status: 200, body: { products: !q || q === first ? [rowOf(1, 'Sommut')] : [] } }
}

beforeEach(() => {
  product = {
    id: 1, version: 3, canSell: true, cannotSellBecause: [], needsPharmacist: false, checkedAt: '2026-12-24T07:05:00Z', checkedBy: 'สมมติ เภสัช', conditionText: null, classConflict: null, pictureId: null, pictureToCheck: false, shop: { version: 1, storagePlace: null, reorderPoint: null, isQuick: false, suspendedBecause: null },
    details: { ...nameless, kind: 'drug', legalClass: 'dangerous', tradeName: 'Sommut', dosageForm: null, bottleMl: null, route: null, isKit: false, ingredientsKnown: 'unknown', ingredients: [], manufacturer: null, registrationNo: null, baseUnit: 'เม็ด' },
  }
  units = [unit(10, 'เม็ด', 1), unit(11, 'แผง', 10, [{ id: 80, barcode: second, canScan: false, confirmedAt: null, confirmedBy: null }]), unit(12, 'กล่อง', 1000, [seenOn(81, first)])]
  replies = {}
  sent = []
  asked = []
  hold = undefined
  holdFound = undefined
  found = refused(404, 'barcode_not_found', 'ไม่พบบาร์โค้ดนี้')
  vi.stubGlobal('fetch', async (path: string, { method, body }: RequestInit) => {
    const url = new URL(path, 'http://shop.test')
    const typed = typeof body === 'string' ? JSON.parse(body) as { version: number } : undefined
    if (typed) sent.push({ path, body: typed })
    else asked.push(path)
    if (method === 'POST') await hold
    if (url.pathname === '/api/barcode') await holdFound
    const reply = replies[url.pathname]?.shift() ?? (typed ? save(url.pathname, typed) : answer(url))
    if (reply === 'no answer') throw new TypeError('Failed to fetch')
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), { status: reply.status })
  })
})

const settle = (time = 30) => act(async () => { await new Promise((done) => setTimeout(done, time)) })
async function page(mayEdit = true, mayClassify = false) {
  await mount(<QueryClientProvider client={new QueryClient()}><ProductsPage title="รายการสินค้า" mayEdit={mayEdit} mayClassify={mayClassify} /></QueryClientProvider>)
  await settle()
}
async function open(mayEdit = true, mayClassify = false) {
  await page(mayEdit, mayClassify)
  await click(find('tbody button'))
  await settle()
}
const dialogs = () => [...document.querySelectorAll('[role=dialog]')]
const top = () => dialogs().at(-1)?.textContent ?? ''
const nameOf = (each: Element) => each.getAttribute('aria-label') ?? each.textContent
const names = () => [...document.querySelectorAll('[role=dialog] button')].map(nameOf)
function button(name: string) {
  const one = [...document.querySelectorAll('button')].findLast((each) => nameOf(each) === name)
  if (!one) throw new Error(`no button ${name} in ${names().join()}`)
  return one
}
const push = async (name: string) => { button(name).focus(); await click(button(name)); await settle() }
function field(label: string) {
  const own = [...document.querySelectorAll('label')].findLast((each) => each.textContent.startsWith(label))
  return find<HTMLInputElement>(`[id="${own?.htmlFor}"]`)
}
const errorAt = (label: string) => (field(label).getAttribute('aria-invalid') ? described(field(label))[0] : undefined)
const listed = () => [...document.querySelectorAll('[aria-label="หน่วยและบาร์โค้ด"] > li')].map((each) => each.textContent)
const isSelected = (input: HTMLInputElement) => input.selectionStart === 0 && input.selectionEnd === input.value.length
const [name, factor, code] = ['ชื่อหน่วย', 'เท่ากับกี่เม็ด', 'บาร์โค้ด']
const uncheck = 'กลับไปขึ้นว่า “ยังไม่ตรวจ”'
const ifOther = 'ถ้าคนที่ยืนยันยานี้ไว้ไม่ใช่คุณ'

test('PRD-04/S14 every unit is written out with its barcodes and who scanned them', async () => {
  await open()
  const [base, strip, box] = listed()
  expect([base, listed()]).toEqual([expect.stringContaining('เม็ด (หน่วยฐาน)ยังไม่มีบาร์โค้ด'), expect.any(Array)])
  expect(strip).toContain(`แผง = 10 เม็ด${second}ยังไม่ยิงยืนยัน`)
  expect(box).toContain(`กล่อง = 1,000 เม็ด${first}ยิงยืนยันแล้ว โดย สมมติ คนยิง`)
  expect(names().filter((each) => /^(แก้หน่วย|เลิกใช้)/.test(each ?? ''))).toEqual(['แก้หน่วย: แผง', 'เลิกใช้: แผง', 'แก้หน่วย: กล่อง', 'เลิกใช้: กล่อง'])
})

test.each([true, false])('POS-03/S7 the tills of this shop sell with a barcode that nobody confirmed: %s, and the details say the same', async (canScan) => {
  units = [unit(10, 'เม็ด', 1, [{ id: 80, barcode: second, canScan, confirmedAt: null, confirmedBy: null }, { id: 82, barcode: third, canScan: false, confirmedAt: null, confirmedBy: null }])]
  await open()
  const lines = [...document.querySelectorAll('[aria-label="หน่วยและบาร์โค้ด"] li li')].map((each) => each.textContent)
  expect(lines.map((each) => [each.includes('ยังไม่ยิงยืนยัน'), each.includes('ขายด้วยเลขนี้ไม่ได้')])).toEqual([[true, !canScan], [true, true]])
})

test.each([true, false])('POS-03/S7 the tills of this shop sell with a barcode that nobody confirmed: %s, and who looks for it is told the same', async (canScan) => {
  found = { status: 200, body: { product: rowOf(2, 'Other made up'), unitId: 20, unit: 'ขวด', factor: 1, isConfirmed: false, canScan, canSell: canScan } }
  await page()
  await look(second)
  const said = document.body.textContent
  expect([said.includes('ยังไม่ยิงยืนยันเลขนี้กับกล่อง'), said.includes('จึงขายด้วยเลขนี้ไม่ได้')]).toEqual([true, !canScan])
})

test.each<[string, Reply]>([['they cannot be loaded', refused(500, 'internal', 'ระบบผิดพลาด')], ['they are of another version', { status: 200, body: { version: 4, units: [] } }]])('PRD-04/S14 the units are not known when %s, and nothing is changed until they are', async (_, reply) => {
  replies['/api/products/1/units'] = [reply]
  await open()
  expect([listed(), top().includes('ไม่ทราบหน่วยและบาร์โค้ดของสินค้านี้'), names().includes('เพิ่มหน่วย')]).toEqual([[], true, false])
  await push('โหลดค่าตอนนี้')
  expect([listed().length, top().includes('ไม่ทราบหน่วยและบาร์โค้ด'), names().includes('เพิ่มหน่วย')]).toEqual([3, false, true])
})

test('PRD-04/S14 who may not edit products has no buttons, and is told who sees the units', async () => {
  await open(false)
  expect([listed(), names().includes('เพิ่มหน่วย'), top().includes('เห็นได้เฉพาะคนที่แก้ทะเบียนสินค้าได้'), asked.some((path) => path.endsWith('/units'))]).toEqual([[], false, true, false])
})

test('PRD-04/S15 a unit is added with the version that was seen, and what is wrong stands at its field', async () => {
  await open()
  await push('เพิ่มหน่วย')
  await choose(field(name), 'ลัง')
  await choose(field(factor), '1.5')
  await push('บันทึกหน่วย')
  expect([sent, errorAt(factor)]).toEqual([[], expect.stringContaining('จำนวนเต็ม')])
  replies['/api/products/1/units'] = [refused(422, 'invalid', 'ข้อมูลยังไม่ถูกต้อง', { fields: [{ field: 'name', message: 'สินค้านี้มีหน่วยชื่อนี้แล้ว' }] })]
  await choose(field(factor), '๕๐๐๐')
  expect(top()).toContain('ลัง = 5,000 เม็ด')
  await push('บันทึกหน่วย')
  expect([errorAt(name), field(name).value]).toEqual(['สินค้านี้มีหน่วยชื่อนี้แล้ว', 'ลัง'])
  await push('บันทึกหน่วย')
  expect(sent.at(-1)).toEqual({ path: '/api/products/1/units', body: { version: 3, name: 'ลัง', factor: 5000 } })
  expect([dialogs().length, listed()[3]]).toEqual([1, expect.stringContaining('ลัง = 5,000 เม็ด')])
})

test('PRD-04/S15 what somebody changed first is said, and nothing is sent again by itself', async () => {
  await open()
  await push('แก้หน่วย: แผง')
  await choose(field(name), 'แผ่น')
  product = { ...product, version: 9 }
  await push('บันทึกหน่วย')
  expect([sent.length, dialogs().length, top().includes('มีคนแก้ข้อมูลนี้ไปก่อน ครั้งนี้จึงยังไม่ได้บันทึก'), top().includes('แผ่น')]).toEqual([1, 1, true, true])
  await push('แก้หน่วย: แผง')
  await choose(field(name), 'แผ่น')
  await push('บันทึกหน่วย')
  expect([sent.at(-1)?.body, listed()[1]?.startsWith('แผ่น = 10 เม็ด')]).toEqual([{ version: 9, name: 'แผ่น', factor: 10 }, true])
})

test('PRD-04/S15 before a unit goes, the barcodes that go with it are read, and the keyboard is not lost', async () => {
  await open()
  await push('เลิกใช้: กล่อง')
  expect(top()).toContain(first)
  expect(sent).toEqual([])
  await push('เลิกใช้หน่วยนี้')
  expect([sent, listed().length]).toEqual([[{ path: '/api/products/1/units/12/retire', body: { version: 3 } }], 2])
  expect(dialogs()[0]?.contains(document.activeElement)).toBe(true)
})

test.each<[string, boolean, () => void, boolean]>([
  ['somebody who is no pharmacist', false, () => {}, true],
  ['a pharmacist, who may not be the one that confirmed it', true, () => {}, true],
  ['a drug that nobody confirmed', false, () => { product = { ...product, checkedAt: null, checkedBy: null } }, false],
  ['something that is no drug', false, () => { product = { ...product, details: { ...product.details, kind: 'food', legalClass: null } } }, false],
])('PRD-04/S16 before a unit changes it says what comes of it: %s', async (_, mayClassify, given, isUnchecked) => {
  given()
  await open(true, mayClassify)
  await push('แก้หน่วย: กล่อง')
  expect(top()).not.toContain(uncheck)
  await choose(field(name), 'กล่องใหญ่')
  expect([top().includes('หน่วยใหม่แทน'), top().includes(uncheck)]).toEqual([false, isUnchecked])
  await choose(field(name), 'กล่อง')
  await choose(field(factor), '500')
  expect([top().includes('หน่วยใหม่แทน'), top().includes('บาร์โค้ด 1 เลข'), top().includes(uncheck), top().includes(ifOther), top().includes('สมมติ เภสัช ยืนยันไว้')]).toEqual([true, true, isUnchecked, mayClassify, isUnchecked])
  await push('ไม่บันทึก')
  await push('เพิ่มหน่วย')
  expect([top().includes('หน่วยใหม่แทน'), top().includes(uncheck), sent]).toEqual([false, isUnchecked, []])
})

const mayStop = 'ถ้ากฎหมายจำกัดจำนวนที่ขายของยานี้ จะขายไม่ได้จนกว่าเภสัชกรจะยืนยัน'
test.each<[string, boolean, Partial<Product>, Partial<Product['details']>, 'waits' | 'confirms' | undefined]>([
  ['a dangerous drug', false, {}, {}, 'waits'], ['a drug without a class', false, {}, { legalClass: null }, 'waits'], ['one that nobody checked', false, { checkedAt: null }, {}, 'waits'], ['a pharmacist', true, {}, {}, 'confirms'],
  ['one that waits already', false, { needsPharmacist: true, checkedAt: null }, {}, undefined], ['a general drug', false, {}, { legalClass: 'general' }, undefined], ['no drug', false, {}, { kind: 'food', legalClass: null }, undefined],
])('PRD-01/S130 before it is saved what a unit is called or holds says whether it may stop the sale: %s', async (_, mayClassify, rest, details, says) => {
  product = { ...product, ...rest, details: { ...product.details, ...details } }
  await open(true, mayClassify)
  const now = () => [top().includes(mayStop), top().includes('ถือว่าคุณยืนยันชื่อและจำนวนของหน่วยนี้')]
  const [some, none] = [[says === 'waits', says === 'confirms'], [false, false]]
  await push('แก้หน่วย: กล่อง')
  expect(now()).toEqual(none)
  await choose(field(name), 'กล่องใหญ่')
  expect([now(), says === 'waits' && top().includes('ไม่ทำให้หยุดขาย')]).toEqual([some, false])
  await choose(field(name), 'กล่อง')
  expect(now()).toEqual(none)
  await choose(field(factor), '500')
  expect([now(), says === 'waits' && top().includes('ไม่ทำให้หยุดขาย')]).toEqual([some, false])
  await push('ไม่บันทึก')
  await push('เพิ่มหน่วย')
  expect(now()).toEqual(some)
})

test('PRD-05/S13 a scan goes to the unit that was chosen, presses no button, and the next one can follow', async () => {
  await open()
  await push('ยิงบาร์โค้ด: แผง')
  expect([top().includes('กำลังยิงเข้าหน่วย: แผง = 10 เม็ด'), document.activeElement]).toEqual([true, field(code)])
  await scan(third)
  await settle()
  await scan(second) // it was there, and nobody had seen it on a pack
  await settle()
  expect(sent).toEqual([{ path: '/api/products/1/units/11/barcodes', body: { version: 3, barcode: third } }, { path: '/api/products/1/units/11/barcodes', body: { version: 4, barcode: second } }])
  expect([dialogs().length, document.activeElement, field(code).value, top().includes('ยังไม่ยิงยืนยัน'), top().includes(`${second} ผูกกับ แผง = 10 เม็ด`)]).toEqual([2, field(code), '', false, true])
  await choose(field(code), first)
  replies['/api/products/1/units/11/barcodes'] = [refused(422, 'invalid', 'ข้อมูลยังไม่ถูกต้อง', { fields: [{ field: 'barcode', message: 'เลขบาร์โค้ดไม่ถูกต้อง' }] })]
  await push('ผูกบาร์โค้ด')
  expect([sent.length, errorAt(code), field(code).value, isSelected(field(code)), document.activeElement]).toEqual([3, 'เลขบาร์โค้ดไม่ถูกต้อง', first, true, field(code)])
})

test('PRD-05/S13 while one is saved the same scan is sent once, and another is not taken for saved', async () => {
  await open()
  await push('ยิงบาร์โค้ด: แผง')
  let release: (() => void) | undefined
  hold = new Promise((done) => { release = done })
  await scan(third)
  await press('Enter')
  expect([sent.length, errorAt(code)]).toEqual([1, undefined])
  await choose(field(code), second)
  await press('Enter')
  release?.()
  await settle()
  expect([sent.length, field(code).value, isSelected(field(code)), errorAt(code)]).toEqual([1, second, true, expect.stringContaining('ยังไม่ได้ผูก')])
})

test('PRD-05/S14 a number in use says where it is, and that product can be opened', async () => {
  replies['/api/products/1/units/11/barcodes'] = [taken({ productId: 1, tradeName: 'Sommut', unit: 'กล่อง' }), taken({ productId: 2, tradeName: 'Other made up', unit: 'ขวด' })]
  await open()
  await push('ยิงบาร์โค้ด: แผง')
  await scan(first)
  await settle()
  expect([top().includes('หน่วย กล่อง ของสินค้านี้'), names().some((each) => each?.startsWith('เปิดดู'))]).toEqual([true, false])
  await scan(third)
  await settle()
  expect([top().includes(third), top().includes('Other made up หน่วย ขวด'), listed()[1]?.includes(third)]).toEqual([true, true, false])
  await push('เปิดดู Other made up')
  expect(top()).toContain('เปิดดูไม่ได้')
  found = { status: 200, body: { product: rowOf(2, 'Other made up'), unitId: 20, unit: 'ขวด', factor: 1, isConfirmed: true, canScan: true, canSell: true } }
  await push('เปิดดู Other made up')
  expect([dialogs().length, find('[role=dialog] h2').textContent]).toEqual([1, 'Other made up'])
})

test('PRD-05/S15 a barcode is taken off after a question', async () => {
  await open()
  await push(`ถอด ${first}`)
  expect([top().includes(first), top().includes('กล่อง = 1,000 เม็ด'), sent]).toEqual([true, true, []])
  await push('ถอดบาร์โค้ด')
  expect([sent, listed()[2]?.includes(first)]).toEqual([[{ path: '/api/products/1/barcodes/81/remove', body: { version: 3 } }], false])
})

test.each<[string, Reply, string]>([['changed', changed, 'มีคนแก้ข้อมูลนี้ไปก่อน ครั้งนี้จึงยังไม่ได้บันทึก'], ['no answer', 'no answer', 'ไม่ทราบว่าบันทึกแล้วหรือยัง']])('PRD-05/S15 what came of it is said, and it is not sent again: %s', async (_, reply, words) => {
  replies = { '/api/products/1/units/11/barcodes': [reply], '/api/products/1/barcodes/81/remove': [reply] }
  await open()
  await push('ยิงบาร์โค้ด: แผง')
  await scan(third)
  await settle()
  expect([sent.length, dialogs().length, top().includes(words), top().includes(third)]).toEqual([1, 1, true, true])
  if (reply === 'no answer') await push('โหลดค่าตอนนี้')
  await push(`ถอด ${first}`)
  await push('ถอดบาร์โค้ด')
  expect([sent.length, dialogs().length, top().includes(words)]).toEqual([2, 1, true])
})

test('PRD-05/S17 when the first is refused after a second scan, both are said not to be there', async () => {
  replies['/api/products/1/units/11/barcodes'] = [refused(422, 'invalid', 'ข้อมูลยังไม่ถูกต้อง', { fields: [{ field: 'barcode', message: 'เลขบาร์โค้ดไม่ถูกต้อง' }] })]
  await open()
  await push('ยิงบาร์โค้ด: แผง')
  let release: (() => void) | undefined
  hold = new Promise((done) => { release = done })
  await scan(third)
  await choose(field(code), first)
  await press('Enter')
  release?.()
  await settle()
  expect([sent.length, errorAt(code)]).toEqual([1, `${third}: เลขบาร์โค้ดไม่ถูกต้อง · ${first}: ยังไม่ได้ผูก เพราะกำลังบันทึกเลขก่อน ยิงอีกครั้ง`])
})

test('PRD-05/S17 a scan is not lost when the focus is not in the field', async () => {
  await open()
  await push('ยิงบาร์โค้ด: แผง')
  await act(async () => (dialogs().at(-1) as HTMLElement).focus())
  await scan(third)
  await settle()
  button('เสร็จแล้ว').focus()
  await scan(second)
  await settle()
  expect([sent.map(({ body }) => body.barcode), dialogs().length, document.activeElement]).toEqual([[third, second], 2, field(code)])
})

test.each<[string, () => Promise<void>, number]>([
  ['the dialog was closed', () => push('เสร็จแล้ว'), 1],
  ['the next one was scanned', async () => { field(code).focus(); await scan(second) }, 2],
])('PRD-05/S17 the other product does not open late, after %s', async (_, then, shown) => {
  replies['/api/products/1/units/11/barcodes'] = [taken({ productId: 2, tradeName: 'Other made up', unit: 'ขวด' })]
  found = { status: 200, body: { product: rowOf(2, 'Other made up'), unitId: 20, unit: 'ขวด', factor: 1, isConfirmed: true, canScan: true, canSell: true } }
  await open()
  await push('ยิงบาร์โค้ด: แผง')
  await scan(third)
  await settle()
  let release: (() => void) | undefined
  holdFound = new Promise((done) => { release = done })
  await push('เปิดดู Other made up')
  await then()
  release?.()
  await settle()
  expect([dialogs().length, find('[role=dialog] h2').textContent]).toEqual([shown, 'Sommut'])
})

const look = async (typed: string) => { await choose(field('ค้นด้วย'), typed); await settle(300); await settle(); await settle() }
test('PRD-05/S16 a scan in the search finds the product, and only a number that nothing has is said to be free', async () => {
  await page()
  await look(first)
  field('ค้นด้วย').focus()
  await press('Enter')
  expect([document.querySelectorAll('tbody tr').length, isSelected(field('ค้นด้วย')), asked.some((path) => path.startsWith('/api/barcode'))]).toEqual([1, true, false])
  await look(third)
  expect(document.body.textContent).toContain('เลขนี้ยังไม่ได้ผูกกับสินค้าใด')
  found = { status: 200, body: { product: rowOf(2, 'Other made up'), unitId: 20, unit: 'ขวด', factor: 1, isConfirmed: false, canScan: false, canSell: false } }
  await look(second)
  expect([document.body.textContent.includes('ยังไม่ได้ผูก'), document.body.textContent.includes('Other made up หน่วย ขวด'), document.body.textContent.includes('ยังไม่ยิงยืนยัน')]).toEqual([false, true, true])
  await push('เปิดดู Other made up')
  expect(find('[role=dialog] h2').textContent).toBe('Other made up')
  await push('ปิด')
  found = 'no answer'
  await look('20000000')
  expect([document.body.textContent.includes('ยังไม่ได้ผูก'), document.body.textContent.includes('ไม่ทราบว่าเลขนี้ผูกกับสินค้าใด')]).toEqual([false, true])
})

test('PRD-05/S21 with a Thai keyboard the code is bound as the scanner read it, also with the focus elsewhere', async () => {
  await open()
  await push('ยิงบาร์โค้ด: แผง')
  await scan('/จจจจจจจจจจ//')
  await settle()
  button('เสร็จแล้ว').focus()
  replies['/api/products/1/units/11/barcodes'] = [refused(422, 'invalid', 'ข้อมูลยังไม่ถูกต้อง', { fields: [{ field: 'barcode', message: 'เลขบาร์โค้ดไม่ถูกต้อง' }] }), taken({ productId: 1, tradeName: 'Sommut', unit: 'กล่อง' })]
  await scan('ญโฤขจจจๅ/-')
  await settle()
  expect([field(code).value, isSelected(field(code)), errorAt(code)]).toEqual(['PFA-000123', true, 'เลขบาร์โค้ดไม่ถูกต้อง'])
  field(code).value = ''
  await scan('/จจจจจจจจจจ-ต')
  await settle()
  expect([top().includes('ยังไม่ได้ผูก 2000000000039'), sent.map(({ body }) => body.barcode)]).toEqual([true, ['2000000000022', 'PFA-000123', '2000000000039']])
})

test.each([true, false])('PRD-01/S131 the box of a scanned number that the list does not show says when there is no price: %s', async (hasPrice) => {
  await page()
  found = { status: 200, body: { product: { ...rowOf(2, 'Other made up'), price: { hasPrice, startsAt: null } }, unitId: 20, unit: 'ขวด', factor: 1, isConfirmed: true, canScan: true, canSell: true } }
  await look(second)
  expect([document.body.textContent.includes('Other made up หน่วย ขวด'), document.body.textContent.includes('ขวดยังไม่มีราคา')]).toEqual([true, !hasPrice])
})
