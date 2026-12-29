// @vitest-environment happy-dom
import { act, type ComponentProps } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { Cart } from '@/local/cart'
import { drugSet, made } from '@/local/drug-sample'
import { openBills } from '@/local/open-bill'
import type { ProductInShop } from '@/local/sale-data'
import { clock, codeOf, demoPin, drug, goods, lot, people, pharmacy, price, rightPin, setOf, shop, staffName, thing, withDrug } from '@/samples/sale'
import { ConfirmDialog } from '@/ui/confirm-dialog'
import { Sheet, SheetContent } from '@/ui/sheet'
import { choose, click, find, mount, pass, press, scan } from '@/ui/testing'
import { reasons, topics as gateNames } from './gate-words'
import { SalePage } from './sale-page'

// Every name, price and number is made up (samples/sale.tsx). 1 costs 45.00 for one.
// Time only goes on when a test says so, so what may not be pressed yet is not a question of how fast the machine is.
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
afterEach(() => { vi.useRealTimers() })

type Props = ComponentProps<typeof SalePage>
type OnPay = NonNullable<Props['onPay']>
const page = (more: Partial<Props> = {}) => <SalePage set={setOf()} shop={shop} person={people[0]!} clock={clock} billId="bill-1" staffName={staffName} {...more} />
const text = () => document.body.textContent
const panel = () => document.querySelector('[role=dialog]')?.textContent ?? ''
const button = (name: string) => [...document.querySelectorAll('button')].find((each) => each.textContent?.startsWith(name) || each.getAttribute('aria-label') === name)!
const wait = (ms = 300) => pass(ms)
const lines = () => [...document.querySelectorAll('ul[aria-label=ตะกร้า] > li')].map((li) => li.textContent)
const quantities = () => [...document.querySelectorAll<HTMLInputElement>('ul[aria-label=ตะกร้า] input')].map((each) => each.value)
const total = () => find('[aria-label=ต้องชำระ]').lastChild!.textContent
const search = () => find<HTMLInputElement>('[role=combobox]')
const look = async (typed: string) => { await choose(search(), typed); await wait(120); return find('[role=combobox]').closest('section')!.textContent }
const told = () => text().split('ยังไม่ได้ใส่สินค้าที่ยิง').length - 1
const twice = (it: HTMLElement) => act(async () => { it.click(); it.click() })

/** A page to pay on that stays open until the test says so. */
function paying() {
  const ends: ((how: 'sold' | 'back' | Error) => void)[] = []
  const onPay = vi.fn<OnPay>(() => new Promise((done, fail) => { ends.push((how) => (how instanceof Error ? fail(how) : done(how))) }))
  return { onPay, paid: () => onPay.mock.calls.map(([{ checked }]) => checked.checked.priced?.totalSatang), end: (how: 'sold' | 'back' | Error = 'back', at = -1) => act(async () => ends.at(at)!(how)) }
}
const midnight = Date.UTC(2026, 11, 24, 17)
/** A clock that the page does not hear of until it looks. */
function going() {
  let now = clock.now()
  return { clock: { now: () => now }, to: (at: number) => { now = { at, today: at < midnight ? '2026-12-24' : '2026-12-25' } } }
}
/** 1 costs 45.00, and 50.00 and then 55.00 from one and two hours after the clock of the tests. Its first lot is good until that night. */
const dearer = (first = 4_500) => setOf([thing(1, goods[0]!.tradeName, {}, [price(first), ...[5_000, 5_500].map((satang, i) => price(satang, { startsAt: clock.now().at + (i + 1) * 3_600_000 }))])], [lot(1, 1, { expiresOn: '2026-12-24' }), lot(2, 1)])

