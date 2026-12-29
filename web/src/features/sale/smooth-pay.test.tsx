// @vitest-environment happy-dom
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { act, type ComponentProps } from 'react'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import { toApprove } from '@/local/approve'
import { openBills } from '@/local/open-bill'
import { setAnswer, setNames, setPrice } from '@/local/cart'
import { drugSet, made } from '@/local/drug-sample'
import { saleStore, type Asked } from '@/local/sale-store'
import { openStore } from '@/local/store'
import { clock, codeOf, goods, lot, madeUp, people, pharmacy, rightPin, setOf, staffName, thing } from '@/samples/sale'
import { choose, click, find, mount, pass, press, scan, until } from '@/ui/testing'
import { lostWords } from './gate-pin'
import { SalePage } from './sale-page'
import { broughtBack } from './till-words'
import type { Sale } from './use-sale'

// The way to the payment when a bill has warnings that somebody has to take note of. The rules give them for drugs alone.
// The page has no place for names and answers yet, so they go in by what the page itself would use.
let sale: Sale
vi.mock(import('./bill-discount'), async (load) => ({ ...await load(), BillDiscountRow: (its) => { sale = its.sale; return <></> } }))
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
afterEach(() => { vi.useRealTimers() })

// All of it is made up. 21, 22 and 25 have ingredient 1, 23 and 24 have ingredient 2, and 1 is no drug. So are 31 and 32, with ingredient 1.
const inThem: [id: number, ingredient: number][] = [[21, 1], [22, 1], [23, 2], [24, 2], [25, 1], [31, 1], [32, 1]]
const drugs = inThem.map(([id]) => thing(id, `Demo Drug ${id} (สมมติ)`, { product: { ...goods[0]!.product, ...(id > 30 ? { kind: 'supplement' } : { kind: 'drug', legalClass: 'general' }), hasIngredient: true } }))
const known = (isChecked = true) => drugSet({ deviceId: 1, data: {
  ...drugSet().data!, allergyTopics: [], ingredients: [made(1), made(2)],
  products: [{ id: 1, ingredientsKnown: 'none', ingredientIds: [], area: null, isChecked: true }, ...inThem.map(([id, one]) => ({ id, ingredientsKnown: 'complete' as const, ingredientIds: [one], area: 'systemic', isChecked }))],
} })
const setWith = (isChecked?: boolean) => { const { data, ...its } = known(isChecked); return { ...setOf([goods[0]!, ...drugs], [1, ...inThem.map(([id]) => id)].map((id) => lot(id, id))), drugs: { ...its, data: data! } } }

type Props = ComponentProps<typeof SalePage>
const button = (name: string) => [...document.querySelectorAll('button')].find((each) => each.textContent?.startsWith(name) || each.getAttribute('aria-label')?.startsWith(name))!
const panel = () => document.querySelector('[role=dialog]')?.textContent ?? ''
/** Those that are marked as new, by the ingredient that they are about. */
const news = () => [...document.querySelectorAll('[role=dialog] section p')].filter((p) => p.textContent === 'ข้อใหม่ ยังไม่ได้รับทราบ').map((p) => /ตัวยา: (Sample \d)/.exec(p.parentElement!.textContent)?.[1])
const [pay, noted] = ['ไปรับเงิน', 'รับทราบและรับเงิน']

/** The page to pay on is not there: it ends at once, and nothing was sold. */
async function selling(...ids: number[]) {
  const [onPay, bills] = [vi.fn<NonNullable<Props['onPay']>>(async () => 'back'), openBills()]
  const page = (more: Partial<Props> = {}) => <SalePage set={setWith()} shop={pharmacy} person={people[0]!} clock={clock} billId="bill-1" staffName={staffName} onPay={onPay} bills={bills} {...more} />
  const show = await mount(page())
  for (const id of ids) await scan(codeOf(id))
  return {
    bills, onPay, show: (more?: Partial<Props>) => show(page(more)), lock: () => show(null),
    /** Presses to pay, and says whether the panel came in between. */
    async asks() { const before = onPay.mock.calls.length; await click(button(pay)); return onPay.mock.calls.length === before && panel().includes(noted) },
    async note() { await pass(750); await click(button(noted)); expect(panel()).toBe('') },
  }
}
const out = (id: number) => click(button(`เอา Demo Drug ${id}`))
const named = (receiver: string | null, isForAnother: boolean | null = null) => act(async () => { sale.run('', (cart, around) => setNames(cart, around, { receiver, buyer: null, isForAnother })) })
const answered = (is: 'none' | 'unknown') => act(async () => { sale.run('', (cart, around) => setAnswer(cart, around, 'conditions', { is })) })
const outside = () => act(async () => { for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) find('[data-slot=dialog-overlay]').dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true })) })

