// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { GoodsReceipt, GoodsReceiptSetPrice, GoodsReceiptShortLine } from '@/api/api.gen.schemas'
import { Round } from '@/ui/round'
import { choose, click, find, mount, press, scan } from '@/ui/testing'
import { App } from './app'
import type { Right } from './menu'

// Voiding and correcting a receipt as in the program, from page to page. Every name and number here is made up.
type Reply = { status: number; body?: unknown } | 'no answer'
let receipts: GoodsReceipt[]
let short: GoodsReceiptShortLine[]
/** What the receipt set the shop asks for since. */
let prices: GoodsReceiptSetPrice[]
/** How many of what was sold before the goods came in wait again when somebody voids it now. */
let waitAgain: number | undefined
/** What of its goods is kept apart now. */
let keptApart: { productId: number; qty: number }[] | undefined
/** Instead of what the server would say, once each. after: it does it all the same. */
let replies: Record<string, (Reply | { after: Reply } | Promise<Reply>)[]>
let sent: { path: string; key: string | null; body: { reason?: string } }[]
let shopRate: number | null
const none = { seen: 'made-up', unusual: [], unchecked: [], atConfirm: [] }
const box = { unitId: 2, unitName: 'กล่อง', unitFactor: 10, baseUnit: 'เม็ด' }
const voided = { at: '2026-12-27T03:00:00Z', by: 'สมมติ สอง', reason: 'คีย์ผิดบิล' }
const lacks: GoodsReceiptShortLine = { line: 1, productId: 2, lotNo: 'MADE-UP 2', missing: 23, unit: box }
const refuse = (code: string, status = 409, rest = {}): Reply => ({ status, body: { code, message: `คำของเซิร์ฟเวอร์ ${code}`, ...rest } })
const one = (id: number, rest: Partial<GoodsReceipt> = {}): GoodsReceipt => ({
  id, version: 1, status: 'confirmed', receiptNo: `RC-${id}`, isMoneyHidden: false, unitChanges: [], warnings: { license: 'valid', isSupplierRetired: false, sameBills: [] }, checks: { bill: none, lines: [none, none] }, lots: [1, 2].map((lot) => ({ id: lot, isCorrected: false })),
  details: { supplierId: null, billNo: null, receivedOn: '2026-12-01', dueOn: null, taxMode: 'included', vatRate: 1000, billDiscount: 0, billTotal: null, lines: [1, 2].map((productId) => ({ productId, ...box, qty: 3, freeQty: 1, unitPrice: null, lineTotal: 98700, lineDiscount: 0, lotNo: `MADE-UP ${productId}`, madeOn: null, expiresOn: null })) },
  ...rest,
})
const linkOf = ({ id, status, receiptNo }: GoodsReceipt) => ({ id, status, receiptNo })
function replaced(old: GoodsReceipt) {
  const draft = one(receipts.length + 1, { status: 'draft', receiptNo: null, lots: undefined, replaces: linkOf(old), details: { ...old.details, vatRate: null } })
  receipts.push(draft)
  old.replacedBy = linkOf(draft)
  return draft
}
function answer(method: string, url: URL, reason?: string): Reply {
  const [, id, what] = /^\/api\/goods-receipts\/(\d+)\/?(\w*)/.exec(url.pathname) ?? []
  const it = receipts.find((each) => `${each.id}` === id)
  if (it && !what) return { status: 200, body: it }
  if (it && method === 'GET') return it.voided ? refuse('receipt_voided') : { status: 200, body: { canVoid: short.length === 0, short, prices, waitAgain, keptApart } }
  if (it) {
    if (!it.voided && short.length) return refuse('goods_gone', 409, { short })
    const isAgain = !!it.voided
    if (isAgain && reason && it.voided?.reason !== reason) return refuse('receipt_voided')
    if (!isAgain) Object.assign(it, { status: 'voided', voided: { ...voided, reason, waitAgain } })
    if (what === 'void') return { status: 200, body: { isAgain, voided: it.voided, prices } }
    const isNew = !it.replacedBy
    const draft = it.replacedBy ?? linkOf(replaced(it))
    return { status: 200, body: { draft: { ...draft, isNew, state: {} }, voided: it.voided, prices: [] } }
  }
  const status = url.searchParams.get('status')
  if (url.pathname === '/api/goods-receipts') return { status: 200, body: { receipts: receipts.filter((each) => !status || each.status === status).map((each) => ({ ...linkOf(each), supplierName: null, billNo: null, receivedOn: '2026-12-01' })) } }
  if (url.pathname === '/api/sent-pictures') return { status: 200, body: { pictures: [] } }
  if (url.pathname === '/api/products-to-receive') return { status: 200, body: { products: [1, 2].map((each) => ({ id: each, tradeName: `Made-up ${each}`, strengthText: '1 สมมติ', units: [] })) } }
  if (url.pathname === '/api/shop') return { status: 200, body: { printed: { vatRate: shopRate } } }
  return { status: 200, body: [] }
}

