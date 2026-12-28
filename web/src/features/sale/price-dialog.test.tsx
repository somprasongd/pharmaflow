// @vitest-environment happy-dom
import { act, type ComponentProps } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { clock, codeOf, demoPin, drug, goods, lot, people, pharmacy, priced, setOf, staffName, thing, withDrug } from '@/samples/sale'
import { choose, click, find, mount, pass, press, scan } from '@/ui/testing'
import { SalePage } from './sale-page'

// Every name, price and number is made up (samples/sale.tsx). 1 costs 45.00 for one, and 11 100.00, or 80.00 from 3 on.
// People: 1 helps and may give nothing, 2 owns the shop, 3 is a pharmacist and may give 10%.
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
afterEach(() => { vi.useRealTimers() })

type Props = ComponentProps<typeof SalePage>
const all = setOf([...goods, ...priced], [...setOf().lots, lot(11, 11), lot(12, 12)])
const [helper, owner, pharmacist] = people as [Props['person'], Props['person'], Props['person']]
const page = (more: Partial<Props> = {}) => <SalePage set={all} shop={pharmacy} person={owner} clock={clock} billId="bill-1" staffName={staffName} {...more} />
const opened = (settings: object, products = [drug]) => ({ ...withDrug(), products, settings: { ...withDrug().settings, ...settings } })

const button = (name: string) => [...document.querySelectorAll('button')].find((each) => each.textContent?.startsWith(name) || each.getAttribute('aria-label')?.startsWith(name))!
const dialog = () => document.querySelector('[role=dialog]')?.textContent ?? ''
const field = (label: string) => [...document.querySelectorAll('label')].find((each) => each.textContent?.startsWith(label))?.control as HTMLInputElement
const [newPrice, off] = [() => field('ราคาใหม่ต่อ'), () => field('หรือลดทั้งบรรทัด')]
const percent = () => [...document.querySelectorAll<HTMLElement>('[role=radio]')].find((each) => each.textContent === '%')!
const line = (i = 0) => document.querySelectorAll('ul[aria-label=ตะกร้า] > li')[i]?.textContent ?? ''
const total = () => find('[aria-label=ต้องชำระ]').lastChild!.textContent
const quantity = () => find<HTMLInputElement>('ul[aria-label=ตะกร้า] input')
const text = () => document.body.textContent
const open = async (i = 0) => { await click([...document.querySelectorAll<HTMLElement>('[aria-label^="แก้ราคาหรือส่วนลด"]')][i]!); await pass(20) }
const use = async () => { await click(button('ใช้ราคานี้')); await pass(20) }
/** Of a line: opens, types and uses. */
const give = async (to: () => HTMLInputElement, typed: string, i = 0) => { await open(i); await choose(to(), typed); await use() }

test('POS-02/S83 the price, the line and the bill are there before anybody takes them, and so they are after', async () => {
  await mount(page())
  for (const id of [1, 1, 1, 3]) await scan(codeOf(id))
  await open()
  expect(document.activeElement).toBe(newPrice())
  expect(dialog()).toContain('ราคาปกติ 45.00 ต่อแผง')
  await choose(newPrice(), '40')
  expect(dialog()).toMatch(/ราคาปกติของบรรทัด135\.00ราคาใหม่ต่อแผง40\.00ราคาใหม่ของบรรทัด120\.00ลดไป15\.00ยอดของบิล165\.00/)
  expect(total()).toBe('180.00')
  await press('Enter')
  await pass(20)
  expect([dialog(), total(), document.activeElement]).toEqual(['', '165.00', find('[role=combobox]')])
  expect(line()).toContain('ราคา 40.00 ต่อ 1 แผง · ราคาปกติของบรรทัด 135.00')
  // 10.00 off 3 of them cannot be shared, so it is less, and is said.
  await open()
  await choose(off(), '10')
  expect([newPrice().value, dialog().match(/ราคาใหม่ของบรรทัด.*?ลดไป[\d.]+/)?.[0]]).toEqual(['', 'ราคาใหม่ของบรรทัด125.01ลดไป9.99'])
  await click(percent())
  expect(dialog()).toContain('ราคาใหม่ของบรรทัด121.50ลดไป13.50ยอดของบิล166.50')
  await use()
  expect([line().includes('ลด 10%'), total()]).toEqual([true, '166.50'])
  await open()
  await choose(newPrice(), '1')
  await press('Escape')
  await pass(20)
  expect([dialog(), total(), document.activeElement]).toEqual(['', '166.50', find('[role=combobox]')])
})

