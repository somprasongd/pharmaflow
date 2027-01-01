// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { HeldLot, LotMove, LotMoveRequest } from '@/api/api.gen.schemas'
import { Round } from '@/ui/round'
import { choose, click, described, find, mount } from '@/ui/testing'
import { App } from './app'
import type { Right } from './menu'
import type { Selling } from './selling'

// The page of what is kept apart, and the lots page where it begins, as in the program. Every name and number here is made up.
type Reply = { status: number; body: unknown } | 'no answer'
let lots: Record<string, { lots: HeldLot[]; next?: string } | undefined>
let older: Record<string, { moves: LotMove[]; next?: number } | undefined>
let near: object[]
let replies: Reply[]
/** A move waits for its answer until the test calls what is in late. */
let isSlow: boolean
let late: (() => void)[]
let wait: Promise<void> | undefined
let sent: { path: string; key: string; body: LotMoveRequest }[]
const move = (id: number, rest: Partial<LotMove> = {}): LotMove => ({ id, at: '2026-12-28T03:00:00Z', byName: 'สมมติ สอง', from: 'sellable', to: 'quarantined', qty: 2, reason: `เหตุสมมติ ${id}`, document: `stock.lot_move:${id}`, ...rest })
const back = (id: number, condition?: string): LotMove => move(id, { from: null, document: `sale.sale_return_line:${id}`, reason: 'ลูกค้าคืน', ...(condition && { customerReturn: { billId: 41, billNo: 'A-000041', no: 'CN-1', condition } }) })
const held: HeldLot = { id: 7, productId: 1, tradeName: 'Made-up A', strengthText: '1 สมมติ', baseUnit: 'เม็ด', storagePlace: null, lotNo: 'MADE-UP 1', expiresOn: '2099-12-31', isExpired: false, quarantined: 1200, toDestroy: 3, moves: [move(9)], hasMoreMoves: false }
const expiring = { id: 7, tradeName: 'Made-up A', strengthText: null, baseUnit: 'เม็ด', storagePlace: null, lotNo: 'MADE-UP 1', expiresOn: '2026-12-31', isExpired: false, daysLeft: 3, sellable: 10, quarantined: 0, toDestroy: 0 }
/** Without a body: the server is busy. */
const of = (body: unknown, status = body ? 200 : 503) => new Response(JSON.stringify(body ?? { code: 'busy', message: 'ไม่ว่าง' }), { status })

beforeEach(() => {
  lots = { '': { lots: [held] } }
  older = {}
  near = [expiring]
  replies = []
  isSlow = false
  late = []
  vi.useRealTimers()
  wait = undefined
  sent = []
  vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => {
    if (init.method === 'POST') {
      sent.push({ path, key: new Headers(init.headers).get('Idempotency-Key')!, body: JSON.parse(init.body as string) })
      const reply = replies.shift() ?? 'no answer'
      if (isSlow) await new Promise<void>((go) => { late.push(go) })
      if (reply === 'no answer') throw new TypeError('Failed to fetch')
      return of(reply.body, reply.status)
    }
    if (path.startsWith('/api/held-lots')) await wait
    if (path.startsWith('/api/held-lots')) return of(lots[path.split('page=')[1] ?? ''])
    if (path.includes('/moves')) return of(older[path.split('before=')[1] ?? ''])
    if (path.startsWith('/api/expiring-lots')) return of({ asOf: new Date().toISOString(), version: 'a', counts: { expired: 0, within30: near.length, within60: 0, within90: 0, unknown: 0 }, lots: near })
    return of(path === '/api/pending' ? [] : undefined)
  })
})
afterEach(() => vi.unstubAllGlobals())

const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 50)) })
/** Returns how to put somebody else at the same page. */
async function open(path: string, rights: Right[], { isPharmacist = false } = {}) {
  history.replaceState(null, '', path)
  const page = (id: number) => <Round><App rights={new Set(rights)} shopId={1} selling={{ me: { id, name: 'สมมติ สอง', rights: isPharmacist ? ['dispense-controlled'] : [] } } as unknown as Selling} /></Round>
  const show = await mount(page(5))
  await settle()
  return (id: number) => show(page(id))
}
const main = () => find('main').textContent
const dialog = () => document.querySelector('[role=dialog]')?.textContent
// The dialog comes last in the page, and one of its buttons may have the words of the one that opened it.
const button = (name: string) => [...document.querySelectorAll('button')].findLast((each) => (each.getAttribute('aria-label') ?? each.textContent) === name)
const push = async (name: string) => { const one = button(name)!; one.focus(); await click(one); await settle() }
const field = (name: string) => document.getElementById([...document.querySelectorAll('label')].find((each) => each.textContent!.startsWith(name))!.htmlFor) as HTMLInputElement
const fill = async (qty: string, reason: string) => { await choose(field('จำนวน'), qty); await choose(field('เหตุผล'), reason) }
const done: Reply = { status: 200, body: { moveId: 10, at: '2026-12-28T03:00:00Z' } }
const refusal = (code: string, more: object = {}, status = 409): Reply => ({ status, body: { code, message: `คำของเซิร์ฟเวอร์ ${code}`, ...more } })
const notes = () => [...document.querySelectorAll('[role=dialog] li')].map((each) => each.textContent)

