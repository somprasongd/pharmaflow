// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { act, type ComponentProps, type ReactNode } from 'react'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import type { KeptBill } from '@/local/bill'
import { actions, firstKeys, saleKeys, setSaleKeys, type SaleAction } from '@/local/sale-keys'
import { openStore } from '@/local/store'
import { clock, codeOf, goods, lot, people, price, setOf, shop, staffName, thing } from '@/samples/sale'
import { choose, click, find, mount, pass, press, scan, until } from '@/ui/testing'
import { SalePage } from './sale-page'
import { TillPage } from './till-page'

// Every name, price and number here is made up (samples/sale.tsx). 1, 3 and 21 cost 45.00 for one and 400.00 for a box of 10.
const set = setOf([...goods, thing(21, 'Demo Zeta (สมมติ)', { units: thing(21, '').units.slice(0, 1) })], [lot(1, 1), lot(3, 3), lot(21, 21)])
const page = (onPay?: ComponentProps<typeof SalePage>['onPay'], its = set) => <SalePage set={its} shop={shop} person={people[1]!} clock={clock} billId="bill-1" staffName={staffName} onPay={onPay} />

beforeEach(() => {
  localStorage.clear()
  setSaleKeys(firstKeys)
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance'] })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

const shows = (check: () => void | Promise<void>) => until(async () => { await act(async () => {}); await check() })
const asKept = (keys: object, v = 1) => JSON.stringify({ v, keys })
const no = () => { throw new DOMException('', 'SecurityError') }
type Options = NonNullable<Parameters<typeof press>[1]>
/** Presses a key by its name, such as Alt+Q. letter: what comes of it. */
function key(name: string, { letter, ...more }: Options & { letter?: string } = {}) {
  const [last, isAlt] = [name.split('+').at(-1)!, name.startsWith('Alt+')]
  return press(letter ?? (last.length === 1 ? last.toLowerCase() : last), { ...more, alt: isAlt, code: /^[A-Z]$/.test(last) ? `Key${last}` : /^\d$/.test(last) ? `Digit${last}` : last })
}
const does = (action: SaleAction, more?: Options) => key(saleKeys()[action], more)
const text = () => document.body.textContent
const dialog = () => document.querySelector('[role=dialog]')?.textContent ?? ''
const search = () => find<HTMLInputElement>('[role=combobox]')
const isBack = () => document.activeElement === search()
const lines = () => [...document.querySelectorAll<HTMLElement>('[data-line]')]
// Not selectedOptions: happy-dom keeps the old ones there.
const unitOf = (list: HTMLSelectElement | null) => list?.options[list.selectedIndex]?.text ?? 'แผง'
const bill = () => [...lines().map((li) => `${li.querySelector('span')!.textContent.split(' ')[1]} ${li.querySelector('input')!.value} ${unitOf(li.querySelector('select'))}`), find('[aria-label=ต้องชำระ]').lastChild!.textContent]
/** The keys at the end of the buttons and fields. */
const shown = (place: ParentNode = document) => [...place.querySelectorAll('kbd')].map((each) => each.dataset.key)
const chosen = () => lines().findIndex((li) => li.textContent.includes('เลือกอยู่'))
const field = () => find<HTMLInputElement>('[role=dialog] input')
const said = () => [...document.querySelectorAll('p[role=status]')].map((each) => each.textContent).join()
/** Adds one to that line, with the mouse. */
const more = (at: number) => click(lines()[at]!.querySelector<HTMLElement>('[aria-label^="เพิ่ม "]')!)
/** Presses the button in the list of keys that waits for another one. */
const change = async (action: string) => { await focus(find(`[role=dialog] button[aria-label^="${action} "]`)); await press('Enter') }
const focus = (element: HTMLElement) => act(async () => element.focus())

test('POS-10/S1 POS-10/S2 a whole bill with keys alone, on the page to sell on and the page to pay on as they are, and then a plain one with F4, Enter and Enter', async () => {
  vi.stubGlobal('indexedDB', new IDBFactory())
  const till = { shopId: 1, deviceId: 1 }
  const answers: Record<string, object> = { '/api/sale-set': { ...set, serverTime: Date.now(), productCount: set.products.length, lotCount: set.lots.length }, '/api/bill-series': { ...till, series: 'A', isLast: true } }
  vi.stubGlobal('fetch', async (url: string) => new Response(JSON.stringify(answers[url] ?? {}), { status: answers[url] ? 200 : 503 }))
  await mount(<TillPage {...till} deviceCode="A" person={people[1]!} staffName={staffName} />)
  const opened = openStore()
  onTestFinished(() => opened.db.close())
  await shows(async () => { expect(await opened.db.table('numbers').count()).toBe(1); expect(text()).toContain('ค้นหาหรือยิง Barcode'); expect(text()).not.toContain('ชุดเลขบิล') })

  for (const id of [1, 21, 3]) await scan(codeOf(id))
  await does('search')
  await press('ArrowUp')
  await does('remove')
  expect(bill()).toEqual(['Alpha 1 แผง', 'Zeta 1 แผง', '90.00'])
  for (const _ of [1, 2]) await press('ArrowUp')
  await does('quantity')
  await choose(document.activeElement as HTMLInputElement, '5')
  await press('Enter')
  expect([isBack(), bill()]).toEqual([true, ['Alpha 5 แผง', 'Zeta 1 แผง', '270.00']])
  await does('unit')
  await choose(document.activeElement as HTMLSelectElement, '11')
  await press('Enter')
  expect([isBack(), bill()[0]]).toEqual([true, 'Alpha 5 กล่อง'])
  for (const [action, typed, total] of [['price', '390', '1,995.00'], ['billDiscount', '10', '1,985.00']] as const) {
    await does(action)
    expect(document.activeElement).toBe(field())
    await choose(field(), typed)
    await press('Enter')
    await pass(20)
    expect([dialog(), isBack(), bill().at(-1)]).toEqual(['', true, total])
  }
  await does('checks')
  if (dialog()) await press('Escape')
  await pass(20)
  expect([dialog(), isBack()]).toEqual(['', true])

  const pay = async () => {
    await does('pay')
    expect(dialog()).toContain('รับเงินสด')
    const before = [bill(), dialog()]
    for (const action of ['remove', 'remove', 'help'] as const) await does(action)
    expect([bill(), dialog()]).toEqual(before)
    await press('Enter')
    await shows(() => expect(dialog()).toContain('เริ่มบิลใหม่'))
    await press('Enter')
    await pass(20)
    expect([dialog(), bill(), isBack()]).toEqual(['', ['0.00'], true])
  }
  await pay()
  await scan(codeOf(1))
  await pay()
  const kept = (await opened.db.table<KeptBill>('bills').toArray()).toSorted((a, b) => a.seq - b.seq).map(({ content }) => [content.total, content.lines.map((l) => [l.qty, l.unitName])])
  expect(kept).toEqual([[198_500, [[5, 'กล่อง'], [1, 'แผง']]], [4_500, [[1, 'แผง']]]])
})

test('POS-10/S3 the key counts and not the letter: Thai, English and Caps Lock', async () => {
  await mount(page())
  await scan(codeOf(1))
  for (const letter of ['q', 'Q', 'ๆ', '๐']) {
    await does('search')
    await key('Alt+Q', { letter })
    expect(document.activeElement, letter).toBe(find('[data-line] input'))
  }
})

test('POS-10/S4 POS-10/S12 without a choice the keys are for the last line, which shows it with its keys, until something else happens', async () => {
  await mount(page())
  for (const id of [1, 21]) await scan(codeOf(id))
  const keysOf = () => lines().map((li) => shown(li))
  expect([chosen(), keysOf()]).toEqual([-1, [[], []]])
  await does('quantity')
  expect([chosen(), document.activeElement]).toEqual([1, lines()[1]!.querySelector('input')])
  await does('search')
  await press('ArrowUp')
  expect([chosen(), keysOf(), text().includes('เลือกบรรทัดที่ 1 Demo Alpha')]).toEqual([0, [['Alt+U', 'Alt+Q', 'Alt+L', 'Alt+P', 'Alt+X'], []], true])
  for (const [arrow, at] of [['ArrowUp', 0], ['ArrowDown', 1], ['ArrowDown', 1]] as const) { await press(arrow); expect(chosen()).toBe(at) }
  await press('ArrowUp')
  await scan(codeOf(21))
  expect([chosen(), bill()]).toEqual([-1, ['Alpha 1 แผง', 'Zeta 2 แผง', '135.00']])
  // Arrows go through what was found, as long as there is something.
  await choose(search(), 'alpha')
  await pass(120)
  await press('ArrowDown')
  expect(chosen()).toBe(-1)
})

test('POS-10/S4 POS-10/S5 what somebody changes with the mouse in another line ends the choice, and one press takes out the line it is for', async () => {
  await mount(page())
  for (const id of [1, 3, 21]) await scan(codeOf(id))
  await press('ArrowUp')
  await press('ArrowUp')
  await does('remove')
  expect([chosen(), bill().length, text().includes('เอา Demo Zeta'), text().includes('เอา Demo Alpha')]).toEqual([-1, 3, false, false])
  await press('ArrowUp')
  await more(0)
  expect([chosen(), bill()[0]]).toEqual([-1, 'Alpha 2 แผง'])
  await does('remove')
  expect([chosen(), bill(), text().includes('เอา Demo Alpha')]).toEqual([-1, ['Zeta 1 แผง', '45.00'], true])
})

test('POS-10/S5 one press takes out the last line and says which, two that were meant as one or a key that is held take no more, and a scan brings it back', async () => {
  await mount(page())
  for (const id of [1, 21]) await scan(codeOf(id))
  await does('remove')
  await does('remove', { after: 120 })
  await does('remove', { repeat: true })
  expect([bill(), chosen(), text().includes('เอา Demo Zeta')]).toEqual([['Alpha 1 แผง', '45.00'], -1, true])
  await scan(codeOf(21))
  expect(bill()).toEqual(['Alpha 1 แผง', 'Zeta 1 แผง', '90.00'])
  await does('remove')
  expect(bill()).toEqual(['Alpha 1 แผง', '45.00'])
  await pass(320)
  await does('remove')
  expect([bill(), text().includes('เอา Demo Alpha')]).toEqual([['0.00'], true])
})

test('POS-10/S6 a key that has nothing to do says why', async () => {
  await mount(page(async () => 'back'))
  for (const action of ['quantity', 'unit', 'price', 'remove', 'billDiscount', 'checks', 'pay'] as const) {
    await does('help'); await press('Escape'); await pass(20)
    await does(action)
    expect([text().includes('ยังไม่มีของในบิล'), dialog()], action).toEqual([true, ''])
  }
  await scan(codeOf(21))
  await does('unit')
  expect([text().includes('มีหน่วยเดียว'), isBack()]).toEqual([true, true])
  await does('checks')
  expect([text().includes('ไม่พบคำเตือนจากข้อมูลที่มี'), dialog()]).toEqual([true, ''])
})

const drugNow = { ...set, products: set.products.map((each) => (each.id === 1 ? { ...each, product: { ...each.product, kind: 'drug' as const } } : each)) }
test.each<[string, (show: (its: ReactNode) => Promise<void>) => Promise<void>]>([
  ['the product is a drug', (show) => show(page(undefined, drugNow))],
  ['there is none left', (show) => show(page(undefined, { ...set, lots: [] }))],
  ['somebody adds more than there is', async () => { for (let i = 0; i < 100; i++) await more(0) }],
])('POS-10/S6 that nothing was found is not said any more once %s', async (_, happens) => {
  const show = await mount(page())
  await scan(codeOf(1))
  await does('checks')
  expect(said()).toContain('ไม่พบคำเตือนจากข้อมูลที่มี')
  await happens(show)
  expect([find('[aria-label=ผลตรวจของบิล]').textContent.includes('เตือน'), text().includes('ไม่พบคำเตือน')]).toEqual([true, false])
})

test('POS-10/S7 a quantity that somebody typed counts before any key', async () => {
  const paid: number[] = []
  await mount(page(async ({ checked }) => { paid.push(checked.checked.priced!.totalSatang!); return 'back' }))
  await scan(codeOf(1))
  for (const [i, action] of actions.entries()) {
    await focus(find('[data-line] input'))
    await choose(find<HTMLInputElement>('[data-line] input'), `${i + 2}`)
    await does(action)
    // It is gone, and the words say how many there were.
    if (action === 'remove') { expect(text()).toContain(`${i + 2} แผง ออกแล้ว`); await scan(codeOf(1)); continue }
    // What stands in the field is there before it counts, and the amount is not.
    expect(bill(), action).toEqual([`Alpha ${i + 2} แผง`, `${45 * (i + 2)}.00`])
    if (action === 'pay') expect(paid).toEqual([4_500 * (i + 2)])
    if (dialog()) await press('Escape')
    await pass(20)
  }
})

const caseOf = { id: 12, name: 'ลัง', factor: 100, retiredAt: null, prices: [price(350_000)], barcodes: [] }
const threeUnits = { ...set, products: set.products.map((each) => (each.id === 1 ? { ...each, units: [...each.units, caseOf] } : each)) }
/** Goes to the unit of the first line and past the box, to the case. */
async function passBox() {
  await mount(page(undefined, threeUnits))
  for (const code of [codeOf(1), codeOf(1, 2)]) await scan(code)
  for (const _ of [1, 2]) await press('ArrowUp')
  await does('unit')
  for (const _ of [1, 2]) await press('ArrowDown')
  expect([bill(), lines()[0]!.textContent.includes('ยังเป็น แผง'), document.activeElement]).toEqual([['Alpha 1 ลัง', 'Alpha 1 กล่อง', '445.00'], true, find('[data-line] select')])
}
test.each<[string, () => Promise<void>, string]>([
  ['Enter', () => press('Enter'), '3,900.00'], ['another key', () => does('search'), '3,900.00'], ['a scan', () => scan(codeOf(21)), '3,945.00'],
])('POS-10/S18 a unit that the arrows only went past does nothing, and with %s the one that is seen counts', async (_, leaves, total) => {
  await passBox()
  await leaves()
  expect([isBack(), bill().slice(0, 2), bill().at(-1)]).toEqual([true, ['Alpha 1 ลัง', 'Alpha 1 กล่อง'], total])
  expect(text()).toContain(total === '3,945.00' ? 'ใส่ Demo Zeta' : 'เป็น ลัง')
  await press('ArrowUp')
  expect([chosen() >= 0, bill().at(-1)]).toEqual([true, total])
})
test('POS-10/S18 Esc gives the old unit back, Tab takes the one that is seen also when two lines become one, and what is taken from the open list counts at once', async () => {
  await passBox()
  await press('Escape')
  await press('Enter')
  expect([isBack(), bill()]).toEqual([true, ['Alpha 1 แผง', 'Alpha 1 กล่อง', '445.00']])
  await does('unit')
  await pass(1000)
  await choose(document.activeElement as HTMLSelectElement, '12')
  expect(bill()).toEqual(['Alpha 1 ลัง', 'Alpha 1 กล่อง', '3,900.00'])
  await focus(find('[data-line] select'))
  await press('ArrowUp')
  await press('Tab')
  expect([isBack(), bill(), text().includes('กับบรรทัดที่มีหน่วยนี้อยู่แล้ว')]).toEqual([true, ['Alpha 2 กล่อง', '800.00'], true])
})

/** In the first line of the bill. */
const inFirst = (place = '[aria-label^="เพิ่ม "]') => find(`[data-line] ${place}`)
test('POS-10/S20 a key is for the line that has the focus, in any field or button of it, and takes out no other one when it is held or pressed twice', async () => {
  for (const place of ['input', 'select', '[aria-label^="เพิ่ม "]', '[data-does=price]', '[data-does=remove]']) {
    const show = await mount(page())
    for (const id of [1, 3, 21]) await scan(codeOf(id))
    await focus(inFirst(place))
    await does('remove')
    // Wherever the focus is after it.
    await focus(inFirst(place))
    await does('remove', { after: 120 })
    await does('remove', { after: 400, repeat: true })
    expect([bill().map((line) => line!.split(' ')[0]), text().includes('เอา Demo Alpha')], place).toEqual([['Gamma', 'Zeta', '90.00'], true])
    await show(null)
  }
})
test('POS-10/S20 the other keys go by the focus too, and after a scan all are for what was scanned', async () => {
  await mount(page())
  for (const id of [1, 21]) await scan(codeOf(id))
  for (const [action, place] of [['quantity', 'input'], ['unit', 'select']] as const) {
    await focus(inFirst())
    await does(action)
    expect([chosen(), document.activeElement], action).toEqual([0, inFirst(place)])
  }
  await focus(inFirst())
  await does('price')
  await pass(20)
  expect(dialog()).toContain('Demo Alpha')
  await press('Escape')
  await pass(20)
  await focus(inFirst())
  await scan(codeOf(3))
  expect(isBack()).toBe(true)
  await does('remove')
  expect(bill()).toEqual(['Alpha 1 แผง', 'Zeta 1 แผง', '90.00'])
})
test('POS-10/S21 a unit that makes two lines one is told first, and only the next press takes that out', async () => {
  await mount(page())
  for (const code of [codeOf(1), codeOf(1, 2)]) await scan(code)
  await focus(find('[data-line] select'))
  await press('ArrowDown')
  await does('remove')
  await does('remove', { after: 120 })
  expect([bill()[0], text().includes('กับบรรทัดที่มีหน่วยนี้อยู่แล้ว · กด Alt+X อีกครั้งเพื่อเอาออก')]).toEqual(['Alpha 2 กล่อง', true])
  await does('remove', { after: 400 })
  expect(bill()).toEqual(['0.00'])
})

test('PAY-01/S50 F4 right after a unit that takes the discount of the line away stops at the bill, and the next F4 goes on', async () => {
  const paid: number[] = []
  await mount(page(async ({ checked }) => { paid.push(checked.checked.priced!.totalSatang!); return 'back' }))
  await scan(codeOf(1))
  await does('price')
  await pass(20)
  await choose(field(), '40')
  await press('Enter')
  await pass(20)
  expect(bill()).toEqual(['Alpha 1 แผง', '40.00'])
  await does('unit')
  await press('ArrowDown')
  await does('pay')
  expect([bill(), paid, text().includes('ถูกล้างเพราะตะกร้าเปลี่ยน')]).toEqual([['Alpha 1 กล่อง', '400.00'], [], true])
  await does('pay')
  expect(paid).toEqual([40_000])
})
test('PAY-01/S50 that two lines became one is still said when the key after it chooses a line', async () => {
  await mount(page())
  for (const code of [codeOf(1), codeOf(1, 2)]) await scan(code)
  for (const _ of [1, 2]) await press('ArrowUp')
  await does('unit')
  await press('ArrowDown')
  await does('quantity')
  expect(bill()).toEqual(['Alpha 2 กล่อง', '800.00'])
  expect(said()).toContain('กับบรรทัดที่มีหน่วยนี้อยู่แล้ว')
})

const places: [string, () => HTMLElement | null][] = [['the search', search], ['a quantity', () => find('[data-line] input')], ['a unit', () => find('[data-line] select')], ['a button', () => find('[data-does=remove]')], ['nothing', () => null]]
test.each(places)('POS-10/S8 a scanner does nothing with any key, while the focus is on %s', async (_, place) => {
  const onPay = vi.fn(async () => 'back' as const)
  await mount(page(onPay))
  await scan(codeOf(1))
  await press('ArrowUp')
  await act(async () => { (document.activeElement as HTMLElement).blur(); place()?.focus() })
  const before = [bill(), document.activeElement]
  for (const action of actions) {
    // Whatever it sends before and after.
    await press('Insert')
    for (const after of [5, 5]) await does(action, { after })
  }
  await press('4', { alt: true, code: 'Numpad4' })
  expect([bill(), document.activeElement, dialog(), onPay.mock.calls.length]).toEqual([...before, '', 0])
})

test('POS-10/S9 what is scanned right after a key is in the bill, and the field where the focus is stays as it was', async () => {
  await mount(page())
  await scan(codeOf(1))
  for (const [i, action] of (['search', 'quantity', 'unit'] as const).entries()) {
    await does(action)
    for (const [n, digit] of [...codeOf(21)].entries()) await press(digit, { after: n ? 5 : 60 })
    await press('Enter', { after: 5 })
    expect([bill(), search().value], action).toEqual([['Alpha 1 แผง', `Zeta ${i + 1} แผง`, `${45 * (i + 2)}.00`], ''])
    expect(isBack(), action).toBe(true)
    await press('ArrowUp')
    await press('ArrowUp')
    expect([chosen(), bill()[0]], action).toEqual([0, 'Alpha 1 แผง'])
  }
})

test('POS-10/S10 while a dialog is open no key of the page under it does anything', async () => {
  const onPay = vi.fn(async () => 'back' as const)
  await mount(page(onPay, { ...set, lots: [] }))
  await scan(codeOf(1))
  for (const opens of ['price', 'billDiscount', 'checks', 'help'] as const) {
    await press('ArrowUp')
    // Where the mouse was last.
    await focus(find('[data-does=price]'))
    await does(opens)
    await pass(20)
    const before = [document.querySelector('[role=dialog] h2')?.textContent, document.activeElement, bill()]
    expect(before[0], opens).toBeTruthy()
    for (const action of actions) for (const _ of [1, 2]) await does(action)
    expect([document.querySelector('[role=dialog] h2')?.textContent, document.activeElement, bill(), document.querySelectorAll('[role=dialog]').length, onPay.mock.calls.length], opens).toEqual([...before, 1, 0])
    await press('Escape')
    await pass(20)
    expect([dialog(), isBack()], opens).toEqual(['', true])
  }
})

test('POS-10/S11 a key that is held down does its work once', async () => {
  await mount(page())
  for (const id of [1, 3, 21]) await scan(codeOf(id))
  await press('ArrowUp')
  await does('remove')
  for (let i = 0; i < 20; i++) await does('remove', { after: 60, repeat: true })
  expect([bill().length, chosen()]).toEqual([3, -1])
})

test('POS-10/S12 POS-10/S14 all keys are in one place, where anybody who sells changes them, and what is shown and what works is the new one', async () => {
  const show = await mount(page(async () => 'back'))
  await scan(codeOf(1))
  await press('ArrowUp')
  expect(shown()).toContain('Alt+X')
  await does('help')
  for (const action of actions) expect(dialog()).toContain(firstKeys[action])
  await change('เอาบรรทัดออก')
  await key('Alt+Z')
  await change('แก้จำนวน')
  await key('Alt+1', { letter: 'ๅ' })
  await change('ไปรับเงิน')
  await key('Alt+M')
  expect(dialog()).toContain('ไปรับเงิน ใช้ Alt+M แล้ว')
  await press('Escape')
  await pass(20)
  expect(text()).not.toContain('Alt+X')
  await key('Alt+Q')
  expect(isBack()).toBe(true)
  await key('Alt+1', { letter: 'ๅ' })
  expect(document.activeElement).toBe(find('[data-line] input'))
  expect(shown()).toEqual(['F2', 'Alt+U', 'Alt+1', 'Alt+L', 'Alt+P', 'Alt+Z', 'Alt+K', 'Alt+A', 'Alt+B', 'Alt+M'])
  // Another page of this browser, and then another tab.
  await show(null)
  await show(page())
  await scan(codeOf(1))
  await key('Alt+1')
  expect(document.activeElement).toBe(find('[data-line] input'))
  localStorage.setItem('pharmaflow-sale-keys', JSON.stringify({ v: 1, keys: { ...firstKeys, search: 'Alt+S' } }))
  await act(async () => dispatchEvent(new Event('storage')))
  expect(shown()[0]).toBe('Alt+S')
  await key('Alt+S')
  expect(isBack()).toBe(true)
})

test('POS-10/S15 POS-10/S16 a key that is taken or not allowed is refused with the reason, a scanner sets none, Esc leaves it, and all go back to the first ones', async () => {
  await mount(page())
  await does('help')
  await change('แก้จำนวน')
  const refused: [string, string][] = [['Alt+X', 'ใช้กับ "เอาบรรทัดออก" อยู่แล้ว'], ['F8', 'จองไว้ให้ช่องลูกค้า'], ...['F1', 'F3', 'F5', 'F6', 'F7', 'F9', 'F10', 'F11', 'F12', 'Alt+D', 'Alt+E', 'Alt+F'].map((name): [string, string] => [name, `เบราว์เซอร์ใช้ ${name}`]), ...['Q', '5', 'Enter', 'Insert'].map((name): [string, string] => [name, 'ใช้ได้เฉพาะ F2 F4'])]
  for (const [name, why] of refused) {
    await key(name)
    expect([dialog().includes(why), saleKeys()], name).toEqual([true, firstKeys])
  }
  for (const held of [{ shift: true }, { ctrl: true }]) {
    await key('F8')
    await key('Alt+S', held)
    expect([dialog().includes('ใช้ได้เฉพาะ F2 F4'), saleKeys()]).toEqual([true, firstKeys])
  }
  await press('9')
  await key('Alt+S', { after: 5 })
  expect(saleKeys()).toEqual(firstKeys)
  await press('Escape')
  expect(dialog()).toContain('ไม่ได้เปลี่ยนคีย์')
  await key('Alt+S')
  expect(saleKeys()).toEqual(firstKeys)
  await change('แก้จำนวน')
  await key('Alt+S')
  expect(saleKeys().quantity).toBe('Alt+S')
  await click([...document.querySelectorAll('button')].find((each) => each.textContent === 'กลับค่าเริ่มต้น')!)
  expect(saleKeys()).toEqual(firstKeys)
})

test.each([[{}, 'Alt+W'], [{ quantity: 'Alt+W', unit: 'Alt+N' }, 'Alt+M']])('SYS-04/S36 keys that were changed before there was one for the duty still count: %o', (own, free) => {
  const { duty: _, ...old } = { ...firstKeys, ...own }
  localStorage.setItem('pharmaflow-sale-keys', asKept(old))
  expect(saleKeys()).toEqual({ ...old, duty: free })
})

test.each([[{}, 'Alt+T'], [{ quantity: 'Alt+T', unit: 'Alt+L' }, 'Alt+G']])('LBL-01/S25 keys that were changed before there was one for the labels still count: %o', (own, free) => {
  const { labels: _, lot: __, ...old } = { ...firstKeys, ...own }
  localStorage.setItem('pharmaflow-sale-keys', asKept(old))
  expect(saleKeys()).toEqual({ ...old, labels: free, lot: 'unit' in own ? 'Alt+O' : 'Alt+L' })
})

test.each([[{}, 'Alt+L'], [{ quantity: 'Alt+L', unit: 'Alt+O' }, 'Alt+V']])('POS-02/S177 keys that were changed before there was one for the lot still count: %o', (own, free) => {
  const { lot: _, ...old } = { ...firstKeys, ...own }
  localStorage.setItem('pharmaflow-sale-keys', asKept(old))
  expect(saleKeys()).toEqual({ ...old, lot: free })
})

test('POS-10/S17 what is damaged, missing, taken twice, not allowed or of a later version gives the first keys, and the page opens', async () => {
  const { help: _, ...some } = firstKeys
  for (const wrong of ['{', 'null', '5', asKept({}), '{"v":1}', asKept(some), asKept({ ...firstKeys, unit: 'Alt+Q' }), asKept({ ...firstKeys, unit: 'F5' }), asKept({ ...firstKeys, unit: 5 }), asKept({ ...firstKeys, unit: 'Alt+S' }, 2)]) {
    localStorage.setItem('pharmaflow-sale-keys', wrong)
    expect(saleKeys(), wrong).toEqual(firstKeys)
  }
  await mount(page())
  await scan(codeOf(1))
  await does('quantity')
  expect(document.activeElement).toBe(find('[data-line] input'))
})
test('POS-10/S17 when the browser keeps nothing the new key counts until the page is loaded again, and it says so', async () => {
  vi.stubGlobal('localStorage', { getItem: no, setItem: no })
  await mount(page())
  await does('help')
  await change('แก้จำนวน')
  await key('Alt+S')
  expect([saleKeys().quantity, dialog().includes('ใช้ได้จนโหลดหน้าใหม่')]).toEqual(['Alt+S', true])
})
