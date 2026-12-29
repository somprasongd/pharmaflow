// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act } from 'react'
import { beforeEach, expect, test, vi } from 'vitest'
import type { PriceChange, ProductPrice, UnitPrices } from '@/api/api.gen.schemas'
import { choose, click, described, find, mount } from '@/ui/testing'
import { ProductsPage } from './products-page'

// Every product, price and person here is made up.
type Reply = { status: number; body?: unknown } | 'no answer'
let prices: { usesMember: boolean; usesQuantity: boolean; units: UnitPrices[] }
/** What the server says to this path instead, once each. */
let replies: Record<string, Reply[]>
let sent: { path: string; body: Record<string, unknown> }[]
let asked: string[]
/** What is sent waits for this. */
let hold: Promise<void> | undefined

const price = (id: number, minQty: number, priceSatang: number | null, rest: Partial<ProductPrice> = {}): ProductPrice =>
  ({ id, priceType: 'retail', minQty, priceSatang, isTotal: false, startsAt: '2026-12-24T07:05:00Z', setAt: '2026-12-24T07:05:00Z', setBy: 'สมมติ เจ้าของ', ...rest })
const of = (each: ProductPrice, rest: Partial<PriceChange> = {}): PriceChange => ({ price: each, unitId: 11, unit: 'แผง', factor: 10, isRetired: false, isCancelled: false, ...rest })
const refused = (status: number, code: string, message: string, rest = {}): Reply => ({ status, body: { code, message, ...rest } })
const changed = refused(409, 'changed', 'มีคนแก้ข้อมูลนี้ไปก่อน')
const [list, base, strip] = ['/api/products/1/prices', '/api/products/1/units/10/prices', '/api/products/1/units/11/prices']
const row = { id: 1, tradeName: 'Sommut', nameTh: null, genericName: null, strengthText: null, kind: 'food', legalClass: null, baseUnit: 'เม็ด', storagePlace: null, canSell: true, cannotSellBecause: [], isChecked: false, price: { hasPrice: true, startsAt: null } }
const readAt = '2026-12-24T08:00:00.123456Z'
const later = price(94, 1, 13_000, { startsAt: '2027-01-31T17:00:00.123456Z', setBy: null })

beforeEach(() => {
  prices = { usesMember: true, usesQuantity: true, units: [
    { id: 10, name: 'เม็ด', factor: 1, isBase: true, version: 0, readAt, now: [], later: [] },
    { id: 11, name: 'แผง', factor: 10, isBase: false, version: 93, readAt, now: [price(91, 1, 12_050), price(92, 1, 11_000, { priceType: 'member' }), price(93, 3, 30_000, { isTotal: true })], later: [later] },
  ] }
  replies = {}
  sent = []
  asked = []
  hold = undefined
  vi.stubGlobal('fetch', async (path: string, { body }: RequestInit) => {
    const url = new URL(path, 'http://shop.test')
    if (typeof body === 'string') sent.push({ path, body: JSON.parse(body) as Record<string, unknown> })
    else asked.push(path)
    if (typeof body === 'string') await hold
    const reply = replies[url.pathname]?.shift() ?? (typeof body === 'string' ? { status: 204 } : url.pathname === list ? { status: 200, body: prices } : { status: 200, body: { products: [row] } })
    if (reply === 'no answer') throw new TypeError('Failed to fetch')
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), { status: reply.status })
  })
})

