// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act } from 'react'
import { beforeEach, expect, test, vi } from 'vitest'
import type { RightInfo, Staff, StaffInput } from '@/api/api.gen.schemas'
import { choose, click, described, find, mount, press, scan } from '@/ui/testing'
import { failureOf, licence } from './staff-form'
import { StaffPage } from './staff-page'

// Everybody here, and every number, is made up.
const person = (rest: Partial<StaffInput> = {}): StaffInput => ({ name: 'สมมติ หนึ่ง', licenseNo: null, salesScope: 'all', roles: [{ role: 'assistant', validUntil: null }], changes: [], ...rest })
const works = (id: number, rest: Partial<StaffInput> = {}, more: { active?: boolean; isElsewhere?: boolean; isYou?: boolean } = {}): Staff =>
  ({ id, version: id * 10, isYou: more.isYou ?? false, now: { active: more.active ?? true, isElsewhere: more.isElsewhere ?? false, person: person(rest) } })
const rights: RightInfo[] = [
  { id: 'sell', name: 'ขายสินค้าทั่วไป', roles: ['owner', 'pharmacist', 'assistant'], licensed: false },
  { id: 'refund', name: 'คืนเงิน ยกเลิกบิล', roles: ['owner', 'pharmacist'], licensed: false },
  { id: 'dispense-controlled', name: 'ส่งมอบยาอันตราย', roles: ['pharmacist'], licensed: true },
]

type Reply = { status: number; body?: unknown } | 'no answer'
let people: Staff[]
let replies: Record<string, Reply>
let sent: { path: string; body: any }[]
let hold: Promise<void> | undefined
let slowList: Promise<void> | undefined
const nothing = () => {}
const problem = (status: number, message: string, fields?: { field: string; message: string }[]): Reply => ({ status, body: { code: 'made_up', message, fields } })

beforeEach(() => {
  people = []
  replies = {}
  sent = []
  hold = undefined
  slowList = undefined
  vi.stubGlobal('fetch', async (path: string, { method, body }: RequestInit) => {
    if (method === 'POST') {
      sent.push({ path, body: JSON.parse(String(body)) })
      await hold
    }
    if (path === '/api/staff' && method === 'GET') await slowList
    const reply = replies[path] ?? (path === '/api/staff' && method === 'GET' ? { status: 200, body: people } : path === '/api/rights' ? { status: 200, body: rights } : { status: 204 })
    if (reply === 'no answer') throw new TypeError('Failed to fetch')
    return new Response(reply.body === undefined ? null : typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body), { status: reply.status })
  })
})

const open = () => mount(<QueryClientProvider client={new QueryClient()}><StaffPage /></QueryClientProvider>)
const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 30)) })
const text = () => document.body.textContent
const buttons = (name: string) => [...document.querySelectorAll<HTMLElement>('button, [role=tab], summary')].filter((each) => (each.getAttribute('aria-label') ?? each.textContent) === name)
async function push(name: string) {
  const [button] = buttons(name)
  if (!button) throw new Error(`no button ${name} in ${text()}`)
  await click(button)
  await settle()
}
const field = (label: string): HTMLInputElement => {
  const found = [...document.querySelectorAll('label')].find((each) => each.textContent?.startsWith(label))
  if (!found) throw new Error(`no field ${label}`)
  return found.htmlFor ? find<HTMLInputElement>(`[id="${found.htmlFor}"]`) : found.querySelector<HTMLInputElement>('[role=checkbox]')!
}
const isOn = (label: string) => field(label).getAttribute('aria-checked')
const isOff = (label: string) => field(label).getAttribute('aria-disabled') === 'true' || field(label).disabled === true
/** At the input of the browser inside of the box. In happy-dom a click on the box itself counts twice. */
const toggle = (label: string) => click(field(label).parentElement!.querySelector('input')!)
const isOpen = () => document.querySelector('[role=dialog]') !== null
const row = (name: string) => [...document.querySelectorAll('tbody tr')].find((each) => each.textContent?.includes(name))
const cells = (name: string) => [...(row(name)?.children ?? [])].map((each) => (each.lastElementChild ?? each).textContent)

