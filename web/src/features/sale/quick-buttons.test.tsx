// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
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
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

const text = () => document.body.textContent
const search = () => find<HTMLInputElement>('[role=combobox]')
const strip = () => document.querySelector('[data-slot=quick-buttons]')
const buttons = () => [...(strip()?.querySelectorAll('button') ?? [])]
/** Of those with this name, the one with this strength. */
const button = (name: string, strength = '') => buttons().find((each) => each.textContent.startsWith(`Demo ${name}`) && each.textContent.includes(strength))!
/** With where the mouse is, and which click of a double click it is. */
const clickAt = (element: Element | null, clientX: number, clientY: number, detail = 1) => act(async () => { for (const type of ['mousedown', 'mouseup', 'click']) element!.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY, detail })) })
const names = () => buttons().map((each) => each.querySelector('[title]')!.textContent.split(' ')[1] + each.querySelector('strong')!.textContent.split(' ')[0]!)
const bill = () => [...document.querySelectorAll('[data-line]')].map((line) => { const [, name, , strength] = line.querySelector('.font-semibold')!.textContent.split(' '); return `${name} ${strength} ${line.querySelector('input')!.value}` })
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
  expect(says()).toEqual(['45.00 ต่อแผง', 'ขายไม่ได้: ระงับขายในสาขานี้', 'ราคาต่อแผงไม่ทราบ', '45.00 ต่อแผงยังรับเงินไม่ได้: รอเภสัชกรยืนยัน', '45.00 ต่อแผงหมด', '45.00 ต่อแผง'])
  // Others are sold more now, one is out, and one may be sold again.
  await show(page({ set: set(items.map((each) => ({ ...each, timesSold: each.id, ...(each.id === 4 && { cannotSellBecause: [] }) })), inStock.filter(({ id }) => id !== 9)) }))
  expect([names(), says()]).toEqual([all, ['45.00 ต่อแผง', '45.00 ต่อแผงหมด', 'ราคาต่อแผงไม่ทราบ', '45.00 ต่อแผงยังรับเงินไม่ได้: รอเภสัชกรยืนยัน', '45.00 ต่อแผงหมด', '45.00 ต่อแผงหมด']])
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
  await point('pointerover')
  await show(page({ set: set(items.slice(0, 2)) }))
  expect(names().length).toBe(before.length)
  await point('pointerout')
  await pass(600)
  expect(strip()).toBeNull()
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
  await pass(60)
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

