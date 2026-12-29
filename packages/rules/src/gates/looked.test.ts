import { expect, test } from 'vitest'
import { lookedAt, nothingAsked, type SaleBill, type SaleFacts } from '../index'

// Every product and answer here is made up.
const dangerous = { kind: 'drug', legalClass: 'dangerous', needsPharmacist: false, namedLikeDrug: false, isInfantFormula: false, hasIngredient: true }
const general = { ...dangerous, legalClass: 'general' }
const soap = { ...dangerous, kind: 'household', legalClass: null, hasIngredient: false }
const warned = { severity: 'stop', messageTh: 'ข้อความสมมติ' }
/** What a device knows, by product: 1 and 2 whole, and nothing of any other. */
const names: Record<number, string> = { 1: 'Madeup 1', 95: 'Brompheniramine', 155: 'Chlorpheniramine', 203: 'Cyproheptadine', 221: 'Dextromethorphan', 238: 'Dimenhydrinate', 242: 'Diphenhydramine', 252: 'Doxylamine', 355: 'Hydroxyzine', 605: 'Promethazine', 752: 'Tramadol', 764: 'Triprolidine', 788: 'Warfarin' }
const register = (id: number) => (names[id] ? { id, nameEn: names[id], isGroup: false } : null)
const knows = (known: string, ingredients: object[] = [register(1)!]) => ({ known, ingredients, isConfirmed: true })
const drugs = {
  ingredient: register, inProduct: (id: number) => (id < 3 ? knows('complete') : knows('not_here', [])), ofTopic: () => ({ warnings: [], gaps: [] }),
  interactions: { between: () => [], gapsOf: () => ({ hasSources: true, notCovered: [] }) }, patientTopics: [], ofPatientTopic: () => ({ warnings: [], gaps: [] }),
}
const said = (products: object[], facts: object = { drugs }, answers: unknown = nothingAsked) => lookedAt({ lines: products.map((product, i) => ({ productId: i + 1, product })), answers } as unknown as SaleBill, facts as SaleFacts)
const gates = (...of: Parameters<typeof said>) => said(...of)?.lines.map((l) => l && `${l.gates.join(' ')}, ${l.ingredients}`).join(' | ')
const allAre = (is: string) => Object.fromEntries(Object.keys(nothingAsked).map((topic) => [topic, { is }]))

test('BIL-01/S199 only the gates that the rules can look at with this product and data', () => {
  expect([gates([dangerous]), gates([general]), gates([soap, dangerous]), gates([{ ...general, needsPharmacist: true }])]).toEqual(['5 6 7 8 25 26, 1', '6 7 8 25, 1', ' | 5 6 7 8 25 26, 1', '5 6 7 8 25 26, 1'])
  expect([gates([{ ...soap, kind: 'herbal', hasIngredient: true }]), gates([{ ...soap, kind: 'supplement', hasIngredient: true }])]).toEqual(['6 7 8 25, 1', '6 7 8 25, 1'])
  for (const none of [undefined, null, {}, 'x']) expect([gates([dangerous], { drugs: none }), gates([general], { drugs: none })]).toEqual(['5, 0', ', 0'])
  for (const part of ['interactions', 'patientTopics', 'ofPatientTopic']) expect(gates([dangerous], { drugs: { ...drugs, [part]: null } }), part).toBe('5 6 25 26, 1')
})

test('BIL-01/S199 of a product that the device does not know whole it says so, and the other lines stay', () => {
  for (const [is, count] of [[knows('not_here', []), 0], [knows('unknown', []), 0], [knows('complete', []), 0], [knows('partial'), 1], [knows('none', []), 0]] as const) {
    const its = { drugs: { ...drugs, inProduct: (id: number) => (id === 1 ? is : knows('complete')) } }
    expect([gates([dangerous, dangerous], its), gates([general, dangerous], its)], is.known).toEqual([`5, ${count} | 5 6 7 8 25 26, 1`, `, ${count} | 5 6 7 8 25 26, 1`])
  }
  expect(gates([dangerous], { drugs: { ...drugs, ingredient: () => null } }), 'it cannot tell which one tramadol is').toBe('5 6 7 8, 1')
  expect(gates([{ ...general, hasIngredient: false }], { drugs: { ...drugs, inProduct: () => knows('none', []) } }), 'surely nothing in it').toBe('6 7 8 25, 0')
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
