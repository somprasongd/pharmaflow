import { describe, expect, test } from 'vitest'
import file from '../../../../test/cases/bill-discount.json'
import { priceBill, priceLine, type BillToPrice, type LineInBill, type PricedBill, type ShopPrice } from '../index'

type Raw = Record<string, unknown>

/** What an object of the file holds: every field that it must have, and none that this side does not know. */
function known(raw: unknown, must: string[], may: string[] = []): Raw {
  const has = Object.keys(raw as Raw)
  const strange = has.filter((f) => ![...must, ...may].includes(f))
  const left = must.filter((f) => !has.includes(f))
  if (strange.length || left.length) throw new Error(`fields that nobody knows: ${strange.join(', ')}, or that are missing: ${left.join(', ')}`)
  return raw as Raw
}

function some(raw: unknown): unknown[] {
  if (!Array.isArray(raw) || !raw.length) throw new Error('no cases')
  return raw
}

const price = (more: Partial<ShopPrice> = {}): ShopPrice => ({ kind: 'retail', minQty: 1, satang: 10_000, isTotal: false, isCancelled: false, startsAt: 0, ...more })
const topics = ['drug_item_discount', 'drug_bill_discount', 'drug_bulk_price']

function casesOf(raw: unknown) {
  const all = known(raw, ['about', 'products', 'bills'])
  const products = new Map(Object.entries(all.products as Raw).map(([name, p], i) => {
    const { retail, member, from3, for3, ...product } = known(p, ['kind', 'isInfantFormula', 'needsPharmacist', 'namedLikeDrug'], ['retail', 'member', 'from3', 'for3'])
    const prices = [[retail, {}], [member, { kind: 'member' }], [from3, { minQty: 3 }], [for3, { minQty: 3, isTotal: true }]].filter(([satang]) => satang !== undefined)
    return [name, { productId: i + 1, product, prices: prices.map(([satang, more]) => price({ ...(more as object), satang: satang as number })) }]
  }))
  const units: unknown[] = []
  return some(all.bills).map((b) => {
    const { name, lines, discount = null, ceiling, isMember = false, open = [], want } = known(b, ['name', 'lines', 'want'], ['discount', 'ceiling', 'isMember', 'open'])
    if ((open as string[]).some((t) => !topics.includes(t))) throw new Error('fields that nobody knows: a topic')
    const [drugItemDiscount, drugBillDiscount, drugBulkPrice] = topics.map((t) => (open as string[]).includes(t))
    const bill = {
      lines: some(lines).map((l) => {
        const { product, quantity, override = null, unit = null } = known(l, ['product', 'quantity'], ['override', 'unit'])
        if (!products.has(product as string)) throw new Error('fields that nobody knows: a product')
        if (!units.includes(unit)) units.push(unit)
        return { ...products.get(product as string), unitId: units.indexOf(unit) + 1, unitRetiredAt: null, quantity, overrideSatang: override }
      }),
      isMember, at: 1000, drugItemDiscount, drugBillDiscount, drugBulkPrice, discount, ceiling,
    } as unknown as BillToPrice
    return { name: name as string, bill, want: some(want) }
  })
}

/** The words of the file. */
function said(is: PricedBill): string[] {
  const lines = is.lines.map((l) => {
    if (l.totalSatang === null) return l.why === 'no_discount' ? `refused: ${l.because}` : 'unknown'
    const normal = l.normal.totalSatang === null ? 'unknown' : `${l.normal.totalSatang} ${l.normal.from}`
    const share = l.noShare ? `, no share: ${l.noShare}` : l.shareSatang === null ? '' : `, less ${l.shareSatang}`
    return `${l.from === 'override' ? `${l.totalSatang} override of ${normal}` : normal}${share}`
  })
  if (is.totalSatang === null) return [...lines, is.why === 'discount_too_large' ? `at most ${is.mostSatang}` : 'unknown']
  const ask = is.ask.map((a) => (a.line === null ? 'bill' : `line ${a.line + 1}${a.why === 'normal_unknown' ? ' (normal unknown)' : ''}`)).join(' and ')
  return [...lines, `${is.totalSatang}${ask && `, ask ${ask}`}`]
}

describe('POS-02/S16 the cases of the file', () => {
  test.each(casesOf(file))('$name', ({ name, bill, want }) => expect([name, ...said(priceBill(bill))]).toEqual([name, ...want]))

  test('POS-02/S16 a file that does not say what to test', () => {
    const [bill] = file.bills
    const { isInfantFormula: _, ...forgot } = file.products['สบู่']
    for (const wrong of [{}, { ...file, bills: [] }, { ...file, note: '' }, { ...file, products: { สบู่: forgot } }, ...[{ note: '' }, { lines: [] }, { want: [] }, { open: ['drugs'] }, { lines: [{ product: 'ไม่มี', quantity: 1 }] }, { lines: [{ product: 'สบู่', qty: 1 }] }].map((one) => ({ ...file, bills: [{ ...bill, ...one }] }))]) {
      expect(() => casesOf(wrong), JSON.stringify(wrong).slice(0, 200)).toThrow(/^(no cases|fields that nobody knows)/)
    }
  })
})