test('POS-01/S28 new data while a bill is open changes nothing unsaid', async () => {
  const { onPay, paid } = paying()
  const show = await mount(page({ onPay }))
  for (const id of [1, 8, 3]) await scan(codeOf(id))
  const { lots } = setOf()
  const changed = [thing(1, goods[0]!.tradeName, {}, [price(5_000)]), { ...goods[2]!, cannotSellBecause: ['suspended'] }, goods[7]!]
  await show(page({ onPay, set: setOf(changed, [lots[0]!, lot(8, 8, { sellable: 0 })]) }))
  expect([quantities(), total()]).toEqual([['1', '1', '1'], '140.00'])
  for (const [i, words] of ['ราคาปกติของบรรทัดเปลี่ยนจาก 45.00 เป็น 50.00', 'ของที่ขายได้น้อยลง', 'ระงับขาย'].entries()) expect(lines()[i]).toContain(words)
  expect(text()).toContain('ข้อมูลเปลี่ยนระหว่างขาย')
  await show(page({ onPay, set: setOf([goods[0]!]) }))
  expect(lines()[2]).toMatch(/Demo Gamma \(สมมติ\) 500 mg.*แผง.*ไม่มีในเครื่องแล้ว/)
  await click(button('ไปรับเงิน'))
  expect(panel()).toContain('Demo Gamma (สมมติ) 500 mg · แผง')
  expect(paid()).toEqual([])
})
test('POS-01/S28 what was short, then enough, and is short again has to be accepted again', async () => {
  const { onPay, paid } = paying()
  const withLeft = (sellable: number) => page({ onPay, set: setOf([goods[0]!], [lot(1, 1, { sellable })]) })
  const show = await mount(withLeft(5))
  await scan(codeOf(1))
  for (const times of [1, 2]) {
    await show(withLeft(0))
    await click(button('ไปรับเงิน'))
    expect(panel(), `${times}`).toContain('ของที่มีเดิม พอ · ตอนนี้ ขาด 1 แผง')
    await wait()
    await click(button('รับทราบ'))
    await press('Escape')
    await show(withLeft(5))
  }
  expect(paid()).toEqual([])
})

test('POS-01/S33 what can be paid goes on once, as it is at the press, and comes back with the bill', async () => {
  const [{ onPay, paid, end }, { clock: now, to }] = [paying(), going()]
  const show = await mount(page({ onPay, clock: now }))
  await scan(codeOf(1))
  to(clock.now().at + 60_000)
  await twice(button('ไปรับเงิน'))
  expect([paid(), panel()]).toEqual([[4_500], ''])
  const [{ around, checked }] = onPay.mock.calls[0]!
  expect([around.at, around.lots.map(({ id }) => id), checked.mayPay, checked.cart.id, checked.cart.lines.length]).toEqual([clock.now().at + 60_000, [1], true, 'bill-1', 1])
  await click(button('ไปรับเงิน'))
  expect(paid()).toHaveLength(1)
  await end()
  await scan(codeOf(1))
  await click(button('ไปรับเงิน'))
  await end(new Error('made up'))
  expect([paid(), quantities(), text().includes('เปิดหน้ารับเงินไม่สำเร็จ')]).toEqual([[4_500, 9_000], ['2'], true])
  await show(page({ onPay, clock: now, billId: 'bill-2' }))
  expect([quantities(), total()]).toEqual([[], '0.00'])
  await scan(codeOf(1))
  await click(button('ไปรับเงิน'))
  expect(onPay.mock.calls.at(-1)![0].checked.bill.id).toBe('bill-2')
})
test.each([['a price', 3_600_000, 'เดิม 45.00 · ตอนนี้ 50.00'], ['the lot', midnight - clock.now().at, '']])('POS-01/S33 %s that changed since the page looked opens the panel instead', async (_, later, words) => {
  const [{ onPay, paid }, { clock: now, to }] = [paying(), going()]
  await mount(page({ onPay, clock: now, set: words ? dearer() : { ...dearer(), products: [goods[0]!] } }))
  await scan(codeOf(1))
  to(clock.now().at + later)
  await click(button('ไปรับเงิน'))
  expect([paid(), panel().includes('ตรวจก่อนรับเงิน'), panel().includes(words)]).toEqual([[], true, true])
})
test('POS-01/S33 what cannot be paid opens the panel, and without a page to pay on the button only checks', async () => {
  const { onPay, paid } = paying()
  const show = await mount(page({ onPay, shop: pharmacy, set: withDrug() }))
  await scan(codeOf(10))
  await click(button('ไปรับเงิน'))
  expect([paid(), panel().includes('ไม่มีเภสัชกรลงเวร')]).toEqual([[], true])
  await press('Escape')
  await show(page({ billId: 'bill-2' }))
  await scan(codeOf(1))
  expect(button('ไปรับเงิน')).toBeUndefined()
  await click(button('ตรวจก่อนรับเงิน'))
  expect(panel()).toContain('จึงยังขายบิลนี้ไม่ได้')
})

