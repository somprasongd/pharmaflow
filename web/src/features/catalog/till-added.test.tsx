// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act } from 'react'
import { beforeEach, expect, test, vi } from 'vitest'
import type { LikeDrug, Product, TillAdd, TillProduct } from '@/api/api.gen.schemas'
import { choose, click, mount } from '@/ui/testing'
import { ProductsPage } from './products-page'

// Every name here is made up.
const add = (productId: number, rest: Partial<TillAdd> = {}): TillAdd => ({ productId, shop: 'สาขาสมมติ', device: 'เครื่องสมมติ 1', saidAt: '2026-12-30T17:05:00Z', saidBy: 'สมมติ หนึ่ง', name: `ของสมมติ ${productId}`, unit: 'ชิ้น', satang: 2550, barcode: '2000000000022', ...rest })
const product = (id: number, tradeName: string): Product => ({
  id, version: 3, canSell: true, cannotSellBecause: [], needsPharmacist: false, checkedAt: null, checkedBy: null, conditionText: null, classConflict: null, pictureId: null, pictureToCheck: false,
  fromTill: { saidAt: null, saidBy: null }, shop: { version: 1, storagePlace: null, reorderPoint: null, isQuick: false, suspendedBecause: null },
  details: { kind: 'other', legalClass: null, tradeName, nameTh: null, genericName: null, strengthText: null, dosageForm: null, bottleMl: null, route: null, isKit: false, ingredientsKnown: 'unknown', ingredients: [], manufacturer: null, registrationNo: null, baseUnit: 'ชิ้น' },
})
const products = [product(1, 'Made-up one'), product(2, 'Made-up two'), product(3, 'Made-up three')]
const row = ({ id, version, details }: Product) => ({ ...details, id, version, storagePlace: null, canSell: true, cannotSellBecause: [], isChecked: false, pictureId: null, pictureToCheck: false, price: { hasPrice: true, startsAt: null } })

const reply = (status: number, answer?: unknown) => new Response(answer === undefined ? null : JSON.stringify(answer), { status })

let said: Record<number, unknown>
let refusal: { status: number; body: unknown } | undefined
let confirmed: ((id: number) => void) | undefined
/** Of one of the base unit. Null: none was set. 'down': they cannot be loaded. */
let price: number | null | 'down'
/** Loading the second product waits for this. */
let hold: Promise<void> | undefined
/** So does the list. */
let holdList: Promise<void> | undefined
/** So do the prices. */
let holdPrices: Promise<void> | undefined
/** What still waits, and so is in the list. Undefined: it cannot be loaded. */
let waits: number[] | undefined
let lists: number
let sent: unknown[]
beforeEach(() => {
  said = { 1: { adds: [add(1)], lookedAt: null, lookedBy: null, toConfirm: '2000000000022' }, 2: { adds: [add(2, { saidAt: null, saidBy: null, barcode: null, device: 'เครื่องสมมติ 2' })], lookedAt: null, lookedBy: null } } satisfies Record<number, TillProduct>
  refusal = undefined
  confirmed = undefined
  sent = []
  price = 2700
  hold = holdList = holdPrices = undefined
  waits = [1, 2, 3]
  lists = 0
  vi.stubGlobal('fetch', async (path: string, { method, body }: RequestInit) => {
    const [, id, what] = /^\/api\/products\/(\d+)\/?([\w-]*)$/.exec(new URL(path, 'http://shop.test').pathname) ?? []
    if (method === 'POST') {
      sent.push([path, JSON.parse(`${body as string}`)])
      confirmed?.(Number(id))
      return refusal ? reply(refusal.status, refusal.body) : reply(204)
    }
    if (what === 'from-till') return said[Number(id)] === 'down' ? reply(500, { code: 'internal', message: 'ระบบขัดข้อง' }) : reply(200, said[Number(id)])
    if (what === 'prices') await holdPrices
    if (what === 'prices') return price === 'down' ? reply(500, { code: 'internal', message: 'ระบบขัดข้อง' }) : reply(200, { usesMember: true, usesQuantity: true, units: [{ id: 9, name: 'ชิ้น', factor: 1, isBase: true, version: 1, readAt: '2026-12-31T00:00:00Z', later: [],
      now: price === null ? [] : [{ id: 1, priceType: 'member', minQty: 1, priceSatang: 100, isTotal: false, startsAt: '2026-12-30T17:05:00Z', setAt: '2026-12-30T17:05:00Z', setBy: null }, { id: 2, priceType: 'retail', minQty: 1, priceSatang: price, isTotal: false, startsAt: '2026-12-30T17:05:00Z', setAt: '2026-12-30T17:05:00Z', setBy: null }] }] })
    if (id === '2') await hold
    if (!id) {
      lists += 1
      await holdList
      if (!waits) return reply(500, { code: 'internal', message: 'ระบบขัดข้อง' })
    }
    if (what === 'units') return reply(200, { version: 3, units: [] })
    return id ? reply(200, products.find((each) => `${each.id}` === id)) : reply(200, { products: products.filter((each) => waits?.includes(each.id)).map(row) })
  })
})

