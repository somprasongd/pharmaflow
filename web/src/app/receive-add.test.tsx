// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { GoodsReceiptDetails, GoodsReceiptLine } from '@/api/api.gen.schemas'
import { mayLack } from '@/features/purchase/open-draft'
import { Round } from '@/ui/round'
import { choose, click, mount, press } from '@/ui/testing'
import { App } from './app'
import type { Right } from './menu'

// The draft of a receipt with the pages that add a product, together as in the program. Every product and number here is made up.
type Unit = { id: number; name: string; factor: number; barcode?: string }
type Made = { id: number; name: string; isInShop: boolean; checkedAt: string | null; units: Unit[]; strength?: string }
type Reply = { status: number; body?: unknown } | 'no answer'
let products: Made[]
let central: { id: number; name: string; productId: number | null; strength?: string }[]
let draft: { version: number; details: GoodsReceiptDetails }
/** Instead of what the server would say to this path, once each. after: the server does it all the same. */
let replies: Record<string, (Reply | { after: Reply } | Promise<Reply>)[]>
let sent: { path: string; body: Record<string, unknown> }[]

const line: GoodsReceiptLine = { productId: 1, unitId: 10, unitName: 'กล่อง', unitFactor: 10, baseUnit: 'เม็ด', qty: 10, freeQty: 0, unitPrice: null, lineTotal: 10000, lineDiscount: 0, lotNo: 'MADE-UP-L1', madeOn: null, expiresOn: '2099-12-31' }
function make(name: string, rest: Partial<Made> = {}) {
  const id = products.length + 1
  products.push({ id, name, isInShop: true, checkedAt: null, units: [{ id: id * 10, name: 'เม็ด', factor: 1 }], ...rest })
  return id
}
const cannot = (one: Made) => (one.isInShop ? [] : ['not_in_shop'])
const inList = (one: Made) => ({ id: one.id, tradeName: one.name, nameTh: null, genericName: null, strengthText: one.strength ?? null, kind: 'device', legalClass: null, baseUnit: 'เม็ด', storagePlace: null, canSell: one.isInShop, cannotSellBecause: cannot(one), isChecked: !!one.checkedAt })
const refused = (status: number, code: string, message: string): Reply => ({ status, body: { code, message } })
const ok = (body: unknown): Reply => ({ status: 200, body })
function answer(method: string, url: URL, body: Record<string, unknown>): Reply {
  const { pathname: path, searchParams } = url
  if (path === '/api/pending') return ok([])
  if (path === '/api/goods-receipts') return ok({ receipts: [{ id: 1, status: 'draft', receiptNo: null, billNo: 'MADE-UP 1', receivedOn: '2026-12-01', supplierName: 'สมมติ ค้าส่ง' }] })
  if (path.startsWith('/api/goods-receipts/1')) {
    if (method === 'POST') draft = { version: draft.version + 1, details: body.details as GoodsReceiptDetails }
    return ok({ id: 1, status: 'draft', receiptNo: null, isMoneyHidden: false, ...draft, warnings: { license: 'valid', isSupplierRetired: false, sameBills: [] }, unitChanges: [], checks: { bill: { seen: '', unusual: [], unchecked: [], atConfirm: [] }, lines: draft.details.lines.map(() => ({ seen: '', unusual: [], unchecked: [], atConfirm: [] })) } })
  }
  if (path === '/api/barcode') {
    for (const one of products) for (const unit of one.units) if (unit.barcode === searchParams.get('code')) return ok({ product: inList(one), unitId: unit.id, unit: unit.name, factor: unit.factor, priceSatang: null, isConfirmed: true })
    return refused(404, 'barcode_not_found', 'ไม่พบ')
  }
  if (path === '/api/products-to-receive') return ok({ products: products.filter(({ id }) => searchParams.get('ids')?.split(',').includes(`${id}`)).map(({ id, name, units }) => ({ id, tradeName: name, strengthText: null, units: units.map((unit) => ({ unitId: unit.id, unitName: unit.name, unitFactor: unit.factor, baseUnit: 'เม็ด' })) })) })
  if (path === '/api/products' && method === 'GET') return ok({ products: products.filter((one) => one.isInShop === (searchParams.get('status') !== 'not_in_shop') && one.name.includes(searchParams.get('q') ?? '')).map(inList) })
  if (path === '/api/products') { const { tradeName, strengthText } = body.details as { tradeName: string; strengthText: string }; return ok({ id: make(tradeName, { isInShop: false, strength: strengthText }) }) }
  if (path === '/api/product-balances') return ok({ balances: [{ productId: Number(searchParams.get('ids')), wasReceived: false, canTake: 0, expired: 0, quarantined: 0, toDestroy: 0, backordered: 0 }] })
  if (path === '/api/sent-pictures') return ok({ pictures: [] })
  if (path === '/api/product-choices') return ok({ dosageForms: [], routes: [], legalClasses: [], strengthUnits: [] })
  if (path === '/api/central-items') return ok({ items: central.filter(({ name }) => name.includes(searchParams.get('q') ?? '')).map(({ id, name, productId, strength = null }) => ({ id, kind: 'device', tradeName: name, nameTh: null, genericName: null, strengthText: strength, dosageForm: null, route: null, manufacturer: null, registrationNo: null, legalClass: null, registeredClass: null, labelClass: null, classSources: 'unknown', conditionText: null, ingredientsKnown: 'complete', baseUnit: 'เม็ด', productId })) })
  if (path === '/api/central-items/copy') return ok({ items: (body.items as { id: number }[]).map(({ id }) => {
    const item = central.find((each) => each.id === id)!
    const result = item.productId ? 'already_there' : 'added'
    item.productId ??= make(item.name, { isInShop: body.sellHere as boolean, strength: item.strength })
    return { id, result, productId: item.productId }
  }) })
  const one = products.find(({ id }) => `${id}` === /^\/api\/products\/(\d+)/.exec(path)?.[1])
  if (!one) return ok({ id: 1, version: 1, creditDays: null, isRetired: false, licenseStatus: 'valid', licenses: [], details: { name: 'สมมติ ค้าส่ง' } })
  const unit = one.units.find(({ id }) => path.endsWith(`/units/${id}/barcodes`))
  if (unit) unit.barcode = body.barcode as string
  if (path.endsWith('/shop')) one.isInShop = true
  if (path.endsWith('/units') && method === 'GET') return ok({ version: 1, units: one.units.map((each) => ({ ...each, isBase: each.factor === 1, barcodes: each.barcode ? [{ id: 1, barcode: each.barcode, canScan: true, confirmedAt: '2026-12-01T03:00:00Z', confirmedBy: 'สมมติ หนึ่ง' }] : [] })) })
  return ok({ id: one.id, version: 1, canSell: one.isInShop, cannotSellBecause: cannot(one), needsPharmacist: false, checkedAt: one.checkedAt, checkedBy: null, conditionText: null, classConflict: null, shop: one.isInShop ? { version: 1, storagePlace: null, reorderPoint: null, suspendedBecause: null } : null, details: { ...inList(one), ingredientsKnown: 'unknown', ingredients: [], dosageForm: null, route: null, isKit: false, manufacturer: null, registrationNo: null } })
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  mayLack.forget(1) // the test before may have left a warning
  products = []
  make('Made-up A', { units: [{ id: 9, name: 'เม็ด', factor: 1 }, { id: 10, name: 'กล่อง', factor: 10, barcode: '2000000000022' }] })
  central = [1, 2, 3].map((id) => ({ id, name: `Sommut ${id}`, productId: null }))
  draft = { version: 1, details: { supplierId: 1, billNo: 'MADE-UP 1', receivedOn: '2026-12-01', dueOn: null, taxMode: 'none', vatRate: null, billDiscount: 0, billTotal: null, lines: [line] } }
  replies = {}
  sent = []
  vi.stubGlobal('fetch', async (path: string, { method = 'GET', body }: RequestInit) => {
    const url = new URL(path, 'http://shop.test')
    const typed = method === 'POST' ? JSON.parse(body as string) as Record<string, unknown> : {}
    if (method === 'POST') sent.push({ path: url.pathname, body: typed })
    const own = await replies[`${method} ${url.pathname}`]?.shift()
    const isAfter = typeof own === 'object' && 'after' in own
    const real = !own || isAfter ? answer(method, url, typed) : undefined
    const reply = own ? (isAfter ? own.after : own) : real
    if (!reply || reply === 'no answer') throw new TypeError('Failed to fetch')
    return new Response(JSON.stringify(reply.body), { status: reply.status })
  })
})

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

