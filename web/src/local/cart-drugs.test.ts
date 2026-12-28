// @vitest-environment happy-dom
import type { Answers, Named } from '@pharmaflow/rules'
import { expect, test } from 'vitest'
import { cartOf, lot, shopWith, thing } from '@/samples/sale-gates'
import { contentOf } from './bill'
import { setAnswer, setNames, type Around } from './cart'
import { checkCart } from './cart-check'
import { codesOf, lookIn } from './drug-data'
import { drugSet } from './drug-sample'
import type { ShopInSet } from './sale-data'

// The gates with the data of drugs as a device has it (drug-sample.ts says what each product is). Everything is made up.
const data = drugSet().data!
const goods = [1, 2, 4, 5, 6, 7, 8, 9].map((id) => thing(id, { kind: 'drug', legalClass: 'general', hasIngredient: { none: false, unknown: null, partial: true, complete: true }[data.products.find((p) => p.id === id)?.ingredientsKnown ?? 'unknown'] }))
const around = shopWith({ goods, lots: goods.map(({ id }) => lot(id * 10, id)), codes: codesOf(data), drugs: lookIn(data) })
const allergic = (its: Around, lines: number[], ...these: Named[]) => setAnswer(cartOf(its, lines.map((id) => [id, 1])), its, 'allergies', these.length ? { is: 'yes', these } : { is: 'none' }).cart
const said = (lines: number[], these: Named[] = [], its = around) =>
  checkCart(allergic(its, lines, ...these), its).checked.findings.filter((f) => (f.gate === 6 || f.because.startsWith('allergy')) && f.because !== 'not_built').map((f) => `${f.outcome} ${f.because} ${f.lines.map((l) => lines[l])}${f.isChecked === false ? ' draft' : ''}`)

test('POS-02/S77 an ingredient, also by an older number, and a topic, whose warnings are drafts', () => {
  for (const ingredientId of [1, 91]) expect(said([1, 8], [{ ingredientId }])).toEqual(['blocked allergy 1', 'unknown cross_allergy_unknown 8'])
  expect(said([1, 8], [{ group: 'madeup_topic' }])).toEqual(['warning allergy_topic_unchecked 1 draft'])
})
test('POS-02/S78 words may be about every drug', () => {
  expect(said([1, 8], [{ text: 'ยาสมมติ' }])).toEqual(['warning allergy_unmatched 1,8'])
})
test('POS-02/S80 each reason why the data cannot tell', () => {
  expect(said([4, 5, 9])).toEqual(['unknown ingredients_unknown 4', 'unknown ingredients_partial 5', 'unknown not_in_drug_data 9'])
  expect(said([2, 7, 6], [{ group: 'madeup_topic' }])).toEqual(['unknown allergy_other_area 2', 'unknown allergy_no_sources 7,6', 'unknown allergy_area_unknown 6', 'unknown allergy_not_covered 6', 'warning allergy_topic_unchecked 6 draft'])
  const { drugs: _, codes: _c, ...without } = around
  expect(said([1], [], without)).toEqual(['unknown no_drug_data 1'])
})
test('POS-02/S82 nothing of it gets into what is kept or sent', () => {
  const cart = setNames(allergic(around, [1, 6], { ingredientId: 1 }), around, { receiver: null, buyer: null, isForAnother: true }).cart
  const asked = setAnswer(cart, around, 'medicines', { is: 'yes', these: [{ ingredientId: 2 }] } satisfies Answers['medicines']).cart
  const checked = checkCart(asked, around)
  const why = checked.checked.findings.map((f) => f.because)
  expect(why).toEqual(expect.arrayContaining(['allergy', 'duplicate_in_bill', 'duplicate_with_medicine']))
  const products = new Map(goods.map((g) => [g.id, { ...g, tradeName: `สินค้าสมมติ ${g.id}` }]))
  const bill = JSON.stringify(contentOf(checked, { ...around, products }, {} as ShopInSet, 'RX-1', { others: [], cash: { cashSatang: 100_000, roundingSatang: 0 }, tendered: 100_000 }, [null, null], []))
  expect([...why, 'answers', 'Madeupine', 'Sample', 'ingredient', 'seal'].filter((word) => bill.includes(word))).toEqual([])
})
