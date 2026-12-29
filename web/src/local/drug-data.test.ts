// @vitest-environment happy-dom
import { expect, test } from 'vitest'
import type { DrugData } from '@/api/api.gen.schemas'
import { codesOf, lookIn, readDrugs, searchIn } from './drug-data'
import { drugSet, made } from './drug-sample'
import { onDay } from './sale-data'

const data = drugSet().data!
const drugs = { ...drugSet(), data }
const wrongIn = (more: Partial<DrugData>) => readDrugs({ ...drugs, data: { ...data, ...more } }).where

test('OFF-01/S86 what is right is read without losing a field, and what is not known here is left out', () => {
  expect(readDrugs(JSON.parse(JSON.stringify({ ...drugs, more: 1 })))).toEqual({ its: drugs, where: null })
  expect(readDrugs({ ...drugs, data: null }).its).toEqual({ ...drugs, data: null })
})
test.each<[string, string, Partial<DrugData>]>([
  ['two products with one number', '.products.8.id', { products: [...data.products, data.products[0]!] }],
  ['an ingredient that is also merged into another', '.ingredients.4.id', { ingredients: [...data.ingredients, made(91)] }],
  ['two topics with one code', '.allergyTopics.1.code', { allergyTopics: [data.allergyTopics[0]!, data.allergyTopics[0]!] }],
  ['two conditions with one code', '.conditions.2.code', { conditions: [...data.conditions, data.conditions[0]!] }],
  ['an ingredient of a product that is not here', '.products.0.ingredientIds', { products: [{ ...data.products[0]!, ingredientIds: [77] }] }],
  ['a warning against one that is not here', '.allergyTopics.0.warnings.0.warnsAgainst.0.ingredientId', { ingredients: data.ingredients.slice(1), products: [] }],
  ['a gap of one that is not here', '.allergyTopics.0.notCoveredIngredientIds', { products: [], allergyTopics: [{ ...data.allergyTopics[0]!, warnings: [], notCoveredIngredientIds: [77] }] }],
  ['all known and nothing there', '.products.0.ingredientIds', { products: [{ ...data.products[0]!, ingredientIds: [] }] }],
  ['nothing in it, and something there', '.products.0.ingredientIds', { products: [{ ...data.products[0]!, ingredientsKnown: 'none' }] }],
  ['a word that is not known', '.products.0.ingredientsKnown', { products: [{ ...data.products[0]!, ingredientsKnown: 'sham' as never }] }],
  ['a missing field', '.ingredients.0.hasSources', { ingredients: [{ ...data.ingredients[0]!, hasSources: undefined as never }] }],
  ['no list', '.conditions', { conditions: undefined }],
])('OFF-01/S86 nothing is taken with %s', (_, where, more) => { expect(wrongIn(more)).toBe(`.data${where}`) })
test('OFF-01/S86 nothing is taken without whose it is or its version', () => {
  expect([null, [], { ...drugs, shopId: 0 }, { ...drugs, deviceId: '7' }, { ...drugs, version: '' }, { ...drugs, centralVersion: null }, { ...drugs, data: undefined }].map((x) => readDrugs(x).where))
    .toEqual(['', '', '.shopId', '.deviceId', '.version', '.centralVersion', '.data'])
})

test('OFF-01/S88 the codes that an answer can have here, also a number that was merged, and the result of a test is no disease', () => {
  expect(codesOf(data)).toEqual({ ingredients: new Set([1, 91, 2, 3, 4]), groups: new Set(['madeup_topic']), conditions: new Set(['madeup_disease']) })
  const set = { settings: { drugBulkPrice: null, drugItemDiscount: null, drugBillDiscount: null, needsShift: null }, products: [], lots: [] }
  expect([onDay({ ...set, drugs }, '2026-06-15').codes, 'codes' in onDay({ ...set, drugs: null }, '2026-06-15'), 'codes' in onDay(set, '2026-06-15')]).toEqual([codesOf(data), false, false])
})