test('POS-02/S84 what is no price or discount is not taken, and says why', async () => {
  await mount(page())
  for (let n = 0; n < 3; n++) await scan(codeOf(1))
  await open()
  const refused = async (to: () => HTMLInputElement, typed: string, why: string) => {
    await choose(to(), typed)
    await use()
    expect([dialog().includes(why), total()], `${typed} ${why}`).toEqual([true, '135.00'])
  }
  for (const typed of ['abc', '1.234', '-5', '1e3', '4,5']) await refused(newPrice, typed, 'ใส่เป็นตัวเลข ทศนิยมไม่เกินสองตำแหน่ง')
  await refused(newPrice, '0', 'ต้องมากกว่า 0')
  await refused(newPrice, '', 'ใส่ราคาใหม่ หรือส่วนลด อย่างใดอย่างหนึ่ง')
  await refused(newPrice, '45', 'เท่ากับราคาปกติ')
  for (const typed of ['135', '200']) await refused(off, typed, 'ต้องน้อยกว่ายอดของบรรทัด 135.00')
  await refused(off, '0.02', 'น้อยเกินไป')
  await click(percent())
  await refused(off, '100', 'ร้อยละต้องน้อยกว่า 100')
  await choose(newPrice(), '๔๐.๕')
  await use()
  expect(total()).toBe('121.50')
  await give(newPrice, '1,000')
  expect(total()).toBe('3,000.00')
})
const listed = 'ราคานี้: ขายต่อได้ จะลงรายการให้เจ้าของดู'
test('POS-02/S84 S86 without a normal price nothing can be taken off, and a price waits for somebody', async () => {
  await mount(page())
  await scan(codeOf(2))
  await open()
  await choose(off(), '5')
  expect(dialog()).toContain('ไม่ทราบราคาปกติ จึงคิดส่วนลดไม่ได้')
  await choose(newPrice(), '30')
  expect(dialog()).toContain('ไม่ทราบราคาปกติ ขายต่อได้ จะลงรายการให้เจ้าของดู')
  await use()
  expect([total(), line().includes(listed)]).toEqual(['30.00', true])
})