const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 40)) })
const dialog = () => [...document.querySelectorAll('[role=dialog]')].at(-1)
const part = () => [...document.querySelectorAll('section')].find((each) => each.querySelector('h3')?.textContent === 'เพิ่มจากหน้าขาย')
const button = (name: string) => [...document.querySelectorAll('button')].find((each) => each.textContent === name)
const push = async (name: string) => { await click(button(name) ?? expect.fail(`no button ${name}`)); await settle() }
const show = async (mayPrice = false, search?: string) => { await mount(<QueryClientProvider client={new QueryClient()}><ProductsPage title="รายการสินค้า" mayEdit mayClassify={false} mayPrice={mayPrice} search={search} /></QueryClientProvider>); await settle() }
async function open(name: string, mayPrice = false) {
  await show(mayPrice)
  await click([...document.querySelectorAll<HTMLElement>('tbody button')].find((each) => each.textContent.startsWith(name)) ?? document.body)
  await settle()
}
const facts = () => Object.fromEntries([...part()?.querySelectorAll('dt') ?? []].map((each) => [each.textContent, each.nextElementSibling?.textContent]))

test('POS-03/S60 the page says who added it, when in Thai time, where, and what the till sent', async () => {
  await open('Made-up one')
  expect(facts()).toEqual({
    'คนเพิ่ม ตามที่เครื่องบอก': 'สมมติ หนึ่ง', เพิ่มเมื่อ: '31 ธ.ค. 2569 00:05', เครื่องและสาขา: 'เครื่องสมมติ 1 · สาขาสมมติ',
    ชื่อที่ใส่ไว้: 'ของสมมติ 1', ราคาที่ใส่ไว้: '25.50 บาท ต่อ 1 ชิ้น', บาร์โค้ดที่ใส่ไว้: '2000000000022',
  })
})

test('POS-03/S60 what nobody knows is said, and never looks like nothing', async () => {
  await open('Made-up two')
  expect([facts()['คนเพิ่ม ตามที่เครื่องบอก'], facts()['เพิ่มเมื่อ'], facts()['บาร์โค้ดที่ใส่ไว้']]).toEqual(['ไม่ทราบ', 'ไม่ทราบ', 'ไม่มีเลขที่เก็บไว้ อาจไม่ได้ใส่หรือเลขใช้ไม่ได้'])
  await push('ข้อมูลถูกแล้ว')
  expect(sent).toEqual([['/api/products/2/from-till', { version: 3 }]])
})

test('POS-03/S61 the button says which barcode it confirms, sends just that, and goes when it is done', async () => {
  await open('Made-up one')
  expect(part()?.querySelector('ul')?.textContent).toContain('บาร์โค้ด 2000000000022 เป็นของ Made-up one 1 ชิ้น')
  confirmed = () => { said[1] = { adds: [add(1)], lookedAt: '2026-12-31T01:00:00Z', lookedBy: 'สมมติ สอง' } }
  await push('ข้อมูลถูกแล้ว')
  expect(sent).toEqual([['/api/products/1/from-till', { version: 3, barcode: '2000000000022' }]])
  expect(part()?.textContent).toContain('ยืนยันหรือแก้แล้วเมื่อ 31 ธ.ค. 2569 08:00 โดย สมมติ สอง')
  expect([button('ข้อมูลถูกแล้ว'), dialog()?.textContent.includes('ยืนยันแล้วว่าข้อมูลถูก')]).toEqual([undefined, true])
})