/** What is told of the bill beside its amount, without the button. */
const foundLine = () => find('[aria-label="ผลตรวจของบิล"]')
const inPlace = new Set<string>()
test.each<[string, Partial<Props>, words: string, inPanel: string]>([
  ['nothing', {}, 'ไม่พบคำเตือนจากข้อมูลที่มี', ''],
  ['nobody knowing whether a round is open', { shop: { ...shop, isShiftOpen: null }, set: { ...setOf(), settings: { ...setOf().settings, needsShift: true } } }, 'ไม่พบคำเตือนจากข้อมูลที่มี', ''],
  ['that no round is open', { shop: { ...shop, isShiftOpen: false }, set: { ...setOf(), settings: { ...setOf().settings, needsShift: true } } }, 'เตือน 1', 'ยังไม่เปิดรอบขาย'],
  ['a lot without a day', { set: setOf([goods[0]!], [lot(1, 1, { expiresOn: null })]) }, 'เตือน 1', 'ไม่ทราบวันหมดอายุ'],
  ['a lot that is wrong', { set: setOf([goods[0]!], [lot(1, 1, { sellable: -1 })]) }, 'เตือน 1 · ตรวจไม่ได้ 1', 'ข้อมูลของ Lot ในเครื่องผิด'],
  ['what nobody could check of a supplement', { set: setOf([{ ...goods[0]!, product: { ...goods[0]!.product, kind: 'supplement', hasIngredient: true } }]) }, 'ตรวจไม่ได้ 1', reasons.no_drug_data![0]],
])('POS-01/S33 POS-02/S111 %s goes on with one press, and is told in a line that opens the panel', async (_, more, words, inPanel) => {
  const { onPay, paid, end } = paying()
  await mount(page({ onPay, ...more }))
  await scan(codeOf(1))
  expect(foundLine().textContent).toBe(inPanel ? `${words}ดู` : words)
  inPlace.add(foundLine().className)
  expect(inPlace.size, 'as high whatever it says').toBe(1)
  await twice(button('ไปรับเงิน'))
  // At the page to pay on nothing of the bill may change, nor be confirmed.
  if (inPanel) await click(foundLine().querySelector('button')!)
  expect([paid(), panel()]).toEqual([[4_500], ''])
  await end()
  if (!inPanel) return
  await click(foundLine().querySelector('button')!)
  expect([panel().includes(inPanel), panel().includes('ปลอดภัย'), find<HTMLDetailsElement>('details').open]).toEqual([true, false, true])
  await wait()
  await click(button('ไปรับเงิน 45.00'))
  expect(paid()).toEqual([4_500, 4_500])
})
test('POS-02/S111 a discount over the ceiling goes on with one press too', async () => {
  const { onPay, paid } = paying()
  await lockedWith(({ lines: [line] }) => ({ lines: [{ ...line!, given: { how: { price: 4_000 }, ...by } }] }), { onPay }, [codeOf(1)])
  expect(foundLine().textContent).toContain('เตือน 2')
  await click(button('ไปรับเงิน'))
  expect([paid(), panel()]).toEqual([[4_000], ''])
})
test('POS-02/S111 what stops the bill opens the panel, also a gate that has no rules yet', async () => {
  const { onPay, paid } = paying()
  const general = { ...drug, product: { ...drug.product, legalClass: 'general' as const } }
  const { data, ...its } = drugSet({ deviceId: 1 })
  const drugs = { ...its, data: { ...data!, ingredients: [made(788, { nameEn: 'Warfarin' })], products: [{ ...data!.products[0]!, id: 10, ingredientIds: [788] }] } }
  await mount(page({ onPay, set: { ...setOf([general], [lot(10, 10)]), drugs } }))
  await scan(codeOf(10))
  await click(button('ไปรับเงิน'))
  // Not folded: whoever sells has to see why it does not go on.
  const why = [...document.querySelectorAll('[role=dialog] section')].find((each) => each.textContent.includes('แต่โปรแกรมยังไม่มีที่ให้กด'))!
  expect([paid(), why.closest('details'), panel().includes(gateNames[24]!), panel().includes('ยังรับเงินไม่ได้')]).toEqual([[], null, true, true])
})
test('POS-02/S112 the panel says that something changed at the press, until somebody looks again', async () => {
  const [{ onPay, paid }, { clock: now, to }] = [paying(), going()]
  const words = 'เปลี่ยนตอนที่กดไปรับเงิน'
  await mount(page({ onPay, clock: now, set: { ...dearer(), products: [goods[0]!] } }))
  await scan(codeOf(1))
  to(midnight)
  await click(button('ไปรับเงิน'))
  expect([paid(), panel().includes(words)]).toEqual([[], true])
  await press('Escape')
  await click(button('ไปรับเงิน'))
  expect([paid(), panel()]).toEqual([[4_500], ''])
})

test('POS-02/S112 also when what changed is the price, which has to be accepted first', async () => {
  const [{ onPay, paid }, { clock: now, to }] = [paying(), going()]
  await mount(page({ onPay, clock: now, set: dearer() }))
  await scan(codeOf(1))
  to(clock.now().at + 3_600_000)
  await click(button('ไปรับเงิน'))
  expect(panel()).toMatch(/ยังรับเงินไม่ได้.*เปลี่ยนตอนที่กดไปรับเงิน.*ข้อมูลเปลี่ยน 1 ข้อ/)
  await wait()
  await click(button('รับทราบ'))
  expect([paid(), panel().includes('เปลี่ยนตอนที่กด')]).toEqual([[], false])
})

