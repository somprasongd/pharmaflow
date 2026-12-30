// @vitest-environment happy-dom
import { act, type ComponentProps } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { openBills } from '@/local/open-bill'
import type { ProductInShop } from '@/local/sale-data'
import { clock, codeOf, lot, people, price, setOf, shop, staffName, thing } from '@/samples/sale'
import { choose, click, find, mount, pass, press, scan } from '@/ui/testing'
import { SalePage } from './sale-page'

// Every name, price and number is made up. 1 and 2 are no quick buttons, and are in the bill first. 9 has the name of 3, and another strength.
const quick = { isQuick: true }
const items = [
  thing(1, 'Demo One (สมมติ)'), thing(2, 'Demo Two (สมมติ)'), thing(9, 'Demo Alpha (สมมติ)', { ...quick, strengthText: '250 mg', timesSold: 50 }), thing(3, 'Demo Alpha (สมมติ)', quick),
  thing(4, 'Demo Stopped (สมมติ)', { ...quick, cannotSellBecause: ['suspended'] }), thing(5, 'Demo Free (สมมติ)', { ...quick, units: thing(5, '').units.slice(0, 1).map((unit) => ({ ...unit, prices: [] })) }),
  thing(6, 'Demo Unsure (สมมติ)', { ...quick, cannotSellBecause: ['not_confirmed'] }), thing(7, 'Demo Gone (สมมติ)', quick),
]
const inStock = [1, 2, 3, 5, 6, 9].map((id) => lot(id, id))
const set = (products: ProductInShop[] = items, lots = inStock) => setOf(products, lots)
type Props = ComponentProps<typeof SalePage>
let bills: ReturnType<typeof openBills>
const page = (more: Partial<Props> = {}) => <SalePage set={set()} shop={shop} person={people[1]!} clock={clock} billId="bill-1" staffName={staffName} bills={bills} {...more} />

