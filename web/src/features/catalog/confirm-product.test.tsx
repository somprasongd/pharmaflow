// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act } from 'react'
import { beforeEach, expect, test, vi } from 'vitest'
import type { CannotSell, Product, ProductChange, ProductDetails, ProductUnit } from '@/api/api.gen.schemas'
import { click, find, mount } from '@/ui/testing'
import { ProductsPage } from './products-page'

// Every product, ingredient and code here is made up.
type Reply = { status: number; body?: unknown } | 'no answer'
let product: Product
/** undefined: they cannot be loaded. */
let units: ProductUnit[] | undefined
let replies: Reply[]
let sent: { path: string; body: ProductChange }[]
let hold: Promise<void> | undefined
/** What another device does just before the server answers, or just after it did what was asked. */
let before: (() => void) | undefined
let after: (() => void) | undefined

const details: ProductDetails = {
  kind: 'drug', legalClass: 'dangerous', tradeName: 'Sommut', nameTh: null, genericName: null, strengthText: null, dosageForm: 'made-up-form', bottleMl: null, route: 'oral', isKit: false, ingredientsKnown: 'partial',
  ingredients: [{ code: 'ING-90001', name: 'Made-up A', strength: '5', strengthUnit: 'mg', perAmount: null, perUnit: null }], manufacturer: null, registrationNo: '1A 0/00', baseUnit: 'เม็ด',
}
const waiting = (some: Partial<ProductDetails> = {}, ...why: CannotSell[]): Product => ({
  id: 1, version: 3, details: { ...details, ...some }, canSell: why.length === 0, cannotSellBecause: why, needsPharmacist: true, checkedAt: null, checkedBy: null, conditionText: null, classConflict: null, pictureId: null, pictureToCheck: false,
  shop: { version: 1, storagePlace: null, reorderPoint: null, isQuick: false, suspendedBecause: null },
})
const unit = (name: string, factor: number): ProductUnit => ({ id: factor, name, factor, isBase: factor === 1, barcodes: [] })
const refused = (status: number, code: string, message: string, rest = {}): Reply => ({ status, body: { code, message, ...rest } })
const changed = refused(409, 'changed', 'มีคนแก้ข้อมูลนี้ไปก่อน')

function answer(path: string, unchecked = false): Reply {
  if (path === '/api/product-choices') return { status: 200, body: { dosageForms: [{ code: 'made-up-form', nameTh: 'รูปแบบสมมติ' }], routes: [{ code: 'oral', nameTh: null }], legalClasses: [], strengthUnits: [] } }
  if (path === '/api/products/1/units') return units ? { status: 200, body: { version: product.version, units } } : refused(500, 'internal', 'ระบบผิดพลาด')
  if (path === '/api/products/1') return { status: 200, body: product }
  return { status: 200, body: { products: unchecked && product.checkedAt ? [] : [{ ...product.details, id: 1, storagePlace: null, canSell: product.canSell, cannotSellBecause: product.cannotSellBecause, isChecked: product.checkedAt !== null }] } }
}

beforeEach(() => {
  product = waiting({}, 'not_confirmed')
  units = [unit('เม็ด', 1), unit('แผง', 10), unit('กล่อง', 100)]
  replies = []
  sent = []
  hold = before = after = undefined
  vi.stubGlobal('fetch', async (path: string, { method, body }: RequestInit) => {
    let reply = method === 'POST' ? replies.shift() : answer(new URL(path, 'http://shop.test').pathname, path.includes('unchecked=true'))
    if (method === 'POST' && typeof body === 'string') {
      const typed = JSON.parse(body) as ProductChange
      sent.push({ path, body: typed })
      await hold
      before?.()
      if (!reply && typed.version !== product.version) reply = changed
      if (!reply) {
        const left = product.cannotSellBecause.filter((code) => code !== 'not_confirmed' && code !== 'named_like_drug')
        product = { ...product, version: 4, checkedAt: '2026-12-26T14:05:00Z', checkedBy: 'สมมติ เภสัช', needsPharmacist: false, cannotSellBecause: left, canSell: left.length === 0 }
        reply = { status: 204 }
      }
      after?.()
    }
    if (!reply || reply === 'no answer') throw new TypeError('Failed to fetch')
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), { status: reply.status })
  })
})

