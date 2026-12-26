// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act } from 'react'
import { beforeEach, expect, test, vi } from 'vitest'
import type { UnconfirmedAnswered, UnconfirmedTopic } from '@/api/api.gen.schemas'
import { choose, click, find, mount } from '@/ui/testing'
import { Topics } from './topics'

// The topics, the people and the answers are made up.
type Reply = { status: number; body?: unknown } | 'no answer'
const [toOpen, toClose, toAnswer] = ['/api/unconfirmed/open', '/api/unconfirmed/close', '/api/unconfirmed/answer']
let stored: UnconfirmedTopic[]
let replies: Record<string, Reply>
/** Just before the server answers. */
let does: Record<string, () => void>
let sent: [path: string, body: unknown][]
let loads: number
let hold: Promise<void> | undefined
let signals: AbortSignal[]
const refused = (status: number, code: string, message: string, rest = {}): Reply => ({ status, body: { code, message, ...rest } })
const topic = (key: string, rest: Partial<UnconfirmedTopic> = {}): UnconfirmedTopic => ({
  key, title: `สมมติ ${key}`, whileClosed: 'สมมติ ตอนปิด', careful: 'สมมติ ระวัง', unknown: 'สมมติ ยังไม่รู้', ask: 'สมมติ ถามใคร', sources: [{ name: 'สมมติ แหล่ง', url: 'https://example.com/' }],
  needsPharmacist: false, isOpen: false, lastAnswer: null, isConfirmed: false, missing: [], lastChange: null, answers: [], version: 0, ...rest,
})
const opened = { isOpen: true, version: 1, lastChange: { by: 'สมมติ เจ้าของ', at: '2026-12-26T03:00:00Z', reason: 'สมมติ เหตุผล' } }
const answered = (rest: Partial<UnconfirmedAnswered> = {}): Partial<UnconfirmedTopic> => {
  const one: UnconfirmedAnswered = { id: 1, files: [], answer: 'can', condition: null, letterNo: null, answeredBy: 'สมมติ เจ้าหน้าที่', answeredOn: '2026-01-31', message: 'สมมติ ข้อความ', savedBy: 'สมมติ เจ้าของ', savedAt: '2026-02-01T03:00:00Z', ...rest }
  return { lastAnswer: one.answer, answers: [one] }
}
const right = 'enable-unverified-clinical'
const person = (id: number, name: string, role: string, rest = {}) => ({ id, version: 1, isYou: false, now: { active: true, isElsewhere: false, person: { name, licenseNo: 'ภ.00000', salesScope: 'all', roles: [{ role, validUntil: null }], changes: [], ...rest } } })

beforeEach(() => {
  stored = [topic('price'), topic('drug', { needsPharmacist: true })]
  replies = {}
  does = {}
  sent = []
  loads = 0
  hold = undefined
  signals = []
  const answers: Record<string, () => unknown> = {
    '/api/unconfirmed': () => { loads++; return stored },
    '/api/rights': () => [{ id: right, name: 'สมมติ', roles: ['pharmacist'], licensed: true }],
    '/api/staff': () => [person(1, 'สมมติ เจ้าของ', 'owner'), person(2, 'สมมติ เภสัช', 'pharmacist'), person(3, 'สมมติ ไม่มีเลข', 'pharmacist', { licenseNo: null }), person(4, 'สมมติ ตัดสิทธิ์', 'pharmacist', { changes: [{ right, allowed: false }] })],
  }
  vi.stubGlobal('fetch', async (path: string, { method, body, signal }: RequestInit) => {
    if (method === 'POST') {
      sent.push([path, JSON.parse(String(body))])
      signals.push(signal!)
      await hold
    }
    does[path]?.()
    const reply = replies[path] ?? (method === 'POST' ? { status: 204 } : { status: 200, body: answers[path]!() })
    if (reply === 'no answer') throw new TypeError('Failed to fetch')
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), { status: reply.status })
  })
})