test('STK-05/S20 each lot says how much of it is held, why, and what nobody knows', async () => {
  lots[''] = { lots: [held, { ...held, id: 8, tradeName: 'Made-up B', strengthText: null, lotNo: null, expiresOn: null, moves: [move(4, { byName: null, to: 'made-up' }), move(3, { from: 'quarantined', to: null })] }] }
  await open('/stock/held', ['adjust-stock'])
  for (const said of ['แสดง 2 Lot ครบแล้ว', 'Made-up A 1 สมมติ', 'Lot MADE-UP 1 · หมดอายุ 31 ธ.ค. 2642', 'กัก 1,200 · รอทำลาย 3 เม็ด', 'ขายได้ → กัก 2 เม็ด · 28 ธ.ค. 2569 10:00 · สมมติ สอง', 'เหตุ: เหตุสมมติ 9']) expect(main()).toContain(said)
  for (const said of ['Made-up B ความแรงไม่ทราบ', 'Lot ไม่ทราบ · หมดอายุ ไม่ทราบ', 'ขายได้ → ไม่ทราบ', 'ไม่ทราบว่าใคร', 'กัก → ออกจากร้าน', 'ไม่ทราบว่าของที่เหลือมาจากครั้งใด']) expect(main()).toContain(said)
})

test('STK-05/S20 without anything held it says so, and without an answer it does not', async () => {
  lots = {}
  await open('/stock/held', ['adjust-stock'])
  expect(main()).toContain('ยังไม่รู้ว่ามีของที่กักหรือไม่')
  expect(main()).not.toContain('ไม่มีของที่กัก')
  lots = { '': { lots: [] } }
  await push('ลองใหม่')
  expect(main()).toContain('ไม่มีของที่กักหรือรอทำลาย')
})

test('STK-05/S21 what a customer brought back says its bill and how it was, or that this person may not know', async () => {
  lots[''] = { lots: [{ ...held, moves: [back(9, 'unchecked'), back(8, 'unsellable'), back(6)] }] }
  await open('/stock/held', ['adjust-stock', 'sell'])
  for (const said of ['นอกร้าน → กัก', 'ใบคืน CN-1 ของบิล A-000041 · สภาพที่ลงไว้: ยังไม่ตรวจ', 'สภาพที่ลงไว้: ขายต่อไม่ได้', 'มาจากใบคืน · สภาพที่ลงไว้: ไม่ทราบ เพราะคุณเปิดบิลนั้นไม่ได้']) expect(main()).toContain(said)
  await click(button('เปิดบิล A-000041')!)
  expect(location.pathname + location.search).toBe('/sale/bills?bill=41')
})

test('BIL-03/S87 a return without a reason that anybody knows says so, and one whose reason this person may not see says nothing', async () => {
  const [unknown, unseen] = [back(9, 'unchecked'), back(8, 'unsellable')]
  lots[''] = { lots: [{ ...held, moves: [{ ...unknown, customerReturn: { ...unknown.customerReturn!, isReasonUnknown: true } }, unseen] }] }
  await open('/stock/held', ['adjust-stock', 'sell'])
  expect(main()).toContain('สภาพที่ลงไว้: ยังไม่ตรวจ · เหตุผลในใบคืน: ไม่ทราบ')
  expect(main()?.split('เหตุผลในใบคืน')).toHaveLength(2)
})

