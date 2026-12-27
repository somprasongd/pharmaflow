// @vitest-environment happy-dom
import { expect, test } from 'vitest'
import { catalogueOf, type SaleProduct } from './products'

// Every name and number here is made up.
const [one, two, three, four] = ['2000000000022', '2000000000039', '2000000000046', '2000000000053']
let last = 0
const product = (tradeName: string, more: Partial<SaleProduct> = {}): SaleProduct => ({
  id: ++last, tradeName, nameTh: null, genericName: null, otherNames: [], strengthText: null, cannotSellBecause: [],
  stock: { sellable: 5, expired: 0, keptApart: 0 }, timesSold: 0, units: [], ...more,
})
const unit = (name: string, barcode: string, isConfirmed = true, id = 1) => ({ id, name, factor: 1, barcodes: [{ barcode, isConfirmed }] })
const found = (products: SaleProduct[], typed: string) => catalogueOf(products).search(typed).hits.map(({ product: { tradeName }, isNear }) => (isNear ? `~${tradeName}` : tradeName))

const madeup = product('Madeupol', { nameTh: 'ยาสมมติน้ำแก้ว', genericName: 'fakecillin', otherNames: ['Old Sham', 'ชื่อเดิมสมมติ'] })
const other = product('Shamvita B12', { nameTh: 'ของสมมติ' })

test.each([
  ['madeup', ['Madeupol']], ['EUPOL', ['Madeupol']], ['น้ำแก้ว', ['Madeupol']], ['Fakecil', ['Madeupol']], ['old sham', ['Madeupol']], ['ชื่อเดิม', ['Madeupol']],
  ['sham', ['Madeupol', 'Shamvita B12']], ['sham  fake', ['Madeupol']], ['sham absent', []], ['b12', ['Shamvita B12']], ['b1', []], [' ', []], ['-', []], ['', []],
])('POS-01/S1 %j finds %j', (typed, names) => {
  expect(found([madeup, other], typed)).toEqual(names)
})

test.each([
  ['ทฟกำีย', 'Madeupol', 'madeup'], ['โฟกำ', 'Fadeless', 'Fade'], ['l,,9bohe', 'Madeupol', 'สมมติน้ำ'], ["-v'l,", 'Shamvita B12', 'ของสม'], ['ห้ฟท ิ/จ', 'B20 Sham', 'sham b20'],
])('POS-01/S2 the other layout: %s', (typed, name, searched) => {
  const products = [product('Fadeless'), product('B20 Sham'), madeup, other]
  const { hits, searched: read } = catalogueOf(products).search(typed)
  expect([hits.map((hit) => hit.product.tradeName), hits.some((hit) => hit.isNear), read]).toEqual([[name], false, searched])
})
test('POS-01/S2 what stands there is searched first', () => {
  const { hits, searched } = catalogueOf([product('กำไลสมมติ'), product('deco sham')]).search('กำ') // the keys of de
  expect([hits.map((hit) => hit.product.tradeName), searched]).toEqual([['กำไลสมมติ'], 'กำ'])
})

test.each([
  ['madeupox', ['~Madeupol']], ['nadeupol', ['~Madeupol']], ['madupol', ['~Madeupol']], ['madeeupol', ['~Madeupol']], ['madueupol', ['~Madeupol']],
  ['maedupol', ['~Madeupol']], ['madepuol', ['~Madeupol']], ['madeuplo', ['~Madeupol']], ['ยาสมนติ', ['~Madeupol']], ['madeu', ['Madeupol']],
  ['madex', []], ['nadeupox', []], ['madxxpol', []], ['shamvita b13', []], ['shamvitab12', ['~Shamvita B12']],
])('POS-01/S3 %s finds %j', (typed, names) => {
  expect(found([madeup, other], typed)).toEqual(names)
})
test('POS-01/S3 a wrong letter on the wrong keyboard', () => {
  expect(found([madeup, other], 'ทฟกำีนส')).toEqual(['~Madeupol']) // madeuol
})

test.each(['นำ้แก้ว', 'น\u0e49\u0e4d\u0e32แก้ว', 'น\u0e4d\u0e49\u0e32แก้ว', 'น้ำเเก้ว'])('POS-01/S4 %s is the same word', (typed) => {
  expect(found([madeup, other], typed)).toEqual(['Madeupol'])
})
test('POS-01/S4 a vowel and a tone mark, in the name and in what is typed', () => {
  expect(found([product('ที่สมมติ')], 'ท\u0e48\u0e35')).toEqual(['ที่สมมติ'])
  expect(found([product('ท\u0e48\u0e35สมมติ')], 'ที่')).toEqual(['ท\u0e48\u0e35สมมติ'])
})

