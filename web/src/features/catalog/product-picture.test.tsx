// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act } from 'react'
import { beforeEach, expect, test, vi } from 'vitest'
import type { Product, ProductDetails } from '@/api/api.gen.schemas'
import { choose, click, find, mount, settled } from '@/ui/testing'
import { ProductsPage } from './products-page'

// The product and its pictures are made up. A file says in its text how large the picture is.
type Reply = { status: number; body?: unknown } | 'no answer'
let product: Product
let mayEdit: boolean
/** Instead of what the server would say to this path, until it is taken away. */
let replies: Record<string, Reply>
/** What somebody else does just before the server answers this path. */
let meanwhile: Record<string, () => void>
let sent: { path: string; type?: string; body: unknown }[]
/** What was sent waits for it. */
let hold: Promise<void> | undefined
/** So do the pictures that are asked for. */
let late: Promise<void> | undefined

const details: ProductDetails = { kind: 'drug', legalClass: 'dangerous', tradeName: 'Sommut', nameTh: null, genericName: null, strengthText: '10 mg', dosageForm: null, bottleMl: null, route: null, isKit: false, ingredientsKnown: 'unknown', ingredients: [], manufacturer: null, registrationNo: null, baseUnit: 'เม็ด' }
const api = '/api/products/1'
const [toChange, toRemove, toKeep] = [`${api}/picture/change`, `${api}/picture/remove`, `${api}/picture/keep`]
const refused = (status: number, code: string, message: string, rest = {}): Reply => ({ status, body: { code, message, ...rest } })
const otherPicture = refused(409, 'picture_changed', 'รูปสินค้าไม่ใช่รูปที่เห็นอยู่แล้ว')
const forbidden = refused(403, 'forbidden', 'คุณไม่มีสิทธิ์ทำรายการนี้')

function answer(path: string, body: unknown, version: number): Reply {
  if (path === '/api/products') return { status: 200, body: { products: [{ ...product.details, id: 1, storagePlace: null, canSell: true, cannotSellBecause: [], isChecked: true, pictureId: product.pictureId, pictureToCheck: product.pictureToCheck, version: product.version }] } }
  if (path === '/api/product-choices') return { status: 200, body: { dosageForms: [], routes: [], legalClasses: [], strengthUnits: [] } }
  if (path.startsWith('/api/files/')) return { status: 200, body: 'made up' }
  if (path === `${api}/units`) return { status: 200, body: { version: product.version, units: [{ id: 1, name: 'เม็ด', factor: 1, isBase: true, barcodes: [] }] } }
  if (path === toChange) {
    product = { ...product, pictureId: (product.pictureId ?? 7) + 1, pictureToCheck: version !== product.version }
    return { status: 200, body: { pictureId: product.pictureId, pictureToCheck: product.pictureToCheck } }
  }
  if (path === toRemove) product = { ...product, pictureId: null, pictureToCheck: false }
  else if (path === toKeep) product = { ...product, pictureToCheck: false }
  else if (body) product = { ...product, version: product.version + 1, details: (body as { details: ProductDetails }).details, pictureToCheck: product.pictureId !== null }
  else return mayEdit ? { status: 200, body: product } : forbidden
  return { status: 204 }
}

