// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { openBills } from '@/local/open-bill'
import type { ProductInShop } from '@/local/sale-data'
import { clock, codeOf, drug, goods, lot, people, pharmacy, rightPin, setOf, staffName, thing } from '@/samples/sale'
import { choose, click, mount, pass, press, scan } from '@/ui/testing'
import { SalePage } from './sale-page'

// Every name, price and number is made up. 20 is the same thing as another one of the shop from some time on.
beforeEach(() => { localStorage.clear(); vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance'] }) })
afterEach(() => { vi.useRealTimers() })
const [alpha] = goods as [ProductInShop]
const same = (its: ProductInShop, unit = 0): ProductInShop => ({ ...its, replaces: [{ productId: 20, unitId: its.units[unit]!.id, factor: its.units[unit]!.factor }] })
const asked: number[] = []
const panel = () => document.querySelector('[role=dialog]')?.textContent ?? ''
const button = (name: string) => [...document.querySelectorAll('button')].find((each) => each.textContent.startsWith(name))
const quick = () => document.querySelector<HTMLElement>('[data-slot=quick-buttons]')!
const bill = () => [...document.querySelectorAll('[data-line]')].map((line) => `${line.querySelector('.font-semibold')!.textContent.split(' (')[0]} ${line.querySelector('input')!.value}`)
async function selling(first: ProductInShop[]) {
  const [bills, onPay] = [openBills(), vi.fn(async () => 'back' as const)]
  const page = (products: ProductInShop[]) => <SalePage set={setOf(products, [lot(1, 1), lot(10, 10)])} shop={pharmacy} person={people[0]!} clock={clock} billId="bill-1" staffName={staffName} checkPin={rightPin} bills={bills} onPay={onPay} pictures={(id) => { asked.push(id); return undefined }} />
  const show = await mount(page(first))
  return { onPay, show: (products: ProductInShop[]) => show(page(products)) }
}
const type = async (keys: string) => { for (const key of keys) await press(key); await pass(120) }
const [pin, held] = ['ใส่ PIN ของ เภสัชกรสมมติ', 'มีคนยืนยันข้อนี้ของบิลนี้แล้ว']
async function confirm() {
  await press('F4')
  await pass(750)
  await click(button(pin)!)
  await type('246810')
  expect([panel().includes(held), panel().includes('ยังรับเงินไม่ได้')]).toEqual([true, false])
  await press('Escape')
}

test('POS-03/S143 what the pharmacist confirmed of one drug does not count for the main one, and that one is confirmed as if it had been put in', async () => {
  const other = { ...drug, ...thing(20, 'Demo Drug B (สมมติ)'), product: drug.product }
  const { show, onPay } = await selling([alpha, drug, other])
  await scan(codeOf(20))
  await confirm()
  await show([alpha, same(drug)])
  expect(bill()).toEqual(['Demo Drug A 1'])
  await press('F4')
  await pass(750)
  expect([panel().includes('ยังรับเงินไม่ได้'), panel().includes(held), !!button(pin), onPay.mock.calls.length]).toEqual([true, false, true, 0])
  await press('Escape')
  await confirm()
})

test('POS-03/S143 goods that are a drug by now are not paid before they are accepted and a pharmacist confirmed them', async () => {
  const { show, onPay } = await selling([alpha, drug, thing(20, 'Demo Same (สมมติ)')])
  await scan(codeOf(20))
  await show([alpha, same(drug)])
  await press('F4')
  await pass(750)
  expect([onPay.mock.calls.length, panel().includes('ยังรับเงินไม่ได้')]).toEqual([0, true])
  await click(button('รับทราบ')!)
  await pass(750)
  expect([!!button(pin), panel().includes('ยังรับเงินไม่ได้')]).toEqual([true, true])
})

test('POS-03/S146 the quick button of one that is the same as another by now shows that one and puts it in, in the unit of the set', async () => {
  const { show } = await selling([alpha, thing(20, 'Demo Same (สมมติ)', { isQuick: true })])
  quick().dispatchEvent(new PointerEvent('pointerover', { bubbles: true }))
  await pass(1)
  await show([same(alpha, 1)])
  const [its] = quick().querySelectorAll('button')
  expect([its!.textContent.includes('Demo Alpha'), its!.textContent.includes('400.00 ต่อกล่อง'), its!.textContent.includes('แผง'), asked.at(-1)]).toEqual([true, true, false, 1])
  await click(its!)
  expect([bill(), document.querySelector('[data-line]')!.textContent.includes('400.00')]).toEqual([['Demo Alpha 1'], true])
})

test('POS-03/S214 POS-03/S218 more than a line can have is told with what it was, and is paid once somebody changed how many', async () => {
  const { show, onPay } = await selling([alpha, thing(20, 'Demo Same (สมมติ)')])
  await scan(codeOf(20, 2))
  const count = document.querySelector<HTMLInputElement>('[data-line] input')!
  const say = async (n: string) => { await act(async () => count.focus()); await choose(count, n); await press('Enter'); await pass(20) }
  await say('1000')
  await show([same(alpha)])
  const told = 'Demo Same (สมมติ) 500 mg 1,000 กล่อง เท่ากับ 10,000 แผง'
  expect([bill(), document.body.textContent.includes(told)]).toEqual([['Demo Same 1000'], true])
  await press('F4')
  await pass(750)
  expect([onPay.mock.calls.length, panel().includes('ยังรับเงินไม่ได้')]).toEqual([0, true])
  await press('Escape')
  await say('999')
  const before = document.querySelector('[aria-label=ต้องชำระ]')!.lastChild!.textContent!
  await show([same(alpha), thing(2, 'Demo Beta (สมมติ)')])
  expect([bill(), document.body.textContent.includes(told)]).toEqual([['Demo Alpha 9990'], false])
  await press('F4')
  expect(panel()).toContain(`เดิม ${before} · ตอนนี้ `)
  await press('Escape')
  await say('9000')
  await press('F4')
  expect([panel().includes('ตอนนี้ '), panel().includes('เดิม ')]).toEqual([true, false])
})
