// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act } from 'react'
import { beforeEach, expect, test, vi } from 'vitest'
import type { Product, ProductAdd, ProductChange, ProductDetails, ProductUnit } from '@/api/api.gen.schemas'
import { choose, click, described, find, mount, press } from '@/ui/testing'
import { ProductsPage } from './products-page'

// Every product, ingredient and code here is made up.
type Reply = { status: number; body?: unknown } | 'no answer'
let product: Product | undefined
let replies: (Reply | Promise<Reply>)[]
let sent: { path: string; body: ProductAdd & ProductChange }[]
let asked: string[]
/** The server finds the name or the registration number of a drug, so a confirmation that comes with a save does not count. */
let isLikeDrug: boolean
/** Not: they cannot be loaded. */
let hasUnits: boolean
let units: ProductUnit[]

const nothing: ProductDetails = { kind: null, legalClass: null, tradeName: '', nameTh: null, genericName: null, strengthText: null, dosageForm: null, bottleMl: null, route: null, isKit: false, ingredientsKnown: 'unknown', ingredients: [], manufacturer: null, registrationNo: null, baseUnit: '' }
const one = { code: 'ING-90001', name: 'Made-up A', strength: '5', strengthUnit: 'mg', perAmount: null, perUnit: null }
const drug: ProductDetails = { ...nothing, kind: 'drug', legalClass: 'made-up-class', tradeName: 'Sommut', baseUnit: 'เม็ด', dosageForm: 'made-up-form', ingredientsKnown: 'complete', ingredients: [one] }
const made = (details: Partial<ProductDetails> = {}, rest: Partial<Product> = {}): Product => ({ id: 1, version: 3, details: { ...drug, ...details }, canSell: true, cannotSellBecause: [], needsPharmacist: false, checkedAt: '2026-12-24T07:05:00Z', checkedBy: 'สมมติ เภสัช', conditionText: null, classConflict: null, pictureId: null, pictureToCheck: false, shop: { version: 1, storagePlace: null, reorderPoint: null, isQuick: false, suspendedBecause: null }, ...rest })
const refused = (status: number, code: string, message: string, fields?: { field: string; message: string }[]): Reply => ({ status, body: { code, message, fields } })
const register = [{ code: 'ING-90001', name: 'Made-up A', nameTh: null, foundAs: null }, { code: 'ING-90002', name: 'Made-up B', nameTh: 'สมมติ บี', foundAs: 'made-up salt' }]

const nameless = (code: string) => ({ code, nameTh: null })
function answer(url: URL): Reply {
  if (url.pathname === '/api/product-choices') {
    return { status: 200, body: { dosageForms: [{ code: 'made-up-form', nameTh: 'รูปแบบสมมติ' }], routes: [nameless('oral')], legalClasses: [{ code: 'made-up-class', nameTh: 'ประเภทสมมติ' }], strengthUnits: [nameless('mg'), nameless('mL')] } }
  }
  if (url.pathname === '/api/ingredients') return { status: 200, body: { ingredients: register, hasMore: false } }
  if (url.pathname.endsWith('/units')) return hasUnits ? { status: 200, body: { version: product?.version, units } } : refused(500, 'internal', 'ระบบผิดพลาด')
  if (url.pathname !== '/api/products') return product ? { status: 200, body: product } : refused(404, 'not_found', 'ไม่พบสินค้านี้')
  const isHere = product && !!product.shop === !url.searchParams.get('status')
  return { status: 200, body: { products: product && isHere ? [{ ...product.details, id: 1, storagePlace: null, canSell: product.canSell, cannotSellBecause: product.cannotSellBecause, isChecked: product.checkedAt !== null }] : [] } }
}

beforeEach(() => {
  product = undefined
  replies = []
  sent = []
  asked = []
  isLikeDrug = false
  hasUnits = true
  units = [{ id: 1, name: 'เม็ด', factor: 1, isBase: true, barcodes: [] }, { id: 2, name: 'กล่อง', factor: 100, isBase: false, barcodes: [] }]
  vi.stubGlobal('fetch', async (path: string, { method, body }: RequestInit) => {
    const url = new URL(path, 'http://shop.test')
    if (method !== 'POST') asked.push(path)
    let reply = method === 'POST' ? await replies.shift() : answer(url)
    if (method === 'POST' && typeof body === 'string') {
      const typed = JSON.parse(body) as ProductAdd & ProductChange
      sent.push({ path, body: typed })
      if (!reply) {
        product = made(typed.details, { version: 4, ...(typed.confirm && isLikeDrug ? { checkedAt: null, checkedBy: null, needsPharmacist: true, canSell: false, cannotSellBecause: ['named_like_drug'] } : typed.confirm ? { checkedAt: '2026-12-26T14:05:00Z', checkedBy: 'สมมติ คนใหม่' } : { checkedAt: null, checkedBy: null, needsPharmacist: true, canSell: false, cannotSellBecause: ['not_confirmed'] }), ...(!product && { shop: null }) })
        reply = path === '/api/products' ? { status: 201, body: { id: 1 } } : { status: 204 }
      }
    }
    if (!reply || reply === 'no answer') throw new TypeError('Failed to fetch')
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), { status: reply.status })
  })
})

const settle = (time = 30) => act(async () => { await new Promise((done) => setTimeout(done, time)) })
async function open(mayEdit = true, mayClassify = false) {
  const client = new QueryClient()
  const page = (may: boolean, classify = mayClassify) => <QueryClientProvider client={client}><ProductsPage title="รายการสินค้า" mayEdit={may} mayClassify={classify} /></QueryClientProvider>
  const show = await mount(page(mayEdit))
  await settle()
  return async (may: boolean, classify?: boolean) => { await show(page(may, classify)); await settle() }
}
const text = () => document.body.textContent
const dialogs = () => document.querySelectorAll('[role=dialog]').length
const names = () => [...document.querySelectorAll('button')].map((each) => each.textContent)
function button(name: string) {
  const found = [...document.querySelectorAll('button')].findLast((each) => each.textContent.startsWith(name))
  if (!found) throw new Error(`no button ${name} in ${names().join()}`)
  return found
}
const push = async (name: string) => { button(name).focus(); await click(button(name)); await settle() }
const labels = () => [...document.querySelectorAll('form label')].map((each) => each.textContent)
function field(label: string) {
  const own = [...document.querySelectorAll('label')].findLast((each) => each.textContent.startsWith(label))
  return find<HTMLInputElement | HTMLSelectElement>(`[id="${own?.htmlFor}"]`)
}
const type = (label: string, value: string) => choose(field(label), value)
const errorAt = (label: string) => (field(label).getAttribute('aria-invalid') ? described(field(label))[0] : undefined)
const radios = () => [...document.querySelectorAll('[role=radio]')].map((each) => `${each.textContent}${each.hasAttribute('data-checked') ? '*' : ''}`)
const pick = async (choice: string) => { await click([...document.querySelectorAll<HTMLElement>('[role=radio]')].find((each) => each.textContent === choice) ?? document.body) }
async function pickIngredient(name: string) {
  await push('เลือกตัวยาจากทะเบียน')
  await type('ชื่อตัวยา', 'made')
  await settle(300)
  await settle()
  await push(name)
}
const [add, save, leave, change] = ['เพิ่มสินค้า', 'บันทึกสินค้า', 'ไม่บันทึก', 'แก้ข้อมูลสินค้า']
/** The form is behind the search of the central data. */
const begin = async () => { await push(add); await push('พิมพ์เอง') }
async function openChange(rest: Partial<Product> = {}, details: Partial<ProductDetails> = {}, mayClassify = false) {
  product = made(details, rest)
  const show = await open(true, mayClassify)
  await click(find('tbody button'))
  await settle()
  await push(change)
  return show
}
const mustConfirm = 'บันทึกแล้วต้องให้เภสัชกรยืนยันใหม่'

