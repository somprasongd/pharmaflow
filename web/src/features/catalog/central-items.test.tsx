// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act } from 'react'
import { beforeEach, expect, test, vi } from 'vitest'
import type { CentralItem, CentralItemsCopy, CopyResult } from '@/api/api.gen.schemas'
import { choose, click, find, mount } from '@/ui/testing'
import { ProductsPage } from './products-page'

// Every item, unit and number here is made up.
type Reply = { status: number; body?: unknown } | 'no answer'
let items: CentralItem[]
let replies: Reply[]
let searchFails: boolean
let sent: CentralItemsCopy[]
let hold: Promise<void> | undefined

const made = (id: number, rest: Partial<CentralItem> = {}): CentralItem => ({
  id, kind: 'drug', tradeName: `Sommut ${id}`, nameTh: null, genericName: null, strengthText: '5 made', dosageForm: 'made-tablet', route: null, manufacturer: null, registrationNo: null,
  legalClass: 'dangerous', registeredClass: 'dangerous', labelClass: 'dangerous', classSources: 'agrees', conditionText: null, ingredientsKnown: 'complete', baseUnit: null, productId: null, ...rest,
})
const product = (id: number) => ({
  id, version: 1, canSell: false, cannotSellBecause: ['not_in_shop'], needsPharmacist: false, checkedAt: null, checkedBy: null, conditionText: null, classConflict: null, shop: null,
  details: { kind: 'drug', legalClass: 'dangerous', tradeName: 'Sommut of the shop', nameTh: null, genericName: null, strengthText: null, dosageForm: null, route: null, isKit: false, ingredientsKnown: 'unknown', ingredients: [], manufacturer: null, registrationNo: null, baseUnit: 'เม็ด' },
})
const noClass = { legalClass: null, registeredClass: null, labelClass: null, classSources: 'unknown' } as const
const refused = (status: number, code: string, message: string, fields?: object[]): Reply => ({ status, body: { code, message, fields } })

function answer(url: URL, body?: CentralItemsCopy): Reply {
  if (body) return { status: 200, body: { items: body.items.map(({ id }) => ({ id, result: 'added', productId: id + 100 })) } }
  if (url.pathname === '/api/central-items') {
    const q = url.searchParams.get('q') ?? ''
    return searchFails ? refused(503, 'busy', 'ระบบไม่ว่าง') : { status: 200, body: { items: items.filter(({ tradeName }) => tradeName.includes(q)) } }
  }
  if (url.pathname === '/api/product-choices') return { status: 200, body: { dosageForms: [{ code: 'made-tablet', nameTh: 'เม็ดสมมติ' }, { code: 'made-syrup', nameTh: 'น้ำสมมติ' }], routes: [], legalClasses: [], strengthUnits: [] } }
  const [, id] = /^\/api\/products\/(\d+)$/.exec(url.pathname) ?? []
  return id ? { status: 200, body: product(Number(id)) } : { status: 200, body: { products: [] } }
}

beforeEach(() => {
  items = [made(1), made(2, { dosageForm: 'made-syrup' }), made(3)]
  replies = []
  sent = []
  searchFails = false
  hold = undefined
  vi.stubGlobal('fetch', async (path: string, { method, body }: RequestInit) => {
    const typed = method === 'POST' ? JSON.parse(body as string) as CentralItemsCopy : undefined
    if (typed) { sent.push(typed); await hold }
    const reply = (typed && replies.shift()) ?? answer(new URL(path, 'http://shop.test'), typed)
    if (reply === 'no answer') throw new TypeError('Failed to fetch')
    return new Response(JSON.stringify(reply.body), { status: reply.status })
  })
})

