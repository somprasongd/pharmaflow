// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { clock, codeOf, goods, lot, people, price, setOf, shop, staffName, thing } from '@/samples/sale'
import { choose as put, click, find, mount, pass, press, scan } from '@/ui/testing'
import { SalePage } from './sale-page'
import type { SaleInput } from './use-sale'

// Every name, price and number here is made up (samples/sale.tsx). 1 costs 45.00 for one and 400.00 for a box of 10.
const page = (more: Partial<SaleInput> = {}) => <SalePage set={setOf()} shop={shop} person={people[0]!} clock={clock} billId="bill-1" staffName={staffName} {...more} />

// Time only goes on when a test says so, so what may not be pressed yet is not a question of how fast the machine is.
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
afterEach(() => { vi.useRealTimers() })

/** Puts something in a field and waits until it was searched. */
const choose = async (...its: Parameters<typeof put>) => { await put(...its); await pass(120) }
const search = () => find<HTMLInputElement>('[role=combobox]')
const quantity = () => find<HTMLInputElement>('[inputmode=numeric]')
const button = (name: string) => find(`[aria-label="${name}"]`)
const pressed = (text: string) => [...document.querySelectorAll('button')].find((each) => each.textContent === text)!
/** As a person who types something else there. */
const enter = async (field: HTMLInputElement, typed: string) => { await act(async () => field.focus()); await choose(field, typed); await press('Enter') }
const text = () => document.body.textContent
const options = () => [...document.querySelectorAll<HTMLElement>('[role=option]')]
/** Each line as its name, quantity and unit, and what has to be paid. */
const bill = () => [...[...document.querySelectorAll('ul[aria-label=ตะกร้า] > li')].map((li) => [li.querySelector('span')!.textContent.slice(5, 10).trim(), li.querySelector('input')!.value, li.querySelector('select')?.selectedOptions[0]?.text].join(' ')), find('[aria-label=ต้องชำระ]').lastChild!.textContent]
const nothing = ['0.00']
const one = ['Alpha 1 แผง', '45.00']

test('POS-01/S20 a scan goes in the cart from everywhere, and leaves nothing behind', async () => {
  await mount(page())
  await scan(codeOf(1))
  expect([bill(), search().value]).toEqual([one, ''])
  const places = [() => button('เพิ่ม Demo Alpha (สมมติ) 500 mg'), () => button('เอา Demo Alpha (สมมติ) 500 mg ออก'), () => find('select'), () => quantity()]
  for (const [i, place] of places.entries()) {
    await act(async () => place().focus())
    await scan(codeOf(1))
    expect(bill(), `${i}`).toEqual([`Alpha ${i + 2} แผง`, `${45 * (i + 2)}.00`])
  }
  await act(async () => (document.activeElement as HTMLElement).blur())
  await scan(codeOf(1, 2))
  expect(bill()).toEqual(['Alpha 5 แผง', 'Alpha 1 กล่อง', '625.00'])
  // What somebody typed there counts, and then the scan.
  await act(async () => quantity().focus())
  await choose(quantity(), '7')
  await scan(codeOf(1))
  expect(bill()).toEqual(['Alpha 8 แผง', 'Alpha 1 กล่อง', '760.00'])
  expect(document.activeElement).toBe(search())
})

test('POS-01/S21 3* counts for the next scan or choice, and the page says how many', async () => {
  await mount(page())
  await choose(search(), '3*')
  expect(text()).toContain('จะใส่จำนวน 3')
  await act(async () => search().blur())
  await scan(codeOf(1))
  expect([bill(), search().value]).toEqual([['Alpha 3 แผง', '135.00'], ''])
  await choose(search(), '2*alpha')
  expect(options()[0]!.textContent).toContain('2 แผง 90.00')
  await act(async () => search().focus())
  await press('Enter')
  expect(bill()).toEqual(['Alpha 5 แผง', '225.00'])
  expect(text()).toContain('ใส่ Demo Alpha (สมมติ) 500 mg 2 แผง · ในบิลเป็น 5 แผง')
  await choose(search(), '5')
  await scan(codeOf(1))
  expect(bill()[0]).toBe('Alpha 6 แผง')
  expect(text()).toContain('ไม่ได้ใช้ "5" ที่พิมพ์ค้างไว้')
  await choose(search(), '0*')
  await scan(codeOf(1))
  expect(bill()[0]).toBe('Alpha 6 แผง')
  expect(text()).toContain('ยังไม่ได้ใส่ เพราะอ่านจำนวนหน้า * ไม่ได้')
})

