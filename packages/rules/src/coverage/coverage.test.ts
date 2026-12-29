import { expect, test } from 'vitest'
import { checkSale, coverageOf, isOfCoverage, nothingAsked, rulesVersion, type DrugFacts, type SaleBill, type SaleFacts } from '../index'

// Every drug, warning and gap here is made up.
const ingredient = (id: number) => ({ id, nameEn: `Madeup ${id}`, isGroup: id === 9 })
const topics = [['g6pd', 'state'], ['pregnancy', 'state'], ['breastfeeding', 'state'], ['child', 'age'], ['kidney', 'disease'], ['liver', 'disease']].map(([code, kind]) => ({ code: code!, kind: kind!, nameTh: `หัวข้อสมมติ ${code}` }))
/** known: of what is in it. topic: which topics lack something. pairs: a document speaks of interactions that no rule has. */
interface Line { id: number; kind?: string | null; has?: number[]; known?: string; lacks?: string[]; pairs?: boolean; waits?: boolean }
const none = { ...Object.fromEntries(Object.keys(nothingAsked).map((topic) => [topic, { is: 'none' }])), age: { is: 'yes', years: 30, months: null } }
const yes = { is: 'yes' }
const named = (...these: object[]) => ({ is: 'yes', these })
function sold(lines: Line[], answers: object = {}, more: object = {}, warned: string[] = []) {
  const lineOf = (id: number) => lines.find((l) => l.id === id)!
  const hasOf = ({ id, has = [id] }: Line) => has
  const bill = {
    id: 'bill', rulesVersion, sellerId: 1, receiver: 'made up', buyer: null, isForAnother: null, isMember: false, discount: null, answers: { ...none, ...answers },
    lines: lines.map((l) => ({
      productId: l.id, unitId: 1, quantity: 1, baseUnits: 1, picked: null, newLotExpiresOn: null, unitRetiredAt: null, cost: null, overrideSatang: null, prices: [],
      product: { kind: l.kind === undefined ? 'drug' : l.kind, legalClass: l.kind === undefined ? 'general' : null, needsPharmacist: l.waits === true, namedLikeDrug: false, isInfantFormula: false, isForSale: true, hasIngredient: l.known === 'unknown' ? null : hasOf(l).length > 0 },
    })),
  } as unknown as SaleBill
  const drugs: DrugFacts = {
    ingredient, inProduct: (id) => ({ known: lineOf(id).known ?? (hasOf(lineOf(id)).length ? 'complete' : 'none'), area: 'systemic', isConfirmed: id !== 2, ingredients: lineOf(id).known === 'unknown' ? [] : hasOf(lineOf(id)).map(ingredient) }),
    ofTopic: (code, id) => ({ warnings: [], gaps: lineOf(id).lacks?.includes(code) ? [{ why: 'not_covered' }] : [] }), patientTopics: topics,
    ofPatientTopic: (code, id) => ({ gaps: lineOf(id).lacks?.includes(code) ? [{ why: 'not_covered' }] : [], warnings: !warned.includes(code) ? [] : hasOf(lineOf(id)).map((ingredientId) => ({ ingredientId, warning: { code: `W-${code}`, severity: code === 'kidney' ? 'caution' : 'avoid', messageTh: '', adviceTh: '', isChecked: true, minAgeMonths: null, maxAgeMonths: null, trimesters: null, isForFertile: false } })) }),
    interactions: { between: () => [], gapsOf: (id) => ({ hasSources: true, notCovered: lines.some((l) => l.pairs && hasOf(l).includes(id)) ? ['เรื่องสมมติ'] : [] }) },
  }
  const facts = { today: '2026-06-15', at: 0, lots: [], staff: [], onDuty: [], posts: [], needsShift: false, codes: { ingredients: new Set([1, 2, 3, 8, 9]), groups: new Set(['madeup_topic']), conditions: new Set(['kidney', 'liver']) }, drugs, ...more } as unknown as SaleFacts
  return { bill, facts, its: coverageOf(bill, facts) }
}
const [notAsked, unknown] = [{ is: 'not_asked' }, { is: 'unknown' }]
const drugsOf = (...of: Parameters<typeof sold>) => sold(...of).its!.drugs.map(({ productId, checked, lacks }) => [productId, checked, lacks.join(' ')].filter(Boolean).join(' '))
const subjectsOf = (...of: Parameters<typeof sold>) => sold(...of).its!.subjects.map(({ subject, checked }) => `${subject} ${checked}`)
const everything = (is: string) => ['allergies', 'duplicates', 'interactions', 'patient'].map((subject) => `${subject} ${is}`)