const settle = (time = 40) => act(async () => { await vi.advanceTimersByTimeAsync(time) })
const editor: Right[] = ['receive-goods', 'edit-products']
/** Gives how to go on with other rights, or as somebody else after a lock. */
async function open(rights: Right[] = editor) {
  history.replaceState(null, '', '/stock/receive?draft=1')
  let round = 0
  const page = (held: Right[]) => <Round key={round}><App rights={new Set(held)} /></Round>
  const show = await mount(page(rights))
  await settle()
  return { as: async (held: Right[]) => { await show(page(held)); await settle() }, lock: async (held: Right[] = editor) => { round++; await show(page(held)); await settle() } }
}
const text = () => document.body.textContent
const says = (...words: string[]) => words.map((each) => text().includes(each))
const buttons = (name: string) => [...document.querySelectorAll('button')].filter((each) => (each.getAttribute('aria-label') ?? each.textContent).startsWith(name))
async function push(name: string) {
  const found = buttons(name).at(-1)
  if (!found) throw new Error(`no button ${name} in ${[...document.querySelectorAll('button')].map((each) => each.textContent).join()}`)
  found.focus()
  await click(found)
  await settle()
}
const labels = (name: string) => [...document.querySelectorAll('label')].filter((each) => each.textContent.startsWith(name))
const fields = (name: string) => labels(name).map((each) => document.getElementById(each.htmlFor) as HTMLInputElement)
/** Long enough that what was typed is searched. */
const found = async () => { await settle(300); await settle() }
const type = async (name: string, value: string) => { await choose(fields(name).at(-1)!, value); await found() }
const tick = async (name: string) => { await click(labels(name).at(-1)!.querySelector('input')!); await settle() }
const place = 'ยิง Barcode หรือค้นสินค้าที่มีในร้าน'
async function scanIn(name: string, code: string) { await choose(fields(name).at(-1)!, code); fields(name).at(-1)!.focus(); await press('Enter'); await settle() }
const dialogs = () => document.querySelectorAll('[role=dialog]').length
const posts = (path: string) => sent.filter((each) => each.path === path)
const lines = () => [...document.querySelectorAll('main section h3')].map((each) => each.textContent?.replace(' ความแรงไม่ทราบ', ''))
const unknown = '2000000000039'
const check = 'ตรวจครั้งสุดท้ายและรับเข้า'
const isOff = (name: string) => !!buttons(name).at(-1)?.hasAttribute('data-disabled')
/** Why the last check waits. */
const lacking = 'มีกล่องที่ยังไม่มีบรรทัด'
/** Copies these from the dialog that is open. */
async function copy(...names: string[]) {
  for (const name of names) await tick(name)
  await push('ต่อไป')
  await settle(650) // a second press at the same place counts only then
  await push('คัดลอก')
}

test('BUY-01/S47 BUY-01/S51 what was searched goes along, and every product comes back as a line', async () => {
  await open()
  await type('Lot', 'MADE-UP-L2')
  await type(place, 'Sommut')
  await push('ไม่มีในร้าน เพิ่มสินค้าใหม่')
  expect(fields('ค้นในฐานกลาง')[0]?.value).toBe('Sommut')
  await found()
  await copy('Sommut 1', 'Sommut 2')
  await push('เสร็จแล้ว')
  expect([dialogs(), lines()]).toEqual([0, ['1. Made-up A', '2. Sommut 1', '3. Sommut 2']])
  expect(fields('หน่วย').map((each) => each.value !== '')).toEqual([true, false, false])
  expect(document.activeElement).toBe(fields('หน่วย')[1])
  expect(says('สินค้าที่เพิ่มมาอยู่ในร่างแล้ว 2 ตัว', 'ยังไม่ตรวจ: Sommut 1, Sommut 2', 'ยังไม่ได้เปิดขาย')).toEqual([true, true, false])
  expect(fields(place)[0]?.value).toBe('')
  await settle(1_100)
  expect(draft.details.lines).toMatchObject([{ lotNo: 'MADE-UP-L2', qty: 10 }, { productId: 2, unitId: null, qty: null }, { productId: 3 }])
})

test('BUY-01/S47 BUY-01/S51 one that is typed, and one that is given up', async () => {
  await open()
  await type(place, 'Made-up new')
  await type('Lot', 'MADE-UP-L2')
  const opener = buttons('ไม่มีในร้าน เพิ่มสินค้าใหม่')[0]
  await push('ไม่มีในร้าน เพิ่มสินค้าใหม่')
  await push('ปิด')
  expect([lines(), fields('Lot')[0]?.value, document.activeElement === opener, dialogs(), text().includes('รอคำตอบ')]).toEqual([['1. Made-up A'], 'MADE-UP-L2', true, 0, false])
  await push('ไม่มีในร้าน เพิ่มสินค้าใหม่')
  await found()
  await push('พิมพ์เอง “Made-up new”')
  await type('หน่วยฐาน', 'ชิ้น')
  await push('เพิ่มสินค้า')
  expect(lines()).toEqual(['1. Made-up A', '2. Made-up new'])
  await push('ปิด')
  expect([dialogs(), ...says('ยังไม่ตรวจ: Made-up new', 'สาขานี้ยังไม่ได้เปิดขาย: Made-up new')]).toEqual([0, true, true])
})

