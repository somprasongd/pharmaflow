// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Lot } from '@/api/api.gen.schemas'
import { Round } from '@/ui/round'
import { choose, click, find, mount } from '@/ui/testing'
import { App } from './app'
import type { Right } from './menu'

// The pages that show a lot, with the dialog that corrects it, as in the program. Every name and number here is made up.
let lots: Lot[]
let status: string
let isRefused: boolean
/** Somebody voids the receipt before the lot is saved. */
let isLate: boolean
const none = { seen: 'made-up', unusual: [], unchecked: [], atConfirm: [] }
const isIncomplete = () => status === 'confirmed' && lots.some(({ lotNo, expiresOn }) => !lotNo || !expiresOn)
function answer(method: string, { pathname: path, searchParams }: URL, body: Partial<Lot>): unknown {
  const lot = lots.find(({ id }) => path.startsWith(`/api/lots/${id}`))
  if (lot && method === 'POST' && isRefused) return { code: 'forbidden', message: 'คุณไม่มีสิทธิ์ทำรายการนี้' }
  if (lot && method === 'POST' && isLate) {
    status = 'voided'
    return { code: 'lot_voided', message: 'คำของเซิร์ฟเวอร์', lot }
  }
  if (lot && method === 'POST') {
    Object.assign(lot, { ...body, version: lot.version + 1 })
    return { lot, isChanged: true, sameLots: [], hasMoreSameLots: false }
  }
  if (lot) return { lot, changes: [] }
  if (path === '/api/pending') return isIncomplete() ? [{ kind: 'receipt.lot_incomplete', title: 'ใบรับที่ขาดเลข Lot', isUrgent: false, count: 1, openAt: '/stock/receipts?lotIncomplete=true' }] : []
  if (path === '/api/goods-receipts') return { receipts: searchParams.has('lotIncomplete') && !isIncomplete() ? [] : [{ id: 1, status, receiptNo: 'RC-1', supplierName: null, billNo: null, receivedOn: '2026-12-01' }] }
  if (path === '/api/goods-receipts/1') return {
    id: 1, version: 1, status, receiptNo: 'RC-1', isMoneyHidden: true, unitChanges: [], warnings: { license: 'valid', isSupplierRetired: false, sameBills: [] }, checks: { bill: none, lines: lots.map(() => none) },
    ...(status === 'voided' && { voided: { at: '2026-12-27T03:00:00Z', by: 'สมมติ สอง', reason: 'คีย์ผิดบิล' }, replacedBy: { id: 2, status: 'confirmed', receiptNo: 'RC-2' } }),
    ...(status !== 'draft' && { lots: lots.map(({ id, version }) => ({ id, isCorrected: version > 0 })) }),
    details: { supplierId: null, billNo: null, receivedOn: '2026-12-01', dueOn: null, taxMode: 'none', vatRate: null, billDiscount: null, billTotal: null, lines: lots.map(({ productId, lotNo, madeOn, expiresOn }) => ({ productId, unitId: 2, unitName: 'กล่อง', unitFactor: 10, baseUnit: 'เม็ด', qty: 1, freeQty: 0, unitPrice: null, lineTotal: null, lineDiscount: null, lotNo, madeOn, expiresOn })) },
  }
  if (path === '/api/products-to-receive') return { products: [1, 2].map((id) => ({ id, tradeName: `Made-up ${id}`, strengthText: '1 สมมติ', units: [] })) }
  const unknown = lots.filter(({ expiresOn }) => !expiresOn && status !== 'voided')
  return { asOf: '2026-12-27T03:00:00Z', version: `${unknown.length}`, counts: { expired: 0, within30: 0, within60: 0, within90: 0, unknown: unknown.length }, lots: unknown.map((one) => ({ ...one, tradeName: `Made-up ${one.productId}`, strengthText: null, baseUnit: 'เม็ด', storagePlace: null, daysLeft: null, sellable: 10, quarantined: 0, toDestroy: 0 })) }
}

