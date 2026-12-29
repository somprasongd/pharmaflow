// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act } from 'react'
import { beforeEach, expect, test, vi } from 'vitest'
import type { CannotSell, Product, ProductDetails, ProductInShop } from '@/api/api.gen.schemas'
import { choose, click, find, mount, press, until } from '@/ui/testing'
import { ProductsPage } from './products-page'
import { kinds } from './words'

// Every product here is made up.
type Reply = { status: number; body?: unknown } | 'no answer'
let products: Product[]
/** Instead of what the server would say to this path, once each. */
let replies: Record<string, Reply[]>
/** Answers that wait, by the word that was searched. */
let late: Record<string, Promise<void>>
let hold: Promise<void> | undefined
let asked: string[]
let sent: { path: string; body: Record<string, unknown> }[]
/** What another device does just before the server answers a save. */
let meanwhile: (() => void) | undefined
let pageSize: number

const refused = (status: number, code: string, message: string, rest = {}): Reply => ({ status, body: { code, message, ...rest } })
const changed = refused(409, 'changed', 'มีคนแก้ข้อมูลนี้ไปก่อน โหลดใหม่แล้วแก้อีกครั้ง')
const forbidden = refused(403, 'forbidden', 'คุณไม่มีสิทธิ์ทำรายการนี้')
const inShop = (rest: Partial<ProductInShop> = {}): ProductInShop => ({ version: 1, storagePlace: null, reorderPoint: null, isQuick: false, suspendedBecause: null, ...rest })
function made(id: number, rest: Partial<Product> = {}, details: Partial<ProductDetails> = {}): Product {
  return {
    id, version: 1, canSell: true, cannotSellBecause: [], needsPharmacist: false, checkedAt: '2026-12-24T07:05:00Z', checkedBy: 'สมมติ เภสัช', conditionText: null, classConflict: null, pictureId: null, pictureToCheck: false, shop: inShop(), ...rest,
    details: { kind: 'drug', legalClass: 'dangerous', tradeName: `Sommut ${id}`, nameTh: null, genericName: null, strengthText: null, dosageForm: null, bottleMl: null, route: null, isKit: false, ingredientsKnown: 'unknown', ingredients: [], manufacturer: null, registrationNo: null, baseUnit: 'เม็ด', ...details },
  }
}
const rowOf = ({ id, details: { tradeName, nameTh, genericName, strengthText, kind, legalClass, baseUnit }, shop, canSell, cannotSellBecause, checkedAt }: Product) =>
  ({ id, tradeName, nameTh, genericName, strengthText, kind, legalClass, baseUnit, storagePlace: shop?.storagePlace ?? null, canSell, cannotSellBecause, isChecked: checkedAt !== null, price: { hasPrice: true, startsAt: null } })

function answer(url: URL, body?: Record<string, unknown>): Reply {
  const [, id, what] = /^\/api\/products\/(\d+)\/?(\w*)$/.exec(url.pathname) ?? []
  const product = products.find((each) => `${each.id}` === id)
  if (!product) {
    const after = Number(url.searchParams.get('page') ?? 0)
    const some = products.filter((each) => each.details.tradeName.includes(url.searchParams.get('q') ?? '') && (!url.searchParams.get('status') || !each.shop) && (!url.searchParams.get('unchecked') || !each.checkedAt))
    const rest = some.filter((each) => each.id > after)
    return { status: 200, body: { products: rest.slice(0, pageSize).map(rowOf), ...(rest.length > pageSize && { next: `${rest[pageSize - 1]?.id}` }) } }
  }
  if (!body) return { status: 200, body: product }
  const { version, storagePlace, reorderPoint, isQuick, suspend, reason } = body as { version: number; storagePlace: string; reorderPoint: number; isQuick?: boolean; suspend: boolean; reason: string }
  if (version !== (product.shop?.version ?? 0)) return changed
  const old = product.shop ?? inShop()
  product.shop = { ...old, version: version + 1, ...(what === 'shop' ? { storagePlace, reorderPoint, isQuick: isQuick ?? old.isQuick } : { suspendedBecause: suspend ? reason : null }) }
  product.cannotSellBecause = [...product.cannotSellBecause.filter((code) => code !== 'suspended' && code !== 'not_in_shop'), ...(product.shop.suspendedBecause ? ['suspended' as const] : [])]
  product.canSell = product.cannotSellBecause.length === 0
  return { status: 204 }
}

beforeEach(() => {
  products = [made(1)]
  replies = {}
  late = {}
  hold = undefined
  asked = []
  sent = []
  meanwhile = undefined
  pageSize = 50
  vi.stubGlobal('fetch', async (path: string, { method, body, signal }: RequestInit) => {
    const url = new URL(path, 'http://shop.test')
    const typed = typeof body === 'string' ? JSON.parse(body) as Record<string, unknown> : undefined
    if (method === 'POST') sent.push({ path, body: typed ?? {} })
    else asked.push(path)
    if (method === 'POST') await hold
    if (typed) meanwhile?.()
    const reply = replies[url.pathname]?.shift() ?? answer(url, typed)
    const text = reply === 'no answer' || reply.body === undefined ? null : JSON.stringify(reply.body)
    if (method !== 'POST') await late[url.searchParams.get('q') ?? '']
    if (signal?.aborted) throw signal.reason
    if (reply === 'no answer') throw new TypeError('Failed to fetch')
    return new Response(text, { status: reply.status })
  })
})

