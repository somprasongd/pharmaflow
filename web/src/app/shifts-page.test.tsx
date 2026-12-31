// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Shift, ShiftCash, ShiftDetails, ShiftEvent, ShiftPage } from '@/api/api.gen.schemas'
import { choose, click, find, mount, pass, settled, until } from '@/ui/testing'
import { Program } from './program'

// The whole program with a server that is made up, as is everybody and everything in it.
const shift = (id: number, more: Partial<Shift> = {}): Shift => ({ id, deviceId: 7, deviceName: 'หน้าร้านสมมติ', deviceCode: 'A', beganAt: '2026-12-28T02:00:00Z', isClosed: true, isPassed: false, openedAt: '2026-12-28T02:00:00Z', openedById: 2, openedByName: 'สมมติ สอง', isByProgram: false, floatSatang: 100000, closedAt: '2026-12-28T11:00:00Z', closedById: 3, closedByName: 'สมมติ สาม', countedSatang: 150000, removedSatang: 50000, checks: [], ...more })
const opened = { isClosed: false, closedAt: null, closedById: null, closedByName: null, countedSatang: null, removedSatang: null }
const cash = (more: Partial<ShiftCash> = {}): ShiftCash => ({ billCount: 3, billsSatang: 52000, inSatang: 1000, outSatang: 3000, netSatang: 50000, floatSatang: 100000, isFloatFromCount: false, expectedSatang: 150000, differenceSatang: 0, shownExpectedSatang: 150000, shownCashSatang: 50000, unsure: [], ...more })
const event = (kind: string, more: Partial<ShiftEvent> = {}): ShiftEvent => ({ kind, at: '2026-12-28T02:00:00Z', receivedAt: '2026-12-28T02:01:00Z', staffId: 2, staffName: 'สมมติ สอง', amountSatang: 100000, reason: null, checks: [], ...more })
const days = { from: '2026-09-30', to: '2026-12-28' }
const of = (shifts: Shift[], more: Partial<ShiftPage> = {}): ShiftPage => ({ shifts, kept: [], ...days, ...more })

let me: { id: number; rights: string[] }
let asked: string[]
let isListAway: boolean
let pendingAsked: number
/** What was sent to say that somebody looked, and what the server says to it: a status, or nothing at all. */
let looked: [path: string, body: string][]
let onLooked: () => number | Promise<number>
/** What GET /api/shifts and GET /api/shifts/{id} say. A status in place of it: a refusal. */
let list: (params: URLSearchParams) => ShiftPage | number | Promise<ShiftPage>
let one: (id: number) => ShiftDetails | number | Promise<ShiftDetails>
const problems: Record<number, string> = { 403: 'forbidden', 404: 'not_found', 409: 'shift_acknowledged', 422: 'invalid_input', 503: 'busy' }
const answer = (body: unknown) => (typeof body === 'number' ? new Response(JSON.stringify({ code: problems[body], message: 'สมมติว่าไม่ได้', ...(body === 422 && { fields: [{ field: 'to', message: 'ช่วงวันสมมติว่ายาวไป' }] }) }), { status: body }) : new Response(JSON.stringify(body)))
beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  me = { id: 1, rights: ['sell'] }
  asked = []
  isListAway = false
  pendingAsked = 0
  looked = []
  onLooked = () => 204
  list = () => of([shift(2, { ...opened, deviceId: 8, deviceName: 'หลังร้านสมมติ', deviceCode: 'B' }), shift(1)])
  one = (id) => ({ shift: shift(id), events: [event('open'), event('close')] })
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    if (path === '/api/pending') pendingAsked++
    if (path === '/api/me') return answer({ name: `สมมติ ${me.id}`, roles: ['owner'], shopId: 1, shop: 'ร้านสมมติ', device: 'หน้าร้าน', deviceCode: 'A', idleSeconds: 600, theme: 'mangosteen', colorMode: 'light', ...me })
    if (!/^\/api\/(shifts|devices)/.test(path)) return answer(503)
    if (path.endsWith('/acknowledgement')) {
      looked.push([path, `${init?.body}`])
      const status = await onLooked()
      return status === 204 ? new Response(null, { status }) : answer(status)
    }
    asked.push(path)
    if (path === '/api/devices') return answer(isListAway ? 503 : [{ id: 7, code: 'A', name: 'หน้าร้านสมมติ' }, { id: 9, code: 'C', name: 'เครื่องพักสมมติ' }])
    const { pathname, searchParams } = new URL(path, 'http://made-up')
    return answer(await (pathname === '/api/shifts' ? list(searchParams) : one(Number(pathname.split('/').at(-1)))))
  })
})
afterEach(() => { vi.unstubAllGlobals() })

const settle = () => act(settled)
const text = () => document.body.textContent
const main = () => find('main').textContent
const dialog = () => find('[role=dialog]').textContent
const rows = () => [...document.querySelectorAll('main tbody tr')].map((row) => [...row.querySelectorAll('th, td > span:last-child')].map((each) => each.textContent))
const headers = () => [...document.querySelectorAll('main thead th')].map((each) => each.textContent)
const control = (label: string) => { const its = [...document.querySelectorAll('label')].find((each) => each.textContent === label); return (its?.htmlFor ? document.getElementById(its.htmlFor) : its?.querySelector('input')) as HTMLInputElement }
const options = () => [...control('เครื่อง').querySelectorAll('option')].map((each) => each.textContent)
const push = async (name: string) => { const its = [...document.querySelectorAll('button')].find((each) => (each.getAttribute('aria-label') ?? each.textContent) === name); if (!its) throw new Error(`no ${name} in ${text()}`); its.focus(); await click(its); await settle() }
const openRow = async (n: number) => { const its = document.querySelectorAll<HTMLElement>('main tbody th button')[n]!; its.focus(); await click(its); await settle(); return its }
async function open(path = '/sale/shifts') {
  history.replaceState(null, '', path)
  await mount(<Program />)
  await settle()
}
/** The server has somebody else, or this one with other rights, and the page hears of it. */
const isNow = async (id: number, rights: string[]) => { me = { id, rights }; await act(async () => document.dispatchEvent(new Event('visibilitychange'))); await settle() }
/** What nobody without view-expected-cash may read, nor that it is kept from them. */
const secret = /ควรมี|ผลต่าง|ต่าง|ตรง|ขาด|เกิน|สุทธิ|ไม่แน่|ไม่ทราบ|ไม่แสดง|บิลที่ไม่อยู่/

test('PAY-03/S100 the menu opens the shifts of every device, the newest first, and says where to do more', async () => {
  await open('/dashboard')
  await click(find('nav[aria-label="Menu หลัก"] a[href="/sale/shifts"]'))
  await settle()
  expect([asked, find('main h1').textContent]).toEqual([['/api/shifts'], 'รอบขาย'])
  expect(headers()).toEqual(['เครื่องและเวลาเปิด', 'คนเปิด', 'สถานะ', 'นับได้'])
  expect(rows()).toEqual([
    ['หลังร้านสมมติ (B) · 28 ธ.ค. 2569 09:00', 'สมมติ สอง', 'เปิดอยู่', 'ยังไม่ปิด'],
    ['หน้าร้านสมมติ (A) · 28 ธ.ค. 2569 09:00', 'สมมติ สอง', 'ปิดแล้ว 28 ธ.ค. 2569 18:00สมมติ สาม', '1,500.00นำออก 500.00'],
  ])
  expect(main()).toContain('รอบที่เริ่ม 30 ก.ย. 2569 ถึง 28 ธ.ค. 2569 · โหลดแล้ว 2 รอบ ครบแล้ว')
  expect(main()).toContain('ทำที่เครื่องขาย')
})

