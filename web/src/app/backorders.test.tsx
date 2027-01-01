// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Backorder, BackorderCount, BackorderFillRequest, BackorderLot, BackorderWhy } from '@/api/api.gen.schemas'
import { Round } from '@/ui/round'
import { choose, click, described, find, mount, press, scan } from '@/ui/testing'
import { App } from './app'
import type { Right } from './menu'
import type { Selling } from './selling'

// What was sold before it was received, as in the program. Every name and number here is made up.
type Reply = { status: number; body: unknown } | 'no answer'
const one: Backorder = { id: 7, productId: 3, tradeName: 'Made-up A', strengthText: '1 สมมติ', baseUnit: 'เม็ด', qty: 1200, soldAt: '2026-12-28T20:00:00Z', boxExpiresOn: '2027-12-31', why: 'not_enough' }
const lot: BackorderLot = { lotId: 11, lotNo: 'MADE-UP 1', expiresOn: '2027-12-31', isExpired: false, receivedOn: '2026-12-01', recordedOn: '2026-12-02', qty: 5, unfit: [] }
const unfit: BackorderLot = { ...lot, lotId: 12, lotNo: null, expiresOn: null, receivedOn: '2026-12-30', qty: 9000, unfit: ['lot_day_unknown', 'received_after_sale'] }
/** By what the page asks for after the path. */
let pages: Record<string, Reply | { backorders: Backorder[]; counts?: BackorderCount[]; next?: string }>
let lots: Reply
let replies: Reply[]
let asked: string[]
let sent: { path: string; key: string; body: BackorderFillRequest }[]
const of = (reply: Reply | undefined) => {
  if (!reply || reply === 'no answer') throw new TypeError('Failed to fetch')
  return new Response(JSON.stringify(reply.body), { status: reply.status })
}
const ok = (body: unknown): Reply => ({ status: 200, body })
const refusal = (code: string, more: object = {}, status = 409): Reply => ({ status, body: { code, message: `คำของเซิร์ฟเวอร์ ${code}`, ...more } })
const lotsOf = (...its: BackorderLot[]) => ok({ backorder: one, lots: its })

beforeEach(() => {
  pages = { '': { backorders: [one], counts: [{ why: 'not_enough', count: 1 }] } }
  lots = lotsOf(unfit, lot)
  replies = []
  asked = []
  sent = []
  vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => {
    if (init.method === 'POST') {
      sent.push({ path, key: new Headers(init.headers).get('Idempotency-Key')!, body: JSON.parse(init.body as string) })
      return of(replies.shift())
    }
    asked.push(path)
    if (path.endsWith('/lots')) return of(lots)
    if (!path.startsWith('/api/backorders')) return of(path === '/api/pending' ? ok([]) : refusal('busy', {}, 503))
    const page = pages[decodeURIComponent(path.split('?')[1] ?? '')]
    return of(page && typeof page === 'object' && 'backorders' in page ? ok({ counts: [], ...page }) : page)
  })
})
afterEach(() => vi.unstubAllGlobals())

const settle = (ms = 50) => act(async () => { await new Promise((done) => setTimeout(done, ms)) })
async function open(rights: Right[] = ['receive-goods'], path = '/stock/receipts?view=backorders') {
  history.replaceState(null, '', path)
  await mount(<Round><App rights={new Set(rights)} shopId={1} selling={{ me: { id: 5, name: 'สมมติ สอง', rights: [] } } as unknown as Selling} /></Round>)
  await settle()
}
const main = () => find('main').textContent
const dialogs = () => document.querySelectorAll('[role=dialog], [role=alertdialog]')
const dialog = () => dialogs()[0]?.textContent
const button = (name: string) => [...document.querySelectorAll('button')].findLast((each) => each.textContent === name)
const push = async (name: string) => { const its = button(name)!; its.focus(); await click(its); await settle() }
const field = (name: string) => document.getElementById([...document.querySelectorAll('label')].find((each) => each.textContent!.startsWith(name))!.htmlFor) as HTMLInputElement
const radios = () => [...document.querySelectorAll<HTMLElement>('[role=radio]')]
const take = async (name: string) => { await click(radios().find((each) => each.textContent!.includes(name))!); await settle() }
const chosen = () => radios().filter((each) => each.getAttribute('aria-checked') === 'true').length
const box = () => find('[role=dialog] [role=checkbox]')
const tick = () => click(find('[role=dialog] input[type=checkbox]')) // a click on the box itself counts twice in happy-dom
const goes = () => [...document.querySelectorAll('main li button')].map((each) => each.textContent)

