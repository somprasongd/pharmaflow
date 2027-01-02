// @vitest-environment happy-dom
import { expect, test } from 'vitest'
import type { Drugs } from './drug-data'
import { drugSet, made } from './drug-sample'
import { asProduct, drugNames, isLikeDrug, shownOf, withAdded, withReal, withWas } from './added-products'
import { approvedText } from './approval'
import { addProduct, newCart, setPrescription, type Around, type Cart } from './cart'
import { checkCart } from './cart-check'
import bills from '../../../test/cases/sent-bill.json'
import { barcodeIn, classesToState, classText, isAdded, isNew, newId, numbersFor, numbersIn, sentOf, uuidOf, type NewProduct } from './new-product'
import { sealed as sealedFor } from './prescription'
import { onDay, type ProductInShop } from './sale-data'

// Every name and number is made up.
const one = (more: Partial<NewProduct> = {}): NewProduct => ({ id: newId(), name: 'ของสมมติ ก', unit: 'ชิ้น', satang: 1_500, barcode: '2000000000022', by: 1, at: Date.UTC(2026, 11, 1), ...more })
const ofServer = (id: number, more: Partial<ProductInShop> = {}): ProductInShop => ({ ...asProduct(one({ barcode: null })), id, added: undefined, units: [{ ...asProduct(one()).units[0]!, id: id * 10, barcodes: [] }], ...more } as ProductInShop)

test('POS-03/S38 the number of a line and the id in the bill are the same thing, also for the smallest and the largest', () => {
  for (const id of [2 ** 52, 2 ** 52 + 2 ** 48 - 1, newId(), newId()]) {
    expect([isNew(id), Number.isSafeInteger(id), uuidOf(id)]).toEqual([true, true, expect.stringMatching(/^[\da-f]{8}-[\da-f]{4}-4000-8000-0{12}$/)])
    expect(numbersIn(numbersFor(id, id))).toEqual({ product: id, unit: id })
  }
  expect([numbersFor(3, 4), numbersIn({ product: 3, unit: 4 }), isNew(2 ** 52 - 1)]).toEqual([{ product: 3, unit: 4 }, { product: 3, unit: 4 }, false])
  expect(new Set(Array.from({ length: 500 }, newId)).size).toBe(500)
})

test.each([
  ['2000000000022', { code: '2000000000022' }], ['2000 0000 00039', { code: '2000000000039' }], ['96385074', { code: '96385074' }],
  ['9000000000002', { because: 'wrong' }], ['200000000002', { because: 'wrong' }], ['ABC', { because: 'wrong' }], ['', { because: 'wrong' }],
])('POS-03/S34 %s as a barcode', (typed, is) => expect(barcodeIn(typed)).toEqual(is))
/** Those that are right both as a barcode and as the number of an ID card. Counted here, so that no such number stands in this file. */
const bothIn = (start: string) => Array.from({ length: 1_000 }, (_, i) => start + `${i}`.padStart(12 - start.length, '0')).flatMap((rest) => {
  const [card, bar] = [(i: number) => 13 - i, (i: number) => (i % 2 ? 3 : 1)].map((weight) => [...rest].reduce((n, digit, i) => n + Number(digit) * weight(i), 0)) as [number, number]
  return (11 - (card % 11)) % 10 === (10 - (bar % 10)) % 10 ? [`${rest}${(10 - (bar % 10)) % 10}`] : []
})
test('POS-03/S34 a barcode that may be the number of an ID card is told from the others, and one of 885 is not', () => {
  for (const start of ['2000', '885', '9000', '0000']) expect([start, bothIn(start).filter((code) => 'because' in barcodeIn(code)).length]).toEqual([start, start === '2000' ? bothIn(start).length : 0])
  expect(bothIn('2000').length).toBeGreaterThan(50)
})

