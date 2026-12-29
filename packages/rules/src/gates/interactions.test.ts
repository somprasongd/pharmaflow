import { expect, test } from 'vitest'
import { checkSale, isToSee, nothingAsked, topics, whatStops, whyLost, type DrugFacts, type Finding, type Interaction, type InteractionFacts, type SaleBill, type SaleFacts } from '../index'

// Every drug, effect and piece of advice here is made up.
const [assistant, pharmacist, away] = [1, 2, 3]
const ingredient = (id: number) => (id > 0 && id < 900 ? { id: id === 91 ? 1 : id, nameEn: `Madeup ${id === 91 ? 1 : id}`, isGroup: false } : null)
const rule = (a: number, b: number, severity: string, more: Partial<Interaction> & { on?: [string[], string[]] } = {}): Interaction => {
  const { on = [['systemic'], ['systemic']], ...its } = more
  return { code: `R${a}-${b}`, severity, effect: `ผลสมมติ ${a}-${b}`, management: `วิธีสมมติ ${a}-${b}`, applies: null, isChecked: true, sides: [{ ingredientId: a, areas: on[0] }, { ingredientId: b, areas: on[1] }], ...its }
}
/** gaps: what is said of an ingredient, or null when no document was read. */
const dataOf = (rules: Interaction[], gaps: Record<number, string[] | null> = {}): InteractionFacts => ({
  between: (a, b) => rules.filter((r) => [a, b].every((id) => r.sides.some((s) => ingredient(s.ingredientId)?.id === id))),
  gapsOf: (id) => ({ hasSources: gaps[id] !== null, notCovered: gaps[id] ?? [] }),
})

/** has: the ingredients. id: when it is not the next number. area null: not known. */
interface Line { has: number[]; id?: number; area?: string | null; known?: string; isConfirmed?: boolean; kind?: string }
interface More { medicines?: unknown; interactions?: unknown; answers?: object }
const none = Object.fromEntries(topics.map((topic) => [topic, { is: 'none' }]))
function sold(lines: Line[], rules: Interaction[], { medicines = { is: 'none' }, ...more }: More = {}) {
  const idOf = (l: Line) => l.id ?? lines.indexOf(l) + 1
  const bill = {
    id: 'bill', rulesVersion: 1, sellerId: pharmacist, receiver: 'made up', buyer: null, isForAnother: null, isMember: false, discount: null, answers: { ...none, age: { is: 'yes', years: 30, months: null }, medicines, ...more.answers },
    lines: lines.map((l) => ({
      productId: idOf(l), unitId: 1, quantity: 1, baseUnits: 1, picked: null, newLotExpiresOn: null, unitRetiredAt: null, cost: null, overrideSatang: null, prices: [{ kind: 'retail', minQty: 1, satang: 100, isTotal: false, isCancelled: false, startsAt: 0 }],
      product: { kind: l.kind ?? 'drug', legalClass: l.kind ? null : 'general', needsPharmacist: false, namedLikeDrug: false, isInfantFormula: false, isForSale: true, hasIngredient: l.known === 'none' ? false : l.known === 'unknown' ? null : true },
    })),
  } as unknown as SaleBill
  const drugs: DrugFacts = {
    ingredient, ofTopic: () => ({ warnings: [], gaps: [] }), interactions: ('interactions' in more ? more.interactions : dataOf(rules)) as InteractionFacts,
    inProduct: (id) => { const { has, known = 'complete', area = 'systemic', isConfirmed = true } = lines.find((l) => idOf(l) === id)!; return { known, area, isConfirmed, ingredients: has.map((each) => ingredient(each)!) } },
  }
  const facts = {
    today: '2026-06-15', at: 0, lots: lines.map((l) => ({ id: idOf(l), productId: idOf(l), expiresOn: '2026-12-31', sellable: 9_999, quarantined: 0, toDestroy: 0 })), needsShift: false, isShiftOpen: true, isOnCredit: false, sellerPinAt: 0, seesCost: false, ceiling: 0,
    staff: [assistant, pharmacist, away].map((id) => ({ id, mayDispense: id !== assistant, mayExceedDiscount: true })), onDuty: [pharmacist], posts: [{ staffId: pharmacist, type: 'in_charge', startsOn: '2026-01-01', endsOn: null, notifiedOn: null }],
    codes: { ingredients: new Set([1, 91, 2, 3, 4, 5]), groups: new Set(), conditions: new Set() }, drugs,
  } as unknown as SaleFacts
  const checked = checkSale(bill, facts)
  const its = checked.findings.filter((f) => f.because.startsWith('interaction_'))
  return { bill, facts, seal: checked.seal!, all: checked.findings, its, pairs: its.filter((f) => f.interaction), gaps: its.filter((f) => !f.interaction) }
}
const words = (all: Finding[]) => all.map((f) => `${f.gate} ${f.outcome} ${f.because} ${f.by} ${f.lines.join('')}${f.interaction ? ` ${f.interaction.inBill.id}-${f.interaction.other.id} ${f.interaction.from.join('+')}` : ''}${f.isChecked === false ? ' draft' : ''}`)
const takes = (...these: object[]) => ({ medicines: { is: 'yes', these } })
const [one, two] = [{ has: [1] }, { has: [2] }]