test.each([['confirmed', true], ['left', false]])('BUY-01/S47 BUY-01/S48 the number that was scanned is only bound by a person: %s', async (_, isBound) => {
  await open()
  await scanIn(place, unknown)
  await push('เพิ่มสินค้านี้')
  expect([fields('ค้นในฐานกลาง')[0]?.value, ...says(`เลขที่ยิง ${unknown}`)]).toEqual(['', true])
  await type('ค้นในฐานกลาง', 'Sommut 3')
  await copy('Sommut 3')
  expect(says(`โปรแกรมไม่ผูกเลข ${unknown} ที่ยิงมาให้เอง`)).toEqual([true])
  if (isBound) {
    await push('เปิดดูสินค้า')
    await push('ยิงบาร์โค้ด')
    await scanIn('บาร์โค้ด', unknown)
    await push('เสร็จแล้ว')
    await push('ปิด')
  }
  await push('เสร็จแล้ว')
  await settle()
  expect(posts('/api/products/2/units/20/barcodes')).toHaveLength(isBound ? 1 : 0)
  expect(lines()).toEqual(['1. Made-up A', '2. Sommut 3'])
  expect(says(`เลข ${unknown} ไม่มีในร้าน`, `เลข ${unknown} ยังไม่ได้ผูกกับสินค้า`)).toEqual([false, !isBound])
  expect(fields('หน่วย')[1]?.value).toBe(isBound ? JSON.stringify([20, 'เม็ด', 1, 'เม็ด']) : '')
})

test('BUY-01/S48 nobody knows whether the number is bound: the line stays, and no box is missing', async () => {
  await open()
  await scanIn(place, unknown)
  await push('เพิ่มสินค้านี้')
  await type('ค้นในฐานกลาง', 'Sommut 3')
  await copy('Sommut 3')
  replies['GET /api/barcode'] = ['no answer']
  await push('เสร็จแล้ว')
  expect([lines().length, ...says(`ไม่ทราบว่าเลข ${unknown} ผูกกับสินค้าแล้วหรือยัง`, 'มีกล่องที่ยิงแล้วไม่ทราบว่าคือสินค้าใด')]).toEqual([2, true, false])
})

test('BUY-01/S49 who may not edit products is told who can, and has no button for it', async () => {
  const { as } = await open(['receive-goods'])
  await scanIn(place, unknown)
  const who = 'คนที่มีสิทธิ์แก้ทะเบียนสินค้า'
  expect([buttons('เพิ่มสินค้านี้').length, ...says(`เลข ${unknown} ไม่มีในร้าน`, who, 'ร่างนี้เก็บไว้ทำต่อได้')]).toEqual([0, true, true, true])
  await push('ดูแล้ว')
  await type(place, 'Sommut')
  expect([buttons('ไม่มีในร้าน').length, ...says('ไม่มีในร้าน', who)]).toEqual([0, true, true])
  await scanIn(place, unknown)
  await push('ดูร่างทั้งหมด')
  await push('สมมติ ค้าส่ง')
  expect(says(`เลข ${unknown} ไม่มีในร้าน`)).toEqual([true])
  await as(editor)
  expect(buttons('เพิ่มสินค้านี้')).toHaveLength(1)
})

test('BUY-01/S50 no answer and then the same again: one product, one line', async () => {
  await open()
  await type(place, 'Sommut 1')
  await push('ไม่มีในร้าน เพิ่มสินค้าใหม่')
  await found()
  replies['POST /api/central-items/copy'] = [{ after: 'no answer' }]
  await copy('Sommut 1')
  expect([says('ไม่ทราบว่าคัดลอกแล้วหรือยัง'), lines().length]).toEqual([[true], 1])
  await push('คัดลอก')
  await push('เสร็จแล้ว')
  expect([lines(), products.length]).toEqual([['1. Made-up A', '2. Sommut 1'], 2])
  expect(says('ไม่ทราบว่าสาขานี้เปิดขายหรือมีคนตรวจแล้วหรือยัง: Sommut 1')).toEqual([true])
  // What the central data said on the screen can be old: somebody else added it meanwhile.
  await type(place, 'Sommut')
  await push('ไม่มีตัวที่ต้องการ เพิ่มสินค้าใหม่')
  central[0]!.productId = null
  await found()
  replies['POST /api/central-items/copy'] = [{ status: 200, body: { items: [{ id: 1, result: 'already_there', productId: 2 }] } }]
  await copy('Sommut 1')
  await push('เสร็จแล้ว')
  expect([lines().length, ...says('Sommut 1 มีบรรทัดในร่างอยู่ก่อนแล้ว', lacking)]).toEqual([2, true, true])
  expect(document.activeElement).toBe(fields(place)[0])
})

test('BUY-01/S50 the right goes while one is added', async () => {
  const { as } = await open()
  await type('Lot', 'MADE-UP-L2')
  await type(place, 'Sommut')
  await push('ไม่มีในร้าน เพิ่มสินค้าใหม่')
  await found()
  await tick('Sommut 1')
  await push('ต่อไป')
  await as(['receive-goods'])
  expect(says('สิทธิ์แก้ทะเบียนสินค้าของคุณถูกถอนแล้ว')).toEqual([true])
  await settle(650)
  await push('คัดลอก')
  await push('ปิด')
  await push('ทิ้งที่เลือกไว้')
  expect([posts('/api/central-items/copy').length, dialogs(), lines(), fields('Lot')[0]?.value]).toEqual([0, 0, ['1. Made-up A'], 'MADE-UP-L2'])
})

test.each(['locked', 'left'])('BUY-01/S52 %s while one is added: the draft may lack a box', async (how) => {
  const { lock } = await open()
  await type(place, 'Sommut 1')
  await push('ไม่มีในร้าน เพิ่มสินค้าใหม่')
  await found()
  let come: ((reply: Reply) => void) | undefined
  replies['POST /api/central-items/copy'] = [new Promise<Reply>((done) => { come = done })]
  await copy('Sommut 1')
  if (how === 'locked') await lock()
  else {
    await act(async () => { history.replaceState(null, '', '/stock/receive'); dispatchEvent(new PopStateEvent('popstate')) })
    await settle()
    expect(says('อาจขาดกล่อง')).toEqual([true])
  }
  const id = make('Sommut 1')
  come?.({ status: 200, body: { items: [{ id: 1, result: 'added', productId: id }] } })
  await settle(1_200)
  expect(posts('/api/goods-receipts/1/change')).toHaveLength(how === 'locked' ? 0 : 1)
  if (how === 'left') await push('เปิดร่างที่อาจขาดกล่อง')
  expect([lines().length, isOff(check), ...says(how === 'locked' ? 'ก่อนล็อกจอมีกล่อง' : 'ออกจากร่างนี้ขณะกำลังเพิ่มสินค้า', how === 'locked' ? 'มีกล่องที่ยิงแล้วไม่ทราบว่าคือสินค้าใด' : 'มีสินค้าที่ไม่ทราบว่าเพิ่มหรือเปิดขายแล้วหรือยัง')]).toEqual([how === 'locked' ? 1 : 2, true, true, true])
  await push('ดูแล้ว')
  expect(says('อาจขาดกล่อง', 'มีกล่องที่ยิงแล้วไม่ทราบว่าคือสินค้าใด', 'มีสินค้าที่ไม่ทราบว่าเพิ่มหรือเปิดขายแล้วหรือยัง')).toEqual([false, false, false])
})