test('SYS-02/S31 the list says for everybody what they are, with words', async () => {
  people = [
    works(1, { name: 'สมมติ เจ้าของ', roles: [{ role: 'owner', validUntil: null }, { role: 'pharmacist', validUntil: '2399-12-31' }], licenseNo: '00000' }, { isYou: true }),
    works(2, { name: 'สมมติ ผู้ช่วย', changes: [{ right: 'refund', allowed: true }, { right: 'sell', allowed: false }] }, { isElsewhere: true }),
    works(3, { name: 'สมมติ ปิดแล้ว', licenseNo: 'ภ. 00001', salesScope: 'own' }, { active: false }),
    { id: 4, version: 1, isYou: false, left: { name: 'สมมติ เลิกทำ', roles: [{ role: 'accountant', validUntil: '2026-01-31' }], changes: [] } },
  ]
  await open()
  expect(cells('สมมติ เจ้าของ')).toEqual(['สมมติ เจ้าของ (คุณ)', 'เจ้าของ, เภสัชกร ถึง 31 ธ.ค. 2942', 'ภ.00000', 'ตามบทบาท', 'ใช้งาน'])
  expect(cells('สมมติ ผู้ช่วย')).toEqual(['สมมติ ผู้ช่วย', 'ผู้ช่วย', 'ไม่ทราบ', '2', 'ใช้งาน · ทำอีกสาขาด้วย'])
  expect(cells('สมมติ ปิดแล้ว')).toEqual(['สมมติ ปิดแล้ว', 'ผู้ช่วย', 'ภ.00001', 'ตามบทบาท · เฉพาะบิลของตัวเอง', 'ปิดการใช้งาน'])
  expect(cells('สมมติ เลิกทำ')).toEqual(['สมมติ เลิกทำ', 'บัญชี ถึง 31 ม.ค. 2569', 'ไม่ทราบ', 'ตามบทบาท', 'เลิกทำแล้ว'])
  expect(['สมมติ เจ้าของ', 'สมมติ ปิดแล้ว', 'สมมติ เลิกทำ'].map((name) => row(name)?.querySelectorAll('button .text-muted-foreground').length)).toEqual([0, 1, 1])
})

test('SYS-02/S31 a licence number is written in one way, and a form that nobody knows stays', () => {
  expect(['00000', 'ภ00000', 'ภ. 00000', ' ภ.00000 '].map(licence)).toEqual(['ภ.00000', 'ภ.00000', 'ภ.00000', 'ภ.00000'])
  expect(['ก.00000', 'MADE-UP-2/1', ''].map(licence)).toEqual(['ก.00000', 'MADE-UP-2/1', ''])
})

test.each<[string, Reply, string]>([
  ['refuses', problem(401, 'ยังไม่ได้เข้าใช้'), 'ยังไม่ได้เข้าใช้'],
  ['does not answer', 'no answer', 'ติดต่อเซิร์ฟเวอร์ไม่ได้'],
  ['is behind a proxy that says nothing', { status: 502 }, 'ติดต่อเซิร์ฟเวอร์ไม่ได้'],
])('SYS-02/S32 a server that %s: the reason, and no old list', async (_, reply, reason) => {
  people = [works(1)]
  await open()
  replies['/api/staff'] = reply
  await push('สมมติ หนึ่ง')
  await push('บันทึกพนักงาน') // loads the list again
  expect(find('[role=tabpanel] [role=status]').textContent).toContain(reason)
  expect(row('สมมติ หนึ่ง')).toBeUndefined()
  expect(text()).not.toContain('ไม่มีรายการ')
  delete replies['/api/staff']
  await push('ลองใหม่')
  expect(row('สมมติ หนึ่ง')).toBeDefined()
})

