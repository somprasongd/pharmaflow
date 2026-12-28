// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act } from 'react'
import { beforeEach, expect, test, vi } from 'vitest'
import { click, find, mount } from '@/ui/testing'
import { ShopLogo } from './shop-logo'
import { ShopForms } from './shop-page'

// The shop and its pictures are made up.
type Reply = { status: number; body?: unknown } | 'no answer'
const [toChange, toRemove] = ['/api/shop/logo/change', '/api/shop/logo/remove']
let logoId: number | undefined
let mayManage: boolean
let replies: Record<string, Reply>
/** Just before the server answers. */
let does: Record<string, () => void>
let sent: { path: string; type?: string; body: unknown }[]
let hold: Promise<void> | undefined
/** A picture that is still on its way. */
let late: Record<string, Promise<void>>
let asked: string[]
const nothing = () => {}
const refused = (status: number, code: string, message: string, rest = {}): Reply => ({ status, body: { code, message, ...rest } })
const changed = refused(409, 'logo_changed', 'โลโก้ไม่ใช่รูปที่เห็นอยู่แล้ว')
const stored = () => ({
  printed: { name: 'ร้านสมมติ', legalName: 'สมมติ', vatRegistered: null, vatRate: null, logoId },
  ...(mayManage && { forms: { otherShops: 1, shop: { version: 1, details: { name: 'ร้านสมมติ' } } } }),
})

beforeEach(() => {
  logoId = 7
  mayManage = true
  replies = {}
  does = {}
  sent = []
  hold = undefined
  late = {}
  asked = []
  vi.stubGlobal('createImageBitmap', async (blob: Blob) => {
    if ((await blob.slice(0, 6).text()) === 'broken') throw new Error('not a picture')
    return { width: 40, height: 20, close: () => {} }
  })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ({ fillRect: () => {}, drawImage: () => {} }) as unknown as GPUCanvasContext)
  vi.stubGlobal('fetch', async (url: string, { method, headers, body, signal }: RequestInit) => {
    const [path = ''] = url.split('?')
    if (method === 'POST') {
      sent.push({ path: url, type: (headers as Record<string, string>)['Content-Type'], body: typeof body === 'string' ? JSON.parse(body) : body })
      await Promise.race([hold, new Promise((_, stop) => signal?.addEventListener('abort', () => stop(signal.reason)))])
    }
    asked.push(path)
    await late[path]
    does[path]?.()
    const reply = replies[path] ?? (method === 'POST' ? { status: 204 } : { status: 200, body: path === '/api/shop' ? stored() : 'picture' })
    if (reply === 'no answer') throw new TypeError('Failed to fetch')
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), { status: reply.status })
  })
})

let client: QueryClient
const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 30)) })
async function open() {
  client = new QueryClient()
  const show = await mount(<QueryClientProvider client={client}><ShopForms shows={() => false} /><ShopLogo /></QueryClientProvider>)
  await settle()
  return () => show(null)
}
const text = () => document.body.textContent
const isSeen = (element: Element) => !element.closest('[hidden]')
const buttons = () => [...document.querySelectorAll('button')].filter(isSeen).map((each) => each.textContent)
async function push(name: string, at = 0) {
  const button = [...document.querySelectorAll('button')].filter((each) => isSeen(each) && each.textContent === name).at(at)
  if (!button) throw new Error(`no button ${name} in ${buttons().join()}`)
  await click(button)
  await settle()
}
const pictures = () => [...document.querySelectorAll('[role=img]')].map((each) => each.getAttribute('aria-label'))
const picture = (type = 'image/png', content: BlobPart = 'made up') => new File([content], 'สมมติ', { type })
async function pick(file: File) {
  const field = find<HTMLInputElement>('input[type=file]')
  Object.defineProperty(field, 'files', { value: [file], configurable: true })
  await act(async () => field.dispatchEvent(new Event('change', { bubbles: true })))
  await settle()
}
const [send, stop, drop, remove, confirm] = ['ส่งขึ้นเป็นโลโก้', 'หยุดส่ง', 'ไม่ใช้รูปนี้', 'เอาโลโก้ออก', 'เอาออก']
const [now, preview] = ['โลโก้ของ ร้านสมมติ ตอนนี้', 'ตัวอย่างรูปที่เลือก ยังไม่ได้ส่ง']
const focused = () => document.activeElement?.textContent

