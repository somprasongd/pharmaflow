// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { click, find, mount, settled, until } from '@/ui/testing'
import { Program } from './program'

let rights: string[]
let asked: string[]
let count: number
let decided: number
let isVoided: boolean
/** What the next list waits for. */
let hold: Promise<void> | undefined
let letGo: () => void
/** By how much the clock is ahead: a second more at each press, as nobody here is in a hurry. Not at each look at the clock: a slow machine looks more often, and after ten minutes the screen locks itself. */
let ahead: number
const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })
const unit = { unitId: 2, unitName: 'กล่อง', unitFactor: 10, baseUnit: 'เม็ด' }
const proposal = { id: 1, receiptId: 1, receiptNo: 'RC-1', proposedAt: '2026-12-01T03:00:00Z', productId: 1, tradeName: 'Made-up A', strengthText: null, unit, unitNow: unit, thenSatang: null, nowSatang: null, priceSatang: 11000, isUnusual: false, keyedBy: null, savedBy: null }
const none = { seen: 'made-up', unusual: [], unchecked: [], atConfirm: [] }
const receipt = {
  id: 1, version: 1, status: 'confirmed', receiptNo: 'RC-1', isMoneyHidden: true, unitChanges: [], warnings: { license: 'valid', isSupplierRetired: false, sameBills: [] }, checks: { bill: none, lines: [] }, priceOutcomes: [{ unitId: 2, outcome: 'proposed' }],
  details: { supplierId: null, billNo: null, receivedOn: '2026-12-01', dueOn: null, taxMode: 'none', vatRate: null, billDiscount: null, billTotal: null, lines: [], newPrices: [{ productId: 1, ...unit, seenSatang: null, priceSatang: 11000 }] },
}

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  asked = []
  count = 2
  decided = 0
  isVoided = false
  hold = undefined
  ahead = 0
  const clock = performance.now.bind(performance)
  vi.spyOn(performance, 'now').mockImplementation(() => clock() + ahead)
  vi.stubGlobal('fetch', async (path: string, { method }: RequestInit = {}) => {
    asked.push(path)
    if (path === '/api/me') return answer(200, { id: 1, name: 'สมมติ หนึ่ง', roles: ['assistant'], shopId: 1, shop: 'ร้านสมมติ', device: 'หน้าร้าน', deviceCode: 'A1', idleSeconds: 600, theme: 'mangosteen', colorMode: 'light', rights })
    if (path === '/api/pending') return answer(200, Array.from({ length: count }, (_, i) => ({ kind: `made-up ${i}`, title: `ราคาขายใหม่ที่รอ ${i}`, isUrgent: false, count: 1, openAt: '/stock/price-proposals' })))
    if (path.endsWith('/decide')) decided++
    if (isVoided && path.endsWith('/decide')) return answer(409, { code: 'receipt_voided', message: 'ใบถูกยกเลิกแล้ว ราคาไม่เปลี่ยน' })
    if (isVoided && path.startsWith('/api/price-proposals') && decided > 0) return answer(503, { code: 'busy', message: 'ไม่ว่าง' })
    if (method === 'POST') { count = 1; return new Response(null, { status: 204 }) }
    if (path.startsWith('/api/price-proposals')) await hold
    if (path.startsWith('/api/price-proposals')) return answer(200, { proposals: isVoided ? [proposal, { ...proposal, id: 2, tradeName: 'Made-up B' }, { ...proposal, id: 3, tradeName: 'Made-up C', receiptId: 3 }] : count === 2 ? [proposal] : [] })
    if (path === '/api/goods-receipts/1') return answer(200, receipt)
    return answer(503, { code: 'busy', message: 'ไม่ว่าง' })
  })
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

