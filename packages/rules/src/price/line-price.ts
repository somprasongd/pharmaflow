// What a line costs before any discount (docs/design/02-flows-rules.md section 2, step 1). The server has the same rule in
// internal/modules/catalog/line_price.go, and test/cases/line-price.json holds for both.

/** One price of a unit in a shop. Times are milliseconds since 1970. */
export interface ShopPrice {
  kind: 'retail' | 'member'
  /** For whoever buys at least so many. A retail price of more than one is the price by quantity. */
  minQty: number
  /** null: from startsAt on there is no such price. The server keeps no price of 0, so 0 is wrong. */
  satang: number | null
  /** satang is for minQty of them together, such as 3 for 100 baht. Otherwise for one. */
  isTotal: boolean
  /** What was to begin at startsAt does not. */
  isCancelled: boolean
  startsAt: number
}

// A test in internal/modules/catalog reads this line, and compares it with the database.
const kinds = ['drug', 'herbal', 'medical_supply', 'supplement', 'food', 'cosmetic', 'household', 'other'] as const

/** As the server has it. needsPharmacist or namedLikeDrug alone makes it priced as a drug, and so does what is not sent. */
export interface ProductToPrice {
  /** null: nobody said. */
  kind: (typeof kinds)[number] | null
  /** It waits for a pharmacist, as when it was a drug before. */
  needsPharmacist: boolean
  /** They say it is no drug, but a drug has its name. */
  namedLikeDrug: boolean
  /** Formula for infants: the law lets nobody pay less for it, whatever the shop opened. null: nobody said, which is not no. */
  isInfantFormula: boolean | null
}

export interface LineToPrice {
  product: ProductToPrice
  unitRetiredAt: number | null
  /** Those of the unit that is sold, in the order in which the shop set them: of two for the same time the last one holds. */
  prices: readonly ShopPrice[]
  quantity: number
  isMember: boolean
  /** Whether the shop opened prices by quantity for drugs. undefined: nobody knows, which counts as closed. */
  drugBulkPrice: boolean | undefined
  at: number
}

export type Source = 'retail' | 'member' | 'quantity'

/** priceSatang for each per of the unit is what the shop set, and from says which price that is. */
export type PricedLine =
  | { totalSatang: number; priceSatang: number; per: number; from: Source }
  | { totalSatang: null; why: 'no_price' | 'wrong_input' }

/** The least of what this buyer may have. wrong_input: something is not what it can be, so nothing is priced. */
export function priceLine(line: LineToPrice): PricedLine {
  if (!isRight(line)) return { totalSatang: null, why: 'wrong_input' }
  // What nobody said counts as a drug, and as closed. No topic lets members pay less for a drug.
  // No product says yet that it is formula for infants. What may be it has the other prices too, as on the server.
  const asDrug = isAsDrug(line.product)
  const mayBeLess = line.product.isInfantFormula !== true
  const allowed: [Source, boolean][] = [['retail', true], ['member', mayBeLess && line.isMember === true && !asDrug], ['quantity', mayBeLess && (!asDrug || line.drugBulkPrice === true)]]

  const now = line.unitRetiredAt !== null && line.unitRetiredAt <= line.at ? [] : pricesAt(line.prices, line.at)
  let best: { satang: number; per: number; from: Source } | undefined
  for (const [from] of allowed.filter(([, is]) => is)) { // of two that are the same the first
    for (const { satang, isTotal, minQty } of now.filter((p) => sourceOf(p) === from && p.minQty <= line.quantity)) {
      const per = isTotal ? minQty : 1
      if (!best || BigInt(satang) * BigInt(best.per) < BigInt(best.satang) * BigInt(per)) best = { satang, per, from }
    }
  }
  if (!best) return { totalSatang: null, why: 'no_price' }

  // Rounded once, for the whole line, and never through a fraction. So 3 for 100 baht are 100 baht, and 4 are 133.33.
  const per = BigInt(best.per)
  const total = Number((2n * BigInt(best.satang) * BigInt(line.quantity) + per) / (2n * per))
  if (!isWhole(total, 1)) return { totalSatang: null, why: 'wrong_input' }
  return { totalSatang: total, priceSatang: best.satang, per: best.per, from: best.from }
}

/** Whether the rules for a drug hold for it: also while it may be one. */
export const isAsDrug = ({ kind, needsPharmacist, namedLikeDrug }: ProductToPrice) => (kind ?? 'drug') === 'drug' || needsPharmacist !== false || namedLikeDrug !== false

/** Whether these rules know it. null is known: nobody said. */
export const isKnownKind = (kind: ProductToPrice['kind']) => kinds.includes(kind ?? 'drug')

const sourceOf = (p: ShopPrice): Source => (p.kind === 'retail' && p.minQty > 1 ? 'quantity' : p.kind)

/** Those that hold at a time, by quantity. */
function pricesAt(all: readonly ShopPrice[], at: number) {
  const set = new Map(all.map((p) => [`${p.kind} ${p.minQty} ${p.startsAt}`, p])) // the last one for the same time
  const now = new Map<string, ShopPrice>()
  for (const p of [...set.values()].toSorted((a, b) => a.startsAt - b.startsAt)) if (!p.isCancelled && p.startsAt <= at) now.set(`${p.kind} ${p.minQty}`, p)
  return [...now.values()].flatMap((p) => (p.satang === null ? [] : [{ ...p, satang: p.satang }])).toSorted((a, b) => a.minQty - b.minQty)
}

export const isWhole = (n: number, least: number) => Number.isSafeInteger(n) && n >= least

export const isObject = (x: unknown) => typeof x === 'object' && x !== null && !Array.isArray(x)

// The data comes from a store in the browser, which keeps no types. One wrong price is enough: without it another price
// would be taken in silence. A kind that these rules do not know may be one of a drug.
function isRight({ product, prices, quantity, unitRetiredAt, at }: LineToPrice) {
  return isObject(product) && isKnownKind(product.kind) && [true, false, null].includes(product.isInfantFormula ?? null) && Array.isArray(prices) && [...prices].every((p: ShopPrice) =>
    isObject(p) && (p.kind === 'retail' || p.kind === 'member') && isWhole(p.minQty, 1) && (p.satang === null || isWhole(p.satang, 1)) && Number.isSafeInteger(p.startsAt) &&
    typeof p.isTotal === 'boolean' && typeof p.isCancelled === 'boolean') &&
    isWhole(quantity, 1) && Number.isSafeInteger(at) && (unitRetiredAt === null || Number.isSafeInteger(unitRetiredAt))
}
