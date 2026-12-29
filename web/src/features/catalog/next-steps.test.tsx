// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act } from 'react'
import { expect, test, vi } from 'vitest'
import { click, find, mount } from '@/ui/testing'
import { ProductDialog } from './product-dialog'

// Every product here is made up.
const row = { id: 1, version: 1, pictureId: null, pictureToCheck: false, tradeName: 'Sommut', nameTh: null, genericName: null, strengthText: null, kind: 'food' as const, legalClass: null, baseUnit: 'ชิ้น', storagePlace: null, canSell: false, cannotSellBecause: ['not_in_shop' as const], isChecked: false }
const details = { kind: 'food', legalClass: null, tradeName: 'Sommut', nameTh: null, genericName: null, strengthText: null, dosageForm: null, route: null, isKit: false, ingredientsKnown: 'unknown', ingredients: [], manufacturer: null, registrationNo: null, baseUnit: 'ชิ้น' }
const units = [{ id: 10, name: 'ชิ้น', factor: 1, isBase: true, barcodes: [] }]
const answers: Record<string, unknown> = {
  '/api/products/1': { id: 1, version: 1, canSell: false, cannotSellBecause: ['not_in_shop'], needsPharmacist: false, checkedAt: null, checkedBy: null, conditionText: null, classConflict: null, shop: null, details },
  '/api/products/1/units': { version: 1, units },
  '/api/products/1/prices': { usesMember: false, usesQuantity: false, units: [{ id: 10, name: 'ชิ้น', factor: 1, isBase: true, version: 0, readAt: '2026-12-24T08:00:00Z', now: [], later: [] }] },
}
async function open(props: Partial<Parameters<typeof ProductDialog>[0]>) {
  vi.stubGlobal('fetch', (path: string) => Promise.resolve(new Response(JSON.stringify(answers[new URL(path, 'http://shop.test').pathname] ?? {}))))
  await mount(<QueryClientProvider client={new QueryClient()}><ProductDialog row={row} isCurrent={false} mayEdit mayClassify={false} focusAfter={() => true} onOpen={vi.fn()} onClose={vi.fn()} {...props} /></QueryClientProvider>)
  await act(async () => { await new Promise((done) => setTimeout(done, 50)) })
}
const steps = () => [...document.querySelectorAll('[aria-label="ที่เหลือก่อนขายได้"] li')].map((each) => each.textContent)
const push = async (name: string) => click([...document.querySelectorAll<HTMLElement>('[aria-label="ที่เหลือก่อนขายได้"] button')].find((each) => each.textContent === name) ?? document.body)
const focused = () => document.activeElement?.getAttribute('aria-label')

test('PRD-01/S112 a product that was just added lists what is left, and each has a button that goes there', async () => {
  const onReceive = vi.fn()
  await open({ isNew: true, mayPrice: true, onReceive })
  expect(steps()).toEqual(['เปิดขายในสาขานี้เปิดขาย', 'ราคาขายไปตั้งราคา', 'บาร์โค้ด (ไม่บังคับ)ไปยิงบาร์โค้ด', 'รับของเข้าสต็อกไปหน้ารับเข้า'])
  await push('ไปตั้งราคา')
  expect(focused()).toBe('ตั้งราคาปลีก: ชิ้น')
  await push('ไปยิงบาร์โค้ด')
  expect(focused()).toBe('ยิงบาร์โค้ด: ชิ้น')
  await push('ไปหน้ารับเข้า')
  expect(onReceive).toHaveBeenCalledOnce()
  await push('เปิดขาย')
  expect(document.querySelectorAll('[role=dialog]')).toHaveLength(2)
})

test('PRD-01/S112 PRD-01/S110 opened as usual, there is no such list, and every reason not to sell is told', async () => {
  await open({ mayPrice: true })
  expect([steps(), find('[role=dialog]').textContent.includes('ขายไม่ได้สาขานี้ยังไม่ได้เปิดขายยังไม่มีราคา')]).toEqual([[], true])
})

test('PRD-01/S113 what this person may not do says who does it', async () => {
  await open({ isNew: true })
  expect(steps().filter((each) => each.includes('ให้คนที่มีสิทธิ์'))).toEqual(['ราคาขาย: ไม่ทราบให้คนที่มีสิทธิ์แก้ราคาขายตั้ง', 'รับของเข้าสต็อกให้คนที่มีสิทธิ์รับเข้าทำ'])
})

test('PRD-01/S113 opened from where goods are received, there is no step for that', async () => {
  await open({ isNew: true, onReceive: null })
  expect([steps().length, steps().some((each) => each?.includes('รับของ'))]).toEqual([3, false])
})

test.each<[string, Parameters<typeof open>[0]]>([
  ['it came without its price', { isCurrent: true }],
  ['the list may be old', { row: { ...row, price: { hasPrice: true, startsAt: null } } }],
  ['the list may be old, and only the list is known', { mayEdit: false, row: { ...row, canSell: true, cannotSellBecause: [], price: { hasPrice: true, startsAt: null } } }],
])('PRD-01/S131 who may not see prices does not read that it can be sold when nobody knows of the price: %s', async (_, props) => {
  answers['/api/products/1'] = { ...(answers['/api/products/1'] as object), canSell: true, cannotSellBecause: [] }
  await open(props)
  const words = find('[aria-label="รายละเอียดสินค้า"]').textContent
  expect([/^(ไม่ทราบ: )?ไม่ทราบว่า(มีราคาแล้วหรือยัง|ตอนนี้ขายได้หรือไม่)/.test(words), words.startsWith('ขายได้')]).toEqual([true, false])
})