const sure = { isInfantFormula: false, needsPharmacist: false, namedLikeDrug: false }
/** Each one is of another product, unless it says which. */
let last = 0
const line = (more: Partial<LineInBill> = {}): LineInBill => ({ productId: ++last, unitId: 1, product: { ...sure, kind: 'cosmetic' }, unitRetiredAt: null, prices: [price()], quantity: 1, overrideSatang: null, ...more })
const bill = (more: Partial<BillToPrice> = {}): BillToPrice => ({ lines: [line()], isMember: false, at: 1000, drugBulkPrice: false, drugItemDiscount: false, drugBillDiscount: false, discount: null, ceiling: 'unlimited', ...more })

test('POS-02/S9 what a line with another price says', () => {
  const normal = { totalSatang: 20_000, priceSatang: 10_000, per: 1, from: 'retail' }
  const [lower, higher, unknown] = priceBill(bill({ lines: [line({ quantity: 2, overrideSatang: 9000 }), line({ quantity: 2, overrideSatang: 11_000 }), line({ prices: [], overrideSatang: 9000 })] })).lines
  expect(lower).toMatchObject({ totalSatang: 18_000, from: 'override', overrideSatang: 9000, normal, discountSatang: 2000 })
  expect(higher).toMatchObject({ totalSatang: 22_000, from: 'override', overrideSatang: 11_000, normal, discountSatang: 0 })
  expect(unknown).toMatchObject({ totalSatang: 9000, from: 'override', normal: { totalSatang: null, why: 'no_price' }, discountSatang: null })
})

test('POS-02/S10 every satang is on a line, no line is below 0, and the same data gives the same', () => {
  const sizes = [1, 2, 3, 5, 7]
  for (const a of sizes) for (const b of sizes) for (const c of sizes) for (let satang = 1; satang <= a + b + c; satang++) {
    const one = bill({ lines: [a, b, c].map((overrideSatang) => line({ overrideSatang })), discount: { satang } })
    const is = priceBill(one)
    const shares = is.lines.map((l) => (l.totalSatang === null ? NaN : l.shareSatang ?? NaN))
    if (is.totalSatang !== a + b + c - satang || shares.reduce((x, y) => x + y) !== satang || shares.some((s, i) => !(s >= 0 && s <= [a, b, c][i]!))) expect.fail(`${a} ${b} ${c} less ${satang}: ${shares}`)
    expect(priceBill(structuredClone(one))).toEqual(is)
  }
})

test('POS-02/S11 a line without a price, and nothing that a discount could be for', () => {
  expect(priceBill(bill({ lines: [line(), line({ prices: [] })] }))).toMatchObject({ totalSatang: null, why: 'line' })
  for (const discount of [{ satang: 1 }, { share: 1 }]) expect(priceBill(bill({ lines: [], discount }))).toEqual({ totalSatang: null, why: 'discount_too_large', mostSatang: 0, lines: [] })
  expect(priceBill(bill({ lines: [] }))).toMatchObject({ totalSatang: 0, ask: [] })
})

const lower = (product: object, open: object = {}) => said(priceBill(bill({ ...open, lines: [line({ product: { ...sure, ...product } as LineInBill['product'], overrideSatang: 9000 })] })))[0]
const share = (product: object, open: object = {}) => said(priceBill(bill({ ...open, lines: [line({ product: { ...sure, ...product } as LineInBill['product'] }), line()], discount: { satang: 2 } })))[0]