test('POS-08/S9 POS-08/S16 what was approved and noted counts for no other bill, also with the same in it, nor when the bill comes back, and what was answered outlasts the lock', async () => {
  vi.stubGlobal('indexedDB', new IDBFactory())
  onTestFinished(() => { vi.unstubAllGlobals() })
  const store = saleStore(openStore())
  await store.take({ ...setWith(), productCount: 8, lotCount: 8 }, (await store.asking()) as Asked)
  const { bills, asks, note, lock, show } = await selling()
  await act(() => bills.bringBack(setWith(), broughtBack))
  // The same name and answers too: with others the rules alone would drop what was approved and noted.
  const fill = async () => {
    for (const id of [1, 21, 22]) await scan(codeOf(id))
    await act(async () => { sale.run('', (cart, around) => setPrice(cart, around, cart.lines[0]!.key, { price: 1_000 })) })
    await named('ผู้รับยาสมมติ')
    await answered('none')
  }
  const approve = async () => { await act(async () => { expect(sale.approve(2, sale.result, '', madeUp(toApprove(sale.cart, sale.around, 2, sale.result, sale.approvals))).refused).toBeNull() }); return asks() }
  const swap = async () => {
    const before = sale.cart.id
    await click(button('ที่พัก'))
    await click(button('เรียกกลับ'))
    await until(async () => { await act(async () => {}); expect(sale.cart.id).not.toBe(before) })
    expect([sale.approvals, sale.lost, sale.cart.answers.conditions, sale.cart.receiver]).toEqual([[], { drugs: null, discount: null }, { is: 'none' }, 'ผู้รับยาสมมติ'])
  }
  await fill()
  await click(button('พักบิล'))
  await until(async () => { await act(async () => {}); expect(bills.waiting()).toHaveLength(1) })
  await fill()
  await approve()
  await note()
  expect([sale.approvals.length, await asks()]).toEqual([1, false])
  await swap()
  expect(await approve()).toBe(true)
  await press('Escape')
  await lock()
  await show()
  expect([sale.cart.receiver, sale.cart.answers.conditions]).toEqual(['ผู้รับยาสมมติ', { is: 'none' }])
  await swap()
  expect(await approve()).toBe(true)
})
test('POS-02/S113 a warning comes once with one button, and what asks for no press is folded in one line', async () => {
  const { asks, note, onPay } = await selling(21, 22)
  expect(await asks()).toBe(true)
  const [fold] = document.querySelectorAll('details')
  expect([fold!.open, fold!.querySelector('summary')!.textContent, fold!.textContent.includes('ซักประวัติยังไม่ครบ'), fold!.textContent.includes('Sample 1')]).toEqual([false, 'ตรวจได้บางเรื่อง 2 จาก 2 ยา · พบคำเตือน · ยังไม่ได้ตรวจ 2 เรื่อง · ควรถาม 7 ข้อ', true, false])
  expect([panel().includes('สินค้าคนละตัวในบิลมีตัวยาเดียวกัน'), panel().match(/รับทราบและรับเงิน/g)?.length, button(`${pay} `), panel().includes('ปลอดภัย')]).toEqual([true, 1, undefined, false])
  await note()
  expect(onPay).toHaveBeenCalledOnce()
})

