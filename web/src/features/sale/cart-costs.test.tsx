// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, type ComponentProps } from 'react'
import { expect, test, vi } from 'vitest'
import { setBillDiscount, setBoxDay, setLot, setPrice } from '@/local/cart'
import { checkCart, type CheckedCart } from '@/local/cart-check'
import { openBills, type Paid } from '@/local/open-bill'
import { clock, codeOf, goods, lot, people, pharmacy, setOf, staffName } from '@/samples/sale'
import { click, mount, pass, scan, settled } from '@/ui/testing'
import file from '../../../../test/cases/line-cost.json'
import { profitsOf, type AskCosts } from './cart-costs'
import { SalePage } from './sale-page'
import type { Sale } from './use-sale'

// Every name, price and cost is made up (samples/sale.tsx). No cost is in the set: only ask knows one.
let sale: Sale
vi.mock(import('./bill-discount'), async (load) => ({ ...await load(), BillDiscountRow: (its) => { sale = its.sale; return <></> } }))

const owner = { ...people[0]!, seesCost: true }
const secret = '7654321'
const lots = [lot(11, 1, { sellable: 1, expiresOn: '2027-08-31' }), lot(12, 1), lot(31, 3), lot(81, 8, { sellable: 1 })]
const button = (name: string) => [...document.querySelectorAll('button')].find((each) => each.textContent === name)
const dialog = () => document.querySelector('[role=dialog]')?.textContent ?? ''
const rows = () => [...document.querySelectorAll('[role=dialog] li')].map((each) => each.textContent.replace(/^Demo \w+ \(สมมติ\)( 500 mg)?/, ''))
async function selling(ask: AskCosts, ...ids: number[]) {
  const asked = vi.fn(ask)
  const client = new QueryClient()
  const page = (more: Partial<ComponentProps<typeof SalePage>> = {}) => <QueryClientProvider client={client}><SalePage set={setOf(goods, lots)} shop={pharmacy} person={owner} clock={clock} billId="bill-1" staffName={staffName} askCosts={asked} {...more} /></QueryClientProvider>
  const show = await mount(page())
  for (const id of ids) await scan(codeOf(id))
  return { asked, client, show: (more?: Parameters<typeof page>[0]) => show(page(more)), close: () => show(null), open: async () => { await click(button('ทุนและกำไร')!); await settled() } }
}
const knows = (costs: Record<number, string | null>): AskCosts => async (ids) => new Map(ids.flatMap((id) => (id in costs ? [[id, costs[id]!] as const] : [])))

test('POS-02/S181 POS-02/S182 what is taken of each lot costs so much, and nothing is asked before somebody looks', async () => {
  const { asked, open } = await selling(knows({ 11: '3000.000001', 12: '5000', 31: '0' }), 1, 1, 3)
  await act(async () => { sale.run('', (cart, now) => setBillDiscount(cart, now, { satang: 1000 }), () => ({ text: '', line: null })) })
  expect([asked.mock.calls.length, document.body.textContent.includes('ทุน ')]).toEqual([0, false])
  await open()
  expect(asked.mock.calls.map(([ids]) => ids)).toEqual([[11, 12, 31]])
  const { priced } = sale.result.checked
  const net = priced!.lines.map((l) => l.totalSatang! - (l.shareSatang ?? 0))
  const of = (i: number, cost: number) => `ขาย ${(net[i]! / 100).toFixed(2)} · ทุน ${(cost / 100).toFixed(2)} · ${net[i]! < cost ? 'ขาดทุน' : 'กำไร'} ${(Math.abs(net[i]! - cost) / 100).toFixed(2)}`
  expect(rows()).toEqual([of(0, 8000), of(1, 0)])
  expect(net[0]! + net[1]!).toBe(priced!.totalSatang)
  expect(dialog()).toContain(`รวมทั้งบิล: ขาย ${(priced!.totalSatang! / 100).toFixed(2)} · ทุน 80.00 · กำไร ${((priced!.totalSatang! - 8000) / 100).toFixed(2)}คิดจาก`)
})