const withRights = (...ids: number[]) => ({ ...pharmacy, staff: pharmacy.staff!.map((each) => ({ ...each, mayExceedDiscount: ids.includes(each.id) })) })
test('POS-02/S85 the dialog says what whoever sells may give', async () => {
  const cases = [[helper, 'คุณลดเองได้ไม่เกิน 0%'], [pharmacist, 'คุณลดเองได้ไม่เกิน 10%'], [owner, 'คุณลดได้ไม่จำกัด'], [{ ...pharmacist, ceiling: null }, 'ไม่ทราบว่าคุณลดเองได้เท่าไร']] as const
  for (const [person, words] of cases) {
    const show = await mount(page({ person, shop: withRights(1, 2, 3) }))
    await scan(codeOf(1))
    await open()
    expect(dialog()).toContain(words)
    await show(null)
  }
  await mount(page({ person: { ...pharmacist, ceiling: null }, shop: withRights(2, 3) }))
  await scan(codeOf(1))
  await open()
  await choose(newPrice(), '44.99')
  expect(dialog()).toContain('ไม่ทราบว่าคุณลดเองได้เท่าไร ขายต่อได้ จะลงรายการให้เจ้าของดูหรือให้ยืนยันก่อนรับเงิน ยืนยันได้:')
  expect(dialog()).not.toContain('0%')
})
test.each<[string, Props['person'], Props['shop'], string, string, string]>([
  ['a helper', helper, withRights(2, 3), 'คุณลดเองได้ไม่เกิน 0%', 'เกินที่คุณลดเองได้', 'คุณไม่มีสิทธิ์แก้ราคา'],
  ['a pharmacist without the right', pharmacist, withRights(2), 'คุณลดเองได้ไม่เกิน 0%', 'เกินที่คุณลดเองได้', 'คุณไม่มีสิทธิ์แก้ราคา'],
  ['an owner without the right', owner, withRights(3), 'คุณลดเองได้ไม่เกิน 0%', 'เกินที่คุณลดเองได้', 'คุณไม่มีสิทธิ์แก้ราคา'],
  ['somebody of whom nobody knows', owner, { ...withRights(3), staff: withRights(3).staff!.filter(({ id }) => id !== 2) }, 'ไม่ทราบว่าคุณลดเองได้เท่าไร', 'ไม่ทราบว่าคุณลดเองได้เท่าไร', 'ไม่ทราบว่าคุณมีสิทธิ์แก้ราคาหรือไม่'],
])('POS-02/S85 %s may take a satang off, which the owner sees, and never adds one', async (_, person, shop, hint, over, noRaise) => {
  await mount(page({ person, shop }))
  await scan(codeOf(1))
  await open()
  expect(dialog()).toContain(hint)
  await choose(newPrice(), '45.01')
  await use()
  expect([dialog().includes(`แก้สูงกว่าราคาปกติไม่ได้ เพราะ${noRaise}`), total()]).toEqual([true, '45.00'])
  await choose(newPrice(), '44.99')
  expect(dialog()).toContain(`${over} ขายต่อได้ จะลงรายการให้เจ้าของดูหรือให้ยืนยันก่อนรับเงิน ยืนยันได้: ${person === pharmacist ? 'เจ้าของ' : shop.staff!.some((s) => s.id === 2 && s.mayExceedDiscount) ? 'เจ้าของสมมติ · เภสัชกร' : 'เภสัชกร'}สมมติ`)
  await use()
  expect([total(), line().includes(listed)]).toEqual(['44.99', true])
})
test('POS-02/S85 a discount is for the owner to see when the right to it goes before the payment', async () => {
  const onPay = vi.fn(() => new Promise<never>(() => {}))
  const show = await mount(page({ person: pharmacist, onPay, checkPin: demoPin }))
  await scan(codeOf(1))
  await give(newPrice, '44')
  expect(line()).not.toContain(listed)
  await show(page({ person: pharmacist, onPay, checkPin: demoPin, shop: withRights(2) }))
  expect(line()).toContain(listed)
  await click(button('ดูผลตรวจของบิล'))
  await pass(1_000)
  expect([onPay.mock.calls.length, dialog().includes('ใส่ PIN ของ เจ้าของสมมติ'), dialog().includes('จะลงรายการให้เจ้าของดู')]).toEqual([0, true, true])
  await click([...document.querySelectorAll<HTMLElement>('[role=dialog] button')].find((each) => each.textContent === 'ไปรับเงิน 44.00')!)
  expect(onPay.mock.calls.length).toBe(1)
})

