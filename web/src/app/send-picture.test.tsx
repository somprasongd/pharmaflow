// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { GoodsReceiptDetails, SentPicture } from '@/api/api.gen.schemas'
import { Round } from '@/ui/round'
import { choose, click, find, mount, pass, settled, until } from '@/ui/testing'
import { App } from './app'
import type { Right } from './menu'

// As in the program, with a draft of a receipt. Every product and picture here is made up.
type Reply = { status: number; body?: unknown } | 'no answer'
const helper: Right[] = ['sell', 'receive-goods']
let pictures: Record<number, number>
let mine: SentPicture[]
let perPage: number
let details: GoodsReceiptDetails
/** Instead of what the server would say to this path, until it is taken away. */
let replies: Record<string, Reply>
/** What was sent waits for it. */
let hold: Promise<void> | undefined
let letGo: () => void
/** The list of what was sent waits for it. */
let slow: Promise<void> | undefined
let listComes: () => void
let sent: { product: number; event: string | null; version: string | null; body: string }[]
let asked: string[]
let aborted: number

const sendTo = (id: number) => `/api/products/${id}/picture/send`
const ok = (what: unknown): Reply => ({ status: 200, body: what })
const refused = (status: number, code: string, message: string, rest = {}): Reply => ({ status, body: { code, message, ...rest } })
const line = (productId: number) => ({ productId, unitId: productId, unitName: 'กล่อง', unitFactor: 1, baseUnit: 'กล่อง', qty: 1, freeQty: 0, unitPrice: null, lineTotal: 100, lineDiscount: 0, lotNo: null, madeOn: null, expiresOn: null })
const one = (id: number) => ({ id, tradeName: `Sommut ${id}`, nameTh: null, genericName: null, strengthText: '10 mg', version: 3 })
const mineOf = (productId: number, pictureId: number, rest: Partial<SentPicture> = {}): SentPicture => ({ productId, tradeName: '', nameTh: null, genericName: null, strengthText: null, pictureId, sentAt: '2026-12-28T03:00:00Z', outcome: 'waiting', endedAt: null, ...rest })

function answer(url: URL, body: string): Reply {
  const { pathname: path, searchParams } = url
  if (path === '/api/pending') return ok([])
  if (path === '/api/products') return ok({ products: [1, 2, 3].map((id) => ({ ...one(id), kind: 'household', legalClass: null, baseUnit: 'กล่อง', storagePlace: null, canSell: true, cannotSellBecause: [], isChecked: true, pictureId: pictures[id] ?? null, pictureToCheck: false })) })
  if (path === '/api/products-to-receive') return ok({ products: [1, 2, 3].map((id) => ({ ...one(id), pictureId: pictures[id] ?? null, units: [] })) })
  if (path.startsWith('/api/goods-receipts/1')) {
    if (body) details = (JSON.parse(body) as { details: GoodsReceiptDetails }).details
    const none = { seen: '', unusual: [], unchecked: [], atConfirm: [] }
    return ok({ id: 1, version: 1, status: 'draft', receiptNo: null, isMoneyHidden: false, details, warnings: { license: 'valid', isSupplierRetired: false, sameBills: [] }, unitChanges: [], checks: { bill: none, lines: details.lines.map(() => none) } })
  }
  if (path === '/api/sent-pictures') {
    const own = mine.filter(({ productId }) => !searchParams.has('productId') || productId === Number(searchParams.get('productId')))
    return ok({ pictures: own.slice(0, perPage), ...(own.length > perPage && { next: 1 }) })
  }
  if (path.endsWith('/picture/send')) {
    const id = Number(path.split('/')[3])
    mine = [mineOf(id, 100 + sent.length), ...mine]
    return ok({ pictureId: 100 + sent.length, isWaiting: true })
  }
  return path.startsWith('/api/files/') ? ok('made up') : refused(503, 'busy', 'ไม่ว่าง')
}

