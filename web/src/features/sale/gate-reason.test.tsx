// @vitest-environment happy-dom
import { act, type ComponentProps } from 'react'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import { approversOf } from '@/local/approve'
import { setAnswer, setPrice } from '@/local/cart'
import { checkCart, type CheckedCart } from '@/local/cart-check'
import { drugSet, made } from '@/local/drug-sample'
import { clock, codeOf, people, pharmacy, rightPin, staffName, withDrug } from '@/samples/sale'
import { approveMadeUp as approveAs, cartOf, lot, productName, shopWith, thing } from '@/samples/sale-gates'
import { choose, click, find, mount, pass, press, scan } from '@/ui/testing'
import { GatePanel } from './gate-panel'
import { SalePage } from './sale-page'
import type { Sale } from './use-sale'

// A pharmacist goes past an allergy, with a reason. Every name, reason and PIN is made up. The page has no place for answers yet.
let sale: Sale
vi.mock(import('./bill-discount'), async (load) => ({ ...await load(), BillDiscountRow: (its) => { sale = its.sale; return <></> } }))
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
afterEach(() => { vi.useRealTimers() })

const [reason, pin, enter] = ['เหตุผลสมมติ 5 ข้อ', '246810', 'ใส่ PIN ของ เภสัชกรสมมติ']
const button = (name: string) => [...document.querySelectorAll('button')].find((each) => each.textContent === name)
const panel = () => document.querySelector('[role=dialog]')?.textContent ?? ''
const digits = () => find('[aria-label^=ใส่แล้ว]').getAttribute('aria-label')
const field = () => document.querySelector<HTMLInputElement>('[role=dialog] input')
const chosen = () => [...document.querySelectorAll('[aria-label=เหตุผลสำเร็จรูป] button')].map((each) => each.getAttribute('aria-pressed'))
const details = () => find<HTMLDetailsElement>('[role=dialog] details')
const type = async (keys: string) => { for (const key of keys) await press(key); await pass(120) }
const atPad = async (name = enter) => { await click(button(name)!); await pass(750) }

// 1 helps, 2 owns the shop, 3 is the pharmacist in charge and on duty. 5 has the ingredient of the allergy, 6 has another one.
const drugs = [5, 6].map((id) => thing(id, { kind: 'drug', legalClass: 'dangerous', hasIngredient: true }))
const around = (more: Parameters<typeof shopWith>[0] = {}) => ({ ...shopWith({ person: 1, onDuty: [3], posts: [{ staffId: 3, type: 'in_charge', startsOn: '2026-01-01', endsOn: null, notifiedOn: null }], goods: drugs, lots: [lot(11, 1), lot(51, 5), lot(61, 6)], codes: { ingredients: new Set([1_005]), groups: new Set(), conditions: new Set() }, ...more }) })
const allergic = (its = around(), lines: [number, number][] = [[5, 1], [6, 1]]) => setAnswer(cartOf(its, lines), its, 'allergies', { is: 'yes', these: [{ ingredientId: 1_005 }] }).cart
const stops = ({ stops: all }: CheckedCart) => all.filter((f) => f.because !== 'not_built').map((f) => f.gate)

test('POS-02/S124 without a reason nobody goes past gate 6, and with one it is in the approval of that gate alone', () => {
  const [its, cart] = [around(), allergic()]
  const shown = checkCart(cart, its)
  expect([stops(shown), approversOf(cart, its, shown).map((a) => [a.staffId, a.confirms.map((f) => f.gate)])]).toEqual([[4, 6], [[3, [4, 6]]]])
  for (const none of [undefined, '', '  \n', '\u200b']) expect(approveAs(cart, its, 3, shown, [], none), JSON.stringify(none)).toEqual({ refused: 'no_reason', goesOnDuty: false, approval: null })
  const { approval } = approveAs(cart, its, 3, shown, [], ` ${reason} `)
  expect([approval?.gates, approval?.reason, stops(checkCart(cart, its, [approval!]))]).toEqual([[4, 6], reason, []])
  // Another answer, or more of the drug: again.
  expect(stops(checkCart(allergic(its, [[5, 2], [6, 1]]), its, [approval!]))).toEqual([4, 6])
  // Of the drugs alone, of a discount alone, and of nothing yet because it only puts somebody on duty.
  const plain = cartOf(its, [[6, 1]])
  expect(approveAs(plain, its, 3, checkCart(plain, its)).approval).toStrictEqual({ seal: checkCart(plain, its).checked.seal, staffId: 3, gates: [4], proof: expect.anything() })
  const cheap = setPrice(allergic(its, [[1, 1], [5, 1]]), its, 1, { price: 5_000 }).cart
  expect(approveAs(cheap, its, 2, checkCart(cheap, its)).approval).toMatchObject({ staffId: 2, gates: [15] })
  // A pharmacist who sells needs a reason too.
  const own = around({ person: 3 })
  const [mine, now] = [allergic(own), checkCart(allergic(own), own)]
  expect([approveAs(mine, own, 3, now).refused, approveAs(mine, own, 3, now, [], reason).approval]).toMatchObject(['no_reason', { gates: [6], reason }])
})

type Props = ComponentProps<typeof GatePanel>
async function opened(more: Partial<Props> = {}, cart = allergic(), its = around()) {
  const result = checkCart(cart, its)
  const [onApprove, checkPin] = [vi.fn<NonNullable<Props['onApprove']>>((staffId, shown, why) => approveAs(cart, its, staffId, shown, [], why)), vi.fn(async () => ({ proof: null }))]
  await mount(<GatePanel person={1} result={result} approvers={approversOf(cart, its, result)} checkPin={checkPin} onApprove={onApprove} productName={productName} staffName={(id) => staffName(id)!} onAccept={() => null} onClose={() => {}} {...more} />)
  await pass(750)
  return { onApprove, checkPin }
}

