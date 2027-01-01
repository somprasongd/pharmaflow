import { describe, expect, test } from 'vitest'
import file from '../../../../test/cases/sale-gates.json'
import { checkSale, isToSee, leftOf, mayBeSaid, nothingAsked, topics, whatStops, whyLost, type Answers, type Approval, type CheckedSale, type DrugFacts, type SaleBill, type SaleFacts, type SaleLine } from '../index'
import { mayHaveIngredient } from './kind'
import type { ProductToSell } from './sale'

type Raw = Record<string, unknown>

const none = Object.fromEntries(topics.map((topic) => [topic, { is: 'none' }]))
/** Everything was asked and there is nothing, unless a case says something else. */
const answered = (more: unknown = {}) => ({ ...none, age: { is: 'yes', years: 30, months: null }, ...known(more, [], [...topics]) }) as unknown as Answers
const medicines = Object.entries(file.ingredients).map(([id, its]): { id: number; nameEn: string; isGroup: boolean; merged: number[] } => ({ id: Number(id), nameEn: its.name, isGroup: false, merged: [], ...its }))
const codes = { ingredients: new Set(medicines.flatMap(({ id, merged }) => [id, ...merged])), groups: new Set(['กลุ่มยาสมมติ']), conditions: new Set(['demo_condition']) }

const today = '2026-06-15'
const at = Date.parse(`${today}T10:00:00+07:00`)
const inDays = (days: unknown) => (days === null || days === undefined ? null : new Date(Date.parse(today) + (days as number) * 86_400_000).toISOString().slice(0, 10))

/** What an object of the file holds: every field that it must have, and none that this side does not know. */
function known(raw: unknown, must: string[], may: string[] = []): Raw {
  const has = Object.keys(raw as Raw)
  const strange = has.filter((f) => ![...must, ...may].includes(f))
  const left = must.filter((f) => !has.includes(f))
  if (strange.length || left.length) throw new Error(`fields that nobody knows: ${strange.join(', ')}, or that are missing: ${left.join(', ')}`)
  return raw as Raw
}

const oneOf = (names: string[], name: unknown) => {
  if (!names.includes(name as string)) throw new Error(`fields that nobody knows: ${name as string}`)
  return names.indexOf(name as string) + 1
}

function casesOf(raw: unknown) {
  const all = known(raw, ['about', 'people', 'ingredients', 'products', 'bills'])
  const [people, products] = [Object.keys(all.people as Raw), Object.keys(all.products as Raw)]
  const hired = Object.values(all.people as Raw).map((p, i) => {
    const { dispense, exceed, post } = known(p, ['dispense', 'exceed'], ['post'])
    const { type, from, to, notified } = post ? known(post, ['type', 'from', 'to', 'notified']) : {}
    return { staff: { id: i + 1, mayDispense: dispense, mayOverrideSafety: dispense, mayExceedDiscount: exceed }, posts: post ? [{ staffId: i + 1, type, startsOn: inDays(from), endsOn: inDays(to), notifiedOn: inDays(notified) }] : [] }
  })
  const goods = Object.values(all.products as Raw).map((p, i) => {
    const { kind, class: legalClass, waits = false, likeDrug = false, stock = 100, expired = 0, held = 0, cost, pack = 1, noDay = 0, badDay = 0, noPrice = false, ingredient = null, has, known: says, topic = {}, form = null, unit = null, ml = null } =
      known(p, ['kind', 'class'], ['waits', 'likeDrug', 'stock', 'expired', 'held', 'cost', 'pack', 'noDay', 'badDay', 'noPrice', 'ingredient', 'has', 'known', 'topic', 'form', 'unit', 'ml'])
    const asSold = { kind, legalClass, needsPharmacist: waits, namedLikeDrug: likeDrug, isInfantFormula: false, hasIngredient: ingredient, isForSale: true, dosageForm: form, baseUnit: unit, bottleMl: ml } as ProductToSell
    const isKnown = says ?? (ingredient === false ? 'none' : mayHaveIngredient(asSold) ? 'complete' : 'unknown')
    oneOf(['complete', 'partial', 'unknown', 'none', 'not_here'], isKnown)
    const { warned = [], drafts = [], gaps = [] } = known(topic, [], ['warned', 'drafts', 'gaps'])
    const own = { id: 1_000 + i, nameEn: `ตัวยาสมมติของ ${products[i]}`, isGroup: false }
    const inIt = has ? (has as number[]).map((id) => medicines.find((m) => m.id === id)!) : isKnown === 'complete' ? [own] : []
    const lot = { productId: i + 1, quarantined: 0, toDestroy: 0 }
    return {
      drugs: { in: { known: isKnown as string, ingredients: inIt, isConfirmed: true }, topic: { warnings: [...(drafts as number[]).map((ingredientId) => ({ warning: { isChecked: false }, ingredientId })), ...(warned as number[]).map((ingredientId) => ({ warning: { isChecked: true }, ingredientId }))], gaps: (gaps as string[]).map((why) => ({ why })) } },
      line: {
        productId: i + 1, unitId: 1, product: { ...asSold, hasIngredient: ingredient ?? ({ complete: true, partial: true, none: false }[isKnown as string] ?? null) }, baseUnits: pack, picked: null, unitRetiredAt: null,
        cost: cost === undefined ? null : { satang: cost, baseUnits: 1 }, prices: [{ kind: 'retail', minQty: 1, satang: noPrice ? null : 10_000, isTotal: false, isCancelled: false, startsAt: 0 }],
      },
      lots: [{ ...lot, id: i * 4 + 1, expiresOn: inDays(90), sellable: stock, quarantined: held }, { ...lot, id: i * 4 + 2, expiresOn: inDays(-1), sellable: expired },
        { ...lot, id: i * 4 + 3, expiresOn: null, sellable: noDay }, ...(badDay ? [{ ...lot, id: i * 4 + 4, expiresOn: '2569-01-01', sellable: badDay }] : [])],
    }
  })
  if (!(all.bills as Raw[]).length) throw new Error('no cases')
  // What lookIn of web/src/local/drug-data.ts says, which cart-drugs.test.ts there asks itself.
  const drugs: DrugFacts = {
    ingredient: (id) => medicines.find((m) => m.id === id || m.merged.includes(id)) ?? null,
    inProduct: (id) => goods[id - 1]!.drugs.in,
    ofTopic: (_, id) => goods[id - 1]!.drugs.topic, patientTopics: [], ofPatientTopic: () => ({ warnings: [], gaps: [] }),
    // Read, and without any: what they say when there are some is in interactions.test.ts.
    interactions: { between: () => [], gapsOf: () => ({ hasSources: true, notCovered: [] }) },
  }
  return (all.bills as Raw[]).map((b) => {
    const { name, lines, want, seller = 'เภสัชกรสมมติ', onDuty = ['เภสัชกรสมมติ'], shift = 'open', pinMinutes = 0, asksPin, seesCost = false, ceiling = 'unlimited', blocks, discount = null, receiver = 'ผู้รับยาสมมติ', buyer = null, forAnother = null, answers, approved = [], left, sellsTramadol } =
      known(b, ['name', 'lines', 'want'], ['seller', 'onDuty', 'shift', 'pinMinutes', 'asksPin', 'seesCost', 'ceiling', 'blocks', 'discount', 'receiver', 'buyer', 'forAnother', 'answers', 'approved', 'left', 'sellsTramadol'])
    if ((left === undefined) !== !(approved as Raw[]).length) throw new Error('no cases')
    oneOf(['open', 'closed', 'unknown', 'off'], shift)
    if (!(lines as Raw[]).length || !(want as string[]).length) throw new Error('no cases')
    const bill = {
      id: 'bill-1', rulesVersion: 4, sellerId: oneOf(people, seller), receiver, buyer, isForAnother: forAnother, answers: answered(answers), isMember: false, discount,
      lines: (lines as Raw[]).map((l) => {
        const { product, quantity, price = null, newLot } = known(l, ['product', 'quantity'], ['price', 'newLot'])
        return { ...goods[oneOf(products, product) - 1]!.line, quantity, overrideSatang: price, newLotExpiresOn: inDays(newLot) }
      }),
    } as unknown as SaleBill
    const facts = {
      today, at, lots: goods.flatMap((g) => g.lots), needsShift: shift !== 'off', isShiftOpen: shift === 'open' || (shift === 'unknown' ? null : false),
      staff: hired.map((h) => h.staff), posts: hired.flatMap((h) => h.posts), onDuty: onDuty === 'unknown' ? null : (onDuty as string[]).map((n) => oneOf(people, n)),
      sellerPinAt: at - (pinMinutes as number) * 60_000, seesCost, isOnCredit: false, sellsTramadol, codes, drugs, ceiling, blocksOverCeiling: blocks, asksPinAgain: asksPin, drugBulkPrice: false, drugItemDiscount: false, drugBillDiscount: false,
    } as unknown as SaleFacts
    const approvals = (approved as Raw[]).map((a): Approval => {
      const { by, gates, answers: then = answers, reason } = known(a, ['by', 'gates'], ['answers', 'reason'])
      return { seal: checkSale({ ...bill, answers: answered(then) }, facts).seal!, staffId: oneOf(people, by), gates: gates as number[], ...(reason !== undefined && { reason: reason as string }) }
    })
    return { name: name as string, bill, facts, want: want as string[], approvals, left: left as string[] | undefined }
  })
}

