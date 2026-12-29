import { expect, test } from 'vitest'
import { checkSale, nothingAsked, whatStops, whyLost, type DrugFacts, type SaleBill, type SaleFacts } from '../index'

const names: Record<number, string> = { 752: 'Tramadol', 788: 'Warfarin', 221: 'Dextromethorphan', 95: 'Brompheniramine', 155: 'Chlorpheniramine', 203: 'Cyproheptadine', 238: 'Dimenhydrinate', 242: 'Diphenhydramine', 252: 'Doxylamine', 355: 'Hydroxyzine', 605: 'Promethazine', 764: 'Triprolidine', 5: 'Another one (made up)' }
const [dextromethorphan, antihistamines] = [221, [95, 155, 203, 238, 242, 252, 355, 605, 764]]
const [assistant, pharmacist] = [1, 2]
const ingredient = (id: number) => (names[id] ? { id, nameEn: names[id], isGroup: false } : null)

/** has: the ingredients. The rest is of the product. pack: how many of the base unit are in one that is sold. */
interface Line { quantity: unknown; has?: number[]; known?: string; pack?: number | undefined; product?: object; id?: number }
const tablet = { dosageForm: 'tablet', baseUnit: 'เม็ด' }
const syrup = (bottleMl: unknown) => ({ dosageForm: 'oral_liquid', baseUnit: 'ขวด', bottleMl })
const cough = (quantity: unknown, more: object = {}): Line => ({ quantity, has: [dextromethorphan], product: { ...tablet, ...more } })

function sold(lines: Line[], register: DrugFacts['ingredient'] = ingredient) {
  const bill = {
    id: 'bill', rulesVersion: 1, sellerId: assistant, receiver: 'made up', buyer: null, isForAnother: null, answers: nothingAsked, isMember: false, discount: null,
    lines: lines.map(({ quantity, pack, product, id, ...its }, i) => ({
      productId: id ?? i + 1, unitId: 1, quantity, baseUnits: 'pack' in lines[i]! ? pack : 1, picked: null, newLotExpiresOn: null, unitRetiredAt: null, cost: null, overrideSatang: null, prices: [{ kind: 'retail', minQty: 1, satang: 100, isTotal: false, isCancelled: false, startsAt: 0 }],
      product: { kind: 'drug', legalClass: 'dangerous', needsPharmacist: false, namedLikeDrug: false, isInfantFormula: false, isForSale: true, hasIngredient: its.known === 'unknown' ? null : true, dosageForm: null, baseUnit: null, bottleMl: null, ...product },
    })),
  } as unknown as SaleBill
  const inProduct = (id: number) => { const { has = [], known = 'complete' } = lines.find((l, i) => (l.id ?? i + 1) === id)!; return { known, ingredients: has.map((each) => register(each) ?? ingredient(each)!), isConfirmed: false } }
  const facts = {
    today: '2026-06-15', at: 0, lots: lines.map((_, i) => ({ id: i + 1, productId: i + 1, expiresOn: '2026-12-31', sellable: 9_999, quarantined: 0, toDestroy: 0 })), needsShift: false, isShiftOpen: true, isOnCredit: false, sellerPinAt: 0, seesCost: false, ceiling: 0,
    staff: [{ id: assistant, mayDispense: false, mayOverrideSafety: false, mayExceedDiscount: false }, { id: pharmacist, mayDispense: true, mayOverrideSafety: true, mayExceedDiscount: true }], onDuty: [pharmacist], posts: [{ staffId: pharmacist, type: 'in_charge', startsOn: '2026-01-01', endsOn: null, notifiedOn: null }],
    drugs: { ingredient: register, inProduct, ofTopic: () => ({ warnings: [], gaps: [] }) },
  } as unknown as SaleFacts
  const { findings, seal } = checkSale(bill, facts)
  const approvals = [assistant, pharmacist].map((staffId) => ({ seal: seal!, staffId, gates: Array.from({ length: 28 }, (_, i) => i), reason: 'made up' }))
  const words = (all: typeof findings) => all.filter((f) => f.gate === 26).map(({ because, lines: its, limit }) => `${because} ${its.join()}${limit ? ` ${limit.of} ${limit.count}/${limit.most}${limit.liquid ? ` ${limit.liquid.ml}/${limit.liquid.mostMl}` : ''}` : ''}`)
  // Whoever approves whatever, with a reason, releases none of them.
  const left = words(whatStops(bill, facts, approvals))
  return { bill, facts, seal: seal!, findings, left, told: words(findings).filter((f) => !left.includes(f)) }
}
const left = (...lines: Line[]) => sold(lines).left
const about = (lines: Line[], register?: DrugFacts['ingredient']) => sold(lines, register).findings.filter((f) => f.gate! > 9).map((f) => `${f.gate} ${f.because}`)