const settle = (time = 30) => act(async () => { await new Promise((done) => setTimeout(done, time)) })
/** The first act ends with the question, the second with the answer. */
const afterPause = async () => { await settle(300); await settle() }
async function open(mayEdit = true) {
  const client = new QueryClient()
  const page = (may: boolean) => <QueryClientProvider client={client}><ProductsPage title="รายการสินค้า" mayEdit={may} mayClassify={false} /></QueryClientProvider>
  const show = await mount(page(mayEdit))
  await settle()
  return { client, show: async (may: boolean) => { await show(page(may)); await settle() }, leave: () => show(null) }
}
const text = () => document.body.textContent
const dialog = () => [...document.querySelectorAll('[role=dialog]')].at(-1)
const buttons = (within: ParentNode = document) => [...within.querySelectorAll('button')].map((each) => each.textContent || each.getAttribute('aria-label') || '')
function button(name: string) {
  const found = [...document.querySelectorAll('button')].findLast((each) => each.textContent === name)
  if (!found) throw new Error(`no button ${name} in ${buttons().join()}`)
  return found
}
const push = async (name: string) => { button(name).focus(); await click(button(name)); await settle() }
const row = (name: string) => [...document.querySelectorAll<HTMLElement>('tbody button')].find((each) => each.textContent.startsWith(name))
const openProduct = async (name = 'Sommut 1') => { row(name)?.focus(); await click(row(name) ?? document.body); await settle() }
/** The names. PRD-01/S44 looks at what is said of a strength that is not known. */
const rows = () => [...document.querySelectorAll('tbody tr')].map((each) => each.querySelector('button')?.textContent?.replace(' ความแรงไม่ทราบ', ''))
const field = (label: string) => {
  const own = [...document.querySelectorAll('label')].find((each) => each.textContent.startsWith(label))
  return find<HTMLInputElement>(`[id="${own?.htmlFor}"]`)
}
const search = () => field('ค้นด้วย')
const facts = () => Object.fromEntries([...document.querySelectorAll('[role=dialog] dt')].map((each) => [each.textContent, each.nextElementSibling?.textContent]))
const searches = () => asked.filter((path) => !/products\/\d/.test(path)).map((path) => new URL(path, 'http://shop.test').searchParams.toString())
const cannotCheck = 'ตรวจยาตีกันจากข้อมูลนี้ไม่ได้'
const [edit, suspend, resume, begin, look] = ['แก้ข้อมูลของสาขานี้', 'ระงับขาย', 'เลิกระงับขาย', 'เปิดขายในสาขานี้', 'โหลดค่าตอนนี้']

test('PRD-01/S17 one search after a pause, and a late answer does not come over a newer one', async () => {
  products = [made(1, {}, { tradeName: 'Alpha made up' }), made(2, {}, { tradeName: 'Beta made up' })]
  await open()
  let release: (() => void) | undefined
  late.Alpha = new Promise((done) => { release = done })
  await choose(search(), 'Al')
  await choose(search(), 'Alpha')
  await afterPause()
  expect(searches()).toEqual(['', 'q=Alpha'])
  expect(text()).toContain('กำลังค้นหา')
  await choose(search(), 'Beta')
  await afterPause()
  expect(rows()).toEqual(['Beta made up'])
  release?.()
  await settle()
  expect(rows()).toEqual(['Beta made up'])

  replies['/api/products'] = [refused(422, 'invalid', 'ข้อมูลยังไม่ถูกต้อง', { fields: [{ field: 'q', message: 'ค้นได้ครั้งละไม่เกิน 10 คำ' }] })]
  await choose(search(), 'many words')
  await afterPause()
  expect([search().getAttribute('aria-invalid'), text().includes('ค้นได้ครั้งละไม่เกิน 10 คำ')]).toEqual(['true', true])
})

test('PRD-01/S42 the search says that it also takes a strength', async () => {
  await open()
  expect(search().labels?.[0]?.textContent).toContain('ความแรง')
})

test.each([null, ...kinds.map(([kind]) => kind)])('PRD-01/S44 a product of the kind %s whose strength is not known says so', async (kind) => {
  products = [made(1, {}, { kind, legalClass: null }), made(2, {}, { kind, legalClass: null, strengthText: '5 mg' })]
  await open()
  expect(text()).toContain('Sommut 1 ความแรงไม่ทราบ')
  expect(text()).toContain('Sommut 2 5 mg')
})

test('PRD-01/S18 filters ask the server, and more pages come after what is there', async () => {
  products = [made(1), made(2), made(3)]
  pageSize = 2
  await open()
  expect([rows(), text().includes('ยังมีอีก')]).toEqual([['Sommut 1', 'Sommut 2'], true])
  replies['/api/products'] = ['no answer']
  await push('ดูเพิ่ม')
  expect([rows().length, text().includes('ที่เห็นอยู่ยังไม่ครบ')]).toEqual([2, true])
  await push('ลองใหม่')
  expect(rows()).toEqual(['Sommut 1', 'Sommut 2', 'Sommut 3'])
  expect(searches()).toEqual(['', 'page=2', 'page=2'])
  // The button is gone, and the keyboard is not lost.
  expect(document.activeElement?.textContent).toBe('แสดง 3 รายการ ครบแล้ว')
  await choose(field('ชนิด'), 'herbal')
  await choose(field('สถานะ'), 'suspended')
  await settle()
  expect(searches().at(-1)).toBe('kind=herbal&status=suspended')
})