const notSoldB = 'สาขานี้ยังไม่ได้เปิดขาย Made-up B'
const makeB = (rest: Partial<Made> = {}) => make('Made-up B', { isInShop: false, units: [{ id: 20, name: 'เม็ด', factor: 1, barcode: '2000000000046' }, { id: 21, name: 'กล่อง', factor: 10 }], ...rest })
async function pick(name: string) { await type(place, 'Made-up B'); await push(name) }
async function sell() { await push('เปิดขายในสาขานี้'); await push('เปิดขายในสาขานี้') }

test.each([['searched', true], ['scanned', true], ['searched', false], ['scanned', false]])('BUY-01/S56 a product that this shop does not sell yet, %s, who may open it: %s', async (how, mayEdit) => {
  makeB()
  await open(mayEdit ? editor : ['receive-goods'])
  if (how === 'scanned') await scanIn(place, '2000000000046')
  else {
    await type(place, 'Made-up')
    expect([buttons('Made-up A').length, buttons('Made-up B').length]).toEqual([1, 1]) // also next to one that is sold here
    expect([buttons('ไม่มีในร้าน').length, ...says('สาขานี้ยังไม่ได้เปิดขาย')]).toEqual([0, true])
    await pick('Made-up B')
  }
  expect([lines().length, buttons('เปิดดูสินค้านี้').length, ...says('สาขานี้ยังไม่ได้เปิดขาย Made-up B', 'ให้เจ้าของ เภสัชกร')]).toEqual([1, mayEdit ? 1 : 0, true, !mayEdit])
  if (!mayEdit) return
  await push('เปิดดูสินค้านี้')
  await sell()
  await push('ปิด')
  await settle()
  expect([dialogs(), lines(), ...says('สาขานี้ยังไม่ได้เปิดขาย Made-up B', 'ยังไม่ตรวจ: Made-up B')]).toEqual([0, ['1. Made-up A', '2. Made-up B'], false, true])
  expect(document.activeElement).toBe(fields('หน่วย')[1])
  expect(fields('หน่วย')[1]?.value !== '').toBe(how === 'scanned')
})

test('BUY-01/S57 only what was meant to be added gets a line, whatever else is opened from there', async () => {
  makeB()
  make('Made-up C', { units: [{ id: 30, name: 'เม็ด', factor: 1, barcode: unknown }] })
  await open()
  await pick('Made-up B')
  await push('เปิดดูสินค้านี้')
  await sell()
  replies['POST /api/products/2/units/21/barcodes'] = [{ status: 409, body: { code: 'barcode_taken', message: 'ใช้อยู่แล้ว', at: { productId: 3, tradeName: 'Made-up C', unit: 'เม็ด' } } }]
  await push('ยิงบาร์โค้ด')
  await scanIn('บาร์โค้ด', unknown)
  await push('เปิดดู Made-up C')
  await push('ปิด')
  expect([dialogs(), lines(), ...says(notSoldB, 'อยู่ในร่างแล้ว 1 ตัว', lacking)]).toEqual([0, ['1. Made-up A', '2. Made-up B'], false, true, false])
})

test.each([['scanned', 20], ['searched', null], ['scanned, and a person was faster', 21]])('BUY-01/S57 a product that has a line already gets another one for this box: %s', async (how, unitId) => {
  makeB()
  draft.details.lines = [{ ...line, productId: 2, unitId: 21, lotNo: 'MADE-UP-L2' }]
  await open()
  await (how === 'searched' ? pick('Made-up B') : scanIn(place, '2000000000046'))
  await push('เปิดดูสินค้านี้')
  await sell()
  let come: (() => void) | undefined
  if (unitId === 21) replies['GET /api/barcode'] = [new Promise<Reply>((done) => { come = () => done(answer('GET', new URL('http://shop.test/api/barcode?code=2000000000046'), {})) })]
  await push('ปิด')
  if (unitId === 21) await type('หน่วย', JSON.stringify([21, 'กล่อง', 10, 'เม็ด']))
  come?.()
  await settle(1_100)
  expect(draft.details.lines).toMatchObject([{ unitId: 21, qty: 10, lotNo: 'MADE-UP-L2' }, { productId: 2, unitId, qty: null, lotNo: null }])
  expect(says(notSoldB)).toEqual([false])
})

test('BUY-01/S57 without a line the warning stays, and there is no last check', async () => {
  makeB({ strength: '5' })
  makeB({ strength: '10', units: [] })
  await open()
  await scanIn(place, unknown)
  await push('เพิ่มสินค้านี้')
  await push('ปิด')
  expect(says(`เลข ${unknown} ไม่มีในร้าน`, lacking)).toEqual([true, true])
  await push('ดูแล้ว')
  await pick('Made-up B 5')
  await pick('Made-up B 10')
  expect(says(`${notSoldB} 5`, `${notSoldB} 10`, lacking)).toEqual([true, true, false])
  await push('เปิดดูสินค้านี้') // the first one that was chosen
  await push('ปิด')
  expect(says(`${notSoldB} 5`, `${notSoldB} 10`, lacking)).toEqual([true, true, true])
  await push('เปิดดูสินค้านี้')
  replies['GET /api/products/2'] = ['no answer', 'no answer']
  await sell()
  await push('ปิด')
  expect([lines().length, ...says(`${notSoldB} 5`, `${notSoldB} 10`, 'ไม่ทราบว่าสาขานี้เปิดขาย Made-up B 5')]).toEqual([1, false, true, true])
  products[1]!.isInShop = false
  await pick('Made-up B 5')
  expect(says(`${notSoldB} 5`, lacking)).toEqual([true, true]) // chosen again, it still has no line
})

const maybe = (name: string) => `ไม่ทราบว่าเพิ่ม ${name} แล้วหรือยัง`

test.each([['copied', 'searched'], ['copied', 'scanned'], ['typed', 'searched'], ['typed', 'scanned']])('BUY-01/S70 %s without an answer, and then given up: %s', async (how, from) => {
  await open()
  if (from === 'scanned') { await scanIn(place, unknown); await push('เพิ่มสินค้านี้') } else { await type(place, 'Sommut'); await push('ไม่มีในร้าน เพิ่มสินค้าใหม่') }
  if (how === 'copied') {
    await type('ค้นในฐานกลาง', 'Sommut')
    replies['POST /api/central-items/copy'] = [{ after: 'no answer' }]
    await copy('Sommut 1')
  } else {
    await push('พิมพ์เอง')
    await type('ชื่ออังกฤษ', 'Sommut 1')
    await type('หน่วยฐาน', 'ชิ้น')
    replies['POST /api/products'] = [{ after: 'no answer' }]
    await push('เพิ่มสินค้า')
    await push('ไม่บันทึก')
    await push('ทิ้งที่พิมพ์ไว้')
  }
  await push('ปิด')
  if (how === 'copied') await push('ทิ้งที่เลือกไว้')
  expect([dialogs(), lines().length, isOff(check), ...says(maybe('Sommut 1'), `เลข ${unknown} ไม่มีในร้าน`)]).toEqual([0, 1, true, true, from === 'scanned'])
  expect(document.activeElement).toBe(from === 'scanned' ? buttons('เพิ่มสินค้านี้')[0] : fields(place)[0])
  while (buttons('ดูแล้ว').length > 0) await push('ดูแล้ว')
  expect([isOff(check), ...says(maybe('Sommut 1'))]).toEqual([false, false])
})

