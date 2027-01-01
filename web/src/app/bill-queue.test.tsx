// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { BillQueueEntry, BillQueueKept } from '@/api/api.gen.schemas'
import { choose, click, find, mount, settled, until } from '@/ui/testing'
import { Program } from './program'

const whole = (why: string) => ({ why, lines: 0, isOfBill: true })
const inLines = (why: string, lines: number) => ({ why, lines, isOfBill: false })
const bill = (id: number, more: Partial<BillQueueEntry> = {}): BillQueueEntry => ({
  ref: `made-up ${id}`, since: `2026-12-01T03:00:0${id}Z`, lastClosing: null, billId: id, no: `A1-${id}`, soldAt: '2026-12-01T03:00:00Z', receivedAt: '2026-12-01T03:01:00Z', deviceId: 1, deviceName: 'เครื่องสมมติ',
  sellerId: 2, sellerName: 'สมมติ สอง', series: null, totalSatang: 10000, serverTotalSatang: 10000, reasonCounts: [inLines('history_unchecked', 1)], reasons: [], lines: [], lineCount: 0, kept: [], ...more,
})
const kept = (why: string, more: Partial<BillQueueKept> = {}): BillQueueKept => ({ why, receivedAt: '2026-12-01T03:01:00Z', deviceId: 1, deviceName: 'เครื่องสมมติ', series: null, seq: null, bytes: 1234, isReadable: false, no: null, soldAt: null, sellerId: null, sellerName: null, totalSatang: null, ...more })
const noBill = bill(3, { billId: null, no: null, soldAt: null, totalSatang: null, serverTotalSatang: null, reasonCounts: [], kept: [kept('unreadable')] })
const line = { line: 1, name: 'สินค้าสมมติ', unitName: 'กล่อง', qty: 2, totalSatang: 5000, discountSatang: 0, serverTotalSatang: 4000, serverDiscountSatang: 0 }

let rights: string[]
let pages: BillQueueEntry[][]
let asked: string[]
let sent: { ref: string; reason: string }[]
/** What the next presses get. Undefined: the answer is lost. */
let answers: ([number, unknown] | undefined)[]
let isDown: number | undefined
/** Which reasons were asked for, and what comes. */
let read: string[]
let reasonsAre: Response
let waiting: number
let ahead: number
const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  rights = ['refund']
  pages = [[bill(1)]]
  asked = []
  sent = []
  answers = []
  isDown = undefined
  read = []
  reasonsAre = answer(200, { reasons: [{ gates: [6], staffId: 3, staffName: 'เภสัชกรสมมติ', code: null, text: 'เหตุผลสมมติ', isLate: false }] })
  waiting = 2
  ahead = 0
  const clock = performance.now.bind(performance)
  vi.spyOn(performance, 'now').mockImplementation(() => clock() + ahead)
  vi.stubGlobal('fetch', async (path: string, { body }: RequestInit = {}) => {
    if (path === '/api/me') return answer(200, { id: 1, name: 'สมมติ หนึ่ง', roles: ['owner'], shopId: 1, shop: 'ร้านสมมติ', device: 'หน้าร้าน', deviceCode: 'A1', idleSeconds: 600, theme: 'mangosteen', colorMode: 'light', rights })
    if (path === '/api/pending') return answer(200, [{ kind: 'bill.to_check', title: 'บิลที่รอคนตรวจ', isUrgent: false, count: waiting, openAt: '/sale/bill-queue' }])
    if (path === '/api/bill-queue/close') {
      sent.push(JSON.parse(body as string))
      const next = answers.shift()
      if (!next) throw new TypeError('made-up')
      return answer(...next)
    }
    if (path.startsWith('/api/bill-queue/gate-reasons')) { read.push(path); return reasonsAre }
    if (!path.startsWith('/api/bill-queue')) return answer(503, { code: 'busy', message: 'ไม่ว่าง' })
    asked.push(path)
    if (isDown) return answer(isDown, { code: isDown === 403 ? 'forbidden' : 'busy', message: 'ไม่ว่าง' })
    const at = Number(new URL(path, 'http://made-up').searchParams.get('page') ?? 0)
    return answer(200, { entries: pages[at], ...(at + 1 < pages.length && { next: `${at + 1}` }) })
  })
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

