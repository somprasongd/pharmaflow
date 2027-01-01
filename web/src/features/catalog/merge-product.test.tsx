// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, type ComponentProps } from 'react'
import { beforeEach, expect, test, vi } from 'vitest'
import type { MergedProduct, Product, ProductDetails, ProductToSell, ProductUnit, TillProduct } from '@/api/api.gen.schemas'
import { choose, click, mount, until } from '@/ui/testing'
import { rowOf } from './central-copy'
import { ProductsPage } from './products-page'

// Every product here is made up. 1 is from a till, 2 is the one that it may be, 3 a drug.
const unit = (id: number, name: string, factor = 1, ...barcodes: string[]): ProductUnit => ({ id, name, factor, isBase: factor === 1, barcodes: barcodes.map((barcode, i) => ({ id: id * 100 + i, barcode, canScan: true, confirmedAt: null, confirmedBy: null })) })
const product = (id: number, tradeName: string, details: Partial<ProductDetails> = {}, more: Partial<Product> = {}): Product => ({
  id, version: 3, canSell: true, cannotSellBecause: [], needsPharmacist: false, checkedAt: null, checkedBy: null, conditionText: null, classConflict: null, pictureId: null, pictureToCheck: false, shop: { version: 1, storagePlace: null, reorderPoint: null, isQuick: false, suspendedBecause: null },
  details: { kind: 'other', legalClass: null, tradeName, nameTh: null, genericName: null, strengthText: 'ใหญ่', dosageForm: null, bottleMl: null, route: null, isKit: false, ingredientsKnown: 'unknown', ingredients: [], manufacturer: null, registrationNo: null, baseUnit: 'ชิ้น', ...details }, ...more,
})
const drug = (id: number, legalClass = 'general') => product(id, 'Made-up drug', { kind: 'drug', legalClass, baseUnit: 'แผง' }, { checkedAt: '2026-12-01T00:00:00Z', checkedBy: 'สมมติ เภสัชกร' })
const add = (productId: number, name: string) => ({ productId, shop: 'สาขาสมมติ', device: 'เครื่องสมมติ 1', saidAt: null, saidBy: null, name, unit: 'ชิ้น', satang: 2550, barcode: null })
const merged = (more: Partial<MergedProduct> = {}): MergedProduct => ({ mergeId: 7, productId: 1, tradeName: 'Made-up till', strengthText: null, unit: 'กล่อง', factor: 12, mergedAt: '2026-12-30T17:05:00Z', mergedBy: 'สมมติ หนึ่ง', needsClassifier: false, needsPharmacist: false, isNoDrug: true, billsWithMainSinceMerge: 1204, ...more })
const reply = (status: number, body?: unknown) => new Response(body === undefined ? null : JSON.stringify(body), { status })
const refuse = (code: string, more = {}) => () => reply(code === 'pharmacist_only' ? 403 : 409, { code, message: `คำของ ${code}`, ...more })