test('SYS-01/S31 the logo of now with its words, that there is none, or why it cannot be shown', async () => {
  replies['/api/files/logo/7'] = refused(503, 'files_unavailable', 'ที่เก็บรูปและไฟล์ใช้ไม่ได้ตอนนี้')
  await open()
  expect([pictures(), text().includes('ที่เก็บรูปและไฟล์ใช้ไม่ได้ตอนนี้')]).toEqual([[], true])
  replies = {}
  await push('โหลดใหม่')
  expect(pictures()).toEqual([now])
  // The gate empties this with everything else that was loaded: SYS-03/S49.
  expect(client.getQueryData(['/api/files/logo/7'])).toBeInstanceOf(Blob)
  logoId = undefined
  const leave = await open()
  expect(text()).toContain('ยังไม่มีโลโก้')
  await leave()
})

test('SYS-01/S32 without the right there is the picture and no button, also when the right goes meanwhile', async () => {
  mayManage = false
  const leave = await open()
  expect([pictures(), buttons(), document.querySelector('input[type=file]')]).toEqual([[now], [], null])
  await leave()
  mayManage = true
  await open()
  await pick(picture())
  replies[toChange] = refused(403, 'forbidden', 'คุณไม่มีสิทธิ์ทำรายการนี้')
  mayManage = false
  await push(send)
  expect([pictures(), buttons(), text().includes('ไม่มีสิทธิ์จัดการร้านแล้ว')]).toEqual([[now], [], true])
})

test('SYS-01/S33 a picture is seen first, and goes whole with its type and the logo that it replaces', async () => {
  logoId = undefined
  await open()
  await pick(picture())
  await push(drop)
  expect([pictures(), sent]).toEqual([[], []])
  const file = picture('image/webp')
  await pick(file)
  expect([pictures(), sent]).toEqual([[preview], []])
  does[toChange] = () => { logoId = 8 }
  await push(send)
  expect(sent).toEqual([{ path: `${toChange}?replaces=0`, type: 'image/webp', body: file }])
  expect([pictures(), focused()]).toEqual([[now], 'เปลี่ยนโลโก้แล้ว'])
})

test.each<[string, File, string]>([
  ['another type', picture('application/pdf'), 'JPEG, PNG หรือ WebP'],
  ['more than 10 MB', picture('image/png', new Uint8Array(10 * 1024 * 1024 + 1)), 'เกิน 10 MB'],
  ['not a picture inside', picture('image/png', 'broken'), 'เปิดรูปนี้ไม่ได้'],
])('SYS-01/S34 %s: the reason, and nothing to send', async (_, file, reason) => {
  await open()
  await pick(file)
  expect(find('[role=alert]').textContent).toContain(reason)
  expect([buttons().includes(send), pictures(), sent]).toEqual([false, [now], []])
  await pick(picture('image/png', new Uint8Array(10 * 1024 * 1024)))
  expect([buttons().includes(send), document.querySelector('[role=alert]')]).toEqual([true, null])
})

test('SYS-01/S35 a second press sends nothing, and it can be stopped', async () => {
  hold = new Promise(() => {})
  const leave = await open()
  await pick(picture())
  await push(send)
  await push(send)
  expect(sent.length).toBe(1)
  await push(stop)
  expect([focused()?.includes('หยุดส่งแล้ว'), pictures(), buttons().includes(send)]).toEqual([true, [now, preview], true])
  let isGone = false
  const watched = globalThis.fetch
  vi.stubGlobal('fetch', (url: string, options: RequestInit) => {
    options.signal?.addEventListener('abort', () => { isGone = true })
    return watched(url, options)
  })
  await push(send)
  asked = []
  await leave()
  await settle()
  expect([sent.length, isGone, asked]).toEqual([2, true, []])
})