const settle = () => act(settled)
const main = () => find('main').textContent
const dialog = () => find('[role=dialog]').textContent
const button = (name: string) => [...document.querySelectorAll('button')].find((each) => (each.getAttribute('aria-label') ?? each.textContent) === name)
const push = async (name: string, wait = 1000) => { ahead += wait; await until(() => expect(button(name)).toBeDefined()); await click(button(name)!); await settle() }
async function open(path = '/sale/bill-queue') {
  history.replaceState(null, '', path)
  await mount(<Program />)
  await settle()
}
const reason = () => find<HTMLInputElement>('[role=dialog] input')
async function look(name: string, typed?: string) {
  await push(`ดูรายการ บิล ${name}`)
  if (typed) await choose(reason(), typed)
}
const isClosed = () => document.querySelector('[role=dialog]') === null
const shown = () => [...document.querySelectorAll('main section')].map((each) => [...each.querySelectorAll('button')].map((one) => one.getAttribute('aria-label')?.replace('ดูรายการ บิล ', '')))

test('BIL-01/S90 the pending work opens the page, which is not in the menu', async () => {
  await open('/tasks')
  await until(() => find('main li a'))
  await click(find('main li a'))
  await settle()
  expect([location.pathname, find('main h1').textContent, asked.length]).toEqual(['/sale/bill-queue', 'คิวตรวจบิล', 1])
  expect(document.querySelector('nav a[href="/sale/bill-queue"]')).toBeNull()
})

test('BIL-01/S296 it says where the bills are of which the stock only had too few, also when nothing waits', async () => {
  pages = [[]]
  await open()
  expect([main().includes('ไม่มีรายการที่รอคนตรวจ'), main().includes('บิลที่มีแต่เรื่องของในระบบไม่พอไม่อยู่ที่นี่ คนที่มีสิทธิ์รับเข้าดูได้ที่แท็บค้างรับเข้าในหน้าใบรับ')]).toEqual([true, true])
})

test('BIL-01/S90 without the right there is no page and no question', async () => {
  rights = ['sell', 'view-cost', 'manage-shop']
  await open()
  expect([main().includes('ไม่มีสิทธิ์เปิดหน้านี้'), asked]).toEqual([true, []])
})

test('BIL-01/S91 BIL-01/S93 BIL-01/S96 what is wrong stands apart from what nobody looked at, and nothing unknown is told as known', async () => {
  pages = [[bill(1), bill(2, { serverTotalSatang: -9000, reasonCounts: [inLines('history_unchecked', 1), whole('total_other')] }), noBill, bill(4, { reasonCounts: [whole('made_up_why')] }), bill(5), bill(6, { kept: [kept('made_up_kept')] })], []]
  await open()
  expect(shown()).toEqual([['A1-2', 'ไม่ทราบเลข', 'A1-4', 'A1-6'], ['A1-1', 'A1-5']])
  const [, second, third] = [...document.querySelectorAll('main section li')].filter((each) => each.querySelector('button')).map((each) => each.textContent)
  expect(main()).toContain('ยังไม่ได้แยกกลุ่ม')
  expect(main()).toContain('ยอดของเครื่อง 100.00 · ยอดของเซิร์ฟเวอร์ -90.00')
  expect([second, third].join()).toContain('ขายเมื่อ ไม่ทราบ · เครื่อง เครื่องสมมติ · คนขาย สมมติ สอง ตามที่เครื่องแจ้ง ยังไม่ยืนยัน · ยอดของเครื่อง ไม่ทราบ · ยอดของเซิร์ฟเวอร์ ไม่ทราบ')
  for (const why of ['made_up_why', 'made_up_kept']) expect(main()).toContain(why)
  await look('ไม่ทราบเลข')
  for (const text of ['ยังไม่เป็นบิล และยังไม่ตัด Stock', 'การปิดรายการไม่ทำให้เป็นบิล', 'ขนาด 1,234 ไบต์']) expect(dialog()).toContain(text)
})

test.each<[string, string[], boolean]>([['only costs besides', ['short', 'below_cost'], true], ['another reason too', ['short', 'below_cost', 'total_other'], false], ['only costs', ['below_cost'], false]])('BIL-01/S297 the dialog says what closing leaves, with %s', async (_, whys, isLeft) => {
  pages = [[bill(1, { reasonCounts: whys.map((why) => inLines(why, 1)) })]]
  await open()
  await look('A1-1')
  expect([dialog().includes('การปิดจะปิดเฉพาะเรื่องต่ำกว่าทุน'), dialog().includes('ทำต่อที่แท็บค้างรับเข้า'), dialog().includes('การปิดจะปิดทั้งหมดนี้')]).toEqual([isLeft, isLeft, !isLeft])
})