test('SYS-02/S33 every right against every role, in words, to read only', async () => {
  await open()
  await push('สิทธิ์ตามบทบาท')
  expect([...document.querySelectorAll('thead th')].map((each) => each.textContent)).toEqual(['สิทธิ์', 'เจ้าของ', 'เภสัชกร', 'ผู้ช่วย', 'บัญชี'])
  expect([...document.querySelectorAll('tbody tr')].map((each) => [...each.children].map((cell, index) => (index ? cell.lastElementChild : cell)?.textContent))).toEqual([
    ['ขายสินค้าทั่วไป', 'ได้', 'ได้', 'ได้', 'ไม่ได้'],
    ['คืนเงิน ยกเลิกบิล', 'ได้', 'ได้', 'ไม่ได้', 'ไม่ได้'],
    ['ส่งมอบยาอันตรายต้องมีเลขใบประกอบ', 'ไม่ได้', 'ได้', 'ไม่ได้', 'ไม่ได้'],
  ])
  expect(document.querySelectorAll('table button, table [role=checkbox]')).toHaveLength(0)
  expect(text()).toContain('ให้ได้เฉพาะคนที่มีเลขในทะเบียนพนักงาน')
})

async function fillIn() {
  await push('เพิ่มพนักงาน')
  await choose(field('ชื่อ'), 'สมมติ ใหม่')
  await toggle('เภสัชกร')
  await choose(field('เลขใบประกอบวิชาชีพ'), '00002')
}
const added = { name: 'สมมติ ใหม่', licenseNo: 'ภ.00002', salesScope: 'all', roles: [{ role: 'pharmacist', validUntil: null }], changes: [] }

test('SYS-02/S34 adds once, however often somebody presses, and shows the new list', async () => {
  await open()
  await fillIn()
  field('ชื่อ').focus()
  await scan()
  expect(sent).toEqual([])
  await choose(field('ชื่อ'), added.name) // the code went into the name, as it does in a browser
  let answer: () => void = nothing
  hold = new Promise((done) => { answer = done })
  replies['/api/staff'] = { status: 201, body: { id: 5 } }
  await press('Enter')
  await press('Enter')
  await click(find('[role=dialog] [type=submit]'))
  delete replies['/api/staff']
  people = [works(5, { name: 'สมมติ ใหม่' })]
  await act(async () => answer())
  await settle()
  expect(sent).toEqual([{ path: '/api/staff', body: added }])
  expect(isOpen()).toBe(false)
  expect(row('สมมติ ใหม่')).toBeDefined()
  expect(text()).toContain('เพิ่มแล้ว: สมมติ ใหม่')
})

test('SYS-02/S34 what is left empty is sent as not known', async () => {
  await open()
  await push('เพิ่มพนักงาน')
  await push('เพิ่มพนักงาน') // the one behind the dialog is first, and opens the same dialog
  await click(find('[role=dialog] [type=submit]'))
  await settle()
  expect(sent[0]?.body).toEqual({ name: '', licenseNo: null, salesScope: 'all', roles: [], changes: [] })
})