test('POS-03/S66 who comes second hears that somebody was first, and who', async () => {
  await open('Made-up one')
  refusal = { status: 409, body: { code: 'already_confirmed', message: 'มีคนยืนยันสินค้านี้ไปก่อนแล้ว' } }
  confirmed = () => { said[1] = { adds: [add(1)], lookedAt: '2026-12-31T01:00:00Z', lookedBy: 'สมมติ สอง' } }
  await push('ข้อมูลถูกแล้ว')
  expect(dialog()?.textContent).toContain('ยังไม่ได้บันทึก มีคนยืนยันสินค้านี้ไปก่อนแล้ว')
  expect([part()?.textContent.includes('โดย สมมติ สอง'), dialog()?.textContent.includes('ยืนยันแล้วว่าข้อมูลถูก')]).toEqual([true, false])
})

test('POS-03/S64 POS-03/S67 a barcode of another product and the other times it was added are told, and each can be opened', async () => {
  said[1] = { adds: [add(1), add(2, { device: 'เครื่องสมมติ 2', saidBy: 'สมมติ สอง', satang: 3000 })], lookedAt: null, lookedBy: null, barcodeAt: { productId: 2, tradeName: 'Made-up two', unit: 'ชิ้น' } } satisfies TillProduct
  await open('Made-up one')
  const text = part()?.textContent
  expect(text).toContain('บาร์โค้ดที่ใส่ไว้เป็นของ Made-up two หน่วย ชิ้น แล้ว')
  expect(text).toMatch(/อีก 1 ครั้ง.*สมมติ สอง.*เครื่องสมมติ 2.*30\.00 บาท/)
  expect(text).toContain('ให้ดูที่บิลที่รอคนตรวจ')
  expect(part()?.querySelector('ul.list-disc')?.textContent).not.toContain('บาร์โค้ด')
  await push('เปิดดู Made-up two')
  expect(dialog()?.querySelector('h2')?.textContent).toBe('Made-up two')
})

test('POS-03/S65 a product of another shop does not say who added it', async () => {
  said[1] = { adds: [], lookedAt: null, lookedBy: null } satisfies TillProduct
  await open('Made-up one')
  expect([facts(), part()?.textContent.includes('เพิ่มที่สาขาอื่น จึงไม่แสดงว่าใครเพิ่มและเมื่อไร')]).toEqual([{}, true])
})

test.each([['refused', 'down'], ['empty', {}], ['nothing', null], ['of another shape', { adds: 'x' }]])('POS-03/S64 an answer that is %s stops only its own part', async (_, bad) => {
  said[1] = bad
  await open('Made-up one')
  expect([part()?.textContent.includes('อ่านข้อมูลที่เครื่องขายส่งมาไม่ได้'), button('ข้อมูลถูกแล้ว'), button('แก้ข้อมูลสินค้า')?.getAttribute('aria-disabled')]).toEqual([true, undefined, null])
  said[1] = { adds: [add(1)], lookedAt: null, lookedBy: null }
  await push('ลองใหม่')
  expect(facts()['ชื่อที่ใส่ไว้']).toBe('ของสมมติ 1')
})

test('POS-03/S70 of another shop, no line says that it is not known who added it or who confirmed it', async () => {
  products[0] = { ...product(1, 'Made-up one'), fromTill: { saidAt: null, saidBy: null, isElsewhere: true } }
  said[1] = { adds: [], lookedAt: '2026-12-31T01:00:00Z', lookedBy: null, likeDrugs: [] } satisfies TillProduct
  await open('Made-up one')
  const line = [...dialog()?.querySelectorAll('dt') ?? []].find((each) => each.textContent === 'เพิ่มจากหน้าขาย')?.nextElementSibling
  expect([line?.textContent, part()?.textContent.includes('โดย คนของสาขาอื่น'), part()?.textContent.includes('ไม่ทราบ')]).toEqual(['เพิ่มที่สาขาอื่น', true, false])
  products[0] = product(1, 'Made-up one')
})

