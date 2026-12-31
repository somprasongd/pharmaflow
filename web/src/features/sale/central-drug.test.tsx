// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { act } from 'react'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import type { billStore } from '@/local/bill-store'
import type { CentralDrug } from '@/local/central-drugs'
import { uuidOf, type NewProduct } from '@/local/new-product'
import { openBills } from '@/local/open-bill'
import { openStore } from '@/local/store'
import { codeOf, lot, people, price, setOf, staffName, thing } from '@/samples/sale'
import { choose, click, find, mount, pass, press, scan, until } from '@/ui/testing'
import { ourDay, TillPage } from './till-page'

/** For the next sale, and once: the bill is kept, and no answer comes. */
const crash = vi.hoisted(() => ({ isLost: false }))
vi.mock('@/local/bill-store', async (original) => {
  const real = await original<{ billStore: typeof billStore }>()
  return { ...real, billStore: (opened: Parameters<typeof billStore>[0]) => {
    const its = real.billStore(opened)
    return { ...its, sell: async (sale: Parameters<typeof its.sell>[0]) => {
      const isNow = crash.isLost
      crash.isLost = false
      const sold = await its.sell(sale)
      if (isNow) throw new Error('made up')
      return sold
    } }
  } }
})

// What the program knows of drugs, asked from the page to sell on (test/scenarios/POS-03.md, from S52 on). Every name, price and number is made up.
const till = { shopId: 1, deviceId: 1 }
const [codeA, codeB, codeC, codeD] = ['2000000000022', '2000000000039', '2000000000046', '2000000000053'] as const
const dangerous = { ...thing(0, '').product, kind: 'drug', legalClass: 'dangerous', hasIngredient: true } as const
const central = (id: number, tradeName: string, more: Partial<CentralDrug> = {}): CentralDrug => ({
  id, kind: 'drug', tradeName, nameTh: null, genericName: null, strengthText: '5 mg', dosageForm: 'tablet', route: null, manufacturer: `โรงงานสมมติ ${id}`, registrationNo: null, legalClass: 'dangerous', registeredClass: null, labelClass: null,
  classSources: 'unknown', conditionText: null, ingredientsKnown: 'unknown', baseUnit: 'เม็ด', productId: null, ...more,
})
interface Sent { url: string; body: Record<string, unknown> }
/** price: of the smallest unit of 40, which is the copy. */
const server = { isUp: true, isMute: false, items: [] as CentralDrug[], products: [] as ReturnType<typeof thing>[], sent: [] as Sent[], silentAt: '', isKept: true, isMore: false, copy: { unit: 'เม็ด', price: null as number | null, more: {} as Partial<ReturnType<typeof thing>> }, isCopied: false }
const answer = () => {
  const { copy: { unit, price: satang, more }, products, isCopied } = server
  const its = thing(40, 'Demo Central B (สมมติ)', { product: dangerous, strengthText: '5 mg', ...more })
  const all = [...products, ...(isCopied && server.isKept ? [{ ...its, units: [{ ...its.units[0]!, name: unit, barcodes: [], prices: satang === null ? [] : [price(satang)] }] }] : [])]
  return { ...setOf(all, all.map(({ id }) => lot(id, id))), serverTime: Date.now(), productCount: all.length, lotCount: all.length }
}
const say = (its: unknown, status = 200) => new Response(status === 204 ? null : JSON.stringify(its), { status })
async function onServer(url: string, options: RequestInit = {}) {
  if (!server.isUp) throw new TypeError('net')
  const body = options.method === 'POST' && typeof options.body === 'string' ? JSON.parse(options.body) as Record<string, unknown> : null
  if (body && !url.endsWith('changes')) server.sent.push({ url, body })
  if (server.silentAt && url.startsWith(server.silentAt)) return say({}, 503)
  if (url === '/api/sale-set') return say(answer())
  if (url === '/api/bill-series') return say({ ...till, series: 'A', isLast: true })
  if (url.startsWith('/api/central-items?')) {
    if (server.isMute) return new Promise<Response>(() => {})
    const q = new URL(url, 'http://shop.test').searchParams.get('q')!
    return say({ items: server.items.filter(({ tradeName }) => tradeName.includes(q)), ...(server.isMore && { next: 'made-up' }), namesDrug: server.items.some(({ kind, tradeName }) => kind === 'drug' && tradeName === q) })
  }
  if (url === '/api/central-items/copy') {
    const result = server.isCopied ? 'already_there' : 'added'
    server.isCopied = true
    return say({ items: [{ id: (body!.items as { id: number }[])[0]!.id, productId: 40, result }] })
  }
  if (url === '/api/products/40/prices') return say({ units: [{ id: 400, name: server.copy.unit, factor: 1, isBase: true, version: 3, readAt: '2026-12-30T09:00:00+07:00', later: [], now: server.copy.price === null ? [] : [{ priceType: 'retail', minQty: 1, priceSatang: server.copy.price }] }] })
  if (url.startsWith('/api/products/40/')) {
    server.copy.price = body!.priceSatang as number
    return say(null, 204)
  }
  return say({}, url.endsWith('changes') ? 422 : 503)
}
beforeEach(() => {
  localStorage.clear()
  Object.assign(server, { isUp: true, isMute: false, silentAt: '', isKept: true, isCopied: false, sent: [], isMore: false, copy: { unit: 'เม็ด', price: null, more: {} }, products: [thing(1, 'Demo Alpha (สมมติ)')], items: [central(3, 'Demo Central A (สมมติ)'), central(4, 'Demo Central B (สมมติ)'), central(5, 'Demo Central Food (สมมติ)', { kind: 'food' })] })
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('fetch', onServer as typeof fetch)
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance'] })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

const text = () => document.body.textContent
const dialog = () => document.querySelector('[role=dialog]')?.textContent ?? ''
const shows = (check: () => void | Promise<void>) => until(async () => { await act(async () => {}); await check() })
const button = (name: string) => [...document.querySelectorAll('button')].find((each) => each.textContent.startsWith(name))
const label = (name: string) => [...document.querySelectorAll('[role=dialog] label')].find((each) => each.textContent.startsWith(name))
const field = (name: string) => find<HTMLInputElement>(`#${CSS.escape(label(name)!.getAttribute('for')!)}`)
const lines = () => [...document.querySelectorAll<HTMLElement>('[data-line]')].map((row) => [/Demo \w+(?: [AB])?|ของสมมติ [กข]/.exec(row.textContent)?.[0], row.querySelector('input')?.value])
const added = () => { const { db } = openStore(); onTestFinished(() => db.close()); return db.table('added').toArray() }
const sentTo = (part: string) => server.sent.filter(({ url }) => url.includes(part)).map(({ body }) => body)
const search = async () => { await click(button('ค้นในข้อมูลยากลาง')!); await shows(() => expect(dialog()).not.toContain('กำลังค้นหา')) }

async function open({ mayAddDrug = true, bills = openBills() } = {}) {
  const show = await mount(<TillPage {...till} deviceCode="A" bills={bills} person={people[0]!} staffName={staffName} day={ourDay()} mayAddDrug={mayAddDrug} />)
  await shows(() => { expect(document.querySelector('[role=combobox]')).toBeTruthy(); expect(text()).not.toContain('ชุดเลขบิล') })
  return () => show(null)
}
async function ask(code: string, name: string, satang = '12.50') {
  await scan(code)
  await click(button('เพิ่มเป็นสินค้าใหม่')!)
  await choose(field('ชื่อสินค้า'), name)
  await choose(field('ราคาขาย'), satang)
}
const plain = async () => { await click(find('[role=dialog] [role=radio]')); await click(button('เพิ่มแล้วใส่')!) }
async function create(code: string, name: string) {
  await ask(code, name)
  await plain()
  await shows(() => expect(dialog()).toBe(''))
}
/** Looks for both, and takes the second. */
async function pick(code: string = codeB) {
  await ask(code, 'Demo Central', '300')
  await search()
  await click(button('Demo Central B')!)
  // It was typed for another unit.
  if (label('หน่วยเล็กที่สุด')) { expect(field('ราคาขาย').value).toBe(''); await choose(field('ราคาขาย'), '12.50') }
}

test('POS-03/S53 POS-03/S54 a drug of the central data goes in the bill with a new product and one of the shop, for the price on the button, and waits for a pharmacist', async () => {
  await open()
  await scan(codeOf(1))
  await create(codeA, 'ของสมมติ ก')
  await choose(find<HTMLInputElement>('[role=combobox]'), '3*')
  await pick()
  expect([dialog().includes('Demo Central Food'), dialog().includes('จะเพิ่มยา Demo Central B (สมมติ) 5 mg'), dialog().includes('โรงงานสมมติ 4'), dialog().includes('ยังไม่ผูกกับยานี้'), field('หน่วย').readOnly, dialog().includes('ไม่แน่ใจ')]).toEqual([false, true, true, true, true, false])
  await click(button('เพิ่มยาแล้วใส่ 3 เม็ด')!)
  await shows(() => expect([dialog(), lines()]).toEqual(['', [['Demo Alpha', '1'], ['ของสมมติ ก', '1'], ['Demo Central B', '3']]]))
  expect(sentTo('copy')).toEqual([{ items: [{ id: 4, baseUnit: 'เม็ด' }], sellHere: true, confirm: false }])
  expect(sentTo('/api/products/40/')).toEqual([{ version: 3, readAt: '2026-12-30T09:00:00+07:00', unit: 'เม็ด', baseUnit: 'เม็ด', priceType: 'retail', minQty: 1, priceSatang: 1_250, isTotal: false }])
  // 45, 12.50 and three times 12.50.
  expect(find('[aria-label=ต้องชำระ]').lastChild!.textContent).toContain('95.00')
  expect((await added()).length).toBe(1)
  await press('F4')
  await pass(50)
  expect([dialog().includes('เงินสด'), text().includes('เภสัชกร')]).toEqual([false, true])
})

test('POS-03/S54 of a drug without a unit whoever adds it says the smallest one, and nothing is guessed', async () => {
  server.items = [central(4, 'Demo Central B (สมมติ)', { baseUnit: null })]
  await open()
  await pick()
  expect([field('หน่วยเล็กที่สุด').value, dialog().includes('ไม่ใช่กล่องหรือแผง')]).toEqual(['', true])
  await click(button('เพิ่มยาแล้วใส่')!)
  expect([sentTo('copy'), dialog().includes('ใส่หน่วย')]).toEqual([[], true])
  await choose(field('หน่วยเล็กที่สุด'), 'เม็ด')
  await click(button('เพิ่มยาแล้วใส่ 1 เม็ด')!)
  await shows(() => expect(lines()).toEqual([['Demo Central B', '1']]))
})

test('POS-03/S55 whoever may not edit products reads which drug it is and to call a pharmacist, and cannot add it as anything else under that name', async () => {
  await open({ mayAddDrug: false })
  await ask(codeB, 'Demo Central')
  await click(find('[role=dialog] [role=radio]'))
  await search()
  await click(button('Demo Central B')!)
  expect([dialog().includes('พบ Demo Central B (สมมติ) 5 mg เป็นยา'), dialog().includes('เรียกเภสัชกร')]).toEqual([true, true])
  expect([button('เพิ่มแล้วใส่'), button('เพิ่มยาแล้วใส่')]).toEqual([undefined, undefined])
  await act(async () => find<HTMLFormElement>('[role=dialog] form').requestSubmit())
  await pass(1_500)
  expect([sentTo('copy'), await added(), lines()]).toEqual([[], [], []])
  await choose(field('ชื่อสินค้า'), 'ของสมมติ ข')
  await plain()
  await shows(() => expect(lines()).toEqual([['ของสมมติ ข', '1']]))
})

test('POS-03/S115 a drug that this shop does not sell yet says where to open it, whether it is in the data of this device or not', async () => {
  const where = 'เปิดขายที่ สินค้า > รายการสินค้า'
  server.products = [thing(1, 'Demo Alpha (สมมติ)'), thing(2, 'Demo Beta (สมมติ)', { product: dangerous, cannotSellBecause: ['not_in_shop'] })]
  server.items = [central(4, 'Demo Central B (สมมติ)', { productId: 77 })]
  await open({ mayAddDrug: false })
  await ask(codeB, 'Demo Beta (สมมติ)')
  expect([dialog().includes('ร้านมีสินค้านี้แล้ว'), dialog().includes(where)]).toEqual([true, true])
  await click(button('ไม่เพิ่ม')!)
  await ask(codeB, 'Demo Central')
  await search()
  await click(button('Demo Central B')!)
  expect([dialog().includes('ร้านมียานี้แล้ว แต่ข้อมูลในเครื่องนี้ยังไม่ใหม่'), dialog().includes(where)]).toEqual([true, false])
  server.products = [...server.products, thing(77, 'Demo Central B (สมมติ)')]
  await shows(() => expect(!!button('ใส่ 1 Demo Central B')).toBe(true)) // the device has asked for it
})

test.each<[Partial<CentralDrug>, string[], string[]]>([
  [{ classSources: 'differs', registeredClass: 'special', labelClass: 'dangerous', legalClass: 'special', ingredientsKnown: 'partial' }, ['ทะเบียนยา: ยาควบคุมพิเศษ', 'ฉลากร่าง: ยาอันตราย', 'รู้ตัวยาไม่ครบ'], ['ไม่ทราบตัวยา']],
  [{ classSources: 'agrees', ingredientsKnown: 'unknown' }, ['ไม่ทราบตัวยา'], ['ไม่ตรงกัน', 'รู้ตัวยาไม่ครบ']],
  [{ classSources: 'agrees', ingredientsKnown: 'complete' }, [], ['ไม่ตรงกัน', 'ไม่ทราบตัวยา', 'รู้ตัวยาไม่ครบ']],
])('POS-03/S115 with %j of a drug of the central data, that is told before it is added', async (more, told, not) => {
  server.items = [central(4, 'Demo Central B (สมมติ)', more)]
  await open()
  await pick()
  expect([told.filter((words) => dialog().includes(words)), not.filter((words) => dialog().includes(words)), dialog().includes('ปลอดภัย'), sentTo('copy')]).toEqual([told, [], false, []])
})

test('POS-03/S56 a drug that is a product of the shop is offered as it is, and nothing is copied', async () => {
  server.items = [central(4, 'Demo Central B (สมมติ)', { productId: 1 })]
  await open()
  await pick()
  expect(dialog()).toContain('ร้านมีสินค้านี้แล้ว')
  await click(button('ใส่ 1 Demo Alpha')!)
  expect([lines(), sentTo('copy')]).toEqual([[['Demo Alpha', '1']], []])
})

test.each([
  ['another price', { price: 2_000 }, /20\.00/, true], ['a drug that is not sold yet', { more: { cannotSellBecause: ['class_unknown'] } }, /ยังไม่/, false],
] as const)('POS-03/S56 %s is shown first, and only a press puts it in the bill', async (_, copy, words, canSell) => {
  Object.assign(server.copy, copy)
  await open()
  await pick()
  await click(button('เพิ่มยาแล้วใส่')!)
  await shows(() => expect(dialog()).toContain('ยังไม่ได้ใส่ในบิล'))
  expect([dialog(), lines(), sentTo('/api/products/40/').length, !!button('ใส่ 1 Demo Central B')]).toEqual([expect.stringMatching(words), [], 'price' in copy ? 0 : 1, canSell])
  if (!canSell) return
  await click(button('ใส่ 1 Demo Central B')!)
  expect([dialog(), lines()]).toEqual(['', [['Demo Central B', '1']]])
})

test('POS-03/S56 a drug that the shop counts in another unit gets no price, and the unit is told', async () => {
  server.copy.unit = 'แคปซูล'
  await open()
  await pick()
  await click(button('เพิ่มยาแล้วใส่')!)
  await shows(() => expect(dialog()).toContain('หน่วยเล็กที่สุดคือ แคปซูล'))
  expect([lines(), sentTo('/api/products/40/')]).toEqual([[], []])
})

test.each(['/api/central-items/copy', '/api/products/40/prices', '/api/products/40/', '/api/sale-set'])('POS-03/S56 without an answer from %s nothing is in the bill, and the same press again adds that drug once', async (url) => {
  await open()
  await pick()
  server.silentAt = url
  await click(button('เพิ่มยาแล้วใส่')!)
  await shows(() => expect(dialog()).toMatch(url === '/api/sale-set' ? /กำลังรับข้อมูล/ : /กดอีกครั้งได้/))
  await pass(100)
  expect(lines()).toEqual([])
  server.silentAt = ''
  await click(button(url === '/api/sale-set' ? 'ดูข้อมูลใหม่' : 'เพิ่มยาแล้วใส่')!)
  await shows(() => expect([dialog(), lines()]).toEqual(['', [['Demo Central B', '1']]]))
  expect(server.copy.price).toBe(1_250)
})

test('POS-03/S57 the whole name of a drug is asked about once, and again for another name', async () => {
  const shown = vi.spyOn(Element.prototype, 'scrollIntoView')
  await open()
  await ask(codeB, 'Demo Central A (สมมติ)')
  await plain()
  await shows(() => expect(dialog()).toContain('พบยาชื่อนี้ในข้อมูลยากลาง'))
  // Under the fields, which a small screen does not show all of.
  expect(shown.mock.contexts.some((place) => (place as Element).textContent.includes('พบยาชื่อนี้'))).toBe(true)
  await click(button('เพิ่มแล้วใส่')!)
  expect([await added(), lines()]).toEqual([[], []])
  await click(button('ยืนยันว่าไม่ใช่ยา')!)
  await choose(field('ชื่อสินค้า'), 'Demo Central B (สมมติ)')
  await click(button('เพิ่มแล้วใส่')!)
  await shows(() => expect(dialog()).toContain('พบยาชื่อนี้ในข้อมูลยากลาง'))
  await click(button('ยืนยันว่าไม่ใช่ยา')!)
  await click(button('เพิ่มแล้วใส่')!)
  await shows(() => expect(lines()).toEqual([['Demo Central B', '1']]))
})

test('POS-03/S53 POS-03/S57 a server that says nothing holds the sale for a second and no longer', async () => {
  server.isMute = true
  await open()
  await ask(codeB, 'Demo Central A (สมมติ)')
  await plain()
  await pass(900)
  expect(lines()).toEqual([])
  await pass(200)
  await shows(() => expect(lines()).toEqual([['Demo Central A', '1']]))
})

test('POS-03/S53 nothing found and a search that failed are told, and the product is added all the same', async () => {
  await open()
  await ask(codeB, 'ของสมมติ ข')
  await search()
  expect(dialog()).toContain('ไม่พบชื่อนี้')
  server.silentAt = '/api/central-items'
  await search()
  expect(dialog()).toContain('ค้นข้อมูลยากลางไม่ได้')
  await plain()
  await shows(() => expect(lines()).toEqual([['ของสมมติ ข', '1']]))
})

test('POS-03/S53 without the net there is no search, and the product is added with as many presses', async () => {
  await open()
  server.isUp = false
  // The page hears of it with the next round.
  await pass(5 * 60_000)
  await ask(codeB, 'Demo Central A (สมมติ)')
  expect(button('ค้นในข้อมูลยากลาง')).toBeUndefined()
  await plain()
  await shows(() => expect(lines()).toEqual([['Demo Central A', '1']]))
})

test.each([['a drug', dangerous, 'Demo Drug'], ['something of an unknown kind', { ...dangerous, kind: null, legalClass: null }, 'Demo Drug']] as const)('POS-03/S58 a new product with the unconfirmed barcode of %s is not sold, and that one takes its place only when somebody says so', async (_, product, name) => {
  await open()
  await create(codeA, 'ของสมมติ ก')
  await create(codeB, 'ของสมมติ ข')
  await scan(codeA)
  const real = thing(7, `${name} (สมมติ)`, { product })
  server.products = [...server.products, { ...real, units: [{ ...real.units[0]!, barcodes: [{ barcode: codeA, isConfirmed: false }] }] }]
  await pass(5 * 60_000)
  await shows(() => expect(text()).toContain('ของสมมติ ก ขายเป็นของทั่วไปต่อไม่ได้'))
  expect(lines()).toEqual([['ของสมมติ ก', '2'], ['ของสมมติ ข', '1']])
  await press('F4')
  await pass(50)
  expect(dialog()).not.toContain('เงินสด')
  await click(button('ใช้แทน 2 Demo Drug')!)
  expect([lines(), text().includes('ขายเป็นของทั่วไปต่อไม่ได้')]).toEqual([[['ของสมมติ ข', '1'], [name, '2']], false])
})

test('POS-03/S58 with the drug in the same bill the new product is not sold beside it, also when its barcode is confirmed', async () => {
  const real = thing(7, 'Demo Drug (สมมติ)', { product: dangerous })
  server.products = [...server.products, real]
  await open()
  await create(codeA, 'ของสมมติ ก')
  await scan(codeOf(7))
  server.products = [server.products[0]!, { ...real, units: [{ ...real.units[0]!, barcodes: [...real.units[0]!.barcodes, { barcode: codeA, isConfirmed: true }] }] }]
  await pass(5 * 60_000)
  await shows(() => expect(text()).toContain('ของสมมติ ก ขายเป็นของทั่วไปต่อไม่ได้'))
  expect(lines()).toEqual([['ของสมมติ ก', '1'], ['Demo Drug', '1']])
  await click(button('ใช้แทน 1 Demo Drug')!)
  expect(lines()).toEqual([['Demo Drug', '2']])
})

test('POS-03/S58 with two products that have the barcode, of which one is a drug, it is not sold either, and with none it is', async () => {
  await open()
  await create(codeA, 'ของสมมติ ก')
  const withCode = (id: number, more: object) => { const its = thing(id, `Demo Twin ${id === 7 ? 'A' : 'B'} (สมมติ)`, more); return { ...its, units: [{ ...its.units[0]!, barcodes: [{ barcode: codeA, isConfirmed: false }] }] } }
  const before = server.products
  server.products = [...before, withCode(7, {}), withCode(8, {})]
  await pass(5 * 60_000)
  expect(text()).not.toContain('ขายเป็นของทั่วไปต่อไม่ได้')
  server.products = [...before, withCode(7, {}), withCode(8, { product: dangerous, cannotSellBecause: ['suspended'] })]
  await pass(5 * 60_000)
  await shows(() => expect(text()).toContain('ขายเป็นของทั่วไปต่อไม่ได้'))
  expect([text().includes('Barcode เดียวกับ Demo Twin B'), button('ใช้แทน'), lines()]).toEqual([true, undefined, [['ของสมมติ ก', '1']]])
})

test('POS-03/S59 from a search the barcode has its own field: a scan there takes the place of the last one and confirms nothing, and one elsewhere changes nothing', async () => {
  await open()
  await choose(find<HTMLInputElement>('[role=combobox]'), 'ของสมมติ ก')
  await pass(150)
  await click(button('เพิ่มเป็นสินค้าใหม่')!)
  await choose(field('ราคาขาย'), '15')
  await click(find('[role=dialog] [role=radio]'))
  for (const code of [codeC, codeD]) {
    await act(async () => field('Barcode').focus())
    await scan(code)
    expect([field('Barcode').value, lines()]).toEqual([code, []])
  }
  await act(async () => field('ชื่อสินค้า').focus())
  await scan(codeA)
  expect(['Barcode', 'ชื่อสินค้า', 'ราคาขาย'].map((name) => field(name).value)).toEqual([codeD, 'ของสมมติ ก', '15'])
  await choose(field('Barcode'), codeOf(1))
  expect(dialog()).toContain('ร้านมีสินค้านี้แล้ว')
  await choose(field('Barcode'), codeD)
  await click(button('เพิ่มแล้วใส่')!)
  await shows(() => expect(lines()).toEqual([['ของสมมติ ก', '1']]))
  expect((await added()).map((its: { barcode: string }) => its.barcode)).toEqual([codeD])
  await scan(codeD)
  expect(lines()).toEqual([['ของสมมติ ก', '2']])
})

const total = () => find('[aria-label=ต้องชำระ]').lastChild!.textContent
/** The next set that this device gets has these. */
async function gets(says: string, ...products: ReturnType<typeof thing>[]) { server.products = products; await pass(5 * 60_000); await shows(() => expect(text()).toContain(says)) }
const withCode = (its: ReturnType<typeof thing>, code: string, isConfirmed: boolean) => ({ ...its, units: [{ ...its.units[0]!, barcodes: [{ barcode: code, isConfirmed }] }] })
const drug = (name = 'Demo Drug (สมมติ)') => thing(7, name, { product: dangerous })
/** Finds it by its name, and puts it in the bill. */
const seek = async (name: string) => { await choose(find<HTMLInputElement>('[role=combobox]'), name); await pass(150); await click(find('[role=option]')) }
const isTold = () => text().includes('ของบางอย่างในบิลนี้ขายไปแล้ว')
/** The bill was kept, and no answer came. */
async function isLost() {
  crash.isLost = true
  for (const key of ['F4', 'Enter']) await press(key)
  await shows(() => expect(text()).toContain('ไม่รู้ว่าบิลนี้ขายแล้วหรือยัง'))
  await click(button('กลับไปที่บิล')!)
}
/** It is found, and what is in the cart goes on as another bill. The page was closed then, so it tells that itself. */
async function goesOn(close: () => Promise<unknown>) {
  for (const key of ['F4', 'Enter']) await press(key)
  await shows(() => expect(dialog()).toContain('ของในตะกร้ายังไม่ได้ขาย'))
  await pass(1_000)
  await press('Enter')
  await close()
  const again = await open()
  await shows(() => expect(isTold()).toBe(true))
  return again
}

test.each([
  ['a scan of its barcode', true, async () => { await scan(codeA) }],
  ['the search', false, () => seek('Demo Central B')],
  ['the dialog, of a drug that the shop has', false, async () => { server.items = [central(4, 'Demo Central B (สมมติ)', { productId: 7 })]; await ask(codeC, 'Demo Central'); await search(); await click(button('Demo Central B')!); await click(button('ใส่ 1 Demo Central B')!) }],
])('POS-03/S45 POS-03/S58 what may have been sold as a new product is not sold again as the drug by %s, and the bill still says so', async (_, isConfirmed, put) => {
  const its = withCode(drug('Demo Central B (สมมติ)'), codeA, isConfirmed)
  const both = [['ของสมมติ ก', '1'], ['Demo Alpha', '1']]
  const close = await open()
  await create(codeA, 'ของสมมติ ก')
  await isLost()
  await scan(codeOf(1))
  await goesOn(close)
  await gets('ของสมมติ ก ขายเป็นของทั่วไปต่อไม่ได้', ...server.products, its)
  expect([lines(), total(), isTold(), button('ใช้แทน')]).toEqual([both, '57.50', true, undefined])
  await put()
  expect([lines(), total(), isTold(), text().includes('ของนี้อาจขายไปแล้ว')]).toEqual([both, '57.50', true, true])
  // Once what was sold is out, whoever wants another one gets it.
  await click(find('[aria-label^="เอา ของสมมติ ก"]'))
  expect(isTold()).toBe(false)
  await seek('Demo Central B')
  expect(lines()).toEqual([['Demo Alpha', '1'], ['Demo Central B', '1']])
})

test('POS-02/S159 a quick button does not sell again what may have been sold as a new product', async () => {
  const both = [['ของสมมติ ก', '1'], ['Demo Alpha', '1']]
  const close = await open()
  await create(codeA, 'ของสมมติ ก')
  await isLost()
  await scan(codeOf(1))
  await goesOn(close)
  await gets('ของสมมติ ก ขายเป็นของทั่วไปต่อไม่ได้', ...server.products, { ...withCode(drug('Demo Central B (สมมติ)'), codeA, true), isQuick: true })
  await click(find('[data-slot=quick-buttons] button'))
  expect([lines(), total(), isTold(), text().includes('ของนี้อาจขายไปแล้ว')]).toEqual([both, '57.50', true, true])
})

test('POS-03/S45 POS-03/S58 while nobody knows whether it was sold the drug does not take its place, and paying again finds the bill', async () => {
  await open()
  await create(codeA, 'ของสมมติ ก')
  await scan(codeOf(1))
  await isLost()
  await gets('ของสมมติ ก ขายเป็นของทั่วไปต่อไม่ได้', ...server.products, withCode(drug(), codeA, true))
  expect([text().includes('กดรับเงินบิลนี้อีกครั้งเพื่อดูผลก่อน'), button('ใช้แทน')]).toEqual([true, undefined])
  await scan(codeA)
  expect([lines(), text().includes('ของนี้อาจขายไปแล้ว')]).toEqual([[['ของสมมติ ก', '1'], ['Demo Alpha', '1']], true])
  await press('F4')
  await shows(() => expect(dialog()).toContain('บิลนี้ขายไปแล้วก่อนหน้านี้'))
  expect([dialog().includes('57.50'), lines()]).toEqual([true, []])
})

test('POS-03/S45 what was sold as a new product and is in the cart as the one of the server is told as sold before, until it is out', async () => {
  const close = await open()
  await create(codeA, 'ของสมมติ ก')
  await scan(codeOf(1))
  await isLost()
  server.products = [...server.products, withCode(thing(17, 'Demo Twin (สมมติ)'), codeA, true)]
  await pass(5 * 60_000)
  await click(find('[aria-label^="เอา ของสมมติ ก"]'))
  await shows(() => seek('Demo Twin'))
  expect(lines()).toEqual([['Demo Alpha', '1'], ['Demo Twin', '1']])
  await goesOn(close)
  await click(find('[aria-label^="เอา Demo Alpha"]'))
  expect([lines().length, isTold()]).toEqual([1, true])
  await click(find('[aria-label^="เอา Demo Twin"]'))
  expect(isTold()).toBe(false)
})

test.each(['open', 'put aside', 'closed'])('POS-03/S58 a barcode that went from the product of the server to a drug stops the bill that was %s then', async (how) => {
  let close = await open()
  await create(codeA, 'ของสมมติ ก')
  await create(codeB, 'ของสมมติ ข')
  const [its] = (await added() as NewProduct[]).filter(({ barcode }) => barcode === codeA)
  const real = { ...thing(17, 'ของสมมติ ก ตัวจริง'), tillId: uuidOf(its!.id) }
  await gets('ชื่อสินค้าในบิลเปลี่ยนตามรายการของร้าน', ...server.products, withCode(real, codeA, true))
  await scan(codeA)
  expect([lines(), text().includes('ต่อไม่ได้')]).toEqual([[['ของสมมติ ก', '2'], ['ของสมมติ ข', '1']], false])
  if (how === 'put aside') { await click(button('พักบิล')!); await shows(() => expect(lines()).toEqual([])) }
  if (how === 'closed') await close()
  server.products = [server.products[0]!, { ...real, units: [{ ...real.units[0]!, barcodes: [] }] }, withCode(drug(), codeA, true)]
  if (how === 'closed') close = await open()
  await pass(5 * 60_000)
  if (how === 'put aside') { await click(button('ที่พัก')!); await shows(() => expect(button('เรียกกลับ')).toBeTruthy()); await click(button('เรียกกลับ')!) }
  await shows(() => expect(text()).toContain('ของสมมติ ก ขายเป็นของทั่วไปต่อไม่ได้'))
  expect([text().includes('Barcode เดียวกับ Demo Drug'), lines()]).toEqual([true, [['ของสมมติ ก', '2'], ['ของสมมติ ข', '1']]])
  await press('F4')
  await pass(50)
  expect(dialog()).not.toContain('เงินสด')
  await click(button('ใช้แทน 2 Demo Drug')!)
  expect(lines()).toEqual([['ของสมมติ ข', '1'], ['Demo Drug', '2']])
  await seek('ของสมมติ ก')
  await pass(20_000)
  expect([lines(), text().includes('ต่อไม่ได้')]).toEqual([[['ของสมมติ ข', '1'], ['Demo Drug', '2'], ['ของสมมติ ก', '1']], false])
  await close()
})

const inThai = (code: string) => [...code].map((digit) => 'จๅ/-ภถุึคต'[Number(digit)]).join('')
test('POS-03/S59 a scan with the keyboard in Thai, one with signs before it, and what is typed as on the box are the same barcode', async () => {
  server.products = [...server.products, withCode(thing(8, 'Demo Twin (สมมติ)'), codeD, true)]
  await open()
  await scan(codeOf(1))
  await choose(find<HTMLInputElement>('[role=combobox]'), 'ของสมมติ ก')
  await pass(150)
  await click(button('เพิ่มเป็นสินค้าใหม่')!)
  for (const [typed, start] of [[inThai(codeC), []], [codeC, [']', 'E', '0']]] as const) {
    await choose(field('Barcode'), '')
    await act(async () => field('Barcode').focus())
    await scan(typed, [...start])
    expect(field('Barcode').value).toBe(codeC)
  }
  for (const typed of [inThai(codeD), codeD.replace(/^(.)(.{6})/, '$1 $2 ')]) {
    await choose(field('Barcode'), typed)
    expect([typed, dialog().includes('ร้านมีสินค้านี้แล้ว')]).toEqual([typed, true])
  }
  await choose(field('Barcode'), '3*12')
  expect(dialog()).toContain('ไม่ใช่เลข Barcode ที่ถูกต้อง')
  expect(lines()).toEqual([['Demo Alpha', '1']])
})

test('POS-03/S56 a drug that the shop added by itself is offered before the copy, by its name and strength, and another one may still be added', async () => {
  server.products = [thing(1, 'Demo Alpha (สมมติ)'), thing(8, 'Demo Central B (สมมติ)', { product: dangerous, strengthText: '0.005 g' }), thing(9, 'Demo Central A (สมมติ)', { product: dangerous, strengthText: '10 mg' })]
  await open()
  await scan(codeOf(1))
  await ask(codeB, 'Demo Central')
  await search()
  await click(button('Demo Central A')!)
  expect(dialog()).not.toContain('ร้านมียาชื่อนี้อยู่แล้ว')
  await search()
  await click(button('Demo Central B')!)
  expect([dialog().includes('ร้านมียาชื่อนี้อยู่แล้ว'), !!button('เพิ่มยาแล้วใส่')]).toEqual([true, true])
  await click(button('ใส่ 1 Demo Central B')!)
  expect([lines(), sentTo('copy')]).toEqual([[['Demo Alpha', '1'], ['Demo Central B', '1']], []])
  await pick(codeC)
  await click(button('เพิ่มยาแล้วใส่')!)
  await shows(() => expect(lines()).toEqual([['Demo Alpha', '1'], ['Demo Central B', '1'], ['Demo Central B', '1']]))
  expect(sentTo('copy').length).toBe(1)
})

test('POS-03/S54 after a wrong drug the same search finds the right one, and the price of the first does not stay', async () => {
  await open()
  await scan(codeOf(1))
  await ask(codeB, 'Demo Central')
  await search()
  await click(button('Demo Central A')!)
  await choose(field('ราคาขาย'), '99')
  await search()
  await click(button('Demo Central B')!)
  expect([field('ราคาขาย').value, dialog().includes('จะเพิ่มยา Demo Central B')]).toEqual(['', true])
  await choose(field('ราคาขาย'), '12.50')
  await click(button('เพิ่มยาแล้วใส่')!)
  await shows(() => expect(lines()).toEqual([['Demo Alpha', '1'], ['Demo Central B', '1']]))
  expect(sentTo('copy')).toEqual([{ items: [{ id: 4, baseUnit: 'เม็ด' }], sellHere: true, confirm: false }])
})

test('POS-03/S56 the unit of the shop comes into the field, and its price goes in the bill', async () => {
  server.copy.unit = 'แคปซูล'
  await open()
  await scan(codeOf(1))
  await pick()
  await click(button('เพิ่มยาแล้วใส่')!)
  await shows(() => expect(dialog()).toContain('อยู่ในรายการของร้านแล้ว'))
  expect([field('หน่วย').value, field('ราคาขาย').value]).toEqual(['แคปซูล', ''])
  await choose(field('ราคาขาย'), '3')
  await click(button('เพิ่มยาแล้วใส่ 1 แคปซูล')!)
  await shows(() => expect(lines()).toEqual([['Demo Alpha', '1'], ['Demo Central B', '1']]))
  expect(server.copy.price).toBe(300)
})

test('POS-03/S56 a drug that was added and has no price yet is told as one that the shop has', async () => {
  await open()
  await pick()
  server.silentAt = '/api/products/40/'
  await click(button('เพิ่มยาแล้วใส่')!)
  await shows(() => expect(dialog()).toContain('Demo Central B (สมมติ) 5 mg อยู่ในรายการของร้านแล้ว แต่ยังตั้งราคาไม่เสร็จ'))
  expect(dialog()).not.toContain('ยังไม่ได้เพิ่ม ')
})

test('POS-03/S57 what the search found counts when the server says nothing after that, and a name that is too long is told', async () => {
  await open()
  await scan(codeOf(1))
  await ask(codeB, 'Demo Central A (สมมติ)')
  await search()
  server.isMute = true
  await plain()
  await shows(() => expect(dialog()).toContain('พบยาชื่อนี้ในข้อมูลยากลาง'))
  expect(lines()).toEqual([['Demo Alpha', '1']])
  for (const name of ['ก'.repeat(101), 'ก ข ค ง จ ฉ ช ซ ฌ ญ ฎ']) {
    await choose(field('ชื่อสินค้า'), name)
    expect([dialog().includes('ตรวจไม่ได้ว่าตรงกับชื่อยา'), button('ค้นในข้อมูลยากลาง')]).toEqual([true, undefined])
  }
})

test('POS-03/S53 when the first page has no drug and there is more, nobody is told that there is none', async () => {
  server.items = [central(5, 'Demo Central Food (สมมติ)', { kind: 'food' })]
  server.isMore = true
  await open()
  await ask(codeB, 'Demo Central')
  await search()
  expect([dialog().includes('ไม่พบชื่อนี้'), dialog().includes('ยังดูไม่ครบ')]).toEqual([false, true])
})

const soap = (size: number) => thing(size, `Demo Soap ${size} g`, { strengthText: null })
const bySize = () => [...document.querySelectorAll<HTMLElement>('[data-line]')].map((row) => [/Demo (?:Soap \d+ g|Alpha)/.exec(row.textContent)?.[0], row.querySelector('input')?.value])
const said = () => [...document.querySelectorAll('[role=status]')].map((each) => each.textContent).find((each) => each.startsWith('ใส่ ')) ?? ''
test.each(['the shop has both', 'the shop has the first', 'the shop has the second', 'both were added here'])('POS-03/S58 POS-10/S4 of two things that differ in their size alone, where %s, the page names the one that came in, and the keys are for that line', async (which) => {
  const has = [which !== 'the shop has the second' && which !== 'both were added here', which !== 'the shop has the first' && which !== 'both were added here']
  server.products = [thing(1, 'Demo Alpha (สมมติ)'), ...[50, 100].filter((_, i) => has[i]).map(soap)]
  await open()
  const put = async (i: 0 | 1) => {
    const size = [50, 100][i]!
    const code = [codeA, codeB][i]!
    if (has[i]) await scan(codeOf(size))
    else if ((await added()).some((its: NewProduct) => its.barcode === code)) await scan(code)
    else await create(code, `Demo Soap ${size} g`)
  }
  for (const i of [0, 0, 0] as const) await put(i)
  await scan(codeOf(1))
  await put(1)
  expect([bySize(), said().includes('Demo Soap 100 g'), said().includes('ในบิลเป็น')]).toEqual([[['Demo Soap 50 g', '3'], ['Demo Alpha', '1'], ['Demo Soap 100 g', '1']], true, false])
  await press('q', { alt: true, code: 'KeyQ' })
  expect(document.activeElement?.closest('[data-line]')?.textContent).toContain('Demo Soap 100 g')
  await press('Escape')
  await put(1)
  expect([said().includes('Demo Soap 100 g'), said().includes('ในบิลเป็น 2')]).toEqual([true, true])
  await press('x', { alt: true, code: 'KeyX' })
  expect(bySize()).toEqual([['Demo Soap 50 g', '3'], ['Demo Alpha', '1']])
})

test('POS-03/S45 POS-03/S58 another size of what was sold before goes in the bill, and is not told as sold', async () => {
  server.products = [...server.products, soap(50)]
  const close = await open()
  await create(codeA, 'Demo Soap 100 g')
  await isLost()
  await scan(codeOf(50))
  expect(bySize()).toEqual([['Demo Soap 100 g', '1'], ['Demo Soap 50 g', '1']])
  await scan(codeOf(1))
  await goesOn(close)
  await scan(codeOf(50))
  expect([bySize(), text().includes('ของนี้อาจขายไปแล้ว')]).toEqual([[['Demo Soap 100 g', '1'], ['Demo Soap 50 g', '2'], ['Demo Alpha', '1']], false])
  await click(find('[aria-label^="เอา Demo Soap 100 g"]'))
  expect([bySize().length, isTold()]).toEqual([2, false])
})

test('POS-03/S58 a number of boxes that is too many in the smallest unit stays, and whoever sells is told to count again', async () => {
  const close = await open()
  await create(codeA, 'ของสมมติ ก')
  await create(codeB, 'ของสมมติ ข')
  const [its] = (await added() as NewProduct[]).filter(({ barcode }) => barcode === codeA)
  const base = { ...thing(17, 'ของสมมติ ก'), tillId: uuidOf(its!.id) }
  const real = { ...base, units: [base.units[0]!, { ...base.units[0]!, id: 1_700, name: 'กล่อง', factor: 10, barcodes: [{ barcode: codeC, isConfirmed: true }] }] }
  await gets('ชื่อสินค้าในบิลเปลี่ยนตามรายการของร้าน', ...server.products, real)
  await click(find('[aria-label^="เอา ของสมมติ ก"]'))
  for (const [count, code] of [['1000*', codeC], ['2*', codeOf(1)]] as const) { await choose(find<HTMLInputElement>('[role=combobox]'), count); await scan(code) }
  await gets('ของสมมติ ก ขายเป็นของทั่วไปต่อไม่ได้', server.products[0]!, real, withCode(drug(), codeA, true))
  expect([text().includes('จำนวนในบิลยังเป็นของหน่วยเดิม'), lines()]).toEqual([true, [['ของสมมติ ข', '1'], ['ของสมมติ ก', '1000'], ['Demo Alpha', '2']]])
  await close()
  await open()
  expect(lines()).toEqual([['ของสมมติ ข', '1'], ['ของสมมติ ก', '1000'], ['Demo Alpha', '2']])
})

test('POS-03/S58 POS-10/S4 what comes in beside one of the shop with that name and no size leaves that line alone, and the keys are for the new one', async () => {
  server.products = [...server.products, thing(8, 'Demo Soap (สมมติ)', { strengthText: null })]
  await open()
  for (const id of [8, 8, 8, 1]) await scan(codeOf(id))
  await create(codeA, 'Demo Soap (สมมติ) 100 g')
  expect([said().includes('Demo Soap (สมมติ) 100 g'), said().includes('ในบิลเป็น'), lines().map(([, count]) => count)]).toEqual([true, false, ['3', '1', '1']])
  await press('x', { alt: true, code: 'KeyX' })
  expect(lines()).toEqual([['Demo Soap', '3'], ['Demo Alpha', '1']])
})