let products: Record<number, Product>
let units: Record<number, ProductUnit[]>
let till: TillProduct
let within: Record<number, MergedProduct[] | 'down'>
let down: Set<number>
/** What the server says to a merge or a split. It takes it when there is nothing. */
let answer: (() => Response | Promise<Response>) | undefined
let sent: [string, unknown][]
beforeEach(() => {
  products = { 1: product(1, 'Made-up till', {}, { fromTill: { saidAt: null, saidBy: null } }), 2: product(2, 'Made-up main', { nameTh: 'ของหลักสมมติ', strengthText: null }, { version: 5 }), 3: drug(3) }
  units = { 1: [unit(11, 'ชิ้น', 1, '2000000000022')], 2: [unit(21, 'ชิ้น'), unit(22, 'กล่อง', 12)], 3: [unit(31, 'แผง')] }
  till = { adds: [add(1, 'Made-up till')], lookedAt: null, lookedBy: null }
  within = {}
  down = new Set()
  answer = undefined
  sent = []
  show = undefined
  vi.stubGlobal('fetch', async (path: string, { method, body }: RequestInit) => {
    const [, number, what] = /^\/api\/products\/(\d+)\/?([\w-]*)$/.exec(new URL(path, 'http://shop.test').pathname) ?? []
    const id = Number(number)
    if (method === 'POST') {
      sent.push([path, JSON.parse(`${body as string}`)])
      if (answer) return answer()
      if (what === 'split') { within[2] = []; return reply(204) }
      products[1] = { ...products[1]!, version: 4, mergedInto: { id: 2, tradeName: 'Made-up main', strengthText: null } }
      return reply(200, { isNowDrug: false })
    }
    if (!id) return reply(200, { products: Object.values(products).map(rowOf) })
    if (down.has(id)) return reply(500, {})
    if (what === 'from-till') return reply(200, till)
    if (what === 'merged') return within[id] === 'down' ? reply(500, {}) : reply(200, { products: within[id] ?? [] })
    if (what === 'units') return reply(200, { version: products[id]!.version, units: units[id] })
    if (what === 'prices') return reply(200, { usesMember: true, usesQuantity: true, units: units[id]!.map((each, i) => ({ ...each, version: 1, readAt: '2026-12-31T00:00:00Z', later: [], now: i === 1 || id === 1 ? [{ id: i + 1, priceType: 'retail', minQty: 1, priceSatang: 45_000, isTotal: false, startsAt: '2026-12-30T17:05:00Z', setAt: '2026-12-30T17:05:00Z', setBy: null }] : [] })) })
    return products[id] ? reply(200, products[id]) : reply(404, { code: 'not_found', message: 'ไม่พบสินค้านี้' })
  })
})

const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 40)) })
const top = () => [...document.querySelectorAll('[role=dialog]')].at(-1)
const says = () => top()?.textContent ?? ''
const button = (name: string) => [...top()?.querySelectorAll('button') ?? []].find((each) => each.textContent === name || each.getAttribute('aria-label') === name)
const push = async (name: string) => { await click(await until(() => button(name) ?? expect.fail(`no button ${name}`))); await settle() }
type Props = Partial<ComponentProps<typeof ProductsPage>>
/** Finds the products that there are. How it searches is of search-pick.tsx. */
const finder: Props['finder'] = (onPick) => <>{[1, 2, 3, 4].map((id) => <button key={id} type="button" onClick={() => onPick({ id } as ProductToSell)}>ค้นพบ {id}</button>)}</>
const stock = { inRow: ({ id }: ProductToSell) => `มี ${id * 10} กัก 1`, inDetails: () => null, problem: () => null }
let show: Awaited<ReturnType<typeof mount>> | undefined
async function open(name: string, props: Props = {}) {
  await show?.(null) // of before in the same test
  show = await mount(<QueryClientProvider client={new QueryClient()}><ProductsPage title="รายการสินค้า" mayEdit mayClassify={false} mayPrice finder={finder} stock={stock} {...props} /></QueryClientProvider>)
  await settle()
  await click(await until(() => [...document.querySelectorAll<HTMLElement>('tbody button')].find((each) => each.textContent.startsWith(name)) ?? expect.fail(`no product ${name}`)))
  await settle()
}
const same = 'เป็นของเดียวกับสินค้าที่มีอยู่'
const merge = 'รวมเป็นตัวเดียวกัน'
async function toMerge(props: Props = {}) { await open('Made-up till', props); await push(same) }
async function pick(id: number, props: Props = {}) { await toMerge(props); await push(`ค้นพบ ${id}`) }
const field = () => top()?.querySelector('select')
const take = async (id: number) => { await choose(field() ?? expect.fail('no units'), `${id}`); await settle() }
const topics = () => Object.fromEntries([...top()?.querySelectorAll('table tbody') ?? []].map((each) => [each.querySelector('th')?.textContent.trim(), [...each.querySelectorAll('td')].map((cell) => cell.textContent)]))
const isOff = (name: string) => button(name)?.hasAttribute('data-disabled')