test('PRD-01/S19 what cannot be sold says so with every reason, also one that this page does not know', async () => {
  const cannot = (id: number, ...cannotSellBecause: string[]) => made(id, { canSell: false, cannotSellBecause: cannotSellBecause as CannotSell[] })
  products = [made(1), cannot(2, 'kind_unknown'), cannot(3, 'legal_class_unknown', 'not_confirmed'), cannot(4, 'named_like_drug'), cannot(5, 'suspended'), cannot(6, 'not_in_shop'), cannot(7, 'something_new'), cannot(8), { ...cannot(9, 'suspended'), canSell: true }]
  await open()
  const said = [...document.querySelectorAll('tbody tr')].map((each) => each.lastElementChild?.lastElementChild?.textContent)
  expect(said).toEqual([
    'ขายได้', 'ขายไม่ได้ยังไม่ระบุว่าเป็นยาหรือสินค้าชนิดใด', 'ขายไม่ได้ยังไม่ระบุประเภทยาตามกฎหมายรอเภสัชกรยืนยัน', 'ขายไม่ได้ชื่อหรือเลขทะเบียนตรงกับยา ต้องให้เภสัชกรยืนยัน',
    'ขายไม่ได้ระงับขายในสาขานี้', 'ขายไม่ได้สาขานี้ยังไม่ได้เปิดขาย', 'ขายไม่ได้มีเหตุผลที่หน้านี้ไม่รู้จัก', 'ขายไม่ได้ไม่ทราบเหตุผล', 'ขายไม่ได้ระงับขายในสาขานี้',
  ])
})

const unchecked = { checkedAt: null, checkedBy: null }

test('PRD-01/S34 what no pharmacist checked says so, apart from whether it can be sold', async () => {
  products = [made(1), made(2, unchecked), made(3, { ...unchecked, needsPharmacist: true, canSell: false, cannotSellBecause: ['not_confirmed'] })]
  await open()
  const said = [...document.querySelectorAll('tbody tr')].map((each) => each.lastElementChild?.lastElementChild)
  expect(said.map((each) => each?.textContent)).toEqual(['ขายได้', 'ขายได้ยังไม่ตรวจ', 'ขายไม่ได้รอเภสัชกรยืนยันยังไม่ตรวจ'])
  await openProduct('Sommut 2')
  expect([dialog()?.textContent.includes('ขายได้ยังไม่ตรวจ'), facts()['การยืนยันของเภสัชกร']]).toEqual([true, 'ยังไม่ยืนยัน แต่ไม่กั้นการขาย'])
  expect(text()).not.toMatch(/ปลอดภัย|ถูกต้อง/)
  // What may be old says neither.
  replies['/api/products/2/shop'] = ['no answer']
  await push(edit)
  await push('บันทึก')
  expect([text().includes('ไม่ทราบว่าตอนนี้ขายได้หรือไม่'), dialog()?.textContent.includes('ยังไม่ตรวจ')]).toEqual([true, false])
})

test('PRD-01/S34 the condition of the registration is shown only when there is one', async () => {
  products = [made(1), made(2, { conditionText: 'เงื่อนไขสมมติ' })]
  await open()
  await openProduct()
  expect(text()).not.toContain('เงื่อนไขของทะเบียน')
  await push('ปิด')
  await openProduct('Sommut 2')
  expect(dialog()?.textContent).toContain('เงื่อนไขของทะเบียน ดูให้แน่ว่าร้านนี้ขายได้เงื่อนไขสมมติ')
})

test('PRD-01/S35 only what is not checked is asked of the server with the other filters, and stays in its order', async () => {
  products = [made(3, unchecked), made(1), made(2, unchecked)]
  await open()
  await choose(field('ชนิด'), 'drug')
  await click(find('label input'))
  await settle()
  expect([searches().at(-1), rows()]).toEqual(['kind=drug&unchecked=true', ['Sommut 3', 'Sommut 2']])
  await click(find('label input'))
  await settle()
  expect([searches().filter((each) => each === 'kind=drug').length > 0, rows().length]).toEqual([true, 3])
})

/** The list has these the next time that it is asked: the product, and the number of its picture. */
const nextList = (...some: [number, number | null][]) => { replies['/api/products'] = [{ status: 200, body: { products: some.map(([id, pictureId]) => ({ ...rowOf(made(id)), pictureId })) } }] }
const showsRows = (...all: [string, number | undefined][]) => until(() => expect([...document.querySelectorAll('tbody tr')].map((each) => [each.querySelector('button')?.textContent?.slice(0, 8), each.querySelector('canvas')?.width])).toEqual(all))
test('PRD-01/S70 every row has the picture of its own product, also after a filter and after another picture came', async () => {
  vi.stubGlobal('IntersectionObserver', class {
    seen: (entries: { isIntersecting: boolean }[]) => void
    constructor(seen: (entries: { isIntersecting: boolean }[]) => void) { this.seen = seen }
    observe() { this.seen([{ isIntersecting: true }]) }
    disconnect() {}
  })
  // As wide as its number says.
  vi.stubGlobal('createImageBitmap', async (blob: Blob) => ({ width: Number(await blob.text()), height: 10, close: () => {} }))
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ({ fillRect: () => {}, drawImage: () => {} }) as unknown as GPUCanvasContext)
  for (const id of [1, 3, 4]) replies[`/api/files/product_picture/${id}`] = [{ status: 200, body: id }]
  // Each number is also the one of another product.
  nextList([1, 3], [2, null], [3, 1])
  const { client } = await open()
  await showsRows(['Sommut 1', 3], ['Sommut 2', undefined], ['Sommut 3', 1])
  nextList([3, 1], [1, 3])
  await choose(field('ชนิด'), 'drug')
  await showsRows(['Sommut 3', 1], ['Sommut 1', 3])
  nextList([3, 4], [1, 3])
  await act(async () => { await client.invalidateQueries({ queryKey: ['/api/products'] }) })
  await showsRows(['Sommut 3', 4], ['Sommut 1', 3])
  expect(asked.filter((path) => path.startsWith('/api/files/')).toSorted()).toEqual([1, 3, 4].map((id) => `/api/files/product_picture/${id}`))
})