test('POS-02/S133 what is surely no drug has no strength that nobody knows, and all else has', async () => {
  const kinds = [{}, { kind: 'supplement', hasIngredient: false }, { kind: 'supplement', hasIngredient: null }, { hasIngredient: true }, { kind: 'drug', legalClass: 'general' }, { kind: 'herbal' }, { kind: null }, { kind: 'new_kind' }, { needsPharmacist: true }, { namedLikeDrug: true }] as const
  await mount(page({ set: setOf(kinds.map((more, i) => ({ ...thing(i + 1, `Demo Item ${i + 1} (สมมติ)`, { strengthText: null }), product: { ...goods[0]!.product, ...more } })), kinds.map((_, i) => lot(i + 1, i + 1))) }))
  const unknown = 'ความแรงไม่ทราบ'
  for (const [i] of kinds.entries()) {
    await choose(search(), `Demo Item ${i + 1}`)
    expect(options()[0]!.textContent.includes(unknown), `${i}`).toBe(i > 1)
  }
  await choose(search(), '')
  await scan(codeOf(1))
  expect([text().includes('Demo Item 1 (สมมติ)'), text().includes(unknown)]).toEqual([true, false])
})
test('POS-01/S22 what is found says what is known and what is not', async () => {
  // Of what is no drug a missing strength is not said (POS-02/S133).
  await mount(page({ set: setOf(goods.map((each) => (each.id === 2 ? { ...each, product: { ...each.product, kind: 'drug' } } : each))) }))
  const found = async (typed: string) => { await choose(search(), typed); return options().map((each) => each.textContent) }
  const [alpha] = await found('alpha')
  for (const words of ['Demo Alpha (สมมติ) 500 mg', 'รูปแบบยา ยาเม็ด', 'ขายได้ 100 แผง', '45.00 ต่อแผง']) expect(alpha).toContain(words)
  expect(alpha).not.toContain('ไม่ใช่ผลตรง')
  expect((await found('beta'))[0]).toMatch(/ความแรงไม่ทราบ.*รูปแบบยา ไม่ทราบ/)
  expect((await found('gamma'))[0]).toMatch(/หมดยังมี Lot หมดอายุและของที่กักไว้/)
  expect((await found('sunscrean'))[0]).toContain('ไม่ใช่ผลตรง: ชื่อต่างไปหนึ่งตัวอักษร')
  expect((await found('alpha 250 mg'))[0]).toContain('ไม่ใช่ผลตรง: ความแรงไม่เท่ากัน')
  expect([await found('delta'), await found('absent')]).toEqual([[], []])
  expect(text()).toContain('ไม่มี "absent" ในสินค้าของร้าน')
  await found('gamma')
  await click(options()[0]!)
  expect(bill()).toEqual(['Gamma 1 แผง', '45.00'])
  expect(text()).toMatch(/ของไม่พอในระบบขาด 1 แผง · มี Lot หมดอายุ 100 · มีของที่กักไว้ 2/)
})

test('POS-01/S23 what cannot be added says why until somebody closes it', async () => {
  const unsure = thing(9, 'Demo Unsure (สมมติ)', { units: thing(9, '').units.map((unit) => ({ ...unit, barcodes: unit.barcodes.map((each) => ({ ...each, isConfirmed: false })) })) })
  await mount(page({ set: setOf([...goods, unsure]) }))
  for (const [id, why] of [[4, 'ระงับขายในสาขานี้ · รอ'], [5, 'โปรแกรมรุ่นนี้ไม่รู้จัก'], [7, `ไม่พบ Barcode ${codeOf(7)}`], [9, 'ยังไม่มีคนยืนยัน']] as const) {
    await scan(codeOf(id))
    expect([text().includes(why), bill()], why).toEqual([true, nothing])
  }
  await scan(codeOf(99))
  expect(text()).toContain('Demo Twin Two (สมมติ) 500 mg · แผง · รูปแบบยา ยาเม็ด: เลือกไม่ได้ สาขานี้ยังไม่ได้เปิดขาย')
  await click(pressed('ใส่ 1 Demo Twin One (สมมติ) 500 mg · แผง · รูปแบบยา ยาเม็ด'))
  expect(bill()).toEqual(['Twin 1 ', '45.00'])
  expect(text()).toContain(`ไม่พบ Barcode ${codeOf(7)}`)
  await click(button(`ปิดข้อความ ไม่พบ Barcode ${codeOf(7)}`))
  expect(text()).not.toContain(`ไม่พบ Barcode ${codeOf(7)}`)
})