test('PAY-03/S101 PAY-03/S102 the filters go to the server and stand in the address, and every device that was loaded can be chosen', async () => {
  await open()
  expect(options()).toEqual(['ทุกเครื่อง', 'หน้าร้านสมมติ (A)', 'หลังร้านสมมติ (B)'])
  await choose(control('เครื่อง'), '7')
  await settle()
  await click(control('เฉพาะที่ยังไม่ปิด'))
  await settle()
  await choose(control('ตั้งแต่วันที่'), '2026-12-01')
  await settle()
  expect([asked.at(-1), location.search]).toEqual(['/api/shifts?from=2026-12-01&deviceId=7&closed=false', '?from=2026-12-01&deviceId=7&closed=false'])
  const before = asked.length
  for (const day of ['0002-12-05', '2569-12-05']) await choose(control('ถึงวันที่'), day)
  await settle()
  expect([asked.length, main().includes('ปีในช่องนี้เป็น ค.ศ.'), asked.includes('/api/devices')]).toEqual([before, true, false])
})

test('PAY-03/S101 PAY-03/S102 an address opens the page with its filters, without those that are wrong, and a refusal of the days is told at the field', async () => {
  list = () => 422
  await open('/sale/shifts?closed=false&deviceId=99&from=never&to=2026-12-01&shift=x')
  expect(asked).toEqual(['/api/shifts?to=2026-12-01&deviceId=99&closed=false'])
  expect([control('เฉพาะที่ยังไม่ปิด').getAttribute('aria-checked') ?? `${control('เฉพาะที่ยังไม่ปิด').checked}`, control('เครื่อง').value, options()]).toEqual(['true', '99', ['ทุกเครื่อง', 'ไม่ทราบชื่อ (เลข 99)']])
  expect(document.getElementById(control('ถึงวันที่').getAttribute('aria-describedby')?.split(' ')[0] ?? '')?.textContent).toBe('ช่วงวันสมมติว่ายาวไป')
})

test.each([[false, ['ทุกเครื่อง', 'หน้าร้านสมมติ (A)', 'หลังร้านสมมติ (B)', 'เครื่องพักสมมติ (C)']], [true, ['ทุกเครื่อง', 'หน้าร้านสมมติ (A)', 'หลังร้านสมมติ (B)']]])('PAY-03/S102 who manages the shop chooses from every device. The list is away: %s', async (isAway, want) => {
  me.rights = ['sell', 'manage-shop']
  isListAway = isAway
  await open()
  expect([options(), main().includes('โหลดรายชื่อไม่ได้'), rows().length]).toEqual([want, isAway, 2])
})

test('PAY-03/S103 the next page goes on with the days of the answer, nothing twice, also when it did not come at first', async () => {
  let isDown = true
  list = (params) => (!params.has('page') ? of([shift(3), shift(2)], { next: '9.2' }) : isDown ? 503 : of([shift(2), shift(1)]))
  await open()
  await push('ดูเพิ่ม')
  expect([asked.at(-1), rows().length, main().includes('ที่เห็นอาจไม่ครบ')]).toEqual([`/api/shifts?page=9.2&from=${days.from}&to=${days.to}`, 2, true])
  isDown = false
  await push('ลองใหม่')
  expect([rows().length, main().includes('โหลดแล้ว 3 รอบ ครบแล้ว')]).toEqual([3, true])
})

const missing = { why: 'missing', count: 2 } as const
test.each<[string, Partial<Shift>, Partial<ShiftCash>, string]>([
  ['certain and the same', {}, {}, 'ตรง'],
  ['too little', {}, { differenceSatang: -2050 }, 'ขาด 20.50'],
  ['too much', {}, { differenceSatang: 5 }, 'เกิน 0.05'],
  ['the same but not certain', {}, { unsure: [missing] }, 'ยังไม่แน่ ตอนนี้ต่าง 0.00'],
  ['too little and not certain', {}, { differenceSatang: -2050, unsure: [missing] }, 'ยังไม่แน่ ตอนนี้ขาด 20.50'],
  ['not known', { floatSatang: null }, { floatSatang: null, expectedSatang: null, differenceSatang: null }, 'ไม่ทราบ'],
  ['still open', opened, { differenceSatang: null }, 'ยังไม่ปิด'],
])('PAY-03/S104 PAY-03/S106 the difference is told as it is: %s', async (_, more, its, want) => {
  me.rights = ['view-expected-cash']
  list = () => of([shift(1, { ...more, cash: cash(its) })])
  one = () => ({ shift: shift(1, { ...more, cash: cash(its) }), events: [] })
  await open()
  expect(headers().slice(-2)).toEqual(['ควรมี', 'ผลต่าง'])
  expect(rows()[0]!.slice(-2)).toEqual([`${its.expectedSatang === null ? 'ไม่ทราบ' : '1,500.00'}เงินสดสุทธิ 500.00`, want])
  expect([rows()[0]![2]!.includes('ยังไม่รู้เงินเริ่มต้น'), rows()[0]![2]!.includes('ยอดยังไม่แน่')]).toEqual([its.floatSatang === null, !!its.unsure])
  await openRow(0)
  expect(dialog()).toContain(`ผลต่าง${want}`)
  expect([dialog().includes('จึงบอกไม่ได้ว่าควรมี'), dialog().includes('ขาด 2 รายการ')]).toEqual([its.floatSatang === null, !!its.unsure])
})

test('PAY-03/S105 who may not see what should be there finds no word, column or badge of it, also in one shift', async () => {
  const all = [event('open'), event('count', { amountSatang: 120000 }), event('cash_out', { amountSatang: 3000, reason: 'ซื้อของสมมติ' }), event('close')]
  one = (id) => ({ shift: shift(id, { checks: ['overlap'] }), events: all })
  list = () => of([shift(1, { checks: ['overlap'] })])
  await open()
  expect(rows()[0]).toEqual(['หน้าร้านสมมติ (A) · 28 ธ.ค. 2569 09:00', 'สมมติ สอง', 'ปิดแล้ว 28 ธ.ค. 2569 18:00สมมติ สามมีเรื่องให้ดู', '1,500.00นำออก 500.00'])
  expect(main()).not.toMatch(secret)
  await openRow(0)
  expect(dialog()).toContain('เงินที่นับตอนปิด1,500.00')
  expect(dialog()).not.toMatch(secret)
})