test('BIL-01/S94 the next page comes after what was loaded, also when it did not come at first', async () => {
  pages = [[bill(1), bill(2)], [bill(2), bill(3), bill(4)]] // the second one moved while somebody looked
  await open()
  isDown = 503
  await push('ดูเพิ่ม')
  expect(shown()).toEqual([[], ['A1-1', 'A1-2']])
  isDown = undefined
  await push('ลองใหม่')
  expect([shown()[1], asked]).toEqual([['A1-1', 'A1-2', 'A1-3', 'A1-4'], ['/api/bill-queue', '/api/bill-queue?page=1', '/api/bill-queue?page=1']])
  expect(main()).toContain('4 รายการ ครบแล้ว')
})

test('BIL-01/S95 before it is closed every kind of reason is told, and how many lines are not shown', async () => {
  pages = [[bill(1, { reasonCounts: [inLines('short', 250), { why: 'below_cost', lines: 3, isOfBill: true }], reasons: [{ line: 1, why: 'short' }], lines: [line], lineCount: 252 })]]
  await open()
  await look('A1-1')
  for (const text of ['250 บรรทัด', 'ขายต่ำกว่าทุนทั้งบิล และ 3 บรรทัด', 'อีก 251 บรรทัดไม่ได้แสดง และจะถูกปิดด้วย', 'สินค้าสมมติ 2 กล่อง · เครื่อง 50.00 · เซิร์ฟเวอร์ 40.00']) expect(dialog()).toContain(text)
})

test.each([[true, 'ปิดโดยคู่กรณี'], [false, 'คนปิดไม่มีส่วนในบิล'], [null, 'ไม่ทราบว่าคนปิดมีส่วนในบิลหรือไม่']])('BIL-01/S97 closed, by somebody of the bill: %s', async (isByParty, says) => {
  pages = [[bill(1), bill(2)]]
  await open()
  await look('A1-1')
  await push('ปิดรายการนี้')
  expect([sent, dialog().includes('ใส่เหตุผลก่อน')]).toEqual([[], true])
  await choose(reason(), ' ดูแล้ว ')
  answers = [[200, { at: '2026-12-02T03:00:00Z', by: 'สมมติ หนึ่ง', isByParty }]]
  isDown = 503
  waiting = 1
  await push('ปิดรายการนี้')
  expect([sent, isClosed(), shown()]).toEqual([[{ ref: 'made-up 1', reason: 'ดูแล้ว' }], true, [[], ['A1-2']]])
  expect(main()).toContain(`ปิดรายการแล้ว: บิล A1-1 · ${says}`)
  expect(find('nav[aria-label="Menu ล่าง"] a[href="/tasks"]').textContent).toBe('งานค้าง1 เรื่อง')
})

test.each<[number, object, boolean]>([
  [403, { code: 'own_bill', message: 'คู่กรณีสมมติ' }, true],
  [422, { code: 'invalid', message: 'ไม่ถูก', fields: [{ field: 'reason', message: 'เหตุผลสมมติใช้ไม่ได้' }] }, true],
  [404, { code: 'not_found', message: 'ไม่พบสมมติ' }, false],
  [409, { code: 'entry_closed', message: 'ปิดแล้วโดยสมมติ' }, false],
])('BIL-01/S98 refused with %i %o: it can still be closed: %s', async (status, problem, stays) => {
  pages = [[bill(1), bill(2)]]
  await open()
  await look('A1-1', 'ดูแล้ว')
  answers = [[status, problem]]
  if (!stays) isDown = 503
  await push('ปิดรายการนี้')
  expect([isClosed(), shown()[1]]).toEqual([!stays, stays ? ['A1-1', 'A1-2'] : ['A1-2']])
  expect(document.body.textContent).toContain(/สมมติใช้ไม่ได้|คู่กรณีสมมติ|ไม่พบสมมติ|ปิดแล้วโดยสมมติ/.exec(JSON.stringify(problem))![0])
  if (stays) expect(reason().value).toBe('ดูแล้ว')
})

const changed: [number, unknown] = [409, { code: 'entry_changed', message: 'มีของเพิ่ม' }]
test.each([['a bill', bill(1)], ['no bill, which became one', noBill]])('BIL-01/S99 more came to %s: it is shown, and closed only by another press', async (_, was) => {
  pages = [[bill(8), was, bill(9)]]
  await open()
  await look(was.no ?? 'ไม่ทราบเลข', 'ดูแล้ว')
  pages = [[bill(8), { ...was, ref: 'made-up new', billId: 1, reasonCounts: [...was.reasonCounts, whole('paid_other')] }, bill(9)]]
  answers = [changed, [200, { at: '2026-12-02T03:00:00Z', by: null, isByParty: false }]]
  await push('ปิดรายการนี้')
  await push('ปิดรายการนี้', 0)
  expect([sent.length, reason().value]).toEqual([1, 'ดูแล้ว'])
  expect(dialog()).toContain('ที่เพิ่มหรือเปลี่ยนคือ เงินที่รับรวมกันไม่ตรงกับยอดบิล')
  await push('ปิดรายการนี้')
  expect([sent.map(({ ref }) => ref), isClosed()]).toEqual([[was.ref, 'made-up new'], true])
})

