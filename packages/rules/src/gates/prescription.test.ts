import { expect, test } from 'vitest'
import { checkSale, isToSee, leftOf, lookedAt, nothingAsked, whyLost, type OfPrescription, type PrescriptionField, type ProductToSell, type SaleBill, type SaleFacts, type SaleLine } from '../index'

// Everything here is made up. What is in the drugs comes from data that are made up too.
const [assistant, pharmacist, every] = [1, 2, Array.from({ length: 28 }, (_, i) => i)]
const [sealA, sealB] = ['0a'.repeat(32), '0b'.repeat(32)]
const whole: OfPrescription = { seal: sealA, missing: [], profession: 'physician' }
const drug = { kind: 'drug', legalClass: 'special', needsPharmacist: false, namedLikeDrug: false, isInfantFormula: false, isForSale: true, hasIngredient: true } as ProductToSell
const ids = { s: 1, A: 2, C: 3, G: 4, D: 5, T: 6 }
const products: Record<string, ProductToSell> = {
  s: { ...drug, kind: 'household', legalClass: null, hasIngredient: false }, A: drug, C: drug, G: { ...drug, legalClass: 'general' }, D: { ...drug, legalClass: 'dangerous', dosageForm: 'tablet', baseUnit: 'เม็ด' }, T: drug,
}
const register = [{ id: 752, nameEn: 'Tramadol' }, { id: 788, nameEn: 'Warfarin' }, { id: 221, nameEn: 'Dextromethorphan' }, { id: 5, nameEn: 'Madeup five' }, { id: 6, nameEn: 'Madeup six' }].map((i) => ({ ...i, isGroup: false }))
const inside: Record<number, number> = { [ids.A]: 5, [ids.C]: 6, [ids.G]: 5, [ids.D]: 221, [ids.T]: 752 }
const facts = {
  today: '2026-06-15', at: 0, lots: Object.values(ids).map((id) => ({ id, productId: id, expiresOn: '2099-01-31', sellable: 99, quarantined: 0, toDestroy: 0 })), needsShift: false, isShiftOpen: true, isOnCredit: false, sellerPinAt: 0, seesCost: false, ceiling: 0,
  staff: [{ id: assistant, mayDispense: false, mayOverrideSafety: false, mayExceedDiscount: false }, { id: pharmacist, mayDispense: true, mayOverrideSafety: true, mayExceedDiscount: true }], onDuty: [pharmacist], posts: [{ staffId: pharmacist, type: 'in_charge', startsOn: '2026-01-01', endsOn: null, notifiedOn: null }],
  drugs: { ingredient: (id: number) => register.find((i) => i.id === id) ?? null, inProduct: (id: number) => ({ known: inside[id] ? 'complete' : 'none', ingredients: register.filter((i) => i.id === inside[id]), isConfirmed: true }), ofTopic: () => ({ warnings: [], gaps: [] }) },
} as unknown as SaleFacts
/** text reads "sA*C": soap, A on the prescription and C not on it. */
function of(text: string, prescription: unknown = text.includes('*') ? whole : null, more: object = {}, seller = assistant): SaleBill {
  const lines = [...text.matchAll(/(\w)(\*?)/g)].map(([, name, mark]) => ({
    productId: ids[name as 's'], unitId: 1, product: products[name!]!, quantity: 1, baseUnits: 1, picked: null, newLotExpiresOn: null, unitRetiredAt: null, cost: null, overrideSatang: null, prices: [{ kind: 'retail', minQty: 1, satang: 100, isTotal: false, isCancelled: false, startsAt: 0 }], ...(mark && { isPrescribed: true }), ...more,
  })) as unknown as SaleLine[]
  return { id: 'bill', rulesVersion: 1, sellerId: seller, receiver: 'made up', buyer: null, isForAnother: null, answers: nothingAsked, isMember: false, discount: null, prescription: prescription as OfPrescription, lines }
}
const says = (bill: SaleBill, gates = [5, 10]) => checkSale(bill, facts).findings.filter((f) => gates.includes(f.gate!)).map((f) => [f.gate, f.outcome, f.because, f.lines.join(), ...(f.lacks ?? [])].join(' '))
/** What still stops it after everybody gave a PIN for everything, with a reason. */
const left = (bill: SaleBill) => leftOf(bill, facts, [assistant, pharmacist].map((staffId) => ({ seal: checkSale(bill, facts).seal!, staffId, gates: every, reason: 'made up' }))).stops.map((f) => `${f.gate} ${f.because} ${f.lines.join()}`)
/** By line, whether the bill says that gate 10 was looked at. */
const tenOf = (bill: SaleBill) => lookedAt(bill, facts)!.lines.map((l) => l && l.gates.includes(10))
const lost = (was: SaleBill, now: SaleBill, gate = 4) => whyLost(checkSale(was, facts).seal!, checkSale(now, facts).seal, gate)