test('POS-03/S167 what the page knows is offered first with the reason, each once, and nothing is chosen', async () => {
  till = { ...till, lookedAt: '2026-12-31T01:00:00Z', barcodeAt: { productId: 2, tradeName: 'Made-up main', unit: 'ชิ้น' }, adds: [...till.adds, add(2, 'Made-up main'), add(5, 'Made-up till')], likeDrugs: [{ name: 'Made-up drug', productId: 3 }, { name: 'Made-up ingredient' }] }
  await toMerge()
  expect([...top()?.querySelectorAll('li') ?? []].map((each) => each.textContent)).toEqual(['Made-up mainบาร์โค้ดที่ใส่ไว้เป็นของตัวนี้ หน่วย ชิ้น', 'Made-up tillชื่อเดียวกัน เพิ่มจาก เครื่องสมมติ 1', 'Made-up drugยาของร้านที่ชื่อคล้าย'])
  expect([button('ค้นพบ 2') !== undefined, field(), button(merge), sent]).toEqual([true, null, undefined, []])
  await push('ค้นพบ 1')
  expect([says().includes('นี่คือสินค้าตัวเดียวกัน'), field()]).toEqual([true, null])
})

test('POS-03/S167 without a way to find another product there is no button, and a merged one offers the one that it is merged into', async () => {
  await open('Made-up till', { finder: undefined })
  expect([button('ข้อมูลถูกแล้ว') !== undefined, button(same)]).toEqual([true, undefined])
  products[3]!.mergedInto = { id: 2, tradeName: 'Made-up main', strengthText: null }
  await pick(3)
  expect([says().includes('รวมอยู่กับสินค้าอีกตัว'), button(merge)]).toEqual([true, undefined])
  await push('เลือก Made-up main ความแรงไม่ทราบ')
  expect(field()).not.toBeNull()
})

test('POS-03/S168 the two stand next to each other, what is not the same is said in words, and what nobody knows is no difference', async () => {
  units[2] = [unit(21, 'ชิ้น', 1, '2000000000039'), unit(22, 'กล่อง', 12)]
  await pick(2)
  expect(topics()).toEqual({
    'ชื่อ ต่างกัน': ['Made-up till', 'Made-up main\nของหลักสมมติ'], ความแรง: ['ใหญ่', 'ไม่ทราบ'], ชนิดและประเภทยา: ['อื่น ๆ · ไม่ใช่ยา', 'อื่น ๆ · ไม่ใช่ยา'],
    'หน่วย ต่างกัน': ['ชิ้น (หน่วยฐาน)', 'ชิ้น (หน่วยฐาน)\nกล่อง = 12 ชิ้น'], 'บาร์โค้ด ต่างกัน': ['2000000000022 (ชิ้น)', '2000000000039 (ชิ้น)'],
    'ราคาปลีกที่สาขานี้ (บาท) ต่างกัน': ['ชิ้น 450.00', 'ชิ้น ยังไม่ได้ตั้ง\nกล่อง 450.00'], คงเหลือที่สาขานี้: ['มี 10 กัก 1', 'มี 20 กัก 1'],
  })
})

test('POS-03/S168 POS-03/S170 who may not see prices reads that they are not known, and a class that nobody knows is no difference', async () => {
  products[1] = drug(1)
  products[1] = { ...products[1], fromTill: { saidAt: null, saidBy: null }, details: { ...products[1].details, tradeName: 'Made-up till', legalClass: null } }
  await pick(2, { mayClassify: true, mayPrice: false })
  await take(22)
  expect(topics()['ชนิดและประเภทยา']).toEqual(['ยา · ไม่ทราบ', 'อื่น ๆ · ไม่ใช่ยา'])
  expect([topics()['ราคาปลีกที่สาขานี้ (บาท)'], says().includes('ราคา ไม่ทราบ'), says().includes('คุณไม่มีสิทธิ์แก้ราคาขาย')]).toEqual([['ไม่ทราบ', 'ไม่ทราบ'], true, true])
})