test('POS-02/S114 what was noted is not asked again when the bill comes back, with something else in it, or with less', async () => {
  const { asks, note, onPay } = await selling(21, 22, 25, 23, 24)
  expect([await asks(), news()]).toEqual([true, []])
  await note()
  for (const change of [async () => {}, () => scan(codeOf(1)), () => click(button('เพิ่ม Demo Drug 21')), () => out(25), () => out(23), () => out(24)]) {
    await change()
    expect(await asks()).toBe(false)
  }
  expect(onPay).toHaveBeenCalledTimes(7)
})
test('POS-02/S114 a new warning is asked and marked, also in the place of another one, of one more product, or with other words', async () => {
  const { asks, note, show } = await selling(21, 22)
  await asks()
  await note()
  // One goes and another one comes: there is still one.
  await out(22)
  for (const id of [23, 24]) await scan(codeOf(id))
  expect([await asks(), news()]).toEqual([true, []])
  await note()
  // The first one is here again, and was noted with the same two.
  await scan(codeOf(22))
  expect(await asks()).toBe(false)
  await scan(codeOf(25))
  expect([await asks(), news(), panel().match(/สินค้าคนละตัวในบิล/g)?.length]).toEqual([true, ['Sample 1'], 2])
  await note()
  await show({ set: setWith(false) })
  expect([await asks(), news()]).toEqual([true, []])
})
test('POS-02/S114 a look at the panel is no note, and another seller, an empty bill, a new one and the lock begin anew', async () => {
  const { asks, note, show, lock } = await selling(21, 22)
  const again = async (why: string) => { expect(await asks(), why).toBe(true); expect(news()).toEqual([]); await note(); expect(await asks(), why).toBe(false) }
  await click(find('[aria-label="ผลตรวจของบิล"] button'))
  await pass(750)
  await press('Escape')
  await again('only looked')
  await show({ person: people[1]! })
  await click(button('รับช่วงบิลนี้'))
  await again('somebody else sells')
  for (const id of [21, 22]) await out(id)
  for (const id of [21, 22]) await scan(codeOf(id))
  await again('the bill was empty')
  await show({ person: people[1]!, billId: 'bill-2' })
  for (const id of [21, 22]) await scan(codeOf(id))
  await again('a new bill')
  await lock()
  await show({ person: people[1]!, billId: 'bill-2' })
  await again('the lock')
})
test('POS-02/S114 what was noted of one who takes the drugs is not noted of another, though it says the same', async () => {
  const { asks, note } = await selling(21, 22)
  await asks()
  await note()
  await named('ผู้รับยาสมมติ ก')
  expect(await asks(), 'nobody was named').toBe(false)
  const another = () => named('ผู้รับยาสมมติ ข')
  for (const [n, change] of [another, () => named('ผู้รับยาสมมติ ข', true), () => answered('none'), async () => { await answered('unknown'); await answered('none') }, () => named(null, true)].entries()) {
    await change()
    expect([await asks(), news()], `${n}`).toEqual([true, []])
    await note()
    await click(button('เพิ่ม Demo Drug 21'))
    await scan(codeOf(1))
    expect(await asks(), `${n}`).toBe(false)
  }
})
test('POS-02/S98 POS-02/S111 without a drug, what is twice in the bill is told, and what somebody takes already is asked', async () => {
  const { asks, onPay } = await selling(31, 32)
  // Also that nobody asked what the person takes (SAF-03/S18).
  expect([await asks(), onPay.mock.calls.length, find('[aria-label="ผลตรวจของบิล"]').textContent]).toEqual([false, 1, 'เตือน 1 · ตรวจไม่ได้ 1ดู'])
  await act(async () => { sale.run('', (cart, around) => setAnswer(cart, around, 'medicines', { is: 'yes', these: [{ ingredientId: 1 }] })) })
  expect([await asks(), onPay.mock.calls.length]).toEqual([true, 1])
})
test('POS-02/S114 what was noted is kept nowhere', async () => {
  const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => {}))
  onTestFinished(() => { for (const each of logs) each.mockRestore() })
  const { asks, note } = await selling(21, 22)
  await asks()
  await note()
  expect([logs.flatMap((each) => each.mock.calls), localStorage.length, sessionStorage.length]).toEqual([[], 0, 0])
})