test.each([
  ['shown', true, 2700, 'ราคาปลีก 27.00 บาท ต่อ 1 ชิ้น ถูกแล้ว', { priceSatang: 2700 }, 'ยืนยันแล้วว่าข้อมูลถูก'],
  ['of somebody without the right', false, 2700, 'ไม่รวมราคาขาย เพราะคุณไม่มีสิทธิ์แก้ราคาขาย ราคายังไม่ได้ดู', {}, 'ยืนยันแล้วว่าข้อมูลถูก ราคายังไม่ได้ดู'],
  ['that cannot be loaded', true, 'down', 'ไม่รวมราคาขาย เพราะโหลดราคาไม่ได้ ราคายังไม่ได้ดู', {}, 'ยืนยันแล้วว่าข้อมูลถูก ราคายังไม่ได้ดู'],
  ['that nobody set', true, null, 'ไม่รวมราคาขาย เพราะยังไม่ได้ตั้งราคาปลีก ราคายังไม่ได้ดู', {}, 'ยืนยันแล้วว่าข้อมูลถูก ราคายังไม่ได้ดู'],
] as const)('POS-03/S71 a price %s: only what this person sees is said and sent', async (_, mayPrice, now, words, goes, done) => {
  price = now
  await open('Made-up one', mayPrice)
  expect([part()?.textContent.includes(words), part()?.textContent.includes('ราคายังไม่ได้ดู')]).toEqual([true, !('priceSatang' in goes)])
  await push('ข้อมูลถูกแล้ว')
  expect(sent).toEqual([['/api/products/1/from-till', { version: 3, barcode: '2000000000022', ...goes }]])
  expect([...dialog()?.querySelectorAll('[role=status]') ?? []].map((each) => each.textContent)).toContain(done)
})

test('POS-03/S69 POS-03/S71 when only the barcode is left, nothing else is said or sent', async () => {
  said[1] = { adds: [add(1)], lookedAt: '2026-12-31T01:00:00Z', lookedBy: 'สมมติ สอง', toConfirm: '2000000000022' } satisfies TillProduct
  await open('Made-up one', true)
  expect(part()?.textContent).not.toMatch(/ราคาปลีก|ราคายังไม่ได้ดู|ชื่อและหน่วย/)
  await push('ข้อมูลถูกแล้ว')
  expect(sent).toEqual([['/api/products/1/from-till', { version: 3, barcode: '2000000000022', barcodeOnly: true }]])
  expect(dialog()?.textContent).toContain('ยืนยันบาร์โค้ดแล้ว')
})

test('POS-03/S72 another product that comes late does not take away what somebody types', async () => {
  said[1] = { adds: [add(1), add(2)], lookedAt: null, lookedBy: null } satisfies TillProduct
  let come: (() => void) | undefined
  hold = new Promise((done) => { come = done })
  await open('Made-up one')
  await push('เปิดดู ของสมมติ 2')
  expect(part()?.textContent).toContain('กำลังเปิด…')
  await push('แก้ข้อมูลสินค้า')
  const name = [...dialog()?.querySelectorAll('input') ?? []].find((each) => each.value === 'Made-up one') ?? expect.fail('no form')
  await choose(name, 'Made-up typed')
  come?.()
  await settle()
  expect([name.isConnected, name.value]).toEqual([true, 'Made-up typed'])
  expect(part()?.textContent).toContain('ไม่ได้เปิดให้ เพราะคุณกดอย่างอื่นก่อน')
})

test('POS-03/S72 it says when there are more, and that it waits only when its own barcode does', async () => {
  said[1] = { adds: [add(1), add(2)], hasMore: true, lookedAt: '2026-12-31T01:00:00Z', lookedBy: null, mustScan: true } satisfies TillProduct
  await open('Made-up one')
  expect(part()?.textContent).toMatch(/อีกอย่างน้อย 1 ครั้ง.*มีมากกว่านี้.*ระหว่างนี้ยังเป็นงานค้าง/)
  await click(button('ปิด') ?? document.body)
  await settle()
  said[1] = { adds: [add(1)], lookedAt: '2026-12-31T01:00:00Z', lookedBy: null } satisfies TillProduct
  await open('Made-up one')
  expect(part()?.textContent).not.toMatch(/ยังเป็นงานค้าง|มีมากกว่านี้|อย่างน้อย/)
})

test('POS-03/S72 the list is loaded again when another product is opened after a price was sent', async () => {
  said[1] = { adds: [add(1), add(2)], lookedAt: null, lookedBy: null } satisfies TillProduct
  await open('Made-up one', true)
  await push('เลิกใช้')
  await push('เลิกใช้ราคานี้')
  const before = lists
  await push('เปิดดู ของสมมติ 2')
  expect([sent.length, dialog()?.querySelector('h2')?.textContent, lists]).toEqual([1, 'Made-up two', before + 1])
})

