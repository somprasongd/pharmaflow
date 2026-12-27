// @vitest-environment happy-dom
import { expect, test } from 'vitest'
import file from '../../../test/cases/sale-set.json'
import { onDay, readSet, timed } from './sale-data'

const { productCount, lotCount, ...sent } = file.set

test('OFF-01/S44 what the server sends is read without losing a field, and can be sold from', () => {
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
