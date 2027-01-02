// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { BillDetails, BillInList, BillLine, BillPage, BillPayment } from '@/api/api.gen.schemas'
import { wordsIn } from '@/features/bills/queue-entry'
import { known } from '@/features/bills/queue-words'
import { choose, click, find, mount, pass, press, scan, settled, until } from '@/ui/testing'
import { Program } from './program'

// The whole program with a server that is made up, as is everybody and everything in it.
const no = (id: number) => `RX-2569-12-A-${`${id}`.padStart(6, '0')}`
const bill = (id: number, more: Partial<BillInList> = {}): BillInList => ({ billId: id, no: no(id), series: 'A', listedAt: '2026-12-28T03:00:00Z', soldAt: '2026-12-28T03:00:00Z', receivedAt: '2026-12-28T03:01:00Z', deviceId: 1, deviceName: 'เครื่องสมมติ', sellerId: 2, sellerName: 'สมมติ สอง', totalSatang: 12050, itemCount: 2, methods: ['cash', 'promptpay'], ...more })
const broken = (id: number) => bill(id, { no: null, soldAt: null, sellerId: null, sellerName: null, deviceName: '', totalSatang: null, itemCount: 0, methods: [] })
const line = (n: number, more: Partial<BillLine> = {}): BillLine => ({ line: n, name: `สินค้าสมมติ ${n}`, unitName: 'แผง', qty: 2, qtyBase: 20, setPriceSatang: null, totalSatang: 10000, discountSatang: 0, lots: [{ lotId: 1, lotNo: 'L-1', expiresOn: '2027-12-31', isCorrected: false, qty: 20 }], ...more })
const paid = (method: string | null, more: Partial<BillPayment> = {}): BillPayment => ({ method, channel: null, amountSatang: 5000, tenderedSatang: null, changeSatang: null, confirmerId: null, confirmerName: null, ...more })
const whole = (its: BillInList, more: Partial<BillDetails> = {}): BillDetails => ({ bill: its, roundingSatang: 0, lines: [line(1)], payments: [paid('cash')], ...more })
const days = { from: '2026-09-30', to: '2026-12-28' }

let me: { id: number; rights: string[] }
let asked: string[]
let isListAway = false
/** What GET /api/bills and GET /api/bills/{id} say. A status in place of it: a refusal. */
let list: (params: URLSearchParams) => BillPage | number | Promise<BillPage>
let one: (id: number) => BillDetails | number | Promise<BillDetails>
const problems: Record<number, string> = { 403: 'forbidden', 404: 'not_found', 422: 'invalid_input', 503: 'busy' }
const answer = (body: unknown) => (typeof body === 'number' ? new Response(JSON.stringify({ code: problems[body], message: 'สมมติว่าไม่ได้', ...(body === 422 && { fields: [{ field: 'to', message: 'ช่วงวันสมมติว่ายาวไป' }] }) }), { status: body }) : new Response(JSON.stringify(body)))
beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  me = { id: 1, rights: ['sell'] }
  asked = []
  isListAway = false
  list = () => ({ bills: [bill(2), bill(1)], ...days })
  one = (id) => whole(bill(id))
  vi.stubGlobal('fetch', async (path: string) => {
    if (path === '/api/me') return answer({ name: `สมมติ ${me.id}`, roles: ['owner'], shopId: 1, shop: 'ร้านสมมติ', device: 'หน้าร้าน', deviceCode: 'A', idleSeconds: 600, theme: 'mangosteen', colorMode: 'light', ...me })
    if (!/^\/api\/(bills|devices|staff)/.test(path)) return answer(503)
    // What came back of a bill has tests of its own: bill-return.test.tsx.
    if (path.endsWith('/returns')) return answer({ why: null, paidSatang: 0, leftSatang: 0, cashStepSatang: 25, lines: [], returns: [] })
    asked.push(decodeURIComponent(path))
    if (isListAway && /devices|staff/.test(path)) return answer(503)
    if (path === '/api/devices') return answer([{ id: 7, code: 'A', name: 'หน้าร้าน' }])
    if (path === '/api/staff') return answer([{ id: 8, now: { person: { name: 'สมมติ แปด' } } }])
    const { pathname, searchParams } = new URL(path, 'http://made-up')
    return answer(await (pathname === '/api/bills' ? list(searchParams) : one(Number(pathname.split('/').at(-1)))))
  })
})
afterEach(() => { vi.unstubAllGlobals() })