test('POS-03/S32 the name of an ingredient, whatever the capitals, the spaces and a strength after it, is told, and nothing is without data of drugs', () => {
  const { data, ...rest } = drugSet()
  const names = drugNames({ ...rest, data: { ...data!, ingredients: [made(1, { nameEn: 'Fakecillin', nameTh: 'เฟคซิลลินสมมติ', otherNames: ['Fake Acid'] })] } } as Drugs)
  for (const name of ['fakecillin', ' FAKE cillin ', 'Fakecillin 500 mg', 'เฟคซิลลินสมมติ', 'fake acid']) expect([name, isLikeDrug(name, names)]).toEqual([name, true])
  for (const name of ['Fakecillin Soap', 'สบู่สมมติ', 'Fake']) expect([name, isLikeDrug(name, names)]).toEqual([name, false])
  expect(isLikeDrug('fakecillin', drugNames(null))).toBe(false)
})

test('POS-03/S43 what cannot be read is left out, and nothing else with it', () => {
  const [good, other] = [one(), one({ barcode: '2000000000039' })]
  const bad = [null, 5, {}, { ...good, id: 3 }, { ...good, name: '' }, { ...good, name: ' ก' }, { ...good, unit: 'ก'.repeat(51) }, { ...good, satang: 0 }, { ...good, satang: 100_000_001 }, { ...good, barcode: '12' }, { ...good, by: 'x' }, { ...good, at: 1 }]
  expect(withAdded([ofServer(1)], [...bad, good, ...bad, other]).map(({ id }) => id)).toEqual([1, good.id, other.id])
  expect(withAdded([ofServer(1)], bad).map(({ id }) => id)).toEqual([1])
})

const day = '2026-12-01'
const aroundOf = (products: readonly ProductInShop[]) => ({ ...onDay({ settings: { drugBulkPrice: false, drugItemDiscount: false, drugBillDiscount: false, needsShift: false }, products, lots: [] }, day), at: Date.UTC(2026, 11, 1), person: { id: 1, seesCost: false, ceiling: 0, sellerPinAt: null }, isShiftOpen: true, staff: [], onDuty: [], posts: [], isOnCredit: false }) satisfies Around
test('POS-03/S41 a cart goes on with what the server made of each new product, by its id or by its barcode, and another price waits for whoever sells', () => {
  const [a, b, c] = [one(), one({ name: 'ของสมมติ ข', barcode: '2000000000039' }), one({ name: 'ของสมมติ ค', barcode: null })]
  const before = aroundOf(withAdded([ofServer(1)], [a, b, c]))
  const cart = [1, a.id, b.id, c.id].reduce((now, id) => addProduct(now, before, id, id === 1 ? 10 : id, 2).cart, newCart('made-up', before))
  const dearer = asProduct(one({ satang: 1_900 })).units[0]!
  const after = aroundOf(withAdded([ofServer(1), ofServer(2, { tillId: uuidOf(a.id), units: [{ ...dearer, id: 20 }] }), ofServer(3, { units: [{ ...ofServer(3).units[0]!, id: 30, barcodes: [{ barcode: '02000000000039', isConfirmed: true }] }] })], [a, b, c]))
  const turned = withReal(cart, after.products)
  expect(turned.lines.map(({ key, productId, unitId, quantity }) => [key, productId, unitId, quantity])).toEqual([[1, 1, 10, 2], [2, 2, 20, 2], [3, 3, 30, 2], [4, c.id, c.id, 2]])
  const { changes, mayPay } = checkCart(turned, after)
  expect([changes.map((each) => [each.what, 'productId' in each && each.productId]), mayPay]).toEqual([[['price', 2]], false])
  expect([withReal(turned, after.products), withReal(cart, before.products)]).toEqual([turned, cart])
  // With the real one in the cart already it stays, as the server makes one product of both.
  const both = addProduct(cart, after, 2, 20).cart
  expect(withReal(both, after.products).lines.map(({ productId }) => productId)).toEqual([1, a.id, 3, c.id, 2])
})