test.each([[503, 'โหลดของล่าสุดไม่ได้', true], [undefined, 'ปิดกล่องนี้เพื่อโหลดคิวใหม่', false]])('BIL-01/S99 more came, and what is there now is not known (%s)', async (down, says, mayTry) => {
  await open()
  await look('A1-1', 'ดูแล้ว')
  pages = [[bill(2)]]
  isDown = down
  answers = [changed]
  await push('ปิดรายการนี้')
  expect([dialog().includes(says), !!button('ปิดรายการนี้'), reason().value, sent.length]).toEqual([true, mayTry, 'ดูแล้ว', 1])
  const before = asked.length
  await push(mayTry ? 'ยังไม่ปิด' : 'ปิดกล่องนี้')
  expect(asked.length).toBe(before + (mayTry ? 0 : 1))
})

test('BIL-01/S100 no answer: nobody says that it is closed, and the same is sent again', async () => {
  await open()
  await look('A1-1', 'ดูแล้ว')
  await push('ปิดรายการนี้')
  expect([dialog().includes('ไม่ทราบว่าปิดแล้วหรือยัง'), reason().readOnly]).toEqual([true, true])
  await push('ปิดรายการนี้')
  expect(sent).toEqual([{ ref: 'made-up 1', reason: 'ดูแล้ว' }, { ref: 'made-up 1', reason: 'ดูแล้ว' }])
  await push('ยังไม่ปิด')
  expect([main().includes('ไม่ทราบว่าปิดรายการ บิล A1-1 แล้วหรือยัง'), main().includes('ปิดรายการแล้ว:'), shown()[1]]).toEqual([true, false, ['A1-1']])
})

test.each([[['refund', 'view-cost'], true], [['refund'], false]])('BIL-01/S101 closed before; with %s it says that some do not see all: %s', async (held, says) => {
  rights = held
  pages = [[bill(1, { lastClosing: { at: '2026-12-01T05:00:00Z', by: null, isByParty: null } })]]
  await open()
  await look('A1-1')
  for (const text of ['โดย ไม่ทราบ', 'ไม่ทราบว่าคนปิดมีส่วนในบิลหรือไม่']) expect(dialog()).toContain(text)
  expect(/ทุน|ไม่มีสิทธิ์เห็น/.test(document.body.textContent)).toBe(says)
})

test('BIL-01/S102 whoever sees only own bills is told so, and can only look', async () => {
  await open()
  expect(main()).toContain('เห็นที่นี่เฉพาะบิลที่ตัวเองขาย')
  await look('A1-1', 'ดูแล้ว')
  answers = [[403, { code: 'own_bills_only', message: 'ให้คนอื่นปิดแทน' }]]
  await push('ปิดรายการนี้')
  expect([dialog().includes('ให้คนอื่นปิดแทน'), !!button('ปิดรายการนี้'), main().includes('คุณเห็นเฉพาะบิลที่ตัวเองขาย')]).toEqual([true, false, true])
})

test('BIL-01/S103 a queue that did not come is not an empty one', async () => {
  isDown = 503
  await open()
  expect([main().includes('จึงไม่ทราบว่ามีรายการหรือไม่'), main().includes('ไม่มีรายการ')]).toEqual([true, false])
  isDown = undefined
  await push('ลองใหม่')
  expect(shown()[1]).toEqual(['A1-1'])
})

test.each(['loading', 'closing'])('BIL-01/S103 the right was withdrawn, found when %s: nothing stays', async (when) => {
  pages = [[bill(1)], [bill(2)]]
  await open()
  if (when === 'loading') { isDown = 403; await push('ดูเพิ่ม') }
  else { await look('A1-1', 'ดูแล้ว'); answers = [[403, { code: 'forbidden', message: 'ไม่มีสิทธิ์' }]]; await push('ปิดรายการนี้') }
  const before = asked.length
  await settle()
  expect([main().includes('ไม่มีสิทธิ์คืนเงินหรือยกเลิกบิลแล้ว'), document.body.textContent.includes('A1-1'), isClosed(), asked.length]).toEqual([true, false, true, before])
})