test('PAY-03/S105 the sums go when the next page comes without them', async () => {
  me.rights = ['sell', 'view-expected-cash']
  list = (params) => (params.has('page') ? of([shift(1)]) : of([shift(2, { cash: cash({ unsure: [missing] }) })], { next: '9.2', outside: { billCount: 4, unknownCount: 0, cashSatang: 100 } }))
  await open()
  expect(main()).toMatch(secret)
  await push('ดูเพิ่ม')
  expect([rows().length, secret.exec(main())]).toEqual([2, null])
})

test('PAY-03/S106 PAY-03/S107 nothing that nobody knows is told as 0, and a true 0 is', async () => {
  me.rights = ['view-expected-cash']
  const nothing = shift(1, { deviceName: '', openedAt: null, openedById: null, openedByName: null, isByProgram: null, floatSatang: null, closedAt: null, closedById: null, closedByName: null, countedSatang: null, removedSatang: null, checks: ['not_opened'],
    cash: cash({ billCount: null, billsSatang: null, inSatang: 0, outSatang: 0, netSatang: null, floatSatang: null, expectedSatang: null, differenceSatang: null, unsure: [{ why: 'not_opened', count: 0 }] }) })
  list = () => of([nothing, shift(2, { countedSatang: 0, removedSatang: 0, cash: cash() })])
  one = () => ({ shift: nothing, events: [event('open', { at: null, staffId: null, staffName: null, amountSatang: null }), event('close', { staffName: null, shown: { expectedSatang: null, cashSatang: null, reason: 'ฝากกุญแจสมมติ' } })] })
  await open()
  expect(rows()[0]).toEqual(['ไม่ทราบชื่อเครื่อง (A) · ไม่ทราบเวลาเปิด รายการแรก 28 ธ.ค. 2569 09:00', 'ยังไม่ได้รับรายการเปิดรอบ', 'ปิดแล้ว ไม่ทราบไม่ทราบยังไม่รู้เงินเริ่มต้นยอดยังไม่แน่', 'ไม่ทราบนำออก ไม่ได้ใส่', 'ไม่ทราบเงินสดสุทธิ ไม่ทราบ', 'ไม่ทราบ'])
  expect(rows()[1]![3]).toBe('0.00นำออก 0.00')
  await openRow(0)
  for (const words of ['เงินเริ่มต้นไม่ทราบ', 'เงินสดจากบิลไม่ทราบ (ไม่ทราบว่ากี่ใบ)', 'เงินเข้า0.00', 'เงินสดสุทธิไม่ทราบ', 'ไม่ทราบ ถึงเซิร์ฟเวอร์ 28 ธ.ค. 2569 09:01', 'ไม่ทราบชื่อ (เลข 2)', 'เงินที่นำออกตอนปิดไม่ได้ใส่', 'เครื่องไม่ได้บอกเงินที่ควรมีหมายเหตุตอนปิด: ฝากกุญแจสมมติ']) expect(dialog()).toContain(words)
  expect(dialog()).not.toMatch(/ไม่เท่ากับที่เครื่องแสดง|เหตุผลของผลต่าง/)
})

test.each<[string, Partial<Shift>, ShiftCash | undefined, string, string]>([
  ['the program', { isByProgram: true, floatSatang: null }, undefined, 'โปรแกรมเปิดให้ตอน สมมติ สอง รับเงินไม่มีคนนับเงินเริ่มต้น', 'เงินเริ่มต้นไม่ทราบตอนเปิด'],
  ['somebody who left it empty', { floatSatang: null }, undefined, 'สมมติ สองไม่ได้ใส่เงินเริ่มต้น', 'เงินเริ่มต้นไม่ทราบตอนเปิด'],
  ['the program, and a count told it later', { isByProgram: true, floatSatang: null }, cash({ floatSatang: 90000, isFloatFromCount: true }), 'โปรแกรมเปิดให้ตอน สมมติ สอง รับเงินตอนเปิดรอบไม่มีคนนับ เงินเริ่มต้นมาจากการนับทีหลัง', 'เงินเริ่มต้น900.00 มาจากการนับระหว่างรอบ เงินที่ขาดหรือเกินก่อนนับจึงไม่เห็น'],
  ['somebody who left it empty, and a count told it later', { floatSatang: null }, cash({ floatSatang: 90000, isFloatFromCount: true }), 'สมมติ สองตอนเปิดรอบไม่ได้ใส่ยอด เงินเริ่มต้นมาจากการนับทีหลัง', 'เงินเริ่มต้น900.00 มาจากการนับระหว่างรอบ'],
  ['nobody that the server heard of, and a count told it later', { openedAt: null, floatSatang: null, checks: ['not_opened'] }, cash({ floatSatang: 90000, isFloatFromCount: true }), 'ยังไม่ได้รับรายการเปิดรอบ', 'เงินเริ่มต้น900.00 มาจากการนับระหว่างรอบ'],
])('PAY-03/S107 who opened it and where the float is from: %s', async (_, more, sums, opener, float) => {
  const its = shift(1, { ...more, ...(sums && { cash: sums }) })
  list = () => of([its])
  one = () => ({ shift: its, events: [] })
  await open()
  expect([rows()[0]![1], main().match(/เงินเริ่มต้นมาจากการนับ/g)?.length ?? 0, sums && main().includes('ไม่มีคนนับเงินเริ่มต้น')]).toEqual([opener, sums ? 1 : 0, sums && false])
  await openRow(0)
  expect(dialog()).toContain(float)
})

test('PAY-03/S108 every reason is told with what to do, and once', async () => {
  me.rights = ['view-expected-cash']
  const its = shift(1, { checks: ['overlap', 'staff_no_right', 'made_up'], cash: cash({ unsure: [missing, { why: 'overlap', count: 0 }] }) })
  list = () => of([its])
  one = () => ({ shift: its, events: [event('cash_in', { reason: null, checks: ['staff_no_right', 'reason_missing'] })] })
  await open()
  expect(rows()[0]![2]).toBe('ปิดแล้ว 28 ธ.ค. 2569 18:00สมมติ สามยอดยังไม่แน่มีเรื่องให้ดู')
  await openRow(0)
  const told = [...document.querySelectorAll('[role=dialog] li')].map((each) => each.textContent)
  expect(told.map((each) => /ขาด 2 รายการ.* · ต่อเน็ต|เปิดรอบใหม่ทั้งที่|ไม่มีสิทธิ์.* · ถาม|made_up/.exec(each) !== null)).toEqual([true, true, true, true])
  expect([dialog().includes('ยังไม่ได้แปลว่าคนปิดนับผิด'), dialog().includes('เงินเข้าหรือออกไม่มีเหตุผล')]).toEqual([true, true])
})