const boxes = () => [...document.querySelectorAll<HTMLInputElement>('label input[type=checkbox]')]
test('PRD-01/S73 only what has no picture is asked with the other filters and stands in the address, and nothing found is not an empty shop', async () => {
  products = []
  let address = ''
  const page = () => <QueryClientProvider client={client}><ProductsPage title="รายการสินค้า" mayEdit mayClassify={false} search={address} onSearch={(next) => { address = next }} /></QueryClientProvider>
  const client = new QueryClient()
  const show = await mount(page())
  for (const index of [0, 1]) {
    await click(boxes()[index] ?? document.body)
    await show(page())
  }
  await settle()
  expect([address, searches().at(-1), boxes().map((each) => each.checked)]).toEqual(['?unchecked=true&noPicture=true', 'unchecked=true&noPicture=true', [true, true, false, false]])
  expect(text()).toMatch('ไม่พบสินค้าที่ตรงกับคำค้นหรือตัวกรอง')
})

test('LBL-03/S21 the link of the pending work opens only those products, and the box shows all of them again', async () => {
  products = []
  let address = '?ids=3&ids=12&ids=x&ids=-1'
  const page = () => <QueryClientProvider client={client}><ProductsPage title="รายการสินค้า" mayEdit mayClassify={false} search={address} onSearch={(next) => { address = next }} /></QueryClientProvider>
  const client = new QueryClient()
  const show = await mount(page())
  await settle()
  expect([searches().at(-1), text().includes('เฉพาะ 2 รายการที่มาจากงานค้าง'), text().includes('ไม่พบสินค้าที่ตรงกับคำค้นหรือตัวกรอง')]).toEqual(['ids=3&ids=12', true, true])
  await click(boxes().find((each) => each.checked) ?? document.body)
  await show(page())
  await settle()
  expect([address, searches().at(-1), boxes().some((each) => each.checked)]).toEqual(['', '', false])
})

test('POS-03/S9 the link of the pending work opens only what a till added, and the box takes that off again', async () => {
  products = []
  let address = '?fromTill=true'
  const page = () => <QueryClientProvider client={client}><ProductsPage title="รายการสินค้า" mayEdit mayClassify={false} search={address} onSearch={(next) => { address = next }} /></QueryClientProvider>
  const client = new QueryClient()
  const show = await mount(page())
  await settle()
  expect([searches().at(-1), boxes().map((each) => each.checked)]).toEqual(['fromTill=true', [false, false, false, true]])
  expect(text()).toMatch('ไม่พบสินค้าที่ตรงกับคำค้นหรือตัวกรอง')
  await click(boxes()[3] ?? document.body)
  await show(page())
  await settle()
  expect([address, searches().at(-1)]).toEqual(['', ''])
})

test('POS-03/S11 the details say that a till added it, when, and whom the till names, and nothing of that for others', async () => {
  products = [
    made(1, { fromTill: { saidAt: '2026-12-30T17:05:00Z', saidBy: 'สมมติ ผู้ช่วย' } }),
    made(2, { fromTill: { saidAt: null, saidBy: null } }),
    made(3),
  ]
  await open()
  const seen: (string | undefined)[] = []
  for (const { details: { tradeName } } of products) {
    await openProduct(tradeName)
    seen.push(facts()['เพิ่มจากหน้าขาย'])
  }
  expect(seen).toEqual(['เมื่อ 31 ธ.ค. 2569 00:05 · เครื่องบอกว่าคนเพิ่มคือ สมมติ ผู้ช่วย', 'เมื่อ ไม่ทราบ · เครื่องบอกว่าคนเพิ่มคือ ไม่ทราบ', undefined])
})

test('PRD-01/S20 the details say what is not known, and when ingredients cannot be checked', async () => {
  const one = { code: 'ING-00000', name: 'Made-up substance', strength: '125', strengthUnit: 'mg', perAmount: '5', perUnit: 'mL' }
  products = [
    made(1, { checkedAt: null, needsPharmacist: true }, { legalClass: null }),
    made(2, {}, { ingredientsKnown: 'complete', ingredients: [one], manufacturer: 'โรงงานสมมติ' }),
    made(3, {}, { ingredientsKnown: 'partial', ingredients: [{ ...one, strength: null }] }),
    made(4, {}, { ingredientsKnown: 'complete', ingredients: [one, { ...one, code: null, name: 'Another made up' }] }),
    made(5, {}, { kind: 'household', legalClass: null, ingredientsKnown: 'none' }),
  ]
  await open()
  const seen: Record<string, [boolean, string]> = {}
  for (const { details: { tradeName } } of products) {
    await openProduct(tradeName)
    seen[tradeName] = [text().includes(cannotCheck), facts()['ประเภทตามกฎหมาย'] ?? '']
    if (tradeName === 'Sommut 1') expect(facts()).toMatchObject({ ชื่อไทย: 'ไม่ทราบ', ชื่อสามัญ: 'ไม่ทราบ', ผู้ผลิต: 'ไม่ทราบ', เลขทะเบียน: 'ไม่ทราบ', ที่เก็บ: 'ไม่ทราบ', จุดสั่งซื้อ: 'ไม่ทราบ', การยืนยันของเภสัชกร: 'ยังไม่ยืนยัน ต้องให้เภสัชกรดู' })
    if (tradeName === 'Sommut 2') expect([facts()['ผู้ผลิต'], facts()['การยืนยันของเภสัชกร'], text().includes('Made-up substance · 125 mg ต่อ 5 mL')]).toEqual(['โรงงานสมมติ', 'ยืนยันเมื่อ 24 ธ.ค. 2569 14:05 โดย สมมติ เภสัช', true])
    if (tradeName === 'Sommut 3') expect(text()).toContain('ความแรงไม่ทราบ')
    expect(text()).not.toContain('ปลอดภัย')
    await push('ปิด')
  }
  expect(seen).toEqual({ 'Sommut 1': [true, 'ไม่ทราบ'], 'Sommut 2': [false, 'ยาอันตราย'], 'Sommut 3': [true, 'ยาอันตราย'], 'Sommut 4': [true, 'ยาอันตราย'], 'Sommut 5': [false, 'ไม่ใช่ยา'] })
})

