import type { LotInShop, ShopPrice } from '@pharmaflow/rules'
import { expect, test } from 'vitest'
import { addProduct, newCart, pickLots, removeLine, sayInDate, sellAs, setBillDiscount, setBoxDay, setPrice, setQuantity, setUnit, setLot, type Around, type Cart, type Did, type LineDiscount, type ProductForSale } from './cart'
import { openOf } from './approve'
import { acceptChanges, checkCart, costOfLots, marginOf } from './cart-check'
import { readCart } from './cart-read'
import file from '../../../test/cases/line-cost.json'

// Every name, price and cost here is made up. People: 1 helps, 2 owns the shop, 3 is a pharmacist.
const price = (satang: number, more: Partial<ShopPrice> = {}): ShopPrice => ({ kind: 'retail', minQty: 1, satang, isTotal: false, isCancelled: false, startsAt: 0, ...more })
const lot = (id: number, productId: number, more: Partial<LotInShop> = {}): LotInShop => ({ id, productId, expiresOn: '2027-01-31', sellable: 100, quarantined: 0, toDestroy: 0, ...more })
const thing = (id: number, more: Partial<ProductForSale['product']> = {}, prices = [price(10_000)]): ProductForSale => ({
  id, cost: { satang: 7_000, baseUnits: 1 },
  product: { kind: 'household', needsPharmacist: false, namedLikeDrug: false, isInfantFormula: false, legalClass: null, hasIngredient: false, isForSale: true, ...more },
  units: [{ id: 1, name: 'ชิ้น', factor: 1, retiredAt: null, prices }, { id: 2, name: 'กล่อง', factor: 10, retiredAt: null, prices: [price(90_000)] }],
})
type Shop = Partial<Around> & { goods?: ProductForSale[] }
const around = ({ goods = [], ...more }: Shop = {}): Around => ({
  products: new Map([thing(1), thing(2, {}, [price(10_000), price(8_000, { minQty: 3 })]), thing(3, { kind: 'drug', legalClass: 'general' }), ...goods].map((p) => [p.id, p])),
  lots: [lot(11, 1), lot(12, 1, { expiresOn: '2027-06-30' }), lot(21, 2), lot(31, 3)], today: '2026-06-15', at: 1_000, needsShift: false, isShiftOpen: null, isOnCredit: false, onDuty: [], posts: [],
  staff: [1, 2, 3].map((id) => ({ id, mayDispense: id === 3, mayOverrideSafety: id === 3, mayExceedDiscount: id > 1 })), drugBulkPrice: false, drugItemDiscount: false, drugBillDiscount: false,
  person: { id: 2, seesCost: true, ceiling: 'unlimited', sellerPinAt: null }, ...more,
})
const helper = { person: { id: 1, seesCost: false, ceiling: 0, sellerPinAt: null } }
const [shop, helps] = [around(), around(helper)]

/** What goes in can never change, or this fails. */
const frozen = <T>(x: T): T => { if (typeof x === 'object' && x && !Object.isFrozen(x)) Object.values(Object.freeze(x)).forEach(frozen); return x }
const ok = ({ cart, refused }: Did) => { expect(refused).toBeNull(); return frozen(cart) }
/** Lines get the keys 1, 2 and so on. */
const cartOf = (all: [product: number, quantity: number, unit?: number][], its = shop) => all.reduce((cart, [id, n, unit = 1]) => ok(addProduct(cart, its, id, unit, n)), frozen(newCart('bill-1', its)))
const total = (cart: Cart, its = shop) => checkCart(cart, its).checked.priced?.totalSatang
/** Also a discount that only the owner sees later. */
const gates = (cart: Cart, its = shop) => openOf(checkCart(cart, its)).map((s) => `${s.gate} ${s.because}`)

test('POS-02/S40 every action gives a new cart with its amount, lots and gates', () => {
  let cart = cartOf([[1, 2], [2, 1]])
  const step = (d: Did, satang: number | null, lots: unknown) => {
    cart = ok(d)
    const { checked, mayPay } = checkCart(cart, shop)
    expect([checked.priced?.totalSatang, checked.taken?.lines?.map((l) => l.map((t) => [t.lotId, t.quantity])), mayPay]).toEqual([satang, lots, true])
  }
  step(setQuantity(cart, shop, 1, 3), 40_000, [[[11, 3]], [[21, 1]]])
  step(setQuantity(cart, shop, 1, 1), 20_000, [[[11, 1]], [[21, 1]]])
  step(setUnit(cart, shop, 1, 2), 100_000, [[[11, 10]], [[21, 1]]])
  step(setPrice(cart, shop, 1, { price: 80_000 }), 90_000, [[[11, 10]], [[21, 1]]])
  step(pickLots(cart, shop, 1, [{ lotId: 12, quantity: 10 }]), 90_000, [[[12, 10]], [[21, 1]]])
  step(setBillDiscount(cart, shop, { share: 1_000 }), 81_000, [[[12, 10]], [[21, 1]]])
  step(removeLine(cart, shop, 1), 9_000, [[[21, 1]]])
  expect(checkCart(ok(removeLine(cart, shop, 2)), shop).mayPay).toBe(false)
})

test('POS-02/S41 the same again goes on its line, unless a price, a lot or a box is there', () => {
  expect(cartOf([[1, 1], [1, 2], [1, 1, 2]]).lines.map((l) => [l.unitId, l.quantity])).toEqual([[1, 3], [2, 1]])
  const one = cartOf([[1, 1]])
  for (const d of [setPrice(one, shop, 1, { price: 9_000 }), setPrice(one, shop, 1, { share: 100 }), pickLots(one, shop, 1, [{ lotId: 12, quantity: 1 }]), setBoxDay(one, shop, 1, '2027-01-01')]) {
    const again = ok(addProduct(ok(addProduct(ok(d), shop, 1, 1)), shop, 1, 1, 4))
    expect(again.lines.map((l) => l.quantity)).toEqual([1, 5])
    expect(again.lines[0]).toEqual(d.cart.lines[0])
  }
  // Another line at the full price makes no room for a discount.
  const helped = ok(addProduct(ok(setPrice(cartOf([[1, 1]], helps), helps, 1, { price: 9_999 })), helps, 1, 1, 100))
  expect(gates(helped, helps)).toEqual(['15 over_ceiling', '15 bill_over_ceiling'])
})