test('PAY-03/S109 what is in no shift is told apart from the shifts, and what nobody knows of it is no 0', async () => {
  me.rights = ['view-expected-cash']
  const kept = ['unreadable', 'other_content'].map((why, i) => ({ deviceId: 7 + i, deviceName: `เครื่องสมมติ ${i}`, deviceCode: 'AB'[i]!, why, count: i + 2, lastAt: '2026-12-27T03:00:00Z', lastId: 70 + i }))
  list = () => of([shift(1, { cash: cash() })], { kept, outside: { billCount: 5, unknownCount: 2, cashSatang: 30000 } })
  await open()
  for (const words of ['เครื่องสมมติ 0 (A): อ่านไม่ได้ 2 รายการ ล่าสุดมาถึง 27 ธ.ค. 2569 10:00', 'เครื่องสมมติ 1 (B): ซ้ำกับรายการเดิมแต่เนื้อหาไม่ตรงกัน 3 รายการ', 'ให้คนที่จัดการเงินเข้า–ออกได้กดรับทราบ', 'ไม่อยู่ในรอบใด 5 ใบ', 'เงินสดรวม 300.00 ไม่รวมใบที่ไม่ทราบเงินสด', 'ไม่ทราบว่าเป็นเงินสดเท่าไร 2 ใบ', 'รายการเปิดรอบอาจยังมาไม่ถึง']) expect(main()).toContain(words)
  expect(rows()[0]![2]).toBe('ปิดแล้ว 28 ธ.ค. 2569 18:00สมมติ สาม')
  list = () => of([], { outside: { billCount: 2, unknownCount: 2, cashSatang: 0 } })
  await click(control('เฉพาะที่ยังไม่ปิด'))
  await settle()
  expect([main().includes('ไม่ทราบว่าเป็นเงินสดเท่าไร 2 ใบ'), main().includes('0.00'), main().includes('ต้องให้คนดู')]).toEqual([true, false, false])
  list = () => of([], { outside: { billCount: 0, unknownCount: 0, cashSatang: 0 } })
  await click(control('เฉพาะที่ยังไม่ปิด'))
  await settle()
  expect(main()).not.toContain('ไม่อยู่ในรอบใด')
})

test('PAY-03/S142 what customers got back is told apart from the sales, and what is in no shift too', async () => {
  me.rights = ['view-expected-cash']
  const its = shift(1, { cash: cash({ returns: { count: 1234, paid: [{ method: 'cash', amountSatang: 12500 }, { method: 'transfer', amountSatang: 700 }] } }) })
  list = () => of([its], { outside: { billCount: 0, unknownCount: 0, cashSatang: 0, returns: { count: 2, paid: [] } } })
  one = () => ({ shift: its, events: [] })
  await open()
  expect([main().includes('มีใบคืนที่ไม่อยู่ในรอบใด 2 ใบ'), main().includes('ไม่มีเงินคืน (2 ใบคืน)'), main().includes('มีบิลที่ไม่อยู่ในรอบใด')]).toEqual([true, true, false])
  await openRow(0)
  expect(dialog()).toContain('เงินสดจากบิล520.00 (3 ใบ)คืนให้ลูกค้าเงินสด 125.00 · โอน 7.00 (1,234 ใบคืน)เงินเข้า')
  one = () => ({ shift: shift(2, { cash: cash() }), events: [] })
  list = () => of([shift(2, { cash: cash() })])
  await click(control('เฉพาะที่ยังไม่ปิด'))
  await settle()
  expect(main()).not.toContain('ใบคืน')
})

test('BIL-03/S65 returns of which nobody knows all of the money do not count as nothing', async () => {
  me.rights = ['view-expected-cash']
  const its = shift(1, { cash: cash({ returns: { count: 2, unknownCount: 1, paid: [{ method: 'cash', amountSatang: 12500 }] } }) })
  list = () => of([its], { outside: { billCount: 0, unknownCount: 0, cashSatang: 0, returns: { count: 1, unknownCount: 1, paid: [] } } })
  one = () => ({ shift: its, events: [] })
  await open()
  expect(main()).toContain('ไม่ทราบยอดเงิน (1 ใบคืน ไม่ทราบเงินที่คืนครบ 1 ใบ)')
  await openRow(0)
  expect(dialog()).toContain('เงินสด 125.00 (2 ใบคืน ไม่ทราบเงินที่คืนครบ 1 ใบ)')
})

test('PAY-03/S110 one shift tells all that happened in the order of the server, and closing it goes back to its row', async () => {
  me.rights = ['view-expected-cash']
  one = (id) => ({ shift: shift(id, { cash: cash() }), events: [
    event('open'), event('count', { pieces: [{ valueSatang: 100000, qty: 1 }, { valueSatang: 25, qty: 4 }] }), event('cash_in', { amountSatang: 1000, reason: 'แลกเหรียญสมมติ' }), event('cash_out', { amountSatang: 3000, reason: 'ซื้อของสมมติ' }),
    event('close', { staffId: 3, staffName: 'สมมติ สาม', amountSatang: 150000, shown: { expectedSatang: 150000, cashSatang: 50000, reason: 'ทอนผิดสมมติ' } }), event('later')] })
  await open('/sale/shifts?closed=false')
  const row = await openRow(1)
  expect([location.search, asked.at(-1)]).toEqual(['?closed=false&shift=1', '/api/shifts/1'])
  expect([...document.querySelectorAll('[role=dialog] tbody tr')].map((each) => [...each.querySelectorAll('th, td > span:last-child')].map((cell) => cell.textContent).filter((_, i) => i !== 1))).toEqual([
    ['เปิดรอบ', 'สมมติ สอง', '1,000.00', ''], ['นับเงินระหว่างรอบ', 'สมมติ สอง', '1,000.00', 'นับเป็น 1,000.00 × 1 · 0.25 × 4'], ['เงินเข้า', 'สมมติ สอง', '10.00', 'เหตุผล: แลกเหรียญสมมติ'], ['เงินออก', 'สมมติ สอง', '30.00', 'เหตุผล: ซื้อของสมมติ'],
    ['ปิดรอบ', 'สมมติ สาม', '1,500.00', 'เครื่องแสดงว่าควรมี 1,500.00เหตุผลของผลต่าง: ทอนผิดสมมติ'], ['ไม่ทราบว่าเป็นรายการใด (later)', 'สมมติ สอง', '1,000.00', ''],
  ])
  expect(dialog()).not.toContain('ไม่เท่ากับที่เครื่องแสดง')
  await push('ปิด')
  await until(() => expect(location.search).toBe('?closed=false'))
  await pass(20)
  expect([document.querySelector('[role=dialog]'), document.activeElement === row]).toEqual([null, true])
})

test('PAY-03/S152 a number that was given up is told in Thai, and has no sum that anybody could know', async () => {
  one = (id) => ({ shift: shift(id), events: [event('unused', { amountSatang: null })] })
  await open('/sale/shifts?shift=1')
  const row = find('[role=dialog] tbody tr').textContent
  expect(row).toContain('ไม่ได้คืนของ')
  expect([row.includes('ไม่มี'), row.includes('ไม่ทราบ')]).toEqual([true, false])
})
test.each([[404, 'ไม่พบรอบขายนี้'], [503, 'โหลดรอบขายนี้ไม่ได้']])('PAY-03/S110 an address opens one shift, and %i is told as such', async (status, words) => {
  one = () => status
  await open('/sale/shifts?shift=9')
  expect(['ไม่พบรอบขายนี้', 'โหลดรอบขายนี้ไม่ได้'].filter((each) => dialog().includes(each))).toEqual([words])
  await push('ปิด')
  expect(location.search).toBe('')
})