test('PRD-01/S21 without the right there is what the list says and no button to change it, also when the right goes meanwhile', async () => {
  const { leave } = await open(false)
  await openProduct()
  expect([buttons(dialog()), asked.some((path) => /products\/1/.test(path))]).toEqual([['ปิด', 'ปิด'], false])
  expect(facts()).toMatchObject({ ชื่ออังกฤษ: 'Sommut 1', ผู้ผลิต: 'เห็นได้เฉพาะคนที่แก้ทะเบียนสินค้าได้' })
  expect(document.body.textContent).toContain('เงื่อนไขของทะเบียน: เห็นได้เฉพาะคนที่แก้ทะเบียนสินค้าได้')
  expect(document.body.textContent).toContain('ไม่ทราบว่าทะเบียนยากับฉลากร่างบอกประเภทยาตรงกันหรือไม่: เห็นได้เฉพาะคนที่แก้ทะเบียนสินค้าได้')
  expect(text()).toContain(cannotCheck)
  await leave()

  const page = await open()
  await openProduct()
  expect(buttons(dialog())).toContain(suspend)
  await page.show(false)
  expect(buttons(dialog())).toEqual(['ปิด', 'ปิด'])
  await page.show(true)
  await push(edit)
  replies = { '/api/products/1/shop': [forbidden], '/api/products/1': [forbidden] }
  await push('บันทึก')
  expect([buttons(dialog()), text().includes('คุณไม่มีสิทธิ์ทำรายการนี้')]).toEqual([['ปิด', 'ปิด'], true])
  expect(dialog()?.contains(document.activeElement)).toBe(true)
})

test('PRD-01/S22 it is sold here, and where it is kept goes with the unit and the version on the form', async () => {
  products = [made(1, { canSell: false, cannotSellBecause: ['not_confirmed', 'not_in_shop'], shop: null })]
  await open()
  await openProduct()
  await push(begin)
  expect(dialog()?.textContent).toContain('ทำแล้วก็ยังขายไม่ได้รอเภสัชกรยืนยัน')
  await push(begin)
  expect(sent).toEqual([{ path: '/api/products/1/shop', body: { version: 0, baseUnit: 'เม็ด', storagePlace: null, reorderPoint: null } }])
  expect(text()).toContain('เปิดขายในสาขานี้แล้ว')

  await push(edit)
  expect(field('จุดสั่งซื้อ (เม็ด)').value).toBe('')
  for (const wrong of ['1.5', '-1', '1,000']) {
    await choose(field('จุดสั่งซื้อ'), wrong)
    await push('บันทึก')
    expect([sent.length, field('จุดสั่งซื้อ').getAttribute('aria-invalid')]).toEqual([1, 'true'])
  }
  await choose(field('ที่เก็บ'), 'A-2')
  await choose(field('จุดสั่งซื้อ'), '๑๐')
  // Another device gives the unit another name while the form is open.
  products[0] = made(1, { shop: inShop() }, { baseUnit: 'แผง' })
  await push('บันทึก')
  expect(sent.at(-1)?.body).toEqual({ version: 1, baseUnit: 'เม็ด', storagePlace: 'A-2', reorderPoint: 10 })
})

const box = () => find<HTMLElement>('[role=dialog] [role=checkbox]')
// In happy-dom a click on the box itself counts twice.
const tick = () => click(find('[role=dialog] input[type=checkbox]'))

test('PRD-01/S141 the quick button is on both forms, begins as it is, and a shop that has them all keeps the form open with their names', async () => {
  products = [made(1, { canSell: false, cannotSellBecause: ['not_in_shop'], shop: null })]
  await open()
  await openProduct()
  await push(begin)
  expect(box().getAttribute('aria-checked')).toBe('false')
  await tick()
  await push(begin)
  expect(sent.at(-1)?.body).toEqual({ version: 0, baseUnit: 'เม็ด', storagePlace: null, reorderPoint: null, isQuick: true })
  expect(facts()['ปุ่มขายบ่อย']).toBe('ใช่')
  await push(edit)
  expect(box().getAttribute('aria-checked')).toBe('true')
  await tick()
  await push('บันทึก')
  expect([sent.at(-1)?.body.isQuick, facts()['ปุ่มขายบ่อย']]).toEqual([false, 'ไม่ใช่'])

  await push(edit)
  await choose(field('ที่เก็บ'), 'A-2')
  await tick()
  replies['/api/products/1/shop'] = [refused(422, 'invalid', 'ข้อมูลไม่ถูกต้อง', { fields: [{ field: 'isQuick', message: 'เต็มแล้ว 24 ตัว ตอนนี้มี Sommut 8 · Sommut 9' }] })]
  await push('บันทึก')
  expect([box().getAttribute('aria-checked'), box().getAttribute('aria-invalid'), field('ที่เก็บ').value, text().includes('Sommut 8 · Sommut 9')]).toEqual(['true', 'true', 'A-2', true])
})