const two = cartOf([[1, 2]])
test.each<[string, Did, string]>([
  ...[0, -1, 1.5, NaN, Infinity, 10_000, '3'].flatMap((n): [string, Did, string][] => [[`${n} more`, addProduct(two, shop, 1, 1, n as number), 'quantity_wrong'], [`${n}`, setQuantity(two, shop, 1, n as number), 'quantity_wrong']]),
  ['too many together', addProduct(two, shop, 1, 1, 9_998), 'quantity_wrong'],
  ...[{ price: 0 }, { price: -1 }, { price: 1.5 }, { share: 10_000 }, { share: 0 }, { off: 20_000 }, { off: 30_000 }, { off: 0 }, { price: 1, off: 1 }, {}].map((how): [string, Did, string] => [JSON.stringify(how), setPrice(two, shop, 1, how as LineDiscount), 'discount_wrong']),
  ...[{ satang: -1 }, { satang: 0.5 }, { share: 10_001 }].map((how): [string, Did, string] => [`bill ${JSON.stringify(how)}`, setBillDiscount(two, shop, how), 'discount_wrong']),
  ...[[], [[11, 1]], [[11, 3]], [[11, 1], [11, 1]], [[11, 2.5], [12, -0.5]]].map((all): [string, Did, string] => [`lots ${JSON.stringify(all)}`, pickLots(two, shop, 1, all.map(([lotId, quantity]) => ({ lotId: lotId!, quantity: quantity! }))), 'lots_wrong']),
  ['no product', addProduct(two, shop, 9, 1), 'not_here'], ['no unit', addProduct(two, shop, 1, 9), 'not_here'], ['no other unit', setUnit(two, shop, 1, 9), 'not_here'], ['no line', removeLine(two, shop, 9), 'no_such_line'],
])('POS-02/S42 %s is refused', (_, { cart, refused, cleared }, why) => {
  expect([cart, refused, cleared]).toEqual([two, why, []])
})
test('POS-02/S42 no price is no amount', () => {
  const its = around({ goods: [thing(4, {}, [])] })
  const cart = cartOf([[4, 1]], its)
  expect([total(cart, its), checkCart(cart, its).mayPay]).toEqual([null, false])
})

test.each<[LineDiscount, number, number]>([[{ share: 1_000 }, 1, 9_000], [{ share: 333 }, 1, 9_667], [{ off: 1_000 }, 3, 23_001], [{ share: 1_000 }, 3, 21_600]])('POS-02/S43 %j off %i costs %i', (how, n, satang) => {
  expect(total(ok(setPrice(cartOf([[2, n]]), shop, 1, how)))).toBe(satang)
})
test('POS-02/S43 a share follows the price of the new quantity', () => {
  expect(total(ok(setQuantity(ok(setPrice(cartOf([[2, 1]]), shop, 1, { share: 1_000 })), shop, 1, 3)))).toBe(21_600)
})

const told = ({ cleared, cart }: Did) => [cleared.map((c) => `${c.key} ${c.what}`), cart.lines.map((l) => [l.given?.how, l.picked, l.newLotExpiresOn])[0], cart.discount?.how]
test('POS-02/S44 what was chosen for another unit or quantity goes, and is told', () => {
  const full = (how: LineDiscount, discount: { satang: number } | { share: number }) =>
    [(c: Cart) => setPrice(c, shop, 1, how), (c: Cart) => pickLots(c, shop, 1, [{ lotId: 12, quantity: 2 }]), (c: Cart) => setBoxDay(c, shop, 1, '2027-01-01'), (c: Cart) => setBillDiscount(c, shop, discount)].reduce((c, act) => ok(act(c)), cartOf([[1, 2], [2, 1]]))
  const [set, off] = [full({ price: 9_000 }, { satang: 500 }), full({ off: 100 }, { share: 100 })]
  expect(told(setUnit(set, shop, 1, 2))).toEqual([['1 given', '1 picked', '1 newLotExpiresOn', 'null discount'], [undefined, null, null], undefined])
  expect(told(setQuantity(set, shop, 1, 3))).toEqual([['1 picked', '1 newLotExpiresOn'], [{ price: 9_000 }, null, null], { satang: 500 }])
  expect(told(setQuantity(set, shop, 1, 1))).toEqual([['1 picked', 'null discount'], [{ price: 9_000 }, null, '2027-01-01'], undefined])
  expect(told(setQuantity(off, shop, 1, 3))).toEqual([['1 picked', '1 given', '1 newLotExpiresOn'], [undefined, null, null], { share: 100 }])
  expect([told(removeLine(set, shop, 2))[0], told(removeLine(off, shop, 2))[0]]).toEqual([['null discount'], []])
  expect(setUnit(set, shop, 1, 2).cleared[0]).toEqual({ key: 1, what: 'given', was: { how: { price: 9_000 }, by: 2, okBy: 2 } })
})

test.each([{ share: 1_000 }, { satang: 500 }])('POS-02/S96 no %j is left when the last product goes, and it is told', (how) => {
  const cart = ok(setBillDiscount(cartOf([[1, 1], [2, 1]]), shop, how))
  const last = removeLine(ok(setBillDiscount(ok(removeLine(cart, shop, 1)), shop, how)), shop, 2)
  expect([last.cart.lines, last.cart.discount, last.cleared]).toEqual([[], null, [{ key: null, what: 'discount', was: { how, by: 2, okBy: 2 } }]])
  expect(total(ok(addProduct(last.cart, shop, 1, 1)))).toBe(10_000)
})

test('POS-02/S44 a line that becomes the same as another one goes on it, and is told', () => {
  const cart = cartOf([[2, 2], [2, 1, 2], [1, 1]])
  const one = setUnit(ok(setPrice(cart, shop, 2, { price: 5 })), shop, 2, 1)
  expect([one.into, one.cleared.map((c) => c.what), one.cart.lines.map((l) => [l.key, l.quantity]), total(ok(one))]).toEqual([1, ['given'], [[1, 3], [3, 1]], 34_000])
  for (const d of [setPrice(cart, shop, 1, { price: 5 }), pickLots(cart, shop, 1, [{ lotId: 21, quantity: 2 }]), setBoxDay(cart, shop, 1, '2027-01-01')]) expect(setUnit(ok(d), shop, 2, 1)).toMatchObject({ into: null, cart: { lines: [{ quantity: 2 }, { quantity: 1 }, {}] } })
  expect(setUnit(ok(setQuantity(cart, shop, 2, 9_998)), shop, 2, 1).refused).toBe('quantity_wrong')
})