beforeEach(() => {
  receipts = [one(1)]
  short = []
  prices = []
  waitAgain = undefined
  keptApart = undefined
  replies = {}
  sent = []
  shopRate = 700
  vi.stubGlobal('fetch', async (path: string, { method = 'GET', body, headers }: RequestInit = {}) => {
    const url = new URL(path, 'http://localhost')
    const typed = method === 'POST' ? JSON.parse(body as string) as { reason?: string } : undefined
    if (typed) sent.push({ path, key: new Headers(headers).get('Idempotency-Key'), body: typed })
    const own = await replies[`${method} ${url.pathname}`]?.shift()
    const isAfter = typeof own === 'object' && 'after' in own
    const real = !own || isAfter ? structuredClone(answer(method, url, typed?.reason)) : undefined
    const reply = own ? (isAfter ? own.after : own) : real
    if (!reply || reply === 'no answer') throw new TypeError('Failed to fetch')
    return new Response(JSON.stringify(reply.body), { status: reply.status })
  })
})
afterEach(() => vi.unstubAllGlobals())

const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 60)) })
const both: Right[] = ['receive-goods', 'adjust-stock']
const at = (path: string) => history.replaceState(null, '', path)
const program = (rights: Right[], person = 1) => <Round key={person}><App rights={new Set(rights)} shopId={1} /></Round>
async function open(path: string, rights = both) {
  at(path)
  const show = await mount(program(rights))
  await settle()
  return async (next: Right[], person?: number) => { await show(program(next, person)); await settle() }
}
/** Long enough to have read what changed. */
const unhurried = () => new Promise((done) => setTimeout(done, 650))
const main = () => find('main').textContent
const dialog = () => document.querySelector('[role=dialog]')
const button = (name: string) => [...document.querySelectorAll('button')].findLast((each) => (each.getAttribute('aria-label') ?? each.textContent) === name)
const push = async (name: string) => { const it = button(name)!; it.focus(); await click(it); await settle() }
const rows = () => [...document.querySelectorAll('tbody tr')].map((row) => /RC-\d|ยังไม่มีเลข/.exec(row.textContent)?.[0] + (row.textContent.includes('ยกเลิกแล้ว') ? ' ยกเลิก' : ''))
const choice = (name: string) => [...document.querySelectorAll<HTMLElement>('[role=radio]')].find((each) => each.textContent === name)!
const why = () => find<HTMLInputElement>('[role=dialog] input')
const [voidIt, correctIt] = ['ยกเลิกใบ ของออก 2 บรรทัด', 'ยกเลิกใบนี้แล้วเริ่มร่าง']
async function begin(what: 'ยกเลิกใบ' | 'แก้ใบ', reason = 'คีย์ผิด') {
  await push(what)
  await choose(why(), reason)
}

