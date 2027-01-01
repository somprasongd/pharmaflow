// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { readFileSync } from 'node:fs'
import { act } from 'react'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import type { BillContent, KeptBill } from '@/local/bill'
import type { billStore } from '@/local/bill-store'
import { drugSet, made } from '@/local/drug-sample'
import { asProduct } from '@/local/added-products'
import { isAdded, uuidOf, type NewProduct } from '@/local/new-product'
import { openBills } from '@/local/open-bill'
import { keepSaleData, type Held } from '@/local/sale-pull'
import type { AskedDrugs } from '@/local/drug-store'
import { saleStore, type Asked } from '@/local/sale-store'
import { openStore } from '@/local/store'
import { codeOf, lot, people, price, setOf, staffName, thing } from '@/samples/sale'
import { choose, click, find, mount, pass, press, scan, until } from '@/ui/testing'
import { drugsIn } from './label-choice'
import { ourDay, TillPage } from './till-page'

/** For the next sale, and once: the bill is kept, and no answer comes. */
const crash = vi.hoisted(() => ({ isLost: false }))
vi.mock('@/local/bill-store', async (original) => {
  const real = await original<{ billStore: typeof billStore }>()
  return { ...real, billStore: (opened: Parameters<typeof billStore>[0]) => {
    const its = real.billStore(opened)
    return { ...its, sell: async (sale: Parameters<typeof its.sell>[0]) => {
      const { isLost } = crash
      crash.isLost = false
      const sold = await its.sell(sale)
      if (isLost) throw new Error('made up')
      return sold
    } }
  } }
})