describe('POS-02/S12 POS-02/S13 who gets no discount', () => {
  const asDrug = [{ kind: 'drug' }, { kind: null }, { kind: undefined }, { kind: 'food', needsPharmacist: true }, { kind: 'food', namedLikeDrug: true }, { kind: 'food', needsPharmacist: undefined }]

  test('POS-02/S12 one topic does not open another, and only true opens', () => {
    for (const product of asDrug) {
      for (const open of [undefined, null, 'true', 1, false]) {
        expect(lower(product, { drugItemDiscount: open, drugBillDiscount: true, drugBulkPrice: true }), JSON.stringify(product)).toBe('refused: drug')
        expect(share(product, { drugItemDiscount: true, drugBillDiscount: open, drugBulkPrice: true }), JSON.stringify(product)).toBe('10000 retail, no share: drug')
      }
      expect(lower(product, { drugItemDiscount: true })).toBe('9000 override of 10000 retail')
      expect(share(product, { drugBillDiscount: true })).toBe('10000 retail, less 1')
    }
  })

  test('POS-02/S19 no discount makes a drug free, and the most that is said can be given', () => {
    for (const product of [...asDrug, { kind: 'cosmetic' }]) {
      const isDrug = product.kind !== 'cosmetic'
      for (const [a, b, c] of [[1, 1, 1], [1, 1, 9], [2, 3, 1], [1, 100, 7], [5, 5, 5]]) {
        const lines = [a, b, c].map((satang, i) => line({ prices: [price({ satang: satang! })], product: { ...sure, ...(i === 2 ? { kind: 'cosmetic' } : product) } as LineInBill['product'] }))
        const less = (discount: BillToPrice['discount']) => priceBill(bill({ lines, discount, drugBillDiscount: true }))
        const [total, most] = [a! + b! + c!, a! + b! + c! - (isDrug ? 2 : 0)]
        for (let satang = 1; satang <= most; satang++) {
          const is = less({ satang })
          const left = is.lines.map((l) => l.totalSatang! - l.shareSatang!)
          expect([is.totalSatang, left.reduce((x, y) => x + y), left.every((l, i) => l >= (isDrug && i < 2 ? 1 : 0))], `${JSON.stringify(product)} ${a} ${b} ${c} less ${satang}: ${left}`).toEqual([total - satang, total - satang, true])
        }
        expect(less({ satang: most + 1 })).toMatchObject({ totalSatang: null, why: 'discount_too_large', mostSatang: most })
        expect(less({ share: 10_000 })).toMatchObject(isDrug ? { why: 'discount_too_large', mostSatang: most } : { totalSatang: 0 })
      }
    }
    const one = line({ prices: [price({ satang: 1 })], product: { ...sure, kind: 'drug' } })
    expect(priceBill(bill({ lines: [one], discount: { satang: 1 }, drugBillDiscount: true }))).toMatchObject({ totalSatang: null, mostSatang: 0 })
  })

  test('POS-02/S13 formula for infants, and what may be', () => {
    const all = { drugItemDiscount: true, drugBillDiscount: true, drugBulkPrice: true, ceiling: 'unlimited' }
    for (const kind of ['food', 'drug', null, 'other']) expect([lower({ kind, isInfantFormula: true }, all), share({ kind, isInfantFormula: true }, all)]).toEqual(['refused: infant_formula', '10000 retail, no share: infant_formula'])
    for (const isInfantFormula of [null, undefined]) {
      for (const kind of ['food', null]) expect([lower({ kind, isInfantFormula }, all), share({ kind, isInfantFormula }, all)]).toEqual(['refused: infant_formula_unknown', '10000 retail, no share: infant_formula_unknown'])
      expect(lower({ kind: 'cosmetic', isInfantFormula })).toBe('9000 override of 10000 retail')
      expect(priceBill(bill({ lines: [line({ product: { ...sure, kind: 'food', isInfantFormula: isInfantFormula as null } })] })).lines[0]).toMatchObject({ isInfantFormula: null })
    }
  })

  test('POS-02/S13 a member pays the retail price for it, and what may be it costs what the server says', () => {
    const prices = [price(), price({ kind: 'member', satang: 8000 }), price({ minQty: 2, satang: 7000 })]
    const costs = (isInfantFormula: unknown, more: Partial<ShopPrice>[] = prices) => priceLine({ ...line({ quantity: 2 }), prices: more as ShopPrice[], product: { ...sure, kind: 'food', isInfantFormula: isInfantFormula as null }, isMember: true, drugBulkPrice: true, at: 1000 })
    expect(costs(true)).toMatchObject({ totalSatang: 20_000, from: 'retail' })
    expect(costs(true, prices.slice(1))).toEqual({ totalSatang: null, why: 'no_price' })
    for (const one of [null, undefined, false]) expect(costs(one)).toMatchObject({ totalSatang: 14_000, from: 'quantity' })
    for (const one of ['no', 0, 1, {}]) expect(costs(one)).toEqual({ totalSatang: null, why: 'wrong_input' })
  })
})

test('POS-02/S14 a higher price does not pay for a discount of another line', () => {
  const lines = [line({ overrideSatang: 20_000 }), line({ overrideSatang: 8999 })]
  expect(priceBill(bill({ lines, ceiling: 1000 }))).toMatchObject({ totalSatang: 28_999, ask: [{ line: 1, why: 'over_ceiling' }, { line: null, why: 'over_ceiling' }] })
  for (const ceiling of [null, undefined, 0]) expect(priceBill(bill({ lines: [line({ overrideSatang: 9999 })], ceiling: ceiling as null }))).toMatchObject({ ask: [{ line: 0 }, { line: null }] })
  expect(priceBill(bill({ lines: [line({ prices: [], overrideSatang: 1 })] }))).toMatchObject({ ask: [{ line: 0, why: 'normal_unknown' }] })
})