test('BUY-05/S25 only who may adjust stock is offered to void or correct, and only a receipt that is confirmed', async () => {
  const now = await open('/stock/receipts?receipt=1', ['receive-goods'])
  expect([button('ยกเลิกใบ'), button('แก้ใบ')]).toEqual([undefined, undefined])
  await now(both)
  expect(button('ยกเลิกใบ') && button('แก้ใบ')).toBeTruthy()
  receipts = [one(1), one(2, { status: 'draft' }), one(3, { status: 'voided', voided })]
  for (const id of [2, 3]) {
    await act(async () => { at(`/stock/receipts?receipt=${id}`); dispatchEvent(new PopStateEvent('popstate')) })
    await settle()
    expect([button('ยกเลิกใบ'), button('แก้ใบ')]).toEqual([undefined, undefined])
  }
  expect(button('เริ่มร่างใหม่จากใบนี้')).toBeDefined()
  await now(['receive-goods'])
  expect([main().includes('สมมติ สอง'), button('เริ่มร่างใหม่จากใบนี้')]).toEqual([true, undefined])
})

test('BUY-05/S26 BUY-05/S31 BUY-05/S32 it says what leaves the stock first, needs a reason, and then shows who voided it and why', async () => {
  receipts[0]!.priceOutcomes = [{ unitId: 2, outcome: 'proposed' }]
  replies['GET /api/goods-receipts/1/void'] = [refuse('busy', 503)]
  prices = [{ productId: 1, unit: box, beforeSatang: 10000, priceSatang: 12000, nowSatang: 12000 }]
  await open('/stock/receipts?receipt=1', [...both, 'price-on-receipt'])
  expect(button('ดูข้อเสนอราคาที่รอตัดสิน')).toBeDefined()
  await push('ยกเลิกใบ')
  await push('ลองใหม่')
  for (const said of ['1. Made-up 1 1 สมมติ · Lot MADE-UP 1 · ออก 4 กล่อง (40 เม็ด)', '2. Made-up 2', 'ราคาขายที่ตั้งจากใบนี้ 1 หน่วยไม่ย้อนกลับ']) expect(dialog()?.textContent).toContain(said)
  await unhurried()
  await push(voidIt)
  await push(voidIt)
  expect([sent.length, why().getAttribute('aria-invalid'), document.activeElement]).toEqual([0, 'true', why()])
  replies['POST /api/goods-receipts/1/void'] = [refuse('invalid', 422, { fields: [{ field: 'reason', message: 'เหตุผลอ่านไม่ได้' }] })]
  await choose(why(), 'คีย์ผิด')
  await push(voidIt)
  expect(dialog()?.textContent).toContain('เหตุผลอ่านไม่ได้')
  await push(voidIt)
  expect(dialog()).toBeNull()
  for (const said of ['ยกเลิกใบแล้ว ของออกจากสต็อก 2 บรรทัด', 'ยกเลิกแล้ว', 'สมมติ สอง', '27 ธ.ค. 2569 10:00', 'คีย์ผิด', '987.00']) expect(main()).toContain(said)
  expect(document.activeElement?.textContent).toBe('ยกเลิกใบแล้ว ของออกจากสต็อก 2 บรรทัด')
  expect(main()).not.toContain('งานค้างจนกว่า')
  for (const gone of ['ดูข้อเสนอราคาที่รอตัดสิน', 'แก้ Lot 1. Made-up 1 1 สมมติ', 'ยกเลิกใบ']) expect(button(gone)).toBeUndefined()
})

test.each(['when it opens', 'when it is sent'])('BUY-05/S27 goods that are gone, known %s, stand there with how much, and nothing can be sent', async (when) => {
  if (when === 'when it opens') short = [lacks]
  await open('/stock/receipts?receipt=1')
  await push('แก้ใบ')
  if (when === 'when it is sent') { await choose(why(), 'คีย์ผิด'); short = [lacks]; await push(correctIt) }
  expect(dialog()?.textContent).toContain('2. Made-up 2 1 สมมติ · Lot MADE-UP 2 · ขาด 2 กล่อง 3 เม็ด (23 เม็ด)')
  expect(dialog()?.textContent).not.toContain('Made-up 1')
  expect(button(correctIt)).toBeUndefined()
  const before = sent.length
  short = []
  await push('ตรวจอีกครั้ง')
  await push(correctIt) // the second press of a double click
  expect([sent.length, receipts[0]!.status]).toEqual([before, 'confirmed'])
  expect(button(correctIt)).toBeDefined()
})

