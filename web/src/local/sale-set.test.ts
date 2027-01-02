// @vitest-environment happy-dom
import { expect, test } from 'vitest'
import bottle from '../../../test/cases/bottle.json'
import file from '../../../test/cases/sale-set.json'
import { addProduct, newCart, setQuantity, type Around } from './cart'
import { checkCart } from './cart-check'
import { onDay, readSent, readSet, timed } from './sale-data'

const { productCount, lotCount, ...sent } = file.set

test('OFF-01/S44 OFF-01/S74 what the server sends is read without losing a field, and can be sold from', () => {
  const { data, wrong } = readSet(timed(file.set))
  expect(wrong).toBeNull()
  expect(data).toEqual(timed(sent))
  expect([data?.products.length, data?.lots.length, data?.serverTime]).toEqual([productCount, lotCount, Date.UTC(2026, 5, 15, 5)])
  const { products } = onDay(data!, '2026-06-15')
  expect([...products.values()].map(({ product, stock }) => [product.isForSale, stock])).toEqual([
    [false, null], [true, { sellable: 0, expired: 0, keptApart: 0 }], [true, { sellable: 12, expired: 1, keptApart: 7 }], [true, { sellable: 0, expired: 0, keptApart: 0 }], [false, null],
  ])
  expect(products.get(3)?.units.map(({ retiredAt, prices }) => [retiredAt, prices[2]?.startsAt])).toEqual([[null, Date.UTC(2099, 0, 1)], [null, undefined], [Date.UTC(2026, 2, 1), undefined]])
})

test('POS-07/S73 only a server that says so takes a prescription apart from the bill', () => {
  const takes = (said: unknown) => readSet(timed({ ...file.set, settings: { ...file.set.settings, takesPrescriptions: said } })).data?.settings.takesPrescriptions === true
  expect([true, false, undefined, null, 'yes', 1].map(takes)).toEqual([true, false, false, false, false, false])
})

test('OFF-01/S44 a time that is none is refused, and not read as another one', () => {
  for (const serverTime of ['2026-06-15', '2026-06-15T05:00:00', '5', '', 'soon', '2026-13-15T05:00:00Z', null]) {
    expect(readSet(timed({ ...file.set, serverTime })).wrong).toEqual([{ what: 'set', id: null, name: null, because: 'not_right', where: '.serverTime' }])
  }
})

test.each<[string, object, object]>([
  ['one product less than was said', { productCount: productCount + 1 }, { because: 'not_all', where: '.productCount' }], ['one lot more', { lotCount: lotCount - 1 }, { because: 'not_all', where: '.lotCount' }],
  ['no count', { productCount: undefined }, { because: 'not_all', where: '.productCount' }], ['one product twice', { products: [...file.set.products, file.set.products[0]] }, { what: 'product', because: 'twice', where: '.id' }],
  ['a time on 30 February', { serverTime: '2026-02-30T05:00:00Z' }, { because: 'not_right', where: '.serverTime' }], ['a lot until 30 February', { lots: [{ ...file.set.lots[0], expiresOn: '2026-02-30' }] }, { what: 'lot', because: 'not_right', where: '.expiresOn' }],
])('OFF-01/S52 not taken with %s, and it is told why', (_, more, why) => {
  expect(readSent(file.set).data).toEqual(timed(sent))
  expect(readSent({ ...file.set, ...more })).toMatchObject({ data: null, wrong: [why] })
})

/** The set with the bottle that the server sends, or with that and something else in it. */
const withBottle = (more = {}) => readSet(timed({ ...file.set, products: [{ ...bottle.product, ...more }, file.set.products[1]], lots: [] }))
const bottleIn = ({ data }: ReturnType<typeof withBottle>) => onDay(data!, '2026-06-15').products.get(bottle.product.id)!.product

