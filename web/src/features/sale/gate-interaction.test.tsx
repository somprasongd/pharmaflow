// @vitest-environment happy-dom
import type { Interaction } from '@pharmaflow/rules'
import type { ComponentProps } from 'react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { toSend } from '@/local/approval'
import { approversOf, lossesNow, noLosses, stillHeld } from '@/local/approve'
import { removeLine, setAnswer, setPrice, type Around, type Cart } from '@/local/cart'
import { checkCart, type CheckedCart } from '@/local/cart-check'
import { newIn, nothingNoted, withNoted } from '@/local/noted'
import { approveMadeUp as approveAs, cartOf, lot, productName, shopWith, staffName, thing } from '@/samples/sale-gates'
import { choose, click, find, mount, pass, press } from '@/ui/testing'
import { GatePanel } from './gate-panel'
import { reasons } from './gate-words'

// Two drugs that must not be taken together, at the panel (gate 7). Every drug, effect and reason here is made up. 1 helps, 2 owns the shop, 3 is the pharmacist.
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
afterEach(() => { vi.useRealTimers() })

/** 5 and 55 have ingredient 1, and nobody checked 55. 6 has 2 and 7 has 3. 8 is a supplement with 2. */
const inThem: Record<number, number> = { 5: 1, 55: 1, 6: 2, 7: 3, 8: 2 }
const all = Object.keys(inThem).map(Number)
const ingredient = (id: number) => ({ id, nameEn: `Madeup ${id}`, isGroup: false })
const rule = (a: number, b: number, more: Partial<Interaction> = {}): Interaction =>
  ({ code: `R${a}${b}`, severity: 'stop', effect: `ผลสมมติ ${a}${b}`, management: `จัดการสมมติ ${a}${b}`, applies: `รูปแบบสมมติ ${a}${b}`, isChecked: true, sides: [a, b].map((ingredientId) => ({ ingredientId, areas: ['systemic'] })), ...more })
const inCharge = { onDuty: [3], posts: [{ staffId: 3, type: 'in_charge' as const, startsOn: '2026-01-01', endsOn: null, notifiedOn: null }] }
function shop(rules: Interaction[], { notCovered = [], legalClass = 'general', ...more }: Parameters<typeof shopWith>[0] & { notCovered?: string[]; legalClass?: string } = {}): Around {
  const its = shopWith({ person: 1, ...inCharge, goods: all.map((id) => thing(id, { kind: id === 8 ? 'supplement' : 'drug', legalClass: id === 8 ? null : legalClass, hasIngredient: true })), lots: [1, ...all].map((id) => lot(id, id)), codes: { ingredients: new Set([1, 2, 3, 4]), groups: new Set(), conditions: new Set() }, ...more })
  return { ...its, drugs: { ingredient, ofTopic: () => ({ warnings: [], gaps: [] }), inProduct: (id) => ({ known: inThem[id] ? 'complete' : 'none', ingredients: inThem[id] ? [ingredient(inThem[id])] : [], isConfirmed: id !== 55, area: 'systemic' }), interactions: { between: (a, b) => rules.filter((r) => [a, b].every((id) => r.sides.some((s) => s.ingredientId === id))), gapsOf: () => ({ hasSources: true, notCovered }) } } }
}
const billOf = (its: Around, ...ids: number[]) => cartOf(its, ids.map((id) => [id, 1]))
const takes = (cart: Cart, its: Around, ...ids: number[]) => setAnswer(cart, its, 'medicines', { is: 'yes', these: ids.map((ingredientId) => ({ ingredientId })) }).cart
const without = (cart: Cart, its: Around, productId: number) => removeLine(cart, its, cart.lines.find((l) => l.productId === productId)!.key).cart
const stops = ({ stops: its }: CheckedCart) => its.map((f) => f.gate)
const [reason, enter] = ['เหตุผลสมมติ', 'ใส่ PIN ของ เภสัชกรสมมติ']

