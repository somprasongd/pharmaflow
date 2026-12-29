import { expect, test } from 'vitest'
import { checkSale, nothingAsked, whatStops, type Answers, type DrugFacts, type SaleBill, type SaleFacts } from '../index'

// What a bill with a drug still needs since gates 6, 7 and 8 have their rules (test/scenarios/POS-07.md, from S24 on). Every product is made up.
// 1 to 3 and 9 are no real ingredients. The others have the numbers and the names of the central data. 700 was merged into 788.
const names: Record<number, string> = { 1: 'Madeup 1', 2: 'Madeup 2', 3: 'Madeup 3', 95: 'Brompheniramine', 155: 'Chlorpheniramine', 203: 'Cyproheptadine', 221: 'Dextromethorphan', 238: 'Dimenhydrinate', 242: 'Diphenhydramine', 252: 'Doxylamine', 355: 'Hydroxyzine', 605: 'Promethazine', 752: 'Tramadol', 764: 'Triprolidine', 788: 'Warfarin' }
const ingredient: DrugFacts['ingredient'] = (id) => { const main = id === 700 ? 788 : id; return names[main] ? { id: main, nameEn: names[main], isGroup: false } : null }
const [assistant, pharmacist, withoutRight] = [1, 2, 3]
const everyGate = Array.from({ length: 28 }, (_, i) => i)
const holds = [pharmacist, withoutRight].map((staffId) => ({ staffId, type: 'in_charge', startsOn: '2026-01-01', endsOn: null, notifiedOn: null }))

interface Line { kind?: string | null; legalClass?: string | null; has?: number[]; known?: string; quantity?: number; [more: string]: unknown }
/** The assistant sells, and the pharmacist is on duty. */
function sold(lines: Line[], facts: object = {}, answers: Partial<Answers> = {}) {
  const goods = lines.map(({ has = [1], known = has.length ? 'complete' : 'none', quantity = 1, ...product }, i) => ({ id: i + 1, has, known, quantity, product }))
  const bill = {
    id: 'bill', rulesVersion: 1, sellerId: assistant, receiver: null, buyer: null, isForAnother: null, answers: { ...nothingAsked, ...answers }, isMember: false, discount: null,
    lines: goods.map(({ id, known, quantity, product }) => ({ productId: id, unitId: 1, quantity, baseUnits: 1, picked: null, newLotExpiresOn: null, unitRetiredAt: null, cost: null, overrideSatang: null, prices: [{ kind: 'retail', minQty: 1, satang: 100, isTotal: false, isCancelled: false, startsAt: 0 }],
      product: { kind: 'drug', legalClass: 'general', needsPharmacist: false, namedLikeDrug: false, isInfantFormula: false, isForSale: true, hasIngredient: known === 'none' ? false : known === 'unknown' ? null : true, dosageForm: 'tablet', baseUnit: 'เม็ด', ...product } })),
  } as unknown as SaleBill
  const around = {
    today: '2026-06-15', at: 0, lots: goods.map(({ id }) => ({ id, productId: id, expiresOn: '2027-01-31', sellable: 99, quarantined: 0, toDestroy: 0 })), needsShift: false, isShiftOpen: true, isOnCredit: false, sellerPinAt: 0, seesCost: false, ceiling: 0,
    staff: [{ id: assistant, mayDispense: false, mayOverrideSafety: true, mayExceedDiscount: true }, { id: pharmacist, mayDispense: true, mayOverrideSafety: true, mayExceedDiscount: true }, { id: withoutRight, mayDispense: true, mayOverrideSafety: false, mayExceedDiscount: true }],
    onDuty: [pharmacist], posts: holds, codes: { ingredients: new Set([...Object.keys(names).map(Number), 700]), groups: new Set(), conditions: new Set() },
    drugs: {
      ingredient, inProduct: (id: number) => ({ known: goods[id - 1]!.known, ingredients: goods[id - 1]!.has.map((each) => ingredient(each)!), isConfirmed: true, area: 'systemic' }), ofTopic: () => ({ warnings: [], gaps: [] }), patientTopics: [], ofPatientTopic: () => ({ warnings: [], gaps: [] }),
      interactions: { between: (a: number, b: number) => ([a, b].toSorted().join() === '2,3' ? [{ code: 'R', severity: 'stop', effect: 'ผลสมมติ', management: 'จัดการสมมติ', applies: null, isChecked: true, sides: [a, b].map((ingredientId) => ({ ingredientId, areas: ['systemic'] })) }] : []), gapsOf: () => ({ hasSources: true, notCovered: [] }) },
    },
    ...facts,
  } as unknown as SaleFacts
  const { findings, seal, outcome } = checkSale(bill, around)
  const gatesOf = (these: typeof findings) => [...new Set(these.map((f) => f.gate))]
  /** What is left when these people approve every gate there is. */
  const after = (by: number[], reason?: string) => gatesOf(whatStops(bill, around, by.map((staffId) => ({ seal: seal!, staffId, gates: everyGate, ...(reason && { reason }) }))))
  return { bill, facts: around, findings, outcome, stops: gatesOf(whatStops(bill, around, [])), after, left: after([assistant, pharmacist], 'เหตุผลสมมติ') }
}