test('POS-01/S34 the panel checks again at its press, and what differs from the screen does not go on', async () => {
  const [{ onPay, paid }, { clock: now, to }] = [paying(), going()]
  await mount(page({ onPay, clock: now, set: dearer() }))
  await scan(codeOf(1))
  for (const [hours, was, is] of [[1, '50.00', '55.00'], [2, '55.00', '55.00']] as const) {
    to(clock.now().at + hours * 3_600_000)
    if (hours === 1) await click(button('ไปรับเงิน'))
    await wait()
    if (button('ดูผลใหม่')) await click(button('ดูผลใหม่'))
    await wait()
    await click(button('รับทราบ'))
    await wait()
    // Another price, and then another lot of the same amount.
    to(hours === 1 ? clock.now().at + 2 * 3_600_000 : midnight)
    await click(button(`ไปรับเงิน ${was}`))
    expect([paid(), panel().includes('ผลเปลี่ยนไปแล้ว')], was).toEqual([[], true])
    await click(button('ดูผลใหม่'))
    await wait()
    expect(panel()).toContain(is)
  }
  await twice(button('ไปรับเงิน 55.00'))
  expect([paid(), panel()]).toEqual([[5_500], ''])
})

test('POS-01/S35 a scan while anything is open over the page is not in the bill, presses nothing, and is told', async () => {
  const [pressed, closed] = [vi.fn(), vi.fn()]
  const { onPay, end } = paying()
  const show = await mount(page({ onPay }))
  await scan(codeOf(1))
  const over = async (places: (() => HTMLElement)[]) => {
    for (const place of places) {
      const before = told()
      const it = place()
      await act(async () => it.focus())
      await scan(codeOf(3))
      expect([quantities(), told(), document.activeElement === it]).toEqual([['1'], before + 1, true])
    }
  }
  await show(<>{page({ onPay })}<ConfirmDialog title="กล่องสมมติ" confirm="ยืนยัน" onConfirm={pressed} onCancel={closed}><input aria-label="ช่องสมมติ" defaultValue="12" /></ConfirmDialog></>)
  await over([() => find('[aria-label=ช่องสมมติ]'), () => button('ยืนยัน'), () => find('[role=dialog]')])
  expect(find<HTMLInputElement>('[aria-label=ช่องสมมติ]').value).toBe('12')
  await show(<>{page({ onPay })}<Sheet open><SheetContent aria-label="Menu"><button type="button" onClick={pressed}>ปิด Menu</button></SheetContent></Sheet></>)
  await over([() => button('ปิด Menu')])
  await show(page({ onPay }))
  await click(button('ไปรับเงิน'))
  await over([() => button('เพิ่ม Demo Alpha (สมมติ) 500 mg')])
  // A scanner that is as slow as a person, before the focus is in what was opened.
  await choose(search(), codeOf(3))
  await act(async () => { search().focus(); search().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) })
  expect([quantities(), search().value]).toEqual([['1'], ''])
  expect([pressed.mock.calls.length, closed.mock.calls.length]).toEqual([0, 0])
  await end()
  await scan(codeOf(3))
  expect(quantities()).toEqual(['1', '1'])
})

/** Sells something, locks the screen, changes the bill as nobody can on this page yet, and opens the page again. */
async function lockedWith(change: (cart: Cart) => Partial<Cart>, more: Partial<Props> = {}, codes = [codeOf(1), codeOf(1)]) {
  const bills = openBills()
  const show = await mount(page({ bills, ...more }))
  for (const code of codes) await scan(code)
  await show(null)
  const { cart, names } = bills.of(setOf()) as { cart: Cart; names: Map<number, string> }
  bills.keep(setOf(), { cart: { ...cart, ...change(cart) }, names })
  await show(page({ bills, ...more }))
  return { bills, show: (its: Partial<Props> | null) => show(its && page({ bills, ...more, ...its })) }
}
const by = { by: 1, okBy: 1 }

test('POS-01/S36 what somebody gave and that went with a change is told until it is closed', async () => {
  await lockedWith(({ lines: [line] }) => ({ lines: [{ ...line!, given: { how: { off: 100 }, ...by }, picked: [{ lotId: 1, quantity: 2 }], newLotExpiresOn: '2027-01-31' }], discount: { how: { satang: 100 }, ...by } }))
  await click(button('เพิ่ม Demo Alpha (สมมติ) 500 mg'))
  const title = 'ถูกล้างเพราะตะกร้าเปลี่ยน: Lot ที่เลือกไว้ · ราคาหรือส่วนลดของบรรทัด · วันหมดอายุบนกล่อง'
  expect(text()).toContain(`${title}Demo Alpha (สมมติ) 500 mg`)
  await click(button('ลด Demo Alpha (สมมติ) 500 mg'))
  await scan(codeOf(3))
  expect(text()).toContain('ถูกล้างเพราะตะกร้าเปลี่ยน: ส่วนลดท้ายบิล')
  await click(button(`ปิดข้อความ ${title}`))
  expect(text()).not.toContain('Lot ที่เลือกไว้')
})

