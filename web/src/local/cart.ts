import { priceLine, type LineToPrice, type LotInShop, type PickedLot, type ProductToSell, type SaleBill, type SaleFacts, type SaleLine, type ShopPrice } from '@pharmaflow/rules'

// The bill that is being sold (test/scenarios/POS-02.md, from S40 on). It is plain data that can be kept and read again, and
// every action gives a new one. It holds what people chose and what they saw. Amounts, lots and gates are in cart-check.ts.

export interface UnitForSale { id: number; name: string; factor: number; retiredAt: number | null; prices: readonly ShopPrice[] }
/** cost: only on a device that may have it. It never gets into the cart. */
export interface ProductForSale { id: number; product: ProductToSell; units: readonly UnitForSale[]; cost: SaleLine['cost'] }

type OfThePerson = 'seesCost' | 'ceiling' | 'sellerPinAt'
/** What this device knows now. person: whose rights these are. For a bill of somebody else they count for nothing. */
export interface Around extends Omit<SaleFacts, OfThePerson> {
  products: ReadonlyMap<number, ProductForSale>
  person: Pick<SaleFacts, OfThePerson> & { id: number }
}

/** price: for one of the unit. share: hundredths of a percent. off: satang for the whole line. */
export type LineDiscount = { price: number } | { share: number } | { off: number }
type BillDiscount = NonNullable<SaleBill['discount']>
/** by: who gave it. okBy: who sold on with it, after seeing whose it is. */
export interface Given<How> { how: How; by: number; okBy: number }

export interface CartLine {
  /** Never used again in this cart. */
  key: number
  productId: number
  unitId: number
  quantity: number
  given: Given<LineDiscount> | null
  /** In the base unit, for the whole quantity. */
  picked: readonly PickedLot[] | null
  newLotExpiresOn: string | null
}

const topicNames = ['drugBulkPrice', 'drugItemDiscount', 'drugBillDiscount'] as const
/** What the device knew about a product when it was put in, or when somebody last accepted what changed. */
export interface Seen {
  productId: number
  at: number
  today: string
  topics: Pick<SaleFacts, (typeof topicNames)[number]>
  product: ProductToSell
  units: readonly UnitForSale[]
  lots: readonly LotInShop[]
}

export interface Cart {
  version: 1
  id: string
  sellerId: number
  nextKey: number
  lines: readonly CartLine[]
  discount: Given<BillDiscount> | null
  seen: readonly Seen[]
}

export type Refusal = 'not_here' | 'no_such_line' | 'quantity_wrong' | 'discount_wrong' | 'lots_wrong' | 'day_wrong' | 'changed_again'
type Clears = 'given' | 'picked' | 'newLotExpiresOn'
/** What somebody chose that does not hold any more. The screen has to say it. key null: the discount of the bill. */
export type Cleared = { key: number; what: Clears; was: CartLine[Clears] } | { key: null; what: 'discount'; was: Cart['discount'] }
/** refused: nothing changed, and why. */
export interface Did { cart: Cart; cleared: Cleared[]; refused: Refusal | null }

const did = (cart: Cart, cleared: Cleared[] = []): Did => ({ cart, cleared, refused: null })
export const refuse = (cart: Cart, refused: Refusal): Did => ({ cart, cleared: [], refused })

export const isWhole = (n: unknown, least: number, most = Number.MAX_SAFE_INTEGER): n is number => Number.isSafeInteger(n) && (n as number) >= least && (n as number) <= most
export const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x)
/** Four digits, as in the field where a quantity is typed (entry.ts). */
export const isQuantity = (n: unknown) => isWhole(n, 1, 9999)
const has = (how: object, name: string, least: number, most?: number) => Object.keys(how).length === 1 && isWhole((how as Record<string, unknown>)[name], least, most)
export const isLineDiscount = (how: unknown) => isObject(how) && (has(how, 'price', 1) || has(how, 'share', 1, 9999) || has(how, 'off', 1))
export const isBillDiscount = (how: unknown) => isObject(how) && (has(how, 'satang', 1) || has(how, 'share', 1, 10_000))

export const newCart = (id: string, sellerId: number): Cart => ({ version: 1, id, sellerId, nextKey: 1, lines: [], discount: null, seen: [] })

/** Somebody else sells on. What the one before gave stays in that name. */
export const sellAs = (cart: Cart, sellerId: number): Cart => ({ ...cart, sellerId })