const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 30)) })
/** Opens the page with these rights and the product on it. Returns how to change the rights. */
async function open(mayEdit = true, mayClassify = true) {
  const client = new QueryClient()
  const page = (edit: boolean, classify: boolean) => <QueryClientProvider client={client}><ProductsPage title="รายการสินค้า" mayEdit={edit} mayClassify={classify} /></QueryClientProvider>
  const show = await mount(page(mayEdit, mayClassify))
  await settle()
  await click(find('tbody button'))
  await settle()
  return async (edit: boolean, classify: boolean) => { await show(page(edit, classify)); await settle() }
}
const text = () => document.body.textContent
const dialogs = () => [...document.querySelectorAll('[role=dialog]')]
const names = () => [...document.querySelectorAll('[role=dialog] button')].map((each) => each.textContent)
function button(name: string) {
  const found = [...document.querySelectorAll('button')].findLast((each) => each.textContent === name)
  if (!found) throw new Error(`no button ${name} in ${names().join()}`)
  return found
}
const push = async (name: string) => { button(name).focus(); await click(button(name)); await settle() }
const [ask, confirm, look] = ['ยืนยันชนิดและประเภทยา', 'ยืนยันตามที่เห็น', 'โหลดค่าตอนนี้']
const facts = () => Object.fromEntries([...(dialogs().at(-1)?.querySelectorAll('dt') ?? [])].map((each) => [each.textContent, each.nextElementSibling?.textContent]))

test('PRD-03/S36 only who may confirm has the button, and others see that it waits for a pharmacist', async () => {
  const show = await open()
  expect(names()).toContain(ask)
  for (const [edit, classify] of [[true, false], [false, true], [false, false]] as const) {
    await show(edit, classify)
    expect([names().includes(ask), text().includes('รอเภสัชกรยืนยัน')]).toEqual([false, true])
  }
  product = { ...waiting(), checkedAt: '2026-12-24T07:05:00Z', checkedBy: 'สมมติ เภสัช', needsPharmacist: false }
  await push('ปิด')
  await show(true, true)
  await click(find('tbody button'))
  await settle()
  expect(names()).not.toContain(ask)
})

test.each<[string, Partial<ProductDetails>, string]>([['kind', { kind: null, legalClass: null }, 'ใส่ชนิดก่อนยืนยัน'], ['legal class', { legalClass: null }, 'ใส่ประเภทยาก่อนยืนยัน']])('PRD-03/S36 without a %s it says what to fill in, and opens the form', async (_, some, first) => {
  product = waiting(some, 'not_confirmed')
  await open()
  expect(names()).not.toContain(ask)
  await push(first)
  expect([dialogs().at(-1)?.textContent.includes('แก้ข้อมูล: Sommut'), sent]).toEqual([true, []])
})

test('PRD-01/S124 a pharmacist sees how much is in a bottle before confirming it', async () => {
  product = waiting({ bottleMl: 60 })
  await open()
  await push(ask)
  expect(facts()).toMatchObject({ มิลลิลิตรต่อขวด: '60 มล.' })
})

test('PRD-03/S32 everything that is confirmed is seen first, and what is sent is what was seen', async () => {
  await open()
  await push(ask)
  expect(facts()).toEqual({ ชื่ออังกฤษ: 'Sommut', ชื่อไทย: 'ไม่ทราบ', ชื่อสามัญ: 'ไม่ทราบ', ความแรงตามกล่อง: 'ไม่ทราบ', ชนิด: 'ยา', ประเภทตามกฎหมาย: 'ยาอันตราย', รูปแบบยา: 'รูปแบบสมมติ', มิลลิลิตรต่อขวด: 'ไม่ทราบ', ทางให้ยา: 'oral', ยาชุด: 'ไม่ใช่', หน่วยฐาน: 'เม็ด', เลขทะเบียน: '1A 0/00' })
  const shown = dialogs().at(-1)?.textContent ?? ''
  for (const words of ['Made-up A · 5 mg ต่อ 1 เม็ด', 'รู้ตัวยาไม่ครบ', 'ถูกแก้หลังยืนยัน']) expect(shown).toContain(words)
  expect(text()).not.toContain('ปลอดภัย')
  expect(shown).toContain('รู้ตัวยาแค่ไหน: รู้ไม่ครบ')
  // Opening it sends nothing, and Enter has no button to press yet.
  expect([sent, document.activeElement?.getAttribute('role')]).toEqual([[], 'dialog'])
  await act(async () => { button(confirm).click(); button(confirm).click() })
  await settle()
  expect(sent).toEqual([{ path: '/api/products/1/change', body: { version: 3, confirm: true, details } }])
})

test('PRD-03/S32 it says that the list of ingredients was marked as complete, because that is confirmed too', async () => {
  product = waiting({ ingredientsKnown: 'complete' }, 'not_confirmed')
  await open()
  await push(ask)
  expect([dialogs().at(-1)?.textContent.includes('รู้ตัวยาแค่ไหน: ครบแล้ว'), dialogs().at(-1)?.textContent.includes('ไม่ครบ')]).toEqual([true, false])
})