test('BUY-04/S42 each one says what was sold, how much waits, when, and what the seller read on the box', async () => {
  pages[''] = { backorders: [one, { ...one, id: 8, tradeName: 'Made-up B', strengthText: null, boxExpiresOn: null }] }
  await open()
  for (const said of ['Made-up A 1 สมมติ', 'ค้าง 1,200 เม็ด', 'ขาย 29 ธ.ค. 2569 03:00 · วันบนกล่อง 31 ธ.ค. 2570', 'Made-up B ความแรงไม่ทราบ', 'วันบนกล่อง ไม่ทราบ']) expect(main()).toContain(said)
  expect(asked.some((path) => path.startsWith('/api/goods-receipts'))).toBe(false)
  await click([...document.querySelectorAll<HTMLElement>('[role=tab]')].find((each) => each.textContent === 'ใบรับ')!)
  expect(location.search).toBe('')
})

test('BUY-04/S42 the number of a bill opens it only for who opens bills', async () => {
  pages[''] = { backorders: [{ ...one, bill: { billId: 41, billNo: 'A-000041' } }, { ...one, id: 8 }, { ...one, id: 9, bill: { billId: 42, billNo: null } }] }
  await open(['receive-goods', 'sell'])
  expect(goes().filter((name) => name!.startsWith('เปิดบิล'))).toEqual(['เปิดบิล A-000041', 'เปิดบิล ที่ไม่ทราบเลข'])
  await push('เปิดบิล A-000041')
  expect(location.pathname + location.search).toBe('/sale/bills?bill=41')
})

test('BUY-04/S42 who opens no bills reads the number, and who receives no goods gets no tab', async () => {
  pages[''] = { backorders: [{ ...one, bill: { billId: 41, billNo: 'A-000041' } }] }
  await open()
  expect([main()!.includes('บิล A-000041'), button('เปิดบิล A-000041')]).toEqual([true, undefined])
  asked = []
  document.body.replaceChildren()
  await open(['pay-suppliers'])
  expect([document.querySelector('[role=tab]'), asked.filter((path) => path.startsWith('/api/backorders'))]).toEqual([null, []])
})

test('BUY-04/S43 words, a reason and the next page each ask the server, and the counts stand with the reasons', async () => {
  const counts: BackorderCount[] = [{ why: 'not_received', count: 1100 }, { why: 'not_enough', count: 1 }]
  pages = {
    '': { backorders: [one], counts, next: 'p2' },
    'page=p2': { backorders: [{ ...one, id: 8, tradeName: 'Made-up B' }], counts },
    'why=not_enough': { backorders: [one], counts },
    'q=made&why=not_enough': { backorders: [], counts: [] },
  }
  await open()
  expect([...field('เหตุที่ยังค้าง').querySelectorAll('option')].map((each) => each.textContent)).toEqual(['ทุกเหตุ (1,101)', 'ในระบบไม่มีของสินค้านี้เหลือ (1,100)', 'มีของที่ใช้ได้ไม่ครบจำนวน (1)'])
  expect(main()).toContain('แสดง 1 รายการ ยังมีอีก')
  await push('ดูเพิ่ม')
  expect([main()!.includes('แสดง 2 รายการ ครบแล้ว'), main()!.includes('Made-up B')]).toEqual([true, true])
  await choose(field('เหตุที่ยังค้าง'), 'not_enough')
  await settle()
  expect([location.search, main()!.includes('แสดง 1 รายการ ครบแล้ว')]).toEqual(['?view=backorders&why=not_enough', true])
  await choose(field('ค้นสินค้า'), ' made ')
  await settle(300)
  await settle()
  expect(main()).toContain('ไม่พบ “made” ในรายการที่ค้างด้วยเหตุนี้')
})