test('PRD-03/S22 the form starts with nothing chosen, and what is left empty is not known', async () => {
  await open()
  await begin()
  expect(['ชนิด', 'หน่วยฐาน', 'ชื่ออังกฤษ'].map((label) => field(label).value)).toEqual(['', '', ''])
  expect(field('ชนิด').querySelector('option')?.textContent).toBe('ไม่ทราบ')
  expect([labels().some((each) => each.startsWith('ประเภทตามกฎหมาย')), radios(), find<HTMLDetailsElement>('form details').open]).toEqual([false, ['ครบแล้ว', 'รู้ไม่ครบ', 'ไม่ทราบ*', 'ไม่มีตัวยา'], false])
  await type('ชื่ออังกฤษ', ' Sommut ')
  await type('หน่วยฐาน', 'เม็ด')
  await pick('ไม่มีตัวยา')
  await type('ชนิด', 'drug')
  expect([field('ประเภทตามกฎหมาย').value, radios()]).toEqual(['', ['ครบแล้ว', 'รู้ไม่ครบ', 'ไม่ทราบ*']])
  await push(add)
  expect(sent).toEqual([{ path: '/api/products', body: { confirm: false, details: { ...nothing, kind: 'drug', tradeName: 'Sommut', baseUnit: 'เม็ด' } } }])
})

test('PRD-03/S23 ingredients come from the register, and only a person says that the list is complete', async () => {
  product = made({ ingredientsKnown: 'partial', ingredients: [{ ...one, code: null, name: 'Made-up old' }] })
  await open()
  await click(find('tbody button'))
  await settle()
  await push(change)
  expect(text()).toContain('ไม่อยู่ในทะเบียนตัวยา')
  await pickIngredient('Made-up B')
  expect([dialogs(), radios()]).toEqual([2, ['ครบแล้ว', 'รู้ไม่ครบ*', 'ไม่ทราบ']])
  const [, strength] = [...document.querySelectorAll('label')].filter((each) => each.textContent === 'ความแรง')
  await choose(find<HTMLInputElement>(`[id="${strength?.htmlFor}"]`), '2.5')
  await type('หน่วยความแรง', 'mg')
  await push(save)
  const { ingredientsKnown, ingredients } = sent[0]?.body.details ?? nothing
  expect([ingredientsKnown, ingredients]).toEqual(['partial', [{ ...one, code: null, name: 'Made-up old' }, { ...one, code: 'ING-90002', name: 'Made-up B', strength: '2.5' }]])
})

test('PRD-03/S23 what was found by another name says so, and one that is there cannot be chosen again', async () => {
  await openChange()
  await push('เลือกตัวยาจากทะเบียน')
  await type('ชื่อตัวยา', 'made')
  await settle(300)
  await settle()
  expect([text().includes('เจอจากชื่อ made-up salt'), names().some((each) => each.startsWith('Made-up A')), text().includes('มีในรายการแล้ว')]).toEqual([true, false, true])
})

test('PRD-03/S24 what is wrong stands at its field, also in the part that is folded, and nothing typed is lost', async () => {
  await openChange()
  await type('ชื่อไทย', 'สมมติ')
  replies = [refused(422, 'invalid', 'ข้อมูลยังไม่ถูกต้อง', [{ field: 'details.tradeName', message: 'ผิด 1' }, { field: 'details.registrationNo', message: 'ผิด 2' }, { field: 'details.ingredients.0.strength', message: 'ผิด 3' }, { field: 'details.ingredients.0.code', message: 'ผิด 4' }, { field: 'details.ingredientsKnown', message: 'ผิด 5' }, { field: 'details.newer', message: 'ผิด 6' }])]
  await push(save)
  expect([errorAt('ชื่ออังกฤษ'), errorAt('เลขทะเบียน'), errorAt('ความแรง'), find<HTMLDetailsElement>('form details').open]).toEqual(['ผิด 1', 'ผิด 2', 'ผิด 3', true])
  for (const message of ['ผิด 4', 'ผิด 5', 'ผิด 6']) expect(text()).toContain(message)
  expect([field('ชื่อไทย').value, document.activeElement]).toEqual(['สมมติ', field('ชื่ออังกฤษ')])
  replies = [refused(409, 'unit_in_use', 'แก้ชื่อหน่วยไม่ได้')]
  await push(save)
  expect([errorAt('หน่วยฐาน'), errorAt('ชื่ออังกฤษ')]).toEqual(['แก้ชื่อหน่วยไม่ได้', undefined])
})

test.each<[string, Partial<Product>, string]>([
  ['checked', {}, mustConfirm],
  ['not checked, but sold', { checkedAt: null, checkedBy: null }, 'บันทึกแล้วต้องให้เภสัชกรยืนยัน'],
])('PRD-03/S25 it says before saving what stops the sale of a drug: %s', async (_, rest, title) => {
  await openChange(rest)
  const stops = () => [text().includes(title), text().includes('ระหว่างนั้นทุกสาขาขายไม่ได้จนกว่า'), text().includes('แก้กลับทีหลังไม่พอ')]
  expect(stops()).toEqual([false, false, false])
  for (const [label, value, old] of [['ความแรง', '6', '5'], ['ข้อความความแรงบนกล่อง', '6 made up', ''], ['หน่วยฐาน', 'แคปซูล', 'เม็ด'], ['ประเภทตามกฎหมาย', '', 'made-up-class'], ['ชนิด', 'other', 'drug']] as const) {
    await type(label, value)
    expect([label, ...stops()]).toEqual([label, true, true, true])
    await type(label, old)
    expect([label, ...stops()]).toEqual([label, false, false, false])
  }
  await pick('รู้ไม่ครบ')
  expect(stops()).toEqual([true, true, true])
  expect(sent).toEqual([])
})