test('POS-01/S55 one that waits for the pharmacist says its price, and when there is none, beside why nobody can pay for it yet', async () => {
  await open({ set: set(items, inStock.filter(({ id }) => id !== 6)) })
  expect(button('Unsure').lastElementChild!.textContent).toBe('45.00 ต่อแผงหมดยังรับเงินไม่ได้: รอเภสัชกรยืนยัน')
})
const places: [string, () => HTMLElement][] = [['a quick button', () => button('Alpha', '500')], ['the button that folds them', () => toggle()!], ['the picture of a line', () => find('[aria-label^="ดูรูป"]')]]
const pictures = (id: number) => ({ queryKey: ['made up', id], queryFn: async () => new Blob(['x']) })
const spaced = (code: string) => [` ${code}`, `${code.slice(0, 4)} ${code.slice(4, 9)}  ${code.slice(9)}`, `${code} `]
test.each(places)('POS-02/S164 no space in a code presses %s, and what was scanned goes into the bill', async (_, place) => {
  vi.stubGlobal('IntersectionObserver', class { constructor(private seen: (its: object[]) => void) {} observe() { this.seen([{ isIntersecting: true }]) } disconnect() { /* nothing to end */ } })
  vi.stubGlobal('createImageBitmap', async () => ({ width: 1, height: 1, close: () => {} }))
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ fillRect: () => {}, drawImage: () => {} } as never)
  await mount(<QueryClientProvider client={new QueryClient()}>{page({ pictures })}</QueryClientProvider>)
  for (const id of [1, 2]) await scan(codeOf(id))
  await pass(20)
  for (const [i, code] of spaced(codeOf(2)).entries()) {
    await act(async () => place().focus())
    expect(document.activeElement).toBe(place())
    await scan(code)
    await pass(600)
    expect([bill(), !!strip(), document.querySelector('[role=dialog]')]).toEqual([['One 500 1', `Two 500 ${i + 2}`], true, null])
  }
  // One that is as slow as a person.
  await act(async () => place().focus())
  for (const [i, key] of [...spaced(codeOf(2))[1]!].entries()) await press(key, { after: i ? 100 : 600 })
  await pass(600)
  expect([bill(), !!strip(), document.querySelector('[role=dialog]')]).toEqual([['One 500 1', 'Two 500 4'], true, null])
  // A person.
  await act(async () => place().focus())
  await press(' ', { after: 600 })
  await pass(60)
  expect([bill().length, !!strip(), !!document.querySelector('[role=dialog]')]).not.toEqual([2, true, false])
})
test('POS-02/S165 the second click on a hit goes to nothing that came in its place, and quick buttons count every click', async () => {
  await open()
  await choose(search(), 'One')
  await pass(150)
  await clickAt(document.querySelector('[role=option]'), 100, 300)
  await clickAt(button('Alpha', '500'), 103, 298, 2)
  await clickAt(document.querySelector('[aria-label^="เอา Demo Two"]'), 103, 298, 3)
  expect([bill(), isReady()]).toEqual([['One 500 2', 'Two 500 1'], true])
  // Somewhere else at once, and there again and again.
  for (let i = 1; i <= 4; i++) await clickAt(button('Alpha', '500'), 300, 300, i)
  expect(bill()).toEqual(['One 500 2', 'Two 500 1', 'Alpha 500 4'])
  await choose(search(), 'One')
  await pass(600)
  await clickAt(document.querySelector('[role=option]'), 100, 300)
  await pass(600)
  await clickAt(button('Alpha', '250'), 100, 300)
  expect(bill()).toEqual(['One 500 3', 'Two 500 1', 'Alpha 500 4', 'Alpha 250 1'])
})
test('POS-02/S166 the unit and the price of the button are those of the line, with a quantity, with one that waits, and with what is there', async () => {
  const [pack, box] = thing(3, '').units
  const units = [{ ...pack!, prices: [price(900, { minQty: 10 })] }, { ...box!, prices: [price(40_000), price(38_000, { minQty: 3 })] }]
  await open({ set: set(items.map((each) => (each.id === 3 ? { ...each, units } : each))) })
  const said = () => button('Alpha', '500').lastElementChild!.textContent
  const line = () => { const its = [...document.querySelectorAll('[data-line]')].at(-1)!; return [its.querySelector('input')!.value, its.querySelector('select')!.selectedOptions[0]!.text, its.textContent.includes(said())] }
  expect(said()).toBe('400.00 ต่อกล่อง')
  await click(button('Alpha', '500'))
  expect(line()).toEqual(['1', 'กล่อง', true])
  await click(button('Alpha', '500'))
  expect(said()).toBe('380.00 ต่อกล่อง (ราคาตามจำนวน)')
  await click(button('Alpha', '500'))
  expect(line()).toEqual(['3', 'กล่อง', true])
  await click(find('[aria-label^="เอา Demo Alpha"]'))
  expect(said()).toBe('400.00 ต่อกล่อง')
  await choose(search(), '10*')
  expect(said()).toBe('380.00 ต่อกล่อง (ราคาตามจำนวน)')
  await click(button('Alpha', '500'))
  expect(line()).toEqual(['10', 'กล่อง', true])
})
test('POS-02/S167 the form is said where the name and the strength are those of another product, and nowhere else', async () => {
  const twin = thing(8, 'demo  alpha (สมมติ)', { ...quick, dosageForm: 'capsule' })
  await open({ set: set([...items, twin], [...inStock, lot(8, 8)]) })
  const strengths = () => buttons().map((each) => each.querySelector('strong')!.textContent)
  expect(strengths()).toEqual(['500 mg · ยาเม็ด', '500 mg', '500 mg', '500 mg', '500 mg', '500 mg · ยาแคปซูล', '250 mg'])
  await click(buttons()[5]!)
  await click(buttons()[0]!)
  expect([row('demo  alpha').includes('500 mg · ยาแคปซูล'), row('Demo Alpha').includes('500 mg · ยาเม็ด'), row('Demo One').includes('ยาเม็ด'), text().includes('ใส่ Demo Alpha (สมมติ) 500 mg · ยาเม็ด 1 แผง')]).toEqual([true, true, false, true])
})