const renamed = (more: object) => ({ ...thing(1), units: [{ ...thing(1).units[0]!, ...more }] })
test.each<[string, Shop, object[]]>([
  ['a price', { goods: [thing(1, {}, [price(12_000)])] }, [{ what: 'price', key: 1, from: { totalSatang: 20_000 }, to: { totalSatang: 24_000 } }]],
  ['no price any more', { goods: [thing(1, {}, [])] }, [{ what: 'price', from: { totalSatang: 20_000 }, to: { totalSatang: null } }]],
  ['suspended', { goods: [thing(1, { isForSale: false })] }, [{ what: 'product', field: 'isForSale', from: true, to: false }]],
  ['a kind', { goods: [thing(1, { kind: null })] }, [{ what: 'product', field: 'kind', from: 'household', to: null }]],
  ['a class', { goods: [thing(1, { legalClass: 'dangerous' })] }, [{ what: 'product', field: 'legalClass', from: null, to: 'dangerous' }]],
  ['a topic', { drugBillDiscount: true }, [{ what: 'product', field: 'drugBillDiscount', from: false, to: true }]],
  ['the name of a unit', { goods: [renamed({ name: 'ห่อ' })] }, [{ what: 'unit', field: 'name', from: 'ชิ้น', to: 'ห่อ' }]],
  ['the size of a unit', { goods: [renamed({ factor: 2 })] }, [{ what: 'unit', field: 'factor', from: 1, to: 2 }]],
  ['not enough any more', { lots: [lot(11, 1, { sellable: 1 })] }, [{ what: 'lots', from: { lines: [[{ lotId: 11 }]] }, to: { short: [{ lotId: null, missing: 1 }] } }]],
  ['expired', { lots: [lot(11, 1, { expiresOn: '2026-06-14' })] }, [{ what: 'lots', to: { short: [{ missing: 2, expired: 100 }] } }]],
  ['a lot without a day', { lots: [lot(12, 1, { expiresOn: null })] }, [{ what: 'lots', from: { lines: [[{ lotId: 11, expiresOn: '2027-01-31' }]] }, to: { lines: [[{ lotId: 12, expiresOn: null }]] } }]],
])('POS-02/S45 %s changed', (_, now, changes) => {
  const its = around(now)
  for (const cart of [cartOf([[1, 2]]), ok(addProduct(cartOf([[1, 1]]), its, 1, 1))]) {
    const seen = checkCart(cart, its)
    expect(seen.changes).toMatchObject(changes)
    expect([seen.changes.length, seen.mayPay]).toEqual([changes.length, false])
    expect(checkCart(ok(acceptChanges(cart, its, seen.changes)), its).changes).toEqual([])
    expect(acceptChanges(cart, around({ ...now, goods: [thing(1, {}, [price(15_000)])] }), seen.changes)).toMatchObject({ cart, refused: 'changed_again' })
  }
})
const counted = { dosageForm: null, baseUnit: 'ชิ้น', bottleMl: null }
/** As it comes back from the disk. thing() has none of the later fields, as a cart of an older page. */
const fromDisk = (cart: Cart) => { const read = readCart(JSON.parse(JSON.stringify(cart))); expect(read.wrong).toBeNull(); return frozen(read.cart!) }
test('POS-07/S23 a cart of an older page has no change by what it did not keep, and any real one is told', () => {
  const now = around({ goods: [thing(1, counted)] })
  const old = fromDisk(cartOf([[1, 2]]))
  const first = checkCart(old, now)
  expect([first.changes, first.mayPay, 'baseUnit' in old.seen[0]!.product]).toEqual([[], true, false])
  expect(checkCart(old, around({ goods: [thing(1, { ...counted, kind: 'food' })] })).changes).toMatchObject([{ what: 'product', field: 'kind', to: 'food' }])
  // From then on it is known, also when the next thing is an action and no check.
  const other = around({ goods: [thing(1, { ...counted, dosageForm: 'tablet' })] })
  for (const cart of [fromDisk(first.cart), fromDisk(ok(setQuantity(old, now, 1, 3)))]) {
    expect(checkCart(cart, now).changes).toEqual([])
    expect(checkCart(cart, other).changes).toMatchObject([{ what: 'product', field: 'dosageForm', from: null, to: 'tablet' }])
  }
})
test('POS-07/S23 another name of the smallest unit is told once', () => {
  const its = around({ goods: [thing(1, counted)] })
  const now = around({ goods: [{ ...thing(1, { ...counted, baseUnit: 'ห่อ' }), units: [{ ...thing(1).units[0]!, name: 'ห่อ' }, thing(1).units[1]!] }] })
  const changes = (unit: number) => checkCart(cartOf([[1, 1, unit]], its), now).changes
  expect(changes(1)).toEqual([{ what: 'unit', productId: 1, unitId: 1, field: 'name', from: 'ชิ้น', to: 'ห่อ' }])
  expect(changes(2)).toEqual([{ what: 'product', productId: 1, field: 'baseUnit', from: 'ชิ้น', to: 'ห่อ' }])
})
test('POS-07/S23 a cart of an older page gets no way past the limit of a quantity', () => {
  const dextromethorphan = { id: 221, nameEn: 'Dextromethorphan', isGroup: false }
  const drugs = { ingredient: (id: number) => (id === 221 ? dextromethorphan : null), ofTopic: () => ({ warnings: [], gaps: [] }), inProduct: () => ({ known: 'complete', ingredients: [dextromethorphan], isConfirmed: true }) } as unknown as NonNullable<Around['drugs']>
  const drug = { kind: 'drug', legalClass: 'dangerous', hasIngredient: true } as const
  const old = fromDisk(cartOf([[1, 21]], around({ goods: [thing(1, drug)], drugs })))
  const of26 = (its: Around) => gates(old, its).filter((g) => g.startsWith('26'))
  expect(of26(around({ goods: [thing(1, { ...drug, dosageForm: 'tablet', baseUnit: 'เม็ด', bottleMl: null })], drugs }))).toEqual(['26 over_limit'])
  expect(of26({ ...around({ drugs }), products: new Map() })).toEqual(['26 limit_form_unknown'])
})
test('POS-02/S45 lots that the program chose may change without asking, and those that somebody picked may not', () => {
  const [few, all] = [around({ lots: [lot(11, 1, { sellable: 1 }), lot(12, 1)] }), around({ lots: [lot(11, 1, { sellable: 0 }), lot(12, 1)] })]
  for (const [its, lots] of [[few, [11, 12]], [all, [12]]] as const) {
    const { changes, mayPay, checked } = checkCart(two, its)
    expect([changes, mayPay, checked.taken?.lines?.[0]?.map((l) => l.lotId)]).toEqual([[], true, lots])
  }
  const none = around({ lots: [] })
  for (const its of [shop, around({ lots: [lot(11, 1, { sellable: 1 })] })]) expect(checkCart(cartOf([[1, 2]], none), its).changes).toEqual([]) // it was short before
  // There was too little, then enough, and now too little again. An action keeps what was enough, and so does whoever keeps the checked cart.
  for (const cart of [ok(setQuantity(cartOf([[1, 1]], none), shop, 1, 2)), checkCart(cartOf([[1, 2]], none), shop).cart]) expect(checkCart(cart, none)).toMatchObject({ changes: [{ what: 'lots' }], mayPay: false })
  expect([checkCart(two, shop).cart, checkCart(two, none).cart]).toEqual([two, two])
  const picked = ok(pickLots(two, shop, 1, [{ lotId: 11, quantity: 2 }]))
  for (const its of [few, all, around({ lots: [lot(12, 1)] }), around({ lots: [lot(11, 1, { sellable: 0, quarantined: 100 }), lot(12, 1)] })]) {
    expect(checkCart(picked, its)).toMatchObject({ changes: [{ what: 'lots', to: { short: [{ lotId: 11 }] } }], mayPay: false })
  }
})
test('POS-02/S45 a price that begins, what is gone, and what is no change of the data', () => {
  const its = around({ goods: [thing(1, {}, [price(10_000), price(12_000, { startsAt: 5_000 })])] })
  const later = { ...its, at: 5_000 }
  const cart = cartOf([[1, 1], [2, 1]], its)
  const { changes, mayPay } = checkCart(cart, later)
  expect([changes.map((c) => c.what), mayPay, checkCart(ok(acceptChanges(cart, later, changes)), later).mayPay]).toEqual([['price'], false, true])

  for (const products of [new Map([[2, thing(2)]]), new Map([[1, { ...thing(1), units: [] }], [2, thing(2, {}, [price(10_000)])]])]) {
    const gone = checkCart(two, { ...shop, products })
    expect([gone.changes, gone.mayPay]).toEqual([[{ what: 'gone', productId: 1, unitId: 1 }], false])
    expect(gates(ok(acceptChanges(two, { ...shop, products }, gone.changes)), { ...shop, products })).toContain('null not_for_sale')
  }
  const dearer = around({ goods: [thing(1, {}, [price(12_000)])] })
  expect(checkCart(ok(addProduct(cartOf([[1, 1]]), dearer, 1, 2)), dearer).changes).toMatchObject([{ what: 'price', key: 1 }])
  const other = around({ goods: [thing(3, { isForSale: false })], lots: [lot(11, 1, { sellable: 90 }), lot(21, 2)] })
  expect(checkCart(ok(setQuantity(cartOf([[1, 1], [2, 1]]), shop, 2, 3)), other).changes).toEqual([])
})