const uncheckedAgain = 'บันทึกแล้วจะกลับไปขึ้นว่า “ยังไม่ตรวจ”'

test('PRD-03/S25 another field does not stop the sale, but it is not checked any more', async () => {
  await openChange()
  await type('ผู้ผลิต', 'โรงงานสมมติ')
  expect(text()).not.toContain(uncheckedAgain)
  for (const [label, value, old] of [['ชื่ออังกฤษ', 'Sommut 2', 'Sommut'], ['ชื่อไทย', 'สมมติ', ''], ['ชื่อสามัญ', 'made up', ''], ['เลขทะเบียน', '1A 0/00', ''], ['รูปแบบยา', '', 'made-up-form'], ['ทางให้ยา', 'oral', '']] as const) {
    await type(label, value)
    expect([label, text().includes(uncheckedAgain), text().includes('การแก้นี้ไม่ทำให้หยุดขาย'), text().includes('ขายไม่ได้จนกว่า')]).toEqual([label, true, true, false])
    await type(label, old)
    expect([label, text().includes(uncheckedAgain)]).toEqual([label, false])
  }
})

test('PRD-03/S25 one that is not checked and can be sold stays so with another name', async () => {
  await openChange({ checkedAt: null, checkedBy: null })
  await type('ชื่ออังกฤษ', 'Sommut 2')
  expect([text().includes(uncheckedAgain), text().includes(mustConfirm), text().includes('ขายไม่ได้จนกว่า')]).toEqual([false, false, false])
})

test('PRD-03/S25 of what is no drug it says that a name or number of a drug still stops the sale', async () => {
  await openChange({}, { kind: 'food', legalClass: null })
  await type('ชนิด', 'cosmetic')
  expect([text().includes(uncheckedAgain), text().includes('เว้นแต่ชื่อหรือเลขทะเบียนตรงกับยา')]).toEqual([true, true])
  await type('ชนิด', 'drug')
  expect([text().includes(uncheckedAgain), text().includes(mustConfirm)]).toEqual([false, true])
})

test('PRD-03/S25 with another name something that had the name of a drug may be sold again', async () => {
  const [stays, depends] = ['สินค้านี้ขายไม่ได้จนกว่าเภสัชกรจะยืนยัน', 'ถ้าชื่อหรือเลขทะเบียนตรงกับยา จะขายไม่ได้จนกว่าเภสัชกรจะยืนยัน']
  const says = () => [text().includes(stays), text().includes(depends)]
  const like = { checkedAt: null, checkedBy: null, needsPharmacist: true, canSell: false }
  await openChange({ ...like, cannotSellBecause: ['named_like_drug'] }, { kind: 'food', legalClass: null })
  expect(says()).toEqual([true, false])
  await type('ชื่ออังกฤษ', 'Sommut 2')
  expect(says()).toEqual([false, true])
  await type('ชนิด', 'drug')
  expect([says()[1], text().includes('เภสัชกรยืนยัน')]).toEqual([false, true])
  await push(leave)
  await push('ทิ้งที่พิมพ์ไว้')
  await push('ปิด')
  await begin()
  await type('ชื่ออังกฤษ', 'Sommut 3')
  await type('ชนิด', 'food')
  expect(says()).toEqual([false, true])
})

test('PRD-03/S25 what was a drug waits for a pharmacist with any name', async () => {
  await openChange({ checkedAt: null, checkedBy: null, needsPharmacist: true, canSell: false, cannotSellBecause: ['named_like_drug', 'not_confirmed'] }, { kind: 'food', legalClass: null })
  await type('ชื่ออังกฤษ', 'Sommut 2')
  expect(text()).toContain('สินค้านี้ขายไม่ได้จนกว่าเภสัชกรจะยืนยัน')
})

test('PRD-03/S26 a pharmacist sees the condition of the registration before saving confirms it', async () => {
  await openChange({ conditionText: 'เงื่อนไขสมมติ' }, { legalClass: 'dangerous' }, true)
  await type('ความแรง', '6')
  expect([...document.querySelectorAll('form p')].map((each) => each.textContent)).toContain('เงื่อนไขของทะเบียน: เงื่อนไขสมมติ')
})

test('PRD-03/S25 a drug that nobody confirmed says that it cannot be sold yet', async () => {
  await openChange({ checkedAt: null, checkedBy: null, needsPharmacist: true, canSell: false, cannotSellBecause: ['not_confirmed'] })
  expect([text().includes(mustConfirm), text().includes('ยาตัวนี้ขายไม่ได้จนกว่าเภสัชกรจะยืนยัน')]).toEqual([false, true])
})

test('PRD-03/S25 a drug that nobody confirmed still waits for a pharmacist without its kind', async () => {
  await openChange({ checkedAt: null, checkedBy: null, needsPharmacist: true, canSell: false, cannotSellBecause: ['not_confirmed'] })
  await type('ชนิด', '')
  expect(text()).toContain('สินค้านี้ขายไม่ได้จนกว่าจะระบุชนิดและเภสัชกรยืนยัน')
  await push(leave)
  await push('ทิ้งที่พิมพ์ไว้')
  await push('ปิด')
  await begin()
  expect([text().includes('ขายไม่ได้จนกว่าจะระบุชนิด'), text().includes('และเภสัชกรยืนยัน')]).toEqual([true, false])
})

test('PRD-03/S26 who may not classify drugs confirms nothing by saving', async () => {
  await openChange({ checkedAt: null, checkedBy: null, needsPharmacist: true })
  await type('ผู้ผลิต', 'โรงงานสมมติ')
  expect(text()).not.toContain('ถือว่าคุณยืนยัน')
  await push(save)
  expect(sent.map(({ body }) => body.confirm)).toEqual([false])
})

const confirming = 'บันทึกแล้วถือว่าคุณยืนยันข้อมูลสินค้านี้ทั้งหมด ยกเว้นผู้ผลิต'