test('SYS-02/S35 a refusal stands beside what is wrong, and nothing that was typed is lost', async () => {
  people = [works(1, { roles: [{ role: 'pharmacist', validUntil: null }, { role: 'assistant', validUntil: '2399-12-31' }], licenseNo: 'ภ.00001', changes: [{ right: 'refund', allowed: false }] })]
  await open()
  await push('สมมติ หนึ่ง')
  await choose(field('ชื่อ'), 'สมมติ แก้')
  await choose(field('เลขใบประกอบวิชาชีพ'), '')
  replies['/api/staff/1/change'] = problem(422, 'ข้อมูลยังไม่ถูกต้อง', [
    { field: 'person.changes.0', message: 'ผิดที่สิทธิ์' },
    { field: 'person.roles.0', message: 'ผิดที่เภสัชกร' },
    { field: 'person.roles.1', message: 'ผิดที่ผู้ช่วย' },
    { field: 'person.roles', message: 'ต้องเหลือเจ้าของ' },
    { field: 'person.other', message: 'ผิดที่อื่น' },
  ])
  await push('บันทึกพนักงาน')
  expect([field('เภสัชกร'), field('ผู้ช่วย'), field('คืนเงิน')].map((each) => described(each)[0])).toEqual(['ผิดที่เภสัชกร', 'ผิดที่ผู้ช่วย', 'ผิดที่สิทธิ์'])
  expect(described(find('fieldset'))).toEqual(['ต้องเหลือเจ้าของ'])
  expect(document.activeElement).toBe(find('fieldset'))
  expect(find<HTMLDetailsElement>('details').open).toBe(true)
  expect(find('[role=alert]').textContent).toContain('ผิดที่อื่น')
  expect([field('ชื่อ').value, field('เลขใบประกอบวิชาชีพ').value]).toEqual(['สมมติ แก้', ''])
  replies['/api/staff/1/change'] = problem(422, 'ข้อมูลยังไม่ถูกต้อง', [{ field: 'person.licenseNo', message: 'เลขนี้มีแล้ว' }])
  await push('บันทึกพนักงาน')
  expect(document.activeElement).toBe(field('เลขใบประกอบวิชาชีพ'))
  expect(text()).not.toContain('ผิดที่')
})

test('SYS-02/S35 without an answer nobody says that it was not saved', async () => {
  await open()
  await fillIn()
  replies['/api/staff'] = 'no answer'
  await click(find('[role=dialog] [type=submit]'))
  await settle()
  expect(find('[role=alert]').textContent).toContain('ไม่ทราบว่าบันทึกแล้วหรือยัง')
  expect(field('ชื่อ').value).toBe('สมมติ ใหม่')
  expect(failureOf(502, {}).title).toBe('ติดต่อเซิร์ฟเวอร์ไม่ได้')
})

test('SYS-02/S36 somebody else was first: the edit stays until the user asks for what is there now', async () => {
  people = [works(1)]
  await open()
  await push('สมมติ หนึ่ง')
  await choose(field('ชื่อ'), 'สมมติ แก้')
  people = [{ ...works(1, { name: 'สมมติ คนอื่นแก้' }), version: 11 }]
  replies['/api/staff/1/change'] = problem(409, 'มีคนแก้พนักงานคนนี้ไปก่อน')
  await push('บันทึกพนักงาน') // the list behind is new now
  await push('บันทึกพนักงาน')
  expect(sent.map(({ body }) => body.version)).toEqual([10, 10])
  expect(field('ชื่อ').value).toBe('สมมติ แก้')
  expect(find('[role=alert]').textContent).toContain('ที่แก้ไว้ในกล่องนี้จะหาย')
  replies['/api/staff'] = 'no answer'
  await push('โหลดข้อมูลล่าสุด')
  expect(field('ชื่อ').value).toBe('สมมติ แก้')
  replies = {}
  await push('โหลดข้อมูลล่าสุด')
  expect(field('ชื่อ').value).toBe('สมมติ คนอื่นแก้')
  await choose(field('ชื่อ'), 'สมมติ ชื่อใหม่')
  await push('บันทึกพนักงาน')
  expect(sent.at(-1)?.body.version).toBe(11)
  expect(document.body.textContent).toContain('บันทึกแล้ว: สมมติ ชื่อใหม่')
  expect(isOpen()).toBe(false)
})