const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 30)) })
/** Without the right to edit products: that is another one. */
const screen = (client: QueryClient, mayPrice: boolean, mayEdit = false) => <QueryClientProvider client={client}><ProductsPage title="รายการสินค้า" mayEdit={mayEdit} mayClassify={false} mayPrice={mayPrice} /></QueryClientProvider>
async function open(mayPrice = true, mayEdit = false) {
  const client = new QueryClient()
  const show = await mount(screen(client, mayPrice, mayEdit))
  await settle()
  await click(find('tbody button'))
  await settle()
  return (may: boolean) => show(screen(client, may))
}
const dialogs = () => [...document.querySelectorAll('[role=dialog]')]
const top = () => dialogs().at(-1)?.textContent ?? ''
const nameOf = (each: Element) => each.getAttribute('aria-label') ?? each.textContent
const names = () => [...document.querySelectorAll('[role=dialog] button')].map(nameOf)
function button(name: string) {
  const one = [...document.querySelectorAll('button')].findLast((each) => nameOf(each) === name)
  if (!one) throw new Error(`no button ${name} in ${names().join()}`)
  return one
}
const push = async (name: string) => { button(name).focus(); await click(button(name)); await settle() }
function field(label: string) {
  const own = [...document.querySelectorAll('label')].findLast((each) => each.textContent.startsWith(label))
  return find<HTMLInputElement>(`[id="${own?.htmlFor}"]`)
}
const errorAt = (label: string) => (field(label).getAttribute('aria-invalid') ? described(field(label))[0] : undefined)
async function pick(choice: string) {
  const one = [...document.querySelectorAll<HTMLElement>('[role=radio]')].findLast((each) => (each.closest('label') ?? each).textContent === choice)
  if (!one) throw new Error(`no choice ${choice}`)
  await click(one)
}
const cards = () => [...document.querySelectorAll('[aria-label="ราคาของแต่ละหน่วย"] > li')].map((each) => each.textContent)
const unitsOf = (version: number, name: string) => ({ status: 200, body: { version, units: [{ id: 10, name: 'เม็ด', factor: 1, isBase: true, barcodes: [] }, { id: 11, name, factor: 10, isBase: false, barcodes: [] }] } })
const unitsSeen = () => find('[aria-label="หน่วยและบาร์โค้ด"]').textContent
const [baht, quantity] = ['ราคา (บาท)', 'ซื้อตั้งแต่กี่แผง']

test('PRD-08/S18 every unit has its prices of now, and apart from them what is set for later. None is not 0', async () => {
  await open()
  const [ofBase, ofStrip] = cards()
  expect(ofBase).toMatch(/^เม็ด \(หน่วยฐาน\)ราคาปลีก: ยังไม่ได้ตั้ง.*ราคาสมาชิก: ยังไม่ได้ตั้ง/)
  expect(ofBase).not.toMatch(/0\.00|ล่วงหน้า/)
  for (const words of ['แผง = 10 เม็ด', 'ราคาปลีก: แผงละ 120.50 บาทตั้งโดย สมมติ เจ้าของ เมื่อ 24 ธ.ค. 2569 14:05', 'ราคาสมาชิก: แผงละ 110.00 บาท', 'ราคาซื้อตั้งแต่ 3 แผง: 3 แผง รวม 300.00 บาท']) expect(ofStrip).toContain(words)
  expect(find('[aria-label="ราคาที่ตั้งล่วงหน้า: แผง"]').textContent).toContain('ราคาปลีก ตั้งแต่ 1 ก.พ. 2570 00:00: แผงละ 130.00 บาทตั้งโดย ไม่ทราบ')
})

test('PRD-08/S18 who may not price sees nothing and asks nothing', async () => {
  await open(false)
  expect([dialogs().length, top().includes('ราคา'), asked.some((path) => path.includes('prices'))]).toEqual([1, false, false])
})

test('PRD-08/S18 the right goes while a form is open: it closes, and that is said', async () => {
  const show = await open()
  await push('เปลี่ยนราคาปลีก: แผง')
  await show(false)
  await settle()
  expect([dialogs().length, cards(), names().some((name) => name?.includes('ราคา')), top().includes('สิทธิ์แก้ราคาขายของคุณถูกถอนแล้ว')]).toEqual([1, [], false, true])
})

test('PRD-08/S18 the server says first that the right is gone', async () => {
  replies[list] = [refused(403, 'forbidden', 'ไม่มีสิทธิ์')]
  await open()
  expect([cards(), top().includes('สิทธิ์แก้ราคาขายของคุณถูกถอนแล้ว')]).toEqual([[], true])
})

test('PRD-08/S19 a price goes out in whole satang with what the person saw, and what is wrong stands at its field', async () => {
  await open()
  await push('ตั้งราคาปลีก: เม็ด')
  for (const typed of ['', 'ฟรี', '-1', '1.234']) {
    await choose(field(baht), typed)
    await push('บันทึกราคา')
    expect([sent, errorAt(baht)]).toEqual([[], expect.stringContaining('ใส่ราคาเป็นบาท')])
  }
  replies[base] = [refused(422, 'invalid', 'ข้อมูลยังไม่ถูกต้อง', { fields: [{ field: 'priceSatang', message: 'ใส่ราคามากกว่า 0' }] })]
  await choose(field(baht), '0')
  await push('บันทึกราคา')
  expect([errorAt(baht), field(baht).value]).toEqual(['ใส่ราคามากกว่า 0', '0'])
  await choose(field(baht), '๑,๒๕๐.๑๕')
  await push('บันทึกราคา')
  expect(sent.at(-1)).toEqual({ path: base, body: { version: 0, readAt, unit: 'เม็ด', baseUnit: 'เม็ด', priceType: 'retail', minQty: 1, priceSatang: 125_015, isTotal: false } })
  expect([dialogs().length, cards()[0]]).toEqual([1, expect.stringContaining('บันทึกราคาปลีก: เม็ดละ 1,250.15 บาท แล้ว')])
})

