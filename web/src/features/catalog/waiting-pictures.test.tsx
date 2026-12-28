// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { WaitingPicture } from '@/api/api.gen.schemas'
import { click, mount, pass, press, scan, settled, until } from '@/ui/testing'
import { WaitingPictures } from './waiting-pictures'

// The products and their pictures are made up. The picture of product n that waits is 100 + n, and the one it has is n.
type Reply = { status: number; body?: unknown } | 'no answer'
let waiting: WaitingPicture[]
let perPage: number
/** Instead of what the server would say to this path, until it is taken away. */
let replies: Record<string, Reply>
/** What somebody else does just before the server answers this path. */
let meanwhile: Record<string, () => void>
let sent: { product: number; isTaken: boolean; waitingPictureId: number; pictureId: number; version: number }[]
let asked: string[]
let client: QueryClient
/** How much of a picture is on the screen, and says so to those who watch. */
let onScreen: number
let watching: Set<() => void>

const one = (n: number, rest: Partial<WaitingPicture> = {}): WaitingPicture => ({ productId: n, tradeName: `Sommut ${n}`, nameTh: null, genericName: null, strengthText: '10 mg', version: 3, waitingPictureId: 100 + n, pictureId: n, sentAt: '2026-12-28T03:00:00Z', sentBy: 'สมมติ ผู้ช่วย', isProductChanged: false, isPictureChanged: false, ...rest })
const refused = (status: number, code: string, message = 'สมมติ'): Reply => ({ status, body: { code, message } })
const list = '/api/waiting-pictures'
const decideOf = (n: number) => `/api/products/${n}/picture/decide`
const file = (id: number) => `/api/files/product_picture/${id}`