test('BUY-04/S24 of a line that is short it says only what is short', async () => {
  short = [lacks]
  await open('/stock/receipts?receipt=1')
  await push('ยกเลิกใบ')
  expect(dialog()!.querySelector('[role=alert] li')!.textContent).toBe('2. Made-up 2 1 สมมติ · Lot MADE-UP 2 · ขาด 2 กล่อง 3 เม็ด (23 เม็ด)')
  expect(dialog()?.textContent).not.toContain('ค้างรับเข้า')
})

test('BUY-04/S61 BUY-04/S64 in the same dialog it says how many wait again, and after it how many did', async () => {
  const soldBefore = { closed: 2, stillOpen: 3, partly: 1 }
  receipts = [one(1, { soldBefore }), one(2, { soldBefore })]
  waitAgain = 3
  await open('/stock/receipts?receipt=1')
  await begin('ยกเลิกใบ')
  expect(dialog()?.textContent).toContain('ตอนนี้จะมี 3 รายการกลับไปค้างรับเข้า')
  waitAgain = 2 // a customer brought some back meanwhile
  await push(voidIt)
  expect([dialog(), sent.length]).toEqual([null, 1])
  for (const said of ['ยกเลิกใบแล้ว ของออกจากสต็อก 2 บรรทัด · ของที่ขายไปก่อนรับเข้า 2 รายการกลับไปค้างรับเข้า', 'ใบนี้ตัดให้ของที่ค้างรับเข้า 3 รายการ · ตอนยกเลิกใบ กลับไปค้าง 2 รายการ']) expect(main()).toContain(said)

  await act(async () => { at('/stock/receipts?receipt=2'); dispatchEvent(new PopStateEvent('popstate')) })
  await settle()
  waitAgain = undefined
  await begin('แก้ใบ')
  expect(dialog()?.textContent).not.toContain('ค้างรับเข้า')
  waitAgain = 1
  await push(correctIt)
  await settle()
  expect(main()).toContain('ตอนยกเลิกใบเดิม 1 รายการกลับไปค้างรับเข้า')
})

test('BUY-05/S52 what is kept apart is said where somebody voids it, with the way that keeps it so, and one press is still all', async () => {
  receipts = [one(1), one(2)]
  await open('/stock/receipts?receipt=1')
  await begin('ยกเลิกใบ')
  expect(dialog()?.textContent).not.toContain('รอทำลาย')
  await push('ไม่ทำ')
  keptApart = [{ productId: 1, qty: 1200 }, { productId: 2, qty: 2 }]
  await begin('ยกเลิกใบ')
  for (const said of ['ในนี้กักหรือรอทำลายอยู่ 2 รายการ', 'Made-up 1 1 สมมติ · 1,200 เม็ด', 'Made-up 2 1 สมมติ · 2 เม็ด', 'ใช้ “แก้ใบ”', 'นับเป็นของขายได้ทั้งหมด']) expect(dialog()?.textContent).toContain(said)
  await push(voidIt)
  expect([dialog(), sent.length]).toEqual([null, 1])

  await act(async () => { at('/stock/receipts?receipt=2'); dispatchEvent(new PopStateEvent('popstate')) })
  await settle()
  await begin('แก้ใบ')
  expect(dialog()?.textContent).not.toContain('รอทำลาย')
})