// Every name, price and number is made up (samples/sale.tsx).
const till = { shopId: 1, deviceId: 1 }
type ProductDrugs = NonNullable<ReturnType<typeof drugSet>['data']>['products'][number]
const [codeA, codeB, codeC, codeD] = ['2000000000022', '2000000000039', '2000000000046', '2000000000053'] as const
const names = { 1: 'Demo Alpha (สมมติ)', 2: 'Demo Beta (สมมติ)' }
const server: { products: ReturnType<typeof thing>[]; isUp: boolean; hasDrugs: boolean; sets: number; drugs: ProductDrugs[] } = { products: [], isUp: true, hasDrugs: true, sets: 1, drugs: [] }
const answer = () => ({ ...setOf(server.products, server.products.map(({ id }) => lot(id, id))), serverTime: Date.now(), productCount: server.products.length, lotCount: server.products.length })
const drugsNow = () => {
  const { data, ...its } = drugSet({ deviceId: 1, version: `v${server.sets}` })
  return { ...its, data: { ...data!, products: [...data!.products.filter(({ id }) => !server.drugs.some((each) => each.id === id)), ...server.drugs], ingredients: [...data!.ingredients, made(99, { nameEn: 'Fakecillin' })] } }
}
beforeEach(() => {
  localStorage.clear()
  Object.assign(server, { products: [thing(1, names[1]), thing(2, names[2], { cannotSellBecause: ['suspended'] })], isUp: true, hasDrugs: true, sets: 1, drugs: [] })
  crash.isLost = false
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('fetch', (async (url: string) => {
    if (!server.isUp) throw new TypeError('net')
    const drugs = drugsNow()
    return url === '/api/sale-set' ? new Response(JSON.stringify(answer())) : url === '/api/bill-series' ? new Response(JSON.stringify({ ...till, series: 'A', isLast: true }))
      : url.startsWith('/api/sale-set/drugs') && server.hasDrugs ? new Response(JSON.stringify(drugs)) : new Response('{}', { status: url.endsWith('changes') ? 422 : 503 })
  }) as typeof fetch)
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance'] })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

const text = () => document.body.textContent
const dialog = () => document.querySelector('[role=dialog]')?.textContent ?? ''
const shows = (check: () => void | Promise<void>) => until(async () => { await act(async () => {}); await check() })
const button = (name: string) => [...document.querySelectorAll('button')].find((each) => each.textContent.startsWith(name))
const field = (label: string) => find<HTMLInputElement>(`#${CSS.escape([...document.querySelectorAll('[role=dialog] label')].find((each) => each.textContent.startsWith(label))!.getAttribute('for')!)}`)
const answers = () => [...document.querySelectorAll<HTMLElement>('[role=dialog] [role=radio]')]
const lines = () => [...document.querySelectorAll<HTMLElement>('[data-line]')].map((row) => [Object.values({ ...names, a: 'ของสมมติ ก', b: 'กล่องสมมติ' }).find((name) => row.textContent.includes(name)), row.querySelector('input')?.value])
/** Types in the search, and waits until it looked. */
const seek = async (typed: string) => { await choose(find<HTMLInputElement>('[role=combobox]'), typed); await pass(150) }
const total = () => find('[aria-label=ต้องชำระ]').lastChild!.textContent
function database() {
  const opened = openStore()
  onTestFinished(() => opened.db.close())
  return { opened, added: opened.db.table('added'), bills: () => opened.db.table<KeptBill>('bills').orderBy('id').toArray().then((all) => all.toSorted((a, b) => a.seq - b.seq)) }
}
const ready = () => shows(() => { expect(document.querySelector('[role=combobox]')).toBeTruthy(); expect(text()).not.toContain('ชุดเลขบิล') })
async function open({ who = 0, bills = openBills(), day = ourDay() } = {}) {
  const page = (its: number | null) => (its === null ? null : <TillPage {...till} deviceCode="A" bills={bills} person={people[its]!} staffName={staffName} day={day} />)
  const show = await mount(page(who))
  await ready()
  return { bills, close: () => show(null), as: async (its: number) => { await show(null); await show(page(its)); await ready() } }
}
async function fill({ name, satang = '15', unit }: { name?: string; satang?: string; unit?: string }, kind: number | null = 0) {
  if (name !== undefined) await choose(field('ชื่อสินค้า'), name)
  await choose(field('ราคาขาย'), satang)
  if (unit !== undefined) await choose(field('หน่วย'), unit)
  if (kind !== null) await click(answers()[kind]!)
}
const confirm = () => click(button('เพิ่มแล้วใส่')!)
/** From a barcode that the shop does not have. */
async function create(code: string, name: string, satang?: string) {
  await scan(code)
  await click(button('เพิ่มเป็นสินค้าใหม่')!)
  await fill({ name, ...(satang && { satang }) })
  await confirm()
  await shows(() => expect(dialog()).toBe(''))
}
async function pay() {
  for (const key of ['F4', 'Enter']) await press(key)
  await shows(() => expect(dialog()).toContain('เริ่มบิลใหม่'))
  await press('Enter')
  await shows(() => expect(dialog()).toBe(''))
}
/** What the server makes of one that was added here. */
const ofServer = (its: NewProduct, id: number, satang: number): (typeof server.products)[number] => { const { added: _, ...real } = asProduct(its); return { ...real, id, tillId: uuidOf(its.id), units: [{ ...real.units[0]!, id: id * 10, prices: [price(satang)] }] } }
const time = () => /ข้อมูลขายล่าสุด [^ก-ฮ]*\S+ \S+ [\d:]+/.exec(text())?.[0]
/** As if another tab got it from the server. */
async function newer(products: typeof server.products) {
  server.products = products
  server.sets++
  const store = saleStore(database().opened)
  const before = time()
  // First, as the page reads both once the set is another one.
  if (server.drugs.length) expect(await store.drugs.take(drugsNow(), (await store.drugs.asking()) as AskedDrugs)).toEqual({ is: 'saved' })
  expect(await store.take({ ...answer(), serverTime: Date.now() + server.sets * 60_000, position: server.sets }, (await store.asking()) as Asked)).toEqual({ is: 'saved' })
  // The page has it once it says another time.
  await shows(() => expect(time()).not.toBe(before))
}

test('POS-03/S29 POS-03/S38 POS-03/S40 without the net two new products go in the bill with what the shop has, and the next bill finds them by barcode and by name', async () => {
  await open()
  server.isUp = false
  await scan(codeOf(1))
  await create(codeA, 'ของสมมติ ก')
  expect([lines(), text().includes('ไม่พบ Barcode')]).toEqual([[[names[1], '1'], ['ของสมมติ ก', '1']], false])
  await seek('3*กล่องสมมติ')
  await click(button('เพิ่มเป็นสินค้าใหม่')!)
  expect([field('ชื่อสินค้า').value, field('หน่วย').value]).toEqual(['กล่องสมมติ', 'ชิ้น'])
  await fill({ satang: '20.50', unit: 'ขวด' })
  await confirm()
  await shows(() => expect(lines()).toEqual([[names[1], '1'], ['ของสมมติ ก', '1'], ['กล่องสมมติ', '3']]))
  await scan(codeA)
  await pay()
  await scan(codeA)
  expect(text()).not.toContain('ไม่พบ Barcode')
  await seek('กล่องสมมติ')
  await press('Enter')
  await click(document.querySelector<HTMLElement>('[data-line] [aria-label^="เอา "]')!)
  await pay()
  await scan(codeOf(1))
  await pay()

  const [first, second, third] = (await database().bills()).map(({ content }) => content)
  const { newProductLine, newProducts: [sample] } = JSON.parse(readFileSync(`${import.meta.dirname}/../../../../test/cases/sent-bill.json`, 'utf8')) as { newProductLine: BillContent['lines'][number]; newProducts: object[] }
  const [a, b] = first!.newProducts!
  expect([a, b]).toEqual([{ ...sample, id: a!.id, at: expect.stringMatching(/^\d{4}-\d\d-\d\dT[\d:.]+\+07:00$/) }, { ...a, id: b!.id, name: 'กล่องสมมติ', unit: 'ขวด', satang: 2_050, barcode: null, at: b!.at }])
  expect(a!.id).not.toBe(b!.id)
  expect(first!.lines[0]).toMatchObject({ product: 1, unit: 10, name: names[1] })
  expect(first!.lines[0]).not.toHaveProperty('newProduct')
  expect(first!.lines[1]).toEqual({ ...newProductLine, newProduct: a!.id })
  expect(first!.lines[2]).toEqual({ ...newProductLine, newProduct: b!.id, name: 'กล่องสมมติ', unitName: 'ขวด', qty: 3, normal: 6_150, total: 6_150 })
  expect([second!.lines.map(({ newProduct }) => newProduct), second!.newProducts, 'newProducts' in third!]).toEqual([[b!.id], [b], false])
})

test('POS-03/S30 what the shop has is sold as before, and nobody is asked to add it, nor what is not sold now', async () => {
  const { as } = await open()
  for (const typed of ['Demo Alpha', 'Demo Beta']) {
    await seek(typed)
    await shows(() => expect(text()).toContain(typed === 'Demo Beta' ? 'ขายไม่ได้' : 'พบ 1 รายการ'))
    expect(button('เพิ่มเป็นสินค้าใหม่')).toBeUndefined()
  }
  await seek('')
  await scan(codeOf(1))
  expect([lines(), dialog()]).toEqual([[[names[1], '1']], ''])
  // Of somebody else.
  await scan(codeA)
  expect(button('เพิ่มเป็นสินค้าใหม่')).toBeTruthy()
  await as(1)
  await scan(codeA)
  await shows(() => expect(text()).toContain('ไม่พบ Barcode'))
  expect(button('เพิ่มเป็นสินค้าใหม่')).toBeUndefined()
})

test.each([
  ['nobody answered', { name: 'ของสมมติ ก' }, null, 'ตอบก่อนว่าเป็นยาหรือไม่'],
  ['it is a drug', { name: 'ของสมมติ ก' }, 1, 'ให้เภสัชกรเพิ่ม'], ['nobody is sure', { name: 'ของสมมติ ก' }, 2, 'ให้เภสัชกรเพิ่ม'],
  ['it has the name of an ingredient', { name: 'FAKECILLIN 500 mg' }, 0, 'ให้เภสัชกรเพิ่ม'],
  ['there is no name', { name: ' ' }, 0, 'ใส่ชื่อสินค้า'], ['the name is too long', { name: 'ก'.repeat(201) }, 0, 'ไม่เกิน 200'], ['a barcode is in the name', { name: `ของสมมติ${codeB}` }, 0, 'มีเลขเหมือน Barcode'],
  ['there is no unit', { name: 'ของสมมติ ก', unit: '' }, 0, 'ใส่หน่วย'], ['the unit is too long', { name: 'ของสมมติ ก', unit: 'ก'.repeat(51) }, 0, 'ไม่เกิน 50'], ['a barcode is in the unit', { name: 'ของสมมติ ก', unit: codeB }, 0, 'มีเลขเหมือน Barcode'],
  ['there is no price', { name: 'ของสมมติ ก', satang: '' }, 0, 'ใส่ราคาขาย'], ['the price is 0', { name: 'ของสมมติ ก', satang: '0' }, 0, 'ต้องมากกว่า 0'], ['the price is too high', { name: 'ของสมมติ ก', satang: '1000000.01' }, 0, 'ไม่เกิน 1,000,000'], ['a barcode is the price', { name: 'ของสมมติ ก', satang: '96385074' }, 0, 'เหมือนเลข Barcode'],
  ['the shop has the name', { name: ' demo  alpha (สมมติ)' }, 0, 'ร้านมีสินค้านี้แล้ว'],
] as const)('POS-03/S31 POS-03/S32 POS-03/S33 POS-03/S35 nothing is added when %s', async (_, its, kind, why) => {
  await open()
  await scan(codeA)
  await click(button('เพิ่มเป็นสินค้าใหม่')!)
  expect(answers().map((each) => each.getAttribute('aria-checked'))).toEqual(['false', 'false', 'false'])
  await fill(its, kind)
  await confirm()
  expect([dialog().includes(why), lines(), await database().added.count()]).toEqual([true, [], 0])
})

test('POS-03/S33 POS-03/S34 the longest name and unit and the highest price are taken, and a wrong barcode is left out and told before', async () => {
  await open()
  await scan('9000000000002')
  await click(button('เพิ่มเป็นสินค้าใหม่')!)
  expect(dialog()).toContain('จะเพิ่มโดยไม่มี Barcode')
  await fill({ name: 'ก'.repeat(200), unit: 'ข'.repeat(50), satang: '1,000,000' })
  await confirm()
  await shows(() => expect(total()).toBe('1,000,000.00'))
  expect(await database().added.toArray()).toEqual([expect.objectContaining({ barcode: null, satang: 100_000_000 })])
})

test('POS-03/S35 what the shop has, or was added here, is offered instead, and one that is not sold says why', async () => {
  await open()
  await create(codeA, 'ของสมมติ ก')
  for (const [name, code] of [[names[1], codeB], ['ของสมมติ ก', codeC]] as const) {
    await scan(code)
    await click(button('เพิ่มเป็นสินค้าใหม่')!)
    await choose(field('ชื่อสินค้า'), name)
    await click(button('ใส่ 1 ')!)
  }
  expect(lines()).toEqual([['ของสมมติ ก', '2'], [names[1], '1']])
  await scan(codeD)
  await click(button('เพิ่มเป็นสินค้าใหม่')!)
  await choose(field('ชื่อสินค้า'), names[2])
  expect([dialog().includes('ร้านมีสินค้านี้แล้ว'), button('ใส่ 1 ')]).toEqual([true, undefined])
  expect(await database().added.count()).toBe(1)
})

test.each(['ชื่อสินค้า', 'ราคาขาย', 'หน่วย'])('POS-03/S36 a scan with the focus on %s confirms nothing, leaves nothing there, and is told', async (label) => {
  await open()
  await scan(codeA)
  await click(button('เพิ่มเป็นสินค้าใหม่')!)
  await fill({ name: 'ของสมมติ ก' })
  const before = field(label).value
  await act(async () => field(label).focus())
  await scan(codeB)
  expect([field(label).value, dialog().includes('ยังไม่ได้ใส่สินค้าที่ยิง'), lines(), await database().added.count()]).toEqual([before, true, [], 0])
  await act(async () => answers()[0]!.focus())
  await scan(codeB)
  expect([dialog() !== '', lines()]).toEqual([true, []])
})

test('POS-03/S37 a product that cannot be kept is not in the bill, and what was typed is still there for another try', async () => {
  await open()
  await scan(codeA)
  await click(button('เพิ่มเป็นสินค้าใหม่')!)
  await fill({ name: 'ของสมมติ ก' })
  const real = IDBObjectStore.prototype.add
  const spy = vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(function (this: IDBObjectStore, ...its) {
    if (this.name === 'added') throw new DOMException('', 'QuotaExceededError')
    return real.apply(this, its)
  })
  await confirm()
  await shows(() => expect(dialog()).toContain('ยังไม่ได้เพิ่ม พื้นที่ของเครื่องนี้เต็ม'))
  expect([field('ชื่อสินค้า').value, lines()]).toEqual(['ของสมมติ ก', []])
  spy.mockRestore()
  await confirm()
  await shows(() => expect(lines()).toEqual([['ของสมมติ ก', '1']]))
})

test('POS-03/S39 POS-03/S43 new products stay with their lines when the bill waits, the page is closed, the screen is locked and somebody else sells on', async () => {
  const page = await open()
  await scan(codeOf(1))
  await create(codeA, 'ของสมมติ ก')
  await create(codeB, 'กล่องสมมติ', '20')
  await scan(codeB)
  const all = [[names[1], '1'], ['ของสมมติ ก', '1'], ['กล่องสมมติ', '2']]
  expect(lines()).toEqual(all)
  await click(button('พักบิล')!)
  await shows(() => expect(total()).toBe('0.00'))
  // One that nobody can read, as on a disk that is damaged.
  await database().added.add({ ...till, id: 2 ** 52 + 5, name: 7 })
  await page.close()
  const second = await open()
  await click(button('ที่พัก')!)
  await shows(() => expect(button('เรียกกลับ')).toBeTruthy())
  await click(button('เรียกกลับ')!)
  await shows(() => expect([lines(), total()]).toEqual([all, '100.00']))
  await second.close()
  const again = await open()
  await shows(() => expect(lines()).toEqual(all))
  await again.as(1)
  await click(button('รับช่วงบิลนี้มาขายต่อ')!)
  await click(document.querySelector<HTMLElement>('[data-line="2"] [aria-label^="เอา "]')!)
  await act(async () => find('[data-line="3"] input').focus())
  await choose(find<HTMLInputElement>('[data-line="3"] input'), '5')
  await act(async () => find('[role=combobox]').focus())
  expect([lines(), total()]).toEqual([[[names[1], '1'], ['กล่องสมมติ', '5']], '145.00'])
  await pay()
  const { content } = (await database().bills())[0]!
  expect([content.seller, content.total, content.lines.map(({ name, newProduct }) => [name, newProduct]), content.newProducts?.map(({ id, name, by }) => [id, name, by])]).toEqual([2, 14_500, [[names[1], undefined], ['กล่องสมมติ', expect.any(String)]], [[content.lines[1]!.newProduct, 'กล่องสมมติ', 1]]])
})

test('POS-03/S41 once the server has it only that one is found, the open bill goes on with it, and a new price waits for whoever sells', async () => {
  await open()
  await create(codeA, 'ของสมมติ ก')
  await create(codeB, 'กล่องสมมติ')
  const [a] = await database().added.toArray() as NewProduct[]
  const isA = a!.barcode === codeA
  await newer([...server.products, ofServer(a!, 17, 1_900)])
  await shows(() => expect(text()).toContain('ข้อมูลเปลี่ยนระหว่างขาย 1 ข้อ'))
  expect(lines()).toEqual([['ของสมมติ ก', '1'], ['กล่องสมมติ', '1']])
  await scan(a!.barcode!)
  expect(lines()).toEqual([['ของสมมติ ก', isA ? '2' : '1'], ['กล่องสมมติ', isA ? '1' : '2']])
  await press('F4')
  await pass(750)
  await click(button('รับทราบ 1 ข้อที่เปลี่ยน')!)
  await pass(750)
  await press('Escape')
  await pay()
  const { content } = (await database().bills())[0]!
  expect(content.lines.map(({ product, newProduct }) => [product, !!newProduct]).toSorted()).toEqual([[0, true], [17, false]])
  expect(content.newProducts).toHaveLength(1)
})

test('POS-03/S41 a bill that is being paid when the server has it stays what it was, and is sold as the new product', async () => {
  await open()
  await create(codeA, 'ของสมมติ ก')
  await create(codeB, 'กล่องสมมติ', '20')
  await press('F4')
  await shows(() => expect(dialog()).toContain('รับเงิน'))
  const added = await database().added.toArray() as NewProduct[]
  await newer([...server.products, ...added.map((its, i) => ofServer(its, 17 + i, 9_900))])
  await press('Enter')
  await shows(() => expect(dialog()).toContain('เริ่มบิลใหม่'))
  const { content } = (await database().bills())[0]!
  expect([content.total, content.lines.map(({ product, newProduct }) => [product, content.newProducts?.find(({ id }) => id === newProduct)?.name])]).toEqual([3_500, [[0, 'ของสมมติ ก'], [0, 'กล่องสมมติ']]])
  await press('Enter')
  await scan(codeA)
  await shows(() => expect(total()).toBe('99.00'))
})

const isLost = async () => { crash.isLost = true; for (const key of ['F4', 'Enter']) await press(key); await shows(() => expect(text()).toContain('ไม่รู้ว่าบิลนี้ขายแล้วหรือยัง')); await click(button('กลับไปที่บิล')!) }
test('POS-03/S41 POS-03/S45 a bill that nobody knows the end of stays what it was when the server has its product, also after the page was closed, and is not sold twice', async () => {
  const page = await open()
  await create(codeA, 'ของสมมติ ก')
  const [its] = await database().added.toArray() as NewProduct[]
  await isLost()
  await newer([...server.products, ofServer(its!, 17, 9_900)])
  expect([total(), text().includes('ข้อมูลเปลี่ยนระหว่างขาย')]).toEqual(['15.00', false])
  await pay()
  await page.close()
  await open()
  const bills = await database().bills()
  expect([total(), bills.map(({ content }) => [content.total, content.lines.map(({ product, newProduct }) => [product, newProduct])])]).toEqual(['0.00', [[1_500, [[0, uuidOf(its!.id)]]]]])
})
test.each(['is closed', 'is put aside', 'is locked', 'gets another set'])('POS-03/S45 what was sold before in a new product is told until it is out, when the server has it and the page %s', async (what) => {
  let page = await open()
  const again = async () => { await page.close(); page = await open() }
  await create(codeA, 'ของสมมติ ก')
  const [its] = await database().added.toArray() as NewProduct[]
  await isLost()
  await scan(codeOf(1))
  for (const key of ['F4', 'Enter']) await press(key)
  await shows(() => expect(dialog()).toContain('ของในตะกร้ายังไม่ได้ขาย'))
  await pass(1_000)
  await press('Enter')
  const before = server.products
  await newer([...before, ofServer(its!, 17, 1_500)])
  const [sold] = await database().bills()
  const isTold = (is = true) => shows(() => expect([text().includes('ของบางอย่างในบิลนี้ขายไปแล้ว'), text().includes(sold!.no), total()]).toEqual([is, is, is ? '60.00' : '45.00']))
  if (what === 'is locked') await page.as(0)
  if (what === 'gets another set') await newer([...before, ofServer(its!, 17, 1_700)])
  if (what === 'is put aside') {
    await click(button('พักบิล')!)
    await shows(() => expect(total()).toBe('0.00'))
    await click(button('ที่พัก')!)
    await shows(() => expect(button('เรียกกลับ')).toBeTruthy())
    await click(button('เรียกกลับ')!)
    await isTold()
  }
  await again()
  await isTold()
  await again()
  await isTold()
  await click(document.querySelector<HTMLElement>('[aria-label^="เอา ของสมมติ ก"]')!)
  await isTold(false)
  expect(lines()).toEqual([[names[1], '1']])
})

test('POS-03/S46 one product of the shop that is damaged on the disk is left out, and the page to sell on opens with all others', async () => {
  const page = await open()
  await create(codeA, 'ของสมมติ ก')
  await page.close()
  server.isUp = false
  await database().opened.db.table('products').put({ id: 2, tradeName: names[2] })
  const day = ourDay()
  day.tell(true)
  await open({ day })
  await scan(codeOf(1))
  await scan(codeA)
  expect(lines()).toEqual([['ของสมมติ ก', '2'], [names[1], '1']])
})

const told = 'ชื่อสินค้าในบิลเปลี่ยนตามรายการของร้าน'
test('POS-03/S47 another name of the real one is told once and stops nothing, and a barcode that nobody confirmed changes no line', async () => {
  const page = await open()
  await create(codeA, 'ของสมมติ ก')
  const [its] = await database().added.toArray() as NewProduct[]
  const { tillId: _, ...other } = ofServer(its!, 17, 1_500)
  const real = (isConfirmed: boolean) => ({ ...other, tradeName: 'กล่องสมมติ', units: [{ ...other.units[0]!, barcodes: [{ barcode: codeA, isConfirmed }] }] })
  const before = server.products
  await newer([...before, real(false)])
  expect([lines(), text().includes(told)]).toEqual([[['ของสมมติ ก', '1']], false])
  await newer([...before, real(true)])
  await shows(() => expect([lines(), text().includes(`${told}ของสมมติ ก เป็น กล่องสมมติ`)]).toEqual([[['กล่องสมมติ', '1']], true]))
  await page.close()
  await open()
  expect([lines(), text().includes(told)]).toEqual([[['กล่องสมมติ', '1']], false])
  await pay()
  expect((await database().bills())[0]!.content.lines.map(({ product }) => product)).toEqual([17])
})

test('POS-03/S48 a product that is added while a newer set is being read leaves that set out no more than itself', async () => {
  await open()
  const { opened } = database()
  const store = saleStore(opened)
  let [goOn, isSlow] = [() => {}, false]
  const gate = new Promise<void>((resolve) => { goOn = resolve })
  let held: Held | undefined
  const slow = { ...store, read: async (who: Parameters<typeof store.read>[0]) => { const its = await store.read(who); if (isSlow) await gate; return its } }
  const stop = keepSaleData({ store: slow, shopId: 1, tell: (its) => { held = its } })
  onTestFinished(stop)
  await shows(() => expect(held?.set).toBeTruthy())
  server.isUp = false
  isSlow = true
  expect(await store.take({ ...answer(), position: 9 }, (await store.asking()) as Asked)).toEqual({ is: 'saved' })
  await pass(20)
  const its: NewProduct = { id: 2 ** 52 + 7, name: 'ของสมมติ ก', unit: 'ชิ้น', satang: 1_500, barcode: null, by: 1, at: Date.now() }
  expect(await stop.add(its)).toEqual({ is: 'saved' })
  expect([held?.set?.position, held?.set?.products.some(({ id }) => id === its.id)]).toEqual([1, true])
  await pass(20)
  goOn()
  await shows(() => expect([held?.set?.position, held?.set?.products.some(({ id }) => id === its.id)]).toEqual([9, true]))
})

test.each([
  ['only other shops sell', {}, {}, true], ['is a drug', {}, { kind: 'drug' }, false], ['is of a kind that nobody knows', {}, { kind: null }, false], ['has the name of a drug', {}, { namedLikeDrug: true }, false],
  ['was suspended', { cannotSellBecause: ['suspended'] }, {}, false],
])('POS-03/S49 when the real one %s', async (_, more, kind, maySell) => {
  await open()
  await create(codeA, 'ของสมมติ ก')
  const [its] = await database().added.toArray() as NewProduct[]
  const real = ofServer(its!, 17, 1_500)
  await newer([...server.products, { ...real, tillId: undefined, cannotSellBecause: ['not_in_shop'], product: { ...real.product, ...kind }, ...more } as typeof real])
  await scan(codeA)
  if (maySell) {
    expect(lines()).toEqual([['ของสมมติ ก', '2']])
    await pay()
    expect((await database().bills())[0]!.content.lines.map(({ product, newProduct }) => [product, newProduct])).toEqual([[0, uuidOf(its!.id)]])
  } else {
    expect(lines()).toEqual([['ของสมมติ ก', '1']])
    await press('F4')
    expect([dialog().includes('ยังรับเงินไม่ได้'), dialog().includes('รับเงินสด'), await database().bills()]).toEqual([true, false, []])
  }
})

test('POS-03/S50 a barcode behind the name or the unit is refused, a name of more than 100 letters is found again, and what was typed in another order of signs is kept', async () => {
  await open()
  const long = `ของสมมติ ${'ก'.repeat(120)}`
  await create(codeA, long)
  await scan(codeB)
  await click(button('เพิ่มเป็นสินค้าใหม่')!)
  await fill({ name: long })
  expect(dialog()).toContain('ร้านมีสินค้านี้แล้ว')
  await fill({ name: 'กล่องสมมติ', unit: 'ชิ้น96385074' })
  await confirm()
  expect([dialog().includes('มีเลขเหมือน Barcode'), await database().added.count()]).toEqual([true, 1])
  await fill({ name: 'กล่องสมมติ96385074', unit: 'ชิ้น' })
  await confirm()
  expect([dialog().includes('มีเลขเหมือน Barcode'), await database().added.count()]).toEqual([true, 1])
  // Each round of the signs in order changes this one again.
  await fill({ name: 'กล่องสมมติ ก\u0E48\u0E34\u0E48\u0E34' })
  await confirm()
  await shows(() => expect(dialog()).toBe(''))
  expect(((await database().added.toArray()) as unknown[]).every(isAdded)).toBe(true)
})

test('POS-03/S50 without data of drugs the dialog says that it cannot compare the name, and the product is added', async () => {
  server.hasDrugs = false
  await open()
  await scan(codeA)
  await click(button('เพิ่มเป็นสินค้าใหม่')!)
  expect(dialog()).toContain('ยังไม่มีข้อมูลยา จึงตรวจไม่ได้')
  await fill({ name: 'ของสมมติ ก' })
  await confirm()
  await shows(() => expect(lines()).toEqual([['ของสมมติ ก', '1']]))
})

test('POS-03/S51 a product is still kept when the screen is locked while that goes on', async () => {
  const page = await open()
  await scan(codeA)
  await click(button('เพิ่มเป็นสินค้าใหม่')!)
  await fill({ name: 'ของสมมติ ก' })
  button('เพิ่มแล้วใส่')!.click()
  await page.close()
  await shows(async () => expect(await database().added.count()).toBe(1))
})

test('POS-03/S44 a new product takes a discount, and is on the receipt', async () => {
  await open()
  // Alone, so that nothing else can take it.
  await create(codeA, 'ของสมมติ ก')
  await click(button('ส่วนลดท้ายบิล')!)
  await pass(20)
  await choose(field('ส่วนลด'), '5')
  await click(button('ใช้ส่วนลด')!)
  await pass(20)
  expect(total()).toBe('10.00')
  for (const key of ['F4', 'Enter']) await press(key)
  await shows(() => expect(dialog()).toContain('เริ่มบิลใหม่'))
  await pass(300)
  await click(button('ใบเสร็จ')!)
  await shows(() => expect(find('[aria-label^=ตัวอย่างใบเสร็จ]').textContent).toMatch(/ของสมมติ ก.*15\.00.*10\.00/))
  const { content } = (await database().bills())[0]!
  expect([content.total, content.lines.map(({ normal, discount, newProduct }) => [normal, discount, newProduct === content.newProducts?.[0]?.id])]).toEqual([1_000, [[1_500, 500, true]]])
})

test('POS-03/S42 POS-03/S44 new products go with the data of a device that was revoked, a bill that was not sent still says all of them, and none of it is a drug on the labels', async () => {
  await open()
  await create(codeA, 'ของสมมติ ก')
  await create(codeB, 'กล่องสมมติ')
  await pay()
  const { opened, added, bills } = database()
  const store = saleStore(opened)
  const set = await store.read({ shopId: 1 })
  const bill = (await bills())[0]!
  expect(drugsIn(bill, set as Extract<typeof set, { is: 'ready' }>)).toEqual([])
  await store.belongTo({ shopId: 1, deviceId: 2 })
  expect([await added.count(), (await bills())[0]!.content.newProducts]).toEqual([0, bill.content.newProducts])
  expect(bill.content.newProducts?.map(({ name }) => name)).toEqual(['ของสมมติ ก', 'กล่องสมมติ'])
})

/** Of the server: the first product of the shop is the same thing as this one from now on, and has its barcode. */
const mainOf = (its: { id: number; tillId?: string | undefined }, code: string, more: Partial<(typeof server.products)[number]> = {}) => {
  const [first] = server.products
  const units = first!.units.map((unit, i) => (i ? { ...unit, barcodes: [...unit.barcodes, { barcode: code, isConfirmed: true }] } : unit))
  // As much as a box of it.
  return [{ ...first!, units, replaces: [{ productId: its.id, tillId: its.tillId, unitId: 11, factor: 10 }], ...more }, ...server.products.slice(1).filter(({ id }) => id !== its.id)]
}
const notice = 'สินค้าในบิลเป็นตัวเดียวกับสินค้าของร้าน'
const accept = async () => { await press('F4'); await pass(750); await click(button('รับทราบ')!); await pass(750); await press('Escape') }

test('POS-03/S140 POS-03/S142 POS-03/S150 the product that was added here is sold as the main one, also after the page was closed, in another tab and without the net, until it is another product again', async () => {
  const page = await open()
  await create(codeA, 'ของสมมติ ก')
  const [its] = await database().added.toArray() as NewProduct[]
  const before = server.products
  const real = ofServer(its!, 17, 1_500)
  await newer(mainOf(real, codeA))
  await shows(() => expect([lines(), text().split(notice).length]).toEqual([[[names[1], '1']], 2]))
  expect(text()).toContain(`${notice}ของสมมติ ก 1 ชิ้น เป็น ${names[1]} 500 mg 1 กล่อง`)
  await accept()
  // Another set with nothing new for it, and the page once more.
  await newer(server.products)
  await page.close()
  server.isUp = false
  const day = ourDay()
  day.tell(true)
  const again = await open({ day })
  expect([lines(), total(), text().includes('ข้อมูลเปลี่ยนระหว่างขาย'), text().includes(notice)]).toEqual([[[names[1], '1']], '400.00', false, false])
  await scan(codeA)
  expect([lines(), total()]).toEqual([[[names[1], '2']], '800.00'])
  await seek('ของสมมติ ก')
  await shows(() => expect(text()).toContain('ไม่มี "ของสมมติ ก" ในสินค้าของร้าน'))
  await seek('')
  await pay()
  expect((await database().bills())[0]!.content).toMatchObject({ total: 80_000, lines: [{ product: 1, unit: 11, factor: 10, qty: 2 }] })
  await scan(codeA)
  await again.close()
  server.isUp = true
  await open()
  await newer([...before, real])
  expect(lines()).toEqual([[names[1], '1']])
  await scan(codeA)
  expect(lines()).toEqual([[names[1], '1'], ['ของสมมติ ก', '1']])
})

test.each(['this device', 'the shop'])('POS-03/S145 a bill with the number of %s that was put aside, or that a closed page left, comes back as the main one, with every line', async (whose) => {
  let page = await open()
  await create(codeA, 'ของสมมติ ก')
  const real = ofServer((await database().added.toArray() as NewProduct[])[0]!, 17, 40_000)
  if (whose === 'the shop') { await newer([...server.products, real]); await accept() }
  await scan(codeOf(1))
  await click(button('พักบิล')!)
  await shows(() => expect(total()).toBe('0.00'))
  await newer(mainOf(real, codeA))
  await click(button('ที่พัก')!)
  await shows(() => expect(button('เรียกกลับ')).toBeTruthy())
  await click(button('เรียกกลับ')!)
  await shows(() => expect([lines(), total()]).toEqual([[[names[1], '1'], [names[1], '1']], '445.00']))
  // As a page leaves it that closed before the new set came.
  await page.close()
  const store = database().opened
  await store.db.table('carts').toCollection().modify((row: { cart: { lines: { productId: number; unitId: number }[]; seen: { productId: number; units: { id: number }[] }[] } }) => {
    const [id, unit] = [17, 170]
    row.cart.lines = [{ ...row.cart.lines[0]!, productId: id, unitId: unit }]
    row.cart.seen = [{ ...row.cart.seen[0]!, productId: id, units: [{ ...row.cart.seen[0]!.units[0]!, id: unit }] }]
  })
  page = await open()
  await shows(() => expect([lines(), text().includes('ไม่ได้กลับมา')]).toEqual([[[names[1], '1']], false]))
})

const asA = (product: Partial<ReturnType<typeof thing>['product']>, id = 20) => { const its = thing(id, id === 20 ? 'Demo Same (สมมติ)' : names[1]); return { ...its, product: { ...its.product, ...product } } }
const general = { kind: 'drug', legalClass: 'general', hasIngredient: true } as const
/** 20 is the same as 1 from now on, and the data of drugs do not have it any more. */
const merge = (product: Parameters<typeof asA>[0], of: Partial<ProductDrugs> = {}) => { server.drugs = [{ ...allIn(1), ...of }]; return newer([{ ...asA(product, 1), replaces: [{ productId: 20, unitId: 10, factor: 1 }] }]) }
const allIn = (id: number): ProductDrugs => ({ id, ingredientsKnown: 'complete', ingredientIds: [1], area: 'systemic', isChecked: true })
const noneIn: Partial<ProductDrugs> = { ingredientsKnown: 'unknown', ingredientIds: [] }
/** Without its lot: what the set has of that is another one after it. */
const shown = () => find('[data-line]').textContent.replace(/Lot \S+ หมดอายุ (ไม่ทราบ|[\d/]+)/, '')

const unsaid = (kind: 'herbal' | 'supplement') => ({ kind, hasIngredient: null })
test.each([['is being paid', true], ['has no known end', false]].flatMap(([what, isPaying]) => [
  { what, isPaying, of: 'a drug', was: general, is: general }, { what, isPaying, of: 'a herbal', was: unsaid('herbal'), is: unsaid('herbal') }, { what, isPaying, of: 'a supplement', was: unsaid('supplement'), is: unsaid('supplement') }, { what, isPaying, of: 'a thing that is a drug now', was: {}, is: general },
]))('POS-03/S210 POS-03/S212 a bill with $of that $what keeps the name that was seen, and the page stands still', async ({ isPaying, was, is }) => {
  server.products = [thing(1, names[1]), asA(was)]
  server.drugs = [{ ...allIn(20), ...(was !== general && noneIn) }]
  await open()
  await newer(server.products)
  await scan(codeOf(20))
  const [name, isSold] = [shown().slice(0, 30), 'kind' in was]
  if (isPaying) { await press('F4'); await shows(() => expect(dialog()).toContain('เงินสด')) } else await isLost()
  await merge(is, is === general ? {} : noneIn)
  if (!isPaying) expect([name.startsWith('Demo Same (สมมติ) 500 mg'), shown().slice(0, 30), shown().includes('ความแรง')]).toEqual([true, name, false])
  for (const key of isPaying ? ['Enter'] : isSold ? ['F4', 'Enter'] : ['F4']) await press(key)
  await shows(() => expect(dialog()).toContain(isSold ? 'เริ่มบิลใหม่' : 'อาจเป็นยา'))
  const sold = (await database().bills()).map(({ content }) => content.lines.map(({ product, name: its }) => [product, its.replace(' 500 mg', '')]))
  expect(sold).toEqual(isPaying && !isSold ? [] : [[[20, 'Demo Same (สมมติ)']]])
})

const isAllergic = async () => {
  await press('a', { alt: true, code: 'KeyA' })
  const group = [...document.querySelectorAll<HTMLElement>('[role=radiogroup]')].find((each) => document.getElementById(each.getAttribute('aria-labelledby')!)?.textContent === 'แพ้ยา')!
  await click([...group.querySelectorAll<HTMLElement>('[role=radio]')].find((each) => each.textContent === 'มี')!)
  await choose(find<HTMLInputElement>('[role=dialog] [role=combobox]'), 'หัวข้อสมมติ')
  await pass(120)
  await click(find('[role=dialog] [role=option]'))
  await press('Escape')
}
test.each([['its ingredients are known', {}, null], ['nobody knows all that is in it', { ingredientsKnown: 'partial' }, 'รอเภสัชกร'], ['nobody knows what is in it', { ingredientsKnown: 'unknown', ingredientIds: [] }, 'รอเภสัชกร']] as const)('POS-03/S211 an allergy to a drug of a bill that may have been sold is still warned of, or stops it, once it is the same as another one and %s', async (_, of, says) => {
  server.products = [thing(1, names[1]), asA(general)]
  server.drugs = [allIn(20)]
  await open()
  await newer(server.products)
  await scan(codeOf(20))
  await isLost()
  await isAllergic()
  expect(text()).toContain('· พบคำเตือน ·')
  await merge(general, of as Partial<ProductDrugs>)
  if (!says) return expect([text().includes('· พบคำเตือน ·'), shown().startsWith('Demo Same')]).toEqual([true, true])
  await press('F4')
  await shows(() => expect(dialog()).toContain(says))
})

test.each([['merged', false], ['merged', true], ['split', false], ['split', true]])('POS-03/S216 a drug that is %s between the two answers is still warned of, also when it may have been sold: %s', async (how, mayBeSold) => {
  const [two, one] = [[asA(general, 1), asA(general)], [{ ...asA(general, 1), replaces: [{ productId: 20, unitId: 10, factor: 1 }] }]]
  const [before, after] = how === 'merged' ? [two, one] : [one, two]
  server.drugs = [allIn(1), allIn(20)]
  await open()
  await newer(before)
  await scan(codeOf(how === 'merged' ? 20 : 1))
  if (mayBeSold) await isLost()
  await isAllergic()
  // First only what is known of drugs is new, and then the set too.
  for (const products of [before, after]) {
    server.drugs = [allIn(1), { ...allIn(20), area: null }]
    await newer(products)
    expect(text()).toContain('· พบคำเตือน ·')
  }
})

test('POS-03/S216 a thing without any drug in it is paid on, whatever is known of the main one', async () => {
  server.products = [thing(1, names[1]), asA({ hasIngredient: null })]
  server.drugs = [{ ...allIn(20), ...noneIn }]
  await open()
  await newer(server.products)
  await scan(codeOf(20))
  await press('F4')
  await shows(() => expect(dialog()).toContain('เงินสด'))
  server.drugs = [1, 20].map((id) => ({ ...allIn(id), ingredientsKnown: 'none', ingredientIds: [] }))
  await newer([{ ...thing(1, names[1]), replaces: [{ productId: 20, unitId: 10, factor: 1 }] }])
  await press('Enter')
  await shows(() => expect(dialog()).toContain('เริ่มบิลใหม่'))
})

test.each([['this device', 'is being paid'], ['the shop', 'is being paid'], ['this device', 'has no known end'], ['the shop', 'has no known end']])('POS-03/S147 a bill with the number of %s that %s stays as it is, and is sold once', async (whose, what) => {
  await open()
  await create(codeA, 'ของสมมติ ก')
  const its = (await database().added.toArray() as NewProduct[])[0]!
  const real = ofServer(its, 17, 1_500)
  // It has lots then, and the set that has the main one instead of it has none of them.
  if (whose === 'the shop') await newer([...server.products, real])
  if (what === 'is being paid') { await press('F4'); await shows(() => expect(dialog()).toContain('รับเงิน')) } else await isLost()
  await newer(mainOf(real, codeA))
  if (what === 'is being paid') await press('Enter')
  else {
    expect([lines(), total(), text().includes('ข้อมูลเปลี่ยนระหว่างขาย'), text().includes(notice)]).toEqual([[['ของสมมติ ก', '1']], '15.00', false, false])
    await scan(codeA)
    await shows(() => expect([lines(), text().includes('ของนี้อาจขายไปแล้ว')]).toEqual([[['ของสมมติ ก', '1']], true]))
    for (const key of ['F4', 'Enter']) await press(key)
  }
  await shows(() => expect(dialog()).toContain('เริ่มบิลใหม่'))
  const bills = await database().bills()
  expect(bills.map(({ content }) => [content.total, content.lines.map(({ product, newProduct, name, qty, picked }) => [product, newProduct, picked, name, qty])])).toEqual([[1_500, [[...(whose === 'the shop' ? [17, undefined, [{ lot: 17, qty: 1 }]] : [0, uuidOf(its.id), null]), 'ของสมมติ ก', 1]]]])
  await press('Enter')
  await scan(codeA)
  await shows(() => expect(total()).toBe('400.00'))
})
