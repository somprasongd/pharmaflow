// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, useState } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { BackorderEnd, LotChoice, OwnerListItem, OwnerListPage, OwnerListPerson } from '@/api/api.gen.schemas'
import { OwnerList } from '@/features/bills/owner-list'
import { weekTo } from '@/features/bills/owner-words'
import { askWords } from '@/features/sale/sale-words'
import { choose, click, find, mount, pass, settled, until } from '@/ui/testing'
import { Program } from './program'

// The whole program with a server that is made up, as is everybody and everything in it.
const no = (id: number) => `RX-2569-12-A-${`${id}`.padStart(6, '0')}`
const item = (id: number, more: Partial<OwnerListItem> = {}): OwnerListItem => ({ topic: 'discount', billId: id, no: no(id), soldAt: '2026-12-28T03:00:00Z', receivedAt: '2026-12-28T03:01:00Z', deviceId: 1, deviceName: 'เครื่องสมมติ', line: null, staffId: 2, staffName: 'สมมติ สอง', isUnproven: false, sellerId: 2, sellerName: 'สมมติ สอง', amountSatang: 1500, ...more })
const person = (id: number | null, more: Partial<OwnerListPerson> = {}): OwnerListPerson => ({ topic: 'discount', staffId: id, staffName: id && ['', 'สมมติ หนึ่ง', 'สมมติ สอง'][id] || null, isUnproven: false, billCount: 1, amountSatang: 1500, isAmountPartial: false, ...more })
const days = { from: '2026-12-23', to: '2026-12-29' }
const claim = 'คนขายใส่ชื่อนี้ ยังไม่มีการยืนยัน'
const part = 'รายชื่ออาจไม่ครบ มีเฉพาะคนในรายการที่โหลดแล้ว'
const week = 'from=2026-12-23'

let rights: string[]
let asked: string[]
/** What GET /api/owner-list says. A number: a refusal. Nothing: the server is not there. */
let list: (params: URLSearchParams) => OwnerListPage | number | undefined | Promise<OwnerListPage>
const problems: Record<number, string> = { 403: 'forbidden', 422: 'invalid_input', 503: 'busy' }
const answer = (body: unknown) => new Response(JSON.stringify(typeof body === 'number' ? { code: problems[body], message: 'สมมติว่าไม่ได้', ...(body === 422 && { fields: [{ field: 'from', message: 'ช่วงวันสมมติว่ายาวไป' }] }) } : body), { status: typeof body === 'number' ? body : 200 })
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2026-12-28T17:30:00Z') }) // half past midnight of the 29th in Thailand
  localStorage.clear()
  sessionStorage.clear()
  rights = ['view-sales-report']
  asked = []
  list = () => ({ items: [item(2), item(1)], people: [person(2, { billCount: 2, amountSatang: 3000 })], ...days })
  vi.stubGlobal('fetch', async (path: string) => {
    if (path === '/api/me') return answer({ id: 1, name: 'สมมติ หนึ่ง', roles: ['owner'], rights, shopId: 1, shop: 'ร้านสมมติ', device: 'หน้าร้าน', deviceCode: 'A', idleSeconds: 600, theme: 'mangosteen', colorMode: 'light' })
    if (path.endsWith('/returns')) return answer({ why: null, paidSatang: 12050, leftSatang: 12050, cashStepSatang: 25, lines: [{ line: 1, why: null, qtyBase: 1, netSatang: 12050, lacksQty: 0, lots: [{ lotId: 1, lotNo: 'L-1', expiresOn: '2099-12-31', isExpired: false, soldQty: 1, returnedQty: 0, leftQty: 1 }] }], returns: [] })
    const bill = /^\/api\/bills\/(\d+)$/.exec(path)
    if (bill) return answer({ bill: { ...item(Number(bill[1])), series: 'A', listedAt: '2026-12-28T03:00:00Z', totalSatang: 12050, itemCount: 0, methods: [] }, roundingSatang: 0, lines: [], payments: [] })
    if (!path.startsWith('/api/owner-list')) return answer(503)
    asked.push(path.split('?')[1] ?? '')
    const its = await list(new URL(path, 'http://made-up').searchParams)
    if (!its) throw new TypeError('no server')
    return answer(its)
  })
})
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

const settle = () => act(settled)
const main = () => find('main').textContent
const control = (label: string) => document.getElementById([...document.querySelectorAll('label')].find((each) => each.textContent === label)!.htmlFor) as HTMLInputElement
const button = (name: string) => { const its = [...document.querySelectorAll('button')].find((each) => (each.getAttribute('aria-label') ?? each.textContent) === name); if (!its) throw new Error(`no ${name} in ${document.body.textContent}`); return its }
const push = async (name: string) => { button(name).focus(); await click(button(name)); await settle() }
const pick = async (label: string, value: string) => { await choose(control(label), value); await settle() }
/** Every cell without the name of its column, which is only seen on a narrow screen. */
const rowsOf = (table: string) => [...document.querySelectorAll(`[role=region][aria-label="${table}"] tbody tr`)].map((row) => [...row.querySelectorAll('th, td > span:last-child')].map((each) => each.textContent))
const rows = () => rowsOf('รายการให้เจ้าของดู')
async function open(path = '/sale/owner-list') {
  history.replaceState(null, '', path)
  await mount(<Program />)
  await settle()
}

