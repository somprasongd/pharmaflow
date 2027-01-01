// @vitest-environment happy-dom
import { QueryClient } from '@tanstack/react-query'
import { act } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Backorder, BackorderEnd } from '@/api/api.gen.schemas'
import { getGetProductQueryKey, getListProductsQueryKey } from '@/api/catalog'
import { getGetBillQueryKey, getListBillsQueryKey } from '@/api/sale'
import { getListBackorderEndsQueryKey, getListBackorderFillsQueryKey, getListBackordersQueryKey, getListProductBalancesQueryKey } from '@/api/stock'
import { showNew } from '@/features/stock/backorder-lot'
import { Round } from '@/ui/round'
import { choose, click, described, find, mount, press, scan, settled } from '@/ui/testing'
import { App } from './app'
import type { Right } from './menu'
import type { Selling } from './selling'

// Saying that no receipt will bring in what was sold, as in the program. Every name and number here is made up.
type Reply = { status: number; body: unknown } | 'no answer'
const one: Backorder = { id: 7, productId: 3, tradeName: 'Made-up A', strengthText: '1 สมมติ', baseUnit: 'เม็ด', qty: 1200, soldAt: '2026-12-28T20:00:00Z', boxExpiresOn: null, why: 'not_enough' }
const end: BackorderEnd = { id: 30, backorderId: 7, at: '2026-12-30T03:00:00Z', staffId: 4, staffName: 'สมมติ สาม', productId: 3, tradeName: 'Made-up A', strengthText: '1 สมมติ', baseUnit: 'เม็ด', soldAt: '2026-12-28T20:00:00Z', qty: 1200, reason: 'นับผิด สมมติ', canUndoQty: 1200 }
const undo: BackorderEnd = { ...end, id: 31, undoes: 30, staffId: 5, staffName: null, reason: 'เลิกผิด สมมติ', canUndoQty: 0 }
const ok = (body: unknown): Reply => ({ status: 200, body })
const refusal = (code: string, more: object = {}, status = 409): Reply => ({ status, body: { code, message: `คำของเซิร์ฟเวอร์ ${code}`, ...more } })
const done = (qty: number) => ok({ endId: 31, at: '2026-12-31T03:00:00Z', qty })
let waiting: Backorder[]
/** By what the page asks for after the path. */
let ends: Record<string, Reply>
let replies: (Reply | Promise<Reply>)[]
let asked: string[]
let sent: { path: string; key: string; body: unknown }[]

beforeEach(() => {
  waiting = [one]
  ends = { '': ok({ ends: [end] }) }
  replies = []
  asked = []
  sent = []
  vi.stubGlobal('fetch', async (path: string, init: RequestInit = {}) => {
    let reply: Reply | undefined
    if (init.method === 'POST') {
      sent.push({ path, key: new Headers(init.headers).get('Idempotency-Key')!, body: JSON.parse(init.body as string) })
      reply = await replies.shift()
    } else {
      asked.push(path)
      reply = path.startsWith('/api/backorder-ends') ? ends[path.split('?')[1] ?? ''] : path.startsWith('/api/backorders') ? ok({ backorders: waiting, counts: [] }) : path.startsWith('/api/backorder-fills') ? ok({ fills: [] }) : refusal('busy', {}, 503)
    }
    if (!reply || reply === 'no answer') throw new TypeError('Failed to fetch')
    return new Response(JSON.stringify(reply.body), { status: reply.status })
  })
})
afterEach(() => vi.unstubAllGlobals())