function answer({ pathname, searchParams }: URL, body: string): Reply {
  if (pathname.startsWith('/api/files/')) return { status: 200, body: 'made up' }
  if (pathname !== list) {
    const { waitingPictureId } = JSON.parse(body) as WaitingPicture
    waiting = waiting.filter((each) => each.waitingPictureId !== waitingPictureId)
    return { status: 204 }
  }
  const after = waiting.filter((each) => each.waitingPictureId > Number(searchParams.get('after')))
  const pictures = after.slice(0, perPage)
  return { status: 200, body: { pictures, ...(after.length > perPage && { next: pictures.at(-1)?.waitingPictureId }) } }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  waiting = [one(1), one(2), one(3)]
  perPage = 50
  replies = {}
  meanwhile = {}
  sent = []
  asked = []
  onScreen = 1
  watching = new Set()
  vi.stubGlobal('IntersectionObserver', class {
    #tell: () => void
    constructor(on: (all: { intersectionRatio: number }[]) => void) { this.#tell = () => on([{ intersectionRatio: onScreen }]) }
    observe() { watching.add(this.#tell); this.#tell() }
    disconnect() { watching.delete(this.#tell) }
  })
  vi.stubGlobal('createImageBitmap', async (blob: Blob) => {
    if ((await blob.text()).includes('broken')) throw new Error('not a picture')
    return { width: 40, height: 30, close: () => {} }
  })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ({ fillRect: () => {}, drawImage: () => {} }) as unknown as GPUCanvasContext)
  vi.stubGlobal('fetch', async (path: string, { method, body }: RequestInit) => {
    const url = new URL(path, 'http://shop.test')
    asked.push(path)
    if (method === 'POST') sent.push({ product: Number(url.pathname.split('/')[3]), ...(JSON.parse(body as string) as { isTaken: boolean; waitingPictureId: number; pictureId: number; version: number }) })
    meanwhile[url.pathname]?.()
    const reply = replies[url.pathname] ?? answer(url, body as string)
    if (reply === 'no answer') throw new TypeError('Failed to fetch')
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), { status: reply.status })
  })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

const shows = (check: () => void) => until(async () => { await pass(1); check() })
const text = () => document.body.textContent
const sees = (words: string | RegExp) => shows(() => expect(text()).toMatch(words))
const heading = () => document.querySelector('h2')?.textContent
const button = (name: string) => [...document.querySelectorAll('button')].find((each) => each.textContent === name)
const isOff = (name: string) => button(name)?.matches(':disabled, [aria-disabled=true]')
const [take, decline, skip] = ['รับรูปนี้', 'ไม่รับ', 'ข้ามไปก่อน']
/** Looks long enough at what is there. */
const ready = async (name: string) => { await pass(500); await shows(() => expect(isOff(name), name).toBe(false)) }
async function push(name: string) {
  await ready(name)
  const found = button(name)
  found?.focus()
  await click(found ?? document.body)
}
async function open() {
  client = new QueryClient()
  await mount(<QueryClientProvider client={client}><WaitingPictures title="รูปสินค้าที่รอกดรับ" /></QueryClientProvider>)
  await sees(/ส่งโดย|ไม่มีรูปสินค้า|ลองใหม่|ไม่มีสิทธิ์/)
}
const decisions = () => sent.map(({ product, isTaken }) => [product, isTaken])

test('PRD-01/S94 the first that came is shown first, next to the picture of now, with who sent it and when', async () => {
  waiting = [one(1, { nameTh: 'สมมุติ', genericName: 'made-up' }), one(2, { pictureId: null, strengthText: null, sentBy: null })]
  await open()
  await ready(take)
  expect(heading()).toBe('Sommut 1 10 mg')
  expect([...document.querySelectorAll('[role=img]')].map((each) => each.getAttribute('aria-label'))).toEqual(['รูปที่ส่งมา', 'รูปที่ใช้อยู่'])
  expect(text()).toMatch(/รออยู่ 2 รูป.*สมมุติ · made-up.*ส่งโดย สมมติ ผู้ช่วย · 28/)
  await push(skip)
  await sees(/ส่งโดย ไม่ทราบ.*รูปที่ใช้อยู่ยังไม่มีรูป.*Sommut 2 ความแรงไม่ทราบ/)
  // The one that waits never stands for the one that everybody sees.
  expect(document.querySelectorAll('[role=img]').length).toBe(1)
})

test('PRD-01/S94 none waits, or nobody knows', async () => {
  waiting = []
  replies[list] = refused(503, 'database_unavailable', 'ไม่ว่าง')
  await open()
  expect([text().includes('จึงไม่ทราบว่ามีรูปรอหรือไม่'), text().includes('ไม่มีรูปสินค้าที่รอ')]).toEqual([true, false])
  replies = {}
  await push('ลองใหม่')
  await sees('ไม่มีรูปสินค้าที่รอกดรับ')
})

test('PRD-01/S95 one press for each, taken or not: the next one comes up under the same button', async () => {
  await open()
  await ready(take)
  const same = button(take)
  await push(take)
  await sees('รับรูปของ Sommut 1 10 mg แล้ว')
  expect([heading(), document.activeElement === same, button(take) === same]).toEqual(['Sommut 2 10 mg', true, true])
  await push(decline)
  await sees('ไม่รับรูปของ Sommut 2 10 mg แล้ว')
  await push(take)
  await sees('ไม่มีรูปสินค้าที่รอกดรับ')
  expect(sent).toEqual([1, 2, 3].map((n) => ({ product: n, isTaken: n !== 2, waitingPictureId: 100 + n, pictureId: n, version: 3 })))
  expect([document.querySelector('[role=dialog]'), document.activeElement?.textContent]).toEqual([null, 'รับรูปของ Sommut 3 10 mg แล้ว'])
})

test('PRD-01/S95 a double click, a held Enter and a scanner decide nothing about the next one', async () => {
  await open()
  await push(take)
  await shows(() => expect(heading()).toBe('Sommut 2 10 mg'))
  const found = button(take)
  await click(found!)
  await press('Enter', { after: 100 })
  await pass(400)
  await ready(take)
  await press('Enter', { repeat: true })
  await scan()
  await act(settled)
  expect(decisions()).toEqual([[1, true]])
  await press('Enter')
  await shows(() => expect(decisions()).toEqual([[1, true], [2, true]]))
})

test('PRD-01/S94 the name with the strength and both pictures are in the same bar as the buttons, which never leaves the screen', async () => {
  await open()
  await ready(take)
  const bar = button(take)?.closest('.sticky.bottom-0')
  expect([bar?.querySelector('h2')?.textContent, document.querySelectorAll('h2').length, bar?.querySelectorAll('[role=img]').length]).toEqual(['Sommut 1 10 mg', 1, 2])
})

/** This path has no answer until what it gives is called. */
function hold(path: string) {
  let letGo: (() => void) | undefined
  const held = new Promise<void>((done) => { letGo = done })
  const fetched = fetch
  vi.stubGlobal('fetch', async (asks: string, init: RequestInit) => { if (asks === path) await held; return fetched(asks, init) })
  return () => letGo?.()
}

test('PRD-01/S95 no press while one is on its way', async () => {
  const letGo = hold(decideOf(1))
  await open()
  await push(take)
  await pass(1000)
  expect([take, decline, skip].map(isOff)).toEqual([true, true, true])
  await click(button(decline)!)
  letGo()
  await sees('รับรูปของ Sommut 1 10 mg แล้ว')
  expect(decisions()).toEqual([[1, true]])
})

test('PRD-01/S95 no press before the picture of now is there', async () => {
  const letGo = hold(file(1))
  await open()
  await shows(() => expect(document.querySelectorAll('[role=img]').length).toBe(1))
  await pass(1000)
  expect([take, decline, skip].map(isOff)).toEqual([true, true, false])
  letGo()
  await ready(take)
})

test('PRD-01/S95 after the last one the list is asked again before it says that none waits', async () => {
  waiting = [one(1)]
  await open()
  await ready(take)
  waiting.push(one(2))
  await push(take)
  await shows(() => expect(heading()).toBe('Sommut 2 10 mg'))
  expect(text()).not.toContain('ไม่มีรูปสินค้าที่รอ')
  replies[list] = 'no answer'
  await push(take)
  await sees('จึงไม่ทราบว่ามีรูปรอหรือไม่')
  expect(text()).not.toMatch(/ไม่มีรูปสินค้าที่รอ|รออยู่ 0/)
  replies = {}
  await push('ลองใหม่')
  await sees('ไม่มีรูปสินค้าที่รอกดรับ')
})

test('PRD-01/S96 what changed since it was sent is said next to the buttons, each of them, before a press', async () => {
  waiting = [one(1, { isProductChanged: true }), one(2, { isPictureChanged: true }), one(3), one(4, { isProductChanged: true, isPictureChanged: true })]
  await open()
  const [product, picture] = ['ชื่อหรือความแรงของสินค้าถูกแก้', 'รูปที่ใช้อยู่ถูกเปลี่ยน']
  for (const both of [[true, false], [false, true], [false, false], [true, true]]) {
    await ready(take)
    const words = document.getElementById(button(take)?.getAttribute('aria-describedby') ?? '')?.textContent ?? ''
    expect([words.includes(product), words.includes(picture)]).toEqual(both)
    await push(skip)
  }
})

test.each<[string, string, Partial<WaitingPicture>, string]>([
  [take, 'changed', { tradeName: 'Sommut new', version: 4, isProductChanged: true }, 'ยังไม่ได้รับรูปของ Sommut 1 10 mg เพราะมีคนแก้สินค้าไปก่อน'],
  [take, 'picture_changed', { pictureId: 50, isPictureChanged: true }, 'ยังไม่ได้รับรูปของ Sommut 1 10 mg เพราะรูปที่ใช้อยู่เปลี่ยนไปก่อน'],
  [decline, 'changed', { tradeName: 'Sommut new', version: 4, isProductChanged: true }, 'ยังไม่ได้ปฏิเสธรูปของ Sommut 1 10 mg เพราะมีคนแก้สินค้าไปก่อน'],
])('PRD-01/S96 %s after %s: nothing is done, and what is there now has to be pressed anew', async (name, code, change, words) => {
  await open()
  replies[decideOf(1)] = refused(409, code)
  meanwhile[decideOf(1)] = () => { waiting = [one(1, change), one(2), one(3)] }
  await push(name)
  await sees(words)
  await sees('ที่เห็นคือค่าตอนนี้')
  expect(text()).not.toMatch(/รูปของ \S+ \S+ \S+ mg แล้ว/)
  expect([heading(), sent.length]).toEqual([`${change.tradeName ?? 'Sommut 1'} 10 mg`, 1])
  replies = {}
  meanwhile = {}
  await push(name)
  await shows(() => expect(heading()).toBe('Sommut 2 10 mg'))
  expect(sent[1]).toMatchObject({ product: 1, pictureId: change.pictureId ?? 1, version: change.version ?? 3 })
})

test('PRD-01/S96 it changed and cannot be loaded: no press on what is old, until it is', async () => {
  await open()
  replies[decideOf(1)] = refused(409, 'changed')
  meanwhile[decideOf(1)] = () => { replies[list] = refused(503, 'database_unavailable', 'ไม่ว่าง') }
  await push(take)
  await sees('โหลดค่าตอนนี้ไม่ได้')
  await pass(1000)
  expect([isOff(take), isOff(decline), isOff(skip)]).toEqual([true, true, false])
  replies = {}
  meanwhile = {}
  await push('ลองใหม่')
  await sees('ที่เห็นคือค่าตอนนี้')
  expect(text()).not.toContain('โหลดค่าตอนนี้ไม่ได้')
  await push(take)
  await sees('รับรูปของ Sommut 1 10 mg แล้ว')
})

test.each([
  ['somebody decided', () => { waiting = [one(2), one(3)] }, 'รูปของ Sommut 1 10 mg เรียบร้อยไปก่อนแล้ว'],
  ['another one came', () => { waiting = [one(2), one(3), one(1, { waitingPictureId: 109 })] }, 'รูปของ Sommut 1 10 mg มีรูปใหม่ส่งมาแทนแล้ว'],
  ['nobody can load it', () => { replies[list] = 'no answer' }, 'รูปของ Sommut 1 10 mg ไม่ได้รอแล้ว'],
])('PRD-01/S97 it does not wait any more, %s: said so, never that it was taken, and the next one comes', async (_, does, words) => {
  await open()
  replies[decideOf(1)] = refused(409, 'waiting_picture_changed')
  meanwhile[decideOf(1)] = does
  await push(take)
  await sees(words)
  expect(text()).not.toMatch(/(^|[^ก-๙])รับรูปของ/)
  expect(heading()).toBe('Sommut 2 10 mg')
})

test('PRD-01/S97 no answer: nobody knows, and the same press again is safe', async () => {
  await open()
  for (const n of [1, 3]) replies[decideOf(n)] = 'no answer'
  await push(take)
  await sees('ไม่ทราบว่ารับรูปของ Sommut 1 10 mg แล้วหรือยัง')
  expect(heading()).toBe('Sommut 1 10 mg')
  delete replies[decideOf(1)]
  await push(take)
  await sees('รับรูปของ Sommut 1 10 mg แล้ว')
  await push(decline)
  await push(decline)
  await sees('ไม่ทราบว่าปฏิเสธรูปของ Sommut 3 10 mg แล้วหรือยัง')
  expect([heading(), decisions()]).toEqual(['Sommut 3 10 mg', [[1, true], [1, true], [2, false], [3, false]]])
})

/** What is said next to the buttons speaks of the first product, does not ask for the same press, and the second one is there. */
function saysItIsOver(words: string) {
  const said = document.querySelector('section [role=status]')?.textContent ?? ''
  expect([heading(), said.includes('รูปของ Sommut 1 10 mg ไม่ได้รอแล้ว'), said.includes(words), /กดปุ่มเดิม|กดอีกครั้ง|ที่เห็นคือค่าตอนนี้|รูปนี้/.test(said)]).toEqual(['Sommut 2 10 mg', true, true, false])
}

test('PRD-01/S97 no answer, and the picture is gone after a load: said of its own product, and that it may be by this person', async () => {
  replies[file(1)] = refused(503, 'files_unavailable')
  replies[decideOf(1)] = 'no answer'
  meanwhile[decideOf(1)] = () => { waiting = [one(2), one(3)] }
  await open()
  await push(take)
  await sees('กดปุ่มเดิมอีกครั้งได้')
  await push('โหลดรูปใหม่')
  await shows(() => saysItIsOver('ที่คุณกดครั้งก่อนอาจสำเร็จแล้ว'))
  expect(decisions()).toEqual([[1, true]])
})

test.each([['the list does not load, and does later', true], ['the list loads', false]])('PRD-01/S97 it changed, and somebody decided before %s: said of its own product', async (_, fails) => {
  await open()
  replies[decideOf(1)] = refused(409, 'changed')
  meanwhile[decideOf(1)] = () => { if (fails) replies[list] = 'no answer'; waiting = [one(2), one(3)] }
  await push(take)
  if (fails) {
    await sees('โหลดค่าตอนนี้ไม่ได้')
    delete replies[list]
    await push('ลองใหม่')
  }
  await shows(() => saysItIsOver('ที่คุณกดไม่มีผล'))
})

test('PRD-01/S97 no answer, then the other button, and it does not wait any more: it may be by this person', async () => {
  await open()
  replies[decideOf(1)] = 'no answer'
  await push(take)
  await sees('ไม่ทราบว่ารับรูปของ')
  replies[decideOf(1)] = refused(409, 'waiting_picture_changed')
  waiting = [one(2), one(3)]
  await push(decline)
  await shows(() => saysItIsOver('ที่คุณกดครั้งก่อนอาจสำเร็จแล้ว'))
  expect(text()).not.toContain('เรียบร้อยไปก่อน')
})

test.each([['loaded again', 50], ['asked for its next page', 1]])('PRD-01/S98 the right went while somebody looks, and the list says so when it is %s: nothing of before is left', async (_, most) => {
  perPage = most
  const letGo = most === 1 ? hold(`${list}?after=101`) : undefined
  await open()
  await sees('Sommut 1 10 mg')
  replies[list] = refused(403, 'forbidden')
  letGo?.()
  if (!letGo) { replies[decideOf(1)] = refused(409, 'changed'); await push(take) }
  await sees('คุณไม่มีสิทธิ์แก้ทะเบียนสินค้าแล้ว')
  expect([document.querySelectorAll('button, [role=img]').length, /Sommut|ผู้ช่วย/.test(text())]).toEqual([0, false])
})

test.each([['the press', decideOf(1)], ['the list', list]])('PRD-01/S98 the right went, and %s says so: no button and no waiting', async (_, path) => {
  if (path === list) replies[path] = refused(403, 'forbidden')
  await open()
  replies[path] = refused(403, 'forbidden')
  if (path !== list) await push(take)
  await sees('คุณไม่มีสิทธิ์แก้ทะเบียนสินค้าแล้ว')
  expect([document.querySelectorAll('button').length, text().includes('กำลังโหลด')]).toEqual([0, false])
})

test.each<[string, Reply]>([['does not open', refused(503, 'files_unavailable', 'ที่เก็บไฟล์ใช้ไม่ได้')], ['cannot be drawn', { status: 200, body: 'broken' }]])('PRD-01/S99 a picture that %s cannot be taken, one after the other or not: it can be declined or skipped', async (_, reply) => {
  waiting = [1, 2, 3, 4].map((n) => one(n))
  for (const n of [1, 2, 4]) replies[file(100 + n)] = reply
  await open()
  for (const [n, name] of [[1, skip], [2, decline], [3, take], [4, decline]] as const) {
    await ready(name)
    expect([heading(), isOff(take), text().includes('เปิดรูปที่ส่งมาไม่ได้')]).toEqual([`Sommut ${n} 10 mg`, n !== 3, n !== 3])
    await click(button(take)!)
    if (name !== take) await push(name)
  }
  await sees('เหลือที่ข้ามไว้ 1 รูป')
  expect(decisions()).toEqual([[2, false], [3, true], [4, false]])
})

test('PRD-01/S99 not before it is there, and again once it opens', async () => {
  let arrive: (() => void) | undefined
  const late = new Promise<Response>((done) => { arrive = () => done(new Response(JSON.stringify({ code: 'files_busy', message: 'ไม่ว่าง' }), { status: 503 })) })
  const fetched = fetch
  let isLate = true
  vi.stubGlobal('fetch', (path: string, init: RequestInit) => (isLate && path === file(101) ? late : fetched(path, init)))
  await open()
  await pass(1000)
  await sees('กำลังโหลดรูป')
  expect([isOff(take), isOff(decline), isOff(skip)]).toEqual([true, true, false])
  arrive?.()
  await sees('เปิดรูปไม่ได้ ไม่ว่าง')
  expect([isOff(take), isOff(decline)]).toEqual([true, false])
  isLate = false
  await push('โหลดรูปใหม่')
  await push(take)
  await sees('รับรูปของ Sommut 1 10 mg แล้ว')
})

test('PRD-01/S99 on a screen too low for the picture it is looked at first, each of them, and then taken with one press', async () => {
  onScreen = 0.8
  await open()
  for (const n of [1, 2]) {
    await sees('เลื่อนดูรูปที่ส่งมาให้ครบก่อน')
    await pass(1000)
    expect([heading(), isOff(take), isOff(decline), isOff(skip)]).toEqual([`Sommut ${n} 10 mg`, true, false, false])
    onScreen = 0.9
    await act(async () => { for (const tell of watching) tell() })
    expect(text()).not.toContain('เลื่อนดูรูปที่ส่งมา')
    onScreen = 0
    await push(take)
    await sees(`รับรูปของ Sommut ${n} 10 mg แล้ว`)
  }
  expect(decisions()).toEqual([[1, true], [2, true]])
})

test('PRD-01/S94 a press on a picture shows it large, and decides nothing', async () => {
  await open()
  await ready(take)
  await click(document.querySelector('[aria-label="ดูรูปที่ส่งมาให้ใหญ่ขึ้น"]')!)
  await shows(() => expect(document.querySelector('[role=dialog] [role=img]')?.getAttribute('aria-label')).toBe('รูปที่ส่งมา'))
  await click(document.querySelector('[role=dialog] [aria-label="ปิด"]')!)
  await shows(() => expect(document.querySelector('[role=dialog]')).toBeNull())
  expect([heading(), decisions()]).toEqual(['Sommut 1 10 mg', []])
})

test('PRD-01/S99 the picture of now does not open: the one that was sent can still be taken', async () => {
  replies[file(1)] = refused(404, 'file_not_found', 'ไม่พบไฟล์')
  await open()
  await sees('เปิดรูปไม่ได้ ไม่พบไฟล์')
  await push(take)
  await sees('รับรูปของ Sommut 1 10 mg แล้ว')
})

test('PRD-01/S100 the next page comes by itself, and each picture once', async () => {
  waiting = Array.from({ length: 13 }, (_, i) => one(i + 1))
  perPage = 6
  await open()
  expect(text()).toContain('รออยู่ 6 รูป ยังมีอีก')
  const names: (string | undefined)[] = []
  for (let i = 0; i < 13; i++) {
    await ready(take)
    names.push(heading())
    await push(take)
  }
  await sees('ไม่มีรูปสินค้าที่รอกดรับ')
  expect(names).toEqual(Array.from({ length: 13 }, (_, i) => `Sommut ${i + 1} 10 mg`))
  expect([sent.length, asked.filter((path) => path.startsWith(list)).length]).toEqual([13, 4])
})

test('PRD-01/S100 the next page does not load: more wait, and it can be tried again', async () => {
  waiting = [1, 2, 3].map((n) => one(n))
  perPage = 1
  meanwhile[list] = () => { if (asked.filter((path) => path.startsWith(list)).length > 1) replies[list] = refused(503, 'database_unavailable', 'ไม่ว่าง') }
  await open()
  await push(take)
  await sees('ยังมีรูปรออีก แต่โหลดต่อไม่ได้')
  expect(text()).not.toContain('ไม่มีรูปสินค้าที่รอ')
  replies = {}
  meanwhile = {}
  await push('ลองใหม่')
  await shows(() => expect(heading()).toBe('Sommut 2 10 mg'))
})

test.each([[[1, 2]], [[1, 3]], [[1, 2, 3, 4]]])('PRD-01/S100 skipped %s: nothing is decided, and they come back at the end', async (skipped) => {
  waiting = [1, 2, 3, 4].map((n) => one(n))
  await open()
  for (const n of [1, 2, 3, 4]) await push(skipped.includes(n) ? skip : take)
  await sees(`เหลือที่ข้ามไว้ ${skipped.length} รูป`)
  expect(sent.map(({ product }) => product)).toEqual([1, 2, 3, 4].filter((n) => !skipped.includes(n)))
  await push('ดูที่ข้ามไว้')
  await shows(() => expect(heading()).toBe('Sommut 1 10 mg'))
})