test('BUY-04/S43 loading, nothing there, a server that cannot and no connection are four different things', async () => {
  const none = 'ไม่มีของที่ขายไปแล้วและยังไม่รู้ Lot'
  pages[''] = refusal('busy', {}, 503)
  await open()
  expect([main()!.includes('คำของเซิร์ฟเวอร์ busy'), main()!.includes('ยังไม่รู้ว่ามีของที่ค้างหรือไม่'), main()!.includes(none)]).toEqual([true, true, false])
  pages[''] = 'no answer'
  await push('ลองใหม่')
  expect([main()!.includes('ติดต่อเซิร์ฟเวอร์ไม่ได้'), main()!.includes('คำของเซิร์ฟเวอร์'), main()!.includes(none)]).toEqual([true, false, false])
  pages[''] = { backorders: [] }
  await push('ลองใหม่')
  expect([main()!.includes(none), main()!.includes('ติดต่อเซิร์ฟเวอร์ไม่ได้')]).toEqual([true, false])
  vi.stubGlobal('fetch', () => new Promise(() => {}))
  document.body.replaceChildren()
  await open()
  expect([main()!.includes('กำลังโหลด…'), main()!.includes(none)]).toEqual([true, false])
})

test('BUY-04/S43 how many there are of a reason is not told as none while nobody knows', async () => {
  const names = () => [...field('เหตุที่ยังค้าง').querySelectorAll('option')].map((each) => each.textContent)
  pages = { '': { backorders: [one], counts: [{ why: 'not_enough', count: 7 }] }, 'why=not_enough': 'no answer' }
  await open()
  await choose(field('เหตุที่ยังค้าง'), 'not_enough')
  await settle()
  const unknown = ['ทุกเหตุ', 'มีของที่ใช้ได้ไม่ครบจำนวน']
  expect([names(), main()!.includes('ยังไม่รู้ว่ามีของที่ค้างหรือไม่')]).toEqual([unknown, true])
  vi.stubGlobal('fetch', () => new Promise(() => {}))
  document.body.replaceChildren()
  await open(undefined, '/stock/receipts?view=backorders&why=not_enough')
  expect(names()).toEqual(unknown)
})

const [pick, receive, heldPage, lotsPage] = ['เลือก Lot', 'ไปหน้ารับเข้า', 'ไปหน้าของที่กัก', 'ไปหน้า Lot ที่ไม่ทราบวันหมดอายุ']
test.each<[string, string, string[]]>([
  ['merged', 'สินค้านี้รวมเข้ากับสินค้าอื่นแล้ว', []],
  ['not_received', 'ในระบบไม่มีของสินค้านี้เหลือ', [receive]],
  ['only_held', 'ที่เหลืออยู่ถูกกักหรือรอทำลาย', [receive, heldPage]],
  ['undone_by_hand', 'คนถอนออกจาก Lot ที่มีแล้ว', [pick, receive]],
  ['named_other_lot', 'คนขายบอกว่าหยิบ Lot อื่น', [pick]],
  ['named_lot_was_held', 'คนขายบอก Lot นี้เอง แต่ตอนบิลมาถึง Lot ถูกกักอยู่', [pick]],
  ['box_day_differs', 'ถ้าคีย์วันของ Lot ผิด แก้ได้จากใบรับของ Lot นั้น', [pick]],
  ['lot_day_unknown', 'แต่ Lot ที่มีไม่ทราบวันหมดอายุ', [pick, lotsPage]],
  ['expired_before_sale', 'Lot ที่มีหมดอายุก่อนวันที่ขาย', [pick, receive]],
  ['received_after_sale', 'ของที่มีรับเข้าหลังวันที่ขาย', [pick]],
  ['not_enough', 'มีของที่ใช้ได้ไม่ครบจำนวน', [pick, receive]],
  ['fits_now', 'มี Lot ที่ใช้ได้แล้ว', [pick]],
  ['made-up', 'ไม่ทราบเหตุ', []],
])('BUY-04/S44 %s says why and where to go on', async (why, said, buttons) => {
  pages[''] = { backorders: [{ ...one, why: why as BackorderWhy }] }
  await open(['receive-goods', 'adjust-stock'])
  expect(find('main li').textContent).toContain(said)
  expect(goes()).toEqual(buttons)
})