test('BIL-01/S220 BIL-01/S225 the menu opens the last 7 days in Thailand, and the page says what it is for and has the name that the sale page tells', async () => {
  await open('/dashboard')
  await click(find('nav[aria-label="Menu หลัก"] a[href="/sale/owner-list"]'))
  await settle()
  expect([asked, find('main h1').textContent, askWords(false).endsWith(`จะลงรายการ${find('main h1').textContent}`)]).toEqual([[week], 'ให้เจ้าของดู', true])
  for (const words of ['ไว้ดูย้อนหลัง', 'ขายไปแล้วและไม่ได้ถูกกั้น', 'ไม่ต้องปิดทีละข้อ', '7 วันล่าสุด · 23 ธ.ค. 2569 ถึง 29 ธ.ค. 2569 · โหลดแล้ว 2 ข้อ ครบแล้ว']) expect(main()).toContain(words)
})

test('BIL-01/S220 who may sell and refund but not see the report of the sales gets no such page, and nothing is asked', async () => {
  rights = ['sell', 'refund', 'manage-shop']
  await open()
  expect([main().includes('ไม่มีสิทธิ์เปิดหน้านี้'), document.querySelector('nav a[href="/sale/owner-list"]'), asked]).toEqual([true, null, []])
})

test('BIL-01/S221 BIL-01/S222 the sums stand above the list, a claimed name is a row of its own, and what nobody knows is no 0', async () => {
  list = () => ({ items: [item(1)], people: [person(1, { billCount: 3, amountSatang: 125000, isAmountPartial: true }), person(1, { isUnproven: true }), person(2, { amountSatang: null, isAmountPartial: true }), person(null)], ...days })
  await open()
  expect(rowsOf('ยอดรวมต่อคน')).toEqual([
    ['สมมติ หนึ่ง', '3', '1,250.00มีข้อที่ไม่ทราบว่าลดหรือไม่ หรือลดเท่าไร ยอดจริงอาจมากกว่านี้'], [`สมมติ หนึ่ง${claim}`, '1', '15.00'], ['สมมติ สอง', '1', 'ไม่ทราบมีข้อที่ไม่ทราบว่าลดหรือไม่ หรือลดเท่าไร'], ['ไม่ทราบว่าใคร', '1', '15.00'],
  ])
  expect(main().indexOf('ยอดรวมต่อคน')).toBeLessThan(main().indexOf(no(1)))
  for (const words of ['ไม่เปลี่ยนตามคนที่กรอง', 'ถ้าร้านตั้งให้คุณเห็นเฉพาะบิลของตัวเอง ยอดนี้มีเฉพาะบิลที่คุณขาย']) expect(main()).toContain(words)
})

test('BIL-01/S222 BIL-01/S223 each row says what the server knows, when a bill came late, and that the rest is not known', async () => {
  const lost = { no: null, soldAt: null, staffId: null, staffName: null, sellerId: 9, sellerName: null, amountSatang: null }
  // The first came on the next day in Thailand, which is the same day in UTC.
  list = () => ({ items: [item(5, { soldAt: '2026-12-28T16:30:00Z', receivedAt: '2026-12-28T17:10:00Z' }), item(4, { line: 2, staffId: 1, staffName: 'สมมติ หนึ่ง', isUnproven: true }), item(4), item(3, lost), item(6, { line: 1, amountSatang: null }), item(2, { topic: 'made_up' as 'discount' })], people: [], ...days })
  await open()
  expect(rows()).toEqual([
    [`${no(5)}ส่วนลดท้ายบิล`, '28 ธ.ค. 2569 23:30มาถึงเซิร์ฟเวอร์ 29 ธ.ค. 2569 00:10', 'สมมติ สอง', 'สมมติ สอง', '15.00'],
    [`${no(4)}ราคาของรายการที่ 2`, '28 ธ.ค. 2569 10:00', `สมมติ หนึ่ง${claim}`, 'สมมติ สอง', '15.00'],
    [`${no(4)}ส่วนลดท้ายบิล`, '28 ธ.ค. 2569 10:00', 'สมมติ สอง', 'สมมติ สอง', '15.00'],
    ['ไม่ทราบเลขส่วนลดท้ายบิล', 'ไม่ทราบมาถึงเซิร์ฟเวอร์ 28 ธ.ค. 2569 10:01', 'ไม่ทราบว่าใคร', 'ไม่ทราบชื่อ (เลข 9)', 'ไม่ทราบ'],
    [`${no(6)}ราคาของรายการที่ 1`, '28 ธ.ค. 2569 10:00', 'สมมติ สอง', 'สมมติ สอง', 'ไม่ทราบเทียบกับราคาปกติไม่ได้ จึงไม่รู้ว่าลดหรือไม่ เท่าไร'],
    [`${no(2)}เรื่องที่หน้านี้ยังไม่มีคำอธิบาย`, '28 ธ.ค. 2569 10:00', 'สมมติ สอง', 'สมมติ สอง', '15.00'],
  ])
  // The price may have been set higher, so no heading or field calls anybody the one who gave a discount.
  expect([[...document.querySelectorAll('main :is(th, label)')].filter((each) => each.textContent === 'คนลด'), main().includes('กับราคาที่แก้แต่เทียบกับราคาปกติไม่ได้ จึงไม่รู้ว่าลดหรือไม่')]).toEqual([[], true])
})

