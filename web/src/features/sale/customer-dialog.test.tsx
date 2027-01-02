// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { act, type ComponentProps } from 'react'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import type { KeptBill } from '@/local/bill'
import { areOfAnother, askAnew, removeLine, setAnswer, setCustomer, setNames, type Cart } from '@/local/cart'
import { checkCart } from '@/local/cart-check'
import type { AddedCustomer, CustomersHere } from '@/local/customer-store'
import { openBills, takerOf } from '@/local/open-bill'
import { firstKeys, saleKeys, whyNotKey } from '@/local/sale-keys'
import { saleStore } from '@/local/sale-store'
import { openStore } from '@/local/store'
import { clock, codeOf, drug, goods, lot, people, pharmacy, price, setOf, staffName, thing } from '@/samples/sale'
import { cartOf, shopWith } from '@/samples/sale-gates'
import { choose, click, described, mount, pass, press, scan, settled, until } from '@/ui/testing'
import { isOfScanner, type Customers } from './customer-dialog'
import { SoldDialog } from './pay-dialog'
import { SalePage } from './sale-page'
import { TillPage } from './till-page'
import type { Sale } from './use-sale'

// Every customer, phone and product is made up.
let sale: Sale
vi.mock(import('./bill-discount'), async (load) => ({ ...await load(), BillDiscountRow: (its) => { sale = its.sale; return <></> } }))

