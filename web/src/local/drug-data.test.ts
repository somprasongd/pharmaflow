// @vitest-environment happy-dom
import { checkSale, type SaleBill, type SaleFacts } from '@pharmaflow/rules'
import { expect, test } from 'vitest'
import type { DrugData, InteractionsInSet, PatientTopic } from '@/api/api.gen.schemas'
import { codesOf, lookIn, readDrugs, searchIn } from './drug-data'
import { drugSet, interactions, made, patientTopics } from './drug-sample'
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
test('OFF-01/S330 the whole of any name of an ingredient is that ingredient, before a mixture and before what begins with it', () => {
  const ingredients = [made(1, { nameEn: 'Shamins B1, B2, C' }), made(2, { nameEn: 'Shamin B1 forte' }), made(3, { nameEn: 'Zeta', nameTh: 'สมมติ', otherNames: ['Old', 'Shamin B1', 'Zeta salt'] }), made(4, { nameEn: 'Zeta salt tribasic' }), made(5, { nameEn: 'Ziota', otherNames: ['Shamin B1'] }), made(6, { nameEn: 'ก สมมติ' })]
  const search = searchIn({ ...data, ingredients })
  const idsOf = (typed: string) => search(typed).hits.map((h) => h.ingredient.id)
  expect(['shamin b1', 'zeta salt', 'zeta', 'สมมติ', 'old'].map(idsOf)).toEqual([[3, 5, 2, 1], [3, 4], [3, 4], [3, 6], [3]])
})

const wrongRule = (more: object, pairs?: unknown): Partial<InteractionsInSet> => ({ rules: [{ ...interactions.rules[1]!, ...more, ...(pairs !== undefined && { cases: [{ ...interactions.rules[1]!.cases[0]!, pairs: pairs as number[][] }] }) }] })
test.each<[string, string, Partial<InteractionsInSet>]>([
  ['two rules with one code', '.rules.1.code', { rules: [interactions.rules[0]!, interactions.rules[0]!] }],
  ['one that is not here', '.rules.0.cases.0.pairs.0', wrongRule({}, [[1, 77]])],
  ['one that is here only by the number that was merged', '.rules.0.cases.0.pairs.1', wrongRule({}, [[1, 2], [2, 91]])],
  ['one with itself', '.rules.0.cases.0.pairs.0', wrongRule({}, [[1, 1]])],
  ['three in a pair', '.rules.0.cases.0.pairs.0', wrongRule({}, [[1, 2, 3]])],
  ['no severity', '.rules.0.severity', wrongRule({ severity: undefined })],
  ['an empty text of its own', '.rules.0.cases.0.effectTh', wrongRule({ cases: [{ ...interactions.rules[1]!.cases[0]!, effectTh: '' }] })],
  ['a gap of one that is not here', '.gaps.0.ingredientIds', { gaps: [{ saidTh: 'x', ingredientIds: [1, 77] }] }],
  ['no gaps', '.gaps', { gaps: undefined as never }],
])('OFF-01/S346 nothing is taken with %s', (_, where, more) => {
  expect(wrongIn({ interactions })).toBeNull()
  expect(wrongIn({ interactions: { ...interactions, ...more } })).toBe(`.data.interactions${where}`)
})

const paired = lookIn({ ...data, ingredients: [...data.ingredients, made(5)], interactions }).interactions!
test('OFF-01/S344 every rule about two, with the words that the pair has itself, whichever is asked first and by a number that was merged', () => {
  const both = paired.between(1, 2)
  expect(both).toEqual([
    { code: 'INT-90001', severity: 'stop', effect: 'ผลสมมติ INT-90001', management: 'วิธีเฉพาะคู่สมมติ', applies: 'ชนิดกินสมมติ', isChecked: false, sides: [{ ingredientId: 2, areas: ['systemic'] }, { ingredientId: 1, areas: ['systemic', 'local'] }] },
    { code: 'INT-90002', severity: 'avoid', effect: 'ผลเฉพาะคู่สมมติ', management: 'วิธีสมมติ INT-90002', applies: null, isChecked: false, sides: [{ ingredientId: 1, areas: ['systemic'] }, { ingredientId: 2, areas: ['systemic'] }] },
  ])
  expect([paired.between(2, 1), paired.between(91, 2), paired.between(2, 91)]).toEqual([both, both, both])
  expect([[1, 4], [4, 2]].map(([a, b]) => paired.between(a!, b!).map((r) => `${r.code} ${r.severity} ${r.management}`))).toEqual([['INT-90001 avoid วิธีสมมติ INT-90001'], ['INT-90001 avoid วิธีสมมติ INT-90001']])
  expect([[1, 3], [1, 1], [1, 91], [1, 77], [77, 78]].map(([a, b]) => paired.between(a!, b!))).toEqual([[], [], [], [], []])
})
test('OFF-01/S345 a document was read about one that is in a pair or in a gap, whatever was read for warnings', () => {
  const [one, other] = ['ห้ามใช้กับยากลุ่มสมมติ', 'ห้ามใช้กับยาสมมติอื่น']
  // 2 has no document for warnings, and 5 has one.
  expect([1, 91, 2, 3, 4, 5, 77].map((id) => { const { hasSources, notCovered } = paired.gapsOf(id); return [id, hasSources, ...notCovered] }))
    .toEqual([[1, true, one], [91, true, one], [2, true], [3, true, one, other], [4, true], [5, false], [77, false]])
})