test('POS-07/S38 how much is in a bottle comes from the server, and without it nobody knows and nobody guesses', () => {
  expect(bottleIn(withBottle()).bottleMl).toBe(60)
  for (const bottleMl of [null, undefined]) {
    const read = withBottle({ bottleMl, tradeName: 'Made-up Syrup 60 ml', strengthText: '15 mg/5 ml, 60 มล.' })
    expect([read.wrong, bottleIn(read).bottleMl, read.data?.products.length]).toEqual([null, null, 2])
  }
  for (const bottleMl of [0, -60, 60.5, '60']) expect(withBottle({ bottleMl }), String(bottleMl)).toMatchObject({ data: null, wrong: [{ id: bottle.product.id, because: 'not_right', where: '.bottleMl' }] })
})

test('POS-07/S39 of a made-up cough syrup of 60 ml three bottles pass gate 26, four do not, and without its size not even one', () => {
  const dextromethorphan = { id: 221, nameEn: 'Dextromethorphan', isGroup: false }
  const drugs = { ingredient: (id: number) => (id === 221 ? dextromethorphan : null), ofTopic: () => ({ warnings: [], gaps: [] }), inProduct: () => ({ known: 'complete', ingredients: [dextromethorphan], isConfirmed: true }) } as unknown as NonNullable<Around['drugs']>
  const stops = (quantity: number, { data } = withBottle()) => {
    const around: Around = { ...onDay({ ...data!, drugs: null }, '2026-06-15'), drugs, at: 1, person: { id: 1, seesCost: false, ceiling: 0, sellerPinAt: 1 }, isShiftOpen: true, staff: [], onDuty: [], posts: [], isOnCredit: false }
    const { cart } = addProduct(newCart('c', around), around, bottle.product.id, bottle.product.units[0]!.id)
    return checkCart(setQuantity(cart, around, 1, quantity).cart, around).stops.filter((stop) => stop.gate === 26).map((stop) => stop.because)
  }
  expect([stops(3), stops(4), stops(1, withBottle({ bottleMl: null }))]).toEqual([[], ['over_limit'], ['limit_liquid_uncountable']])
})

test('POS-03/S13 the number that this device made for a product is kept, a set without it can be used, and one that is no text is refused', () => {
  const [one, ...others] = file.set.products
  const read = (more: object) => readSet(timed({ ...file.set, products: [{ ...one, ...more }, ...others] }))
  const tillId = '00000000-0000-4000-8000-000000000001'
  expect(read({ tillId }).data?.products.map((p) => p.tillId)).toEqual([tillId, ...others.map(() => undefined)])
  expect(read({}).data?.products.some((p) => p.tillId)).toBe(false)
  expect(read({ tillId: 5 }).data).toBeNull()
})

test('OFF-01/S403 pictures, quick buttons and whether the shop shows pictures are kept, a set without them can be used, and wrong ones are refused', () => {
  const [one, two, ...others] = file.set.products
  const read = (first: object, second: object = {}, settings: object = {}) => readSet(timed({ ...file.set, settings: { ...file.set.settings, ...settings }, products: [{ ...one, ...first }, { ...two, ...second }, ...others] }))
  const { data } = read({ pictureId: 7 }, { isQuick: true }, { showPictures: false })
  expect(data?.settings.showPictures).toBe(false)
  expect(data?.products.slice(0, 3).map((p) => [p.pictureId, p.isQuick])).toEqual([[7, undefined], [undefined, true], [undefined, undefined]])
  const before = read({}, {}, { showPictures: undefined })
  expect([before.wrong, before.data?.settings.showPictures, before.data?.products.length]).toEqual([null, undefined, productCount])
  for (const wrong of [{ pictureId: 0 }, { pictureId: '7' }, { pictureId: null }, { isQuick: 1 }]) expect(read(wrong).data, JSON.stringify(wrong)).toBeNull()
  expect(read({}, {}, { showPictures: 'on' }).data).toBeNull()
})

const withCutoffs = (its: unknown) => {
  const { wrong, data } = readSent({ ...file.set, settings: { ...file.set.settings, cutoffs: its } })
  // Read once more, as from what the device keeps.
  expect(readSet(JSON.parse(JSON.stringify(data))).data?.settings.cutoffs).toEqual(data?.settings.cutoffs)
  return [wrong, data?.products.length, data?.settings.cutoffs]
}

