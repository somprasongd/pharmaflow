// @vitest-environment happy-dom
import { act, type ComponentProps } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { setAnswer } from '@/local/cart'
import { drugSet, made } from '@/local/drug-sample'
import { openBills } from '@/local/open-bill'
import { clock, codeOf, goods, lot, people, pharmacy, setOf, staffName, thing } from '@/samples/sale'
import { choose, click, mount, pass, press, scan } from '@/ui/testing'
import { SalePage } from './sale-page'
import type { Sale } from './use-sale'

// Whoever sells says that what is in hand has not expired. The page has no place for answers yet, so they go in by what it would use.
let sale: Sale
vi.mock(import('./bill-discount'), async (load) => ({ ...await load(), BillDiscountRow: (its) => { sale = its.sale; return <></> } }))
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
afterEach(() => { vi.useRealTimers() })

// All of it is made up. 21 and 22 are supplements, 21 with an ingredient, 23 has a kind that nobody gave, and 1 is there.
const its = (id: number, more: object) => thing(id, `Demo Hand ${id} (สมมติ)`, { product: { ...goods[0]!.product, ...more } })
const products = [goods[0]!, its(21, { kind: 'supplement', hasIngredient: true }), its(22, { kind: 'supplement' as const, hasIngredient: null }), its(23, { kind: null })]
const expired = [lot(1, 1), lot(211, 21, { expiresOn: '2020-01-31' }), lot(221, 22, { expiresOn: '2020-02-29' }), lot(231, 23)]
const drugs = drugSet({ deviceId: 1, data: { ...drugSet().data!, allergyTopics: [], ingredients: [made(1)], products: [{ id: 21, ingredientsKnown: 'complete', ingredientIds: [1], area: 'systemic', isChecked: true }] } })
const setWith = (lots = expired) => ({ ...setOf(products, lots), drugs: { ...drugs, data: drugs.data! } })

type Props = ComponentProps<typeof SalePage>
const button = (name: string) => [...document.querySelectorAll('button')].find((each) => each.textContent?.startsWith(name))
const panel = () => document.querySelector('[role=dialog]')?.textContent ?? ''
const [pay, inDate] = ['ไปรับเงิน', 'ของในมือยังไม่หมดอายุ']
async function selling(ids: number[], first: Partial<Props> = {}) {
  const [onPay, bills] = [vi.fn<NonNullable<Props['onPay']>>(async () => 'back'), openBills()]
  const page = (more: Partial<Props> = {}) => <SalePage set={setWith()} shop={pharmacy} person={people[0]!} clock={clock} billId="bill-1" staffName={staffName} onPay={onPay} bills={bills} {...first} {...more} />
  const show = await mount(page())
  for (const id of ids) await scan(codeOf(id))
  return { onPay, show: (more?: Partial<Props>) => show(page(more)), close: () => show(null), open: async () => { await click(button(pay) ?? button('ตรวจก่อน')!); await pass(750) } }
}