test('BUY-01/S70 only those that nobody knows of are said, after some of them were sent again', async () => {
  await open()
  await type(place, 'Sommut')
  await push('ไม่มีในร้าน เพิ่มสินค้าใหม่')
  await found()
  replies['POST /api/central-items/copy'] = [{ after: 'no answer' }]
  await copy('Sommut 1', 'Sommut 2')
  await push('เอาออก Sommut 2')
  await push('คัดลอก')
  await push('เสร็จแล้ว')
  expect([lines(), isOff(check), ...says(maybe('Sommut 2'), maybe('Sommut 1'))]).toEqual([['1. Made-up A', '2. Sommut 1'], true, true, false])
})

test('BUY-01/S70 one that is not there after all, is not said', async () => {
  await open()
  await type(place, 'Sommut')
  await push('ไม่มีในร้าน เพิ่มสินค้าใหม่')
  await push('พิมพ์เอง')
  await type('ชื่ออังกฤษ', 'Sommut new')
  await type('หน่วยฐาน', 'ชิ้น')
  replies['POST /api/products'] = ['no answer']
  await push('เพิ่มสินค้า')
  await push('ค้นชื่อนี้ดูก่อน')
  await push('ไม่บันทึก')
  await push('ทิ้งที่พิมพ์ไว้')
  await push('ปิด')
  expect([dialogs(), lines().length, ...says(maybe('Sommut new'), 'มีกล่องที่')]).toEqual([0, 1, false, false])
})

test.each([['bound', true], ['only looked at', false]])('BUY-01/S71 the number that was scanned and a product that the shop has: %s', async (_, isBound) => {
  central[0]!.productId = make('Sommut 1')
  await open()
  await scanIn(place, unknown)
  await push('เพิ่มสินค้านี้')
  await type('ค้นในฐานกลาง', 'Sommut 1')
  await push('เปิดดูสินค้า')
  if (isBound) {
    await push('ยิงบาร์โค้ด')
    await scanIn('บาร์โค้ด', unknown)
    await push('เสร็จแล้ว')
  }
  await push('ปิด')
  await push('ปิด')
  expect([dialogs(), lines(), ...says(`เลข ${unknown} ไม่มีในร้าน`, lacking)]).toEqual([0, isBound ? ['1. Made-up A', '2. Sommut 1'] : ['1. Made-up A'], !isBound, !isBound])
  expect(fields('หน่วย')[1]?.value).toBe(isBound ? JSON.stringify([20, 'เม็ด', 1, 'เม็ด']) : undefined)
  expect(document.activeElement).toBe(isBound ? fields('จำนวนซื้อ')[1] : fields(place)[0])
})

let clock = 0
/** Keys as fast as from a scanner. Not every one ends with Enter. */
async function gun(name: string, code: string, end = ['Enter']) {
  const field = fields(name).at(-1)!
  field.focus()
  clock = Math.max(clock, performance.now()) + 300
  for (const key of [...code, ...end]) {
    const at = (clock += 5)
    await act(async () => { field.dispatchEvent(Object.defineProperty(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }), 'timeStamp', { value: at })) })
    if (key.length === 1) await choose(field, field.value + key)
  }
  await found()
}

test.each([['scanned', '1234567890'], ['scanned', 'MADEUP500'], ['scanned', 'MADEUP(0001) 5'], ['scanned without Enter', 'MADEUP500'], ['typed', '123 456 7890'], ['typed', '(01)08850000000000(17)271231']])('BUY-01/S72 a code that is no barcode of a product is no name, %s: %s', async (how, code) => {
  await open()
  if (how === 'typed') await type(place, code)
  else await gun(place, code, how === 'scanned' ? ['Enter'] : [])
  expect(says(`${code} ไม่ใช่รูปแบบบาร์โค้ดสินค้า`)).toEqual([true])
  await push('ไม่มีในร้าน เพิ่มสินค้าใหม่')
  await found()
  expect([fields('ค้นในฐานกลาง')[0]?.value, buttons('พิมพ์เอง').map((each) => each.textContent)]).toEqual(['', ['พิมพ์เอง']])
  if (how === 'typed') await type('ค้นในฐานกลาง', code)
  else await gun('ค้นในฐานกลาง', code)
  expect([...says('ไม่พบในฐานกลาง', `${code} เป็นรหัส ไม่ใช่ชื่อ`), ...buttons('พิมพ์เอง').map((each) => each.textContent)]).toEqual([true, true, 'พิมพ์เอง'])
})

test.each(['MADEUP500', '999'])('BUY-01/S72 a name with digits that a person typed is a name: %s', async (name) => {
  await open()
  await type(place, name)
  expect(says('ไม่ใช่รูปแบบบาร์โค้ดสินค้า')).toEqual([false])
  await push('ไม่มีในร้าน เพิ่มสินค้าใหม่')
  await found()
  expect([fields('ค้นในฐานกลาง')[0]?.value, buttons('พิมพ์เอง “')[0]?.textContent]).toEqual([name, `พิมพ์เอง “${name}”`])
})

test.each([['sold here', 0], ['not sold here yet', 1]])('BUY-01/S73 no answer about what is %s, and the other one is still seen', async (_, at) => {
  makeB()
  await open()
  replies['GET /api/products'] = [undefined, undefined].map((_none, i) => (i === at ? 'no answer' : { after: ok({ products: [inList(products[1 - at]!)] }) }))
  await type(place, 'Made-up')
  expect([buttons('Made-up A').length, buttons('Made-up B').length, buttons('ไม่มี').length, ...says('ที่เห็นยังไม่ครบ', 'ไม่พบ')]).toEqual([at, 1 - at, 0, true, false])
  await push('ลองใหม่')
  expect([buttons('Made-up A').length, buttons('Made-up B').length, buttons('ไม่มีตัวที่ต้องการ').length, ...says('ที่เห็นยังไม่ครบ')]).toEqual([1, 1, 1, false])
  expect(document.activeElement).toBe(fields(place)[0]) // BUY-01/S77
})