const likeTwo: LikeDrug = { name: 'Made-up two', ingredient: 'สมมติฟอร์มิน', strengthText: '500 mg', productId: 2, isTradeName: true }
test.each<[string, string, LikeDrug]>([
  ['63 a drug', 'ชื่อคล้ายยา Made-up two', likeTwo],
  ['73 an everyday word that is a trade name', 'มีคำที่ตรงกับชื่อการค้าของยา Made-up two', { ...likeTwo, isEveryday: true }],
  ['73 an everyday word that is in a drug of the shop', 'มีคำที่ตรงกับชื่อตัวยา สมมติฟอร์มิน', { ...likeTwo, isEveryday: true, isTradeName: false }],
  ['73 an everyday word that is an ingredient', 'มีคำที่ตรงกับชื่อตัวยา สมมติซี', { name: 'สมมติซี', isEveryday: true }],
])('POS-03/S%s is named, and it can still be confirmed', async (_, title, like) => {
  said[1] = { adds: [add(1)], lookedAt: null, lookedBy: null, likeDrugs: [like] } satisfies TillProduct
  await open('Made-up one')
  const text = part()?.textContent
  expect([text?.includes(title), text?.includes('ชื่อคล้ายยา'), text?.includes('คำสั้นหรือคำทั่วไปแบบนี้')]).toEqual([true, !like.isEveryday, !!like.isEveryday])
  expect(text).toContain(like.productId ? 'Made-up two · ตัวยา สมมติฟอร์มิน · ความแรง 500 mg · ยาของร้าน' : 'สมมติซี · จากข้อมูลกลาง')
  expect(text).toContain('แล้วเปลี่ยนชนิดก่อนยืนยัน')
  await push('ข้อมูลถูกแล้ว')
  expect(sent).toHaveLength(1)
})

test('POS-03/S63 a drug of the shop can be opened, and it says how many more there are', async () => {
  said[1] = { adds: [add(1)], lookedAt: null, lookedBy: null, likeDrugs: [likeTwo, ...[3, 4, 5, 6].map((productId) => ({ name: `Made-up ${productId}`, productId }))] } satisfies TillProduct
  await open('Made-up one')
  expect(part()?.textContent).toContain('Made-up 3 · ตัวยา ไม่ทราบ · ไม่ทราบว่าความแรงใด · ยาของร้าน')
  expect([part()?.textContent.includes('มีอีก 2 ตัว'), button('เปิดดู Made-up 5')]).toEqual([true, undefined])
  await push('เปิดดู Made-up two 500 mg')
  expect(dialog()?.querySelector('h2')?.textContent).toBe('Made-up two')
})

test.each([['not there', {}], ['of another shape', { likeDrugs: 'x' }], ['null', { likeDrugs: null }]])('POS-03/S74 names of drugs that are %s: it says that they were not compared, and the rest works', async (_, bad) => {
  said[1] = { adds: [add(1)], lookedAt: null, lookedBy: null, ...bad }
  await open('Made-up one')
  expect([part()?.textContent.includes('ยังเทียบชื่อยาไม่ได้'), facts()['ชื่อที่ใส่ไว้']]).toEqual([true, 'ของสมมติ 1'])
  await push('ข้อมูลถูกแล้ว')
  expect(sent).toHaveLength(1)
})

test('POS-03/S63 when it was confirmed it says nothing of confirming, and drugs of the central data have no buttons', async () => {
  const central = [1, 2, 3, 4].map((n) => ({ name: `Made-up central ${n}`, isTradeName: true }))
  said[1] = { adds: [add(1)], lookedAt: '2026-12-29T03:00:00Z', lookedBy: 'คนสมมติ', likeDrugs: central } satisfies TillProduct
  await open('Made-up one')
  const text = part()?.textContent
  expect([text?.includes('แล้วเปลี่ยนชนิด'), text?.includes('ก่อนยืนยัน'), text?.includes('มีอีก 1 ตัว'), text?.includes('ค้นชื่อยา')]).toEqual([true, false, true, false])
  expect([...part()?.querySelectorAll('div') ?? []].filter((box) => !box.textContent)).toEqual([])
})

test('POS-03/S63 POS-03/S121 a name like no drug says nothing of drugs, unless only its beginning was compared', async () => {
  said[1] = { adds: [add(1)], lookedAt: null, lookedBy: null, likeDrugs: [] } satisfies TillProduct
  await open('Made-up one')
  expect(part()?.textContent).not.toMatch(/คล้ายยา|ชื่อยา|ชื่อตัวยา/)
  await push('ปิด')
  said[1] = { adds: [add(1)], lookedAt: null, lookedBy: null, likeDrugs: [], isNameCut: true } satisfies TillProduct
  await open('Made-up one')
  expect(part()?.textContent).toContain('ชื่อยาวมาก เทียบชื่อยาได้เฉพาะช่วงแรก')
})