test('OFF-01/S345 a pair with the document of another drug still warns, and is no document about the two', () => {
  const [rule] = interactions.rules
  const borrowed = { ...rule!, code: 'INT-90003', cases: [{ ...rule!.cases[0]!, pairs: [[4, 5]], isNamedInSource: false }] }
  const its = lookIn({ ...data, ingredients: [...data.ingredients, made(5)], interactions: { ...interactions, rules: [...interactions.rules, borrowed] } }).interactions!
  expect([its.between(4, 5).map((each) => each.code), its.gapsOf(5), its.gapsOf(4)]).toEqual([['INT-90003'], { hasSources: false, notCovered: [] }, { hasSources: true, notCovered: [] }])
})

/** What the rules say of interactions in a bill with these two products. */
function said(its: Parameters<typeof lookIn>[0], ...ids: number[]) {
  const bill = { id: 'b', rulesVersion: 1, sellerId: 1, receiver: null, buyer: null, isForAnother: null, isMember: false, discount: null, answers: null, lines: ids.map((id) => ({
    productId: id, unitId: 1, quantity: 1, baseUnits: 1, picked: null, newLotExpiresOn: null, unitRetiredAt: null, cost: null, overrideSatang: null, prices: [],
    product: { kind: 'drug', legalClass: 'general', needsPharmacist: false, namedLikeDrug: false, isInfantFormula: false, isForSale: true, hasIngredient: true },
  })) } as unknown as SaleBill
  const facts = { today: '2026-06-15', at: 0, lots: [], staff: [], onDuty: [], posts: [], codes: codesOf(its), drugs: lookIn(its) } as unknown as SaleFacts
  return checkSale(bill, facts).findings.filter((f) => f.because.startsWith('interaction_')).map((f) => [f.because, f.interaction?.code, f.interaction?.management].filter(Boolean).join(' '))
}
test('OFF-01/S349 OFF-01/S347 a bill with two drugs that do not go together says so from the set, and without the data that there is none', () => {
  const [read, { interactions: _, ...older }] = [readDrugs(JSON.parse(JSON.stringify({ ...drugs, data: { ...data, interactions } }))).its!.data!, data]
  expect(said(read, 1, 7)).toEqual(expect.arrayContaining(['interaction_stop_unchecked INT-90001 วิธีเฉพาะคู่สมมติ']))
  expect(said(read, 1, 7).join()).not.toContain('interaction_no_data')
  const sent = readDrugs({ ...drugs, data: older })
  expect([sent.where, sent.its?.data?.interactions]).toEqual([null, null])
  for (const without of [older, sent.its!.data!]) {
    expect([lookIn(without).interactions, lookIn(without).ofTopic('madeup_topic', 1).warnings.length]).toEqual([null, 1])
    expect(said(without, 1, 7).join()).toContain('interaction_no_data')
  }
  // Empty is something else: nothing was read about any of them.
  expect([lookIn(data).interactions!.gapsOf(1), said(data, 1, 7).join().includes('interaction_no_data')]).toEqual([{ hasSources: false, notCovered: [] }, false])
})