test('BUY-04/S44 who may not adjust the stock gets no way to what is held, and the others lead there', async () => {
  pages[''] = { backorders: [{ ...one, why: 'only_held' }, { ...one, id: 8, why: 'lot_day_unknown' }] }
  await open()
  expect(goes()).toEqual([receive, pick, lotsPage])
  await push(lotsPage!)
  expect(location.pathname + location.search).toBe('/stock/lots?group=unknown')
})

test('BUY-04/S45 a lot says what is known of it, and none is chosen, also when there is one', async () => {
  lots = lotsOf(unfit)
  await open()
  await push('เลือก Lot')
  for (const said of ['Lot ไม่ทราบ', 'หมดอายุ ไม่ทราบ · รับเข้า 30 ธ.ค. 2569 · เหลือ 9,000 เม็ด', 'มีข้อที่ต้องดู 2 ข้อ']) expect(dialog()).toContain(said)
  expect(chosen()).toBe(0)
  await push('มาจาก Lot นี้')
  expect([dialog()!.includes('เลือก Lot ที่ขายไปก่อน'), document.activeElement === radios()[0], sent]).toEqual([true, true, []])
})

test('BUY-04/S45 BUY-04/S46 a day of receipt that nobody knows is not told as known', async () => {
  lots = lotsOf({ ...unfit, receivedOn: null, recordedOn: '2026-12-30', unfit: ['named_lot_was_held', 'received_after_sale'] })
  await open()
  await push('เลือก Lot')
  expect(dialog()).toContain('รับเข้า ไม่ทราบ (เข้าระบบ 30 ธ.ค. 2569) · เหลือ')
  await take('ไม่ทราบ')
  for (const said of ['คนขายบอก Lot นี้เอง แต่ตอนบิลมาถึง Lot ถูกกักอยู่', 'ไม่ทราบวันที่รับ เข้าระบบเมื่อ 30 ธ.ค. 2569 หลังวันที่ขาย (29 ธ.ค. 2569)']) expect(dialog()).toContain(said)
})

test('BUY-04/S45 it begins with what there is of the two, and takes no more than either', async () => {
  await open()
  await push('เลือก Lot')
  expect(radios().map((each) => each.textContent!.includes('MADE-UP 1'))).toEqual([true, false]) // nothing speaks against it
  await take('ไม่ทราบ')
  expect(field('จำนวน').value).toBe('1200')
  await take('MADE-UP 1')
  expect(field('จำนวน').value).toBe('5')
  for (const [typed, said] of [['6', 'Lot นี้มีแค่ 5 เม็ด'], ['1201', 'ค้างแค่ 1,200 เม็ด'], ['0', 'ใส่จำนวนเต็ม'], ['1.5', 'ใส่จำนวนเต็ม'], ['', 'ใส่จำนวนเต็ม']] as const) {
    await choose(field('จำนวน'), typed)
    await click([...document.querySelectorAll('button')].findLast((each) => each.textContent!.startsWith('มาจาก Lot นี้'))!)
    expect([typed, described(field('จำนวน')).join().includes(said), document.activeElement === field('จำนวน')]).toEqual([typed, true, true])
  }
  expect(sent).toEqual([])
  await choose(field('จำนวน'), '4')
  replies = [ok({ fillId: 1, at: '2026-12-31T03:00:00Z' })]
  asked = []
  await push('มาจาก Lot นี้ 4 เม็ด')
  expect(sent).toEqual([{ path: '/api/backorders/7/fill', key: expect.stringMatching(/.{16}/), body: { staffId: 5, lotId: 11, qty: 4, unfit: [] } }])
  expect([dialogs().length, main()!.includes('บอก Lot แล้ว 4 เม็ด: Made-up A มาจาก Lot MADE-UP 1'), asked.includes('/api/backorders')]).toEqual([0, true, true])
})