/** The words of the file. */
function said({ outcome, findings }: CheckedSale): string[] {
  const told = findings.filter((f) => f.because !== 'not_built').map((f) => `${f.gate} ${f.outcome} ${f.because}${f.lines.length ? `, line ${f.lines.map((l) => l + 1).join(' ')}` : ''}${f.by ? `, by ${f.by}` : ''}${(f.gaps ?? []).map((g) => `, ${g.topic} ${g.why}`).join('')}${f.ingredient ? `, ingredient ${f.ingredient.id}` : ''}${f.limit ? `, ${f.limit.of} ${f.limit.count} of ${f.limit.most}${f.limit.liquid ? `, ${f.limit.liquid.ml} ml of ${f.limit.liquid.mostMl}` : ''}` : ''}`)
  for (const isTold of [false, true]) {
    const runs: number[][] = []
    for (const { gate } of findings.filter((f) => f.because === 'not_built' && !f.by === isTold)) if (runs.at(-1)?.at(-1) === gate! - 1) runs.at(-1)!.push(gate!); else runs.push([gate!])
    if (runs.length) told.push(`not built ${runs.map((r) => (r.length > 1 ? `${r[0]}-${r.at(-1)}` : r[0])).join(', ')}${isTold ? ', only told' : ''}`)
  }
  return outcome === 'nothing_found' ? ['nothing found', ...told] : told
}

const cases = casesOf(file)
function theCase(words: string) {
  const { facts: { drugs, ...facts }, ...its } = cases.find((c) => c.name.includes(words))! // drugs has functions, which cannot be copied
  return { ...structuredClone(its), facts: { ...structuredClone(facts), drugs } as SaleFacts }
}

// Each name says what it is for: also POS-02/S28, POS-02/S29, POS-02/S30, POS-02/S31 and POS-02/S34.
describe('POS-02/S37 the cases of the file', () => {
  test.each(cases)('$name', ({ name, bill, facts, want, approvals, left }) => {
    expect([name, ...said(checkSale(bill, facts))]).toEqual([name, ...want])
    if (left) expect([name, ...said({ ...checkSale(bill, facts), findings: whatStops(bill, facts, approvals) })]).toEqual([name, ...left])
  })

  test('POS-02/S37 a file that does not say what to test', () => {
    const [bill] = file.bills
    for (const wrong of [{}, { ...file, bills: [] }, { ...file, note: '' }, ...[{ note: '' }, { lines: [] }, { want: [] }, { shift: 'half' }, { seller: 'ไม่มี' }, { lines: [{ product: 'ไม่มี', quantity: 1 }] }].map((one) => ({ ...file, bills: [{ ...bill, ...one }] }))]) {
      expect(() => casesOf(wrong), JSON.stringify(wrong).slice(0, 100)).toThrow(/^(no cases|fields that nobody knows)/)
    }
  })
})

const several = theCase('ติดหลายด่าน')
const danger = theCase('S24 ยาอันตราย')
const plain = theCase('S26 ไม่มียา')

test('POS-02/S26 the worst thing found is the outcome', () => {
  const outcomes = ['ติดหลายด่าน', 'S7 วาร์ฟารินติดด่าน 24', 'ขายเป็นแพ็ก นับ', 'S26 ไม่มียา'].map((words) => checkSale(theCase(words).bill, theCase(words).facts).outcome)
  expect(outcomes).toEqual(['blocked', 'unknown', 'warning', 'nothing_found'])
})

test('POS-02/S27 what has no rule yet cannot be skipped, and a bill on credit has one too', () => {
  const { bill, facts } = theCase('S4 ร้านเปิดขายทรามาดอล ด่าน')
  const findings = whatStops(bill, facts, [])
  expect(findings.map((f) => f.gate)).toEqual([16, 17, 18, 19, 20, 21, 22, 23, 27])
  for (const f of findings) expect(f).toMatchObject({ outcome: 'unknown', because: 'not_built', by: 'nobody', lines: [0] })
  for (const isOnCredit of [true, undefined]) expect(said(checkSale(plain.bill, { ...plain.facts, isOnCredit }))).toEqual(['not built 13'])
})

test('POS-07/S26 POS-07/S30 a supplement alone is only told, and beside a drug it is named too', () => {
  const [alone, beside, herbal] = ['อาหารเสริม และของอื่น', 'อาหารเสริมกับยา', 'อาหารเสริมกับสมุนไพร'].map((words) => {
    const { bill, facts } = theCase(words)
    return [{ ...bill, answers: { ...bill.answers, medicines: { is: 'yes', these: [{ ingredientId: 788 }] } } } as SaleBill, facts] as const
  })
  expect(checkSale(...alone!)).toMatchObject({ outcome: 'warning', findings: [{ gate: 8, because: 'warfarin_review', by: null, lines: [0, 1] }] })
  expect(whatStops(...alone!, [])).toEqual([])
  for (const [bill, facts] of [beside!, herbal!]) {
    expect(checkSale(bill, facts).findings).toMatchObject([{ gate: 8, because: 'warfarin_not_asked', by: 'seller', lines: [0, 1] }])
    const bleeds = { ...bill, answers: { ...bill.answers, warfarin: { bleeding: 'yes', headInjury: 'none', inr: { is: 'unknown' } } } } as SaleBill
    expect(whatStops(bleeds, facts, [])).toMatchObject([{ gate: 8, because: 'warfarin_hospital', by: 'pharmacist', lines: [0, 1] }])
  }
})

describe('POS-02/S38 what is not known never passes', () => {
  const product = danger.bill.lines[0]!.product
  const withProduct = (more: object) => checkSale({ ...danger.bill, lines: [{ ...danger.bill.lines[0]!, product: { ...product, ...more } as SaleLine['product'] }] }, danger.facts).findings.filter((f) => f.gate === 2).map((f) => `${f.outcome} ${f.because} ${f.by}`)

  test('POS-02/S38 the product', () => {
    expect(withProduct({ kind: 'vaccine', legalClass: null })).toEqual(['unknown kind_not_known_here nobody'])
    expect(withProduct({ kind: undefined, legalClass: null })).toEqual(['blocked kind_unknown seller'])
    for (const legalClass of [undefined, 'unknown']) expect(withProduct({ legalClass })).toEqual(['blocked class_unknown pharmacist'])
    for (const [kind, legalClass] of [['drug', 'psychotropic2'], ['drug', ''], ['food', 'dangerous'], ['food', undefined]]) expect(withProduct({ kind, legalClass }), `${kind} ${legalClass}`).toEqual(['unknown class_without_rule nobody'])
    expect(withProduct({ needsPharmacist: undefined, namedLikeDrug: undefined })).toEqual(['blocked named_like_drug pharmacist', 'blocked waits_for_pharmacist pharmacist'])
  })

  test('POS-02/S38 the people and the shift', () => {
    const gates = (more: object) => said(checkSale(danger.bill, { ...danger.facts, ...more } as SaleFacts)).filter((s) => s !== 'nothing found').map((s) => s.split(',')[0])
    const [noDuty, noPharmacist] = [['3 unknown duty_unknown', '4 blocked needs_pharmacist'], ['3 blocked nobody_in_charge_on_duty', '4 blocked needs_pharmacist']]
    const posts = danger.facts.posts!
    expect(gates({})).toEqual([])
    expect(gates({ onDuty: undefined })).toEqual(noDuty)
    expect(gates({ posts: null })).toEqual(['3 unknown posts_unknown', '4 blocked needs_pharmacist'])
    for (const more of [{ staff: undefined }, { staff: danger.facts.staff.map((s) => ({ ...s, mayDispense: 'yes' })) }, { posts: posts.map((p) => ({ ...p, startsOn: '2026-02-30' })) }, { posts: posts.map((p) => ({ ...p, type: 'other' })) }, { posts: [null] }]) expect(gates(more), JSON.stringify(more)).toEqual(noPharmacist)
    for (const sellerPinAt of [null, undefined, NaN, at + 1]) {
      expect(gates({ sellerPinAt, asksPinAgain: true })).toEqual(['4 blocked pin_too_old'])
      // POS-02/S107: a setting that is not there or cannot be read asks nobody.
      for (const asksPinAgain of [undefined, false, null, 'yes', 1]) expect(gates({ sellerPinAt, asksPinAgain })).toEqual([])
    }
    expect(gates({ isShiftOpen: 'yes', needsShift: undefined })).toEqual(['1 unknown shift_unknown'])
  })

  test('POS-02/S38 a bill that cannot be read is not one without warnings', () => {
    const wrong = [{ gate: null, outcome: 'unknown', because: 'wrong_input', by: 'nobody', lines: [] }]
    for (const bill of [null, {}, { ...danger.bill, id: '' }, { ...plain.bill, sellerId: undefined }, { ...danger.bill, lines: [] }, { ...danger.bill, lines: [null] }, { ...danger.bill, lines: [{ ...danger.bill.lines[0], product: null }] }]) {
      expect(checkSale(bill as SaleBill, danger.facts)).toEqual({ outcome: 'unknown', findings: wrong, priced: null, taken: null, seal: null })
      expect(whatStops(bill as SaleBill, danger.facts, [])).toEqual(wrong)
    }
    expect(checkSale(danger.bill, null as unknown as SaleFacts).findings).toEqual(wrong)
    for (const [more, want] of [[{ lots: null }, '11 unknown wrong_input, by nobody'], [{ today: '2569-06-15' }, '11 unknown wrong_input, by nobody'], [{ at: NaN }, '15 unknown no_total, line 1, by nobody']] as const) expect(said(checkSale(plain.bill, { ...plain.facts, ...more } as unknown as SaleFacts))).toEqual([want])
    for (const discount of ['share', 5, true, '', 0, false, [], undefined]) expect(said(checkSale({ ...plain.bill, discount } as unknown as SaleBill, plain.facts)), String(discount)).toEqual(['15 unknown no_total, by nobody'])
  })
})

