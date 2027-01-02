// @vitest-environment happy-dom
import { nothingAsked, topics, type Answers } from '@pharmaflow/rules'
import { expect, test } from 'vitest'
import { cartOf, lot, shopWith, thing } from '@/samples/sale-gates'
import { addProduct, askAnew, newCart, pickLots, removeLine, sellAs, setAnswer, setBillDiscount, setBoxDay, setNames, setPrice, setQuantity, setUnit, setWarfarin, type Around, type Cart, type Did } from './cart'
import { acceptChanges, checkCart } from './cart-check'
import { readCart } from './cart-read'

// Every name and answer here is made up. 1 helps, 2 owns the shop and sells here, 3 is a pharmacist on duty.
const [hour, start] = [3_600_000, Date.UTC(2026, 5, 15)]
const drugs = { goods: [thing(5, { kind: 'drug', legalClass: 'dangerous' })], lots: [lot(11, 1), lot(12, 1), lot(51, 5)], onDuty: [3], posts: [{ staffId: 3, type: 'in_charge' as const, startsOn: '2026-01-01', endsOn: null, notifiedOn: null }] }
const at = (hours: number, more: Partial<Around> = {}): Around => ({ ...shopWith(drugs), at: start + hours * hour, ...more })
const shop = at(0)
const ok = ({ cart, refused }: Did) => { expect(refused).toBeNull(); return cart }
const all: Answers = {
  age: { is: 'yes', years: 34, months: null }, allergies: { is: 'yes', these: [{ ingredientId: 7 }, { group: 'กลุ่มยาสมมติ' }, { text: ' ยาสมมติ เม็ดสีฟ้า ' }] }, conditions: { is: 'yes', these: [{ code: 'demo_condition' }, { text: 'โรคสมมติ' }] },
  g6pd: { is: 'none' }, pregnancy: { is: 'unknown' }, breastfeeding: { is: 'not_asked' }, medicines: { is: 'yes', these: [{ text: 'ยาสมมติอีกตัว' }] },
}
const who = { receiver: 'ผู้รับยาสมมติ', buyer: 'ผู้ซื้อสมมติ', isForAnother: true }
const answer = (cart: Cart, its = shop, answers: Answers = all) => topics.reduce((now, topic) => ok(setAnswer(now, its, topic, answers[topic])), cart)
const full = ok(setNames(answer(cartOf(shop, [[1, 2], [5, 1]])), shop, who))
const kept = (cart: Cart) => readCart(JSON.parse(JSON.stringify(cart)))

test('POS-05/S6 a cart that was kept has all answers and names again, and the bill has them', () => {
  expect(full).toMatchObject({ ...who, answers: all })
  expect(kept(full)).toEqual({ cart: full, wrong: null })
  expect(checkCart(full, shop).bill).toMatchObject({ ...who, answers: all })
  expect(checkCart(full, shop).checked.findings.find((f) => f.gaps)?.gaps).toEqual([['allergies', 'unmatched'], ['conditions', 'unmatched'], ['pregnancy', 'unknown'], ['breastfeeding', 'not_asked'], ['medicines', 'unmatched']].map(([topic, why]) => ({ topic, why })))
})
test('POS-05/S6 an older cart was asked nothing, and one that lacks only some of it is wrong', () => {
  const { receiver: _, buyer: _b, isForAnother: _f, answers: _a, changedAt: _c, areAnswersCleared: _g, ...old } = full
  expect(kept(old as Cart).cart).toEqual({ ...old, receiver: null, buyer: null, isForAnother: null, answers: nothingAsked, changedAt: null, areAnswersCleared: false })
  const { medicines: _m, ...six } = all
  for (const [wrong, where] of [
    [{ ...old, receiver: null }, '.buyer'], [{ ...full, answers: six }, '.answers.medicines'], [{ ...full, answers: { ...all, more: { is: 'none' } } }, '.answers.more'], [{ ...full, answers: { ...all, g6pd: { is: 'maybe' } } }, '.answers.g6pd'],
    [{ ...full, answers: null }, '.answers'], [{ ...full, receiver: 5 }, '.receiver'], [{ ...full, isForAnother: 'yes' }, '.isForAnother'], [{ ...full, changedAt: 'now' }, '.changedAt'],
  ] as const) expect(readCart(wrong)).toEqual({ cart: null, wrong: where, kept: wrong })
})
test('POS-05/S6 what cannot be an answer or a name is refused, and so is somebody who does not sell this bill', () => {
  for (const [topic, wrong] of [['age', { is: 'none' }], ['allergies', { is: 'yes', these: [] }], ['medicines', { is: 'yes', these: [{ text: ' ' }] }], ['g6pd', null], ['made_up', { is: 'none' }]]) expect(setAnswer(full, shop, topic as 'g6pd', wrong as never)).toMatchObject({ cart: full, refused: 'answer_wrong' })
  for (const wrong of [{ receiver: 5 }, { buyer: undefined }, { isForAnother: 'yes' }]) expect(setNames(full, shop, { ...who, ...wrong } as never)).toMatchObject({ cart: full, refused: 'answer_wrong' })
  const other = at(0, { person: { ...shop.person, id: 1 } })
  for (const d of [setAnswer(full, other, 'g6pd', { is: 'unknown' }), setNames(full, other, who)]) expect(d).toMatchObject({ cart: full, refused: 'not_the_seller' })
})