const settle = (time = 30) => act(async () => { await new Promise((done) => setTimeout(done, time)) })
const text = () => document.body.textContent
const dialog = () => [...document.querySelectorAll('[role=dialog]')].at(-1)
const button = (name: string) => {
  const found = [...document.querySelectorAll('button')].findLast((each) => each.textContent.startsWith(name))
  if (!found) throw new Error(`no button ${name} in ${text()}`)
  return found
}
const push = async (name: string) => { button(name).focus(); await click(button(name)); await settle() }
const labelOf = (name: string) => [...document.querySelectorAll('label')].findLast((each) => each.textContent.startsWith(name))
const field = (name: string) => find<HTMLInputElement>(`[id="${labelOf(name)?.htmlFor}"]`)
/** At the input of the browser: in happy-dom a click on the box itself counts twice. */
const tick = async (name: string) => { await click(labelOf(name)?.querySelector('input') ?? document.body); await settle() }
const isTicked = (name: string) => labelOf(name)?.querySelector('[role=checkbox]')?.getAttribute('aria-checked')
const search = async (typed: string) => { await choose(field('ค้นในฐานกลาง'), typed); await settle(300); await settle() }
async function open(mayClassify = false) {
  const client = new QueryClient()
  const page = (classify: boolean) => <QueryClientProvider client={client}><ProductsPage title="รายการสินค้า" mayEdit mayClassify={classify} /></QueryClientProvider>
  const show = await mount(page(mayClassify))
  await settle()
  await push('เพิ่มสินค้า')
  return async (classify: boolean) => { await show(page(classify)); await settle() }
}
/** Opens it, takes these, and goes to the next step. */
async function take(ids: number[], mayClassify = false) {
  const show = await open(mayClassify)
  await search('Sommut')
  for (const id of ids) await tick(`Sommut ${id} `)
  await push('ต่อไป')
  return show
}
const unitOf = (id: number) => field(`หน่วยฐานของ Sommut ${id} `)
const copy = 'คัดลอก '
const said = () => [...(dialog()?.querySelectorAll('li') ?? [])].map((each) => each.textContent)
const says = (...lines: string[]) => lines.map((line) => text().includes(line))
const row = (id: number, result: CopyResult | 'something_new', productId: number | null) => ({ id, result, productId })

test('PRD-02/S25 what is not in the central data is typed instead, with what was searched for', async () => {
  await open()
  await search('Nothing made up')
  expect(text()).toContain('ไม่พบในฐานกลาง')
  await push('พิมพ์เอง “Nothing made up”')
  expect(field('ชื่ออังกฤษ').value).toBe('Nothing made up')
  // Nothing was typed in the form yet, so it does not ask.
  await push('ไม่บันทึก')
  await search('สมมติ')
  await push('พิมพ์เอง “สมมติ”')
  expect([field('ชื่ออังกฤษ').value, field('ชื่อไทย').value]).toEqual(['', 'สมมติ'])
  await push('ไม่บันทึก')
  searchFails = true
  await search('Other')
  expect([text().includes('ค้นฐานกลางไม่ได้'), text().includes('ไม่พบในฐานกลาง')]).toEqual([true, false])
  searchFails = false
  await push('ลองใหม่')
  expect(text()).toContain('ไม่พบในฐานกลาง')
})

test('PRD-02/S25 one that was typed is saved, and what was taken is still there with its unit', async () => {
  await take([1])
  await choose(unitOf(1), 'ซอง')
  await push('กลับไปเลือก')
  await push('พิมพ์เอง')
  await choose(field('ชื่ออังกฤษ'), 'Typed made up')
  await choose(field('หน่วยฐาน'), 'ชิ้น')
  replies = [{ status: 201, body: { id: 9 } }]
  await push('เพิ่มสินค้า')
  expect([text().includes('เพิ่มแล้ว สาขานี้ยังไม่ได้เปิดขาย'), dialog()?.textContent.includes('Sommut of the shop')]).toEqual([true, true])
  await push('ปิด')
  await push('ต่อไป เลือกไว้ 1')
  expect(unitOf(1).value).toBe('ซอง')
})