test('STK-05/S22 the other lots and the older moves come page by page, also after one that failed', async () => {
  lots = { '': { lots: [{ ...held, hasMoreMoves: true }], next: 'p2' }, p2: { lots: [{ ...held, id: 8, tradeName: 'Made-up B' }] } }
  await open('/stock/held', ['adjust-stock'])
  await push('ดูครั้งก่อนหน้า')
  expect(main()).toContain('ประวัติที่เห็นอาจไม่ครบ')
  older = { 9: { moves: [move(8)], next: 8 }, 8: { moves: [move(7)] } }
  await push('ลองใหม่')
  expect(main()).toContain('แสดงการย้าย 2 ครั้ง ยังมีอีก')
  await push('ดูครั้งก่อนหน้า')
  expect(main()).toContain('แสดงการย้าย 3 ครั้ง ครบแล้ว')
  expect(main()).toContain('แสดง 1 Lot ยังมีอีก')
  await push('ดูเพิ่ม')
  expect(main()).toContain('แสดง 2 Lot ครบแล้ว')
})

test('STK-05/S23 a lot is held with three presses, and nothing is sent before it has a quantity and a reason', async () => {
  await open('/stock/lots', ['adjust-stock'])
  await push('กัก Made-up A MADE-UP 1')
  expect([field('จำนวน').value, document.activeElement === field('จำนวน')]).toEqual(['', true])
  expect(described(field('เหตุผล')).join()).toContain('อย่าใส่ชื่อหรือเรื่องของลูกค้า')
  await push('กัก')
  expect([described(field('จำนวน')).join().includes('ใส่จำนวนเต็ม'), described(field('เหตุผล')).join().includes('ใส่เหตุผล')]).toEqual([true, true])
  await choose(field('เหตุผล'), 'เหตุสมมติ')
  for (const qty of ['0', '1.5', '-1']) { await choose(field('จำนวน'), qty); await push(button('กัก') ? 'กัก' : 'กัก 0 เม็ด') }
  expect(sent).toEqual([])
  await push('ใกล้หมดอายุ')
  expect(field('เหตุผล').value).toBe('ใกล้หมดอายุ')
  await push('อื่น ๆ')
  expect([field('เหตุผล').value, document.activeElement === field('เหตุผล')]).toEqual(['', true])
  await choose(field('จำนวน'), '4')
  await push('ถูกเรียกคืน')
  replies = [done]
  await push('กัก 4 เม็ด')
  expect(sent).toEqual([{ path: '/api/lots/7/move', key: expect.stringMatching(/^[\da-f-]{36}$/), body: { staffId: 5, from: 'sellable', to: 'quarantined', qty: 4, reason: 'ถูกเรียกคืน' } }])
  expect(dialog()).toBeUndefined()
  expect(main()).toContain('กักแล้ว 4 เม็ด: Made-up A Lot MADE-UP 1')
})

test('STK-05/S23 an expired lot is held as expired, and one with nothing to hold has no button', async () => {
  near = [{ ...expiring, isExpired: true, daysLeft: -2 }, { ...expiring, id: 8, tradeName: 'Made-up B', sellable: 0, quarantined: 2 }]
  await open('/stock/lots', ['adjust-stock'])
  expect(button('กัก Made-up B MADE-UP 1')).toBeUndefined()
  expect(main()).toContain('ไม่เหลือให้กัก')
  await push('กัก Made-up A MADE-UP 1')
  expect([!!button('หมดอายุแล้ว'), !!button('ใกล้หมดอายุ')]).toEqual([true, false])
})

test('STK-05/S23 who may not adjust the stock gets no button', async () => {
  await open('/stock/lots', ['receive-goods'])
  expect(main()).toContain('Made-up A')
  expect(button('กัก Made-up A MADE-UP 1')).toBeUndefined()
})

test.each([['ปล่อยกลับไปขาย', 'quarantined', 'sellable'], ['ย้ายไปรอทำลาย', 'quarantined', 'to_destroy'], ['ย้ายกลับมากัก', 'to_destroy', 'quarantined']])('STK-05/S24 %s', async (name, from, to) => {
  await open('/stock/held', ['adjust-stock'], { isPharmacist: true })
  await push(name)
  expect(dialog()).toContain(`ตอนนี้มี ${from === 'to_destroy' ? '3' : '1,200'} เม็ด`)
  expect(notes()).toEqual([])
  await fill('2', 'ตรวจแล้ว')
  replies = [done]
  await push(`${name} 2 เม็ด`)
  expect(sent.map(({ body }) => body)).toEqual([{ staffId: 5, from, to, qty: 2, reason: 'ตรวจแล้ว' }])
  expect(main()).toContain(`${name}แล้ว 2 เม็ด`)
})