const [one, two, three] = ['หนึ่ง', 'สอง', 'สาม'].map((name, i) => ({ key: `00000000-0000-4000-8000-00000000000${i + 1}`, name: `ลูกค้าสมมติ ${name}`, phoneEnd: `765432${i + 1}`.slice(-4) })) as [Row, Row, Row]
type Row = { key: string; name: string; phoneEnd: string | null; foundAs?: string; mergedKeys?: string[]; filesHere?: string[] }
const here = (...customers: Row[]): CustomersHere => ({ is: 'searched', customers, isMore: false, asOf: 0 })
const device = { find: vi.fn<Customers['find']>(), ask: vi.fn<Customers['ask']>(), add: vi.fn<Customers['add']>() }
/** The second one as it comes with the keyboard in Thai. */
const [code, thai] = ['2000000000022', '/จจจจจจจจจจ//']
beforeEach(() => {
  localStorage.clear()
  device.find.mockReset().mockImplementation(async (typed) => here(...[one, two].filter(({ name, phoneEnd }) => name.includes(typed) || phoneEnd === typed)))
  device.ask.mockReset().mockRejectedValue(new Error('no net'))
  device.add.mockReset().mockResolvedValue({ is: 'saved', key: three.key })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

const dialog = () => document.querySelector('[role=dialog]')?.textContent ?? ''
const text = () => document.body.textContent
const field = (label = 'ค้นด้วยชื่อหรือเบอร์') => [...document.querySelectorAll<HTMLInputElement>('[role=dialog] input')].find((each) => each.labels?.[0]?.textContent === label)!
const rows = () => [...document.querySelectorAll('[role=dialog] li')].map((each) => each.textContent.replace(/เบอร์ลงท้าย.*/, ''))
const button = (name: string) => [...document.querySelectorAll('button')].find((each) => each.textContent.startsWith(name))
const shows = (check: () => void | Promise<void>) => until(async () => { await act(async () => {}); await check() })
const inSearch = () => document.activeElement?.getAttribute('role') === 'combobox'
async function look(typed: string, want?: string[]) { await choose(field(), typed); if (want) await shows(() => expect(rows()).toEqual(want)) }
async function says(typed: string, words: string) {
  await choose(field(), typed)
  await shows(() => expect(dialog(), typed).toContain(words))
  expect(dialog().includes('ไม่พบ'), typed).toBe(words.includes('ไม่พบ'))
}
async function pick(each: Row) { await press('F8'); await look(each.name, [each.name]); await press('Enter'); await shows(() => expect(dialog()).toBe('')) }
async function page(more: Partial<ComponentProps<typeof SalePage>> = {}) {
  const its = (now = more) => <SalePage set={setOf(goods, [lot(11, 1), lot(31, 3)])} customers={device} shop={pharmacy} person={people[0]!} clock={clock} billId="bill-1" staffName={staffName} onPay={async () => 'back'} {...now} />
  const show = await mount(its())
  await scan(codeOf(1))
  return { show: (now: typeof more) => show(its({ ...more, ...now })), close: () => show(null) }
}

test('POS-04/S1 POS-04/S2 POS-04/S8 POS-04/S22 those on this device are there before the server answers, its own come after them, and one that is left is taken with Enter', async () => {
  let answer!: (its: Awaited<ReturnType<Customers['ask']>>) => void
  device.ask.mockImplementation((typed) => (typed === 'ลูกค้า' ? new Promise((done) => { answer = done }) : Promise.resolve({ customers: [{ ...three, name: 'คนช้าสมมติ' }], isMore: true })))
  await page()
  await press('F8')
  await shows(() => expect(document.activeElement === field()).toBe(true))
  await look('ลูกค้า', [one.name, two.name])
  await press('Enter')
  expect([rows().length, sale.cart.customer]).toEqual([2, null])
  await shows(() => expect(device.ask).toHaveBeenCalledTimes(1))
  await act(async () => answer({ customers: [three, { ...two, name: 'ชื่อใหม่สมมติ' }], isMore: true }))
  expect([rows(), dialog().includes('ยังมีอีก')]).toEqual([[one.name, 'ชื่อใหม่สมมติ', three.name], true])
  await look('คนช้า', ['คนช้าสมมติ'])
  await look('ลูกค้า', [one.name, two.name])
  await look('หนึ่ง', [one.name, 'คนช้าสมมติ'])
  await act(async () => answer({ customers: [two], isMore: false }))
  expect(rows()).toEqual([one.name, 'คนช้าสมมติ'])
  await press('Escape')
  expect([dialog(), sale.cart.customer]).toEqual(['', null])
  device.ask.mockRejectedValue(new Error('no net'))
  await pick(one)
  expect([sale.cart.customer, takerOf(sale.cart), inSearch(), sale.result.bill.customer]).toEqual([{ key: one.key, name: one.name }, { name: one.name, age: null }, true, one.key])
  expect([text().includes('ยังไม่ได้ตรวจกับประวัติแพ้ยาในแฟ้ม'), text().includes('ปลอดภัย')]).toEqual([true, false])
  await click(button('เปลี่ยนลูกค้า')!)
  await look('สอง', [two.name])
  await click(button(two.name)!)
  expect([dialog(), sale.cart.receiver]).toEqual(['', two.name])
})

test('POS-04/S50 POS-04/S51 POS-04/S52 two that the server knows as one become one row at the place of the first, and the bill is for the main one or for whom it was chosen before', async () => {
  const main = { ...two, foundAs: one.name, mergedKeys: [one.key] }
  let answer!: (its: Awaited<ReturnType<Customers['ask']>>) => void
  device.ask.mockImplementation(() => new Promise((done) => { answer = done }))
  await page()
  await pick(one)
  device.find.mockResolvedValue(here(one, three, two))
  await press('F8')
  await look('ลูกค้า', [one.name, three.name, two.name])
  await shows(() => expect(device.ask).toHaveBeenLastCalledWith('ลูกค้า', expect.anything()))
  // An older server does not say it.
  await act(async () => answer({ customers: [two], isMore: false }))
  expect(rows()).toEqual([one.name, three.name, two.name])
  await look('ลูกค้าส', [one.name, three.name, two.name])
  await shows(() => expect(device.ask).toHaveBeenLastCalledWith('ลูกค้าส', expect.anything()))
  await act(async () => answer({ customers: [main], isMore: false }))
  expect([rows(), dialog().includes('พบ 2 ราย'), sale.result.bill.customer]).toEqual([[`${two.name}พบจากแฟ้ม “${one.name}” ที่รวมอยู่กับแฟ้มนี้`, three.name], true, one.key])
  await click(button(two.name)!)
  expect([sale.cart.customer, sale.cart.receiver, sale.result.bill.customer]).toEqual([{ key: two.key, name: two.name }, two.name, two.key])
})

test('POS-04/S52 a bill for a file that was merged since is paid as any other, and nothing warns', async () => {
  const onPay = vi.fn(async () => 'back' as const)
  await page({ onPay })
  await pick(one)
  const before = text()
  device.find.mockResolvedValue(here({ ...two, foundAs: one.name, filesHere: [one.key] }))
  await press('F8')
  await look('หนึ่ง', [`${two.name}พบจากแฟ้ม “${one.name}” ที่รวมอยู่กับแฟ้มนี้`])
  await press('Escape')
  await shows(() => expect(text()).toBe(before))
  await press('F4')
  expect([onPay.mock.calls.length, sale.result.bill.customer]).toEqual([1, one.key])
})

test('POS-04/S56 no row moves, goes or grows while somebody presses one and the server answers, and it is the one that they get', async () => {
  const main = { ...two, foundAs: one.name, mergedKeys: [one.key] }
  let answer!: (its: Awaited<ReturnType<Customers['ask']>>) => void
  device.ask.mockImplementation(() => new Promise((done) => { answer = done }))
  device.find.mockResolvedValue(here(one, two, three))
  await page()
  const [was, now] = [[one.name, two.name, three.name], [`${two.name}พบจากแฟ้ม “${one.name}” ที่รวมอยู่กับแฟ้มนี้`, three.name]]
  const point = (type: string) => act(async () => { button(three.name)!.dispatchEvent(new PointerEvent(type, { bubbles: true })) })
  for (const end of ['pointercancel', 'pointerup']) {
    await press('F8')
    await look(end === 'pointerup' ? 'ลูกค้าส' : 'ลูกค้า', was)
    await shows(() => expect(device.ask).toHaveBeenLastCalledWith(field().value, expect.anything()))
    const words = dialog()
    await point('pointerdown')
    await act(async () => answer({ customers: [main], isMore: false }))
    expect([rows(), dialog()]).toEqual([was, words])
    await point(end)
    expect(rows()).toEqual(was) // the click is still to come
    if (end === 'pointerup') await click(button(three.name)!)
    else { await shows(() => expect(rows()).toEqual(now)); await press('Escape') }
  }
  expect(sale.cart.customer).toEqual(fileOf(three))
})

test.each<[string, Row[] | null, boolean]>([
  ['nobody answers', null, true], ['the server says the same', [{ ...two, mergedKeys: [one.key] }], true], ['the server says that they are two', [two, one], false], ['an older server says nothing of it', [two], false],
])('POS-04/S57 the main file of who was asked, as this device has it, and %s', async (_, theirs, isSame) => {
  if (theirs) device.ask.mockResolvedValue({ customers: theirs, isMore: false })
  await page()
  await act(async () => { sale.run('made up', (cart, now) => setCustomer(cart, now, one)) })
  await act(async () => { sale.run('made up', (cart, now) => setAnswer(cart, now, 'g6pd', { is: 'yes' })) })
  device.find.mockResolvedValue(here({ ...two, filesHere: [one.key] }))
  await press('F8')
  await look('สอง')
  await shows(() => expect([dialog().includes('พบ '), dialog().includes('กำลังถามเซิร์ฟเวอร์')]).toEqual([true, false]))
  await click(button(two.name)!)
  expect([sale.cart.customer?.key, sale.cart.receiver, sale.cart.answers.g6pd.is, areOfAnother(sale.cart), text().includes('ให้ซักประวัติใหม่')]).toEqual([two.key, two.name, isSame ? 'yes' : 'not_asked', false, !isSame])
})

test.each([false, true])('POS-05/S29 whoever was chosen after somebody else was asked stays when the questions begin anew, and so does who buys: %s', async (isForAnother) => {
  await page()
  await act(async () => { sale.run('made up', (cart, around) => setNames(cart, around, { receiver: 'ชื่ออื่นสมมติ', buyer: isForAnother ? 'ผู้ซื้อสมมติ' : null, isForAnother })) })
  await act(async () => { sale.run('made up', (cart, around) => setAnswer(cart, around, 'g6pd', { is: 'yes' })) })
  await pick(one)
  await press('a', { alt: true, code: 'KeyA' })
  expect(dialog()).toContain('คำตอบที่ถามไว้จะใช้กับคนที่เพิ่งเลือก')
  await click(button('เริ่มถามคนใหม่')!)
  expect([sale.cart.customer, sale.cart.receiver, sale.cart.buyer, sale.cart.isForAnother, sale.cart.answers.g6pd.is, dialog().includes('คำตอบที่ถามไว้')]).toEqual([{ key: one.key, name: one.name }, one.name, isForAnother ? 'ผู้ซื้อสมมติ' : null, isForAnother, 'not_asked', false])
})

test('POS-04/S3 POS-04/S4 it says what to type, and not found only of who was looked for, and where', async () => {
  await page()
  await press('F8')
  for (const [typed, words] of [['ก', 'พิมพ์เพิ่ม'], ['08000', 'เบอร์ยังไม่ครบ'], ['ก'.repeat(101), 'ยาวเกินไป']] as const) await says(typed, words)
  expect([device.find, device.ask].map((each) => each.mock.calls.length)).toEqual([0, 0])
  await says('ไม่มีใคร', 'ไม่พบในเครื่องนี้ อาจมีแฟ้มที่สาขาอื่น')
  device.find.mockResolvedValue({ is: 'no_list', because: 'not_come' })
  await says('คนอื่น', 'ยังไม่ได้ค้น เพราะเครื่องนี้ไม่มีรายชื่อ')
  device.ask.mockResolvedValue({ customers: [], isMore: false })
  await says('ใครก็ได้', 'ไม่พบในแฟ้มลูกค้าของร้าน')
})

test('POS-04/S5 POS-04/S6 POS-04/S7 somebody new is the customer at once, one for two presses, and nobody while something is wrong, the disk is full or the phone is known', async () => {
  await page()
  const openNew = async (typed: string) => { await press('F8'); await look(typed); await click(button('เพิ่มลูกค้าใหม่')!) }
  await openNew('0812345678')
  expect([field('ชื่อ').value, field('เบอร์').value, document.activeElement === field('ชื่อ')]).toEqual(['', '0812345678', true])
  const answers: [AddedCustomer, string][] = [[{ is: 'wrong', wrong: { name: 'ใส่ชื่อลูกค้า', phone: 'ใส่เบอร์' } }, 'ใส่ชื่อลูกค้า'], [{ is: 'failed', because: 'no_room', error: 'x' }, 'ที่เก็บของเครื่องนี้เต็ม'], [{ is: 'same_phone', customers: [two], isMore: false }, `มีคนใช้เบอร์นี้แล้ว 1 ราย`]]
  await choose(field('ชื่อ'), ' คนใหม่  สมมติ ')
  for (const [its, words] of answers) {
    device.add.mockResolvedValueOnce(its)
    await click(button('เพิ่มและเลือกคนนี้')!)
    await shows(() => expect(dialog()).toContain(words))
    expect([field('ชื่อ').value, sale.cart.customer]).toEqual([' คนใหม่  สมมติ ', null])
  }
  await pass(650) // the same press twice says nothing of who it is
  const calls = device.add.mock.calls.length
  await act(async () => { button('บันทึกเป็นคนใหม่')!.click(); button('บันทึกเป็นคนใหม่')!.click() })
  await shows(() => expect(dialog()).toBe(''))
  expect([device.add.mock.calls.slice(calls), sale.cart.customer, inSearch()]).toEqual([[[{ name: ' คนใหม่  สมมติ ', phone: '0812345678', isSure: true }]], { key: three.key, name: 'คนใหม่ สมมติ' }, true])
  await openNew('ชื่อสมมติ')
  expect([field('ชื่อ').value, field('เบอร์').value]).toEqual(['ชื่อสมมติ', ''])
  device.add.mockResolvedValueOnce({ is: 'same_phone', customers: [two], isMore: false })
  await click(button('เพิ่มและเลือกคนนี้')!)
  await shows(() => expect(button(two.name)).toBeTruthy())
  await pass(650)
  await click(button(two.name)!)
  expect(sale.cart.customer?.key).toBe(two.key)
})

test('POS-04/S10 POS-04/S40 POS-04/S11 what is scanned over it is no name, no phone and not in the bill, and it says so also after something else was said', async () => {
  await page()
  const places: [string, string][] = [['ค้นด้วยชื่อหรือเบอร์', 'สม'], ['ชื่อ', 'คนสมมติ'], ['เบอร์', '08']]
  for (const [label, typed] of places) {
    await press('F8')
    if (label !== places[0]![0]) await click(button('เพิ่มลูกค้าใหม่')!)
    await choose(field(label), typed)
    field(label).focus()
    await scan(code)
    expect([field(label).value, dialog().includes('ยังไม่ได้ใส่สินค้าที่ยิง'), sale.cart.lines.length], label).toEqual([typed, true, 1])
    await press('F4')
    expect([dialog().includes('ยังไม่ได้ใส่สินค้าที่ยิง'), dialog().includes('ใช้ค่านั้นหรือปิดกล่องก่อน')], label).toEqual([true, true])
    for (const slow of [code, thai]) {
      await choose(field(label), slow)
      expect(described(field(label)).join(), `${label} ${slow}`).toContain('ยังไม่ได้ใส่สินค้าในบิล')
      if (label === places[0]![0]) await pass(300)
      else await click(button('เพิ่มและเลือกคนนี้')!)
    }
    await press('Escape')
  }
  button('ลูกค้า')!.focus()
  await press('F8')
  button('กลับไปขายต่อ')!.focus()
  await scan(code)
  expect([dialog().includes('ยังไม่ได้ใส่สินค้าที่ยิง'), device.add.mock.calls.length, sale.cart.lines.length]).toEqual([true, 0, 1])
  for (const asked of [...device.find.mock.calls, ...device.ask.mock.calls]) expect(asked[0]).not.toMatch(/\d{8}/)
  expect(['0812345678', '081-234-5678', '+66812345678', '0066812345678', '021234567', '08123456', '0001', '+447000000000'].filter(isOfScanner)).toEqual([])
  expect([code, thai, 'สม 20000000000', `${code} 2000000000039`, '20000011'].map(isOfScanner)).toEqual(Array(5).fill(true))
  // POS-04/S40
  expect(['AB-12345', 'ab12345', '200000001', '2000000011', '08120000011'].filter((each) => !isOfScanner(each))).toEqual([])
  const [names, codes] = [['คุณตุ๊', 'คุณจุ๊', 'คุณโตโต', 'คุณเกี๊ยะ', 'น้ำ', 'ฤทธิ์', 'จุฑาภรณ์'], ['ฤฺฉ-ๅ/-ภถ', 'ฤฺๅ/-ภถุึค']]
  expect([names.filter(isOfScanner), codes.filter(isOfScanner)]).toEqual([[], codes])
  for (const name of names.slice(0, 3)) {
    await press('F8')
    await look(name)
    await shows(() => expect(device.find.mock.lastCall?.[0]).toBe(name))
    await click(button('เพิ่มลูกค้าใหม่')!)
    await click(button('เพิ่มและเลือกคนนี้')!)
    await shows(() => expect(sale.cart.customer?.name).toBe(name))
  }
  expect(['จตุพร', 'Anna B', '812345678', '6621234567', '0212345'].filter(isOfScanner)).toEqual([])
})

const around = shopWith({ person: 1 })
const fileOf = ({ key, name }: Row) => ({ key, name })
const asked = () => setNames(setAnswer(cartOf(around, [[1, 1], [4, 1]]), around, 'g6pd', { is: 'unknown' }).cart, around, { receiver: 'พิมพ์เองสมมติ', buyer: 'ผู้ซื้อสมมติ', isForAnother: true }).cart
test('POS-04/S12 POS-04/S13 POS-04/S15 POS-04/S21 the first one may be who was asked, and after that another one or none is somebody else', () => {
  const first = setCustomer(asked(), around, one).cart
  expect(first).toMatchObject({ customer: fileOf(one), receiver: one.name, buyer: 'ผู้ซื้อสมมติ', isForAnother: true, answers: { g6pd: { is: 'unknown' } } })
  expect(setCustomer(first, around, { ...one }).cart).toEqual(first)
  const nobody = cartOf(around, [[1, 1], [4, 1]])
  const own = { ...first, isForAnother: null }
  for (const [next, now] of [[two, { customer: fileOf(two), receiver: two.name }], [null, {}]] as const) expect(setCustomer(own, around, next).cart).toEqual({ ...nobody, ...now })
  expect(areOfAnother(first)).toBe(true)
  const answered = setAnswer(nobody, around, 'g6pd', { is: 'unknown' }).cart
  const named = (receiver: string | null) => areOfAnother(setCustomer(setNames(answered, around, { receiver, buyer: null, isForAnother: null }).cart, around, one).cart)
  expect([named(null), named(' ลูกค้าสมมติ  หนึ่ง'), named('ลูกค้าสมมติ'), areOfAnother(setCustomer(setNames(nobody, around, { receiver: 'อื่นสมมติ', buyer: null, isForAnother: null }).cart, around, one).cart)]).toEqual([false, false, true, false])
  const self = setAnswer(setCustomer(nobody, around, one).cart, around, 'g6pd', { is: 'unknown' }).cart
  const turn = (cart: typeof self, isForAnother: boolean) => setNames(cart, around, { ...cart, isForAnother }).cart
  const buys = turn(self, true)
  expect([buys, checkCart(buys, around).bill]).toMatchObject([{ customer: null, receiver: null, buyerCustomer: fileOf(one), buyer: one.name }, { buyerCustomer: one.key, receiver: null }])
  expect([checkCart(buys, around).bill.customer, turn(buys, false)]).toEqual([undefined, { ...self, isForAnother: false }])
  const both = setCustomer(buys, around, two).cart
  expect([areOfAnother(both), both.buyerCustomer, turn(both, false)]).toEqual([true, fileOf(one), { ...self, isForAnother: false }])
  // The way there, who takes it, what whoever buys had said before, and the way back.
  const [mine, theirs] = ['yes', 'none'] as const
  const answers = (cart: typeof self, is: typeof mine | typeof theirs, years: number) => setAnswer(setAnswer(cart, around, 'g6pd', { is }).cart, around, 'age', { is: 'yes', years, months: null }).cart
  const takers = { nobody: (cart: typeof self) => cart, 'a name': (cart: typeof self) => setNames(cart, around, { ...cart, receiver: 'ลูกสมมติ' }).cart, 'the same name': (cart: typeof self) => setNames(cart, around, { ...cart, receiver: one.name }).cart, 'a file': (cart: typeof self) => setCustomer(cart, around, two).cart }
  const backs = { self: (cart: typeof self) => turn(cart, false), 'their file': (cart: typeof self) => setCustomer(cart, around, one).cart }
  for (const isAsked of [true, false]) for (const isAnew of [true, false]) for (const [who, takes] of Object.entries(takers)) for (const isSaid of [true, false]) for (const [how, back] of Object.entries(backs)) {
    const was = setCustomer(nobody, around, one).cart
    const away = turn(isAsked ? answers(was, mine, 40) : was, true)
    expect(areOfAnother(away)).toBe(isAsked)
    const taken = takes(isAnew ? askAnew(away, around, true).cart : away)
    const now = back(isSaid ? answers(taken, theirs, 5) : taken)
    const want = isAsked ? { g6pd: { is: mine }, age: { is: 'yes', years: 40 } } : { g6pd: { is: 'not_asked' }, age: { is: 'not_asked' } }
    expect(now, `${isAsked} ${isAnew} ${who} ${isSaid} ${how}`).toMatchObject({ customer: fileOf(one), receiver: one.name, buyerCustomer: null, buyer: null, isForAnother: false, ownAnswers: null, answers: want })
    expect(areOfAnother(now)).toBe(false)
  }
  const late = { ...around, at: around.at + 25 * 3_600_000 }
  // Also when nobody asked the other one anything, so that only what is kept is too old.
  for (const away of [answers(buys, theirs, 5), askAnew(buys, around, true).cart]) expect(setNames(away, late, { ...away, isForAnother: false }).cart.answers.g6pd.is).toBe('not_asked')
  const empty = first.lines.reduce((cart, { key }) => removeLine(cart, around, key).cart, first)
  expect(empty).toMatchObject({ lines: [], customer: null, receiver: null, answers: nobody.answers })
  expect(setCustomer(first, shopWith({ person: 2 }), two)).toMatchObject({ cart: first, refused: 'not_the_seller' })
})

test('POS-04/S13 POS-04/S14 the page says that the answers went, and a bill for somebody else has the customer as the one who buys', async () => {
  const bills = openBills()
  await page({ bills })
  const answer = () => act(async () => sale.run('', (cart, now) => setAnswer(cart, now, 'g6pd', { is: 'unknown' })))
  await pick(one)
  await answer()
  bills.keepDraft('bill-1', { name: 'ชื่อบนฉลากสมมติ', picks: {}, edits: {}, wroteFor: {} })
  expect(bills.draftOf('bill-1')?.name).toBe('ชื่อบนฉลากสมมติ')
  await pick(two)
  expect([sale.cart.answers.g6pd.is, text().includes('คำตอบเดิมถูกล้าง ให้ซักประวัติใหม่'), sale.cart.lines.length, bills.draftOf('bill-1') ?? null]).toEqual(['not_asked', true, 1, null])
  await answer()
  await press('a', { alt: true, code: 'KeyA' })
  const name = field('ชื่อผู้รับยา')
  expect([name.value, name.readOnly, described(name).join().includes('ยังไม่ได้ตรวจกับประวัติแพ้ยาในแฟ้ม')]).toEqual([two.name, true, true])
  await click([...document.querySelectorAll<HTMLElement>('[role=dialog] [role=radio]')].find((each) => (each.textContent || each.closest('label')?.textContent || '').includes('ซื้อให้คนอื่น'))!)
  expect([dialog().includes('คำตอบที่ถามไว้จะใช้กับคนที่เพิ่งเลือก'), sale.result.bill.customer, sale.result.bill.buyerCustomer, takerOf(sale.cart)]).toEqual([true, undefined, two.key, undefined])
  await click(button('เริ่มถามคนใหม่')!)
  expect(sale.cart).toMatchObject({ customer: null, receiver: null, buyerCustomer: { key: two.key }, isForAnother: true, answers: { g6pd: { is: 'not_asked' } } })
  await press('Escape')
  expect(text()).toContain('เป็นผู้ซื้อ ยังไม่ได้เลือกคนใช้ยา')
  await act(async () => sale.run('', (cart, now) => setNames(cart, now, { ...cart, receiver: 'ชื่ออื่นสมมติ' })))
  await answer()
  await pick(one)
  expect([sale.cart.answers.g6pd.is, text().includes('ถามไว้ตอนใส่ชื่ออื่น')]).toEqual(['unknown', true])
  await click(button('เริ่มถามใหม่')!)
  expect([sale.cart.answers.g6pd.is, sale.cart.customer?.key, text().includes('ถามไว้ตอนใส่ชื่ออื่น')]).toEqual(['not_asked', one.key, false])
  await press('F8')
  await click(button('เอาลูกค้าออก')!)
  expect([sale.cart.customer, sale.cart.receiver, text().includes(one.name)]).toEqual([null, null, false])
})

const radio = (name: string) => [...document.querySelectorAll<HTMLElement>('[role=dialog] [role=radio]')].find((each) => (each.textContent || each.closest('label')?.textContent || '').startsWith(name))!
const keys = () => { const { customer, buyerCustomer } = sale.result.bill; return [customer, buyerCustomer] }
test('POS-04/S30 POS-04/S31 POS-04/S32 POS-04/S33 POS-04/S36 who takes it and who buys it are chosen apart, and one stays when the other changes', async () => {
  const bills = openBills()
  await page({ bills })
  const answer = () => act(async () => sale.run('', (cart, now) => setAnswer(cart, now, 'g6pd', { is: 'unknown' })))
  await pick(one)
  await press('F8')
  await click(radio('ซื้อให้คนอื่น'))
  expect([keys(), radio('คนใช้ยา: ยังไม่ได้เลือก').getAttribute('aria-checked'), takerOf(sale.cart)]).toEqual([[undefined, one.key], 'true', undefined])
  await look(two.name, [two.name])
  await press('Enter')
  expect([keys(), takerOf(sale.cart)?.name, dialog(), inSearch()]).toEqual([[two.key, one.key], two.name, '', true])
  expect([text().includes(two.name), text().includes(`ผู้ซื้อ: ${one.name}`)]).toEqual([true, true])
  await answer()
  bills.keepDraft('bill-1', { name: 'ชื่อบนฉลากสมมติ', picks: {}, edits: {}, wroteFor: {} })
  const isStill = (...who: (string | undefined)[]) => { expect(keys()).toEqual(who); expect([sale.cart.answers.g6pd.is, bills.draftOf('bill-1')?.name, sale.cart.receiver, areOfAnother(sale.cart)]).toEqual(['unknown', 'ชื่อบนฉลากสมมติ', two.name, false]) }
  const asBuyer = async () => { await press('F8'); await click(radio('ผู้ซื้อ:')) }
  await asBuyer()
  await click(button('เพิ่มลูกค้าใหม่')!)
  await choose(field('ชื่อ'), three.name)
  await click(button('เพิ่มและเลือกคนนี้')!)
  isStill(two.key, three.key)
  await asBuyer()
  await click(button('เอาผู้ซื้อออก')!)
  isStill(two.key, undefined)
  // Nobody buys yet, so that is who is looked for.
  await press('F8')
  expect(radio('ผู้ซื้อ:').getAttribute('aria-checked')).toBe('true')
  for (const typed of ['0812345678', code, '']) { await choose(field(), typed); expect(button('ใช้ชื่อนี้'), typed).toBeUndefined() }
  await choose(field(), ' คนซื้อ  สมมติ ')
  await click(button('ใช้ชื่อนี้')!)
  isStill(two.key, undefined)
  expect([sale.cart.buyer, text().includes('ผู้ซื้อ: คนซื้อ สมมติ')]).toEqual(['คนซื้อ สมมติ', true])
  await pick(one)
  expect([keys(), sale.cart.answers.g6pd.is, sale.cart.buyer, sale.cart.isForAnother, text().includes('คำตอบเดิมถูกล้าง')]).toEqual([[one.key, undefined], 'not_asked', 'คนซื้อ สมมติ', true, true])
  await answer()
  await press('F8')
  await choose(field(), 'คนใช้สมมติ')
  await click(button('ใช้ชื่อนี้')!)
  expect([keys(), sale.cart.answers.g6pd.is, sale.cart.receiver, sale.cart.buyer]).toEqual([[undefined, undefined], 'not_asked', 'คนใช้สมมติ', 'คนซื้อ สมมติ'])
  await answer()
  await press('F8')
  await click(button('เอาลูกค้าออก')!)
  expect([sale.cart.answers.g6pd.is, sale.cart.receiver, sale.cart.buyer, sale.cart.isForAnother]).toEqual(['not_asked', null, 'คนซื้อ สมมติ', true])
  await press('F8')
  await click(radio('คนที่มาซื้อ'))
  await choose(field(), 'คนใช้สมมติ')
  expect([button('ใช้ชื่อนี้'), radio('ผู้ซื้อ:')]).toEqual([undefined, undefined])
})

test('POS-04/S34 the same file in both places: they buy for themselves', () => {
  const buys = setNames(setCustomer(cartOf(around, [[1, 1]]), around, one).cart, around, { receiver: null, buyer: null, isForAnother: true }).cart
  const self = { customer: fileOf(one), receiver: one.name, buyerCustomer: null, buyer: null, isForAnother: false }
  expect(setCustomer(buys, around, one).cart).toMatchObject(self)
  const both = setAnswer(setCustomer(buys, around, two).cart, around, 'g6pd', { is: 'unknown' }).cart
  expect([setCustomer(both, around, two, true).cart, setCustomer(both, around, one).cart]).toMatchObject([{ ...self, customer: fileOf(two), receiver: two.name, answers: { g6pd: { is: 'unknown' } } }, { ...self, answers: { g6pd: { is: 'not_asked' } } }])
  // Asked while it is for somebody else: it is of whoever takes it, and never of whoever buys.
  const asks = setAnswer(buys, around, 'g6pd', { is: 'unknown' }).cart
  expect([one, two].map((each) => setCustomer(asks, around, each).cart).map((cart) => [cart.answers.g6pd.is, areOfAnother(cart)])).toEqual([['not_asked', false], ['unknown', false]])
  expect(setCustomer(both, shopWith({ person: 2 }), one, true)).toMatchObject({ cart: both, refused: 'not_the_seller' })
})

const state = () => [sale.cart.customer?.key, sale.cart.answers.g6pd.is, text().includes('ถามไว้ตอนใส่ชื่ออื่น')]
test('POS-04/S35 answers of whoever buys are told of once it is for somebody else, and not when somebody goes back before they choose', async () => {
  await page()
  await pick(one)
  await act(async () => sale.run('', (cart, now) => setAnswer(cart, now, 'g6pd', { is: 'unknown' })))
  await press('F8')
  await click(radio('ซื้อให้คนอื่น'))
  expect(state()).toEqual([undefined, 'unknown', true])
  await click(radio('คนที่มาซื้อ'))
  expect(state()).toEqual([one.key, 'unknown', false])
  await click(radio('ซื้อให้คนอื่น'))
  await press('Escape')
  await press('F8')
  await click(radio('คนที่มาซื้อ'))
  expect(state()).toEqual([one.key, 'unknown', false])
  await click(radio('ซื้อให้คนอื่น'))
  await look(two.name, [two.name])
  await press('Enter')
  expect(state()).toEqual([two.key, 'unknown', true])
  await click(button('เป็นคำตอบของคนนี้แล้ว')!)
  expect(state()).toEqual([two.key, 'unknown', false])
})

test('POS-04/S32 POS-04/S35 POS-04/S36 POS-04/S44 names without a file are as those with one: nobody says whose the answers are before it is known who takes it, and whoever buys comes back', async () => {
  await page()
  const use = async (name: string) => { await choose(field(), name); await click(button('ใช้ชื่อนี้')!) }
  await pick(one)
  await act(async () => sale.run('', (cart, now) => setAnswer(cart, now, 'g6pd', { is: 'unknown' })))
  await press('F8')
  await click(radio('ซื้อให้คนอื่น'))
  expect([state(), button('เป็นคำตอบของคนนี้แล้ว'), !!button('เริ่มถามใหม่')]).toEqual([[undefined, 'unknown', true], undefined, true])
  await click(radio('คนที่มาซื้อ'))
  await click(button('เอาลูกค้าออก')!)
  for (const key of ['F8', 'a']) {
    await press('F8')
    await click(radio('ซื้อให้คนอื่น'))
    expect(text()).toContain('ยังไม่ได้เลือกคนใช้ยา')
    await use('ลูกสมมติ')
    if (!sale.cart.buyer) { await press('F8'); await use('แม่สมมติ') }
    expect([text().includes('ลูกสมมติ'), text().includes('ผู้ซื้อ: แม่สมมติ'), takerOf(sale.cart)?.name]).toEqual([true, true, 'ลูกสมมติ'])
    await act(async () => sale.run('', (cart, now) => setAnswer(cart, now, 'g6pd', { is: 'none' })))
    await press(key, key === 'a' ? { alt: true, code: 'KeyA' } : {})
    await click(radio('คนที่มาซื้อ'))
    await press('Escape')
    expect([takerOf(sale.cart), sale.cart.buyer, state(), text().includes('ลูกสมมติ')]).toEqual([{ name: 'แม่สมมติ', age: null }, null, [undefined, 'not_asked', false], false])
  }
})

test('POS-04/S57 two files of one customer are one who buys and takes it, and what was printed stays with the bill, only when the list here says so', () => {
  const unknown = (cart: Cart) => setAnswer(cart, around, 'g6pd', { is: 'unknown' }).cart
  const [main, alone] = [{ ...two, filesHere: [one.key, three.key] }, cartOf(around, [[1, 1]])]
  const self = { isForAnother: false, buyer: null, buyerCustomer: null }
  const forAnother = (cart: Cart) => setNames(cart, around, { receiver: null, buyer: null, isForAnother: true }).cart
  // One buys, and then the main file is who takes it: what they said of themselves comes back.
  const buys = forAnother(unknown(setCustomer(alone, around, one).cart))
  expect(setCustomer(buys, around, main).cart).toMatchObject({ ...self, customer: fileOf(two), receiver: two.name, answers: { g6pd: { is: 'unknown' } } })
  // One takes it, and then the main file is who buys.
  const takes = unknown(setCustomer(forAnother(alone), around, one).cart)
  const both = setCustomer(takes, around, main, true).cart
  expect([both, areOfAnother(both)]).toMatchObject([{ ...self, customer: fileOf(two), answers: { g6pd: { is: 'unknown' } } }, false])
  for (const its of [two, { ...two, filesHere: [three.key] }]) expect([setCustomer(buys, around, its).cart, setCustomer(takes, around, its, true).cart]).toMatchObject([{ isForAnother: true, buyerCustomer: fileOf(one) }, { isForAnother: true, customer: fileOf(one) }])
  const rounds = (its: Row) => {
    const [bills, cart] = [openBills(), setCustomer(alone, around, { ...one, name: two.name }).cart]
    const keep = (next: Cart) => { bills.keep(till, { cart: next, names: new Map() }); return bills.roundOf(cart.id) }
    return [keep(cart), keep(setCustomer(cart, around, its).cart)]
  }
  expect([main, two].map((its) => new Set(rounds(its)).size)).toEqual([1, 2])
})

test('POS-04/S35 POS-04/S43 whom the answers are of, when two have the same name, when somebody began anew, and when none is left', () => {
  const unknown = (cart: Cart) => setAnswer(cart, around, 'g6pd', { is: 'unknown' }).cart
  const away = setNames(unknown(setCustomer(cartOf(around, [[1, 1]]), around, one).cart), around, { receiver: null, buyer: null, isForAnother: true }).cart
  expect(areOfAnother(setCustomer(away, around, { ...two, name: one.name }).cart)).toBe(true)
  const anew = unknown(askAnew(away, around, true).cart)
  expect(areOfAnother(setCustomer(anew, around, two).cart)).toBe(false)
  expect(setCustomer(anew, around, two).cart).toMatchObject({ buyerCustomer: fileOf(one), answers: { g6pd: { is: 'unknown' } } })
  expect(areOfAnother(setAnswer(away, around, 'g6pd', { is: 'not_asked' }).cart)).toBe(false)
  // Whoever buys changed: what the one before had said is not theirs.
  const other = setCustomer(away, around, two, true).cart
  expect(setNames(other, around, { ...other, isForAnother: false }).cart).toMatchObject({ customer: fileOf(two), answers: { g6pd: { is: 'not_asked' } } })
  expect(setNames(setCustomer(away, around, two).cart, around, { receiver: 'อื่นสมมติ', buyer: 'อื่นสมมติ', isForAnother: true }).cart).toMatchObject({ receiver: two.name, buyer: one.name })
})

test('POS-04/S39 a server that refused is not one that is away, and it is asked again', async () => {
  device.ask.mockRejectedValueOnce(new Error('สมมติ', { cause: { code: 'forbidden' } }))
  await page()
  await press('F8')
  await look('ลูกค้า', [one.name, two.name])
  await shows(() => expect(dialog()).toContain('เพราะเซิร์ฟเวอร์ยังค้นให้ไม่ได้'))
  for (const words of ['เพราะติดต่อเซิร์ฟเวอร์ไม่ได้', `พบ 3 ราย`]) {
    if (words.startsWith('พบ')) device.ask.mockResolvedValue({ customers: [three], isMore: false })
    await click(button('ถามเซิร์ฟเวอร์อีกครั้ง')!)
    expect([inSearch(), document.activeElement === field(), rows().slice(0, 2)]).toEqual([false, true, [one.name, two.name]])
    await shows(() => expect(dialog()).toContain(words))
  }
  expect(button('ถามเซิร์ฟเวอร์อีกครั้ง')).toBeUndefined()
})

test('POS-04/S41 POS-04/S42 POS-04/S43 back from adding one the search goes on, one that cannot be added says so, and whoever sees no customers is told that their key is not for them', async () => {
  const { show } = await page()
  await press('F8')
  await click(button('เพิ่มลูกค้าใหม่')!)
  device.add.mockRejectedValueOnce(new Error('made up'))
  await choose(field('ชื่อ'), three.name)
  await click(button('เพิ่มและเลือกคนนี้')!)
  expect([dialog().includes('ยังไม่ได้เพิ่มลูกค้า'), dialog().includes('กำลังบันทึก')]).toEqual([true, false])
  await click(button('กลับไปค้น')!)
  await shows(() => expect(document.activeElement === field()).toBe(true))
  await press('Escape')
  await pick(one)
  await pick(two)
  expect([text().includes('เลือกลูกค้าแล้ว'), text().includes('คำตอบเดิมถูกล้าง')]).toEqual([true, false])
  await press('F8')
  await click(radio('ซื้อให้คนอื่น'))
  await press('Escape')
  await press('a', { alt: true, code: 'KeyA' })
  await click(button('เริ่มถามคนใหม่')!)
  expect(keys()).toEqual([undefined, two.key])
  await press('Escape')
  for (const customers of [device, undefined]) {
    await show({ customers })
    await press('k', { alt: true, code: 'KeyK' })
    expect([dialog().includes('F8'), dialog().includes('ไม่มีสิทธิ์ดูลูกค้า')]).toEqual([true, !customers])
    await press('Escape')
  }
  expect([whyNotKey('F9', 'customer', firstKeys), whyNotKey('Q', 'customer', firstKeys), whyNotKey('Q', 'park', firstKeys)].map((why) => why!.includes('F8'))).toEqual([false, true, false])
})

test('POS-04/S37 CUS-02/S66 the page says that a phone was compared with nobody, and the dialog that there are more, also without a list', async () => {
  await page()
  device.find.mockResolvedValue({ is: 'no_list', because: 'not_come', added: [one, two], isMore: true })
  await press('F8')
  await look('สมมติ', [one.name, two.name])
  expect(dialog()).toContain('ยังมีอีก')
  for (const isNotCompared of [true, false]) {
    device.add.mockResolvedValue({ is: 'saved', key: three.key, isNotCompared })
    if (!isNotCompared) await press('F8')
    await click(button('เพิ่มลูกค้าใหม่')!)
    await click(button('เพิ่มและเลือกคนนี้')!)
    expect([sale.cart.customer?.key, text().includes('ยังไม่ได้เทียบเบอร์')]).toEqual([three.key, isNotCompared])
  }
})

test('POS-04/S14 in the dialog too, what was said of somebody else never goes to whoever buys, and what was typed there neither', async () => {
  await page()
  await pick(one)
  for (const is of ['yes', 'not_asked'] as const) {
    await act(async () => sale.run('', (cart, now) => setAnswer(cart, now, 'g6pd', { is })))
    await press('a', { alt: true, code: 'KeyA' })
    await click(radio('ซื้อให้คนอื่น'))
    await choose(field('ชื่อผู้รับยา'), 'ลูกสมมติ')
    await act(async () => sale.run('', (cart, now) => setAnswer(cart, now, 'g6pd', { is: 'none' })))
    await choose(field('อายุ (ปี)'), '5')
    await click(radio('คนที่มาซื้อ'))
    expect([sale.cart.answers.g6pd.is, sale.cart.answers.age.is, field('อายุ (ปี)').value, field('ชื่อผู้รับยา').value, sale.result.bill.customer, dialog().includes('คำตอบที่ถามไว้จะใช้กับคนที่เพิ่งเลือก')]).toEqual([is, 'not_asked', '', one.name, one.key, false])
    await press('Escape')
    expect(text()).not.toContain('ถามไว้ตอนใส่ชื่ออื่น')
  }
})

const keptBill = (customer?: string) => ({ id: 'bill-1', content: { no: 'RX-1', total: 4_500, payments: [], lines: [{ name: 'สมมติ', unitName: 'ชิ้น', product: 1, unit: 10, factor: 1, qty: 1 }], ...(customer && { customer }) } }) as unknown as KeptBill
test('POS-04/S26 a payment that nobody knew the end of sold it to the customer of then, and the labels have that name', async () => {
  const bills = openBills()
  const { close } = await page({ bills })
  const pay = () => act(async () => { await bills.pay('bill-1', async () => 'back') })
  const shown = async (customer?: string) => {
    await act(async () => bills.tellSold(keptBill(customer), 'again'))
    const { taker, isOfOther, labels } = bills.justSold()!
    return [taker?.name, isOfOther, labels?.draft.name]
  }
  await pick(one)
  await pay()
  await pick(two)
  bills.keepDraft('bill-1', { name: 'ชื่อบนฉลากสมมติ', picks: {}, edits: {}, wroteFor: {} })
  await pay()
  expect([await shown(two.key), await shown(one.key), await shown(three.key), await shown()]).toEqual([[two.name, false, 'ชื่อบนฉลากสมมติ'], [one.name, true, undefined], [undefined, true, undefined], [undefined, true, undefined]])
  // Only who paid here before knows that somebody took the customer out since.
  await press('F8')
  await click(button('เอาลูกค้าออก')!)
  expect([await shown(one.key), await shown(three.key)]).toEqual([[one.name, true, undefined], [undefined, false, undefined]])
  await pick(two)
  await close()
  for (const [customer, words] of [[one.key, 'ฉลากใช้ชื่อนั้น'], [three.key, 'ชื่อบนฉลากต้องใส่เอง'], [undefined, 'ไม่มีลูกค้าที่เป็นคนใช้ยา'], [two.key, '']] as const) {
    await shown(customer)
    const show = await mount(<SoldDialog sold={bills.justSold()!} set={null} now={() => 0} by={1} isRefused={false} staffName={staffName} onSeen={() => {}} focusAfter={() => null} />)
    expect([dialog().includes('การเปลี่ยนลูกค้าไม่มีผลกับบิลนี้'), dialog().includes(words)]).toEqual([words !== '', true])
    await show(null)
  }
})

test('POS-04/S2 when the server answers first, what this device has comes after it', async () => {
  let answer!: (its: CustomersHere) => void
  device.find.mockImplementation(() => new Promise((done) => { answer = done }))
  device.ask.mockResolvedValue({ customers: [three, two], isMore: false })
  await page()
  await press('F8')
  await look('ลูกค้า', [three.name, two.name])
  await act(async () => answer(here(one, two)))
  expect(rows()).toEqual([three.name, two.name, one.name])
  // One letter too many, and the server answers the same again.
  let later!: (its: Awaited<ReturnType<Customers['ask']>>) => void
  device.ask.mockImplementation(() => new Promise((done) => { later = done }))
  await choose(field(), 'ลูกค้าส')
  await choose(field(), 'ลูกค้า')
  await shows(() => expect([device.find.mock.calls.length, device.ask.mock.calls.length]).toEqual([2, 2]))
  await act(async () => answer(here(one, two)))
  await act(async () => later({ customers: [three, two], isMore: false }))
  expect(rows()).toEqual([three.name, two.name, one.name])
})

test('POS-04/S18 POS-04/S19 POS-04/S20 POS-04/S21 with the right, the person or the lock it goes at once, and what comes after that chooses nobody', async () => {
  const bills = openBills()
  const { show, close } = await page({ bills })
  for (const [what, gone] of [['find', { customers: undefined }], ['add', { customers: undefined }], ['ask', { person: people[1]! }], ['add', { person: people[1]! }], ['add', null]] as const) {
    let answer!: (its: never) => void
    (device[what] as ReturnType<typeof vi.fn>).mockImplementationOnce(() => new Promise((done) => { answer = done }))
    await press('F8')
    await look('หนึ่ง', what === 'find' ? [] : [one.name])
    if (what === 'add') { await click(button('เพิ่มลูกค้าใหม่')!); await click(button('เพิ่มและเลือกคนนี้')!) }
    await shows(() => expect(answer).toBeTruthy())
    await (gone ? show(gone) : close())
    expect([dialog(), text().includes(one.name)], what).toEqual(['', false])
    await act(async () => answer((what === 'find' ? here(one) : what === 'ask' ? { customers: [one], isMore: false } : { is: 'saved', key: three.key }) as never))
    await show({})
    expect([dialog(), sale.cart.customer], what).toEqual(['', null])
  }
  await pick(one)
  const calls = device.find.mock.calls.length
  await show({ customers: undefined, person: people[1]! })
  await press('F8')
  expect([text().includes(one.name), text().includes('มีลูกค้ายังไม่ได้ตรวจกับประวัติแพ้ยาในแฟ้ม')]).toEqual([false, true])
  expect([dialog(), button('ลูกค้า'), button('เปลี่ยนลูกค้า'), takerOf(sale.cart)?.name, device.find.mock.calls.length]).toEqual(['', undefined, undefined, one.name, calls])
  await show({ person: people[1]! })
  await press('F8')
  expect([dialog().includes('รับช่วงบิลก่อน'), field(), button('เอาลูกค้าออก'), button('เพิ่มลูกค้าใหม่')]).toEqual([true, undefined, undefined, undefined])
})

const till = { shopId: 1, deviceId: 1 }
function database() { const opened = openStore(); onTestFinished(() => opened.db.close()); return opened }
async function open(rights: string[] | undefined, bills = openBills()) {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance'] })
  const set = { ...setOf([...[1, 2].map((id) => thing(id, `Demo ${id} (สมมติ)`, {}, [price(4_500)])), drug], [1, 2, drug.id].map((id) => lot(id, id))), serverTime: Date.now(), productCount: 3, lotCount: 3 }
  vi.stubGlobal('fetch', (async (url: string) => new Response(...(url === '/api/sale-set' ? [JSON.stringify(set)] : url === '/api/bill-series' ? [JSON.stringify({ ...till, series: 'A', isLast: true })] : ['{}', { status: url.endsWith('changes') ? 422 : 503 }]) as [string])) as typeof fetch)
  const show = await mount(<TillPage {...till} deviceCode="A" bills={bills} person={people[0]!} staffName={staffName} rights={rights} />)
  await shows(() => { expect(document.querySelector('[role=combobox]')).toBeTruthy(); expect(text()).not.toContain('ชุดเลขบิล') })
  return () => show(null)
}
async function add(name: string, phone = '') {
  await press('F8')
  await click(button('เพิ่มลูกค้าใหม่')!)
  await choose(field('ชื่อ'), name)
  await choose(field('เบอร์'), phone)
  await click(button('เพิ่มและเลือกคนนี้')!)
  await shows(() => expect(dialog()).toBe(''))
}
async function sell() {
  const at = inSearch()
  for (const key of ['F4', 'Enter']) await press(key)
  await shows(() => expect(dialog()).toContain('เริ่มบิลใหม่'))
  await press('Enter')
  await shows(() => expect(dialog()).toBe(''))
  return [at, inSearch()]
}

const pickHere = async ({ name }: Row) => { await press('F8'); await choose(field(), name); await pass(200); await shows(() => expect(rows()).toEqual([name])); await press('Enter') }
test('POS-04/S57 the page to sell on hears of the list on this device which files are of one customer', async () => {
  vi.stubGlobal('indexedDB', new IDBFactory())
  const close = await open(['sell', 'view-customers'])
  const { customers } = saleStore(database())
  const take = async (version: string, its: object) => expect(await customers.take({ ...till, version, serverTime: new Date().toISOString(), customers: [{ phone: null, ...its }] }, { mark: 'unread', version: null })).toEqual({ is: 'saved' })
  await scan(codeOf(1))
  await take('v1', { key: one.key, name: one.name })
  await pickHere(one)
  await act(async () => { sale.run('made up', (cart, now) => setAnswer(cart, now, 'g6pd', { is: 'yes' })) })
  await take('v2', { key: two.key, name: two.name, files: [{ key: one.key, name: one.name, phone: null }] })
  await pickHere(two)
  expect([sale.cart.customer?.key, sale.cart.answers.g6pd.is, areOfAnother(sale.cart)]).toEqual([two.key, 'yes', false])
  await close()
})

test('POS-04/S5 POS-04/S8 POS-04/S9 POS-04/S15 a bill without a customer is the same to the byte as before, with the same presses, and with one it has the key and no name', async () => {
  vi.stubGlobal('indexedDB', new IDBFactory())
  const places = []
  for (const rights of [undefined, ['sell', 'view-customers']]) {
    const close = await open(rights)
    await scan(codeOf(1))
    places.push(await sell())
    if (rights) { await scan(codeOf(1)); await add('ลูกค้าจริงสมมติ', '0807654321'); places.push(await sell()); await scan(codeOf(1)); expect([sale.cart.customer, text().includes('ลูกค้าจริงสมมติ')]).toEqual([null, false]) }
    await close()
  }
  expect(places).toEqual([[true, true], [true, true], [true, true]])
  const { db } = database()
  const bills = (await db.table<KeptBill>('bills').toArray()).toSorted((a, b) => a.seq - b.seq).map(({ content }) => ({ ...content, no: '', soldAt: '' }))
  const [added] = await db.table<{ key: string }>('newCustomers').toArray()
  const [before, without, its] = bills.map((each) => JSON.stringify(each)) as [string, string, string]
  expect([without, its]).toEqual([before, before.replace(/}$/, `,"customer":"${added!.key}"}`)])
  expect(before).not.toContain('ustomer"')
})

test('POS-04/S8 the name is on the labels, and nobody has to type it', async () => {
  vi.stubGlobal('indexedDB', new IDBFactory())
  await open(['view-customers'])
  await scan(codeOf(drug.id))
  await add('ลูกค้าบนฉลากสมมติ')
  await press('t', { alt: true, code: 'KeyT' })
  await shows(() => expect(field('ชื่อผู้รับยา').value).toBe('ลูกค้าบนฉลากสมมติ'))
})

test('POS-04/S16 POS-04/S17 POS-04/S20 each bill that is put aside has its own customer again, and nothing of them is kept with it', async () => {
  vi.stubGlobal('indexedDB', new IDBFactory())
  const bills = openBills()
  const close = await open(['view-customers'], bills)
  for (const [id, name] of [[1, 'ลูกค้าเอสมมติ'], [2, 'ลูกค้าบีสมมติ']] as const) {
    await scan(codeOf(id))
    await add(name, `080765432${id}`)
    await act(async () => sale.run('', (cart, now) => setAnswer(cart, now, 'g6pd', { is: id === 1 ? 'unknown' : 'none' })))
    await click(button('พักบิล')!)
    await shows(() => expect(button('ที่พัก')!.textContent).toBe(`ที่พัก ${id}`))
  }
  const { db } = database()
  const files = (await db.table<{ key: string }>('newCustomers').toArray()).map(({ key }) => key)
  const kept = JSON.stringify(await db.table('carts').toArray())
  for (const secret of [...files, 'สมมติลูกค้า', 'ลูกค้าเอสมมติ', 'ลูกค้าบีสมมติ', '0807654321', '7654321']) expect(kept).not.toContain(secret)
  async function back(at: number) {
    await click(button('ที่พัก')!)
    await click([...document.querySelectorAll('button')].filter((each) => each.textContent.startsWith('เรียกกลับ'))[at]!)
    await shows(() => expect(dialog()).toBe(''))
    return [sale.cart.lines[0]!.productId, sale.cart.customer?.name, sale.cart.receiver, sale.cart.answers.g6pd.is]
  }
  expect(bills.waiting()!.map((row) => [bills.nameOfWaiting(row), bills.nameOfWaiting(row, true)])).toEqual([['มีลูกค้า', 'ลูกค้าบีสมมติ'], ['มีลูกค้า', 'ลูกค้าเอสมมติ']])
  expect([await back(0), await back(0)]).toEqual([[2, 'ลูกค้าบีสมมติ', 'ลูกค้าบีสมมติ', 'none'], [1, 'ลูกค้าเอสมมติ', 'ลูกค้าเอสมมติ', 'unknown']])
  await settled()
  await close()
  await settled()
  await open(['view-customers'])
  await shows(() => expect(text()).toContain('ให้เลือกลูกค้าใหม่'))
  expect([sale.cart.lines[0]!.productId, sale.cart.customer, sale.cart.receiver]).toEqual([1, null, null])
})

test('POS-04/S16 POS-04/S44 a bill that was put aside knows again whose the answers are', async () => {
  vi.stubGlobal('indexedDB', new IDBFactory())
  await open(['view-customers'])
  await scan(codeOf(1))
  await add('ลูกค้าเอสมมติ')
  await act(async () => sale.run('', (cart, now) => setAnswer(cart, now, 'g6pd', { is: 'unknown' })))
  await press('F8')
  await click(radio('ซื้อให้คนอื่น'))
  await press('Escape')
  await add('ลูกค้าบีสมมติ')
  const before = sale.cart
  await click(button('พักบิล')!)
  await shows(() => expect(button('ที่พัก')!.textContent).toBe('ที่พัก 1'))
  await click(button('ที่พัก')!)
  await click(button('เรียกกลับ')!)
  await shows(() => expect(text()).toContain('ถามไว้ตอนใส่ชื่ออื่น'))
  expect([sale.cart.askedOf, sale.cart.ownAnswers, sale.cart.customer]).toEqual([before.askedOf, before.ownAnswers, before.customer])
})

const reopen = async (close: () => Promise<unknown>) => { await settled(); await close(); await settled(); const its = await open(['view-customers']); await shows(() => expect(text()).toContain('บิลนี้ค้างจากก่อนปิดหน้า')); return its }
const isAsked = () => text().includes('ให้เลือกลูกค้าใหม่')
test('POS-04/S38 POS-04/S53 a bill that comes back asks for the customer only when there was one, until there is one again or somebody saw it', async () => {
  vi.stubGlobal('indexedDB', new IDBFactory())
  let close = await open(['view-customers'])
  const { db } = database()
  const had = async () => { await settled(); return (await db.table<{ hadCustomer: boolean }>('carts').toArray()).map((row) => row.hadCustomer) }
  await scan(codeOf(1))
  await shows(async () => expect(await had()).toEqual([false]))
  close = await reopen(close)
  expect(isAsked()).toBe(false)
  await add('ลูกค้าเอสมมติ')
  await shows(async () => expect(await had()).toEqual([true]))
  close = await reopen(close)
  expect(isAsked()).toBe(true)
  // Whatever else changes, and once more.
  await scan(codeOf(2))
  close = await reopen(close)
  expect([isAsked(), await had()]).toEqual([true, [true]])
  await add('ลูกค้าบีสมมติ')
  expect(isAsked()).toBe(false)
  await press('F8')
  await click(button('เอาลูกค้าออก')!)
  await shows(async () => expect([isAsked(), await had()]).toEqual([false, [false]]))
  await press('F8')
  await click(radio('ซื้อให้คนอื่น'))
  await click(radio('ผู้ซื้อ:'))
  await choose(field(), 'ลูกค้าเอ')
  await pass(1_000)
  await shows(() => expect(rows()).toEqual(['ลูกค้าเอสมมติ']))
  await press('Enter')
  await shows(async () => expect(await had()).toEqual([true]))
  close = await reopen(close)
  expect(isAsked()).toBe(true)
  await click(button('รับทราบ')!)
  expect(isAsked()).toBe(false)
  close = await reopen(close)
  expect([isAsked(), await had()], 'POS-04/S53').toEqual([false, [false]])
  await close()
})

test('POS-04/S54 who may not see the customers is not asked to choose one, and who may still is', async () => {
  vi.stubGlobal('indexedDB', new IDBFactory())
  let close = await open(['view-customers'])
  await scan(codeOf(1))
  await add('ลูกค้าเอสมมติ')
  await settled()
  await close()
  await settled()
  close = await open([])
  await shows(() => expect(text()).toContain('บิลนี้ค้างจากก่อนปิดหน้า'))
  expect(isAsked()).toBe(false)
  close = await reopen(close)
  expect(isAsked()).toBe(true)
  await close()
})

test('POS-04/S38 a bill that another page put aside asks for it too', async () => {
  vi.stubGlobal('indexedDB', new IDBFactory())
  let close = await open(['view-customers'])
  await scan(codeOf(1))
  await add('ลูกค้าเอสมมติ')
  await click(button('พักบิล')!)
  await shows(() => expect(button('ที่พัก')!.textContent).toBe('ที่พัก 1'))
  await settled()
  await close()
  close = await open(['view-customers'])
  await shows(() => expect(button('ที่พัก')!.textContent).toBe('ที่พัก 1'))
  expect(isAsked()).toBe(false)
  await click(button('ที่พัก')!)
  await click(button('เรียกกลับ')!)
  await shows(() => expect(isAsked()).toBe(true))
  await close()
})

test('POS-04/S23 F8 is for the customer and for nothing else, and keys that were changed before still count', () => {
  const { customer: _, ...before } = { ...firstKeys, search: 'Alt+S' }
  localStorage.setItem('pharmaflow-sale-keys', JSON.stringify({ v: 1, keys: before }))
  expect(saleKeys()).toEqual({ ...before, customer: 'F8' })
  expect([whyNotKey('F8', 'customer', firstKeys), whyNotKey('F8', 'park', firstKeys)]).toEqual([null, 'F8 จองไว้ให้ช่องลูกค้า'])
})