test('PRD-02/S26 what matters is seen before it is copied, and what the shop has opens instead', async () => {
  items = [made(1, { ...noClass, ingredientsKnown: 'partial', conditionText: 'เงื่อนไขสมมติ' }), made(2, { productId: 77 })]
  await open()
  await search('Sommut')
  const [first, second] = said()
  for (const words of ['Sommut 1 5 made', 'รูปแบบ: เม็ดสมมติ', 'ผู้ผลิต: ไม่ทราบ', 'ประเภทยา: ไม่ทราบ', 'รู้ตัวยาแค่ไหน: รู้ไม่ครบ จะตรวจคำเตือนได้ไม่ครบ', 'เงื่อนไขสมมติ']) expect(first).toContain(words)
  expect([second?.includes('มีเป็นสินค้าของร้านแล้ว'), labelOf('Sommut 2 '), text().includes('ยังไม่มีเภสัชกรตรวจ'), /ปลอดภัย|ถูกต้อง/.test(text())]).toEqual([true, undefined, true, false])
  await push('เปิดดูสินค้า')
  expect(dialog()?.textContent).toContain('Sommut of the shop')
})

test('PRD-08/S18 what opens from here has its prices too, for who may price', async () => {
  items = [made(2, { productId: 77 })]
  await mount(<QueryClientProvider client={new QueryClient()}><ProductsPage title="รายการสินค้า" mayEdit mayClassify={false} mayPrice /></QueryClientProvider>)
  await settle()
  await push('เพิ่มสินค้า')
  await search('Sommut')
  await push('เปิดดูสินค้า')
  expect(dialog()?.textContent).toContain('ราคาขายในสาขานี้')
})

test('PRD-02/S27 what was taken stays with another search, and leaving asks first', async () => {
  await open()
  await search('Sommut 1')
  await tick('Sommut 1 ')
  await search('Sommut 3')
  await tick('Sommut 3 ')
  await push('ต่อไป เลือกไว้ 2')
  await push('เอาออก Sommut 1')
  expect([text().includes('เลือกไว้ 1 รายการ'), document.activeElement === document.body]).toEqual([true, false])
  await push('กลับไปเลือก')
  expect(isTicked('Sommut 3 ')).toBe('true')
  await click(find('[role=dialog] [aria-label=ปิด]'))
  expect(text()).toContain('ที่เลือกไว้ 1 รายการจะหาย')
  await push('ทิ้งที่เลือกไว้')
  expect(document.querySelector('[role=dialog]')).toBeNull()
})

test('PRD-02/S27 no more than 50 at once, and it says why', async () => {
  items = Array.from({ length: 51 }, (_, at) => made(at + 1))
  await open()
  await search('Sommut')
  for (let id = 1; id <= 50; id++) await click(labelOf(`Sommut ${id} `)?.querySelector('input') ?? document.body)
  await settle()
  expect([text().includes('เลือกครบ 50 รายการแล้ว'), labelOf('Sommut 51 ')?.querySelector('[role=checkbox]')?.getAttribute('aria-disabled'), button('ต่อไป').textContent]).toEqual([true, 'true', 'ต่อไป เลือกไว้ 50'])
})

test('PRD-02/S28 a person says every unit, one by one or for many, and what was typed is not replaced', async () => {
  await take([1, 2, 3])
  expect([1, 2, 3].map((id) => unitOf(id).value)).toEqual(['', '', ''])
  await choose(unitOf(1), 'แคปซูล')
  await choose(field('ใส่หน่วยเดียวกันให้'), 'made-tablet')
  await choose(field('หน่วยที่จะใส่'), 'เม็ด')
  await push('ใส่ให้ 1 ตัว')
  expect([1, 2, 3].map((id) => unitOf(id).value)).toEqual(['แคปซูล', '', 'เม็ด'])
  await push(copy)
  expect([sent, document.activeElement === unitOf(2), unitOf(2).getAttribute('aria-invalid')]).toEqual([[], true, 'true'])
  await choose(unitOf(2), ' ขวด ')
  expect(unitOf(2).getAttribute('aria-invalid')).toBeNull()
  await push(copy)
  expect(sent).toEqual([{ items: [{ id: 1, baseUnit: 'แคปซูล' }, { id: 2, baseUnit: 'ขวด' }, { id: 3, baseUnit: 'เม็ด' }], sellHere: true, confirm: false }])
})

