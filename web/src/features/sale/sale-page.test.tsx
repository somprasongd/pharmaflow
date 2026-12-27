// @vitest-environment happy-dom
import { act } from 'react'
import { expect, test } from 'vitest'
import type { Cart } from '@/local/cart'
import { clockWith, codeOf, goods, people, setOf, shop, staffName, thing } from '@/samples/sale'
import { choose as put, click, find, mount, press, scan } from '@/ui/testing'
import { SalePage } from './sale-page'
import type { SaleInput } from './use-sale'

// Every name, price and number here is made up (samples/sale.tsx). 1 costs 45.00 for one and 400.00 for a box of 10.
const page = (more: Partial<SaleInput> = {}) => <SalePage set={setOf()} shop={shop} person={people[0]!} clock={clockWith()} billId="bill-1" staffName={staffName} {...more} />

/** Puts something in a field and waits until it was searched. */
const choose = async (...its: Parameters<typeof put>) => { await put(...its); await act(async () => { await new Promise((done) => setTimeout(done, 120)) }) }
const search = () => find<HTMLInputElement>('[role=combobox]')
const quantity = (n = 0) => document.querySelectorAll<HTMLInputElement>('[inputmode=numeric]')[n]!
const button = (name: string) => find(`[aria-label="${name}"]`)
const pressed = (text: string) => [...document.querySelectorAll('button')].find((each) => each.textContent === text)!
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
  await press('Enter')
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

test('POS-01/S22 what is found says what is known and what is not', async () => {
  await mount(page())
  const found = async (typed: string) => { await choose(search(), typed); return options().map((each) => each.textContent) }
  const [alpha] = await found('alpha')
  for (const words of ['Demo Alpha (สมมติ) 500 mg', 'รูปแบบยา เม็ด', 'ขายได้ 100 แผง', '45.00 ต่อแผง']) expect(alpha).toContain(words)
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
  expect(text()).toContain('Demo Twin Two (สมมติ) 500 mg · แผง · รูปแบบยา เม็ด: เลือกไม่ได้ สาขานี้ยังไม่ได้เปิดขาย')
  await click(pressed('ใส่ 1 Demo Twin One (สมมติ) 500 mg · แผง · รูปแบบยา เม็ด'))
  expect(bill()).toEqual(['Twin 1 ', '45.00'])
  expect(text()).toContain(`ไม่พบ Barcode ${codeOf(7)}`)
  await click(button(`ปิดข้อความ ไม่พบ Barcode ${codeOf(7)}`))
  expect(text()).not.toContain(`ไม่พบ Barcode ${codeOf(7)}`)
})

test('POS-01/S24 the cart: quantity, unit, out and back again', async () => {
  let cart: Cart | undefined
  const show = await mount(page({ onCart: (its) => { cart = its } }))
  await scan(codeOf(1))
  await click(button('เพิ่ม Demo Alpha (สมมติ) 500 mg'))
  expect(bill()).toEqual(['Alpha 2 แผง', '90.00'])
  await click(button('เอา Demo Alpha (สมมติ) 500 mg ออก'))
  expect(bill()).toEqual(nothing)
  await click(pressed('เอากลับ'))
  expect(bill()).toEqual(['Alpha 2 แผง', '90.00'])
  await scan(codeOf(1, 2))
  await choose(find<HTMLSelectElement>('select'), '11')
  expect(bill()).toEqual(['Alpha 3 กล่อง', '1,200.00'])
  expect(text()).toContain('กับบรรทัดที่มีหน่วยนี้อยู่แล้ว')
  await scan(codeOf(2))
  expect(bill().at(-1)).toBe('ไม่ทราบ')
  await show(null)
  // What somebody gave in the cart that was kept, and that does not hold any more.
  await show(page({ kept: { ...cart!, lines: [{ ...cart!.lines[0]!, given: { how: { off: 100 }, by: 1, okBy: 1 } }], seen: cart!.seen.slice(0, 1) } }))
  await click(button('ลด Demo Alpha (สมมติ) 500 mg'))
  await scan(codeOf(3))
  expect(text()).toContain('ราคาหรือส่วนลดของบรรทัด ถูกล้าง')
})