test('POS-02/S39 what is not for sale, or nobody knows, stops', () => {
  for (const isForSale of [false, undefined, null, 'yes']) {
    const bill = { ...plain.bill, lines: [{ ...plain.bill.lines[0]!, product: { ...plain.bill.lines[0]!.product, isForSale } as SaleLine['product'] }] }
    expect(whatStops(bill, plain.facts, [])).toEqual([{ gate: null, outcome: 'blocked', because: 'not_for_sale', by: 'nobody', lines: [0] }])
  }
})

const blocked = (n = '1') => [`12 blocked short_some_expired, line ${n}, by seller`]
const short = (n = '1') => [`11 warning short, line ${n}, by seller`]
describe('POS-02/S32 the lot that the seller has in hand', () => {
  const { bill, facts } = plain
  const [line] = bill.lines
  const lot = { ...facts.lots[0]!, id: 900, sellable: 5 }
  const box = { newLotExpiresOn: '2026-12-31' }
  const pick = (of: object | null, more: object = {}, quantity = 1) => said(checkSale({ ...bill, lines: [{ ...line!, quantity, picked: [{ lotId: 900, quantity }], ...more }] }, { ...facts, lots: [...facts.lots, ...(of ? [{ ...lot, ...of }] : [])] }))

  test('POS-02/S32 a good one passes, and one with too few of it is only short', () => {
    expect(pick({})).toEqual(['nothing found'])
    expect(pick({ expiresOn: today }, {}, 6), 'its last day is today').toEqual(['11 warning short, line 1, by seller'])
    expect(pick({}, { picked: [{ lotId: 900, quantity: 6 }, { lotId: 1, quantity: 101 }] }, 107), 'two of them').toEqual(['11 warning short, line 1, by seller'])
    expect(pick({ expiresOn: null })).toEqual(['12 warning lot_day_unknown, line 1, by seller'])
    expect(pick({ expiresOn: null }, box), 'POS-02/S175 the day on the box is known').toEqual(['nothing found'])
  })

  test('POS-02/S32 too few in it needs the day on the box while more has expired, is wrong or is held, also over two lines', () => {
    for (const [other, why] of [[{ expiresOn: '2026-06-14' }, 'expired'], [{ expiresOn: '2569-01-01' }, 'lot_wrong'], [{ sellable: 0, quarantined: 9 }, 'held'], [{ sellable: 0, toDestroy: 9 }, 'held']] as const) {
      const sell = (quantities: number[], more: object = {}) => said(checkSale({ ...bill, lines: quantities.map((quantity) => ({ ...line!, quantity, picked: [{ lotId: 900, quantity }], ...more })) }, { ...facts, lots: [{ ...lot, sellable: 1 }, { ...lot, id: 901, ...other }] }))
      for (const more of [{}, { picked: null }]) expect([[1], [5], [1, 4]].map((q) => sell(q, more)), why).toEqual([['nothing found'], ...[1, 2].map((n) => [`12 blocked short_some_${why}, line ${n}, by seller`])])
      expect(sell([5], box), `${why}, of which POS-02/S180 a day says nothing of what is held`).toEqual([why === 'held' ? '12 blocked short_some_held, line 1, by seller' : '11 warning short, line 1, by seller'])
    }
  })

  test('POS-02/S32 one that cannot be right needs another lot or the day on the box', () => {
    for (const [of, why] of [[null, 'not_here'], [{ sellable: 0 }, 'empty'], ...['2569-01-01', '2026-02-30', undefined].map((expiresOn) => [{ expiresOn }, 'wrong']), [{ id: 900, sellable: -1 }, 'wrong']] as [object | null, string][]) {
      expect(pick(of), why).toEqual([`12 blocked picked_lot_${why}, line 1, by seller`])
      expect(pick(of, box), why).toEqual(['11 warning short, line 1, by seller'])
    }
    expect(said(checkSale({ ...bill, lines: [{ ...line!, quantity: 1, picked: [{ lotId: 900, quantity: 1 }] }] }, { ...facts, lots: [lot, lot] })), 'twice').toEqual(['12 blocked picked_lot_wrong, line 1, by seller'])
  })

  test('POS-02/S32 one that has expired, is held or is of another product stays blocked', () => {
    const boxes = ['2026-06-14', '2569-12-31', '2026-02-30', ''].map((newLotExpiresOn) => said(checkSale({ ...plain.bill, lines: [{ ...plain.bill.lines[0]!, newLotExpiresOn }] }, plain.facts)))
    for (const one of boxes) expect(one).toEqual(['12 blocked new_lot_expired, line 1, by seller'])
    for (const [of, want] of [[{ expiresOn: '2026-06-14' }, '12 blocked picked_lot_expired'], [{ expiresOn: '2026-06-14', sellable: 0 }, '12 blocked picked_lot_expired'], [{ productId: 2 }, '12 blocked picked_lot_of_another_product'], [{ sellable: 0, quarantined: 5 }, '11 blocked picked_lot_held']] as const) {
      for (const more of [{}, box]) expect(pick(of, more)).toEqual([`${want}, line 1, by seller`])
    }
    expect(pick({ sellable: 0, quarantined: 5 }, { newLotExpiresOn: '2026-06-14' })).toEqual(['11 blocked picked_lot_held, line 1, by seller', '12 blocked new_lot_expired, line 1, by seller'])
  })

  const past = [{ ...lot, sellable: 1 }, { ...lot, id: 901, expiresOn: '2026-06-14' }]
  const sellShort = (lines: object[], inDate?: unknown, lots: object[] = past, sellerId = bill.sellerId) => said(checkSale({ ...bill, sellerId, inDate, lines: lines.map((more) => ({ ...line!, quantity: 5, ...more })) } as unknown as SaleBill, { ...facts, lots } as SaleFacts)).filter((s) => /^1[12]/.test(s))
  const says = (quantity: number, more: object = {}, on = today) => ({ by: bill.sellerId, on, items: [{ productId: line!.productId, quantity, held: [], ...more }] })

  test('POS-02/S101 whoever sells says that what is in hand has not expired, without a day', () => {
    expect([sellShort([{}]), sellShort([{}], says(5)), sellShort([{ quantity: 4 }], says(5))]).toEqual([blocked(), short(), short()])
    expect(sellShort([{}], says(5), [past[0]!, { ...lot, id: 901, expiresOn: '2569-01-01' }])).toEqual(short())
    const held = (quarantined: number, toDestroy = 0) => ({ ...lot, id: 903, sellable: 0, quarantined, toDestroy })
    const heldBlocks = '12 blocked short_some_held, line 1, by seller'
    expect(sellShort([{}], says(5, { held: [{ lotId: 903, quantity: 9 }] }), [past[0]!, held(9)])).toEqual(['11 warning short_some_held, line 1, by seller'])
    // Held after it was said, more of it held, and another day. Both reasons are told.
    expect(sellShort([{}], says(5), [...past, held(1)])).toEqual([...blocked(), heldBlocks])
    expect(sellShort([{}], says(5, { held: [{ lotId: 903, quantity: 9 }] }), [past[0]!, held(9, 1)])).toEqual([heldBlocks])
    for (const on of ['2026-06-14', '2026-06-16', '', undefined]) expect(sellShort([{}], { ...says(5), on }), on).toEqual(blocked())
    // More of it, on the same line or another one, somebody else, another product and what cannot be read.
    expect([sellShort([{ quantity: 6 }], says(5)), sellShort([{}, { quantity: 1 }], says(5)), sellShort([{ quantity: 1, baseUnits: 6 }], says(5))]).toEqual([blocked(), blocked('1 2'), blocked()])
    expect(sellShort([{}], says(5), past, bill.sellerId + 1)).toEqual(blocked())
    const other = { ...past[1]!, id: 902, productId: 2 }
    expect(sellShort([{}, { productId: 2 }], says(5), [...past, other])).toEqual([...short(), ...blocked('2')])
    for (const wrong of [null, true, {}, { by: bill.sellerId }, { by: bill.sellerId, items: [null, 5] }, { items: says(5).items, on: today }, says(5, { held: undefined }), says(NaN), says(5, { quantity: '9' }), says(Infinity)]) expect(sellShort([{}], wrong), JSON.stringify(wrong)).toEqual(blocked())
  })

  const held = (id: number, quarantined: number, more: object = {}) => ({ ...lot, id, sellable: 0, quarantined, ...more })
  test('POS-02/S118 it holds only while no other lot is held, and no more of one, of that product alone', () => {
    const goods = [...past, { ...past[1]!, id: 920, productId: 2 }, held(921, 4, { productId: 2 })]
    const both = { by: bill.sellerId, on: today, items: [...says(5, { held: [{ lotId: 903, quantity: 2 }, { lotId: 904, quantity: 3 }] }).items, { productId: 2, quantity: 5, held: [{ lotId: 921, quantity: 4 }] }] }
    const blocks = (...lots: object[]) => sellShort([{}, { productId: 2 }], both, [...goods, ...lots]).filter((s) => s.startsWith('12'))
    for (const less of [[held(903, 2), held(904, 3)], [held(903, 1), held(904, 3)], [held(904, 1, { toDestroy: 2 })], []]) expect(blocks(...less), JSON.stringify(less)).toEqual([])
    // As many as before, in another lot. More of one and less of the other. A third one.
    for (const other of [[held(903, 2), held(905, 3)], [held(903, 3), held(904, 2)], [held(903, 2), held(904, 3), held(905, 1)], [held(903, 2, { toDestroy: 1 }), held(904, 3)]]) expect(blocks(...other), JSON.stringify(other)).toEqual([...blocked(), '12 blocked short_some_held, line 1, by seller'])
    expect(sellShort([{}], says(5), [...past, held(903, 1)])).toContain('12 blocked short_some_held, line 1, by seller')
    for (const wrong of [5, null, {}, [null, 5], [{ lotId: 903 }], [{ lotId: 903, quantity: '9' }], [{ quantity: 9 }]]) expect(sellShort([{}], says(5, { held: wrong }), [...past, held(903, 1)]), JSON.stringify(wrong)).toHaveLength(2)
  })

  test('POS-02/S178 what may be said of a product names all that is held of it, which then lets the bill through until more is', () => {
    const sale = { ...bill, lines: [{ ...line!, quantity: 5 }, { ...line!, productId: 2 }] }
    const withLots = (...lots: object[]) => ({ ...facts, lots: [...past, ...lots] as SaleFacts['lots'] })
    const now = withLots(held(903, 2, { toDestroy: 1 }), held(904, 3, { sellable: 1 }), held(905, 3, { productId: 2 }), held(906, 1, { expiresOn: 'no day' }), { ...lot, id: 907, sellable: 1 })
    const [first, ...more] = mayBeSaid(sale, checkSale(sale, now).findings, now).filter((i) => i.productId === line!.productId)
    expect([first, more]).toEqual([{ productId: line!.productId, quantity: 5, held: [{ lotId: 903, quantity: 3 }, { lotId: 904, quantity: 3 }] }, []])
    const inDate = { by: bill.sellerId, on: today, items: [first!] }
    const stops = (its: SaleFacts) => checkSale({ ...sale, inDate }, its).findings.filter((f) => f.outcome === 'blocked' && f.gate === 12 && f.lines.includes(0)).length
    expect([stops(now), stops(withLots(...now.lots.slice(past.length), held(908, 1)))]).toEqual([0, 3])
  })

  test('POS-02/S180 with a day on the box only what is held has to be said, once, and only while there is not enough', () => {
    const lots = [...past, held(903, 2)]
    const compared = says(5, { held: [{ lotId: 903, quantity: 2 }] })
    const heldBlocks = '12 blocked short_some_held, line 1, by seller'
    expect([sellShort([box], undefined, lots), sellShort([box], says(5), lots), sellShort([box], compared, [...lots, held(904, 1)])]).toEqual([[heldBlocks], [heldBlocks], [heldBlocks]])
    expect([sellShort([box], compared, lots), sellShort([{ ...box, quantity: 1 }], undefined, lots), sellShort([box])]).toEqual([['11 warning short_some_held, line 1, by seller'], [], short()])
    // A lot that cannot be right, and a day, hide it no more than a good one. Goods with no ingredient neither.
    expect(sellShort([{ ...box, picked: [{ lotId: 999, quantity: 5 }] }, { ...box, product: { ...line!.product, hasIngredient: false } }], undefined, lots)).toEqual(['12 blocked short_some_held, line 1 2, by seller'])
    expect(sellShort([{ newLotExpiresOn: '2026-06-14' }], compared, lots)).toEqual(['12 blocked new_lot_expired, line 1, by seller'])
  })

  test('POS-02/S101 it does not let a lot through that is known to be wrong, nor a day that is over', () => {
    const picked = { picked: [{ lotId: 900, quantity: 5 }] }
    for (const [of, want] of [[{ sellable: 0, quarantined: 5 }, '11 blocked picked_lot_held'], [{ expiresOn: '2026-06-14' }, '12 blocked picked_lot_expired'], [{ productId: 2 }, '12 blocked picked_lot_of_another_product']] as const) expect(sellShort([picked], says(5), [{ ...lot, ...of }])).toEqual([`${want}, line 1, by seller`])
    expect(sellShort([{ newLotExpiresOn: '2026-06-14' }], says(5))).toEqual(['12 blocked new_lot_expired, line 1, by seller'])
  })

  const of = (more: object) => ({ product: { ...line!.product, ...more } })
  test('POS-02/S102 goods that surely have no ingredient only warn, and never hide a line that is stopped', () => {
    const gauze = of({ hasIngredient: false })
    expect(sellShort([gauze])).toEqual(['12 warning short_some_expired, line 1, by seller'])
    for (const more of [{ hasIngredient: null }, { hasIngredient: true }, { hasIngredient: false, kind: null }, { hasIngredient: false, kind: 'herbal' }, { hasIngredient: false, kind: 'drug', legalClass: 'general' }]) expect(sellShort([of(more)]), JSON.stringify(more)).toEqual(blocked())
    for (const more of [{ quarantined: 9 }, { toDestroy: 9 }]) expect(sellShort([gauze], undefined, [past[0]!, { ...lot, id: 901, sellable: 0, ...more }]), JSON.stringify(more)).toEqual(['12 blocked short_some_held, line 1, by seller'])
    const food = (isInfantFormula: boolean | null, kind = 'food') => sellShort([of({ hasIngredient: false, kind, isInfantFormula })])
    expect([food(true), food(null), food(true, 'other'), food(false), food(null, 'household')]).toEqual([blocked(), blocked(), blocked(), ['12 warning short_some_expired, line 1, by seller'], ['12 warning short_some_expired, line 1, by seller']])
    const [first, second] = [[gauze, { productId: 2 }], [{ productId: 2 }, gauze]].map((lines) => sellShort(lines, undefined, [...past, { ...past[1]!, id: 902, productId: 2 }]))
    expect(first).toEqual(['12 warning short_some_expired, line 1, by seller', ...blocked('2')])
    expect(second).toEqual([...blocked(), '12 warning short_some_expired, line 2, by seller'])
  })

  test('POS-02/S32 one line that is wrong is named, and the others are still checked', () => {
    const others = [{ ...line!, newLotExpiresOn: '2026-06-14' }, { ...line!, quantity: 101 }]
    const beside = (more: object) => said(checkSale({ ...bill, lines: [{ ...line!, ...more } as SaleLine, ...others] }, facts)).filter((s) => /^1[12]/.test(s))
    const rest = ['11 warning short, line 3, by seller', '12 blocked new_lot_expired, line 2, by seller']
    expect(beside({ quantity: 3, picked: [{ lotId: 1, quantity: 2 }] })).toEqual(['11 unknown picked_wrong, line 1, by seller', ...rest])
    for (const quantity of [0, 0.5, NaN, null, 1n]) expect(beside({ quantity })).toEqual(['11 unknown quantity_wrong, line 1, by seller', ...rest])
  })
})