test('BIL-01/S104 before it is closed the dialog says that nobody looked at an unknown product as a drug', async () => {
  pages = [[bill(1, { reasonCounts: [inLines('product_unknown', 1)] })]]
  await open()
  await look('A1-1')
  expect([dialog().includes('ยังไม่ได้ตรวจเรื่องแพ้ยา'), !!button('ปิดรายการนี้')]).toEqual([true, true])
})

test('BIL-01/S105 the right to see costs was withdrawn: what came with it goes at once, and the dialog too', async () => {
  rights = ['refund', 'view-cost']
  pages = [[bill(1, { reasonCounts: [inLines('below_cost', 1)] }), bill(2)]]
  await open()
  await look('A1-1', 'ดูแล้ว')
  rights = ['refund']
  isDown = 503
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  await settle()
  expect([isClosed(), document.body.textContent.includes('ทุน'), shown(), asked.length]).toEqual([true, false, [], 2])
})

test.each<[string, [number, unknown], boolean]>([
  ['nobody is signed in', [401, { code: 'made_up', message: 'ยังไม่ได้เข้าใช้' }], true],
  ['only own bills', [403, { code: 'own_bills_only', message: 'ให้คนอื่นปิดแทน' }], false],
])('BIL-01/S106 no answer, and then one that says nothing of the entry: %s', async (_, second, mayTry) => {
  await open()
  await look('A1-1', 'ดูแล้ว')
  answers = [undefined, second]
  await push('ปิดรายการนี้')
  await push('ปิดรายการนี้')
  expect([dialog().includes('ไม่ทราบว่าปิดแล้วหรือยัง'), dialog().includes('ยังไม่ได้ปิดรายการ'), dialog().includes('กดปิดอีกครั้งได้')]).toEqual([true, false, mayTry])
})

test('BIL-01/S106 no answer, and then the reason is refused: the one before was refused too, so it can be put right', async () => {
  await open()
  await look('A1-1', 'ดูแล้ว')
  answers = [undefined, [422, { code: 'invalid', message: 'ไม่ถูก', fields: [{ field: 'reason', message: 'เหตุผลสมมติใช้ไม่ได้' }] }], [200, { at: '2026-12-02T03:00:00Z', by: null, isByParty: false }]]
  await push('ปิดรายการนี้')
  await push('ปิดรายการนี้')
  expect([dialog().includes('ไม่ทราบว่าปิดแล้วหรือยัง'), dialog().includes('เหตุผลสมมติใช้ไม่ได้'), reason().readOnly, reason().value]).toEqual([false, true, false, 'ดูแล้ว'])
  await choose(reason(), 'ดูใหม่แล้ว')
  await push('ปิดรายการนี้')
  expect([sent.map((each) => each.reason), isClosed()]).toEqual([['ดูแล้ว', 'ดูแล้ว', 'ดูใหม่แล้ว'], true])
})

test('BIL-01/S107 what was closed does not come back with the page, also when the queue cannot be loaded', async () => {
  pages = [[bill(1), bill(2)]]
  await open()
  await look('A1-1', 'ดูแล้ว')
  answers = [[200, { at: '2026-12-02T03:00:00Z', by: null, isByParty: false }]]
  isDown = 503
  await push('ปิดรายการนี้')
  await click(find('nav a[href="/tasks"]'))
  await settle()
  await act(async () => history.back())
  await until(() => expect(location.pathname).toBe('/sale/bill-queue'))
  await settle()
  expect(shown()).toEqual([[], ['A1-2']])
})

test('BIL-01/S108 without the time of the sale nobody knows whether the lot had expired by then', async () => {
  pages = [[bill(1, { reasonCounts: [whole('sold_at_wrong'), inLines('expired_when_sold', 1)] }), bill(2, { reasonCounts: [inLines('expired_when_sold', 1)] })]]
  await open()
  const [first, second] = [...document.querySelectorAll('main section li ul')].map((each) => each.textContent)
  expect([first!.includes('หมดอายุแล้วตอนขาย'), first!.includes('ไม่ทราบว่าหมดอายุก่อนขายหรือไม่'), second!.includes('หมดอายุแล้วตอนขาย')]).toEqual([false, true, true])
})

test('BIL-01/S109 what a device calls something does not turn the amounts around it', async () => {
  pages = [[bill(1, { no: 'A1\u202e-1', lines: [{ ...line, name: 'ก\u2069\u202eข', unitName: '\u05d0' }], lineCount: 1 }), bill(2, { no: ' ' })]]
  await open()
  expect(shown()[1]).toEqual(['A1-1', 'ไม่ทราบเลข'])
  await look('A1-1')
  expect(dialog()).toContain('กข 2 \u2068\u05d0\u2069 · เครื่อง 50.00')
})