test('POS-07/S80 POS-07/S82 a specially controlled drug passes gate 5 only when the prescription is for it, whoever gives a PIN', () => {
  for (const [bill, want] of [
    ['A*', []], ['A*C', ['5 not_on_prescription 1']], ['CA*A', ['5 not_on_prescription 0,2']], ['A*C*', []], ['s*A', ['5 not_on_prescription 1']], ['AC', ['5 no_prescription 0,1']], ['DG', []], ['D*G*', []],
  ] as const) expect([bill, left(of(bill))]).toEqual([bill, want])
  for (const wrong of [null, 0, 'x', [], {}, { ...whole, seal: '' }, { ...whole, seal: 'made up' }, { ...whole, seal: sealA.toUpperCase() }]) expect(left(of('A*', wrong)), JSON.stringify(wrong)).toEqual(['5 no_prescription 0'])
  expect(left(of('A', whole)), 'for nothing in it').toEqual(['5 no_prescription 0'])
  expect(left(of('A', whole, { isPrescribed: 'yes' }))).toEqual(['5 no_prescription 0'])
  const unsure = of('A*', whole, { product: { ...drug, needsPharmacist: true } })
  expect([says(unsure), left(unsure)]).toEqual([[], ['2 waits_for_pharmacist 0']])
})

test('POS-07/S81 without who prescribed, or with another profession, there is none, and it says what is missing', () => {
  for (const missing of [['prescriberName'], ['prescriberProfession'], ['prescriberName', 'prescriberProfession']] as const) {
    const bill = of('A*D*', { ...whole, missing, profession: (missing as readonly string[]).includes('prescriberProfession') ? null : 'physician' })
    expect(says(bill)).toEqual([`5 blocked no_prescriber 0 ${missing.join(' ')}`])
    expect(left(bill)).toEqual(['5 no_prescriber 0'])
  }
  for (const profession of ['dentist', 'veterinarian']) expect(says(of('A*', { ...whole, profession }))).toEqual([])
  for (const profession of ['nurse', '', null, undefined, 1, 'Physician']) expect(left(of('A*', { ...whole, profession })), String(profession)).toEqual(['5 prescriber_not_allowed 0'])
})

test('POS-07/S83 what else is missing is one warning with the button to pay, and stops nothing', () => {
  const rest: PrescriptionField[] = ['prescriberPlace', 'patientName', 'patientAge', 'patientAddress', 'prescriptionNo']
  for (const missing of [...rest.map((field) => [field]), rest]) {
    const bill = of('sA*C*', { ...whole, missing }, {}, pharmacist)
    expect(says(bill)).toEqual([`10 warning prescription_incomplete 1,2 ${missing.join(' ')}`])
    expect(leftOf(bill, facts, []).stops).toEqual([])
    expect(checkSale(bill, facts).findings.filter((f) => f.gate === 10).every(isToSee)).toBe(true)
  }
  // Gate 5 says who, once. A dangerous drug needs no prescription, so there it is only missing.
  expect(says(of('A*', { ...whole, missing: ['prescriberName', 'patientAge'] }))).toEqual(['5 blocked no_prescriber 0 prescriberName', '10 warning prescription_incomplete 0 patientAge'])
  expect(says(of('D*', { ...whole, missing: ['prescriberName'] }))).toEqual(['10 warning prescription_incomplete 0 prescriberName'])
  expect(says(of('s*', { ...whole, missing: rest })), 'for soap').toEqual([])
  expect(says(of('A*', { ...whole, missing: null }))).toEqual(['5 blocked no_prescriber 0 prescriberName prescriberProfession', `10 warning prescription_incomplete 0 ${rest.join(' ')}`])
})