test('POS-01/S26 two scans before the page is drawn again, and with a list or a dialog open', async () => {
  const show = await mount(page())
  await act(async () => { await scan(codeOf(1)); await scan(codeOf(3)); await scan(codeOf(1)) })
  expect(bill()).toEqual(['Alpha 2 แผง', 'Gamma 1 แผง', '135.00'])
  await choose(search(), 'gamma')
  await scan(codeOf(1))
  expect([bill()[0], options()]).toEqual(['Alpha 3 แผง', []])
  await show(<>{page()}<div role="dialog"><button type="button">ปุ่มในกล่อง</button></div></>)
  // Also when the focus is still behind the dialog.
  for (const [i, place] of [() => pressed('ปุ่มในกล่อง'), () => quantity(), () => search()].entries()) {
    await act(async () => place().focus())
    await scan(codeOf(1))
    expect([bill()[0], search().value]).toEqual(['Alpha 3 แผง', ''])
    expect(text().split(`ยิง ${codeOf(1)} ขณะมีกล่องเปิดอยู่ยังไม่ได้ใส่ในบิล`)).toHaveLength(i + 2)
  }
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
    for (const digit of codeOf(3).slice(already)) await press(digit, { after: 5 })
    await press('Enter', { after: 5 })
  }
  expect(bill()).toEqual(['Gamma 4 แผง', '180.00'])
  await click(button('เอา Demo Gamma (สมมติ) 500 mg ออก'))
  await choose(search(), 'sunscrean')
  await press('Enter')
  expect(bill()).toEqual(nothing)
  await press('ArrowDown')
  await press('Enter')
  expect(bill()[0]).toMatch(/^Sunsc 1/)
  await choose(search(), 'alpha')
  await press('Escape')
  expect(search().value).toBe('')
  await choose(search(), `2*${codeOf(1, 2)}`)
  await press('Enter')
  expect(bill()[1]).toBe('Alpha 2 กล่อง')
})

test('POS-01/S29 a quantity that is none leaves the bill as it is, and says so', async () => {
  await mount(page())
  await scan(`${codeOf(1)}`)
  for (const typed of ['', '0', '-1', '1.5', 'abc', '10000']) {
    await act(async () => quantity().focus())
    await choose(quantity(), typed)
    await press('Enter')
    expect(bill(), typed).toEqual(one)
    expect(text()).toContain(`จำนวนต้องเป็นเลขเต็ม 1 ถึง 9,999พิมพ์ "${typed}" ยังเป็น 1 แผง`)
  }
  await act(async () => quantity().focus())
  await choose(quantity(), '๑๒')
  await press('Enter')
  expect(bill()).toEqual(['Alpha 12 แผง', '540.00'])
})

test('POS-01/S30 nobody changes the bill of another, and an empty one is for whoever is there', async () => {
  let cart: Cart | undefined
  const onCart = (its: Cart) => { cart = its }
  const show = await mount(page({ onCart }))
  await show(page({ onCart, person: people[1]! }))
  await scan(codeOf(1))
  expect([bill(), cart!.sellerId]).toEqual([one, 2])
  await show(page({ onCart }))
  expect(text()).toContain('บิลนี้เป็นของ เจ้าของสมมติ')
  await scan(codeOf(1))
  await click(button('เพิ่ม Demo Alpha (สมมติ) 500 mg'))
  await click(button('เอา Demo Alpha (สมมติ) 500 mg ออก'))
  expect(bill()).toEqual(one)
  expect(text()).toContain('ไม่ได้เปลี่ยนตะกร้า: บิลนี้เป็นของคนอื่น')
  await show(null)
  await show(page({ kept: cart!, person: people[1]! }))
  await scan(codeOf(1))
  expect(bill()).toEqual(['Alpha 2 แผง', '90.00'])
})