test('PRD-03/S26 a pharmacist who saves confirms, and sees what before that', async () => {
  await openChange({}, { legalClass: 'dangerous' }, true)
  // Nothing to confirm: somebody did, and nothing is changed.
  expect(text()).not.toContain('ถือว่าคุณยืนยัน')
  await type('ความแรง', '6')
  const above = [...document.querySelectorAll('form p')].map((each) => each.textContent)
  expect([text().includes(confirming), text().includes(mustConfirm)]).toEqual([true, false])
  expect(above).toEqual(expect.arrayContaining(['ชนิด: ยา · ประเภทยา: ยาอันตราย', 'ตัวยา: ครบแล้ว, Made-up A 6 mg ต่อ 1 เม็ด', 'รวมช่องอื่นทุกช่อง และช่องที่พับอยู่ด้วย']))
  await push(save)
  expect(sent.map(({ body }) => body.confirm)).toEqual([true])
  expect([dialogs(), text().includes('ยังไม่ได้ยืนยัน'), text().includes('บันทึกแล้ว · ยืนยันแล้ว โดย สมมติ คนใหม่ เมื่อ 26 ธ.ค. 2569 21:05')]).toEqual([1, false, true])
})

test('PRD-03/S26 without a kind or a legal class a pharmacist saves without confirming, and it says why', async () => {
  await open(true, true)
  await begin()
  await type('ชื่ออังกฤษ', 'Sommut')
  expect(text()).toContain('ยังไม่ถือว่าคุณยืนยัน เพราะยังไม่ระบุชนิด')
  await type('ชนิด', 'drug')
  expect([text().includes('ยังไม่ถือว่าคุณยืนยัน เพราะยังไม่ระบุประเภทยา'), text().includes(confirming)]).toEqual([true, false])
  await push(add)
  expect(sent.map(({ body }) => body.confirm)).toEqual([false])
})

test('PRD-03/S26 what a pharmacist adds is sent as confirmed, and only the server says whether it is', async () => {
  await open(true, true)
  await begin()
  await type('ชื่ออังกฤษ', 'Sommut Food')
  await type('ชนิด', 'food')
  expect(text()).toContain(confirming)
  replies = [{ status: 201, body: { id: 1 } }]
  await push(add)
  // It cannot be loaded, and its name may be that of a drug.
  expect([sent[0]?.body.confirm, fact('ประเภทตามกฎหมาย'), text().includes('เพิ่มแล้ว'), text().includes('ยังไม่ทราบว่ายืนยันแล้วหรือไม่'), text().includes('ยืนยันแล้ว โดย')]).toEqual([true, 'ยังไม่ได้ยืนยันว่าไม่ใช่ยา', true, true, false])
})

test('PRD-03/S26 a pharmacist sees that it has the name of a drug, or was one, before saying that it is not', async () => {
  await openChange({ checkedAt: null, checkedBy: null, canSell: false, cannotSellBecause: ['named_like_drug'] }, { kind: 'food', legalClass: null }, true)
  const [likeDrug, mayBeLike, wasDrug] = ['ชื่อหรือเลขทะเบียนตรงกับยาในฐานกลาง', 'ถ้าชื่อหรือเลขทะเบียนตรงกับยา จะยังไม่ถือว่ายืนยัน', 'เคยเป็นยา']
  const said = () => [likeDrug, mayBeLike, wasDrug].filter((words) => text().includes(words))
  expect([text().includes('ชนิด: อาหารและเครื่องดื่ม · ประเภทยา: ไม่ใช่ยา'), said()]).toEqual([true, [likeDrug]])
  // Only the server knows about another name.
  await type('ชื่ออังกฤษ', 'Sommut 2')
  expect(said()).toEqual([mayBeLike])
  await type('ชื่ออังกฤษ', 'Sommut')
  await type('ชนิด', 'drug')
  expect(said()).toEqual([])
})

test('PRD-03/S26 a pharmacist sees that it was a drug, also when it is one until this is saved', async () => {
  await openChange({ checkedAt: null, checkedBy: null, canSell: false, cannotSellBecause: ['not_confirmed'] }, { kind: 'food', legalClass: null }, true)
  expect(text()).toContain('เคยเป็นยา แล้วเปลี่ยนเป็นชนิดอื่น')
  await push(leave)
  await push('ปิด')
  await openChange({}, {}, true)
  expect(text()).not.toContain('เคยเป็นยา')
  await type('ชนิด', 'food')
  expect(text()).toContain('เคยเป็นยา แล้วเปลี่ยนเป็นชนิดอื่น')
})

test('PRD-03/S26 a kind that this page does not know is not called "not a drug"', async () => {
  await openChange({ checkedAt: null, checkedBy: null }, { kind: 'newer', legalClass: null }, true)
  expect([text().includes('ชนิด: newer · ประเภทยา: ไม่ทราบ'), text().includes('ประเภทยา: ไม่ใช่ยา')]).toEqual([true, false])
})

test.each(['add', 'change'])('PRD-03/S35 after an %s that has the name of a drug it says that nothing is confirmed, and a second look confirms', async (how) => {
  if (how === 'add') {
    await open(true, true)
    await begin()
    await type('หน่วยฐาน', 'ซอง')
    await type('ชนิด', 'food')
  } else await openChange({}, { kind: 'food', legalClass: null }, true)
  await type('ชื่ออังกฤษ', 'Sommut Like')
  isLikeDrug = true
  await push(how === 'add' ? add : save)
  expect([sent.map(({ body }) => body.confirm), dialogs(), text().includes('ยืนยันแล้ว โดย')]).toEqual([[true], 1, false])
  expect([text().includes(how === 'add' ? 'เพิ่มแล้ว' : 'บันทึกแล้ว'), text().includes('ยังไม่ได้ยืนยัน เพราะชื่อหรือเลขทะเบียนตรงกับยา')]).toEqual([true, true])
  isLikeDrug = false
  await push('ยืนยันชนิดและประเภทยา')
  expect(text()).toContain('ชื่อหรือเลขทะเบียนตรงกับยาในฐานกลาง')
  await push('ยืนยันตามที่เห็น')
  expect([sent.length, text().includes('ยืนยันแล้ว โดย สมมติ คนใหม่'), text().includes('ยังไม่ได้ยืนยัน เพราะ')]).toEqual([2, true, false])
})

test('PRD-03/S26 a pharmacist who takes the class of a confirmed drug away sees that no shop can sell it', async () => {
  await openChange({}, {}, true)
  await type('ประเภทตามกฎหมาย', '')
  expect([text().includes('ยังไม่ถือว่าคุณยืนยัน เพราะยังไม่ระบุประเภทยา'), text().includes('ทุกสาขาขายไม่ได้จนกว่าจะระบุประเภทยาและเภสัชกรยืนยัน')]).toEqual([true, true])
})