const settle = () => act(settled)
const text = () => document.body.textContent
const main = () => find('main').textContent
const field = () => find<HTMLInputElement>('main input[type=search]')
const control = (label: string) => { const its = [...document.querySelectorAll('label')].find((each) => each.textContent === label); return (its?.htmlFor ? document.getElementById(its.htmlFor) : its?.querySelector('input')) as HTMLInputElement }
const button = (name: string) => { const its = [...document.querySelectorAll('button')].find((each) => (each.getAttribute('aria-label') ?? each.textContent) === name); if (!its) throw new Error(`no ${name} in ${text()}`); return its }
const push = async (name: string) => { await click(button(name)); await settle() }
const look = async (typed: string) => { await choose(field(), typed); await pass(300); await settle() }
const last = () => asked.at(-1)
const how = () => find('[role=radio][aria-checked=true]').textContent
async function open(path = '/sale/bills') {
  history.replaceState(null, '', path)
  await mount(<Program />)
  await settle()
}
/** The server has somebody else, or this one with other rights, and the page hears of it. */
const isNow = async (id: number, rights: string[]) => { me = { id, rights }; await act(async () => document.dispatchEvent(new Event('visibilitychange'))); await settle() }
/** The reasons in the open bill. */
const told = () => [...document.querySelectorAll('[role=dialog] li')].map((each) => each.textContent).filter((each) => !each.startsWith('เงินสด'))
/** An answer that comes when the test says so. */
function later<T>() { let come!: (its: T) => void; const promise = new Promise<T>((done) => { come = done }); return { promise, come } }

test('BIL-01/S150 BIL-01/S151 BIL-01/S169 the menu opens the newest bills, says of which days, and is ready to scan', async () => {
  me.rights = ['view-sales-report']
  await open('/dashboard')
  await click(find('nav[aria-label="Menu หลัก"] a[href="/sale/bills"]'))
  await settle()
  expect([asked, document.title, find('main h1').textContent]).toEqual([['/api/bills'], 'บิล · PharmaFlow', 'บิล'])
  expect([document.activeElement === field(), find('main').contains(field()), document.querySelector(`label[for="${field().id}"]`)?.textContent.startsWith('ค้นบิล')]).toEqual([true, true, true])
  expect([...document.querySelectorAll('tbody tr')].map((row) => [...row.querySelectorAll('th, td > span:last-child')].map((each) => each.textContent))).toEqual([2, 1].map((id) => [no(id), '28 ธ.ค. 2569 10:00', 'สมมติ สอง', 'เครื่องสมมติ', '2', 'เงินสด + พร้อมเพย์', '120.50']))
  expect(main()).toContain('บิล 90 วันล่าสุด (30 ก.ย. 2569 ถึง 28 ธ.ค. 2569) · โหลดแล้ว 2 ใบ ครบแล้ว')
})

test.each([['refund'], ['view-cost'], ['view-customers']])('BIL-01/S169 with only %s the page does not open, and nothing is asked', async (right) => {
  me.rights = [right]
  await open()
  expect([main().includes('ไม่มีสิทธิ์เปิดหน้านี้'), document.querySelector('nav a[href="/sale/bills"]'), asked]).toEqual([true, null, []])
})

test('BIL-01/S152 the next page goes on with the days of the answer, also when it did not come at first', async () => {
  let isDown = true
  list = (params) => (!params.has('page') ? { bills: [bill(3), bill(2)], ...days, next: '9.2' } : isDown ? 503 : { bills: [bill(2), bill(1)], ...days })
  await open()
  await push('ดูเพิ่ม')
  expect([last(), document.querySelectorAll('tbody tr').length, main().includes('ที่เห็นอาจไม่ครบ')]).toEqual([`/api/bills?page=9.2&from=${days.from}&to=${days.to}`, 2, true])
  isDown = false
  await push('ลองใหม่')
  expect([document.querySelectorAll('tbody tr').length, main().includes('โหลดแล้ว 3 ใบ ครบแล้ว')]).toEqual([3, true])
  // The bill opens above the list, and going back finds all of it.
  await push(no(1))
  await act(async () => { history.back() })
  await until(() => expect(location.search).toBe(''))
  await settle()
  expect([document.querySelector('[role=dialog]'), document.querySelectorAll('tbody tr').length]).toEqual([null, 3])
})

test.each([
  ['000123', 'no=000123', 'ท้ายเลขบิล'], ['๐๐๑๒๓', 'no=00123', 'ท้ายเลขบิล'], ['rx-2569-12-A2-000123', 'no=rx-2569-12-A2-000123', 'ท้ายเลขบิล'], ['A-000123', 'no=A-000123', 'ท้ายเลขบิล'],
  ['2000000000022', 'barcode=2000000000022', 'บาร์โค้ด'], ['ยาสมมติ 500', 'product=ยาสมมติ+500', 'ชื่อสินค้า'], ['  ยาสมมติ \u00a0 500 ', 'product=ยาสมมติ+500', 'ชื่อสินค้า'], ['B-12', 'product=B-12', 'ชื่อสินค้า'],
])('BIL-01/S153 BIL-01/S154 %s is looked for with %s, and the page says so', async (typed, want, as) => {
  await open()
  await look(typed)
  expect([last(), how()]).toEqual([`/api/bills?${want}`, as])
})