const costs = (satang: number, kind: 'cosmetic' | 'drug' = 'cosmetic') => line({ prices: [price({ satang })], product: { ...sure, kind } })
const asks = (lines: LineInBill[], most: number) => priceBill(bill({ lines, discount: { share: most }, ceiling: most, drugBillDiscount: true }))

test('POS-02/S14 a bill discount at the ceiling is never over it, wherever the satang go', () => {
  for (const most of [1000, 750, 3333]) for (let a = 1; a < 9; a++) for (let b = 1; b < 9; b++) for (let c = 1; c < 9; c++) {
    expect(asks([costs(a), costs(b, 'drug'), costs(c)], most), `${a} ${b} ${c} at ${most}`).toMatchObject({ ask: [] })
  }
  const is = asks([costs(100), ...Array.from({ length: 50 }, () => costs(1, 'drug'))], 1000) // 5 satang come from the drugs
  expect(is).toMatchObject({ totalSatang: 135, ask: [] })
  expect(is.lines[0]).toMatchObject({ shareSatang: 15 })
})

test('POS-02/S14 a line without a normal price is not in the sum of the bill', () => {
  const lines = [line({ prices: [], overrideSatang: 5000 }), line()]
  expect(priceBill(bill({ lines, discount: { satang: 1500 }, ceiling: 1000 }))).toMatchObject({ ask: [{ line: 0, why: 'normal_unknown' }] })
  expect(priceBill(bill({ lines, discount: { satang: 1502 }, ceiling: 1000 }))).toMatchObject({ ask: [{ line: 0, why: 'normal_unknown' }, { line: 1, why: 'over_ceiling' }, { line: null, why: 'over_ceiling' }] })
})

describe('POS-02/S15 what is not right', () => {
  const most = Number.MAX_SAFE_INTEGER
  const numbers = [-1, 0.5, NaN, Infinity, most + 1, '1'] as number[]
  const wrong: [string, unknown][] = [
    ...[...numbers.flatMap((n) => [{ satang: n }, { share: n }]), { share: 10_001 }, {}, { satang: 1, share: 1 }, { satang: 1, share: undefined }, 5, 'no', [], undefined].map((discount): [string, unknown] => [`discount ${JSON.stringify(discount)}`, bill({ discount: discount as unknown as null })]),
    ...[...numbers, 10_001, 'none', {}].map((ceiling): [string, unknown] => [`ceiling ${JSON.stringify(ceiling)}`, bill({ ceiling: ceiling as number })]),
    ...[undefined, null, 'none', {}].map((lines): [string, unknown] => [`lines ${JSON.stringify(lines)}`, bill({ lines: lines as unknown as LineInBill[] })]),
    ...[undefined, null, 5, []].map((all): [string, unknown] => [`bill ${JSON.stringify(all)}`, all]),
    ['more than can be counted', bill({ lines: [line({ overrideSatang: most }), line()] })],
  ]
  test.each(wrong)('POS-02/S15 %s', (_, all) => expect(priceBill(all as BillToPrice)).toMatchObject({ totalSatang: null, why: 'wrong_input' }))

  const wrongLines: [string, unknown][] = [
    ...[0, ...numbers, undefined, most].map((overrideSatang): [string, unknown] => [`override ${overrideSatang}`, line({ quantity: 2, overrideSatang: overrideSatang as number })]),
    ...[null, undefined, 1, [], {}, line({ quantity: 0, overrideSatang: 1 }), line({ product: { ...sure, kind: 'milk' as 'food' }, overrideSatang: 1 })].map((l): [string, unknown] => [`line ${JSON.stringify(l)}`, l]),
  ]
  test.each(wrongLines)('POS-02/S15 %s', (_, one) => {
    const is = priceBill(bill({ lines: [one as LineInBill, line()], discount: { satang: 1 } }))
    expect(is).toMatchObject({ totalSatang: null, why: 'line' })
    expect(is.lines[0]).toMatchObject({ totalSatang: null, why: 'wrong_input' })
  })

  test('POS-02/S15 large amounts are right to the satang', () => {
    expect(said(priceBill(bill({ lines: [line({ overrideSatang: most - 3 }), line({ overrideSatang: 3 })], discount: { satang: most - 1 } })))).toEqual([`${most - 3} override of 10000 retail, less ${most - 4}`, '3 override of 10000 retail, less 3', '1'])
    expect(said(priceBill(bill({ lines: [line({ overrideSatang: most })], discount: { share: 9999 } }))).at(-1)).toBe('900719925475')
    expect(said(priceBill(bill({ lines: [line({ overrideSatang: 8_501_902_976_210_697 })], discount: { share: 6166 } }))).at(-1)).toBe('3259629601079182') // through a fraction it is one more or less
  })
})
