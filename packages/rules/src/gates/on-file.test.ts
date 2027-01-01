import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { asksOfWarfarin, checkSale, coverageOf, isToSee, lookedAt, nothingAsked, whatStops, whyLost, type Answers, type DrugFacts, type Finding, type OnFile, type SaleBill, type SaleFacts } from '../index'

// Every drug, disease and text here is made up, but for the name and the number of warfarin.
const [seller, pharmacist] = [1, 2]
const ingredient = (id: number) => (id < 9 || id === 788 ? { id, nameEn: id === 788 ? 'Warfarin' : `Madeup ${id}`, isGroup: false } : null)
const today = '2026-06-15'
const none = { is: 'none' } as const
const allNone = { ...Object.fromEntries(Object.keys(nothingAsked).map((topic) => [topic, none])), age: { is: 'yes', years: 30, months: null } } as unknown as Answers
const yes = (...these: object[]) => ({ is: 'yes', these })
const of = (id: number) => ({ ingredientId: id })
const on = (day: unknown, answer: unknown) => ({ on: day, answer })
/** A file where everybody was asked and has nothing, but for these. */
const file = (more: object = {}) => ({ state: 'usable', allergies: [on(today, none)], conditions: [on(today, none)], medicines: [on(today, none)], ...more }) as unknown as OnFile

/** Each line is a drug with these ingredients, unless it says more. 1 and 2 must not go together, and nobody checked 1 and 3. kidney: not with 1, and nobody checked not with 2. */
interface Line { has: number[]; kind?: string }
function sold(lines: Line[], more: Partial<Record<keyof SaleBill, unknown>> = {}, facts: object = {}) {
  const bill = {
    id: 'bill', rulesVersion: 1, sellerId: seller, receiver: null, buyer: null, isForAnother: null, isMember: false, discount: null, answers: allNone,
    lines: lines.map(({ has, kind = 'drug' }, i) => ({
      productId: i + 1, unitId: 1, quantity: 1, baseUnits: 1, picked: null, newLotExpiresOn: null, unitRetiredAt: null, cost: null, overrideSatang: null, prices: [{ kind: 'retail', minQty: 1, satang: 100, isTotal: false, isCancelled: false, startsAt: 0 }],
      product: { kind, legalClass: kind === 'drug' ? 'general' : null, needsPharmacist: false, namedLikeDrug: false, isInfantFormula: false, isForSale: true, hasIngredient: has.length > 0 },
    })),
    ...more,
  } as unknown as SaleBill
  const inLine = (id: number) => lines[id - 1]!.has
  const drugs: DrugFacts = {
    ingredient, patientTopics: [{ code: 'kidney', kind: 'disease', nameTh: 'โรคสมมติ' }],
    inProduct: (id) => ({ known: inLine(id).length ? 'complete' : 'none', area: 'systemic', isConfirmed: true, ingredients: inLine(id).map((each) => ingredient(each)!) }),
    ofTopic: (code, id) => ({ gaps: [], warnings: inLine(id).filter((each) => each === 4).map((ingredientId) => ({ ingredientId, warning: { isChecked: code === 'checked' } })) }),
    ofPatientTopic: (code, id) => ({ gaps: [], warnings: code !== 'kidney' ? [] : inLine(id).filter((each) => each < 3).map((ingredientId) => ({ ingredientId, warning: { code: `W${ingredientId}`, severity: 'stop', messageTh: 'ผลสมมติ', adviceTh: 'แนะนำสมมติ', isChecked: ingredientId === 1, minAgeMonths: null, maxAgeMonths: null, trimesters: null, isForFertile: false } })) }),
    interactions: {
      gapsOf: () => ({ hasSources: true, notCovered: [] }),
      between: (a, b) => { const both = [a, b].toSorted((x, y) => x - y).join(); return both === '1,2' || both === '1,3' ? [{ code: both, severity: 'stop', effect: 'ผลสมมติ', management: 'จัดการสมมติ', applies: null, isChecked: both === '1,2', sides: [a, b].map((ingredientId) => ({ ingredientId, areas: ['systemic'] })) }] : [] },
    },
  }
  const around = {
    today, at: 0, lots: lines.map((_, i) => ({ id: i + 1, productId: i + 1, expiresOn: '2026-12-31', sellable: 99, quarantined: 0, toDestroy: 0 })), needsShift: false, isShiftOpen: true, isOnCredit: false, sellerPinAt: 0, seesCost: false, ceiling: 0,
    staff: [seller, pharmacist].map((id) => ({ id, mayDispense: id === pharmacist, mayOverrideSafety: true, mayExceedDiscount: true })), onDuty: [pharmacist], posts: [{ staffId: pharmacist, type: 'in_charge', startsOn: '2026-01-01', endsOn: null, notifiedOn: null }],
    codes: { ingredients: new Set([1, 2, 3, 4, 5, 788]), groups: new Set(['checked', 'draft']), conditions: new Set(['kidney']) }, drugs, ...facts,
  } as unknown as SaleFacts
  const { findings, seal } = checkSale(bill, around)
  return { bill, facts: around, findings, seal: seal!, coverage: coverageOf(bill, around), stops: whatStops(bill, around, []).map((f) => f.gate) }
}
/** What only the file says, and what of it could not be compared. */
const words = (all: Finding[]) => all.filter((f) => f.onFile ?? f.fileGaps).map((f) => [f.gate, f.outcome, f.because, f.lines.join(''), ...(f.onFile ? [`${f.onFile.on}`, ...(f.onFile.isDenied ? ['denied'] : [])] : []), ...(f.fileGaps ?? []).map(({ topic, why }) => `${topic}:${why}`)].join(' '))
const says = (lines: Line[], onFile: unknown, answers: unknown = { ...allNone, allergies: { is: 'unknown' } }, facts?: object) => words(sold(lines, { onFile, answers }, facts).findings)
const [one, two, four, five] = [{ has: [1] }, { has: [2] }, { has: [4] }, { has: [5] }]
const allergic = (...these: object[]) => file({ allergies: [on('2026-05-01', yes(...these))] })