test('PRD-02/S28 a form whose units were all typed by hand says so, and no other is filled in its place', async () => {
  await take([1, 2, 3])
  await choose(field('ใส่หน่วยเดียวกันให้'), 'made-syrup')
  await choose(field('หน่วยที่จะใส่'), 'ขวด')
  await choose(unitOf(2), 'ขวด')
  const select = document.querySelector<HTMLSelectElement>(`[id="${labelOf('ใส่หน่วยเดียวกันให้')?.htmlFor}"]`)
  expect([select?.selectedOptions[0]?.textContent, button('ใส่ให้ ').textContent]).toEqual(['รูปแบบ น้ำสมมติ ใส่ครบแล้ว', 'ใส่ให้ 0 ตัว'])
})

test('PRD-02/S28 a unit of the central data is used, and one that the server refuses is said at its field', async () => {
  items = [made(1, { baseUnit: 'ซอง' }), made(2)]
  await take([1, 2])
  expect([labelOf('หน่วยฐานของ Sommut 1 '), text().includes('หน่วยฐาน: ซอง')]).toEqual([undefined, true])
  await choose(unitOf(2), 'ขวด')
  replies = [refused(422, 'invalid', 'ข้อมูลยังไม่ถูกต้อง', [{ field: 'items.1.baseUnit', message: 'หน่วยนี้ผิดสมมติ' }])]
  await push(copy)
  expect([sent[0]?.items[0], unitOf(2).getAttribute('aria-invalid'), text().includes('หน่วยนี้ผิดสมมติ')]).toEqual([{ id: 1, baseUnit: 'ซอง' }, 'true', true])
  await choose(unitOf(2), 'หลอด')
  expect([unitOf(2).getAttribute('aria-invalid'), text().includes('หน่วยนี้ผิดสมมติ')]).toEqual([null, false])
})

test('PRD-02/S29 before it is copied it says how many can be sold, why others wait, and what cannot be checked', async () => {
  items = [made(1), made(2, { ...noClass, ingredientsKnown: 'unknown' }), made(3, { conditionText: 'เงื่อนไขสมมติ', ingredientsKnown: 'partial' })]
  await take([1, 2, 3])
  expect(says(
    '1 ตัวขายได้ทันที พร้อมป้าย “ยังไม่ตรวจ”', '1 ตัวขายไม่ได้จนกว่าเภสัชกรจะยืนยัน: ฐานกลางไม่บอกประเภทยา', '1 ตัวขายไม่ได้จนกว่าเภสัชกรจะยืนยัน: ทะเบียนมีเงื่อนไข',
    '1 ตัวจะตรวจคำเตือนไม่ได้ เพราะไม่ทราบตัวยา', '1 ตัวจะตรวจคำเตือนได้ไม่ครบ เพราะรู้ตัวยาไม่ครบ',
  )).toEqual([true, true, true, true, true])
  expect(said().map((each) => /จะตรวจคำเตือน/.test(each))).toEqual([false, true, true])
  await tick('เปิดขายในสาขานี้')
  expect(says('1 ตัวขายได้เมื่อเปิดขายในสาขา', 'ขายได้ทันที')).toEqual([true, false])
})

test.each([[true], [false]])('PRD-02/S29 what is copied is never sent as confirmed, and who may confirm (%s) is told where', async (mayClassify) => {
  items = [made(1, { baseUnit: 'ซอง' })]
  await take([1], mayClassify)
  expect([labelOf('ยืนยัน'), text().includes('ลงชื่อ')]).toEqual([undefined, false])
  await push(copy)
  expect([sent.map(({ confirm }) => confirm), ...says('คุณยืนยันทีละตัวได้ที่รายละเอียดสินค้า', 'เลือก “เฉพาะที่ยังไม่ตรวจ”')]).toEqual([[false], mayClassify, mayClassify])
})

test('PRD-02/S29 the second press of a double click does not copy what nobody looked at', async () => {
  items = [made(1, { baseUnit: 'ซอง' })]
  await take([1])
  await act(async () => { button(copy).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 2 })) })
  await settle(650)
  expect(sent).toEqual([])
  await act(async () => { button(copy).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 })) })
  await settle()
  expect(sent.length).toBe(1)
})