test('SYS-01/S35 stopping twice keeps the picture, and a moment later it can be dropped', async () => {
  hold = new Promise(() => {})
  await open()
  await pick(picture())
  await push(send)
  await push(stop)
  await push(drop)
  expect(pictures()).toEqual([now, preview])
  await act(async () => { await new Promise((ready) => setTimeout(ready, 1000)) })
  await push(drop)
  expect(pictures()).toEqual([now])
})

test.each<[string, () => Promise<void>]>([
  ['the answer is lost', async () => { replies[toChange] = 'no answer'; does[toChange] = () => { logoId = 8 }; await push(send) }],
  ['the server failed', async () => { replies[toChange] = refused(503, 'database_unavailable', 'ฐานข้อมูลไม่ตอบ'); does[toChange] = () => { logoId = 8 }; await push(send) }],
  ['it was stopped', async () => { hold = new Promise(() => {}); await push(send); logoId = 8; await push(stop) }],
])('SYS-01/S36 the logo is another one and %s: it may be this picture, and nobody says that nothing was done', async (_, goes) => {
  await open()
  await pick(picture())
  await goes()
  expect(focused()).toMatch(/โลโก้เปลี่ยนแล้ว อาจเป็นรูปที่ส่งครั้งนี้.*ดูโลโก้ตอนนี้/)
  expect(text()).not.toContain('ยังไม่ได้ทำอะไร')
  expect(pictures()).toEqual([now, preview])
})

test.each<[string, Reply]>([['is there', { status: 200, body: 'picture' }], ['cannot be opened', refused(503, 'files_busy', 'มีคนเปิดหรือส่งไฟล์พร้อมกัน')]])('SYS-01/S36 the logo that came first is not replaced before it %s', async (_, reply) => {
  await open()
  await pick(picture())
  let arrive = nothing
  late['/api/files/logo/9'] = new Promise((ready) => { arrive = ready })
  replies = { [toChange]: changed, '/api/files/logo/9': reply }
  does[toChange] = () => { logoId = 9 }
  await push(send)
  await push(send)
  expect([sent.length, text().includes('รอให้โลโก้ตอนนี้ขึ้นก่อน')]).toEqual([1, true])
  arrive()
  await settle()
  await push(send)
  expect(sent.map(({ path }) => path)).toEqual([`${toChange}?replaces=7`, `${toChange}?replaces=9`])
})

test('SYS-01/S36 another logo came first: it is shown, and replaced only after another press', async () => {
  await open()
  await pick(picture())
  replies[toChange] = changed
  does[toChange] = () => { logoId = 9 }
  await push(send)
  expect(sent.map(({ path }) => path)).toEqual([`${toChange}?replaces=7`])
  expect([focused()?.includes('โลโก้เปลี่ยนไปก่อนแล้ว'), pictures()]).toEqual([true, [now, preview]])
  replies = {}
  does[toChange] = () => { logoId = 10 }
  await push(send)
  expect(sent.map(({ path }) => path)).toEqual([`${toChange}?replaces=7`, `${toChange}?replaces=9`])
  expect(text()).toContain('เปลี่ยนโลโก้แล้ว')
})

test('SYS-01/S36 the logo of now cannot be loaded: the next press does not replace what nobody saw', async () => {
  await open()
  await pick(picture())
  replies = { [toChange]: changed, '/api/shop': 'no answer' }
  await push(send)
  expect(focused()).toContain('โหลดโลโก้ตอนนี้ไม่ได้')
  await push(send)
  expect(sent.map(({ path }) => path)).toEqual([`${toChange}?replaces=7`, `${toChange}?replaces=7`])
})

