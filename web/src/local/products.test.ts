// @vitest-environment happy-dom
import { expect, test } from 'vitest'
import { catalogueOf, type SaleProduct } from './products'

// Every name and number here is made up.
const [one, two, three, four] = ['2000000000022', '2000000000039', '2000000000046', '2000000000053']
let last = 0
const product = (tradeName: string, more: Partial<SaleProduct> = {}): SaleProduct => ({
  id: ++last, tradeName, nameTh: null, genericName: null, otherNames: [], strengthText: null, dosageForm: null, cannotSellBecause: [],
  stock: { sellable: 5, expired: 0, keptApart: 0 }, timesSold: 0, units: [], ...more,
})
const unit = (name: string, barcode: string, isConfirmed = true, id = 1) => ({ id, name, factor: 1, barcodes: [{ barcode, isConfirmed }] })
const found = (products: SaleProduct[], typed: string) => catalogueOf(products).search(typed).hits.map(({ product: { tradeName }, nearBecause }) => (nearBecause.length ? `~${tradeName}` : tradeName))

const madeup = product('Madeupol', { nameTh: 'ยาสมมติน้ำแก้ว', genericName: 'fakecillin', otherNames: ['Old Sham', 'ชื่อเดิมสมมติ'] })
const other = product('Shamvita B12', { nameTh: 'ของสมมติ' })

test.each([
  ['madeup', ['Madeupol']], ['EUPOL', ['Madeupol']], ['น้ำแก้ว', ['Madeupol']], ['Fakecil', ['Madeupol']], ['old sham', ['Madeupol']], ['ชื่อเดิม', ['Madeupol']],
  ['sham', ['Shamvita B12', 'Madeupol']], ['sham  fake', ['Madeupol']], ['sham absent', []], ['b12', ['Shamvita B12']], ['b1', []], [' ', []], ['-', []], ['', []],
])('POS-01/S1 %j finds %j', (typed, names) => {
  expect(found([madeup, other], typed)).toEqual(names)
})

test.each([
  ['ทฟกำีย', 'Madeupol', 'madeup'], ['โฟกำ', 'Fadeless', 'Fade'], ['l,,9bohe', 'Madeupol', 'สมมติน้ำ'], ["-v'l,", 'Shamvita B12', 'ของสม'], ['ห้ฟท ิ/จ', 'B20 Sham', 'sham b20'],
])('POS-01/S2 the other layout: %s', (typed, name, searched) => {
  const products = [product('Fadeless'), product('B20 Sham'), madeup, other]
  const { hits, searched: read } = catalogueOf(products).search(typed)
  expect([hits.map((hit) => hit.product.tradeName), hits.map((hit) => hit.nearBecause), read]).toEqual([[name], [['other_layout']], searched])
})
test('POS-01/S2 what stands there comes first, also when it is only near, and one letter finds nothing', () => {
  const { hits, searched } = catalogueOf([product('กำไลสมมติ'), product('deco sham')]).search('กำ') // the keys of de
  expect([hits.map((hit) => hit.product.tradeName), searched]).toEqual([['กำไลสมมติ'], 'กำ'])
  expect(found([product('o sham'), product('d sham')], 'นม')).toEqual([]) // o and a comma
  expect(found([product('o sham'), product('d sham')], 'กบ')).toEqual([])
  for (const typed of ['ห้ฟท แ', 'ห้ฟท แ ถจจ', 'ถจจ ทเ']) { // sham c, sham c 500 and 500 mg
    expect(found([product('Sham C', { strengthText: '500 mg' }), product('Fadeless')], typed), typed).toEqual(['~Sham C'])
  }
})

