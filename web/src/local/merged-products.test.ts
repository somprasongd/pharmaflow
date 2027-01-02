// @vitest-environment happy-dom
import { expect, test } from 'vitest'
import type { ProductDrugs } from '@/api/api.gen.schemas'
import { lot, price, setOf, thing } from '@/samples/sale'
import { asProduct, mainsOf, shownOf, withAdded, withWas } from './added-products'
import { formOf, readKept } from './cart-store'
import { addProduct, newCart, pickLots, sayInDate, setBoxDay, setPrice, setQuantity, type Around, type Cart } from './cart'
import { acceptChanges, checkCart } from './cart-check'
import { readCart } from './cart-read'
import { lookIn } from './drug-data'
import { drugSet, patientTopics } from './drug-sample'
import { standIns, withMain } from './merged-products'
import { uuidOf, type NewProduct } from './new-product'
import { onDay, type ProductInShop } from './sale-data'

// Every name and number is made up. Only the main one came in, so it alone has lots. 1 is the main one, and 20 is the same thing: 20 was added on this device as new, or somewhere else.
const now = Date.UTC(2026, 11, 24, 8)
const fresh: NewProduct = { id: 2 ** 52 + 20, name: 'ของสมมติ ก', unit: 'ชิ้น', satang: 4_500, barcode: '2000000000022', by: 1, at: now }
const main = thing(1, 'Demo Alpha (สมมติ)')
const { added: _added, ...ofServer } = asProduct(fresh)
const old: ProductInShop = { ...ofServer, id: 20, tillId: uuidOf(fresh.id), units: [{ ...ofServer.units[0]!, id: 200 }] }
const merged = (its: ProductInShop = main, more: object = {}): ProductInShop => ({ ...its, replaces: [{ productId: 20, tillId: uuidOf(fresh.id), unitId: 10, factor: 1, ...more }] })
const around = (products: readonly ProductInShop[], rows: readonly NewProduct[] = [fresh]) => {
  const all = withAdded(products, rows)
  const day = onDay({ ...setOf([...all], products.flatMap(({ id }) => (id < 20 ? [lot(id, id)] : []))) }, '2026-12-24')
  return { ...day, mains: mainsOf(all), at: now, person: { id: 1, seesCost: false, ceiling: 0, sellerPinAt: null }, isShiftOpen: true, staff: [], onDuty: [], posts: [], isOnCredit: false } satisfies Around & { mains: unknown }
}
type There = ReturnType<typeof around>
const put = (there: There, ...lines: [id: number, unit: number, n: number][]) => lines.reduce((cart, [id, unit, n]) => addProduct(cart, there, id, unit, n).cart, newCart('made-up', there))
const turn = (cart: Cart, there: There) => withMain(cart, there, there.mains)
const linesOf = ({ lines }: Cart) => lines.map((l) => [l.key, l.productId, l.unitId, l.quantity])
const changes = (cart: Cart, there: There) => checkCart(cart, there).changes.map((c) => [c.what, 'field' in c ? c.field : null])
/** As a line has it: the number of this device, or that of the shop. */
const both = [['of this device', fresh.id, fresh.id], ['of the shop', 20, 200]] as const

test('POS-03/S140 only the main one is found, and its larger unit where the set says so', () => {
  const box = around([merged(main, { unitId: 11, factor: 10 })])
  expect([shownOf(box.products).map(({ id }) => id), box.products.get(fresh.id)?.added?.real]).toEqual([[1], { product: 1, unit: 11 }])
  // Also when the main one is not sold here, or its barcode is of something else.
  for (const other of [[merged({ ...main, cannotSellBecause: ['not_in_shop'] })], [merged(), thing(20_000, 'Demo Other (สมมติ)', { units: [{ ...main.units[0]!, id: 9, barcodes: [{ barcode: '2000000000022', isConfirmed: true }] }] })]]) expect(shownOf(around(other).products).map(({ id }) => id)).not.toContain(fresh.id)
})