test.for(['สมมติ สอง', 'สมมติ หนึ่ง', 'เพิ่มพนักงาน'])('SYS-02/S36 what is there now comes late: the dialog that is open by then stays (%s)', async (next) => {
  people = [works(1), works(2, { name: 'สมมติ สอง' })]
  await open()
  replies['/api/staff/1/change'] = problem(409, 'มีคนแก้พนักงานคนนี้ไปก่อน')
  await push('สมมติ หนึ่ง')
  await push('บันทึกพนักงาน')
  let answer = nothing
  slowList = new Promise((done) => { answer = done })
  await push('โหลดข้อมูลล่าสุด')
  await press('Escape')
  await settle()
  expect(isOpen()).toBe(false)
  await push(next)
  await choose(field('ชื่อ'), 'สมมติ พิมพ์ค้าง')
  people = [{ ...works(1), version: 11 }, works(2, { name: 'สมมติ สอง' })]
  answer()
  await settle()
  expect(find('[role=dialog] h2').textContent).toBe(next)
  expect(field('ชื่อ').value).toBe('สมมติ พิมพ์ค้าง')
})

test('SYS-02/S37 a role that is taken away and given back keeps its last day', async () => {
  people = [works(1, { roles: [{ role: 'pharmacist', validUntil: '2399-01-31' }] })]
  await open()
  await push('สมมติ หนึ่ง')
  for (const day of ['2399-01-31', '2399-02-28']) {
    await choose(field('วันสุดท้ายของบทบาทเภสัชกร'), day)
    await toggle('เภสัชกร')
    await toggle('เภสัชกร')
    expect(field('วันสุดท้ายของบทบาทเภสัชกร').value).toBe(day)
  }
  await push('บันทึกพนักงาน')
  expect(sent[0]?.body.person.roles).toEqual([{ role: 'pharmacist', validUntil: '2399-02-28' }])
})

test('SYS-02/S37 what nobody touched goes back as it was stored', async () => {
  const stored = person({ licenseNo: '00001', salesScope: 'own', roles: [{ role: 'accountant', validUntil: '2020-01-31' }, { role: 'pharmacist', validUntil: '2399-12-31' }], changes: [{ right: 'sell', allowed: true }, { right: 'unknown-here', allowed: false }] })
  people = [works(1, stored)]
  await open()
  await push('สมมติ หนึ่ง')
  expect(field('เลขใบประกอบวิชาชีพ').value).toBe('ภ.00001')
  expect([field('วันสุดท้ายของบทบาทบัญชี'), field('วันสุดท้ายของบทบาทเภสัชกร')].map((each) => [each.value, ...described(each)])).toEqual([['2020-01-31', 'หมดเขตแล้ว 31 ม.ค. 2563'], ['2399-12-31', 'ทำได้ถึงสิ้นวัน 31 ธ.ค. 2942']])
  await push('บันทึกพนักงาน')
  expect(sent).toEqual([{ path: '/api/staff/1/change', body: { version: 10, person: stored } }])
  await push('สมมติ หนึ่ง')
  await choose(field('วันสุดท้ายของบทบาทเภสัชกร'), '2570-12-31')
  expect(described(field('วันสุดท้ายของบทบาทเภสัชกร'))).toEqual(['ปีในช่องนี้เป็น ค.ศ. เช่น 2027 คือ พ.ศ. 2570'])
})

test('SYS-02/S38 a right that was denied stays denied when somebody presses twice, also when the role has ended', async () => {
  const changes = [{ right: 'refund', allowed: false }]
  people = [works(1, { roles: [{ role: 'assistant', validUntil: null }, { role: 'pharmacist', validUntil: '2020-01-31' }], changes })]
  await open()
  await push('สมมติ หนึ่ง')
  await toggle('คืนเงิน')
  expect(isOn('คืนเงิน')).toBe('true')
  await toggle('คืนเงิน')
  expect([isOn('คืนเงิน'), ...described(field('คืนเงิน'))]).toEqual(['false', 'ลดเฉพาะคนนี้'])
  await push('บันทึกพนักงาน')
  expect(sent[0]?.body.person.changes).toEqual(changes)
})