test('SAF-04/S1 each drug counts once, also one of an unknown kind, and nothing else does', () => {
  const [herbal, supplement, gauze] = [{ id: 3, kind: 'herbal' }, { id: 4, kind: 'supplement' }, { id: 5, kind: 'medical_supply', has: [] }]
  expect(drugsOf([{ id: 1 }, { id: 1 }, { id: 2, kind: null }, herbal, supplement, gauze, { ...herbal, id: 8, waits: true }])).toEqual(['1 all', '2 all', '8 all'])
  for (const lines of [[herbal], [supplement], [gauze], [herbal, supplement, gauze]]) expect(sold(lines).its).toBeNull()
})
test('SAF-04/S2 a drug is all checked only when nothing is missing for any subject', () => {
  expect([drugsOf([{ id: 1 }]), subjectsOf([{ id: 1 }])]).toEqual([['1 all'], everything('all')])
  expect(drugsOf([{ id: 1, lacks: ['child'] }, { id: 2 }])).toEqual(['1 part patient', '2 all'])
  expect(drugsOf([{ id: 1, pairs: true }, { id: 2 }])).toEqual(['1 part interactions', '2 all'])
  expect(drugsOf([{ id: 1, lacks: ['madeup_topic'] }], { allergies: named({ group: 'madeup_topic' }) })).toEqual(['1 part allergies'])
  expect(drugsOf([{ id: 1, has: [9] }, { id: 2, has: [9] }])).toEqual(['1 part duplicates', '2 part duplicates'])
  expect(drugsOf([{ id: 1, known: 'partial' }, { id: 2, known: 'unknown' }])).toEqual(['1 part allergies duplicates interactions patient', '2 none allergies duplicates interactions patient'])
  // What somebody said, and nobody can compare.
  expect(drugsOf([{ id: 1 }], { conditions: named({ text: 'โรคสมมติ' }) })).toEqual(['1 part patient'])
  expect(drugsOf([{ id: 1 }], { medicines: named({ text: 'ยาสมมติ' }) })).toEqual(['1 part duplicates interactions'])
  expect(drugsOf([{ id: 1 }], { allergies: named({ text: 'ยาสมมติ' }) })).toEqual(['1 part allergies'])
  expect(drugsOf([{ id: 1 }], { allergies: named({ ingredientId: 3 }) })).toEqual(['1 part allergies']) // which others it crosses to
})
test('SAF-04/S3 without data of drugs nothing is checked, of any drug and any subject', () => {
  for (const more of [{ drugs: null, codes: null }, { drugs: undefined, codes: undefined }]) for (const answers of [{}, nothingAsked]) {
    const { its } = sold([{ id: 1 }, { id: 2 }], answers, more)
    expect([its!.drugs.map(({ checked }) => checked), its!.subjects.map(({ checked }) => checked), its!.contents.map(({ because }) => because)]).toEqual([['none', 'none'], ['none', 'none', 'none', 'none'], ['no_drug_data']])
  }
})
test('SAF-04/S4 an answer that is missing moves no drug, and its subject is not checked', () => {
  const [age, conditions] = [notAsked, unknown]
  for (const answers of [nothingAsked, Object.fromEntries(Object.keys(nothingAsked).map((topic) => [topic, unknown]))]) {
    expect([drugsOf([{ id: 1 }], answers), subjectsOf([{ id: 1 }], answers)]).toEqual([['1 all'], everything('none')])
  }
  const { its } = sold([{ id: 1 }], { age, conditions }, {}, ['kidney', 'child'])
  expect([its!.subjects.at(-1), its!.ask, its!.isWarned]).toEqual([{ subject: 'patient', checked: 'part', why: [], gaps: [{ topic: 'age', why: 'not_asked' }, { topic: 'conditions', why: 'unknown' }] }, ['age', 'conditions'], false])
  // What the data lack counts before somebody asks, and not once the answer is none.
  for (const [topic, code] of [['pregnancy', 'pregnancy'], ['conditions', 'liver'], ['g6pd', 'g6pd'], ['breastfeeding', 'breastfeeding'], ['allergies', 'madeup_topic']]) {
    const of = (answer: object) => drugsOf([{ id: 1, lacks: [code!] }], { [topic!]: answer })
    const subject = topic === 'allergies' ? topic : 'patient'
    expect([of(notAsked), of(unknown), of({ is: 'none' })], code).toEqual([[`1 part ${subject}`], [`1 part ${subject}`], ['1 all']])
  }
  // Of what somebody takes, no document says all.
  expect([drugsOf([{ id: 1 }], { medicines: notAsked }), drugsOf([{ id: 1 }], { medicines: named({ ingredientId: 9 }) })]).toEqual([['1 all'], ['1 all']])
  expect([drugsOf([{ id: 1, pairs: true }], { medicines: notAsked }), drugsOf([{ id: 1, pairs: true }])]).toEqual([['1 part interactions'], ['1 all']])
  expect(sold([{ id: 1 }], { g6pd: yes }, {}, ['g6pd']).its!.isWarned).toBe(true)
})
test('SAF-04/S5 a drug alone has nothing to be compared with while nobody knows what else is taken', () => {
  const medicines = notAsked
  expect(subjectsOf([{ id: 1 }, { id: 1 }], { medicines })).toEqual(['allergies all', 'duplicates none', 'interactions none', 'patient all'])
  for (const other of [{ id: 2 }, { id: 3, kind: 'herbal' }]) expect(subjectsOf([{ id: 1 }, other], { medicines })).toEqual(['allergies all', 'duplicates part', 'interactions part', 'patient all'])
  // Gauze is nothing to compare with, and neither is what nobody knows the contents of.
  for (const other of [{ id: 3, kind: 'medical_supply', has: [] }, { id: 3, kind: 'herbal', known: 'unknown' }]) expect(subjectsOf([{ id: 1 }, other], { medicines })).toEqual(['allergies all', 'duplicates none', 'interactions none', 'patient all'])
})
test('SAF-04/S2 what is not known of another product keeps the drug from being all checked, and what no document says of it only the subject', () => {
  for (const other of [{ id: 3, kind: 'herbal' }, { id: 3, kind: 'supplement' }, { id: 3 }]) for (const known of ['unknown', 'partial']) {
    expect([drugsOf([{ id: 1 }, { ...other, known }])[0], subjectsOf([{ id: 1 }, { ...other, known }]).slice(1, 3)], known).toEqual(['1 part duplicates interactions', ['duplicates part', 'interactions part']])
  }
  const herbal = { id: 3, kind: 'herbal', pairs: true }
  expect([drugsOf([{ id: 1 }, herbal]), subjectsOf([{ id: 1 }, herbal])]).toEqual([['1 all'], ['allergies all', 'duplicates all', 'interactions part', 'patient all']])
})
const isNone = (...of: Parameters<typeof sold>) => sold(...of).its!.isNoneFound
test('SAF-04/S8 none is found only when something was compared for every subject and no warning waits for an answer', () => {
  const two = [{ id: 1 }, { id: 2 }]
  expect([isNone([{ id: 1 }]), isNone([{ id: 1, lacks: ['child'] }]), isNone(two, { medicines: notAsked }), isNone([{ id: 1 }], { g6pd: unknown })]).toEqual([true, true, true, true])
  expect([isNone([{ id: 1 }], { medicines: notAsked }), isNone([{ id: 1 }], { allergies: unknown }), isNone(two, nothingAsked), isNone([{ id: 1 }], {}, { drugs: null })]).toEqual([false, false, false, false])
  expect([isNone([{ id: 1 }], { g6pd: unknown }, {}, ['g6pd']), isNone([{ id: 1 }], { g6pd: yes }, {}, ['g6pd']), isNone([{ id: 1 }], {}, {}, ['g6pd'])]).toEqual([false, false, true])
})
test('SAF-04/S6 nothing that a gate could not check of a drug is lost, and what the gates find stays as it was', () => {
  // A warning that needs no press (caution) is one all the same.
  expect(sold([{ id: 1 }], { conditions: named({ code: 'kidney' }) }, {}, ['kidney']).its!.isWarned).toBe(true)
  const lines: Line[] = [{ id: 1, lacks: ['child', 'kidney', 'madeup_topic'], pairs: true }, { id: 2, known: 'partial' }, { id: 3, kind: 'herbal', known: 'unknown' }, { id: 8, known: 'unknown' }, { id: 9 }]
  for (const answers of [{}, nothingAsked, { allergies: named({ ingredientId: 2 }, { group: 'madeup_topic' }), conditions: named({ code: 'kidney' }), medicines: named({ ingredientId: 9 }) }]) for (const more of [{}, { drugs: null }]) {
    const { bill, facts, its } = sold(lines, answers, more, ['kidney', 'g6pd'])
    const before = checkSale(bill, facts)
    const told = [...its!.contents, ...its!.subjects.flatMap(({ why }) => why)]
    const moved = before.findings.filter((f) => isOfCoverage(f, bill))
    expect(moved.length).toBeGreaterThan(0)
    for (const { because, lines: at, ask, gaps } of moved) {
      if (ask) expect(its!.ask).toEqual(ask)
      else if (gaps) expect(new Set(its!.subjects.flatMap((s) => s.gaps))).toEqual(new Set(gaps))
      else expect(told.find((f) => f.because === because)?.lines, because).toEqual(expect.arrayContaining(at))
    }
    // Those that stop the bill, that have to be seen, or that are about other products alone.
    const left = before.findings.filter((f) => !moved.includes(f))
    for (const f of before.findings) if (f.outcome !== 'unknown' || f.by !== null || f.lines.every((i) => i === 2)) expect(left).toContain(f)
    expect(checkSale(bill, facts)).toEqual(before)
  }
})
