import { expect, test } from 'vitest'
import { lookedAt, nothingAsked, type SaleBill, type SaleFacts } from '../index'

// Every product and answer here is made up.
const dangerous = { kind: 'drug', legalClass: 'dangerous', needsPharmacist: false, namedLikeDrug: false, isInfantFormula: false, hasIngredient: true }
const general = { ...dangerous, legalClass: 'general' }
const soap = { ...dangerous, kind: 'household', legalClass: null, hasIngredient: false }
const warned = { severity: 'stop', messageTh: 'ข้อความสมมติ' }
const drugs = {
  ingredient: () => null, inProduct: () => ({ known: 'complete', ingredients: [], isConfirmed: true }), ofTopic: () => ({ warnings: [], gaps: [] }),
  interactions: { between: () => [], gapsOf: () => ({ hasSources: true, notCovered: [] }) }, patientTopics: [], ofPatientTopic: () => ({ warnings: [], gaps: [] }),
}
const said = (products: object[], facts: object = { drugs }, answers: unknown = nothingAsked) => lookedAt({ lines: products.map((product, i) => ({ productId: i + 1, product })), answers } as unknown as SaleBill, facts as SaleFacts)
const gates = (...of: Parameters<typeof said>) => said(...of)?.gates.join(' ')
const allAre = (is: string) => Object.fromEntries(Object.keys(nothingAsked).map((topic) => [topic, { is }]))

test('BIL-01/S199 only the gates that the rules can look at with these products and data', () => {
  expect([gates([dangerous]), gates([general]), gates([soap, dangerous]), gates([{ ...general, needsPharmacist: true }])]).toEqual(['5 6 7 8 25 26', '6 7 8 25', '5 6 7 8 25 26', '5 6 7 8 25 26'])
  expect([gates([{ ...soap, kind: 'herbal' }]), gates([{ ...soap, kind: 'supplement', hasIngredient: null }])]).toEqual(['6 7 8 25', '6 7 8 25'])
  for (const none of [undefined, null, {}, 'x']) expect([gates([dangerous], { drugs: none }), gates([general], { drugs: none })]).toEqual(['5', ''])
  for (const part of ['interactions', 'patientTopics', 'ofPatientTopic']) expect(gates([dangerous], { drugs: { ...drugs, [part]: null } }), part).toBe('5 6 25 26')
})

test('BIL-01/S199 BIL-01/S200 the gates do not tell what was answered or found, and nothing else is there', () => {
  const plain = said([dangerous])
  const answers = { ...nothingAsked, pregnancy: { is: 'yes' }, allergies: { is: 'yes', these: [{ text: 'แพ้สมมติ' }] } }
  const finds = { ...drugs, ofTopic: () => ({ warnings: [warned], gaps: [{ why: 'no_topic' }] }), ofPatientTopic: () => ({ warnings: [{ ingredientId: 1, warning: warned }], gaps: [] }) }
  expect(said([dangerous], { drugs: finds }, answers)).toEqual({ ...plain, asked: 'some' })
  expect(said([dangerous], { drugs: finds }, { ...nothingAsked, g6pd: { is: 'none' } })).toEqual({ ...plain, asked: 'some' })
})

test('BIL-01/S200 whether all, some or nothing was asked, and not knowing is an answer', () => {
  const asked = (answers: unknown) => said([dangerous], { drugs }, answers)?.asked
  expect([asked(nothingAsked), asked(null), asked(allAre('unknown')), asked({ ...allAre('none'), age: { is: 'yes', years: 30, months: null } }), asked({ ...allAre('unknown'), medicines: { is: 'not_asked' } }), asked({ ...allAre('unknown'), medicines: { is: 'made up' } })]).toEqual(['none', 'none', 'all', 'all', 'some', 'some'])
  expect(said([soap])).toBeNull()
})