test.each([
  ['madeupox', ['~Madeupol']], ['nadeupol', ['~Madeupol']], ['madupol', ['~Madeupol']], ['madeeupol', ['~Madeupol']], ['madueupol', ['~Madeupol']],
  ['maedupol', ['~Madeupol']], ['madepuol', ['~Madeupol']], ['madeuplo', ['~Madeupol']], ['ยาสมนติ', ['~Madeupol']], ['madeu', ['Madeupol']],
  ['madex', []], ['nadeupox', []], ['madxxpol', []], ['shamvita b13', []], ['xb123457', []], ['shamvitab12', ['Shamvita B12']],
])('POS-01/S3 %s finds %j', (typed, names) => {
  expect(found([madeup, other, product('XB123456')], typed)).toEqual(names)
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

// What the hits of sham and a strength say: '' is exactly it.
const same = '', unclear = 'strength_unclear', differs = 'strength_differs'
test.each([
  ['0.5 mg', [['.5', same], ['0.5', same], ['.5 mg', same], ['0.50mg', same], ['500 mcg', same], ['0.5 mcg', differs], ['5 mg', differs]]],
  ['.5 mg', [['0.5 mg', same], ['.5mg', same], ['5 mg', differs], ['5', differs]]],
  ['2.5 mg', [['.5 mg', differs], ['.5', differs], ['5 mg', differs], ['2.5', same], ['2·5 mg', same], ['25 mg', differs]]],
  ['10.5 mg', [['.5 mg', differs], ['0.5', differs]]], ['1.25 mg', [['.25 mg', differs], ['.25', differs], ['25', differs]]],
  ['2·5 mg', [['5 mg', differs], ['5', differs], ['2.5 mg', same]]],
  ['1/2 mg', [['2 mg', unclear], ['2', unclear], ['1 mg', unclear], ['1/2 mg', same], ['½ mg', same], ['0.5 mg', unclear]]],
  ['1⁄2 mg', [['2 mg', unclear], ['1/2 mg', same]]], ['½ mg', [['2 mg', unclear], ['1/2 mg', same]]], ['1½ mg', [['1/2 mg', unclear], ['12 mg', unclear], ['1 1/2 mg', same]]], ['1-1/2 mg', [['1/2 mg', unclear]]],
  ['1 500 mg', [['500 mg', unclear], ['500', unclear], ['1500 mg', unclear]]], ['1,500 mg', [['1500 mg', same], ['1500', same], ['500 mg', differs], ['500', differs]]], ['1,5 mg', [['5 mg', unclear], ['15 mg', unclear]]],
  ['5-10 mg', [['10 mg', unclear], ['5', unclear], ['5–10 mg', same]]],
  ['400 mg + 80 mg', [['400/80', same], ['400/80 mg', same], ['400mg/80mg', same], ['400+80', same], ['400', same], ['400 mg', unclear], ['80/400', unclear], ['800/160', differs]]],
  ['875/125 mg', [['875 mg + 125 mg', same], ['875 mg', unclear]]], ['5/160 mg', [['160', same], ['160 mg', unclear], ['60', differs]]],
  ['100 mg/ml', [['100 mg/1 mL', same], ['100mg/ml', same], ['100', same], ['100 mg', unclear], ['100 mg/5 ml', unclear]]], ['100 mg/1 mL', [['100 mg/ml', same]]],
  ['250 mg/5 mL', [['250/5', same], ['250mg/5ml', same], ['250 mg', unclear], ['5', unclear], ['5 mg', differs], ['60 ml', unclear]]],
  ['500 mg', [['500มก.', same], ['500 mcg', differs], ['0.5 g', same], ['500', same], ['500m', unclear], ['50', differs], ['5 %', unclear], ['500 mg/tab', unclear]]], ['500 มก.', [['500mg', same]]], ['1 gram', [['1000 mg', same], ['1 g', same]]],
  ['500 mcg', [['500 mg', differs], ['0.5 mg', same]]], ['0.1 %', [['0.1%', same], ['.1%', same], ['1%', differs], ['0.1% w/w', same], ['0.1 mg', unclear]]], ['0.1 % w/w', [['0.1%', same], ['0.1% w/v', unclear]]],
  ['5 ~ 10 mg', [['10 mg', unclear], ['5', unclear]]], ['5 to 10 mg', [['10 mg', unclear]]], ['10^6 iu', [['6 iu', unclear]]], ['1:1000', [['1000', unclear]]], ['5 mg/vial', [['5 mg', unclear]]], ['1. 5 mg', [['5 mg', unclear]]],
  ['5/2.5 mg', [['5', same], ['2.5', same]]], ['5/10 mg', [['5', same], ['10/5 mg', unclear], ['10/5', unclear], ['5 mg + 10 mg', same]]], ['2.5/10 mg', [['2.5', same]]], ['3/4 mg', [['4', unclear]]], ['25 mcg/h', [['25', same], ['25 mcg/hr', same], ['25 mcg', unclear]]],
  ['5 mg (as 6 mg salt)', [['5 mg (as 6 mg salt)', same], ['5 mg', unclear]]], ['500mg 10', [['500 mg 10', same], ['500 mg', same], ['1 mg 10', differs]]],
  [null, [['5 mg', unclear], ['5', unclear]]], ['made up', [['5 mg', unclear]]],
] as const)('POS-01/S6 the strength %s', (strengthText, typed) => {
  const catalogue = catalogueOf([product('Sham', { strengthText })])
  expect(typed.map(([q]) => [q, ...catalogue.search(`sham ${q}`).hits.map((hit) => hit.nearBecause.join())])).toEqual(typed)
})
test.each([
  ['Sham 1/2 mg', '2 mg', unclear], ['Sham 1/2 mg', '1/2 mg', same], ['Sham 1 1/2 GR.', '2 gr', unclear], ['Sham 1 1/2 GR.', '1 gr', unclear], ['Sham 2.5 mg', '.5 mg', differs], ['Sham 500 mg', '500 mg', same], ['Sham500', '500', same], ['Sham 500', '500 mg', unclear],
  ['Sham 250 mg 60 ml', '250 mg', same], ['Sham 3m', '3m', same], ['Sham 3m', '3', unclear], ['Sham no.5', '5', unclear], ['Sham 1. 5 mg', '1.5 mg', unclear], ['Sham 3', '3', same], ['Sham 3', '5', unclear],
])('POS-01/S6 the strength in the name %s, and %s', (name, typed, because) => {
  expect(catalogueOf([product(name)]).search(`sham ${typed}`).hits.map((hit) => hit.nearBecause.join())).toEqual([because])
})
test('POS-01/S6 the name does not count against the strength, but may say how much is in the bottle', () => {
  const catalogue = catalogueOf([product('Sham 5 mg 60 ml', { strengthText: '10 mg' }), product('Sham 5 mg', { strengthText: '10' })])
  expect(['5 mg', '10 mg', '60 ml'].map((q) => catalogue.search(`sham ${q}`).hits.map((hit) => [hit.product.strengthText, hit.nearBecause.join()]))).toEqual([
    [['10', same], ['10 mg', differs]], [['10 mg', same], ['10', unclear]], [['10 mg', same], ['10', unclear]],
  ])
})
test('POS-01/S6 the right strength comes first, though it is out and sold less', () => {
  const right = product('Sham', { strengthText: '0.5 mg', dosageForm: 'made-up form', stock: { sellable: 0, expired: 0, keptApart: 0 } })
  const all = [product('Sham', { strengthText: '2.5 mg', timesSold: 9 }), product('Sham', { timesSold: 99 }), right]
  const { hits } = catalogueOf(all).search('sham .5 mg')
  expect([hits.length, hits[0]?.product, hits.map((hit) => hit.nearBecause.length)]).toEqual([3, right, [0, 1, 1]])
  // The same on the wrong keyboard, where all are near: the fewer reasons the better.
  expect(catalogueOf(all).search('ห้ฟท จใถ ทเ').hits.map((hit) => [hit.product === right, hit.nearBecause.length])).toEqual([[true, 1], [false, 2], [false, 2]])
  // Without a name only what has the strength, or it as a part.
  expect(catalogueOf([...all, product('Sham', { strengthText: '0.5 mg + 5 mg' })]).search('.5 mg').hits.map((hit) => hit.product.strengthText)).toEqual(['0.5 mg', '0.5 mg + 5 mg'])
})

type Row = [tradeName: string, more?: Partial<SaleProduct>]
const mg = (strengthText: string) => ({ strengthText })
test.each<[string, Row[]]>([
  // The whole name, then what begins with every word, then the middle of a word or the name of the drug.
  ['trial b', [['Trial B'], ['Trial Bee'], ['Pretrial B']]], ['TRIAL  b', [['Trial B'], ['B-Trial'], ['Trial AB']]], ['fakecillin', [['Fakecillin Sham'], ['Trial', { genericName: 'fakecillin' }]]],
  ['trial b', [['Sham', { nameTh: 'Trial B' }], ['Trial B Extra']]], 
  // Another brand and a mixture have in them what is the whole name of this one.
  ['fakecillin', [['Fakecillin', { otherNames: ['fakecillin'] }], ['Fakecillin Sham', { otherNames: ['fakecillin'] }], ['Combo', { otherNames: ['fakecillin', 'madeupin'] }]]],
  // With the strength, also when it is written in another way.
  ['trial 500 mg', [['Trial', mg('500 mg')], ['Trial Plus', mg('500 mg')], ['Pretrial', mg('500 mg')]]], ['trial 500', [['Trial', mg('500 mg')], ['Trial Plus', mg('500 mg')]]], ['.5 g trial', [['Trial', mg('500 mg')], ['Trial Plus', mg('500 mg')]]],
  ['trial 500', [['Trial Plus', mg('500 mg')], ['Trial Plus', { genericName: 'fakecillin 500 mg' }]]], ['made', [['Sham', mg('made up')], ['Unmade']]],
  // The whole strength, in the name or beside it, comes before a mixture with that number in it and before another name.
  ...[['Trial 500 mg'], ['Trial 500'], ['Trial 500 mg', mg('500 mg')], ['Trial', mg('500 mg')], ['Trial 0.5 g', mg('500 mg')], ['Trial', { genericName: 'fakecillin 500 mg' }], ['Trial (500 mg)', mg('500 mg/5 mL')], ['Trial 500 mg 60 ml']]
    .flatMap((first) => [['Trial', mg('500/125 mg')], ['Trial Plus', mg('500 mg')]].map((then): [string, Row[]] => ['trial 500', [first as Row, then as Row]])),
  ['trial 500 mg', [['Trial', { genericName: 'fakecillin 500 mg' }], ['Trial Plus', mg('500 mg')]]], ['trial .5 g', [['Trial 500 mg'], ['Trial Plus', mg('500 mg')]]], ['trial 500/125', [['Trial', mg('500 mg + 125 mg')], ['Trial Plus', mg('500/125 mg')]]],
  // Without a strength the name as it is comes before the same name with a strength in it, and that before another name.
  ['trial', [['Trial', mg('125 mg')], ['Trial 500 mg'], ['Trial Plus']]],
  // The name to the letter, of one that has more in it than its name says.
  ['trial 500', [['Trial', mg('500 mg')], ['Trial 500', mg('500/125 mg')], ['Trial Plus', mg('500 mg')]]], ['trial 60 ml', [['Trial 60 ml', mg('5 mg')], ['Trial Plus 60 ml', mg('5 mg')]]],
  // A number in a word, and a sign in it. No sign and no letter of the pattern does anything else.
  ['b1', [['Trial B1'], ['Trial AB1']]], ['co-tri', [['Co-Trial'], ['Eco-Trial']]], ['a.b{x}', [['Trial A.B{X}'], ['TrialA.B{X}']]],
  // Thai: the beginning of the name, or after a space or a sign. Nobody guesses where a word begins, and a vowel or a tone is no sign.
  ['สมมติ', [['สมมติ'], ['สมมติแก้ว'], ['ยาสมมติ']]], ['สมมติ', [['ยา (สมมติ) ก'], ['ยาสมมติ']]], ['สมมติ', [['ยา สมมติ'], ['ที่สมมติ']]],
  ['สมมติ 500 มก.', [['Trial', { nameTh: 'สมมติ 500 มก.' }], ['สมมติ พลัส', mg('500 mg')]]], ['สมมติ 500', [['Trial', { nameTh: 'สมมติ 500 มก.', ...mg('500 mg') }], ['สมมติ พลัส', mg('500 mg')]]],
])('POS-01/S41 %s: the nearer name comes first, though it is out and sold less: %j', (typed, rows) => {
  const wanted = rows.map(([name, more], i) => product(name, { stock: { sellable: i, expired: 0, keptApart: 0 }, timesSold: i, ...more }))
  const { hits } = catalogueOf(wanted.toReversed()).search(typed)
  expect(hits.map((hit) => [hit.product.id, hit.nearBecause, hit.stock])).toEqual(wanted.map(({ id }, i) => [id, [], i ? 'in' : 'out']))
})
/** Each sells more than the one before it. */
const namesOf = (rows: Row[], typed: string) => catalogueOf(rows.map(([name, more], i) => product(name, { timesSold: i, ...more }))).search(typed).hits.map(({ product: { tradeName }, nearBecause }) => [tradeName, nearBecause.join()])
test('POS-01/S41 what is only near stays behind, one that is stopped is no hit, and the other layout has the same order', () => {
  expect(namesOf([['Trial', mg('250 mg')], ['Pretrial', mg('500 mg')]], 'trial 500 mg')).toEqual([['Pretrial', same], ['Trial', differs]])
  expect(namesOf([['Madeupol'], ['Pre madeupox']], 'madeupox')).toEqual([['Pre madeupox', same], ['Madeupol', 'name']])
  expect(namesOf([['Trial', { cannotSellBecause: ['suspended'] }], ['Trial Bee']], 'trial')).toEqual([['Trial Bee', same]])
  expect(namesOf([['Trial'], ['Trial Bee'], ['Pretrial']], 'ะพรฟส')).toEqual([['Trial', 'other_layout'], ['Trial Bee', 'other_layout'], ['Pretrial', 'other_layout']])
})

test.each<[string, Row[]]>([
  // The strength beside the name is written in another way, says nothing, or is another one.
  ['trial 0.9%', [['Trial 0.9%', mg('0.9 g/100 mL')], ['Trial', mg('0.9 %')]]], ['trial 500 mg.', [['Trial 500 mg.', mg('500 mg/2 mL')], ['Trial', mg('500 mg')], ['Pre Trial 500 mg.']]], ['trial 1:1000', [['Trial 1:1000', mg('1 mg/1 mL')], ['Trial 1:1000 Plus']]],
  ['trial 3%', [['Trial 3%'], ['3% Trial']]], ['trial (275 mg)', [['Trial (275 mg)', mg('250 mg')], ['Trial', mg('275 mg')]]], ['สมมติ 0.9%', [['Sham', { nameTh: 'สมมติ 0.9%', ...mg('0.9 g/100 mL') }], ['สมมติ', mg('0.9 %')]]],
  // To the letter, then but for a space, then the same name with that strength.
  ['trial-s', [['Trial-S'], ['Trial - S']]], ['trial - s', [['Trial - S'], ['Trial-S']]], ['บี6 - 50', [['Sham', { nameTh: 'บี6 - 50' }], ['Sham', { nameTh: 'บี 6 - 50' }]]], ['trial 500mg', [['Trial 500 mg', mg('500 mg/2 mL')], ['Trial', mg('500 mg')]]],
])('POS-01/S42 %s: all of a name is that product, though it is out and sold less: %j', (typed, rows) => {
  const wanted = rows.map(([name, more], i) => product(name, { stock: { sellable: i, expired: 0, keptApart: 0 }, timesSold: i, ...more }))
  const { hits } = catalogueOf(wanted.toReversed()).search(typed)
  expect([hits[0]?.nearBecause, hits.map((hit) => hit.product.id)]).toEqual([[], wanted.map(({ id }) => id)])
})
test('POS-01/S43 one name on more than one, and a strength or a name that is not all of it', () => {
  expect(namesOf([['Trial 5 mg', mg('5 mg/1 mL')], ['Trial 5 mg', mg('10 mg')]], 'trial 5 mg')).toEqual([['Trial 5 mg', same], ['Trial 5 mg', same]])
  // The one whose strength is that of the name, though it is out and sold less. Two that say the same are in the order of S5.
  const strengthsOf = (rows: Partial<SaleProduct>[]) => catalogueOf(rows.map((more, i) => product('Trial 5 mg', { stock: { sellable: i, expired: 0, keptApart: 0 }, timesSold: i, ...more }))).search('trial 5 mg').hits.map((hit) => [hit.product.strengthText, hit.nearBecause.join()])
  expect(strengthsOf([mg('5 mg'), mg('5 mg/1 mL'), {}, mg('10 mg')])).toEqual([['5 mg', same], ['5 mg/1 mL', same], [null, same], ['10 mg', same]])
  expect(strengthsOf([mg('5 mg'), mg('5000 mcg')])).toEqual([['5000 mcg', same], ['5 mg', same]])
  for (const both of ['500/125 mg', '500-125 mg']) expect(namesOf([['Trial', mg('500 mg')], ['Trial 500', mg(both)]], 'trial 500'), both).toEqual([['Trial', same], ['Trial 500', same]])
  for (const typed of ['trial 250 mg', 'trial 5 mg', 'tria 0.9%']) expect(namesOf([['Trial 0.9%', mg('0.9 g/100 mL')], ['Trial 5 mg extra', mg('10 mg')]], typed).filter(([, why]) => why === same), typed).toEqual([])
})
test('POS-01/S44 all of any name of an ingredient is that one, and another name of a product is not its own', () => {
  const both = [product('Shamine', { otherNames: ['shamine 95% granule', 'shamine:sham (1:1)'] }), product('Shamine 95%', { otherNames: ['pre shamine 95% granule'], timesSold: 9 })]
  const ofThem = catalogueOf(both, { areOthersOwn: true })
  for (const [typed, first] of [['shamine 95% granule', 0], ['shamine:sham (1:1)', 0], ['shamine 95%', 1]] as const) expect(ofThem.search(typed).hits[0], typed).toMatchObject({ product: { id: both[first]!.id }, nearBecause: [] })
  expect(namesOf([['Combo', { otherNames: ['trial 1%'] }], ['Trial 1%', { stock: null }]], 'trial 1%')[0]).toEqual(['Trial 1%', same])
})

test.each([
  [{ sellable: 3, expired: 2, keptApart: 1 }, 'in', true, true], [{ sellable: 0, expired: 0, keptApart: 0 }, 'out', false, false],
  [{ sellable: 0, expired: 2, keptApart: 0 }, 'out', true, false], [{ sellable: 0, expired: 0, keptApart: 1 }, 'out', false, true], [null, 'unknown', null, null],
  [{ sellable: NaN, expired: 0, keptApart: 0 }, 'unknown', false, false],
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
  for (const [code, name, of] of [[one, 'Box Sham', 'strip'], [two, 'Box Sham', 'box'], [`0${two}`, 'Box Sham', 'box'], ['PFA-000123', 'Coded Sham', 'bag'], ['pfa-000123', 'Coded Sham', 'bag']] as const)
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

test('POS-01/S15 a number of two products stays with the other one, and an object that somebody changed leaves nothing behind', () => {
  const [a, b] = [product('A Sham', { units: [unit('box', one)] }), product('B Sham', { units: [unit('box', one)] })]
  const catalogue = catalogueOf([a, b])
  catalogue.change([], [a.id])
  expect(catalogue.scan(one)).toMatchObject({ is: 'found', place: { product: { id: b.id } } })
  b.units = [unit('box', two)]
  catalogue.change([b])
  expect([catalogue.scan(one).is, catalogue.scan(two).is]).toEqual(['unknown', 'found'])
})
test('POS-01/S17 a product with wrong data is left out and named, and the others are there', () => {
  const bad = (['cannotSellBecause', 'otherNames', 'units', 'tradeName'] as const).map((field) => ({ ...product('Bad Sham'), [field]: undefined }) as unknown as SaleProduct)
  const catalogue = catalogueOf([...bad, null as unknown as SaleProduct, box])
  expect(catalogue.wrong).toEqual([...bad, null])
  expect(catalogue.search('sham').hits.map((hit) => hit.product)).toEqual([box])
  // What it was before does not hold any more.
  const gone = { ...box, units: undefined } as unknown as SaleProduct
  expect(catalogue.change([gone, madeup])).toEqual([gone])
  expect([catalogue.scan(one).is, found([madeup], 'madeup'), catalogue.search('madeup').hits.length]).toEqual(['unknown', ['Madeupol'], 1])
})
test('POS-01/S18 a text that is too long finds nothing and says so', () => {
  const catalogue = catalogueOf([product('m'.repeat(300))])
  expect(catalogue.search('m'.repeat(100))).toMatchObject({ hits: [{}], isTooLong: false })
  for (const typed of ['m'.repeat(101), '1'.repeat(40_000)]) expect(catalogue.search(typed)).toMatchObject({ hits: [], isTooLong: true })
  expect(catalogue.search('1'.repeat(100)).hits).toEqual([])
})

test('POS-01/S16 ten thousand products are read once', () => {
  let reads = 0
  const products = Array.from({ length: 10_000 }, (_, i) => Object.defineProperty(product('', { units: i === 7_000 ? [unit('box', one)] : [] }), 'tradeName', { get: () => { reads++; return `Sham number${String.fromCharCode(97 + (i % 26), 97 + (Math.floor(i / 26) % 26), 97 + Math.floor(i / 676))}` } }))
  const catalogue = catalogueOf(products)
  const before = reads
  const { hits } = catalogue.search('sham numberabc') // and those with one other letter
  expect([hits[0]?.product.id, hits.filter((hit) => !hit.nearBecause.length).length, catalogue.search('sham').isMore]).toEqual([products[26 + 2 * 676]?.id, 1, true])
  expect(catalogue.scan(one)).toMatchObject({ is: 'found', place: { product: { id: products[7_000]?.id } } })
  expect([before, reads]).toEqual([10_000, 10_000])
})