/** The same again goes on its line, unless somebody gave a price or a lot there. */
export function addProduct(cart: Cart, around: Around, productId: number, unitId: number, quantity = 1): Did {
  if (!isQuantity(quantity)) return refuse(cart, 'quantity_wrong')
  const seen = seenWith(cart, around, productId, unitId)
  if (!seen) return refuse(cart, 'not_here')
  const same = cart.lines.find((l) => l.productId === productId && l.unitId === unitId && !l.given && !l.picked && l.newLotExpiresOn === null)
  if (same) return setQuantity(cart, same.key, same.quantity + quantity)
  const line: CartLine = { key: cart.nextKey, productId, unitId, quantity, given: null, picked: null, newLotExpiresOn: null }
  return did({ ...cart, nextKey: cart.nextKey + 1, lines: [...cart.lines, line], seen })
}

/** A price for one stays, whatever the quantity (POS-02/S9). An amount off the line, lots and a box were for the old one. */
export function setQuantity(cart: Cart, key: number, quantity: number): Did {
  const line = lineOf(cart, key)
  if (!line) return refuse(cart, 'no_such_line')
  if (!isQuantity(quantity)) return refuse(cart, 'quantity_wrong')
  if (quantity === line.quantity) return did(cart)
  const isMore = quantity > line.quantity
  return change(cart, line, { quantity }, ['picked', ...(line.given && 'off' in line.given.how ? ['given' as const] : []), ...(isMore ? ['newLotExpiresOn' as const] : [])], !isMore)
}

export function setUnit(cart: Cart, around: Around, key: number, unitId: number): Did {
  const line = lineOf(cart, key)
  if (!line) return refuse(cart, 'no_such_line')
  if (line.unitId === unitId) return did(cart)
  const seen = seenWith(cart, around, line.productId, unitId)
  return seen ? change({ ...cart, seen }, line, { unitId }, ['given', 'picked', 'newLotExpiresOn'], true) : refuse(cart, 'not_here')
}

export function removeLine(cart: Cart, key: number): Did {
  const line = lineOf(cart, key)
  if (!line) return refuse(cart, 'no_such_line')
  const lines = cart.lines.filter((l) => l !== line)
  return withoutAmount({ ...cart, lines, seen: cart.seen.filter((s) => lines.some((l) => l.productId === s.productId)) }, [])
}

/** null: the normal price again. Whether the seller may do so is for the gates. */
export function setPrice(cart: Cart, around: Around, key: number, how: LineDiscount | null): Did {
  const line = lineOf(cart, key)
  if (!line) return refuse(cart, 'no_such_line')
  if (how === null) return change(cart, line, { given: null })
  if (!isLineDiscount(how)) return refuse(cart, 'discount_wrong')
  const now = lookAt(around, line.productId)
  if (!now || !unitOf(now, line)) return refuse(cart, 'not_here')
  if ((overrideOf(how, toPrice(now, line)) ?? 0) < 1) return refuse(cart, 'discount_wrong')
  return change(cart, line, { given: givenBy(cart, how) })
}

export function setBillDiscount(cart: Cart, how: BillDiscount | null): Did {
  if (how !== null && !isBillDiscount(how)) return refuse(cart, 'discount_wrong')
  return did({ ...cart, discount: how && givenBy(cart, how) })
}

/** Lots that may not be sold are taken here too: the gates stop them and say why. */
export function pickLots(cart: Cart, around: Around, key: number, picked: readonly PickedLot[] | null): Did {
  const line = lineOf(cart, key)
  if (!line) return refuse(cart, 'no_such_line')
  const now = lookAt(around, line.productId)
  const unit = now && unitOf(now, line)
  if (!unit) return refuse(cart, 'not_here')
  if (picked !== null) {
    const isRight = picked.every((p) => isWhole(p.lotId, 1) && isWhole(p.quantity, 1)) && new Set(picked.map((p) => p.lotId)).size === picked.length
    if (!isRight || picked.reduce((n, p) => n + p.quantity, 0) !== line.quantity * unit.factor) return refuse(cart, 'lots_wrong')
  }
  return change(cart, line, { picked: picked && picked.map(({ lotId, quantity }) => ({ lotId, quantity })) })
}

/** The last day on the box in hand, such as 2026-12-31. The gates say when it is past or no day. */
export function setBoxDay(cart: Cart, key: number, newLotExpiresOn: string | null): Did {
  const line = lineOf(cart, key)
  if (!line) return refuse(cart, 'no_such_line')
  if (newLotExpiresOn !== null && typeof newLotExpiresOn !== 'string') return refuse(cart, 'day_wrong')
  return change(cart, line, { newLotExpiresOn })
}

const lineOf = (cart: Cart, key: number) => cart.lines.find((l) => l.key === key)
const givenBy = <How>({ sellerId }: Cart, how: How): Given<How> => ({ how, by: sellerId, okBy: sellerId })

