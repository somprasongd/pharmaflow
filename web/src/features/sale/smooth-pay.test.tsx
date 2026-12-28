// @vitest-environment happy-dom
import { act, type ComponentProps } from 'react'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import { openBills } from '@/local/open-bill'
import { drugSet, made } from '@/local/drug-sample'
import { clock, codeOf, goods, lot, people, pharmacy, setOf, staffName, thing } from '@/samples/sale'
import { click, find, mount, pass, press, scan } from '@/ui/testing'
import { SalePage } from './sale-page'

// The way to the payment when a bill has warnings that somebody has to take note of. The rules give them for drugs alone, and no bill with a
// drug can be paid until every gate has its rules (not-built.ts). So those gates are taken away here, and nowhere else.
vi.mock(import('@pharmaflow/rules'), async (load) => {
  const its = await load()
  return {
    ...its,
    checkSale: (...of) => { const checked = its.checkSale(...of); return { ...checked, findings: checked.findings.filter((f) => f.because !== 'not_built') } },
    leftOf: (...of) => { const { stops, listed } = its.leftOf(...of); return { stops: stops.filter((f) => f.because !== 'not_built'), listed } },
  }
})
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
afterEach(() => { vi.useRealTimers() })

// All of it is made up. 21, 22 and 25 have ingredient 1, 23 and 24 have ingredient 2, and 1 is no drug.
const inThem: [id: number, ingredient: number][] = [[21, 1], [22, 1], [23, 2], [24, 2], [25, 1]]
const drugs = inThem.map(([id]) => thing(id, `Demo Drug ${id} (สมมติ)`, { product: { ...goods[0]!.product, kind: 'drug', legalClass: 'general', hasIngredient: true } }))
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
    onPay, show: (more?: Partial<Props>) => show(page(more)), lock: () => show(null),
    /** Presses to pay, and says whether the panel came in between. */
    async asks() { const before = onPay.mock.calls.length; await click(button(pay)); return onPay.mock.calls.length === before && panel().includes(noted) },
    async note() { await pass(750); await click(button(noted)); expect(panel()).toBe('') },
  }
}
const out = (id: number) => click(button(`เอา Demo Drug ${id}`))

test('POS-02/S113 a warning comes once with one button, and what asks for no press is folded in one line', async () => {
  const { asks, note, onPay } = await selling(21, 22)
  expect(await asks()).toBe(true)
  const [fold] = document.querySelectorAll('details')
  expect([fold!.open, fold!.querySelector('summary')!.textContent, fold!.textContent.includes('ซักประวัติยังไม่ครบ'), fold!.textContent.includes('Sample 1')]).toEqual([false, 'ไม่ต้องกด 1 ข้อ: ตรวจไม่ได้ 1', true, false])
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
  expect([onPay.mock.calls.length, document.activeElement, panel()]).toEqual([0, button(pay), ''])
  await press('Enter', { after: 600 })
  expect(onPay).toHaveBeenCalledTimes(1)
})
test('POS-02/S115 two presses meant as one do not take note, nor pay', async () => {
  const { onPay } = await selling(21, 22)
  await act(async () => { button(pay).click(); button(pay).click() })
  expect(panel()).toContain(noted)
  await pass(400)
  await click(button(noted))
  await press('Enter', { after: 100 })
  expect([onPay.mock.calls.length, panel().includes(noted)]).toEqual([0, true])
  await pass(400)
  button(noted).focus()
  await press('Enter')
  expect(onPay).toHaveBeenCalledOnce()
})