test('POS-05/S5 an approval of the cart does not hold for other answers or names', () => {
  const approvals = [{ seal: checkCart(full, shop).checked.seal!, staffId: 3, gates: [4] }]
  const waits = (cart: Cart) => checkCart(cart, shop, approvals).stops.some((s) => s.gate === 4)
  expect([waits(full), waits(kept(full).cart!)]).toEqual([false, false])
  for (const d of [setAnswer(full, shop, 'breastfeeding', { is: 'none' }), setAnswer(full, shop, 'g6pd', { is: 'not_asked' }), setNames(full, shop, { ...who, receiver: null }), setNames(full, shop, { ...who, buyer: 'ผู้ซื้อคนที่สองสมมติ' }), setNames(full, shop, { ...who, buyer: null }), setNames(full, shop, { ...who, isForAnother: false })]) expect(waits(ok(d))).toBe(true)
})

const isKept = (cart: Cart, its: Around) => { const now = checkCart(cart, its); expect(now.cart.areAnswersCleared).toBe(now.cart.answers !== cart.answers); return now.cart.answers === cart.answers }
test('POS-05/S7 answers go when nobody changed the bill for longer than the hours, and nothing else does', () => {
  for (const [answersHours, hours] of [[undefined, 24], [null, 24], [0, 24], [-1, 24], [1.5, 24], [NaN, 24], ['9', 24], [25, 24], [1e9, 24], [Infinity, 24], [1, 1], [23, 23]] as [number, number][]) {
    expect([hours, hours + 1 / hour].map((h) => isKept(full, at(h, { answersHours }))), `${answersHours}`).toEqual([true, false])
  }
  const { cart, bill } = checkCart(full, at(25))
  expect(cart).toEqual({ ...full, answers: nothingAsked, askedOf: null, ownAnswers: null, areAnswersCleared: true })
  expect(bill).toMatchObject({ ...who, answers: nothingAsked })
  expect(kept(cart).cart).toEqual(cart)
  expect(checkCart(cart, at(26)).cart).toBe(cart)
  expect(ok(setAnswer(cart, at(26), 'g6pd', { is: 'none' }))).toMatchObject({ areAnswersCleared: false, answers: { ...nothingAsked, g6pd: { is: 'none' } } })
  // Taking an answer back is no answer, and that nobody knows is one.
  expect(ok(setAnswer(cart, at(26), 'g6pd', { is: 'not_asked' })).areAnswersCleared).toBe(true)
  expect(ok(setAnswer(cart, at(26), 'g6pd', { is: 'unknown' })).areAnswersCleared).toBe(false)
  // Also a bill of somebody else, one that nobody knows the time of, and not one that had no answers.
  expect(isKept(sellAs(full, at(25, { person: { ...shop.person, id: 1 } })), at(25))).toBe(false)
  expect(isKept({ ...full, changedAt: null }, shop)).toBe(false)
  expect(checkCart(cartOf(shop, [[1, 1]]), at(25)).cart.areAnswersCleared).toBe(false)
})
test('POS-05/S7 every change of the bill starts the hours again, and none brings back old answers', () => {
  const acts: ((cart: Cart, its: Around) => Did)[] = [
    (c, i) => addProduct(c, i, 1, 1), (c, i) => addProduct(c, i, 5, 2), (c, i) => setQuantity(c, i, 1, 3), (c, i) => setUnit(c, i, 1, 2), (c, i) => removeLine(c, i, 1), (c, i) => setPrice(c, i, 1, { price: 5 }), (c, i) => setBillDiscount(c, i, { satang: 5 }),
    (c, i) => pickLots(c, i, 1, [{ lotId: 12, quantity: 2 }]), (c, i) => setBoxDay(c, i, 1, '2027-01-01'), (c, i) => setNames(c, i, who), (c, i) => setAnswer(c, i, 'breastfeeding', { is: 'not_asked' }), (c, i) => acceptChanges(c, i, checkCart(c, i).changes),
  ]
  for (const act of acts) {
    expect([40, 45].map((h) => isKept(ok(act(full, at(20))), at(h))), `${act}`).toEqual([true, false])
    expect(ok(act(full, at(25))).answers, `${act}`).toEqual(nothingAsked)
  }
  // Nobody changed anything by looking, by being refused or by taking the bill over.
  for (const cart of [checkCart(full, at(20)).cart, setQuantity(full, at(20), 1, 0).cart, sellAs(full, at(20))]) expect(isKept(cart, at(25))).toBe(false)
})
test('POS-05/S8 a clock that goes back a little changes nothing, and further back the answers go', () => {
  expect([-5 / 60, -5 / 60 - 1 / hour, -24 * 365].map((h) => isKept(full, at(h)))).toEqual([true, false, false])
  for (const time of [NaN, null, undefined]) expect(isKept(full, { ...shop, at: time as number })).toBe(false)
})
test('POS-07/S33 POS-07/S36 what is asked of whoever takes warfarin is one of the answers: read again, refused when it is none, and gone with them', () => {
  const said = ok(setWarfarin(ok(setWarfarin(cartOf(shop, [[5, 1]]), shop, { bleeding: 'yes' })), shop, { inr: { is: 'yes', hundredths: 250 } }))
  expect(said.answers.warfarin).toEqual({ bleeding: 'yes', headInjury: 'not_asked', inr: { is: 'yes', hundredths: 250 } })
  expect(kept(said).cart).toEqual(said)
  expect(readCart({ ...said, answers: { ...said.answers, warfarin: { bleeding: 'yes' } } })).toMatchObject({ cart: null, wrong: '.answers.warfarin' })
  for (const wrong of [{ bleeding: 'maybe' }, { inr: { is: 'yes', hundredths: 2.5 } }, { inr: { is: 'yes', hundredths: 0 } }, { inr: { is: 'yes', hundredths: 10_000 } }, { inr: { is: 'yes' } }]) expect(setWarfarin(said, shop, wrong as never)).toMatchObject({ cart: said, refused: 'answer_wrong' })
  expect(checkCart(said, at(25)).cart).toMatchObject({ answers: nothingAsked, areAnswersCleared: true })
  for (const now of [checkCart(said, at(25)).cart, ok(askAnew(said, shop)), ok(removeLine(said, shop, said.lines[0]!.key))]) expect(now.answers).toEqual(nothingAsked)
})
test('POS-05/S9 a new bill has nothing of the one before', () => {
  expect(newCart('bill-2', shop)).toMatchObject({ receiver: null, buyer: null, isForAnother: null, answers: nothingAsked, areAnswersCleared: false })
})

