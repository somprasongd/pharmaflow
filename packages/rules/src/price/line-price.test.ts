import { describe, expect, test } from 'vitest'
import file from '../../../../test/cases/line-price.json'
import { priceLine, rulesVersion, type LineToPrice, type ShopPrice } from '../index'

type Raw = Record<string, unknown>

/** What an object of the file holds. A field that this side does not know would be left out of the test in silence. */
function known(raw: unknown, ...fields: string[]): Raw {
  const strange = Object.keys(raw as Raw).filter((f) => !fields.includes(f))
  if (strange.length) throw new Error(`fields that nobody knows: ${strange.join(', ')}`)
  return raw as Raw
}

function some(raw: unknown): unknown[] {
  if (!Array.isArray(raw) || !raw.length) throw new Error('no cases')
  return raw
}

const time = (one: unknown, otherwise?: unknown) => Date.parse((one ?? otherwise) as string)

/** The cases of test/cases/line-price.json, as the terminal asks them. */
function casesOf(raw: unknown) {
  const all = known(raw, 'about', 'startsAt', 'at', 'groups')
  return some(all.groups).flatMap((g) => {
    const group = known(g, 'name', 'product', 'unitRetiredAt', 'prices', 'lines')
    const prices = (group.prices as unknown[]).map((p) => {
      const price = known(p, 'kind', 'minQty', 'satang', 'isTotal', 'isCancelled', 'startsAt')
      return { isTotal: false, isCancelled: false, ...price, startsAt: time(price.startsAt, all.startsAt) } as ShopPrice
    })
    return some(group.lines).map((l) => {
      const line = known(l, 'name', 'quantity', 'isMember', 'drugBulkPrice', 'at', 'want')
      return {
        name: `${group.name}: ${line.name}`,
        want: line.want,
        line: {
          product: known(group.product, 'kind', 'mayBeDrug'), unitRetiredAt: group.unitRetiredAt === undefined ? null : time(group.unitRetiredAt), prices,
          quantity: line.quantity, isMember: line.isMember ?? false, drugBulkPrice: line.drugBulkPrice, at: time(line.at, all.at),
        } as unknown as LineToPrice,
      }
    })
  })
}

const said = (line: LineToPrice) => {
  const is = priceLine(line)
  return is.totalSatang === null ? 'unknown' : `${is.totalSatang} ${is.from}`
}

describe('POS-02/S8 the cases that the server has too', () => {
  test.each(casesOf(file))('$name', ({ name, line, want }) => expect(`${name}: ${said(line)}`).toBe(`${name}: ${want}`))

  test('POS-02/S8 a file that does not say what to test', () => {
    const [group] = file.groups
    for (const wrong of [{}, { ...file, groups: [] }, { ...file, groups: [{ ...group, lines: [] }] }, { ...file, note: '' }, { ...file, groups: [{ ...group, note: '' }] },
      { ...file, groups: [{ ...group, prices: [{ min: 1 }] }] }, { ...file, groups: [{ ...group, lines: [{ member: true }] }] }, { ...file, groups: [{ ...group, product: { type: 'drug' } }] }]) {
      expect(() => casesOf(wrong), JSON.stringify(wrong).slice(0, 200)).toThrow(/^(no cases|fields that nobody knows)/)
    }
  })
})

const price = (more: Partial<ShopPrice> = {}): ShopPrice => ({ kind: 'retail', minQty: 1, satang: 1000, isTotal: false, isCancelled: false, startsAt: 0, ...more })
const buy = (more: Partial<LineToPrice> = {}): LineToPrice => ({ product: { kind: 'food', mayBeDrug: false }, unitRetiredAt: null, prices: [price()], quantity: 1, isMember: false, drugBulkPrice: undefined, at: 1000, ...more })

