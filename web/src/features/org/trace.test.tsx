// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act } from 'react'
import { beforeEach, expect, test, vi } from 'vitest'
import type { TraceField, TraceRow, TraceSave } from '@/api/api.gen.schemas'
import { click, mount } from '@/ui/testing'
import { Trace } from './trace'

// Every person and value here is made up.
type Reply = { status: number; body: unknown } | 'no answer' | 'never'
const field = (label: string, before: string | null, after: string | null, rest: Partial<TraceField> = {}): TraceField => ({ label, type: 'text', isKept: true, before, after, ...rest })
const row = (rest: Partial<TraceRow> = {}): TraceRow => ({ kind: 'shop', label: 'ข้อมูลร้าน', name: null, change: 'update', fields: [], ...rest })
const save = (sentence: string, rest: Partial<TraceSave> = {}): TraceSave => ({ at: '2026-12-25T18:30:00.123456Z', who: 'สมมติ เจ้าของ', isSystem: false, device: 'หน้าร้าน', did: [{ sentence, reason: null }], rows: [], moreRows: 0, ...rest })
const page = (saves: TraceSave[], next?: string): Reply => ({ status: 200, body: { saves, next } })
const refused = (status: number, code: string, message: string): Reply => ({ status, body: { code, message } })
const forbidden = refused(403, 'forbidden', 'คุณไม่มีสิทธิ์ทำรายการนี้')

let replies: Record<string, Reply>
let asked: string[]
beforeEach(() => {
  replies = { '/api/rights': { status: 200, body: [{ id: 'refund', name: 'รับคืนสินค้า', roles: [], licensed: false }] } }
  asked = []
  vi.stubGlobal('fetch', async (path: string) => {
    asked.push(path)
    const reply = replies[path]!
    if (reply === 'never') return new Promise(() => {})
    if (reply === 'no answer') throw new TypeError('Failed to fetch')
    return new Response(JSON.stringify(reply.body), { status: reply.status })
  })
})

const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 30)) })
async function open(...saves: TraceSave[]) {
  if (saves.length) replies['/api/trace'] = page(saves)
  const client = new QueryClient()
  const at = (isOpen: boolean) => <QueryClientProvider client={client}><Trace isOpen={isOpen} /></QueryClientProvider>
  const show = await mount(at(true))
  await settle()
  return async (isOpen: boolean) => { await show(at(isOpen)); await settle() }
}
const text = () => document.body.textContent
const said = () => [...document.querySelectorAll('[role=status], [role=alert]')].map((each) => each.textContent).join()
/** The cells of each row, without the names of the columns that a narrow screen shows in them. */
const table = () => [...document.querySelectorAll('tbody tr')].map((each) => [...each.children].map((cell) => (cell.tagName === 'TD' ? cell.lastElementChild! : cell).textContent))
const deeds = () => table().map((each) => each[2])
/** Each thing that changed, in the first row. */
const details = () => [...document.querySelectorAll('tbody tr:first-child li')].map((each) => each.textContent)
async function push(name: string) {
  const button = [...document.querySelectorAll('button')].find(({ textContent }) => textContent === name)
  if (!button) throw new Error(`no button ${name} in ${text()}`)
  await click(button)
  await settle()
}

test('SYS-06/S37 when, who, on which device, what, why, and what it was and became', async () => {
  await open(
    save('แก้ข้อมูลร้าน', { rows: [row({ fields: [field('โทรศัพท์', '02-000-0000', '02-111-1111')] })], moreRows: 7 }),
    save('เพิกถอนเครื่อง', { did: [{ sentence: 'เพิกถอนเครื่อง', reason: 'จอแตก' }], rows: [row({ kind: 'device', label: 'เครื่อง', name: 'เครื่องเก่า' })] }),
  )
  expect(table().map((each) => each.slice(0, 3))).toEqual([['26 ธ.ค. 2569 01:30', 'สมมติ เจ้าของเครื่อง: หน้าร้าน', 'แก้ข้อมูลร้าน'], ['26 ธ.ค. 2569 01:30', 'สมมติ เจ้าของเครื่อง: หน้าร้าน', 'เพิกถอนเครื่องเหตุผล: จอแตก']])
  expect(details()).toEqual(['โทรศัพท์: 02-000-0000 → 02-111-1111'])
  expect(table()[0]![3]).toMatch(/^แก้ ข้อมูลร้าน.*และอีก 7 รายการที่ไม่ได้แสดง$/)
  expect(table()[1]![3]).toBe('แก้ เครื่อง · เครื่องเก่า')
})