test('BUY-01/S76 once it is known that this shop does not sell it, that is what it says', async () => {
  makeB()
  await open()
  await pick('Made-up B')
  replies['GET /api/products/2'] = ['no answer']
  await push('เปิดดูสินค้านี้')
  await push('ปิด')
  const isUnknown = 'ไม่ทราบว่าสาขานี้เปิดขาย Made-up B ความแรงไม่ทราบ แล้วหรือยัง'
  expect([says(isUnknown), isOff(check)]).toEqual([[true], true])
  await push('เปิดดูสินค้านี้')
  await push('ปิด')
  expect([...says(isUnknown, notSoldB, lacking), isOff(check)]).toEqual([false, true, true, true])
})

test('BUY-01/S77 the focus goes to the field to scan in when what had it is gone', async () => {
  makeB()
  await open()
  await scanIn(place, '2000000000046')
  await push('เปิดดูสินค้านี้')
  replies['GET /api/products/2'] = ['no answer', 'no answer', 'no answer']
  await sell()
  replies['GET /api/barcode'] = ['no answer']
  await push('ปิด')
  expect([dialogs(), ...says('ไม่ทราบว่าเลข 2000000000046 คือสินค้าใด')]).toEqual([0, true])
  expect(document.activeElement).toBe(fields(place)[0])
  await push('ดูแล้ว')
  expect(says('ไม่ทราบว่าเลข')).toEqual([false])
  expect(document.activeElement).toBe(fields(place)[0])
})

test('BUY-01/S78 BUY-01/S57 another product that is opened from what was copied gets no line', async () => {
  make('Made-up C', { units: [{ id: 30, name: 'เม็ด', factor: 1, barcode: unknown }] })
  await open()
  await type(place, 'Sommut 1')
  await push('ไม่มีในร้าน เพิ่มสินค้าใหม่')
  await found()
  await copy('Sommut 1')
  await push('เปิดดูสินค้า')
  replies['POST /api/products/3/units/30/barcodes'] = [{ status: 409, body: { code: 'barcode_taken', message: 'ใช้อยู่แล้ว', at: { productId: 2, tradeName: 'Made-up C', unit: 'เม็ด' } } }]
  await push('ยิงบาร์โค้ด')
  await scanIn('บาร์โค้ด', unknown)
  await push('เปิดดู Made-up C')
  expect(document.querySelectorAll('[role=dialog]')[1]?.textContent).toContain('Made-up C')
  await push('ปิด')
  await push('เสร็จแล้ว')
  expect([dialogs(), lines(), ...says('อยู่ในร่างแล้ว 1 ตัว', lacking)]).toEqual([0, ['1. Made-up A', '2. Sommut 1'], true, false])
})

test('BUY-01/S75 a unit that goes in a page that was opened from the draft is no choice after it', async () => {
  await open()
  await type(place, 'Made-up')
  await push('ไม่มีตัวที่ต้องการ เพิ่มสินค้าใหม่')
  products[0]!.units.shift()
  await push('ปิด')
  expect([...fields('หน่วย')[0]!.querySelectorAll('option')].map((each) => each.textContent).filter((each) => each.includes('('))).toEqual(['กล่อง (10 เม็ด)'])
})

test.each(['typed', 'copied'])('BUY-01/S70 whoever searches as the warning says finds what is there, also with a strength: %s', async (how) => {
  central = [1, 2].map((id) => ({ id, name: `Sommut ${id}`, productId: null, strength: `${id}00 mg` }))
  await open()
  await type(place, 'Sommut')
  await push('ไม่มีในร้าน เพิ่มสินค้าใหม่')
  if (how === 'typed') {
    await push('พิมพ์เอง')
    await type('ชื่ออังกฤษ', 'Sommut 1')
    await type('ข้อความความแรงบนกล่อง', '100 mg')
    await type('หน่วยฐาน', 'ชิ้น')
    replies['POST /api/products'] = [{ after: 'no answer' }]
    await push('เพิ่มสินค้า')
    await push('ไม่บันทึก')
    await push('ทิ้งที่พิมพ์ไว้')
  } else {
    await found()
    replies['POST /api/central-items/copy'] = [{ after: 'no answer' }]
    await copy('Sommut 1', 'Sommut 2')
  }
  await push('ปิด')
  if (how === 'copied') await push('ทิ้งที่เลือกไว้')
  const all = how === 'typed' ? ['Sommut 1'] : ['Sommut 1', 'Sommut 2']
  expect(says('ไม่ทราบว่าเพิ่ม Sommut 1 100 mg', 'ค้นทีละคำ')).toEqual([true, how === 'copied'])
  const told = [...text().matchAll(/“(Sommut[^”]*)”/g)].map(([, word]) => word!)
  expect(told).toEqual(all)
  for (const word of told) {
    await type(place, word)
    expect([buttons(`${word} `).length, buttons('ไม่มีในร้าน').length]).toEqual([1, 0])
  }
  await push('Sommut')
  if (how === 'typed') expect(says(`สาขานี้ยังไม่ได้เปิดขาย ${all[0]}`)).toEqual([true])
  else expect(lines()).toHaveLength(2)
})

test('BUY-01/S71 no answer to the second search holds back the last check', async () => {
  central[0]!.productId = make('Sommut 1')
  await open()
  await scanIn(place, unknown)
  await push('เพิ่มสินค้านี้')
  await type('ค้นในฐานกลาง', 'Sommut')
  await push('เปิดดูสินค้า')
  await push('ปิด')
  await copy('Sommut 2')
  replies['GET /api/barcode'] = ['no answer']
  await push('เสร็จแล้ว')
  const why = 'มีกล่องที่ยิงแล้วไม่ทราบว่าคือสินค้าใด'
  expect([lines(), ...says(`เลข ${unknown}`, why)]).toEqual([['1. Made-up A', '2. Sommut 2'], true, true])
  await push(`ดูแล้ว: ${unknown}`)
  expect(says(why)).toEqual([false])
})

test.each(['may have been added', 'may be sold here'])('BUY-01/S79 nothing was scanned, so the reason beside the last check does not say so: %s', async (what) => {
  makeB()
  await open()
  if (what === 'may be sold here') {
    await pick('Made-up B')
    replies['GET /api/products/2'] = ['no answer']
    await push('เปิดดูสินค้านี้')
  } else {
    await type(place, 'Sommut')
    await push('ไม่มีในร้าน เพิ่มสินค้าใหม่')
    await found()
    replies['POST /api/central-items/copy'] = ['no answer']
    await copy('Sommut 1')
  }
  await push('ปิด')
  if (what === 'may have been added') await push('ทิ้งที่เลือกไว้')
  expect([isOff(check), ...says('มีสินค้าที่ไม่ทราบว่าเพิ่มหรือเปิดขายแล้วหรือยัง ทำตามคำเตือนด้านบนก่อน', 'มีกล่องที่ยิง')]).toEqual([true, true, false])
})