test('POS-02/S33 who may not see costs gets the same whatever the cost is', () => {
  const answers = [{ satang: 0, baseUnits: 1 }, { satang: 99_999, baseUnits: 1 }, null, undefined, 'x'].map((cost) => checkSale({ ...plain.bill, lines: [{ ...plain.bill.lines[0]!, cost } as SaleLine] }, plain.facts))
  for (const one of answers) expect(one).toEqual(answers[0])
  for (const seesCost of [undefined, null, 1, 'true']) expect(checkSale(theCase('ไม่มีอะไรบอก').bill, { ...plain.facts, seesCost } as unknown as SaleFacts).findings).toEqual([])
  const { bill, facts } = theCase('ไม่รู้ทุน')
  for (const cost of [null, undefined, { satang: -1, baseUnits: 1 }, { satang: 1, baseUnits: 0 }, { satang: 1 }]) expect(said(checkSale({ ...bill, lines: [{ ...bill.lines[0]!, cost } as SaleLine] }, facts))).toEqual(['14 unknown cost_unknown, line 1'])
  expect(whatStops(bill, facts, []), 'it is only told').toEqual([])
  expect(checkSale(bill, facts).seal).toEqual(checkSale(bill, { ...facts, seesCost: false }).seal)
})

const [pharmacist, assistant, elsewhere, offDuty] = [1, 2, 3, 4]