test('PRD-08/S19 members, some together, and what is there already', async () => {
  await open()
  await push('ตั้งราคาสมาชิก: เม็ด')
  await choose(field(baht), '1.15')
  await push('บันทึกราคา')
  expect(sent.at(-1)?.body).toMatchObject({ priceType: 'member', minQty: 1, priceSatang: 115 })
  await push('เพิ่มราคาตามจำนวน: แผง')
  await choose(field(baht), '100')
  for (const typed of ['', '1', '2.5']) {
    await choose(field(quantity), typed)
    await push('บันทึกราคา')
    expect([sent.length, errorAt(quantity)]).toEqual([1, expect.stringContaining('ตั้งแต่ 2')])
  }
  await choose(field(quantity), '3')
  expect(top()).toContain('ตอนนี้ ราคาซื้อตั้งแต่ 3 แผง: 3 แผง รวม 300.00 บาท')
  await pick('3 แผงรวมกัน')
  expect(top()).toContain('3 แผง รวม 100.00 บาท ซื้อมากกว่านี้คิดเฉลี่ยในอัตราเดียวกัน')
  await push('บันทึกราคา')
  expect(sent.at(-1)).toEqual({ path: strip, body: { version: 93, readAt, unit: 'แผง', baseUnit: 'เม็ด', priceType: 'retail', minQty: 3, priceSatang: 10_000, isTotal: true } })
  await push('เปลี่ยนราคาซื้อตั้งแต่ 3 แผง: แผง')
  expect([field(baht).value, top().includes('ซื้อตั้งแต่กี่')]).toEqual(['300.00', false])
  await push('ไม่บันทึก')
  await push('เลิกใช้ราคาซื้อตั้งแต่ 3 แผง: แผง')
  await push('เลิกใช้ราคานี้')
  expect(sent.at(-1)?.body).toEqual({ version: 93, readAt, unit: 'แผง', baseUnit: 'เม็ด', priceType: 'retail', minQty: 3, priceSatang: null, isTotal: false })
})

test('PRD-08/S20 ui/S17 a price for later begins at the time in Thailand that was read back, and can be taken back', async () => {
  await open()
  await push('เปลี่ยนราคาปลีก: แผง')
  expect([field(baht).value, top().includes('ราคาที่ตั้งล่วงหน้าไว้ยังเริ่มตามเวลา')]).toEqual(['120.50', true])
  await pick('ตั้งล่วงหน้า')
  for (const [day, time] of [['', ''], ['2027-01-01', ''], ['', '09:30']] as const) {
    await choose(field('วันที่เริ่มใช้'), day)
    await choose(field('เวลาที่เริ่มใช้'), time)
    await push('บันทึกราคา')
    expect([sent, errorAt('วันที่เริ่มใช้')]).toEqual([[], 'เลือกทั้งวันและเวลา'])
  }
  await choose(field('วันที่เริ่มใช้'), '2570-01-01')
  expect([top().includes('ปีในช่องนี้เป็น ค.ศ. เช่น 2027 คือ พ.ศ. 2570'), top().includes('3113')]).toEqual([true, false])
  await choose(field('วันที่เริ่มใช้'), '2027-01-01')
  expect(top()).toContain('เริ่ม 1 ม.ค. 2570 09:30 เวลาไทย')
  await push('บันทึกราคา')
  expect(new Date(`${sent[0]?.body.startsAt as string}`).toISOString()).toBe('2027-01-01T02:30:00.000Z')
  await push('เลิกใช้ราคาปลีก: แผง')
  expect(top()).toContain('ราคาที่ตั้งล่วงหน้าไว้ยังเริ่มตามเวลา')
  await push('ยังไม่เลิกใช้')
  await push('ยกเลิกราคาปลีก ที่จะเริ่ม 1 ก.พ. 2570 00:00: แผง')
  await push('ยกเลิกราคาล่วงหน้า')
  expect(sent.at(-1)).toEqual({ path: `${strip}/cancel`, body: { version: 93, readAt, unit: 'แผง', baseUnit: 'เม็ด', priceType: 'retail', minQty: 1, startsAt: later.startsAt } })
})