test('PRD-02/S30 it says what came of each, sends once, and opens what is there', async () => {
  items = [1, 2, 3, 4].map((id) => made(id, { baseUnit: 'ซอง', ...(id === 1 && { ...noClass }) }))
  await take([1, 2, 3, 4])
  replies = [{ status: 200, body: { items: [row(1, 'added', 101), row(2, 'already_there', 102), row(3, 'discontinued', null), row(4, 'something_new', null)] } }]
  await act(async () => { button(copy).click(); button(copy).click() })
  await settle()
  expect([sent.length, document.activeElement?.textContent]).toEqual([1, 'เพิ่มแล้ว 1 · มีอยู่แล้ว 1 · ไม่ได้เพิ่ม 2'])
  for (const [at, words] of ['เพิ่มแล้ว · ต้องรอเภสัชกรยืนยัน', 'มีอยู่แล้ว ไม่ได้เปลี่ยนข้อมูลเดิม เปิดดูสถานะก่อน', 'ฐานกลางเลิกใช้รายการนี้แล้ว', 'เหตุผลที่หน้านี้ไม่รู้จัก'].entries()) expect(said()[at]).toContain(words)
  await push('เปิดดูสินค้า')
  expect(dialog()?.textContent).toContain('Sommut of the shop')
})

test.each<[string, Reply]>([['no answer', 'no answer'], ['500', refused(500, 'internal', 'ระบบผิดพลาด')]])('PRD-02/S30 after %s nobody knows, and only a person sends it again', async (_, reply) => {
  items = [made(1, { baseUnit: 'ซอง' })]
  await take([1])
  replies = [reply, { status: 200, body: { items: [{ id: 1, result: 'already_there', productId: 101 }] } }]
  await push(copy)
  await settle(300)
  expect([sent.length, text().includes('ไม่ทราบว่าคัดลอกแล้วหรือยัง'), text().includes('จะไม่ถูกเพิ่มซ้ำ'), text().includes('ยังไม่ได้คัดลอก')]).toEqual([1, true, true, false])
  await push(copy)
  expect([sent.length, text().includes('อาจเพิ่มไปตั้งแต่ครั้งก่อน')]).toEqual([2, true])
})

test('PRD-02/S30 refused after nobody knew, it still says that the first is not known', async () => {
  items = [made(1, { baseUnit: 'ซอง' })]
  await take([1])
  replies = ['no answer', refused(403, 'forbidden', 'ไม่มีสิทธิ์สมมติ')]
  await push(copy)
  await push(copy)
  expect(says('ครั้งนี้ยังไม่ได้คัดลอก', 'ไม่มีสิทธิ์สมมติ', 'ไม่ทราบผลของครั้งก่อน')).toEqual([true, true, true])
  await push('เอาออก')
  await click(find('[role=dialog] [aria-label=ปิด]'))
  expect(says('ไม่ทราบว่าคัดลอกแล้วหรือยัง', 'บางตัวอาจเพิ่มไปแล้ว ดูได้ในรายการสินค้า', '0 รายการจะหาย')).toEqual([true, true, false])
})

test('PRD-02/S31 what the two sources of the legal class say is seen before it is copied', async () => {
  items = [
    made(1, { baseUnit: 'ซอง', registeredClass: 'general', legalClass: 'special', labelClass: 'special', classSources: 'differs' }),
    made(2, { baseUnit: 'ซอง', registeredClass: null, classSources: 'only_label' }), made(3, { baseUnit: 'ซอง', labelClass: null, classSources: 'only_registration' }),
  ]
  await open()
  await search('Sommut')
  const differs = 'ทะเบียนยา: ไม่เข้าข่ายยาอันตรายหรือยาควบคุมพิเศษ · ฉลากร่าง: ยาควบคุมพิเศษ'
  const both = [differs, 'จะลงค่าที่เข้มกว่า: ยาควบคุมพิเศษ']
  for (const words of both) expect(said()[0]).toContain(words)
  expect(said()[1]).toContain('ประเภทยา: ยาอันตราย (รู้จากฉลากร่างอย่างเดียว ต้องรอเภสัชกรยืนยัน)')
  expect(said()[2]).not.toContain('ฉลากร่าง')
  for (const id of [1, 2, 3]) await tick(`Sommut ${id} `)
  await push('ต่อไป')
  for (const words of both) expect(said().join()).toContain(words)
  expect(says('2 ตัวขายได้ทันที', '1 ตัวขายไม่ได้จนกว่าเภสัชกรจะยืนยัน: รู้ประเภทยาจากฉลากร่างอย่างเดียว', 'ปลอดภัย', 'ถูกต้อง')).toEqual([true, true, false, false])
})