let client: QueryClient
const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 30)) })
async function open() {
  client = new QueryClient()
  const show = await mount(<QueryClientProvider client={client}><Topics isOpen /></QueryClientProvider>)
  await settle()
  return () => show(null)
}
const text = () => document.body.textContent
const row = (at = 0) => document.querySelectorAll('article')[at]!.textContent
const dialog = () => document.querySelector('[role=dialog]')
const buttons = () => [...(dialog() ?? document).querySelectorAll('button')]
async function push(name: string) {
  const button = buttons().find((each) => (each.getAttribute('aria-label') ?? each.textContent) === name)
  if (!button) throw new Error(`no button ${name} in ${buttons().map((each) => each.getAttribute('aria-label') ?? each.textContent).join()}`)
  await click(button)
  await settle()
}
async function fill(label: string, value: string) {
  const found = [...document.querySelectorAll('label')].find((each) => each.textContent === label)
  await choose(find<HTMLInputElement>(`[id="${found!.htmlFor}"]`), value)
}
async function type(pin: string) { for (const digit of pin) await push(digit) }
async function fillAnswer(answer: string, topicTitle = 'สมมติ price') {
  await push(`บันทึกคำตอบ ${topicTitle}`)
  for (const [label, value] of [['คำตอบที่ได้', answer], ['ใครตอบ', 'สมมติ คนตอบ'], ['วันที่ได้คำตอบ', '2026-01-30'], ['ข้อความของคำตอบ', 'สมมติ ใหม่']] as const) await fill(label, value)
}
async function askPharmacist() {
  await push('เปิด สมมติ drug')
  await fill('เหตุผลที่เปิด', 'สมมติ')
  await fill('เภสัชกรที่จะใส่ PIN', '2')
  await push('ให้เภสัชกรใส่ PIN')
}

test('SYS-09/S33 every topic says what holds, that it is not confirmed, and the last answer', async () => {
  stored = [topic('price', { ...opened, ...answered({ answer: 'conditional', condition: 'สมมติ เงื่อนไข' }) }), topic('drug', answered({ letterNo: 'สมมติ 1/2569' })), topic('new')]
  await open()
  expect(text()).toContain('จะมีผลเมื่อมีงานขาย')
  for (const words of ['เปิดอยู่', 'ยังไม่ยืนยัน', 'เปิดโดย สมมติ เจ้าของ', '26 ธ.ค. 2569', 'เหตุผล: สมมติ เหตุผล', 'มีเงื่อนไข', 'สมมติ เงื่อนไข', 'สมมติ เจ้าหน้าที่', '31 ม.ค. 2569', 'เลขที่หนังสือ: ไม่ทราบ']) expect(row()).toContain(words)
  for (const words of ['ปิดอยู่', 'ยังไม่ยืนยัน', 'สมมติ ตอนปิด', 'ทำได้', 'เลขที่หนังสือ: สมมติ 1/2569']) expect(row(1)).toContain(words)
  expect(row(2)).toContain('ยังไม่มีคำตอบ')
  await push('เปิด สมมติ new')
  expect(text()).not.toMatch(/ถูกกฎหมาย|ปลอดภัย/)
})

test('SYS-09/S33 without the right there is nothing of it', async () => {
  replies['/api/unconfirmed'] = refused(403, 'forbidden', 'คุณไม่มีสิทธิ์ทำรายการนี้')
  await open()
  expect([document.querySelector('article'), buttons(), text().includes('ไม่มีสิทธิ์')]).toEqual([null, [], true])
})

