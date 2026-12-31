// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { LotMove, ProductLot } from '@/api/api.gen.schemas'
import { Round } from '@/ui/round'
import { choose, click, find, mount } from '@/ui/testing'
import { App } from './app'
import type { Right } from './menu'
import type { Selling } from './selling'

// Every lot of one product on the lots page, as in the program. Every name and number here is made up.
const move = (id: number, rest: Partial<LotMove> = {}): LotMove => ({ id, at: '2026-12-28T03:00:00Z', byName: 'สมมติ สอง', from: 'quarantined', to: 'sellable', qty: 2, reason: `เหตุสมมติ ${id}`, document: `stock.lot_move:${id}`, ...rest })
const lot: ProductLot = { id: 7, lotNo: 'MADE-UP 1', madeOn: null, expiresOn: '2099-12-31', isExpired: false, receivedAt: '2026-12-01T03:00:00Z', sellable: 1200, quarantined: 2, toDestroy: 1 }
const product = { id: 12, tradeName: 'Made-up A', nameTh: null, genericName: null, strengthText: '1 สมมติ', kind: null, legalClass: null, baseUnit: 'เม็ด', storagePlace: null, canSell: true, cannotSellBecause: [], isChecked: false, pictureId: null, pictureToCheck: false, version: 1 }
const gone: ProductLot = { ...lot, id: 5, lotNo: 'MADE-UP 5', sellable: 0, quarantined: 0, toDestroy: 0 }
const barcode = '0000000000017'
/** Not there: the server is busy. */
let lots: ProductLot[] | undefined
/** The pages of the lots with nothing left. Not there: the server is busy. */
let empty: Record<string, { lots: ProductLot[]; next?: number } | undefined>
let moves: Record<string, { moves: LotMove[]; next?: number } | undefined>
let asked: string[]
let sent: string[]
/** What comes of a move. Undefined: no answer. */
let onMove: (() => object) | undefined
/** There: a move is refused, as there is only so much. */
let left: number | undefined
/** How long the moves take to come. */
let wait: Promise<void> | undefined
/** Without a body: the server is busy. */
const of = (body: unknown) => new Response(JSON.stringify(body ?? { code: 'busy', message: 'ไม่ว่าง' }), { status: body ? 200 : 503 })

beforeEach(() => {
  lots = [lot, { ...lot, id: 8, lotNo: null, expiresOn: null, sellable: 0, toDestroy: 0 }]
  empty = { '': { lots: [gone, { ...gone, id: 4, lotNo: null, expiresOn: null }], next: 4 }, 4: { lots: [{ ...gone, id: 3, lotNo: 'MADE-UP 3' }] } }
  moves = { '': { moves: [] } }
  asked = []
  sent = []
  onMove = undefined
  left = undefined
  wait = undefined
  vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => {
    const { pathname, searchParams } = new URL(path, 'http://localhost')
    if (init.method === 'POST') {
      sent.push(`${path} ${init.body as string}`)
      if (!onMove) throw new TypeError('Failed to fetch')
      if (left !== undefined) return Response.json({ code: 'not_enough', message: 'ไม่พอ', available: left }, { status: 409 })
      return of(onMove())
    }
    asked.push(path)
    if (pathname.endsWith('/moves')) await wait
    if (pathname.endsWith('/moves')) return of(moves[searchParams.get('before') ?? ''])
    if (pathname === '/api/products/12/empty-lots') return of(empty[searchParams.get('before') ?? ''])
    if (pathname === '/api/products/12/lots') return of(lots && { canTake: 0, lots })
    if (pathname === '/api/products') return of({ products: ['made-up', barcode].includes(searchParams.get('q')!) && !searchParams.has('status') ? [product] : [] })
    if (pathname === '/api/products-to-receive') return of({ products: [{ ...product, units: [{ unitId: 1, unitName: 'เม็ด', unitFactor: 1, baseUnit: 'เม็ด' }] }] })
    if (pathname === '/api/expiring-lots') return of({ asOf: new Date().toISOString(), version: 'a', counts: { expired: 0, within30: 0, within60: 0, within90: 0, unknown: 0 }, lots: [] })
    return of(path === '/api/pending' ? [] : undefined)
  })
})
afterEach(() => vi.unstubAllGlobals())