const asked = lookIn({ ...data, patientTopics })
test('OFF-01/S353 every warning about a patient comes with its ages, its trimesters and who may become pregnant, and none is left out', () => {
  const read = readDrugs(JSON.parse(JSON.stringify({ ...drugs, data: { ...data, patientTopics } })))
  expect([read.where, read.its?.data?.patientTopics]).toEqual([null, patientTopics])
  expect(asked.ofPatientTopic('madeup_state', 1)).toEqual({ checked: 'all', isConfirmed: true, warnings: patientTopics[0]!.warnings.map((warning) => ({ warning, ingredientId: 1 })), gaps: [] })
  expect(asked.ofPatientTopic('madeup_age', 1).warnings.map(({ warning: w }) => [w.minAgeMonths, w.maxAgeMonths])).toEqual([[null, 24], [24, 144]])
  expect(asked.patientTopics).toEqual([{ code: 'madeup_state', nameTh: 'ภาวะสมมติ', kind: 'state' }, { code: 'madeup_age', nameTh: 'อายุสมมติ', kind: 'age' }])
})
test.each<[string, string, number, string, number, string[]]>([
  ['for another form', 'madeup_state', 2, 'part', 0, ['1 other_area']],
  ['nothing in it', 'madeup_state', 3, 'all', 0, []],
  ['nobody knows what is in it', 'madeup_state', 4, 'none', 0, ['null unknown']],
  ['nobody knows where it works, and two more in it', 'madeup_state', 6, 'part', 2, ['1 area_unknown', '2 no_sources', '3 not_covered']],
  ['no document was read about it', 'madeup_age', 7, 'none', 0, ['2 no_sources']],
  ['it was looked for, and there is nothing', 'madeup_state', 8, 'all', 0, []],
  ['a product that is not here', 'madeup_state', 99, 'none', 0, ['null not_here']],
  ['a topic that is not here', 'sham', 1, 'none', 0, ['null no_topic']],
  ['one of allergies', 'madeup_topic', 1, 'none', 0, ['null no_topic']],
])('OFF-01/S353 OFF-01/S354 a patient and a product: %s', (_, code, id, checked, warned, gaps) => {
  const its = asked.ofPatientTopic(code, id)
  expect([its.checked, its.warnings.length, its.gaps.map((g) => `${g.ingredientId} ${g.why}`)]).toEqual([checked, warned, gaps])
})
test('OFF-01/S359 a warning for another form is told of beside one that counts, and an allergy needs one that counts', () => {
  const [topic] = patientTopics
  const [late, always] = topic!.warnings
  const local = { ...late!, warnsAgainst: [{ ingredientId: 1, areas: ['eye'], isNamedInSource: true }] }
  const its = lookIn({ ...data, patientTopics: [{ ...topic!, warnings: [local, always!] }], allergyTopics: [{ ...data.allergyTopics[0]!, warnings: [local, always!] }] })
  const short = ({ checked, warnings, gaps }: ReturnType<typeof its.ofTopic>) => [checked, warnings.map((w) => w.warning.code), gaps.map((g) => `${g.ingredientId} ${g.why}`)]
  // 1 works in the whole body, and 2 in the eye. What nobody knows of 6 counts all.
  expect([1, 2].map((id) => short(its.ofPatientTopic('madeup_state', id)))).toEqual([['part', ['WRN-90012'], ['1 other_area']], ['part', ['WRN-90011'], ['1 other_area']]])
  expect(short(its.ofPatientTopic('madeup_state', 6))).toEqual(['part', ['WRN-90011', 'WRN-90012'], ['1 area_unknown', '2 no_sources', '3 not_covered']])
  expect([1, 2].map((id) => short(its.ofTopic('madeup_topic', id)))).toEqual([['all', ['WRN-90012'], []], ['all', ['WRN-90011'], []]])
})
test('OFF-01/S355 without the data about patients that is what it says, and the rest is checked as before', () => {
  const { patientTopics: _, ...older } = { ...data, interactions }
  const sent = readDrugs({ ...drugs, data: older })
  expect([sent.where, sent.its?.data?.patientTopics]).toEqual([null, null])
  for (const without of [older, sent.its!.data!]) {
    const its = lookIn(without)
    expect([its.patientTopics, its.ofPatientTopic('madeup_state', 1)]).toEqual([null, nothing('no_data', true)])
    expect([its.ofTopic('madeup_topic', 1).warnings.length, its.interactions!.between(1, 2).length]).toEqual([1, 2])
  }
  // Empty is something else.
  expect([here.patientTopics, here.ofPatientTopic('madeup_state', 1).gaps[0]!.why]).toEqual([[], 'no_topic'])
})
const wrongTopic = (more: Partial<PatientTopic>, warning?: object): PatientTopic[] => [{ ...patientTopics[0]!, ...more, ...(warning && { warnings: [{ ...patientTopics[0]!.warnings[0]!, ...warning }] }) }]
test.each<[string, string, PatientTopic[]]>([
  ['two topics with one code', '.1.code', [patientTopics[0]!, patientTopics[0]!]],
  ['a kind that is not known', '.0.kind', wrongTopic({ kind: 'general' as never })],
  ['a gap of one that is not here', '.0.notCoveredIngredientIds', wrongTopic({ notCoveredIngredientIds: [77] })],
  ['a warning against one that is not here', '.0.warnings.0.warnsAgainst.0.ingredientId', wrongTopic({}, { warnsAgainst: [{ ingredientId: 77, areas: ['eye'], isNamedInSource: true }] })],
  ['no word of the age', '.0.warnings.0.maxAgeMonths', wrongTopic({}, { maxAgeMonths: undefined })],
  ['an age that ends before it begins', '.0.warnings.0.maxAgeMonths', wrongTopic({}, { minAgeMonths: 24, maxAgeMonths: 24 })],
  ['no trimester at all', '.0.warnings.0.trimesters', wrongTopic({}, { trimesters: [] })],
  ['a fourth trimester', '.0.warnings.0.trimesters', wrongTopic({}, { trimesters: [3, 4] })],
])('OFF-01/S356 nothing is taken with %s', (_, where, topics) => { expect(wrongIn({ patientTopics: topics })).toBe(`.data.patientTopics${where}`) })