test('POS-03/S169 a person says which unit it is, also when both are called the same or there is only one', async () => {
  units[2] = [unit(21, 'ชิ้น')]
  await pick(2)
  expect([field()?.value, isOff(merge), says().includes('เลือกก่อนว่า 1 ชิ้น เท่ากับหน่วยใด')]).toEqual(['', true, true])
  await take(21)
  expect([field()?.value, isOff(merge)]).toEqual(['21', false])
  await push('เลือกตัวอื่น')
  await push('ค้นพบ 2')
  expect(field()?.value).toBe('')
})

test('POS-03/S170 POS-03/S172 it says what comes of it, one press merges, and the page says into which', async () => {
  await pick(2)
  await take(22)
  expect(says()).toContain('รวมแล้วขายเป็น Made-up main ความแรงไม่ทราบ หน่วย กล่อง ราคา 450.00 บาท · บิลเดิมไม่เปลี่ยน')
  expect(says()).not.toContain('นับเป็นยา')
  await push(merge)
  expect(sent).toEqual([['/api/products/1/merge', { version: 3, intoId: 2, intoVersion: 5, unitId: 22 }]])
  expect([document.querySelectorAll('[role=dialog]').length, says().includes('รวมเข้ากับ Made-up main ความแรงไม่ทราบ แล้ว'), button('เปิดดูตัวนั้น') !== undefined]).toEqual([1, true, true])
})

test('POS-03/S172 the next one that waits is one press away, as after it was said to be right', async () => {
  products[4] = product(4, 'Made-up next', {}, { fromTill: { saidAt: null, saidBy: null } })
  units[4] = [unit(41, 'ชิ้น')]
  await pick(2, { search: 'fromTill=true&ids=1&ids=4' })
  await take(21)
  await push(merge)
  await push('ตัวถัดไปในงานค้าง')
  expect(top()?.querySelector('h2')?.textContent).toBe('Made-up next')
})

test('POS-03/S170 what is no drug and goes to one is said to count as a drug, before and after', async () => {
  await pick(3)
  await take(31)
  expect(says()).toContain('รวมแล้วของนี้จะนับเป็นยา')
  answer = () => { products[1] = { ...products[1]!, mergedInto: { id: 3, tradeName: 'Made-up drug', strengthText: null } }; return reply(200, { isNowDrug: true }) }
  await push(merge)
  expect(says()).toContain('ของนี้จึงนับเป็นยาแล้ว')
})
test('POS-03/S170 nothing is said of a main product that somebody said was a drug, and that is none now', async () => {
  products[2] = product(2, 'Made-up main', {}, { fromTill: { saidAt: null, saidBy: null, classSaid: { legalClass: 'general', saidAt: null, saidBy: null } } })
  await pick(2)
  await take(21)
  expect([says().includes('รวมแล้วขายเป็น'), says().includes('จะนับเป็นยา')]).toEqual([true, false])
})