const settle = (ms = 50) => act(async () => { await new Promise((done) => setTimeout(done, ms)) })
const both: Right[] = ['adjust-stock', 'receive-goods']
async function open(search: string, rights = both) {
  history.replaceState(null, '', `/stock/lots${search}`)
  await mount(<Round><App rights={new Set(rights)} shopId={1} selling={{ me: { id: 5, name: 'สมมติ สอง', rights: [] } } as unknown as Selling} /></Round>)
  await settle()
}
const main = () => find('main').textContent
const dialog = () => document.querySelector('[role=dialog]')?.textContent
const button = (name: string) => [...document.querySelectorAll('button')].findLast((each) => (each.getAttribute('aria-label') ?? each.textContent) === name)
const push = async (name: string) => { const one = button(name)!; one.focus(); await click(one); await settle() }
const field = (name: string) => document.getElementById([...document.querySelectorAll('label')].find((each) => each.textContent!.startsWith(name))!.htmlFor) as HTMLInputElement
const search = async (typed: string) => { await choose(field('ยิง Barcode'), typed); await settle(300); await settle() }

test.each(['made-up', barcode])('STK-05/S29 %s finds a product, and every lot of it that has something left is there', async (typed) => {
  await open('')
  await search(typed)
  await push('Made-up A 1 สมมติ')
  for (const said of ['Made-up A 1 สมมติ', 'แสดงเฉพาะ Lot ที่ยังมีของ', '2 Lot', 'Lot MADE-UP 1 · หมดอายุ 31 ธ.ค. 2642', 'ขายได้ 1,200 เม็ด · กัก 2 เม็ด · รอทำลาย 1 เม็ด', 'Lot ไม่ทราบ · หมดอายุ ไม่ทราบ']) expect(main()).toContain(said)
  expect(location.search).toBe('?product=12') // STK-05/S30: neither its name nor what was typed
  expect(document.activeElement).toBe(find('section[aria-label="Lot ของสินค้า"]'))
})

test('STK-05/S29 without a lot it says so, and without an answer it does not', async () => {
  lots = undefined
  await open('?product=12')
  expect(main()).toContain('ยังไม่รู้ว่ามี Lot ใดบ้าง')
  expect(main()).not.toContain('ไม่มี Lot')
  lots = []
  await push('ลองใหม่')
  expect(main()).toContain('ไม่มี Lot ที่ยังมีของในสาขานี้')
})

test('STK-05/S30 the address opens the same lots again, and going back finds the group', async () => {
  await open('?group=within60')
  await search('made-up')
  await push('Made-up A 1 สมมติ')
  await act(async () => { history.back() })
  await settle()
  expect(location.search).toBe('?group=within60')
  expect(main()).toContain('ไม่มี Lot ในกลุ่ม “ภายใน 60 วัน”')
  await act(async () => { history.forward() })
  await settle()
  expect(main()).toContain('Made-up A 1 สมมติ')
  await push('ดูตามวันหมดอายุ')
  expect(main()).toContain('ไม่มี Lot ในกลุ่ม “ภายใน 30 วัน”')
})

test('STK-05/S30 opened by its address it has its name and unit again', async () => {
  await open('?product=12')
  expect(main()).toContain('Made-up A 1 สมมติ')
  expect(main()).toContain('กัก 2 เม็ด')
})

test('STK-05/S30 who may not ask for the name sees its number, and searches again', async () => {
  await open('?product=12', ['adjust-stock'])
  for (const said of ['สินค้าเลข 12', 'โหลดชื่อสินค้านี้ไม่ได้', 'กัก 2 หน่วยฐาน']) expect(main()).toContain(said)
  expect(asked.filter((path) => path.startsWith('/api/products-to-receive'))).toEqual([])
  await search('made-up')
  await push('Made-up A 1 สมมติ')
  expect(main()).not.toContain('โหลดชื่อสินค้านี้ไม่ได้')
  expect(main()).toContain('กัก 2 เม็ด')
})

test('STK-05/S31 a lot that may be used for long is held from here, and the numbers are new', async () => {
  await open('?product=12')
  expect(button('กัก Made-up A ไม่ทราบ')).toBeUndefined()
  await push('กัก Made-up A MADE-UP 1')
  await choose(field('จำนวน'), '1200')
  await push('ถูกเรียกคืน')
  onMove = () => { lots = [{ ...lot, sellable: 0, quarantined: 1202 }]; return { moveId: 10, at: '2026-12-28T03:00:00Z' } }
  await push('กัก 1,200 เม็ด')
  expect(sent).toEqual(['/api/lots/7/move {"staffId":5,"from":"sellable","to":"quarantined","qty":1200,"reason":"ถูกเรียกคืน"}'])
  expect(dialog()).toBeUndefined()
  for (const said of ['กักแล้ว 1,200 เม็ด: Made-up A Lot MADE-UP 1', 'กัก 1,202 เม็ด · รอทำลาย 1 เม็ด', 'ไม่เหลือให้กัก']) expect(main()).toContain(said)
})