test.each<[boolean, boolean, string | undefined, number]>([[true, true, undefined, 0], [false, false, 'สินค้านี้ใช้ราคาปลีกอย่างเดียว', 2], [false, true, 'ร้านเปิดให้ราคาตามจำนวนใช้กับยาแล้ว แต่ราคาสมาชิกยังไม่ถูกใช้', 1]])('PRD-08/S21 members %s and quantity %s, as the server says it', async (usesMember, usesQuantity, words, unused) => {
  prices = { ...prices, usesMember, usesQuantity }
  await open()
  expect(top().includes('ยังรอเภสัชกรยืนยันว่าไม่ใช่ยา')).toBe(!!words)
  if (words) expect(top()).toContain(words)
  expect(cards()[1]?.split('ยังไม่ถูกใช้ตอนขาย').length).toBe(unused + 1)
})

test('PRD-08/S22 PRD-08/S23 somebody was first: the form keeps what was typed, shows what is new, and waits', async () => {
  await open()
  await push('เปลี่ยนราคาปลีก: แผง')
  await choose(field(baht), '125')
  prices = { ...prices, units: prices.units.map((each) => (each.id === 11 ? { ...each, name: 'กล่อง', version: 99, now: [price(99, 1, 9900, { setBy: 'สมมติ คนอื่น' })] } : each)) }
  replies[strip] = [changed]
  await push('บันทึกราคา')
  expect([sent.length, dialogs().length, field(baht).value]).toEqual([1, 2, '125'])
  for (const words of ['มีคนแก้ไปก่อน ครั้งนี้จึงยังไม่ได้บันทึก', 'จาก “แผง = 10 เม็ด” เป็น “กล่อง = 10 เม็ด”', 'กล่องละ 99.00 บาท โดย สมมติ คนอื่น']) expect(top()).toContain(words)
  await push('บันทึกราคาที่พิมพ์แทน')
  expect([sent.length, sent[1]?.body, dialogs().length]).toEqual([2, expect.objectContaining({ version: 99, unit: 'กล่อง', priceSatang: 12_500 }), 1])
})

test.each<[string, () => void]>([['the unit is gone', () => { prices = { ...prices, units: prices.units.slice(0, 1) } }], ['nothing new can be loaded', () => { replies[list] = ['no answer'] }]])('PRD-08/S22 somebody was first and %s: the form closes and what was typed is still there', async (_, then) => {
  await open()
  await push('เปลี่ยนราคาปลีก: แผง')
  await choose(field(baht), '125')
  replies[strip] = [changed]
  then()
  await push('บันทึกราคา')
  expect([sent.length, dialogs().length, top().includes('มีคนแก้ไปก่อน'), top().includes('ที่คุณส่งไป: ราคาปลีก: แผงละ 125.00 บาท')]).toEqual([1, 1, true, true])
})

test.each<[string, Reply]>([['no answer', 'no answer'], ['a broken server', { status: 500 }]])('PRD-08/S24 after %s nobody knows, and nothing more is sent before looking', async (_, reply) => {
  await open()
  await push('เปลี่ยนราคาปลีก: แผง')
  await choose(field(baht), '125')
  replies[strip] = [reply]
  await push('บันทึกราคา')
  expect([dialogs().length, top().includes('ไม่ทราบว่าบันทึกราคาแล้วหรือยัง'), top().includes('แผงละ 125.00 บาท'), top().includes(' แล้วราคา')]).toEqual([1, true, true, false])
  await push('เปลี่ยนราคาปลีก: แผง')
  expect([dialogs().length, sent.length]).toEqual([1, 1])
  await push('โหลดราคาตอนนี้')
  expect([top().includes('ไม่ทราบว่าบันทึก'), document.activeElement?.textContent]).toEqual([false, expect.stringContaining('ดูก่อนว่าครั้งก่อนบันทึกแล้วหรือยัง')])
  await push('เปลี่ยนราคาปลีก: แผง')
  expect(dialogs().length).toBe(2)
})