test('PRD-01/S144 an older server does not say whether it is a quick button: nobody says no, and nothing is sent of it unless somebody chooses', async () => {
  const { isQuick: _, ...before } = inShop()
  products = [made(1, { shop: before as ProductInShop })]
  await open()
  await openProduct()
  expect(facts()['ปุ่มขายบ่อย']).toBe('ไม่ทราบ')
  await push(edit)
  expect([box().getAttribute('aria-checked'), text().includes('เป็นปุ่มขายบ่อย · ไม่ทราบ')]).toEqual(['mixed', true])
  await choose(field('ที่เก็บ'), 'A-2')
  await push('บันทึก')
  expect(sent.at(-1)?.body).toEqual({ version: 1, baseUnit: 'เม็ด', storagePlace: 'A-2', reorderPoint: null })
})

test('PRD-01/S23 the sale is stopped and begun again with a reason, and the list shows it', async () => {
  await open()
  await openProduct()
  await push(suspend)
  await push(suspend)
  expect([sent, text().includes('ใส่เหตุผลก่อน')]).toEqual([[], true])
  await choose(field('เหตุผล'), 'เหตุผลสมมติ')
  await push(suspend)
  expect(sent.at(-1)).toEqual({ path: '/api/products/1/suspend', body: { version: 1, suspend: true, reason: 'เหตุผลสมมติ' } })
  expect(facts()['ระงับขายเพราะ']).toBe('เหตุผลสมมติ')
  expect(find('tbody').textContent).toContain('ระงับขายในสาขานี้')
  await push(resume)
  await choose(field('เหตุผล'), 'แก้แล้ว')
  await push(resume)
  expect(sent.at(-1)?.body).toEqual({ version: 2, suspend: false, reason: 'แก้แล้ว' })
  expect(find('tbody').textContent).toContain('ขายได้')
})

test('PRD-01/S24 what somebody else changed is shown, and nothing is sent again without a person', async () => {
  await open()
  await openProduct()
  await push(edit)
  await choose(field('ที่เก็บ'), 'B-1')
  meanwhile = () => { meanwhile = undefined; products[0] = made(1, { shop: inShop({ version: 5, storagePlace: 'C-3' }) }) }
  await push('บันทึก')
  expect([sent.length, facts()['ที่เก็บ'], text().includes('มีคนแก้ข้อมูลนี้ไปก่อน ครั้งนี้จึงยังไม่ได้บันทึก'), text().includes('ที่คุณพิมพ์ ที่เก็บ: B-1')]).toEqual([1, 'C-3', true, true])
  await push(edit)
  expect(field('ที่เก็บ').value).toBe('C-3')
  meanwhile = () => { meanwhile = undefined; products[0] = made(1, { shop: inShop({ version: 6 }) }) }
  replies['/api/products/1'] = ['no answer']
  await push('บันทึก')
  expect([sent.length, button(edit).getAttribute('aria-disabled'), text().includes('ที่เห็นด้านบนอาจเป็นค่าเก่า')]).toEqual([2, 'true', true])
  await push(look)
  expect([button(edit).getAttribute('aria-disabled') === 'true', facts()['ที่เก็บ'], sent.length]).toEqual([false, 'ไม่ทราบ', 2])
})

test.each<[string, Reply]>([['no answer', 'no answer'], ['500', refused(500, 'internal', 'ระบบผิดพลาด')], ['503', refused(503, 'busy', 'ระบบไม่ว่าง')], ['a proxy', { status: 404, body: {} }]])('PRD-01/S25 after %s nobody knows, and it is loaded before anything else is sent', async (_, reply) => {
  await open()
  await openProduct()
  await push(suspend)
  await choose(field('เหตุผล'), 'เหตุผลสมมติ')
  replies['/api/products/1/suspend'] = [reply]
  await push(suspend)
  expect([sent.length, text().includes('ไม่ทราบว่าบันทึกแล้วหรือยัง')]).toEqual([1, true])
  expect(document.activeElement).toBe(button(suspend))
  await push(suspend)
  expect(document.querySelectorAll('[role=dialog]')).toHaveLength(1)
  await push(look)
  expect(document.activeElement?.textContent).toContain('ดูก่อนว่าครั้งก่อนบันทึกแล้วหรือยัง')
  await push(suspend)
  expect([sent.length, document.querySelectorAll('[role=dialog]').length]).toEqual([1, 2])
})

test('PRD-01/S26 a second press while it is sent does nothing', async () => {
  await open()
  await openProduct()
  await push(edit)
  let release: (() => void) | undefined
  hold = new Promise((done) => { release = done })
  const save = button('บันทึก')
  await act(async () => { save.click(); save.click() })
  await click(save)
  release?.()
  await settle()
  expect(sent).toHaveLength(1)
})

test('PRD-01/S27 a shop without products says so, and a search that finds nothing says something else', async () => {
  products = []
  await open()
  expect([text().includes('สาขานี้ยังไม่มีสินค้า'), text().includes('กด “เพิ่มสินค้า” ด้านบน'), buttons()]).toEqual([true, true, ['เพิ่มสินค้า']])
  await choose(field('ชนิด'), 'herbal')
  await settle()
  expect([text().includes('ไม่พบสินค้าที่ตรงกับ'), text().includes('ยังไม่มีสินค้า')]).toEqual([true, false])
})