test('STK-05/S31 who may not adjust the stock sees the lots, and neither holds nor sees the moves', async () => {
  await open('?product=12', ['receive-goods'])
  expect(main()).toContain('ขายได้ 1,200 เม็ด')
  expect([button('กัก Made-up A MADE-UP 1'), button('ประวัติการย้าย Made-up A MADE-UP 1')]).toEqual([undefined, undefined])
})

test('STK-05/S32 the moves of a lot say who released it and when, also with nothing held any more', async () => {
  lots = [{ ...lot, quarantined: 0, toDestroy: 0 }]
  moves = { '': { moves: [move(9), move(8, { from: null, to: 'quarantined' })], next: 8 }, 8: { moves: [move(7, { to: null, byName: null })] } }
  await open('?product=12')
  await push('ประวัติการย้าย Made-up A MADE-UP 1')
  for (const said of ['แสดงการย้าย 2 ครั้ง ยังมีอีก', 'กัก → ขายได้ 2 เม็ด · 28 ธ.ค. 2569 10:00 · สมมติ สอง', 'เหตุ: เหตุสมมติ 9', 'นอกร้าน → กัก']) expect(main()).toContain(said)
  expect(main()).not.toContain('ของที่เหลือมาจากครั้งใด')
  await push('ดูครั้งก่อนหน้า')
  for (const said of ['แสดงการย้าย 3 ครั้ง ครบแล้ว', 'กัก → ออกจากร้าน 2 เม็ด', 'ไม่ทราบว่าใคร']) expect(main()).toContain(said)
})

test('STK-05/S32 a lot that never moved says so, and without an answer nobody knows', async () => {
  moves = {}
  await open('?product=12')
  await push('ประวัติการย้าย Made-up A MADE-UP 1')
  expect(main()).toContain('ยังไม่รู้ว่า Lot นี้เคยถูกย้ายหรือไม่')
  expect(main()).not.toContain('ไม่มีการย้าย')
  moves = { '': { moves: [] } }
  await push('ลองใหม่')
  expect(main()).toContain('ไม่มีการย้ายเข้าหรือออกจากที่กักและรอทำลาย')
})

test('STK-05/S33 the dialog tells of the last move, and asks again when there was no answer', async () => {
  await open('?product=12')
  await push('กัก Made-up A MADE-UP 1')
  expect(dialog()).toContain('ยังไม่เคยย้าย')
  await choose(field('จำนวน'), '3')
  await push('เสียหาย')
  moves = { '': { moves: [move(9, { from: 'sellable', to: 'quarantined', qty: 3 }), move(8)] } }
  await push('กัก 3 เม็ด')
  expect(dialog()).toContain('ไม่ทราบว่ากักแล้วหรือยัง')
  expect(dialog()).toContain('ย้ายล่าสุด: ขายได้ → กัก 3 เม็ด · 28 ธ.ค. 2569 10:00 · สมมติ สอง')
})

test('STK-05/S33 until the last move is known it says so, and moving is possible all the same', async () => {
  let come: (() => void) | undefined
  wait = new Promise((done) => { come = done })
  moves = {}
  await open('?product=12')
  await push('กัก Made-up A MADE-UP 1')
  expect(dialog()).toContain('กำลังดูการย้ายล่าสุด')
  come?.()
  await settle()
  expect(dialog()).toContain('ไม่ทราบว่ามีใครเพิ่งย้าย Lot นี้หรือไม่')
  await choose(field('จำนวน'), '3')
  await push('เสียหาย')
  onMove = () => ({ moveId: 10, at: '2026-12-28T03:00:00Z' })
  await push('กัก 3 เม็ด')
  expect(sent).toHaveLength(1)
  expect(dialog()).toBeUndefined()
})

test('STK-05/S34 the dialog of a lot from this list has the strength of the product and the last day of the lot', async () => {
  await open('?product=12')
  await push('กัก Made-up A MADE-UP 1')
  expect(dialog()).toContain('ความแรง 1 สมมติ · หมดอายุ 31 ธ.ค. 2642')
})