test('BIL-01/S224 BIL-01/S226 the bill opens above the list without a way to return goods, and going back finds the filters, all that was loaded and the focus', async () => {
  rights = ['view-sales-report', 'sell', 'refund']
  let isDown = true
  const people = [person(2)]
  list = (params) => (!params.has('page') ? { items: [item(3), item(2)], people, ...days, next: '9.2' } : isDown ? 503 : { items: [item(2), item(1)], people, ...days })
  await open('/sale/owner-list?staffId=2')
  await push('ดูเพิ่ม')
  expect([asked.at(-1), rows().length, main().includes('ที่เห็นอาจไม่ครบ')]).toEqual([`${week}&staffId=2&topic=discount&page=9.2&to=${days.to}`, 2, true])
  isDown = false
  const focus = vi.spyOn(HTMLElement.prototype, 'focus')
  await push('ลองใหม่')
  expect([rows().length, main().includes('โหลดแล้ว 3 ข้อ ครบแล้ว'), document.activeElement?.textContent, focus.mock.lastCall]).toEqual([3, true, 'หมดรายการแล้ว', [{ preventScroll: true }]])
  const [before, name] = [asked.length, `${no(1)}ส่วนลดท้ายบิล`]
  for (const close of [() => push('ปิด'), () => act(async () => { history.back() })]) {
    await push(name)
    expect([location.search, find('[role=dialog]').textContent.includes('ยอดบิล120.50'), find('[role=dialog]').textContent.includes('ยังไม่เคยคืน'), [...document.querySelectorAll('[role=dialog] button')].map((each) => each.textContent)]).toEqual(['?staffId=2&bill=1', true, true, ['', 'เปิดดูฉลากที่พิมพ์ไว้', 'ปิด']])
    await close()
    await until(() => expect(location.search).toBe('?staffId=2'))
    await pass(20)
    expect([document.querySelector('[role=dialog]'), rows().length, document.activeElement === button(name), asked.length]).toEqual([null, 3, true, before])
  }
})

test('BIL-01/S225 days and people go to the server and stand in the address, and who can be chosen is told while more waits', async () => {
  list = () => ({ items: [item(1, { staffId: 1, staffName: 'สมมติ หนึ่ง', isUnproven: true })], people: [person(1, { isUnproven: true })], ...days, next: '9.2' })
  await open()
  const names = (label: string) => [...control(label).querySelectorAll('option')].map((each) => each.textContent)
  expect([names('คนลดหรือแก้ราคา'), names('คนขาย'), main().includes(part)]).toEqual([['ทุกคน', 'สมมติ หนึ่ง'], ['ทุกคน', 'สมมติ สอง'], true])
  await pick('คนลดหรือแก้ราคา', '1')
  await pick('คนขาย', '2')
  expect([asked.at(-1), location.search]).toEqual([`${week}&staffId=1&sellerId=2&topic=discount`, '?staffId=1&sellerId=2'])
  await pick('ถึงวันที่', '2026-12-10')
  expect([asked.at(-1), location.search, main().includes('7 วันล่าสุด')]).toEqual(['from=2026-12-04&to=2026-12-10&staffId=1&sellerId=2&topic=discount', '?to=2026-12-10&staffId=1&sellerId=2', false])
  list = () => 422
  await pick('ตั้งแต่วันที่', '2025-01-01')
  expect(control('ตั้งแต่วันที่').getAttribute('aria-describedby')?.split(' ').map((id) => document.getElementById(id)?.textContent)).toContain('ช่วงวันสมมติว่ายาวไป')
  expect([weekTo('2027-01-03', 0), weekTo('', Date.parse('2026-12-28T16:59:59Z'))]).toEqual(['2026-12-28', '2026-12-22'])
})

test.each([
  ['all sold their own', [person(2)], '9.2', '?sellerId=2', false], ['every row is here', [person(1, { isUnproven: true })], undefined, '', false], ['more waits', [person(1, { isUnproven: true })], '9.2', '', true],
  ['one giver', [person(1, { isUnproven: true })], undefined, '?staffId=1', true], ['one seller', [person(1, { isUnproven: true })], undefined, '?sellerId=2', true], ['nobody knows who gave it', [person(null)], '9.2', '', true],
])('BIL-01/S225 the names of who sold are told to be a part whenever some may be missing: %s', async (_, people, next, search, isPart) => {
  list = () => ({ items: [item(1)], people, ...days, next })
  await open(`/sale/owner-list${search}`)
  expect(main().includes(part)).toBe(isPart)
})