test('PRD-03/S26 when the right to classify goes before the press, nothing is saved until it is pressed again', async () => {
  const show = await openChange({}, {}, true)
  await type('ความแรง', '6')
  await show(true, false)
  await push(save)
  expect([sent, text().includes('ยังไม่ได้บันทึก'), text().includes('สิทธิ์จัดประเภทยาของคุณถูกถอน'), field('ความแรง').value]).toEqual([[], true, true, '6'])
  await push(save)
  expect(sent.map(({ body }) => body.confirm)).toEqual([false])
})

test('PRD-03/S26 who gets the right back can confirm again without opening it anew', async () => {
  const show = await openChange({}, {}, true)
  await type('ความแรง', '6')
  replies = [refused(403, 'pharmacist_only', 'ยืนยันได้เฉพาะเภสัชกรที่มีเลขใบประกอบ')]
  await push(save)
  await show(true, false)
  await show(true, true)
  expect([text().includes(confirming), text().includes('จะไม่ถือว่าคุณยืนยัน')]).toEqual([true, false])
  await push(save)
  expect(sent.map(({ body }) => body.confirm)).toEqual([true, true])
})

test('PRD-03/S26 when the right to classify goes, nothing is confirmed, and it can be saved without that', async () => {
  const show = await openChange({}, {}, true)
  await type('ความแรง', '6')
  replies = [refused(403, 'pharmacist_only', 'ยืนยันได้เฉพาะเภสัชกรที่มีเลขใบประกอบ')]
  await push(save)
  expect([text().includes('ยืนยันได้เฉพาะเภสัชกรที่มีเลขใบประกอบ'), text().includes(confirming), text().includes(mustConfirm), field('ความแรง').value]).toEqual([true, false, true, '6'])
  await show(true, false)
  await push(save)
  expect(sent.map(({ body }) => body.confirm)).toEqual([true, false])
})

test.each([[null, 'Sommut ความแรงไม่ทราบ'], ['5 mg', 'Sommut 5 mg']])('PRD-01/S47 what is like the name says its strength: %s', async (strengthText, words) => {
  await open()
  await begin()
  await type('ชื่ออังกฤษ', 'Sommut')
  replies = ['no answer']
  await push(add)
  product = made({ tradeName: 'Sommut', strengthText }, { shop: null })
  await push('ค้นชื่อนี้ดูก่อน')
  expect([...document.querySelectorAll('[role=dialog] p')].map((each) => each.textContent).filter((each) => each.startsWith(words))).toHaveLength(1)
})

test.each<[string, Reply]>([['no answer', 'no answer'], ['500', refused(500, 'internal', 'ระบบผิดพลาด')], ['503', refused(503, 'busy', 'ระบบไม่ว่าง')]])('PRD-03/S27 after %s it may be there already, so it is looked for before it is added again', async (_, reply) => {
  await open()
  await begin()
  await type('ชื่ออังกฤษ', 'Sommut')
  replies = [reply]
  await push(add)
  expect([sent.length, text().includes('อาจเพิ่มไปแล้ว'), field('ชื่ออังกฤษ').value]).toEqual([1, true, 'Sommut'])
  await push(add)
  await press('Enter')
  expect(sent.length).toBe(1)
  product = made({}, { shop: null })
  asked = []
  await push('ค้นชื่อนี้ดูก่อน')
  expect(asked.filter((path) => path.includes('q=Sommut'))).toEqual(['/api/products?q=Sommut', '/api/products?q=Sommut&status=not_in_shop'])
  expect([sent.length, text().includes('พบชื่อที่ตรงหรือคล้าย 1 รายการ')]).toEqual([1, true])
  await push(add)
  expect(sent.length).toBe(2)
})

test('PRD-03/S27 after no answer, closing the form does not say that nothing was added', async () => {
  await open()
  await begin()
  await type('ชื่ออังกฤษ', 'Sommut')
  replies = ['no answer']
  await push(add)
  const asksToLeave = async () => {
    await push(leave)
    const all = [...document.querySelectorAll('[role=dialog]')].at(-1)?.textContent ?? ''
    await push('กลับไปแก้ต่อ')
    return [all.includes('ยังไม่ได้บันทึก'), all.includes('อาจเพิ่มไปแล้ว'), all.includes('ค้นชื่อนี้ดูก่อน')]
  }
  expect(await asksToLeave()).toEqual([false, true, true])
  product = made({}, { shop: null })
  await push('ค้นชื่อนี้ดูก่อน')
  expect(await asksToLeave()).toEqual([false, true, true])
  // The server has nothing with that name, so it was not added.
  product = undefined
  replies = ['no answer']
  await push(add)
  await push('ค้นชื่อนี้ดูก่อน')
  expect(await asksToLeave()).toEqual([true, false, false])
})

test('PRD-03/S27 a second press while it is sent does nothing', async () => {
  await open()
  await begin()
  await act(async () => { button(add).click(); button(add).click() })
  await settle()
  expect(sent).toHaveLength(1)
})

test('PRD-03/S28 what somebody else changed comes into the form, what was typed stays, and a person saves again', async () => {
  await openChange()
  await type('ชื่อไทย', 'ชื่อของฉัน')
  replies = [refused(409, 'changed', 'มีคนแก้ข้อมูลนี้ไปก่อน')]
  product = made({ nameTh: 'ชื่อของเขา', manufacturer: 'โรงงานใหม่' }, { version: 8 })
  await push(save)
  await push(save)
  expect(sent.length).toBe(1)
  await push('โหลดค่าตอนนี้')
  expect([field('ชื่อไทย').value, field('ผู้ผลิต').value, sent.length]).toEqual(['ชื่อของฉัน', 'โรงงานใหม่', 1])
  for (const line of ['ชื่อไทย ตอนนี้: ชื่อของเขา · ที่คุณพิมพ์: ชื่อของฉัน', 'ผู้ผลิต ตอนนี้: โรงงานใหม่']) expect(text()).toContain(line)
  await push(save)
  expect(sent[1]?.body).toEqual({ version: 8, confirm: false, details: { ...drug, nameTh: 'ชื่อของฉัน', manufacturer: 'โรงงานใหม่' } })
})