test('SAF-03/S1 SAF-03/S2 SAF-03/S5 each severity, checked or not, in the bill and with what is taken', () => {
  const want: Record<string, [checked: string, draft: string]> = {
    stop: ['7 blocked interaction_stop pharmacist', '8 warning interaction_stop_unchecked seller'],
    avoid: ['8 warning interaction_avoid seller', '8 warning interaction_avoid seller'],
    caution: ['8 warning interaction_caution null', '8 warning interaction_caution null'],
    separate: ['8 warning interaction_separate null', '8 warning interaction_separate null'],
    inform: ['8 warning interaction_inform null', '8 warning interaction_inform null'],
    made_up: ['8 warning interaction_level_unknown seller', '8 warning interaction_level_unknown seller'],
  }
  for (const [severity, says] of Object.entries(want)) for (const isChecked of [true, false]) {
    const [rules, word, end] = [[rule(1, 2, severity, { isChecked })], says[isChecked ? 0 : 1], isChecked ? '' : ' draft']
    const inBill = sold([one, two], rules)
    expect(words(inBill.its)).toEqual([`${word} 01 1-2 bill${end}`])
    expect(words(sold([two], rules, takes({ ingredientId: 1 })).its)).toEqual([`${word} 0 2-1 medicine${end}`])
    // Whoever takes the money says with that button that it was seen, and only of those.
    expect(isToSee(inBill.its[0]!)).toBe(word.endsWith(' seller'))
  }
})
test('SAF-03/S1 what it says comes from the data, and a product that nobody checked makes it unchecked', () => {
  const rules = [rule(1, 2, 'stop', { applies: 'รูปแบบสมมติ' })]
  expect(sold([one, two], rules).its).toEqual([{
    gate: 7, outcome: 'blocked', because: 'interaction_stop', by: 'pharmacist', lines: [0, 1], isChecked: true,
    interaction: { code: 'R1-2', severity: 'stop', effect: 'ผลสมมติ 1-2', management: 'วิธีสมมติ 1-2', applies: 'รูปแบบสมมติ', inBill: { id: 1, name: 'Madeup 1' }, other: { id: 2, name: 'Madeup 2' }, from: ['bill'] },
  }])
  expect(words(sold([one, { ...two, isConfirmed: false }], rules).its)).toEqual(['7 blocked interaction_stop pharmacist 01 1-2 bill draft'])
})
test('SAF-03/S1 a pharmacist of this shop goes past gate 7 with a reason, and nobody else', () => {
  const { bill, facts, seal } = sold([one, two], [rule(1, 2, 'stop')])
  const left = (staffId: number, gates: number[], reason?: string) => whatStops(bill, facts, [{ seal, staffId, gates, ...(reason !== undefined && { reason }) }]).filter((f) => f.because === 'interaction_stop').length
  expect([left(pharmacist, [7], 'เหตุผลสมมติ'), left(pharmacist, [7]), left(pharmacist, [7], ' '), left(pharmacist, [4, 6], 'เหตุผลสมมติ'), left(assistant, [7], 'เหตุผลสมมติ'), left(away, [7], 'เหตุผลสมมติ')]).toEqual([0, 1, 1, 1, 1, 1])
})
test('SAF-03/S2 a merged number is the main one, in an answer and in a rule', () => {
  expect(words(sold([two], [rule(91, 2, 'stop')], takes({ ingredientId: 91 })).its)).toEqual(['7 blocked interaction_stop pharmacist 0 2-1 medicine'])
})
test('SAF-03/S3 the order says nothing, and neither one product nor what is taken makes a pair with itself', () => {
  for (const rules of [[rule(1, 2, 'avoid')], [rule(2, 1, 'avoid')]]) for (const lines of [[one, two], [two, one]]) {
    expect(sold(lines, rules).its[0]).toMatchObject({ because: 'interaction_avoid', lines: [0, 1], interaction: { inBill: { id: 1 }, other: { id: 2 } } })
  }
  const both = { has: [1, 2], id: 7 }
  const rules = [rule(1, 2, 'stop')]
  expect(sold([both, { ...both }], rules).its).toEqual([])
  expect(sold([{ has: [3] }], rules, takes({ ingredientId: 1 }, { ingredientId: 2 })).its).toEqual([])
  // Another product with the same two is another matter.
  expect(words(sold([both, { has: [2] }], rules).its)).toEqual(['7 blocked interaction_stop pharmacist 01 1-2 bill'])
})
test('SAF-03/S4 one pair is said once, with the strongest rule that is about these forms, and every line of it', () => {
  const rules = [rule(1, 2, 'caution', { code: 'A' }), rule(1, 2, 'stop', { code: 'B', isChecked: false }), rule(1, 2, 'avoid', { code: 'C' }), rule(1, 2, 'stop', { code: 'D', on: [['eye'], ['systemic']] })]
  const { its } = sold([two, { has: [3] }, one, { has: [1, 4] }, { has: [2], id: 1 }], rules, takes({ ingredientId: 2 }))
  expect(words(its)).toEqual(['8 warning interaction_stop_unchecked seller 0234 1-2 bill+medicine draft'])
  expect(its[0]!.interaction!.code).toBe('B')
  // A stronger one for the other product of the pair, whichever comes first.
  for (const lines of [[one, two, { has: [1], area: 'eye' }], [{ has: [1], area: 'eye' }, two, one]]) expect(words(sold(lines, rules).its)).toEqual(['7 blocked interaction_stop pharmacist 012 1-2 bill'])
})
test('SAF-03/S6 where a drug works', () => {
  const rules = [rule(1, 2, 'stop')]
  expect(words(sold([{ ...one, area: 'local' }, two], rules).its)).toEqual(['8 unknown interaction_other_area null 01'])
  expect(words(sold([{ ...one, area: null }, two], rules).its)).toEqual(['7 blocked interaction_stop pharmacist 01 1-2 bill', '8 unknown interaction_area_unknown null 0'])
  expect(words(sold([two], [rule(1, 2, 'stop', { on: [['eye'], ['systemic']] })], takes({ ingredientId: 1 })).its)).toEqual(['7 blocked interaction_stop pharmacist 0 2-1 medicine'])
})
test('SAF-03/S7 why it cannot be told, once for each reason', () => {
  const three = [one, two, { has: [3] }]
  for (const interactions of [undefined, null, {}, 'x']) expect(words(sold(three, [], { interactions }).its), String(interactions)).toEqual(['8 unknown interaction_no_data null 012'])
  const interactions = dataOf([], { 1: null, 2: ['ข้อความสมมติ ก', 'ข้อความสมมติ ข'], 3: null, 4: ['ข้อความของยาที่กินสมมติ'], 5: null })
  const { gaps } = sold(three, [], { interactions })
  expect(words(gaps)).toEqual(['8 unknown interaction_no_sources null 02', '8 unknown interaction_not_covered null 1'])
  expect(gaps[1]!.notCovered).toEqual(['ข้อความสมมติ ก', 'ข้อความสมมติ ข'])
  // The words about what is taken would name it.
  const taken = sold([{ has: [6] }], [], { interactions, ...takes({ ingredientId: 4 }, { ingredientId: 5 }) })
  expect(words(taken.its).toSorted()).toEqual(['8 unknown interaction_no_sources null 0', '8 unknown interaction_not_covered null 0'])
  expect(JSON.stringify(taken.its)).not.toContain('ข้อความของยาที่กินสมมติ')
  // With nothing to compare it with there is nothing to say, also of the same drug twice and of what has no ingredient.
  for (const lines of [[one], [one, { ...one }], [one, { has: [], known: 'none' }]]) expect(sold(lines, [], { interactions: null }).its, JSON.stringify(lines)).toEqual([])
  // What has no known ingredient is said by the gate of allergies, and may still be anything.
  expect(sold([one, { has: [], known: 'unknown' }], [], { interactions: null }).all.map((f) => f.because).filter((b) => b !== 'not_built').toSorted()).toEqual(['ingredients_unknown', 'interaction_no_data'])
})
test('SAF-03/S7 what is taken and cannot be matched, or was not asked, is not said twice', () => {
  const about = (kind: string | undefined, medicines: unknown) => sold([{ has: [2], ...(kind && { kind }) }], [], { medicines }).all.filter((f) => f.because !== 'not_built').map((f) => f.because)
  const inWords = takes({ text: 'ยาสมมติ' }).medicines
  expect([about(undefined, inWords), about('supplement', inWords), about(undefined, { is: 'not_asked' })]).toEqual([['history_incomplete'], ['interaction_medicine_unmatched'], ['history_incomplete']])
  // The rest of what was said is still compared.
  expect(words(sold([two], [rule(1, 2, 'stop')], takes({ text: 'ยาสมมติ' }, { ingredientId: 1 })).pairs)).toEqual(['7 blocked interaction_stop pharmacist 0 2-1 medicine'])
})
test('SAF-03/S8 nothing found says nothing, and a bill without a drug is never stopped', () => {
  const quiet = sold([one, two], [rule(1, 3, 'stop')], takes({ ingredientId: 4 }))
  expect(quiet.its).toEqual([])
  const extra = [{ ...one, kind: 'supplement' }, { ...two, kind: 'supplement' }]
  const rules = [rule(1, 2, 'stop')]
  const told = sold(extra, rules)
  expect(words(told.its)).toEqual(['8 warning interaction_stop null 01 1-2 bill'])
  expect(whatStops(told.bill, told.facts, [])).toEqual([])
  expect(words(sold(extra.slice(1), rules, takes({ ingredientId: 1 })).its)).toEqual(['8 warning interaction_stop seller 0 2-1 medicine'])
  // Beside a drug or a herbal it stops as any other.
  for (const kind of [undefined, 'herbal']) expect(words(sold([extra[0]!, { has: [2], ...(kind && { kind }) }], rules).its)).toEqual(['7 blocked interaction_stop pharmacist 01 1-2 bill'])
})
const sealWith = (its: Line[], rules: Interaction[]) => sold(its, rules, takes({ ingredientId: 1 })).seal
test('SAF-03/S9 a new pair needs another look, and one that lost a reason does not', () => {
  const lines = [{ has: [1], id: 1 }, { has: [2], id: 2 }, { has: [3], id: 3 }]
  const rules = [rule(1, 2, 'avoid')]
  const was = sealWith(lines, rules)
  expect(whyLost(was, sealWith(lines.slice(1), rules), 4)).toBe(null)
  expect(whyLost(was, sealWith(lines, [...rules, rule(2, 3, 'avoid')]), 4)).toBe('warning')
  expect(whyLost(was, sealWith(lines, [rule(1, 2, 'stop')]), 4)).toBe('warning')
  // What a rule says is not in it, but for its number.
  expect(was.warnings.join()).toContain('R1-2')
  expect(was.warnings.join()).not.toMatch(/สมมติ|Madeup/)
})
test('SAF-03/S10 the gates without all of their rules still stop every drug', () => {
  const { bill, facts, its } = sold([one, two], [])
  expect([its, whatStops(bill, facts, []).map((f) => `${f.gate} ${f.because} ${f.by}`)]).toEqual([[], [6, 7, 8].map((gate) => `${gate} not_built nobody`)])
  expect(sold([one, two], [], { answers: nothingAsked }).its).toEqual([])
})