describe('POS-02/S35 POS-02/S36 approvals', () => {
  // The assistant sells a drug and gives more than the ceiling on something else.
  const drugs: DrugFacts = { ...danger.facts.drugs!, inProduct: (id) => ([1, 3].includes(id) ? { known: 'none', ingredients: [], isConfirmed: true } : danger.facts.drugs!.inProduct(id)) }
  const facts: SaleFacts = { ...danger.facts, drugs, ceiling: 0, blocksOverCeiling: true }
  const soap = { ...plain.bill.lines[0]!, overrideSatang: 9000, product: { ...plain.bill.lines[0]!.product, hasIngredient: false } }
  const bill: SaleBill = { ...danger.bill, sellerId: assistant, receiver: 'ผู้รับยาสมมติ', lines: [{ ...danger.bill.lines[0]!, picked: [{ lotId: facts.lots.find((l) => l.productId === danger.bill.lines[0]!.productId)!.id, quantity: 1 }] }, soap] }
  const approval: Approval = { seal: checkSale(bill, facts).seal!, staffId: pharmacist, gates: [4, 15] }
  const stops = (b: SaleBill = bill, approvals: unknown = [approval], f = facts) => [...new Set(whatStops(b, f, approvals as Approval[]).map((s) => s.gate))]
  const line = (more: object, i = 0) => ({ ...bill, lines: bill.lines.map((l, n) => (n === i ? { ...l, ...more } : l)) }) as SaleBill

  test('POS-02/S36 only who may release a gate does', () => {
    expect(stops(bill, [])).toEqual([4, 15])
    expect(stops()).toEqual([])
    expect(stops(bill, [{ ...approval, gates: [4] }])).toEqual([15])
    expect(stops(bill, [{ ...approval, gates: [4] }, { ...approval, gates: [15] }])).toEqual([])
    expect(stops(bill, [{ ...approval, staffId: assistant }])).toEqual([4, 15])
    expect(stops(bill, [{ ...approval, staffId: 99 }])).toEqual([4, 15])
    expect(stops(bill, [{ ...approval, staffId: elsewhere }]), 'of another shop, not on duty here').toEqual([4])
    expect(stops(bill, [{ ...approval, staffId: offDuty }]), 'of this shop, not on duty here').toEqual([4])
    const noTotal = line({ prices: [], overrideSatang: null }, 1)
    expect(stops(noTotal, [{ seal: checkSale(noTotal, facts).seal, staffId: pharmacist, gates: [4, 15] }]), 'there is no amount to approve').toEqual([15])
    for (const wrong of [null, {}, [null], [{ ...approval, gates: undefined }], [{ ...approval, seal: null }]]) expect(stops(bill, wrong)).toEqual([4, 15])
    expect(stops(bill, [{ ...approval, gates: Array.from({ length: 28 }, (_, i) => i) }], { ...facts, isOnCredit: true }), 'nobody skips what is not built').toEqual([13])
    const closed = { ...several.facts, onDuty: [pharmacist] }
    expect(stops(several.bill, [{ seal: checkSale(several.bill, closed).seal, staffId: pharmacist, gates: [1, 2, 4, 15] }], closed)).toEqual([2])
  })

  const [drug] = bill.lines
  const [ten, five] = [10, 5].map((quantity) => ({ ...drug!, quantity, picked: null }))
  const gauze = { ...soap, overrideSatang: null }
  const extra = { ...gauze, productId: 3, quantity: 3 }
  const of = (...lines: object[]) => ({ ...bill, lines }) as SaleBill
  const sells = (...lines: [quantity: number, more?: object][]) => of(...lines.map(([quantity, more]) => ({ ...drug!, picked: null, quantity, ...more })))
  /** What waits again after the pharmacist approved was. */
  const after = (was: SaleBill, now: SaleBill, its = facts, then = facts) => stops(now, [{ seal: checkSale(was, then).seal!, staffId: pharmacist, gates: [4, 15] }], its)

  test('POS-02/S103 an approval of drugs holds when what changes is not about them', () => {
    const now = {
      'a thing that surely has no ingredient': of(...bill.lines, extra), 'the soap out': of(drug!), 'less of the drug': of(five!), 'another price': line({ overrideSatang: 8_999 }, 1), 'a discount': { ...bill, discount: { satang: 1 }, discountBy: 3 },
      'the other way round': of(...bill.lines.toReversed()), 'another lot': line({ picked: null }), 'a day on the box': line({ newLotExpiresOn: '2026-12-31' }), 'in date': { ...bill, inDate: { by: assistant, on: today, items: [] } },
      'another seller': { ...bill, sellerId: elsewhere }, 'who gave a price': line({ givenBy: elsewhere }), 'a member': { ...bill, isMember: true },
    }
    for (const [what, b] of Object.entries(now)) expect(after(what === 'less of the drug' ? of(ten!) : bill, b), what).not.toContain(4)
    for (const more of [{ lots: [] }, { isShiftOpen: false }, { seesCost: true }]) expect(after(bill, bill, { ...facts, ...more }), Object.keys(more)[0]).not.toContain(4)
    expect(after(bill, line({ prices: [{ ...drug!.prices[0]!, satang: 10_001 }] })), 'the price of the shop').toEqual([15])
    const nobody = { ...bill, receiver: null, isForAnother: true }
    for (const names of [{ receiver: 'ผู้รับยาสมมติ' }, { buyer: 'ผู้ซื้อสมมติ' }]) expect(after(nobody, { ...nobody, ...names })).toEqual([])
  })

  test('POS-02/S104 POS-02/S35 it is lost when the drugs, or who takes them, are not as they were', () => {
    const [other, named] = [{ ...drug!, productId: 17, picked: null }, { ...bill, buyer: 'ผู้ซื้อสมมติ' }]
    const now: Record<string, [SaleBill, SaleBill]> = {
      'another drug': [bill, of(...bill.lines, other)], 'one for the other': [bill, of(other)], 'the class': [bill, line({ product: { ...drug!.product, legalClass: 'special' } })], 'a name': [bill, { ...bill, receiver: 'ผู้รับยาคนที่สองสมมติ' }], 'no name': [bill, { ...bill, receiver: null }],
      'another buyer': [named, { ...named, buyer: 'ผู้ซื้อคนที่สองสมมติ' }], 'for another': [bill, { ...bill, isForAnother: true }], 'other rules': [bill, { ...bill, rulesVersion: 5 }], 'another bill': [bill, { ...bill, id: 'bill-2' }],
      ...Object.fromEntries([['herbal', false], ['supplement', null], ['household', null], ['household', true], [null, false]].map(([kind, hasIngredient]) => [`${kind} ${hasIngredient}`, [bill, of(...bill.lines, { ...extra, product: { ...extra.product, kind, hasIngredient } })]])),
    }
    for (const [what, [was, b]] of Object.entries(now)) expect(after(was, b), what).toContain(4)
    for (const topic of topics) expect(after(bill, { ...bill, answers: answered({ [topic]: { is: 'unknown' } }) }), topic).toEqual([4])
    const [ingredient] = drugs.inProduct(drug!.productId).ingredients
    const says = (id: number, more: object) => ({ ...facts, drugs: { ...drugs, inProduct: (its) => (its === id ? { ...drugs.inProduct(its), ...more } : drugs.inProduct(its)) } satisfies DrugFacts }) as SaleFacts
    // POS-02/S110: new data of drugs, with the same ingredients, with others, and with one in what had none.
    expect(after(bill, bill, says(drug!.productId, { ingredients: [{ ...ingredient! }] }))).toEqual([])
    expect(after(bill, bill, says(drug!.productId, { ingredients: [{ ...ingredient!, id: 555 }] }))).toEqual([4])
    const [had, has] = [of(drug!, gauze), says(gauze.productId, { known: 'complete', ingredients: [ingredient!] })]
    expect([after(had, had), after(had, had, has)]).toEqual([[], [4]])
    expect(after(had, of(drug!, { ...gauze, product: { ...gauze.product, hasIngredient: null } })), 'nobody knows any more').toEqual([4])
  })

  test('POS-02/S104 a warning about drugs that was not there needs another look, also when something only went out', () => {
    /** All have the same ingredient, and nobody checked that of 2. */
    const its = { ...facts, drugs: { ...drugs, inProduct: (id) => ({ known: 'complete', ingredients: [drugs.ingredient(1)!], isConfirmed: id !== 2 }) } satisfies DrugFacts } as SaleFacts
    const [one, two, three] = [drug!.productId, 2, 77].map((productId) => ({ ...drug!, productId, picked: null }))
    const why = (was: SaleBill, now: SaleBill, then = its, here = its) => whyLost(checkSale(was, then).seal!, checkSale(now, here).seal, 4)
    const all = of(one!, two!, three!)
    expect([why(all, all), why(all, of(one!, two!)), why(all, of(one!))]).toEqual([null, null, null])
    expect(why(all, of(one!, three!)), 'what is there twice was checked now').toBe('warning')
    expect(why(all, all, its, { ...its, onDuty: [] }), 'nobody is on duty').toBe('warning')
    const taking = { ...all, answers: answered({ medicines: { is: 'yes', these: [{ ingredientId: 1 }] } }) }
    expect(why(taking, taking, { ...its, codes: null }, its), 'a new code').toBe('warning')
    expect(why(taking, taking, its, { ...its, codes: null }), 'a code that is gone').toBe('warning')
  })

  test('POS-02/S105 the quantity is that of the base unit over all lines of the drug', () => {
    const box = { unitId: 2, baseUnits: 10 }
    const was = sells([10])
    for (const now of [sells([1]), sells([10]), sells([4], [6]), sells([1, box]), sells([5, { newLotExpiresOn: '2026-12-31' }], [5])]) expect(after(was, now)).not.toContain(4)
    for (const now of [sells([11]), sells([4], [7]), sells([10], [1]), sells([1, box], [1]), sells([2, box]), sells([NaN]), sells([1, { baseUnits: undefined }])]) expect(after(was, now)).toContain(4)
    expect(after(sells([1, box]), sells([10]))).toEqual([])
    expect([after(sells([4], [6]), sells([10])), after(sells([4], [6]), sells([5], [6]))]).toEqual([[], [4]])
    expect(after(sells([NaN]), sells([NaN])), 'an amount that nobody can read').toContain(4)
  })

  test('POS-02/S48 POS-02/S106 who sells may have another ceiling, and only a discount that nobody had to approve is a new one', () => {
    const two = of({ ...soap, overrideSatang: 9_500 }, { ...soap, productId: 3, overrideSatang: 8_000 })
    const why = (then: number, now: number) => whyLost(checkSale(two, { ...facts, ceiling: then }).seal!, checkSale({ ...two, sellerId: elsewhere }, { ...facts, ceiling: now }).seal, 15)
    expect([why(0, 0), why(0, 1_000), why(1_000, 0)]).toEqual([null, null, 'ceiling'])
    const was = checkSale(two, facts).seal!
    expect(whyLost(was, checkSale({ ...two, note: 1 } as SaleBill, facts).seal, 15), 'no price changed').toBe('other')
  })
  test('POS-02/S106 the drugs and the discount are lost one without the other', () => {
    for (const b of [line({ overrideSatang: 8_999 }, 1), line({ quantity: 3 }, 1), of(...bill.lines, extra)]) expect(after(bill, b)).toEqual([15])
    for (const b of [{ ...bill, receiver: 'ผู้รับยาคนที่สองสมมติ' }, { ...bill, answers: nothingAsked }]) expect(after(bill, b)).toEqual([4])
    expect(after(bill, line({ product: { ...drug!.product, legalClass: 'special' } })), 'gate 5 too').toEqual([4, 5])
    expect([after(bill, { ...bill, discount: { satang: 1 } }), after(bill, { ...bill, discountBy: elsewhere }), after(bill, line({ givenBy: elsewhere }, 1))]).toEqual([[15], [15], [15]])
  })

  test('POS-02/S108 a field that nobody knows is never passed over', () => {
    const strange = { ...drug!.product, note: 'x' }
    const [onBill, onDrug, onSoap] = [{ ...bill, prescription: 'x' } as SaleBill, line({ dose: 'x' }), line({ gift: 'x' }, 1)]
    for (const b of [onBill, onDrug, onSoap, line({ product: strange })]) expect(after(b, b), 'as it was').toEqual([])
    const changed: [SaleBill, SaleBill][] = [[bill, { ...bill, prescription: undefined } as SaleBill], [onBill, { ...bill, prescription: 'y' } as SaleBill], [onBill, bill], [bill, onDrug], [onDrug, line({ dose: 'y' })], [onDrug, bill], [bill, onSoap], [onSoap, line({ gift: 'y' }, 1)], [onSoap, bill], [bill, line({ product: strange })], [bill, line({ product: { ...soap.product, note: NaN } }, 1)]]
    for (const [was, b] of changed) expect(after(was, b), JSON.stringify(b).slice(-80)).toContain(4)
    expect(after(of({ ...five!, dose: 'x' }, { ...five!, dose: 'y' }), of({ ...ten!, dose: 'x' })), 'all of it as one of the two').toContain(4)
  })

  test('POS-02/S110 two people approve, and each for what that one saw', () => {
    const now = { ...facts, staff: facts.staff.map((s) => (s.id === offDuty ? { ...s, mayDispense: true } : s)), onDuty: [pharmacist, offDuty], posts: [pharmacist, offDuty].map((staffId) => ({ staffId, type: 'in_charge', startsOn: '2026-01-01', endsOn: null, notifiedOn: null })) } as SaleFacts
    const by = (staffId: number, b: SaleBill) => ({ seal: checkSale(b, now).seal!, staffId, gates: [4] })
    const both = [by(pharmacist, of(five!)), by(offDuty, of(ten!))]
    expect([5, 10, 11, 15].map((quantity) => stops(of({ ...ten!, quantity }), both, now))).toEqual([[], [], [4], [4]])
    const left = { ...now, onDuty: [pharmacist] }
    expect([stops(of(five!), both, left), stops(of(ten!), both, left)]).toEqual([[], [4]])
  })

  test('POS-02/S72 no two bills look the same as a whole, whatever is changed', () => {
    const another = {
      id: { ...bill, id: 'bill-2' }, seller: { ...bill, sellerId: elsewhere }, receiver: { ...bill, receiver: 'ผู้รับยาคนที่สองสมมติ' }, 'no receiver': { ...bill, receiver: null }, buyer: { ...bill, buyer: 'ผู้ซื้อสมมติ' }, 'for another': { ...bill, isForAnother: true },
      answers: { ...bill, answers: nothingAsked }, member: { ...bill, isMember: true }, discount: { ...bill, discount: { satang: 1 } }, 'by whom': { ...bill, discountBy: 3 }, 'in date': { ...bill, inDate: { by: assistant, on: today, items: [] } }, rules: { ...bill, rulesVersion: 5 },
      quantity: line({ quantity: 10, picked: [{ ...drug!.picked![0]!, quantity: 10 }] }), unit: line({ baseUnits: 10, picked: null }), product: line({ productId: 2, cost: null }, 1), price: line({ overrideSatang: 8_999 }, 1), given: line({ givenBy: elsewhere }, 1), 'a line less': of(drug!),
      order: of(...bill.lines.toReversed()), 'no lot picked': line({ picked: null }), 'day on the box': line({ newLotExpiresOn: '2026-12-31' }), class: line({ product: { ...drug!.product, legalClass: 'special' } }),
      'unknown field': { ...bill, prescription: undefined }, 'in a line': line({ dose: 'x' }), 'in a product': line({ product: { ...drug!.product, note: NaN } }), 'price of the shop': line({ prices: [{ ...drug!.prices[0]!, satang: 10_001 }] }),
    }
    const wholes = Object.values(another).map((b) => checkSale(b as SaleBill, facts).seal!.whole)
    expect(new Set([approval.seal.whole, ...wholes]).size).toBe(wholes.length + 1)
    const others = facts.lots.map((l) => (l.productId === drug!.productId ? { ...l, id: l.id + 500 } : l))
    expect(checkSale(line({ picked: null }), { ...facts, lots: others }).seal!.whole, 'the rule takes another lot').not.toBe(checkSale(line({ picked: null }), facts).seal!.whole)
  })

  test('POS-02/S35 the same bill keeps it, also later and after it was stored', () => {
    const turned = Object.fromEntries(Object.entries(structuredClone(bill)).toReversed()) as unknown as SaleBill
    expect(stops(turned, undefined, { ...facts, at: at + 60_000, isShiftOpen: true })).toEqual([])
  })

  test('POS-02/S35 two bills never look the same in writing', () => {
    const notes = ['a","b', ['a', 'b'], ['a,b'], 'null', null, undefined, NaN, Infinity, 0, -0, '0', false, 'false', [], {}, [undefined], [null], { a: undefined }, { a: null }, { 'a":1,"b': 1 }, { a: 1, b: 1 }]
    const seals = notes.map((note) => checkSale({ ...bill, note } as SaleBill, facts).seal?.whole)
    expect(seals.every((s) => typeof s === 'string')).toBe(true)
    expect(new Set(seals).size).toBe(notes.length)
    for (const note of [new Map([[1, 2]]), new Date(0), 1n, () => 1]) expect(checkSale({ ...bill, note } as SaleBill, facts).seal, 'nothing to approve').toBeNull()
  })
})

