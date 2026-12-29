import { expect, test } from 'vitest'
import { checkSale, isToSee, nothingAsked, whatStops, whyLost, type DrugFacts, type Finding, type PatientWarning, type SaleBill, type SaleFacts } from '../index'

// Every drug, warning and piece of advice here is made up.
const [assistant, pharmacist, away] = [1, 2, 3]
const ingredient = (id: number) => ({ id, nameEn: `Madeup ${id}`, isGroup: false })
interface Rule { topic: string; on: number[]; more: Partial<PatientWarning> }
const rule = (topic: string, on: number[], more: Partial<PatientWarning> = {}): Rule => ({ topic, on, more })
const topics = [['g6pd', 'state'], ['pregnancy', 'state'], ['breastfeeding', 'state'], ['child', 'age'], ['elderly', 'age'], ['kidney', 'disease'], ['liver', 'disease'], ['gene_x', 'gene']].map(([code, kind]) => ({ code: code!, kind: kind!, nameTh: `หัวข้อสมมติ ${code}` }))

/** has: the ingredients. gaps: why not all of a topic was looked at. id: when it is not the next number. */
interface Line { has: number[]; id?: number; kind?: string; isConfirmed?: boolean; gaps?: Record<string, string[]> }
const none = { ...Object.fromEntries(Object.keys(nothingAsked).map((topic) => [topic, { is: 'none' }])), age: { is: 'yes', years: 30, months: null } }
const yes = { is: 'yes' }
const has = (...these: object[]) => ({ conditions: { is: 'yes', these } })
const aged = (years: number, months: number | null = null) => ({ age: { is: 'yes', years, months } })
function sold(lines: Line[], rules: Rule[], answers: object | null = {}, drugsMore: object = {}) {
  const idOf = (l: Line) => l.id ?? lines.indexOf(l) + 1
  const bill = {
    id: 'bill', rulesVersion: 1, sellerId: pharmacist, receiver: 'made up', buyer: null, isForAnother: null, isMember: false, discount: null, answers: answers && { ...none, ...answers },
    lines: lines.map((l) => ({
      productId: idOf(l), unitId: 1, quantity: 1, baseUnits: 1, picked: null, newLotExpiresOn: null, unitRetiredAt: null, cost: null, overrideSatang: null, prices: [{ kind: 'retail', minQty: 1, satang: 100, isTotal: false, isCancelled: false, startsAt: 0 }],
      product: { kind: l.kind ?? 'drug', legalClass: l.kind ? null : 'general', needsPharmacist: false, namedLikeDrug: false, isInfantFormula: false, isForSale: true, hasIngredient: l.has.length > 0 },
    })),
  } as unknown as SaleBill
  const lineOf = (id: number) => lines.find((l) => idOf(l) === id)!
  const drugs: DrugFacts = {
    ingredient, ofTopic: () => ({ warnings: [], gaps: [] }), interactions: { between: () => [], gapsOf: () => ({ hasSources: true, notCovered: [] }) }, patientTopics: topics,
    inProduct: (id) => ({ known: lineOf(id).has.length ? 'complete' : 'none', area: 'systemic', isConfirmed: lineOf(id).isConfirmed ?? true, ingredients: lineOf(id).has.map(ingredient) }),
    ofPatientTopic: (code, id) => ({
      gaps: topics.some((t) => t.code === code) ? (lineOf(id).gaps?.[code] ?? []).map((why) => ({ why })) : [{ why: 'no_topic' }],
      warnings: rules.flatMap(({ topic, on, more }, n) => (topic !== code ? [] : on.filter((i) => lineOf(id).has.includes(i)).map((ingredientId) => ({ ingredientId, warning: { code: `W${n}`, severity: 'avoid', messageTh: `ผลสมมติ ${n}`, adviceTh: `แนะนำสมมติ ${n}`, isChecked: true, minAgeMonths: null, maxAgeMonths: null, trimesters: null, isForFertile: false, ...more } })))),
    }),
    ...drugsMore,
  }
  const facts = {
    today: '2026-06-15', at: 0, lots: lines.map((l) => ({ id: idOf(l), productId: idOf(l), expiresOn: '2026-12-31', sellable: 9_999, quarantined: 0, toDestroy: 0 })), needsShift: false, isShiftOpen: true, isOnCredit: false, sellerPinAt: 0, seesCost: false, ceiling: 0,
    staff: [assistant, pharmacist, away].map((id) => ({ id, mayDispense: id !== assistant, mayOverrideSafety: id !== assistant, mayExceedDiscount: true })), onDuty: [pharmacist], posts: [{ staffId: pharmacist, type: 'in_charge', startsOn: '2026-01-01', endsOn: null, notifiedOn: null }],
    codes: { ingredients: new Set([1, 2]), groups: new Set(), conditions: new Set(['kidney', 'liver']) }, drugs,
  } as unknown as SaleFacts
  const checked = checkSale(bill, facts)
  return { bill, facts, seal: checked.seal!, all: checked.findings, its: checked.findings.filter((f) => f.because.startsWith('patient_')) }
}
const words = (all: Finding[]) => all.map((f) => `${f.gate} ${f.outcome} ${f.because.slice(8)} ${f.by} ${f.lines.join('')}${f.patient ? ` ${f.patient.code}` : ''}${f.ask ? ` ${f.ask.join('+')}` : ''}${f.isChecked === false ? ' draft' : ''}`)
const [one, two] = [{ has: [1] }, { has: [2] }]