beforeEach(() => {
  pictures = { 1: 7 }
  mine = []
  perPage = 50
  details = { supplierId: null, billNo: null, receivedOn: '2026-12-01', dueOn: null, taxMode: 'none', vatRate: null, billDiscount: null, billTotal: null, lines: [line(1), line(2), line(1), line(3)] }
  replies = {}
  hold = undefined
  slow = undefined
  sent = []
  asked = []
  aborted = 0
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('createImageBitmap', async (blob: Blob) => {
    if (await blob.text() === 'broken') throw new Error('not a picture')
    return { width: 40, height: 30, close: () => {} }
  })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ({ fillRect: () => {}, drawImage: () => {} }) as unknown as GPUCanvasContext)
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done, type) => { done(new Blob(['small'], { type })) })
  vi.stubGlobal('fetch', async (path: string, { body, signal }: RequestInit) => {
    const url = new URL(path, 'http://shop.test')
    asked.push(path)
    if (body instanceof Blob) {
      sent.push({ product: Number(url.pathname.split('/')[3]), event: url.searchParams.get('event'), version: url.searchParams.get('version'), body: await body.text() })
      await Promise.race([hold, new Promise((_, stop) => signal?.addEventListener('abort', () => { aborted++; stop(signal.reason) }))])
    }
    if (url.pathname === '/api/sent-pictures') await slow
    const reply = replies[url.pathname] ?? answer(url, body as string)
    if (reply === 'no answer') throw new TypeError('Failed to fetch')
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), { status: reply.status })
  })
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

const waits = () => { hold = new Promise((done) => { letGo = done }) }
const shows = (check: () => void) => until(async () => { await pass(1); check() })
const text = () => document.body.textContent
const sees = (words: string | RegExp) => shows(() => expect(text()).toMatch(words))
/** The place of one product, wherever it is. */
const place = (id: number) => document.querySelector<HTMLElement>(`[role=group][aria-label="ส่งรูปของ Sommut ${id} 10 mg"]`)
const button = (name: string, within: ParentNode | null = document) => [...within?.querySelectorAll('button') ?? []].find((each) => each.textContent === name)
async function push(name: string, within?: () => ParentNode | null) {
  await shows(() => expect(button(name, within?.())?.matches(':disabled, [aria-disabled=true]'), name).toBe(false))
  const found = button(name, within?.())!
  found.focus()
  await click(found)
}
async function pick(id: number, content = 'box') {
  await shows(() => expect(place(id)).not.toBeNull())
  const field = place(id)!.querySelector<HTMLInputElement>('input[type=file]')!
  Object.defineProperty(field, 'files', { value: [new File([content], 'made-up', { type: 'image/png' })], configurable: true })
  await act(async () => field.dispatchEvent(new Event('change', { bubbles: true })))
  await shows(() => expect(place(id)!.textContent).toMatch(/รูปที่เลือก ยังไม่ได้ส่ง|เปิดรูปนี้ไม่ได้/))
}
/** Of the first line of the receipt. */
const qty = () => find<HTMLInputElement>('section[data-line] input[inputmode=numeric]')
const at = (id: number) => () => place(id)
async function open(path: string, rights: Right[]) {
  history.replaceState(null, '', path)
  return mount(<Round><App rights={new Set(rights)} shopId={1} /></Round>)
}
async function openProduct(id: number, rights = helper) {
  const show = await open('/catalog/products', rights)
  await openRow(id)
  return show
}
async function openRow(id: number) {
  await shows(() => expect(document.querySelectorAll('tbody button').length).toBe(3))
  await click(document.querySelectorAll<HTMLElement>('tbody button')[id - 1]!)
  await sees('รูปสินค้า')
}
const openDraft = (rights = helper) => open('/stock/receive?draft=1', rights)

test('PRD-01/S101 from a product: the camera, a look at it, and one press that sends it with what the page showed', async () => {
  await openProduct(2)
  await sees('ช่วยถ่ายกล่องนี้แล้วส่งได้')
  expect([...place(2)!.querySelectorAll('input')].map((each) => each.getAttribute('capture'))).toEqual(['environment', null])
  await pick(2)
  expect(sent).toEqual([])
  await push('ส่งรูปนี้', at(2))
  await sees('รอคนกดรับ ยังไม่ขึ้นเป็นรูปสินค้า')
  expect(sent).toMatchObject([{ product: 2, version: '3', body: 'small' }])
  expect(sent[0]?.event).toMatch(/^[\da-f-]{36}$/)
})

test.each<[Right[], boolean]>([[['sell', 'receive-goods'], true], [['sell', 'count-stock'], true], [['sell'], false], [['edit-products', 'receive-goods', 'count-stock'], false]])('PRD-01/S101 with %s a product offers to send: %s', async (rights, may) => {
  if (rights.includes('edit-products')) replies['/api/products/1'] = refused(503, 'busy', 'ไม่ว่าง')
  await openProduct(1, rights)
  await act(settled)
  expect([!!place(1), asked.some((path) => path.startsWith('/api/sent-pictures'))]).toEqual([may, may])
})

