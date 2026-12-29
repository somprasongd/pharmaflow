import { expect, test } from 'vitest'
import { checkSale, isToSee, nothingAsked, whatStops, type DrugFacts, type SaleBill, type SaleFacts } from '../index'

const [tramadol, warfarin, other] = [{ id: 752, nameEn: 'Tramadol', isGroup: false }, { id: 788, nameEn: 'Warfarin', isGroup: false }, { id: 5, nameEn: 'Tramadol-like (made up)', isGroup: false }]
/** That a device has to have too, or nobody can tell whether one of them is in a drug (POS-07/S16). */
const limited = Object.entries({ 95: 'Brompheniramine', 155: 'Chlorpheniramine', 203: 'Cyproheptadine', 221: 'Dextromethorphan', 238: 'Dimenhydrinate', 242: 'Diphenhydramine', 252: 'Doxylamine', 355: 'Hydroxyzine', 605: 'Promethazine', 764: 'Triprolidine' }).map(([id, nameEn]) => ({ id: Number(id), nameEn, isGroup: false }))
const [assistant, pharmacist] = [1, 2]
type In = ReturnType<DrugFacts['inProduct']>
const register = (more: Record<number, typeof tramadol | null> = {}) => (id: number) => (id in more ? more[id]! : [tramadol, warfarin, other, ...limited].find((i) => i.id === id) ?? null)
const known = (is: string, ...ingredients: typeof tramadol[]): In => ({ known: is, ingredients, isConfirmed: true })

/** One line of one drug, and what the gates of the law say of it. */
function sold({ product = {}, its = known('complete', other) as In | null, ingredient = register(), sells, seller = pharmacist }: { product?: object; its?: In | null; ingredient?: DrugFacts['ingredient']; sells?: unknown; seller?: number }) {
  const bill = {
    id: 'bill', rulesVersion: 1, sellerId: seller, receiver: 'made up', buyer: null, isForAnother: null, answers: nothingAsked, isMember: false, discount: null,
    lines: [{ productId: 9, unitId: 1, quantity: 1, baseUnits: 1, picked: null, newLotExpiresOn: null, unitRetiredAt: null, cost: null, overrideSatang: null, prices: [{ kind: 'retail', minQty: 1, satang: 100, isTotal: false, isCancelled: false, startsAt: 0 }],
      product: { kind: 'drug', legalClass: 'dangerous', needsPharmacist: false, namedLikeDrug: false, isInfantFormula: false, isForSale: true, hasIngredient: its?.known === 'unknown' ? null : its?.known !== 'none', ...product } }],
  } as unknown as SaleBill
  const facts = {
    today: '2026-06-15', at: 0, lots: [{ id: 1, productId: 9, expiresOn: null, sellable: 9, quarantined: 0, toDestroy: 0 }], needsShift: false, isShiftOpen: true, isOnCredit: false, sellsTramadol: sells, sellerPinAt: 0, seesCost: false, ceiling: 0,
    staff: [{ id: assistant, mayDispense: false, mayOverrideSafety: false, mayExceedDiscount: false }, { id: pharmacist, mayDispense: true, mayOverrideSafety: true, mayExceedDiscount: true }], onDuty: [pharmacist], posts: [{ staffId: pharmacist, type: 'in_charge', startsOn: '2026-01-01', endsOn: null, notifiedOn: null }],
    drugs: its && { ingredient, inProduct: () => its, ofTopic: () => ({ warnings: [], gaps: [] }) },
  } as unknown as SaleFacts
  const { findings, seal } = checkSale(bill, facts)
  const all = Array.from({ length: 28 }, (_, i) => i)
  const left = whatStops(bill, facts, [assistant, pharmacist].map((staffId) => ({ seal: seal!, staffId, gates: all, reason: 'made up' })))
  const ofLaw = (these: typeof findings) => these.filter(({ gate }) => gate === 5 || gate === 10 || (gate! >= 16 && gate !== 26)).map((f) => (f.because === 'not_built' ? `${f.gate}` : `${f.gate} ${f.because}`)).join(', ')
  return { bill, facts, seal, findings, says: ofLaw(findings), left: ofLaw(left), stops: whatStops(bill, facts, []) }
}

const unbuilt = '16, 17, 18, 19, 20, 21, 22, 23, 27'
const classes: [name: string, product: object, isGeneral: boolean, isSpecial: boolean][] = [
  ['general', { legalClass: 'general' }, true, false], ['dangerous', {}, false, false], ['special', { legalClass: 'special' }, false, true],
  ['no class', { legalClass: null }, false, false], ['a class to look up', { legalClass: 'unknown' }, false, false], ['a class without rules', { legalClass: 'narcotic2' }, false, false],
  ...['general', 'special'].flatMap((legalClass): [string, object, boolean, boolean][] => [[`${legalClass} that waits`, { legalClass, needsPharmacist: true }, false, false], [`${legalClass} by a name like a drug`, { legalClass, namedLikeDrug: true }, false, false]]),
]
const draft = (its: In): In => ({ ...its, isConfirmed: false })
const contents: [name: string, its: In | null, is: 'tramadol' | 'not' | 'nobody knows'][] = [
  ['tramadol alone', known('complete', tramadol), 'tramadol'], ['tramadol with another', known('complete', other, tramadol), 'tramadol'], ['tramadol and more', known('partial', tramadol), 'tramadol'], ['tramadol that nobody checked', draft(known('complete', other, tramadol)), 'tramadol'],
  ['another one', known('complete', other), 'not'], ['another one that nobody checked', draft(known('complete', other)), 'not'], ['nothing', known('none'), 'not'],
  ['another one and more', known('partial', other), 'nobody knows'], ['unknown', known('unknown'), 'nobody knows'], ['not in the data', known('not_here'), 'nobody knows'], ['a word that nobody knows', known('made_up'), 'nobody knows'], ['no data of drugs', null, 'nobody knows'],
]

