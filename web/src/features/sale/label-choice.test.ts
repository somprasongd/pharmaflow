// @vitest-environment happy-dom
import { expect, test } from 'vitest'
import type { KeptBill } from '@/local/bill'
import { someLabel } from '@/local/label-sample'
import type { LabelsHere } from '@/local/label-store'
import type { DrugLabel } from '@/local/label-words'
import { drug, goods, setOf, thing } from '@/samples/sale'
import { choicesOf, drugsIn, textsOf, type Age } from './label-choice'

// Every text and age limit is made up.
const any = { minAgeMonths: null, maxAgeMonths: null }
const [adult, child, plain, all] = [someLabel('ADULT', { ...any, audience: 'adult' }), someLabel('CHILD', { audience: 'child', minAgeMonths: 24 }), someLabel('PLAIN', any), someLabel('SECOND', any)]
const often = someLabel('OFTEN', { ...any, lines: [{ field: 'frequency', text: 'ความถี่สมมติ' }] })
const here = (labels: DrugLabel[], toChoose: DrugLabel[] = []): LabelsHere => ({ is: 'known', labels, toChoose, noneBecause: null, asOf: 1 })
const of = (years: number, months: number | null = null): Age => ({ years, months })
/** What may be chosen, and what is chosen for them. */
function choose(age: Age | null | undefined, labels: DrugLabel[], toChoose?: DrugLabel[]) {
  const { exact, unsure, auto } = choicesOf(here(labels, toChoose), age)
  return [[...exact, ...unsure].map(({ code }) => code).join(' '), auto?.code]
}
const bill = (...lines: [number, string][]) => ({ content: { lines: lines.map(([product, name]) => ({ product, name })) } }) as KeptBill

test('LBL-01/S4 LBL-01/S5 LBL-01/S20 one label is used, of more those for the age are left, and what is no age chooses nothing', () => {
  for (const its of [adult, child, plain]) expect(choose(null, [its])).toEqual([its.code, its.code])
  expect(choose(null, [adult, child])).toEqual(['ADULT CHILD', undefined])
  expect(choose(undefined, [adult, child, plain], [adult, all])).toEqual(['PLAIN SECOND', undefined])
  expect(choose(of(30), [adult, child])).toEqual(['ADULT', 'ADULT'])
  expect(choose(of(8), [adult, child])).toEqual(['CHILD', 'CHILD'])
  expect(choose(of(30), [adult, plain, all])).toEqual(['ADULT PLAIN SECOND', undefined])
  expect(choicesOf(undefined, null)).toEqual({ exact: [], unsure: [], auto: undefined, isLeftOut: false })
})

test('LBL-01/S5 LBL-01/S6 nobody under 12 years gets a label for adults, and nobody one of another age', () => {
  for (const age of [of(0, 3), of(11), of(11, 11)]) expect(choose(age, [adult], [adult])).toEqual(['', undefined])
  expect(choicesOf(here([adult]), of(11)).isLeftOut).toBe(true)
  expect(choose(of(12), [adult, child])).toEqual(['ADULT', 'ADULT'])
  // From 24 months on, and below 144.
  expect([of(1, 11), of(2, 0), of(11), of(12)].map((age) => choose(age, [child])[1])).toEqual([undefined, 'CHILD', 'CHILD', undefined])
  // Nobody said the months, and the limit is within that year.
  const from30 = someLabel('FROM30', { audience: 'child', minAgeMonths: 30 })
  expect([of(1), of(2), of(2, 5), of(2, 6)].map((age) => choose(age, [from30]))).toEqual([['', undefined], ['FROM30', undefined], ['', undefined], ['FROM30', 'FROM30']])
  expect(choose(of(12), [someLabel('NO-LIMIT', { ...any, audience: 'child' })])).toEqual(['', undefined])
  // One for adults that names an age of a child is still for adults.
  expect(choose(of(11), [someLabel('LOW', { audience: 'adult', minAgeMonths: 120, maxAgeMonths: null })])).toEqual(['', undefined])
})

test('LBL-01/S7 LBL-01/S8 what does not say for whom it is and how often to take it is chosen by a person for a child, and so is one of a strength that nobody confirmed', () => {
  const dose = someLabel('DOSE', { ...any, hasDose: true, lines: [{ field: 'dose', text: 'ขนาดสมมติ' }] })
  for (const its of [often, dose]) expect([choose(of(5), [its]), choose(of(12), [its])]).toEqual([[its.code, undefined], [its.code, its.code]])
  expect(choose(of(5), [plain])).toEqual(['PLAIN', 'PLAIN'])
  for (const age of [null, of(30)]) expect(choose(age, [], [plain])).toEqual(['PLAIN', undefined])
})