const dangerous = { legalClass: 'dangerous' }
const tramadolGates = [16, 17, 18, 19, 20, 21, 22, 23, 27]
/** stops: the gates that stop it. left: those that are left when the seller and the pharmacist approve all of them, with a reason. */
const rows: [what: string, lines: Line[], stops: (number | null)[], left: (number | null)[], facts?: object][] = [
  ...[null, undefined, 'unknown'].map((legalClass): (typeof rows)[number] => [`no class: ${legalClass}`, [{ legalClass }], [2, 4], [2]]),
  ['no kind', [{ kind: null, legalClass: null }], [2, 4], [2]], ['a food by a name like a drug', [{ kind: 'food', legalClass: null, namedLikeDrug: true }], [2, 4], [2]], ['a general drug that waits', [{ needsPharmacist: true }], [2, 4], [2]],
  ...['psychotropic2', 'narcotic2', 'made_up'].map((legalClass): (typeof rows)[number] => [legalClass, [{ legalClass }], [2, 4], [2]]),
  // Nobody can tell its price either.
  ['a kind that is not known here', [{ kind: 'vaccine', legalClass: null }], [2, 4, 15], [2, 15]], ['a food with a class', [{ kind: 'food', legalClass: 'general' }], [2], [2]],
  ['special', [{ legalClass: 'special' }], [4, 5], [5]],
  ['dangerous', [dangerous], [4], []],
  ['dangerous, nobody on duty', [dangerous], [3, 4], [3, 4], { onDuty: [] }], ['dangerous, nobody knows who is', [dangerous], [3, 4], [3, 4], { onDuty: null }],
  ['dangerous, on duty but not in charge', [dangerous], [3, 4], [3, 4], { posts: [] }], ['dangerous, nobody knows who is in charge', [dangerous], [3, 4], [3, 4], { posts: null }],
  ...['drug', 'herbal', 'supplement', 'household'].flatMap((kind): (typeof rows)[number][] => {
    const its = { kind, legalClass: kind === 'drug' ? 'general' : null }
    return [[`tramadol in a ${kind}`, [{ ...its, has: [752] }], [25], [25]], [`tramadol in a ${kind}, in a shop that sells it`, [{ ...its, has: [752] }], tramadolGates, tramadolGates, { sellsTramadol: true }], [`warfarin in a ${kind}`, [{ ...its, has: [788] }], [24], [24]]]
  }),
  ['too many tablets', [{ ...dangerous, has: [221], quantity: 21 }], [4, 26], [26]], ['nobody can count them', [{ ...dangerous, has: [221], dosageForm: null }], [4, 26], [26]],
  ['on credit', [{}], [13], [13], { isOnCredit: true }], ['nobody knows whether it is on credit', [{}], [13], [13], { isOnCredit: undefined }],
  ['not for sale', [{ isForSale: false }], [null], [null]], ['expired', [{}], [12], [12], { lots: [{ id: 1, productId: 1, expiresOn: '2026-01-31', sellable: 9, quarantined: 0, toDestroy: 0 }] }],
  ['held', [{}], [12], [12], { lots: [{ id: 1, productId: 1, expiresOn: '2027-01-31', sellable: 0, quarantined: 9, toDestroy: 0 }] }],
  ...[['no data', {}, { drugs: null }], ['not in the data', { known: 'not_here', has: [] }], ['nothing known', { known: 'unknown', has: [] }], ['not all known', { known: 'partial' }], ['a word that nobody knows', { known: 'made_up', has: [] }]].flatMap(([what, its, facts]): (typeof rows)[number][] => [
    [`dangerous, ${what as string}`, [{ ...dangerous, ...(its as Line) }], [4], [], facts as object], [`general, ${what as string}`, [its as Line], [], [], facts as object],
  ]),
  ['general, nobody on duty', [{}], [], [], { onDuty: [], posts: null }], ['a herbal and a supplement', [{ kind: 'herbal', legalClass: null }, { kind: 'supplement', legalClass: null, has: [2] }], [], []],
]