test('PRD-01/S124 another field is saved, and how much is in a bottle stays as it is now', async () => {
  await openChange({}, { bottleMl: 60 }, true)
  await type('ชื่อไทย', 'ชื่อของฉัน')
  expect(text()).toContain('มิลลิลิตรต่อขวด: 60 มล.')
  replies = [refused(409, 'changed', 'มีคนแก้ข้อมูลนี้ไปก่อน')]
  product = made({ bottleMl: 120 }, { version: 8 })
  await push(save)
  await push('โหลดค่าตอนนี้')
  expect(text()).toContain('มิลลิลิตรต่อขวด ตอนนี้: 120 มล.')
  await push(save)
  expect(sent.map(({ body }) => body.details.bottleMl)).toEqual([60, 120])
})

test.each([['dangerous', true], ['general', false]])('PRD-01/S124 another form of a drug of class %s: it says before saving that this may stop the sale', async (legalClass, mayStop) => {
  await openChange({}, { legalClass })
  await type('รูปแบบยา', '')
  expect([text().includes('ถ้ากฎหมายจำกัดจำนวนที่ขายของยานี้ จะขายไม่ได้จนกว่าเภสัชกรจะยืนยัน'), text().includes('การแก้นี้ไม่ทำให้หยุดขาย')]).toEqual([mayStop, !mayStop])
})

const hasBottle = () => labels().some((each) => each.startsWith(bottle))
const bottle = 'มิลลิลิตรต่อขวด'
test('PRD-01/S125 how much is in a bottle is asked of what is drunk from one, is never guessed, and goes only when somebody empties it', async () => {
  await openChange({}, { legalClass: 'dangerous', tradeName: 'Made-up Syrup 60 ml', strengthText: '15 mg/5 ml, 60 มล.' })
  expect([hasBottle(), find<HTMLDetailsElement>('form details').open]).toEqual([false, false])
  for (const [form, isAsked] of [['oral_liquid', true], ['tablet', false], ['oral_drops', true]] as const) {
    const option = document.createElement('option') // the server of this test knows no real form
    option.value = form
    field('รูปแบบยา').append(option)
    await type('รูปแบบยา', form)
    expect([form, hasBottle()]).toEqual([form, isAsked])
  }
  expect(field(bottle).value).toBe('')
  await type(bottle, '60')
  await type('รูปแบบยา', '')
  expect([field(bottle).value, text().includes('ถ้ากฎหมายจำกัดจำนวนที่ขายของยานี้'), text().includes('แต่จะกลับไปขึ้นว่า “ยังไม่ตรวจ”')]).toEqual(['60', true, true])
  await push(save)
  expect(sent.map(({ body }) => body.details.bottleMl)).toEqual([60])
})

test('PRD-01/S125 what is no whole number stays to be seen and is not sent as not known, and an empty field is', async () => {
  await openChange({}, { bottleMl: 60, dosageForm: 'made-up-form' })
  expect([field(bottle).value, find<HTMLDetailsElement>('form details').open]).toEqual(['60', true])
  const wrong = refused(422, 'invalid', 'ข้อมูลไม่ถูกต้อง', [{ field: 'details.bottleMl', message: 'ใส่จำนวนเต็ม 1 ถึง 5000 หรือเว้นว่างถ้าไม่ทราบ' }])
  for (const [typed, isSent] of [['60.5', 0], ['5001', 5001], ['-60', 0], ['หกสิบ', 0]] as const) {
    await type(bottle, typed)
    replies = [wrong]
    await push(save)
    expect([field(bottle).value, sent.at(-1)?.body.details.bottleMl, errorAt(bottle)]).toEqual([typed, isSent, 'ใส่จำนวนเต็ม 1 ถึง 5000 หรือเว้นว่างถ้าไม่ทราบ'])
  }
  await type(bottle, '')
  expect([hasBottle(), field(bottle).value]).toEqual([true, ''])
  await push(save)
  expect(sent.at(-1)?.body.details.bottleMl).toBe(null)
})

test.each<[string, Partial<ProductDetails>, string | undefined]>([
  ['a liquid', { dosageForm: 'oral_liquid' }, 'ไม่ทราบ'], ['drops', { dosageForm: 'oral_drops', bottleMl: 15 }, '15 มล.'], ['something that has it already', { dosageForm: 'tablet', bottleMl: 60 }, '60 มล.'], ['a tablet', { dosageForm: 'tablet' }, undefined],
])('PRD-01/S126 of %s the details say how much is in a bottle or that nobody knows, and so does the form before a pharmacist confirms by saving', async (_, details, ml) => {
  product = made({ ...details, legalClass: 'dangerous' }, { checkedAt: null })
  await open(true, true)
  await click(find('tbody button'))
  await settle()
  const shown = Object.fromEntries([...document.querySelectorAll('dt')].map((each) => [each.textContent, each.nextElementSibling?.textContent]))
  expect([shown.รูปแบบยา, shown[bottle]]).toEqual([{ oral_liquid: 'ยาน้ำกิน', oral_drops: 'ยาหยดกิน', tablet: 'ยาเม็ด' }[details.dosageForm!], ml])
  await push(change)
  expect([text().includes('บันทึกแล้วถือว่าคุณยืนยัน'), /มิลลิลิตรต่อขวด: (ไม่ทราบ|\d+ มล\.)/.exec(text())?.[1]]).toEqual([true, ml])
})

test('PRD-03/S28 after no answer it is loaded first, and says when it was saved after all', async () => {
  await openChange()
  await type('ชื่อไทย', 'สมมติ')
  replies = ['no answer']
  await push(save)
  await push(save)
  expect([sent.length, text().includes('ไม่ทราบว่าบันทึกแล้วหรือยัง')]).toEqual([1, true])
  product = made({ nameTh: 'สมมติ' }, { version: 4 })
  await push('โหลดค่าตอนนี้')
  expect([sent.length, text().includes('ค่าตอนนี้ตรงกับที่คุณพิมพ์แล้ว')]).toEqual([1, true])
})

test.each<[string, () => Promise<void>, () => Promise<void>, Partial<ProductDetails>, string]>([
  ['a name', () => type('ชื่อไทย', 'ชื่อใหม่'), () => type('ชื่อไทย', 'ชื่อเดิม'), { nameTh: 'ชื่อใหม่' }, 'ชื่อไทย ตอนนี้: ชื่อใหม่ · ที่คุณพิมพ์: ชื่อเดิม'],
  ['the ingredients', () => type('ความแรง', '10'), () => type('ความแรง', '5'), { ingredients: [{ ...one, strength: '10' }] }, 'ที่คุณพิมพ์: ครบแล้ว, Made-up A 5'],
])('PRD-03/S37 %s that is as before again after a lost answer is still what somebody typed', async (_, first, back, there, line) => {
  await openChange({}, { nameTh: 'ชื่อเดิม' })
  await first()
  replies = ['no answer']
  await push(save)
  await back()
  product = made({ nameTh: 'ชื่อเดิม', manufacturer: 'โรงงานใหม่', ...there }, { version: 4 })
  await push('โหลดค่าตอนนี้')
  expect(text()).toContain(line)
  expect(text()).not.toContain('ไม่ต้องบันทึกอีก')
  await push(save)
  expect(sent[1]?.body).toEqual({ version: 4, confirm: false, details: { ...drug, nameTh: 'ชื่อเดิม', manufacturer: 'โรงงานใหม่' } })
})