test('POS-07/S11 tablets and capsules of every form, below, at and over 20, by one and by the strip', () => {
  for (const dosageForm of ['tablet', 'tablet_mr', 'tablet_ec', 'tablet_chew', 'tablet_odt', 'tablet_eff', 'tablet_disp', 'capsule', 'capsule_mr', 'capsule_ec']) for (const baseUnit of ['เม็ด', 'แคปซูล']) for (const has of [[221], [5, 221], [221, 155]]) {
    const of = (quantity: number, pack = 1) => left({ ...cough(quantity, { dosageForm, baseUnit }), has, pack })
    expect([of(19), of(20), of(2, 10), of(1, 20)], dosageForm).toEqual([[], [], [], []])
    expect([of(21), of(3, 10), of(1, 24)], dosageForm).toEqual([21, 30, 24].map((n) => [`over_limit 0 dextromethorphan ${n}/20`]))
  }
})

test('POS-07/S12 all lines count together, and only those that are limited', () => {
  expect(left(cough(10), cough(10))).toEqual([])
  expect(left(cough(10), { ...cough(1), pack: 10, id: 1 }, cough(1))).toEqual(['over_limit 0,1,2 dextromethorphan 21/20'])
  const others: Line[] = [{ quantity: 50, has: [5], product: tablet }, cough(50, { legalClass: 'general' }), cough(50, { kind: 'supplement', legalClass: null }), cough(50, { legalClass: 'special' })]
  expect(left(...others, cough(20))).toEqual([])
  expect(left(...others, cough(20), cough(1))).toEqual(['over_limit 4,5 dextromethorphan 21/20'])
  // What may be a dangerous drug counts as one.
  for (const product of [{ legalClass: null }, { legalClass: 'general', needsPharmacist: true }]) expect(left(cough(21, product)), JSON.stringify(product)).toEqual(['over_limit 0 dextromethorphan 21/20'])
})

test('POS-07/S13 bottles and millilitres, of each group and form', () => {
  for (const id of [dextromethorphan, ...antihistamines]) for (const dosageForm of ['oral_liquid', 'oral_drops']) {
    const of = (...each: [quantity: number, ml: number][]) => left(...each.map(([quantity, ml]) => ({ quantity, has: [id], product: { ...syrup(ml), dosageForm } })))
    const group = id === dextromethorphan ? 'dextromethorphan' : 'antihistamine'
    expect([of([2, 60]), of([3, 60]), of([1, 180]), of([1, 60], [2, 60])], names[id]).toEqual([[], [], [], []])
    expect([of([4, 30]), of([2, 100]), of([1, 181]), of([2, 60], [1, 61])], names[id]).toEqual([`0 ${group} 4/3 120/180`, `0 ${group} 2/3 200/180`, `0 ${group} 1/3 181/180`, `0,1 ${group} 3/3 181/180`].map((w) => [`over_limit ${w}`]))
  }
  expect(left(cough(20), { quantity: 3, has: [221], product: syrup(60) }), 'tablets and liquids are apart').toEqual([])
  const both = { quantity: 2, has: [221, 764], product: syrup(60) }
  expect(left(both, { quantity: 2, has: [155], product: syrup(30) })).toEqual(['over_limit 0,1 antihistamine 4/3 180/180'])
  expect(left(both, { quantity: 2, has: [221], product: syrup(30) })).toEqual(['over_limit 0,1 dextromethorphan 4/3 180/180'])
})

test('POS-07/S14 tablets of an antihistamine and forms that the notice does not name have no limit', () => {
  for (const id of antihistamines) for (const baseUnit of ['เม็ด', 'กล่อง', null]) expect(sold([{ quantity: 500, has: [id], product: { ...tablet, baseUnit } }]), names[id]).toMatchObject({ left: [], told: [] })
  for (const dosageForm of ['lozenge', 'injection', 'cream', 'suppository']) for (const id of [221, 155]) expect(sold([{ quantity: 500, has: [id], product: { dosageForm } }]), dosageForm).toMatchObject({ left: [], told: [] })
})