test('PAY-03/S111 what the device showed is set beside what is worked out now, and nobody is blamed', async () => {
  me.rights = ['view-expected-cash']
  one = (id) => ({ shift: shift(id, { cash: cash({ expectedSatang: 162000, netSatang: 62000, differenceSatang: -12000 }) }), events: [] })
  await open('/sale/shifts?shift=1')
  for (const words of ['เงินที่ควรมี ตอนปิดเครื่องแสดง 1,500.00 ตอนนี้คิดได้ 1,620.00', 'เงินสดสุทธิ ตอนปิดเครื่องแสดง 500.00 ตอนนี้คิดได้ 620.00', 'ไม่ได้แปลว่าคนปิดนับผิด']) expect(dialog()).toContain(words)
})

test('PAY-03/S111 a sum that the device did not show, though it is known now, is no difference', async () => {
  me.rights = ['view-expected-cash']
  one = (id) => ({ shift: shift(id, { cash: cash({ shownExpectedSatang: null, shownCashSatang: null }) }), events: [] })
  await open('/sale/shifts?shift=1')
  expect([dialog().includes('ผลต่างตรง'), dialog().includes('ตอนปิดเครื่องแสดง')]).toEqual([true, false])
})

test.each([['missing', true], ['not_opened', false], ['by_time', false]] as const)('PAY-03/S107 to count is told only where it makes the float known: %s', async (why, isTold) => {
  me.rights = ['view-expected-cash']
  one = (id) => ({ shift: shift(id, { ...opened, floatSatang: null, cash: cash({ floatSatang: null, expectedSatang: null, differenceSatang: null, unsure: [{ why, count: 0 }] }) }), events: [] })
  await open('/sale/shifts?shift=1')
  expect([dialog().includes('จึงบอกไม่ได้ว่าควรมี'), dialog().includes('นับเงินที่เครื่องขายก่อนปิดรอบ')]).toEqual([true, isTold])
})

test.each([[['sell'], true], [['manage-cash'], true], [['view-expected-cash'], true], [['view-sales-report', 'refund', 'manage-shop'], false]])('PAY-03/S112 with %s the page opens: %s', async (rights, isOpen) => {
  me.rights = rights
  await open()
  expect([rows().length, main().includes('ไม่มีสิทธิ์เปิดหน้านี้'), asked.length > 0]).toEqual([isOpen ? 2 : 0, !isOpen, isOpen])
})

test.each(['the list', 'the shift'])('PAY-03/S112 a refusal of %s takes every shift off the screen', async (what) => {
  await open()
  if (what === 'the list') { list = () => 403; await click(control('เฉพาะที่ยังไม่ปิด')); await settle() } else { one = () => 403; await openRow(0) }
  expect([main().includes('คุณไม่มีสิทธิ์ดูรายการนี้แล้ว'), text().includes('สมมติ สอง'), document.querySelector('[role=dialog]')]).toEqual([true, false, null])
})

test('PAY-03/S113 that there is no shift and that nobody knows are told apart', async () => {
  list = () => 503
  await open()
  expect([main().includes('จึงไม่ทราบว่ามีรอบหรือไม่'), /ไม่มีรอบ|ไม่มีรายการ|โหลดแล้ว \d/.test(main()), document.querySelector('table')]).toEqual([true, false, null])
  list = () => of([])
  await push('ลองใหม่')
  expect([main().includes('ไม่มีรอบขายในช่วงวันที่ที่กำลังดู'), main().includes('ยังส่งไม่ถึงเซิร์ฟเวอร์'), main().includes('ไม่ทราบ')]).toEqual([true, true, false])
  await click(control('เฉพาะที่ยังไม่ปิด'))
  await settle()
  expect(main()).toContain('ไม่มีรอบที่ยังไม่ปิดในช่วงวันที่')
})

test('PAY-03/S113 no shift of the device that was chosen does not say that the shop has none', async () => {
  list = () => of([])
  await open('/sale/shifts?deviceId=7')
  expect(main()).toContain('ไม่มีรอบขายของเครื่องที่เลือกในช่วงวันที่')
})

test.each([['?closed=false', true], ['?closed=false&from=2026-12-01', false], ['', false]])('PAY-03/S101 that older ones are left out is told with those that are not closed: %s', async (search, isTold) => {
  await open(`/sale/shifts${search}`)
  expect([rows().length, main().includes('รอบเก่ากว่าช่วงนี้ให้เลือกวัน')]).toEqual([2, isTold])
})

test.each([['another person', 2, ['view-expected-cash']], ['the same person without the right', 1, ['sell']]])('PAY-03/S114 nothing of before stays before the new comes: %s', async (_, id, rights) => {
  me.rights = ['sell', 'view-expected-cash']
  const its = shift(1, { cash: cash({ differenceSatang: -4321 }) })
  list = () => of([its])
  one = () => ({ shift: its, events: [] })
  await open('/sale/shifts?shift=1')
  expect(text().match(/43\.21/g)?.length).toBe(2)
  list = () => new Promise(() => {})
  one = () => new Promise(() => {})
  await isNow(id, rights)
  expect([/43\.21|สมมติ สาม/.test(text()), main().includes('กำลังโหลด…')]).toEqual([false, true])
})

test('PAY-03/S121 two devices of one name are told apart, and a time that no device told is not known', async () => {
  list = () => of([shift(2, { deviceId: 8, deviceCode: 'B' }), shift(1, { openedAt: null, beganAt: null })])
  await open()
  expect(options()).toEqual(['ทุกเครื่อง', 'หน้าร้านสมมติ (A)', 'หน้าร้านสมมติ (B)'])
  expect(rows().map(([first]) => first)).toEqual(['หน้าร้านสมมติ (B) · 28 ธ.ค. 2569 09:00', 'หน้าร้านสมมติ (A) · ไม่ทราบเวลาเปิด รายการแรก ไม่ทราบ'])
})

test('PAY-03/S121 the names of the devices can be asked for again when they did not come', async () => {
  me.rights = ['sell', 'manage-shop']
  isListAway = true
  await open()
  isListAway = false
  await push('โหลดรายชื่อเครื่องใหม่')
  expect([options().includes('เครื่องพักสมมติ (C)'), main().includes('โหลดรายชื่อ')]).toEqual([true, false])
})

test.each([[false, true], [true, false]])('PAY-03/S121 PAY-03/S117 one that the device left behind says so, and not to count. It did: %s', async (isPassed, isTold) => {
  me.rights = ['view-expected-cash']
  one = (id) => ({ shift: shift(id, { ...opened, isPassed, floatSatang: null, cash: cash({ floatSatang: null, expectedSatang: null, differenceSatang: null }) }), events: [] })
  await open('/sale/shifts?shift=1')
  expect([dialog().includes('นับเงินที่เครื่องขายก่อนปิดรอบ'), dialog().includes('ไม่ได้รับรายการปิดของรอบนี้ และปิดที่เครื่องขายไม่ได้แล้ว')]).toEqual([isTold, isPassed])
  for (const what of ['ปิดเมื่อ', 'คนปิด', 'เงินที่นับตอนปิด', 'เงินที่นำออกตอนปิด', 'ผลต่าง']) expect(dialog()).toContain(`${what}${isPassed ? 'ไม่ทราบ' : 'ยังไม่ปิด'}`)
  expect(dialog()).not.toMatch(/ไม่มีคนปิด|ไม่มีเงินที่นับ/)
})

