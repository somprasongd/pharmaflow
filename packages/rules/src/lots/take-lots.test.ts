import { describe, expect, test } from 'vitest'
import file from '../../../../test/cases/sale-lots.json'
import { takeLots, type BillToTake, type LineToTake, type LotInShop, type PickedLot } from '../index'

type Raw = Record<string, unknown>

const today = '2026-06-15'
const inDays = (days: number) => new Date(Date.parse(today) + days * 86_400_000).toISOString().slice(0, 10)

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

function casesOf(raw: unknown) {
  return some(known(raw, ['about', 'groups']).groups).flatMap((g) => {
    const group = known(g, ['name', 'lots', 'bills'])
    const products: unknown[] = []
    const productId = (name: unknown) => (products.includes(name) ? products.indexOf(name) : products.push(name) - 1) + 1
    const names: unknown[] = []
    const lots = (group.lots as unknown[]).map((l, i) => {
      const { lot, product, expiresInDays: days, sellable, quarantined = 0, toDestroy = 0 } = known(l, ['lot', 'product', 'expiresInDays', 'sellable'], ['quarantined', 'toDestroy'])
      if (days !== 'unknown' && !Number.isInteger(days)) throw new Error('no cases: nobody said when a lot expires')
      names.push(lot)
      return { id: i + 1, productId: productId(product), expiresOn: days === 'unknown' ? null : inDays(days as number), sellable, quarantined, toDestroy } as LotInShop
    })
    return some(group.bills).map((b) => {
      const { name, lines, want } = known(b, ['name', 'lines', 'want'])
      const bill = some(lines).map((l) => {
        const { product, quantity, picked } = known(l, ['product', 'quantity'], ['picked'])
        const inHand = picked === undefined ? null : some(picked).map((p) => {
          const { lot, quantity: count } = known(p, ['lot', 'quantity'])
          if (!names.includes(lot)) throw new Error('no cases: a lot that is not there')
          return { lotId: names.indexOf(lot) + 1, quantity: count }
        })
        return { productId: productId(product), quantity, picked: inHand } as LineToTake
      })
      return { name: `${group.name}: ${name}`, bill: { lines: bill, lots, today }, names, want: some(want) }
    })
  })
}

/** The words of the file. */
function said(bill: BillToTake, names: unknown[] = ['A', 'B', 'C', 'D']): string[] {
  const is = takeLots(bill)
  if (is.lines) return is.lines.map((lots) => lots.map((l) => `${names[l.lotId - 1]} ${l.quantity}`).join(', '))
  if (is.why === 'wrong_input') return [is.why]
  return bill.lines.map((_, i) => is.short.filter((s) => s.line === i).map((s) => `short ${s.missing}`).join(', ') || 'enough')
}

describe('POS-02/S25 the cases that the server has too', () => {
  test.each(casesOf(file))('$name', ({ bill, names, want }) => {
    expect(said(bill, names)).toEqual(want)
    expect(said({ ...bill, lots: bill.lots.toReversed() }, names), 'the lots in another order').toEqual(want)
  })

  test('POS-02/S25 a file that does not say what to test', () => {
    const [group] = file.groups
    const [lot, [bill]] = [group!.lots[0], group!.bills]
    const { expiresInDays: _, ...noDay } = lot!
    const of = (more: object) => ({ ...file, groups: [{ ...group, ...more }] })
    for (const wrong of [{}, { ...file, groups: [] }, { ...file, note: '' }, of({ note: '' }), of({ bills: [] }), of({ bills: [{ ...bill, lines: [] }] }), of({ bills: [{ ...bill, want: [] }] }), of({ bills: [{ ...bill, lines: [{ product: 'x' }] }] }),
      ...[[], null, [{ lot: 'Z', quantity: 1 }], [{ lot: 'A' }]].map((picked) => of({ bills: [{ ...bill, lines: [{ product: 'x', quantity: 1, picked }] }] })),
      of({ lots: [noDay] }), of({ lots: [{ ...lot, expiresInDays: null }] }), of({ lots: [{ ...lot, held: 1 }] })]) {
      expect(() => casesOf(wrong), JSON.stringify(wrong).slice(0, 200)).toThrow(/^(no cases|fields that nobody knows)/)
    }
  })
})