const told = () => document.querySelector('[aria-label="ผลตรวจของบิล"]')!.textContent
test.each([[false, true], [true, false]])('POS-02/S116 the bill says that the owner sees the discount, unless nobody has to or the shop stops it (%s)', async (blocksOverCeiling, isTold) => {
  const [onPay, words] = [vi.fn(() => new Promise<never>(() => {})), 'ส่วนลดจะลงรายการให้เจ้าของดู']
  await mount(page({ person: pharmacist, onPay, checkPin: demoPin, shop: { ...withRights(2, 3), blocksOverCeiling } }))
  await scan(codeOf(1))
  await give(newPrice, '40.50')
  expect(told()).not.toContain(words)
  await give(newPrice, '40.49')
  expect([told().includes(words), told().startsWith(isTold ? `เตือน 2 · ${words}` : 'รอคนอนุญาต')]).toEqual([isTold, true])
  if (isTold) {
    await click(button('ดูผลตรวจของบิล'))
    await pass(1_000)
    await click(button('ใส่ PIN ของ เจ้าของสมมติ'))
    expect(dialog()).toMatch(/เป็นเงิน.* 1 แผง: ลด 4\.51 จาก 45\.00.*เหลือยอด 40\.49/)
    await pass(1_000)
    for (const digit of '246810') await press(digit)
    await pass(1_000)
    expect([told().includes(words), dialog().includes('มีคนยืนยันข้อนี้ของบิลนี้แล้ว')]).toEqual([false, true])
    await press('Escape')
  }
  await click(button('ไปรับเงิน'))
  expect(onPay.mock.calls.length).toBe(isTold ? 1 : 0)
})

test('POS-02/S129 with somebody else at the device it does not say that the owner sees the discount', async () => {
  const words = 'ส่วนลดจะลงรายการให้เจ้าของดู'
  const show = await mount(page({ person: pharmacist }))
  await scan(codeOf(1))
  // Within what the pharmacist may give, and more than the helper may.
  await give(newPrice, '40.50')
  await show(page({ person: helper }))
  expect([told().includes('เตือน'), told().includes(words)]).toEqual([true, false])
  await show(page({ person: pharmacist }))
  expect(told()).not.toContain(words)
  await show(page({ person: helper }))
  await click(button('รับช่วงบิลนี้'))
  expect(told()).toContain(words)
})

test('POS-02/S86 more than the seller may give is taken, and says at once who has to approve it', async () => {
  await mount(page({ person: pharmacist, checkPin: demoPin }))
  await scan(codeOf(1))
  await give(newPrice, '40.50')
  expect(line()).not.toContain(listed)
  await open()
  await choose(newPrice(), '40.49')
  expect(dialog()).toMatch(/เกินที่คุณลดเองได้ ขายต่อได้ จะลงรายการให้เจ้าของดูหรือให้ยืนยันก่อนรับเงิน ยืนยันได้: เจ้าของสมมติ/)
  await use()
  expect([total(), line().includes(listed)]).toEqual(['40.49', true])
  await click(button('ตรวจก่อนรับเงิน'))
  await pass(1_000)
  await click(button('ใส่ PIN ของ เจ้าของสมมติ'))
  await pass(1_000)
  for (const digit of '246810') await press(digit)
  await pass(2_000)
  expect(dialog()).not.toContain('จะลงรายการให้เจ้าของดู')
  await click(button('กลับไปแก้ตะกร้า'))
  expect(line()).not.toContain(listed)
})
test('POS-02/S86 in a shop that wants it approved first, the dialog and the line say so', async () => {
  await mount(page({ person: pharmacist, shop: { ...pharmacy, blocksOverCeiling: true } }))
  await scan(codeOf(1))
  await open()
  await choose(newPrice(), '40.49')
  expect(dialog()).toMatch(/เกินนั้นต้องมีคนยืนยันก่อนรับเงิน.*เกินที่คุณลดเองได้ ต้องมีคนยืนยันก่อนรับเงินยืนยันได้: เจ้าของสมมติ/)
  await use()
  expect(line()).toContain('ราคานี้: ต้องให้เจ้าของหรือเภสัชกรยืนยันก่อนรับเงิน')
  await click(button('ตรวจก่อนรับเงิน'))
  expect(dialog()).toContain('ยังรับเงินไม่ได้')
})
test('POS-02/S86 a higher price says how much more it is', async () => {
  await mount(page())
  await scan(codeOf(1))
  await open()
  await choose(newPrice(), '50')
  expect(dialog()).toContain('แพงขึ้น5.00')
  await use()
  expect(line()).toMatch(/แพงกว่าราคาปกติ 5\.00(?! ต้อง)/)
})
test('POS-02/S86 somebody else at the device sees no field, and nothing that waits for approval when it does not', async () => {
  const show = await mount(page({ person: pharmacist, set: opened({}, [...goods, drug]) }))
  await scan(codeOf(1))
  await give(newPrice, '42')
  await scan(codeOf(10))
  await show(page({ person: owner, set: opened({}, [...goods, drug]) }))
  expect(line()).not.toContain('ยืนยัน')
  await open(1)
  expect([dialog().includes('บิลนี้เป็นของคนอื่น'), newPrice(), off()]).toEqual([true, undefined, undefined])
})