const settle = () => act(settled)
/** Once React has drawn what came. */
const shows = (check: () => void) => until(async () => { await act(async () => {}); check() })
const questions = () => asked.filter((path) => path.startsWith('/api/price-proposals'))
async function open(path: string, held: string[]) {
  history.replaceState(null, '', path)
  rights = held
  await mount(<Program />)
  await settle()
}
const button = (name: string) => [...document.querySelectorAll('button')].find((each) => (each.getAttribute('aria-label') ?? each.textContent).startsWith(name))
const mark = () => find('nav[aria-label="Menu ล่าง"] a[href="/tasks"]').textContent
const push = async (name: string) => { await shows(() => expect(button(name)).toBeDefined()); ahead += 1000; await click(button(name)!); await settle() }

test('BUY-01/S110 S112 the pending work opens the page, which is not in the menu, and is counted again after a decision', async () => {
  await open('/tasks', ['price-on-receipt'])
  await shows(() => find('main li a'))
  await click(find('main li a'))
  await settle()
  await shows(() => expect([location.pathname, find('main h1').textContent, questions().length]).toEqual(['/stock/price-proposals', 'ข้อเสนอราคาขาย', 1]))
  expect(document.querySelector('nav a[href="/stock/price-proposals"]')).toBeNull()
  expect(mark()).toBe('งานค้าง2 เรื่อง')
  await push('ไม่รับ 110.00 Made-up A')
  await push('ไม่รับ ราคาขายไม่เปลี่ยน')
  await shows(() => expect(mark()).toBe('งานค้าง1 เรื่อง'))
})

test('BUY-01/S110 without the right there is no page and no question', async () => {
  await open('/stock/price-proposals', ['receive-goods', 'edit-prices', 'view-cost'])
  await shows(() => expect(find('main').textContent).toContain('ไม่มีสิทธิ์เปิดหน้านี้'))
  expect(questions()).toEqual([])
})

test.each([[['receive-goods', 'price-on-receipt'], true], [['receive-goods'], false]])('BUY-01/S110 with %s a receipt leads there: %s', async (held, leads) => {
  await open('/stock/receipts?receipt=1', held)
  await shows(() => expect(find('main').textContent).toContain('เป็นข้อเสนอ'))
  expect(!!button('ดูข้อเสนอราคา')).toBe(leads)
  if (leads) await push('ดูข้อเสนอราคา')
  expect(location.pathname).toBe(leads ? '/stock/price-proposals' : '/stock/receipts')
})

test.each<[string, number, () => Promise<unknown>]>([
  ['nothing', 1, async () => {}],
  ['the lock', 0, async () => { await push('บัญชีของ'); await push('Lock จอ') }],
  ['another person', 0, async () => { await push('บัญชีของ'); await push('สลับคน') }],
  ['another page', 0, () => click(find('nav a[href="/tasks"]'))],
])('BUY-01/S112 %s comes while it is looked up again: sent %i times', async (_, times, comes) => {
  await open('/stock/price-proposals', ['price-on-receipt'])
  await push('รับ 110.00 Made-up A')
  hold = new Promise((done) => { letGo = done })
  await push('รับ ตั้งราคา 110.00')
  await comes()
  await settle()
  expect([decided, find('body').textContent.includes('รับราคาที่เสนอ')]).toEqual([0, times === 1])
  letGo()
  await settle()
  expect(decided).toBe(times)
})

test.each([[['price-on-receipt', 'receive-goods'], true], [['price-on-receipt'], false]])('BUY-05/S36 with %s: a proposal of a receipt that was voided is over, and so are the others of it', async (held, leads) => {
  isVoided = true
  await open('/stock/price-proposals', held)
  await push('รับ 110.00 Made-up A')
  await push('รับ ตั้งราคา 110.00')
  expect([decided, document.querySelector('[role=dialog]')]).toEqual([1, null])
  expect(find('main').textContent).toContain('ใบถูกยกเลิกแล้ว ราคาไม่เปลี่ยน')
  expect(['A', 'B', 'C'].map((each) => !!button(`ไม่รับ 110.00 Made-up ${each}`))).toEqual([false, false, true])
  expect(!!button('เปิดใบ RC-1')).toBe(leads)
  if (leads) await push('เปิดใบ RC-1')
  expect(location.pathname + location.search).toBe(leads ? '/stock/receipts?receipt=1' : '/stock/price-proposals')
})