test('SAF-06/S1 without a file all is as before, also when a customer was chosen', () => {
  const plain = sold([one, two], { answers: nothingAsked })
  for (const more of [{ onFile: null }, { onFile: undefined }, { customer: 'key-1' }]) expect(sold([one, two], { answers: nothingAsked, ...more }).findings).toEqual(plain.findings)
  expect([Object.keys(plain.seal).includes('customers'), sold([one], { customer: null, buyerCustomer: null, onFile: null }).seal.customers]).toEqual([false, undefined])
})
test('SAF-06/S2 an allergy on file stops as an answer does, with the last day that somebody said it', () => {
  expect(says([five, one], allergic(of(1)))).toEqual(['6 unknown cross_allergy_unknown 0 2026-05-01', '6 blocked allergy 1 2026-05-01'])
  const twice = file({ allergies: [on('2025-01-02', yes(of(1))), on('2026-03-04', yes(of(1))), on(null, yes(of(1)))] })
  expect(says([one], twice)).toEqual(['6 blocked allergy 0 2026-03-04'])
  for (const day of [null, undefined, '2569-01-01', 5]) expect(says([one], file({ allergies: [on(day, yes(of(1)))] })), `${day as string}`).toEqual(['6 blocked allergy 0 null'])
  expect([says([four], allergic({ group: 'checked' })), says([four], allergic({ group: 'draft' }))]).toEqual([['6 blocked allergy_topic 0 2026-05-01'], ['8 warning allergy_topic_unchecked 0 2026-05-01']])
  const both = sold([one], { onFile: allergic(of(1)), answers: { ...allNone, allergies: yes(of(1)) } }).findings
  expect([both.filter((f) => f.because === 'allergy').length, words(both)]).toEqual([1, []])
})
test('SAF-06/S3 whoever says none now, and has it on file, is stopped and told that the two do not agree', () => {
  const its = sold([one], { onFile: allergic(of(1)) })
  expect([words(its.findings), its.stops]).toEqual([['6 blocked allergy 0 2026-05-01 denied'], [6]])
  expect(says([one], file({ allergies: [on(today, none), on('2026-05-01', yes(of(1)))] }))).toEqual(['6 blocked allergy 0 2026-05-01'])
  expect(says([one], file({ conditions: [on(today, yes({ code: 'kidney' }))] }))).toEqual(['7 blocked patient_stop 0 2026-06-15 denied'])
})
const files: unknown[] = [
  file(), file({ allergies: [], conditions: [], medicines: [] }), file({ allergies: null, conditions: null, medicines: null }), allergic(of(1), of(99), { text: 'ยาสมมติ' }, { group: 'draft' }), { state: 'withdrawn' }, {}, 'x', 7,
  file({ medicines: [on('2020-01-01', yes(of(2), of(1), of(788)))], conditions: [on(null, yes({ code: 'kidney' }, { text: 'โรคสมมติ' }))] }), file({ allergies: 'x', conditions: [null, 'x', on(today, 'x')], medicines: [on(today, yes()), {}] }),
]
test('SAF-06/S4 SAF-06/S5 a file takes nothing away from what the bill says, and never counts as asked', () => {
  const answered = { ...allNone, allergies: yes(of(2), { text: 'ยาอื่นสมมติ' }), conditions: yes({ code: 'kidney' }), medicines: yes(of(1)) }
  for (const answers of [nothingAsked, allNone, answered, null]) for (const lines of [[one, two], [four], [{ ...one, kind: 'supplement' }], [{ has: [], kind: 'household' }]]) {
    const plain = sold(lines, { answers })
    for (const onFile of files) {
      const its = sold(lines, { answers, onFile })
      expect(its.findings.filter((f) => !f.onFile && !f.fileGaps), JSON.stringify([answers, lines, onFile])).toEqual(plain.findings)
      expect(lookedAt(its.bill, its.facts)).toEqual(lookedAt(plain.bill, plain.facts))
    }
  }
  expect(sold([five], { answers: nothingAsked, onFile: file() }).findings.find((f) => f.because === 'history_incomplete')!.gaps!.length).toBe(7)
})
const told = (all: Finding[]) => all.filter((f) => f.because.startsWith('allergy')).map((f) => `${f.gate} ${f.outcome} ${f.because} ${f.said?.join() ?? ''}`).toSorted()
test('SAF-06/S6 words of an allergy warn and are told, and a code that nobody knows or what cannot be read stops', () => {
  const its = sold([five], { onFile: allergic({ text: 'ยาสมมติ' }) })
  expect([words(its.findings), its.findings.find((f) => f.onFile)!.said, its.stops]).toEqual([['6 warning allergy_unmatched 0 2026-05-01 denied'], ['ยาสมมติ'], []])
  for (const answer of [yes(of(99)), yes({ group: 'made_up' }), yes({ made: 'up' }), yes(), { is: 'yes', these: [null] }, { is: 'yes' }, { is: 'yes', these: 'x' }, 'x', null, undefined, {}, { is: 'YES', these: [of(5)] }, { these: [of(5)] }, { is: 'none', these: [of(5)] }]) expect(says([five], file({ allergies: [on(null, answer)] })), JSON.stringify(answer)).toEqual(['6 blocked allergy_unmatched 0 null'])
  expect(says([five], allergic(of(5)), undefined, { drugs: null, codes: null })).toContain('6 blocked allergy_unmatched 0 2026-05-01')
  // What can be read is told, whatever else of it cannot. It finds all that the same answer in the bill does.
  for (const [line, known, because] of [[one, of(1), 'allergy'], [four, { group: 'checked' }, 'allergy_topic'], [four, { group: 'draft' }, 'allergy_topic_unchecked']] as const) for (const answer of [yes(known), yes(known, { made: 'up' }), yes(null as never, known), { ...yes(known), more: 1 }, yes(known, { text: 'ยาสมมติ' })]) {
    const ofFile = sold([line], { onFile: file({ allergies: [on(today, answer)] }) })
    const ofAnswer = sold([line], { answers: { ...allNone, allergies: answer } })
    expect(told(ofFile.findings), JSON.stringify(answer)).toEqual(told(ofAnswer.findings))
    expect(told(ofFile.findings).join()).toContain(because)
  }
  // The same words as now are said once.
  expect(says([five], allergic({ text: 'ก' }), { ...allNone, allergies: yes({ text: 'ก' }, { text: 'ข' }) })).toEqual([])
  const odd = sold([five], { onFile: file({ allergies: 'x', conditions: [on(today, yes({ text: 'โรคสมมติ' }))], medicines: [on(today, yes(of(99))), 'x'] }) })
  expect([words(odd.findings), odd.stops]).toEqual([['8 warning warfarin_not_asked 0 2026-06-15 denied', '8 unknown file_unknown 0 allergies:not_here conditions:unmatched medicines:unmatched medicines:unknown'], []])
})
test('SAF-06/S7 nothing of a file is used without a consent that holds', () => {
  const full = { allergies: [on(today, yes(of(1)))], conditions: [on(today, yes({ code: 'kidney' }))], medicines: [on(today, yes(of(2)))] }
  for (const [state, why] of [['no_consent', 'no_consent'], ['withdrawn', 'withdrawn'], ['expired', 'expired'], ['state_unknown', 'state_unknown'], ['made_up', 'state_unknown'], [undefined, 'state_unknown']]) {
    const its = sold([one], { onFile: { state, ...full } })
    expect([words(its.findings), its.stops], state).toEqual([[`8 unknown file_unknown 0 allergies:${why} conditions:${why} medicines:${why}`], []])
  }
})
const unasked = { ...allNone, medicines: { is: 'not_asked' } }
test('SAF-06/S8 what somebody took more than 90 days ago only warns, and says nothing of what was not found', () => {
  const taken = (day: unknown, ...ids: number[]) => file({ medicines: [on(day, ids.length ? yes(...ids.map(of)) : none)] })
  const [stop, warn, old] = ['7 blocked interaction_stop 0', '8 warning interaction_stop 0', '8 unknown file_unknown 0 medicines:old']
  expect([says([one], taken('2026-03-17', 2), unasked), says([one], taken('2026-03-16', 2), unasked)]).toEqual([[`${stop} 2026-03-17`], [`${warn} 2026-03-16`]])
  expect([says([one], taken('2026-03-17', 5), unasked), says([one], taken('2026-03-17'), unasked)]).toEqual([[], []])
  for (const day of ['2026-03-16', null, '2026-06-16']) {
    expect([says([one], taken(day, 2), unasked), says([one], taken(day, 5), unasked), says([one], taken(day), unasked)], `${day}`).toEqual([[`${warn} ${day}`], [old], [old]])
    // Somebody was asked now.
    expect(says([one], taken(day, 5), allNone)).toEqual([])
  }
  expect(says([one], file({ medicines: [on('2025-01-01', yes(of(5))), on(today, yes(of(5)))] }), unasked)).toEqual([])
  // The same pair is said once, as it is now.
  expect(says([one], file({ medicines: [on(today, yes(of(2))), on('2025-01-01', yes(of(2)))] }), unasked)).toEqual([`${stop} ${today}`])
  expect(says([one], taken('2025-01-01', 2), { ...allNone, medicines: yes(of(2)) })).toEqual([])
  // What somebody says of today stops, however old it is that the person took warfarin.
  for (const day of ['2020-01-01', null]) for (const [warfarin, because] of [[{ bleeding: 'yes', headInjury: 'none', inr: { is: 'unknown' } }, 'warfarin_hospital'], [{ bleeding: 'none', headInjury: 'none', inr: { is: 'yes', hundredths: 600 } }, 'warfarin_doctor']] as const) {
    const its = sold([five], { onFile: taken(day, 788), answers: { ...unasked, warfarin } })
    expect([words(its.findings)[0], its.stops]).toEqual([`8 blocked ${because} 0 ${day}`, [8]])
  }
  const seen = sold([one], { onFile: taken('2026-03-16', 2), answers: unasked })
  expect([seen.stops, seen.findings.filter(isToSee).length]).toEqual([[], 1])
})
test('SAF-06/S9 without a network diseases and medicines cannot be checked and stop nothing, and an allergy is still found', () => {
  const its = sold([one], { onFile: { ...allergic(of(5)), conditions: null, medicines: null } })
  expect([words(its.findings), its.stops]).toEqual([['6 unknown cross_allergy_unknown 0 2026-05-01', '8 unknown file_unknown 0 conditions:not_here medicines:not_here'], []])
  expect(says([one], { ...allergic(of(1)), conditions: null, medicines: null })[0]).toBe('6 blocked allergy 0 2026-05-01')
})
test('SAF-06/S10 what cannot be checked is one line that nobody has to press, and not of goods without an ingredient', () => {
  const empty = file({ allergies: [], conditions: null, medicines: [] })
  const its = sold([one, { has: [], kind: 'household' }, { ...two, kind: 'supplement' }], { onFile: empty, answers: nothingAsked }).findings.filter((f) => f.fileGaps)
  expect([words(its), its.map((f) => [f.by, isToSee(f)])]).toEqual([['8 unknown file_unknown 02 allergies:not_asked conditions:not_here medicines:not_asked'], [[null, false]]])
  expect([says([{ has: [], kind: 'household' }], empty), says([one], { ...empty, conditions: [] }, allNone), says([one], file(), allNone)]).toEqual([[], [], []])
})
test('SAF-06/S11 a disease and a medicine on file count as an answer does, checked or not', () => {
  const sick = file({ conditions: [on('2020-01-01', yes({ code: 'kidney' }))] })
  const open = { ...allNone, conditions: { is: 'not_asked' } }
  expect([says([one], sick, open), says([two], sick, open)]).toEqual([['7 blocked patient_stop 0 2020-01-01'], ['8 warning patient_stop_unchecked 0 2020-01-01']])
  const takes = (id: number) => file({ medicines: [on(today, yes(of(id)))] })
  expect([says([one], takes(2), unasked), says([one], takes(3), unasked), says([five], takes(5), unasked)]).toEqual([['7 blocked interaction_stop 0 2026-06-15'], ['8 warning interaction_stop_unchecked 0 2026-06-15'], ['8 warning duplicate_with_medicine 0 2026-06-15']])
  const warfarin = sold([five], { onFile: takes(788), answers: unasked })
  expect([words(warfarin.findings), asksOfWarfarin(warfarin.bill, warfarin.facts), asksOfWarfarin(...(({ bill, facts }) => [bill, facts] as const)(sold([five], { onFile: takes(5) })))]).toEqual([['8 warning warfarin_not_asked 0 2026-06-15'], true, false])
  const bleeds = sold([five], { onFile: takes(788), answers: { ...unasked, warfarin: { bleeding: 'yes', headInjury: 'none', inr: { is: 'unknown' } } } })
  expect([words(bleeds.findings), bleeds.stops]).toEqual([['8 blocked warfarin_hospital 0 2026-06-15', '8 unknown warfarin_unknown 0 2026-06-15'], [8]])
  const { bill, facts, seal } = sold([one], { onFile: { ...sick, allergies: allergic(of(1)).allergies } })
  const left = (staffId: number, reason?: string) => whatStops(bill, facts, [{ seal, staffId, gates: [6, 7], ...(reason && { reason }) }]).map((f) => f.gate)
  expect([left(pharmacist, 'เหตุผลสมมติ'), left(pharmacist), left(seller, 'เหตุผลสมมติ')]).toEqual([[], [6, 7], [6, 7]])
})
const sealOf = (onFile: unknown, answers: unknown = unasked) => sold([one], { onFile, answers }).seal
test('SAF-06/S12 an approval is lost when the file brings another warning, and holds when it does not', () => {
  const [nothing, offline, allergy, words1] = [sealOf(file()), sealOf({ ...file(), medicines: null }), sealOf(allergic(of(1))), sealOf(allergic({ text: 'ก' }))]
  const worse = [[nothing, allergy], [nothing, offline], [offline, sealOf({ ...file(), conditions: null, medicines: null })], [nothing, words1], [words1, allergy], [words1, sealOf(allergic({ text: 'ก' }, { text: 'ข' }))], [nothing, sealOf({ state: 'withdrawn' })], [nothing, sealOf(file({ medicines: [on(today, yes(of(2)))] }))], [sealOf(file({ medicines: [on('2026-01-01', yes(of(2)))] })), sealOf(file({ medicines: [on(today, yes(of(2)))] }))], [nothing, sealOf(file({ conditions: [on(today, yes({ code: 'kidney' }))] }))], [sealOf(null), allergy]] as const
  for (const [i, [was, now]] of worse.entries()) for (const gate of [4, 6, 7]) expect(whyLost(was, now, gate), `${i}`).toBe('warning')
  const same = [[offline, nothing], [allergy, nothing], [sealOf({ ...file(), conditions: null, medicines: null }), offline], [allergy, sealOf(file({ allergies: [on(today, yes(of(1))), on('2026-05-01', yes(of(1)))] }))], [nothing, sealOf(null)]] as const
  for (const [i, [was, now]] of same.entries()) for (const gate of [4, 6, 7]) expect(whyLost(was, now, gate), `${i}`).toBeNull()
  expect(whyLost(allergy, sealOf(allergic(of(1)), allNone), 6)).toBe('answers')
  // One more of what nobody can compare, though the words on the screen stay the same.
  const text = [{ text: 'ก' }, { text: 'ข' }]
  for (const [topic, all] of [['allergies', [of(98), of(99)]], ['conditions', text], ['medicines', text], ['medicines', [of(98), of(99)]]] as const) {
    const [fewer, more] = [1, 2].map((many) => sealOf(file({ [topic]: [on(today, yes(...all.slice(0, many)))] })))
    expect([whyLost(fewer!, more!, 6), whyLost(more!, fewer!, 6), whyLost(fewer!, fewer!, 6)], topic).toEqual(['warning', null, null])
  }
  // The bill says it too, so nobody reads anything new.
  // Also in a list of which a part cannot be read.
  expect(whyLost(sealOf(allergic(of(5), { made: 'up' })), sealOf(allergic(of(5), { made: 'up' }, of(1))), 6)).toBe('warning')
  const said = { ...unasked, allergies: yes(text[0]!) }
  expect(whyLost(sealOf(file(), said), sealOf(allergic(text[0]!), said), 6)).toBeNull()
})
const sealFor = (customer: unknown, buyerCustomer?: unknown) => sold([one], { customer, buyerCustomer }).seal
test('SAF-06/S13 another file is another person, whoever it is of, and no other price', () => {
  for (const [was, now] of [[sealFor(null), sealFor('a')], [sealFor('a'), sealFor('b')], [sealFor('a'), sealFor(null)], [sealFor(null), sealFor(null, 'a')], [sealFor('a'), sealFor(null, 'a')]] as const) {
    expect([4, 6, 15].map((gate) => whyLost(was, now, gate))).toEqual(['who', 'who', null])
  }
  expect([whyLost(sealFor('a', 'b'), sealFor('a', 'b'), 6), whyLost(sealFor(undefined), sealFor(null, null), 6)]).toEqual([null, null])
})
const of5 = (onFile: unknown) => sold([five], { onFile }).coverage!
test('SAF-06/S14 nothing was found is never said while the file warns or could not be compared', () => {
  expect([of5(null), of5(file())].map((its) => [its.isNoneFound, its.isWarned])).toEqual([[true, false], [true, false]])
  expect([allergic(of(5)), file({ medicines: [on(today, yes(of(5)))] })].map((its) => [of5(its).isNoneFound, of5(its).isWarned])).toEqual([[false, true], [false, true]])
  const offline = of5({ ...file(), medicines: null })
  expect([offline.isNoneFound, offline.isWarned, offline.subjects.map(({ subject, checked }) => `${subject} ${checked}`)]).toEqual([false, false, ['allergies all', 'duplicates part', 'interactions part', 'patient all']])
  const warfarin = of5(file({ medicines: [on(today, yes(of(788)))] }))
  expect([warfarin.isNoneFound, warfarin.drugs[0]!.isUnbuilt]).toEqual([false, true])
  // What nobody can compare was not checked, and counts as in an answer.
  for (const [topic, its, lacks] of [['allergies', yes({ text: 'ก' }), ['allergies']], ['allergies', yes(of(99)), ['allergies']], ['allergies', 'x', ['allergies']], ['conditions', yes({ text: 'ก' }), ['patient']], ['medicines', yes({ text: 'ก' }), ['duplicates', 'interactions']]] as const) {
    const { drugs, subjects, undecided, isNoneFound } = of5(file({ [topic]: [on(today, its)] }))
    expect([drugs[0]!.checked, drugs[0]!.lacks, subjects.filter(({ checked }) => checked === 'part').map(({ subject }) => subject), undecided, isNoneFound], JSON.stringify([topic, its])).toEqual(['part', lacks, lacks, 1, false])
    const both = sold([five], { onFile: file({ [topic]: [on(today, its)] }), answers: { ...allNone, [topic]: yes({ text: 'ก' }) } }).coverage!
    expect(both.undecided).toBe(1)
  }
  // What an allergy on file crosses to is told once.
  expect(of5(allergic(of(1))).subjects[0]!.why.map((f) => f.because)).toEqual(['cross_allergy_unknown'])
})
test('SAF-06/S15 no words of the screen say that a sale is safe, and what could not be compared has its own', () => {
  const screen = readFileSync(new URL('../../../../web/src/features/sale/gate-words.ts', import.meta.url), 'utf8')
  expect(screen).toMatch(/\n  file_unknown: \['ตรวจกับแฟ้มไม่ได้หรือได้ไม่ครบ', /)
  expect(screen).not.toContain('ปลอดภัย')
})
