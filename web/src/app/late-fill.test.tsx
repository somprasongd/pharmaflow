// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { GoodsReceipt, GoodsReceiptFillSold } from '@/api/api.gen.schemas'
import { Round } from '@/ui/round'
import { click, find, mount, press, scan } from '@/ui/testing'
import { App } from './app'
import type { Selling } from './selling'

// What was sold before the day on a receipt, on the page of that receipt. Every name and number here is made up.
type Reply = { status: number; body: unknown } | 'no answer'
const none = { seen: 'made-up', unusual: [], unchecked: [], atConfirm: [] }
let receipt: GoodsReceipt | undefined
let replies: Reply[]
let sent: { path: string; key: string; body: GoodsReceiptFillSold }[]
const refusal = (code: string, status = 409): Reply => ({ status, body: { code, message: `คำของเซิร์ฟเวอร์ ${code}` } })
const filled = (closed: number, partly = 0, stillOpen = 0): Reply => ({ status: 200, body: { closed, partly, stillOpen } })

beforeEach(() => {
  receipt = {
    id: 1, version: 1, status: 'confirmed', receiptNo: 'RC-1', isMoneyHidden: true, unitChanges: [], warnings: { license: null, isSupplierRetired: false, sameBills: [] }, checks: { bill: none, lines: [] },
    details: { supplierId: null, billNo: null, receivedOn: '2026-12-31', dueOn: null, taxMode: 'none', vatRate: null, billDiscount: null, billTotal: null, lines: [] }, toFill: { lines: 3, partly: 0, later: 0 },
  }
  replies = []
  sent = []
  vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => {
    let reply: Reply = path === '/api/goods-receipts/1' && receipt ? { status: 200, body: receipt } : path.startsWith('/api/goods-receipts?') ? { status: 200, body: { receipts: [] } } : refusal('busy', 503)
    if (init.method === 'POST') {
      sent.push({ path, key: new Headers(init.headers).get('Idempotency-Key')!, body: JSON.parse(init.body as string) })
      reply = replies.shift() ?? 'no answer'
    }
    if (reply === 'no answer') throw new TypeError('Failed to fetch')
    return new Response(JSON.stringify(reply.body), { status: reply.status })
  })
})
afterEach(() => vi.unstubAllGlobals())

const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 50)) })
async function open() {
  history.replaceState(null, '', '/stock/receipts?receipt=1')
  await mount(<Round><App rights={new Set(['receive-goods'])} shopId={1} selling={{ me: { id: 5, name: 'สมมติ สอง', rights: [] } } as unknown as Selling} /></Round>)
  await settle()
}
const main = () => find('main').textContent
const button = (name: string) => [...document.querySelectorAll('button')].find((each) => each.textContent!.startsWith(name))
const push = async (name: string) => { const its = button(name)!; its.focus(); await click(its); await settle() }
const fill = 'ของที่ขายไปมาจากใบนี้ ปิดค้าง'
const unsure = 'ไม่ทราบว่าปิดค้างจากใบนี้แล้วหรือยัง'

test('BUY-04/S48 BUY-04/S72 one button says how many and when to use it, and one press is all', async () => {
  receipt!.toFill = { lines: 1200, partly: 2, later: 0 }
  await open()
  expect(button(fill)!.textContent).toBe('ของที่ขายไปมาจากใบนี้ ปิดค้าง 1,200 รายการ')
  for (const said of ['ของที่ขายก่อนวันที่รับในใบนี้ ปิดค้างได้ 1,200 รายการ', 'มาถึงร้านก่อนขาย', 'ถ้ายกเลิกใบนี้ รายการที่ปิดจากใบนี้จะถูกถอนด้วย', '2 รายการ จะปิดได้บางส่วน']) expect(main()).toContain(said)
  expect(main()).not.toContain('ครั้งถัดไป')
  replies = [filled(1198, 2, 4)]
  receipt = { ...receipt!, toFill: undefined }
  await push(fill)
  expect(sent).toEqual([{ path: '/api/goods-receipts/1/fill-sold', key: expect.stringMatching(/.{16}/), body: { staffId: 5 } }])
  expect([document.querySelector('[role=dialog]'), button(fill), main()!.includes('ปิดค้างจากใบนี้แล้ว 1,198 รายการ · ปิดได้บางส่วน 2 รายการ · สินค้าในใบนี้ยังค้าง 4 รายการ')]).toEqual([null, undefined, true])
})

test('BUY-04/S110 what customers brought back has to be moved: the answer says so, and the receipt says how much', async () => {
  await open()
  expect(main()).not.toContain('กัก')
  replies = [{ status: 200, body: { closed: 3, partly: 0, stillOpen: 0, toKeepApart: [{ productId: 7, qty: 4 }] } }]
  receipt = { ...receipt!, toFill: undefined, soldBefore: { closed: 0, stillOpen: 3, partly: 0, toKeepApart: [{ productId: 7, qty: 4 }] } }
  await push(fill)
  for (const said of ['ต้องย้ายไปที่กักเพิ่ม 1 รายการ ดูจำนวนในใบนี้', 'ของที่ลูกค้าคืน ต้องย้ายไปที่กัก 1 รายการ', '4 หน่วยฐาน']) expect(main()).toContain(said)
})