test('POS-02/S115 the keyboard does it all, and a scanner or an Enter that is held down does not pay', async () => {
  const { onPay } = await selling(1)
  for (let i = 0; document.activeElement !== button(pay); i++) { if (i > 40) throw new Error('Tab does not get there'); await press('Tab') }
  await press('Enter', { repeat: true })
  await scan(codeOf(1))
  await press('Enter', { after: 60 }) // the second Enter of a scanner that sends two
  for (const key of codeOf(1)) await press(key, { after: 80 }) // as slow as a person
  await press('Enter', { after: 80 })
  for (const key of 'AB 123') await press(key, { after: 80 })
  expect([onPay.mock.calls.length, document.activeElement, panel()]).toEqual([0, button(pay), ''])
  for (const [n, key] of ['Enter', ' '].entries()) {
    await press(key, { after: 600 })
    expect(onPay).toHaveBeenCalledTimes(n + 1)
  }
})
test('POS-02/S115 two presses meant as one do not take note, nor pay', async () => {
  const { onPay } = await selling(21, 22)
  await act(async () => { button(pay).click(); button(pay).click() })
  expect(panel()).toContain(noted)
  await outside()
  await pass(400)
  await outside()
  await click(button(noted))
  await press('Enter', { after: 100 })
  expect([onPay.mock.calls.length, panel().includes(noted)]).toEqual([0, true])
  await pass(400)
  await outside()
  expect(panel(), 'later it closes').toBe('')
  await click(button(pay))
  await pass(750)
  button(noted).focus()
  await press('Enter')
  expect(onPay).toHaveBeenCalledOnce()
})

const gates = () => sale.result.stops.map((f) => f.gate)
test.each([['alone', 'general' as const], ['beside gate 4, which this person may not confirm', 'dangerous' as const]])('POS-07/S28 an answer that comes after somebody went past a pair says that they have to again, of gate 7 %s, and not once they did', async (_, legalClass) => {
  const set = setWith()
  const products = set.products.map((p) => (p.id === 21 || p.id === 23 ? { ...p, product: { ...p.product, legalClass } } : p))
  const interactions = { gaps: [], rules: [{ code: 'INT-90001', severity: 'stop', effectTh: 'ผลสมมติ', managementTh: 'วิธีสมมติ', isChecked: true, cases: [{ pairs: [[1, 2]], areasA: ['systemic'], areasB: ['systemic'], appliesTh: null, isNamedInSource: true }] }] }
  const staff = [{ id: 3, mayDispense: true, mayOverrideSafety: true, mayExceedDiscount: false }]
  const [lost, given] = ['การยืนยันเรื่องยาใช้ไม่ได้แล้ว', 'ใส่ PIN ของ เภสัชกรสมมติ']
  const page = (posts = pharmacy.posts!) => <SalePage set={{ ...set, products, drugs: { ...set.drugs, data: { ...set.drugs.data, interactions } } }} shop={{ ...pharmacy, staff, onDuty: [3], posts }} person={people[0]!} clock={clock} billId="bill-1" staffName={staffName} checkPin={rightPin} onPay={async () => 'back'} />
  const show = await mount(page())
  for (const id of [21, 23]) await scan(codeOf(id))
  const all = legalClass === 'general' ? [7] : [4, 7]
  expect(gates()).toEqual(all)
  const goesPast = async () => {
    await click(button(given))
    await pass(750)
    await choose(find<HTMLInputElement>('[role=dialog] input'), 'เหตุผลสมมติ')
    find('[role=dialog] input').focus()
    await press('Enter')
    for (const key of '246810') await press(key)
    await pass(120)
  }
  await click(button(pay))
  await pass(750)
  await goesPast()
  expect([gates(), panel().includes(lost)]).toEqual([[], false])
  await press('Escape')
  await answered('none')
  expect(gates()).toEqual(all)
  await click(button(pay))
  await pass(750)
  expect(panel()).toContain(lost)
  await goesPast()
  expect([gates(), panel().includes(lost)]).toEqual([[], false])
  // Whoever did it has no post here any more. That is why, and not the answer from before.
  await press('Escape')
  await show(page([]))
  expect(gates()).toContain(7)
  await click(button(pay))
  await pass(750)
  expect(panel()).not.toContain(lostWords.answers)
})