test('BIL-01/S153 BIL-01/S154 a scan with the Thai keyboard is a barcode, one press looks for something else, and the next scan starts anew', async () => {
  await open()
  for (const [i, key] of [...'/จจจจจจจจจจ//'].entries()) await press(key, { after: i ? 5 : 300 }) // 2000000000022
  await press('Enter', { after: 5 })
  await choose(field(), field().value)
  await pass(300)
  await settle()
  expect([field().value, last(), how()]).toEqual(['2000000000022', '/api/bills?barcode=2000000000022', 'บาร์โค้ด'])
  await look('123456')
  await click([...document.querySelectorAll<HTMLElement>('[role=radio]')].find((each) => each.textContent === 'บาร์โค้ด')!)
  await settle()
  expect([last(), how()]).toEqual(['/api/bills?barcode=123456', 'บาร์โค้ด'])
  await look('123457')
  expect(how()).toBe('ท้ายเลขบิล')
})

test('BIL-01/S155 BIL-01/S157 what was looked through, that nothing was found, and that nobody knows are told apart', async () => {
  list = (params) => (params.has('no') ? { bills: [] } : { bills: [], ...days })
  await open()
  expect([main().includes('ไม่มีบิลในช่วงวันที่ที่กำลังดู'), main().includes('ไม่พบบิล')]).toEqual([true, false])
  await look('ยาสมมติ')
  expect([main().includes('ไม่พบบิลที่ตรง'), main().includes('90 วันล่าสุด (30 ก.ย. 2569')]).toEqual([true, true])
  await look('000009')
  expect([main().includes('บิลทุกวัน · โหลดแล้ว 0 ใบ'), main().includes('90 วัน')]).toEqual([true, false])
  list = () => 503
  await look('000008')
  expect([main().includes('จึงไม่ทราบว่ามีบิลหรือไม่'), /ไม่พบบิล|ไม่มีบิล/.test(main()), field().value]).toEqual([true, false, '000008'])
})

test('BIL-01/S156 an answer that comes late never stands under a newer question', async () => {
  const slow = later<BillPage>()
  list = (params) => (params.get('no') === '000001' ? slow.promise : { bills: [bill(2)] })
  await open()
  await look('000001')
  expect([main().includes('กำลังค้นหา…'), main().includes(no(2))]).toEqual([true, false])
  await look('000002')
  slow.come({ bills: [bill(1)] })
  await settle()
  expect([main().includes(no(2)), main().includes(no(1))]).toEqual([true, false])
})

test.each([['view-health', 'เปิดดูเหตุผล'], ['view-cost', 'คุณไม่มีสิทธิ์ดู']])('BIL-01/S274 with %s the bill, also from what the owner looks at, says of its reasons: %s', async (right, words) => {
  me.rights = ['sell', 'view-sales-report', right]
  one = (id) => whole(bill(id), { hasGateReasons: true })
  for (const path of ['/sale/bills?bill=1', '/sale/owner-list?bill=1']) {
    await open(path)
    expect(find('[role=dialog]').textContent, path).toContain(words)
  }
})

test('BIL-01/S158 BIL-01/S159 the filters go to the server and stand in the address, without what is searched', async () => {
  me.rights = ['sell', 'manage-shop']
  await open()
  await look('ยาสมมติ')
  for (const [label, value] of [['วิธีชำระ', 'cash'], ['เครื่อง', '7'], ['คนขาย', '8'], ['ตั้งแต่วันที่', '2026-12-01']] as const) { await choose(control(label), value); await settle() }
  expect([last(), location.search]).toEqual(['/api/bills?product=ยาสมมติ&from=2026-12-01&method=cash&deviceId=7&sellerId=8', '?from=2026-12-01&method=cash&deviceId=7&sellerId=8'])
  const before = asked.length
  for (const day of ['0002-12-05', '2569-12-05']) await choose(control('ถึงวันที่'), day)
  await settle()
  expect([asked.length, main().includes('ปีในช่องนี้เป็น ค.ศ.')]).toEqual([before, true])
})

test('BIL-01/S158 a refusal of the days is told at the field, and a choice without a name is still seen', async () => {
  me.rights = ['sell', 'manage-shop']
  list = () => 422
  await open('/sale/bills?to=2026-12-01&deviceId=99')
  expect([document.getElementById(control('ถึงวันที่').getAttribute('aria-describedby')?.split(' ')[0] ?? '')?.textContent, control('เครื่อง').value]).toEqual(['ช่วงวันสมมติว่ายาวไป', '99'])
})

