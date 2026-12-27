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
          product: known(group.product, 'kind', 'needsPharmacist', 'namedLikeDrug'), unitRetiredAt: group.unitRetiredAt === undefined ? null : time(group.unitRetiredAt), prices,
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
  test.each(casesOf(file))('$name', ({ name, line, want }) => {
    const is = priceLine(line)
    expect(`${name}: ${said(line)}${is.totalSatang === null ? '' : `, ${is.priceSatang} for ${is.per}`}`).toBe(`${name}: ${want}`)
  })

  test('POS-02/S8 a file that does not say what to test', () => {
    const [group] = file.groups
    for (const wrong of [{}, { ...file, groups: [] }, { ...file, groups: [{ ...group, lines: [] }] }, { ...file, note: '' }, { ...file, groups: [{ ...group, note: '' }] },
      { ...file, groups: [{ ...group, prices: [{ min: 1 }] }] }, { ...file, groups: [{ ...group, lines: [{ member: true }] }] }, { ...file, groups: [{ ...group, product: { type: 'drug' } }] }]) {
      expect(() => casesOf(wrong), JSON.stringify(wrong).slice(0, 200)).toThrow(/^(no cases|fields that nobody knows)/)
    }
  })
})

const price = (more: Partial<ShopPrice> = {}): ShopPrice => ({ kind: 'retail', minQty: 1, satang: 1000, isTotal: false, isCancelled: false, startsAt: 0, ...more })
const sure = { needsPharmacist: false, namedLikeDrug: false, isInfantFormula: null }
const buy = (more: Partial<LineToPrice> = {}): LineToPrice => ({ product: { ...sure, kind: 'food' }, unitRetiredAt: null, prices: [price()], quantity: 1, isMember: false, drugBulkPrice: undefined, at: 1000, ...more })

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

test('POS-02/S5 no price is not 0', () => {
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
      ...[0, ...numbers].flatMap((n) => [{ satang: n }, { minQty: n }]), { kind: 'member', satang: 0 }, ...[NaN, 0.5].map((startsAt) => ({ startsAt })),
      { satang: undefined }, { isTotal: undefined }, { isCancelled: undefined }, { kind: 'wholesale' },
    ].map((one): [string, Partial<LineToPrice>] => [`a price of ${Object.entries(one).join()}`, { prices: [price(), price(one as Partial<ShopPrice>)] }]),
    ...[undefined, null, {}, 'none', [null], [price(), 1], Array(2)].map((prices): [string, Partial<LineToPrice>] => [`prices ${JSON.stringify(prices)}`, { prices: prices as unknown as ShopPrice[] }]),
    ...[undefined, null, [], 'food'].map((product): [string, Partial<LineToPrice>] => [`product ${JSON.stringify(product)}`, { product: product as unknown as LineToPrice['product'] }]),
    ['more than can be counted', { quantity: 2, prices: [price({ satang: most })] }],
  ]
  test.each(wrong)('POS-02/S6 %s', (_, one) => expect(priceLine(buy(one))).toEqual({ totalSatang: null, why: 'wrong_input' }))

  test('POS-02/S6 large amounts are right to the satang', () => {
    expect(said(buy({ prices: [price({ satang: most })] }))).toBe(`${most} retail`)
    // 2 x satang x quantity is more than a number holds exactly.
    expect(said(buy({ prices: [price({ minQty: 2, satang: 99_999_999, isTotal: true })], quantity: 99_999_999 }))).toBe('4999999900000001 quantity')
  })
})

describe('POS-02/S7 what may be a drug', () => {
  const prices = [price(), price({ minQty: 2, satang: 800 }), price({ kind: 'member', satang: 500 })]
  const sold = (product: object, drugBulkPrice?: unknown) => said({ ...buy({ prices, quantity: 2, isMember: true }), product, drugBulkPrice } as LineToPrice)

  test('POS-02/S7 what nobody said counts as a drug, and as closed', () => {
    for (const product of [{ ...sure }, { ...sure, kind: undefined }, { kind: 'food' }, { kind: 'food', needsPharmacist: false }, { kind: 'food', namedLikeDrug: false }, { ...sure, kind: 'food', namedLikeDrug: 0 }]) {
      expect(sold(product), JSON.stringify(product)).toBe('2000 retail')
    }
    for (const open of [null, 'false', 1]) expect(sold({ ...sure, kind: 'drug' }, open)).toBe('2000 retail')
  })

  test('POS-02/S7 a kind that nobody knows has no price, also when the shop opened prices by quantity', () => {
    for (const kind of ['Drug', ' drug', 'unknown', '', 1, true, {}, ['drug'], ['food'], 'toString']) {
      for (const open of [false, true]) expect(priceLine(buy({ product: { ...sure, kind: kind as 'other' }, prices, isMember: true, drugBulkPrice: open })), JSON.stringify(kind)).toEqual({ totalSatang: null, why: 'wrong_input' })
    }
    for (const kind of ['herbal', 'medical_supply', 'supplement', 'food', 'cosmetic', 'household', 'other']) expect(sold({ ...sure, kind }), kind).toBe('1000 member')
    for (const kind of ['drug', null]) expect(`${sold({ ...sure, kind })}, ${sold({ ...sure, kind }, true)}`).toBe('2000 retail, 1600 quantity')
  })
})