beforeEach(() => {
  product = { id: 1, version: 3, details, canSell: true, cannotSellBecause: [], needsPharmacist: false, checkedAt: '2026-12-24T07:05:00Z', checkedBy: 'สมมติ เภสัช', conditionText: null, classConflict: null, pictureId: 7, pictureToCheck: false, shop: { version: 1, storagePlace: null, reorderPoint: null, isQuick: false, suspendedBecause: null } }
  mayEdit = true
  replies = {}
  meanwhile = {}
  sent = []
  hold = undefined
  late = undefined
  vi.stubGlobal('createImageBitmap', async (blob: Blob) => {
    const text = await blob.text()
    if (text === 'broken') throw new Error('not a picture')
    const [width = 40, height = 30] = /^\d+x\d+$/.test(text) ? text.split('x').map(Number) : []
    return { width, height, close: () => {} }
  })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ({ fillRect: () => {}, drawImage: () => {} }) as unknown as GPUCanvasContext)
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, done, type) { done(new Blob([`${this.width}x${this.height}`], { type })) })
  vi.stubGlobal('fetch', async (url: string, { method, headers, body, signal }: RequestInit) => {
    const { pathname: path, searchParams } = new URL(url, 'http://shop.test')
    const typed: unknown = typeof body === 'string' ? JSON.parse(body) : body instanceof Blob ? await body.text() : undefined
    if (method === 'POST') {
      sent.push({ path: url, type: new Headers(headers).get('Content-Type') ?? undefined, body: typed })
      await Promise.race([hold, new Promise((_, stop) => signal?.addEventListener('abort', () => stop(signal.reason)))])
    }
    if (path.startsWith('/api/files/')) await late
    meanwhile[path]?.()
    const reply = replies[path] ?? answer(path, typed, Number(searchParams.get('version')))
    if (reply === 'no answer') throw new TypeError('Failed to fetch')
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), { status: reply.status })
  })
})

/** However slow this machine is. */
async function until(check: () => void) {
  for (const end = performance.now() + 20_000; ;) {
    try { return check() } catch (error) { if (performance.now() > end) throw error }
    await act(async () => { await new Promise((done) => setTimeout(done, 5)) })
  }
}
const sees = (words: string | RegExp) => until(() => expect(document.body.textContent).toMatch(words))
const pictures = () => [...document.querySelectorAll('[role=img]')].map((each) => each.getAttribute('aria-label'))
const button = (name: string) => [...document.querySelectorAll('button')].findLast((each) => each.textContent === name)
const push = async (name: string) => {
  await until(() => expect(button(name)?.matches(':disabled, [aria-disabled=true]'), name).toBe(false))
  const found = button(name)
  found?.focus()
  await click(found ?? document.body)
}
const fields = () => [...document.querySelectorAll<HTMLInputElement>('input[type=file]')]
async function pick(file: File, field = fields().at(-1)) {
  if (!field) throw new Error('no field for a file')
  Object.defineProperty(field, 'files', { value: [file], configurable: true })
  await act(async () => field.dispatchEvent(new Event('change', { bubbles: true })))
}
const picture = (content = '4000x3000', type = 'image/png') => new File([content], 'สมมติ', { type })
const [now, preview, none] = ['Sommut 10 mg', 'ตัวอย่างรูปที่เลือก ยังไม่ได้ส่ง', 'ยังไม่มีรูปสินค้า']
const [send, stop, remove, confirm, keep] = ['ส่งขึ้นเป็นรูปสินค้า', 'หยุดส่ง', 'เอารูปสินค้าออก', 'เอาออก', 'รูปยังตรง']
const warning = 'สินค้านี้ถูกแก้หลังเลือกรูปนี้'
const shows = (...all: string[]) => until(() => expect(pictures()).toEqual(all))

let client: QueryClient
/** Opens the details, and waits until all of them are there. */
async function open(isEditor = true) {
  client = new QueryClient()
  const page = (isAllowed: boolean) => <QueryClientProvider client={client}><ProductsPage title="รายการสินค้า" mayEdit={isAllowed} mayClassify={false} /></QueryClientProvider>
  const show = await mount(page(isEditor))
  await until(() => find('tbody button'))
  await click(find('tbody button'))
  await sees(isEditor && mayEdit ? 'แก้ข้อมูลสินค้า' : 'เห็นได้เฉพาะคนที่แก้ทะเบียนสินค้าได้')
  await until(() => expect(document.body.textContent).not.toMatch('กำลังโหลด'))
  /** Closes it, or what the page gets when the right goes. */
  return (isEditorNow?: boolean) => show(isEditorNow === undefined ? null : page(isEditorNow))
}
async function choosePicture() {
  await pick(picture())
  await shows(now, preview)
}