test('LBL-01/S42 OFF-01/S382 what the pharmacist chose comes first and is used, for them and never for a child what is for adults', () => {
  type Slot = [string, DrugLabel['audience'], string?]
  const pick = (age: Age | null, labels: DrugLabel[], unsure: DrugLabel[], ...slots: Slot[]) => {
    const { auto, ...its } = choicesOf({ ...here(labels, unsure), chosen: slots.map(([code, audience, symptom = null]) => ({ code, audience, symptom })) } as LabelsHere, age)
    return [[...its.exact, ...its.unsure].map(({ code }) => code).join(' '), auto?.code]
  }
  for (const age of [null, of(30)]) expect(pick(age, [plain, all], [], ['SECOND', 'any'])).toEqual(['SECOND PLAIN', 'SECOND'])
  expect(pick(of(30), [plain], [all], ['SECOND', 'any'])).toEqual(['PLAIN SECOND', 'SECOND']) // its strength was confirmed by who chose it
  const both: Slot[] = [['PLAIN', 'any'], ['ADULT', 'adult'], ['CHILD', 'child']]
  expect([of(30), of(8), null].map((age) => pick(age, [all, plain, adult, child], [], ...both)[1])).toEqual(['ADULT', 'CHILD', 'PLAIN'])
  // The age wins, whatever was chosen.
  for (const slot of ['any', 'adult', 'child'] as const) expect(pick(of(8), [adult, child], [], ['ADULT', slot])).toEqual(['CHILD', 'CHILD'])
  expect(pick(of(8), [adult], [], ['ADULT', 'any'])).toEqual(['', undefined])
  expect(pick(of(8), [plain], [], ['PLAIN', 'adult'])).toEqual(['PLAIN', undefined])
  expect(pick(of(5), [often, all], [], ['OFTEN', 'child'])).toEqual(['OFTEN SECOND', undefined])
  // Nobody knows the age.
  for (const slot of ['any', 'adult'] as const) expect(pick(null, [adult, child], [], ['ADULT', slot])).toEqual(['ADULT CHILD', undefined])
  expect(pick(null, [adult], [], ['ADULT', 'any'])).toEqual(['ADULT', 'ADULT'])
  // For a symptom a person chooses.
  expect(pick(of(30), [plain], [], ['PLAIN', 'any', 'อาการสมมติ'])).toEqual(['PLAIN', undefined])
  expect(pick(of(30), [all, plain], [], ['PLAIN', 'any', 'อาการสมมติ'], ['SECOND', 'any'])).toEqual(['SECOND PLAIN', 'SECOND'])
})

test('OFF-01/S388 while this device does not know what the shop chose nothing comes up by itself, also of one label, and all that fit the age may be chosen', () => {
  for (const [labels, unsure, forChild] of [[[plain], [], 'PLAIN'], [[plain, all], [], 'PLAIN SECOND'], [[], [plain], 'PLAIN'], [[plain, adult], [], 'PLAIN']] as const) {
    for (const age of [of(5), of(30), null]) {
      const { exact, unsure: others, auto } = choicesOf({ ...here([...labels], [...unsure]), chosen: null } as LabelsHere, age)
      expect([[...exact, ...others].map(({ code }) => code).join(' '), auto]).toEqual([age?.years === 5 ? forChild : [...labels, ...unsure].map(({ code }) => code).join(' '), undefined])
    }
  }
})

const own = (audience: DrugLabel['audience'], ages: Partial<DrugLabel> = any) => someLabel('OWN-1', { ...any, audience, isChecked: true, ...ages })
const auto = (age: Age | null, labels: DrugLabel[], ...whom: DrugLabel['audience'][]) => choicesOf({ ...here(labels), chosen: whom.map((audience) => ({ code: 'OWN-1', audience, symptom: null, version: 1 })) } as LabelsHere, age)
test('OFF-01/S392 what the shop wrote without an age comes up for no child, chosen or not, and what is for adults is not even offered', () => {
  for (const labels of [[own('any')], [own('child')]]) for (const whom of [[], ['any'], ['child']] as const) {
    expect(auto(of(5), labels, ...whom)).toMatchObject({ exact: labels, auto: undefined })
    expect(auto(of(5), [...labels, plain], ...whom).auto).toBeUndefined()
  }
  expect(auto(of(5), [own('child', { minAgeMonths: 24 }), plain], 'child').auto?.code).toBe('OWN-1')
  expect(auto(of(5), [own('any'), plain], 'adult').auto).toBeUndefined()
  expect(auto(of(5), [own('adult'), plain], 'any', 'adult')).toMatchObject({ exact: [plain], isLeftOut: true })
  for (const age of [of(30), null]) expect(auto(age, [own('any'), plain], 'any').auto?.code).toBe('OWN-1')
  expect([auto(of(30), [own('any')]).auto?.code, auto(of(30), [own('any'), plain]).auto]).toEqual(['OWN-1', undefined])
})

test('LBL-01/S1 LBL-01/S9 a drug is whatever is not surely none, and nothing is said of one that has another name now', () => {
  const herb = thing(20, 'Demo Herb (สมมติ)', { product: { ...drug.product, legalClass: 'general' } })
  const set = setOf([...goods, drug, herb])
  expect(drugsIn(bill([1, goods[0]!.tradeName]), set)).toEqual([])
  expect(drugsIn(bill([1, goods[0]!.tradeName], [10, drug.tradeName], [20, herb.tradeName], [10, 'ชื่อเดิมสมมติ'], [77, 'ไม่มีแล้วสมมติ']), set).map(({ at, product, isOfLaw }) => [at, product?.id, isOfLaw])).toEqual([[1, 10, true], [2, 20, false], [3, undefined, true], [4, undefined, true]])
})

test('LBL-01/S11 the lines of one field stand together, and what a label does not say stays empty', () => {
  expect(textsOf(someLabel('TWO', { lines: [{ field: 'warning', text: 'หนึ่ง ' }, { field: 'used_for', text: 'ใช้' }, { field: 'warning', text: 'สอง' }] }))).toEqual({ used_for: 'ใช้', dose: '', frequency: '', meal: '', warning: 'หนึ่ง สอง' })
})