test('STK-05/S24 who is no pharmacist reads who can release it before they press, and why the server refused', async () => {
  lots[''] = { lots: [held, { ...held, id: 8, isExpired: true }] }
  await open('/stock/held', ['adjust-stock'])
  expect(main()).toContain('ปล่อยได้เฉพาะเภสัชกรของสาขา')
  const [first, expired] = [...document.querySelectorAll('button')].filter((each) => each.textContent === 'ปล่อยกลับไปขาย')
  expect([expired!.disabled, described(expired!)]).toEqual([true, ['ปล่อยไม่ได้ เพราะหมดอายุแล้ว']])
  await click(first!)
  await settle()
  expect(notes()).toEqual([expect.stringContaining('ปล่อยได้เฉพาะเภสัชกรของสาขา')])
  await fill('2', 'ตรวจแล้ว')
  replies = [refusal('needs_pharmacist', {}, 403)]
  await push('ปล่อยกลับไปขาย 2 เม็ด')
  expect(dialog()).toContain('คำของเซิร์ฟเวอร์ needs_pharmacistครั้งนี้ยังไม่ได้ย้าย')
})

test('STK-05/S25 what speaks against releasing it stands above the button, and so does what nobody looked at', async () => {
  lots[''] = { lots: [{ ...held, moves: [{ ...back(9, 'unsellable'), qty: 4 }, back(8, 'unchecked'), back(6)], hasMoreMoves: true }] }
  await open('/stock/held', ['adjust-stock'], { isPharmacist: true })
  await push('ปล่อยกลับไปขาย')
  expect(notes()).toEqual(['ใบคืนลงสภาพไว้ว่าขายต่อไม่ได้: CN-1 4 เม็ด', 'ใบคืนลงสภาพไว้ว่ายังไม่ตรวจ: CN-1 2 เม็ด', expect.stringContaining('ไม่ทราบสภาพ'), expect.stringContaining('ยังมีการย้ายก่อนหน้านี้')])
  await push('ไม่ทำ')
  await push('ย้ายไปรอทำลาย')
  expect(notes()).toEqual([])
})

test('STK-05/S25 it counts the older moves that were loaded, and says nothing of others when there are none', async () => {
  lots[''] = { lots: [{ ...held, expiresOn: null, moves: [move(9, { reason: 'ถูกเรียกคืน' }), back(8, 'made-up')], hasMoreMoves: true }] }
  older = { 8: { moves: [back(7, 'unsellable')] } }
  await open('/stock/held', ['adjust-stock'], { isPharmacist: true })
  await push('ดูครั้งก่อนหน้า')
  await push('ปล่อยกลับไปขาย')
  expect(notes()).toEqual(['ใบคืนลงสภาพไว้ว่าขายต่อไม่ได้: CN-1 2 เม็ด', 'ใบคืนลงสภาพไว้ว่าไม่ทราบ: CN-1 2 เม็ด', 'เคยแยกไว้ด้วยเหตุ “ถูกเรียกคืน”', 'ไม่ทราบวันหมดอายุ ดูวันที่กล่องก่อน'])
})

test('BUY-05/S48 what was apart before its receipt was corrected says that nobody knows why any more', async () => {
  const reason = 'มาจากการแก้ใบรับ RC-1 ซึ่งกักหรือรอทำลายไว้'
  lots[''] = { lots: [{ ...held, moves: [move(9, { from: null, document: 'purchase.goods_receipt_line:9', reason })] }] }
  await open('/stock/held', ['adjust-stock'], { isPharmacist: true })
  expect(main()).toContain('แก้ใบรับ → กัก')
  expect(main()).toContain(reason)
  await push('ปล่อยกลับไปขาย')
  expect(notes()).toEqual([expect.stringMatching(/^แยกไว้ตั้งแต่ก่อนแก้ใบรับ ไม่ทราบเหตุเดิม .*เรียกคืน/)])
})

const corrected = (causes?: LotMove[], rest: { isSure?: boolean; hasMore?: boolean } = {}) =>
  move(9, { from: null, document: 'purchase.goods_receipt_line:9', reason: 'มาจากการแก้ใบรับ RC-1 ซึ่งกักหรือรอทำลายไว้', ...(causes && { origin: { causes, isSure: true, hasMore: false, ...rest } }) })
const recall = move(3, { reason: 'ถูกเรียกคืน', byName: 'สมมติ คนกัก' })
const damaged = move(4, { reason: 'เสียหาย' })

