// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act } from 'react'
import { beforeEach, expect, test, vi } from 'vitest'
import type { UnconfirmedAnswered, UnconfirmedFile, UnconfirmedTopic } from '@/api/api.gen.schemas'
import { choose, click, find, mount } from '@/ui/testing'
import { Topics } from './topics'

// The topics, the people and the answers are made up.
type Reply = { status: number; body?: unknown } | 'no answer'
const [toOpen, toClose, toAnswer, toAttach] = ['/api/unconfirmed/open', '/api/unconfirmed/close', '/api/unconfirmed/answer', '/api/unconfirmed/answer/attach']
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
const files = '/api/files/authority_answer/'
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
  vi.stubGlobal('createImageBitmap', async (blob: Blob) => {
    if ((await blob.text()) === 'broken') throw new Error('not a picture')
    return { width: 40, height: 20, close: () => {} }
  })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ({ fillRect: () => {}, drawImage: () => {} }) as unknown as GPUCanvasContext)
  vi.stubGlobal('fetch', async (url: string, { method, body, signal }: RequestInit) => {
    const [path = ''] = url.split('?')
    const isFile = path.startsWith(files)
    if (method === 'POST') sent.push(body instanceof Blob ? [url, body] : [path, JSON.parse(String(body))])
    if (method === 'POST' || isFile) {
      signals.push(signal!)
      await Promise.race([hold, new Promise((_, stop) => signal?.addEventListener('abort', () => stop(signal.reason)))])
    }
    does[path]?.()
    const reply = replies[path] ?? (method === 'POST' ? { status: 204 } : { status: 200, body: answers[path]!() })
    if (reply === 'no answer') throw new TypeError('Failed to fetch')
    if (reply.body instanceof Blob) return new Response(reply.body, { headers: { 'Content-Type': reply.body.type } })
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
const reload = async () => { await act(async () => { await client.refetchQueries() }); await settle() }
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
  expect(text()).toContain('ทรามาดอลยังขายไม่ได้แม้เปิดแล้ว')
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
  expect(dialog()!.textContent).toContain('จนกว่าจะมีเลขที่หนังสือและไฟล์')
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

test('SYS-09/S38 what was said of an earlier state goes when the state is loaded again', async () => {
  await open()
  replies = { [toClose]: 'no answer' }
  stored = [topic('price', opened)]
  await reload()
  does[toClose] = () => { replies['/api/unconfirmed'] = 'no answer' }
  await push('ปิด สมมติ price')
  expect(row()).toContain('ไม่ทราบว่าครั้งนี้สำเร็จหรือไม่')
  replies = { [toAnswer]: 'no answer' }
  await push('ลองใหม่')
  expect(row()).not.toMatch(/ไม่ทราบว่าครั้งนี้|โหลดสถานะตอนนี้ไม่ได้/)
  await fillAnswer('can')
  await push('บันทึกคำตอบ')
  expect(dialog()!.textContent).toContain('ไม่ทราบว่าครั้งนี้สำเร็จหรือไม่')
  await reload()
  expect(dialog()!.textContent).not.toContain('ไม่ทราบว่าครั้งนี้สำเร็จหรือไม่')
  // This one still holds: it is open, and the shop was told that it may not be.
  await fill('คำตอบที่ได้', 'cannot')
  replies = { [toAnswer]: refused(409, 'newer_answer', 'มีคำตอบที่ใหม่กว่าแล้ว') }
  await push('บันทึกคำตอบ')
  stored = [topic('price', { ...opened, ...answered({ message: 'สมมติ ของคนอื่น' }) })]
  await reload()
  expect(dialog()!.textContent).toContain('เรื่องนี้ยังเปิดอยู่')
  expect(dialog()!.textContent).toContain('สมมติ ของคนอื่น')
  stored = [topic('price', { version: 2 })]
  await reload()
  expect(dialog()!.textContent).not.toContain('เรื่องนี้ยังเปิดอยู่')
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

const letter = (id: number, reason: UnconfirmedFile['reason'] = null): UnconfirmedFile => ({ id, reason, attachedBy: 'สมมติ คนแนบ', attachedAt: '2026-02-02T03:00:00Z' })
const [toAdd, first] = ['แนบไฟล์ สมมติ price', new File(['made up'], 'สมมติ.pdf', { type: 'application/pdf' })]
const kept = () => client.getQueryCache().getAll().filter(({ state }) => state.data instanceof Blob).length
async function pick(file: File) {
  const field = find<HTMLInputElement>('input[type=file]')
  Object.defineProperty(field, 'files', { configurable: true, value: [file] })
  await act(async () => { field.dispatchEvent(new Event('change', { bubbles: true })) })
  await settle()
}

test('SYS-09/S45 it says what is missing, and with a letter only that there is one, from whom, when and the condition', async () => {
  stored = [
    topic('price', { ...answered(), missing: ['letterNo', 'file'] }),
    topic('drug', { ...answered({ answer: 'conditional', condition: 'สมมติ เงื่อนไข', letterNo: 'สมมติ 1/2569', files: [letter(9)], message: 'สมมติ ถูกกฎหมาย' }), isConfirmed: true }),
    topic('no', answered({ answer: 'cannot', letterNo: 'สมมติ 2/2569', files: [letter(8)] })),
  ]
  await open()
  for (const words of ['ยังไม่มีไฟล์ของหนังสือ', 'ไม่มีเลขที่หนังสือ', 'บันทึกคำตอบใหม่']) expect(row()).toContain(words)
  expect(row(1)).toContain('มีคำตอบเป็นหนังสือ จาก สมมติ เจ้าหน้าที่ เมื่อ 31 ม.ค. 2569')
  expect(row(1)).toContain('เงื่อนไข: สมมติ เงื่อนไข')
  expect(row()).toContain('ข้อความที่ร้านบันทึก: สมมติ ข้อความ')
  expect(row(1)).toContain('ข้อความที่ร้านบันทึก: สมมติ ถูกกฎหมาย')
  expect(row(1).replace('ข้อความที่ร้านบันทึก: สมมติ ถูกกฎหมาย', '')).not.toMatch(/ยังไม่ยืนยัน|ยังไม่มีคนยืนยัน|ทำได้|ถูกกฎหมาย|ผ่าน|ปลอดภัย/)
  expect(row(2)).toContain('ยังไม่ยืนยัน')
  expect(row(2)).toContain('คำตอบล่าสุดคือทำไม่ได้')
  // Nobody knows whether the letter still counts: there can be another answer by now.
  replies['/api/unconfirmed'] = 'no answer'
  await reload()
  expect(row(1)).toContain('ยังไม่ยืนยัน')
  expect(row(1)).toContain('ยังไม่มีคนยืนยันเรื่องนี้')
})

test('SYS-09/S46 the name and size are seen first, a wrong file is not sent, and it is sent once', async () => {
  stored = [topic('price', { ...answered(), missing: ['file'] })]
  await open()
  // As a press does. The dialog gives the focus back to it, and the words have to win.
  buttons().find((each) => each.getAttribute('aria-label') === toAdd)!.focus()
  await push(toAdd)
  await push('แนบไฟล์')
  expect(dialog()!.textContent).toContain('เลือกไฟล์ก่อน')
  await pick(new File(['x'], 'a.webp', { type: 'image/webp' }))
  expect(dialog()!.textContent).toContain('ไม่ใช่ PDF, JPEG หรือ PNG')
  const big = new File(['x'], 'b.pdf', { type: 'application/pdf' })
  Object.defineProperty(big, 'size', { value: 10 * 1024 * 1024 + 1 })
  await pick(big)
  expect(dialog()!.textContent).toContain('ใหญ่เกิน 10 MB')
  await pick(new File(['broken'], 'c.png', { type: 'image/png' }))
  expect(dialog()!.textContent).toContain('เปิดรูปนี้ไม่ได้')
  expect(dialog()!.textContent).not.toContain('c.png')
  await pick(first)
  expect(dialog()!.textContent).toMatch(/สมมติ\.pdf.*1 KB/)
  expect(sent).toEqual([])
  let release!: () => void
  hold = new Promise((done) => { release = done })
  await push('แนบไฟล์')
  await click(find('[role=dialog] button[type=submit]'))
  stored = [topic('price', { ...answered({ files: [letter(5)] }), isConfirmed: true })]
  release()
  await settle()
  expect(sent).toEqual([[`${toAttach}?answer=1&after=0`, first]])
  expect([dialog(), document.activeElement?.textContent, row().includes('ยังไม่ยืนยัน')]).toEqual([null, 'แนบไฟล์แล้ว', false])
})

test('SYS-09/S46 the file chosen last is the one that is sent, even when the picture before it opens later', async () => {
  stored = [topic('price', { ...answered(), missing: ['file'] })]
  await open()
  await push(toAdd)
  let finish!: () => void
  vi.stubGlobal('createImageBitmap', () => new Promise((done) => { finish = () => done({ close: () => {} }) }))
  await pick(new File(['x'], 'before.png', { type: 'image/png' }))
  await push('แนบไฟล์')
  expect(dialog()!.textContent).toContain('เลือกไฟล์ก่อน')
  await pick(first)
  finish()
  await settle()
  expect(dialog()!.textContent).toMatch(/สมมติ\.pdf/)
  expect(dialog()!.textContent).not.toMatch(/before\.png|เลือกไฟล์ก่อน/)
  await push('แนบไฟล์')
  expect(sent).toEqual([[`${toAttach}?answer=1&after=0`, first]])
})

test('SYS-09/S46 another file needs a reason, a refusal keeps the file, and a pause does not stop closing', async () => {
  stored = [topic('price', { ...opened, ...answered({ files: [letter(5, 'more'), letter(4)] }) })]
  await open()
  await push(toAdd)
  await pick(first)
  await push('แนบไฟล์')
  expect([sent, dialog()!.textContent.includes('เลือกเหตุผล')]).toEqual([[], true])
  await fill('ทำไมจึงแนบเพิ่ม', 'wrong_file')
  let release!: () => void
  hold = new Promise((done) => { release = done })
  replies[toAttach] = refused(429, 'too_many_files', 'สมมติ ครบแล้ว', { retryAfterSeconds: 300 })
  await push('แนบไฟล์')
  await fill('ทำไมจึงแนบเพิ่ม', 'more')
  expect(find<HTMLSelectElement>('[role=dialog] select').value).toBe('wrong_file')
  release()
  await settle()
  expect(sent).toEqual([[`${toAttach}?answer=1&after=5&reason=wrong_file`, first]])
  for (const words of ['สมมติ ครบแล้ว', 'ไฟล์ยังไม่ได้เก็บ', 'ลองใหม่ได้ในอีก 5:00 นาที', 'สมมติ.pdf']) expect(dialog()!.textContent).toContain(words)
  await push('ไม่แนบ')
  await push('ปิด สมมติ price')
  expect(sent.at(-1)).toEqual([toClose, { key: 'price' }])
})

test.each<[string, Reply | 'stop', string]>([['no answer', 'no answer', 'ไม่ทราบว่าครั้งนี้สำเร็จหรือไม่'], ['500', refused(500, 'internal', 'สมมติ พัง'), 'ไม่ทราบว่าครั้งนี้สำเร็จหรือไม่'], ['stopped', 'stop', 'ไม่ทราบว่าครั้งนี้สำเร็จหรือไม่'], ['changed', refused(409, 'changed', 'สมมติ มีคนแก้'), 'ครั้งนี้ไม่ได้แนบ']])('SYS-09/S47 %s: it says so, loads what holds now, and sends nothing again', async (_, reply, words) => {
  stored = [topic('price', answered())]
  await open()
  await push(toAdd)
  await pick(first)
  if (reply === 'stop') hold = new Promise(() => {})
  else replies[toAttach] = reply
  stored = [topic('price', answered({ files: [letter(5)] }))]
  await push('แนบไฟล์')
  if (reply === 'stop') await push('หยุดส่ง')
  expect([sent.length, loads, dialog()]).toEqual([1, 2, null])
  expect(row()).toContain(words)
  expect(row()).toContain('แนบโดย สมมติ คนแนบ')
})

test('SYS-09/S47 another answer came before the state was loaded: it is not said that the file is attached to it', async () => {
  stored = [topic('price', answered())]
  await open()
  await push(toAdd)
  await pick(first)
  stored = [topic('price', { ...answered({ id: 2 }), version: 1 })]
  await push('แนบไฟล์')
  expect(row()).toContain('แต่มีคนบันทึกคำตอบใหม่ต่อจากนั้น')
  expect(row()).not.toContain('แนบไฟล์แล้ว')
})

test('SYS-09/S48 when the screen locks the file that is on its way is stopped, and nothing more is asked', async () => {
  stored = [topic('price', answered())]
  const leave = await open()
  await push(toAdd)
  await pick(first)
  hold = new Promise(() => {})
  await push('แนบไฟล์')
  expect([sent.length, signals[0]!.aborted, loads]).toEqual([1, false, 1])
  await leave()
  await settle()
  expect([sent.length, signals[0]!.aborted, loads]).toEqual([1, true, 1])
})

test('SYS-09/S48 a picture is drawn in the page, a PDF is downloaded after a word about this device, and nothing stays', async () => {
  stored = [topic('price', answered({ files: [letter(5, 'more'), letter(4)] }))]
  replies = { [`${files}5`]: { status: 200, body: new Blob(['made up'], { type: 'image/png' }) }, [`${files}4`]: refused(503, 'files_busy', 'สมมติ ไม่ว่าง') }
  const leave = await open()
  await push('เปิดดูไฟล์ที่ 2 สมมติ price')
  expect([find('[role=dialog] canvas').getAttribute('aria-label'), document.querySelector('a[target=_blank]:not([rel])'), kept()]).toEqual(['ไฟล์ที่ 2 ของ สมมติ price', null, 1])
  await push('ปิด')
  expect([dialog(), kept()]).toEqual([null, 0])

  await push('เปิดดูไฟล์ที่ 1 สมมติ price')
  expect(dialog()!.textContent).toContain('สมมติ ไม่ว่าง')
  replies[`${files}4`] = { status: 200, body: new Blob(['%PDF-'], { type: 'application/pdf' }) }
  await push('ลองใหม่')
  expect(dialog()!.textContent).toContain('จะอยู่ในเครื่องนี้ต่อ')
  const saved: string[] = []
  const press = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { saved.push(this.download) })
  const [make, drop] = [vi.spyOn(URL, 'createObjectURL'), vi.spyOn(URL, 'revokeObjectURL')]
  await push('ดาวน์โหลด PDF')
  expect([saved, make.mock.calls.length]).toEqual([['หลักฐาน-4.pdf'], 1])
  await push('ปิด')
  expect(drop.mock.calls).toEqual([[make.mock.results[0]!.value]])
  press.mockRestore()

  hold = new Promise(() => {})
  await push('เปิดดูไฟล์ที่ 2 สมมติ price')
  await leave()
  expect([signals.at(-1)!.aborted, kept()]).toEqual([true, 0])
})