test('POS-02/S193 POS-07/S80 a prescription is not for what the server made of a new product until somebody says so, nor for a new one that it was before', async () => {
  const [a, special] = [one(), { ...ofServer(1).product, kind: 'drug', legalClass: 'special' } as const]
  const [before, after] = [[ofServer(1)], [ofServer(1), ofServer(2, { tillId: uuidOf(a.id), product: special })]].map((all) => ({ ...aroundOf(withAdded(all, [a])), takesPrescriptions: true }))
  const cart = [1, a.id].reduce((now, id) => addProduct(now, before!, id, id === 1 ? 10 : id).cart, newCart('made-up', before!))
  const nobody = { patientName: null, patientYears: null, patientMonths: null, patientAddress: null, prescriberPlace: null, prescriptionNo: null }
  const its = await sealedFor(cart.id, { ...nobody, prescriberName: 'ผู้สั่งสมมติ', prescriberProfession: 'physician' })
  const turned = withReal(setPrescription(cart, before!, its, [1, 2]).cart, after!.products)
  const gate5 = (now: Cart) => checkCart(now, after!).checked.findings.filter((f) => f.gate === 5).map((f) => [f.because, f.lines])
  expect([turned.lines.map((l) => l.productId), turned.prescription?.keys, gate5(turned)]).toEqual([[1, 2], [1], [['not_on_prescription', [1]]]])
  const again = setPrescription(turned, after!, its, [1, 2]).cart
  expect([withReal(again, after!.products).prescription?.keys, gate5(again)]).toEqual([[1, 2], []])
  // The barcode went to another drug since, so the line is the new product again.
  const moved = aroundOf(withAdded([ofServer(1), ofServer(2, { tillId: uuidOf(a.id) }), ofServer(5, { product: special, units: [{ ...ofServer(5).units[0]!, barcodes: [{ barcode: a.barcode!, isConfirmed: true }] }] })], [a]))
  const back = withReal(again, moved.products)
  expect([back.lines.map((l) => l.productId), back.prescription?.keys]).toEqual([[1, a.id], [1]])
})

test('POS-03/S47 POS-03/S49 a barcode of two products changes no line, and of one that only other shops sell the one that was added here is found', () => {
  const its = one()
  const having = (id: number, more: Partial<ProductInShop> = {}) => ofServer(id, { units: [{ ...ofServer(id).units[0]!, barcodes: [{ barcode: its.barcode!, isConfirmed: true }] }], ...more })
  const shown = (...products: ProductInShop[]) => { const { products: all } = aroundOf(withAdded(products, [its])); return [all.get(its.id)?.added?.real?.product, shownOf(all).map(({ id }) => id)] }
  expect(shown(having(1))).toEqual([1, [1]])
  expect(shown(having(1), having(2), having(3))).toEqual([undefined, [1, 2, 3, its.id]])
  expect(shown(having(1, { cannotSellBecause: ['not_in_shop'] }), ofServer(2))).toEqual([undefined, [2, its.id]])
  expect(shown(having(1, { cannotSellBecause: ['not_in_shop'] }), having(2))).toEqual([2, [1, 2]])
  expect(shown(having(1, { cannotSellBecause: ['not_in_shop', 'suspended'] }))).toEqual([1, [1]])
})

test('POS-03/S38 what somebody approves with a PIN says which new product each line is of', () => {
  const [a, b] = [one(), one({ name: 'ของสมมติ ข', barcode: null })]
  const around = aroundOf(withAdded([ofServer(1)], [a, b]))
  const cart = [1, b.id, a.id].reduce((now, id) => addProduct(now, around, id, id === 1 ? 10 : id, 1).cart, newCart('made-up', around))
  const checked = checkCart(cart, around)
  const { lines } = JSON.parse(approvedText(checked, 1, [15])) as { lines: object[] }
  const rest = { factor: 1, qty: 1, override: null, overrideBy: null }
  expect(lines).toEqual([{ product: 1, unit: 10, ...rest }, { product: 0, unit: 0, newProduct: uuidOf(b.id), ...rest }, { product: 0, unit: 0, newProduct: uuidOf(a.id), ...rest }])
})