test.each<[string, LotMove, string[], (string | RegExp)[], LotMove?]>([
  ['S50 S48 surely recalled', corrected([recall]), ['เหตุเดิมก่อนแก้ใบรับ', 'ถูกเรียกคืน', 'สมมติ คนกัก'], ['เคยแยกไว้ด้วยเหตุ “ถูกเรียกคืน”']],
  ['S50 S48 surely unsellable', corrected([back(3, 'unsellable')]), ['CN-1'], ['ใบคืนลงสภาพไว้ว่าขายต่อไม่ได้: CN-1 2 เม็ด']],
  ['S50 S48 one return in two parts', corrected([back(3, 'unsellable')]), ['CN-1'], ['ใบคืนลงสภาพไว้ว่าขายต่อไม่ได้: CN-1 2 เม็ด'], corrected([back(3, 'unsellable')])],
  ['S50 S48 surely unchecked', corrected([back(3, 'unchecked')]), ['CN-1'], ['ใบคืนลงสภาพไว้ว่ายังไม่ตรวจ: CN-1 2 เม็ด']],
  ['S50 S48 surely of a bill that this one may not open', corrected([back(3)]), [], [/ไม่ทราบสภาพ เพราะคุณเปิดบิลนั้นไม่ได้/]],
  ['S50 S48 surely damaged, as if nobody had corrected it', corrected([damaged]), ['เหตุเดิมก่อนแก้ใบรับ', 'เสียหาย'], []],
  ['S51 S48 one of three', corrected([recall, damaged, back(5, 'unsellable')], { isSure: false }), ['ไม่แน่ว่าเป็นข้อใด', 'ถูกเรียกคืน', 'เสียหาย', 'CN-1'],
    ['แยกไว้ตั้งแต่ก่อนแก้ใบรับ ไม่แน่ว่าด้วยเหตุใด ที่อาจใช่: “ถูกเรียกคืน”, “เสียหาย”, ใบคืน CN-1 สภาพที่ลงไว้: ขายต่อไม่ได้ ให้ดูของก่อน']],
  ['S51 S48 one that is known, and others', corrected([damaged, back(5)], { isSure: false, hasMore: true }), ['ไม่แน่ว่าเป็นข้อใด', 'ยังมีเหตุอื่นที่ไม่ได้แสดง'],
    ['แยกไว้ตั้งแต่ก่อนแก้ใบรับ ไม่แน่ว่าด้วยเหตุใด ที่อาจใช่: “เสียหาย”, ใบคืน สภาพที่ลงไว้: ไม่ทราบ, เหตุอื่นที่ไม่ได้แสดง ให้ดูของก่อน']],
  ['S50 S48 nobody knows', corrected(), ['ไม่ทราบเหตุเดิมก่อนแก้ใบรับ'], [/^แยกไว้ตั้งแต่ก่อนแก้ใบรับ ไม่ทราบเหตุเดิม .*เรียกคืน/]],
])('BUY-05/%s: the history and the box say so', async (_, last, history, box, other) => {
  lots[''] = { lots: [{ ...held, moves: [last, ...(other ? [{ ...other, id: 8 }] : [])] }] }
  await open('/stock/held', ['adjust-stock'], { isPharmacist: true })
  for (const said of ['แก้ใบรับ → กัก', ...history]) expect(main()).toContain(said)
  if (last.origin) expect(document.querySelector('[aria-label="เหตุเดิม"]')?.textContent).toContain('28 ธ.ค. 2569 10:00')
  expect(main().includes('ไม่แน่')).toBe(last.origin?.isSure === false)
  await push('ปล่อยกลับไปขาย')
  expect(notes()).toEqual(box.map((each) => (typeof each === 'string' ? each : expect.stringMatching(each))))
})

test.each<[string, LotMove[], LotMove[], string | undefined, boolean?]>([
  ['recalled', [move(9)], [move(3, { to: null }), recall], '“ถูกเรียกคืน”'],
  ['a return, and what was before a correction', [move(9)], [back(5, 'unsellable'), { ...corrected([damaged]), id: 6 }], 'ใบคืน CN-1 สภาพที่ลงไว้: ขายต่อไม่ได้, “เสียหาย”'],
  ['what this one has of it already', [corrected([damaged])], [damaged], undefined],
  ['S118 more than it got', [move(9)], [recall], '“ถูกเรียกคืน”, เหตุอื่นที่ไม่ได้แสดง', true],
  ['S118 more than it got of before a correction', [move(9)], [{ ...corrected([damaged], { hasMore: true }), id: 6 }], '“เสียหาย”, เหตุอื่นที่ไม่ได้แสดง'],
  ['S118 only that there are others', [corrected([damaged])], [damaged], 'เหตุอื่นที่ไม่ได้แสดง', true],
])('BUY-04/S115 before a release the box says why another lot with the same number was kept apart: %s', async (_, moves, sameLotMoves, why, hasMoreSameLotMoves) => {
  lots[''] = { lots: [{ ...held, moves, sameLotMoves, hasMoreSameLotMoves }] }
  await open('/stock/held', ['adjust-stock'], { isPharmacist: true })
  await push('ปล่อยกลับไปขาย')
  expect(notes()).toEqual(why ? [expect.stringMatching(/^อีก Lot หนึ่งที่เลขและวันหมดอายุเดียวกัน.*ให้ดูของก่อน$/)] : [])
  if (why) expect(notes()[0]).toContain(`ด้วยเหตุ: ${why} ของนี้`)
})