test('BUY-04/S110 what customers brought back has to be moved from the lot that somebody chose, and it says how much and where', async () => {
  await open()
  await push('เลือก Lot')
  await take('MADE-UP 1')
  replies = [ok({ fillId: 1, at: '2026-12-31T03:00:00Z', toKeepApart: 1200 })]
  await push('มาจาก Lot นี้ 5 เม็ด')
  expect(main()).toContain('มาจาก Lot MADE-UP 1 · ต้องย้าย 1,200 เม็ด จาก Lot นี้ไปที่กัก')
})

test('BUY-04/S46 what speaks against a lot is accepted once, in the same dialog, and again for another lot', async () => {
  const other: BackorderLot = { ...lot, lotId: 13, lotNo: 'MADE-UP 3', isExpired: true, unfit: ['named_other_lot', 'box_day_differs', 'expired_before_sale'] }
  lots = lotsOf(unfit, other)
  await open()
  await push('เลือก Lot')
  await take('MADE-UP 3')
  for (const said of ['หมดอายุแล้ว', 'คนขายบอกว่าหยิบ Lot อื่น', 'วันหมดอายุไม่ตรงกับบนกล่องที่คนขายใส่ (31 ธ.ค. 2570)', 'หมดอายุก่อนวันที่ขาย (29 ธ.ค. 2569)']) expect(dialog()).toContain(said)
  await tick()
  expect(box().getAttribute('aria-checked')).toBe('true')
  await take('ไม่ทราบ')
  for (const said of ['ไม่ทราบวันหมดอายุของ Lot นี้ แต่คนขายใส่วันบนกล่องไว้ (31 ธ.ค. 2570)', 'รับเข้าเมื่อ 30 ธ.ค. 2569 หลังวันที่ขาย (29 ธ.ค. 2569)']) expect(dialog()).toContain(said)
  expect(box().getAttribute('aria-checked')).toBe('false')
  await take('MADE-UP 3') // and back
  expect(box().getAttribute('aria-checked')).toBe('false')
  await take('ไม่ทราบ')
  await push('มาจาก Lot นี้ 1,200 เม็ด')
  expect([dialogs().length, dialog()!.includes('อ่านข้อที่ต้องดู แล้วติ๊กช่องนี้ถ้าใช่ Lot นี้'), sent]).toEqual([1, true, []])
  await tick()
  replies = [ok({ fillId: 1, at: '2026-12-31T03:00:00Z' })]
  await push('มาจาก Lot นี้ 1,200 เม็ด')
  expect(sent.map(({ body }) => body)).toEqual([{ staffId: 5, lotId: 12, qty: 1200, unfit: ['lot_day_unknown', 'received_after_sale'] }])
})

test('BUY-04/S46 the keys alone do it, and a scanner neither chooses a lot nor confirms one', async () => {
  lots = lotsOf(lot)
  await open()
  button('เลือก Lot')!.focus()
  await press('Enter')
  await settle()
  radios()[0]!.focus()
  await scan('2000000000022')
  expect([chosen(), sent]).toEqual([0, []])
  await press(' ')
  await settle()
  expect(chosen()).toBe(1)
  button('มาจาก Lot นี้ 5 เม็ด')!.focus()
  await scan('2000000000022')
  expect([dialogs().length, sent]).toEqual([1, []])
  replies = [ok({ fillId: 1, at: '2026-12-31T03:00:00Z' })]
  await press('Enter')
  await settle()
  expect([dialogs().length, sent.length]).toEqual([0, 1])
})