test('BIL-01/S227 loading, nothing, no server and a refusal are told apart, and none of them says that nobody gave a discount', async () => {
  let come!: (its: OwnerListPage) => void
  list = () => new Promise((done) => { come = done })
  await open()
  expect([main().includes('กำลังโหลด…'), main().includes('ไม่มีรายการ')]).toEqual([true, false])
  come({ items: [], people: [], ...days })
  await settle()
  expect([main().includes('ไม่มีรายการในช่วงวันที่ที่กำลังดู'), main().includes('กำลังโหลด…'), main().includes('ไม่มีใคร')]).toEqual([true, false, false])
  for (const [is, said, isOffline] of [[undefined, 'ติดต่อเซิร์ฟเวอร์ไม่ได้', true], [503, 'สมมติว่าไม่ได้', false]] as const) {
    list = () => is
    await pick('ถึงวันที่', is ? '2026-12-11' : '2026-12-10')
    expect([main().includes(said), main().includes('จึงไม่ทราบว่ามีรายการหรือไม่'), main().includes('ต่อเน็ตของร้าน'), main().includes('ไม่มีรายการ')]).toEqual([true, true, isOffline, false])
  }
})

test('BIL-01/S234 what was sold below its cost says how much of which line, and who sold it is nobody who gave a discount', async () => {
  rights = ['view-sales-report', 'view-cost']
  const below = { topic: 'below_cost' as const, staffId: 1, staffName: 'สมมติ หนึ่ง', amountSatang: 7654321 }
  list = () => ({ items: [item(1, { ...below, sellerId: 1, sellerName: 'สมมติ หนึ่ง', line: 3 }), item(1)], people: [person(2), person(1, below), person(null, { ...below, staffId: null, staffName: null, amountSatang: null, isAmountPartial: true })], ...days })
  await open()
  expect(rows()).toEqual([[`${no(1)}ขายต่ำกว่าทุน รายการที่ 3`, '28 ธ.ค. 2569 10:00', '–', 'สมมติ หนึ่ง', '76,543.21ต่ำกว่าทุน'], [`${no(1)}ส่วนลดท้ายบิล`, '28 ธ.ค. 2569 10:00', 'สมมติ สอง', 'สมมติ สอง', '15.00']])
  expect([rowsOf('ยอดรวมต่อคน'), rowsOf('ขายต่ำกว่าทุนต่อคนขาย')]).toEqual([[['สมมติ สอง', '1', '15.00']], [['สมมติ หนึ่ง', '1', '76,543.21'], ['ไม่ทราบว่าใคร', '1', 'ไม่ทราบมีข้อที่ไม่ทราบจำนวนเงิน']]])
  expect([[...control('คนลดหรือแก้ราคา').querySelectorAll('option')].map((each) => each.textContent), main().includes('นับบิลที่ขายหรือมาถึงเซิร์ฟเวอร์ในวันนั้น')]).toEqual([['ทุกคน', 'สมมติ สอง'], true])
  list = () => ({ items: [item(1)], people: [person(1, below), person(null, { ...below, staffId: null })], ...days, next: '9.2' })
  await pick('คนลดหรือแก้ราคา', '2')
  expect([asked.at(-1), rowsOf('ขายต่ำกว่าทุนต่อคนขาย').length, main().includes('ไม่เปลี่ยนตามคนที่กรอง'), main().includes('ยอดนี้มีเฉพาะบิลที่คุณขาย'), main().includes(part)]).toEqual([`${week}&staffId=2&topic=discount`, 2, true, true, false])
})

test.each([[true, ['view-sales-report', 'view-cost']], [false, ['view-sales-report', 'refund']]])('BIL-01/S234 that a cost nobody knows was not compared is told also when there is nothing, and only to who may see costs: %s', async (isTold, its) => {
  rights = its
  list = () => ({ items: [], people: [], ...days })
  await open()
  expect([main().includes('ไม่มีรายการในช่วงวันที่ที่กำลังดู'), main().includes('ของที่ไม่ทราบทุนแม้บางส่วนไม่ได้ตรวจ'), main().includes('ทุน')]).toEqual([true, isTold, isTold])
})

test('BIL-01/S241 who said that goods had not expired is told of which line, with no amount, and is nobody who gave a discount', async () => {
  const said = { topic: 'in_date' as const, staffId: 1, staffName: 'สมมติ หนึ่ง', amountSatang: null }
  list = () => ({ items: [item(2, { ...said, sellerId: 1, sellerName: 'สมมติ หนึ่ง', line: 3 }), item(1, { ...said, isUnproven: true, line: 1 }), item(1)], people: [person(2), person(1, { ...said, billCount: 4 }), person(1, { ...said, isUnproven: true })], ...days })
  await open()
  expect(rows()).toEqual([
    [`${no(2)}ยืนยันว่าของยังไม่หมดอายุ รายการที่ 3`, '28 ธ.ค. 2569 10:00', 'สมมติ หนึ่ง', 'สมมติ หนึ่ง', '–'], [`${no(1)}ยืนยันว่าของยังไม่หมดอายุ รายการที่ 1`, '28 ธ.ค. 2569 10:00', `สมมติ หนึ่ง${claim}`, 'สมมติ สอง', '–'],
    [`${no(1)}ส่วนลดท้ายบิล`, '28 ธ.ค. 2569 10:00', 'สมมติ สอง', 'สมมติ สอง', '15.00'],
  ])
  expect([rowsOf('ยอดรวมต่อคน'), rowsOf('ยืนยันว่าของยังไม่หมดอายุต่อคน')]).toEqual([[['สมมติ สอง', '1', '15.00']], [['สมมติ หนึ่ง', '4'], [`สมมติ หนึ่ง${claim}`, '1']]])
  expect([[...control('คนลดหรือแก้ราคา').querySelectorAll('option')].map((each) => each.textContent), main().includes('โปรแกรมไม่รู้วันบนกล่องจริง'), main().includes('ปลอดภัย')]).toEqual([['ทุกคน', 'สมมติ สอง'], true, false])
  list = () => ({ items: [item(1)], people: [person(2)], ...days })
  await pick('คนขาย', '2')
  expect(document.querySelector('[aria-label="ยืนยันว่าของยังไม่หมดอายุต่อคน"]')).toBeNull()
})

