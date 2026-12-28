// @vitest-environment happy-dom
import { act, type ComponentProps } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { clock, codeOf, drug, goods, lot, people, pharmacy, price, priced, setOf, staffName, withDrug } from '@/samples/sale'
import { choose, click, find, mount, pass, press, scan } from '@/ui/testing'
import { SalePage } from './sale-page'

// Every name, price and number is made up (samples/sale.tsx). 1 costs 45.00, 3 also, 10 is a drug for 45.00, and nobody
// knows of 12 whether it is formula for infants. People: 1 helps and may give nothing, 2 owns the shop, 3 is a pharmacist.
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
afterEach(() => { vi.useRealTimers() })

type Props = ComponentProps<typeof SalePage>
const [helper, owner, pharmacist] = people as [Props['person'], Props['person'], Props['person']]
const setWith = (settings = {}) => ({ ...withDrug(), products: [drug, ...goods, ...priced], lots: [...withDrug().lots, ...setOf().lots, lot(12, 12)], settings: { ...withDrug().settings, ...settings } })
const page = (more: Partial<Props> = {}) => <SalePage set={setWith()} shop={pharmacy} person={owner} clock={clock} billId="bill-1" staffName={staffName} {...more} />

const button = (name: string) => [...document.querySelectorAll('button')].find((each) => each.textContent === name || each.getAttribute('aria-label') === name)!
const dialog = () => document.querySelector('[role=dialog]')?.textContent ?? ''
const field = () => [...document.querySelectorAll('label')].find((each) => each.textContent === 'ส่วนลด')?.control as HTMLInputElement
const percent = () => [...document.querySelectorAll<HTMLElement>('[role=radio]')].find((each) => each.textContent === '%')!
const total = () => find('[aria-label=ต้องชำระ]').lastChild!.textContent
const ofBill = () => find('[aria-label=ยอดของบิล]').textContent
const asks = () => ofBill().includes('ส่วนลด: ขายต่อได้ จะลงรายการให้เจ้าของดู')
const text = () => document.body.textContent
const open = async (name = 'ส่วนลดท้ายบิล') => { await click(button(name)); await pass(20) }
const use = async () => { await click(button('ใช้ส่วนลด')); await pass(20) }
/** Presses a button with the keyboard alone. */
async function go(name: string) {
  for (let i = 0; document.activeElement !== button(name); i++) {
    if (i > 40) throw new Error(`Tab does not get to ${name}`)
    await press('Tab')
  }
  await press('Enter')
  await pass(20)
}
const scanAll = async (...ids: number[]) => { for (const id of ids) await scan(codeOf(id)) }

test('POS-02/S91 what it comes off, how much and what is left are there before anybody takes it, and one press takes it out', async () => {
  await mount(page())
  await scanAll(1, 1, 3)
  await go('ส่วนลดท้ายบิล')
  expect(document.activeElement).toBe(field())
  await choose(field(), '10')
  expect(dialog()).toContain('ลดจากยอด 135.00 · ลดได้มากสุด 135.00')
  expect(dialog()).toMatch(/ยอดก่อนลดท้ายบิล135\.00ลดไป10\.00ต้องชำระ125\.00/)
  expect(total()).toBe('135.00')
  await press('Enter')
  await pass(20)
  expect([dialog(), total(), ofBill().includes('ท้ายบิล ลด 10.00'), document.activeElement]).toEqual(['', '125.00', true, find('[role=combobox]')])
  await go('แก้ส่วนลดท้ายบิล')
  expect(field().value).toBe('10.00')
  await press('Tab')
  await press('ArrowRight')
  await choose(field(), '7.5')
  expect(dialog()).toContain('ลดไป10.12ต้องชำระ124.88')
  await go('ใช้ส่วนลด')
  expect([total(), ofBill().includes('ท้ายบิล ลด 7.5% · 10.12')]).toEqual(['124.88', true])
  await go('แก้ส่วนลดท้ายบิล')
  await choose(field(), '1')
  await press('Escape')
  await pass(20)
  expect([total(), document.activeElement]).toEqual(['124.88', find('[role=combobox]')])
  await go('เอาส่วนลดท้ายบิลออก')
  expect([total(), !!button('เอาส่วนลดท้ายบิลออก'), document.activeElement]).toEqual(['135.00', false, find('[role=combobox]')])
})