test('BUY-04/S47 without an answer nobody knows, and the same goes again with the same key, also in a dialog opened again', async () => {
  await open()
  await push('เลือก Lot')
  await take('MADE-UP 1')
  await push('มาจาก Lot นี้ 5 เม็ด')
  expect([dialog()!.includes('ไม่ทราบว่าบอก Lot แล้วหรือยัง'), radios().length]).toEqual([true, 0])
  await push('ไม่ทำ')
  expect(main()).toContain('ไม่ทราบว่าบอก Lot แล้วหรือยัง: Made-up A 5 เม็ด')
  expect(main()).toContain('ถ้าล็อกจอหรือโหลดหน้าใหม่ไปแล้ว ให้ดูจำนวนที่ค้างก่อนเลือกใหม่')
  lots = refusal('backorder_filled') // it was recorded, and nothing waits any more
  await push('เลือก Lot')
  expect(dialog()).toContain('5 เม็ด มาจาก Lot MADE-UP 1')
  replies = [refusal('busy', {}, 503), ok({ fillId: 1, at: '2026-12-31T03:00:00Z' })]
  await push('ส่งอีกครั้ง')
  expect(dialog()).toContain('ไม่ทราบว่าบอก Lot แล้วหรือยัง')
  await push('ส่งอีกครั้ง')
  expect([sent.length, new Set(sent.map((each) => JSON.stringify(each))).size, dialogs().length]).toEqual([3, 1, 0])
})

test('BUY-04/S47 after a lost answer, only a refusal that looked for the key ends the not knowing', async () => {
  await open()
  await push('เลือก Lot')
  await take('MADE-UP 1')
  await push('มาจาก Lot นี้ 5 เม็ด')
  replies = [refusal('forbidden', {}, 403), refusal('not_enough', { available: 2 })]
  await push('ส่งอีกครั้ง')
  expect([dialog()!.includes('คำของเซิร์ฟเวอร์ forbidden'), dialog()!.includes('ไม่ทราบว่าบอก Lot แล้วหรือยัง'), dialog()!.includes('ครั้งนี้ยังไม่ได้บันทึก')]).toEqual([true, true, false])
  await push('ส่งอีกครั้ง')
  expect([dialog()!.includes('ไม่ทราบว่าบอก'), dialog()!.includes('ครั้งนี้ยังไม่ได้บันทึก'), new Set(sent.map(({ key }) => key)).size]).toEqual([false, true, 1])
})

test('BUY-04/S47 what was recorded and undone since is not told as done, and another lot can be chosen', async () => {
  await open()
  await push('เลือก Lot')
  await take('MADE-UP 1')
  await push('มาจาก Lot นี้ 5 เม็ด')
  replies = [refusal('fill_undone', { available: 1200 })]
  await push('ส่งอีกครั้ง')
  for (const said of ['บันทึกไปแล้ว แต่ถูกถอนในภายหลัง ตอนนี้ค้าง 1,200 เม็ด', 'เลือกใหม่ได้']) expect(dialog()).toContain(said)
  expect([dialog()!.includes('ไม่ทราบว่าบอก'), dialog()!.includes('ครั้งนี้ยังไม่ได้บันทึก'), main()!.includes('บอก Lot แล้ว 5 เม็ด'), radios().length]).toEqual([false, true, false, 2])
})