test.each<[string, Product, string]>([
  ['the name of a drug', waiting({ kind: 'food', legalClass: null }, 'named_like_drug'), 'ชื่อหรือเลขทะเบียนตรงกับยา'],
  ['another kind', waiting({ kind: 'food', legalClass: null }, 'not_confirmed'), 'เคยเป็นยา แล้วเปลี่ยนเป็นชนิดอื่น'],
  ['not a drug', waiting({ kind: 'food', legalClass: null }), 'ระบุไว้ว่าไม่ใช่ยา'],
])('PRD-03/S32 it says why it waits: %s', async (_, one, why) => {
  product = one
  await open()
  await push(ask)
  expect([dialogs().at(-1)?.textContent.includes(why), facts()['ประเภทตามกฎหมาย']]).toEqual([true, one.canSell ? 'ไม่ใช่ยา' : 'ยังไม่ได้ยืนยันว่าไม่ใช่ยา'])
})

test('PRD-03/S32 the condition of the registration is seen before it is confirmed', async () => {
  product = { ...waiting({}, 'not_confirmed'), conditionText: 'เงื่อนไขสมมติ' }
  await open()
  await push(ask)
  expect(dialogs().at(-1)?.textContent).toContain('เงื่อนไขของทะเบียน ดูให้แน่ว่าร้านนี้ขายได้เงื่อนไขสมมติ')
})

test('PRD-02/S31 both legal classes are seen in the details, and before it is confirmed with the button or by saving', async () => {
  product = { ...waiting(), classConflict: { registration: 'general', label: 'dangerous' } }
  const both = 'ทะเบียนยา: ไม่เข้าข่ายยาอันตรายหรือยาควบคุมพิเศษ · ฉลากร่าง: ยาอันตราย'
  await open()
  expect(dialogs().at(-1)?.textContent).toContain(both)
  await push(ask)
  expect([dialogs().at(-1)?.textContent.includes(both), text().includes('ถูกต้อง')]).toEqual([true, false])
  await push('ยังไม่ยืนยัน')
  await push('แก้ข้อมูลสินค้า')
  expect(dialogs().at(-1)?.textContent).toContain(both)
})

test('PRD-01/S35 one that is confirmed leaves the list of what is not checked, and the keyboard is not lost', async () => {
  product = { ...waiting(), needsPharmacist: false }
  await open()
  await push('ปิด')
  await click(find('label input'))
  await settle()
  find('tbody button').focus() // as a browser does
  await click(find('tbody button'))
  await settle()
  await push(ask)
  await push(confirm)
  await push('ปิด')
  expect([document.querySelector('tbody button'), document.activeElement?.textContent]).toEqual([null, 'แสดง 0 รายการ ครบแล้ว'])
})

test('PRD-03/S33 it says who and when, as the server has it, and what still stops the sale', async () => {
  product = waiting({}, 'not_confirmed', 'suspended')
  await open()
  await push(ask)
  await push(confirm)
  expect(dialogs()).toHaveLength(1)
  expect(text()).toContain('ยืนยันแล้ว โดย สมมติ เภสัช เมื่อ 26 ธ.ค. 2569 21:05 · ยังขายไม่ได้: ระงับขายในสาขานี้')
  expect([names().includes(ask), text().includes('ปลอดภัย')]).toEqual([false, false])
})

test('PRD-03/S33 what was changed just after that does not count as confirmed', async () => {
  after = () => { product = { ...waiting({ tradeName: 'Sommut 2' }, 'not_confirmed'), version: 5 } }
  await open()
  await push(ask)
  await push(confirm)
  expect([text().includes('มีคนแก้หลังจากนั้น ต้องยืนยันใหม่'), text().includes('ยืนยันแล้ว โดย')]).toEqual([true, false])
})

test('PRD-03/S34 what somebody changed first is shown, and nobody confirms it without looking', async () => {
  await open()
  await push(ask)
  before = () => { product = { ...waiting({ legalClass: 'special' }, 'not_confirmed'), version: 7 } }
  await push(confirm)
  expect([sent.length, dialogs().length, text().includes('มีคนแก้ข้อมูลนี้ไปก่อน ครั้งนี้จึงยังไม่ได้ยืนยัน'), facts()['ประเภทตามกฎหมาย']]).toEqual([1, 1, true, 'ยาควบคุมพิเศษ'])
  await push(ask)
  await push(confirm)
  expect(sent.at(-1)?.body).toMatchObject({ version: 7, details: { legalClass: 'special' } })
})