/** Scans a number that nothing has, and copies the first of the central data. How the round goes on is up to the test. */
async function copyForBox(...others: string[]) {
  await scanIn(place, unknown)
  await push('เพิ่มสินค้านี้')
  await type('ค้นในฐานกลาง', 'Sommut')
  await copy('Sommut 1', ...others)
}
const isBox = 'มีกล่องที่ยิงแล้วไม่ทราบว่าคือสินค้าใด'
const refuse2 = { status: 200, body: { items: [{ id: 1, result: 'added', productId: 2 }, { id: 2, result: 'cannot_copy', productId: null }] } }

test.each<[string, () => Promise<void>]>([
  ['one that was there was looked at', async () => {
    central[1]!.productId = make('Sommut 2')
    await copyForBox()
    await push('เพิ่มอีก')
    await type('ค้นในฐานกลาง', 'Sommut')
    await push('เปิดดูสินค้า')
    await push('ปิด')
  }],
  ['one was not taken', async () => {
    make('Sommut 1')
    replies['POST /api/central-items/copy'] = [refuse2]
    await copyForBox('Sommut 2')
  }],
  ['one was chosen and left', async () => {
    await copyForBox()
    await push('เพิ่มอีก')
    await type('ค้นในฐานกลาง', 'Sommut')
    await tick('Sommut 2')
  }],
  ['nobody knows of one', async () => {
    await copyForBox()
    await push('เพิ่มอีก')
    await type('ค้นในฐานกลาง', 'Sommut')
    replies['POST /api/central-items/copy'] = ['no answer']
    await copy('Sommut 2')
  }],
  ['nobody knows of one, which was taken out after that', async () => {
    await copyForBox()
    await push('เพิ่มอีก')
    await type('ค้นในฐานกลาง', 'Sommut')
    replies['POST /api/central-items/copy'] = ['no answer']
    await copy('Sommut 2')
    await push('เอาออก')
  }],
  ['one had a line before', async () => {
    replies['POST /api/central-items/copy'] = [{ status: 200, body: { items: [{ id: 1, result: 'added', productId: make('Sommut 1') }, { id: 2, result: 'already_there', productId: 1 }] } }]
    await copyForBox('Sommut 2')
  }],
])('BUY-01/S121 the number is still of no product, and %s: the last check waits for the box', async (_, goOn) => {
  await open()
  await goOn()
  await push('ปิด')
  for (const name of ['ทิ้งที่เลือกไว้', 'ออก']) if (dialogs() > 0 && buttons(name).length > 0) await push(name)
  for (const name of ['อาจเพิ่มแล้ว', 'Sommut 2']) if (buttons(`ดูแล้ว: ${name}`).length > 0) await push(`ดูแล้ว: ${name}`)
  for (const each of buttons('ดูแล้ว: ')) if (!each.getAttribute('aria-label')?.includes(unknown)) { await click(each); await settle() }
  expect([dialogs(), isOff(check), ...says(`เลข ${unknown} ยังไม่ได้ผูกกับสินค้า`, isBox)]).toEqual([0, true, true, true])
  await scanIn(place, unknown)
  expect(says(`เลข ${unknown} ไม่มีในร้าน`, lacking)).toEqual([true, true])
  products[0]!.units[0]!.barcode = unknown // somebody bound it meanwhile
  const before = lines().length
  await scanIn(place, unknown)
  expect([lines().length - before, ...says(unknown, lacking, isBox)]).toEqual([1, false, false, false])
})

test('BUY-01/S121 who has looked at the box goes on, and nothing waits when all that was chosen has a line', async () => {
  make('Sommut 1')
  await open()
  replies['POST /api/central-items/copy'] = [refuse2]
  await copyForBox('Sommut 2')
  await push('ปิด')
  expect(says(isBox)).toEqual([true])
  await push(`ดูแล้ว: ${unknown}`)
  expect(says(unknown, isBox, lacking)).toEqual([false, false, false])
  central = [3, 4].map((id) => ({ id, name: `Sommut ${id}`, productId: null }))
  await scanIn(place, unknown)
  await push('เพิ่มสินค้านี้')
  await type('ค้นในฐานกลาง', 'Sommut')
  replies['POST /api/central-items/copy'] = [{ status: 200, body: { items: [{ id: 3, result: 'cannot_copy', productId: null }] } }]
  await copy('Sommut 3')
  await push('เพิ่มอีก')
  await type('ค้นในฐานกลาง', 'Sommut')
  await copy('Sommut 3', 'Sommut 4')
  await push('ปิด')
  expect([lines().length, ...says(`เลข ${unknown} ยังไม่ได้ผูกกับสินค้า`, isBox, lacking)]).toEqual([4, true, false, false])
})

test('BUY-01/S122 what is sold here since the search is found as that, and nothing that was typed is lost', async () => {
  makeB()
  central[0] = { id: 1, name: 'Made-up B', productId: 2 }
  await open()
  await type('Lot', 'MADE-UP-L2')
  await type(place, 'Made-up B')
  expect(says(notSoldB, 'Made-up B ความแรงไม่ทราบ · สาขานี้ยังไม่ได้เปิดขาย')).toEqual([false, true])
  await push('ไม่มีตัวที่ต้องการ เพิ่มสินค้าใหม่')
  await found()
  await push('เปิดดูสินค้า')
  await sell()
  await push('ปิด')
  await push('ปิด')
  expect([dialogs(), fields(place)[0]?.value, fields('Lot')[0]?.value, ...says('สาขานี้ยังไม่ได้เปิดขาย')]).toEqual([0, 'Made-up B', 'MADE-UP-L2', false])
  expect(document.activeElement).not.toBe(document.body)
  await push('Made-up B')
  expect(lines()).toEqual(['1. Made-up A', '2. Made-up B'])
})

test('BUY-01/S121 what a person took out before it was sent does not hold back the last check', async () => {
  await open()
  await scanIn(place, unknown)
  await push('เพิ่มสินค้านี้')
  await type('ค้นในฐานกลาง', 'Sommut')
  await tick('Sommut 3')
  await tick('Sommut 3')
  await tick('Sommut 2')
  await push('ต่อไป')
  await settle(650)
  await push('เอาออก')
  await type('ค้นในฐานกลาง', 'Sommut')
  await copy('Sommut 1')
  await push('ปิด')
  expect([dialogs(), lines(), ...says(`เลข ${unknown} ยังไม่ได้ผูกกับสินค้า`, isBox, lacking)]).toEqual([0, ['1. Made-up A', '2. Sommut 1'], true, false, false])
})

/** Opens B from the page that a search for its name opened, and says there that this shop sells it. */
async function sellFromSearch() {
  central[0] = { id: 1, name: 'Made-up B', productId: 2 }
  await type(place, 'Made-up B')
  await push('ไม่มีตัวที่ต้องการ เพิ่มสินค้าใหม่')
  await found()
  await push('เปิดดูสินค้า')
  await sell()
  await push('ปิด')
}

test.each([['one of the two', 1], ['both', 2]])('BUY-01/S122 no answer to %s of the searches after the page closes: the focus is kept', async (_, count) => {
  makeB()
  await open()
  await sellFromSearch()
  replies['GET /api/products'] = Array.from({ length: count }, () => 'no answer' as const)
  await push('ปิด')
  await settle(300)
  expect([dialogs(), fields(place)[0]?.value, buttons('ลองใหม่').length]).toEqual([0, 'Made-up B', 1])
  expect(document.activeElement).not.toBe(document.body)
})