describe('what the patient was asked', () => {
  const gaps = (answers: unknown, its: unknown = codes, bill = general.bill) => checkSale({ ...bill, answers } as SaleBill, { ...general.facts, codes: its } as SaleFacts).findings.flatMap((f) => f.gaps ?? []).map((g) => `${g.topic} ${g.why}`)
  const general = theCase('S24 ยาทั่วไป')

  test('POS-05/S1 none is an answer, and each of the others is said by its topic', () => {
    expect(gaps(answered())).toEqual([])
    for (const why of ['not_asked', 'unknown']) for (const topic of topics) expect(gaps(answered({ [topic]: { is: why } }))).toEqual([`${topic} ${why}`])
    for (const old of [undefined, null, {}, nothingAsked]) expect(gaps(old)).toEqual(topics.map((t) => `${t} not_asked`))
  })

  test('POS-05/S2 a code that this device does not know, or words, is not none', () => {
    const [all, group, text] = [{ is: 'yes', these: [{ ingredientId: 1 }] }, { is: 'yes', these: [{ group: 'กลุ่มยาสมมติ' }] }, { is: 'yes', these: [{ ingredientId: 1 }, { text: 'ไม่แพ้ ไม่มี none' }] }]
    for (const topic of ['allergies', 'medicines']) {
      // The groups that are known are topics of allergies, and say nothing of what somebody takes.
      expect([all, group, text].map((one) => gaps(answered({ [topic]: one })))).toEqual([[], topic === 'allergies' ? [] : ['medicines unmatched'], [`${topic} unmatched`]])
      for (const its of [null, {}, { ...codes, ingredients: [1] }, { ...codes, ingredients: new Set([2]) }]) expect(gaps(answered({ [topic]: all }), its)).toEqual([`${topic} unmatched`])
    }
    for (const one of [{ code: 'demo_other' }, { text: 'โรคสมมติ' }]) expect(gaps(answered({ conditions: { is: 'yes', these: [{ code: 'demo_condition' }, one] } }))).toEqual(['conditions unmatched'])
  })

  test('POS-05/S2 what cannot be read is not known', () => {
    const lists = [undefined, null, [], {}, 'x', [null], [{}], [{ ingredientId: 0 }], [{ ingredientId: '1' }], [{ text: ' ' }], [{ ingredientId: 1, text: 'x' }], [{ code: 'demo_condition', group: 'x' }]].map((these) => ({ is: 'yes', these }))
    const wrong: [string, unknown[]][] = [
      ['age', [{ is: 'none' }, { is: 'yes' }, ...[-1, 1.5, 151, '30', null, NaN].map((years) => ({ is: 'yes', years, months: null })), { is: 'yes', years: 1, months: 12 }, { is: 'yes', years: 1 }]],
      ['g6pd', ['none', false, [], { is: 'no' }, {}, { is: 'none', note: 'x' }, { is: 'yes', these: [] }]], ['allergies', [...lists, { is: 'yes' }, { is: 'none', these: [{ ingredientId: 1 }] }]], ['conditions', lists],
    ]
    for (const [topic, all] of wrong) for (const one of all) expect(gaps({ ...answered(), [topic]: one }), `${topic} ${JSON.stringify(one)}`).toEqual([`${topic} unknown`])
  })

  test('POS-05/S3 what nobody asked is told, and nobody has to press anything for it', () => {
    const bill = { ...general.bill, sellerId: assistant, answers: nothingAsked }
    const facts = { ...general.facts, onDuty: [pharmacist] }
    const { seal, findings } = checkSale(bill, facts)
    expect(findings.filter((f) => f.gaps)).toEqual([{ gate: 8, outcome: 'unknown', because: 'history_incomplete', by: null, lines: [1], gaps: topics.map((topic) => ({ topic, why: 'not_asked' })) }])
    expect(findings.filter(isToSee)).toEqual([])
    for (const approvals of [[], [{ seal: seal!, staffId: assistant, gates: [6, 7, 8] }]]) expect(whatStops(bill, facts, approvals)).toEqual([])
  })
})