beforeEach(() => {
  status = 'confirmed'
  isRefused = false
  isLate = false
  lots = [1, 2].map((id) => ({ id: id + 6, productId: id, lotNo: id === 1 ? 'MADE-UP 1' : null, madeOn: null, expiresOn: id === 1 ? '2099-12-31' : null, isExpired: false, receivedAt: '2026-12-01T03:00:00Z', version: id === 1 ? 1 : 0 }))
  vi.stubGlobal('fetch', async (path: string, { method = 'GET', body }: RequestInit = {}) => new Response(JSON.stringify(answer(method, new URL(path, 'http://localhost'), JSON.parse((body as string | undefined) ?? '{}'))), { status: method !== 'POST' ? 200 : isRefused ? 403 : isLate ? 409 : 200 }))
})
afterEach(() => vi.unstubAllGlobals())

const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 60)) })
async function open(path: string, ...rights: Right[]) {
  history.replaceState(null, '', path)
  const show = await mount(<Round><App rights={new Set(rights)} shopId={1} /></Round>)
  await settle()
  return (...now: Right[]) => show(<Round><App rights={new Set(now)} shopId={1} /></Round>)
}
const mark = () => find('nav[aria-label="Menu ล่าง"] a[href="/tasks"]').textContent
const main = () => find('main').textContent
const button = (name: string) => [...document.querySelectorAll('button')].find((each) => (each.getAttribute('aria-label') ?? each.textContent).startsWith(name))
const push = async (name: string) => { const one = button(name)!; one.focus(); await click(one); await settle() }
const type = (name: string, value: string) => choose(document.getElementById([...document.querySelectorAll('label')].find((each) => each.textContent === name)!.htmlFor) as HTMLInputElement, value)
async function fill() {
  for (const [name, value] of [['เลข Lot', 'MADE-UP 2'], ['วันหมดอายุ', '2098-01-31'], ['เหตุผล', 'ดูจากกล่อง']] as const) await type(name, value)
  await push('บันทึก')
}

test('STK-11/S16 the pending work leads to the line that lacks something, and goes by itself when it is there', async () => {
  await open('/tasks', 'receive-goods')
  expect(mark()).toContain('1')
  await click(find('main li a'))
  await settle()
  await push('RC-1')
  expect(main()).toContain('ขาดเลข Lot หรือวันหมดอายุ 1 บรรทัด')
  expect(button('เติมบรรทัด 1')).toBeUndefined()
  await push('เติมบรรทัด 2 · Made-up 2')
  expect(find('[role=dialog]').textContent).toContain('แก้ Lot: 2. Made-up 2 1 สมมติ')
  await fill()
  expect(document.querySelector('[role=dialog]')).toBeNull()
  for (const said of ['MADE-UP 2', '31 ม.ค. 2641', 'บันทึก Lot แล้ว: 2. Made-up 2']) expect(main()).toContain(said)
  expect(main()).not.toContain('ขาดเลข Lot')
  expect(document.activeElement?.textContent).toContain('บันทึก Lot แล้ว') // the button went
  expect(mark()).not.toContain('1')
  await push('ดูทุกใบ')
  expect(location.search).toBe('?lotIncomplete=true')
  expect(main()).toContain('ไม่มีใบที่ขาดเลข Lot')
})

test('BUY-01/S30 STK-11/S17 STK-11/S28 a line of a receipt opens its lot, and the focus comes back', async () => {
  await open('/stock/receipts?receipt=1', 'receive-goods')
  expect([...document.querySelectorAll('tbody tr')].map((row) => row.textContent.includes('เคยแก้'))).toEqual([true, false])
  expect(main()).toContain('รับเข้าแล้ว แก้ได้เฉพาะเลข Lot และวัน')
  await push('แก้ Lot 1. Made-up 1')
  expect(find('[role=dialog]').textContent).toContain('ตอนนี้: MADE-UP 1')
  await push('ไม่ทำ')
  expect(document.activeElement).toBe(button('แก้ Lot 1. Made-up 1'))
})

test('STK-11/S17 a draft has nothing in stock to correct', async () => {
  status = 'draft'
  await open('/stock/receipts?receipt=1', 'receive-goods')
  expect(main()).toContain('Made-up 1')
  expect(button('แก้ Lot')).toBeUndefined()
})