const lot = (id: number, expiresOn: string | null, more: Partial<LotInShop> = {}): LotInShop => ({ id, productId: 1, expiresOn, sellable: 5, quarantined: 0, toDestroy: 0, ...more })
const sell = (quantity: number, picked: PickedLot[] | null = null, productId = 1): LineToTake => ({ productId, quantity, picked })
const bill = (lots: LotInShop[], ...lines: LineToTake[]): BillToTake => ({ lines, lots, today })
const pick = (...all: [lotId: number, quantity: number][]) => all.map(([lotId, quantity]) => ({ lotId, quantity }))
const short = (line: number, lotId: number | null, missing: number, expired = 0, keptApart = 0) => ({ line, lotId, missing, expired, keptApart })
const wrongInput = { lines: null, why: 'wrong_input' }

test('POS-02/S20 the answer says which lots have no known last day', () => {
  expect(takeLots(bill([lot(1, null), lot(2, '2026-12-31')], sell(6), sell(1)))).toEqual({
    lines: [[{ lotId: 2, quantity: 5, expiresOn: '2026-12-31' }, { lotId: 1, quantity: 1, expiresOn: null }], [{ lotId: 1, quantity: 1, expiresOn: null }]], wrongLots: [],
  })
})

test('POS-02/S21 the day that comes in decides', () => {
  const one = bill([lot(1, '2026-06-15'), lot(2, '2026-07-01')], sell(1))
  expect(['2026-06-15', '2026-06-16', '2026-07-02'].map((day) => said({ ...one, today: day }))).toEqual([['A 1'], ['B 1'], ['short 1']])
})

describe('POS-02/S22 what is short', () => {
  const lots = [lot(1, '2026-06-14', { sellable: 3, quarantined: 2 }), lot(2, '2026-12-31', { quarantined: 1, toDestroy: 4 }), lot(3, '2026-06-01', { productId: 2 }), lot(4, null, { productId: 3, sellable: 0, quarantined: 8 })]

  test('POS-02/S22 says what else there is of the product', () => {
    expect(takeLots(bill(lots, sell(7), sell(2, null, 2), sell(3, null, 3), sell(4, null, 4)))).toEqual({ lines: null, why: 'short', short: [short(0, null, 2, 3, 7), short(1, null, 2, 5, 0), short(2, null, 3, 0, 8), short(3, null, 4)], wrongLots: [] })
  })

  test('POS-02/S22 without what is missing there is enough', () => expect(said(bill(lots, sell(5)))).toEqual(['B 5']))
})