test('POS-03/S45 POS-03/S58 a line knows which product of this device it may be, by the server, the barcode or the name, and not once the barcode went to a drug', () => {
  const [a, b, c] = [one({ name: 'ของสมมติ ง' }), one({ name: 'ของสมมติ ข', barcode: '2000000000039' }), one({ name: 'Demo Name (สมมติ) 5 mg', barcode: null })]
  const coded = (id: number, barcode: string, more: Partial<ProductInShop> = {}) => ofServer(id, { units: [{ ...ofServer(id).units[0]!, id: id * 10, barcodes: [{ barcode, isConfirmed: false }] }], ...more })
  const drug = { ...ofServer(5).product, kind: 'drug' } as const
  const real = ofServer(2, { tillId: uuidOf(a.id), units: [{ ...ofServer(2).units[0]!, id: 20, barcodes: [] }] })
  const wasIn = (products: ProductInShop[], mayBeSold = false) => {
    const around = aroundOf(withAdded(products, [a, b, c]))
    const cart = products.reduce((now, { id, units }) => addProduct(now, around, id, units[0]!.id, 1).cart, newCart('made-up', around))
    return withWas(cart, newCart('made-up', around), around.products, mayBeSold).lines.map(({ was }) => was)
  }
  const [other, byCode, byName] = [ofServer(1), coded(3, '02000000000039'), ofServer(4, { tradeName: 'demo name (สมมติ)' })]
  expect(wasIn([other, real, byCode, byName])).toEqual([undefined, a.id, b.id, c.id])
  const moved = [real, coded(5, a.barcode!, { product: drug })]
  expect([wasIn(moved), wasIn(moved, true)]).toEqual([[undefined, a.id], [a.id, a.id]])
  // Nor does the new product become one of the server's while its barcode is of a drug that is another one, or of two of them.
  const before = aroundOf(withAdded([other], [a, b]))
  const cart = [a, b].reduce((now, { id }) => addProduct(now, before, id, id, 1).cart, newCart('made-up', before))
  const sure = coded(6, a.barcode!, { product: drug })
  const two = [{ ...sure, units: [{ ...sure.units[0]!, barcodes: [{ barcode: a.barcode!, isConfirmed: true }] }] }, coded(7, a.barcode!, { product: drug })]
  const after = (...products: ProductInShop[]) => withReal(cart, aroundOf(withAdded(products, [a, b])).products).lines.map(({ productId }) => productId)
  expect([after(...moved), after(...two), after(two[0]!)]).toEqual([[a.id, b.id], [a.id, b.id], [6, b.id]])
})

test.each([
  ['Demo Soap 50 g', 'Demo Soap 100 g', null, false], ['Demo Soap 50 g', 'Demo Soap', '100 g', false], ['Demo Soap 3', 'Demo Soap 5', null, false], ['Demo Soap 50แผ่น', 'Demo Soap 100แผ่น', null, false],
  ['Demo Soap 50 g', 'Demo Soap 100 ml', null, false], ['สบู่สมมติ 50 กรัม', 'สบู่สมมติ 100 กรัม', null, false],
  ['Demo Soap 50 g', 'demo soap  50g', null, true], ['Demo Soap 500 mg', 'Demo Soap', '0.5 g', true], ['Demo Soap 50 g', 'Demo Soap', null, true], ['Demo Soap', 'Demo Soap 100 g', null, true],
])('POS-03/S58 %s and %s %s are one thing by the name alone: %s', (name, tradeName, strengthText, isOne) => {
  const its = one({ name, barcode: null })
  const around = aroundOf(withAdded([ofServer(1), ofServer(2, { tradeName, strengthText, units: [{ ...ofServer(2).units[0]!, id: 20 }] })], [its]))
  const before = [[1, 10], [its.id, its.id]].reduce((now, [id, unit]) => addProduct(now, around, id!, unit!, 1).cart, newCart('made-up', around))
  const { lines } = withWas(addProduct(before, around, 2, 20).cart, before, around.products, true)
  expect(lines.map(({ was }) => was)).toEqual([undefined, undefined, isOne ? its.id : undefined])
  // Whoever asks which line changed looks at the objects.
  expect(before.lines.every((line, i) => line === lines[i])).toBe(true)
})

test('POS-03/S58 the barcode says which one it is before the name does', () => {
  const [near, right] = [one({ name: 'Demo Soap', barcode: null }), one({ name: 'Demo Soap 50 g' })]
  const around = aroundOf(withAdded([ofServer(2, { tradeName: 'Demo Soap', units: [{ ...ofServer(2).units[0]!, id: 20, barcodes: [{ barcode: right.barcode!, isConfirmed: false }] }] })], [near, right]))
  const before = [near, right].reduce((now, { id }) => addProduct(now, around, id, id, 1).cart, newCart('made-up', around))
  expect(withWas(addProduct(before, around, 2, 20).cart, before, around.products, true).lines.map(({ was }) => was)).toEqual([undefined, undefined, right.id])
})

