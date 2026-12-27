import { describe, expect, test } from 'vitest'
import { checkSale, priceBill, type BillToPrice, type LineInBill, type SaleBill, type SaleFacts, type ShopPrice } from '../index'

// The cases of test/cases/bill-discount.json say what a bill costs. Here is what a file cannot say. All of it is made up.
const price = (more: Partial<ShopPrice> = {}): ShopPrice => ({ kind: 'retail', minQty: 1, satang: 10_000, isTotal: false, isCancelled: false, startsAt: 0, ...more })
const from = (minQty: number) => [price(), price({ minQty, satang: 8000 })]
const threeFor100 = [price({ satang: 4000 }), price({ minQty: 3, isTotal: true })]
const product = { kind: 'cosmetic', isInfantFormula: false, needsPharmacist: false, namedLikeDrug: false } as const
const line = (quantity: number, more: object = {}): LineInBill => ({ productId: 1, unitId: 1, product, unitRetiredAt: null, prices: from(3), quantity, overrideSatang: null, ...more })
const bill = (lines: LineInBill[], more: Partial<BillToPrice> = {}): BillToPrice => ({ lines, isMember: false, at: 1000, drugBulkPrice: false, drugItemDiscount: false, drugBillDiscount: false, discount: null, ceiling: 'unlimited', ...more })
const costs = (lines: LineInBill[], more: Partial<BillToPrice> = {}) => priceBill(bill(lines, more)).lines.map((l) => l.totalSatang ?? l.why)
const sum = (all: (number | string)[]) => all.reduce<number>((a, b) => a + (b as number), 0)

test('POS-02/S64 the price by quantity goes by all of the product and unit in the bill', () => {
  expect(costs([line(2), line(1)])).toEqual([16_000, 8000])
  expect(costs([line(2), line(1, { unitId: 2 })])).toEqual([20_000, 10_000])
  expect(costs([line(2), line(1, { productId: 2 })])).toEqual([20_000, 10_000])
})

test('POS-02/S65 a line with another price counts, is measured by all of them, and changes no other line', () => {
  const lines = [line(9, { prices: from(10) }), line(1, { prices: from(10), overrideSatang: 1 })]
  expect(priceBill(bill(lines, { ceiling: 1000 }))).toMatchObject({ totalSatang: 72_001, lines: [{ totalSatang: 72_000 }, { discountSatang: 7999, normal: { totalSatang: 8000 } }], ask: [{ line: 1, why: 'over_ceiling' }, { line: null, why: 'over_ceiling' }] })
  for (const quantities of [[1, 1, 1], [2, 1, 4], [5, 5, 1, 1, 2]]) {
    const all = quantities.map((n) => line(n, { prices: threeFor100 }))
    const were = costs(all)
    for (const i of all.keys()) expect(costs(all.map((l, n) => (n === i ? { ...l, overrideSatang: 1 } : l))).toSpliced(i, 1), `${quantities} without ${i}`).toEqual(were.toSpliced(i, 1))
  }
})

test('POS-02/S66 lines cost what they cost as one, in any order, and each less than a satang from its part', () => {
  const sizes = [1, 2, 3, 4, 7]
  for (const a of sizes) for (const b of sizes) for (const c of sizes) {
    const of = (quantities: number[]) => costs(quantities.map((n) => line(n, { prices: threeFor100 }))) as number[]
    const [is, turned, [one]] = [of([a, b, c]), of([c, a, b]), of([a + b + c])]
    expect([sum(is), sum(turned)], `${a} ${b} ${c}`).toEqual([one, one])
    expect(is.toSorted((x, y) => x - y), `${a} ${b} ${c}`).toEqual(turned.toSorted((x, y) => x - y))
    if (a + b + c >= 3) for (const [i, n] of [a, b, c].entries()) expect(Math.abs(is[i]! - (n * 10_000) / 3), `${a} ${b} ${c}`).toBeLessThan(1)
  }
})

describe('POS-02/S67 what cannot be counted', () => {
  const other = line(1, { productId: 2 })

  test('POS-02/S67 a quantity that is wrong, other data or too many leave no price for any line of it', () => {
    for (const quantity of [0, -1, 0.5, NaN, null, '1', 1n, undefined, Number.MAX_SAFE_INTEGER]) expect(costs([line(2), line(1, { quantity }), other]), String(quantity)).toEqual(['wrong_input', 'wrong_input', 10_000])
    const differ = [{ prices: from(4) }, { prices: [] }, { prices: null }, { prices: from(3).toReversed() }, { product: { ...product, kind: 'food' } }, { product: { ...product, isInfantFormula: true } }, { product: null }, { unitRetiredAt: 5000 }]
    for (const more of differ) for (const lines of [[line(2), line(2, more)], [line(2, more), line(2)]]) expect(costs([...lines, other]), JSON.stringify(more)).toEqual(['wrong_input', 'wrong_input', 10_000])
    const turned = Object.fromEntries(Object.entries(product).toReversed())
    expect(costs([line(2), line(1, { product: turned })]), 'the same in another order').toEqual([16_000, 8000])
  })

  test('POS-02/S67 a line that does not say of what it is has no price, and is counted with none', () => {
    for (const wrong of [undefined, null, 0, -1, 1.5, NaN, '1', {}, [1]]) {
      for (const field of ['productId', 'unitId']) {
        expect(costs([line(2), line(1, { [field]: wrong })]), `${field} ${String(wrong)}`).toEqual([20_000, 'wrong_input'])
        expect(costs([line(2, { [field]: wrong }), line(1, { [field]: wrong })]), `two with ${field} ${String(wrong)}`).toEqual(['wrong_input', 'wrong_input'])
      }
    }
  })

  test('POS-02/S67 less than a satang is no price', () => {
    expect(costs([line(1), line(1), line(1)].map((l) => ({ ...l, prices: [price(), price({ minQty: 3, satang: 1, isTotal: true })] })))).toEqual([1, 'wrong_input', 'wrong_input'])
  })

  test('POS-02/S67 a line without an amount still counts where the others are looked at', () => {
    const more = { prices: from(4), baseUnits: 1, picked: null, newLotExpiresOn: null, cost: { satang: 8500, baseUnits: 1 }, product: { ...product, legalClass: null, hasIngredient: false, isForSale: true } }
    const sale = { id: 'bill-1', rulesVersion: 5, sellerId: 1, receiver: null, isMember: false, discount: null, lines: [line(2, more), line(1, { ...more, overrideSatang: 0 }), line(1, { ...more, overrideSatang: 7500 })] } as unknown as SaleBill
    const facts = { ...bill([]), ceiling: 700, today: '2026-06-15', lots: [], needsShift: false, isShiftOpen: null, staff: [], sellerPinAt: null, onDuty: [], posts: [], seesCost: true, isOnCredit: false } as unknown as SaleFacts
    const found = checkSale(sale, facts).findings.flatMap((f) => (f.gate === 14 || f.gate === 15 ? [`${f.because} ${f.lines}`] : []))
    expect(found).toEqual(['below_cost 0,2', 'price_unknown 1', 'no_total 1']) // 7500 of 8000 is under the ceiling, and of 10000 it is not
  })
})