describe('POS-02/S97 a discount over the ceiling', () => {
  const [soap] = plain.bill.lines
  const bill: SaleBill = { ...plain.bill, sellerId: assistant, lines: [{ ...soap!, overrideSatang: 9_000 }] }
  const facts: SaleFacts = { ...plain.facts, ceiling: 0 }
  const by = (staffId: number, its = bill) => [{ seal: checkSale(its, facts).seal!, staffId, gates: [15] }]
  const left = (approvals: Approval[], its = bill, now = facts) => { const { stops, listed } = leftOf(its, now, approvals); return [stops, listed].map((all) => all.map((f) => `${f.outcome} ${f.because}`)) }
  const over = ['over_ceiling', 'bill_over_ceiling']

  test('POS-02/S97 goes on and is for the owner to see, until somebody with the right approves it', () => {
    const listed = [[], over.map((why) => `warning ${why}`)]
    for (const blocksOverCeiling of [undefined, false, null, 'yes']) expect(left([], bill, { ...facts, blocksOverCeiling } as SaleFacts)).toEqual(listed)
    expect(left(by(assistant))).toEqual(listed)
    expect(left(by(elsewhere))).toEqual([[], []])
    expect(left(by(pharmacist), { ...bill, lines: [{ ...soap!, overrideSatang: 8_999 }] }), 'another price').toEqual(listed)
    expect(left([], bill, { ...facts, blocksOverCeiling: true })).toEqual([over.map((why) => `blocked ${why}`), []])
  })

  test('POS-02/S97 what may not be lowered still is not, whoever approves it', () => {
    const drug = theCase('S24 ยาทั่วไป').bill.lines[1]!
    const formula = { ...soap!, product: { ...soap!.product, kind: 'food', isInfantFormula: true } } as SaleLine
    for (const line of [drug, formula, { ...formula, product: { ...formula.product, isInfantFormula: null } } as SaleLine]) {
      for (const blocksOverCeiling of [undefined, true]) {
        const [its, now] = [{ ...bill, lines: [{ ...line, overrideSatang: 9_000 }] }, { ...facts, blocksOverCeiling, drugItemDiscount: line !== drug, ceiling: 'unlimited' as const }]
        const approvals = [pharmacist, elsewhere].map((staffId) => ({ seal: checkSale(its, now).seal!, staffId, gates: [15], reason: 'เหตุผลสมมติ' }))
        expect(whatStops(its, now, approvals)).toContainEqual({ gate: 15, outcome: 'unknown', because: 'no_total', by: 'nobody', lines: [0] })
      }
    }
  })
})

const seen = (words: string) => { const { bill, facts } = theCase(words); return checkSale(bill, facts).findings.filter(isToSee).map((f) => f.because) }
test('POS-02/S98 what whoever sells has to have seen is told apart from what may be folded', () => {
  expect(['S79 ตัวยาซ้ำกันในบิล', 'S77 หัวข้อแพ้ที่ให้เลี่ยง ยังไม่ตรวจ เตือน', 'S78 ข้อความแพ้ยา'].map(seen)).toEqual([['duplicate_in_bill'], ['allergy_topic_unchecked'], ['allergy_unmatched']])
  // Without a drug in the bill too, but for what is twice in the bill itself.
  expect(['S98 อาหารเสริมซ้ำกับยา', 'S98 อาหารเสริมที่หัวข้อแพ้'].map(seen)).toEqual([['duplicate_with_medicine'], ['allergy_topic_unchecked']])
  for (const folded of ['S79 ตัวยาที่เป็นชื่อกลุ่ม', 'S80 ตอบว่าไม่แพ้', 'S78 ไม่มียา', 'S34 ไม่รู้ราคาปกติ', 'S32 ขายเป็นแพ็ก', 'S4 ยาอันตรายไม่มีชื่อ', 'S1 ยาทั่วไป', 'S77 แพ้ตัวยาที่อยู่ในสินค้า รวม']) expect(seen(folded).filter((why) => why !== 'duplicate_in_bill'), folded).toEqual([])
})

test('POS-02/S99 an allergy that nobody could match comes with what was said, and with that there is more', () => {
  const { bill, facts } = theCase('S78 ข้อความแพ้ยา')
  const inWords = (these: unknown, its: unknown = facts.drugs) => checkSale({ ...bill, answers: answered({ allergies: { is: 'yes', these } }) }, { ...facts, drugs: its } as SaleFacts).findings.flatMap((f) => f.said ?? [])
  expect(inWords([{ text: 'ยาสมมติ ก' }, { ingredientId: 1 }, { text: 'ยาสมมติ ข' }])).toEqual(['ยาสมมติ ก', 'ยาสมมติ ข'])
  for (const more of [{ ingredientId: 999 }, { group: 'กลุ่มที่ไม่รู้จักสมมติ' }, { text: ' ' }]) expect(inWords([{ text: 'ยาสมมติ ก' }, more]), JSON.stringify(more)).toEqual([null, 'ยาสมมติ ก'])
  expect(inWords(undefined)).toEqual([null])
  expect(inWords([{ group: 'กลุ่มยาสมมติ' }], null)).toEqual([null])
  expect(inWords([{ ingredientId: 1 }])).toEqual([])
})

test('POS-02/S100 what the law asks for and what has no rules stops as before, whoever approves it', () => {
  const { bill, facts } = theCase('S27 ยาควบคุมพิเศษ')
  const its = { ...bill, sellerId: assistant }
  const gates = (now: object, product: object = {}) => {
    const [one, of] = [{ ...its, lines: [{ ...bill.lines[0]!, product: { ...bill.lines[0]!.product, ...product } as SaleLine['product'] }] }, { ...facts, isOnCredit: true, ...now } as SaleFacts]
    const all = Array.from({ length: 28 }, (_, i) => i)
    return whatStops(one, of, [assistant, pharmacist].map((staffId) => ({ seal: checkSale(one, of).seal!, staffId, gates: all, reason: 'เหตุผลสมมติ' }))).map((f) => f.gate)
  }
  expect(gates({})).toEqual([5, 13])
  expect(gates({ onDuty: [] })).toEqual([3, 4, 5, 13])
  expect(gates({}, { kind: null, legalClass: null })).toEqual([2, 13])
  expect(whatStops(its, facts, []).map((f) => f.gate)).toContain(4)
})

const linesOf = ({ bill, facts }: Pick<(typeof cases)[number], 'bill' | 'facts'>, gate: number) => checkSale(bill, facts).findings.filter((f) => f.gate === gate && f.because === 'not_built').map((f) => f.lines)
test('POS-07/S4 POS-07/S7 a gate of tramadol or warfarin is about its own line', () => {
  const { bill, facts } = theCase('S7 วาร์ฟารินติดด่าน 24')
  expect([linesOf({ bill, facts }, 24), linesOf({ bill: { ...bill, lines: bill.lines.toReversed() }, facts }, 24)]).toEqual([[[0]], [[1]]])
  const mixed = theCase('ที่มีทรามาดอล ขายคู่กับยา')
  for (const gate of [16, 23, 27]) expect(linesOf({ bill: mixed.bill, facts: { ...mixed.facts, sellsTramadol: true } }, gate)).toEqual([[0]])
})

test('POS-05/S4 a name of nothing but spaces is none, and a missing one never stops', () => {
  for (const receiver of [null, undefined, '', ' ', '\u00a0\u200b\t', 5]) {
    const bill = { ...danger.bill, receiver, isForAnother: true, buyer: receiver } as SaleBill
    expect(checkSale(bill, danger.facts).findings.filter((f) => f.gate === 9)).toEqual(['no_receiver', 'no_buyer'].map((because) => ({ gate: 9, outcome: 'warning', because, by: null, lines: [0] })))
    expect(whatStops(bill, danger.facts, [])).toEqual([])
  }
})

test('POS-05/S5 whatever somebody answers after an approval needs another one', () => {
  const bill = { ...danger.bill, sellerId: assistant }
  const approvals = [{ seal: checkSale(bill, danger.facts).seal!, staffId: pharmacist, gates: [4] }]
  const stops = (more: object) => whatStops({ ...bill, ...more }, danger.facts, approvals).some((f) => f.gate === 4)
  expect(stops({})).toBe(false)
  for (const topic of topics) for (const is of ['unknown', 'not_asked']) expect(stops({ answers: answered({ [topic]: { is } }) }), topic).toBe(true)
  // Always against what that person saw: a name of then may not change, and one that came later may.
  for (const buyer of ['ผู้ซื้อสมมติ', 'ผู้ซื้อคนที่สองสมมติ', null]) expect(stops({ buyer }), 'nobody had said it').toBe(false)
  const before = { ...bill, answers: nothingAsked }
  const asked = { ...before, answers: { ...nothingAsked, allergies: { is: 'none' } } } as SaleBill
  expect(whatStops(asked, danger.facts, [{ seal: checkSale(before, danger.facts).seal!, staffId: pharmacist, gates: [4] }]).map((f) => f.gate)).toContain(4)
  for (const more of [{ receiver: 'ผู้รับยาคนที่สองสมมติ' }, { receiver: null }, { isForAnother: true }, { answers: answered({ age: { is: 'yes', years: 31, months: null } }) }]) expect(stops(more), JSON.stringify(more)).toBe(true)
})