test.each(both)('POS-03/S141 a line with the number %s goes on as the main one, in the unit of the set and as many, with nothing to accept', (_, id, unit) => {
  const cart = put(around([main, old]), [id, unit, 3])
  const there = around([merged()])
  const { cart: its, turned } = turn(cart, there)
  expect([linesOf(its), turned.length, changes(its, there), checkCart(its, there).mayPay, readCart(its).wrong]).toEqual([[[1, 1, 10, 3]], 1, [], true, null])
  // 1 of it is a box of the main one here.
  const boxes = around([merged(main, { unitId: 11, factor: 10 })])
  const inBoxes = turn(cart, boxes).cart
  expect([linesOf(inBoxes), changes(inBoxes, boxes)]).toEqual([[[1, 1, 11, 3]], [['price', null]]])
  expect(turn(its, there).cart).toBe(its)
})

test('POS-02/S193 a prescription is not for what became the main one until somebody says so again', () => {
  const [before, there] = [around([main, old, thing(3, 'Demo Gamma (สมมติ)')]), around([merged(), thing(3, 'Demo Gamma (สมมติ)')])]
  const said = { billId: 'made-up', salt: '0a'.repeat(32), seal: '0b'.repeat(32), patientName: null, patientYears: null, patientMonths: null, patientAddress: null, prescriberName: null, prescriberProfession: null, prescriberPlace: null, prescriptionNo: null }
  const on = (cart: Cart) => ({ ...cart, prescription: { ...said, keys: cart.lines.map(({ key }) => key) } })
  const [alone, beside] = [put(before, [20, 200, 1], [3, 30, 1]), put(before, [1, 10, 1], [20, 200, 1], [3, 30, 1])].map((cart) => turn(on(cart!), there).cart)
  expect([alone!.prescription?.keys, linesOf(beside!).length, beside!.prescription?.keys]).toEqual([[2], 2, [3]])
})

test.each([
  ['its price is another one', thing(1, 'Demo Alpha (สมมติ)', {}, [price(5_000)]), 'price'], ['it is a drug', { ...main, product: { ...main.product, kind: 'drug', legalClass: 'dangerous' } }, 'product'],
  ['it is not sold now', { ...main, cannotSellBecause: ['suspended'] }, 'product'], ['it is formula for infants', { ...main, product: { ...main.product, kind: 'food', isInfantFormula: true } }, 'product'],
])('POS-03/S142 when %s, whoever sells accepts it once', (_, its, what) => {
  for (const [, id, unit] of both) for (const isThere of [false, true]) {
    const there = around([merged(its as ProductInShop)])
    const before = put(around([main, old]), [id, unit, 1])
    const { cart } = turn(isThere ? addProduct(before, there, 1, 10, 2).cart : before, there)
    const { changes: shown, mayPay } = checkCart(cart, there)
    expect([shown.some((c) => c.what === what), shown.some((c) => c.what === 'gone'), mayPay]).toEqual([true, false, false])
    const ok = acceptChanges(cart, there, shown).cart
    expect([changes(ok, there), turn(ok, there).cart]).toEqual([[], ok])
  }
})

test('POS-03/S143 what somebody confirmed of the box in hand is not said of the main one', () => {
  const before = around([main, old])
  const supplement: ProductInShop = { ...main, product: { ...main.product, kind: 'supplement', hasIngredient: null } }
  const cart = sayInDate(put(before, [20, 200, 1]), before, [{ productId: 20, quantity: 1, held: [] }]).cart
  const there = { ...around([merged(supplement)]), lots: [lot(1, 1, { expiresOn: '2020-01-31' })] }
  const its = turn(cart, there).cart
  const { inHand, mayPay } = checkCart(its, there)
  expect([cart.inDate!.items.length, its.inDate!.items, inHand.map(({ productId }) => productId), mayPay]).toEqual([1, [], [1], false])
})