test('SYS-09/S34 opening shows the four parts of the warning before the reason, and takes the reason', async () => {
  await open()
  await push('เปิด สมมติ price')
  const shown = dialog()!.textContent
  const places = ['ระวัง: สมมติ ระวัง', 'ยังไม่รู้: สมมติ ยังไม่รู้', 'ถามใคร: สมมติ ถามใคร', 'แหล่งอ้างอิง: สมมติ แหล่ง', 'เหตุผลที่เปิด'].map((words) => shown.indexOf(words))
  expect(places).toEqual(places.toSorted((a, b) => a - b))
  expect(places[0]).toBeGreaterThanOrEqual(0)
  // Not at the reason: on a small screen the warning would be out of sight.
  expect(document.activeElement).toBe(dialog())
  await push('เปิดเรื่องนี้')
  expect([sent, dialog()!.textContent.includes('ใส่เหตุผล')]).toEqual([[], true])
  await fill('เหตุผลที่เปิด', 'สมมติ เหตุผล')
  does[toOpen] = () => { stored = [topic('price', opened)] }
  await push('เปิดเรื่องนี้')
  expect(sent).toEqual([[toOpen, { key: 'price', version: 0, reason: 'สมมติ เหตุผล' }]])
  expect([dialog(), row().includes('เปิดอยู่'), document.activeElement?.textContent]).toEqual([null, true, 'เปิดแล้ว'])
})

test('SYS-09/S34 a pharmacist sees the warning and types the PIN here, and another one can be chosen', async () => {
  await open()
  await push('เปิด สมมติ drug')
  expect([...dialog()!.querySelectorAll('option')].map((each) => each.textContent)).toEqual(['เลือกเภสัชกร', 'สมมติ เภสัช'])
  await fill('เหตุผลที่เปิด', 'สมมติ')
  await push('ให้เภสัชกรใส่ PIN')
  expect(dialog()!.textContent).toContain('เลือกเภสัชกรก่อน')
  await fill('เภสัชกรที่จะใส่ PIN', '2')
  await push('ให้เภสัชกรใส่ PIN')
  for (const words of ['สมมติ ระวัง', 'สมมติ ยังไม่รู้', 'สมมติ ถามใคร', 'สมมติ แหล่ง', 'PIN 6 หลักของ สมมติ เภสัช']) expect(dialog()!.textContent).toContain(words)
  replies[toOpen] = refused(403, 'wrong_pin', 'PIN ไม่ถูกต้อง')
  await type('111111')
  expect([dialog()!.textContent.includes('PIN ไม่ถูกต้อง'), find('[role=img]').getAttribute('aria-label')]).toEqual([true, 'ใส่แล้ว 0 หลัก'])
  replies[toOpen] = refused(429, 'pin_paused', 'สมมติ พัก', { retryAfterSeconds: 300 })
  await type('111111')
  expect(dialog()!.textContent).toContain('ลองใหม่ได้ในอีก 5:00 นาที')
  expect(loads).toBe(1)
  await push('ย้อนกลับ')
  await fill('เภสัชกรที่จะใส่ PIN', '')
  await fill('เภสัชกรที่จะใส่ PIN', '2')
  await push('ให้เภสัชกรใส่ PIN')
  replies = {}
  await type('246802')
  expect(sent.at(-1)).toEqual([toOpen, { key: 'drug', version: 0, reason: 'สมมติ', pharmacist: { staffId: 2, pin: '246802' } }])
  expect([sent.length, dialog()]).toEqual([3, null])
})

test('SYS-09/S35 no PIN stays when the dialog closes or the screen locks, and what was not answered is stopped', async () => {
  const leave = await open()
  await askPharmacist()
  await type('2468')
  await push('ปิด')
  await askPharmacist()
  expect(find('[role=img]').getAttribute('aria-label')).toBe('ใส่แล้ว 0 หลัก')
  hold = new Promise(() => {})
  await type('246802')
  await push('ปิด')
  expect([dialog() !== null, signals[0]!.aborted]).toEqual([true, false])
  // The gate throws away everything under it when the screen locks.
  await leave()
  expect([signals[0]!.aborted, JSON.stringify(client.getQueryCache().getAll().map(({ state }) => state)).includes('246802')]).toEqual([true, false])
})