test('SYS-06/S38 a value that is not kept is never shown, also when one was sent', async () => {
  await open(save('ให้เครื่องออก', { rows: [row({ fields: [field('ออกเมื่อ', null, null, { type: 'time', isKept: false }), field('คนที่ให้ออก', 'ความลับ 1', 'ความลับ 2', { isKept: false })] })] }))
  expect(details()).toEqual(['ออกเมื่อ: เปลี่ยนแล้ว แต่ไม่แสดงค่า', 'คนที่ให้ออก: เปลี่ยนแล้ว แต่ไม่แสดงค่า'])
  expect(text()).not.toContain('ความลับ')
})

test('SYS-06/S38 what nobody knows is written out, and what was not set too', async () => {
  await open(save('แก้', { who: null, device: null, rows: [
    row({ fields: [field('โทรศัพท์', '02', null), field('จังหวัด', null, '')] }),
    row({ kind: 'staff', label: 'บทบาทในสาขานี้', fields: [field('วันสุดท้าย', null, '2027-12-31', { type: 'day' })] }),
    row({ kind: 'device', label: 'เครื่อง', name: 'หน้าร้าน', fields: [field('โหมดสี', null, 'light', { type: 'colorMode' })] }),
    row({ kind: 'settings', label: 'ค่าตั้งของร้าน', change: 'insert', fields: [field('ค่าที่ตั้ง', null, '0')] }),
  ] }))
  expect(table()[0]![1]).toBe('ไม่ทราบเครื่อง: ไม่ทราบ')
  expect(details()).toEqual(['โทรศัพท์: 02 → ไม่ทราบ', 'จังหวัด: ไม่ทราบ → ไม่ทราบ', 'วันสุดท้าย: ไม่มีกำหนด → 31 ธ.ค. 2570', 'โหมดสี: ยังไม่ได้ตั้ง → สว่าง', 'ค่าที่ตั้ง: 0'])
  expect(table()[0]![3]).toContain('แก้ บทบาทในสาขานี้ · ไม่ทราบ')
  expect(table()[0]![3]).toContain('ก่อนนั้นใช้ค่าเริ่มต้น')
})

test('SYS-09/S30 an answer is not a setting that had a default before', async () => {
  await open(save('แก้', { rows: [row({ kind: 'settings', label: 'คำตอบที่ร้านได้มา', change: 'insert', fields: [field('คำตอบ', null, 'ทำไม่ได้'), field('วันที่ตอบ', null, '2026-01-31', { type: 'day' })] })] }))
  expect(table()[0]![3]).toContain('ทำไม่ได้')
  expect(table()[0]![3]).not.toContain('ตั้งครั้งแรก')
})

test('BIL-03/S24 SYS-06/S36 what is said of a return leads to its bill', async () => {
  await open(save('คืนสินค้า', { rows: [row({ kind: 'bill', label: 'ใบคืนสินค้า', change: 'insert', fields: [field('เลขภายในของบิล', null, '57'), field('คืนเงิน', null, '12.50')] })] }))
  expect([details(), [...document.querySelectorAll('tbody a')].map((each) => each.getAttribute('href'))]).toEqual([['เลขภายในของบิล: 57', 'คืนเงิน: 12.50'], ['/sale/bills?bill=57']])
})