type Props = ComponentProps<typeof GatePanel>
const panel = () => document.querySelector('[role=dialog]')?.textContent ?? ''
const button = (name: string) => [...document.querySelectorAll('button')].find((each) => each.textContent?.startsWith(name))
async function open(cart: Cart, its: Around) {
  const onApprove = vi.fn<NonNullable<Props['onApprove']>>((staffId, shown, why) => approveAs(cart, its, staffId, shown, [], why))
  const onPay = vi.fn()
  const page = (now: Cart, person = 1, more: Partial<Props> = {}) => {
    const result = checkCart(now, its)
    return <GatePanel person={person} result={result} approvers={approversOf(now, its, result)} checkPin={async () => ({ proof: null })} onApprove={onApprove} onPay={onPay} productName={productName} staffName={staffName} onAccept={() => null} onClose={() => {}} {...more} />
  }
  const show = await mount(page(cart))
  await pass(750)
  return { onApprove, onPay, show: async (now: Cart, person?: number) => { await show(page(now, person)); await pass(750) }, close: () => show(null) }
}
const atPad = async () => { await click(button(enter)!); await pass(750) }

test('SAF-03/S12 one PIN with a reason goes past gate 7 with whatever else waits, and nothing of why is in what is sent', () => {
  const its = shop([rule(1, 2)], { legalClass: 'dangerous' })
  const cart = setPrice(takes(setAnswer(billOf(its, 1, 5, 6), its, 'allergies', { is: 'yes', these: [{ ingredientId: 1 }] }).cart, its, 4), its, 1, { price: 5_000 }).cart
  const shown = checkCart(cart, its)
  expect([stops(shown), approversOf(cart, its, shown).map((a) => [a.staffId, [...new Set(a.confirms.map((f) => f.gate))]])]).toEqual([[4, 6, 7], [[2, [15]], [3, [4, 6, 7, 15]]]])
  for (const none of ['', ' \n']) expect(approveAs(cart, its, 3, shown, [], none)).toMatchObject({ refused: 'no_reason', approval: null })
  for (const id of [1, 2]) expect(approveAs(cart, its, id, shown, [], reason).approval?.gates.includes(7) ?? false, `${id}`).toBe(false)
  const { approval } = approveAs(cart, its, 3, shown, [], reason)
  expect([approval!.gates, approval!.reason, stops(checkCart(cart, its, [approval!]))]).toEqual([[4, 6, 7, 15], reason, []])
  const sent = toSend([approval!], shown.checked.seal)
  expect([Object.keys(sent[0]!), sent[0]!.gates]).toEqual([['event', 'staff', 'gates', 'content'], [4, 6, 7, 15]])
  expect(JSON.stringify(sent)).not.toMatch(/สมมติ|Madeup|R12|interaction|medicine/)
})
test('SAF-03/S12 gate 7 alone needs a reason too, a pharmacist of the shop who is not on duty yet goes on duty with the same PIN, and a new pair stops the bill again', () => {
  const its = shop([rule(1, 2), rule(1, 3)], { onDuty: [] })
  const cart = billOf(its, 5, 6)
  const shown = checkCart(cart, its)
  expect(approversOf(cart, its, shown)).toMatchObject([{ staffId: 3, goesOnDuty: true, isTwice: false }])
  expect(approveAs(cart, its, 3, shown).refused).toBe('no_reason')
  const { goesOnDuty, approval } = approveAs(cart, its, 3, shown, [], reason)
  expect([goesOnDuty, approval!.gates, approval!.reason]).toEqual([true, [7], reason])
  const now = { ...its, onDuty: [3] }
  const [same, more] = [checkCart(cart, now, [approval!]), checkCart(billOf(now, 5, 6, 7), now, [approval!])]
  expect([stops(same), stops(more)]).toEqual([[], [7, 7]])
  expect(lossesNow([], stillHeld([approval!], more.checked.seal, noLosses, now.at).lost).drugs).toBe('drug')
  // Of another shop, or on no post here, nobody can.
  expect(approversOf(cart, { ...its, posts: [] }, checkCart(cart, { ...its, posts: [] }))).toEqual([])
})
test('SAF-03/S12 SAF-03/S14 the page for the PIN shows every pair that stops the bill, with what the person takes, and says what the reason is for', async () => {
  const its = shop([rule(1, 2), rule(1, 4)], { legalClass: 'dangerous' })
  const cart = takes(billOf(its, 5, 6), its, 4, 1)
  const { onApprove, close } = await open(cart, its)
  expect([panel().includes('Madeup 4'), panel().includes('ผลสมมติ 14')]).toEqual([false, false])
  await atPad()
  for (const words of ['ต้องให้เภสัชกรยืนยัน', 'ผลสมมติ 12', 'จัดการสมมติ 12', 'ยาที่กินอยู่: Madeup 1', 'ผลสมมติ 14', 'จัดการสมมติ 14', 'ยาที่กินอยู่: Madeup 4', 'ใส่เหตุผลก่อน จึงใส่ PIN ได้', 'เหตุผลที่ให้ขายได้แม้เป็นคู่ยาห้ามใช้ร่วมกัน']) expect(panel()).toContain(words)
  expect(panel()).not.toMatch(/แม้บอกว่าแพ้|ปลอดภัย/)
  await choose(find<HTMLInputElement>('[role=dialog] input'), reason)
  find('[role=dialog] input').focus()
  await press('Enter')
  for (const key of '246810') await press(key)
  await pass(120)
  expect(onApprove.mock.calls.map(([who, , why]) => [who, why])).toEqual([[3, reason]])
  await close()
  const allergic = setAnswer(cart, its, 'allergies', { is: 'yes', these: [{ ingredientId: 2 }] }).cart
  await open(allergic, its)
  await atPad()
  expect(panel()).toContain('เหตุผลที่ให้ขายได้แม้บอกว่าแพ้และเป็นคู่ยาห้ามใช้ร่วมกัน')
})
test('SAF-03/S15 what the person takes is named only for whoever asks, and is gone with anything new', async () => {
  const its = shop([rule(1, 2), rule(2, 4)])
  const hidden = ['Madeup 4', 'ผลสมมติ', 'จัดการสมมติ', 'รูปแบบสมมติ']
  const there = () => hidden.filter((words) => document.documentElement.outerHTML.includes(words))
  const [ask, cart] = ['ดูว่าเป็นยาตัวใด', takes(billOf(its, 1, 8), its, 4)]
  const { show, onPay } = await open(cart, its)
  expect([panel().includes('ตัวยา: Madeup 2 กับยาที่คนใช้ยากินอยู่'), there()]).toEqual([true, []])
  const reopens = async (how: () => Promise<unknown>, why: string) => {
    await click(button(ask)!)
    expect([there(), button('ซ่อนยาที่กินอยู่')!.getAttribute('aria-expanded')], why).toEqual([hidden, 'true'])
    await how()
    expect(there(), why).toEqual([])
  }
  await reopens(() => click(button('ซ่อนยาที่กินอยู่')!), 'pressed again')
  await reopens(() => show(cart, 2), 'somebody else')
  await show(cart)
  await reopens(async () => { await show(without(cart, its, 1)); await show(cart) }, 'a line went out, and came back')
  await reopens(() => show(setAnswer(cart, its, 'medicines', { is: 'not_asked' }).cart), 'another person is asked')
  // Nobody has to ask to go on.
  await show(cart)
  await click(button('รับทราบและรับเงิน')!)
  expect(onPay).toHaveBeenCalledOnce()
})
test('SAF-03/S15 a pair that the bill tells by itself says all without a press, and only which one is taken waits for it', async () => {
  const its = shop([rule(1, 2)])
  const first = await open(billOf(its, 5, 6), its)
  expect([panel().includes('ผลสมมติ 12'), button('ดูว่าเป็นยาตัวใด')]).toEqual([true, undefined])
  await first.close()
  await open(takes(billOf(its, 5, 6), its, 2), its)
  expect([panel().includes('ผลสมมติ 12'), panel().includes('และตีกับยาที่คนใช้ยากินอยู่ด้วย'), panel().includes('ยาที่กินอยู่: ')]).toEqual([true, true, false])
  await click(button('ดูว่าเป็นยาตัวใด')!)
  expect(panel()).toContain('ยาที่กินอยู่: Madeup 2')
  await atPad()
  await click(button('ย้อนกลับ')!)
  await pass(750)
  expect(panel()).not.toContain('ยาที่กินอยู่: ')
})
test('SAF-03/S16 what no rule covers yet is one folded line with its number, and all of it behind that', async () => {
  const words = Array.from({ length: 23 }, (_, i) => `เรื่องสมมติ ${i + 1}.`)
  const its = shop([], { notCovered: words })
  await open(billOf(its, 5, 6), its)
  const fold = [...document.querySelectorAll('details')].find((each) => each.querySelector('summary')!.textContent === 'ข้อมูลยาตีกันยังไม่ครบทุกคู่ · 23 ข้อ')!
  expect([fold.open, fold.querySelectorAll('details').length, words.filter((each) => !fold.textContent.includes(`เอกสารบอกว่า: ${each}`))]).toEqual([false, 0, []])
})
/** Of what is asked again after all of the first bill was noted. */
const asks = (before: Around, was: Cart, now: Cart, after = before) => newIn(checkCart(now, after), withNoted(checkCart(was, before), nothingNoted)).map((f) => f.because)
test('SAF-03/S17 less of what was noted is not asked again, and anything worse is', () => {
  const avoid = shop([rule(1, 2, { severity: 'avoid' })])
  const both = takes(billOf(avoid, 5, 55, 6), avoid, 2, 1)
  expect(asks(avoid, both, both)).toEqual([])
  // Each leaves the pair with fewer reasons, in another order, or with only what was checked. What is twice in the bill goes the same way.
  for (const id of [5, 55, 6]) expect(asks(avoid, both, without(both, avoid, id)), `${id}`).toEqual([])
  expect(asks(avoid, without(both, avoid, 55), both)).toEqual(expect.arrayContaining(['duplicate_in_bill', 'interaction_avoid']))
  const cart = billOf(avoid, 5, 6)
  expect(asks(avoid, cart, takes(cart, avoid, 2)), 'also with what is taken').toContain('interaction_avoid')
  const now = (more: Partial<Interaction>) => asks(avoid, cart, cart, shop([rule(1, 2, { severity: 'avoid', ...more })]))
  expect([now({}), now({ effect: 'ผลอื่นสมมติ' }), now({ code: 'OTHER' }), now({ isChecked: false }), now({ severity: 'stop', isChecked: false }), now({ severity: 'made_up' })])
    .toEqual([[], ['interaction_avoid'], ['interaction_avoid'], ['interaction_avoid'], ['interaction_stop_unchecked'], ['interaction_level_unknown']])
})