test('POS-02/S46 whoever may not see costs learns nothing of them', () => {
  const withCost = (cost: ProductForSale['cost'], who = helper) => around({ goods: [{ ...thing(1), cost }], ...who })
  const all = [null, { satang: 1, baseUnits: 1 }, { satang: 9_999_999, baseUnits: 1 }].map((cost) => {
    const cart = cartOf([[1, 2]], withCost(cost))
    // Also in data that has more than it says, and when it changed since.
    return JSON.stringify([cart, checkCart(cart, withCost(cost)), checkCart(sellAs(two, helps), withCost(cost)), checkCart(cart, withCost(cost, { person: { ...helper.person, id: 2, seesCost: true } }))])
  })
  expect(new Set(all).size).toBe(1)
  const wide = around({ ...helper, goods: [{ ...thing(1), product: { ...thing(1).product, secret: 7 } as never, units: thing(1).units.map((u) => ({ ...u, secret: 7, prices: [{ ...price(10_000), secret: 7 }] })) }], lots: [{ ...lot(11, 1, { sellable: -1 }), secret: 7 } as never] })
  expect(JSON.stringify([cartOf([[1, 2]], wide), checkCart(two, wide), checkCart(cartOf([[1, 2]], wide), wide)])).not.toContain('secret')
})
test('POS-02/S46 cost and profit for who may see them, by the rights of who sells', () => {
  const cart = ok(setBillDiscount(cartOf([[1, 2], [2, 1, 2]]), shop, { share: 5_000 }))
  const its = around({ goods: [{ ...thing(1), cost: { satang: 10_001, baseUnits: 2 } }, { ...thing(2), cost: null }] })
  expect(checkCart(cart, its).costs).toEqual([{ costSatang: 10_001, profitSatang: -1 }, { costSatang: null, profitSatang: null }])
  expect(checkCart(cart, its).checked.findings.filter((f) => f.gate === 14).map((f) => f.because)).toEqual(['below_cost', 'cost_unknown'])
  expect(checkCart(cartOf([[1, 1, 2]]), around({ goods: [{ ...thing(1), cost: { satang: 21_001, baseUnits: 3 } }] })).costs).toEqual([{ costSatang: 70_004, profitSatang: 19_996 }])
  const others = checkCart(sellAs(cart, helps), its) // the rights of 2 for a bill of 1
  expect([others.costs, others.isSeller, others.mayPay, others.listed.map((s) => s.because)]).toEqual([null, false, false, ['over_ceiling', 'bill_over_ceiling']])
  expect(checkCart(sellAs(cart, helps), helps).costs).toBeNull()
  const [mine, dearer] = [cartOf([[1, 1]], helps), around({ goods: [thing(1, {}, [price(12_000)])] })]
  expect(checkCart(mine, helps).mayPay).toBe(true)
  expect(checkCart(mine, shop)).toMatchObject({ stops: [], changes: [], mayPay: false })
  expect(acceptChanges(mine, dearer, checkCart(mine, dearer).changes)).toMatchObject({ cart: mine, refused: 'not_the_seller' })
})

// The server says the same of each of these cases (TestCostOfALine in internal/modules/sale/check_test.go).
test.each(file.cases)('POS-02/S187 $name', ({ taken, total: paid, off, cost, below }) => {
  const lots = taken.map(([, quantity], lotId) => ({ lotId, quantity: Number(quantity) }))
  const { costSatang, profitSatang } = marginOf(costOfLots(lots, new Map(taken.map(([each], lotId) => [lotId, `${each}`]))), paid - off)
  expect([costSatang, Math.max(0, -profitSatang!)]).toEqual([cost, below])
})