test('STK-05/S28 what came back since the page was loaded is there to read, and until then that nobody knows', async () => {
  await open('/stock/held', ['adjust-stock'], { isPharmacist: true })
  lots[''] = { lots: [{ ...held, quarantined: 6, moves: [back(10, 'unsellable'), move(9)] }] }
  wait = new Promise((ready) => { addEventListener('answer', () => ready(), { once: true }) })
  await push('ปล่อยกลับไปขาย')
  expect(notes()).toEqual([expect.stringMatching(/กำลังดูข้อมูลล่าสุด จึงยังไม่รู้/)])
  await fill('6', 'ตรวจแล้ว')
  dispatchEvent(new Event('answer'))
  await settle()
  expect(notes()).toEqual(['ใบคืนลงสภาพไว้ว่าขายต่อไม่ได้: CN-1 2 เม็ด'])
  expect(dialog()).toContain('ตอนนี้มี 6 เม็ด')
  expect([field('จำนวน').value, field('เหตุผล').value]).toEqual(['6', 'ตรวจแล้ว'])
})

test.each([
  ['not_enough', { available: 4 }, { quarantined: 4, moves: [back(10, 'unsellable')] }, 'ใบคืนลงสภาพไว้ว่าขายต่อไม่ได้: CN-1 2 เม็ด'],
  ['lot_expired', {}, { isExpired: true }, 'Lot นี้หมดอายุแล้ว ไม่มีใครปล่อยได้'],
  ['not_enough', { available: 0 }, undefined, 'ไม่พบ Lot นี้ในรายการล่าสุด จึงยังไม่รู้ว่ามีใบคืนหรือการย้ายเพิ่มหรือไม่'],
  ['not_enough', { available: 4 }, 'busy', 'ดูข้อมูลล่าสุดไม่ได้ จึงยังไม่รู้ว่ามีใบคืนหรือการย้ายเพิ่มหรือไม่'],
])('STK-05/S28 after %s %o it reads the lot again', async (code, more, now, said) => {
  await open('/stock/held', ['adjust-stock'], { isPharmacist: true })
  await push('ปล่อยกลับไปขาย')
  await fill('20', 'ตรวจแล้ว')
  lots[''] = now === 'busy' ? undefined : { lots: now ? [{ ...held, ...(now as object) }] : [] }
  replies = [refusal(code, more)]
  await push('ปล่อยกลับไปขาย 20 เม็ด')
  expect(notes()).toEqual([said])
  expect([field('จำนวน').value, field('เหตุผล').value]).toEqual(['20', 'ตรวจแล้ว'])
})

test('STK-05/S26 without an answer nobody knows, and the same goes again with the same key and the same person', async () => {
  const change = await open('/stock/held', ['adjust-stock'])
  await push('ย้ายไปรอทำลาย')
  await fill('2', 'เสียหาย')
  await push('ย้ายไปรอทำลาย 2 เม็ด')
  expect(dialog()).toContain('ไม่ทราบว่าย้ายไปรอทำลายแล้วหรือยัง')
  expect(dialog()).not.toContain('ยังไม่ได้ย้าย')
  expect([field('จำนวน').readOnly, field('เหตุผล').readOnly]).toEqual([true, true])
  await change(6)
  replies = [refusal('forbidden', {}, 403), refusal('asked_before')]
  await push('ส่งอีกครั้ง')
  expect(dialog()).toContain('ไม่ทราบว่าย้ายไปรอทำลายแล้วหรือยัง')
  expect(dialog()).not.toContain('ยังไม่ได้ย้าย')
  await push('ส่งอีกครั้ง')
  expect(sent).toEqual([sent[0], sent[0], sent[0]])
  expect(sent[0]!.body.staffId).toBe(5)
  expect(dialog()).toContain('ครั้งนี้ยังไม่ได้ย้าย') // the server looked for the key first
})