const ofReturn = (returnNo: string, why: string, more = {}) => ({ why, returnNo, ...more })

test('BIL-03/S88 each return of a bill stands once with its number, its cash and what it is about, and a reason of two returns is told once', async () => {
  pages = [[bill(1, {
    reasonCounts: [inLines('return_too_many', 1), whole('return_amount_other'), inLines('short', 1)], lines: [line], lineCount: 1,
    reasons: [ofReturn('RF-1', 'return_too_many', { line: 1, qty: 1, returnedCashSatang: 2000 }), ofReturn('RF-1', 'return_amount_other', { returnedCashSatang: 2000 }), ofReturn('RF-2', 'return_too_many', { line: 1, qty: 3 }), { line: 1, why: 'short' }],
  })]]
  await open()
  await look('A1-1')
  const items = [...document.querySelectorAll('[role=dialog] li')].map(({ textContent }) => textContent)
  expect(items.filter((each) => each?.startsWith('ใบคืน '))).toEqual([
    'ใบคืน RF-1 · เงินสดที่จ่าย 20.00บรรทัดที่ 1 สินค้าสมมติ · คืนของเกินจำนวนที่เหลือให้คืน ส่วนที่เกินไม่ได้เข้าสต็อก · 1 หน่วยฐานเงินที่คืนลูกค้าไม่ตรงกับที่เซิร์ฟเวอร์คิด',
    'ใบคืน RF-2 · เงินสดที่จ่าย ไม่ทราบบรรทัดที่ 1 สินค้าสมมติ · คืนของเกินจำนวนที่เหลือให้คืน ส่วนที่เกินไม่ได้เข้าสต็อก · 3 หน่วยฐาน',
  ])
  expect(items.filter((each) => each?.includes('นับของที่ชั้นจริง'))).toEqual([expect.stringContaining('ใบคืน RF-1, ใบคืน RF-2 · ')])
  expect(items.filter((each) => each?.startsWith('บรรทัดที่ 1'))).toEqual([expect.stringMatching(/ส่วนที่ขาดเป็นค้างรับเข้า$/)])
})

test('BIL-03/S89 what is no return yet is not told as a bill, with its cash and what to do', async () => {
  const its = kept('return_bill_elsewhere', { isReadable: true, no: 'A1-7', soldAt: '2026-12-01T03:00:00Z', sellerId: 2, sellerName: 'สมมติ สอง', totalSatang: 3000, returnedCashSatang: 2000 })
  pages = [[bill(3, { billId: null, no: 'A1-7', totalSatang: 3000, serverTotalSatang: null, reasonCounts: [], kept: [its] }), { ...noBill, ref: 'made-up 4' }]]
  await open()
  for (const text of ['ใบคืนของบิล A1-7 ยังไม่เป็นใบคืน', 'คนคืน สมมติ สอง', 'ยอดที่คืน 30.00 · เงินสดที่จ่าย 20.00', 'บิล ไม่ทราบเลข ยังไม่เป็นบิล']) expect(main()).toContain(text)
  await push('ดูรายการ ใบคืนของบิล A1-7')
  for (const text of ['ยังไม่ได้บันทึกเป็นใบคืน', 'เงินที่จ่ายลูกค้าไปยังไม่อยู่ในยอดรอบขาย', 'ใบคืนของบิลที่เครื่องอื่นขาย', 'เงินสดที่จ่าย 20.00']) expect(dialog()).toContain(text)
  for (const text of ['ยังไม่เป็นบิล', 'ไม่ได้เป็นบิล', 'ขายเมื่อ', 'คนขาย']) expect(dialog()).not.toContain(text)
  await push('ยังไม่ปิด')
  await look('ไม่ทราบเลข')
  expect(dialog()).toContain('ยังไม่เป็นบิล และยังไม่ตัด Stock')
})