test('POS-07/S25 who may hand over drugs but not go past the gates confirms gate 4 alone, and the panel says whom it still needs', async () => {
  const [may, mayNot] = [true, false].map((mayOverrideSafety) => ({ staff: [{ id: 3, mayDispense: true, mayOverrideSafety, mayExceedDiscount: false }] }))
  const [its, one] = [shop([rule(1, 2)], { legalClass: 'dangerous', ...mayNot }), shop([rule(1, 2)], { legalClass: 'dangerous', ...may })]
  const cart = billOf(its, 5, 6)
  const [shown, other] = [checkCart(cart, its), checkCart(cart, one)]
  const gates = (now: Around, result: CheckedCart) => approversOf(cart, now, result).map((a) => [a.staffId, [...new Set(a.confirms.map((f) => f.gate))]])
  expect([gates(its, shown), gates(one, other)]).toEqual([[[3, [4]]], [[3, [4, 7]]]])
  expect([approveAs(cart, its, 3, shown, [], reason).approval!.gates, approveAs(cart, one, 3, other, [], reason).approval!.gates]).toEqual([[4], [4, 7]])
  const missing = 'ไม่พบเภสัชกรที่มีหน้าที่ปฏิบัติการของสาขานี้ในวันนี้ และมีสิทธิ์ข้ามด่านความปลอดภัย จากข้อมูลในเครื่องนี้'
  const { close } = await open(cart, its)
  expect([panel().includes(`${missing} จึงยังไม่มีคนยืนยันเรื่องข้อมูลห้ามใช้ได้ PIN ของคนข้างล่างยืนยันได้เฉพาะเรื่องอื่น`), !!button(enter)]).toEqual([true, true])
  await close()
  await open(cart, one)
  expect([panel().includes('ไม่พบเภสัชกร'), !!button(enter)]).toEqual([false, true])
})
test('POS-07/S28 before the PIN every gate that it confirms is told in words, and the reason is for all that needs one', async () => {
  const its = shop([rule(1, 2)], { legalClass: 'dangerous' })
  const cart = setAnswer(billOf(its, 5, 6), its, 'allergies', { is: 'yes', these: [{ ingredientId: 2 }] }).cart
  await open(cart, its)
  await atPad()
  const [of] = approversOf(cart, its, checkCart(cart, its))
  expect([...new Set(of!.confirms.map((f) => f.gate))]).toEqual([4, 6, 7])
  const [told] = panel().split('ดูก่อนยืนยัน')
  for (const f of of!.confirms) expect(told, `${f.gate}`).toContain(reasons[f.because]![0])
  expect(document.querySelector('[role=dialog] label')!.textContent).toBe('เหตุผลที่ให้ขายได้แม้บอกว่าแพ้และเป็นคู่ยาห้ามใช้ร่วมกัน')
})
test('POS-07/S28 also where gate 7 is all that it confirms, what was not asked and could not be checked is there before the PIN', async () => {
  const its = shop([rule(1, 2)])
  await open(billOf(its, 5, 6), its)
  await atPad()
  const [told, toKnow] = panel().split('ดูก่อนยืนยัน')
  expect([told!.includes('ผลสมมติ 12'), toKnow?.includes('แพ้ยา: ยังไม่ได้ตรวจ'), toKnow?.includes('ยังไม่ได้ถาม: อายุ · แพ้ยา')]).toEqual([true, true, true])
})
test('POS-07/S26 POS-07/S28 before the PIN it is there that something else has no place to press yet, and never which medicine', async () => {
  const its = shop([], { legalClass: 'dangerous' })
  await open(setAnswer(billOf(its, 5), its, 'medicines', { is: 'yes', these: [{ text: 'warfarin' }] }).cart, its)
  await atPad()
  const [told, toKnow] = panel().split('ดูก่อนยืนยัน')
  expect([told!.includes('แต่โปรแกรมยังไม่มีที่ให้กด'), toKnow!.includes('ติดเรื่องที่ต้องให้เภสัชกรยืนยัน แต่โปรแกรมยังไม่มีที่ให้กด'), /warfarin/i.test(panel())]).toEqual([false, true, false])
})
const isNamed = () => document.documentElement.outerHTML.includes('Madeup 1')
test('POS-07/S29 that the person takes the same already is told, and which ingredient it is only to whoever asks', async () => {
  const its = shop([])
  await open(takes(billOf(its, 5), its, 1), its)
  expect([panel().includes(reasons.duplicate_with_medicine![0]), isNamed()]).toEqual([true, false])
  await click(button('ดูว่าเป็นยาตัวใด')!)
  expect([panel().includes('ยาที่กินอยู่: Madeup 1'), panel().includes('ปลอดภัย')]).toEqual([true, false])
  await click(button('ซ่อนยาที่กินอยู่')!)
  expect(isNamed()).toBe(false)
})