test('POS-03/S144 with the main one in the cart they are one line, unless somebody gave a price, chose lots or a day, or there would be too many', () => {
  const [before, there] = [around([main, old]), around([merged()])]
  const cart = put(before, [1, 10, 2], [20, 200, 3])
  const after = (its: Cart) => { const { cart: next } = turn(its, there); return [linesOf(next).map(([key, , , n]) => [key, n]), checkCart(next, there).changes, readCart(next).wrong] }
  expect(after(cart)).toEqual([[[1, 5]], [], null])
  const two = [[[1, 2], [2, 3]], [], null]
  const priceOf = (its: Cart, key: number, satang: number) => setPrice(its, before, key, { price: satang }).cart
  expect(after(priceOf(cart, 1, 4_000))).toEqual(two)
  expect(after(priceOf(cart, 2, 4_000))).toEqual(two)
  expect(after(priceOf(priceOf(cart, 1, 4_000), 2, 4_000))).toEqual([[[1, 5]], [], null])
  expect(after(setPrice(setPrice(cart, before, 1, { off: 100 }).cart, before, 2, { off: 100 }).cart)).toEqual(two)
  expect(after(pickLots(cart, before, 1, [{ lotId: 1, quantity: 2 }]).cart)).toEqual(two)
  expect(after(setBoxDay(cart, before, 2, '2027-01-31').cart)).toEqual(two)
  expect(after(put(before, [1, 10, 9_998], [20, 200, 3]))[0]).toEqual([[1, 9_998], [2, 3]])
  expect(after(put(before, [1, 11, 1], [20, 200, 3]))[0]).toEqual([[1, 1], [2, 3]])
  // The other order, and both numbers of one thing.
  expect(after(put(before, [20, 200, 3], [1, 10, 2], [fresh.id, fresh.id, 1]))[0]).toEqual([[2, 6]])
})

test('POS-03/S143 the lots that somebody picked of the other one are not those of the main one, and whoever sells is told', () => {
  const before = { ...around([main, old]), lots: [lot(20, 20)] }
  const cart = pickLots(put(before, [20, 200, 1]), before, 1, [{ lotId: 20, quantity: 1 }]).cart
  const { cart: its, cleared } = turn(cart, around([merged()]))
  expect([cart.lines[0]!.picked, its.lines[0]!.picked, cleared]).toEqual([[{ lotId: 20, quantity: 1 }], null, [{ key: 1, what: 'picked', was: [{ lotId: 20, quantity: 1 }] }]])
})

test('POS-03/S144 of a price that changed for either one whoever sells is told, whichever they saw first', () => {
  const dear = thing(1, 'Demo Alpha (สมมติ)', {}, [price(5_000)])
  const cheap = { ...old, units: [{ ...old.units[0]!, prices: [price(4_000)] }] }
  for (const [was, other, is] of [[main, old, dear], [main, cheap, main], [dear, old, dear]] as const) {
    const cart = put(around([was, other]), [1, 10, 1], [20, 200, 1])
    const there = around([merged(is)])
    expect(changes(turn(cart, there).cart, there)).toEqual([['price', null]])
  }
})

test('POS-03/S145 a cart that was kept brings every line back, and one that is not the same as anything is missing', () => {
  const { lines, ...cart } = put(around([main, old]), [1, 10, 1], [20, 200, 2])
  const row = { id: 'made-up', cart: { ...cart, lines }, names: [[1, 'Demo Alpha'], [20, 'ของสมมติ ก']] }
  const back = (products: ProductInShop[]) => { const { open, missing } = readKept(row, products); return [open?.cart.lines.map(({ productId }) => productId), missing] }
  expect([back([merged()]), back([main])]).toEqual([[[1, 20], []], [[1], ['ของสมมติ ก']]])
})

test('POS-03/S147 POS-03/S148 what may have been sold stays as it was seen and can be paid, but not once the main one is a drug', () => {
  const cart = put(around([main, old]), [20, 200, 2])
  const held = (its: ProductInShop) => { const there = around([merged(its)], []); return standIns(cart, new Map([[20, 'ของสมมติ ก']]), there, there.mains) }
  const dear = held(thing(1, 'Demo Alpha (สมมติ)', {}, [price(9_900)]))
  const { checked, mayPay, changes: none } = checkCart(cart, dear)
  expect([checked.priced?.totalSatang, mayPay, none, dear.products.get(20)?.tradeName, shownOf(dear.products).map(({ id }) => id)]).toEqual([9_000, true, [], 'ของสมมติ ก', [1]])
  const drug = held({ ...main, product: { ...main.product, kind: 'drug', legalClass: 'dangerous' } })
  const seen = checkCart(cart, drug)
  const ok = acceptChanges(cart, drug, seen.changes).cart
  expect([seen.mayPay, linesOf(ok), checkCart(ok, drug).stops.length > 0]).toEqual([false, linesOf(cart), true])
})