describe('what is in a product and what somebody answered', () => {
  const allergic = theCase('S77 แพ้ตัวยาที่อยู่ในสินค้า')
  const [, , , extra] = allergic.bill.lines
  const { drugs } = cases[0]!.facts as { drugs: DrugFacts }
  const facts = { ...allergic.facts, drugs }
  const of = (answers: unknown, its: unknown = drugs, bill = allergic.bill) => checkSale({ ...bill, answers: answered(answers) }, { ...facts, drugs: its } as SaleFacts).findings
  const words = (all: ReturnType<typeof of>) => all.map((f) => `${f.because} ${f.lines.join('')} ${f.by}`)
  const allergy = { is: 'yes', these: [{ ingredientId: 1 }] }
  /** For the three that the set to sell with may say of having an ingredient. */
  const asSetsSay = (says: string, inIt: number[], more: object) => [true, false, null].map((hasIngredient) => words(of({}, { ...drugs, inProduct: () => ({ known: says, ingredients: inIt.map((id) => drugs.ingredient(id)!), isConfirmed: true }) }, { ...allergic.bill, lines: [{ ...extra!, product: { ...extra!.product, ...more, hasIngredient } }] })))
  const twiceWith = (draft: number | null) => of({ medicines: allergy }, { ...drugs, inProduct: (id) => ({ ...drugs.inProduct(id), isConfirmed: id !== draft }) } satisfies DrugFacts).map((f) => [f.because, f.isChecked])

  test('POS-02/S77 it names the ingredient, and says when nobody checked what it went by', () => {
    const [first] = of({ allergies: allergy })
    expect(first).toEqual({ gate: 6, outcome: 'blocked', because: 'allergy', by: 'pharmacist', lines: [0, 2, 3], ingredient: { id: 1, name: 'ตัวยาสมมติ ก' }, isChecked: true })
    const drafts: DrugFacts = { ...drugs, inProduct: (id) => ({ ...drugs.inProduct(id), isConfirmed: false }) }
    expect(of({ allergies: allergy }, drafts)[0]).toMatchObject({ because: 'allergy', outcome: 'blocked', isChecked: false })
    const topic = theCase('S77 หัวข้อแพ้').bill
    const about = (isConfirmed: boolean, ...checked: boolean[]): DrugFacts => ({ ...drugs, inProduct: (id) => ({ ...drugs.inProduct(id), isConfirmed }), ofTopic: () => ({ warnings: checked.map((isChecked) => ({ warning: { isChecked }, ingredientId: 2 })), gaps: [] }) })
    const [stops, warns] = [{ gate: 6, because: 'allergy_topic', outcome: 'blocked', by: 'pharmacist' }, { gate: 8, because: 'allergy_topic_unchecked', outcome: 'warning', by: 'seller' }]
    for (const [its, want] of [[about(true, true), { ...stops, isChecked: true }], [about(true, false, true), { ...stops, isChecked: true }], [about(false, true), { ...stops, isChecked: false }], [about(true, false), { ...warns, isChecked: false }]] as const) {
      expect(of(topic.answers, its, topic)).toMatchObject([{ ...want, ingredient: { id: 2 } }])
    }
  })

  test('POS-02/S78 a yes that cannot be read may be about every drug', () => {
    for (const these of [undefined, [], [null], [{ ingredientId: 0 }], [{ ingredientId: 1 }, { text: ' ' }], [{ ingredientId: 999 }, { text: 'ยาสมมติ' }]]) expect(words(of({ allergies: { is: 'yes', these } })), JSON.stringify(these)).toContain('allergy_unmatched 0123 pharmacist')
    expect(words(of({ allergies: { is: 'yes', these: [{ ingredientId: 1 }, { text: 'ยาสมมติ' }] } })).filter((w) => w.startsWith('allergy_unmatched'))).toEqual(['allergy_unmatched 0123 seller'])
    expect(words(of({ allergies: allergy }, { ...drugs, ingredient: () => null }))).toContain('allergy_unmatched 0123 pharmacist')
  })
  test('POS-02/S78 what cannot be read does not hide the ingredient that is there', () => {
    const alone = words(of({ allergies: allergy })).filter((w) => w.startsWith('allergy '))
    expect(alone.length).toBeGreaterThan(0)
    for (const wrong of [null, { text: '' }, { ingredientId: 2, more: 1 }, 5]) expect(words(of({ allergies: { is: 'yes', these: [wrong, ...allergy.these] } })), JSON.stringify(wrong)).toEqual(expect.arrayContaining([...alone, 'allergy_unmatched 0123 pharmacist']))
  })

  test('POS-02/S80 without the data of drugs it says so, whatever was answered', () => {
    for (const its of [null, 'x', {}, { ...drugs, ofTopic: undefined }]) {
      expect(words(of({}, its))).toEqual(['no_drug_data 0123 null'])
      for (const one of [{ ingredientId: 1 }, { group: 'กลุ่มยาสมมติ' }]) expect(words(of({ allergies: { is: 'yes', these: [one] } }, its))).toEqual(['no_drug_data 0123 null', 'allergy_unmatched 0123 pharmacist'])
    }
    const alone = { ...allergic.bill, lines: [extra!] }
    expect(checkSale({ ...alone, answers: answered() }, { ...facts, drugs: null })).toMatchObject({ outcome: 'unknown', findings: [{ because: 'no_drug_data', by: null }] })
  })

  test('POS-02/S80 what the data say of a product has to fit it', () => {
    // Of the set to sell with, which has been newer than the data of drugs: true, false and null for not known.
    const [ok, unknown, partial, away] = [[], ['ingredients_unknown 0 null'], ['ingredients_partial 0 null'], ['not_in_drug_data 0 null']]
    const want = { none: [unknown, ok, unknown], unknown: [unknown, unknown, unknown], partial: [partial, partial, partial], complete: [ok, partial, partial], not_here: [away, ok, away], made_up: [unknown, ok, unknown] }
    for (const [says, each] of Object.entries(want)) expect(asSetsSay(says, ['partial', 'complete'].includes(says) ? [1] : [], {}), says).toEqual(each)
    expect(asSetsSay('complete', [], {})).toEqual([unknown, unknown, unknown])
    // Of what is no drug only a set that says otherwise counts.
    expect(asSetsSay('none', [], { kind: 'household' })).toEqual([unknown, ok, unknown])
    expect(asSetsSay('unknown', [], { kind: 'household' })).toEqual([unknown, unknown, ok])
  })

  test('POS-02/S80 no match goes by ingredients that nobody checked, and somebody has an allergy', () => {
    const draft: DrugFacts = { ...drugs, inProduct: (id) => ({ ...drugs.inProduct(id), isConfirmed: false }) }
    const other = { is: 'yes', these: [{ ingredientId: 9 }] }
    expect(of({ allergies: other }, draft)).toContainEqual({ gate: 6, outcome: 'warning', because: 'ingredients_unchecked', by: null, lines: [0, 1, 2, 3] })
    expect(words(of({ allergies: allergy }, draft))).toContain('ingredients_unchecked 1 null') // the others are found, and say it there
    const empty: DrugFacts = { ...draft, inProduct: () => ({ known: 'none', ingredients: [], isConfirmed: false }) }
    const alone = { ...allergic.bill, lines: [{ ...allergic.bill.lines[1]!, product: { ...allergic.bill.lines[1]!.product, hasIngredient: false } }] }
    expect(words(of({ allergies: other }, empty, alone))).toEqual(['ingredients_unchecked 0 null'])
    expect(whatStops({ ...alone, answers: answered({ allergies: other }) }, { ...facts, drugs: empty }, []).map((f) => f.because)).not.toContain('ingredients_unchecked')
    const nobodyKnows: DrugFacts = { ...empty, inProduct: () => ({ known: 'unknown', ingredients: [], isConfirmed: false }) }
    for (const [answers, its] of [[{}, draft], [{ allergies: { is: 'not_asked' } }, draft], [{ allergies: other }, drugs], [{ allergies: other }, nobodyKnows]] as const) expect(words(of(answers, its)).join(), JSON.stringify(answers)).not.toContain('ingredients_unchecked')
  })

  test('POS-02/S79 it says when nobody checked the ingredients that are there twice', () => {
    expect(twiceWith(null)).toEqual([['duplicate_in_bill', true], ['duplicate_with_medicine', true]])
    expect(twiceWith(allergic.bill.lines[2]!.productId)).toEqual([['duplicate_in_bill', false], ['duplicate_with_medicine', false]])
  })

  test('POS-02/S81 asked before or after makes no difference, and what changes needs the approval again', () => {
    const { bill } = theCase('S77 เภสัชกรยืนยันพร้อมเหตุผล')
    const [early, late] = [{ ...bill, lines: [...bill.lines] }, { ...structuredClone({ ...bill, answers: nothingAsked }), answers: bill.answers }]
    expect(checkSale(late, facts)).toEqual(checkSale(early, facts))
    const approvals = [{ seal: checkSale(bill, facts).seal!, staffId: pharmacist, gates: [6], reason: 'เหตุผลสมมติ' }]
    const stops = (its: SaleBill, now: SaleFacts = facts) => whatStops(its, now, approvals).map((f) => f.because)
    expect(stops(bill)).toEqual([])
    expect(stops({ ...bill, lines: [...bill.lines, danger.bill.lines[0]!] })).toContain('allergy')
    expect(stops({ ...bill, answers: answered({ allergies: { is: 'yes', these: [{ ingredientId: 1 }, { ingredientId: 2 }] } }) })).toContain('allergy')
    expect(stops(bill, { ...facts, drugs: { ...drugs, inProduct: (id) => ({ ...drugs.inProduct(id), isConfirmed: false }) } })).toEqual(['allergy'])
  })

  test('POS-02/S82 it goes by who takes the drug, whoever buys it', () => {
    const [own, ...others] = [false, true, null].map((isForAnother) => checkSale({ ...allergic.bill, isForAnother }, facts).findings.filter((f) => f.gate === 6))
    for (const one of others) expect(one).toEqual(own)
    expect(own!.length).toBeGreaterThan(1)
  })
})