const here = lookIn(data)
test('OFF-01/S88 what is in a product, and a product that is not here is not one without a drug', () => {
  expect([1, 2, 3, 4, 5, 99].map((id) => [here.inProduct(id).known, here.inProduct(id).ingredients.map((i) => i.id)])).toEqual([['complete', [1]], ['complete', [1]], ['none', []], ['unknown', []], ['partial', []], ['not_here', []]])
  expect([here.ingredient(91)?.id, here.ingredient(1)?.id, here.ingredient(77)]).toEqual([1, 1, null])
})
test.each<[string, number, string, number[], string[]]>([
  ['the warning is for where it works', 1, 'all', [1], []],
  ['it works in another place', 2, 'part', [], ['1 other_area']],
  ['nothing in it', 3, 'all', [], []],
  ['nobody knows what is in it', 4, 'none', [], ['null unknown']],
  ['some of it is known, and none is in the register', 5, 'none', [], ['null partial']],
  ['nobody knows where it works, and two more in it', 6, 'part', [1], ['1 area_unknown', '2 no_sources', '3 not_covered']],
  ['no document was read about it', 7, 'none', [], ['2 no_sources']],
  ['it was looked for, and there is nothing', 8, 'all', [], []],
  ['a product that is not here', 99, 'none', [], ['null not_here']],
])('OFF-01/S88 a topic and a product: %s', (_, id, checked, warned, gaps) => {
  const its = here.ofTopic('madeup_topic', id)
  expect([its.checked, its.warnings.map((w) => w.ingredientId), its.gaps.map((g) => `${g.ingredientId} ${g.why}`)]).toEqual([checked, warned, gaps])
})
const nothing = (why: string, isConfirmed: boolean) => ({ checked: 'none', isConfirmed, warnings: [], gaps: [{ why, ingredientId: null }] })
test('OFF-01/S88 a topic that is not here cannot be checked, and one of two warnings that fits is enough', () => {
  expect(here.ofTopic('sham', 1)).toEqual(nothing('no_topic', true))
  const [topic] = data.allergyTopics
  const empty = lookIn({ ...data, allergyTopics: [{ ...topic!, warnings: [] }] })
  expect([1, 3, 5, 8].map((id) => empty.ofTopic('madeup_topic', id))).toEqual([true, true, false, true].map((is) => nothing('no_warnings', is)))
  const second = { ...topic!.warnings[0]!, code: 'WRN-90002', warnsAgainst: [{ ingredientId: 1, areas: ['eye'], isNamedInSource: true }] }
  const both = lookIn({ ...data, allergyTopics: [{ ...topic!, warnings: [...topic!.warnings, second] }] }).ofTopic('madeup_topic', 2)
  expect([both.checked, both.warnings.map((w) => w.warning.code)]).toEqual(['all', ['WRN-90002']])
})

test('OFF-01/S88 what no pharmacist confirmed still warns, and says so with the answer, as does the missing data of groups', () => {
  const unsure = lookIn({ ...data, products: data.products.map((p) => ({ ...p, isChecked: false })) })
  expect([here, unsure].map((all) => { const { checked, isConfirmed, warnings } = all.ofTopic('madeup_topic', 1); return [checked, isConfirmed, warnings.length, all.inProduct(1).isConfirmed] })).toEqual([['all', true, 1, true], ['all', false, 1, false]])
  expect([here.ofTopic('madeup_topic', 99).isConfirmed, here.knowsGroupMembers, lookIn({ ...data, knowsGroupMembers: true }).knowsGroupMembers]).toEqual([false, false, true])
})

test.each<[string, string, number[], string[]]>([
  ['the English name', 'madeupine a', [1], []], ['the Thai name', 'สมมติ ก', [1], []], ['another name', 'shamsalt', [1], []], ['one letter wrong', 'shamsolt', [1], ['name']],
  ['the keyboard in the other language', 'ห้ฟทหฟสะ', [1], ['other_layout']], ['nothing like it', 'zzz', [], []],
])('OFF-01/S89 an ingredient is found by %s', (_, typed, ids, near) => {
  const { hits } = searchIn(data)(typed)
  expect([hits.map((h) => h.ingredient.id), hits.flatMap((h) => h.nearBecause)]).toEqual([ids, near])
})
test('OFF-01/S307 the whole of any name of an ingredient is that ingredient, before a mixture and before what begins with it', () => {
  const ingredients = [made(1, { nameEn: 'Shamins B1, B2, C' }), made(2, { nameEn: 'Shamin B1 forte' }), made(3, { nameEn: 'Zeta', nameTh: 'สมมติ', otherNames: ['Old', 'Shamin B1', 'Zeta salt'] }), made(4, { nameEn: 'Zeta salt tribasic' }), made(5, { nameEn: 'Ziota', otherNames: ['Shamin B1'] }), made(6, { nameEn: 'ก สมมติ' })]
  const search = searchIn({ ...data, ingredients })
  const idsOf = (typed: string) => search(typed).hits.map((h) => h.ingredient.id)
  expect(['shamin b1', 'zeta salt', 'zeta', 'สมมติ', 'old'].map(idsOf)).toEqual([[3, 5, 2, 1], [3, 4], [3, 4], [3, 6], [3]])
})