test('POS-05/S11 when the last product goes, so does what the person of that bill said, and it can be told', () => {
  const nobody = { receiver: null, buyer: null, isForAnother: null, answers: nothingAsked, areAnswersCleared: true }
  const some = ok(removeLine(full, shop, 1))
  expect(some).toMatchObject({ ...who, answers: all, areAnswersCleared: false })
  const none = ok(removeLine(some, shop, 2))
  expect(none).toMatchObject({ lines: [], ...nobody })
  // The next one gets a drug, and nothing of the one before.
  const next = ok(addProduct(none, shop, 5, 1))
  expect(next).toMatchObject(nobody)
  expect(checkCart(next, shop).bill).toMatchObject({ receiver: null, buyer: null, answers: nothingAsked })
  // The cart from before is as it was, for whoever takes the step back.
  expect(checkCart(some, shop).cart).toMatchObject({ ...who, answers: all, areAnswersCleared: false })
  for (const only of [ok(setNames(cartOf(shop, [[1, 1]]), shop, { ...who, buyer: null, isForAnother: null })), ok(setAnswer(cartOf(shop, [[1, 1]]), shop, 'g6pd', { is: 'unknown' }))]) expect(ok(removeLine(only, shop, 1))).toMatchObject(nobody)
  expect(ok(removeLine(cartOf(shop, [[1, 1]]), shop, 1)).areAnswersCleared).toBe(false)
})
test('POS-05/S11 what was asked before the first product stays', () => {
  const early = ok(setNames(answer(newCart('bill-1', shop)), shop, who))
  expect(ok(addProduct(early, shop, 5, 1))).toMatchObject({ ...who, answers: all, areAnswersCleared: false })
})