test('POS-01/S24 the cart: quantity, unit and out', async () => {
  await mount(page())
  await scan(codeOf(1))
  await click(button('เพิ่ม Demo Alpha (สมมติ) 500 mg'))
  expect(bill()).toEqual(['Alpha 2 แผง', '90.00'])
  await click(button('เอา Demo Alpha (สมมติ) 500 mg ออก'))
  expect(bill()).toEqual(nothing)
  for (const code of [codeOf(1), codeOf(1), codeOf(1, 2)]) await scan(code)
  await choose(find<HTMLSelectElement>('select'), '11')
  expect(bill()).toEqual(['Alpha 3 กล่อง', '1,200.00'])
  expect(text()).toContain('กับบรรทัดที่มีหน่วยนี้อยู่แล้ว')
  await scan(codeOf(2))
  expect(bill().at(-1)).toBe('ไม่ทราบ')
})

test('POS-01/S26 two scans before the page is drawn again, and with a list open', async () => {
  await mount(page())
  await act(async () => { await scan(codeOf(1)); await scan(codeOf(3)); await scan(codeOf(1)) })
  expect(bill()).toEqual(['Alpha 2 แผง', 'Gamma 1 แผง', '135.00'])
  await choose(search(), 'gamma')
  await scan(codeOf(1))
  expect([bill()[0], options()]).toEqual(['Alpha 3 แผง', []])
})

test('POS-01/S27 only the Enter of a person chooses, and nothing that is only near by itself', async () => {
  await mount(page())
  await act(async () => search().focus())
  // Letters of a code after the word, and a key that leaves the word as it is.
  for (const key of ['x', 'Shift']) {
    await choose(search(), 'alpha')
    await press(key, { after: 300 })
    await press('Enter', { after: 5 })
    expect(bill(), key).toEqual(nothing)
  }
  // The scanner stopped for a moment after the first digits.
  for (const already of [3, 10]) {
    await put(search(), `2*${codeOf(3).slice(0, already)}`)
    await scan(codeOf(3).slice(already))
  }
  expect(bill()).toEqual(['Gamma 4 แผง', '180.00'])
  await click(button('เอา Demo Gamma (สมมติ) 500 mg ออก'))
  await enter(search(), 'sunscrean')
  expect(bill()).toEqual(nothing)
  await press('ArrowDown')
  await press('Enter')
  expect(bill()[0]).toMatch(/^Sunsc 1/)
  await choose(search(), 'alpha')
  await press('Escape')
  expect(search().value).toBe('')
  await enter(search(), `2*${codeOf(1, 2)}`)
  expect(bill()[1]).toBe('Alpha 2 กล่อง')
})

test('POS-01/S29 a quantity that is none leaves the bill as it is, and says so', async () => {
  await mount(page())
  await scan(`${codeOf(1)}`)
  for (const typed of ['', '0', '-1', '1.5', 'abc', '10000']) {
    await enter(quantity(), typed)
    expect(bill(), typed).toEqual(one)
    expect(text()).toContain(`จำนวนต้องเป็นเลขเต็ม 1 ถึง 9,999พิมพ์ "${typed}" ยังเป็น 1 แผง`)
  }
  await enter(quantity(), '๑๒')
  expect(bill()).toEqual(['Alpha 12 แผง', '540.00'])
})

test('POS-01/S30 nobody changes the bill of another, and an empty one is for whoever is there', async () => {
  const show = await mount(page())
  await show(page({ person: people[1]! }))
  await scan(codeOf(1))
  expect(bill()).toEqual(one)
  await show(page())
  expect(text()).toContain('บิลนี้เป็นของ เจ้าของสมมติ')
  await scan(codeOf(1))
  await click(button('เพิ่ม Demo Alpha (สมมติ) 500 mg'))
  await click(button('เอา Demo Alpha (สมมติ) 500 mg ออก'))
  expect(bill()).toEqual(one)
  expect(text()).toContain('ไม่ได้เปลี่ยนตะกร้า: บิลนี้เป็นของคนอื่น')
  await choose(search(), '5')
  await scan(codeOf(3))
  expect(text()).toContain('Demo Gamma (สมมติ) 500 mg 1 แผง · ไม่ได้ใช้ "5" ที่พิมพ์ค้างไว้')
  expect(document.querySelector('[aria-label^="ปิดข้อความ ใส่"]')).toBeNull()
  await show(page({ person: people[1]! }))
  await scan(codeOf(1))
  expect(bill()).toEqual(['Alpha 2 แผง', '90.00'])
})