test.each<[string, Partial<ProductDetails>, Partial<Product>, number, boolean]>([
  ['a drug into what is none', { kind: 'drug', legalClass: 'general' }, {}, 2, false],
  ['what may be a drug into what is none', {}, { needsPharmacist: true }, 2, false],
  ['what waits only for its barcode, as only the server knows of which drug', {}, { needsPharmacist: true, fromTill: { saidAt: null, saidBy: null, isBarcodeOfDrug: true } }, 3, true],
  ['of a kind that nobody knows', { kind: null }, {}, 2, false],
  ['a drug into one of another class', { kind: 'drug', legalClass: 'dangerous' }, {}, 3, false],
  ['a drug that somebody at a till said to be of another class', { kind: 'drug', legalClass: 'general' }, { fromTill: { saidAt: null, saidBy: null, classSaid: { legalClass: 'dangerous', saidAt: null, saidBy: null } } }, 3, false],
  ['a drug into the same class that no pharmacist confirmed', { kind: 'drug', legalClass: 'general' }, {}, 4, false],
  ['a herbal into what is none', { kind: 'herbal' }, {}, 2, false],
  ['a drug into the same class that a pharmacist confirmed', { kind: 'drug', legalClass: 'general' }, {}, 3, true],
])('POS-03/S171 who may merge %s', async (_, details, more, into, mayAll) => {
  products[1] = { ...products[1]!, ...more, details: { ...products[1]!.details, ...details } }
  products[4] = { ...drug(4), checkedAt: null, checkedBy: null }
  units[4] = [unit(41, 'แผง')]
  await pick(into)
  expect([button(merge) !== undefined, says().includes('ให้เภสัชกรที่มีเลขใบประกอบทำ')]).toEqual([mayAll, !mayAll])
  await pick(into, { mayClassify: true })
  expect(button(merge)).toBeDefined()
})

test('POS-03/S171 when only the server knows that a pharmacist has to do it, it is said in the same words', async () => {
  await pick(2)
  await take(21)
  answer = refuse('pharmacist_only')
  await push(merge)
  expect([says().includes('ให้เภสัชกรที่มีเลขใบประกอบทำ'), button(merge)]).toEqual([true, undefined])
})

test.each<[code: string, more: object, words: string[]]>([
  ['had_lots', {}, ['เคยรับเข้าสต็อกแล้ว จึงยังรวมไม่ได้', 'กด “ระงับขาย” ที่ตัวนี้ และขาย Made-up main']],
  ['is_main', {}, ['มีสินค้าอื่นรวมอยู่กับสินค้านี้', 'แยกตัวนั้นออก']],
  ['main_cannot_be_sold', {}, ['Made-up main ความแรงไม่ทราบ ยังขายไม่ได้', 'แก้ที่ตัวนั้นให้ขายได้ก่อน']],
  ['of_later', {}, ['คำของ of_later']],
])('POS-03/S191 %s: why it is not merged and what to do instead', async (code, more, words) => {
  await pick(2)
  await take(21)
  answer = refuse(code, more)
  await push(merge)
  for (const each of words) expect(top()?.querySelector('[role=alert]')?.textContent).toContain(each)
  expect(field()?.value).toBe('21')
})

test('POS-03/S191 a main product that cannot be sold is said before anything is sent, and only this shop not selling it is not that', async () => {
  products[2] = { ...products[2]!, canSell: false, cannotSellBecause: ['not_confirmed'] }
  await pick(2)
  expect([says().includes('รอเภสัชกรยืนยัน'), button(merge)]).toEqual([true, undefined])
  await push('เปิดดูตัวนั้น')
  expect(top()?.querySelector('h2')?.textContent).toBe('Made-up main')
  products[2] = { ...products[2], cannotSellBecause: ['suspended', 'not_in_shop'] }
  await pick(2)
  expect(button(merge)).toBeDefined()
})

test('POS-03/S191 POS-03/S170 what comes of a choice and why it is refused are brought where they are seen', async () => {
  const seen: (string | null)[] = []
  vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(function (this: HTMLElement) { seen.push(this.textContent) })
  await pick(2)
  expect(seen).toEqual([])
  await take(22)
  answer = refuse('had_lots')
  await push(merge)
  expect(seen).toEqual([expect.stringContaining('รวมแล้วขายเป็น'), expect.stringContaining('เคยรับเข้าสต็อกแล้ว')])
})