test.each(rows)('POS-07/S24 %s', (_, lines, stops, left, facts) => {
  const its = sold(lines, facts)
  expect([its.stops, its.left]).toEqual([stops, left])
})
const because = (lines: Line[], facts?: object) => sold(lines, facts).findings.map((f) => `${f.because} ${f.by}`)
test('POS-07/S24 what passes on purpose is told, and never as if nothing were missing', () => {
  expect(because([{}])).toEqual(['history_incomplete null'])
  expect(because([{}], { drugs: null })).toContain('no_drug_data null')
  expect(because([{ known: 'partial' }])).toContain('ingredients_partial null')
  // Whoever approves a dangerous drug sees that nobody can tell whether it is one that the law limits.
  expect([because([dangerous], { drugs: null }), because([{ ...dangerous, known: 'partial' }])]).toEqual([expect.arrayContaining(['regulated_no_data seller']), expect.arrayContaining(['tramadol_unknown seller'])])
})

test('POS-07/S25 past an allergy or a pair goes only a pharmacist here who may override the safety gates, with a reason', () => {
  const allergic = { allergies: { is: 'yes', these: [{ ingredientId: 1 }] } } as const
  for (const [gate, lines, answers] of [[6, [{}], allergic], [7, [{ has: [2] }, { has: [3] }], {}]] as [number, Line[], Partial<Answers>][]) {
    const its = sold(lines, { onDuty: [pharmacist, withoutRight] }, answers)
    expect([its.stops, its.after([pharmacist], 'เหตุผลสมมติ'), its.after([pharmacist]), its.after([withoutRight], 'เหตุผลสมมติ'), its.after([assistant], 'เหตุผลสมมติ')]).toEqual([[gate], [], [gate], [gate], [gate]])
    // Not on duty, and not in charge.
    for (const more of [{ onDuty: [withoutRight] }, { posts: holds.slice(1) }]) expect(sold(lines, more, answers).after([pharmacist], 'เหตุผลสมมติ')).toEqual([gate])
    // The dangerous drug itself needs no more than before.
    const both = sold(lines.map((l) => ({ ...l, ...dangerous })), { onDuty: [pharmacist, withoutRight] }, answers)
    expect([both.stops, both.after([withoutRight], 'เหตุผลสมมติ'), both.after([pharmacist], 'เหตุผลสมมติ')]).toEqual([[4, gate], [gate], []])
  }
  for (const mayOverrideSafety of [undefined, 'yes', 1]) expect(sold([{}], { staff: [{ id: pharmacist, mayDispense: true, mayOverrideSafety, mayExceedDiscount: true }] }, allergic).after([pharmacist], 'เหตุผลสมมติ')).toEqual([6])
})