test('POS-02/S92 what is no discount is not taken, nor is a scan', async () => {
  await mount(page())
  await scanAll(1)
  await open()
  const refused = async (typed: string, why: string) => {
    await choose(field(), typed)
    await use()
    expect([dialog().includes(why), total()], `${typed} ${why}`).toEqual([true, '45.00'])
  }
  for (const typed of ['abc', '1.234', '-5']) await refused(typed, 'ใส่เป็นตัวเลข ทศนิยมไม่เกินสองตำแหน่ง')
  await refused('0', 'ต้องมากกว่า 0')
  await refused('', 'ใส่ส่วนลด')
  await refused('45.01', 'มากเกินไป ลดได้มากสุด 45.00')
  await refused('90000001', 'เหมือนเลข Barcode')
  await click(percent())
  await refused('100.01', 'ร้อยละต้องไม่เกิน 100')
  await refused('0.01', 'น้อยเกินไป')
  await choose(field(), '5')
  for (const place of [field, percent, () => button('ใช้ส่วนลด')]) {
    await act(async () => place().focus())
    await scan(codeOf(3))
    expect([field().value, total(), dialog().includes('ยังไม่ได้ใส่สินค้าที่ยิง')]).toEqual(['5', '45.00', true])
  }
})

test('POS-02/S93 it says what gets none of it and why, and a drug never goes for nothing', async () => {
  const show = await mount(page())
  await scanAll(1, 10, 12)
  await open()
  expect(dialog()).toContain('ลดจากยอด 45.00 · ลดได้มากสุด 45.00')
  expect(dialog()).toContain('ไม่ลดให้ 2 รายการ เป็นเงิน 90.00')
  expect(dialog()).toMatch(/Demo Drug A \(สมมติ\) 500 mg: ยา .*ร้านปิดส่วนลดท้ายบิลไว้ · เจ้าของเปิด "ส่วนลดท้ายบิลรวมค่ายา" ได้ที่ ตั้งค่า/)
  expect(dialog()).toContain('Demo Powder (สมมติ) 500 mg: ไม่ทราบว่าเป็นนมผงทารกหรือไม่')
  await click(percent())
  await choose(field(), '100')
  await use()
  expect(total()).toBe('90.00')
  await show(page({ set: setWith({ drugBillDiscount: true }) }))
  await open('แก้ส่วนลดท้ายบิล')
  expect(dialog()).toContain('ลดจากยอด 90.00 · ลดได้มากสุด 89.99')
  expect(dialog()).toContain('มากเกินไป ลดได้มากสุด 89.99')
  await show(null)
  await mount(page({ set: setWith({ drugBillDiscount: null }) }))
  await scanAll(10)
  await open()
  expect([field(), button('ใช้ส่วนลด'), dialog().includes('บิลนี้ไม่มีรายการที่ลดท้ายบิลได้'), dialog().includes('ไม่ทราบว่าร้านเปิดส่วนลดท้ายบิลหรือไม่')]).toEqual([undefined, undefined, true, true])
})

test('POS-02/S93 a drug that costs a satang gets none of it either', async () => {
  const cheap = { ...drug, units: drug.units.map((unit) => ({ ...unit, prices: [price(1)] })) }
  await mount(page({ set: { ...setWith(), products: [cheap, ...goods] } }))
  await scanAll(1)
  await scan(`100*${codeOf(10)}`)
  await open()
  expect(dialog()).toContain('ลดจากยอด 45.00 · ลดได้มากสุด 45.00')
  expect(dialog()).toContain('ไม่ลดให้ 1 รายการ เป็นเงิน 1.00')
})

