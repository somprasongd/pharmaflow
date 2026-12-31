// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ProductBalance, ProductToSell } from '@/api/api.gen.schemas'
import { Round } from '@/ui/round'
import { choose, click, find, mount, until } from '@/ui/testing'
import { App } from './app'
import type { Right } from './menu'

// How many there are and whether there is a price, in the list of products as in the program. Every name and number here is made up.
const row = (id: number, rest: Partial<ProductToSell> = {}): ProductToSell => ({ id, tradeName: 'Made-up', nameTh: null, genericName: null, strengthText: `${id}`, kind: 'food', legalClass: null, baseUnit: 'ชิ้น', storagePlace: null, canSell: true, cannotSellBecause: [], isChecked: true, pictureId: null, pictureToCheck: false, version: 1, price: { hasPrice: true, startsAt: null }, ...rest })
const has = (productId: number, rest: Partial<ProductBalance> = {}): ProductBalance => ({ productId, wasReceived: true, canTake: 0, expired: 0, quarantined: 0, toDestroy: 0, backordered: 0, ...rest })
let products: ProductToSell[]
/** Not there: the server is busy. */
let balances: ProductBalance[] | undefined
/** How long the balances take to come. */
let wait: Promise<void> | undefined
let asked: string[]
const of = (body: unknown) => new Response(JSON.stringify(body ?? { code: 'busy', message: 'ไม่ว่าง' }), { status: body ? 200 : 503 })

beforeEach(() => {
  products = [row(1), row(2), row(3)]
  balances = [has(1, { canTake: 1200, expired: 3, quarantined: 5, toDestroy: 2 }), has(2, { wasReceived: false, backordered: 6 }), has(3)]
  wait = undefined
  asked = []
  vi.stubGlobal('fetch', async (path: string, { method }: RequestInit = {}) => {
    const { pathname, searchParams } = new URL(path, 'http://localhost')
    asked.push(path)
    if (pathname === '/api/product-balances') { await wait; return of(balances && { balances }) }
    if (pathname === '/api/products') return of({ products: products.filter(({ strengthText, price }) => `Made-up ${strengthText}`.includes(searchParams.get('q') ?? '') && !(searchParams.has('noPrice') && price?.hasPrice)) })
    if (pathname.endsWith('/lots')) return of({ canTake: 0, lots: [] })
    if (method === 'POST') { products = [row(1)]; return new Response(null, { status: 204 }) }
    if (pathname.endsWith('/prices')) return of({ usesMember: false, usesQuantity: true, units: [{ id: 10, name: 'ชิ้น', factor: 1, isBase: true, version: 0, readAt: '2026-12-24T08:00:00Z', now: [], later: [] }] })
    return of(path === '/api/pending' ? [] : undefined)
  })
})
afterEach(() => vi.unstubAllGlobals())

const settle = (ms = 50) => act(async () => { await new Promise((done) => setTimeout(done, ms)) })
async function open(rights: Right[] = ['sell'], search = '') {
  history.replaceState(null, '', `/catalog/products${search}`)
  await mount(<Round><App rights={new Set(rights)} shopId={1} /></Round>)
  await settle()
}
const lines = () => [...document.querySelectorAll('tbody tr')].map((each) => each.textContent)
const button = (name: string) => [...document.querySelectorAll('button')].findLast((each) => (each.getAttribute('aria-label') ?? each.textContent) === name)
const push = async (name: string) => { const one = button(name)!; one.focus(); await click(one); await settle() }
const details = () => find('[aria-label="รายละเอียดสินค้า"]').textContent

test('STK-05/S39 STK-05/S41 every part that there is stands by itself, never received is not 0, a page is asked for once, and who may not open the lots has no button', async () => {
  await open()
  expect(lines().map((each) => /คงเหลือ(.*)หน่วยฐาน/.exec(each)?.[1])).toEqual(['มี 1,200 ชิ้นกัก 5 ชิ้นรอทำลาย 2 ชิ้นหมดอายุแล้ว ยังไม่ได้กัก 3 ชิ้น', 'ยังไม่เคยรับเข้าขายไปแล้ว ค้างรับเข้า 6 ชิ้น', 'ไม่เหลือที่ขายได้'])
  expect(asked.filter((path) => path.includes('balances'))).toEqual(['/api/product-balances?ids=1%2C2%2C3'])
  await push('Made-up 1')
  expect(details()).toContain('มี 1,200 ชิ้น · กัก 5 ชิ้น · รอทำลาย 2 ชิ้น · หมดอายุแล้ว ยังไม่ได้กัก 3 ชิ้น')
  expect(button('ดูทุก Lot ของสินค้านี้')).toBeUndefined()
})