test('POS-07/S84 one PIN for gate 4 is enough, and a pharmacist who sells needs none', () => {
  const approved = (bill: SaleBill) => leftOf(bill, facts, [{ seal: checkSale(bill, facts).seal!, staffId: pharmacist, gates: [4] }]).stops
  expect(leftOf(of('A*'), facts, []).stops.map((f) => f.gate)).toEqual([4])
  expect(approved(of('A*'))).toEqual([])
  expect(leftOf(of('A*', whole, {}, pharmacist), facts, []).stops).toEqual([])
})

// The same table as TestAPharmacistSawWhatThePrescriptionIsFor of the server.
test.each([
  ['A*', 'A* sA* A*s s*A*', 'C* CA* A*C C*A* A*C* A*A* AA*'], ['sA*', 'A* sA* A*s', 's*A C*'], ['A*s', 'A* sA*', 'A*C'], ['s*A*', 'A* A*s', 's*A'], ['A*C', 'A* CA* A*C sA*', 'C* C*A A*C* C*A*'],
  ['CA*', 'A* A*C', 'C* C*A AC*'], ['A*C*', 'A* C* C*A*', 'A*C CA* AC*'], ['A*A', 'A* AA*', 'A*A* A*AA'], ['AA*', 'A* A*A', 'A*A* AAA*'],
])('POS-07/S85 %s was approved, and holds as on the server', (was, holds, not) => {
  for (const now of holds.split(' ')) expect([now, lost(of(was), of(now))]).toEqual([now, null])
  for (const now of not.split(' ')) expect([now, lost(of(was), of(now))]).not.toEqual([now, null])
})

test('POS-07/S85 POS-07/S86 another prescription, one that came or one that went is another thing to look at, and no discount hangs on it', () => {
  const other = of('A*', { ...whole, seal: sealB })
  for (const gate of [4, 6, 7, 8]) expect([[of('A*'), other], [of('A'), of('A*')], [of('A*'), of('A')], [of('A*C'), of('C')], [of('A*'), of('C*')]].map(([was, now]) => lost(was!, now!, gate))).toEqual([...Array<string>(4).fill('prescription'), 'drug'])
  expect([lost(of('A*C'), of('A*C*')), lost(of('A*C*'), of('A*C'))]).toEqual(['prescription', 'prescription'])
  expect([lost(of('As*'), of('A')), lost(of('A*s*'), of('A*'))], 'soap was all that it was for').toEqual(['prescription', null])
  const product = { overrideSatang: 50 }
  expect([lost(of('A', null, product), of('A*', whole, product), 15), lost(of('A*', whole, product), of('A*', { ...whole, seal: sealB }, product), 15)]).toEqual([null, null])
  expect(leftOf(of('s'), facts, [{ seal: checkSale(of('A*s'), facts).seal!, staffId: pharmacist, gates: [4] }]).stops, 'only soap is left').toEqual([])
})

test('POS-07/S87 no prescription takes the limit of gate 26 off, nor sells tramadol', () => {
  for (const text of ['D', 'T']) {
    const [without, its] = [of(text, null, { quantity: 21 }), of(`${text}*`, whole, { quantity: 21 })].map((bill) => says(bill, [25, 26]))
    expect(its).toEqual(without)
    expect(its!.join()).toContain(text === 'D' ? '26 blocked over_limit' : '25 blocked tramadol_not_ready')
  }
})

test('POS-07/S90 a bill says that gate 10 was looked at only of what the prescription is for', () => {
  expect([tenOf(of('A*sD')), tenOf(of('AsD')), tenOf(of('A*', 'x'))]).toEqual([[true, null, false], [false, null, false], [false]])
})