describe('POS-02/S23 what is not right', () => {
  const good = lot(2, '2026-12-31')
  const noNumbers = [-1, 0.5, NaN, Infinity, 2 ** 53, '1', null, undefined]
  const noCounts = [...noNumbers, 2 ** 31] // more than the database keeps
  const lots: [string, unknown][] = [
    ...[...['id', 'productId'].map((f) => [f, [0, ...noNumbers]] as const), ...['sellable', 'quarantined', 'toDestroy'].map((f) => [f, noCounts] as const)]
      .flatMap(([field, all]) => all.map((n): [string, unknown] => [`${field} ${n}`, { ...lot(1, '2026-07-01'), [field]: n }])),
    ...['2569-07-01', '2400-01-01', '2026-02-29', '2100-02-29', '2026-06-31', '2026-13-01', '2026-00-01', '2026-07-00', '2026-7-1', '2026-07-01T00:00:00Z', ' 2026-07-01', '2026-07-01\n', '', 20260701, undefined, {}]
      .map((day): [string, unknown] => [`the last day ${JSON.stringify(day)}`, { ...lot(1, null), expiresOn: day }]),
    ...[null, undefined, 1, 'lot', []].map((one): [string, unknown] => [`a lot ${JSON.stringify(one)}`, one]),
  ]
  test.each(lots)('POS-02/S23 %s', (_, one) => expect(takeLots(bill([one as LotInShop, good], sell(5)))).toEqual({ lines: [[{ lotId: 2, quantity: 5, expiresOn: '2026-12-31' }]], wrongLots: [0] }))

  test('POS-02/S23 a wrong lot does not help when there is not enough', () => {
    expect(takeLots(bill([lot(1, '2569-07-01'), good], sell(6)))).toEqual({ lines: null, why: 'short', short: [short(0, null, 1)], wrongLots: [0] })
  })

  test('POS-02/S23 a lot that comes twice', () => {
    expect(takeLots(bill([lot(1, '2026-07-01'), good, lot(1, null, { productId: 2 })], sell(1)))).toEqual({ lines: [[{ lotId: 2, quantity: 1, expiresOn: '2026-12-31' }]], wrongLots: [0, 2] })
    expect(said(bill([good, { ...good, sellable: -1 }], sell(1)))).toEqual(['short 1'])
  })

  test('POS-02/S23 days that there are', () => {
    expect(said(bill([lot(1, '2028-02-29'), lot(2, '2399-12-31'), lot(3, '1999-12-31')], sell(10)))).toEqual(['A 5, B 5'])
    expect(takeLots(bill([lot(1, '1999-12-31')], sell(1)))).toMatchObject({ short: [{ expired: 5 }], wrongLots: [] })
  })

  test('POS-02/S23 nothing is taken without a day, a quantity or a list', () => {
    const right = bill([good], sell(1))
    for (const day of ['2569-06-15', '1970-01-01', '1999-12-31', '2026-06-31', '', undefined, null, 20260615]) expect(takeLots({ ...right, today: day as string }), `today ${day}`).toEqual(wrongInput)
    for (const line of [...[0, ...noCounts].map((quantity) => ({ ...sell(1), quantity })), ...[0, ...noNumbers].map((productId) => ({ ...sell(1), productId })), null, 1, {}]) expect(takeLots({ ...right, lines: [sell(1), line as LineToTake] }), JSON.stringify(line)).toEqual(wrongInput)
    for (const list of [undefined, null, {}, 'none', Array(1)]) expect(takeLots({ ...right, lines: list as LineToTake[] }), `lines ${JSON.stringify(list)}`).toEqual(wrongInput)
    for (const list of [undefined, null, {}, 'none']) expect(takeLots({ ...right, lots: list as unknown as LotInShop[] }), `lots ${JSON.stringify(list)}`).toEqual(wrongInput)
    for (const all of [undefined, null, [], 'bill']) expect(takeLots(all as unknown as BillToTake)).toEqual(wrongInput)
  })
})

describe('POS-02/S24 the lots that somebody picked', () => {
  const lots = [lot(1, '2026-07-01'), lot(2, '2026-12-31', { quarantined: 2 }), lot(3, '2026-06-14'), lot(4, '2026-08-01', { productId: 2 })]

  test('POS-02/S24 are taken as they are, before the others', () => {
    expect(said(bill(lots, sell(4, pick([2, 4]))))).toEqual(['B 4'])
    expect(said(bill(lots, sell(4, pick([2, 1], [1, 3]))))).toEqual(['B 1, A 3'])
    expect(said(bill(lots, sell(5), sell(3, pick([1, 3]))))).toEqual(['A 2, B 3', 'A 3'])
  })

  test('POS-02/S24 are not changed for others', () => {
    for (const [picked, want] of [[[3, 1], short(0, 3, 1, 5)], [[2, 6], short(0, 2, 1, 0, 2)], [[4, 1], short(0, 4, 1)], [[9, 1], short(0, 9, 1)]] as const) {
      expect(takeLots(bill(lots, sell(picked[1], pick([...picked])))), `lot ${picked}`).toEqual({ lines: null, why: 'short', short: [want], wrongLots: [] })
    }
    expect(said(bill([lot(1, '2569-07-01'), lot(2, null)], sell(1, pick([1, 1]))))).toEqual(['short 1'])
    // The lines come in their order, whoever took first.
    expect(takeLots(bill(lots, sell(6), sell(4, pick([1, 4])), sell(2, pick([1, 2]))))).toMatchObject({ short: [{ line: 0, lotId: null, missing: 1 }, { line: 2, lotId: 1, missing: 1 }] })
  })

  test('POS-02/S24 that are not right', () => {
    for (const picked of [[], pick([1, 1]), pick([1, 3]), pick([1, 1], [1, 1]), pick([1, 2], [2, 0]), pick([1, 3], [2, -1]), pick([0, 2]), [null], [{ lotId: 1 }], undefined, {}, 1]) {
      expect(takeLots(bill(lots, { ...sell(2), picked: picked as PickedLot[] })), JSON.stringify(picked)).toEqual(wrongInput)
    }
  })
})