test('STK-05/S26 closed without an answer, the page still says that nobody knows', async () => {
  await open('/stock/held', ['adjust-stock'])
  await push('ย้ายไปรอทำลาย')
  await fill('2', 'เสียหาย')
  await push('ย้ายไปรอทำลาย 2 เม็ด')
  await push('ไม่ทำ')
  expect(main()).toContain('ไม่ทราบว่าย้ายไปรอทำลายแล้วหรือยัง: Made-up A Lot MADE-UP 1')
})

test('STK-05/S27 when there is less, it says how much there is now, and another request has another key', async () => {
  await open('/stock/held', ['adjust-stock'])
  await push('ย้ายไปรอทำลาย')
  await fill('20', 'เสียหาย')
  replies = [refusal('not_enough', { available: 4 }), done]
  await push('ย้ายไปรอทำลาย 20 เม็ด')
  for (const said of ['ตอนนี้มีแค่ 4 เม็ด', 'ครั้งนี้ยังไม่ได้ย้าย', 'ตอนนี้มี 4 เม็ด']) expect(dialog()).toContain(said)
  expect([field('จำนวน').value, field('เหตุผล').value]).toEqual(['20', 'เสียหาย'])
  await choose(field('จำนวน'), '4')
  await push('ย้ายไปรอทำลาย 4 เม็ด')
  expect(sent.map(({ body }) => body.qty)).toEqual([20, 4])
  expect(sent[0]!.key).not.toBe(sent[1]!.key)
})

test('STK-05/S34 two lots without a number are told apart by their last day, also in the dialog', async () => {
  lots[''] = { lots: [{ ...held, lotNo: null }, { ...held, id: 8, lotNo: null, strengthText: null, expiresOn: null }] }
  await open('/stock/held', ['adjust-stock'])
  const [first, second] = [...document.querySelectorAll('button')].filter((each) => each.textContent === 'ปล่อยกลับไปขาย')
  await click(first!)
  expect(dialog()).toContain('ความแรง 1 สมมติ · หมดอายุ 31 ธ.ค. 2642')
  await push('ไม่ทำ')
  await click(second!)
  expect(dialog()).toContain('ความแรง ไม่ทราบ · หมดอายุ ไม่ทราบ')
})

const goTo = async (path: string) => { await act(async () => { history.pushState(null, '', path); dispatchEvent(new PopStateEvent('popstate')) }); await settle() }
/** Only the clock on the wall: what waits goes on. */
const at = (time: string) => vi.setSystemTime(`2026-12-28T${time}:00Z`)
const sendTwo = async (...answers: Reply[]) => { replies = answers; await push('ย้ายไปรอทำลาย'); await fill('2', 'เสียหาย'); await push('ย้ายไปรอทำลาย 2 เม็ด') }
/** Whether the browser asks before the program is left. */
const asksFirst = () => !dispatchEvent(new Event('beforeunload', { cancelable: true }))

test.each([['there was no answer', false], ['the answer was still on its way', true]])('STK-05/S35 the page was left when %s: the same lot goes on with the same request, and it is moved once', async (_, isLate) => {
  at('03:00')
  await open('/stock/held', ['adjust-stock'])
  isSlow = isLate
  await sendTwo('no answer')
  isSlow = false
  replies = [done, done]
  at('04:00')
  await goTo('/stock/lots')
  expect(dialog()).toBeUndefined()
  await goTo('/stock/held')
  await push('ย้ายกลับมากัก')
  expect([field('จำนวน').value, asksFirst()]).toEqual(['', false]) // another way is another request
  await push('ไม่ทำ')
  await push('ย้ายไปรอทำลาย')
  for (const said of ['ไม่ทราบว่าย้ายไปรอทำลายแล้วหรือยัง', 'รายการนี้ส่งเมื่อ 28 ธ.ค. 2569 10:00 จำนวน 2 เม็ด']) expect(dialog()).toContain(said)
  expect([field('จำนวน').value, field('จำนวน').readOnly, field('เหตุผล').value, asksFirst()]).toEqual(['2', true, 'เสียหาย', true])
  await push('ส่งอีกครั้ง')
  expect(sent).toEqual([sent[0], sent[0]])
  // It says of when that was, and what is typed now is another move, also when it is the same.
  expect(dialog()).toContain('รายการที่ส่งเมื่อ 28 ธ.ค. 2569 10:00 ย้ายแล้ว: ย้ายไปรอทำลาย 2 เม็ด')
  expect(document.body.textContent).not.toContain('ย้ายไปรอทำลายแล้ว 2 เม็ด')
  expect([field('จำนวน').value, field('จำนวน').readOnly, field('เหตุผล').value, asksFirst()]).toEqual(['', false, '', false])
  await fill('2', 'เสียหาย')
  await push('ย้ายไปรอทำลาย 2 เม็ด')
  expect(sent[2]).toEqual({ ...sent[0], key: expect.not.stringMatching(sent[0]!.key) })
  expect(dialog()).toBeUndefined()
  expect(main()).toContain('ย้ายไปรอทำลายแล้ว 2 เม็ด')
})