const as = (its: ProductInShop, more: Partial<ProductInShop['product']>): ProductInShop => ({ ...its, product: { ...its.product, ...more } })
const [drug, herbal] = [{ kind: 'drug', legalClass: 'general', hasIngredient: true }, { kind: 'herbal', hasIngredient: null }] as const
test.each([
  ['a herbal', herbal, herbal, true], ['a supplement', { kind: 'supplement' as const, hasIngredient: null }, { kind: 'supplement' as const, hasIngredient: null }, true],
  ['a drug of the class', { kind: 'drug' as const, legalClass: 'general' }, { kind: 'drug' as const, legalClass: 'general' }, true], ['a drug of another class', { kind: 'drug' as const, legalClass: 'general' }, { kind: 'drug' as const, legalClass: 'dangerous' }, false],
  ['a herbal that was a thing', {}, { kind: 'herbal' as const }, false], ['a drug that was a herbal', { kind: 'herbal' as const }, { kind: 'drug' as const, legalClass: 'general' }, false], ['what waits for a pharmacist', { kind: 'herbal' as const }, { kind: 'herbal' as const, needsPharmacist: true }, false],
  ['what has the name of a drug', { kind: 'supplement' as const, hasIngredient: null }, { kind: 'supplement' as const, hasIngredient: null, namedLikeDrug: true }, false], ['what nobody knows', { kind: 'herbal' as const }, { kind: null }, false],
])('POS-03/S212 a bill that may have been sold is stopped only when the main one is stricter: %s', (_, was, is, isSold) => {
  const cart = put(around([main, as(old, was)]), [20, 200, 1])
  const there = around([merged(as(main, is))], [])
  const day = standIns(cart, new Map([[20, 'ของสมมติ ก']]), there, there.mains)
  expect([checkCart(cart, day).changes.length === 0, day.products.get(20)!.cannotSellBecause]).toEqual([isSold, isSold ? [] : ['named_like_drug']])
})

const look = (products: ProductDrugs[], hasIngredient: boolean | null = true) => {
  const { data } = drugSet()
  const day = { ...around([merged(as(main, drug))], []), drugs: lookIn({ ...data!, patientTopics, products }) }
  const { drugs, products: all } = standIns(put(around([main, as(old, { ...drug, hasIngredient })]), [20, 200, 1]), new Map(), day, day.mains)
  return [drugs!.inProduct(20).ingredients.map(({ id }) => id), drugs!.ofTopic('madeup_topic', 20).warnings.length, drugs!.ofPatientTopic!('madeup_state', 20).warnings.length, all.get(20)!.product.needsPharmacist]
}
test('POS-03/S211 what is known of the main drug is said of the one that the data of drugs do not have any more, and nothing is taken for known', () => {
  const of = { id: 1, ingredientsKnown: 'complete' as const, ingredientIds: [1], area: 'systemic', isChecked: true }
  expect(look([of])).toEqual([[1], 1, 2, false])
  // Its own, while the data still have it.
  expect(look([of, { ...of, id: 20, ingredientIds: [3] }])).toEqual([[3], 0, 0, false])
  for (const less of [[], [{ ...of, ingredientsKnown: 'unknown' as const, ingredientIds: [] }], [{ ...of, ingredientsKnown: 'partial' as const }]]) expect([look(less)[3], look(less, null)[3]]).toEqual([true, false])
})

test('POS-03/S217 what waited for a pharmacist, and was accepted so, waits only until all that is in the main one is known', () => {
  const at = (cart: Cart, ingredientsKnown: 'partial' | 'complete', its: Partial<ProductInShop['product']> = {}) => {
    const there = { ...around([merged(as(main, { ...drug, ...its }))], []), drugs: lookIn({ ...drugSet().data!, products: [{ id: 1, ingredientsKnown, ingredientIds: [1], area: 'systemic', isChecked: true }] }) }
    const day = standIns(cart, new Map(), there, there.mains)
    const { stops, changes: shown } = checkCart(cart, day)
    return { cart: acceptChanges(cart, day, shown).cart, waits: stops.some(({ because }) => because === 'waits_for_pharmacist') }
  }
  const first = at(put(around([main, as(old, drug)]), [20, 200, 1]), 'partial')
  const seen = at(first.cart, 'partial')
  expect([first.waits, seen.waits, seen.cart.seen[0]!.product.needsPharmacist]).toEqual([true, true, true])
  expect([at(seen.cart, 'complete').waits, at(seen.cart, 'complete', { needsPharmacist: true }).waits]).toEqual([false, true])
})