test('PAY-08/S12 when shifts are cut is what the server says, and what is missing or cannot be read is no such time without losing anything else', () => {
  const { cutoffs } = file.set.settings
  expect(withCutoffs(cutoffs)).toEqual([null, productCount, { ...cutoffs, times: cutoffs.times.map((each, i) => ({ ...each, since: Date.UTC(2026, 5, 1 + i, 3) })) }])
  const time = { minute: 0, weekdays: [1], since: '2026-06-01T10:00:00.123456+07:00' }
  expect(withCutoffs({ ...cutoffs, newer: 1, times: [{ ...time, newer: 1 }] })).toEqual([null, productCount, { mode: 'remind', times: [{ ...time, since: Date.UTC(2026, 5, 1, 3, 0, 0, 123) }] }])
  for (const odd of [undefined, null, 'cut', [], {}, { ...cutoffs, mode: 'newer' }, { ...cutoffs, times: null },
    ...[{ minute: 1440 }, { minute: -1 }, { minute: 1.5 }, { minute: '18:00' }, { weekdays: [] }, { weekdays: [0] }, { weekdays: [8] }, { weekdays: 1 }, { since: undefined }, { since: null }, { since: 'เมื่อวาน' }].map((wrong) => ({ ...cutoffs, times: [time, { ...time, ...wrong }] }))]) {
    expect(withCutoffs(odd), JSON.stringify(odd)).toEqual([null, productCount, undefined])
  }
})

const strict = (more: object) => {
  const { wrong, data } = readSent({ ...file.set, settings: { ...file.set.settings, ...more } })
  const day = onDay(data!, '2026-06-15')
  return [wrong, data!.products.length, day.cashRounding, day.blocksOverCeiling === true, day.asksPinAgain === true]
}
const isStrict = (...on: boolean[]) => [null, productCount, 50, ...on]
test('OFF-01/S421 what the shop wants stricter is what the server says, and what is missing or cannot be read is off without losing anything else', () => {
  for (const blocksOverCeiling of [true, false]) for (const asksPinAgain of [true, false]) expect(strict({ blocksOverCeiling, asksPinAgain })).toEqual(isStrict(blocksOverCeiling, asksPinAgain))
  for (const odd of [undefined, null, 'on', 'true', 1, 0, {}, [true]]) {
    expect(strict({ blocksOverCeiling: odd, asksPinAgain: odd }), JSON.stringify(odd)).toEqual(isStrict(false, false))
    expect(strict({ blocksOverCeiling: odd, asksPinAgain: true }), JSON.stringify(odd)).toEqual(isStrict(false, true))
    expect(strict({ blocksOverCeiling: true, asksPinAgain: odd }), JSON.stringify(odd)).toEqual(isStrict(true, false))
  }
})

test('OFF-01/S428 the number on the box of a lot is kept, one that is missing or null is not known, and the set can be used without it', () => {
  const [first, ...rest] = file.set.lots
  const numbers = (lot: object) => { const { data } = readSent({ ...file.set, lots: [lot, ...rest] }); return data && [...onDay(data, '2026-06-15').lotNos] }
  const { lotNo: _, ...older } = first!
  expect([numbers(first!), numbers(older), numbers({ ...older, lotNo: null })]).toEqual([[[3, 'L3'], [1, 'L1']], [[1, 'L1']], [[1, 'L1']]])
  for (const lotNo of [5, '', ' ']) expect(numbers({ ...older, lotNo }), `${lotNo}`).toBeNull()
})

test('POS-03/S129 a field of a product that this program does not know, as replaces was to the one before, leaves the set as it was', () => {
  const [first, ...rest] = file.set.products
  const replacesLater = [{ productId: 90, tillId: '00000000-0000-4000-8000-000000000101', unitId: 4, factor: 10 }]
  expect(readSent({ ...file.set, products: [{ ...first, replacesLater }, ...rest] })).toEqual({ data: timed(sent), wrong: null })
})