test('BIL-01/S159 BIL-01/S160 who may not hears of no filter, asks for no list, and an address does not change that', async () => {
  await open('/sale/bills?deviceId=7&sellerId=8&waiting=true&method=cash')
  expect(asked).toEqual(['/api/bills?method=cash'])
  expect(['เครื่อง', 'คนขาย', 'เฉพาะที่รอตรวจ'].filter((label) => [...document.querySelectorAll('main label')].some((each) => each.textContent === label))).toEqual([])
  expect(main()).not.toMatch(/รอตรวจ|ไม่มีที่รอ/)
})

test('BIL-01/S160 BIL-01/S164 who may refund finds what waits, why, and the way to the queue', async () => {
  me.rights = ['sell', 'refund']
  const waits = bill(1, { check: { serverTotalSatang: 12000, isWaiting: true } })
  list = () => ({ bills: [waits, bill(2, { check: { serverTotalSatang: 12050, isWaiting: false } })], ...days })
  one = () => whole(waits, { reasons: [{ why: 'total_other' }, { why: 'made_up', line: 1 }] })
  await open()
  expect(['รอตรวจ', 'ไม่มีที่รอ'].map((each) => [...document.querySelectorAll('tbody td')].filter((cell) => cell.textContent.endsWith(each)).length)).toEqual([1, 1])
  await click(control('เฉพาะที่รอตรวจ'))
  await settle()
  expect(last()).toBe('/api/bills?waiting=true')
  await push(no(1))
  for (const words of ['บิลนี้รอคนตรวจ', 'รายการที่ 1: ', 'made_up', 'ยอดที่เซิร์ฟเวอร์คิด120.00']) expect(find('[role=dialog]').textContent).toContain(words)
  await push('ไปคิวตรวจบิล')
  expect(location.pathname).toBe('/sale/bill-queue')
})

const short = (waitsForLots?: boolean) => () => whole(bill(1, { check: { serverTotalSatang: 12000, isWaiting: false, isShort: true } }), { reasons: [{ why: 'short', line: 1 }], waitsForLots })

test('BIL-01/S296 a bill of which the stock only had too few is not told as one without anything', async () => {
  me.rights = ['sell', 'refund']
  list = () => ({ bills: [short()().bill, bill(2, { check: { serverTotalSatang: 12050, isWaiting: false } })], ...days })
  await open()
  expect([...document.querySelectorAll('tbody tr')].map((row) => [...row.children].at(-1)!.textContent)).toEqual(['ตรวจของไม่พอตอนขาย', 'ตรวจไม่มีที่รอ'])
})

test('BIL-01/S295 its page says why, that the queue does not have it, and leads who receives goods to what waits', async () => {
  me.rights = ['sell', 'refund', 'receive-goods', 'view-sales-report']
  one = short(true)
  for (const path of ['/sale/bills?bill=1', '/sale/owner-list?bill=1']) {
    await open(path)
    const words = find('[role=dialog]').textContent
    for (const each of ['บิลนี้มีของที่ยังไม่รู้ว่ามาจาก Lot ใด', 'รายการที่ 1: ของในระบบไม่พอ', 'ไม่อยู่ในคิวตรวจบิล']) expect(words, path).toContain(each)
    expect(words, path).not.toMatch(/รอคนตรวจ|ไปคิวตรวจบิล|คนที่มีสิทธิ์รับเข้า/)
    await push('ไปแท็บค้างรับเข้า')
    expect(location.pathname + location.search, path).toBe('/stock/receipts?view=backorders')
  }
})

test('BIL-01/S295 who may not receive goods reads who can go on', async () => {
  me.rights = ['sell', 'refund']
  one = short(true)
  await open('/sale/bills?bill=1')
  const words = find('[role=dialog]').textContent
  expect([words.includes('คนที่มีสิทธิ์รับเข้าดูต่อได้ที่แท็บค้างรับเข้าในหน้าใบรับ'), words.includes('ไปแท็บค้างรับเข้า'), words.includes('ไปคิวตรวจบิล')]).toEqual([true, false, false])
})

test('BIL-01/S295 BIL-01/S293 nothing of it waits any more', async () => {
  me.rights = ['sell', 'refund', 'receive-goods']
  one = short(false)
  await open('/sale/bills?bill=1')
  const words = find('[role=dialog]').textContent
  expect([words.includes('ตอนนี้ไม่มีรายการค้างรับเข้าแล้ว'), words.includes('รายการที่ 1: ของในระบบไม่พอ'), /ไปแท็บค้างรับเข้า|ไปคิวตรวจบิล|ยังไม่รู้ว่ามาจาก|ส่วนที่ขาดเป็นค้างรับเข้า/.test(words)]).toEqual([true, true, false])
})