test('SYS-09/S36 closing asks nothing and is sent once, and what may not be done cannot be opened', async () => {
  stored = [topic('price', opened), topic('drug', answered({ answer: 'cannot' }))]
  await open()
  let release!: () => void
  hold = new Promise((done) => { release = done })
  await push('ปิด สมมติ price')
  await push('ปิด สมมติ price')
  stored = [topic('price', { version: 2 }), stored[1]!]
  release()
  await settle()
  expect(sent).toEqual([[toClose, { key: 'price' }]])
  expect([row().includes('ปิดอยู่'), document.activeElement?.textContent]).toEqual([true, 'ปิดแล้ว'])
  expect(row(1)).toContain('คำตอบล่าสุดคือทำไม่ได้ เปิดได้เมื่อบันทึกคำตอบใหม่')
  expect(buttons().find((each) => each.getAttribute('aria-label') === 'เปิด สมมติ drug')!.disabled).toBe(true)
})

test.each(['ปิด', 'เปิด'])('SYS-09/S36 somebody else was quicker after %s: it is not said to be done', async (what) => {
  const [before, path] = what === 'ปิด' ? [opened, toClose] : [{}, toOpen]
  stored = [topic('price', before)]
  await open()
  // The other device puts it back before what holds now is loaded.
  does[path] = () => { stored = [topic('price', { ...before, version: 3 })] }
  await push(`${what} สมมติ price`)
  if (what === 'เปิด') {
    await fill('เหตุผลที่เปิด', 'สมมติ')
    await push('เปิดเรื่องนี้')
  }
  expect([sent.length, row().includes(what === 'ปิด' ? 'เปิดอยู่' : 'ปิดอยู่'), row().includes('แต่มีคนเปลี่ยนเรื่องนี้ต่อจากนั้น'), row().includes(`${what}แล้ว`)]).toEqual([1, true, true, false])
})

test('SYS-09/S37 an answer with its condition, the day in Thai, and that it confirms nothing yet', async () => {
  await open()
  await push('บันทึกคำตอบ สมมติ price')
  await push('บันทึกคำตอบ')
  expect([sent, dialog()!.querySelectorAll('[aria-invalid=true]').length]).toEqual([[], 4])
  await push('ปิด')
  await fillAnswer('conditional')
  expect(dialog()!.textContent).toContain('30 ม.ค. 2569')
  expect(dialog()!.textContent).toContain('ยังแนบหลักฐานไม่ได้')
  await push('บันทึกคำตอบ')
  expect(sent).toEqual([])
  await fill('เงื่อนไข', 'สมมติ เงื่อนไข')
  await push('บันทึกคำตอบ')
  expect(sent).toEqual([[toAnswer, { key: 'price', version: 0, answer: 'conditional', condition: 'สมมติ เงื่อนไข', letterNo: null, answeredBy: 'สมมติ คนตอบ', answeredOn: '2026-01-30', message: 'สมมติ ใหม่' }]])
  expect([dialog(), document.activeElement?.textContent]).toEqual([null, 'บันทึกคำตอบแล้ว'])
})

test('SYS-09/S37 a pharmacist sees everything that is saved in their name before the PIN', async () => {
  await open()
  await fillAnswer('conditional', 'สมมติ drug')
  await fill('เงื่อนไข', 'สมมติ เงื่อนไข')
  await fill('เภสัชกรที่จะใส่ PIN', '2')
  await push('ให้เภสัชกรใส่ PIN')
  for (const words of ['PIN 6 หลักของ สมมติ เภสัช', 'มีเงื่อนไข', 'เงื่อนไข: สมมติ เงื่อนไข', 'สมมติ คนตอบ', '30 ม.ค. 2569', 'เลขที่หนังสือ: ไม่ทราบ', 'ข้อความของคำตอบ: สมมติ ใหม่']) expect(dialog()!.textContent).toContain(words)
})

test('SYS-09/S37 an older answer that it may not be done was not saved: it is still open, with a button to close', async () => {
  stored = [topic('price', { ...opened, ...answered() })]
  await open()
  await fillAnswer('cannot')
  replies[toAnswer] = refused(409, 'newer_answer', 'มีคำตอบที่ใหม่กว่าแล้ว')
  await push('บันทึกคำตอบ')
  expect(dialog()!.textContent).toContain('ไม่ได้บันทึก')
  expect(dialog()!.textContent).toContain('เรื่องนี้ยังเปิดอยู่')
  does[toClose] = () => { stored = [topic('price', { version: 2 })] }
  await push('ปิดเรื่องนี้ตอนนี้')
  expect(sent.at(-1)).toEqual([toClose, { key: 'price' }])
  expect([dialog(), row().includes('ปิดอยู่')]).toEqual([null, true])
})