test('BUY-04/S64 a voided receipt also tells of those for which somebody chose its lot', async () => {
  const undone = { at: '2026-12-30T05:00:00Z', waitAgain: 2 }
  receipts = [one(1, { status: 'voided', voided: undone } as object), one(2, { status: 'voided', voided: undone, soldBefore: { closed: 1, stillOpen: 0, partly: 0 } } as object)]
  await open('/stock/receipts?receipt=1')
  const chosen = 'กลับไปค้าง 2 รายการ รวมที่มีคนเลือก Lot ของใบนี้ให้เอง'
  expect(main()).toContain(`ใบนี้ตัดให้ของที่ค้างรับเข้า 0 รายการ · ตอนยกเลิกใบ ${chosen}`)
  await act(async () => { at('/stock/receipts?receipt=2'); dispatchEvent(new PopStateEvent('popstate')) })
  await settle()
  expect(main()).toContain(`ใบนี้ตัดให้ของที่ค้างรับเข้า 1 รายการ · ตอนยกเลิกใบ ${chosen}`)
})

test.each([
  ['receipt_of_other', 403, 'ให้คนที่มีสิทธิ์เห็นทุนแก้ หรือยกเลิกใบแล้วเริ่มใบใหม่'], ['receipt_not_found', 404, 'ร่างที่มาแทนอาจเพิ่งถูกทิ้ง ลองอีกครั้ง'], ['forbidden', 403, 'คำของเซิร์ฟเวอร์ forbidden'],
])('BUY-05/S28 a refusal %s says why and what to do, and what was typed stays', async (code, status, says) => {
  receipts[0]!.isMoneyHidden = true
  await open('/stock/receipts?receipt=1')
  await begin('แก้ใบ')
  replies['POST /api/goods-receipts/1/correct'] = [refuse(code, status)]
  await push(correctIt)
  expect(dialog()?.textContent).toContain('ยังไม่ได้แก้ใบ')
  expect(dialog()?.textContent).toContain(says)
  expect(why().value).toBe('คีย์ผิด')
  expect(document.body.textContent).not.toContain('987')
})

test('BUY-05/S28 somebody else voided it first: it is said, and the page shows who', async () => {
  await open('/stock/receipts?receipt=1')
  await begin('ยกเลิกใบ')
  Object.assign(receipts[0]!, { status: 'voided', voided })
  await push(voidIt)
  expect(dialog()).toBeNull()
  for (const said of ['มีคนยกเลิกใบนี้ไปก่อนแล้ว', 'สมมติ สอง', 'คีย์ผิดบิล']) expect(main()).toContain(said)
})

test('BUY-05/S29 BUY-05/S34 without an answer the same is sent again with the same key, and it is corrected once', async () => {
  await open('/stock/receipts?receipt=1')
  await begin('แก้ใบ')
  expect(dialog()?.textContent).toContain('ยกเลิกใบนี้ แล้วเริ่มร่างใหม่')
  replies['POST /api/goods-receipts/1/correct'] = ['no answer', { after: 'no answer' }]
  await act(async () => { button(correctIt)!.click(); button(correctIt)!.click() })
  await settle()
  expect(sent.length).toBe(1)
  expect(dialog()?.textContent).toContain('ไม่ทราบว่าแก้ใบแล้วหรือยัง')
  expect(why().readOnly).toBe(true)
  await push('ไม่ทำ')
  expect(main()).toContain('ไม่ทราบว่าแก้ใบแล้วหรือยัง')
  await begin('แก้ใบ')
  await push(correctIt)
  await push('ส่งอีกครั้ง')
  expect(new Set(sent.map(({ key }) => key)).size).toBe(1)
  expect(sent.map(({ body }) => body.reason)).toEqual(['คีย์ผิด', 'คีย์ผิด', 'คีย์ผิด'])
  expect(sent[0]?.key).toMatch(/^[\da-f-]{36}$/)
  expect([receipts.length, location.pathname + location.search]).toEqual([2, '/stock/receive?draft=2'])
  expect(main()).toContain('ร่างนี้แทนใบ RC-1 ที่ยกเลิกแล้ว')
  expect(main()).toContain('ใบเดิม 10.00% ร่างนี้ 7.00%')
  await push('เปิดใบเดิม')
  expect(location.pathname + location.search).toBe('/stock/receipts?receipt=1')
  await push('เปิดร่างที่มาแทน')
  expect(location.search).toBe('?draft=2')
})