const saw = (label: string, id: string) => row({ kind: 'bill', label: 'บิล', change: 'event', fields: [field(label, null, id)] })
test('LBL-04/S38 who saw the name on a label leads to its bill, and what is no bill yet leads nowhere', async () => {
  await open(save('เปิดดูฉลากที่มีชื่อหรืออายุผู้รับยา', { rows: [saw('เลขภายในของบิล', '57'), saw('เลขภายใน', '8')] }))
  expect(details()).toEqual(['เลขภายในของบิล: 57', 'เลขภายใน: 8'])
  expect([details().length, [...document.querySelectorAll('tbody a')].map((each) => each.getAttribute('href'))]).toEqual([2, ['/sale/bills?bill=57']])
})

const revoked = (before: string | null, after: string | null) => [field('เพิกถอนเมื่อ', before, after, { type: 'time' })]
test('SYS-06/S38 a device that was not revoked yet says so, not that nobody knows', async () => {
  await open(save('เพิกถอนเครื่อง', { rows: [row({ kind: 'device', label: 'เครื่อง', change: 'insert', fields: revoked(null, null) }), row({ kind: 'device', label: 'เครื่อง', fields: revoked(null, '2026-12-26T03:00:00Z') })] }))
  expect(details()).toEqual(['เพิกถอนเมื่อ: ยังไม่มี', 'เพิกถอนเมื่อ: ยังไม่มี → 26 ธ.ค. 2569 10:00'])
})

const codes = [field('ก', 'owner', 'x-role', { type: 'role' }), field('ข', 'refund', 'x-right', { type: 'right' }), field('ค', 'pandan', '7', { type: 'setting' }), field('ง', 'dark', 'x-mode', { type: 'colorMode' }), field('จ', 'true', 'false', { type: 'yesNo' }), field('ฉ', 'a', 'b', { type: 'x-type' as 'text' })]
test('SYS-06/S39 known codes are Thai words, and the others stay as they are', async () => {
  await open(save('แก้', { rows: [row({ fields: codes }), row({ change: 'x-change' as 'update', kind: 'x-kind' as 'shop', label: 'ของใหม่' }), row({ change: 'insert', fields: [field('ก', null, 'owner', { type: 'role' })] }), row({ change: 'delete', fields: [field('ก', 'owner', null, { type: 'role' })] }), row({ change: 'event', kind: 'staff', label: 'พนักงาน', name: 'สมมติ หนึ่ง' })] }))
  expect(details()).toEqual(['ก: เจ้าของ → x-role', 'ข: รับคืนสินค้า → x-right', 'ค: ใบเตย → 7', 'ง: มืด → x-mode', 'จ: ใช่ → ไม่ใช่', 'ฉ: a → b', 'ก: เจ้าของ', 'ก: เจ้าของ'])
  for (const heading of ['x-change ของใหม่', 'เพิ่ม ข้อมูลร้าน', 'ลบ ข้อมูลร้าน', 'พนักงาน · สมมติ หนึ่ง']) expect(table()[0]![3]).toContain(heading)
})

test('SYS-06/S39 without the names of the rights: their codes', async () => {
  replies['/api/rights'] = 'no answer'
  await open(save('แก้', { rows: [row({ fields: codes.slice(1, 2) })] }))
  expect(details()).toEqual(['ข: refund → x-right'])
})

test('SYS-06/S40 it says what is not here, that names are those of now, and what the system is', async () => {
  await open(save('ให้เครื่องออก', { who: null, isSystem: true }), save('แก้ข้อมูลร้าน', { who: 'ระบบ' }))
  expect(table().map((each) => each[1])).toEqual(['ระบบเครื่อง: หน้าร้าน', 'ระบบเครื่อง: หน้าร้าน'])
  // A person can have that name too.
  expect([...document.querySelectorAll('tbody tr')].map((each) => each.querySelector('[data-system]') !== null)).toEqual([true, false])
  for (const part of [/ยังดูที่นี่ไม่ได้.*นิติบุคคล.*VAT.*PIN.*ไฟล์/, /ชื่อที่ใช้อยู่ตอนนี้/, /“ระบบ”.*เบราว์เซอร์.*สาขาอื่น/]) expect(text()).toMatch(part)
})