test('STK-05/S35 sent again in the same dialog, it closes and says of when that was', async () => {
  at('03:00')
  await open('/stock/held', ['adjust-stock'])
  await sendTwo('no answer', done)
  await push('ส่งอีกครั้ง')
  expect(dialog()).toBeUndefined()
  expect(main()).toContain('รายการที่ส่งเมื่อ 28 ธ.ค. 2569 10:00 ย้ายแล้ว: ย้ายไปรอทำลาย 2 เม็ด')
})

test.each<[string, Reply[], string]>([['of the same move', ['no answer'], '2'], ['of a move after it', [done, 'no answer'], '5']])('STK-05/S35 an answer that comes late does not end the later try %s', async (_, then, qty) => {
  await open('/stock/held', ['adjust-stock'])
  isSlow = true
  await sendTwo(done)
  isSlow = false
  replies = [...then]
  await goTo('/stock/lots')
  await goTo('/stock/held')
  await push('ย้ายไปรอทำลาย')
  await push('ส่งอีกครั้ง')
  if (qty === '5') { await fill('5', 'เสียหาย'); await push('ย้ายไปรอทำลาย 5 เม็ด') }
  late[0]!()
  await settle()
  await push('ไม่ทำ')
  await push('ย้ายไปรอทำลาย')
  expect([field('จำนวน').value, field('จำนวน').readOnly]).toEqual([qty, true])
  replies = [done]
  await push('ส่งอีกครั้ง')
  expect(sent.at(-1)).toEqual(sent.at(-2))
})

/** With another round, as after the lock. */
const roundOf = (id: number) => <Round key={id}><App rights={new Set<Right>(['adjust-stock'])} shopId={1} selling={{ me: { id, name: 'สมมติ', rights: [] } } as unknown as Selling} /></Round>

test('STK-05/S35 after the lock the next person finds an empty dialog, and sends in their own name', async () => {
  history.replaceState(null, '', '/stock/held')
  const show = await mount(roundOf(5))
  await settle()
  await sendTwo('no answer')
  await show(roundOf(6))
  await settle()
  await push('ย้ายไปรอทำลาย')
  expect([field('จำนวน').value, field('จำนวน').readOnly, field('เหตุผล').value]).toEqual(['', false, ''])
  expect(dialog()).not.toContain('ไม่ทราบว่าย้ายไปรอทำลายแล้วหรือยัง')
  await fill('2', 'เสียหาย')
  await push('ย้ายไปรอทำลาย 2 เม็ด')
  expect([sent[1]!.body.staffId, sent[1]!.key === sent[0]!.key]).toEqual([6, false])
})

test('STK-05/S35 refused before the server looked for the key, it is still not known after the dialog was closed', async () => {
  await open('/stock/held', ['adjust-stock'])
  await sendTwo('no answer', refusal('forbidden', {}, 403))
  await push('ส่งอีกครั้ง')
  await push('ไม่ทำ')
  await push('ย้ายไปรอทำลาย')
  expect(dialog()).toContain('ไม่ทราบว่าย้ายไปรอทำลายแล้วหรือยัง')
})

test('STK-05/S35 after a refusal nothing is left to send again', async () => {
  await open('/stock/held', ['adjust-stock'])
  await sendTwo(refusal('forbidden', {}, 403))
  await push('ไม่ทำ')
  await push('ย้ายไปรอทำลาย')
  expect(field('จำนวน').value).toBe('')
})

test('STK-05/S37 a held lot that left the list keeps the number that was known last', async () => {
  await open('/stock/held', ['adjust-stock'], { isPharmacist: true })
  lots[''] = { lots: [{ ...held, quarantined: 1000 }] }
  await push('ปล่อยกลับไปขาย')
  await fill('1200', 'ตรวจแล้ว')
  lots[''] = { lots: [] }
  replies = [refusal('not_enough', { available: 0 })]
  await push('ปล่อยกลับไปขาย 1,200 เม็ด')
  for (const said of ['ตอนนี้มีแค่ 0 เม็ด', 'ตอนนี้มี 0 เม็ด']) expect(dialog()).toContain(said)
})