test('POS-01/S5 the order, whatever order they came in', () => {
  const out = { sellable: 0, expired: 0, keptApart: 0 }
  const products = [
    product('Shamexx in, often', { timesSold: 9 }), product('Shamexa in, often', { timesSold: 9 }), product('Shamexa in', { timesSold: 2 }), product('Shamexa in, sales not known', { timesSold: null }),
    product('Shamexa not known', { stock: null, timesSold: 99 }), product('Shamexa out, often', { stock: out, timesSold: 99 }), product('Shamexa out b', { stock: out }), product('Shamexa out b', { stock: out }),
  ]
  const wanted = [1, 2, 3, 4, 5, 6, 7, 0].map((i) => products[i]?.id)
  for (const list of [products, products.toReversed()]) expect(catalogueOf(list).search('shamexa').hits.map((hit) => hit.product.id)).toEqual(wanted)
  const { hits, isMore } = catalogueOf(products).search('shamexa', 2)
  expect([hits.map((hit) => hit.product.id), isMore]).toEqual([wanted.slice(0, 2), true])
  expect(catalogueOf(products).search('shamexa', 8).isMore).toBe(false)
})

const strengths = ['5 mg', '25 mg', '500 mg', '1.5 mg', null, '5 มก.', '250 mg/5 ml', '1,000 mg'].map((strengthText) => product('Shamstrong', { strengthText }))
test.each([
  ['shamstrong', ['5 mg', '25 mg', '500 mg', '1.5 mg', null, '5 มก.', '250 mg/5 ml', '1,000 mg'], []], ['shamstrong 5 mg', ['5 mg', '5 มก.'], [null]], ['Shamstrong 5มก.', ['5 mg', '5 มก.'], [null]],
  ['shamstrong500', ['500 mg'], [null]], ['shamstrong 1000mg', ['1,000 mg'], [null]], ['shamstrong 250mg/5ml', ['250 mg/5 ml'], [null]],
  ['shamstrong 0.5 g', [], ['5 mg', '25 mg', '500 mg', '1.5 mg', null, '5 มก.', '250 mg/5 ml', '1,000 mg']], ['25mg', ['25 mg'], []], ['shamstrong 7', [], [null]],
])('POS-01/S6 %s: these are it %j, these may be %j', (typed, same, near) => {
  const { hits } = catalogueOf(strengths).search(typed)
  const of = (isNear: boolean) => hits.filter((hit) => hit.isNear === isNear).map((hit) => hit.product.strengthText)
  expect([new Set(of(false)), new Set(of(true)), hits.length]).toEqual([new Set(same), new Set(near), same.length + near.length])
})

test.each([['1/2 mg', '2 mg', true], ['1-1/2 mg', '1/2 mg', true], ['1/2 mg', '1/2 mg', false], ['5/160 mg', '160 mg', false]])('POS-01/S6 the strength %s for %s is near: %s', (strengthText, typed, isNear) => {
  expect(catalogueOf([product('Sham', { strengthText })]).search(`sham ${typed}`).hits).toMatchObject([{ isNear }])
})

test.each([
  [{ sellable: 3, expired: 2, keptApart: 1 }, 'in', true, true], [{ sellable: 0, expired: 0, keptApart: 0 }, 'out', false, false],
  [{ sellable: 0, expired: 2, keptApart: 0 }, 'out', true, false], [{ sellable: 0, expired: 0, keptApart: 1 }, 'out', false, true], [null, 'unknown', null, null],
] as const)('POS-01/S7 stock %j is %s', (stock, is, hasExpired, hasKeptApart) => {
  expect(catalogueOf([product('Sham', { stock })]).search('sham').hits).toMatchObject([{ stock: is, hasExpired, hasKeptApart }])
})

test('POS-01/S8 what is suspended or not sold in this shop does not show', () => {
  const products = (['suspended', 'not_in_shop', 'kind_unknown'] as const).map((why) => product(`Madeupol ${why}`, { cannotSellBecause: [why], units: [unit('box', one)] }))
  for (const typed of ['madeupol', 'nadeupol', one]) expect(catalogueOf(products).search(typed).hits.map((hit) => hit.product.cannotSellBecause)).toEqual([['kind_unknown']])
})

const box = product('Box Sham', { units: [unit('strip', one, true, 1), unit('box', two, true, 2)] })
const unseen = product('Unseen Sham', { units: [unit('strip', three, false)] })
test.each([[one, true], [`0${two}`, true], ['2000 0000 0002 2', true], ['/จจจจจจจจจจ//', true], [one.slice(0, -1), false], [`${one}0`, false], [three, false]])('POS-01/S9 the barcode %s in the field: %s', (typed, isThere) => {
  expect(found([box, unseen], typed)).toEqual(isThere ? ['Box Sham'] : [])
})