test('BUY-05/S28 BUY-05/S29 what this person may have done without an answer is not said to be of somebody else', async () => {
  await open('/stock/receipts?receipt=1')
  await begin('แก้ใบ')
  replies['POST /api/goods-receipts/1/correct'] = [{ after: 'no answer' }]
  await push(correctIt)
  replies['GET /api/goods-receipts/1'] = [refuse('busy', 503)]
  await push('ไม่ทำ')
  await push('แก้ใบ')
  expect(dialog()?.textContent).toContain('อาจเป็นคำขอก่อนหน้าของคุณ')
  expect(dialog()?.textContent).not.toContain('มีคน')
  await push('ดูใบล่าสุด')
  expect(main()).toContain('อาจเป็นคำขอก่อนหน้าของคุณ')
  expect(main()).not.toContain('มีคน')
  await push('เปิดร่างที่มาแทน')
  expect(location.search).toBe('?draft=2')
})

test('BUY-05/S29 a reason that is refused after no answer can be typed again', async () => {
  await open('/stock/receipts?receipt=1')
  await begin('ยกเลิกใบ', '-')
  replies['POST /api/goods-receipts/1/void'] = ['no answer', refuse('invalid', 422, { fields: [{ field: 'reason', message: 'เหตุผลอ่านไม่ได้' }] })]
  await push(voidIt)
  await push('ส่งอีกครั้ง')
  expect([dialog()?.textContent.includes('เหตุผลอ่านไม่ได้'), why().readOnly]).toEqual([true, false])
  await choose(why(), 'คีย์ผิด')
  await push(voidIt)
  expect(receipts[0]!.voided?.reason).toBe('คีย์ผิด')
})

test('BUY-05/S30 after a change of person the reason is gone, and a late answer moves nobody', async () => {
  const now = await open('/stock/receipts?receipt=1')
  await begin('แก้ใบ', 'ความลับสมมติ')
  const late: { come?: (reply: Reply) => void } = {}
  replies['POST /api/goods-receipts/1/correct'] = [new Promise<Reply>((done) => { late.come = done })]
  await push(correctIt)
  await now(both, 2)
  expect(document.body.innerHTML).not.toContain('ความลับสมมติ')
  late.come?.({ status: 200, body: { draft: { id: 9, status: 'draft', isNew: true, state: {} }, voided, prices: [] } })
  await settle()
  expect(location.search).toBe('?receipt=1')
  await push('แก้ใบ')
  expect(why().value).toBe('')
})

test('BUY-05/S31 a scanner and an Enter that is held do not void, and the keyboard alone does', async () => {
  await open('/stock/receipts?receipt=1')
  button('ยกเลิกใบ')!.focus()
  await press('Enter')
  await settle()
  await press('Escape')
  await settle()
  expect(document.activeElement).toBe(button('ยกเลิกใบ'))
  await press('Enter')
  await settle()
  await choose(why(), 'คีย์ผิด')
  why().focus()
  await scan('2000000000022')
  await press('Enter', { repeat: true })
  expect(sent).toEqual([])
  await press('Enter')
  await settle()
  expect(sent.length).toBe(1)
})