const reasons = () => [...main()!.matchAll(/เหตุ: เหตุสมมติ (\d+)/g)].map(([, id]) => Number(id))

test('STK-05/S36 when a later page of the moves fails, trying again gives every move once, with the newest', async () => {
  moves = { '': { moves: [move(9), move(8)], next: 8 }, 8: { moves: [move(7)], next: 7 }, 7: { moves: [move(6)] } }
  await open('?product=12')
  await push('ประวัติการย้าย Made-up A MADE-UP 1')
  await push('ดูครั้งก่อนหน้า')
  expect(reasons()).toEqual([9, 8, 7])
  // Somebody moved some of it, and the dialog asks for all of the moves again.
  moves = { '': { moves: [move(10), move(9)], next: 9 } }
  await push('กัก Made-up A MADE-UP 1')
  await push('ไม่ทำ')
  expect(main()).toContain('ประวัติที่เห็นอาจไม่ครบ')
  moves = { ...moves, 9: { moves: [move(8), move(7)], next: 7 }, 7: { moves: [move(6)] } }
  await push('ลองใหม่')
  expect(reasons()).toEqual([10, 9, 8, 7])
  expect(main()).toContain('แสดงการย้าย 4 ครั้ง ยังมีอีก')
  delete moves[7]
  await push('ดูครั้งก่อนหน้า')
  expect(main()).toContain('แสดงการย้าย 4 ครั้ง ยังมีอีก')
  moves[7] = { moves: [move(6)] }
  await push('ลองใหม่')
  expect(reasons()).toEqual([10, 9, 8, 7, 6])
  expect(main()).toContain('แสดงการย้าย 5 ครั้ง ครบแล้ว')
})

test('STK-05/S36 all moves were there, and asked for again they did not come: it does not say that these are all', async () => {
  moves = { '': { moves: [move(9)] } }
  await open('?product=12')
  await push('ประวัติการย้าย Made-up A MADE-UP 1')
  expect(main()).toContain('แสดงการย้าย 1 ครั้ง ครบแล้ว')
  moves = {}
  await push('กัก Made-up A MADE-UP 1')
  await push('ไม่ทำ')
  expect(main()).toContain('แสดงการย้าย 1 ครั้ง อาจไม่ครบ')
})

test('STK-05/S37 a lot that left the list keeps the number that was known last', async () => {
  await open('?product=12')
  await push('กัก Made-up A MADE-UP 1')
  await choose(field('จำนวน'), '1200')
  await push('เสียหาย')
  onMove = () => ({})
  for (const now of [1000, 0]) {
    left = now
    lots = now ? [{ ...lot, sellable: now }] : []
    await push('กัก 1,200 เม็ด')
    expect(dialog()).toContain(`ตอนนี้มีแค่ ${now.toLocaleString('en-US')} เม็ด`)
    expect(dialog()).toContain(`ตอนนี้มี ${now.toLocaleString('en-US')} เม็ด`)
  }
})

test('STK-05/S37 without an answer, and with nothing in the moves yet, it does not say that the lot never moved', async () => {
  await open('?product=12')
  await push('กัก Made-up A MADE-UP 1')
  await choose(field('จำนวน'), '3')
  await push('เสียหาย')
  await push('กัก 3 เม็ด')
  expect(dialog()).toContain('ยังไม่เห็นการย้ายของ Lot นี้ในประวัติ')
  expect(dialog()).not.toContain('ยังไม่เคยย้าย')
})

test('STK-05/S38 the same product picked again has its numbers of now', async () => {
  await open('?product=12')
  lots = [{ ...lot, sellable: 5 }]
  await search('made-up')
  await push('Made-up A 1 สมมติ')
  expect(main()).toContain('ขายได้ 5 เม็ด')
})

const ofEmpty = () => document.querySelector('section[aria-label="Lot ที่หมดแล้ว"]')?.textContent
const askedForEmpty = () => asked.filter((path) => path.includes('empty-lots'))