test('PRD-01/S101 what cannot be opened is not sent, until another one is picked', async () => {
  await openProduct(1)
  await pick(1, 'broken')
  expect([button('ส่งรูปนี้'), text().includes('ถ่ายใหม่ หรือเลือกรูปอื่น')]).toEqual([undefined, true])
  await pick(1)
  expect([!!button('ส่งรูปนี้'), text().includes('ถ่ายใหม่ หรือเลือกรูปอื่น')]).toEqual([true, false])
})

test('PRD-01/S102 from the lines of a receipt, once for each product: the draft stays with all that was typed', async () => {
  await openDraft()
  await shows(() => expect(document.querySelectorAll('[role=group][aria-label^="ส่งรูปของ"]').length).toBe(3))
  await choose(qty(), '77')
  waits()
  for (const id of [1, 3]) { await pick(id); await push('ส่งรูปนี้', at(id)) }
  // While they are on their way.
  await choose(qty(), '78')
  expect([place(1)!.textContent, place(3)!.textContent].map((each) => each.includes('กำลังส่งรูป'))).toEqual([true, true])
  letGo()
  await shows(() => expect([1, 2, 3].map((id) => place(id)!.textContent.includes('รอคนกดรับ'))).toEqual([true, false, true]))
  expect([qty().value, location.search, sent.map(({ product }) => product), document.querySelector('[role=dialog]')]).toEqual(['78', '?draft=1', [1, 3], null])
  await until(async () => { await pass(50); expect(details.lines[0]?.qty).toBe(78) })
})

/** Of products 1 to 3 on the receipt, whether each is said to have no picture. */
const says = () => [1, 2, 3].map((id) => place(id)!.textContent.includes('ยังไม่มีรูป'))

test('PRD-01/S142 a receipt says at the button which product has no picture yet, until one was sent', async () => {
  await openDraft()
  await shows(() => expect(says()).toEqual([false, true, true]))
  await pick(2)
  expect(says()).toEqual([false, false, true])
  await push('ส่งรูปนี้', at(2))
  await shows(() => expect(place(2)!.textContent).toContain('รอคนกดรับ'))
  expect(says()).toEqual([false, false, true])
})

test('PRD-01/S146 a receipt shows no picture of a product that has one, as nobody may have looked at it since the name changed', async () => {
  await openDraft()
  await shows(() => expect(says()).toEqual([false, true, true]))
  await act(settled)
  expect([document.querySelectorAll('canvas').length, asked.filter((path) => path.startsWith('/api/files/'))]).toEqual([0, []])
})

test('PRD-01/S145 a receipt does not say that there is no picture yet of one that was taken, nor while nobody knows what became of what was sent', async () => {
  mine = [mineOf(2, 101, { outcome: 'taken', endedAt: '2026-12-28T04:00:00Z' })]
  let come!: () => void
  slow = new Promise((done) => { come = done })
  await openDraft()
  await shows(() => expect(place(2)).not.toBeNull())
  await act(settled)
  expect(says()).toEqual([false, false, false])
  come()
  await shows(() => expect(place(2)!.textContent).toContain('รับแล้ว'))
  expect(says()).toEqual([false, false, true])
})

test('PRD-01/S145 nor when that cannot be loaded', async () => {
  replies['/api/sent-pictures'] = refused(503, 'busy', 'ไม่ว่าง')
  await openDraft()
  await shows(() => expect(place(2)).not.toBeNull())
  await act(settled)
  expect(says()).toEqual([false, false, false])
})

test('PRD-01/S102 who may change products has no such button in a receipt', async () => {
  await openDraft([...helper, 'edit-products'])
  await sees('อีก Lot ของตัวนี้')
  expect(place(1)).toBeNull()
})