test('POS-01/S37 a line says why it cannot be paid, and lots that are wrong are not called short', async () => {
  const unsure = { ...drug, cannotSellBecause: ['kind_unknown', 'not_confirmed'], product: { ...drug.product, kind: null, legalClass: null, needsPharmacist: true } }
  const show = await mount(page({ set: setOf([goods[0]!, unsure]) }))
  await scan(codeOf(10))
  await scan(codeOf(1))
  expect(lines()[0]).toContain('ยังรับเงินไม่ได้: ยังไม่ระบุว่าเป็นยาหรือสินค้าชนิดใด · รอเภสัชกรยืนยัน')
  expect(lines()[1]).not.toContain('ยังรับเงินไม่ได้')
  await show(page({ set: setOf([{ ...goods[0]!, cannotSellBecause: ['suspended'] }, unsure], [lot(1, 1, { sellable: -1 })]) }))
  expect(lines()[1]).toContain('ยังรับเงินไม่ได้: ระงับขายในสาขานี้')
  expect(lines()[1]).not.toMatch(/ของไม่พอ|ขาด/)
  await show(page({ set: setOf([goods[0]!, unsure], [lot(1, 1, { sellable: -1 }), lot(9, 10)]) }))
  expect(lines()[1]).toContain('ข้อมูล Lot ผิดไม่ทราบว่าของพอหรือไม่ · Lot เลขในระบบ 1')
  expect(lines()[1]).not.toMatch(/ของไม่พอ|ขาด|น้อยลง/)
  const found = await look('alpha')
  expect([found.includes('ขายได้ ไม่ทราบ'), /หมด(?!อายุ)/.test(found)]).toEqual([true, false])
})

test('POS-01/S38 the search says that a product is suspended, and what could not be read', async () => {
  const show = await mount(page())
  expect(await look('delta')).toContain('ขายไม่ได้: Demo Delta (สมมติ) 500 mg · ระงับขายในสาขานี้ · รอเภสัชกรยืนยัน')
  expect([text().includes('ไม่มี "delta"'), document.querySelectorAll('[role=option]').length]).toEqual([false, 0])
  expect(await look('delta 250 mg')).toContain('ขายไม่ได้: Demo Delta (สมมติ) 500 mg · ระงับขายในสาขานี้ · รอเภสัชกรยืนยัน · ไม่ใช่ผลตรง: ความแรงไม่เท่ากัน')
  for (const broken of [{ ...goods[2]!, product: null }, { ...goods[2]!, units: null }, null] as unknown as ProductInShop[]) {
    await show(page({ set: setOf([goods[0]!, broken]) }))
    expect(await look('gamma')).toContain('มีสินค้า 1 ตัวที่อ่านไม่ได้')
    await choose(search(), '')
    await scan(codeOf(3))
    expect(text()).toContain('มีสินค้า 1 ตัวที่อ่านไม่ได้ จึงไม่ทราบว่าร้านมีเลขนี้หรือไม่')
    expect(text()).not.toContain('ไม่มีเลขนี้ในสินค้าของร้าน')
    await click(document.querySelector<HTMLElement>('[aria-label^="ปิดข้อความ"]')!)
  }
  await scan(codeOf(1))
  expect(quantities()).toEqual(['1'])
})
test('POS-01/S38 a choice counts with the data of the press, and a long code is cut', async () => {
  const show = await mount(page())
  const choice = 'ใส่ 1 Demo Twin One (สมมติ)'
  await scan(codeOf(99))
  await show(page({ set: setOf(goods.map((each) => (each.id === 6 ? { ...each, cannotSellBecause: ['suspended'] } : each))) }))
  await click(button(choice))
  expect([quantities(), text().includes('ยังไม่ได้ใส่ Demo Twin One (สมมติ) 500 mg (แผง)ระงับขายในสาขานี้')]).toEqual([[], true])
  await show(page())
  await scan(codeOf(99))
  await show(page({ set: setOf(goods.slice(0, 5)) }))
  await click(button(choice))
  expect([quantities(), text().includes('ไม่ได้อยู่กับสินค้านี้แล้ว')]).toEqual([[], true])
  await scan('9'.repeat(300))
  expect(text()).toContain(`ไม่พบ Barcode ${'9'.repeat(40)}…`)
  expect(text()).not.toContain('9'.repeat(41))
})