const notSoldC = 'สาขานี้ยังไม่ได้เปิดขาย Made-up C'
test.each(['searched', 'scanned'])('BUY-01/S123 the warning of a product that was %s goes when it has a line, and that of another one stays', async (how) => {
  makeB()
  make('Made-up C', { isInShop: false })
  await open()
  await type(place, 'Made-up C')
  await push('Made-up C')
  await (how === 'searched' ? pick('Made-up B') : scanIn(place, '2000000000046'))
  expect(says(notSoldB, notSoldC)).toEqual([true, true])
  await sellFromSearch()
  await push('ปิด')
  expect(says(notSoldB, notSoldC)).toEqual([true, true]) // it has no line yet
  await push('Made-up B')
  expect([lines(), ...says(notSoldB, notSoldC)]).toEqual([['1. Made-up A', '2. Made-up B'], false, true])
})

test.each(['opened', 'scanned again'])('BUY-01/S123 of two numbers of one product, only the one that was %s has its line', async (how) => {
  makeB(twoCodes)
  await open()
  await pick('Made-up B')
  await scanIn(place, '2000000000046')
  await scanIn(place, '2000000000053')
  if (how === 'opened') {
    await click(buttons('เปิดดูสินค้านี้')[0]!) // of the last one
    await settle()
    await sell()
    await push('ปิด')
  } else {
    products[1]!.isInShop = true
    await scanIn(place, '2000000000053')
  }
  expect([lines(), buttons('ดูแล้ว: สินค้า').length + buttons('ดูแล้ว: Made-up B ความแรง').length, ...says('เลข 2000000000053 ยังไม่ได้เพิ่มบรรทัด', 'เลข 2000000000046 ยังไม่ได้เพิ่มบรรทัด', lacking)]).toEqual([['1. Made-up A', '2. Made-up B'], 1, false, true, true])
})

/** Each box of B that nobody has a line for yet, and whether the last check waits for one. */
const waiting = () => [buttons('ดูแล้ว: Made-up B').length, buttons('ดูแล้ว: 2000000000046').length, buttons('ดูแล้ว: 2000000000053').length, ...says(lacking)]
const twoCodes = { units: [{ id: 20, name: 'เม็ด', factor: 1, barcode: '2000000000046' }, { id: 21, name: 'กล่อง', factor: 10, barcode: '2000000000053' }] }
type Step = 'pick' | 'scan' | 'scan other' | 'look' | 'sold'
const steps: Record<Step, () => Promise<unknown>> = {
  pick: () => pick('Made-up B'), scan: () => scanIn(place, '2000000000046'), 'scan other': () => scanIn(place, '2000000000053'),
  look: async () => { await click(buttons('เปิดดูสินค้านี้')[0]!); await settle(); await push('ปิด') }, // of the last one, so the last check waits for it
  sold: async () => { await sellFromSearch(); await push('ปิด') }, // without a line
}
test.each<[Step[], number, ReturnType<typeof waiting>]>([
  [['pick', 'look', 'scan', 'look', 'sold', 'pick'], 1, [0, 1, 0, true]],
  [['pick', 'look', 'scan', 'look', 'sold', 'scan'], 1, [1, 0, 0, true]],
  [['pick', 'look', 'scan', 'look', 'sold', 'pick', 'scan'], 2, [0, 0, 0, false]],
  [['pick', 'look', 'sold', 'scan'], 1, [1, 0, 0, true]],
  [['scan', 'look', 'sold', 'pick'], 1, [0, 1, 0, true]],
  [['scan', 'look', 'sold', 'scan other'], 1, [0, 1, 0, true]],
  [['pick', 'look', 'sold', 'pick'], 1, [0, 0, 0, false]],
  [['scan', 'look', 'sold', 'scan'], 1, [0, 0, 0, false]],
  [['scan', 'sold', 'pick'], 1, [0, 0, 0, false]],
  [['pick', 'sold', 'scan'], 1, [0, 0, 0, false]],
  [['scan', 'sold', 'scan other'], 1, [0, 1, 0, true]],
  [['scan', 'scan other', 'sold', 'pick'], 1, [0, 1, 1, true]],
  [['pick', 'scan', 'sold', 'pick'], 1, [0, 1, 0, true]],
  [['pick', 'scan', 'sold', 'scan'], 1, [1, 0, 0, true]],
])('BUY-01/S123 BUY-01/S57 one line answers for one box at most: %j', async (all, added, left) => {
  makeB(twoCodes)
  await open()
  for (const step of all) await steps[step]()
  expect([lines().length - 1, ...waiting()]).toEqual([added, ...left])
  for (const each of buttons('ดูแล้ว: ')) { await click(each); await settle() }
  expect(waiting()).toEqual([0, 0, 0, false])
})

test('BUY-01/S123 BUY-01/S57 a line that was made for another box does not answer for the one that was scanned', async () => {
  makeB()
  await open()
  await scanIn(place, '2000000000046')
  replies['POST /api/central-items/copy'] = [{ status: 200, body: { items: [{ id: 1, result: 'already_there', productId: 2 }] } }]
  await copyForBox()
  await push('ปิด')
  expect([lines(), ...waiting()]).toEqual([['1. Made-up A', '2. Made-up B'], 0, 1, 0, true])
})

test('STK-05/S39 the details that open while receiving say how many there are, and no button leaves the receipt', async () => {
  await open()
  await type(place, 'Made-up new')
  await push('ไม่มีในร้าน เพิ่มสินค้าใหม่')
  await found()
  await push('พิมพ์เอง “Made-up new”')
  await type('หน่วยฐาน', 'ชิ้น')
  await push('เพิ่มสินค้า')
  const words = document.querySelector('[aria-label="รายละเอียดสินค้า"]')?.textContent
  expect([words?.includes('ยังไม่เคยรับเข้า'), words?.includes('ดูทุก Lot')]).toEqual([true, false])
})

test('PRD-01/S112 PRD-01/S113 a product that is typed while receiving lists what is left before it can be sold, without receiving', async () => {
  await open()
  await type(place, 'Made-up new')
  await push('ไม่มีในร้าน เพิ่มสินค้าใหม่')
  await found()
  await push('พิมพ์เอง “Made-up new”')
  await type('หน่วยฐาน', 'ชิ้น')
  await push('เพิ่มสินค้า')
  expect([...document.querySelectorAll('[aria-label="ที่เหลือก่อนขายได้"] li')].map((each) => each.textContent)).toEqual(['เปิดขายในสาขานี้เปิดขาย', 'ราคาขาย: ไม่ทราบให้คนที่มีสิทธิ์แก้ราคาขายตั้ง', 'บาร์โค้ด (ไม่บังคับ)ไปยิงบาร์โค้ด'])
})