test('BIL-01/S164 BIL-01/S108 every reason has the words of the queue, and without the time of the sale nobody says that the lot had expired by then', async () => {
  me.rights = ['sell', 'refund']
  one = (id) => whole(bill(id), { reasons: [...(id === 1 ? [{ why: 'sold_at_wrong' }] : []), { why: 'expired_when_sold', line: 1 }] })
  await open('/sale/bills?bill=1')
  expect(told()[1]).toBe('รายการที่ 1: Lot ที่หยิบหมดอายุแล้วตอนบิลมาถึง ไม่ทราบว่าหมดอายุก่อนขายหรือไม่')
  for (const name of ['ปิด', no(2)]) await push(name)
  expect(told()).toEqual(['รายการที่ 1: Lot ที่หยิบหมดอายุแล้วตอนขาย'])
  const reasons = [...known, 'made_up'].map((why) => ({ why }))
  one = (id) => whole(bill(id), { reasons })
  for (const name of ['ปิด', no(1)]) await push(name)
  expect(told()).toEqual(reasons.map(({ why }) => wordsIn({ reasonCounts: reasons }, why)[0]))
})

test('BIL-01/S151 BIL-01/S165 after a bill the focus is on its row, the next scan is read whole in place of what stood there, and going back does not open the bill again', async () => {
  await open('/sale/bills?method=cash')
  await look('ยาสมมติ')
  button(no(1)).focus()
  for (const name of [no(1), 'ปิด']) await push(name)
  await until(() => expect(location.search).toBe('?method=cash'))
  await pass(20)
  expect([document.activeElement === button(no(1)), field().value]).toEqual([true, 'ยาสมมติ'])
  await scan('2000000000039')
  expect([document.activeElement === field(), field().value, document.querySelector('[role=dialog]')]).toEqual([true, '2000000000039', null])
  // Opened by its address: there is no list to go back to.
  history.replaceState(null, '', '/sale/bills?bill=2')
  await act(async () => { dispatchEvent(new PopStateEvent('popstate')) })
  await settle()
  const length = history.length
  await push('ปิด')
  expect([location.search, history.length]).toEqual(['', length])
})

test('BIL-01/S151 a scan is read whole also on a machine so slow that the page draws itself again in the middle of the code', async () => {
  await open()
  await look('ยาสมมติ') // drawn again, the field gets back what the page knows, unless the page heard of each letter
  button(no(1)).focus()
  for (const [i, key] of [...'2000000000039'].entries()) { await press(key, { after: i ? 5 : 300 }); if (i === 7) await pass(300) }
  await press('Enter', { after: 5 })
  await until(() => expect(last()).toBe('/api/bills?barcode=2000000000039'))
  expect([field().value, how()]).toEqual(['2000000000039', 'บาร์โค้ด'])
})

test('BIL-01/S159 names that did not come are asked for again without leaving the page', async () => {
  me.rights = ['sell', 'manage-shop']
  isListAway = true
  await open()
  expect(main().match(/โหลดรายชื่อไม่ได้/g)?.length).toBe(2)
  isListAway = false
  button('โหลดรายชื่อใหม่').focus()
  await push('โหลดรายชื่อใหม่')
  expect([control('เครื่อง').textContent.includes('หน้าร้าน'), control('คนขาย').textContent.includes('สมมติ แปด'), main().includes('รายชื่อ'), document.activeElement === field()]).toEqual([true, true, false, true])
})

test('BIL-01/S161 BIL-01/S162 BIL-01/S163 BIL-01/S164 two damaged bills are in the list and open, and nothing unknown is told as known', async () => {
  list = () => ({ bills: [broken(5), broken(4), bill(3)], ...days })
  one = (id) => whole(broken(id), { roundingSatang: null, payments: [], lines: id === 5 ? [] : [line(1, { name: '', unitName: '', qtyBase: null, totalSatang: null, discountSatang: null, lots: [] })] })
  await open()
  const rows = [...document.querySelectorAll('tbody tr')]
  expect([rows.length, rows[1]!.textContent.match(/ไม่ทราบ/g)?.length]).toEqual([3, 6])
  await click(rows[0]!.querySelector('button')!)
  await settle()
  for (const words of ['บิลไม่บอกว่ามีรายการใด', 'บิลไม่บอกว่ารับเงินเท่าไร', 'ส่วนที่ปัดเศษ ไม่ทราบ', 'ยอดบิลไม่ทราบ']) expect(find('[role=dialog]').textContent).toContain(words)
  await push('ปิด')
  await click(document.querySelectorAll<HTMLElement>('tbody tr button')[1]!)
  await settle()
  const said = find('[role=dialog]').textContent
  expect([said.includes('ไม่ทราบว่าตัดครบหรือไม่'), said.includes('0.00'), /รอคนตรวจ|รอตรวจ|ทุน/.test(said)]).toEqual([true, false, false])
})