function change(cart: Cart, line: CartLine, to: Partial<CartLine>, clears: Clears[] = [], isLess = false): Did {
  const cleared = clears.flatMap((what): Cleared[] => (line[what] === null ? [] : [{ key: line.key, what, was: line[what] }]))
  const next: CartLine = { ...line, ...Object.fromEntries(clears.map((what) => [what, null])), ...to }
  const now = { ...cart, lines: cart.lines.map((l) => (l === line ? next : l)) }
  return isLess ? withoutAmount(now, cleared) : did(now, cleared)
}

/** An amount off the whole bill was for more than there is now. A share still means the same. */
function withoutAmount(cart: Cart, cleared: Cleared[]): Did {
  const { discount } = cart
  return discount && 'satang' in discount.how ? did({ ...cart, discount: null }, [...cleared, { key: null, what: 'discount', was: discount }]) : did(cart, cleared)
}

/** What was seen stays as it was when the same product comes again. Otherwise a new price would come in with it unsaid. */
function seenWith(cart: Cart, around: Around, productId: number, unitId: number): Cart['seen'] | null {
  const now = lookAt(around, productId)
  const unit = now && unitOf(now, { unitId })
  if (!unit) return null
  const seen = cart.seen.find((s) => s.productId === productId)
  if (!seen) return [...cart.seen, now]
  return unitOf(seen, { unitId }) ? cart.seen : cart.seen.map((s) => (s === seen ? { ...s, units: [...s.units, unit] } : s))
}

export const unitOf = (seen: Pick<Seen, 'units'>, { unitId }: Pick<CartLine, 'unitId'>) => seen.units.find((u) => u.id === unitId)

// Only these fields get into the cart and out of it, so a cost beside them in the data of the device does not. A new field
// of the rules does not compile until it is here.
const namesOf = <T>(all: Record<keyof T, true>) => Object.keys(all) as (keyof T)[]
export const productFields = namesOf<ProductToSell>({ kind: true, needsPharmacist: true, namedLikeDrug: true, isInfantFormula: true, legalClass: true, hasIngredient: true, isForSale: true })
const unitFields = namesOf<UnitForSale>({ id: true, name: true, factor: true, retiredAt: true, prices: true })
const lotFields = namesOf<LotInShop>({ id: true, productId: true, expiresOn: true, sellable: true, quarantined: true, toDestroy: true })
const pick = <T>(from: T, fields: readonly (keyof T)[]) => Object.fromEntries(fields.map((name) => [name, from[name]])) as T

/** undefined: this device does not have it any more, or not in a form that can be read. */
export function lookAt(around: Around, productId: number): Seen | undefined {
  const its = around.products.get(productId)
  if (!isObject(its) || !isObject(its.product) || !Array.isArray(its.units)) return undefined
  return {
    productId, at: around.at, today: around.today, topics: pick(around, topicNames) as Seen['topics'], product: pick(its.product as unknown as ProductToSell, productFields),
    units: (its.units as UnitForSale[]).map((u) => pick(u, unitFields)), lots: lotsFor(around.lots, new Set([productId])),
  }
}

/** Those of these products, those with the same number as one of them, and those of which nobody can tell. */
export function lotsFor(lots: readonly LotInShop[], products: ReadonlySet<number>, picked: Iterable<number> = []): readonly LotInShop[] {
  if (!Array.isArray(lots)) return lots
  const all = lots as LotInShop[]
  const ids = new Set([...picked, ...all.flatMap((l) => (isObject(l) && products.has(l.productId) ? [l.id] : []))])
  return all.filter((l) => !isObject(l) || !isWhole(l.productId, 1) || products.has(l.productId) || ids.has(l.id)).map((l) => (isObject(l) ? pick(l, lotFields) : l))
}

/** For the rules. Customers are not here yet, so nobody is a member. */
export function toPrice(seen: Seen, line: CartLine): LineToPrice {
  const { retiredAt, prices } = unitOf(seen, line)!
  return { product: seen.product, unitRetiredAt: retiredAt, prices, quantity: line.quantity, isMember: false, drugBulkPrice: seen.topics.drugBulkPrice, at: seen.at }
}

/** The price for one that the rules take. It is rounded up, so nobody gives more than was asked. null: there is no such price. */
export function overrideOf(how: LineDiscount | undefined, line: LineToPrice): number | null {
  if (!how) return null
  if ('price' in how) return how.price
  const { totalSatang } = priceLine(line)
  if (totalSatang === null) return null
  const [total, whole, quantity] = [BigInt(totalSatang), 10_000n, BigInt(line.quantity)]
  const left = 'share' in how ? total * (whole - BigInt(how.share)) : (total - BigInt(how.off)) * whole
  const each = left <= 0n ? 0n : (left + whole * quantity - 1n) / (whole * quantity)
  return each * quantity < total ? Number(each) : null // rounded up it may be no less than the normal price
}