test('PRD-01/S103 it goes on after its product closed, and is only said to be on its way; a failure is said on the page, and goes again from there', async () => {
  await openProduct(1)
  waits()
  await pick(1)
  await push('ส่งรูปนี้', at(1))
  await push('ปิด')
  await sees('กำลังส่งรูปของ Sommut 1 10 mg')
  expect([text().includes('รอคนกดรับ'), dispatchEvent(new Event('beforeunload', { cancelable: true }))]).toEqual([false, false])
  replies[sendTo(1)] = 'no answer'
  letGo()
  await sees('รูปของ Sommut 1 10 mg: ไม่ทราบว่าส่งแล้วหรือยัง')
  expect(dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(true)
  // Not while somebody sells.
  await click(find('a[href="/sale"]'))
  await shows(() => expect(text()).not.toContain('รูปของ Sommut 1'))
  await click(find('a[href="/catalog/products"]'))
  replies = {}
  await push('ส่งอีกครั้ง')
  await shows(() => expect(text()).not.toMatch(/รูปของ Sommut 1/))
  expect([sent.length, new Set(sent.map(({ event }) => event)).size]).toEqual([2, 1])
})

test('PRD-01/S103 what comes back does not take the focus from another field', async () => {
  await openDraft()
  waits()
  await pick(2)
  await push('ส่งรูปนี้', at(2))
  find('section[data-line] input').focus()
  letGo()
  await shows(() => expect(place(2)!.textContent).toContain('รอคนกดรับ'))
  expect(document.activeElement).toBe(find('section[data-line] input'))
})

test('PRD-01/S103 with the lock of the screen nothing is sent any more, and the next person sees nothing of it', async () => {
  const show = await openProduct(1)
  waits()
  await pick(1)
  await push('ส่งรูปนี้', at(1))
  await show(null)
  expect(aborted).toBe(1)
  await show(<Round><App rights={new Set(helper)} shopId={1} /></Round>)
  await openRow(1)
  await act(settled)
  expect([sent.length, /กำลังส่ง|ยังไม่ได้ส่ง|รอคนกดรับ/.test(text())]).toEqual([1, false])
})

test.each([[[1, 2]], [[1, 3]]])('PRD-01/S104 products %s fail, twice: each picture goes again with its own number, and another picture has a new one', async (failing) => {
  await openDraft()
  replies[sendTo(failing[0]!)] = 'no answer'
  replies[sendTo(failing[1]!)] = refused(503, 'files_busy', 'มีคนส่งไฟล์พร้อมกัน')
  for (const id of [1, 2, 3]) { await pick(id); await push('ส่งรูปนี้', at(id)) }
  const said = (id: number) => place(id)!.querySelector('div[role=status]')?.textContent ?? ''
  await shows(() => expect(failing.map(said)).toEqual([expect.stringMatching(/^ไม่ทราบ: ไม่ทราบว่าส่งแล้วหรือยัง/), expect.stringContaining('เตือน: ยังไม่ได้ส่งรูป มีคนส่งไฟล์พร้อมกัน')]))
  expect(place(failing[0]!)!.textContent).not.toContain('ยังไม่ได้ส่ง')
  for (const id of failing) { await push('ส่งอีกครั้ง', at(id)); await shows(() => expect(said(id)).not.toBe('')) }
  replies = {}
  for (const id of failing) { await push('ส่งอีกครั้ง', at(id)); await shows(() => expect(place(id)!.textContent).toContain('รอคนกดรับ')) }
  const events = (id: number) => sent.filter(({ product }) => product === id).map(({ event }) => event)
  expect([1, 2, 3].map((id) => [events(id).length, new Set(events(id)).size])).toEqual([1, 2, 3].map((id) => [failing.includes(id) ? 3 : 1, 1]))
  expect(new Set(sent.map(({ event }) => event)).size).toBe(3)
  await pick(1)
  await push('ส่งรูปนี้', at(1))
  await shows(() => expect(new Set(events(1)).size).toBe(2))
})

test('PRD-01/S104 why it did not go is said, also after one that could not be opened', async () => {
  await openProduct(1)
  await pick(1)
  await pick(1, 'broken')
  replies[sendTo(1)] = refused(429, 'too_many_pictures', 'ส่งครบแล้ว')
  await push('ส่งรูปนี้', at(1))
  await sees('ยังไม่ได้ส่งรูป ส่งครบแล้ว')
  expect(text()).not.toContain('เปิดรูปนี้ไม่ได้')
})

test('PRD-01/S104 one that the server does not take goes only as another picture, and after too many it says when', async () => {
  await openProduct(1)
  replies[sendTo(1)] = refused(422, 'invalid', 'ข้อมูลไม่ถูกต้อง', { fields: [{ field: 'picture', message: 'รูปไม่ครบ' }] })
  await pick(1)
  await push('ส่งรูปนี้', at(1))
  await sees('ยังไม่ได้ส่งรูป รูปไม่ครบ')
  expect([button('ส่งอีกครั้ง'), !!button('เลือกรูปอื่น')]).toEqual([undefined, true])
  replies[sendTo(1)] = refused(429, 'too_many_pictures', 'ส่งครบแล้ว', { retryAfterSeconds: 7500 })
  await pick(1)
  await push('ส่งรูปนี้', at(1))
  await sees(/ส่งครบแล้ว.*ส่งอีกครั้งได้หลัง \d/)
})

test.each<[SentPicture['outcome'], string]>([['waiting', 'รอคนกดรับ'], ['taken', 'รับแล้ว'], ['declined', 'ไม่รับ'], ['replaced', 'มีรูปใหม่กว่าส่งมาแทนแล้ว']])('PRD-01/S105 loaded anew, who sent it still knows that it is %s, also after more than a page of others', async (outcome, words) => {
  const its = mineOf(2, 90, { outcome, endedAt: outcome === 'waiting' ? null : '2026-12-28T04:00:00Z' })
  mine = [mineOf(3, 92), mineOf(3, 91), its]
  for (const most of [50, 2]) {
    perPage = most
    const show = await openProduct(2)
    await shows(() => expect(place(2)!.textContent).toMatch(new RegExp(`รูปที่คุณส่ง 28.*: ${words}${outcome === 'waiting' ? '' : '.* · 28'}`)))
    await act(settled)
    // Never in place of the picture of the product, which it has none of.
    expect([text().includes('ยังไม่มีรูปสินค้า'), !!document.querySelector('[aria-label="รูปที่คุณส่ง รอคนกดรับ"]'), document.querySelector('[role=img][aria-label="Sommut 2 10 mg"]')]).toEqual([true, outcome === 'waiting', null])
    await show(null)
  }
})

test('PRD-01/S105 until the list comes again it does not say what became of the picture before', async () => {
  mine = [mineOf(1, 90, { outcome: 'declined', endedAt: '2026-12-28T04:00:00Z' })]
  await openProduct(1)
  await sees(/รูปที่คุณส่ง 28.*: ไม่รับ/)
  slow = new Promise((done) => { listComes = done })
  await pick(1)
  await push('ส่งรูปนี้', at(1))
  await sees('เซิร์ฟเวอร์ได้รับรูปที่คุณส่งแล้ว')
  expect(place(1)!.textContent).not.toContain('ไม่รับ')
  await act(async () => listComes())
  await sees('รอคนกดรับ')
})

test('PRD-01/S105 while another product sends, what is known of this one stays on the page', async () => {
  await openDraft()
  await pick(1)
  await push('ส่งรูปนี้', at(1))
  await shows(() => expect(place(1)!.textContent).toContain('รอคนกดรับ'))
  slow = new Promise((done) => { listComes = done })
  await pick(2)
  await push('ส่งรูปนี้', at(2))
  await shows(() => expect(place(2)!.textContent).toContain('เซิร์ฟเวอร์ได้รับรูปที่คุณส่งแล้ว'))
  expect(place(1)!.textContent).toContain('รอคนกดรับ')
  await act(async () => listComes())
  await shows(() => expect(place(2)!.textContent).toContain('รอคนกดรับ'))
})

test('PRD-01/S105 the picture of the product stays the one of before', async () => {
  await openProduct(1)
  await pick(1)
  await push('ส่งรูปนี้', at(1))
  await sees('รอคนกดรับ')
  const shown = asked.filter((path) => path.startsWith('/api/files/'))
  expect([shown[0], document.querySelectorAll('[role=img][aria-label="Sommut 1 10 mg"]').length, text().includes('รูปสินค้าตอนนี้')]).toEqual(['/api/files/product_picture/7', 1, true])
})

test('PRD-01/S105 what became of it does not load: nobody knows, and it can be asked again', async () => {
  replies['/api/sent-pictures'] = refused(503, 'database_unavailable', 'ไม่ว่าง')
  await openProduct(1)
  await sees('โหลดไม่ได้ว่ารูปที่คุณส่งรออยู่หรือรับแล้ว')
  await pick(1)
  await push('ส่งรูปนี้', at(1))
  await sees('เซิร์ฟเวอร์ได้รับรูปที่คุณส่งแล้ว แต่โหลดไม่ได้')
  replies = {}
  await push('ลองโหลดใหม่')
  await sees('รอคนกดรับ')
})

test('PRD-01/S106 the right went before the press: why, no button to send, and the draft goes on', async () => {
  await openDraft()
  replies[sendTo(1)] = refused(403, 'forbidden', 'คุณไม่มีสิทธิ์ทำรายการนี้')
  await pick(1)
  await push('ส่งรูปนี้', at(1))
  await sees('คุณไม่มีสิทธิ์ส่งรูปสินค้าแล้ว')
  expect([...place(1)!.querySelectorAll('button')].map((each) => each.textContent)).toEqual(['ไม่ใช้รูปนี้'])
  await push('ไม่ใช้รูปนี้', at(1))
  await shows(() => expect(text()).not.toContain('คุณไม่มีสิทธิ์ส่งรูปสินค้าแล้ว'))
  await choose(find<HTMLInputElement>('section[data-line] input'), '5')
  expect(find<HTMLInputElement>('section[data-line] input').value).toBe('5')
})