test('POS-03/S229 a main product of a class without a rule to sell it is said to be that', async () => {
  products[3] = drug(3, 'psychotropic2')
  await pick(3, { mayClassify: true })
  expect([says().includes('ยังไม่มีกติกาขายของยาประเภท “วัตถุออกฤทธิ์ประเภท 2”'), says().includes('ไม่ทราบเหตุผล'), button(merge)]).toEqual([true, false, undefined])
  await push('เปิดดูตัวนั้น')
  expect(top()?.querySelector('h2')?.textContent).toBe('Made-up drug')
})

test('POS-03/S228 closed after the server said that others are merged into it, the page has them', async () => {
  await pick(2)
  await take(21)
  within[1] = [merged({ productId: 2, tradeName: 'Made-up other' })]
  answer = refuse('is_main')
  await push(merge)
  await push('ไม่รวม')
  expect([says().includes('สินค้าที่รวมอยู่กับตัวนี้'), button('แยก Made-up other ความแรงไม่ทราบ') !== undefined]).toEqual([true, true])
})

test.each<[string, string | null, string | null, string | undefined]>([
  ['a drug into what is none', 'drug', 'other', 'หน้าขายจะขายของนี้เป็นของทั่วไปที่ไม่ตรวจยา'], ['what nobody knows into what is none', null, 'food', 'หน้าขายจะขายของนี้เป็นของทั่วไปที่ไม่ตรวจยา'],
  ['a drug into a herbal', 'drug', 'herbal', 'ไม่ใช้ด่านตามประเภทยา'], ['a drug into a drug', 'drug', 'drug', undefined], ['no drug into none', 'food', 'other', undefined],
])('POS-03/S227 %s: what it will not be any more is said before, and who may do it can', async (_, kind, into, words) => {
  products[1]!.details = { ...products[1]!.details, kind, legalClass: kind === 'drug' ? 'general' : null }
  products[2]!.details = { ...products[2]!.details, kind: into, legalClass: into === 'drug' ? 'general' : null }
  await pick(2, { mayClassify: true })
  await take(21)
  expect([says().includes('รวมแล้วของนี้จะไม่นับเป็นยา'), !words || says().includes(words), isOff(merge)]).toEqual([!!words, true, false])
})

test('POS-03/S192 the shops that are not ready are named, and that there are others', async () => {
  await pick(2)
  await take(22)
  answer = refuse('main_not_ready', { shops: ['สาขาสมมติ ก', 'สาขาสมมติ ข'], isElsewhere: true })
  await push(merge)
  expect(says()).toContain('สาขาสมมติ ก และ สาขาสมมติ ข และ สาขาอื่นที่คุณเข้าไม่ได้ ยังขาย Made-up main ความแรงไม่ทราบ หน่วย กล่อง ไม่ได้')
})

test('POS-03/S193 a barcode on another unit is said first, with the way to take it off', async () => {
  units[1] = [unit(11, 'ชิ้น'), unit(12, 'โหล', 12, '2000000000046')]
  await toMerge()
  expect([says().includes('มีบาร์โค้ดอยู่ที่หน่วย โหล'), button('ค้นพบ 2')]).toEqual([true, undefined])
  await push('ถอดบาร์โค้ดของหน่วยนั้น')
  answer = () => reply(204)
  await push('ถอดบาร์โค้ด')
  expect(says()).toContain('ถอด 2000000000046 แล้ว')
})

test('POS-03/S193 so is one that only the server knows of', async () => {
  await pick(2)
  await take(21)
  answer = refuse('barcode_on_unit', { at: { productId: 1, tradeName: 'Made-up till', unit: 'ลัง' } })
  await push(merge)
  expect(says()).toContain('มีบาร์โค้ดอยู่ที่หน่วย ลัง')
})