test('POS-02/S47 a discount of somebody else is seen before payment, and a higher price needs the right', () => {
  const given = ok(setBillDiscount(ok(setPrice(cartOf([[1, 1]], helps), helps, 1, { price: 5_000 })), helps, { satang: 100 }))
  const owned = sellAs(given, shop)
  const { changes, mayPay } = checkCart(owned, shop)
  expect([changes, mayPay]).toEqual([[{ what: 'given', key: 1, by: 1 }, { what: 'given', key: null, by: 1 }], false])
  const taken = checkCart(ok(acceptChanges(owned, shop, changes)), shop)
  expect([taken.mayPay, taken.bill]).toMatchObject([true, { sellerId: 2, discountBy: 1, lines: [{ givenBy: 1 }] }])

  expect([setPrice(owned, shop, 1, null), setBillDiscount(owned, shop, null)].map((d) => checkCart(ok(d), shop).checked.priced?.totalSatang)).toEqual([9_900, 5_000])
  // The other one is already at the device, and the bill is not that one's yet.
  const [mine, by] = [ok(setPrice(cartOf([[1, 1]]), shop, 1, { share: 5 })), { how: { price: 5_000 }, by: 1, okBy: 1 }]
  for (const d of [
    ...[{ price: 20_000 }, { price: 5_000 }, { share: 5_000 }, { off: 5 }, null].map((how) => setPrice(mine, helps, 1, how)), setBillDiscount(mine, helps, { satang: 5 }), setBillDiscount(mine, helps, { share: 5 }), setBillDiscount(mine, helps, null),
    addProduct(mine, helps, 1, 1), setQuantity(mine, helps, 1, 2), setUnit(mine, helps, 1, 2), removeLine(mine, helps, 1), pickLots(mine, helps, 1, null), setBoxDay(mine, helps, 1, null),
  ]) expect(d).toEqual({ cart: mine, cleared: [], into: null, refused: 'not_the_seller' })
  expect(ok(setPrice(sellAs(mine, helps), helps, 1, { price: 5_000 })).lines[0]!.given).toEqual(by)

  const raised = ok(setPrice(cartOf([[1, 1]], helps), helps, 1, { price: 11_000 }))
  expect(checkCart(raised, helps)).toMatchObject({ stops: [], raised: [1], mayPay: false })
  const over = sellAs(raised, shop)
  expect(checkCart(ok(acceptChanges(over, shop, checkCart(over, shop).changes)), shop)).toMatchObject({ raised: [], mayPay: true })
})

test('POS-02/S48 an approval of a discount holds for the prices as they were', () => {
  const its = { ...helps, blocksOverCeiling: true }
  const cart = ok(setBoxDay(ok(setPrice(cartOf([[1, 2], [2, 1]], helps), its, 1, { price: 9_000 })), its, 2, '2027-02-01'))
  const sachet = thing(4).units.map((u) => ({ ...u, factor: 1, prices: [price(10_000)] }))
  const alike = around({ goods: [{ ...thing(4), units: sachet }] })
  expect(new Set([1, 2].map((unit) => checkCart(cartOf([[4, 1, unit]], alike), alike).checked.seal!.whole)).size).toBe(2)
  const approvals = [{ seal: checkCart(cart, its).checked.seal!, staffId: 2, gates: [15] }]
  expect([gates(cart, its), checkCart(cart, its, approvals).mayPay]).toEqual([['15 over_ceiling', '15 bill_over_ceiling'], true])
  expect(checkCart(cart, { ...its, lots: [...its.lots, lot(91, 9), lot(92, 9, { sellable: -1 })] }, approvals).mayPay).toBe(true)
  // Another till sold some of the lot, and then all of it, and the price is the same.
  const [some, none] = [60, 0].map((sellable) => checkCart(cart, { ...its, lots: [lot(11, 1, { sellable }), lot(12, 1), lot(21, 2)] }, approvals))
  expect([some, none].map((now) => [now!.changes, now!.stops])).toEqual([[[], []], [[], []]])
  const changed = [
    setQuantity(cart, its, 1, 3), setUnit(cart, its, 2, 2), removeLine(cart, its, 2), addProduct(cart, its, 1, 1), setPrice(cart, its, 1, { price: 8_999 }), setPrice(cart, its, 2, { share: 1 }), setBillDiscount(cart, its, { satang: 1 }),
  ].map(ok).concat({ ...cart, lines: cart.lines.map((l) => ({ ...l, given: l.given && { ...l.given, by: 3 } })) })
  for (const now of changed) expect(checkCart(now, its, approvals).stops.map((s) => s.gate)).toContain(15)
  const same = [pickLots(cart, its, 1, [{ lotId: 12, quantity: 2 }]), setBoxDay(cart, its, 2, '2027-02-02'), setBoxDay(cart, its, 2, null)].map(ok).concat(sellAs(cart, shop))
  for (const now of same) expect(checkCart(now, its, approvals).stops.map((s) => s.gate)).not.toContain(15)
})

test.each([
  [lot(12, 1, { quarantined: 1 }), '11 picked_lot_held'], [lot(12, 1, { expiresOn: '2026-06-14' }), '12 picked_lot_expired'], [lot(12, 2), '12 picked_lot_of_another_product'],
])('POS-02/S49 a lot that may not be sold: %j', (bad, why) => {
  const its = around({ lots: [lot(11, 1), { ...bad, sellable: 1 }] })
  const cart = ok(setBoxDay(ok(pickLots(cartOf([[1, 2]], its), its, 1, [{ lotId: 12, quantity: 2 }])), its, 1, '2027-01-01'))
  const { checked } = checkCart(cart, its)
  expect(checkCart(cart, its, [{ seal: checked.seal!, staffId: 2, gates: [11, 12] }])).toMatchObject({ stops: [{ gate: Number(why.slice(0, 2)), because: why.slice(3) }], mayPay: false })
})

test('POS-02/S50 what there is none of can be sold, and lots with wrong data are shown', () => {
  const none = around({ lots: [] })
  const { checked, mayPay, wrongLots } = checkCart(cartOf([[1, 2]], none), none)
  expect([checked.outcome, checked.taken, mayPay, wrongLots]).toMatchObject(['warning', { short: [{ line: 0, missing: 2 }] }, true, []])
  const [ofIt, ofNobody, ofOther] = [lot(13, 1, { expiresOn: '2570-01-01' }), lot(14, null as never), lot(22, 2, { sellable: -1 })]
  const its = around({ goods: [thing(1, { hasIngredient: null })], lots: [ofIt, ofNobody, ofOther, lot(21, 2)] })
  const cart = cartOf([[1, 2], [2, 1]], its)
  expect(checkCart(cart, its)).toMatchObject({ stops: [{ because: 'short_some_lot_wrong' }], wrongLots: [ofIt, ofNobody] })
  expect(checkCart(ok(setBoxDay(cart, its, 1, '2027-01-01')), its)).toMatchObject({ stops: [], wrongLots: [ofIt, ofNobody], mayPay: true })
  expect(checkCart(cartOf([[2, 1]], its), its).wrongLots).toEqual([])
  // POS-02/S102: of what surely has no ingredient it only warns, and the day stays unknown.
  const plain = checkCart(cart, around({ lots: its.lots }))
  expect([plain.stops, plain.checked.findings.map((f) => `${f.outcome} ${f.because}`), plain.bill.lines[0]!.newLotExpiresOn]).toEqual([[], ['warning short_some_lot_wrong'], null])
})