test('SYS-02/S38 the rights of one person show what holds, and only the difference is sent', async () => {
  people = [works(1, { roles: [{ role: 'assistant', validUntil: null }, { role: 'owner', validUntil: '2020-01-31' }], changes: [{ right: 'sell', allowed: false }] })]
  await open()
  await push('สมมติ หนึ่ง')
  expect(['ขายสินค้าทั่วไป', 'คืนเงิน', 'ส่งมอบยาอันตราย'].map(isOn)).toEqual(['false', 'false', 'false'])
  expect([isOff('ส่งมอบยาอันตราย'), ...described(field('ส่งมอบยาอันตราย')), ...described(field('ขายสินค้าทั่วไป'))]).toEqual([true, 'ต้องมีเลขใบประกอบก่อน', 'ลดเฉพาะคนนี้'])
  await toggle('ขายสินค้าทั่วไป')
  await toggle('คืนเงิน')
  await choose(field('เลขใบประกอบวิชาชีพ'), '00003')
  await toggle('ส่งมอบยาอันตราย')
  await toggle('เห็นเฉพาะบิลของตัวเอง')
  await choose(field('เลขใบประกอบวิชาชีพ'), '')
  expect([isOn('ส่งมอบยาอันตราย'), isOff('ส่งมอบยาอันตราย')]).toEqual(['true', false])
  await toggle('ส่งมอบยาอันตราย')
  await push('บันทึกพนักงาน')
  expect(sent[0]?.body.person).toMatchObject({ licenseNo: null, salesScope: 'own', changes: [{ right: 'refund', allowed: true }] })
})

test('SYS-02/S39 closing asks first, says that it holds everywhere, and a refusal is shown there', async () => {
  people = [works(1), works(2, { name: 'สมมติ ปิดแล้ว' }, { active: false }), works(3, { name: 'สมมติ ฉัน' }, { isYou: true })]
  await open()
  await push('สมมติ หนึ่ง')
  await choose(field('ชื่อ'), 'สมมติ แก้')
  expect(buttons('ปิดการใช้งาน')[0]).toHaveProperty('disabled', true)
  expect(text()).toContain('บันทึกที่แก้ไว้ก่อน')
  await choose(field('ชื่อ'), 'สมมติ หนึ่ง')
  await push('ปิดการใช้งาน')
  expect(find('[role=dialog]').textContent).toContain('เข้าใช้ไม่ได้ทุกสาขา')
  expect(sent).toEqual([])
  replies['/api/staff/1/deactivate'] = problem(422, 'ข้อมูลยังไม่ถูกต้อง', [{ field: 'roles', message: 'สาขาต้องมีเจ้าของ' }])
  await push('ปิดการใช้งาน')
  expect(find('[role=alert]').textContent).toContain('สาขาต้องมีเจ้าของ')
  replies = {}
  await push('ปิดการใช้งาน')
  expect(sent.map(({ path, body }) => [path, body])).toEqual([1, 2].map(() => ['/api/staff/1/deactivate', { version: 10 }]))
  expect(isOpen()).toBe(false)
  await push('สมมติ ปิดแล้ว')
  await push('เปิดใช้งานอีกครั้ง')
  await push('เปิดใช้งานอีกครั้ง')
  expect(sent.at(-1)).toEqual({ path: '/api/staff/2/reactivate', body: { version: 20 } })
  await push('สมมติ ฉัน (คุณ)')
  expect(buttons('ปิดการใช้งาน')).toEqual([])
  expect(text()).toContain('ปิดการใช้งานของตัวเองไม่ได้')
})

test('SYS-02/S40 of somebody who also works elsewhere only the work here can change', async () => {
  people = [works(1, {}, { isElsewhere: true })]
  await open()
  await push('สมมติ หนึ่ง')
  expect(['ชื่อ', 'เลขใบประกอบวิชาชีพ', 'เห็นเฉพาะบิลของตัวเอง', 'ผู้ช่วย', 'คืนเงิน'].map(isOff)).toEqual([true, true, true, false, false])
  expect(field('เลขใบประกอบวิชาชีพ').value).toBe('ไม่ทราบ')
  expect(buttons('ปิดการใช้งาน')[0]).toHaveProperty('disabled', true)
  expect(text()).toContain('แก้ได้เฉพาะบทบาทและสิทธิ์ของสาขานี้')
  await toggle('บัญชี')
  await push('บันทึกพนักงาน')
  expect(sent[0]?.body.person).toMatchObject({ licenseNo: null, roles: [{ role: 'assistant' }, { role: 'accountant' }] })
})