const settle = () => act(settled)
const both: Right[] = ['receive-goods', 'adjust-stock']
const page = (rights: Right[] = both, id = 5) => <Round key={id}><App rights={new Set(rights)} shopId={1} selling={{ me: { id, name: 'สมมติ สอง', rights: [] } } as unknown as Selling} /></Round>
async function open(why = '', rights?: Right[]) {
  history.replaceState(null, '', `/stock/receipts?view=backorders${why && `&why=${why}`}`)
  const show = await mount(page(rights))
  await settle()
  return async (next: ReturnType<typeof page>) => { await show(next); await settle() }
}
const main = () => find('main').textContent
const dialogs = () => document.querySelectorAll('[role=dialog], [role=alertdialog]')
const dialog = () => dialogs()[0]?.textContent
const buttons = (within: string) => [...document.querySelectorAll(`${within} button`)].map((each) => each.textContent)
const button = (name: string) => [...document.querySelectorAll('button')].findLast((each) => each.textContent === name)
const push = async (name: string) => { const its = button(name)!; its.focus(); await click(its); await settle() }
const field = (name: string) => document.getElementById([...document.querySelectorAll('label')].find((each) => each.textContent!.startsWith(name))!.htmlFor) as HTMLInputElement
const [does, qty, why, view, takeBack, whyBack] = ['เลิกค้าง', 'จำนวนที่เลิกค้าง', 'เหตุผลที่เลิกค้าง', 'เลิกค้างแล้ว', 'ย้อนการเลิกค้าง', 'เหตุผลที่ย้อน'] as const
const isLost = 'ไม่ทราบว่าเลิกค้างแล้วหรือยัง'
const askedEnds = () => asked.filter((path) => path.startsWith('/api/backorder-ends'))
/** What the dialog has in it, and whether it goes on with something sent before. */
const filledIn = () => [field(qty).value, field(why).value, dialog()!.includes(isLost)]
/** Opens the dialog and fills it in. */
async function begin(count = '5', reason = 'x1') {
  await push(does)
  await choose(field(qty), count)
  await choose(field(why), reason)
}

test('BUY-04/S102 who may adjust the stock gets a third view, and a last and least way with each one that waits', async () => {
  await open()
  expect([buttons('[aria-label="รายการที่จะดู"]'), buttons('main li'), askedEnds()]).toEqual([['ยังค้าง', 'ปิดแล้ว', view], ['เลือก Lot', 'ไปหน้ารับเข้า', does], []])
  const look = (name: string) => button(name)!.className
  expect([look(does) === look('เลือก Lot'), look(does) === look('ไปหน้ารับเข้า'), look(does).includes('bg-'), look(does).includes('border-transparent')]).toEqual([false, false, look(does).includes('hover:bg-'), true])
  await push(view)
  expect([location.search, button(view)!.getAttribute('aria-pressed'), askedEnds().length]).toEqual(['?view=backorders&why=ended', 'true', 1])
})

test('BUY-04/S102 who may only receive goods gets neither, and typing the address asks nothing', async () => {
  await open('ended', ['receive-goods'])
  expect([buttons('[aria-label="รายการที่จะดู"]'), buttons('main li'), button('ยังค้าง')!.getAttribute('aria-pressed'), askedEnds()]).toEqual([['ยังค้าง', 'ปิดแล้ว'], ['เลือก Lot', 'ไปหน้ารับเข้า'], 'true', []])
})

test('BUY-04/S103 before the press it says what comes of it, and nothing goes without a reason or with a number that cannot be', async () => {
  await open()
  await push(does)
  for (const said of ['เลิกค้าง: Made-up A 1 สมมติ', 'ค้าง 1,200 เม็ด · ขาย 29 ธ.ค. 2569 03:00', 'ทุนของส่วนนี้จะเป็น “ไม่ทราบ” และใบรับที่มาทีหลังจะไม่ตัดให้']) expect(dialog()).toContain(said)
  expect([field(qty).value, described(field(why)).join().includes('อย่าใส่ชื่อหรือเรื่องของลูกค้า')]).toEqual(['1200', true])
  await choose(field(why), '  ')
  await push('เลิกค้าง 1,200 เม็ด')
  expect([described(field(why)).join().includes('ใส่เหตุผลที่เลิกค้าง'), document.activeElement === field(why)]).toEqual([true, true])
  await choose(field(why), 'x1')
  for (const [typed, said] of [['1201', 'ค้างแค่ 1,200 เม็ด'], ['0', 'ใส่จำนวนเต็ม'], ['1.5', 'ใส่จำนวนเต็ม'], ['', 'ใส่จำนวนเต็ม']] as const) {
    await choose(field(qty), typed)
    await click(find('[role=dialog] [type=submit]'))
    await settle()
    expect([typed, described(field(qty)).join().includes(said), document.activeElement === field(qty)]).toEqual([typed, true, true])
  }
  expect(sent).toEqual([])
})