test('POS-02/S68 the price by quantity goes by all lines of the product and unit, on the row and in the bill', () => {
  const rows = (cart: Cart, its = shop) => checkCart(cart, its).checked.priced!.lines.map((l) => l.totalSatang)
  // 2 is 100 baht, and 80 from 3 on. A lot is on the first line, so the same again goes on another one.
  const split = ok(addProduct(ok(pickLots(cartOf([[2, 2]]), shop, 1, [{ lotId: 21, quantity: 2 }])), shop, 2, 1))
  expect([rows(split), total(split)]).toEqual([[16_000, 8_000], 24_000])
  for (const [how, first] of [[{ share: 1_000 }, 14_400], [{ off: 1_000 }, 15_000], [{ price: 7_000 }, 14_000]] as [LineDiscount, number][]) expect(rows(ok(setPrice(split, shop, 1, how))), JSON.stringify(how)).toEqual([first, 8_000])
  expect([setPrice(split, shop, 1, { off: 16_000 }).refused, setPrice(split, shop, 1, { off: 15_998 }).refused]).toEqual(['discount_wrong', null])

  // Without the other line the price is another one, which is no change of the shop. What was approved was another amount.
  const lone = ok(removeLine(split, shop, 2))
  for (const [cart, satang] of [[lone, 20_000], [ok(addProduct(lone, shop, 2, 1)), 24_000], [ok(addProduct(lone, shop, 2, 2)), 110_000], [ok(setUnit(split, shop, 2, 2)), 110_000]] as const) expect(checkCart(cart, shop)).toMatchObject({ changes: [], mayPay: true, checked: { priced: { totalSatang: satang } } })
  expect(rows(ok(setPrice(ok(setPrice(split, shop, 2, { share: 1_000 })), shop, 2, null)))).toEqual([16_000, 8_000])
  const less = ok(setPrice(sellAs(split, helps), helps, 1, { share: 100 }))
  const more = ok(setQuantity(less, helps, 2, 2))
  expect(checkCart(less, helps).checked.seal!.money).not.toBe(checkCart(more, helps).checked.seal!.money)
  expect(gates(more, helps)).toContain('15 over_ceiling')
  expect(checkCart(more, helps, [{ seal: checkCart(less, helps).checked.seal!, staffId: 2, gates: [15] }]).listed).not.toEqual([])

  // The shop does change it: both lines say so, with what they cost now.
  const dearer = around({ goods: [thing(2, {}, [price(10_000), price(9_000, { minQty: 3 })])] })
  expect(checkCart(split, dearer).changes).toMatchObject([{ what: 'price', key: 1, from: { totalSatang: 16_000 }, to: { totalSatang: 18_000 } }, { what: 'price', key: 2, from: { totalSatang: 8_000 }, to: { totalSatang: 9_000 } }])
})
test('POS-02/S68 an amount off that is more than the line costs now sells nothing for free', () => {
  const lone = ok(setPrice(cartOf([[2, 2]]), shop, 1, { off: 17_000 }))
  expect(checkCart(lone, shop)).toMatchObject({ mayPay: true, checked: { priced: { totalSatang: 3_000 } } })
  const both = ok(addProduct(lone, shop, 2, 1)) // now it costs 16000
  expect([total(both), checkCart(both, shop).mayPay, checkCart(both, shop).changes, gates(both)]).toEqual([null, false, [], ['15 no_total']])
  expect(total(ok(removeLine(both, shop, 2)))).toBe(3_000)
  expect(total(ok(setPrice(both, shop, 1, null)))).toBe(24_000)
})

test('POS-02/S51 wrong data of the device stops the sale, and neither the program nor the bill is lost', () => {
  const late = { ...shop, lots: null as never }
  const early = ok(addProduct(newCart('bill-2', shop), late, 1, 1))
  expect([readCart(early).wrong, checkCart(early, late).mayPay, checkCart(early, shop).mayPay]).toEqual([null, false, true])
  for (const units of [null, [null], [{ ...thing(1).units[0]!, prices: null }], [{ ...thing(1).units[0]!, prices: [null] }]]) {
    const its = around({ goods: [{ ...thing(1), units: units as never }] })
    const { changes, mayPay } = checkCart(two, its)
    expect([mayPay, readCart(acceptChanges(two, its, changes).cart).wrong], JSON.stringify(units)).toEqual([false, null])
  }
})
test('POS-02/S51 a cart that was kept is the same, and one that is wrong is given back', () => {
  const cart = ok(setBillDiscount(ok(pickLots(ok(setPrice(cartOf([[1, 2], [2, 1]]), shop, 2, { off: 5 })), shop, 1, [{ lotId: 12, quantity: 2 }])), shop, { share: 5 }))
  const read = readCart(JSON.parse(JSON.stringify(cart)))
  expect(read).toEqual({ cart, wrong: null })
  expect(checkCart(read.cart!, shop)).toEqual(checkCart(cart, shop))
  const [one, ...rest] = cart.lines
  const line = (more: object) => ({ ...cart, lines: [{ ...one, ...more }, ...rest] })
  for (const [kept, wrong] of [
    [null, ''], [[], ''], ['{}', ''], [{ ...cart, version: 2, more: 1 }, '.version'], [{ ...cart, more: 1 }, '.more'], [{ ...cart, lines: undefined }, '.lines'], [line({ quantity: 0 }), '.lines.0.quantity'], [line({ quantity: 1.5 }), '.lines.0.quantity'],
    [line({ given: { how: { price: 0 }, by: 1, okBy: 1 } }), '.lines.0.given.how'], [line({ given: { how: { price: 5 }, okBy: 1 } }), '.lines.0.given.by'], [line({ picked: [{ lotId: 1 }] }), '.lines.0.picked.0.quantity'],
    [line({ key: 2 }), '.lines'], [line({ key: 9 }), '.nextKey'], [{ ...cart, seen: [] }, '.seen'], [{ ...cart, seen: [...cart.seen, { ...cart.seen[0], productId: 9 }] }, '.seen'], [{ ...cart, seen: [{ ...cart.seen[0], product: { ...cart.seen[0]!.product, cost: 1 } }, cart.seen[1]] }, '.seen.0.product.cost'], [line({ unitId: 7 }), '.seen'], [{ ...cart, discount: { how: { satang: -5 }, by: 1, okBy: 1 } }, '.discount.how'],
  ] as const) expect(readCart(kept), wrong).toEqual({ cart: null, wrong, kept })
})