test('SAF-05/S1 SAF-05/S2 each severity, checked or not, and a bill without a drug is never stopped', () => {
  const want: Record<string, [checked: string, draft: string]> = {
    stop: ['7 blocked stop pharmacist', '8 warning stop_unchecked seller'], avoid: ['8 warning avoid seller', '8 warning avoid seller'], made_up: ['8 warning level_unknown seller', '8 warning level_unknown seller'],
    caution: ['8 warning caution null', '8 warning caution null'], inform: ['8 warning inform null', '8 warning inform null'],
  }
  for (const [severity, says] of Object.entries(want)) for (const isChecked of [true, false]) {
    const [rules, end] = [[rule('g6pd', [1], { severity, isChecked })], isChecked ? '' : ' draft']
    const { its } = sold([one], rules, { g6pd: yes })
    expect(words(its)).toEqual([`${says[isChecked ? 0 : 1]} 0 W0${end}`])
    expect(isToSee(its[0]!)).toBe(says[isChecked ? 0 : 1]!.endsWith(' seller'))
    const plain = isChecked && severity === 'stop' ? '8 warning stop seller' : says[isChecked ? 0 : 1]
    expect(words(sold([{ ...one, kind: 'supplement' }], rules, { g6pd: yes }).its)).toEqual([`${plain} 0 W0${end}`])
  }
})
test('SAF-05/S1 every question is compared with its own topic, in the words of the data, and an answer of none finds nothing', () => {
  const rules = ['g6pd', 'pregnancy', 'breastfeeding', 'kidney', 'liver', 'gene_x'].map((topic) => rule(topic, [1]))
  for (const [answers, code] of [[{ g6pd: yes }, 'W0'], [{ pregnancy: yes }, 'W1'], [{ breastfeeding: yes }, 'W2'], [has({ code: 'kidney' }), 'W3'], [has({ code: 'liver' }), 'W4'], [has({ code: 'gene_x' }), 'W5']] as const) {
    expect(sold([one], rules, answers).its.flatMap((f) => f.patient?.code ?? []), code).toEqual([code])
  }
  expect(sold([one], rules.slice(0, 5)).its).toEqual([])
  expect(sold([one], [rule('kidney', [1], { severity: 'stop' })], has({ code: 'kidney' })).its).toEqual([{
    gate: 7, outcome: 'blocked', because: 'patient_stop', by: 'pharmacist', lines: [0], isChecked: true,
    patient: { code: 'W0', severity: 'stop', topic: 'หัวข้อสมมติ kidney', message: 'ผลสมมติ 0', advice: 'แนะนำสมมติ 0', ages: null, trimesters: null, ingredients: [{ id: 1, name: 'Madeup 1' }] },
  }])
})
test('SAF-05/S1 a pharmacist of this shop goes past gate 7 with a reason, and nobody else', () => {
  const { bill, facts, seal } = sold([one], [rule('g6pd', [1], { severity: 'stop' })], { g6pd: yes })
  const left = (staffId: number, reason?: string) => whatStops(bill, facts, [{ seal, staffId, gates: [7], ...(reason !== undefined && { reason }) }]).filter((f) => f.because === 'patient_stop').length
  expect([left(pharmacist, 'เหตุผลสมมติ'), left(pharmacist), left(pharmacist, ' '), left(assistant, 'เหตุผลสมมติ'), left(away, 'เหตุผลสมมติ')]).toEqual([0, 1, 1, 1, 1])
})
test('SAF-05/S3 one warning is said once with every line and ingredient, a product that nobody checked makes it unchecked, and the strongest comes first', () => {
  const { its } = sold([one, { has: [] }, two, { ...one, id: 1 }], [rule('g6pd', [1], { severity: 'caution' }), rule('g6pd', [1, 2])], { g6pd: yes })
  expect([words(its), its[0]!.patient!.ingredients.map((i) => i.id)]).toEqual([['8 warning avoid seller 023 W1', '8 warning caution null 03 W0'], [1, 2]])
  expect(words(sold([one, { ...two, isConfirmed: false }], [rule('g6pd', [1, 2], { severity: 'stop' })], { g6pd: yes }).its)).toEqual(['7 blocked stop pharmacist 01 W0 draft'])
})
test('SAF-05/S4 an age counts from the first month on and below the last, and with only the years when any of that year does', () => {
  const rules = [rule('child', [1], { maxAgeMonths: 24 }), rule('child', [1], { minAgeMonths: 26, maxAgeMonths: 30 }), rule('elderly', [1], { minAgeMonths: 780 })]
  const at = (...age: [number, (number | null)?]) => sold([one], rules, aged(...age)).its.map((f) => f.patient?.code).join(' ')
  expect([at(0, 0), at(1, 11), at(1), at(2, 1), at(2, 2), at(2, 5), at(2, 6), at(2), at(3), at(64, 11), at(64), at(65, 0), at(65)]).toEqual(['W0', 'W0', 'W0', '', 'W1', 'W1', '', 'W1', '', '', '', 'W2', 'W2'])
  expect(sold([one], rules, aged(65)).its[0]!.patient!.ages).toEqual({ from: 780, below: null })
})
test('SAF-05/S5 a pregnancy counts every trimester and says which, and without one only what is for who may become pregnant is told', () => {
  const rules = [rule('pregnancy', [1], { severity: 'stop', trimesters: [3] }), rule('pregnancy', [1], { severity: 'stop', trimesters: [1], isForFertile: true })]
  expect(sold([one], rules, { pregnancy: yes }).its.map((f) => [f.because, f.patient!.trimesters])).toEqual([['patient_stop', [3]], ['patient_stop', [1]]])
  expect(words(sold([one], rules).its)).toEqual(['8 warning fertile null 0 W1'])
  for (const is of ['not_asked', 'unknown']) expect(words(sold([one], rules, { pregnancy: { is } }).its)).toEqual(['8 warning fertile null 0 W1', '8 unknown ask null 0 pregnancy'])
})
test('SAF-05/S6 what nobody knows is asked for once, of the drugs that have a warning about it, and diseases are one question', () => {
  const rules = [rule('kidney', [2]), rule('liver', [2]), rule('child', [1], { maxAgeMonths: 24 }), rule('g6pd', [3])]
  expect(words(sold([one, { has: [4] }, two], rules, nothingAsked).its)).toEqual(['8 unknown ask null 02 age+conditions'])
  expect(words(sold([two], rules, null).its)).toEqual(['8 unknown ask null 0 conditions'])
  for (const answer of [{ is: 'unknown' }, { is: 'yes', these: [] }, 'x']) expect(words(sold([two], rules, { conditions: answer }).its), JSON.stringify(answer)).toEqual(['8 unknown ask null 0 conditions'])
  expect(words(sold([one], rules, { age: { is: 'yes', years: 'x', months: null } }).its)).toEqual(['8 unknown ask null 0 age'])
  const quiet = sold([{ has: [4] }], rules, nothingAsked)
  expect([quiet.its, quiet.all.filter((f) => f.because === 'history_incomplete').length]).toEqual([[], 1])
})
test('SAF-05/S7 why it cannot be told, once for each reason, and never as if nothing were found', () => {
  for (const more of [{ patientTopics: null }, { patientTopics: undefined }, { ofPatientTopic: undefined }]) expect(words(sold([one, two], [], nothingAsked, more).its)).toEqual(['8 unknown no_data null 01'])
  const gaps = { g6pd: ['no_warnings', 'no_sources', 'area_unknown', 'not_covered', 'not_here', 'unknown', 'partial'] }
  expect(words(sold([{ ...one, gaps }, { ...two, gaps }], [], { g6pd: yes }).its)).toEqual(['no_warnings', 'no_sources', 'area_unknown', 'not_covered'].map((why) => `8 unknown ${why} null 01`))
  expect(sold([{ ...one, gaps }], []).its).toEqual([])
  expect(words(sold([one], [rule('gene_x', [1])]).its)).toEqual(['8 unknown no_question null 0'])
  expect(words(sold([one], [], {}, { patientTopics: [] }).its)).toEqual(['8 unknown no_warnings null 0'])
})
test('SAF-05/S7 a disease in words, and one that this device does not know, do not hide the one that it knows', () => {
  const [rules, odd] = [[rule('kidney', [1])], [{ text: 'โรคสมมติ' }, { code: 'kidney' }]]
  expect(words(sold([one], rules, has(...odd)).its)).toEqual(['8 warning avoid seller 0 W0'])
  expect(words(sold([one], [...rules, rule('liver', [1])], has({ code: 'kidney' }, { made: 'up' })).its)).toEqual(['8 warning avoid seller 0 W0', '8 unknown ask null 0 conditions'])
  const known = sold([one], rules, has({ code: 'sham' }))
  expect([words(known.its), known.all.find((f) => f.because === 'history_incomplete')!.gaps]).toEqual([['8 unknown no_warnings null 0'], [{ topic: 'conditions', why: 'unmatched' }]])
  // Without a drug nothing else says it.
  const supplement = { ...one, kind: 'supplement' }
  expect(words(sold([supplement], [], has({ text: 'โรคสมมติ' })).its)).toEqual(['8 unknown unknown null 0'])
  expect(words(sold([{ ...supplement, gaps: { liver: ['not_covered'] } }], [], { conditions: { is: 'not_asked' } }).its)).toEqual(['8 unknown unknown null 0'])
})
test('SAF-05/S8 a warning for another form is told of, also when the age leaves none that counts', () => {
  const line = { ...one, gaps: { child: ['other_area'], pregnancy: ['other_area'] } }
  expect(words(sold([line], [rule('child', [1], { maxAgeMonths: 24 })]).its)).toEqual(['8 unknown other_area null 0'])
  expect(words(sold([line], [rule('pregnancy', [1])], { ...aged(1), pregnancy: yes }).its)).toEqual(['8 warning avoid seller 0 W0', '8 unknown other_area null 0'])
})
const ofGene = (...gaps: string[]) => words(sold([{ ...one, gaps: { gene_x: gaps } }], []).its)
test('SAF-05/S7 SAF-05/S8 of what has no question, what the data know and cannot tell is said, and that they have nothing is not', () => {
  expect([ofGene('other_area'), ofGene('not_covered'), ofGene('no_warnings', 'no_sources')]).toEqual([['8 unknown other_area null 0'], ['8 unknown not_covered null 0'], []])
})
test('SAF-05/S9 an approval holds when something goes out, and not when something new counts', () => {
  const rules = [rule('g6pd', [1, 2], { severity: 'stop' }), rule('child', [1], { maxAgeMonths: 24 }), rule('kidney', [1, 2]), rule('liver', [2])]
  const answers = { g6pd: yes, conditions: { is: 'unknown' } }
  const [a, b, c] = [{ ...one, id: 1 }, { ...two, id: 2 }, { has: [1, 2], id: 3 }]
  const [first, second] = [sold([a, b, c], rules, answers).seal, sold([a, b], rules, answers).seal]
  for (const left of [[a, b], [b, c], [a], [b], [c]]) expect(whyLost(first, sold(left, rules, answers).seal, 7), JSON.stringify(left)).toBeNull()
  expect(whyLost(second, sold([a, b, c], rules, answers).seal, 7)).toBe('drug')
  expect(whyLost(second, sold([a, b], rules, { ...answers, breastfeeding: yes }).seal, 7)).toBe('answers')
  expect(whyLost(second, sold([a, b], [{ ...rules[0]!, more: { severity: 'stop', isChecked: false } }, ...rules.slice(1)], answers).seal, 7)).toBe('warning')
  expect(whyLost(second, sold([a, b], [...rules, rule('g6pd', [2])], answers).seal, 7)).toBe('warning')
})
test('SAF-05/S9 an approval does not hold for other words of the same warning, and does for a weaker one in the same words', () => {
  const [a, b] = [{ ...one, id: 1 }, { ...two, id: 2 }]
  const why = (was: Partial<PatientWarning>, more: Partial<PatientWarning>, lines = [a, b]) => {
    const [before, now] = [was, { ...was, ...more }].map((its) => rule('pregnancy', [1, 2], { severity: 'stop', ...its }))
    return whyLost(sold([a, b], [before!], { pregnancy: yes }).seal, sold(lines, [now!], { pregnancy: yes }).seal, 7)
  }
  for (const more of [{ messageTh: 'ผลอื่นสมมติ' }, { adviceTh: 'แนะนำอื่นสมมติ' }, { minAgeMonths: 12 }, { maxAgeMonths: 600 }, { trimesters: [2, 3] }, { severity: 'avoid', messageTh: 'ผลอื่นสมมติ' }]) expect(why({ trimesters: [3] }, more), JSON.stringify(more)).toBe('warning')
  for (const more of [{}, { severity: 'avoid' }, { severity: 'inform' }]) for (const lines of [[a, b], [a], [b]]) expect(why({ trimesters: [3] }, more, lines), JSON.stringify([more, lines])).toBeNull()
})