test('PRD-01/S28 the focus goes back to where it was, and nothing is kept outside of the page', async () => {
  products = [made(1, { canSell: false, cannotSellBecause: ['not_in_shop'], shop: null })]
  const { client, leave } = await open()
  const start = location.href
  await openProduct()
  expect(dialog()?.contains(document.activeElement)).toBe(true)
  await push(begin)
  await press('Escape')
  await settle()
  expect(document.activeElement).toBe(button(begin))
  await press('Escape')
  await settle()
  expect(document.activeElement).toBe(row('Sommut 1'))

  // After it is sold here it is not in this list any more.
  await choose(field('สถานะ'), 'not_in_shop')
  await settle()
  await openProduct()
  await push(begin)
  await push(begin)
  expect([rows(), document.activeElement?.textContent]).toEqual([[], edit])
  await press('Escape')
  await settle()
  expect(document.activeElement?.textContent).toBe('แสดง 0 รายการ ครบแล้ว')
  expect([location.href, localStorage.length, sessionStorage.length]).toEqual([start, 0, 0])
  // The gate throws the rest away with the client: SYS-03/S49.
  expect(client.getQueryCache().getAll().every(({ queryKey }) => `${String(queryKey[0])}`.startsWith('/api/products'))).toBe(true)
  await leave()
  expect(text()).not.toContain('Sommut')
})

test('PRD-01/S21 a form that is open when the right goes says that nothing was saved', async () => {
  const page = await open()
  await openProduct()
  await push(suspend)
  await choose(field('เหตุผล'), 'เหตุผลสมมติ')
  await page.show(false)
  expect([document.querySelectorAll('[role=dialog]').length, sent, text().includes('ยังไม่ได้บันทึก')]).toEqual([1, [], true])
  expect(dialog()?.contains(document.activeElement)).toBe(true)

  await page.show(true)
  await push(edit)
  await choose(field('ที่เก็บ'), 'B-1')
  replies = { '/api/products/1/shop': [forbidden], '/api/products/1': [forbidden] }
  await push('บันทึก')
  expect([text().includes('ยังไม่ได้บันทึก คุณไม่มีสิทธิ์ทำรายการนี้'), text().includes('ที่คุณพิมพ์ ที่เก็บ: B-1')]).toEqual([true, true])
})

test.for(['is sent', 'is loaded again'])('PRD-01/S21 what is on its way when the right goes still says what came of it: it %s', async (moment) => {
  const page = await open()
  await openProduct()
  await push(suspend)
  await choose(field('เหตุผล'), 'เหตุผลสมมติ')
  let release: (() => void) | undefined
  let load: (() => void) | undefined
  hold = new Promise((done) => { release = done })
  await push(suspend)
  late[''] = new Promise((done) => { load = done }) // so the screen is drawn between the two answers
  if (moment === 'is sent') await page.show(false)
  expect(text()).not.toContain('ยังไม่ได้บันทึก')
  release?.()
  await settle()
  if (moment !== 'is sent') await page.show(false)
  expect(text()).not.toContain('ยังไม่ได้บันทึก')
  load?.()
  await settle()
  expect([document.querySelectorAll('[role=dialog]').length, text().includes('ระงับขายแล้ว'), text().includes('ยังไม่ได้บันทึก')]).toEqual([1, true, false])
})

const stopIt = async () => {
  await push(suspend)
  await choose(field('เหตุผล'), 'เหตุผลสมมติ')
  await push(suspend)
}
const status = () => dialog()?.querySelector('[role=region]')?.firstElementChild?.textContent

test('PRD-01/S29 what was stopped never goes back to can be sold when the right goes', async () => {
  const page = await open()
  await openProduct()
  await stopIt()
  await page.show(false)
  expect(status()).toBe('ขายไม่ได้ระงับขายในสาขานี้')
})

test('PRD-01/S29 a row that is not in the list any more says that nobody knows', async () => {
  const page = await open()
  replies['/api/products'] = [{ status: 200, body: { products: products.map(rowOf) } }]
  await choose(field('สถานะ'), 'can_sell')
  await settle()
  await openProduct()
  replies['/api/products'] = [{ status: 200, body: { products: [] } }]
  await stopIt()
  await page.show(false)
  expect([rows(), status()?.includes('ไม่ทราบว่าตอนนี้ขายได้หรือไม่')]).toEqual([[], true])
})

test('PRD-01/S29 after no answer the list is loaded again, also when nobody looks before closing', async () => {
  await open()
  await openProduct()
  replies['/api/products/1/suspend'] = ['no answer']
  products[0] = made(1, { canSell: false, cannotSellBecause: ['suspended'], shop: inShop({ version: 2, suspendedBecause: 'เหตุผลสมมติ' }) })
  await stopIt()
  await push('ปิด')
  expect([sent.length, find('tbody').textContent.includes('ระงับขายในสาขานี้')]).toEqual([1, true])
})