const focused = () => document.activeElement?.closest('[role=status]')?.textContent
test('STK-05/S40 the list is there before the balances, and without them it still works', async () => {
  const gate = new EventTarget()
  wait = new Promise((done) => { gate.addEventListener('open', () => done()) })
  await open()
  expect(lines()[0]).toMatch(/Made-up 1.*กำลังโหลด…/)
  const there = balances
  balances = undefined
  gate.dispatchEvent(new Event('open'))
  await settle()
  expect(lines().map((each) => [each.includes('ยอดยังไม่ทราบ'), /มี \d|ไม่เหลือ|ไม่เคยรับ/.test(each)])).toEqual([[true, false], [true, false], [true, false]])
  await push('Made-up 1')
  // The button goes while it loads. That is seen before the answer comes, however slow the machine is.
  wait = new Promise((done) => { gate.addEventListener('open', () => done()) })
  await push('โหลดยอดใหม่') // the one in the details, and again without an answer
  await until(() => expect(details()).toContain('กำลังโหลดยอด…'))
  gate.dispatchEvent(new Event('open'))
  await until(() => expect(details()).toContain('ยอดยังไม่ทราบ'))
  expect([details().includes('ยอดยังไม่ทราบ'), focused()]).toEqual([true, ''])
  await push('ปิด')
  balances = there
  await push('โหลดยอดใหม่')
  expect([lines()[0]?.includes('มี 1,200 ชิ้น'), find('main').textContent.includes('ยังไม่ทราบ'), focused()]).toEqual([true, false, 'โหลดยอดแล้ว'])
  // What was loaded before is old when the next answer does not come.
  balances = undefined
  await push('Made-up 1')
  expect([details().includes('ยอดยังไม่ทราบ'), details().includes('1,200')]).toEqual([true, false])
})

const searchField = () => find<HTMLInputElement>('input[type=search]')
test.each(['the button', 'the browser'])('STK-05/S41 to every lot, and back with %s to the same product, filter and search', async (how) => {
  await open(['sell', 'receive-goods'], '?kind=food')
  await choose(searchField(), 'up 1')
  await settle(300)
  await settle()
  expect(lines()).toHaveLength(1)
  await push('Made-up 1')
  await push('ดูทุก Lot ของสินค้านี้')
  expect([location.pathname + location.search, find('main h2').textContent]).toEqual(['/stock/lots?product=1', 'Made-up 1'])
  if (how === 'the button') await push('กลับไปที่สินค้า')
  else await act(async () => { history.back() })
  await settle(300) // the search waits for somebody who types
  await settle()
  expect([location.pathname + location.search, searchField().value, lines().length, details().includes('มี 1,200 ชิ้น')]).toEqual(['/catalog/products?kind=food&product=1', 'up 1', 1, true])
  await push('ปิด')
  expect([location.search, document.querySelector('[role=dialog]')]).toEqual(['?kind=food', null])
})

const none = (startsAt: string | null = null) => ({ price: { hasPrice: false, startsAt } })
test('PRD-01/S131 PRD-01/S132 everybody reads that there is no price, every other reason, and when one begins', async () => {
  products = [row(1, none()), row(2, { ...none('2026-12-30T01:00:00Z'), canSell: false, cannotSellBecause: ['suspended'] }), row(3)]
  await open()
  expect(lines().map((each) => /สถานะ(.*)/.exec(each)?.[1])).toEqual(['ขายไม่ได้ยังไม่มีราคา', 'ขายไม่ได้ระงับขายในสาขานี้ยังไม่มีราคาราคาที่ตั้งไว้เริ่ม 30 ธ.ค. 2569 08:00', 'ขายได้'])
  expect(button('ตั้งราคา Made-up 1')).toBeUndefined() // PRD-01/S134
  await push('Made-up 2')
  expect([details().includes('ยังไม่มีราคาราคาที่ตั้งไว้เริ่ม 30 ธ.ค. 2569 08:00'), button('ไปตั้งราคา')]).toEqual([true, undefined])
})

test('PRD-01/S133 PRD-01/S134 the filter stands in the address, the button goes to where a price is set, and after that the list is new', async () => {
  products = [row(1, none()), row(2)]
  await open(['edit-prices'])
  await click([...document.querySelectorAll('label')].find((each) => each.textContent === 'เฉพาะที่ยังไม่มีราคา')!)
  await settle()
  expect([location.search, lines().length, button('ตั้งราคา Made-up 2')]).toEqual(['?noPrice=true', 1, undefined])
  await push('ตั้งราคา Made-up 1')
  expect(document.activeElement?.getAttribute('aria-label')).toBe('ตั้งราคาปลีก: ชิ้น')
  await push('ตั้งราคาปลีก: ชิ้น')
  await choose(find<HTMLInputElement>('input[inputmode=decimal]'), '5')
  await push('บันทึกราคา')
  await push('ปิด')
  expect([lines(), document.activeElement?.textContent]).toEqual([[], 'แสดง 0 รายการ ครบแล้ว'])
})