test('PRD-08/S25 the history says who did what and when, page by page, and when it is not all', async () => {
  const history = `${list}/history`
  replies[history] = [{ status: 200, body: { changes: [of(price(95, 1, null, { startsAt: later.startsAt }), { isCancelled: true }), of(price(94, 3, null)), of(price(93, 1, 9900, { startsAt: '2026-12-25T02:00:00Z' }))], next: 94 } }, refused(500, 'internal', 'ระบบผิดพลาด'), { status: 200, body: { changes: [of(price(91, 1, 12_050, { setBy: null }), { isRetired: true })] } }]
  await open()
  expect(asked.some((path) => path.startsWith(history))).toBe(false)
  await push('ดูประวัติราคา')
  for (const words of ['ยกเลิกราคาปลีก ที่ตั้งล่วงหน้าไว้ให้เริ่ม 1 ก.พ. 2570 00:00', 'เลิกใช้ราคาซื้อตั้งแต่ 3 แผง', 'หน่วย แผง = 10 เม็ด', 'ตั้งราคาปลีก: แผงละ 99.00 บาท', 'มีผลตั้งแต่ 25 ธ.ค. 2569 09:00', 'โดย สมมติ เจ้าของ เมื่อ 24 ธ.ค. 2569 14:05', 'ชื่อหน่วยเป็นชื่อที่ใช้อยู่ตอนนี้']) expect(top()).toContain(words)
  await push('ดูเพิ่ม')
  expect(top()).toContain('ที่เห็นยังไม่ครบ')
  await push('ลองใหม่')
  expect(asked.filter((path) => path.startsWith(history))).toEqual([history, `${history}?before=94`, `${history}?before=94`])
  for (const words of ['ตั้งราคาปลีก: แผงละ 120.50 บาท', 'เลิกใช้หน่วยนี้แล้ว', 'โดย ไม่ทราบ', 'ไม่มีรายการเก่ากว่านี้']) expect(top()).toContain(words)
})

test('PRD-08/S24 PRD-08/S22 to stop a price or take one back is said the same way, and is not sent again by itself', async () => {
  await open()
  replies[strip] = ['no answer']
  await push('เลิกใช้ราคาสมาชิก: แผง')
  await push('เลิกใช้ราคานี้')
  expect([sent.length, top().includes('ไม่ทราบว่าบันทึกราคาแล้วหรือยัง'), top().includes('ที่คุณส่งไป: เลิกใช้ราคาสมาชิก')]).toEqual([1, true, true])
  await push('โหลดราคาตอนนี้')
  replies[`${strip}/cancel`] = [changed]
  await push('ยกเลิกราคาปลีก ที่จะเริ่ม 1 ก.พ. 2570 00:00: แผง')
  await push('ยกเลิกราคาล่วงหน้า')
  expect([sent.length, dialogs().length, top().includes('มีคนแก้ไปก่อน'), top().includes('ที่คุณส่งไป: ยกเลิกราคาปลีก')]).toEqual([2, 1, true, true])
})

/** What the other page did, or the time. Each is of the strip. */
const become = (rest: Partial<UnitPrices>) => { prices = { ...prices, units: prices.units.map((each) => (each.id === 11 ? { ...each, ...rest } : each)) } }
const ways: [string, string, string, string][] = [
  ['to set', 'เปลี่ยนราคาปลีก: แผง', 'บันทึกราคา', strip],
  ['to stop', 'เลิกใช้ราคาปลีก: แผง', 'เลิกใช้ราคานี้', strip],
  ['to cancel', 'ยกเลิกราคาปลีก ที่จะเริ่ม 1 ก.พ. 2570 00:00: แผง', 'ยกเลิกราคาล่วงหน้า', `${strip}/cancel`],
]

test.each(ways)('PRD-08/S23 %s a price of a unit that got another name: both names are said', async (_, first, then, path) => {
  await open()
  await push(first)
  become({ name: 'กล่อง' })
  replies[path] = [changed]
  await push(then)
  expect(sent).toEqual([{ path, body: expect.objectContaining({ version: 93, readAt, unit: 'แผง' }) }])
  for (const words of ['มีคนแก้ไปก่อน ครั้งนี้จึงยังไม่ได้บันทึก', 'จาก “แผง = 10 เม็ด” เป็น “กล่อง = 10 เม็ด”']) expect(top()).toContain(words)
})