test('POS-02/S182 POS-02/S190 what nobody knows is not known and not 0, for the whole bill too, and less than the cost is a loss', async () => {
  const { open } = await selling(knows({ 11: '9000', 12: null }), 1, 3, 8, 8)
  await open()
  // Nothing was said of 31, and there are too few of 8.
  expect(rows()).toEqual([expect.stringMatching(/^ขาย 45\.00 · ทุน 90\.00 · ขาดทุน 45\.00$/), expect.stringMatching(/ · ทุน ไม่ทราบ · กำไร ไม่ทราบ$/), expect.stringMatching(/ · ทุน ไม่ทราบ · กำไร ไม่ทราบของไม่พอ จึงยังไม่รู้ว่าตัดจาก Lot ใด$/)])
  expect(dialog()).toContain('รวมทั้งบิล: ขาย 180.00 · ทุน ไม่ทราบ · กำไร ไม่ทราบ · ไม่ทราบทุน 2 รายการ')
  const { cart, around } = sale
  for (const [cost, want] of [[null, null], ['', null], ['-5', null], ['1e3', null], ['0', 0], ['0.000001', 0], ['99999999999999999999', null]] as const) expect(profitsOf(checkCart(cart, around), cart.lines.map(({ key }) => key), new Map([[11, cost]]))[0]!.costSatang, `${cost}`).toBe(want)
})

test('POS-02/S182 with a box of another day, and with too few in the lot that somebody chose, the cost is not known and it says why', async () => {
  const { open } = await selling(knows({ 11: '3000', 12: '5000', 81: '100' }), 1, 8, 8)
  await act(async () => {
    sale.run('', (cart, now) => setBoxDay(cart, now, 1, '2028-01-31'), () => ({ text: '', line: null }))
    sale.run('', (cart, now) => setLot(cart, now, 2, 81, null), () => ({ text: '', line: null }))
  })
  await open()
  expect(rows()).toEqual([expect.stringMatching(/ · ทุน ไม่ทราบ · กำไร ไม่ทราบวันบนกล่องไม่ตรงกับ Lot ในระบบ จึงยังไม่รู้ว่าเป็น Lot ใด$/), expect.stringMatching(/ · ทุน ไม่ทราบ · กำไร ไม่ทราบของไม่พอ จึงยังไม่รู้ว่าตัดจาก Lot ใด$/)])
})

test('POS-02/S183 without an answer it says so, shows nothing of before, can be tried again and the sale goes on', async () => {
  let works = true
  const { asked, client, open } = await selling(async (ids) => { if (!works) throw new Error('ติดต่อเซิร์ฟเวอร์ไม่ได้'); return new Map(ids.map((id) => [id, secret])) }, 1)
  await open()
  expect(dialog()).toContain('76,543.21')
  await click(button('กลับไปขายต่อ')!)
  await pass(20)
  works = false
  expect(JSON.stringify(client.getQueryCache().getAll().map(({ state }) => state.data && [...state.data as Map<number, string>]))).not.toContain(secret)
  await open()
  expect([asked.mock.calls.length, rows(), dialog().includes('ดูทุนไม่ได้'), dialog().includes('76,543')]).toEqual([2, [], true, false])
  works = true
  await click(button('ลองใหม่')!)
  await settled()
  expect(rows()).toHaveLength(1)
  await click(button('กลับไปขายต่อ')!)
  await scan(codeOf(3))
  expect([sale.cart.lines.length, JSON.stringify([sale.cart, sale.result, { ...localStorage }, { ...sessionStorage }]).includes(secret)]).toEqual([2, false])
})

let give: () => void = () => {}
test('POS-02/S181 POS-02/S184 who may not see it has no button, and it goes at once with the right, the person and the lock, also before the answer', async () => {
  const { asked, show, close, open } = await selling(async (ids) => { await new Promise<void>((done) => { give = done }); return new Map(ids.map((id) => [id, secret])) }, 1)
  await open()
  expect(dialog()).toContain('กำลังโหลด')
  for (const more of [{ person: { ...owner, seesCost: false } }, { askCosts: undefined }, { person: { ...people[1]!, seesCost: true } }]) {
    await show(more)
    expect([dialog(), button('ทุนและกำไร')], JSON.stringify(more)).toEqual(['', undefined])
    await act(async () => give())
    await show()
    expect(dialog()).toBe('')
    await open()
    await act(async () => give())
    await settled()
    expect(dialog()).toContain('76,543.21')
  }
  expect(asked).toHaveBeenCalledTimes(4)
  await close()
  expect(document.body.textContent).toBe('')
})

test.each(file.cases)('POS-02/S187 $name', ({ taken, total, off, cost, below }) => {
  const checked = { lots: new Map([[1, taken.map(([, quantity], i) => ({ lotId: i, quantity }))]]), bill: { lines: [{}] }, checked: { priced: { totalSatang: total - off, lines: [{ totalSatang: total, shareSatang: off }] }, taken: { lines: [[]] } } } as unknown as CheckedCart
  const [its] = profitsOf(checked, [1], new Map(taken.map(([each], i) => [i, `${each}`])))
  expect([its!.costSatang, Math.max(0, -its!.profitSatang!)]).toEqual([cost, below])
})