test.each<[string, Reply]>([['no answer', 'no answer'], ['500', refused(500, 'internal', 'ระบบผิดพลาด')]])('PRD-03/S34 after %s nobody knows, and it is loaded first', async (_, reply) => {
  await open()
  await push(ask)
  replies = [reply]
  await push(confirm)
  expect([text().includes('ไม่ทราบว่ายืนยันแล้วหรือยัง'), text().includes('ยืนยันแล้ว โดย')]).toEqual([true, false])
  await push(ask)
  expect([sent.length, dialogs().length]).toEqual([1, 1])
  await push(look)
  await push(ask)
  expect([sent.length, dialogs().length]).toEqual([1, 2])
})

test('PRD-03/S34 when the right goes it says that nothing was confirmed', async () => {
  const show = await open()
  button(ask).focus()
  await show(true, false)
  expect(dialogs()[0]?.contains(document.activeElement)).toBe(true)
  await show(true, true)
  await push(ask)
  await show(true, false)
  expect(dialogs()[0]?.contains(document.activeElement)).toBe(true)
  expect([sent, dialogs().length, names().includes(ask), text().includes('ยังไม่ได้ยืนยัน สิทธิ์')]).toEqual([[], 1, false, true])
  await show(true, true)
  await push(ask)
  replies = [refused(403, 'pharmacist_only', 'ยืนยันได้เฉพาะเภสัชกรที่มีเลขใบประกอบ')]
  await push(confirm)
  expect([sent.length, names().includes(ask), text().includes('ยังไม่ได้ยืนยัน ยืนยันได้เฉพาะเภสัชกรที่มีเลขใบประกอบ')]).toEqual([1, false, true])
  expect(dialogs()[0]?.contains(document.activeElement)).toBe(true)
  await show(true, false)
  await show(true, true)
  expect(names()).toContain(ask)
})

test('PRD-03/S34 what the server finds wrong is said', async () => {
  await open()
  await push(ask)
  replies = [refused(422, 'invalid', 'ข้อมูลยังไม่ถูกต้อง', { fields: [{ field: 'details.tradeName', message: 'ผิดสมมติ' }] })]
  await push(confirm)
  expect([dialogs().length, text().includes('ยังไม่ได้ยืนยัน'), text().includes('ผิดสมมติ')]).toEqual([2, true, true])
})

test('PRD-03/S34 the answer still comes when the right goes while it is sent', async () => {
  const show = await open()
  await push(ask)
  let release: (() => void) | undefined
  hold = new Promise((done) => { release = done })
  await push(confirm)
  await show(true, false)
  expect(text()).not.toContain('ยังไม่ได้ยืนยัน สิทธิ์')
  release?.()
  await settle()
  expect(text()).toContain('ยืนยันแล้ว โดย สมมติ เภสัช')
})

const unitsSeen = () => [...(dialogs().at(-1)?.querySelectorAll('li') ?? [])].map((each) => each.textContent).filter((each) => each.includes('=') || each.includes('หน่วยฐาน'))
test('PRD-04/S17 every unit and what it holds is seen before the name is put under it', async () => {
  await open()
  await push(ask)
  expect(unitsSeen()).toEqual(['เม็ด (หน่วยฐาน)', 'แผง = 10 เม็ด', 'กล่อง = 100 เม็ด'])
  const shown = dialogs().at(-1)?.textContent ?? ''
  expect(shown.indexOf('กล่อง = 100 เม็ด')).toBeLessThan(shown.indexOf('รู้ตัวยาแค่ไหน'))
})

test('PRD-04/S17 while nobody knows the units, nobody can confirm', async () => {
  units = undefined
  await open()
  expect([text().includes('ไม่ทราบหน่วยและบาร์โค้ดของสินค้านี้'), text().includes('ยังยืนยันไม่ได้ เพราะไม่ทราบหน่วย'), button(ask).disabled]).toEqual([true, true, true])
  await push(ask)
  expect([dialogs().length, sent]).toEqual([1, []])
  units = [unit('เม็ด', 1)]
  await push(look)
  await push(ask)
  expect(unitsSeen()).toEqual(['เม็ด (หน่วยฐาน)'])
})

test('PRD-04/S17 a unit that changed after it opened is not confirmed unseen', async () => {
  await open()
  await push(ask)
  before = () => { units = [unit('เม็ด', 1), unit('กล่อง', 50)]; product = { ...product, version: 4 } }
  await push(confirm)
  expect([sent.map(({ body }) => body.version), text().includes('ครั้งนี้จึงยังไม่ได้ยืนยัน'), dialogs().length]).toEqual([[3], true, 1])
  before = undefined
  await push(ask)
  expect(unitsSeen()).toEqual(['เม็ด (หน่วยฐาน)', 'กล่อง = 50 เม็ด'])
  await push(confirm)
  expect(sent.at(-1)?.body.version).toBe(4)
})