test('SYS-06/S41 the next page comes after this one, and says when there is no more', async () => {
  replies['/api/trace'] = page([save('หนึ่ง')], '5-1')
  replies['/api/trace?page=5-1'] = 'no answer'
  await open()
  expect(said()).not.toContain('ไม่มีรายการเก่ากว่านี้')
  await push('ดูเพิ่ม')
  expect(deeds()).toEqual(['หนึ่ง'])
  expect(said()).toContain('ติดต่อเซิร์ฟเวอร์ไม่ได้')
  replies['/api/trace?page=5-1'] = page([save('สอง')])
  asked = []
  await push('ลองใหม่')
  expect([asked, deeds()]).toEqual([['/api/trace?page=5-1'], ['หนึ่ง', 'สอง']])
  expect(said()).toContain('ไม่มีรายการเก่ากว่านี้')
  expect([...document.querySelectorAll('button')].map((each) => each.textContent)).toEqual(['โหลดใหม่'])
})

test.each<[string, Reply, string, boolean]>([
  ['on its way', 'never', 'กำลังโหลด…', false],
  ['nothing yet', page([]), 'ยังไม่มีรายการ', false],
  ['refused', refused(503, 'busy', 'ฐานข้อมูลไม่ว่าง'), 'ฐานข้อมูลไม่ว่าง', true],
  ['no network', 'no answer', 'ติดต่อเซิร์ฟเวอร์ไม่ได้', true],
  ['no right', forbidden, 'ไม่มีสิทธิ์จัดการร้านแล้ว', false],
])('SYS-06/S42 %s', async (_, reply, words, canRetry) => {
  replies['/api/trace'] = reply
  await open()
  expect([text().includes(words), table(), text().includes('ลองใหม่')]).toEqual([true, [], canRetry])
  if (!canRetry) return
  replies['/api/trace'] = page([save('หนึ่ง')])
  await push('ลองใหม่')
  expect(deeds()).toEqual(['หนึ่ง'])
})

test('SYS-06/S42 the right is taken away: what was loaded goes', async () => {
  await open(save('หนึ่ง'))
  replies['/api/trace'] = 'no answer'
  await push('โหลดใหม่')
  expect([deeds(), said().includes('ที่เห็นอาจไม่ใช่ล่าสุด')]).toEqual([['หนึ่ง'], true])
  replies['/api/trace'] = forbidden
  await push('ลองใหม่')
  expect([table(), said().includes('ไม่มีสิทธิ์จัดการร้านแล้ว')]).toEqual([[], true])
})

test('SYS-06/S43 it asks when it is opened, and again each time', async () => {
  const show = await open(save('หนึ่ง'))
  replies['/api/trace'] = page([save('สอง'), save('หนึ่ง')])
  await show(false)
  expect(deeds()).toEqual(['หนึ่ง'])
  await show(true)
  expect(deeds()).toEqual(['สอง', 'หนึ่ง'])
})

test('SYS-06/S44 loading again asks for the first page only, and for the names of the rights that did not come', async () => {
  const names = replies['/api/rights']!
  replies['/api/rights'] = 'no answer'
  replies['/api/trace?page=5-1'] = page([save('สอง')])
  replies['/api/trace'] = page([save('หนึ่ง', { rows: [row({ fields: codes.slice(1, 2) })] })], '5-1')
  await open()
  await push('ดูเพิ่ม')
  expect(deeds()).toEqual(['หนึ่ง', 'สอง'])
  replies['/api/rights'] = names
  asked = []
  await push('โหลดใหม่')
  expect(asked.toSorted()).toEqual(['/api/rights', '/api/trace'])
  expect([deeds(), details()]).toEqual([['หนึ่ง'], ['ข: รับคืนสินค้า → x-right']])
  asked = []
  replies['/api/trace'] = 'no answer'
  await push('โหลดใหม่')
  expect([asked, deeds()]).toEqual([['/api/trace'], ['หนึ่ง']])
})