test('BUY-04/S103 BUY-04/S109 the keys alone do it, a scanner does not, and then everything that shows it is asked again', async () => {
  await open()
  button(does)!.focus()
  await press('Enter')
  await settle()
  expect(document.activeElement).toBe(field(qty))
  await choose(field(qty), '5')
  field(why).focus()
  await scan('2000000000022')
  await settle()
  expect([dialogs().length, sent]).toEqual([1, []])
  await choose(field(why), ' นับผิด สมมติ ')
  button('เลิกค้าง 5 เม็ด')!.focus()
  replies = [done(5)]
  ;[waiting, asked] = [[], []]
  await press('Enter')
  await settle()
  expect(sent).toEqual([{ path: '/api/backorders/7/end', key: expect.stringMatching(/.{16}/), body: { staffId: 5, qty: 5, reason: 'นับผิด สมมติ' } }])
  expect([dialogs().length, main()!.includes('เลิกค้างแล้ว 5 เม็ด: Made-up A'), asked.includes('/api/backorders'), find('main').contains(document.activeElement)]).toEqual([0, true, true, true])
})

test('BUY-04/S104 each says what, how many, when, who and why, and what became of it', async () => {
  ends = { '': ok({ ends: [undo, { ...end, canUndoQty: 0 }], next: 30 }), 'before=30': ok({ ends: [{ ...end, id: 20, canUndoQty: 1000 }, { ...end, id: 19, canUndoQty: 0, strengthText: null }] }) }
  await open('ended')
  expect(main()).toContain('แสดง 2 รายการ ยังมีอีก')
  await push('ดูเพิ่ม')
  const all = [...document.querySelectorAll('main li')].map((each) => each.textContent!)
  for (const [i, ...said] of [
    [0, 'Made-up A 1 สมมติ', 'ย้อนการเลิก กลับมาค้าง 1,200 เม็ด', 'ไม่ทราบว่าใคร ย้อนเมื่อ 30 ธ.ค. 2569 10:00 · เหตุผล: เลิกผิด สมมติ'],
    [1, 'เลิกค้าง 1,200 เม็ด', 'ขาย 29 ธ.ค. 2569 03:00', 'สมมติ สาม เลิกเมื่อ 30 ธ.ค. 2569 10:00 · เหตุผล: นับผิด สมมติ', 'ย้อนแล้ว'],
    [2, 'ย้อนได้ 1,000 เม็ด เพราะลูกค้าคืนแล้วบางส่วน'],
    [3, 'ความแรงไม่ทราบ', 'ลูกค้าคืนส่วนนี้ครบแล้ว'],
  ] as const) for (const each of said) expect(all[i]).toContain(each)
  expect([all.map((each) => each.includes('ย้อนแล้ว')), all.map((each) => each.includes('ลูกค้าคืนส่วนนี้ครบแล้ว')), buttons('main li')]).toEqual([[false, true, false, false], [false, false, false, true], [takeBack]])
})

test('BUY-04/S104 loading, nothing there, a server that cannot and no connection are four different things', async () => {
  const [none, unknown] = ['ยังไม่มีใครเลิกค้าง', 'ยังไม่รู้ว่ามีรายการที่เลิกค้างหรือไม่']
  ends = { '': refusal('busy', {}, 503) }
  await open('ended')
  for (const [next, ...said] of [[undefined, 'คำของเซิร์ฟเวอร์ busy', unknown], ['no answer', 'ติดต่อเซิร์ฟเวอร์ไม่ได้', unknown], [ok({ ends: [] }), none]] as const) {
    if (next) { ends[''] = next; await push('ลองใหม่') }
    for (const each of said) expect(main()).toContain(each)
    expect(main()!.includes(none)).toBe(said[0] === none)
  }
  vi.stubGlobal('fetch', () => new Promise(() => {}))
  document.body.replaceChildren()
  await open('ended')
  expect([main()!.includes('กำลังโหลด…'), main()!.includes(none)]).toEqual([true, false])
})

test('BUY-04/S105 taking it back says how many wait again, needs a reason, and tells what the server really did', async () => {
  await open('ended')
  await push(takeBack)
  expect([dialog()!.includes('1,200 เม็ด กลับมาค้าง'), document.activeElement === field(whyBack)]).toEqual([true, true])
  await push('ย้อน 1,200 เม็ด')
  expect([described(field(whyBack)).join().includes('ใส่เหตุผลที่ย้อน'), sent]).toEqual([true, []])
  await choose(field(whyBack), ' เลิกผิด สมมติ ')
  ends[''] = ok({ ends: [undo, { ...end, canUndoQty: 0 }] })
  replies = [done(1100)] // a customer brought some back meanwhile
  await push('ย้อน 1,200 เม็ด')
  expect(sent).toEqual([{ path: '/api/backorder-ends/30/undo', key: expect.stringMatching(/.{16}/), body: { staffId: 5, reason: 'เลิกผิด สมมติ' } }])
  expect([main()!.includes('ย้อนแล้ว: Made-up A กลับมาค้าง 1,100 เม็ด'), buttons('main li'), find('main').contains(document.activeElement)]).toEqual([true, [], true])
})