test('PRD-01/S30 a percentage is not per piece, and not a drug is said only when that is sure', async () => {
  const cream = { code: null, name: 'Made-up substance', strength: '5', strengthUnit: '%', perAmount: null, perUnit: null }
  products = [
    made(1, {}, { baseUnit: 'หลอด', ingredientsKnown: 'complete', ingredients: [cream, { ...cream, strengthUnit: 'mg' }] }),
    made(2, { canSell: false, cannotSellBecause: ['named_like_drug'] }, { kind: 'food', legalClass: null }),
    made(3, { canSell: false, cannotSellBecause: ['not_confirmed'] }, { kind: 'food', legalClass: null }),
    made(4, {}, { kind: 'new_kind', legalClass: 'dangerous' }),
    made(5, {}, { kind: 'new_kind', legalClass: null }),
  ]
  await open()
  const seen: (string | null | undefined)[] = []
  for (const { id, details: { tradeName } } of products) {
    await openProduct(tradeName)
    if (id === 1) expect([...document.querySelectorAll('[role=dialog] li')].map((each) => each.textContent)).toEqual(['Made-up substance · 5 % · ไม่อยู่ในทะเบียนตัวยา', 'Made-up substance · 5 mg ต่อ 1 หลอด · ไม่อยู่ในทะเบียนตัวยา'])
    else seen.push(facts()['ประเภทตามกฎหมาย'])
    await push('ปิด')
  }
  expect(seen).toEqual(['ยังไม่ได้ยืนยันว่าไม่ใช่ยา', 'ยังไม่ได้ยืนยันว่าไม่ใช่ยา', 'ยาอันตราย', 'ไม่ทราบ'])
})

test('PRD-01/S31 the focus is not lost when something cannot be loaded, also not again', async () => {
  products = [made(1), made(2), made(3), made(4), made(5)]
  pageSize = 2
  await open()
  replies['/api/products'] = ['no answer']
  await push('ดูเพิ่ม')
  expect(document.activeElement?.textContent).toBe('แสดง 2 รายการ ยังมีอีก')
  await push('ลองใหม่')
  expect(document.activeElement?.textContent).toBe('แสดง 4 รายการ ยังมีอีก')

  replies['/api/products/1'] = ['no answer', 'no answer']
  await openProduct()
  await push(look)
  expect([text().includes('โหลดรายละเอียดไม่ได้'), dialog()?.contains(document.activeElement)]).toEqual([true, true])
})

test('PRD-01/S31 the focus is not lost when the list cannot be loaded at all', async () => {
  replies['/api/products'] = ['no answer', 'no answer']
  await open()
  await push('ลองใหม่')
  expect([text().includes('โหลดรายการสินค้าไม่ได้'), document.activeElement === document.body]).toEqual([true, false])
})

test('PRD-01/S32 the form closes with the answer, and nothing old stands there until the rest is loaded', async () => {
  await open()
  await openProduct()
  let release: (() => void) | undefined
  late[''] = new Promise((done) => { release = done })
  await stopIt()
  expect([document.querySelectorAll('[role=dialog]').length, text().includes('ระงับขายแล้ว'), text().includes('กำลังบันทึก'), status()]).toEqual([1, true, false, 'กำลังโหลดค่าตอนนี้…'])
  release?.()
  await settle()
  expect(status()).toBe('ขายไม่ได้ระงับขายในสาขานี้')
})

/** Keys in the field to search in, so many milliseconds apart. */
async function strike(keys: string[], gap: number) {
  let at = performance.now() + 1_000
  search().focus()
  await choose(search(), '')
  for (const key of keys) {
    const down = Object.defineProperty(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }), 'timeStamp', { value: (at += gap) })
    await act(async () => { search().dispatchEvent(down) })
    if (key.length === 1) await choose(search(), search().value + key)
  }
}

test.each([
  ['2000000000022', '/จจจจจจจจจจ//', '/จจจจจจจจจจ//'], ['2000000000039', '/จจจจจจจจจจ-ต', '/จจจจจจจจจจ_ต'], ['PFA-000123', 'ญโฤขจจจๅ/-', 'ญโฤขจจจๅ/_'],
])('PRD-05/S19 %s is searched the same with an English and a Thai keyboard', async (code, windows, mac) => {
  products = [made(1), made(2, {}, { tradeName: `Made up ${code}` })]
  for (const keys of [code, windows, mac]) {
    await open()
    await strike([...keys, 'Enter'], 5)
    expect([search().value, search().selectionStart, search().selectionEnd]).toEqual([code, 0, code.length])
    await afterPause()
    expect([rows(), searches().at(-1)]).toEqual([[`Made up ${code}`], `q=${code}`])
    document.body.replaceChildren()
  }
})

test('PRD-05/S19 what is not found is asked and said with the code that was read, also without Enter', async () => {
  await open()
  replies['/api/barcode'] = [refused(404, 'barcode_not_found', 'ไม่พบ')]
  await strike([...'/จจจจจจจจจจ//'], 100)
  await afterPause()
  await afterPause()
  expect([search().value, asked.at(-1), text()?.includes('เลขนี้ยังไม่ได้ผูกกับสินค้าใด')]).toEqual(['2000000000022', '/api/barcode?code=2000000000022', true])
})

test.each([['พาราสมมติ', 5], ['พาราสมมติ', 200], ['ถุงมือสมมติ', 5], ['ญโฤขจจจๅ/-', 200], ['/จจจจจจจจจจ/-', 200], ['2000000000022', 200]])('PRD-05/S20 %s typed %i ms apart is searched as it is', async (word, gap) => {
  products = [made(1), made(2, {}, { tradeName: word })]
  await open()
  for (const keys of [[...word], [...word, 'Enter']]) {
    await strike(keys, gap)
    await afterPause()
    expect([search().value, rows()]).toEqual([word, [word]])
  }
  await choose(search(), '')
  await afterPause()
  await choose(search(), word) // put in at once
  await afterPause()
  expect([search().value, rows()]).toEqual([word, [word]])
})