test('BUY-04/S47 why it was refused is said also when nothing waits any more', async () => {
  await open()
  await push('เลือก Lot')
  await take('MADE-UP 1')
  await push('มาจาก Lot นี้ 5 เม็ด')
  lots = refusal('backorder_filled')
  replies = [refusal('forbidden', {}, 403), refusal('fill_undone', { available: 0 })]
  await push('ส่งอีกครั้ง')
  for (const said of ['คำของเซิร์ฟเวอร์ forbidden', 'ไม่ทราบว่าบอก Lot แล้วหรือยัง']) expect(dialog()).toContain(said)
  await push('ส่งอีกครั้ง')
  for (const said of ['รายการนี้ไม่ค้างแล้ว', 'แต่ถูกถอนในภายหลัง ตอนนี้ค้าง 0 เม็ด']) expect(dialog()).toContain(said)
  expect(dialog()).not.toContain('เลือกใหม่ได้')
})

test.each<[string, Reply, Reply, string[]]>([
  ['took of the lot', refusal('not_enough', { available: 2 }), lotsOf({ ...lot, qty: 2 }), ['ตอนนี้ Lot นี้มีแค่ 2 เม็ด', 'ครั้งนี้ยังไม่ได้บันทึก', 'เหลือ 2 เม็ด']],
  ['filled a part', refusal('backorder_filled', { available: 3 }), ok({ backorder: { ...one, qty: 3 }, lots: [lot] }), ['ตอนนี้ค้างแค่ 3 เม็ด', 'ค้าง 3 เม็ด']],
  ['changed the lot', refusal('unfit_other', { unfit: ['lot_day_unknown'] }), lotsOf({ ...lot, expiresOn: null, unfit: ['lot_day_unknown'] }), ['คำของเซิร์ฟเวอร์ unfit_other', 'ไม่ทราบวันหมดอายุของ Lot นี้']],
  ['filled it all', refusal('backorder_filled', { available: 0 }), refusal('backorder_filled'), ['รายการนี้ไม่ค้างแล้ว', 'มีคนบอก Lot หรือลูกค้าคืนไปก่อน']],
])('BUY-04/S47 somebody %s first: it says how it is now, and another try has another key', async (_, reply, then, said) => {
  await open()
  await push('เลือก Lot')
  await take('MADE-UP 1')
  replies = [reply]
  lots = then
  await push('มาจาก Lot นี้ 5 เม็ด')
  for (const each of said) expect(dialog()).toContain(each)
  expect(dialog()).not.toContain('ไม่ทราบว่าบอก')
  if (!radios().length) return expect([button('ไม่ทำ'), dialogs()[0]!.contains(document.activeElement)]).toEqual([undefined, true]) // the button had it
  await choose(field('จำนวน'), '1')
  if (document.querySelector('[role=dialog] [role=checkbox]')) await tick()
  await push('มาจาก Lot นี้ 1 เม็ด')
  expect([sent.length, sent[0]!.key === sent[1]!.key]).toEqual([2, false])
})

test('BUY-04/S47 the focus stays on the page when what opened the dialog is gone with what somebody did first', async () => {
  await open()
  await push('เลือก Lot')
  await take('MADE-UP 1')
  ;[replies, lots, pages['']] = [[refusal('backorder_filled', { available: 0 })], refusal('backorder_filled'), { backorders: [] }]
  await push('มาจาก Lot นี้ 5 เม็ด')
  expect(button('เลือก Lot')).toBeUndefined()
  await push('ปิด')
  expect([dialogs().length, document.activeElement?.textContent]).toEqual([0, 'แสดง 0 รายการ ครบแล้ว'])
})

test('BUY-04/S47 lots that cannot be loaded, or that are not there, are not a choice', async () => {
  lots = refusal('busy', {}, 503)
  await open()
  await push('เลือก Lot')
  expect([dialog()!.includes('จึงยังเลือกไม่ได้'), button('มาจาก Lot นี้')]).toEqual([true, undefined])
  lots = lotsOf()
  await push('ลองใหม่')
  expect([dialog()!.includes('ตอนนี้ไม่มี Lot ที่เลือกได้'), button('มาจาก Lot นี้')]).toEqual([true, undefined])
})