test('POS-03/S147 the main one in a bill that has the other one says that it is the same', () => {
  const [before, there] = [put(around([main, old]), [20, 200, 1]), around([merged()], [])]
  const cart = addProduct(before, there, 1, 10, 1).cart
  expect(withWas(cart, before, there.products, true).lines.map(({ was }) => was)).toEqual([undefined, 20])
})

test('POS-03/S149 a price stays for the same unit, and of a larger unit it goes and the number is that of the smaller one', () => {
  const box = { ...old, units: [...old.units, { ...old.units[0]!, id: 201, name: 'ลัง', factor: 12, barcodes: [], prices: [price(48_000)] }] }
  const [before, there] = [around([main, box]), around([merged()])]
  const piece = turn(setPrice(put(before, [20, 200, 2]), before, 1, { price: 4_000 }).cart, there)
  expect([piece.cart.lines[0]!.given?.how, piece.cleared]).toEqual([{ price: 4_000 }, []])
  const boxes = setPrice(put(before, [20, 201, 2]), before, 1, { price: 40_000 }).cart
  const { cart, cleared } = turn(boxes, there)
  // 480 for 12 is 40 for one, and that is 45 now.
  const [change] = checkCart(cart, there).changes
  expect([linesOf(cart), cart.lines[0]!.given, cleared.map(({ what }) => what), change]).toMatchObject([[[1, 1, 10, 24]], null, ['given'], { what: 'price', from: { totalSatang: 96_000 }, to: { totalSatang: 108_000 } }])
})

test('POS-03/S214 a line that would be more than one can have stays as it was sold, and nobody pays before somebody changed how many', () => {
  const box = { ...old, units: [...old.units, { ...old.units[0]!, id: 201, name: 'ลัง', factor: 1_000, barcodes: [], prices: [price(100_000)] }] }
  const [before, there] = [around([main, box]), around([merged()])]
  const cart = put(before, [20, 201, 10], [20, 200, 3], [1, 10, 1])
  const { cart: its, tooMany, turned } = turn(cart, there)
  const { changes: shown, mayPay } = checkCart(its, there)
  expect([linesOf(its), tooMany.map(({ key }) => key), turned, mayPay, checkCart(acceptChanges(its, there, shown).cart, there).mayPay]).toEqual([linesOf(cart), [1], [], false, false])
  expect(linesOf(turn(setQuantity(its, there, 1, 9).cart, there).cart)).toEqual([[3, 1, 10, 9_004]])
})

test('POS-03/S213 when all of it comes to another amount whoever sells accepts that once, and sees what it was', () => {
  const box = { ...old, units: [{ ...old.units[0]!, prices: [price(4_000)] }, { ...old.units[0]!, id: 201, name: 'ลัง', factor: 12, barcodes: [], prices: [price(54_000)] }] }
  const round = { ...old, units: [...old.units, { ...old.units[0]!, id: 201, name: 'ลัง', factor: 1_000, barcodes: [], prices: [price(4_900)] }] }
  const one = thing(1, 'Demo Alpha (สมมติ)', {}, [price(5)])
  const later = { ...thing(1, 'Demo Alpha (สมมติ)', {}, [price(4_500), price(5_000, { startsAt: now + 1_000_000 })]) }
  for (const [was, other, is, lines, from, to] of [
    [main, box, main, [[20, 200, 1], [20, 201, 1]], 58_000, 58_500], [main, { ...old, units: [box.units[0]!] }, later, [[1, 10, 1], [20, 200, 1]], 8_500, 9_000], [one, round, one, [[20, 201, 1]], 4_900, 5_000],
    [one, { ...round, units: [round.units[0]!, { ...round.units[1]!, prices: [price(5_100)] }] }, one, [[20, 201, 1]], 5_100, 5_000], [as(main, herbal), as(box, herbal), as(main, herbal), [[20, 200, 1], [20, 201, 1]], 58_000, 58_500],
  ] as [ProductInShop, ProductInShop, ProductInShop, [number, number, number][], number, number][]) {
    const there = around([merged(is)])
    const { cart } = turn(put(around([was, other]), ...lines), there)
    const { changes: shown, mayPay } = checkCart(cart, there)
    expect([shown.flatMap((c) => (c.what === 'price' ? [[c.from.totalSatang, c.to.totalSatang]] : [])), mayPay]).toEqual([[[from, to]], false])
    expect([changes(acceptChanges(cart, there, shown).cart, there), readCart(cart).wrong]).toEqual([[], null])
  }
  // The same amount in two units is nothing to accept.
  const even = { ...box, units: [{ ...box.units[0]!, prices: [price(4_500)] }, box.units[1]!] }
  const there = around([merged()])
  expect(changes(turn(put(around([main, even]), [20, 200, 1], [20, 201, 1]), there).cart, there)).toEqual([])
})