test.each<[string, string, string, Reply, string[]]>([
  ['taken back', 'ended', takeBack, refusal('nothing_to_undo'), ['ไม่มีอะไรให้ย้อนแล้ว', 'คำของเซิร์ฟเวอร์ nothing_to_undo']],
  ['ended', '', does, refusal('backorder_filled', { available: 0 }), ['ไม่มีอะไรให้เลิกค้างแล้ว', 'ตอนนี้ค้าง 0 เม็ด']],
])('BUY-04/S105 BUY-04/S108 somebody was first, and nothing is left to be %s: it says so, and there is nothing to press', async (_, at, opens, reply, said) => {
  await open(at)
  await push(opens)
  await choose(field('เหตุผล'), 'x1')
  replies = [reply]
  await click(find('[role=dialog] [type=submit]'))
  await settle()
  for (const each of said) expect(dialog()).toContain(each)
  expect([document.querySelector('[role=dialog] input'), document.querySelector('[role=dialog] [type=submit]'), dialogs()[0]!.contains(document.activeElement)]).toEqual([null, null, true])
})

test('BUY-04/S107 two presses send it once', async () => {
  await open()
  await begin()
  let answer!: (reply: Reply) => void
  replies = [new Promise((soon) => { answer = soon })]
  const submit = find('[role=dialog] [type=submit]')
  await act(async () => { submit.click(); submit.click() })
  await click(submit)
  await act(async () => answer(done(5)))
  await settle()
  expect([sent.length, dialogs().length]).toEqual([1, 0])
})

const tab = (name: string) => click([...document.querySelectorAll<HTMLElement>('[role=tab]')].find((each) => each.textContent === name)!)
const leaves = () => { const event = new Event('beforeunload', { cancelable: true }); dispatchEvent(event); return !event.defaultPrevented }

test('BUY-04/S107 without an answer nobody knows, and the same goes again with the same key, also after another view and another page', async () => {
  await open()
  await begin()
  expect(leaves()).toBe(true)
  await push('เลิกค้าง 5 เม็ด')
  expect([dialog()!.includes(isLost), field(qty).readOnly, field(why).readOnly, leaves()]).toEqual([true, true, true, false])
  await push('ไม่ทำ')
  for (const said of [`${isLost}: Made-up A 5 เม็ด`, 'ดูที่ “เลิกค้างแล้ว” ว่าบันทึกแล้วหรือยัง']) expect(main()).toContain(said)
  await push(view)
  expect(main()).not.toContain(isLost)
  await push('ยังค้าง')
  await tab('ใบรับ')
  await settle()
  await tab('ค้างรับเข้า')
  await settle()
  await push(does)
  expect([dialog()!.includes(isLost), field(qty).value, field(why).value]).toEqual([true, '5', 'x1'])
  replies = [refusal('busy', {}, 503), refusal('forbidden', {}, 403), done(5)]
  await push('ส่งอีกครั้ง')
  await push('ส่งอีกครั้ง') // a refusal that did not look for the key does not tell
  expect([dialog()!.includes(isLost), dialog()!.includes('คำของเซิร์ฟเวอร์ forbidden'), dialog()!.includes('ครั้งนี้ยังไม่ได้บันทึก')]).toEqual([true, true, false])
  await push('ส่งอีกครั้ง')
  expect([sent.length, new Set(sent.map((each) => JSON.stringify(each))).size, dialogs().length]).toEqual([4, 1, 0])
})