test('POS-01/S31 the page goes with the time while nobody does anything', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] })
  const day = Date.UTC(2026, 11, 24, 17)
  let [now, asked] = [clock.now(), 0]
  const going = { now: () => { asked++; return now } }
  const setWith = (...satang: number[]) => setOf([thing(1, 'Demo Alpha (สมมติ)', {}, [price(4_500), ...satang.map((each, i) => price(each, { startsAt: day + i * 3_600_000 }))])], [lot(1, 1, { expiresOn: '2026-12-24' })])
  const show = await mount(page({ clock: going, set: setWith(5_000, 5_500) }))
  const seen = () => [bill(), options()[0]!.textContent.match(/ขายได้ 100|หมด(?=ยังมี)|[\d.]+(?= ต่อแผง)/g), search().value, document.activeElement === search()]
  await scan(codeOf(1))
  await act(async () => search().focus())
  await choose(search(), 'alpha')
  expect(seen()).toEqual([one, ['ขายได้ 100', '45.00'], 'alpha', true])
  const later = async (hours: number, baht: string, happens: () => Promise<unknown>) => {
    now = { at: day + hours * 3_600_000, today: '2026-12-25' }
    await act(async () => { await happens() })
    expect(seen()).toEqual([['Alpha 1 แผง', baht], ['หมด', baht], 'alpha', true])
  }
  await later(0, '50.00', () => vi.advanceTimersByTimeAsync(60_000))
  await later(1, '55.00', async () => document.dispatchEvent(new Event('visibilitychange')))
  await later(2, '60.00', () => show(page({ clock: going, set: setWith(5_000, 5_500, 6_000) })))
  await show(null)
  asked = 0
  document.dispatchEvent(new Event('visibilitychange'))
  await vi.advanceTimersByTimeAsync(60_000)
  expect([asked, vi.getTimerCount()]).toEqual([0, 0])
})

/** Of what was found, with > at the one that Enter takes. */
const strengths = () => options().map((each) => `${each.getAttribute('aria-selected') === 'true' ? '>' : ''}${each.textContent.match(/\d+(?= mg)/)}`)
test('POS-01/S32 new data does not move what somebody is about to choose', async () => {
  const both = [goods[0]!, thing(9, 'Demo Alpha (สมมติ)', { strengthText: '250 mg' })]
  const setWith = (products: typeof both, first: number) => page({ set: setOf(products, [lot(1, 1, { sellable: first }), lot(9, 9)]) })
  const show = await mount(setWith(both, 100))
  await act(async () => search().focus())
  await choose(search(), 'alpha')
  expect(strengths()).toEqual(['>500', '250'])
  // Without anything left of it the first one would come last.
  await show(setWith(both, 0))
  expect(strengths()).toEqual(['>500', '250'])
  await press('ArrowDown')
  await show(setWith([...both], 99))
  expect(strengths()).toEqual(['500', '>250'])
  await show(setWith(both.slice(0, 1), 99))
  expect(strengths()).toEqual(['500'])
  await press('Enter')
  expect(bill()).toEqual(nothing)
  await press('ArrowDown')
  await press('Enter')
  expect(bill()).toEqual(one)
})

const inForm = (id: number, dosageForm: string | null) => thing(id, `Demo Form ${id}`, { dosageForm, units: thing(id, '').units.map((unit) => ({ ...unit, barcodes: [{ barcode: codeOf(99), isConfirmed: true }] })).slice(0, 1) })
test('OFF-01/S63 the dosage form is said in Thai, one that this page does not know is unknown, and both are found', async () => {
  await mount(page({ set: setOf([inForm(1, 'eye_drops'), inForm(2, 'something_new'), inForm(3, null)], []) }))
  await choose(search(), 'demo form')
  const forms = ['รูปแบบยา ยาหยอดตา', 'รูปแบบยา ไม่ทราบ', 'รูปแบบยา ไม่ทราบ']
  expect(options().map((each) => /รูปแบบยา [\u0e00-\u0e7f ]+?(?=ขาย|หมด)/.exec(each.textContent)?.[0])).toEqual(forms)
  await choose(search(), '')
  await scan(codeOf(99))
  expect([...document.querySelectorAll('li button')].map((each) => each.textContent.split(' · ')[2])).toEqual(forms)
  expect(text()).not.toContain('something_new')
})

test('POS-02/S140 what is told of the bill is under its lines, where it moves none of them, and is read out as before', async () => {
  await mount(page())
  const list = find('section[aria-label=ใส่สินค้า]').children
  const before = list.length
  await scan(codeOf(1))
  await scan('2000000000053')
  const at = [...list].findIndex((each) => each.querySelector('[data-line]'))
  // The search, then the bill, and what is told comes after both.
  expect([at, list.length - before]).toEqual([1, 1])
  expect([list[2]!.getAttribute('role'), list[2]!.textContent!.includes('Demo Alpha'), list[3]!.textContent!.includes('2000000000053')]).toEqual(['status', true, true])
  await click(find('[aria-label^="ปิดข้อความ "]'))
  expect(list.length).toBe(before)
})