test('PRD-08/S23 the names are said also when the prices of now came only later', async () => {
  await open()
  await push('เลิกใช้ราคาปลีก: แผง')
  become({ name: 'กล่อง' })
  replies[strip] = [changed]
  replies[list] = ['no answer']
  await push('เลิกใช้ราคานี้')
  expect([top().includes('มีคนแก้ไปก่อน'), top().includes('“กล่อง')]).toEqual([true, false])
  await push('โหลดราคาตอนนี้')
  expect(top()).toContain('จาก “แผง = 10 เม็ด” เป็น “กล่อง = 10 เม็ด”')
})

test.each(ways)('PRD-08/S26 %s from before a price for later began: that is said, and which one', async (_, first, then, path) => {
  await open()
  await push(first)
  become({ readAt: '2027-02-01T00:00:00Z', now: [later], later: [] })
  replies[path] = [changed]
  await push(then)
  expect(sent.length).toBe(1)
  expect(top()).not.toContain('มีคนแก้ไปก่อน')
  for (const words of ['ราคาที่ตั้งล่วงหน้าเริ่มใช้แล้ว ครั้งนี้จึงยังไม่ได้บันทึก', 'ราคาปลีก: แผงละ 130.00 บาท เริ่มใช้แล้วเมื่อ 1 ก.พ. 2570 00:00']) expect(top()).toContain(words)
})

test('PRD-08/S27 the questions say what will really be', async () => {
  become({ later: [later, price(95, 1, 12_000, { priceType: 'member', startsAt: later.startsAt }), price(96, 5, 9000, { startsAt: '2027-01-01T02:30:00Z' })] })
  await open()
  await push('เลิกใช้ราคาปลีก: แผง')
  expect([top().includes('หน่วยนี้จะไม่มีราคาปลีกจนกว่าราคาที่ตั้งล่วงหน้าจะเริ่ม'), top().includes('จนกว่าจะตั้งใหม่')]).toEqual([true, false])
  await push('ยังไม่เลิกใช้')
  await push('ยกเลิกราคาสมาชิก ที่จะเริ่ม 1 ก.พ. 2570 00:00: แผง')
  expect(top()).toContain('จะไม่เริ่มใช้ ราคาตอนนี้ใช้ต่อ')
  await push('ไม่ยกเลิก')
  await push('ยกเลิกราคาซื้อตั้งแต่ 5 แผง ที่จะเริ่ม 1 ม.ค. 2570 09:30: แผง')
  expect([top().includes('ราคาตอนนี้ใช้ต่อ'), top().includes('ตอนนี้ยังไม่ได้ตั้งราคาซื้อตั้งแต่ 5 แผง')]).toEqual([false, true])
  await push('ไม่ยกเลิก')
  await push('เพิ่มราคาตามจำนวน: แผง')
  await choose(field(quantity), '5')
  expect(top()).toContain('ราคาที่ตั้งล่วงหน้าไว้ยังเริ่มตามเวลา')
  await pick('ตั้งล่วงหน้า')
  await choose(field('วันที่เริ่มใช้'), '2027-01-01')
  await choose(field('เวลาที่เริ่มใช้'), '09:30')
  expect([top().includes('ยังเริ่มตามเวลา'), top().includes('ราคาที่ตั้งไว้เวลานี้จะถูกแทน')]).toEqual([false, true])
})

test('PRD-08/S19 saved, but the prices of now came only with something else that was saved: prices can be set again', async () => {
  const client = new QueryClient()
  await mount(screen(client, true))
  await settle()
  await click(find('tbody button'))
  await settle()
  replies[list] = [{ status: 200, body: prices }, 'no answer']
  await act(async () => { await client.invalidateQueries({ queryKey: [list] }) })
  await push('เลิกใช้ราคาปลีก: แผง')
  await push('เลิกใช้ราคานี้')
  expect(names()).toContain('โหลดราคาตอนนี้')
  await act(async () => { await client.invalidateQueries({ queryKey: [list] }) })
  await settle()
  await push('เปลี่ยนราคาปลีก: แผง')
  expect([names().includes('โหลดราคาตอนนี้'), dialogs().length]).toEqual([false, 2])
})