test('PAY-03/S121 the table tells one that the device left behind from one that is open', async () => {
  list = () => of([shift(2, opened), shift(1, { ...opened, isPassed: true })])
  await open()
  expect(rows().map((row) => row.slice(2, 4))).toEqual([['เปิดอยู่', 'ยังไม่ปิด'], ['ไม่ได้รับรายการปิด และปิดไม่ได้แล้ว', 'ไม่ทราบ']])
})

const cutAt = '2026-12-28T11:00:00Z'
const waits = { ...opened, cutAt }
test('PAY-08/S117 one that was cut and nobody can count any more says why, and not that it waits', async () => {
  me.rights = ['view-expected-cash']
  one = (id) => ({ shift: shift(id, { ...waits, isPassed: true, cash: cash({ differenceSatang: null }) }), events: [] })
  await open('/sale/shifts?shift=1')
  for (const words of ['ไม่ได้รับการนับเงินของรอบนี้ และนับที่เครื่องขายไม่ได้แล้ว', 'เครื่องเปิดรอบใหม่จากเบราว์เซอร์อื่นหรือหลังข้อมูลหาย', 'ตัดยอดแล้ว ไม่ได้รับการนับ', 'ผลต่างไม่ทราบ']) expect(dialog()).toContain(words)
  expect(dialog()).not.toMatch(/รอนับ|ยังไม่นับ|เครื่องเปิดรอบใหม่ไปแล้ว/)
})
test.each<[string, object, string]>([['was cut', { cutAt }, 'ตัดยอดแล้ว 28 ธ.ค. 2569 18:00'], ['should have been', {}, 'ถึงเวลาปิดยอด']])('PAY-08/S119 one that %s, and of whose device the server heard nothing since, is told as in the pending work', async (_what, more, words) => {
  me.rights = ['view-expected-cash']
  one = (id) => ({ shift: shift(id, { ...opened, ...more, unheardSince: '2026-12-28T10:50:00Z', cash: cash({ differenceSatang: null }) }), events: [] })
  await open('/sale/shifts?shift=1')
  for (const its of [`ยังไม่ทราบว่านับแล้วหรือยัง เซิร์ฟเวอร์ไม่ได้ข่าวจากเครื่องตั้งแต่ 28 ธ.ค. 2569 17:50 · ${words}`, 'ผลต่างไม่ทราบ']) expect(dialog()).toContain(its)
  expect(dialog()).not.toMatch(/รอนับ|ยังไม่นับ|ยังไม่ปิด|เปิดอยู่/)
})
test('PAY-08/S119 one that waits says of when that is, once the server heard nothing for a while', async () => {
  one = (id) => ({ shift: shift(id, { ...waits, heardAt: '2026-12-28T11:40:00Z' }), events: [] })
  await open('/sale/shifts?shift=1')
  expect(dialog()).toContain('รอนับ ตัดยอด 28 ธ.ค. 2569 18:00 · ตามข่าวล่าสุดจากเครื่องเมื่อ 28 ธ.ค. 2569 18:40')
})
const goesOn = { ...opened, openedAt: '2026-12-28T11:20:00Z', openedAtCut: cutAt, openedById: null, openedByName: null, isByProgram: true, floatSatang: null }

test('PAY-08/S35 PAY-08/S36 one that was cut waits for somebody to count, apart from the open and the closed ones, and can be asked for alone', async () => {
  list = () => of([shift(3, goesOn), shift(2, waits), shift(1)])
  await open()
  expect(rows()).toEqual([
    ['หน้าร้านสมมติ (A) · 28 ธ.ค. 2569 18:20', 'เปิดต่อจากการตัดยอด 28 ธ.ค. 2569 18:00ไม่มีคนนับเงินเริ่มต้น', 'เปิดอยู่', 'ยังไม่ปิด'],
    ['หน้าร้านสมมติ (A) · 28 ธ.ค. 2569 09:00', 'สมมติ สอง', 'รอนับ ตัดยอด 28 ธ.ค. 2569 18:00', 'ยังไม่นับ'],
    ['หน้าร้านสมมติ (A) · 28 ธ.ค. 2569 09:00', 'สมมติ สอง', 'ปิดแล้ว 28 ธ.ค. 2569 18:00สมมติ สาม', '1,500.00นำออก 500.00'],
  ])
  list = () => of([])
  await click(control('เฉพาะที่ตัดยอดแล้วรอนับ'))
  await settle()
  expect([asked.at(-1), location.search, main().includes('ไม่มีรอบที่รอนับ')]).toEqual(['/api/shifts?waiting=true', '?waiting=true', true])
  await open('/sale/shifts?waiting=false')
  expect(asked.at(-1)).toBe('/api/shifts')
})

test('PAY-08/S36 PAY-08/S37 one shift tells what was cut and for when, and nothing of what should be there', async () => {
  const events = [event('cut', { staffId: null, staffName: null, amountSatang: null, at: '2026-12-28T11:20:00Z', cutAt, checks: ['cut_other'] })]
  one = () => ({ shift: shift(2, { ...waits, checks: ['cut_other'] }), events })
  await open('/sale/shifts?shift=2')
  for (const words of ['สถานะรอนับ ตัดยอด 28 ธ.ค. 2569 18:00', 'ปิดเมื่อยังไม่นับ', 'เงินที่นับตอนปิดยังไม่นับ', 'อาจเป็นเพราะมีคนแก้เวลาหลังเครื่องหลุดเน็ต']) expect(dialog()).toContain(words)
  expect(dialog()).not.toMatch(/ควรมี|ผลต่าง|ไม่ทราบ|ไม่แสดง/)
  expect(find('[role=dialog] tbody tr').textContent).toMatch(/ตัดยอด.*28 ธ\.ค\. 2569 18:20.*โปรแกรม.*ไม่มี.*เวลาปิดยอด 28 ธ\.ค\. 2569 18:00/)
})

test('PAY-08/S37 what should be there at the cut is told to who may see it, and has no difference yet', async () => {
  me.rights = ['view-expected-cash']
  one = () => ({ shift: shift(2, { ...waits, cash: cash({ differenceSatang: null }) }), events: [] })
  await open('/sale/shifts?shift=2')
  for (const words of ['เงินที่ควรมี1,500.00', 'ผลต่างยังไม่นับ']) expect(dialog()).toContain(words)
})

test('PAY-08/S25 PAY-08/S36 the shift that goes on says after which cut, and its first cash is not known and no 0', async () => {
  me.rights = ['view-expected-cash']
  one = () => ({ shift: shift(3, { ...goesOn, cash: cash({ floatSatang: null, expectedSatang: null, differenceSatang: null }) }), events: [event('open', { staffId: null, staffName: null, amountSatang: null, cutAt })] })
  await open('/sale/shifts?shift=3')
  for (const words of ['สถานะเปิดอยู่', 'เงินเริ่มต้นไม่ทราบ', 'คนเปิดเปิดต่อจากการตัดยอด 28 ธ.ค. 2569 18:00', 'เงินที่ควรมีไม่ทราบ']) expect(dialog()).toContain(words)
  expect(find('[role=dialog] tbody tr').textContent).toMatch(/เปิดต่อจากการตัดยอด.*โปรแกรม.*ไม่ทราบ/)
})