const options = (label: string) => [...control(label).querySelectorAll('option')].map((each) => each.textContent)
test('BIL-01/S243 one topic is shown, and who can be chosen is of that topic', async () => {
  const people = [person(2), person(1, { topic: 'in_date', billCount: 4, amountSatang: null }), person(2, { topic: 'below_cost' })]
  list = (params) => ({ items: [item(1)], people, ...(!params.has('page') && { next: '9.2' }), ...days })
  rights = ['view-sales-report', 'view-cost']
  await open()
  expect([options('เรื่อง'), main().includes('ไม่เปลี่ยนตามคนที่กรองหรือเรื่องที่เลือก')]).toEqual([['ทุกเรื่อง', 'ลดหรือแก้ราคา', 'ขายต่อทั้งที่ถูกกั้น', 'ยืนยันว่ายังไม่หมดอายุ', 'ขายต่ำกว่าทุน', 'เพิ่มสินค้าจากหน้าขาย'], true])
  await pick('เรื่อง', 'in_date')
  expect([asked.at(-1), location.search, options('คนยืนยันของ'), rowsOf('ยอดรวมต่อคน').length]).toEqual([`${week}&topic=in_date`, '?topic=in_date', ['ทุกคน', 'สมมติ หนึ่ง'], 1])
  await pick('คนยืนยันของ', '1')
  await push('ดูเพิ่ม')
  expect(asked.at(-1)).toBe(`${week}&staffId=1&topic=in_date&page=9.2&to=${days.to}`)
  await pick('เรื่อง', 'below_cost')
  expect([asked.at(-1), main().includes('คนยืนยันของ'), [...document.querySelectorAll('label')].map((each) => each.textContent).includes('คนลดหรือแก้ราคา')]).toEqual([`${week}&topic=below_cost`, false, false])
})

test('BIL-01/S244 nothing found of a giver is only of the discounts, when the sums have something else of the same person', async () => {
  list = () => ({ items: [], people: [person(2), person(1, { topic: 'in_date', billCount: 4, amountSatang: null })], ...days })
  await open('/sale/owner-list?staffId=1')
  expect([control('เรื่อง').value, main().includes('ไม่มีรายการเรื่องลดหรือแก้ราคาของคนที่เลือกในช่วงวันที่ที่กำลังดู'), main().includes('ดูเรื่องอื่นได้'), rowsOf('ยืนยันว่าของยังไม่หมดอายุต่อคน')]).toEqual(['discount', true, true, [['สมมติ หนึ่ง', '4']]])
})

test('BIL-01/S243 who may not see costs finds no word of them, also with an address that asks for them', async () => {
  await open('/sale/owner-list?topic=below_cost')
  expect([asked, control('เรื่อง').value, control('เรื่อง').querySelectorAll('option').length, main().includes('ทุน')]).toEqual([[week], '', 5, false])
})

test('BIL-01/S242 a topic that this page does not know leaves the sums of the others right, and its bill opens', async () => {
  const other = { topic: 'made_up' as 'discount', amountSatang: null }
  list = () => ({ items: [item(3, { ...other, line: 1 }), item(1)], people: [person(2), person(1, other)], ...days })
  await open()
  expect([rows().map(([name]) => name), rowsOf('ยอดรวมต่อคน')]).toEqual([[`${no(3)}เรื่องที่หน้านี้ยังไม่มีคำอธิบาย`, `${no(1)}ส่วนลดท้ายบิล`], [['สมมติ สอง', '1', '15.00']]])
  await push(`${no(3)}เรื่องที่หน้านี้ยังไม่มีคำอธิบาย`)
  expect(find('[role=dialog]').textContent).toContain('ยอดบิล120.50')
})

test('BIL-01/S228 once the right is gone neither the list nor the sums stay', async () => {
  list = (params) => (params.has('page') ? 403 : { items: [item(1)], people: [person(2)], ...days, next: '9.2' })
  await open()
  await push('ดูเพิ่ม')
  expect([main().includes('คุณไม่มีสิทธิ์ดูรายการนี้แล้ว'), main().includes('สมมติ สอง'), main().includes(no(1))]).toEqual([true, false, false])
})