test('POS-07/S1 POS-07/S2 POS-07/S3 POS-07/S4 POS-07/S5 POS-07/S6 POS-07/S22 every class, content, setting and seller', () => {
  for (const [className, product, isGeneral, isSpecial] of classes) for (const [content, its, is] of contents) for (const sells of [true, false, undefined, null, 'yes', 1]) for (const seller of [assistant, pharmacist]) {
    const one = `${className}, ${content}, ${String(sells)}, ${seller}`
    const five = isSpecial ? ['5 no_prescription'] : []
    const stops = is === 'tramadol' ? [sells === true ? unbuilt : `25 ${sells === false ? 'tramadol_not_sold' : 'tramadol_not_ready'}`] : []
    const { findings, says, left, stops: before } = sold({ product, its, sells, seller })
    expect([one, says]).toEqual([one, [...five, ...stops, ...(is === 'nobody knows' && !isGeneral ? [its ? '25 tramadol_unknown' : '25 regulated_no_data'] : [])].join(', ')])
    // Whoever gives a PIN for whatever, with a reason.
    expect([one, left]).toEqual([one, [...five, ...stops].join(', ')])
    // What may be a specially controlled drug is stopped by gate 2 or 5, and what nobody knows is seen by a pharmacist.
    if (!isGeneral && className !== 'dangerous') expect(before.some((f) => (f.gate === 2 || f.gate === 5) && f.outcome !== 'warning'), one).toBe(true)
    const unknown = findings.filter((f) => f.because === 'tramadol_unknown' || f.because === 'regulated_no_data')
    expect(unknown.every(isToSee), one).toBe(true)
    if (unknown.length && seller === assistant) expect(before.map((f) => f.gate), one).toContain(4)
  }
})

test('POS-07/S3 POS-07/S7 a product that is said to be no drug and has tramadol or warfarin in it stops too', () => {
  const product = { kind: 'supplement', legalClass: null }
  expect(sold({ product, its: known('complete', tramadol) }).left).toBe('25 tramadol_not_ready')
  expect(sold({ product, its: known('complete', tramadol), sells: true }).left).toBe(unbuilt)
  expect(sold({ product, its: known('complete', warfarin) }).left).toBe('24')
  expect(sold({ product, its: known('unknown') }).says).toBe('')
  // Of what else has no rules yet it is only told, as of every supplement.
  for (const its of [known('complete', tramadol), known('complete', warfarin)]) expect(sold({ product, its, sells: true }).findings.filter((f) => [6, 7, 8].includes(f.gate!) && f.by)).toEqual([])
  // The set to sell with says that there is nothing in it, and the data of drugs name it.
  expect(sold({ product: { hasIngredient: false }, its: known('complete', tramadol) }).left).toBe('25 tramadol_not_ready')
})

test('POS-07/S7 warfarin has gate 24, whatever else is known of the product', () => {
  for (const its of [known('complete', warfarin), known('complete', warfarin, other), draft(known('complete', warfarin))]) expect(sold({ its }).left).toBe('24')
  expect(sold({ its: known('partial', warfarin) }).says).toBe('24, 25 tramadol_unknown')
})

test('POS-07/S5 a pharmacist who confirmed while it was known what is in it has to look again', () => {
  const [was, now] = [sold({ seller: assistant }), sold({ seller: assistant, its: known('partial', other) })]
  const gates = (of: typeof was) => whatStops(of.bill, of.facts, [{ seal: was.seal!, staffId: pharmacist, gates: [4] }]).map((f) => f.gate)
  expect([gates(was).includes(4), gates(now).includes(4)]).toEqual([false, true])
})

test('POS-07/S8 one that was merged counts, and a number that means something else here is not known', () => {
  const main = { ...tramadol, id: 2_000 }
  expect(sold({ its: known('complete', main), ingredient: register({ 752: main, 2_000: main }) }).says).toBe('25 tramadol_not_ready')
  // Such as a database that counted on after an update that failed.
  for (const its of [{ ...other, id: 752 }, null]) {
    for (const each of [known('complete', main), known('complete', other), known('complete', { ...other, id: 752 })]) expect(sold({ its: each, ingredient: register({ 752: its }) }).says).toBe('25 tramadol_unknown')
    expect(sold({ its: known('none'), ingredient: register({ 752: its }) }).says).toBe('')
    expect(sold({ ingredient: register({ 788: its && { ...its, id: 788 } }) }).says).toBe('25 tramadol_unknown')
  }
})