const counted = { cutAt, isClosed: true, closedAt: '2026-12-28T12:00:00Z', countedInId: 3 }
const elsewhere = { id: 2, cutAt }
const joined = { ...counted, cutAt: '2026-12-28T05:00:00Z', countedSatang: null, removedSatang: null, differenceIn: elsewhere }

test.each([false, true])('PAY-08/S90 the list tells what was counted later, with which shift, and never 0 for one that was counted with another: %s', async (seesCash) => {
  const withCash = (more: Partial<ShiftCash>) => (seesCash ? { cash: cash({ differenceSatang: null, ...more }) } : {})
  if (seesCash) me.rights = ['view-expected-cash']
  list = () => of([
    shift(3, { ...goesOn, differenceIn: elsewhere, ...withCash({ floatSatang: 145000, isFloatFromCount: true }) }),
    shift(2, { ...counted, countedSatang: 175000, ...withCash({ countedSatang: 145000, differenceSatang: -5000 }) }),
    shift(1, { ...joined, ...withCash({}) }),
  ])
  await open()
  const withOther = 'นับรวมกับรอบที่ตัดยอด 28 ธ.ค. 2569 18:00'
  expect(rows().map((row) => row[2])).toEqual(['เปิดอยู่', 'นับแล้ว 28 ธ.ค. 2569 19:00สมมติ สาม', `นับแล้ว 28 ธ.ค. 2569 19:00สมมติ สาม${withOther}`])
  expect(rows().map((row) => row[3])).toEqual(['ยังไม่ปิด', `${seesCash ? '1,450.00' : ''}ทั้งลิ้นชัก 1,750.00นำออก 500.00`, 'นับรวม'])
  expect(rows().map((row) => row[5])).toEqual(seesCash ? ['ยังไม่ปิด', 'ขาด 50.00', 'นับรวม'] : [undefined, undefined, undefined])
})

test.each([
  ['its own money, where the cash went out, and what was not paid yet', { countedSatang: 175000 }, { countedSatang: 145000, unpaidSatang: 10000, differenceSatang: -5000 },
    ['สถานะนับแล้ว', 'นับเมื่อ28 ธ.ค. 2569 19:00', 'คนนับสมมติ สาม', 'เงินที่นับทั้งลิ้นชัก1,750.00', 'เงินที่นำออกตอนนับ500.00 อยู่ในรอบถัดไปที่เปิดต่อจากการตัดยอดนี้', 'เงินของรอบนี้ตอนตัดยอด1,450.00', 'ใบคืนที่ยังไม่จ่ายตอนนับ100.00', 'ผลต่างขาด 50.00']],
  ['with which one it was counted', joined, { differenceSatang: null }, ['เงินที่นับทั้งลิ้นชักนับรวมกับรอบที่ตัดยอด 28 ธ.ค. 2569 18:00', 'เงินที่นำออกตอนนับนับรวมกับรอบ', 'ผลต่างนับรวมกับรอบ']],
  ['that nobody can tell its own money', { countedSatang: null, removedSatang: null, checks: ['count_unproven'] }, { differenceSatang: null }, ['เงินที่นับทั้งลิ้นชักไม่ทราบ', 'เงินที่นำออกตอนนับไม่ทราบ', 'เงินของรอบนี้ตอนตัดยอดไม่ทราบ', 'ผลต่างไม่ทราบ', 'บอกไม่ได้ว่าเป็นเงินของรอบนี้เท่าไร']],
])('PAY-08/S90 one that was counted later tells %s', async (_, more, its, all) => {
  me.rights = ['view-expected-cash']
  one = () => ({ shift: shift(2, { ...counted, ...more, cash: cash(its) }), events: [] })
  await open('/sale/shifts?shift=2')
  expect(all.filter((words) => !dialog()?.includes(words))).toEqual([])
})

test('PAY-08/S90 the shift in which somebody counted says where the difference is, and what was counted', async () => {
  me.rights = ['view-expected-cash']
  const events = [event('settle', { amountSatang: 175000, removedSatang: 130000, isClosing: false, reason: 'สมมติว่าฝากธนาคาร' }), event('settle', { isClosing: true })]
  one = () => ({ shift: shift(3, { ...goesOn, differenceIn: elsewhere, cash: cash({ floatSatang: 145000, isFloatFromCount: true }) }), events })
  await open('/sale/shifts?shift=3')
  expect(dialog()).toContain('เงินเริ่มต้น1,450.00 มาจากการนับ ที่ขาดหรือเกินก่อนนับอยู่ที่รอบที่ตัดยอด 28 ธ.ค. 2569 18:00')
  expect([...document.querySelectorAll('[role=dialog] tbody tr')].map((row) => row.textContent)).toEqual([expect.stringMatching(/นับเงินของรอบที่ตัดแล้ว แล้วขายต่อ.*1,750\.00.*นำออก 1,300\.00.*สมมติว่าฝากธนาคาร/), expect.stringContaining('แล้วปิดร้าน')])
})

test('PAY-08/S90 one that somebody counted in, and that was counted with another later, names the shift before for the first', async () => {
  me.rights = ['view-expected-cash']
  one = () => ({ shift: shift(3, { ...joined, floatFrom: { id: 1, cutAt: '2026-12-27T11:00:00Z' }, cash: cash({ floatSatang: 145000, isFloatFromCount: true }) }), events: [] })
  await open('/sale/shifts?shift=3')
  expect(dialog()).toContain('ที่ขาดหรือเกินก่อนนับอยู่ที่รอบที่ตัดยอด 27 ธ.ค. 2569 18:00')
})

test.each([['with another', joined, false], ['on its own', counted, true]])('PAY-08/S90 that nobody knows what was there at first is told of one that was counted %s: %#', async (_, more, isTold) => {
  me.rights = ['view-expected-cash']
  const its = shift(2, { ...more, cash: cash({ floatSatang: null, expectedSatang: null, differenceSatang: null }) })
  ;[list, one] = [() => of([its]), () => ({ shift: its, events: [] })]
  await open('/sale/shifts?shift=2')
  expect([rows()[0]!.join().includes('ยังไม่รู้เงินเริ่มต้น'), dialog()?.includes('ยังไม่รู้เงินเริ่มต้น')]).toEqual([isTold, isTold])
})

const type = async (label: string, value: string, n = 0) => { await choose([...document.querySelectorAll('label')].filter((each) => each.textContent === label).map((each) => document.getElementById(each.htmlFor))[n] as HTMLInputElement, value) }
const why = 'เหตุผลที่รับทราบ'
const passed = { ...opened, isPassed: true }
const by = { at: '2026-12-28T03:00:00Z', byId: 5, byName: 'สมมติ ห้า' }