test('BIL-01/S254 who sold on past what stopped a bill is told without why, and is nobody who sold it or gave a discount', async () => {
  const past = { topic: 'override' as const, staffId: 1, staffName: 'สมมติ หนึ่ง', amountSatang: null }
  const people = [person(2), person(1, { ...past, billCount: 3 }), person(2, { ...past, staffId: 2, staffName: 'สมมติ สอง', isUnproven: true })]
  list = () => ({ items: [item(2, past), item(2, { ...past, staffId: 2, staffName: 'สมมติ สอง', isUnproven: true }), item(1)], people, ...days, next: '9.2' })
  await open()
  const unsure = 'สมมติ สองเซิร์ฟเวอร์ยืนยันไม่ได้ว่าเป็นคนนี้'
  expect(rows()).toEqual([
    [`${no(2)}ขายต่อทั้งที่ถูกกั้น`, '28 ธ.ค. 2569 10:00', 'สมมติ หนึ่ง', 'สมมติ สอง', '–'], [`${no(2)}ขายต่อทั้งที่ถูกกั้น`, '28 ธ.ค. 2569 10:00', unsure, 'สมมติ สอง', '–'],
    [`${no(1)}ส่วนลดท้ายบิล`, '28 ธ.ค. 2569 10:00', 'สมมติ สอง', 'สมมติ สอง', '15.00'],
  ])
  expect([rowsOf('ยอดรวมต่อคน'), rowsOf('ยืนยันให้ขายต่อทั้งที่ถูกกั้นต่อคน')]).toEqual([[['สมมติ สอง', '1', '15.00']], [['สมมติ หนึ่ง', '3'], [unsure, '1']]])
  expect([options('คนลดหรือแก้ราคา'), options('คนขาย'), main().includes(part)]).toEqual([['ทุกคน', 'สมมติ สอง'], ['ทุกคน', 'สมมติ สอง'], true])
  expect([main().includes('หน้านี้ไม่บอกว่ากั้นเพราะอะไรหรือยาตัวใด เพราะเป็นข้อมูลสุขภาพ'), main().includes('ปลอดภัย')]).toEqual([true, false])
  await pick('เรื่อง', 'override')
  await pick('คนยืนยันให้ขายต่อ', '1')
  expect([asked.at(-1), options('คนยืนยันให้ขายต่อ')]).toEqual([`${week}&staffId=1&topic=override`, ['ทุกคน', 'สมมติ หนึ่ง', 'สมมติ สอง']])
  list = () => ({ items: [], people: people.slice(0, 2), ...days, next: '9.2' }) // the server is sure of all of them, and still nobody says who sold it
  await pick('คนยืนยันให้ขายต่อ', '')
  expect(main().includes(part)).toBe(true)
})

test('BIL-01/S262 what somebody added while they sold is told with its name, its price and who added it', async () => {
  const added = { topic: 'new_product' as const, line: 3, amountSatang: 4500, productName: 'ของสมมติ ก' }
  const people = [person(2), person(1, { ...added, billCount: 2, amountSatang: null, isUnproven: true })]
  list = () => ({ items: [item(3, { ...added, staffId: 1, staffName: 'สมมติ หนึ่ง', isUnproven: true }), item(2, { ...added, productName: undefined }), item(1)], people, ...days })
  await open()
  expect(rows()).toEqual([
    [`${no(3)}เพิ่มสินค้าใหม่ ของสมมติ ก รายการที่ 3`, '28 ธ.ค. 2569 10:00', `สมมติ หนึ่ง${claim}`, 'สมมติ สอง', '45.00ราคาต่อหน่วยที่ตั้ง'],
    [`${no(2)}เพิ่มสินค้าใหม่ ไม่ทราบชื่อ รายการที่ 3`, '28 ธ.ค. 2569 10:00', 'สมมติ สอง', 'สมมติ สอง', '45.00ราคาต่อหน่วยที่ตั้ง'],
    [`${no(1)}ส่วนลดท้ายบิล`, '28 ธ.ค. 2569 10:00', 'สมมติ สอง', 'สมมติ สอง', '15.00'],
  ])
  expect([rowsOf('ยอดรวมต่อคน'), rowsOf('เพิ่มสินค้าจากหน้าขายต่อคน'), options('คนลดหรือแก้ราคา')]).toEqual([[['สมมติ สอง', '1', '15.00']], [[`สมมติ หนึ่ง${claim}`, '2']], ['ทุกคน', 'สมมติ สอง']])
  await pick('เรื่อง', 'new_product')
  await pick('คนเพิ่มสินค้า', '1')
  expect([asked.at(-1), options('คนเพิ่มสินค้า')]).toEqual([`${week}&staffId=1&topic=new_product`, ['ทุกคน', 'สมมติ หนึ่ง']])
})