test('PRD-02/S32 a unit that looks like a package, or not like the form, is warned of and can still be copied', async () => {
  items = [made(1, { dosageForm: 'tablet_ec' }), made(2, { dosageForm: 'oral_liquid' }), made(3, { dosageForm: null }), made(4, { dosageForm: 'inhaler' })]
  await take([1, 2, 3, 4])
  await choose(unitOf(4), 'แคปซูล')
  const warned = () => said().slice(0, 3).map((each) => /ดูหน่วยอีกครั้ง/.test(each))
  expect([said()[0]?.includes('รูปแบบยา: tablet_ec'), text().includes('หน่วยเล็กที่สุดที่ขายหรือจ่าย')]).toEqual([true, true])
  for (const [unit, ...expected] of [['กล่อง', true, true, true], ['แผง', true, true, true], ['ขวด', true, false, false], ['ตลับ', true, false, false], ['ถุง', true, false, false], ['ชุด', true, false, false], [' Bottle', true, false, false], ['เม็ด', false, true, false]] as const) {
    for (const id of [1, 2, 3]) await choose(unitOf(id), '')
    await choose(field('หน่วยที่จะใส่'), unit)
    await push('ใส่ให้ 3 ตัว')
    expect([unit, warned(), text().includes(`${expected.filter(Boolean).length} รายการ ควรดูหน่วยฐานอีกครั้ง`)]).toEqual([unit, expected, true])
  }
  await push(copy)
  expect(sent[0]?.items.map(({ baseUnit }) => baseUnit)).toEqual(['เม็ด', 'เม็ด', 'เม็ด', 'แคปซูล'])
})

test.each([[false, 2, 5], [true, 0, 6]])('PRD-01/S130 whoever types the base unit hears before and after that it stops or may stop the sale, and a pharmacist (%s) that it is confirmed', async (isPharmacist, count, ready) => {
  items = [made(1), made(2, { ...noClass }), made(3, { legalClass: 'general' }), made(4, { baseUnit: 'ขวด' }), made(5, { kind: 'food', ...noClass }), made(6, { classSources: 'only_label' }), made(7), made(8, { ingredientsKnown: 'partial' })]
  await take([1, 2, 3, 4, 5, 6, 7, 8], isPharmacist)
  const words = 'ถ้ากฎหมายจำกัดจำนวนที่ขายของยานี้ จะขายไม่ได้จนกว่าเภสัชกรจะยืนยัน'
  expect(text().includes(`${count} ตัวใส่หน่วยฐานเอง ${words}`)).toBe(count > 0)
  expect(says(`${ready} ตัวขายได้ทันที`, '1 ตัวขายไม่ได้จนกว่าเภสัชกรจะยืนยัน: ใส่หน่วยฐานเอง', '3 ตัวใส่หน่วยฐานเอง คัดลอกแล้วถือว่าคุณยืนยันหน่วยฐานนั้น')).toEqual([true, !isPharmacist, isPharmacist])
  for (const id of [1, 2, 3, 5, 6, 7, 8]) await choose(unitOf(id), 'ขวด')
  await push(copy)
  expect(said().filter((each) => each.includes(words)).map((each) => each.slice(0, 8))).toEqual(count ? ['Sommut 1', 'Sommut 7'] : [])
  expect(said().at(-1)?.includes('ต้องรอเภสัชกรยืนยัน: ใส่หน่วยฐานเอง')).toBe(!isPharmacist)
})