test('PRD-01/S63 a picture is made small and seen first, and goes with the picture that it replaces', async () => {
  product.pictureId = null
  await open()
  expect([document.body.textContent.includes(none), pictures()]).toEqual([true, []])
  const [camera, file] = fields()
  expect([camera?.getAttribute('capture'), file?.getAttribute('capture')]).toEqual(['environment', null])
  await pick(picture('3000x4000'), camera)
  await shows(preview)
  expect(sent).toEqual([])
  await push(send)
  await sees('เปลี่ยนรูปสินค้าแล้ว')
  expect(sent).toEqual([{ path: `${toChange}?replaces=0&version=3`, type: 'image/jpeg', body: '300x400' }])
  await shows(now)
})

test('PRD-01/S63 without the right there is the picture with the name of the product, or that there is none, and no button', async () => {
  const leave = await open(false)
  await shows(now)
  expect([fields(), button(remove)]).toEqual([[], undefined])
  await leave()
  product.pictureId = null
  await open(false)
  expect([document.body.textContent.includes(none), fields()]).toEqual([true, []])
})

test('PRD-01/S63 the right goes before the picture arrives: why, and the old picture without a button', async () => {
  await open()
  await choosePicture()
  replies[toChange] = forbidden
  mayEdit = false
  await push(send)
  await sees('รูปสินค้ายังไม่เปลี่ยน สิทธิ์แก้ทะเบียนสินค้าของคุณถูกถอนไปก่อน')
  await until(() => expect([pictures(), fields(), button(remove)]).toEqual([[now], [], undefined]))
})

test('PRD-01/S65 a picture that cannot be opened: why and what to do, nothing to send, until another one is picked', async () => {
  await open()
  await pick(picture('broken'))
  await until(() => expect(document.activeElement?.textContent).toMatch(/เปิดรูปนี้ไม่ได้.*ถ่ายใหม่/))
  expect([button(send), pictures(), sent]).toEqual([undefined, [now], []])
  await choosePicture()
  expect([!!button(send), document.querySelector('[role=alert]')]).toEqual([true, null])
})

test('PRD-01/S66 another picture came first: it is shown, and replaced only after another press', async () => {
  await open()
  await choosePicture()
  replies[toChange] = otherPicture
  meanwhile[toChange] = () => { product.pictureId = 20 }
  await push(send)
  await sees('รูปสินค้าเปลี่ยนไปก่อนแล้ว')
  await shows(now, preview)
  expect(sent.length).toBe(1)
  replies = {}
  meanwhile = {}
  await push(send)
  await sees('เปลี่ยนรูปสินค้าแล้ว')
  expect(sent.map(({ path }) => path)).toEqual([`${toChange}?replaces=7&version=3`, `${toChange}?replaces=20&version=3`])
})

test('PRD-01/S66 what is loaded while the picture waits to be sent does not count as seen', async () => {
  await open()
  await choosePicture()
  product = { ...product, pictureId: 20, version: 9, details: { ...details, tradeName: 'Sommut other' } }
  await act(async () => { await client.invalidateQueries() })
  await shows('Sommut other 10 mg', preview)
  replies[toChange] = otherPicture
  await push(send)
  await sees('รูปสินค้าเปลี่ยนไปก่อนแล้ว')
  expect(sent.map(({ path }) => path)).toEqual([`${toChange}?replaces=7&version=3`])
})

test('PRD-01/S66 no answer: nobody knows, and the picture is still there to send', async () => {
  await open()
  await choosePicture()
  replies[toChange] = 'no answer'
  await push(send)
  await sees(/ติดต่อเซิร์ฟเวอร์ไม่ได้.*ไม่ทราบว่าเปลี่ยนแล้วหรือยัง/)
  await shows(now, preview)
})