test('POS-01/S10 a barcode is a product and a unit', () => {
  const catalogue = catalogueOf([box, product('Coded Sham', { units: [unit('bag', 'PFA-000123')] })])
  for (const [code, name, of] of [[one, 'Box Sham', 'strip'], [two, 'Box Sham', 'box'], [`0${two}`, 'Box Sham', 'box'], ['PFA-000123', 'Coded Sham', 'bag']] as const)
    expect(catalogue.scan(code)).toMatchObject({ is: 'found', place: { product: { tradeName: name }, unit: { name: of }, because: [] } })
})

test('POS-01/S11 a number on more than one is a choice, also when only one can be sold', () => {
  const twice = product('Twice Sham', { units: [unit('strip', four, true, 1), unit('box', `0${four}`, true, 2)] })
  const stopped = product('Stopped Sham', { cannotSellBecause: ['suspended'], units: [unit('box', one)] })
  const catalogue = catalogueOf([box, twice, stopped])
  expect(catalogue.scan(four)).toMatchObject({ is: 'choose', places: [{ unit: { name: 'strip' } }, { unit: { name: 'box' } }] })
  expect(catalogue.scan(one)).toMatchObject({ is: 'choose', places: [{ product: { tradeName: 'Box Sham' }, because: [] }, { product: { tradeName: 'Stopped Sham' }, because: ['suspended'] }] })
  // The same number twice on one unit is one.
  expect(catalogueOf([product('Sham', { units: [{ id: 1, name: 'box', factor: 1, barcodes: [{ barcode: one, isConfirmed: false }, { barcode: `0${one}`, isConfirmed: true }] }] })]).scan(one)).toMatchObject({ is: 'found', place: { because: [] } })
})

test.each([
  [[], false, ['barcode_not_confirmed']], [['suspended'], true, ['suspended']], [['not_in_shop'], true, ['not_in_shop']], [['kind_unknown', 'suspended'], false, ['suspended', 'barcode_not_confirmed']],
] as const)('POS-01/S12 %j, confirmed %s: refused because %j', (cannotSellBecause, isConfirmed, because) => {
  expect(catalogueOf([product('Sham', { cannotSellBecause, units: [unit('box', one, isConfirmed)] })]).scan(one)).toMatchObject({ is: 'refused', place: { product: { tradeName: 'Sham' }, unit: { name: 'box' }, because } })
})
test('POS-01/S12 another reason is for the gates, and nobody knows the number', () => {
  const catalogue = catalogueOf([product('Sham', { cannotSellBecause: ['kind_unknown'], units: [unit('box', one)] })])
  expect(catalogue.scan(one)).toMatchObject({ is: 'found', place: { product: { cannotSellBecause: ['kind_unknown'] } } })
  for (const code of [two, one.slice(0, -1), '']) expect(catalogue.scan(code)).toEqual({ is: 'unknown', code })
})

test('POS-01/S15 some products change', () => {
  const read: number[] = []
  const watched = (p: SaleProduct) => Object.defineProperty({ ...p }, 'tradeName', { get: () => { read.push(p.id); return p.tradeName } })
  const [stays, changes, goes] = [product('Stays Sham'), product('Before Sham', { units: [unit('box', one)] }), product('Goes Sham', { units: [unit('box', two)] })].map(watched) as [SaleProduct, SaleProduct, SaleProduct]
  const catalogue = catalogueOf([stays, changes, goes])
  read.length = 0
  catalogue.change([product('After Sham', { id: changes.id, units: [unit('box', three)] }), product('New Sham', { units: [unit('box', four)] })], [goes.id])
  expect(read).toEqual([])
  expect(catalogue.search('sham').hits.map((hit) => hit.product.tradeName)).toEqual(['After Sham', 'New Sham', 'Stays Sham'])
  expect([one, two, three, four].map((code) => catalogue.scan(code).is)).toEqual(['unknown', 'unknown', 'found', 'found'])
})

test('POS-01/S16 ten thousand products are read once', () => {
  let reads = 0
  const products = Array.from({ length: 10_000 }, (_, i) => Object.defineProperty(product('', { units: i === 7_000 ? [unit('box', one)] : [] }), 'tradeName', { get: () => { reads++; return `Sham number${String.fromCharCode(97 + (i % 26), 97 + (Math.floor(i / 26) % 26), 97 + Math.floor(i / 676))}` } }))
  const catalogue = catalogueOf(products)
  const before = reads
  const { hits } = catalogue.search('sham numberabc') // and those with one other letter
  expect([hits[0]?.product.id, hits.filter((hit) => !hit.isNear).length, catalogue.search('sham').isMore]).toEqual([products[26 + 2 * 676]?.id, 1, true])
  expect(catalogue.scan(one)).toMatchObject({ is: 'found', place: { product: { id: products[7_000]?.id } } })
  expect([before, reads]).toEqual([10_000, 10_000])
})