test('POS-02/S1 POS-02/S3 what a line says, and the version of the rules', () => {
  const prices = [price({ satang: 4000 }), price({ minQty: 3, satang: 10_000, isTotal: true })]
  expect(priceLine(buy({ prices, quantity: 2 }))).toEqual({ totalSatang: 8000, priceSatang: 4000, per: 1, from: 'retail' })
  expect(priceLine(buy({ prices, quantity: 4 }))).toEqual({ totalSatang: 13_333, priceSatang: 10_000, per: 3, from: 'quantity' })
  expect(Number.isSafeInteger(rulesVersion) && rulesVersion > 0).toBe(true)
})

test('POS-02/S4 the order of the prices matters only for the same time', () => {
  const prices = [price({ satang: 1200, startsAt: 500 }), price({ satang: 1000, startsAt: 0 })]
  expect(said(buy({ prices }))).toBe('1200 retail')
  expect(said(buy({ prices: prices.toReversed() }))).toBe('1200 retail')
  expect(said(buy({ prices: [price({ startsAt: 500 }), price({ satang: null, isCancelled: true, startsAt: 500 }), price({ satang: 700, startsAt: 500 })] }))).toBe('700 retail')
})

test('POS-02/S5 a price of 0 is not a price that nobody knows', () => {
  // The server refuses to keep a price of 0 (PRD-08/S2), so this is not in the cases for both.
  expect(priceLine(buy({ prices: [price({ satang: 0 })] }))).toEqual({ totalSatang: 0, priceSatang: 0, per: 1, from: 'retail' })
  expect(priceLine(buy({ prices: [] }))).toEqual({ totalSatang: null, why: 'no_price' })
  expect(priceLine(buy({ prices: [price({ satang: null })] }))).toEqual({ totalSatang: null, why: 'no_price' })
})

describe('POS-02/S6 what is not right', () => {
  const most = Number.MAX_SAFE_INTEGER
  const numbers = [-1, 0.5, NaN, Infinity, most + 1, '1' as unknown as number]
  const wrong: [string, Partial<LineToPrice>][] = [
    ...[0, ...numbers].map((quantity): [string, Partial<LineToPrice>] => [`quantity ${quantity}`, { quantity }]),
    ...[NaN, 0.5].map((at): [string, Partial<LineToPrice>] => [`at ${at}`, { at }]),
    ['unitRetiredAt', { unitRetiredAt: NaN }],
    ...[
      ...numbers.map((satang) => ({ satang })), ...[0, ...numbers].map((minQty) => ({ minQty })), ...[NaN, 0.5].map((startsAt) => ({ startsAt })),
      { satang: undefined }, { isTotal: undefined }, { isCancelled: undefined }, { kind: 'wholesale' },
    ].map((one): [string, Partial<LineToPrice>] => [`a price of ${Object.entries(one).join()}`, { prices: [price(), price(one as Partial<ShopPrice>)] }]),
    ['more than can be counted', { quantity: 2, prices: [price({ satang: most })] }],
  ]
  test.each(wrong)('POS-02/S6 %s', (_, one) => expect(priceLine(buy(one))).toEqual({ totalSatang: null, why: 'wrong_input' }))

  test('POS-02/S6 large amounts are right to the satang', () => {
    expect(said(buy({ prices: [price({ satang: most })] }))).toBe(`${most} retail`)
    // 2 x satang x quantity is more than a number holds exactly.
    expect(said(buy({ prices: [price({ minQty: 2, satang: 99_999_999, isTotal: true })], quantity: 99_999_999 }))).toBe('4999999900000001 quantity')
  })
})

test('POS-02/S7 what nobody said counts as a drug, and as closed', () => {
  const prices = [price(), price({ minQty: 2, satang: 800 }), price({ kind: 'member', satang: 500 })]
  for (const product of [{ kind: undefined, mayBeDrug: false }, { kind: '', mayBeDrug: false }, { kind: 'food', mayBeDrug: undefined }]) {
    expect(said(buy({ product: product as unknown as LineToPrice['product'], prices, quantity: 2, isMember: true }))).toBe('2000 retail')
  }
  for (const drugBulkPrice of [null, 'false', 1]) expect(said(buy({ product: { kind: 'drug', mayBeDrug: false }, prices, quantity: 2, drugBulkPrice: drugBulkPrice as unknown as boolean }))).toBe('2000 retail')
})