/** What test/cases/sent-bill.json says of a product whose class somebody stated. Its times have no part of a second, and those of this device always do. Its id is none that a device gives. */
const example = () => {
  const { newDrug: { class: legalClass, by, at }, newDrugProof: proof, newDrugHash, newProducts: [sent] } = bills
  const its = one({ id: numbersIn({ product: 0, unit: 0, newProduct: sent!.id }).product, name: sent!.name, unit: sent!.unit, satang: sent!.satang, barcode: sent!.barcode, by: sent!.by, at: Date.parse(sent!.at) })
  return { its, drug: { class: legalClass, by, at: Date.parse(at) }, proof, newDrugHash }
}
const asThere = (text: string) => text.replaceAll('.000+07:00', '+07:00').replaceAll(uuidOf(example().its.id), bills.newProducts[0]!.id)
test('POS-03/S108 what this device seals, and what the bill says of it, is the example that the server reads', async () => {
  const { its, drug, proof, newDrugHash } = example()
  const content = classText(its, drug)
  expect([asThere(content), Buffer.from(await crypto.subtle.digest('SHA-256', Buffer.from(proof.content))).toString('hex')]).toEqual([proof.content, newDrugHash])
  const sent = sentOf({ ...its, drug: { ...drug, proof: { ...proof, content } } })
  expect(JSON.parse(asThere(JSON.stringify(sent.drug)))).toEqual({ ...bills.newDrug, proof })
  expect('drug' in sentOf(its)).toBe(false)
})

test('POS-03/S109 a class that nobody can say, or that is not what was sealed, is damaged and never no drug', () => {
  const { its, drug, proof } = example()
  const row = { ...its, drug: { ...drug, proof: { event: proof.event, content: classText(its, drug) } } }
  const sealed = (more: object) => { const other = { ...row.drug, ...more }; return { ...row, drug: { ...other, proof: { ...other.proof, content: classText(row, other) } } } }
  expect([row, sealed({ class: 'special' }), its].map(isAdded)).toEqual([true, true, true])
  const bad = [
    sealed({ class: 'unknown' }), sealed({ class: 'made_up' }), sealed({ by: null }), { ...row, drug: null }, { ...row, drug: {} }, { ...row, drug: { ...row.drug, proof: undefined } },
    { ...row, drug: { ...row.drug, class: 'general' } }, { ...row, drug: { ...row.drug, by: 2 } }, { ...row, drug: { ...row.drug, at: row.drug.at + 1 } },
    { ...row, id: row.id + 1 }, { ...row, name: 'ของสมมติ ข' }, { ...row, unit: 'กล่อง' }, { ...row, barcode: null },
  ]
  for (const each of bad) expect([each, isAdded(each), withAdded([], [each])]).toEqual([each, false, []])
  expect(withAdded([], [row])[0]!.product).toMatchObject({ kind: 'drug', legalClass: 'dangerous', hasIngredient: null })
  expect(classesToState.map(([code]) => code)).not.toContain('unknown')
})

test('POS-03/S111 the drug that the server made of it does not stop the one of this device, and any other does', () => {
  const { its, drug, proof } = example()
  const row = { ...its, drug: { ...drug, proof: { event: proof.event, content: classText(its, drug) } } }
  const real = (more: Partial<ProductInShop['product']> = {}, tillId = uuidOf(row.id)) => { const here = asProduct(row); return { ...ofServer(17), tillId, product: { ...here.product, ...more }, units: [{ ...here.units[0]!, id: 170 }] } }
  const stops = (product: ProductInShop) => withAdded([product], [row]).find(({ id }) => id === row.id)!.cannotSellBecause.length > 0
  expect([real(), real({ needsPharmacist: true }), real({ namedLikeDrug: true }), real({ legalClass: 'special' }), real({}, uuidOf(newId()))].map(stops)).toEqual([false, true, true, true, true])
})