test('POS-03/S194 somebody changed it: what there is now is shown, what was chosen stays when it is the same, and nothing is sent by itself', async () => {
  await pick(2)
  await take(22)
  products = { ...products, 1: { ...products[1]!, version: 8 }, 2: product(2, 'Made-up main anew', {}, { version: 9 }) }
  answer = refuse('changed')
  await push(merge)
  expect([says().includes('มีคนแก้ข้อมูลไปก่อน ครั้งนี้จึงยังไม่ได้รวม'), says().includes('Made-up main anew'), field()?.value, sent.length]).toEqual([true, true, '22', 1])
  units[2] = [unit(21, 'ชิ้น'), unit(22, 'กล่อง', 10)]
  await push(merge)
  expect([sent[1], field()?.value, isOff(merge)]).toEqual([['/api/products/1/merge', { version: 8, intoId: 2, intoVersion: 9, unitId: 22 }], '', true])
  down.add(2)
  await take(21)
  await push(merge)
  expect([says().includes('โหลดค่าตอนนี้ไม่ได้'), isOff(merge)]).toEqual([true, true])
  down.clear()
  await push('โหลดค่าตอนนี้')
  expect(isOff(merge)).toBe(false)
})

test.each([1, 2])('POS-03/S226 the smallest unit of product %s has another name now: which unit it is has to be said again', async (id) => {
  await pick(2)
  await take(22)
  products[id] = { ...products[id]!, version: 9, details: { ...products[id]!.details, baseUnit: 'อัน' } }
  answer = refuse('changed')
  await push(merge)
  expect([field()?.value, isOff(merge), says().includes('เลือกหน่วยใหม่')]).toEqual(['', true, true])
})

test('POS-03/S194 somebody merged it first: the page says into which', async () => {
  await pick(2)
  await take(21)
  answer = () => { products[1] = { ...products[1]!, mergedInto: { id: 3, tradeName: 'Made-up drug', strengthText: '5 mg' } }; return refuse('merged')() }
  await push(merge)
  expect([document.querySelectorAll('[role=dialog]').length, says().includes('มีคนรวมเข้ากับ Made-up drug 5 mg ไปก่อนแล้ว')]).toEqual([1, true])
})

test('POS-03/S195 two presses send one request, and after a lost answer just that one is sent again', async () => {
  await pick(2)
  await take(22)
  let lose: ((is: Response) => void) | undefined
  answer = () => new Promise((done) => { lose = done })
  await act(async () => { button(merge)?.click(); button(merge)?.click() })
  await settle()
  expect(sent).toHaveLength(1)
  await act(async () => { lose?.(reply(502)) })
  await settle()
  expect([says().includes('ไม่ทราบว่ารวมแล้วหรือยัง'), top()?.querySelector('[role=alert]'), button('เลือกตัวอื่น')]).toEqual([true, null, undefined])
  await take(21)
  expect(field()?.value).toBe('22')
  answer = undefined
  await push('กดรวมอีกครั้ง')
  expect(sent[1]).toEqual(sent[0])
  expect(says()).toContain('รวมเข้ากับ Made-up main ความแรงไม่ทราบ แล้ว')
})

test('POS-03/S195 closed without an answer, the page loads how it is now', async () => {
  await pick(2)
  await take(22)
  answer = () => { products[1] = { ...products[1]!, mergedInto: { id: 2, tradeName: 'Made-up main', strengthText: null } }; return reply(502) }
  await push(merge)
  await push('ปิด')
  expect([says().includes('รวมเข้ากับ Made-up main ความแรงไม่ทราบ แล้ว'), button(same)]).toEqual([true, undefined])
})