/** From the pending work, in the order that it has there. */
const queue = (first: number) => show(false, `?fromTill=true&ids=2&ids=3&ids=1&open=${first}`)
const title = () => dialog()?.querySelector('h2')?.textContent
const next = 'ตัวถัดไปในงานค้าง'

test('POS-03/S68 POS-03/S75 the pressed one is open at once, and the next follow in the order of the pending work up to the last', async () => {
  await queue(2)
  expect(title()).toBe('Made-up two')
  let come: (() => void) | undefined
  holdList = new Promise((done) => { come = done })
  await push(next)
  await push(next) // it is busy, so this begins nothing
  come?.()
  await settle()
  expect(title()).toBe('Made-up three')
  await push(next)
  expect([title(), button(next)]).toEqual(['Made-up one', undefined])
  await push('ปิด')
  expect(dialog()).toBeUndefined()
})

test('POS-03/S75 what somebody confirmed since is passed over, also after this one was', async () => {
  await queue(2)
  confirmed = () => { waits = [3, 1] }
  await push('ข้อมูลถูกแล้ว')
  waits = [1]
  await push(next)
  expect(title()).toBe('Made-up one')
})

test('POS-03/S75 when none waits any more, or nobody knows, this one stays and it is said', async () => {
  await queue(2)
  waits = undefined
  await push(next)
  expect([title(), dialog()?.textContent.includes('ไม่ทราบว่าตัวใดยังค้าง')]).toEqual(['Made-up two', true])
  waits = [2]
  await push(next)
  expect([title(), dialog()?.textContent.includes('ไม่มีตัวถัดไปที่ยังค้างแล้ว'), button(next), dialog()?.contains(document.activeElement)]).toEqual(['Made-up two', true, undefined, true])
  await push('ข้อมูลถูกแล้ว')
  expect([dialog()?.textContent.includes('ยืนยันแล้วว่าข้อมูลถูก'), dialog()?.textContent.includes('ไม่มีตัวถัดไป')]).toEqual([true, false])
})

test('POS-03/S75 the next one does not come over what somebody began to type', async () => {
  await queue(2)
  let come: (() => void) | undefined
  holdList = new Promise((done) => { come = done })
  await push(next)
  await push('แก้ข้อมูลสินค้า')
  const name = [...dialog()?.querySelectorAll('input') ?? []].find((each) => each.value === 'Made-up two') ?? expect.fail('no form')
  await choose(name, 'Made-up typed')
  come?.()
  await settle()
  expect([name.isConnected, name.value]).toEqual([true, 'Made-up typed'])
})

test('POS-03/S68 the pressed one does not wait any more: it is said, and nothing opens. Without the pending work there is no next', async () => {
  waits = [1]
  await queue(2)
  expect([dialog(), document.body.textContent.includes('สินค้าที่กดมาไม่ค้างแล้ว')]).toEqual([undefined, true])
  await open('Made-up one')
  expect([title(), button(next)]).toEqual(['Made-up one', undefined])
})

test('POS-03/S76 while the price is loaded for the first time it says so, and not that it could not be', async () => {
  let come: (() => void) | undefined
  holdPrices = new Promise((done) => { come = done })
  await open('Made-up one', true)
  expect([part()?.textContent.includes('กำลังโหลดราคา…'), part()?.textContent.includes('โหลดราคาไม่ได้'), button('ข้อมูลถูกแล้ว')?.getAttribute('aria-disabled')]).toEqual([true, false, 'true'])
  come?.()
  await settle()
  expect([part()?.textContent.includes('กำลังโหลดราคา…'), part()?.textContent.includes('ราคาปลีก 27.00 บาท')]).toEqual([false, true])
})

test('POS-03/S126 one that was merged says into which, opens that one, and has no button to change it', async () => {
  const [one, main] = products as [Product, Product]
  one.mergedInto = { id: main.id, tradeName: 'Made-up two', strengthText: '5 mg' }
  try {
    await open('Made-up one')
    expect(dialog()?.textContent).toContain('รวมเข้ากับ Made-up two 5 mg แล้ว')
    expect([part(), button('แก้ข้อมูลสินค้า'), button('แก้ข้อมูลของสาขานี้'), button('ระงับขาย')]).toEqual([undefined, undefined, undefined, undefined])
    await push('เปิดดูตัวนั้น')
    expect([dialog()?.querySelector('h2')?.textContent, !!button('แก้ข้อมูลสินค้า')]).toEqual(['Made-up two', true])
  } finally {
    delete one.mergedInto
  }
})