test('POS-02/S187 a box out of two lots that cost other amounts, sold for as much as it cost and for a satang less', async () => {
  const { open } = await selling(knows({ 11: '666.666667', 12: '333.333333' }))
  await scan(codeOf(1, 2))
  const sellFor = (satang: number) => act(async () => { sale.run('', (cart, now) => setPrice(cart, now, cart.lines[0]!.key, { price: satang }), () => ({ text: '', line: null })) })
  await sellFor(3666)
  await open()
  expect(rows()).toEqual(['ขาย 36.66 · ทุน 36.66 · กำไร 0.00'])
  await sellFor(3665)
  expect(rows()).toEqual(['ขาย 36.65 · ทุน 36.66 · ขาดทุน 0.01'])
})

test('POS-02/S188 what is scanned over it is not in the bill, it says so at once and without a cost, and the next scan after it is', async () => {
  let answer: (() => void) | undefined
  let works = true
  const { open } = await selling(async (ids) => { await new Promise<void>((done) => { answer = done }); if (!works) throw new Error('ติดต่อเซิร์ฟเวอร์ไม่ได้'); return new Map(ids.map((id) => [id, secret])) }, 1)
  const told = () => [...document.querySelectorAll('[role=dialog] [role=status]')].map((each) => each.textContent).filter((text) => text.includes('ยังไม่ได้ใส่สินค้าที่ยิง'))
  await scan('0000000000000')
  for (const state of ['loading', 'known', 'failed']) {
    works = state !== 'failed'
    await open()
    if (state !== 'loading') { await act(async () => answer!()); await settled() }
    expect([told(), dialog().includes(state === 'loading' ? 'กำลังโหลด' : state === 'known' ? '76,543.21' : 'ดูทุนไม่ได้')], state).toEqual([[], true])
    await scan(codeOf(3))
    expect([told(), sale.cart.lines.map((l) => l.quantity)], state).toEqual([[expect.stringMatching(/กลับมาที่บิลแล้วยิงใหม่$/)], [1]])
    expect(told()[0]).not.toMatch(/ทุน|76,543|7654321/)
    await click(button('กลับไปขายต่อ')!)
    await pass(20)
  }
  await scan(codeOf(3))
  expect(sale.cart.lines.map((l) => l.productId)).toEqual([1, 3])
})

test('POS-02/S189 the focus stays in the dialog after another try, as it waits, when that fails and when it works', async () => {
  let [works, answer] = [false, () => {}]
  const { open } = await selling(async (ids) => { await new Promise<void>((done) => { answer = done }); if (!works) throw new Error('ติดต่อเซิร์ฟเวอร์ไม่ได้'); return new Map(ids.map((id) => [id, secret])) }, 1)
  const isInside = () => !!document.activeElement?.closest('[role=dialog]')
  await open()
  await act(async () => answer())
  await pass(20)
  for (works of [false, true]) {
    button('ลองใหม่')!.focus()
    await click(button('ลองใหม่')!)
    await pass(20)
    expect([isInside(), dialog().includes('กำลังโหลด')]).toEqual([true, true])
    await act(async () => answer())
    await pass(20)
    expect([isInside(), dialog().includes(works ? '76,543.21' : 'ดูทุนไม่ได้')]).toEqual([true, true])
  }
})

test('POS-02/S184 POS-02/S189 a payment closes it, and it does not come back or ask again with the bill', async () => {
  const bills = openBills()
  const { asked, show, open } = await selling(knows({ 11: secret }), 1)
  await show({ bills })
  await scan(codeOf(1))
  await open()
  expect([dialog().includes('76,543.21'), asked.mock.calls.length]).toEqual([true, 1])
  let end: ((how: Paid) => void) | undefined
  await act(async () => { void bills.pay(sale.cart.id, () => new Promise((done) => { end = done })) })
  expect([sale.payment, dialog()]).toEqual(['paying', ''])
  await act(async () => end!('back'))
  await settled()
  expect([sale.payment, dialog(), asked.mock.calls.length]).toEqual([null, '', 1])
})

test('POS-02/S190 all of the bill came to what is to be paid, and lots that nobody could choose are not a wrong day on the box', async () => {
  const { show, open } = await selling(knows({ 11: '3000', 31: '100' }), 1, 3)
  await open()
  expect(dialog()).toContain(`รวมทั้งบิล: ขาย ${document.querySelector('[aria-label=ต้องชำระ]')!.lastElementChild!.textContent} · ทุน 31.00 · `)
  await show({ clock: { now: () => ({ ...clock.now(), today: '1999-01-01' }) } })
  await open()
  expect(rows()).toHaveLength(2)
  for (const row of rows()) expect(row).toMatch(/ทุน ไม่ทราบ · กำไร ไม่ทราบเครื่องนี้เลือก Lot ให้บิลนี้ไม่ได้/)
})