test('POS-07/S15 what cannot be counted is stopped, one of it too', () => {
  const [solid, group] = [{ has: [221] }, [221, 155]]
  for (const baseUnit of ['แผง', 'กล่อง', 'ขวด', 'ชิ้น', '', null, undefined]) for (const pack of [1, 10]) expect(left({ quantity: 1, pack, ...solid, product: { ...tablet, baseUnit } }), String(baseUnit)).toEqual(['limit_unit_unknown 0'])
  for (const id of group) {
    for (const dosageForm of [null, undefined]) expect(left({ quantity: 1, has: [id], product: { ...tablet, dosageForm } })).toEqual(['limit_form_unknown 0'])
    for (const dosageForm of ['oral_powder', 'made_up', '']) expect(left({ quantity: 1, has: [id], product: { ...syrup(60), dosageForm } }), dosageForm).toEqual(['limit_form_uncountable 0'])
    for (const ml of [null, undefined, 0, -60, NaN, 60.5, '60']) expect(left({ quantity: 1, has: [id], product: syrup(ml) }), String(ml)).toEqual(['limit_liquid_uncountable 0'])
    for (const baseUnit of ['กล่อง', 'เม็ด', null]) expect(left({ quantity: 1, has: [id], product: { ...syrup(60), baseUnit } }), String(baseUnit)).toEqual(['limit_liquid_uncountable 0'])
  }
  for (const wrong of [{ quantity: NaN }, { quantity: 1, pack: undefined }, { quantity: 0 }]) expect(left({ ...cough(1), ...wrong }), JSON.stringify(wrong)).toEqual(['limit_unit_unknown 0'])
  expect(left(cough(21), cough(1, { baseUnit: 'แผง' })), 'the others still count').toEqual(['limit_unit_unknown 1', 'over_limit 0 dextromethorphan 21/20'])
})

test('POS-07/S16 a dangerous drug with other ingredients has nothing of it, and what nobody knows is said once', () => {
  expect(about([{ quantity: 500, has: [5] }])).toEqual([])
  for (const known of ['partial', 'unknown', 'not_here']) expect(about([{ quantity: 1, has: known === 'partial' ? [5] : [], known }]), known).toEqual(['25 tramadol_unknown'])
  expect(about([{ ...cough(21), known: 'partial' }])).toEqual(['25 tramadol_unknown', '26 over_limit', '26 limit_earlier_unchecked'])
  // On this device one of the numbers is of something else, or of nothing.
  for (const id of [221, ...antihistamines]) for (const its of [null, { id, nameEn: 'made up', isGroup: false }]) expect(about([{ quantity: 1, has: [5] }], (each) => (each === id ? its : ingredient(each))), names[id]).toEqual(['25 tramadol_unknown'])
})

test('POS-07/S17 one that was merged into another number counts', () => {
  const main = { id: 2_000, nameEn: 'Dextromethorphan', isGroup: false }
  expect(sold([{ ...cough(21), has: [2_000] }], (id) => (id === 221 || id === 2_000 ? main : ingredient(id))).left).toEqual(['over_limit 0 dextromethorphan 21/20'])
})

test('POS-07/S18 an approval holds for less, and not for more or for another form or unit', () => {
  const was = sold([cough(30)])
  const lost = (line: Line, before = was) => whyLost(before.seal, sold([line]).seal, 4)
  expect([lost(cough(30)), lost(cough(25)), lost(cough(20)), lost(cough(1))]).toEqual([null, null, null, null])
  expect(lost(cough(31))).toBe('more')
  for (const more of [{ dosageForm: 'capsule' }, { baseUnit: 'แคปซูล' }, { bottleMl: 60 }]) expect(lost(cough(20, more)), JSON.stringify(more)).toBe('drug')
})

test('POS-07/S20 what is counted says that nobody looked at what was bought before, and that stops nothing', () => {
  expect(sold([cough(20), { quantity: 1, has: [5] }])).toMatchObject({ left: [], told: ['limit_earlier_unchecked 0'] })
  expect(sold([cough(1)]).findings.find((f) => f.because === 'limit_earlier_unchecked')).toEqual({ gate: 26, outcome: 'unknown', because: 'limit_earlier_unchecked', by: null, lines: [0] })
})