test('POS-01/S39 a locked screen has no page, and whoever sold goes on with the bill', async () => {
  const bills = openBills()
  const show = await mount(page({ bills, shop: pharmacy, checkPin: demoPin }))
  await scan(codeOf(1))
  await scan('9'.repeat(8))
  await show(null)
  expect(text()).toBe('')
  await show(page({ bills, billId: 'bill-2' }))
  expect([quantities(), total(), text().includes('ไม่พบ Barcode')]).toEqual([['1'], '45.00', false])
  await click(button('เพิ่ม Demo Alpha (สมมติ) 500 mg'))
  expect([quantities(), (bills.of(setOf()) as { cart: Cart }).cart.id]).toEqual([['2'], 'bill-1'])
  await click(button('เอา Demo Alpha (สมมติ) 500 mg ออก'))
  expect(bills.of(setOf())).toBeNull()
})
test('POS-01/S39 somebody else has to take the bill over first, also what was given in it', async () => {
  const { onPay, paid } = paying()
  const { show } = await lockedWith(({ lines: [line] }) => ({ lines: [{ ...line!, given: { how: { price: 4_000 }, ...by } }] }), { onPay })
  await show(null)
  await show({ person: people[1]! })
  expect(text()).toContain('บิลนี้เป็นของ คนขายสมมติ')
  await scan(codeOf(3))
  await click(button('ไปรับเงิน'))
  expect([quantities(), paid(), panel().includes('รับช่วงบิลก่อน')]).toEqual([['2'], [], true])
  await press('Escape')
  await click(button('รับช่วงบิลนี้มาขายต่อ'))
  await scan(codeOf(3))
  expect([quantities(), text().includes('บิลนี้เป็นของ คนขายสมมติ')]).toEqual([['2', '1'], false])
  await click(button('ไปรับเงิน'))
  expect([paid(), panel().includes('คนขายสมมติ เป็นคนให้')]).toEqual([[], true])
})
test('POS-01/S39 a bill of another shop or device is not used, and one that cannot be read is told', async () => {
  const { bills, show } = await lockedWith(() => ({}))
  for (const other of [{ shopId: 2 }, { deviceId: 2 }]) {
    expect(bills.of({ ...setOf(), ...other })).toBeNull()
  }
  const onGone = vi.fn()
  await show(null)
  await show({ set: { ...setOf(), deviceId: 2 }, onGone })
  expect([quantities(), onGone.mock.calls]).toEqual([[], [[1]]])
  await show(null)
  await lockedWith(() => ({ nextKey: 0 }))
  expect([quantities(), text().includes('เปิดบิลที่ค้างไว้ไม่ได้')]).toEqual([[], true])
})
async function says() {
  await click(button('ตรวจก่อนรับเงิน'))
  return ['รอคนอนุญาต', 'ไม่มีเภสัชกรลงเวร'].map((words) => panel().includes(words))
}
async function givePin() {
  await wait(750)
  await click(button('ใส่ PIN ของ'))
  for (const key of '246810') await press(key)
  await wait()
  await press('Escape')
}
test('POS-01/S39 a PIN and being on duty do not outlast the lock, also for whoever gave them', async () => {
  const their = { shop: pharmacy, set: withDrug(), person: { ...people[0]!, id: 3 }, checkPin: rightPin }
  const asks = { ...pharmacy, asksPinAgain: true }
  // On duty by the data of the shop, or only by the PIN.
  for (const [onDuty, isOff] of [[[3], false], [[], true]] as const) {
    const bills = openBills()
    const show = await mount(page({ bills, ...their, shop: { ...asks, onDuty } }))
    await scan(codeOf(10))
    expect(await says()).toEqual([true, isOff])
    await givePin()
    expect(await says()).toEqual([false, false])
    await show(null)
    await show(page({ bills, ...their, shop: { ...asks, onDuty } }))
    expect(quantities()).toEqual(['1'])
    expect(await says()).toEqual([true, isOff])
    // POS-02/S107: whoever is on duty is not asked where the shop does not want it.
    await show(null)
    await show(page({ bills, ...their, shop: { ...pharmacy, onDuty } }))
    expect(await says()).toEqual([isOff, isOff])
    await show(null)
  }
  // What the owner allowed of a discount hangs on neither.
  const { show } = await lockedWith(({ lines: [line] }) => ({ lines: [{ ...line!, given: { how: { price: 4_000 }, ...by } }] }), { checkPin: their.checkPin, shop: { ...pharmacy, blocksOverCeiling: true } })
  expect(await says()).toEqual([true, false])
  await givePin()
  expect(await says()).toEqual([false, false])
  await show(null)
  await show({})
  expect(await says()).toEqual([true, false])
})