test('PRD-03/S37 it does not go on saying that nothing differs after the next letter, but what somebody else changed stays', async () => {
  await openChange()
  await type('ชื่อไทย', 'สมมติ')
  replies = ['no answer']
  await push(save)
  product = made({ nameTh: 'สมมติ', manufacturer: 'โรงงานใหม่' }, { version: 4 })
  await push('โหลดค่าตอนนี้')
  expect(text()).toContain('ไม่ต้องบันทึกอีก')
  field('ชื่อไทย').focus()
  await type('ชื่อไทย', 'สมมติ ใหม่')
  expect(text()).not.toContain('ไม่ต้องบันทึกอีก')
  expect(text()).toContain('ผู้ผลิต ตอนนี้: โรงงานใหม่')
  expect(document.activeElement).toBe(field('ชื่อไทย'))
})

test.each<[string, string, string]>([['is there', 'ชื่อที่ส่ง', 'ชื่อที่ส่ง'], ['is not there, and is changed back', 'ชื่อเดิม', 'ชื่อเดิม']])('PRD-03/S38 after a look at what was sent and %s, a later change by somebody else is not overwritten', async (_, there, typed) => {
  await openChange({}, { nameTh: 'ชื่อเดิม' })
  await type('ชื่อไทย', 'ชื่อที่ส่ง')
  replies = ['no answer', refused(409, 'changed', 'มีคนแก้ข้อมูลนี้ไปก่อน')]
  await push(save)
  if (typed !== 'ชื่อที่ส่ง') await type('ชื่อไทย', typed)
  product = made({ nameTh: there }, { version: 4 })
  await push('โหลดค่าตอนนี้')
  await type('ผู้ผลิต', 'โรงงานของฉัน')
  product = made({ nameTh: 'ชื่อของเขา' }, { version: 5 })
  await push(save)
  await push('โหลดค่าตอนนี้')
  expect([field('ชื่อไทย').value, field('ผู้ผลิต').value]).toEqual(['ชื่อของเขา', 'โรงงานของฉัน'])
  await push(save)
  expect(sent[2]?.body).toEqual({ version: 5, confirm: false, details: { ...drug, nameTh: 'ชื่อของเขา', manufacturer: 'โรงงานของฉัน' } })
})

test.each<[string, string, string, Partial<ProductDetails>, string]>([
  ['a name', 'ชื่อไทย', 'ชื่อเดิม', { nameTh: 'ชื่อของเขา' }, 'ชื่อของเขา'], ['the ingredients', 'ความแรง', '5', { ingredients: [{ ...one, strength: '10' }] }, '10'],
])('PRD-03/S39 %s that was changed back before anything was sent is what somebody else made of it', async (_, label, old, theirs, value) => {
  await openChange({}, { nameTh: 'ชื่อเดิม' })
  await type(label, '6')
  await type(label, old)
  replies = [refused(409, 'changed', 'มีคนแก้ข้อมูลนี้ไปก่อน')]
  product = made({ nameTh: 'ชื่อเดิม', ...theirs }, { version: 4 })
  await push(save)
  await push('โหลดค่าตอนนี้')
  expect(field(label).value).toBe(value)
  // Nothing that was typed is there.
  expect(text()).not.toContain('ไม่ต้องบันทึกอีก')
})

test('PRD-03/S29 it asks before what was typed is thrown away', async () => {
  await openChange()
  await push(leave)
  expect(dialogs()).toBe(1)
  await push(change)
  await type('ชื่อไทย', 'สมมติ')
  field('ชื่อไทย').focus()
  await press('Escape')
  await settle()
  expect([dialogs(), text().includes('ทิ้งที่พิมพ์ไว้')]).toEqual([3, true])
  await push('กลับไปแก้ต่อ')
  expect([dialogs(), field('ชื่อไทย').value]).toEqual([2, 'สมมติ'])
  await push(leave)
  await push('ทิ้งที่พิมพ์ไว้')
  expect([dialogs(), sent]).toEqual([1, []])
})

test('PRD-03/S30 who may add opens what they added, and others have no button', async () => {
  await open()
  await begin()
  await type('ชื่ออังกฤษ', 'Sommut')
  await push(add)
  expect([dialogs(), text().includes('เพิ่มแล้ว'), names().includes('เปิดขายในสาขานี้')]).toEqual([1, true, true])
})

test('PRD-03/S30 without the right there is no button to add or change', async () => {
  product = made()
  await open(false)
  await click(find('tbody button'))
  await settle()
  expect(names().filter((each) => [add, change].includes(each))).toEqual([])
})

test('PRD-03/S30 when the right goes, what was typed stays to be seen and is not sent', async () => {
  const show = await open()
  await begin()
  await type('ชื่ออังกฤษ', 'Sommut')
  await show(false)
  await push(add)
  expect([sent.length, text().includes('ยังไม่ได้บันทึก สิทธิ์'), field('ชื่ออังกฤษ').value]).toEqual([0, true, 'Sommut'])
})

test('PRD-03/S30 when the right goes while it is sent, it says what came of it', async () => {
  const show = await open()
  await begin()
  await type('ชื่ออังกฤษ', 'Sommut')
  let release: ((reply: Reply) => void) | undefined
  const held = () => { replies = [new Promise((done) => { release = done })] }
  const notSaved = 'ยังไม่ได้บันทึก สิทธิ์'
  held()
  await push(add)
  await show(false)
  expect([text().includes(notSaved), text().includes('รอคำตอบของที่ส่งไปแล้ว')]).toEqual([false, true])
  release?.('no answer')
  await settle()
  expect([text().includes(notSaved), text().includes('อาจเพิ่มไปแล้ว')]).toEqual([false, true])
  await show(true)
  await push('ค้นชื่อนี้ดูก่อน')
  held()
  await push(add)
  await show(false)
  release?.({ status: 201, body: { id: 1 } })
  await settle()
  expect([dialogs(), text().includes(notSaved), text().includes('เพิ่มแล้ว')]).toEqual([1, false, true])
})