test('BIL-03/S89 a return with the same number as a recorded one has to be compared first, and nothing asks to record it', async () => {
  const its = { isReadable: true, no: 'A1-7', returnedCashSatang: 0 }
  pages = [[bill(3, { billId: null, no: 'A1-7', reasonCounts: [], kept: [kept('return_other', its), kept('return_failed', its)] })]]
  await open()
  const no = ['ยังไม่เป็นใบคืน', 'ยังไม่ได้บันทึก', 'ยังไม่เข้า', 'ยังไม่อยู่ในยอดรอบ', 'แล้วบันทึกการคืนในบิล', 'ไม่ได้เป็นใบคืน']
  expect(main()).toContain('ใบคืนของบิล A1-7 มีใบที่บันทึกแล้ว ต้องเทียบ')
  for (const text of no) expect(main()).not.toContain(text)
  await push('ดูรายการ ใบคืนของบิล A1-7')
  for (const text of ['มีใบคืนรหัสเดียวกันบันทึกไว้แล้ว ต้องเทียบก่อน', 'ถ้าเป็นการคืนครั้งเดียวกันไม่ต้องบันทึกอีก', 'เงินสดที่จ่าย 0.00']) expect(dialog()).toContain(text)
  for (const text of no) expect(dialog()).not.toContain(text)
})

test('BIL-03/S89 a bill that came with the number of a return keeps its own words', async () => {
  pages = [[{ ...noBill, kept: [kept('unreadable'), kept('return_other')] }, { ...noBill, ref: 'made-up 4', no: 'A1-4' }]]
  await open()
  expect(main()).toContain('ไม่ทราบเลข ยังไม่เป็นบิล')
  expect(main()).not.toContain('ต้องเทียบ')
  const told: (string | undefined)[] = []
  for (const no of ['ไม่ทราบเลข', 'A1-4']) {
    await look(no)
    expect(dialog()).toContain('ยังไม่เป็นบิล และยังไม่ตัด Stock')
    told.push(document.querySelector('[role=dialog] li p + p')?.textContent)
    await push('ยังไม่ปิด')
  }
  expect(told[0]).toBe(told[1])
})

test('BIL-03/S88 a bill with more lines than are shown says how many, and that there may be another return', async () => {
  const reasons = [ofReturn('RF-1', 'return_no_lot', { line: 1, qty: 1, returnedCashSatang: 2000 }), ofReturn('RF-2', 'return_no_lot', { line: 1, qty: 1 })]
  const big = (id: number, lines: number, more = {}) => bill(id, { reasonCounts: [inLines('return_no_lot', lines)], reasons, lines: [line], lineCount: lines, ...more })
  pages = [[big(1, 120), big(2, 120, { reasons: [] }), big(3, 1), big(4, 120, { reasonCounts: [inLines('return_no_lot', 1), inLines('short', 120)] })]]
  await open()
  const told: [string | undefined, boolean][] = []
  for (const no of ['A1-1', 'A1-2', 'A1-3', 'A1-4']) {
    await look(no)
    told.push([document.querySelector('[role=dialog] li p + p')?.textContent.split(' · ')[0], dialog().includes('เปิดบิลดูใบคืนให้ครบก่อนปิด')])
    await push('ยังไม่ปิด')
  }
  expect(told).toEqual([['120 บรรทัด เห็นเฉพาะใบคืน RF-1, ใบคืน RF-2 อาจมีใบคืนอื่น', true], ['120 บรรทัด ยังไม่เห็นว่าเป็นใบคืนใด', true], ['ใบคืน RF-1, ใบคืน RF-2', false], ['ใบคืน RF-1, ใบคืน RF-2', false]])
})