// Nobody knows whether 5 and 6 have an ingredient, and all of them that there is has expired.
const past = (id: number, productId: number, more: Partial<LotInShop> = {}) => lot(id, productId, { expiresOn: '2026-01-31', ...more })
const expired = [past(51, 5), past(61, 6), lot(11, 1)]
const looks = (more: Shop = {}) => around({ goods: [5, 6].map((id) => thing(id, { hasIngredient: null })), lots: expired, ...more })
const says = (cart: Cart, its = looks()) => ok(sayInDate(cart, its, checkCart(cart, its).inHand))
const asked = (cart: Cart, its = looks()) => { const { inHand, mayPay, mayPayInDate } = checkCart(cart, its); return [inHand.map((i) => `${i.productId}:${i.quantity}`).join(' '), mayPay, mayPayInDate] }

test('POS-02/S119 POS-02/S120 one press is for all goods of the bill that need it, in the base unit, and the day stays unknown', () => {
  const cart = cartOf([[5, 1], [5, 1, 2], [6, 3], [1, 1]], looks())
  expect(asked(cart)).toEqual(['5:11 6:3', false, true])
  const said = says(cart)
  expect([asked(said), said.lines.map((l) => l.newLotExpiresOn)]).toEqual([['', true, false], [null, null, null, null]])
  // Something else stops the bill too. Then it still asks, and does not pay.
  const onCredit = looks({ isOnCredit: true })
  expect([asked(cart, onCredit), gates(says(cart, onCredit), onCredit).some((g) => g.startsWith('12'))]).toEqual([['5:11 6:3', false, false], false])
  expect(asked(cart, looks({ goods: [thing(5, { hasIngredient: null }, [price(20_000)]), thing(6, { hasIngredient: null })] })), 'a price that changed').toEqual(['5:11 6:3', false, false])
  // One that needs it later keeps what was said of the other.
  const one = says(cartOf([[5, 2]], looks()))
  const both = ok(addProduct(one, looks(), 6, 1))
  expect([asked(both), asked(says(both))]).toEqual([['6:1', false, true], ['', true, false]])
  expect(sayInDate(cart, looks(helper), []).refused).toBe('not_the_seller')
  expect(asked(cart, looks(helper))).toEqual(['', false, false])
})
test('POS-02/S121 a product with a lot that is held and has no known number is not asked, and the others are', () => {
  for (const held of [past(62, 6, { sellable: 0, quarantined: 2 }), lot(62, 6, { sellable: 0, toDestroy: 1 })]) {
    const its = looks({ lots: [...expired, held] })
    const cart = cartOf([[6, 3], [5, 1]], its)
    expect([asked(cart, its), gates(says(cart, its), its)]).toEqual([['5:1', false, false], ['12 short_some_expired', '12 short_some_held']])
    // Held only after it was said.
    const said = says(cartOf([[6, 3], [5, 1]], looks()))
    expect([asked(said), asked(said, its)]).toEqual([['', true, false], ['', false, false]])
  }
})
test('POS-02/S178 POS-02/S179 a held lot of a known number may be said, and no number gets into the cart, the bill or what an older page kept', () => {
  const lots = [...expired, past(62, 6, { sellable: 0, quarantined: 2 }), past(63, 6, { sellable: 0, toDestroy: 1 })]
  const knows = (...known: number[]) => looks({ lots: lots.map((l) => ({ ...l, lotNo: `BOX-00${l.id}` })), lotNos: new Map(known.map((id) => [id, `BOX-00${id}`])) })
  const cart = cartOf([[6, 3], [5, 1]], knows(51, 62))
  expect([asked(cart, knows(51, 62)), checkCart(cart, knows(51, 62)).heldLots]).toEqual([['5:1', false, false], []])
  const all = knows(62, 63)
  expect([asked(cart, all), checkCart(cart, all).heldLots.map(({ productId, lotNo }) => [productId, lotNo])]).toEqual([['6:3 5:1', false, true], [[6, 'BOX-0062'], [6, 'BOX-0063']]])
  const said = says(cart, all)
  // Somebody corrected a number since, or took it out: what was compared is not what there is.
  const other = (no?: string) => ({ ...all, lotNos: new Map([[62, 'BOX-0062'], ...(no ? [[63, no] as const] : [])]) })
  expect([asked(said, other('BOX-0063')), asked(said, other('BOX-0064')), asked(says(said, other('BOX-0064')), other('BOX-0064')), asked(said, other())]).toEqual([['', true, false], ['6:3', false, true], ['', true, false], ['', false, false]])
  const { bill, facts, mayPay } = checkCart(said, all)
  expect([mayPay, JSON.stringify([said, bill, facts]).includes('BOX-00'), readCart(JSON.parse(JSON.stringify(said)))]).toEqual([true, false, { cart: said, wrong: null }])
})
test('POS-02/S173 POS-02/S174 the lots of a line are those that the bill takes, also while another product is short', () => {
  const its = looks({ lots: [lot(13, 1, { sellable: 2, expiresOn: '2026-09-30' }), lot(11, 1), lot(51, 5, { sellable: 1 })] })
  const lotsOf = (cart: Cart) => [...checkCart(cart, its).lots].map(([key, all]) => `${key}: ${all.map((l) => `${l.lotId}x${l.quantity}`).join(' ')}`)
  const cart = cartOf([[1, 3], [5, 2], [1, 1, 2]], its)
  expect([checkCart(cart, its).checked.taken?.lines, lotsOf(cart)]).toEqual([null, ['1: 13x2 11x1', '3: 11x10']])
  const picked = ok(setLot(cart, its, 3, 11, '2027-02-28'))
  expect([picked.lines[2], lotsOf(ok(setLot(picked, its, 1, 11, null)))]).toMatchObject([{ picked: [{ lotId: 11, quantity: 10 }], newLotExpiresOn: '2027-02-28' }, ['1: 11x3', '3: 11x10']])
  expect([ok(setLot(picked, its, 3, undefined, null)).lines[2], ok(setLot(picked, its, 3, null, null)).lines[2]]).toMatchObject([{ picked: [{ lotId: 11 }], newLotExpiresOn: null }, { picked: null, newLotExpiresOn: null }])
  expect([setLot(cart, its, 9, 11, null).refused, setLot(cart, looks(helper), 1, 11, null).refused]).toEqual(['no_such_line', 'not_the_seller'])
})
const boxOf = (cart: Cart, at: Around) => [checkCart(cart, at).cart.lines[0]!.newLotExpiresOn, gates(cart, at).some((g) => g.startsWith('12')), checkCart(cart, at).mayPay]
test('POS-02/S185 whoever sells on, and another day, has no day on a box that somebody else looked at, or on a day before', () => {
  const [its, other] = [looks(), looks(helper)]
  const boxed = ok(setBoxDay(cartOf([[5, 3], [1, 1]], its), its, 1, '2027-05-31'))
  const days = (cart: Cart, at = its) => [checkCart(cart, at).cart.lines[0]!.newLotExpiresOn, checkCart(cart, at).bill.lines[0]!.newLotExpiresOn, ...asked(cart, at)]
  expect(days(boxed)).toEqual(['2027-05-31', '2027-05-31', '', true, false])
  expect([days(sellAs(boxed, other), other), days(sellAs(sellAs(boxed, other), its))]).toEqual(Array.from({ length: 2 }, () => [null, null, '5:3', false, true]))
  // 1970: it is 17:00 in London when the next day begins in Thailand. With another change then, the day does not come back.
  const [late, next] = [17 * 3_600_000 - 1, 17 * 3_600_000].map((at) => looks({ at })) as [Around, Around]
  expect([days(boxed, late)[0], days(boxed, next)[0], ok(setQuantity(boxed, next, 2, 2)).lines[0]!.newLotExpiresOn, days({ ...boxed, changedAt: null })[0]]).toEqual(['2027-05-31', null, null, null])
  // With enough there, nothing has to be done again.
  const plenty = ok(setBoxDay(cartOf([[1, 1]], its), its, 1, '2027-05-31'))
  expect(asked(sellAs(plenty, other), other)).toEqual(['', true, false])
  // A box that somebody read as expired stays so, also with enough there: of another seller, the next day, and when the cart is back.
  const gone = ok(setBoxDay(cartOf([[1, 1]], its), its, 1, '2026-01-31'))
  const tomorrow = { at: its.at + 24 * 3_600_000, today: '2026-06-16' }
  for (const [cart, at] of [[gone, its], [sellAs(gone, other), other], [gone, looks(tomorrow)], [{ ...gone, changedAt: null }, its]] as const) expect(boxOf(cart, at)).toEqual(['2026-01-31', true, false])
  const last = ok(setBoxDay(cartOf([[1, 1]], its), its, 1, its.today)) // may be sold until the end of today
  expect([boxOf(last, its), boxOf(last, looks(tomorrow))]).toEqual([[its.today, false, true], [its.today, true, false]])
  expect(boxOf(sellAs(last, other), other), 'it still allows the box today, so whoever sells on looks at it again').toEqual([null, false, true])
  // Who sells on reads the box again, and types what it says.
  expect(boxOf(ok(setBoxDay(sellAs(gone, other), other, 1, '2027-05-31')), other)).toEqual(['2027-05-31', false, true])
})
test('POS-02/S122 it is asked again of more, on another day, of another seller and of what comes back', () => {
  const its = looks()
  const said = says(cartOf([[5, 3], [6, 2], [1, 1]], its))
  for (const same of [ok(setQuantity(said, its, 1, 2)), ok(addProduct(said, its, 1, 1)), ok(removeLine(said, its, 2)), ok(setQuantity(ok(setQuantity(said, its, 1, 1)), its, 1, 3))]) expect(asked(same)).toEqual(['', true, false])
  const other = looks(helper)
  for (const [now, want, at] of [
    [ok(setQuantity(said, its, 1, 4)), '5:4'], [ok(setUnit(said, its, 2, 2)), '6:20'], [said, '5:3 6:2', looks({ today: '2026-06-16' })], [sellAs(said, other), '5:3 6:2', other],
    [sellAs(sellAs(said, other), its), '5:3 6:2'], [ok(addProduct(ok(removeLine(said, its, 1)), its, 5, 1)), '5:1'],
    [ok(addProduct([1, 2, 3].reduce((cart, key) => ok(removeLine(cart, its, key)), said), its, 6, 1)), '6:1'],
  ] as [Cart, string, Around?][]) expect(asked(now, at), want).toEqual([want, false, true])
})
test('POS-02/S123 what was said is read again, and what is wrong in it never lets a bill through', () => {
  const its = looks()
  const said = says(cartOf([[5, 3], [6, 2]], its))
  const read = readCart(JSON.parse(JSON.stringify(said)))
  expect([read, checkCart(read.cart!, its)]).toEqual([{ cart: said, wrong: null }, checkCart(said, its)])
  const { inDate, ...older } = said
  expect([readCart(older).cart, asked(readCart(older).cart!)]).toEqual([{ ...older, inDate: null }, ['5:3 6:2', false, true]])
  const [first, ...rest] = inDate!.items
  const item = (more: object) => ({ ...inDate, items: [{ ...first, ...more }, ...rest] })
  for (const [kept, wrong] of [[true, ''], [{}, '.by'], [{ ...inDate, by: '2' }, '.by'], [{ ...inDate, on: null }, '.on'], [{ ...inDate, items: {} }, '.items'], [{ ...inDate, isSure: true }, '.isSure'], [item({ quantity: 1.5 }), '.items.0.quantity'], [item({ held: 0 }), '.items.0.held'], [item({ held: [{ lotId: 1 }] }), '.items.0.held.0.quantity'], [item({ held: undefined }), '.items.0.held']] as const) {
    expect(readCart({ ...said, inDate: kept }), wrong).toMatchObject({ cart: null, wrong: `.inDate${wrong}` })
  }
  for (const other of [{ ...inDate, by: 1 }, { ...inDate, on: '2026-06-14' }, { ...inDate, on: 'no day' }, item({ quantity: 2 }), item({ productId: 9 })]) expect(checkCart(readCart({ ...said, inDate: other }).cart!, its).mayPay, JSON.stringify(other)).toBe(false)
  const held = item({ held: [{ lotId: 58, quantity: 1 }] })
  expect(checkCart(readCart({ ...said, inDate: held }).cart!, looks({ lots: [...expired, past(57, 5, { sellable: 0, quarantined: 1 })] })).mayPay, 'another lot').toBe(false)
})