const like = (more: object) => ({ ...drug, product: { ...drug.product, ...more } })
const closed = 'เจ้าของเปิด "ลดราคายาทีละรายการ" ได้ที่ ตั้งค่า > ร้าน เครื่อง และระบบ > เรื่องที่ยังไม่มีคนยืนยัน'
test.each<[string, Parameters<typeof opened>, string]>([
  ['a drug', [{}], 'ร้านปิดการลดราคายาไว้'], ['a drug, and nobody knows of the shop', [{ drugItemDiscount: null }], 'ไม่ทราบว่าร้านเปิดให้ลดราคายาหรือไม่'],
  ['what has no kind', [{}, [like({ kind: null })]], 'ยังไม่แน่ว่าไม่ใช่ยา'], ['what waits for a pharmacist', [{}, [like({ kind: 'cosmetic', needsPharmacist: true })]], 'ยังไม่แน่ว่าไม่ใช่ยา'],
  ['what is named like a drug', [{}, [like({ kind: 'cosmetic', namedLikeDrug: true })]], 'ยังไม่แน่ว่าไม่ใช่ยา'],
])('POS-02/S87 %s has no discount until the shop opens it', async (_, [settings, products], why) => {
  const show = await mount(page({ set: opened(settings, products) }))
  await scan(codeOf(10))
  await open()
  expect([off(), dialog().includes(why), dialog().includes(closed)]).toEqual([undefined, true, true])
  await choose(newPrice(), '44.99')
  await use()
  expect([dialog().includes('ต่ำกว่าราคาปกติไม่ได้'), total()]).toEqual([true, '45.00'])
  await choose(newPrice(), '46')
  await use()
  expect(total()).toBe('46.00')
  await show(page({ set: opened({ drugItemDiscount: true, drugBulkPrice: true, drugBillDiscount: true }, products) }))
  await open()
  expect(!!off()).toBe(true)
  await choose(off(), '45')
  await use()
  expect([dialog().includes('ต้องน้อยกว่ายอดของบรรทัด'), total()]).toEqual([true, '46.00'])
  await choose(off(), '5')
  await use()
  expect(total()).toBe('40.00')
})
test.each([[true, 'นมผงทารกลดราคาไม่ได้'], [null, 'ไม่ทราบว่าเป็นนมผงทารกหรือไม่']])('POS-02/S87 formula for infants (%s) has none, whatever the shop opened', async (isInfantFormula, why) => {
  await mount(page({ set: opened({ drugItemDiscount: true }, [thing(10, 'Demo Powder (สมมติ)', { product: { ...goods[0]!.product, kind: 'food', isInfantFormula } })]) }))
  await scan(codeOf(10))
  await open()
  expect([off(), dialog().includes(why), dialog().includes('เจ้าของเปิด')]).toEqual([undefined, true, false])
  await choose(newPrice(), '40')
  await use()
  expect(total()).toBe('45.00')
})