test('PRD-03/S30 when the server says that the right is gone, nothing was saved and what was typed stays', async () => {
  await openChange()
  await type('ชื่อไทย', 'สมมติ')
  replies = [refused(403, 'forbidden', 'ไม่มีสิทธิ์ทำงานนี้')]
  await push(save)
  expect([sent.length, text().includes('ยังไม่ได้บันทึก'), text().includes('ไม่มีสิทธิ์ทำงานนี้'), field('ชื่อไทย').value]).toEqual([1, true, true, 'สมมติ'])
})

const fact = (name: string) => [...document.querySelectorAll('dt')].find((each) => each.textContent === name)?.nextElementSibling?.textContent

test('PRD-03/S30 what was just added is not called "not a drug" while the server has not said so', async () => {
  await open()
  await begin()
  await type('ชื่ออังกฤษ', 'Sommut Food')
  await type('ชนิด', 'food')
  await type('หน่วยฐาน', 'ซอง')
  // It was added, but nothing about it can be loaded.
  replies = [{ status: 201, body: { id: 1 } }]
  await push('เพิ่มสินค้า')
  expect([text().includes('โหลดรายละเอียดไม่ได้'), fact('ชนิด'), fact('ประเภทตามกฎหมาย')]).toEqual([true, 'อาหารและเครื่องดื่ม', 'ยังไม่ได้ยืนยันว่าไม่ใช่ยา'])
})

test('PRD-03/S21 what was saved but cannot be loaded again does not keep the old confirmation', async () => {
  product = made()
  await open()
  await click(find('tbody button'))
  await settle()
  expect([text().includes('ไม่ทราบว่าตอนนี้ขายได้หรือไม่'), fact('การยืนยันของเภสัชกร')]).toEqual([false, 'ยืนยันเมื่อ 24 ธ.ค. 2569 14:05 โดย สมมติ เภสัช'])
  await push('แก้ข้อมูลสินค้า')
  await type('ชื่ออังกฤษ', 'Sommut 2')
  product = undefined
  replies = [{ status: 204 }]
  await push('บันทึก')
  expect([dialogs(), text().includes('ไม่ทราบว่าตอนนี้ขายได้หรือไม่'), fact('การยืนยันของเภสัชกร')]).toEqual([1, true, 'ไม่ทราบ'])
  product = made({ tradeName: 'Sommut 2' }, { version: 4, checkedAt: null, checkedBy: null, needsPharmacist: true, canSell: false, cannotSellBecause: ['not_confirmed'] })
  await push('โหลดค่าตอนนี้')
  expect([text().includes('ไม่ทราบว่าตอนนี้ขายได้หรือไม่'), fact('การยืนยันของเภสัชกร')]).toEqual([false, 'ยังไม่ยืนยัน ต้องให้เภสัชกรดู'])
})

test('PRD-04/S18 saving confirms the units too, so they are seen above the button', async () => {
  await openChange({}, {}, true)
  await type('ชื่อไทย', 'สมมติ')
  expect(text()).toContain('หน่วย: เม็ด (หน่วยฐาน), กล่อง = 100 เม็ดตัวยา: ')
  await push(save)
  expect(sent[0]?.body.confirm).toBe(true)
})

test('PRD-04/S18 without the units it is saved, but not as confirmed', async () => {
  hasUnits = false
  await openChange({}, {}, true)
  await type('ชื่อไทย', 'สมมติ')
  expect(text()).toContain('ยังไม่ถือว่าคุณยืนยัน เพราะไม่ทราบหน่วยและตัวคูณ')
  await push(save)
  expect(sent[0]?.body.confirm).toBe(false)
})

test.each<[string, () => void, string | undefined]>([
  ['changed', () => { units = [units[0]!, { ...units[1]!, id: 3, factor: 1000 }] }, 'หน่วย เดิม: เม็ด (หน่วยฐาน), กล่อง = 100 เม็ด · ตอนนี้: เม็ด (หน่วยฐาน), กล่อง = 1,000 เม็ด'],
  ['not known', () => { hasUnits = false }, 'หน่วย เดิม: เม็ด (หน่วยฐาน), กล่อง = 100 เม็ด · ตอนนี้: ไม่ทราบ'],
  ['the same', () => {}, undefined],
])('PRD-04/S19 after somebody else saved, it says what the units were and are before a pharmacist confirms: %s', async (_, given, line) => {
  await openChange({}, {}, true)
  await type('ชื่อไทย', 'ชื่อของฉัน')
  replies = [refused(409, 'changed', 'มีคนแก้ข้อมูลนี้ไปก่อน')]
  product = made({}, { version: 8 })
  given()
  await push(save)
  await push('โหลดค่าตอนนี้')
  const said = [...document.querySelectorAll('form p')].map((each) => each.textContent).filter((each) => each.startsWith('หน่วย เดิม'))
  expect([said, sent.length]).toEqual([line ? [line] : [], 1])
  await push(save)
  expect(sent[1]?.body).toMatchObject({ version: 8, confirm: hasUnits })
})

const barcode = (id: number) => ({ id, barcode: `made-up ${id}`, canScan: false, confirmedAt: null, confirmedBy: null })
test.each([['a pharmacist', true], ['somebody else', false]])('PRD-04/S20 before the base unit gets another name, %s reads that every barcode has to be scanned again', async (_, mayClassify) => {
  units = [{ ...units[0]!, barcodes: [barcode(1)] }, { ...units[1]!, barcodes: [barcode(2)] }]
  await openChange({}, {}, mayClassify)
  await type('ชื่อไทย', 'สมมติ')
  expect(text()).not.toContain('ต้องยิงยืนยันใหม่')
  await type('หน่วยฐาน', 'แคปซูล')
  expect(text()).toContain('บาร์โค้ดทั้ง 2 เลขของสินค้านี้ต้องยิงยืนยันใหม่')
  await type('หน่วยฐาน', ' เม็ด ')
  expect(text()).not.toContain('ต้องยิงยืนยันใหม่')
})

test('PRD-04/S20 without barcodes there is nothing to scan again, and barcodes that are not known are not taken for none', async () => {
  await openChange()
  await type('หน่วยฐาน', 'แคปซูล')
  expect(text()).not.toContain('ต้องยิงยืนยันใหม่')
  await push(leave)
  await push('ทิ้งที่พิมพ์ไว้')
  hasUnits = false
  await push('ปิด')
  await click(find('tbody button'))
  await settle()
  await push(change)
  await type('หน่วยฐาน', 'แคปซูล')
  expect(text()).toContain('บาร์โค้ดทุกเลขของสินค้านี้ต้องยิงยืนยันใหม่')
})