test('BUY-05/S11 a receipt that was voided is only to read, its lots too', async () => {
  status = 'voided'
  await open('/stock/receipts?receipt=1', 'receive-goods')
  expect(main()).toContain('ใบนี้ถูกยกเลิกแล้ว')
  expect(main()).toContain('MADE-UP 1')
  for (const name of ['แก้ Lot', 'เติมบรรทัด']) expect(button(name)).toBeUndefined()
})

test('STK-11/S29 the page of what expires corrects a lot too, and shows what is so then', async () => {
  await open('/stock/lots?group=unknown', 'receive-goods')
  await push('แก้ Lot Made-up 2')
  await fill()
  expect(main()).toContain('ไม่มี Lot ในกลุ่ม “ไม่ทราบวันหมดอายุ”')
  expect(main()).toContain('บันทึก Lot แล้ว: Made-up 2')
})

test('STK-11/S27 who does not receive goods sees no button', async () => {
  await open('/stock/lots?group=unknown', 'adjust-stock')
  expect(main()).toContain('Made-up 2')
  expect(button('แก้ Lot')).toBeUndefined()
})

test('STK-11/S27 whose right goes meanwhile is told when saving, and the page goes with the dialog once the program knows', async () => {
  const now = await open('/stock/receipts?receipt=1', 'receive-goods', 'pay-suppliers')
  await push('แก้ Lot 2. Made-up 2')
  isRefused = true
  await fill()
  expect(find('[role=dialog]').textContent).toContain('ยังไม่ได้บันทึก คุณไม่มีสิทธิ์ทำรายการนี้')
  expect([...document.querySelectorAll('input')].map(({ value }) => value)).toContain('MADE-UP 2')
  await now('pay-suppliers')
  expect(document.querySelector('[role=dialog]')).toBeNull()
  expect(main()).toContain('ยังดูใบรับจากหน้านี้ไม่ได้')
  expect([lots[1]!.lotNo, main().includes('บันทึก Lot แล้ว')]).toEqual([null, false])
})

test('STK-11/S27 who may still open the page keeps the dialog, and has no button after it', async () => {
  const now = await open('/stock/lots?group=unknown', 'receive-goods', 'adjust-stock')
  await push('แก้ Lot Made-up 2')
  await now('adjust-stock')
  isRefused = true
  await fill()
  expect(find('[role=dialog]').textContent).toContain('ยังไม่ได้บันทึก คุณไม่มีสิทธิ์ทำรายการนี้')
  await push('ไม่ทำ')
  expect([document.querySelector('[role=dialog]'), button('แก้ Lot')]).toEqual([null, undefined])
})

test.each([['/stock/receipts?receipt=1', 'แก้ Lot 2. Made-up 2', 'ดูใบล่าสุด'], ['/stock/lots?group=unknown', 'แก้ Lot Made-up 2', 'ดูใบที่ยกเลิก'], ['/stock/lots?group=unknown', 'แก้ Lot Made-up 2', 'ไม่ทำ']])('BUY-05/S38 on %s a lot of a receipt that was voided stays as it is: %s, %s', async (path, opener, next) => {
  await open(path, 'receive-goods')
  await push(opener)
  isLate = true
  await fill()
  expect(find('[role=dialog]').textContent).toContain('ใบรับของ Lot นี้ถูกยกเลิกแล้ว')
  expect(button('บันทึก')).toBeUndefined()
  await push(next)
  expect(document.querySelector('[role=dialog]')).toBeNull()
  expect(location.pathname + location.search).toBe(next === 'ดูใบที่ยกเลิก' ? '/stock/receipts?status=voided' : path)
  if (next !== 'ดูใบที่ยกเลิก') expect(main()).toContain('แก้ Lot ไม่ได้ เพราะใบรับถูกยกเลิกแล้ว')
  if (next === 'ไม่ทำ') expect(main()).toContain('ไม่มี Lot ในกลุ่ม')
  if (next !== 'ดูใบที่ยกเลิก') expect(document.activeElement?.getAttribute('role')).toBe('status')
  if (next === 'ดูใบล่าสุด') expect([main().includes('สมมติ สอง'), !!button('เปิดใบที่มาแทน RC-2'), button('แก้ Lot')]).toEqual([true, true, undefined])
})
