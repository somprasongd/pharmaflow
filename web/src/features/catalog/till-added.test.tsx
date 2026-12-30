// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act } from 'react'
import { beforeEach, expect, test, vi } from 'vitest'
import type { Product, TillAdd, TillProduct } from '@/api/api.gen.schemas'
import { click, mount } from '@/ui/testing'
import { ProductsPage } from './products-page'

// Every name here is made up.
const add = (productId: number, rest: Partial<TillAdd> = {}): TillAdd => ({ productId, shop: 'สาขาสมมติ', device: 'เครื่องสมมติ 1', saidAt: '2026-12-30T17:05:00Z', saidBy: 'สมมติ หนึ่ง', name: `ของสมมติ ${productId}`, unit: 'ชิ้น', satang: 2550, barcode: '2000000000022', ...rest })
const product = (id: number, tradeName: string): Product => ({
  id, version: 3, canSell: true, cannotSellBecause: [], needsPharmacist: false, checkedAt: null, checkedBy: null, conditionText: null, classConflict: null, pictureId: null, pictureToCheck: false,
  fromTill: { saidAt: null, saidBy: null }, shop: { version: 1, storagePlace: null, reorderPoint: null, isQuick: false, suspendedBecause: null },
  details: { kind: 'other', legalClass: null, tradeName, nameTh: null, genericName: null, strengthText: null, dosageForm: null, bottleMl: null, route: null, isKit: false, ingredientsKnown: 'unknown', ingredients: [], manufacturer: null, registrationNo: null, baseUnit: 'ชิ้น' },
})
const products = [product(1, 'Made-up one'), product(2, 'Made-up two')]
const row = ({ id, version, details }: Product) => ({ ...details, id, version, storagePlace: null, canSell: true, cannotSellBecause: [], isChecked: false, pictureId: null, pictureToCheck: false, price: { hasPrice: true, startsAt: null } })

const reply = (status: number, answer?: unknown) => new Response(answer === undefined ? null : JSON.stringify(answer), { status })

let said: Record<number, unknown>
let refusal: { status: number; body: unknown } | undefined
let confirmed: ((id: number) => void) | undefined
let sent: unknown[]
beforeEach(() => {
  said = { 1: { adds: [add(1)], lookedAt: null, lookedBy: null, toConfirm: '2000000000022' }, 2: { adds: [add(2, { saidAt: null, saidBy: null, barcode: null, device: 'เครื่องสมมติ 2' })], lookedAt: null, lookedBy: null } } satisfies Record<number, TillProduct>
  refusal = undefined
  confirmed = undefined
  sent = []
  vi.stubGlobal('fetch', async (path: string, { method, body }: RequestInit) => {
    const [, id, what] = /^\/api\/products\/(\d+)\/?([\w-]*)$/.exec(new URL(path, 'http://shop.test').pathname) ?? []
    if (method === 'POST') {
      sent.push([path, JSON.parse(`${body as string}`)])
      confirmed?.(Number(id))
      return refusal ? reply(refusal.status, refusal.body) : reply(204)
    }
    if (what === 'from-till') return said[Number(id)] === 'down' ? reply(500, { code: 'internal', message: 'ระบบขัดข้อง' }) : reply(200, said[Number(id)])
    if (what === 'units') return reply(200, { version: 3, units: [] })
    return id ? reply(200, products.find((each) => `${each.id}` === id)) : reply(200, { products: products.map(row) })
  })
})

const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 40)) })
const dialog = () => [...document.querySelectorAll('[role=dialog]')].at(-1)
const part = () => [...document.querySelectorAll('section')].find((each) => each.querySelector('h3')?.textContent === 'เพิ่มจากหน้าขาย')
const button = (name: string) => [...document.querySelectorAll('button')].find((each) => each.textContent === name)
const push = async (name: string) => { await click(button(name) ?? expect.fail(`no button ${name}`)); await settle() }
async function open(name: string) {
  await mount(<QueryClientProvider client={new QueryClient()}><ProductsPage title="รายการสินค้า" mayEdit mayClassify={false} /></QueryClientProvider>)
  await settle()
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