test.each(['at once', 'after no answer'])('BUY-05/S32 BUY-05/S34 a voided receipt begins a draft without a reason, and one that somebody began is not opened by itself, %s', async (when) => {
  receipts = [one(1, { status: 'voided', voided })]
  await open('/stock/receipts?receipt=1')
  await push('เริ่มร่างใหม่จากใบนี้')
  expect(document.querySelector('[role=dialog] input')).toBeNull()
  if (when !== 'at once') { replies['POST /api/goods-receipts/1/correct'] = ['no answer']; await push('เริ่มร่างใหม่') }
  replaced(receipts[0]!)
  await push(when === 'at once' ? 'เริ่มร่างใหม่' : 'ส่งอีกครั้ง')
  expect(sent[0]?.body).toEqual({})
  expect(location.pathname).toBe('/stock/receipts')
  expect(main()).toContain(when === 'at once' ? 'มีคนเริ่มไว้แล้ว' : 'มีร่างที่มาแทนอยู่แล้ว')
  expect(button('เริ่มร่างใหม่จากใบนี้')).toBeUndefined()
  shopRate = null
  await push('เปิดร่างที่มาแทน')
  expect(main()).toContain('ใบเดิม 10.00% ร่างนี้ ไม่ทราบ')
  delete receipts[0]!.replacedBy // thrown away on another device
  await push('เปิดใบเดิม')
  expect(button('เริ่มร่างใหม่จากใบนี้')).toBeDefined()
})

test.each(['with the same VAT', 'of somebody else, for who sees no costs'])('BUY-05/S32 BUY-05/S34 a draft %s says which receipt it replaces, and nothing about VAT', async (which) => {
  receipts = [one(1, { status: 'voided', voided })]
  const draft = replaced(receipts[0]!)
  if (which === 'with the same VAT') shopRate = 1000
  else draft.isMoneyHidden = true
  await open('/stock/receive?draft=2')
  expect(main()).toContain('ร่างนี้แทนใบ RC-1 ที่ยกเลิกแล้ว')
  expect(main()).not.toContain('อัตรา VAT ใบเดิม')
  await push('เปิดใบเดิม')
  expect(location.search).toBe('?receipt=1')
})

test('BUY-05/S32 BUY-05/S33 the list shows which ones are voided, and keeps its filter', async () => {
  receipts = [one(1, { status: 'voided', voided, replacedBy: { id: 2, status: 'confirmed', receiptNo: 'RC-2' } }), one(2, { replaces: { id: 1, status: 'voided', receiptNo: 'RC-1' } }), one(3, { status: 'draft', receiptNo: null })]
  await open('/stock/receipts')
  expect(rows()).toEqual(['RC-2'])
  await click(choice('ทั้งหมดรวมร่าง'))
  await settle()
  expect(rows()).toEqual(['RC-1 ยกเลิก', 'RC-2', 'ยังไม่มีเลข'])
  await push('ยังไม่มีเลข')
  expect(button('ทำร่างนี้ต่อ')).toBeDefined()
  await push('ดูทุกใบ')
  await click(choice('ยกเลิกแล้ว'))
  await settle()
  await push('RC-1')
  await push('เปิดใบที่มาแทน RC-2')
  expect(main()).toContain('มาแทนใบ RC-1')
  await push('เปิดใบเดิม RC-1')
  await push('ดูทุกใบ')
  expect(rows()).toEqual(['RC-1 ยกเลิก'])
})

test.each(['a link', 'a page that was open'])('BUY-05/S35 a draft that came in and was voided says so, from %s', async (from) => {
  receipts = [one(1, { status: from === 'a link' ? 'voided' : 'draft', voided })]
  await open('/stock/receive?draft=1')
  if (from !== 'a link') {
    receipts[0]!.status = 'voided'
    replies['POST /api/goods-receipts/1/change'] = [refuse('receipt_voided')]
    const lot = [...document.querySelectorAll('input')].find(({ value }) => value === 'MADE-UP 1')!
    await choose(lot, 'MADE-UP 9')
    await act(async () => { await new Promise((done) => setTimeout(done, 1_200)) })
    expect(lot.value).toBe('MADE-UP 9')
  }
  for (const said of ['ใบนี้ถูกยกเลิกแล้ว RC-1', 'สมมติ สอง', '27 ธ.ค. 2569 10:00', 'คีย์ผิดบิล']) expect(main()).toContain(said)
  expect(main()).not.toContain('รับเข้าไปแล้ว')
  await push('เปิดใบรับ')
  expect(location.pathname + location.search).toBe('/stock/receipts?receipt=1')
})

