import { isPlain, isOfClass, mainIn, type Mains } from './added-products'
import { isQuantity, lookAt, productFields, topicNames, unitOf, type Around, type Cart, type CartLine, type Cleared, type Seen } from './cart'
import type { LotInShop } from '@pharmaflow/rules'
import type { ProductOnDay } from './sale-data'

// A cart with products that somebody said are the same things as others of the shop (test/scenarios/POS-03.md, from S140 on).

const isSame = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

/** What became of a line. into: it went on the line with that key. isCounted: false when more came of it than a line can have, so it has the number of the unit before. */
export interface Turned { from: CartLine; to: CartLine; into: number | null; isCounted: boolean }

/** What was seen of one, as if it had been seen of the main one. Its unit is as much as that of the main one, so only the price of that can be another. */
function asMain(from: Seen, now: Seen, unitId: number, sold: number): Seen {
  const unit = unitOf(from, { unitId: sold })!
  const its = unitOf(now, { unitId })!
  // Those that held then, whenever the other one was seen.
  const held = unit.prices.filter((p) => p.startsAt <= from.at).toSorted((a, b) => a.startsAt - b.startsAt).map((p, i) => ({ ...p, startsAt: i }))
  // A price for so many together stays, and one for each is for each of the smaller unit.
  const prices = unit.factor === 1 ? held : held.map((p) => (p.isTotal && p.minQty > 1 ? { ...p, minQty: p.minQty * unit.factor } : { ...p, minQty: p.minQty > 1 ? p.minQty * unit.factor : 1, satang: p.satang && Math.max(1, Math.round(p.satang / unit.factor)) }))
  // Between two that are surely no drugs only these are told: the gates ask by themselves for all else.
  const { isInfantFormula, isForSale } = from.product
  const product = isPlain(from.product) && isPlain(now.product) ? { ...now.product, isInfantFormula: now.product.isInfantFormula ? isInfantFormula : now.product.isInfantFormula, isForSale } : { ...from.product, baseUnit: now.product.baseUnit }
  return { ...from, productId: now.productId, product, units: [{ ...its, prices }] }
}
/** Of two that saw the same product: of each thing the one that is not as it is now, so that whoever sells is told. */
function both(mine: Seen, other: Seen, now: Seen): Seen {
  const pick = <T extends object>(names: readonly (keyof T)[], a: T, b: T, is: T) => Object.fromEntries(names.map((name) => [name, isSame(a[name], is[name]) ? b[name] : a[name]])) as T
  const [unit] = other.units
  const old = unitOf(mine, { unitId: unit!.id })
  const isAsNow = isSame(old, unitOf(now, { unitId: unit!.id })) && !old?.prices.some((p) => p.startsAt > mine.at && p.startsAt <= now.at)
  const units = !old ? [...mine.units, unit!] : isAsNow ? mine.units.map((u) => (u === old ? unit! : u)) : mine.units
  return { ...mine, topics: pick(topicNames, mine.topics, other.topics, now.topics), product: pick(productFields, mine.product, other.product, now.product), units }
}

/** The cart with the main product in place of each that is the same as it. Nothing that somebody confirmed of the one before counts for it: approvals hang on the product. */
export function withMain(cart: Cart, around: Around, mains: Mains): { cart: Cart; turned: Turned[]; cleared: Cleared[] } {
  const [turned, cleared]: [Turned[], Cleared[]] = [[], []]
  const next = mains.size ? cart.seen.reduce((before, from): Cart => {
    const main = mainIn(mains, from.productId)
    const now = main && lookAt(around, main.product)
    if (!now || !unitOf(now, { unitId: main.unit })) return before
    let { lines } = before
    for (const line of before.lines.filter((l) => l.productId === from.productId)) {
      const { factor } = unitOf(from, line)!
      const isCounted = isQuantity(line.quantity * factor)
      // A price was for one of the larger unit, and lots are those of a product.
      const gone = (['given', 'picked', 'newLotExpiresOn'] as const).filter((what) => line[what] !== null && (what === 'picked' || factor !== 1))
      const to: CartLine = { ...line, ...Object.fromEntries(gone.map((what) => [what, null])), productId: main.product, unitId: main.unit, quantity: isCounted ? line.quantity * factor : line.quantity, was: line.was ?? line.productId }
      const same = lines.find((l) => l !== line && l.productId === to.productId && l.unitId === to.unitId && !l.picked && isSame([l.given, l.newLotExpiresOn], [to.given, to.newLotExpiresOn]) && !(to.given && 'off' in to.given.how) && isCounted && isQuantity(l.quantity + to.quantity))
      lines = same ? lines.filter((l) => l !== line).map((l) => (l === same ? { ...l, quantity: l.quantity + to.quantity } : l)) : lines.map((l) => (l === line ? to : l))
      turned.push({ from: line, to, into: same?.key ?? null, isCounted })
      cleared.push(...gone.map((what) => ({ key: line.key, what, was: line[what] })))
    }
    const its = before.lines.filter((l) => l.productId === from.productId)
    const seen = asMain(from, now, main.unit, (its.find((l) => unitOf(from, l)!.factor !== 1) ?? its[0]!).unitId)
    const mine = before.seen.find((s) => s.productId === main.product)
    return { ...before, lines, seen: before.seen.flatMap((s) => (s.productId === from.productId ? (mine ? [] : [seen]) : s === mine ? [both(mine, seen, now)] : [s])) }
  }, cart) : cart
  return { cart: next, turned, cleared }
}

/** For a bill that may have been sold, or is being paid, and so stays as it is: what the set does not have any more, as it was seen, with its lots. Nobody finds these. One that is a drug by now is not sold as something else. */
export function standIns<Its extends { products: ReadonlyMap<number, ProductOnDay>; lots: readonly LotInShop[] }>(cart: Cart, names: ReadonlyMap<number, string>, day: Its, mains: Mains): Its {
  const { products, lots } = day
  const all = mains.size ? cart.seen.flatMap(({ productId: id, product, units }): ProductOnDay[] => {
    const main = products.has(id) ? undefined : products.get(mainIn(mains, id)?.product ?? 0)
    if (!main) return []
    const isDrugNow = !isPlain(main.product) && !(product.kind === 'drug' && isOfClass(main.product, product.legalClass))
    return [{
      id, tradeName: names.get(id) ?? main.tradeName, nameTh: null, genericName: null, otherNames: [], strengthText: null, dosageForm: product.dosageForm ?? null, timesSold: null, stock: null, cost: null, isStandIn: true,
      cannotSellBecause: isDrugNow ? ['named_like_drug'] : [], product: { ...product, namedLikeDrug: product.namedLikeDrug || isDrugNow }, units: units.map((u) => ({ ...u, barcodes: [] })),
    }]
  }) : []
  if (!all.length) return day
  const its = new Map(all.map((each) => [each.id, each]))
  return { ...day, products: new Map([...products, ...its]), lots: [...lots, ...cart.seen.flatMap((s) => (its.has(s.productId) ? s.lots : []))] }
}