test('PAY-03/S122 PAY-03/S129 who manages the cash says why, once, and everything is loaded again', async () => {
  me.rights = ['manage-cash']
  list = () => of([shift(1, passed)])
  one = (id) => ({ shift: shift(id, passed), events: [] })
  await open('/sale/shifts?shift=1')
  await push('รับทราบ')
  expect([looked, dialog().includes('ใส่เหตุผลก่อน')]).toEqual([[], true])
  await type(why, ' ถามแล้ว ')
  let end: ((status: number) => void) | undefined
  onLooked = () => new Promise((done) => { end = done })
  await push('รับทราบ')
  await push('รับทราบ')
  expect(looked).toEqual([['/api/shifts/1/acknowledgement', '{"reason":"ถามแล้ว"}']])
  one = (id) => ({ shift: shift(id, { ...passed, acknowledged: by }), events: [] })
  list = () => of([shift(1, { ...passed, acknowledged: by })])
  const [before, pendingBefore] = [asked.length, pendingAsked]
  await act(async () => end?.(204))
  await settle()
  expect([asked.slice(before).toSorted(), pendingAsked - pendingBefore]).toEqual([['/api/shifts', '/api/shifts/1'], 1])
  expect(dialog()).toContain('รับทราบ28 ธ.ค. 2569 10:00 โดย สมมติ ห้า')
  expect([dialog().includes(why), dialog().includes('เหตุผล:'), rows()[0]![2], document.activeElement === document.body]).toEqual([false, false, 'ไม่ได้รับรายการปิด และปิดไม่ได้แล้วรับทราบแล้ว', false])
})

test.each<[string, string[], Partial<Shift>, boolean, boolean]>([
  ['passed', ['manage-cash'], passed, true, false], ['passed, without the right', ['sell'], passed, false, true], ['still open', ['manage-cash'], opened, false, false],
  ['closed after somebody looked', ['manage-cash'], { acknowledged: { ...by, reason: 'ถามแล้ว' } }, false, false],
])('PAY-03/S126 PAY-03/S129 what can be acknowledged: %s', async (_, rights, more, isAsked, isTold) => {
  me.rights = rights
  one = (id) => ({ shift: shift(id, more), events: [] })
  await open('/sale/shifts?shift=1')
  expect([dialog().includes(why), dialog().includes('รอให้คนที่จัดการเงินเข้า–ออกได้')]).toEqual([isAsked, isTold])
  expect(dialog().includes('โดย สมมติ ห้า · เหตุผล: ถามแล้ว')).toBe(!!more.acknowledged)
})

test('PAY-03/S124 PAY-03/S129 PAY-03/S130 one entry of what is kept goes, and what was typed for the other stays', async () => {
  me.rights = ['manage-cash']
  const kept = ['unreadable', 'other_content'].map((each, i) => ({ deviceId: 7, deviceName: 'หน้าร้านสมมติ', deviceCode: 'A', why: each, count: 2, lastAt: '2026-12-27T03:00:00Z', lastId: 70 + i }))
  list = () => of([], { kept })
  await open()
  await type(why, 'หนึ่ง')
  await type(why, 'สอง', 1)
  list = () => of([], { kept: kept.slice(0, 1) })
  onLooked = () => 409
  const press = document.querySelectorAll<HTMLElement>('main [role=group] button')[1]!
  press.focus()
  await click(press)
  await settle()
  expect(looked).toEqual([['/api/shifts/71/acknowledgement', '{"reason":"สอง"}']])
  expect([main().includes('สมมติว่าไม่ได้'), main().includes('เนื้อหาไม่ตรงกัน'), control(why).value, document.activeElement === document.body]).toEqual([true, false, 'หนึ่ง', false])
})

test.each<[string, () => number | Promise<number>, string, string]>([
  ['refused', () => 403, 'ยังไม่ได้รับทราบ', 'ไม่ทราบว่ารับทราบ'], ['not answered', () => Promise.reject(new Error('made up')), 'ไม่ทราบว่ารับทราบแล้วหรือยัง', 'ยังไม่ได้รับทราบ'],
])('PAY-03/S130 what was typed stays when it was %s, and is gone with the person', async (_, reply, told, untold) => {
  me.rights = ['manage-cash']
  one = (id) => ({ shift: shift(id, passed), events: [] })
  await open('/sale/shifts?shift=1')
  await type(why, 'ถามแล้ว')
  onLooked = reply
  await push('รับทราบ')
  expect([control(why).value, dialog().includes(told), dialog().includes(untold)]).toEqual(['ถามแล้ว', true, false])
  onLooked = () => 204
  await push('รับทราบ')
  expect(looked.map(([, body]) => body)).toEqual(['{"reason":"ถามแล้ว"}', '{"reason":"ถามแล้ว"}'])
  await type(why, 'ของคนก่อน')
  await isNow(2, me.rights)
  expect([control(why).value, dialog().includes('รับทราบแล้ว')]).toEqual(['', false])
})

const keptNow = (...ids: number[]) => () => of([], { kept: ids.map((lastId, i) => ({ deviceId: 7, deviceName: 'หน้าร้านสมมติ', deviceCode: 'A', why: ['unreadable', 'other_content'][i]!, count: 2, lastAt: '2026-12-27T03:00:00Z', lastId })) })
const pressOf = async (n: number) => { await click(document.querySelectorAll<HTMLElement>('main [role=group] button')[n]!); await settle() }
test('PAY-03/S129 PAY-03/S130 after no answer the same is sent again without what came since, and what was said of one goes with the next', async () => {
  me.rights = ['manage-cash']
  list = keptNow(70, 71)
  await open()
  await type(why, 'หนึ่ง')
  onLooked = () => Promise.reject(new Error('made up'))
  await pressOf(0)
  expect([main().includes('ผลไม่ซ้ำ'), main().includes('ที่มาหลังจากนั้นยังขึ้น')]).toEqual([true, false])
  await type(why, 'สอง', 1)
  onLooked = () => 204
  list = keptNow(75, 76)
  await pressOf(1)
  expect([main().includes('รับทราบแล้ว'), main().includes('ที่มาหลังจากนั้นยังขึ้น')]).toEqual([true, true])
  onLooked = () => 403
  await pressOf(0)
  expect([main().includes('รับทราบแล้ว'), main().includes('ยังไม่ได้รับทราบ')]).toEqual([false, true])
  await pressOf(0)
  await type(why, 'ดูที่มาใหม่แล้ว')
  await pressOf(0)
  expect(looked.map(([path]) => path.split('/')[3])).toEqual(['70', '71', '70', '70', '75'])
})

test('PAY-03/S132 the button for the names keeps the focus, and is not for who may not manage the shop', async () => {
  me.rights = ['sell', 'manage-shop']
  isListAway = true
  await open()
  isListAway = false
  await push('โหลดรายชื่อเครื่องใหม่')
  expect(document.activeElement === document.body).toBe(false)
  isListAway = true
  await isNow(2, ['sell', 'manage-shop'])
  expect(main()).toContain('โหลดรายชื่อเครื่องใหม่')
  await isNow(2, ['sell'])
  expect(main()).not.toContain('โหลดรายชื่อเครื่องใหม่')
})
