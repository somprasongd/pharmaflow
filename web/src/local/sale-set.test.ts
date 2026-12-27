// @vitest-environment happy-dom
import { expect, test } from 'vitest'
import file from '../../../test/cases/sale-set.json'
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