test('STK-05/S43 the lots with nothing left come when somebody asks, with who let them go, and cannot be moved', async () => {
  moves[''] = { moves: [move(9, { reason: 'ดูกล่องแล้ว' })] }
  await open('?product=12')
  expect(main()).toContain('แสดงเฉพาะ Lot ที่ยังมีของ')
  expect([main()?.includes('MADE-UP 5'), askedForEmpty().length]).toEqual([false, 0])
  await push('รวม Lot ที่หมดแล้ว')
  expect(main()).toContain('Lot ที่ยังมีของในสาขานี้ รวมที่กักและรอทำลาย อยู่ก่อน Lot ที่หมดแล้ว')
  expect(main()).not.toContain('แสดงเฉพาะ')
  for (const said of ['Lot MADE-UP 5 · หมดอายุ 31 ธ.ค. 2642', 'ไม่เหลือของแล้ว · รับเข้าเมื่อ 1 ธ.ค. 2569 10:00', 'Lot ไม่ทราบ · หมดอายุ ไม่ทราบ']) expect(ofEmpty()).toContain(said)
  expect(ofEmpty()).not.toMatch(/ขายได้|MADE-UP 1/)
  expect([button('กัก Made-up A MADE-UP 1'), button('กัก Made-up A MADE-UP 5')].map(Boolean)).toEqual([true, false])
  await push('ประวัติการย้าย Made-up A MADE-UP 5')
  expect(asked.at(-1)).toBe('/api/lots/5/moves')
  for (const said of ['กัก → ขายได้ 2 เม็ด', '28 ธ.ค. 2569 10:00 · สมมติ สอง', 'ดูกล่องแล้ว']) expect(ofEmpty()).toContain(said)
  await push('ซ่อน Lot ที่หมดแล้ว')
  expect(ofEmpty()).toBeUndefined()
  expect(main()).toContain('Lot MADE-UP 1')
})

test('STK-05/S44 page by page until all are there, and what came stays when the next does not', async () => {
  const { '': first, 4: second } = empty
  empty = {}
  await open('?product=12')
  await push('รวม Lot ที่หมดแล้ว')
  expect(ofEmpty()).toContain('ยังไม่รู้ว่ามี Lot ที่หมดแล้วหรือไม่')
  expect(ofEmpty()).not.toContain('ไม่มี Lot')
  empty = { '': first }
  await push('ลองใหม่')
  expect(ofEmpty()).toContain('แสดง 2 Lot ยังมีอีก')
  await push('ดูเพิ่ม')
  for (const said of ['Lot MADE-UP 5', 'แสดง 2 Lot', 'ที่เห็นอาจไม่ครบ']) expect(ofEmpty()).toContain(said)
  expect(ofEmpty()).not.toContain('ครบแล้ว')
  empty[4] = second
  await push('ลองใหม่')
  expect(ofEmpty()).toContain('แสดง 3 Lot อาจขาด Lot ที่เพิ่งหมดระหว่างโหลด')
  expect(ofEmpty()?.split('Lot MADE-UP 5')).toHaveLength(2)
  expect(ofEmpty()).toContain('Lot MADE-UP 3')
  empty = { '': { lots: [{ ...gone, id: 6, lotNo: 'MADE-UP 6' }, gone] } }
  await push('โหลดใหม่')
  expect(ofEmpty()).toContain('แสดง 2 Lot ครบแล้ว')
  expect(ofEmpty()).toContain('Lot MADE-UP 6')
})

test('STK-05/S44 a lot that has just run out is in one of the lists when the product is picked again or the first list is asked for again', async () => {
  empty = { '': { lots: [] } }
  await open('?product=12')
  await push('รวม Lot ที่หมดแล้ว')
  empty = { '': { lots: [gone] } }
  await search('made-up')
  await push('Made-up A 1 สมมติ')
  expect(ofEmpty()).toContain('Lot MADE-UP 5')
  lots = undefined
  await search('made-up')
  await push('Made-up A 1 สมมติ')
  empty = { '': { lots: [{ ...gone, id: 6, lotNo: 'MADE-UP 6' }] } }
  lots = []
  await push('ลองใหม่')
  expect(ofEmpty()).toContain('Lot MADE-UP 6')
})

test('STK-05/S44 there are none, also of a product with nothing at all', async () => {
  lots = []
  empty = { '': { lots: [] } }
  await open('?product=12')
  await push('รวม Lot ที่หมดแล้ว')
  expect(main()).toContain('ไม่มี Lot ที่ยังมีของในสาขานี้')
  expect(ofEmpty()).toContain('ไม่มี Lot ที่หมดแล้วในสาขานี้')
})

test('STK-05/S45 who may not adjust the stock is not offered them', async () => {
  await open('?product=12', ['receive-goods'])
  expect(main()).toContain('Lot MADE-UP 1')
  expect(button('รวม Lot ที่หมดแล้ว')).toBeUndefined()
  expect(askedForEmpty()).toEqual([])
})