test.each(['already_open', 'changed'])('SYS-09/S38 opening is refused with %s: what holds now is loaded, and nothing is sent again', async (code) => {
  await open()
  await push('เปิด สมมติ price')
  await fill('เหตุผลที่เปิด', 'สมมติ')
  replies[toOpen] = refused(409, code, 'สมมติ มีคนทำก่อน')
  does[toOpen] = () => { stored = [topic('price', opened)] }
  await push('เปิดเรื่องนี้')
  expect([sent.length, loads, dialog()]).toEqual([1, 2, null])
  expect(row()).toContain('ครั้งนี้ไม่ได้เปิด')
  expect(row()).toContain('เปิดโดย สมมติ เจ้าของ')
})

test('SYS-09/S38 somebody else saved an answer: it is shown, what was typed stays, and only a person sends again', async () => {
  await open()
  await fillAnswer('can')
  replies[toAnswer] = refused(409, 'changed', 'สมมติ มีคนแก้')
  does[toAnswer] = () => { stored = [topic('price', { version: 5, ...answered({ message: 'สมมติ ของคนอื่น' }) })] }
  await push('บันทึกคำตอบ')
  expect([sent.length, dialog()!.textContent.includes('สมมติ ของคนอื่น')]).toEqual([1, true])
  replies = {}
  await push('บันทึกคำตอบ')
  expect(sent.map(([, body]) => body)).toMatchObject([{ version: 0, message: 'สมมติ ใหม่' }, { version: 5, message: 'สมมติ ใหม่' }])
})

test.each<[string, Reply]>([['no answer', 'no answer'], ['500', refused(500, 'internal', 'สมมติ พัง')], ['503', refused(503, 'busy', 'สมมติ ไม่ว่าง')]])('SYS-09/S38 %s: nobody knows the result, and what holds now is loaded', async (_, reply) => {
  await open()
  await push('เปิด สมมติ price')
  await fill('เหตุผลที่เปิด', 'สมมติ')
  replies[toOpen] = replies[toAnswer] = reply
  await push('เปิดเรื่องนี้')
  expect([sent.length, loads, row().includes('ไม่ทราบว่าครั้งนี้สำเร็จหรือไม่')]).toEqual([1, 2, true])
  await fillAnswer('can')
  await push('บันทึกคำตอบ')
  expect([sent.length, loads, dialog()!.textContent.includes('ไม่ทราบว่าครั้งนี้สำเร็จหรือไม่')]).toEqual([2, 3, true])
})

test('SYS-09/S39 what cannot be read is not said to be open or closed, also when it was read before', async () => {
  replies['/api/unconfirmed'] = 'no answer'
  await open()
  expect([text().includes('ไม่ทราบว่าเรื่องใดเปิดหรือปิดอยู่'), document.querySelector('article')]).toEqual([true, null])
  replies = {}
  stored = [topic('price', { ...opened, ...answered() }), topic('drug')]
  await push('ลองใหม่')
  expect(row()).toContain('เปิดอยู่')
  does[toClose] = () => { stored = [topic('price', answered()), topic('drug')] }
  await push('ปิด สมมติ price')
  expect(row()).toContain('ปิดแล้ว')
  replies['/api/unconfirmed'] = refused(503, 'busy', 'สมมติ ไม่ว่าง')
  await act(async () => { await client.refetchQueries() })
  await settle()
  for (const at of [0, 1]) {
    expect(row(at)).toContain('ไม่ทราบ')
    expect(row(at)).not.toMatch(/เปิดอยู่|ปิดอยู่|ปิดแล้ว|เปิดโดย|สมมติ เจ้าหน้าที่/)
  }
})