test('BIL-01/S203 BIL-01/S207 a bill tells whether the person was asked and what could not be compared, and nothing when it does not say', async () => {
  const said: [BillDetails['asked'], string][] = [['all', 'ซักประวัติถามครบทุกเรื่อง'], ['some', 'ซักประวัติถามบางเรื่อง'], ['none', 'ซักประวัติไม่ได้ถาม'], ['unknown', 'ซักประวัติไม่ทราบ']]
  const notCompared = 'ตรวจกับประวัติไม่ได้ เพราะเครื่องไม่รู้ตัวยาครบ'
  one = (id) => whole(bill(id), said[id - 1] && { asked: said[id - 1]![0], lines: [line(1), { ...line(2), isNotCompared: id === 2 }] })
  list = () => ({ bills: [1, 2, 3, 4, 5].map((id) => bill(id)), ...days })
  await open()
  for (const n of [0, 1, 2, 3, 4]) {
    await click(document.querySelectorAll<HTMLElement>('tbody tr button')[n]!)
    await settle()
    const dialog = find('[role=dialog]').textContent
    expect([dialog.includes(said[n]?.[1] ?? 'ซักประวัติ'), told(), dialog.split(notCompared).length - 1], 'BIL-01/S207').toEqual([n < 4, [], n === 1 ? 1 : 0])
    expect(dialog).not.toContain('ปลอดภัย')
    await push('ปิด')
  }
})

test('BIL-01/S262 a bill tells which product has the barcode of what was added', async () => {
  const check = { serverTotalSatang: null, serverDiscountSatang: null }
  one = () => whole(bill(1), { lines: [{ ...line(1), check: { ...check, hasBarcode: 'ของเดิมสมมติ' } }, { ...line(2), check }] })
  await open()
  await click(document.querySelectorAll<HTMLElement>('tbody tr button')[1]!)
  await settle()
  expect(find('[role=dialog]').textContent.split('บาร์โค้ดนี้ตอนนี้เป็นของ').map((each) => each.startsWith(' ของเดิมสมมติ'))).toEqual([false, true])
})

test('POS-03/S112 a bill tells the class that somebody said at the till, who and when, and what the product is now, and other bills nothing of it', async () => {
  const said = { legalClass: 'dangerous', saidBy: 'สมมติ สอง', saidAt: '2026-12-01T10:14:30+07:00' }
  const check = { serverTotalSatang: null, serverDiscountSatang: null }
  one = (id) => whole(bill(id), { lines: id === 1 ? [line(1)] : [
    line(1, { classSaid: said, check: { ...check, kindNow: 'drug', legalClassNow: 'special' } }), line(2, { classSaid: { ...said, saidBy: null, saidAt: null }, check }), line(3, { classSaid: said }),
    line(4, { check: { ...check, hasBarcode: 'ของเดิมสมมติ', kindNow: 'household' } }), line(5, { check }),
  ] })
  await open()
  await click(document.querySelectorAll<HTMLElement>('tbody tr button')[0]!)
  await settle()
  const rows = [...document.querySelectorAll('[role=dialog] tbody tr')].map(({ textContent }) => textContent)
  const [stated, now] = ['ระบุที่หน้าขายว่าเป็น ยาอันตราย โดย สมมติ สอง เมื่อ 1 ธ.ค. 2569 10:14', 'ตอนนี้เป็น']
  expect(rows[0]).toContain(stated)
  expect(rows[0]).toMatch(/สินค้านี้ตอนนี้เป็น ยา · ยาควบคุมพิเศษ/)
  expect(rows[1]).toContain('โดย ไม่ทราบ เมื่อ ไม่ทราบ')
  expect(rows[1]).toContain('สินค้านี้ตอนนี้เป็น ไม่ทราบ')
  expect([rows[2]!.includes(stated), rows[2]!.includes(now)]).toEqual([true, false])
  expect([rows[3]!.includes('ระบุที่หน้าขาย'), rows[3]!.includes('สินค้าที่มีบาร์โค้ดนี้ตอนนี้เป็น')]).toEqual([false, true])
  expect(rows[4]).not.toMatch(/ระบุที่หน้าขาย|ตอนนี้เป็น/)
  await push('ปิด')
  await click(document.querySelectorAll<HTMLElement>('tbody tr button')[1]!)
  await settle()
  expect(find('[role=dialog]').textContent).not.toMatch(/ระบุที่หน้าขาย|ตอนนี้เป็น/)
})