test('POS-02/S124 the pad takes no digit before there is a reason, and the reason goes with that person', async () => {
  const { onApprove, checkPin } = await opened()
  await atPad()
  expect([panel().includes('ใส่เหตุผลก่อน จึงใส่ PIN ได้'), field()!.value, panel().includes('ดูก่อนยืนยัน') && panel().split('มีตัวยาที่คนใช้ยาบอกว่าแพ้').length]).toEqual([true, '', 2])
  for (const none of ['', '   ']) {
    await choose(field()!, none)
    find('[aria-label=ผลตรวจก่อนรับเงิน]').focus()
    await type(pin)
    await click(button('5')!)
    expect([digits(), checkPin.mock.calls.length]).toEqual(['ใส่แล้ว 0 หลัก', 0])
  }
  await choose(field()!, reason)
  await click(button('ย้อนกลับ')!)
  await pass(750)
  await atPad()
  expect(field()!.value).toBe('')
  await choose(field()!, reason)
  field()!.focus()
  await press('Enter')
  await type(pin)
  expect(onApprove.mock.calls.map(([who, , why]) => [who, why])).toEqual([[3, reason]])
})
test('POS-02/S124 for a discount alone nobody is asked for a reason', async () => {
  const its = around()
  await opened({}, setPrice(allergic(its, [[1, 1], [5, 1]]), its, 1, { price: 5_000 }).cart)
  await atPad('ใส่ PIN ของ เจ้าของสมมติ')
  expect([field(), panel().includes('ใส่เหตุผลก่อน')]).toEqual([null, false])
  await type('12')
  expect(digits()).toBe('ใส่แล้ว 2 หลัก')
})
test('POS-02/S125 a reason that is ready takes one press, none is chosen before, and without any there is no list', async () => {
  const { onApprove } = await opened({ reasons: ['เหตุผลสมมติ ก', 'เหตุผลสมมติ ข'] })
  await atPad()
  expect([chosen(), field()!.value]).toEqual([['false', 'false'], ''])
  await click(button('เหตุผลสมมติ ก')!)
  expect([chosen(), field()!.value]).toEqual([['true', 'false'], 'เหตุผลสมมติ ก'])
  await click(button('เหตุผลสมมติ ข')!)
  await type(pin)
  expect(onApprove.mock.calls[0]![2]).toBe('เหตุผลสมมติ ข')
})
test('POS-02/S126 a PIN or a part of a barcode does not stay in the reason, and no digit of it goes to the pad', async () => {
  await opened()
  await atPad()
  expect(document.querySelector('[aria-label=เหตุผลสำเร็จรูป]')).toBeNull()
  field()!.focus()
  for (const [typed, left] of [[`${reason} 12345`, `${reason} 12345`], [`${reason}${pin}`, reason], [pin, ''], ['๑๒๓๔๕๖', '']] as const) {
    await choose(field()!, typed)
    expect([field()!.value, panel().includes('ใส่ PIN ที่แป้นตัวเลข')], typed).toEqual([left, typed !== left])
  }
  await choose(field()!, reason)
  await type('12')
  expect(digits()).toBe('ใส่แล้ว 0 หลัก')
  await press('Enter')
  await type('12')
  expect(digits()).toBe('ใส่แล้ว 2 หลัก')
})
test('POS-02/S128 what somebody unfolded or folded is so again after the page for the PIN', async () => {
  const its = around({ isShiftOpen: null })
  await opened({}, allergic(its), its)
  for (const is of [true, false]) {
    await act(async () => { details().open = is; details().dispatchEvent(new Event('toggle')) })
    await atPad()
    expect(document.querySelector('[role=dialog] details')).toBeNull()
    await click(button('ย้อนกลับ')!)
    await pass(750)
    expect(details().open).toBe(is)
  }
})

test('POS-02/S124 POS-02/S126 on the page: a scan leaves the reason as it was, and the reason is nowhere but with the approval', async () => {
  const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => {}))
  onTestFinished(() => { for (const each of logs) each.mockRestore() })
  const all = drugSet({ deviceId: 1, data: { ...drugSet().data!, allergyTopics: [], ingredients: [made(1)], products: [{ id: 10, ingredientsKnown: 'complete', ingredientIds: [1], area: 'systemic', isChecked: true }] } })
  await mount(<SalePage set={{ ...withDrug(), drugs: { ...all, data: all.data! } }} shop={{ ...pharmacy, onDuty: [3] }} person={people[0]!} clock={clock} billId="bill-1" staffName={staffName} checkPin={rightPin} />)
  await scan(codeOf(10))
  await act(async () => { sale.run('', (cart, now) => setAnswer(cart, now, 'allergies', { is: 'yes', these: [{ ingredientId: 1 }] })) })
  await click(button('ตรวจก่อนรับเงิน')!)
  await pass(750)
  await atPad()
  await choose(field()!, reason)
  field()!.focus()
  await scan(codeOf(1))
  expect([field()!.value, digits(), sale.cart.lines.length, sale.troubles.map((t) => t.title)]).toEqual([reason, 'ใส่แล้ว 0 หลัก', 1, ['ยังไม่ได้ใส่สินค้าที่ยิง']])
  await press('Enter')
  await type(pin)
  expect([sale.approvals.map((a) => [a.gates, a.reason]), panel().includes('มีคนยืนยันข้อนี้ของบิลนี้แล้ว'), stops(sale.result)]).toEqual([[[[4, 6], reason]], true, []])
  expect([document.documentElement.outerHTML.includes(reason), logs.flatMap((each) => each.mock.calls), localStorage.length, sessionStorage.length, JSON.stringify(sale.cart).includes(reason)]).toEqual([false, [], 0, 0, false])
})