const perSeller = [{ sellerId: 2, sellerName: 'สมมติ สอง', billCount: 1200, noneCount: 30, someCount: 4, unknownCount: 5 }, { sellerId: null, sellerName: null, billCount: 1, noneCount: 0, someCount: 0, unknownCount: 1 }]
const shifts = { count: 51, latest: [{ id: 7, deviceId: 1, deviceName: 'เครื่องสมมติ', openedAt: '2026-12-28T01:00:00Z', receivedAt: '2026-12-28T01:01:00Z', staffId: 2, staffName: 'สมมติ สอง', isCounted: true }, { id: 5, deviceId: 2, deviceName: 'หลังร้านสมมติ', openedAt: null, receivedAt: '2026-12-27T01:01:00Z', staffId: null, staffName: null, isCounted: false }] }
test('BIL-01/S255 how often history was not asked for stands next to all bills with a drug, and a shift that the program opened leads to its page', async () => {
  rights = ['view-sales-report', 'sell']
  list = (params) => ({ items: [item(params.has('page') ? 1 : 2)], people: [person(2)], ...days, ...(!params.has('page') && { next: '9.2', asked: perSeller, shifts }) })
  await open()
  await push('ดูเพิ่ม')
  expect(rowsOf('การถามประวัติต่อคนขาย')).toEqual([['สมมติ สอง', '1,200', '30', '4', '5'], ['ไม่ทราบว่าใคร', '1', '0', '0', '1']])
  expect(rowsOf('รอบที่โปรแกรมเปิดให้')).toEqual([['เครื่องสมมติ28 ธ.ค. 2569 08:00', 'สมมติ สอง', 'มีคนนับหลังเปิดแล้ว'], ['หลังร้านสมมติไม่ทราบมาถึงเซิร์ฟเวอร์ 27 ธ.ค. 2569 08:01', 'ไม่ทราบว่าใคร', 'ยังไม่ได้รับว่ามีการนับ']])
  expect([rows().length, main().includes('ไม่ได้แปลว่าถามแล้ว'), main().includes('แสดง 2 รอบล่าสุดจาก 51 รอบ')]).toEqual([2, true, true])
  await push('เครื่องสมมติ28 ธ.ค. 2569 08:00')
  expect(location.pathname + location.search).toBe('/sale/shifts?shift=7')
})

test('BIL-01/S255 who may not open the page of the shifts sees them without a way there, and nothing is no table', async () => {
  list = () => ({ items: [], people: [], ...days, asked: [], shifts })
  await open()
  expect([rowsOf('รอบที่โปรแกรมเปิดให้').length, document.querySelector('[aria-label="รอบที่โปรแกรมเปิดให้"] button'), document.querySelector('[aria-label="การถามประวัติต่อคนขาย"]')]).toEqual([2, null, null])
  list = () => ({ items: [], people: [], ...days, asked: [], shifts: { count: 0, latest: [] } })
  await pick('ถึงวันที่', '2026-12-10')
  expect(document.querySelector('[aria-label="รอบที่โปรแกรมเปิดให้"]')).toBeNull()
})

test('BIL-01/S256 who sold below cost goes from the choice of sellers with the right to see costs', async () => {
  const props = { title: 'ให้เจ้าของดู', search: '', onSearch: () => {}, onQueue: () => {}, onShift: undefined }
  const below = { topic: 'below_cost' as const, staffId: 1, staffName: 'สมมติ หนึ่ง' }
  const Held = () => {
    const [its, setIts] = useState('view-sales-report view-cost')
    return <QueryClientProvider client={client}><button onClick={() => { list = () => ({ items: [item(1)], people: [person(2)], ...days }); setIts('view-sales-report') }}>ถอนสิทธิ์</button><main><OwnerList {...props} rights={its} /></main></QueryClientProvider>
  }
  const client = new QueryClient()
  list = () => ({ items: [item(1)], people: [person(2), person(1, below)], ...days })
  await mount(<Held />)
  await settle()
  expect(options('คนขาย')).toEqual(['ทุกคน', 'สมมติ หนึ่ง', 'สมมติ สอง'])
  await push('ถอนสิทธิ์')
  expect(options('คนขาย')).toEqual(['ทุกคน', 'สมมติ สอง'])
})

const ended: BackorderEnd = { id: 30, backorderId: 7, at: '2026-12-28T03:00:00Z', staffId: 2, staffName: 'สมมติ สอง', productId: 3, tradeName: 'Made-up A', strengthText: '1 สมมติ', baseUnit: 'เม็ด', soldAt: '2026-12-27T03:00:00Z', qty: 1200, reason: 'นับผิด สมมติ', canUndoQty: 0 }
test('BUY-04/S106 who said that no receipt will come, or took it back, of what, how many, when and why, also with the next page', async () => {
  const backorderEnds = { count: 1234, latest: [{ ...ended, id: 31, undoes: 30, qty: 1100, staffId: 9, staffName: null, reason: 'เลิกผิด สมมติ' }, ended] }
  list = (params) => ({ items: [item(params.has('page') ? 1 : 2)], people: [person(2)], ...days, ...(!params.has('page') && { next: '9.2', backorderEnds }) })
  await open()
  await push('ดูเพิ่ม')
  const what = 'Made-up A 1 สมมติขาย 27 ธ.ค. 2569 10:00'
  expect(rowsOf('เลิกค้างรับเข้า')).toEqual([[what, 'ย้อนการเลิก 1,100 เม็ด', 'ไม่ทราบชื่อ (เลข 9)28 ธ.ค. 2569 10:00', 'เลิกผิด สมมติ'], [what, 'เลิกค้าง 1,200 เม็ด', 'สมมติ สอง28 ธ.ค. 2569 10:00', 'นับผิด สมมติ']])
  expect(main()).toContain('แสดง 2 ครั้งล่าสุดจาก 1,234 ครั้ง')
  list = () => ({ items: [], people: [], ...days, backorderEnds: { count: 2, latest: [ended, { ...ended, id: 29 }] } })
  await pick('ถึงวันที่', '2026-12-10')
  expect([rowsOf('เลิกค้างรับเข้า').length, main().includes('ครั้งล่าสุดจาก')]).toEqual([2, false])
  list = () => ({ items: [], people: [], ...days, backorderEnds: { count: 0, latest: [] } })
  await pick('ถึงวันที่', '2026-12-11')
  expect(main()).not.toContain('เลิกค้างรับเข้า')
})