test('BIL-01/S162 BIL-01/S165 an address opens one bill with every line and payment, and closing it goes to the field to scan in', async () => {
  one = () => whole(bill(1), {
    roundingSatang: -25,
    lines: [line(1, { qty: 3, qtyBase: 30, discountSatang: 100 }), line(2, { setPriceSatang: 4500, lots: [{ lotId: 2, lotNo: null, expiresOn: null, isCorrected: true, qty: 20 }] }), line(3)],
    payments: [paid('cash', { tenderedSatang: 10000, changeSatang: 5000 }), paid('transfer', { channel: 'ธนาคารสมมติ', confirmerId: 3, confirmerName: 'สมมติ สาม' })],
  })
  await open('/sale/bills?method=cash&bill=1')
  const said = find('[role=dialog]').textContent
  for (const words of [no(1), 'สินค้าสมมติ 1', '3 แผง', '100.00 ต่อ 3 แผง', 'ส่วนลดท้ายบิล1.00', 'ไม่ได้ตัดจาก Lot ใด 10 หน่วยฐาน', '45.00 ตั้งเอง', 'Lot ไม่ทราบ หมดอายุ ไม่ทราบ จำนวน 20 หน่วยฐาน · มีคนแก้', 'ราคาต่อหน่วย50.00', 'เงินสด 50.00 · รับมา 100.00 · เงินทอน 50.00', 'ธนาคารสมมติ 50.00 · คนยืนยันว่าเงินเข้า สมมติ สาม', 'ส่วนที่ปัดเศษ -0.25']) expect(said).toContain(words)
  expect([...document.querySelectorAll('[role=dialog] button')].map((each) => each.getAttribute('aria-label') ?? each.textContent)).toEqual(['ปิด', 'เปิดดูฉลากที่พิมพ์ไว้', 'ปิด'])
  await push('ปิด')
  await pass(20)
  expect([location.search, document.activeElement === field()]).toEqual(['?method=cash', true])
  await look('ยาสมมติ')
  button(no(2)).focus()
  await push(no(2))
  expect(location.search).toBe('?method=cash&bill=2')
  await press('Escape')
  await settle()
  expect([field().value, document.activeElement === button(no(2)), last()?.startsWith('/api/bills/2')]).toEqual(['ยาสมมติ', true, true])
})

test('BIL-01/S165 a bill that is not there or not of this person says so', async () => {
  one = () => 404
  await open('/sale/bills?bill=9')
  expect(find('[role=dialog]').textContent).toContain('ไม่พบบิลนี้')
})

test.each(['the list', 'the bill'])('BIL-01/S166 a refusal of %s takes every bill off the screen', async (what) => {
  await open()
  if (what === 'the list') { list = () => 403; await look('ยาสมมติ') } else { one = () => 403; await push(no(1)) }
  expect([main().includes('คุณไม่มีสิทธิ์ดูรายการนี้แล้ว'), text().includes('RX-'), document.querySelector('[role=dialog]')]).toEqual([true, false, null])
})

test('BIL-01/S163 costs go at once with the right to see them, before anything new comes', async () => {
  me.rights = ['sell', 'view-cost']
  one = () => whole(bill(1), { lines: [line(1), line(2)], costs: ['4321.500000', null] })
  await open('/sale/bills?bill=1')
  expect(['43.215', 'ทุนทั้งบรรทัดไม่ทราบ'].map((each) => find('[role=dialog]').textContent.includes(each))).toEqual([true, true])
  one = () => new Promise(() => {})
  await isNow(1, ['sell'])
  expect([find('[role=dialog]').textContent.includes('กำลังโหลด…'), /43\.215|ทุน/.test(text())]).toEqual([true, false])
})

test('BUY-04/S27 BUY-04/S28 BUY-04/S30 a cost says what came with a later receipt and what is not in it, and one that is not known says nothing more', async () => {
  me.rights = ['sell', 'view-cost']
  const parts = [[3, 0], [1200, 2], [0, 5], [0, 0], [0, 0]].map(([laterQty = 0, returnedQty = 0]) => ({ laterQty, returnedQty }))
  one = () => whole(bill(1), { lines: [1, 2, 3, 4, 5].map((n) => line(n, { lots: [] })), costs: ['1899.999999', '100', '0', '100', null], costParts: parts })
  await open('/sale/bills?bill=1')
  const costs = [...document.querySelectorAll('[role=dialog] tbody tr')].map((row) => [...row.querySelectorAll('td')].at(-1)?.textContent.replace('ทุนทั้งบรรทัด', ''))
  expect(costs).toEqual(['18.99999999เติมทุนของ 3 หน่วยฐานที่รู้ Lot ทีหลัง', '1.00เติมทุนของ 1,200 หน่วยฐานที่รู้ Lot ทีหลังไม่รวม 2 หน่วยฐานที่คืนก่อนรับเข้า', '0.00ไม่รวม 5 หน่วยฐานที่คืนก่อนรับเข้า', '1.00', 'ไม่ทราบ'])
  expect(text()).toContain('ตอนขายไม่ได้ตัดจาก Lot ใด 20 หน่วยฐาน')
})