test('SYS-01/S36 too many: how long to wait, and nothing is sent until then', async () => {
  await open()
  await pick(picture())
  replies[toChange] = refused(429, 'too_many_logos', 'คุณส่งโลโก้ครบ 20 ครั้งใน 24 ชั่วโมงแล้ว', { retryAfterSeconds: 7500 })
  await push(send)
  expect(focused()).toMatch(/ครบ 20 ครั้ง.*อีก 2 ชั่วโมง 5 นาที/)
  await push(send)
  expect([sent.length, pictures()]).toEqual([1, [now, preview]])
})

test.each<[string, Reply, string]>([
  ['storage', refused(503, 'files_unavailable', 'ที่เก็บรูปและไฟล์ใช้ไม่ได้ตอนนี้'), 'ที่เก็บรูปและไฟล์ใช้ไม่ได้ตอนนี้.*ส่งอีกครั้ง'],
  ['slow', refused(503, 'upload_slow', 'ได้รับไฟล์ไม่ครบในเวลาที่กำหนด'), 'ได้รับไฟล์ไม่ครบ.*ส่งอีกครั้ง'],
  ['type', refused(415, 'not_this_type', 'ส่งไฟล์ชนิดนี้ที่นี่ไม่ได้'), 'ส่งไฟล์ชนิดนี้ที่นี่ไม่ได้.*เลือกรูปอื่น'],
  ['content', refused(422, 'invalid', 'ข้อมูลไม่ถูกต้อง', { fields: [{ field: 'picture', message: 'รับเฉพาะภาพนิ่ง' }] }), 'รับเฉพาะภาพนิ่ง.*เลือกรูปอื่น'],
  ['the database', refused(503, 'database_unavailable', 'ฐานข้อมูลไม่ตอบ'), 'ฐานข้อมูลไม่ตอบ.*ไม่ทราบว่าเปลี่ยนแล้วหรือยัง'],
  ['a mistake of the server', refused(500, 'internal', 'ระบบขัดข้อง'), 'ระบบขัดข้อง.*ไม่ทราบว่าเปลี่ยนแล้วหรือยัง'],
  ['no answer', 'no answer', 'ติดต่อเซิร์ฟเวอร์ไม่ได้.*ไม่ทราบว่าเปลี่ยนแล้วหรือยัง'],
])('SYS-01/S36 refused because of %s: why and what next, and the picture stays', async (_, reply, words) => {
  await open()
  await pick(picture())
  replies[toChange] = reply
  await push(send)
  expect(focused()).toMatch(new RegExp(words))
  expect(pictures()).toEqual([now, preview])
})

test('SYS-01/S37 it asks before the logo goes, and says why when it could not', async () => {
  await open()
  await push(remove)
  await push('ไม่ทำ')
  expect(sent).toEqual([])
  await push(remove)
  replies[toRemove] = refused(503, 'database_unavailable', 'ฐานข้อมูลไม่ตอบ')
  await push(confirm)
  expect(find('[role=dialog]').textContent).toMatch(/ฐานข้อมูลไม่ตอบ.*ไม่ทราบว่าเอาออกแล้วหรือยัง/)
  replies = {}
  does[toRemove] = () => { logoId = undefined }
  await push(confirm)
  const once = { path: toRemove, type: 'application/json', body: { logoId: 7 } }
  expect(sent).toEqual([once, once])
  expect([document.querySelector('[role=dialog]'), focused(), text().includes('ยังไม่มีโลโก้')]).toEqual([null, 'เอาโลโก้ออกแล้ว', true])
})

test('SYS-01/S37 another logo came first: that one is not taken away', async () => {
  await open()
  await push(remove)
  replies[toRemove] = changed
  does[toRemove] = () => { logoId = 9 }
  await push(confirm)
  expect([sent.length, document.querySelector('[role=dialog]'), focused()?.includes('โลโก้เปลี่ยนไปก่อนแล้ว'), pictures()]).toEqual([1, null, true, [now]])
})