test('PRD-01/S66 it can be stopped, and after too many it says how long to wait', async () => {
  await open()
  await choosePicture()
  hold = new Promise(() => {})
  await push(send)
  await push(stop)
  await sees('หยุดส่งแล้ว')
  await shows(now, preview)
  hold = undefined
  replies[toChange] = refused(429, 'too_many_pictures', 'ส่งรูปสินค้าครบ 10,000 ครั้งใน 24 ชั่วโมงแล้ว', { retryAfterSeconds: 7500 })
  await push(send)
  await sees(/ครบ 10,000 ครั้ง.*อีก 2 ชั่วโมง 5 นาที/)
  expect(button(send)?.matches(':disabled, [aria-disabled=true]')).toBe(true)
})

test('PRD-01/S67 it asks before the picture goes, and does not take away one that came since', async () => {
  await open()
  await push(remove)
  await push('ไม่ทำ')
  expect(sent).toEqual([])
  replies[toRemove] = otherPicture
  meanwhile[toRemove] = () => { product.pictureId = 20 }
  await push(remove)
  await push(confirm)
  await sees('รูปสินค้าเปลี่ยนไปก่อนแล้ว')
  await shows(now)
  replies = {}
  meanwhile = {}
  await push(remove)
  await push(confirm)
  await sees('เอารูปสินค้าออกแล้ว')
  await sees(none)
  expect(sent.map(({ body }) => body)).toEqual([{ pictureId: 7 }, { pictureId: 20 }])
})

test('PRD-01/S68 after another name the page asks whether the picture is still right, until somebody who sees it says so', async () => {
  await open()
  expect(document.body.textContent).not.toMatch(warning)
  await push('แก้ข้อมูลสินค้า')
  await choose(find<HTMLInputElement>('form input'), 'Sommut new')
  await push('บันทึกสินค้า')
  await sees('ดูรูปสินค้าด้านบนว่ายังตรง')
  await sees(warning)
  await push(keep)
  await sees('บันทึกว่ารูปยังตรงแล้ว')
  await until(() => expect(document.body.textContent).not.toMatch(warning))
  expect(sent.at(-1)).toMatchObject({ path: toKeep, body: { pictureId: 7, version: 4 } })
})

test('PRD-01/S68 nobody says that a picture is right before it is there, or when it does not open', async () => {
  product.pictureToCheck = true
  let arrive: (() => void) | undefined
  late = new Promise((ready) => { arrive = ready })
  replies['/api/files/product_picture/7'] = refused(503, 'files_busy', 'มีคนเปิดหรือส่งไฟล์พร้อมกัน')
  await mount(<QueryClientProvider client={new QueryClient()}><ProductsPage title="รายการสินค้า" mayEdit mayClassify={false} /></QueryClientProvider>)
  await until(() => find('tbody button'))
  await click(find('tbody button'))
  await sees(warning)
  expect([button(keep)?.matches(':disabled'), document.body.textContent.includes('กำลังโหลดรูป')]).toEqual([true, true])
  arrive?.()
  await sees('มีรูปสินค้าแล้ว แต่เปิดรูปไม่ได้')
  expect(button(keep)?.matches(':disabled')).toBe(true)
  replies = {}
  await push('โหลดใหม่')
  await push(keep)
  await until(() => expect(document.body.textContent).not.toMatch(warning))
})

test.each<[string, Reply, () => void]>([
  ['the picture', otherPicture, () => { product.pictureId = 20 }],
  ['the product', refused(409, 'changed', 'มีคนแก้ข้อมูลนี้ไปก่อน'), () => { product.version = 9 }],
])('PRD-01/S68 somebody changed %s first: nothing is saved, and it still asks about what is there now', async (_, reply, does) => {
  product.pictureToCheck = true
  await open()
  replies[toKeep] = reply
  meanwhile[toKeep] = does
  await push(keep)
  await sees(/ยังไม่ได้บันทึก.*ด้านบนคือค่าตอนนี้/)
  await sees(warning)
  replies = {}
  meanwhile = {}
  await push(keep)
  await until(() => expect(document.body.textContent).not.toMatch(warning))
  expect(sent.at(-1)?.body).toEqual({ pictureId: product.pictureId, version: product.version })
})