beforeEach(() => {
  localStorage.clear()
  bills = openBills()
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance'] })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

const text = () => document.body.textContent
const search = () => find<HTMLInputElement>('[role=combobox]')
const strip = () => document.querySelector('[data-slot=quick-buttons]')
const buttons = () => [...(strip()?.querySelectorAll('button') ?? [])]
/** Of those with this name, the one with this strength. */
const button = (name: string, strength = '') => buttons().find((each) => each.textContent.startsWith(`Demo ${name}`) && each.textContent.includes(strength))!
const names = () => buttons().map((each) => each.querySelector('[title]')!.textContent.split(' ')[1] + each.querySelector('strong')!.textContent.split(' ')[0]!)
const bill = () => [...document.querySelectorAll('[data-line]')].map((line) => { const [, name, , strength] = line.querySelector('span')!.textContent.split(' '); return `${name} ${strength} ${line.querySelector('input')!.value}` })
const both = ['One 500 1', 'Two 500 1']
const isReady = () => document.activeElement === search() && search().value === ''
async function open(more?: Partial<Props>) { const show = await mount(page(more)); await scan(codeOf(1)); await scan(codeOf(2)); expect(bill()).toEqual(both); return show }
const says = () => buttons().map((each) => each.lastElementChild!.textContent)
const row = (name: string) => [...document.querySelectorAll('[data-line]')].find((each) => each.textContent.includes(name))!.textContent
const point = (type: string) => act(async () => { strip()!.dispatchEvent(new PointerEvent(type, { bubbles: true })) })
const changed = (gone: number, more: number) => set(items.map((each) => ({ ...each, isQuick: each.id === more || (each.isQuick && each.id !== gone) })))
const toggle = () => [...document.querySelectorAll('button')].find((each) => each.getAttribute('aria-label') === 'ปุ่มขายบ่อย')

test('POS-01/S49 POS-01/S51 the buttons are in the order of their numbers, each with its strength, price and what is wrong, and stay where they are', async () => {
  const show = await open()
  const all = ['Alpha500', 'Stopped500', 'Free500', 'Unsure500', 'Gone500', 'Alpha250']
  expect(names()).toEqual(all)
  expect(says()).toEqual(['45.00 ต่อแผง', 'ขายไม่ได้: ระงับขายในสาขานี้', 'ราคาต่อแผงไม่ทราบ', 'ยังรับเงินไม่ได้: รอเภสัชกรยืนยัน', '45.00 ต่อแผงหมด', '45.00 ต่อแผง'])
  // Others are sold more now, one is out, and one may be sold again.
  await show(page({ set: set(items.map((each) => ({ ...each, timesSold: each.id, ...(each.id === 4 && { cannotSellBecause: [] }) })), inStock.filter(({ id }) => id !== 9)) }))
  expect([names(), says()]).toEqual([all, ['45.00 ต่อแผง', '45.00 ต่อแผงหมด', 'ราคาต่อแผงไม่ทราบ', 'ยังรับเงินไม่ได้: รอเภสัชกรยืนยัน', '45.00 ต่อแผงหมด', '45.00 ต่อแผงหมด']])
})
test('POS-01/S51 of one that this device cannot read the button stays, says so, and adds nothing', async () => {
  await open({ set: set([null as never, ...items.map((each) => (each.id === 3 ? { ...each, otherNames: null as never } : each))]) })
  expect([buttons().length, buttons()[0]!.textContent]).toEqual([6, 'สินค้าเลข 3 ชื่อไม่ทราบเครื่องนี้อ่านข้อมูลของสินค้านี้ไม่ได้'])
  await click(buttons()[0]!)
  expect([bill(), text().includes('ยังไม่ได้ใส่ สินค้าเลข 3')]).toEqual([both, true])
})
test('POS-01/S50 a shop without quick buttons has no room for them, and nothing to fold', async () => {
  await open({ set: set(items.slice(0, 2)) })
  expect([strip(), toggle()]).toEqual([null, undefined])
})
test('POS-01/S52 what another device changed comes by itself, and not while the mouse or a finger is there', async () => {
  const show = await open()
  await show(page({ set: changed(3, 2) }))
  expect(names()[0]).toBe('Two500')
  await show(page())
  await point('pointerover')
  const before = names()
  const later = changed(3, 2)
  await show(page({ set: { ...later, products: later.products.map((each) => (each.id === 3 ? { ...each, units: each.units.map((unit) => ({ ...unit, prices: [price(5_000)] })) } : each)) } }))
  expect([names(), button('Alpha', '500').textContent.includes('50.00')]).toEqual([before, true])
  await click(button('Alpha', '500'))
  expect(bill()).toEqual([...both, 'Alpha 500 1'])
  // The click of a finger comes after it is up.
  await point('pointerout')
  expect(names()).toEqual(before)
  await pass(600)
  expect(names()).toEqual(['Two500', ...before.slice(1)])
})

test('POS-02/S158 a press adds one, the next press one more, and a quantity that was typed is for this one alone', async () => {
  await open()
  await click(button('Alpha', '250'))
  expect([bill(), isReady()]).toEqual([[...both, 'Alpha 250 1'], true])
  await click(button('Alpha', '250'))
  await choose(search(), '3*')
  await click(button('Alpha', '500'))
  expect([bill(), isReady()]).toEqual([[...both, 'Alpha 250 2', 'Alpha 500 3'], true])
  await scan(codeOf(1))
  await choose(search(), 'gauze')
  await click(button('Alpha', '500'))
  expect([bill(), isReady(), text().includes('ไม่ได้ใช้ "gauze"')]).toEqual([['One 500 2', 'Two 500 1', 'Alpha 250 2', 'Alpha 500 4'], true, true])
  await choose(search(), '0*')
  await click(button('Alpha', '500'))
  expect([bill().at(-1), isReady(), text().includes('อ่านจำนวนหน้า * ไม่ได้')]).toEqual(['Alpha 500 4', true, true])
})
test('POS-02/S159 one that the shop stopped does not go in and says why, and what else is wrong stops the bill later as from the search', async () => {
  await open({ onPay: async () => 'sold' })
  await click(button('Stopped'))
  expect([bill(), text().includes('ยังไม่ได้ใส่ Demo Stopped (สมมติ) 500 mg (แผง)')]).toEqual([both, true])
  for (const name of ['Free', 'Unsure', 'Gone']) await click(button(name))
  expect(bill()).toEqual([...both, 'Free 500 1', 'Unsure 500 1', 'Gone 500 1'])
  expect([row('Free').includes('ไม่ทราบ'), row('Unsure').includes('ยังรับเงินไม่ได้: รอเภสัชกรยืนยัน'), row('Gone').includes('ของไม่พอ')]).toEqual([true, true, true])
  await press('F4')
  expect([document.querySelectorAll('[role=dialog]').length, bill().length]).toEqual([1, 5])
})
test('POS-02/S159 nothing goes into a bill that is being paid or that is of somebody else', async () => {
  let back: ((how: 'back') => void) | undefined
  const onPay = () => new Promise<'back'>((done) => { back = done })
  const show = await open({ onPay })
  await press('F4')
  await click(button('Alpha', '500'))
  expect([bill(), text().includes('ไม่ได้เปลี่ยนตะกร้า เพราะบิลนี้อยู่ที่หน้ารับเงิน')]).toEqual([both, true])
  await act(async () => back?.('back'))
  await show(page({ onPay, person: people[0]! }))
  await click(button('Alpha', '500'))
  expect([bill(), text().includes('ไม่ได้เปลี่ยนตะกร้า: บิลนี้เป็นของคนอื่น')]).toEqual([both, true])
})
test('POS-02/S160 a scanner presses no button that has the focus, with Enter or Tab at its end, nor twice in a row', async () => {
  await open()
  await act(async () => button('Alpha', '500').focus())
  await scan(codeOf(2))
  expect([bill(), isReady()]).toEqual([['One 500 1', 'Two 500 2'], true])
  await act(async () => button('Alpha', '500').focus())
  for (const code of [codeOf(2), codeOf(1)]) for (const [i, key] of [...code, 'Enter'].entries()) await press(key, { after: i ? 5 : 60, before: 5 })
  await pass(600)
  expect([bill(), isReady()]).toEqual([['One 500 2', 'Two 500 3'], true])
  await act(async () => button('Alpha', '500').focus())
  for (const _ of [1, 2]) for (const [i, key] of [...codeOf(2), 'Tab'].entries()) await press(key, { after: i ? 5 : 60, before: 5 })
  await pass(600)
  expect(bill()).toEqual(['One 500 2', 'Two 500 3'])
})
test('POS-02/S161 with the keyboard Tab goes in and out of all of them at once, and the arrows from one to the next', async () => {
  await open()
  await press('Tab')
  expect(document.activeElement).toBe(button('Alpha', '500'))
  await press('ArrowRight')
  await press('ArrowRight')
  await press('ArrowLeft')
  expect(document.activeElement).toBe(button('Stopped'))
  await press('ArrowLeft')
  await press('Enter')
  expect([bill(), isReady()]).toEqual([[...both, 'Alpha 500 1'], true])
  await press('Tab')
  await press(' ')
  expect(bill()).toEqual([...both, 'Alpha 500 2'])
  await press('Tab')
  await press('Tab')
  expect([strip()!.contains(document.activeElement), document.activeElement!.closest('[data-line]')]).toEqual([false, document.querySelector('[data-line]')])
})
test('POS-02/S162 folded they stay folded on this device, and on a narrow screen they begin so', async () => {
  const show = await open()
  await click(toggle()!)
  expect([strip(), toggle()!.getAttribute('aria-expanded')]).toEqual([null, 'false'])
  await show(null)
  await show(page())
  expect(strip()).toBeNull()
  await click(toggle()!)
  await show(null)
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  await show(page())
  expect(strip()).toBeTruthy()
  await show(null)
  localStorage.clear()
  await show(page())
  expect([strip(), toggle()!.getAttribute('aria-expanded')]).toEqual([null, 'false'])
})