const openIt = 'เปิดดูเหตุผล'
const reasoned = { ...noBill, no: 'A1-3', hasGateReasons: true, gateReasonCount: 2 }
test.each<[string, Partial<BillQueueEntry>, string[], string | null, boolean]>([
  ['one that may be read', {}, ['refund', 'view-health'], 'มีเหตุผลบันทึกไว้ 2 ข้อ เป็นข้อมูลสุขภาพ การเปิดดูลงร่องรอยไว้ว่าใครเปิด', true],
  ['one for somebody else to read', { gateReasonCount: undefined }, ['refund'], 'คนที่มีสิทธิ์ “ดูข้อมูลสุขภาพทั้งหมด” เช่น เภสัชกร เปิดดูได้', false],
  ['none', { hasGateReasons: undefined, gateReasonCount: undefined }, ['refund', 'view-health'], null, false],
  ['a bill', { billId: 3 }, ['refund', 'view-health'], null, false],
])('BIL-01/S304 an entry with %s: what the box says before anything is asked for', async (_, more, its, says, hasButton) => {
  rights = its
  pages = [[{ ...reasoned, ...more } as BillQueueEntry]]
  await open()
  await look('A1-3')
  expect([dialog().includes('เหตุผลที่ข้ามด่านความปลอดภัย'), says === null || dialog().includes(says), !!button(openIt), read]).toEqual([says !== null, true, hasButton, []])
})
test.each([['one thing came', false], ['two came', true]])('BIL-01/S304 BIL-01/S305 %s: it is read after a press, and goes when the entry turns out to be a bill', async (_, isMore) => {
  rights = ['refund', 'view-health', 'sell']
  pages = [[{ ...reasoned, gateReasonCount: 1, kept: isMore ? [kept('failed'), kept('failed')] : reasoned.kept }]]
  await open()
  await look('A1-3', 'ดูแล้ว')
  await push(openIt)
  await until(() => expect(dialog()).toContain('แพ้ยา: เหตุผลสมมติ'))
  expect([read, dialog().includes('อาจเป็นของฉบับอื่น')]).toEqual([['/api/bill-queue/gate-reasons?ref=made-up+3'], isMore])
  pages = [[{ ...reasoned, ref: 'made-up new', billId: 7, hasGateReasons: undefined, gateReasonCount: undefined } as unknown as BillQueueEntry]]
  answers = [changed]
  await push('ปิดรายการนี้')
  expect([document.body.textContent.includes('เหตุผลสมมติ'), !!button(openIt), !!button('เปิดบิลนี้')]).toEqual([false, false, true])
})
test('BIL-01/S305 more came to what is still no bill: the reasons are asked for again only by another press, and go with the box', async () => {
  rights = ['refund', 'view-health']
  pages = [[reasoned]]
  await open()
  await look('A1-3', 'ดูแล้ว')
  await push(openIt)
  await until(() => expect(dialog()).toContain('เหตุผลสมมติ'))
  pages = [[{ ...reasoned, ref: 'made-up new', gateReasonCount: 3 }]]
  answers = [changed]
  await push('ปิดรายการนี้')
  expect([dialog().includes('เหตุผลสมมติ'), dialog().includes('มีเหตุผลบันทึกไว้ 3 ข้อ'), read.length]).toEqual([false, true, 1])
  reasonsAre = answer(404, { code: 'not_found', message: 'ไม่พบรายการนี้ในคิวตรวจ' })
  await push(openIt)
  await until(() => expect(dialog()).toContain('ไม่พบรายการนี้ในคิวตรวจ'))
  expect(dialog()).not.toContain('เหตุผลสมมติ')
  await push('ยังไม่ปิด')
  expect([isClosed(), document.body.textContent.includes('เหตุผลสมมติ')]).toEqual([true, false])
})
test.each<[string, string, () => void]>([['does not come', 'โหลดของล่าสุดไม่ได้', () => { isDown = 503 }], ['is not there', 'หาในคิวที่โหลดใหม่ไม่พบ', () => { pages = [[]] }]])('BIL-01/S305 it turned out to be another one, and the new one %s: the reasons go all the same', async (_, says, next) => {
  rights = ['refund', 'view-health']
  pages = [[reasoned]]
  await open()
  await look('A1-3', 'ดูแล้ว')
  await push(openIt)
  await until(() => expect(dialog()).toContain('เหตุผลสมมติ'))
  next()
  answers = [changed]
  await push('ปิดรายการนี้')
  expect([sent.length, dialog().includes(says), dialog().includes('เหตุผลสมมติ'), !!button(openIt), read.length]).toEqual([1, true, false, true, 1])
})
test('BIL-01/S305 the right to see health data was withdrawn: the reasons go at once', async () => {
  rights = ['refund', 'view-health']
  pages = [[reasoned]]
  await open()
  await look('A1-3')
  await push(openIt)
  await until(() => expect(dialog()).toContain('เหตุผลสมมติ'))
  rights = ['refund']
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  await settle()
  expect([document.body.textContent.includes('เหตุผลสมมติ'), !!button(openIt), read.length]).toEqual([false, false, 1])
})
test.each<[string, Partial<BillQueueEntry>, boolean]>([
  ['as many as the queue said', { gateReasonCount: 1 }, false],
  ['another number of them, as more came since', { gateReasonCount: 2 }, true],
  ['one that somebody closed before', { gateReasonCount: 1, lastClosing: { at: '2026-12-01T05:00:00Z', by: null, isByParty: null } }, true],
])('BIL-01/S304 %s: whether it says that they may be of another one', async (_, more, says) => {
  rights = ['refund', 'view-health']
  pages = [[{ ...reasoned, ...more }]]
  await open()
  await look('A1-3')
  await push(openIt)
  await until(() => expect(dialog()).toContain('เหตุผลสมมติ'))
  expect(dialog().includes('อาจเป็นของฉบับอื่น')).toBe(says)
})