test('POS-02/S88 what a change made of a price or discount is said, and one press takes it away', async () => {
  const show = await mount(page())
  await scan(`${codeOf(11)}`)
  await click(button('เพิ่ม Demo Many'))
  await give(newPrice, '90')
  await click(button('เพิ่ม Demo Many'))
  expect([total(), line().includes('แพงกว่าราคาปกติ 30.00')]).toEqual(['270.00', true])
  await click(button('ใช้ราคาปกติกับ Demo Many'))
  expect([total(), line().includes('แพงกว่า'), document.activeElement]).toEqual(['240.00', false, find('[role=combobox]')])
  // 90.00 off 1 for 100.00, which costs 80.00 when 2 more are scanned: they go on a line of their own.
  for (let n = 0; n < 2; n++) await click(button('ลด Demo Many'))
  await give(off, '90')
  expect(total()).toBe('10.00')
  for (let n = 0; n < 2; n++) await scan(codeOf(11))
  expect([total(), line().includes('ส่วนลดไม่น้อยกว่ายอดของบรรทัด 80.00 แก้ส่วนลดก่อน')]).toEqual(['ไม่ทราบ', true])
  await click(button('ตรวจก่อนรับเงิน'))
  expect(dialog()).toContain('คิดยอดไม่ได้: ส่วนลดของบรรทัดไม่น้อยกว่ายอดของบรรทัดDemo Many')
  expect(dialog()).not.toContain('อ่านราคาหรือข้อมูลของสินค้านี้ในเครื่องไม่ได้')
  await click(button('กลับไปแก้ตะกร้า'))
  await click(button('ใช้ราคาปกติกับ Demo Many'))
  expect(total()).toBe('240.00')
  // It became a drug while the bill was open.
  await give(newPrice, '70')
  await show(page({ set: { ...all, products: [{ ...priced[0]!, product: { ...priced[0]!.product, kind: 'drug', legalClass: 'general' } }] } }))
  expect([total(), line().includes('ลดราคาไม่ได้ เพราะร้านปิดการลดราคายาไว้')]).toEqual(['ไม่ทราบ', true])
  await click(button('ใช้ราคาปกติกับ Demo Many'))
  expect(total()).toBe('300.00')
})

test('POS-02/S89 what went with a change says what it was, and nothing wrong about the quantity', async () => {
  await mount(page())
  await scan(codeOf(1))
  await scan(codeOf(1))
  await give(off, '10')
  await act(async () => quantity().focus())
  await choose(quantity(), '3')
  await press('Enter')
  expect([total(), quantity().value]).toEqual(['135.00', '3'])
  expect(text()).toContain('ราคาหรือส่วนลดของบรรทัดDemo Alpha (สมมติ) 500 mg · เดิมลด 10.00 ทั้งบรรทัด')
  expect(text()).not.toContain('ยังเป็น')
  await give(newPrice, '40')
  await scan(codeOf(1, 2))
  // Into the line that has this unit already.
  await choose(find<HTMLSelectElement>('select'), '11')
  expect(total()).toBe('1,600.00')
  expect(text()).toContain('Demo Alpha (สมมติ) 500 mg · เดิมราคา 40.00 ต่อ 1 หน่วยเดิม')
  await give(newPrice, '300')
  await click(button('เอา Demo Alpha'))
  expect(text()).toContain('ออกแล้ว พร้อมที่แก้ไว้ (ราคา 300.00 ต่อ 1 กล่อง) ใส่ใหม่จะได้ราคาปกติ')
  await scan(codeOf(1, 2))
  expect(total()).toBe('400.00')
})

