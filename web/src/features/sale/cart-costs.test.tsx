// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, type ComponentProps } from 'react'
import { expect, test, vi } from 'vitest'
import { setBillDiscount, setBoxDay, setLot } from '@/local/cart'
import { checkCart } from '@/local/cart-check'
import { clock, codeOf, goods, lot, people, pharmacy, setOf, staffName } from '@/samples/sale'
import { click, mount, pass, scan, settled } from '@/ui/testing'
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

test('POS-02/S181 POS-02/S182 what is taken of each lot costs so much, a part of a satang counts as one, and nothing is asked before somebody looks', async () => {
  const { asked, open } = await selling(knows({ 11: '3000.000001', 12: '5000', 31: '0' }), 1, 1, 3)
  await act(async () => { sale.run('', (cart, now) => setBillDiscount(cart, now, { satang: 1000 }), () => ({ text: '', line: null })) })
  expect([asked.mock.calls.length, document.body.textContent.includes('ทุน ')]).toEqual([0, false])
  await open()
  expect(asked.mock.calls.map(([ids]) => ids)).toEqual([[11, 12, 31]])
  const { priced } = sale.result.checked
  const net = priced!.lines.map((l) => l.totalSatang! - (l.shareSatang ?? 0))
  const of = (i: number, cost: number) => `ขาย ${(net[i]! / 100).toFixed(2)} · ทุน ${(cost / 100).toFixed(2)} · ${net[i]! < cost ? 'ขาดทุน' : 'กำไร'} ${(Math.abs(net[i]! - cost) / 100).toFixed(2)}`
  expect(rows()).toEqual([of(0, 8001), of(1, 0)])
  expect(net[0]! + net[1]!).toBe(priced!.totalSatang)
  expect(dialog()).toContain(`รวมทั้งบิล: ทุน 80.01 · กำไร ${((priced!.totalSatang! - 8001) / 100).toFixed(2)}คิดจาก`)
})

test('POS-02/S182 what nobody knows is not known and not 0, for the whole bill too, and less than the cost is a loss', async () => {
  const { open } = await selling(knows({ 11: '9000', 12: null }), 1, 3, 8, 8)
  await open()
  // Nothing was said of 31, and there are too few of 8.
  expect(rows()).toEqual([expect.stringMatching(/^ขาย 45\.00 · ทุน 90\.00 · ขาดทุน 45\.00$/), expect.stringMatching(/ · ทุน ไม่ทราบ · กำไร ไม่ทราบ$/), expect.stringMatching(/ · ทุน ไม่ทราบ · กำไร ไม่ทราบของไม่พอ จึงยังไม่รู้ว่าตัดจาก Lot ใด$/)])
  expect(dialog()).toContain('รวมทั้งบิล: ทุน ไม่ทราบ · กำไร ไม่ทราบ · ไม่ทราบทุน 2 รายการ')
  const { cart, around } = sale
  for (const [cost, want] of [[null, null], ['', null], ['-5', null], ['1e3', null], ['0', 0], ['0.000001', 1]] as const) expect(profitsOf(checkCart(cart, around), cart.lines.map(({ key }) => key), new Map([[11, cost]]))[0]!.costSatang, `${cost}`).toBe(want)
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