test.each<[string, () => void]>([
  ['there is nothing to fill', () => { receipt!.toFill = undefined }],
  ['it cannot be loaded', () => { receipt = undefined }],
  ['it is voided and what it could fill is still known', () => { receipt!.status = 'voided' }],
])('BUY-04/S76 without a button when %s', async (_, change) => {
  change()
  await open()
  expect(button(fill)).toBeUndefined()
})

test('BUY-04/S76 somebody did it first: it says why, and the button goes though the receipt is not loaded again', async () => {
  await open()
  replies = [refusal('nothing_to_fill')]
  receipt = undefined
  await push(fill)
  expect([main()!.includes('คำของเซิร์ฟเวอร์ nothing_to_fill'), button(fill), main()!.includes(unsure)]).toEqual([true, undefined, false])
})

test('BUY-04/S76 somebody voided the receipt before the press: it says so, and the button goes', async () => {
  await open()
  replies = [refusal('receipt_voided')]
  receipt = { ...receipt!, status: 'voided' }
  await push(fill)
  expect([main()!.includes('คำของเซิร์ฟเวอร์ receipt_voided'), button(fill)]).toEqual([true, undefined])
})

test('BUY-04/S77 what is left for another time is said before the press, and the next press is another request', async () => {
  receipt!.toFill = { lines: 200, partly: 0, later: 3 }
  await open()
  expect(main()).toContain('ปิดค้างได้ 203 รายการ')
  expect(button(fill)!.textContent).toBe(`${fill} 200 รายการ`)
  expect(main()).toContain('ทำได้ครั้งละ 200 รายการ เหลืออีก 3 รายการ')
  replies = [filled(200, 0, 3), filled(3)]
  receipt = { ...receipt!, toFill: { lines: 3, partly: 0, later: 0 } }
  await push(fill)
  expect(button(fill)!.textContent).toContain('3 รายการ')
  await push(fill)
  expect([sent.length, sent[0]!.key === sent[1]!.key, main()!.includes('ไม่มีรายการค้างแล้ว')]).toEqual([2, false, true])
})

test('BUY-04/S78 without an answer nobody knows, and the same goes again, also after the page was left', async () => {
  await open()
  await push(fill)
  expect([main()!.includes(unsure), main()!.includes('ติดต่อเซิร์ฟเวอร์ไม่ได้'), button(fill)]).toEqual([true, true, undefined])
  receipt = { ...receipt!, toFill: undefined } // it was recorded
  await push('ดูทุกใบ')
  await act(async () => { history.back() })
  await settle()
  expect(main()).toContain(unsure)
  replies = [refusal('busy', 503), refusal('forbidden', 403), filled(3)]
  await push('ส่งอีกครั้ง')
  expect([main()!.includes(unsure), main()!.includes('คำของเซิร์ฟเวอร์ busy'), main()!.includes('ติดต่อเซิร์ฟเวอร์ไม่ได้')]).toEqual([true, true, false])
  await push('ส่งอีกครั้ง')
  expect([main()!.includes(unsure), main()!.includes('คำของเซิร์ฟเวอร์ forbidden')]).toEqual([true, true])
  await push('ส่งอีกครั้ง')
  expect([main()!.includes(unsure), main()!.includes('ปิดค้างจากใบนี้แล้ว 3 รายการ'), sent.length, new Set(sent.map((each) => JSON.stringify(each))).size]).toEqual([false, true, 4, 1])
})

test('BUY-04/S86 what it filled was undone before it was sent again: it says so, and not that it is filled', async () => {
  await open()
  await push(fill)
  receipt = { ...receipt!, toFill: undefined }
  replies = [refusal('fill_undone')]
  await push('ส่งอีกครั้ง')
  expect([main()!.includes('คำของเซิร์ฟเวอร์ fill_undone'), main()!.includes(unsure), main()!.includes('ปิดค้างจากใบนี้แล้ว'), button(fill), button('ส่งอีกครั้ง')]).toEqual([true, false, false, undefined, undefined])
  await push('ดูทุกใบ')
  await act(async () => { history.back() })
  await settle()
  expect(main()).not.toContain(unsure)
})

test('BUY-04/S78 a scanner at the button presses nothing, and a person does', async () => {
  await open()
  button(fill)!.focus()
  await scan('2000000000022')
  expect(sent).toEqual([])
  replies = [filled(3)]
  await press('Enter')
  await settle()
  expect(sent.length).toBe(1)
})