test('PRD-08/S23 a new name stands with the units and barcodes too, and a form that is open keeps what was typed', async () => {
  const details = { ...row, dosageForm: null, route: null, isKit: false, ingredientsKnown: 'unknown', ingredients: [], manufacturer: null, registrationNo: null }
  const product = (version: number) => ({ status: 200, body: { id: 1, version, canSell: true, cannotSellBecause: [], needsPharmacist: false, checkedAt: null, checkedBy: null, conditionText: null, classConflict: null, shop: null, details } })
  replies['/api/products/1'] = [product(1), product(2)]
  replies['/api/products/1/units'] = [unitsOf(1, 'แผง'), unitsOf(2, 'กล่อง')]
  await open(true, true)
  expect(unitsSeen()).toContain('แผง = 10 เม็ด')
  await push('เปลี่ยนราคาปลีก: แผง')
  await choose(field(baht), '125')
  replies[strip] = [changed]
  let answer: (() => void) | undefined
  hold = new Promise((done) => { answer = done })
  await push('บันทึกราคา')
  // While that is on its way, a form for the unit is open too.
  await push('แก้หน่วย: แผง')
  await choose(field('ชื่อหน่วย'), 'พิมพ์ค้าง')
  await act(async () => answer?.())
  await settle()
  expect(unitsSeen()).toContain('กล่อง = 10 เม็ด')
  expect([field('ชื่อหน่วย').value, field(baht).value]).toEqual(['พิมพ์ค้าง', '125'])
})

test('PRD-08/S23 who may not edit products does not ask for the units after that either', async () => {
  await open()
  await push('เปลี่ยนราคาปลีก: แผง')
  replies[strip] = [changed]
  await push('บันทึกราคา')
  expect(asked.filter((path) => /products\/1(\/units)?$/.test(path))).toEqual([])
})

const status = () => find('[aria-label="รายละเอียดสินค้า"]').textContent
const onlyBase = (rest: Partial<UnitPrices> = {}, uses = {}) => { prices = { ...prices, ...uses, units: [{ ...prices.units[0]!, ...rest }] } }

test.each<[string, () => void]>([
  ['none', () => onlyBase()],
  ['only one for later', () => onlyBase({ later: [later] })],
  ['only one that ended', () => onlyBase({ now: [price(91, 1, null)] })],
  ['only one for members, which is not used', () => onlyBase({ now: [price(91, 1, 500, { priceType: 'member' })] }, { usesMember: false })],
])('PRD-01/S110 a product with no price that counts (%s) cannot be sold, and a button goes to where it is set', async (_, set) => {
  set()
  await open()
  expect([status().includes('ขายไม่ได้ยังไม่มีราคา'), status().includes('ขายได้')]).toEqual([true, false])
  await push('ไปตั้งราคา')
  expect(nameOf(document.activeElement!)).toMatch(/ราคาปลีก: เม็ด$/)
})

test('PRD-01/S110 a price that counts is enough, and once it is set the words go', async () => {
  onlyBase()
  await open()
  await push('ตั้งราคาปลีก: เม็ด')
  onlyBase({ now: [price(91, 1, 500)] })
  await choose(field(baht), '5')
  await push('บันทึกราคา')
  expect([status().includes('ยังไม่มีราคา'), status().includes('ขายได้'), names().includes('ไปตั้งราคา')]).toEqual([false, true, false])
})

test('PRD-01/S111 when the prices cannot be loaded, nothing says that it can be sold or that it has no price', async () => {
  replies[list] = ['no answer']
  await open()
  expect([status().includes('ไม่ทราบว่ามีราคาแล้วหรือยัง'), /ขายได้|ยังไม่มีราคา/.test(status())]).toEqual([true, false])
})

test('PRD-01/S110 a price for members alone sells nothing yet, also where such prices are used', async () => {
  onlyBase({ now: [price(91, 1, 500, { priceType: 'member' })] })
  await open()
  expect([status().includes('ขายไม่ได้ยังไม่มีราคา'), status().includes('ขายได้')]).toEqual([true, false])
})

test('PRD-01/S111 without an answer to ending the only price, nothing says that it can be sold until the prices are loaded', async () => {
  onlyBase({ now: [price(91, 1, 500)] })
  await open()
  expect(status()).toContain('ขายได้')
  replies[base] = ['no answer']
  await push('เลิกใช้ราคาปลีก: เม็ด')
  await push('เลิกใช้ราคานี้')
  expect([status().includes('ไม่ทราบว่ามีราคาแล้วหรือยัง'), status().includes('ขายได้')]).toEqual([true, false])
  onlyBase({ now: [] })
  await push('โหลดราคาตอนนี้')
  expect([status().includes('ขายไม่ได้ยังไม่มีราคา'), status().includes('ไม่ทราบว่ามีราคา')]).toEqual([true, false])
})