const takes = (...ids: number[]) => ({ medicines: { is: 'yes', these: ids.map((ingredientId) => ({ ingredientId })) } }) as const
/** What is asked of whoever takes warfarin. inr: in hundredths, or why there is none. */
const asked = (inr: number | 'unknown' | 'not_asked' = 250, bleeding = 'none', headInjury = 'none') => ({ warfarin: { bleeding, headInjury, inr: typeof inr === 'number' ? { is: 'yes', hundredths: inr } : { is: inr } } }) as Partial<Answers>
const of8 = (its: ReturnType<typeof sold>) => its.findings.filter((f) => f.gate === 8 && f.because.startsWith('warfarin_')).map((f) => `${f.outcome} ${f.because} ${f.by}`)
const [review, notAsked, unknown, hospital, doctor] = ['warning warfarin_review null', 'warning warfarin_not_asked seller', 'unknown warfarin_unknown null', 'blocked warfarin_hospital pharmacist', 'blocked warfarin_doctor pharmacist']
test('POS-07/S26 POS-07/S31 whoever takes warfarin was not asked yet, which is told and stops nothing, and nobody else hears of it', () => {
  for (const answers of [takes(788), takes(700), takes(1, 788)]) for (const kind of ['drug', 'herbal']) {
    const its = sold([{ kind: 'household', legalClass: null, has: [] }, { kind, legalClass: kind === 'drug' ? 'general' : null }], {}, answers)
    expect([its.stops, of8(its), its.findings.find((f) => f.because === 'warfarin_not_asked')?.lines]).toEqual([[], [notAsked], [1]])
  }
  const bleeds = asked('unknown', 'yes')
  for (const answers of [takes(1), takes(752), {}, { medicines: { is: 'none' } }, { allergies: { is: 'yes', these: [{ ingredientId: 788 }] } }] as Partial<Answers>[]) expect(of8(sold([{ has: [2] }], {}, { ...answers, ...bleeds })), JSON.stringify(answers)).toEqual([])
  expect(of8(sold([{ kind: 'supplement', legalClass: null }], {}, { ...takes(788), ...bleeds }))).toEqual([review])
})
test.each<[string, Partial<Answers>, string[]]>([
  ['bleeding', asked(250, 'yes'), [hospital]], ['a blow to the head', asked(250, 'none', 'yes'), [hospital]], ['bleeding is stronger than an INR for a doctor', asked(500, 'yes'), [hospital]],
  ['bleeding, and the rest was not asked', asked('not_asked', 'yes', 'not_asked'), [hospital, notAsked]], ['bleeding without an INR', asked('unknown', 'yes'), [hospital, unknown]],
  ...([[149, 'warning warfarin_doctor seller'], [150], [399], [400, 'warning warfarin_doctor seller'], [499, 'warning warfarin_doctor seller'], [500, doctor], [800, doctor], [801, hospital]] as const).map(([inr, says]): [string, Partial<Answers>, string[]] => [`an INR of ${inr / 100}`, asked(inr), [...(says ? [says] : []), ...(says?.startsWith('blocked') ? [] : [review])]]),
  ['no INR', asked('unknown'), [unknown, review]], ['nobody knows', asked('unknown', 'unknown', 'unknown'), [unknown, review]], ['one of them was not asked', asked(250, 'not_asked'), [notAsked]],
  ...[{ bleeding: 'yes' }, { bleeding: 'yes', headInjury: 'none', inr: { is: 'yes', hundredths: 2.5 } }, { bleeding: 'yes', headInjury: 'none', inr: { is: 'yes', hundredths: 0 } }, 'yes', null].map((warfarin): [string, Partial<Answers>, string[]] => [`unreadable: ${JSON.stringify(warfarin)}`, { warfarin } as unknown as Partial<Answers>, [notAsked]]),
])('POS-07/S32 POS-07/S33 POS-07/S35 %s', (_, answers, says) => {
  const stops = says.some((each) => each.startsWith('blocked')) ? [8] : []
  // Also where the device cannot tell which medicine the number is.
  for (const [facts, id] of [[{}, 788], [{ drugs: null, codes: null }, 788], [{}, 999]] as const) {
    const its = sold([{}], facts, { ...takes(id), ...answers })
    expect([of8(its), its.stops], `${id}`).toEqual([says, stops])
  }
})
test('POS-07/S32 only a pharmacist in charge who is on duty takes note of it, without a reason or another right, and not of another bill', () => {
  const answers = { ...takes(788), ...asked('unknown', 'yes') }
  const its = sold([{}], { onDuty: [pharmacist, withoutRight] }, answers)
  expect([its.stops, its.after([assistant]), its.after([pharmacist]), its.after([withoutRight])]).toEqual([[8], [8], [], []])
  for (const more of [{ onDuty: [] }, { posts: [] }]) expect(sold([{}], more, answers).after([pharmacist])).toEqual([8])
  const seals = [answers, { ...answers, ...asked('unknown', 'none', 'yes') }].map((each) => checkSale(sold([{}], {}, each).bill, sold([{}], {}, each).facts).seal)
  expect(seals[0]).not.toBe(seals[1])
})
const inWords = (...these: string[]) => ({ medicines: { is: 'yes', these: these.map((text) => ({ text })) } }) as const
const noData = { drugs: null, codes: null }
test('POS-07/S26 POS-07/S30 however it was put in, and with or without data of drugs', () => {
  const said = ['Warfarin', 'วาร์ฟาริน', ' WARFARIN ', 'war farin', 'วาร์ ฟาริน', 'warfarin 3 mg', 'Warfarin3mg', 'วาร์ฟาริน 5 มก.', 'กินวาร์ฟารินอยู่', 'กินwarfarinทุกวัน', 'Madeup 1, warfarin / Madeup 2', 'ยาสมมติ+วาร์ฟาริน', 'วาร์\u200bฟาริน', 'ｗａｒｆａｒｉｎ']
  for (const facts of [{}, noData]) {
    for (const words of said) expect([of8(sold([{}], facts, inWords(words))), of8(sold([{}], facts, inWords('ยาสมมติ', words)))], words).toEqual([[notAsked], [notAsked]])
    // Another drug, a name that only looks like it, and a brand that matches nothing.
    for (const words of ['Madeup 1', 'warfarinol', 'Xwarfarin', 'วาร์สมมติ', 'ฟาริน', 'ยี่ห้อสมมติ 3 mg', '?']) expect(of8(sold([{}], facts, inWords(words))), words).toEqual([])
    expect(of8(sold([{ kind: 'household', legalClass: null, has: [] }], facts, inWords('warfarin')))).toEqual([])
  }
  // A number that this device cannot look up may be warfarin. One that it knows as something else is not.
  for (const [facts, id] of [[noData, 788], [noData, 700], [{ drugs: {} }, 788], [{}, 999]] as const) expect(of8(sold([{}], facts, takes(id))), `${id}`).toEqual([notAsked])
  expect([of8(sold([{}], { codes: null }, takes(788))), of8(sold([{}], { codes: null }, takes(1)))]).toEqual([[notAsked], []])
})