const atPay = 'ยังไม่ได้รับเงิน กลับมาขายต่อ'
/** A bill of 45.00 whose page went away while somebody paid. */
async function lockedAtPay() {
  const [bills, its] = [openBills(), paying()]
  const show = await mount(page({ bills, onPay: its.onPay }))
  await scan(codeOf(1))
  await click(button('ไปรับเงิน'))
  await show(null)
  return { ...its, bills, show: (billId: string | null) => show(billId && page({ bills, onPay: its.onPay, billId })) }
}
test('POS-01/S40 a bill that is at the payment is neither changed nor paid twice after a lock, and comes back when that ends', async () => {
  for (const how of ['back', new Error('made up')] as const) {
    const { paid, end, show, bills } = await lockedAtPay()
    await show('bill-2')
    await click(button('ไปรับเงิน'))
    await scan(codeOf(3))
    await click(button('เพิ่ม Demo Alpha (สมมติ) 500 mg'))
    expect([paid(), quantities(), text().includes(atPay)]).toEqual([[4_500], ['1'], true])
    await end(how)
    expect(text()).not.toContain(atPay)
    await click(button('เพิ่ม Demo Alpha (สมมติ) 500 mg'))
    await click(button('ไปรับเงิน'))
    expect([paid(), (bills.of(setOf()) as { cart: Cart }).cart.id]).toEqual([[4_500, 9_000], 'bill-1'])
    await end('sold')
    // There was another number already.
    expect([quantities(), bills.of(setOf()), text().includes('บิลนี้ขายแล้ว')]).toEqual([[], null, false])
    await show(null)
  }
})
test('POS-01/S40 a bill that was sold while the screen was locked does not come back, nor under its old number', async () => {
  const { paid, end, show, bills } = await lockedAtPay()
  await end('sold')
  expect(bills.of(setOf())).toBeNull()
  await show('bill-1')
  await scan(codeOf(1))
  expect([quantities(), text().includes('บิลนี้ขายแล้ว')]).toEqual([[], true])
  await show('bill-2')
  await scan(codeOf(1))
  await click(button('ไปรับเงิน'))
  expect([quantities(), paid()]).toEqual([['1'], [4_500, 4_500]])
})
test('POS-01/S40 a payment that never says how it ended does not keep the bill, unless it was sold after all', async () => {
  for (const how of ['back', 'sold'] as const) {
    const { paid, end, show } = await lockedAtPay()
    await show('bill-1')
    await click(button(atPay))
    await click(button('ไปรับเงิน'))
    expect(paid()).toHaveLength(2)
    // The first one is not the one that somebody waits for now.
    await end(how, 0)
    expect([quantities(), text().includes(atPay), text().includes('บิลนี้ขายแล้ว')]).toEqual(how === 'back' ? [['1'], true, false] : [[], false, true])
    await show(null)
  }
})

const takeOver = 'รับช่วงบิลนี้มาขายต่อ'
/** A bill that the helper began, and somebody else at the device who pressed to pay. */
async function ofAnother(change: Parameters<typeof lockedWith>[0], person: number, looks = 750) {
  const { onPay, paid } = paying()
  const { show } = await lockedWith(change, { onPay }, [codeOf(1)])
  await show(null)
  await show({ person: people[person]! })
  await click(button('ไปรับเงิน'))
  await wait(looks)
  const its = [...document.querySelectorAll<HTMLElement>('[role=dialog] button')].find((each) => each.textContent === takeOver)!
  return { paid, its }
}
/** With the keyboard, as somebody would who has no mouse. */
async function tabTo(its: () => HTMLElement) {
  for (let i = 0; document.activeElement !== its(); i++) { if (i > 20) throw new Error('Tab does not get there'); await press('Tab') }
}
test.each([1, 2])('POS-02/S135 person %i takes the bill over in the panel with the keyboard, and pays from there', async (person) => {
  const { paid, its } = await ofAnother(() => ({}), person)
  await tabTo(() => its)
  await press('Enter')
  await wait(750)
  expect([text().includes('บิลนี้เป็นของ'), panel().includes(takeOver), panel().includes('ไม่พบคำเตือนจากข้อมูลที่มี')]).toEqual([false, false, true])
  await tabTo(() => button('ไปรับเงิน 45.00'))
  await press('Enter')
  expect(paid()).toEqual([4_500])
})
test('POS-02/S135 nobody takes the bill over in the first moment, before they can have read whose it is', async () => {
  const { its } = await ofAnother(() => ({}), 1, 600)
  await click(its)
  expect([its.getAttribute('aria-disabled'), text().includes('บิลนี้เป็นของ คนขายสมมติ')]).toEqual(['true', true])
  await wait(150)
  await click(its)
  expect(text()).not.toContain('บิลนี้เป็นของ')
})
test('POS-02/S135 what the one before gave has to be accepted after it', async () => {
  const { paid, its } = await ofAnother(({ lines: [line] }) => ({ lines: [{ ...line!, given: { how: { price: 4_000 }, ...by } }] }), 1)
  await click(its)
  await wait(750)
  expect([panel().includes('คนขายสมมติ เป็นคนให้'), button('ไปรับเงิน 40.00'), paid()]).toEqual([true, undefined, []])
  await click(button('รับทราบ 1 ข้อที่เปลี่ยน'))
  await wait(750)
  await click(button('ไปรับเงิน 40.00'))
  expect(paid()).toEqual([4_000])
})
test('POS-02/S136 a scanner, a slow one too, and an Enter that is held down do not take the bill over', async () => {
  const { its } = await ofAnother(() => ({}), 1)
  await act(async () => its.focus())
  await press('Enter', { repeat: true })
  await scan(codeOf(1))
  await press('Enter', { after: 60 }) // the second Enter of a scanner that sends two
  for (const key of codeOf(1)) await press(key, { after: 80 })
  await press('Enter', { after: 80 })
  expect([document.activeElement, text().includes('บิลนี้เป็นของ คนขายสมมติ')]).toEqual([its, true])
})