const chosen: LotChoice = { id: 40, at: '2026-12-28T03:00:00Z', staffId: 2, staffName: 'สมมติ สอง', productId: 3, tradeName: 'Made-up A', strengthText: '1 สมมติ', baseUnit: 'เม็ด', soldAt: '2026-12-26T18:00:00Z', boxExpiresOn: '2026-11-30', lotNo: 'MADE-UP 1', receivedOn: '2026-12-28', recordedOn: '2026-12-28', qty: 1200, undoneQty: 0, unfit: ['expired_before_sale', 'received_after_sale'] }
test('BUY-04/S124 BUY-04/S125 BUY-04/S127 who chose a lot despite a warning, which, how many, when, what it said, and what was taken out again', async () => {
  const title = 'เลือก Lot ให้ของค้างทั้งที่มีคำเตือน'
  const latest: LotChoice[] = [
    { ...chosen, id: 43, staffId: 9, staffName: null, lotNo: null, receivedOn: null, undoneQty: 1200, unfit: ['received_after_sale', 'made_up' as 'named_other_lot'] },
    { ...chosen, id: 42, undoneQty: 1100, unfit: ['box_day_differs', 'lot_day_unknown', 'undone_by_hand'] },
    { ...chosen, id: 41, unfit: ['named_other_lot', 'named_lot_was_held'] },
    chosen,
  ]
  list = (params) => ({ items: [item(params.has('page') ? 1 : 2)], people: [person(2)], ...days, ...(!params.has('page') && { next: '9.2', lotChoices: { count: 1234, latest } }) })
  await open()
  await push('ดูเพิ่ม')
  const [sold, by] = ['ขาย 27 ธ.ค. 2569 01:00', 'สมมติ สอง28 ธ.ค. 2569 10:00']
  const what = `Made-up A 1 สมมติLot MADE-UP 1${sold}`
  expect(rowsOf(title)).toEqual([
    [`Made-up A 1 สมมติLot ไม่ทราบ${sold}`, '1,200 เม็ดถอนแล้ว', 'ไม่ทราบชื่อ (เลข 9)28 ธ.ค. 2569 10:00', 'ไม่ทราบวันที่รับ เข้าระบบเมื่อ 28 ธ.ค. 2569 หลังวันที่ขาย (27 ธ.ค. 2569)ไม่ทราบเหตุ โหลดหน้าใหม่ แล้วดูอีกครั้ง'],
    [what, '1,200 เม็ดถอนแล้ว 1,100 เม็ด', by, 'วันหมดอายุไม่ตรงกับบนกล่องที่คนขายใส่ (30 พ.ย. 2569)ไม่ทราบวันหมดอายุของ Lot นี้ แต่คนขายใส่วันบนกล่องไว้ (30 พ.ย. 2569)คนถอนรายการนี้ออกจาก Lot นี้ หรือ Lot ที่เลขและวันหมดอายุเหมือนกันแล้ว'],
    [what, '1,200 เม็ด', by, 'คนขายบอกว่าหยิบ Lot อื่นคนขายบอก Lot นี้เอง แต่ตอนบิลมาถึง Lot ถูกกักอยู่'],
    [what, '1,200 เม็ด', by, 'หมดอายุก่อนวันที่ขาย (27 ธ.ค. 2569)รับเข้าเมื่อ 28 ธ.ค. 2569 หลังวันที่ขาย (27 ธ.ค. 2569)'],
  ])
  for (const said of ['แสดง 4 ครั้งจาก 1,234 ครั้ง', 'เตือนเรื่องอื่นนอกจากรับเข้าหลังวันที่ขายขึ้นก่อน', 'นับวันที่เลือก ไม่ใช่วันที่ขาย', 'มีเฉพาะที่คุณทำเอง']) expect(main()).toContain(said)
  list = () => ({ items: [], people: [], ...days, lotChoices: { count: 1, latest: [chosen] } })
  await pick('ถึงวันที่', '2026-12-10')
  expect([rowsOf(title).length, main().includes('ครั้งจาก')]).toEqual([1, false])
  list = () => ({ items: [], people: [], ...days, lotChoices: { count: 0, latest: [] } })
  await pick('ถึงวันที่', '2026-12-11')
  expect(main()).not.toContain(title)
})