test('POS-02/S120 two presses from the cart to the payment, and none more when the bill comes back', async () => {
  const { onPay, open } = await selling([21, 22, 22, 1])
  await open()
  expect(panel()).toMatch(/รับเงินได้เมื่อยืนยันของในมือ.*ดูวันหมดอายุบนกล่องที่หยิบ แล้วกดยืนยันในแผงนี้.*ขายแล้ว:Demo Hand 21 \(สมมติ\)[^:]* 1 แผงDemo Hand 22 \(สมมติ\)[^:]* 2 แผง/)
  expect([panel().includes('ใส่ในตะกร้า'), panel().split(`${inDate} และรับเงิน 180.00`).length, button(pay)?.closest('[role=dialog]') ?? null, onPay.mock.calls.length]).toEqual([false, 2, null, 0])
  await click(button(`${inDate} และรับเงิน`)!)
  expect([panel(), onPay.mock.calls.length, onPay.mock.calls[0]![0].checked.mayPay, onPay.mock.calls[0]![0].checked.bill.inDate]).toMatchObject(['', 1, true, { by: 1, on: '2026-12-24', items: [{ productId: 21, quantity: 1 }, { productId: 22, quantity: 2 }] }])
  await click(button(pay)!)
  expect([panel(), onPay.mock.calls.length]).toEqual(['', 2])
})
test('POS-02/S120 with a warning to take note of, the same button says that too', async () => {
  const { onPay, open } = await selling([21])
  await act(async () => { sale.run('', (cart, around) => setAnswer(cart, around, 'medicines', { is: 'yes', these: [{ ingredientId: 1 }] })) })
  await open()
  await click(button(`${inDate} รับทราบ และรับเงิน`)!)
  await click(button(pay)!)
  expect([panel(), onPay.mock.calls.length]).toEqual(['', 2])
})
test('POS-02/S119 POS-02/S120 while something else stops the bill, or without a page to pay on, it says that alone and leaves the rest', async () => {
  const { onPay, open, show, close } = await selling([21, 22, 23])
  await open()
  expect([panel().includes('และรับเงิน'), panel().includes('ยังรับเงินไม่ได้')]).toEqual([false, true])
  await click(button(inDate)!)
  expect([button(inDate), panel().includes('มี Lot หมดอายุ'), panel().includes('สินค้ายังไม่ระบุประเภท'), panel().includes('ผลเปลี่ยนไปแล้ว'), onPay.mock.calls.length]).toEqual([undefined, false, true, false, 0])
  await show({ person: people[1]! })
  expect(button(inDate)).toBeUndefined()
  await close()
  const alone = await selling([22], { onPay: undefined })
  await alone.open()
  await click(button(inDate)!)
  expect([button(inDate), panel().includes('รับเงินได้')]).toEqual([undefined, true])
})
test('POS-02/S121 with a lot that is held and has no known number there is no button for that product, and the way on is one that there is', async () => {
  const held = lot(222, 22, { lotNo: null, sellable: 0, quarantined: 3 })
  const { open, show } = await selling([22, 21], { set: setWith([...expired, held]) })
  await open()
  const way = 'ยืนยันไม่ได้ เพราะกล่องในมืออาจเป็น Lot ที่กักไว้ และระบบไม่ทราบเลข Lot นั้นให้เทียบ ให้คนที่มีสิทธิ์รับเข้าดูเลขบนกล่องที่กัก แล้วใส่ที่ปุ่ม “แก้ Lot” ในหน้า “Lot และวันหมดอายุ” ถ้ารอไม่ได้ ลดจำนวนให้ไม่เกินที่ขายได้ในระบบ หรือเอาสินค้านี้ออกจากบิล'
  // Both have a lot that expired, and only one of them can be said.
  expect(panel()).toMatch(new RegExp(`มี Lot หมดอายุDemo Hand 21[^:]*: ดูวันหมดอายุบนกล่อง.*มี Lot หมดอายุDemo Hand 22[^:]*: ${way}.*มี Lot ที่กักไว้Demo Hand 22[^:]*: ${way}`))
  expect([panel().includes('และรับเงิน'), panel().includes('ใส่ในตะกร้า'), /ขายแล้ว:(Demo Hand \d+)/.exec(panel())?.[1], panel().match(/แล้ว:[^:]*Demo Hand 22/)]).toEqual([false, false, 'Demo Hand 21', null])
  await click(button(inDate)!)
  expect([button(inDate), panel().split(way).length]).toEqual([undefined, 3])
  await show({ set: setWith() })
  await click(button('ดูผลใหม่')!)
  await pass(750)
  expect(button(`${inDate} และรับเงิน`)).toBeDefined()
})
const with222 = (more: object = {}) => ({ set: setWith([...expired, lot(222, 22, { sellable: 0, quarantined: 3, expiresOn: '2099-08-31', ...more }), lot(223, 22, { sellable: 0, toDestroy: 1, expiresOn: null })]) })
test('POS-02/S121 POS-02/S178 what is held is named by the number on the box, and the same press says that it is not that one', async () => {
  const { onPay, open, show } = await selling([22, 21], with222())
  await open()
  const words = `${inDate} ไม่ใช่ Lot ที่ห้ามขาย และรับเงิน`
  expect(panel()).toMatch(/อย่าขายDemo Hand 22[^:]* · Lot DEMO-222 · หมดอายุ 31 ส\.ค\. 2642Demo Hand 22[^:]* · Lot DEMO-223 · หมดอายุ ไม่ทราบกั้น.*มี Lot ที่กักไว้Demo Hand 22[^:]*: เทียบเลข Lot บนกล่อง/)
  // Another number than the one that was read.
  await show(with222({ lotNo: 'DEMO-999' }))
  await click(button(words)!)
  expect([onPay.mock.calls.length, panel().includes('ผลเปลี่ยนไปแล้ว'), sale.cart.inDate]).toEqual([0, true, null])
  await click(button('ดูผลใหม่')!)
  await pass(750)
  expect(panel()).toContain('Lot DEMO-999')
  await click(button(words)!)
  expect([onPay.mock.calls.length, sale.cart.inDate?.items]).toMatchObject([1, [{ productId: 22, quantity: 1, held: [{ lotId: 222, quantity: 3 }, { lotId: 223, quantity: 1 }] }, { productId: 21, quantity: 1, held: [] }]])
})
test('POS-02/S186 of a lot that is held in part, only what is beyond what may be sold must not be of that number, and it can be said', async () => {
  const held = { set: setWith([...expired, lot(222, 22, { sellable: 1, quarantined: 3 }), lot(223, 22, { sellable: 0, quarantined: 1 })]) }
  const { onPay, open } = await selling([22, 22], held)
  await open()
  expect(panel()).toMatch(/Lot เหล่านี้ อย่าขายDemo Hand 22[^:]* · Lot DEMO-223 · หมดอายุ 31 ม\.ค\. 2642กั้น: Lot เหล่านี้ขายได้ไม่เกินจำนวนในระบบ ชิ้นที่เกินต้องไม่ใช่เลขนี้Demo Hand 22[^:]* · Lot DEMO-222 · หมดอายุ 31 ม\.ค\. 2642 · ในระบบขายได้ 1 แผง/)
  await click(button(`${inDate} และไม่มีชิ้นที่ห้ามขาย และรับเงิน`)!)
  expect(onPay).toHaveBeenCalledOnce()
})
test('POS-02/S121 whoever does not sell the bill is told of no button that is not there', async () => {
  const { open, show } = await selling([22, 21], with222())
  await show({ ...with222(), person: people[1]! })
  await open()
  expect([panel().includes('กดยืนยันในแผงนี้'), panel().split('ให้คนขายของบิลนี้ดูกล่องที่หยิบ').length - 1, button(inDate)]).toEqual([false, 2, undefined])
})
test('POS-02/S180 a day on the box alone does not sell a product with a lot that is held: one press says that the numbers were compared, and the day stays', async () => {
  const giveDay = async () => {
    await click(document.querySelector<HTMLElement>('[data-does=lot]')!)
    await choose(document.querySelector<HTMLInputElement>('[role=dialog] input[type=date]')!, '2028-01-31')
    await click(button('ใช้ตามนี้')!)
    await pass(20)
  }
  const { onPay, open, show, close } = await selling([22], with222())
  await giveDay()
  await open()
  expect([onPay.mock.calls.length, panel().includes('มี Lot ที่กักไว้'), panel().includes('มี Lot หมดอายุ')]).toEqual([0, true, false])
  await click(button(`${inDate} ไม่ใช่ Lot ที่ห้ามขาย และรับเงิน`)!)
  const [{ checked }] = onPay.mock.calls[0]!
  expect([onPay.mock.calls.length, checked.bill.lines[0]!.newLotExpiresOn, checked.bill.inDate?.items[0]!.held.length]).toEqual([1, '2028-01-31', 2])
  // Its number is not known: nobody can compare it, and the day is still no way around that.
  await show(with222({ lotNo: null, quarantined: 4 }))
  await open()
  expect([onPay.mock.calls.length, button(inDate), panel().includes('ไม่ทราบเลข Lot นั้นให้เทียบ')]).toEqual([1, undefined, true])
  await close()
  // Nothing is held, or there is enough: not one press more.
  for (const lots of [expired, [...expired, lot(222, 22, { sellable: 1, quarantined: 3 })]]) {
    const other = await selling([22], { set: setWith(lots) })
    await giveDay()
    await click(button(pay)!)
    expect([panel(), other.onPay.mock.calls.length]).toEqual(['', 1])
    await other.close()
  }
})
test('POS-02/S122 what is not as the panel showed it is not said and not paid, also when the page has not drawn it yet', async () => {
  let now = clock.now()
  const { onPay, open, show } = await selling([22, 1], { clock: { now: () => now } })
  await open()
  // Another lot of it was held while the panel was open.
  await show({ set: setWith([...expired, lot(222, 22, { sellable: 0, quarantined: 1 })]) })
  await click(button(inDate)!)
  expect([onPay.mock.calls.length, panel().includes('ผลเปลี่ยนไปแล้ว')]).toEqual([0, true])
  await show()
  // What the last lot of 1 is by the clock of the press: over.
  now = { ...now, today: '2099-02-01' }
  await click(button(inDate)!)
  expect([onPay.mock.calls.length, panel().includes('ยังไม่ได้ยืนยันของในมือ เพราะผลเปลี่ยนไปแล้ว'), sale.cart.inDate]).toEqual([0, true, null])
})
test('POS-02/S119 a scan or a second press right after the panel came says nothing', async () => {
  const { onPay } = await selling([22])
  await click(button(pay)!)
  await click(button(inDate)!)
  await pass(750)
  button(inDate)!.focus()
  await scan(codeOf(1))
  expect([onPay.mock.calls.length, panel().includes(inDate), sale.cart.inDate]).toEqual([0, true, null])
  await press('Enter', { after: 600 })
  expect(onPay).toHaveBeenCalledOnce()
})