/** The titles of what is told of the bill. */
const toldNow = () => [...document.querySelectorAll('[aria-label^="ปิดข้อความ "]')].map((each) => each.getAttribute('aria-label')!.slice(11))
test('POS-02/S139 why nothing can be paid goes as soon as that is over or something else, and that the page did not open with the next press', async () => {
  const { onPay, end } = paying()
  const its = { onPay, set: setOf([goods[0]!], [lot(1, 1, { expiresOn: null })]) }
  const show = await mount(page({ ...its, whyNoPay: 'เหตุสมมติ ก' }))
  await scan(codeOf(1))
  const stopped = async () => { await click(foundLine().querySelector('button')!); await wait(750); await click(button('ไปรับเงิน 45.00')) }
  for (const next of ['เหตุสมมติ ข', undefined]) {
    await stopped()
    await stopped()
    expect(toldNow()).toEqual(['ยังรับเงินไม่ได้'])
    await show(page({ ...its, whyNoPay: next }))
    expect(toldNow()).toEqual([])
  }
  await click(button('ไปรับเงิน'))
  await end(new Error('made up'))
  expect(toldNow()).toEqual(['เปิดหน้ารับเงินไม่สำเร็จ'])
  await click(button('ไปรับเงิน'))
  expect(toldNow()).toEqual([])
})
const [typing, failed] = ['ยังไม่ได้เปิดหน้ารับเงิน เพราะยังไม่ได้ใช้ค่าในกล่องนี้', 'เปิดหน้ารับเงินไม่สำเร็จ']
/** F4 while something that is not of this page is open and has a choice in it, as the menu of the account. */
async function payInMenu() {
  const menu = Object.assign(document.createElement('div'), { innerHTML: '<div role="dialog"><input></div>' })
  document.body.append(menu)
  await press('F4')
  menu.remove()
  expect(toldNow()[0]).toBe(typing)
}
test('POS-02/S139 what the last press to pay said goes with the next one, also when the panel comes, and not to the next bill', async () => {
  const { onPay, end, paid } = paying()
  const its = { onPay, set: setOf([goods[0]!], [lot(1, 1)]) }
  const show = await mount(page(its))
  await scan(codeOf(1))
  await payInMenu()
  // In the dialog of a price it is said again, and not only behind it.
  await click(find('[data-does=price]'))
  await wait(20)
  await press('F4')
  expect([find('[data-slot=outcome]').textContent.includes(typing), toldNow()]).toEqual([true, [typing]])
  await press('Escape')
  await wait(20)
  await payInMenu()
  await press('F4')
  expect([paid().length, toldNow()]).toEqual([1, []])
  await end(new Error('made up'))
  await payInMenu()
  expect(toldNow()).toEqual([typing, failed])
  // Now there is something to see first.
  await show(page({ ...its, set: setOf([goods[0]!], [lot(1, 1, { sellable: 0 })]) }))
  await press('F4')
  expect([panel().includes('ตรวจก่อนรับเงิน'), toldNow()]).toEqual([true, []])
  await press('Escape')
  await wait(20)
  await payInMenu()
  await show(page({ ...its, billId: 'bill-2' }))
  expect(toldNow()).toEqual([])
})