test.each([[1200, 'ตอนนี้ค้าง 1,200 เม็ด เลิกใหม่ได้'], [3, 'ตอนนี้ค้าง 3 เม็ด เลิกใหม่ได้'], [0, 'ตอนนี้ค้าง 0 เม็ด']])('BUY-04/S129 no answer, somebody took it back, and the same goes again: it says so and that %i wait, not that it ended', async (left, said) => {
  await open()
  await begin()
  await push('เลิกค้าง 5 เม็ด')
  replies = [refusal('end_undone', { available: left }), done(left)]
  await push('ส่งอีกครั้ง')
  expect(dialog()).toContain(`การเลิกค้างนี้บันทึกไปแล้ว แต่มีคนย้อนในภายหลัง ${said}`)
  expect([dialog()!.includes(isLost), main()!.includes('เลิกค้างแล้ว 5 เม็ด'), new Set(sent.map(({ key }) => key)).size, leaves(), dialogs()[0]!.contains(document.activeElement)]).toEqual([false, false, 1, true, true])
  if (!left) return expect([document.querySelector('[role=dialog] [type=submit]'), dialog()!.includes('เลิกใหม่ได้')]).toEqual([null, false])
  await choose(field(qty), `${left}`)
  await click(find('[role=dialog] [type=submit]'))
  await settle()
  expect([sent.length, new Set(sent.map(({ key }) => key)).size, dialogs().length]).toEqual([3, 2, 0])
})

test('BUY-04/S108 fewer wait than when it was opened: it says how many, keeps what was typed, and another try has another key', async () => {
  await open()
  await begin('1000', 'นับผิด สมมติ')
  replies = [refusal('backorder_filled', { available: 900 }), done(900)]
  await push('เลิกค้าง 1,000 เม็ด')
  for (const said of ['ตอนนี้ค้าง 900 เม็ด', 'ครั้งนี้ยังไม่ได้บันทึก']) expect(dialog()).toContain(said)
  expect([field(qty).value, field(why).value, described(field(qty)).join().includes('ค้างแค่ 900 เม็ด'), document.activeElement === field(qty)]).toEqual(['1000', 'นับผิด สมมติ', true, true])
  await push('เลิกค้าง 1,000 เม็ด')
  expect(sent.length).toBe(1)
  await choose(field(qty), '900')
  await push('เลิกค้าง 900 เม็ด')
  expect([sent.map(({ body }) => (body as { qty: number }).qty), sent[0]!.key === sent[1]!.key, dialogs().length]).toEqual([[1000, 900], false, 0])
})

test('BUY-04/S108 who loses the right while waiting still learns what came of it, and then has no way to it', async () => {
  const show = await open('ended')
  await push(takeBack)
  await choose(field(whyBack), 'x1')
  let answer!: (reply: Reply) => void
  replies = [new Promise((soon) => { answer = soon })]
  await push('ย้อน 1,200 เม็ด')
  asked = []
  await show(page(['receive-goods']))
  expect([dialogs().length, button(view)]).toEqual([1, undefined])
  await act(async () => answer(refusal('forbidden', {}, 403)))
  await settle()
  for (const said of ['คำของเซิร์ฟเวอร์ forbidden', 'ครั้งนี้ยังไม่ได้บันทึก']) expect(dialog()).toContain(said)
  await push('ไม่ทำ')
  expect([dialogs().length, buttons('main li').includes(does), askedEnds(), find('main').contains(document.activeElement)]).toEqual([0, false, [], true])
})

test('BUY-04/S109 somebody else unlocks the screen: nothing of the one before is there, and a late answer does nothing', async () => {
  const show = await open()
  await begin('5', 'ของคนก่อน สมมติ')
  let answer!: (reply: Reply) => void
  replies = [new Promise((soon) => { answer = soon })]
  await push('เลิกค้าง 5 เม็ด')
  await show(page(both, 6))
  expect(dialogs().length).toBe(0)
  await push(does) // before the answer, while what was sent is still not known
  expect(filledIn()).toEqual(['1200', '', false])
  asked = []
  await act(async () => answer(done(5)))
  await settle()
  expect([filledIn(), document.body.textContent!.includes('เลิกค้างแล้ว 5 เม็ด'), asked, sent.length]).toEqual([['1200', '', false], false, [], 1])
})

test('BUY-04/S109 every view of it, the bills and what there is of a product count as old after it', () => {
  const client = new QueryClient()
  const keys = [getListBackordersQueryKey(), getListBackorderFillsQueryKey(), getListBackorderEndsQueryKey(), getListBillsQueryKey(), getGetBillQueryKey(41), getListProductsQueryKey(), getGetProductQueryKey(3), getListProductBalancesQueryKey()]
  for (const key of keys) client.setQueryData([...key], {})
  void showNew(client)
  expect(keys.filter((key) => !client.getQueryState([...key])!.isInvalidated)).toEqual([])
})