test('POS-03/S196 POS-03/S197 the main product says what is merged into it, and splitting says first what stays', async () => {
  within[2] = [merged(), merged({ mergeId: 8, productId: 5, tradeName: 'Made-up other', mergedBy: null, needsClassifier: true })]
  await open('Made-up main')
  expect(says()).toContain('Made-up till ความแรงไม่ทราบ1 หน่วยของตัวนั้นเท่ากับ 1 กล่อง · รวมเมื่อ 31 ธ.ค. 2569 00:05 โดย สมมติ หนึ่ง')
  expect([says().includes('โดย คนของสาขาอื่น'), says().includes('แยกได้เฉพาะเภสัชกร'), button('แยก Made-up other ความแรงไม่ทราบ')]).toEqual([true, true, undefined])
  await push('แยก Made-up till ความแรงไม่ทราบ')
  expect(says()).toContain('มีบิลของ Made-up main ความแรงไม่ทราบ 1,204 ใบตั้งแต่รวม บิลเหล่านั้นอยู่ที่ตัวนี้ต่อ')
  expect(sent).toEqual([])
  await push('แยก')
  expect(sent).toEqual([['/api/products/1/split', { mergeId: 7 }]])
  expect([says().includes('แยก Made-up till ความแรงไม่ทราบ แล้ว'), says().includes('สินค้าที่รวมอยู่กับตัวนี้')]).toEqual([true, false])
})

test('POS-03/S196 POS-03/S197 nothing is merged: no such part. Nobody knows: it says so. A lost answer of a split is not that it was not done', async () => {
  await open('Made-up main')
  expect(says()).not.toContain('สินค้าที่รวมอยู่')
  within[2] = 'down'
  await open('Made-up main')
  expect(says()).toContain('ไม่ทราบว่ามีสินค้าใดรวมอยู่กับตัวนี้')
  within[2] = [merged({ needsClassifier: true, billsWithMainSinceMerge: 0 })]
  await open('Made-up main', { mayClassify: true })
  await push('แยก Made-up till ความแรงไม่ทราบ')
  expect(says()).toContain('สาขานี้ยังไม่มีบิลของ Made-up main ความแรงไม่ทราบ ตั้งแต่รวม แยกแล้ว')
  answer = () => reply(502)
  await push('แยก')
  expect([says().includes('ไม่ทราบว่าแยกแล้วหรือยัง'), button('โหลดค่าตอนนี้') !== undefined]).toEqual([true, true])
})

test.each([['drug', true, true], ['drug', false, false], ['other', true, false], ['drug', false, false, true]])('POS-03/S197 POS-03/S236 splitting from a main product that is %s says that it is sold as no drug again, or that it waits', async (kind, isNoDrug, isTold, needsPharmacist = false) => {
  products[2] = product(2, 'Made-up main', { kind })
  within[2] = [merged({ isNoDrug, needsPharmacist })]
  await open('Made-up main')
  await push('แยก Made-up till ความแรงไม่ทราบ')
  expect([says().includes('แยกแล้วตัวนั้นขายเป็นของตัวเอง'), says().includes('แยกแล้วตัวนั้นขายไม่ได้จนกว่าเภสัชกรยืนยัน'), says().includes('ขายเป็นของทั่วไปที่ไม่ตรวจยา')]).toEqual([!needsPharmacist, needsPharmacist, isTold])
})

test('POS-03/S198 of one that was merged nothing can be changed, its units are still read, and the main one is one press away', async () => {
  products[1] = { ...products[1]!, mergedInto: { id: 2, tradeName: 'Made-up main', strengthText: null } }
  units[1]!.push(unit(12, 'โหล', 12, '2000000000046'))
  await open('Made-up till', { mayClassify: true })
  expect([...top()?.querySelectorAll('button') ?? []].map((each) => each.getAttribute('aria-label') ?? each.textContent)).toEqual(['ปิด', 'เปิดดูตัวนั้น', 'ปิด'])
  expect([says().includes('2000000000046'), top()?.querySelector('input')]).toEqual([true, null])
  await push('เปิดดูตัวนั้น')
  expect(top()?.querySelector('h2')?.textContent).toBe('Made-up main')
})

test('POS-03/S199 the keyboard goes on from what was chosen when its button goes', async () => {
  await toMerge()
  const found = button('ค้นพบ 2')
  await act(async () => { found?.focus() })
  await push('ค้นพบ 2')
  expect([document.activeElement?.textContent, field()?.value]).toEqual(['Made-up main ความแรงไม่ทราบ', ''])
})