const cost = (its: ProductInShop, ...prices: ProductInShop['units'][number]['prices']) => ({ ...its, units: [{ ...its.units[0]!, prices }] })
const said = (cart: Cart, there: Around) => checkCart(cart, there).changes.flatMap((c) => (c.what === 'price' ? [[c.from.totalSatang, c.to.totalSatang, c.isUnsure === true]] : []))
test('POS-03/S218 what it was is what was on the screen, and nothing else is said to have been', () => {
  for (const [mine, other, from, to] of [[4_500, 4_000, 8_500, 9_000], [1_276, 723, 1_999, 2_552]] as const) {
    const there = around([merged(cost(main, price(mine)))])
    const { cart } = turn(put(around([cost(main, price(mine)), cost(old, price(other))]), [1, 10, 1], [20, 200, 1]), there)
    expect([said(cart, there), readCart(cart).wrong]).toEqual([[[from, to, false]], null])
    // Nobody saw what three of them would have come to.
    const more = setQuantity(cart, there, cart.lines[0]!.key, 3).cart
    expect([said(more, there), said(setQuantity(more, there, cart.lines[0]!.key, 2).cart, there)]).toEqual([[[null, mine * 3, true]], [[from, to, false]]])
    expect(changes(setQuantity(acceptChanges(cart, there, checkCart(cart, there).changes).cart, there, cart.lines[0]!.key, 3).cart, there)).toEqual([])
  }
  // Three together cost as much as they did apart, and any number of them is nothing to accept.
  const together = cost(main, price(6_000), price(18_000, { minQty: 3, isTotal: true }))
  // One seen at 50 and one at 40, which are 45 each now, are 90 as before.
  for (const [mine, other, is, count] of [[together, cost(old, price(6_000)), together, 2], [cost(main, price(5_000)), cost(old, price(4_000)), main, 1]] as const) {
    const there = around([merged(is)])
    const { cart } = turn(put(around([mine, other]), [1, 10, count], [20, 200, 1]), there)
    expect([said(cart, there), said(setQuantity(cart, there, cart.lines[0]!.key, 4).cart, there)]).toEqual([[], []])
  }
})

/** As the store keeps it, and gives it back to a page that opens. */
const kept = (cart: Cart, there: There) => readKept({ id: cart.id, cart: structuredClone(formOf(cart)), names: [] }, [...there.products.values()] as unknown as ProductInShop[]).open!.cart
test('POS-03/S222 a cart that was put aside before anybody accepted the new amount comes back with what it was', () => {
  const there = around([merged(cost(main, price(4_500)))])
  const { cart } = turn(put(around([main, cost(old, price(4_000))]), [20, 200, 2]), there)
  const unsure = setQuantity(cart, there, 1, 3).cart
  for (const [its, is] of [[cart, [8_000, 9_000, false]], [unsure, [null, 13_500, true]]] as const) {
    const back = kept(its, there)
    expect([said(back, there), checkCart(back, there).mayPay]).toEqual([[is], false])
    const ok = acceptChanges(back, there, checkCart(back, there).changes).cart
    expect([said(kept(ok, there), there), checkCart(kept(ok, there), there).mayPay]).toEqual([[], true])
  }
  // One of before there was such a note.
  expect(checkCart(kept(put(there, [1, 10, 2]), there), there).mayPay).toBe(true)
})