test('BIL-01/S167 whoever is next never sees a bill, a cost or a word of the one before, also not for a moment', async () => {
  me.rights = ['sell', 'view-cost']
  one = () => whole(bill(1), { costs: ['4321.5'] })
  await open('/sale/bills?bill=1')
  await choose(field(), 'ยาสมมติ')
  const slow = later<BillPage>()
  list = () => slow.promise
  await pass(300) // this one is still under way
  expect(text()).toContain('43.215')
  const seen: string[] = []
  list = () => new Promise(() => {})
  one = () => new Promise(() => {})
  const watch = new MutationObserver(() => { if (text().includes('บัญชีของ สมมติ 2') || document.querySelector('[aria-label="บัญชีของ สมมติ 2"]')) seen.push(`${text()} ${document.querySelector<HTMLInputElement>('main input[type=search]')?.value ?? ''}`) })
  watch.observe(document.body, { childList: true, subtree: true, characterData: true })
  await isNow(2, ['sell', 'view-cost'])
  slow.come({ bills: [bill(1)] })
  await settle()
  watch.disconnect()
  expect([seen.length > 0, seen.filter((each) => /RX-|43\.215|ยาสมมติ/.test(each)), field().value]).toEqual([true, [], ''])
})

test('BIL-01/S312 BIL-01/S314 BIL-01/S315 BIL-01/S316 BIL-01/S317 BIL-01/S318 a line says what each lot is now, and what it was when the server took it', async () => {
  const lot = { lotId: 1, lotNo: 'L-2', expiresOn: '2027-12-31', isCorrected: true, qty: 5 }
  const change = { takenAt: '2026-12-28T03:01:00Z', correctedAt: '2026-12-29T02:00:00Z' }
  const now = 'Lot L-2 หมดอายุ 31 ธ.ค. 2570 จำนวน 5 หน่วยฐาน'
  one = () => whole(bill(1), { lines: [line(1, { qtyBase: 25, lots: [
    { ...lot, change: { ...change, was: { lotNo: 'L-1', expiresOn: '2027-06-30' } } }, { ...lot, change: { ...change, was: { lotNo: null, expiresOn: null } } }, { ...lot, change },
    { ...lot, filledAt: '2026-12-30T04:00:00Z', qty: 3 }, lot, { ...lot, qty: 2, isCorrected: false },
  ] })] })
  await open('/sale/bills?bill=1')
  const then = 'ตอนเซิร์ฟเวอร์ตัดสต็อกเมื่อ 28 ธ.ค. 2569 10:01'
  const latest = `${now} · มีคนแก้ Lot นี้ล่าสุดเมื่อ 29 ธ.ค. 2569 09:00 · `
  const same = ' · มีคนแก้ Lot นี้หลังรับเข้า เลขและวันหมดอายุเหมือนตอนเซิร์ฟเวอร์ตัดสต็อก'
  expect([...document.querySelectorAll('[role=dialog] tbody td:last-child .block')].map((each) => each.textContent)).toEqual([
    `${latest}${then} เป็น Lot L-1 หมดอายุ 30 มิ.ย. 2570`, `${latest}${then} เป็น Lot ไม่ทราบ หมดอายุ ไม่ทราบ`, `${latest}ไม่ทราบว่า${then} เป็นค่าใด เพราะบอกไม่ได้ว่าตัดก่อนหรือหลังมีคนแก้`,
    `${now}${same}`, now.replace('5 หน่วย', '2 หน่วย'), 'ตอนขายไม่ได้ตัดจาก Lot ใด 3 หน่วยฐาน', `เติมของที่ขาดเมื่อ 30 ธ.ค. 2569 11:00 จาก ${now.replace('5 หน่วย', '3 หน่วย')}${same}`,
  ])
})

test('BIL-01/S320 without the right to see costs no column, word or reason of the bill is about costs or profit', async () => {
  me.rights = ['sell', 'refund']
  one = () => whole(bill(1, { check: { isWaiting: true, serverTotalSatang: 12050 } }), { lines: [line(1), line(2)], reasons: [{ line: 1, why: 'price_set' }] })
  await open('/sale/bills?bill=1')
  expect([...document.querySelectorAll('[role=dialog] thead th')].map((each) => each.textContent)).toEqual(['ชื่อที่พิมพ์', 'จำนวน', 'ราคาต่อหน่วย', 'ยอด', 'ส่วนลดท้ายบิล', 'Lot'])
  expect([find('[role=dialog]').textContent.includes('บิลนี้รอคนตรวจ'), /ทุน|กำไร/.test(document.body.innerHTML)]).toEqual([true, false])
})