test('POS-02/S90 a scan over the dialog is no price, uses nothing, and is told there', async () => {
  await mount(page())
  await scan(codeOf(1))
  await open()
  const places = [[newPrice, '40'], [off, '5'], [percent, ''], [() => button('ใช้ราคานี้'), ''], [() => button('ไม่แก้'), '']] as const
  for (const [place, typed] of places) {
    if (typed) await choose(place() as HTMLInputElement, typed)
    await act(async () => place().focus())
    const [was, now] = [[newPrice().value, off().value], () => [newPrice().value, off().value]]
    await scan(codeOf(3))
    expect([now(), total(), quantity().value, dialog().includes('ยังไม่ได้ใส่สินค้าที่ยิง')], `${place}`).toEqual([was, '45.00', '1', true])
  }
  // What is in the other field stays too, also when it was there before the dialog.
  const both = () => [newPrice().value, off().value]
  for (const [from, typed, to] of [[newPrice, '40', off], [off, '5', newPrice]] as const) {
    await choose(from(), typed)
    await act(async () => to().focus())
    const was = both()
    expect(was).toContain(typed)
    await scan(codeOf(3))
    expect(both()).toEqual(was)
  }
  await use()
  await open()
  expect([document.activeElement, both()]).toEqual([newPrice(), ['', '5.00']])
  await scan(codeOf(3))
  expect([both(), total()]).toEqual([['', '5.00'], '40.00'])
  await choose(newPrice(), '45')
  await click(button('ไม่แก้'))
  await pass(20)
  await click(button('ใช้ราคาปกติกับ Demo Alpha'))
  await open()
  // A scanner that is as slow as a person, and a code of 8 digits, which could be an amount.
  for (const code of [codeOf(3), '90000001']) for (const place of [newPrice, off]) {
    await choose(place(), code)
    await act(async () => place().focus())
    await press('Enter')
    await pass(20)
    expect([dialog().includes('เหมือนเลข Barcode'), total()], code).toEqual([true, '45.00'])
  }
})

test('POS-02/S134 an amount off that cannot be shared is said as what it comes to, before and after, and one that can as before', async () => {
  await mount(page())
  for (let n = 0; n < 3; n++) await scan(codeOf(1))
  await open()
  await choose(off(), '20')
  expect(dialog()).toContain('ลดไป19.98ไม่ครบ 20.00เพราะหารไม่ลงตัว')
  await use()
  const words = 'ลดจริง 19.98 ทั้งบรรทัด ไม่ครบ 20.00 เพราะหารไม่ลงตัว'
  expect([total(), line().includes(words), text().split(words).length, text().includes('ลด 20.00')]).toEqual(['115.02', true, 3, false])
  await give(off, '30')
  expect([total(), line().includes('ลด 30.00 ทั้งบรรทัด'), text().includes('ลดจริง')]).toEqual(['105.00', true, false])
})
/** What the dialog says beside that one place. */
const around = () => { const copy = find('[role=dialog]').cloneNode(true) as HTMLElement; copy.querySelector('[data-slot=outcome]')!.replaceChildren(); return copy.textContent }
test.each([['a price', () => open(), newPrice], ['the discount of the bill', async () => { await click(button('ส่วนลดท้ายบิล')); await pass(20) }, () => field('ส่วนลด')]])('POS-02/S139 POS-02/S141 the dialog for %s says all that changes in one place that is there from the beginning, and what F4 said goes with it', async (_, opens, at) => {
  await mount(page({ onPay: async () => 'back' }))
  await scan(codeOf(1))
  const waits = 'ยังไม่ได้เปิดหน้ารับเงิน'
  for (const [typed, ends] of [['4', () => press('Escape')], ['5', () => press('Enter')]] as const) {
    await opens()
    const outcome = find('[data-slot=outcome]')
    const before = around()
    await choose(at(), 'x')
    const wrong = document.getElementById(at().getAttribute('aria-describedby')!.split(' ')[0]!)
    expect([outcome.contains(wrong), wrong!.textContent, around()]).toEqual([true, 'ใส่เป็นตัวเลข ทศนิยมไม่เกินสองตำแหน่ง', before])
    await choose(at(), typed)
    await press('F4')
    expect([outcome.textContent.includes(waits), outcome.textContent.includes('ลดไป'), around()]).toEqual([true, true, before])
    await ends()
    await pass(20)
    expect([dialog(), text().includes(waits)]).toEqual(['', false])
  }
})