test('POS-02/S94 more than the seller may give is taken, and says at once who has to approve it', async () => {
  const show = await mount(page({ person: pharmacist }))
  await scanAll(1, 3)
  await open()
  await click(percent())
  await choose(field(), '10')
  expect(dialog()).not.toContain('ยืนยันได้:')
  // 10.01% is rounded down to 9.00, which is 10%.
  await choose(field(), '10.02')
  expect(dialog()).toContain('เกินที่คุณลดเองได้ ขายต่อได้ จะลงรายการให้เจ้าของดูหรือให้ยืนยันก่อนรับเงิน ยืนยันได้: เจ้าของสมมติ')
  await choose(field(), '6')
  await use()
  expect(asks()).toBe(false)
  // 5% off one of the two, and 6% off what is left of it.
  await click(button('แก้ราคาหรือส่วนลด Demo Alpha (สมมติ) 500 mg'))
  await pass(20)
  await choose([...document.querySelectorAll('label')].find((each) => each.textContent?.startsWith('ราคาใหม่ต่อ'))!.control as HTMLInputElement, '42.75')
  expect(dialog()).toContain('ยืนยันได้: เจ้าของสมมติ')
  await click(button('ใช้ราคานี้'))
  await pass(20)
  expect(asks()).toBe(true)
  await show(null)
  // Somebody who has the right and no ceiling of their own.
  const granted = { ...pharmacy, staff: pharmacy.staff!.map((each) => ({ ...each, mayExceedDiscount: true })) }
  const again = await mount(page({ person: helper, shop: granted }))
  await scanAll(1)
  await open()
  await choose(field(), '1')
  await use()
  expect([asks(), total()]).toEqual([true, '44.00'])
  expect(find('ul[aria-label=ตะกร้า]').textContent).not.toContain('ยืนยัน')
  // For somebody else at the device it waits for nothing.
  await again(page({ shop: granted }))
  expect(asks()).toBe(false)
  await again(null)
  await mount(page({ person: { ...pharmacist, ceiling: null } }))
  await scanAll(1)
  await open()
  await choose(field(), '1')
  expect(dialog()).toContain('ไม่ทราบว่าคุณลดเองได้เท่าไร ขายต่อได้ จะลงรายการให้เจ้าของดูหรือให้ยืนยันก่อนรับเงิน ยืนยันได้:')
  expect(dialog()).not.toContain('0%')
})
const rights = (...ids: number[]) => ({ ...pharmacy, staff: pharmacy.staff!.map((each) => ({ ...each, mayExceedDiscount: ids.includes(each.id) })) })
test('POS-02/S94 whoever has no right to change a price gives nothing off the bill alone, and somebody else at the device nothing at all', async () => {
  const cases = [
    [helper, rights(2), 'เกินที่คุณลดเองได้', 'เจ้าของสมมติ'], [pharmacist, rights(2), 'เกินที่คุณลดเองได้', 'เจ้าของสมมติ'], [owner, rights(3), 'เกินที่คุณลดเองได้', 'เภสัชกรสมมติ'],
    [owner, { ...rights(3), staff: rights(3).staff.filter(({ id }) => id !== 2) }, 'ไม่ทราบว่าคุณลดเองได้เท่าไร', 'เภสัชกรสมมติ'],
  ] as const
  for (const [person, shop, over, who] of cases) {
    const show = await mount(page({ person, shop }))
    await scanAll(1)
    await open()
    await choose(field(), '0.01')
    expect(dialog()).toContain(`${over} ขายต่อได้ จะลงรายการให้เจ้าของดูหรือให้ยืนยันก่อนรับเงิน ยืนยันได้: ${who}`)
    await use()
    expect([asks(), total()]).toEqual([true, '44.99'])
    await show(null)
  }
  const show = await mount(page())
  await scanAll(1)
  await show(page({ person: pharmacist }))
  await open()
  expect([dialog().includes('บิลนี้เป็นของคนอื่น'), field()]).toEqual([true, undefined])
})

test('POS-02/S95 what a change does to it is said', async () => {
  const show = await mount(page())
  await scanAll(1, 1, 10)
  await open()
  await choose(field(), '20')
  await use()
  expect(total()).toBe('115.00')
  await click(button('ลด Demo Alpha (สมมติ) 500 mg'))
  expect([total(), text().includes('Demo Alpha (สมมติ) 500 mg · เดิมลด 20.00 ท้ายบิล')]).toEqual(['90.00', true])
  await open()
  await click(percent())
  await choose(field(), '10')
  await use()
  await click(button('เพิ่ม Demo Alpha (สมมติ) 500 mg'))
  expect(total()).toBe('126.00')
  await click(button('เอา Demo Alpha (สมมติ) 500 mg ออก'))
  expect([total(), ofBill().includes('บิลนี้ไม่มีรายการที่ลดท้ายบิลได้ เอาส่วนลดออกก่อน')]).toEqual(['ไม่ทราบ', true])
  await click(button('เอาส่วนลดท้ายบิลออก'))
  expect(total()).toBe('45.00')
  await show(page({ set: setWith({ drugBillDiscount: true }) }))
  await scanAll(3)
  await open()
  await choose(field(), '80')
  await use()
  await show(page())
  expect(ofBill()).toContain('ส่วนลดท้ายบิลมากเกินไป ลดได้มากสุด 45.00')
})

test('POS-02/S96 a bill that got empty gives nothing off for whoever comes next, and says that it went', async () => {
  await mount(page())
  await scanAll(1, 3)
  await open()
  await click(percent())
  await choose(field(), '10')
  await use()
  await click(button('เอา Demo Alpha (สมมติ) 500 mg ออก'))
  expect([total(), text().includes('ถูกล้าง')]).toEqual(['40.50', false])
  await click(button('เอา Demo Gamma (สมมติ) 500 mg ออก'))
  expect(text()).toContain('ถูกล้างเพราะตะกร้าเปลี่ยน: ส่วนลดท้ายบิล')
  expect(text()).toContain('เดิมลด 10% ท้ายบิล')
  await scanAll(1)
  expect([total(), !!button('เอาส่วนลดท้ายบิลออก')]).toEqual(['45.00', false])
})