test('PRD-01/S68 another picture ends the question too', async () => {
  product.pictureToCheck = true
  await open()
  await choosePicture()
  await push(send)
  await sees('เปลี่ยนรูปสินค้าแล้ว')
  await until(() => expect(document.body.textContent).not.toMatch(warning))
  await shows(now)
})

test('PRD-01/S68 somebody saved another strength while the picture waited: it goes with what was seen, and the page asks about what is there now', async () => {
  await open()
  await choosePicture()
  product = { ...product, version: 9, details: { ...details, strengthText: '20 mg' } }
  await act(async () => { await client.invalidateQueries() })
  await shows('Sommut 20 mg', preview)
  await push(send)
  await sees(warning)
  // Only a person says that it fits.
  expect(sent.map(({ path }) => path)).toEqual([`${toChange}?replaces=7&version=3`])
  await push(keep)
  await until(() => expect(document.body.textContent).not.toMatch(warning))
  expect(sent.at(-1)?.body).toEqual({ pictureId: 8, version: 9 })
})

test('PRD-01/S68 nobody loaded the other strength yet: after sending, the page shows it and asks', async () => {
  await open()
  await choosePicture()
  product = { ...product, version: 9, details: { ...details, strengthText: '20 mg' } }
  await push(send)
  await shows('Sommut 20 mg')
  await sees(/สินค้านี้ถูกแก้หลังเลือกรูปนี้.*ตอนนี้คือ Sommut 20 mg/)
})

test('PRD-01/S69 what was said of the picture that was sent goes when the page asks about it, and stays away', async () => {
  const words = 'เปลี่ยนรูปสินค้าแล้ว'
  await open()
  await choosePicture()
  await push(send)
  await sees(words)
  // Somebody saves another strength after that.
  product = { ...product, version: 9, pictureToCheck: true, details: { ...details, strengthText: '20 mg' } }
  await act(async () => { await client.invalidateQueries() })
  await sees(warning)
  expect(document.body.textContent).not.toMatch(words)
  await push(keep)
  await sees('บันทึกว่ารูปยังตรงแล้ว')
  await until(() => expect(document.body.textContent).not.toMatch(warning))
  expect(document.body.textContent).not.toMatch(words)
})

test('PRD-01/S69 the question that comes with the answer gets the focus', async () => {
  await open()
  await choosePicture()
  product = { ...product, version: 9 }
  await push(send)
  await until(() => expect(document.activeElement?.textContent).toMatch(warning))
  expect(document.body.textContent).not.toMatch('เปลี่ยนรูปสินค้าแล้ว')
})

const field = () => [...document.querySelectorAll('input')].find((each) => each.value === 'Sommut')
test.each([['it was done', undefined, 'เปลี่ยนรูปสินค้าแล้ว'], ['it was refused', otherPicture, 'รูปสินค้าเปลี่ยนไปก่อนแล้ว']])('PRD-01/S74 whoever types in a form by the time that %s stays there', async (_, reply, words) => {
  await open()
  await choosePicture()
  let go: (() => void) | undefined
  hold = new Promise((ready) => { go = ready })
  if (reply) replies[toChange] = reply
  await push(send)
  await push('แก้ข้อมูลสินค้า')
  await until(() => expect(field()).toBeDefined())
  field()?.focus()
  go?.()
  await sees(words)
  await act(settled)
  expect([field() === document.activeElement, document.querySelectorAll('[role=dialog]').length]).toEqual([true, 2])
})