const listed = (within: Element) => [...within.querySelectorAll('li')].map((each) => each.textContent).filter((each) => each.includes('ใบนี้ตั้ง'))
test('BUY-05/S37 the prices that it set are there before and after: what each was, what it set and what is asked now', async () => {
  const price = (productId: number, beforeSatang: number | null, nowSatang: number | null) => ({ productId, unit: box, beforeSatang, priceSatang: 12000, nowSatang })
  prices = [price(1, 10000, 12000), price(2, null, 13050), { ...price(2, 900, null), unit: { ...box, unitId: 1, unitName: 'เม็ด', unitFactor: 1 } }]
  await open('/stock/receipts?receipt=1')
  await begin('ยกเลิกใบ')
  const says = [
    'Made-up 1 1 สมมติ · กล่อง (10 เม็ด): ก่อนใบนี้ 100.00 · ใบนี้ตั้ง 120.00 · ตอนนี้ 120.00', 'Made-up 2 1 สมมติ · กล่อง (10 เม็ด): ก่อนใบนี้ ยังไม่ตั้ง · ใบนี้ตั้ง 120.00 · ตอนนี้ 130.50 (เปลี่ยนหลังจากใบนี้ตั้ง)',
    'Made-up 2 1 สมมติ · เม็ด: ก่อนใบนี้ 9.00 · ใบนี้ตั้ง 120.00 · ตอนนี้ ไม่มีราคา หรือเลิกใช้หน่วยนี้แล้ว',
  ]
  expect(listed(dialog()!)).toEqual(says)
  await push(voidIt)
  expect(dialog()).toBeNull()
  expect(listed(find('main'))).toEqual(says)
})

test('BUY-05/S40 nothing can be sent before the products have their names', async () => {
  replies['GET /api/products-to-receive'] = [refuse('busy', 503), refuse('busy', 503)]
  await open('/stock/receipts?receipt=1')
  await push('ยกเลิกใบ')
  expect([dialog()?.textContent.includes('โหลดชื่อสินค้าไม่ได้'), button(voidIt)]).toEqual([true, undefined])
  await push('ลองใหม่')
  expect(dialog()?.textContent).toContain('1. Made-up 1 1 สมมติ')
  expect(button(voidIt)).toBeDefined()
})

test('BUY-05/S41 the page of a receipt follows the right to see costs at once, and what was typed stays', async () => {
  const now = await open('/stock/receipts?receipt=1', [...both, 'view-cost'])
  expect(main()).toContain('987.00')
  await begin('ยกเลิกใบ')
  const late: { come?: (reply: Reply) => void } = {}
  replies['GET /api/goods-receipts/1'] = [new Promise<Reply>((done) => { late.come = done })]
  await now(both)
  expect(document.body.textContent).not.toContain('987')
  expect(main()).toContain('ไม่แสดงราคา')
  late.come?.({ status: 200, body: { ...receipts[0], isMoneyHidden: true } })
  await settle()
  expect(document.body.textContent).not.toContain('987')
  expect(why().value).toBe('คีย์ผิด')
  await now([...both, 'view-cost'])
  expect(main()).toContain('987.00')
})

test('BUY-05/S42 whoever may not go on with a draft in place of a receipt is told what is known, and not who saved it last', async () => {
  receipts = [one(1, { status: 'voided', voided })]
  const draft = replaced(receipts[0]!)
  await open('/stock/receive?draft=2')
  draft.isMoneyHidden = true
  replies['POST /api/goods-receipts/2/change'] = [refuse('receipt_of_other', 403)]
  await choose([...document.querySelectorAll('input')].find(({ value }) => value === 'MADE-UP 1')!, 'MADE-UP 9')
  await act(async () => { await new Promise((done) => setTimeout(done, 1_200)) })
  expect(main()).toContain('มีคนอื่นคีย์ร่างนี้หรือใบเดิม')
  expect(main()).not.toContain('บันทึกร่างนี้ล่าสุด')
})