test('SYS-02/S40 somebody who left comes back without their number being typed again', async () => {
  people = [{ id: 4, version: 1, isYou: false, left: { name: 'สมมติ เลิกทำ', roles: [{ role: 'pharmacist', validUntil: '2020-01-31' }], changes: [] } }]
  await open()
  await push('สมมติ เลิกทำ')
  expect([field('เลขใบประกอบวิชาชีพ').value, ...described(field('เลขใบประกอบวิชาชีพ'))]).toEqual(['', 'สาขานี้ไม่เห็นเลขแล้ว เว้นว่างคือใช้เลขเดิมในทะเบียน'])
  expect([isOn('เห็นเฉพาะบิลของตัวเอง'), isOff('เห็นเฉพาะบิลของตัวเอง'), isOff('ส่งมอบยาอันตราย')]).toEqual(['mixed', true, false])
  expect(buttons('ปิดการใช้งาน')).toEqual([])
  await choose(field('วันสุดท้ายของบทบาทเภสัชกร'), '')
  await push('บันทึกพนักงาน')
  expect(sent[0]?.body.person).toEqual({ name: 'สมมติ เลิกทำ', licenseNo: null, salesScope: 'all', roles: [{ role: 'pharmacist', validUntil: null }], changes: [] })
})

test('SYS-03/S61 on the staff page an owner gives a code or lifts a pause, and what is typed in the form stays', async () => {
  people = [works(1, {}, { isYou: true }), works(2, { name: 'สมมติ สอง' }), works(3, { name: 'สมมติ สาม' }, { active: false })]
  await open()
  await settle()
  await click(row('สมมติ สาม')!.querySelector<HTMLElement>('button') ?? (row('สมมติ สาม') as HTMLElement))
  await settle()
  expect(buttons('ออกรหัสตั้ง PIN')).toEqual([])
  await push('ไม่บันทึก')
  await click(row('สมมติ สอง')!.querySelector<HTMLElement>('button') ?? (row('สมมติ สอง') as HTMLElement))
  await settle()
  await choose(field('ชื่อ'), 'สมมติ สองใหม่')
  await push('ออกรหัสตั้ง PIN')
  expect(find('[role=dialog]').textContent).toContain('ทุกสาขาที่เขาทำงาน')
  replies['/api/staff/2/pin-code'] = { status: 200, body: { code: '01234567', minutes: 15 } }
  await choose(field('ชื่อเข้าใช้'), 'made-up-owner')
  await choose(field('รหัสผ่าน'), 'made up words')
  await push('ออกรหัส')
  expect(text()).toContain('0123 4567')
  await push('ปิดรหัส')
  expect(text()).not.toContain('0123 4567')
  expect(field('ชื่อ').value).toBe('สมมติ สองใหม่')
  await push('ปลดพัก PIN')
  replies['/api/staff/2/lift-pause'] = problem(403, 'ไม่มีสิทธิ์')
  await push('ปลดพัก')
  expect(find('[role=dialog] [role=alert]').textContent).toContain('ไม่มีสิทธิ์')
  delete replies['/api/staff/2/lift-pause']
  await push('ปลดพัก')
  expect(sent.map(({ path }) => path)).toEqual(['/api/staff/2/pin-code', '/api/staff/2/lift-pause', '/api/staff/2/lift-pause'])
  expect(find('[role=dialog]').textContent).toContain('ตอนนี้ PIN ไม่ถูกพัก')
})