test('PRD-01/S75 a picture that came and cannot be drawn is not seen', async () => {
  product.pictureToCheck = true
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  await open()
  await sees('เปิดรูปไม่ได้')
  expect([pictures(), button(keep)?.matches(':disabled')]).toEqual([[], true])
})

const nobody: Reply = { status: 200, body: { products: [] } }
const loadAgain = () => act(async () => { await client.invalidateQueries() })

test('PRD-01/S76 the right goes after a picture was put on a product that is not in the list: the last one that was loaded', async () => {
  product.pictureId = null
  await open()
  replies['/api/products'] = nobody
  await pick(picture())
  await push(send)
  await shows(now)
  mayEdit = false
  await loadAgain()
  await until(() => expect(button('แก้ข้อมูลสินค้า')).toBeUndefined())
  expect([pictures(), document.body.textContent.includes(none)]).toEqual([[now], false])
})

test('PRD-01/S76 nothing was ever loaded and the list does not have it: nobody knows', async () => {
  product.pictureId = null
  await open(false)
  await sees(none)
  replies['/api/products'] = nobody
  await loadAgain()
  await sees('ไม่ทราบว่ามีรูปสินค้าหรือไม่')
  expect(document.body.textContent).not.toMatch(none)
})

test('PRD-01/S77 who may not edit hears that the picture may be old, without a button', async () => {
  const mayBeOld = 'รูปนี้อาจไม่ตรง ยังไม่มีคนดูหลังแก้ชื่อหรือความแรง'
  const looked = await open(false)
  await shows(now)
  expect(document.body.textContent).not.toMatch(/รูปนี้อาจไม่ตรง|ไม่ทราบว่ามีคนดู/)
  await looked()
  product.pictureToCheck = true
  const leave = await open(false)
  await sees(mayBeOld)
  expect([pictures(), button(keep)]).toEqual([[now], undefined])
  await leave()
  // Nobody could load the list again.
  product.pictureToCheck = false
  const left = await open(false)
  replies['/api/products'] = refused(500, 'broken', 'ลองใหม่')
  await loadAgain()
  await sees('ไม่ทราบว่ามีคนดูรูปนี้หลังแก้ชื่อหรือความแรงแล้วหรือยัง')
  expect(pictures()).toEqual([now])
  await left()
})

test('PRD-01/S77 the product changed after the list was loaded, and then the right went: what was known stays', async () => {
  const mayBeOld = 'รูปนี้อาจไม่ตรง ยังไม่มีคนดูหลังแก้ชื่อหรือความแรง'
  replies['/api/products'] = answer('/api/products', undefined, 0) // as the list was, whenever it is asked
  product = { ...product, version: 4, pictureToCheck: true, details: { ...details, strengthText: '20 mg' } }
  const page = await open()
  await sees(warning)
  await page(false)
  await sees(mayBeOld)
  expect([pictures(), button(keep), document.body.textContent.includes('10 mg')]).toEqual([['Sommut 20 mg'], undefined, true]) // in the list behind it
  mayEdit = false
  await loadAgain()
  await sees(mayBeOld)
  expect([pictures(), button(keep)]).toEqual([['Sommut 20 mg'], undefined])
})

test('PRD-01/S77 of the same version, the one that was loaded last says whether somebody looked', async () => {
  product.pictureToCheck = true
  const page = await open()
  await sees(warning)
  product.pictureToCheck = false
  mayEdit = false
  await page(false)
  await loadAgain()
  await until(() => expect(document.body.textContent).not.toMatch('รูปนี้อาจไม่ตรง'))
  expect(pictures()).toEqual([now])
  replies['/api/products'] = refused(500, 'broken', 'ลองใหม่') // what the list said last is still newer
  await loadAgain()
  await sees('ไม่ทราบว่ามีคนดูรูปนี้')
  expect(document.body.textContent).not.toMatch('รูปนี้อาจไม่ตรง')
})