/** What is said of three that were merged: alone, beside three more, the same once it was kept, and alone again. */
const besideMore = (is: ProductInShop, was: ProductInShop) => {
  const there = around([merged(is)])
  const { cart } = turn(put(around([is, was]), [20, 200, 3]), there)
  const [line] = cart.lines
  const two = { ...cart, nextKey: 3, lines: [line!, { key: 2, productId: 1, unitId: 10, quantity: 3, given: null, picked: null, newLotExpiresOn: '2027-01-31' }] }
  return [said(cart, there), said(two, there), said(kept(two, there), there), said({ ...two, lines: [line!] }, there)]
}
test('POS-03/S223 a price that goes by how many there are is no change of the shop, also for a line that was merged', () => {
  const five = cost(main, price(5_000), price(4_000, { minQty: 5 }))
  expect(besideMore(five, cost(old, price(5_000)))).toEqual([[], [], [], []])
  // That the merge changed it is still told, but nobody saw what it would have come to with so many.
  const [is, unsure] = [[[14_100, 15_000, false]], [[null, 12_000, true]]]
  expect(besideMore(five, cost(old, price(4_700)))).toEqual([is, unsure, unsure, is])
})

test('POS-03/S224 accepting something else leaves what nobody was told yet of the lines beside a unit that is gone', () => {
  const box = { ...main, units: [...main.units, { ...main.units[0]!, id: 12, name: 'ลัง', factor: 12, barcodes: [], prices: [price(50_000)] }] }
  const there = around([merged()])
  const { cart } = turn(put(around([box, cost(old, price(4_000))]), [1, 12, 1], [20, 200, 1]), there)
  const { changes: shown } = checkCart(cart, there)
  expect(shown.map(({ what }) => what)).toEqual(['gone'])
  const ok = acceptChanges(cart, there, shown).cart
  const left = { ...ok, lines: ok.lines.filter(({ unitId }) => unitId === 10) }
  expect([said(left, there), checkCart(left, there).mayPay]).toEqual([[[4_000, 4_500, false]], false])
})

test('POS-03/S225 what waited for a pharmacist, and was accepted so, still waits when the device has no data of drugs', () => {
  const there = { ...around([merged(as(main, drug))], []), drugs: null }
  const waiting = put(around([main, as(old, { ...drug, needsPharmacist: true })]), [20, 200, 1])
  const day = standIns(waiting, new Map(), there, there.mains)
  const again = acceptChanges(waiting, day, checkCart(waiting, day).changes).cart
  for (const cart of [waiting, again]) expect(checkCart(cart, standIns(cart, new Map(), there, there.mains)).stops.map(({ because }) => because)).toContain('waits_for_pharmacist')
})

test('POS-03/S150 once it is another product again it is found, and the cart stays with the main one', () => {
  const { cart } = turn(put(around([main, old]), [fresh.id, fresh.id, 1]), around([merged()]))
  const there = around([main, old])
  expect([shownOf(there.products).map(({ id }) => id), turn(cart, there).cart, checkCart(cart, there).mayPay]).toEqual([[1, 20], cart, true])
})

test.each([
  ['a unit that is not there', { unitId: 99 }], ['a unit of another product', { unitId: 200 }], ['another factor', { factor: 10 }],
])('POS-03/S151 with %s nothing is guessed, and all is sold on', (_, more) => {
  const there = around([merged(main, more)])
  const cart = put(around([main, old]), [fresh.id, fresh.id, 1], [1, 10, 1])
  expect([there.mains.size, turn(cart, there).cart, shownOf(there.products).map(({ id }) => id), checkCart(cart, there).mayPay]).toEqual([0, cart, [1, fresh.id], true])
})

test('POS-03/S151 one that is the same as two, or that is still in the set, is not turned', () => {
  expect([mainsOf([merged(), merged(thing(2, 'Demo Beta (สมมติ)'), { unitId: 20 })]).size, mainsOf([merged(), old]).size, mainsOf([null as never, { id: 5, replaces: [{}] } as never, merged()]).size]).toEqual([0, 0, 2])
})

test('POS-03/S152 two that are the same as one are both that one, each in its own unit', () => {
  const other = { ...old, id: 21, tillId: undefined, units: [{ ...old.units[0]!, id: 210 }] }
  const cart = put(around([main, old, other]), [21, 210, 1], [20, 200, 2], [fresh.id, fresh.id, 1])
  const its = { ...main, replaces: [...merged().replaces!, { productId: 21, unitId: 11, factor: 10 }] }
  expect(linesOf(turn(cart, around([its])).cart)).toEqual([[1, 1, 11, 1], [2, 1, 10, 3]])
})
