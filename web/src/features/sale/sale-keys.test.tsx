// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { act } from 'react'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import type { KeptBill } from '@/local/bill'
import { actions, firstKeys, saleKeys, setSaleKeys, type SaleAction } from '@/local/sale-keys'
import { openStore } from '@/local/store'
import { clock, codeOf, goods, lot, people, setOf, shop, staffName, thing } from '@/samples/sale'
import { choose, click, find, mount, pass, press, scan, until } from '@/ui/testing'
import { SalePage } from './sale-page'
import { TillPage } from './till-page'

// Every name, price and number here is made up (samples/sale.tsx). 1, 3 and 21 cost 45.00 for one and 400.00 for a box of 10.
const set = setOf([...goods, thing(21, 'Demo Zeta (สมมติ)', { units: thing(21, '').units.slice(0, 1) })], [lot(1, 1), lot(3, 3), lot(21, 21)])
const page = (onPay?: () => Promise<'back'>, its = set) => <SalePage set={its} shop={shop} person={people[1]!} clock={clock} billId="bill-1" staffName={staffName} onPay={onPay} />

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
const bill = () => [...lines().map((li) => `${li.querySelector('span')!.textContent.split(' ')[1]} ${li.querySelector('input')!.value} ${li.querySelector('select')?.selectedOptions[0]?.text ?? 'แผง'}`), find('[aria-label=ต้องชำระ]').lastChild!.textContent]
/** The keys at the end of the buttons and fields. */
const shown = (place: ParentNode = document) => [...place.querySelectorAll('kbd')].map((each) => each.dataset.key)
const chosen = () => lines().findIndex((li) => li.textContent.includes('เลือกอยู่'))
const field = () => find<HTMLInputElement>('[role=dialog] input')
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
  expect([chosen(), keysOf(), text().includes('เลือกบรรทัดที่ 1 Demo Alpha')]).toEqual([0, [['Alt+U', 'Alt+Q', 'Alt+P', 'Alt+X'], []], true])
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

test('POS-10/S5 what is taken out was shown first, also for two presses that were meant as one, and comes back with a scan', async () => {
  await mount(page())
  for (const id of [1, 21]) await scan(codeOf(id))
  await does('remove')
  await does('remove', { after: 120 })
  expect([bill().length, chosen(), text().includes('กด Alt+X อีกครั้งเพื่อเอาออก')]).toEqual([3, 1, true])
  await does('remove')
  expect([bill(), chosen(), text().includes('เอา Demo Zeta')]).toEqual([['Alpha 1 แผง', '45.00'], -1, true])
  await scan(codeOf(21))
  expect(bill()).toEqual(['Alpha 1 แผง', 'Zeta 1 แผง', '90.00'])
})

test('POS-10/S6 a key that has nothing to do says why', async () => {
  await mount(page())
  for (const action of ['quantity', 'unit', 'price', 'remove', 'billDiscount', 'checks'] as const) {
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

test('POS-10/S7 a quantity that somebody typed counts before any key', async () => {
  await mount(page())
  await scan(codeOf(1))
  for (const [i, action] of actions.entries()) {
    await focus(find('[data-line] input'))
    await choose(find<HTMLInputElement>('[data-line] input'), `${i + 2}`)
    await does(action)
    expect(bill()[0], action).toBe(`Alpha ${i + 2} แผง`)
    if (dialog()) await press('Escape')
    await pass(20)
  }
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
    await press('ArrowUp')
    await press('ArrowUp')
  }
})

test('POS-10/S10 while a dialog is open no key of the page under it does anything', async () => {
  const onPay = vi.fn(async () => 'back' as const)
  await mount(page(onPay, { ...set, lots: [] }))
  await scan(codeOf(1))
  for (const opens of ['price', 'billDiscount', 'checks', 'help'] as const) {
    await press('ArrowUp')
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
  await does('help')
  for (const action of actions) expect(dialog()).toContain(firstKeys[action])
  await change('แก้จำนวน')
  await key('Alt+1', { letter: 'ๅ' })
  await change('ไปรับเงิน')
  await key('Alt+M')
  expect(dialog()).toContain('ไปรับเงิน ใช้ Alt+M แล้ว')
  await press('Escape')
  await pass(20)
  await key('Alt+Q')
  expect(isBack()).toBe(true)
  await key('Alt+1', { letter: 'ๅ' })
  expect(document.activeElement).toBe(find('[data-line] input'))
  expect(shown()).toEqual(['F2', 'Alt+U', 'Alt+1', 'Alt+P', 'Alt+X', 'Alt+K', 'Alt+B', 'Alt+M'])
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
  await key('Alt+Q', { shift: true })
  expect(saleKeys()).toEqual(firstKeys)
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
