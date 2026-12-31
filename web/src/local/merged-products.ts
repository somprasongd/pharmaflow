import { isPlain, mainIn, type Mains } from './added-products'
import { isQuantity, lookAt, productFields, topicNames, toPrice, unitOf, type Around, type Cart, type CartLine, type Cleared, type Seen } from './cart'
import { priceLines, type DrugFacts, type LotInShop } from '@pharmaflow/rules'
import type { ProductOnDay } from './sale-data'

// A cart with products that somebody said are the same things as others of the shop (test/scenarios/POS-03.md, from S140 on).

const isSame = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

/** What became of a line. into: it went on the line with that key. */
export interface Turned { from: CartLine; to: CartLine; into: number | null }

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

const totalOf = (seen: Seen, lines: readonly CartLine[]) => priceLines(lines.map((l) => toPrice(seen, l))).reduce<number | null>((sum, { totalSatang }) => (sum === null || totalSatang === null ? null : sum + totalSatang), 0)
/** was: what all these lines came to before. When it is another amount now and what was seen does not say so, as of two units or of a price that was rounded, it is seen as the price of all of them. */
function withTotal(seen: Seen, now: Seen, unitId: number, lines: readonly CartLine[], was: number | null): Seen {
  const [is, its] = [totalOf(now, lines), lines.filter((l) => l.unitId === unitId)]
  const others = totalOf(seen, lines.filter((l) => l.unitId !== unitId))
  if (was === null || is === null || others === null || was === is || was <= others || totalOf(seen, lines) !== is) return seen
  const [count, satang] = [its.reduce((n, l) => n + l.quantity, 0), was - others]
  // The rules take a price for so many together of what is surely no drug. Of all else it is one for each, and never the one of now.
  const isTogether = count > 1 && isPlain(seen.product) && seen.product.isInfantFormula !== true
  const each = { kind: 'retail' as const, minQty: 1, satang: Math.max(1, Math[isTogether || was > is ? 'ceil' : 'floor'](satang / count)), isTotal: false, isCancelled: false, startsAt: 0 }
  return { ...seen, units: seen.units.map((u) => (u.id === unitId ? { ...u, prices: isTogether ? [each, { ...each, minQty: count, satang, isTotal: true }] : [each] } : u)) }
}

/** The cart with the main product in place of each that is the same as it. tooMany: lines that would be more than a line can have. Those stay, and as the set does not have them any more nobody pays before somebody changed how many. Nothing that somebody confirmed of the one before counts for it: approvals hang on the product. */
export function withMain(cart: Cart, around: Around, mains: Mains): { cart: Cart; turned: Turned[]; cleared: Cleared[]; tooMany: CartLine[] } {
  const [turned, cleared, tooMany]: [Turned[], Cleared[], CartLine[]] = [[], [], []]
  const next = mains.size ? cart.seen.reduce((before, from): Cart => {
    const main = mainIn(mains, from.productId)
    const now = main && lookAt(around, main.product)
    if (!now || !unitOf(now, { unitId: main.unit })) return before
    let { lines } = before
    const its = lines.filter((l) => l.productId === from.productId)
    const over = its.filter((l) => !isQuantity(l.quantity * unitOf(from, l)!.factor))
    if (over.length) { tooMany.push(...over); return before }
    for (const line of its) {
      const { factor } = unitOf(from, line)!
      // A price was for one of the larger unit, and lots are those of a product.
      const gone = (['given', 'picked', 'newLotExpiresOn'] as const).filter((what) => line[what] !== null && (what === 'picked' || factor !== 1))
      const to: CartLine = { ...line, ...Object.fromEntries(gone.map((what) => [what, null])), productId: main.product, unitId: main.unit, quantity: line.quantity * factor, was: line.was ?? line.productId }
      const same = lines.find((l) => l !== line && l.productId === to.productId && l.unitId === to.unitId && !l.picked && isSame([l.given, l.newLotExpiresOn], [to.given, to.newLotExpiresOn]) && !(to.given && 'off' in to.given.how) && isQuantity(l.quantity + to.quantity))
      lines = same ? lines.filter((l) => l !== line).map((l) => (l === same ? { ...l, quantity: l.quantity + to.quantity } : l)) : lines.map((l) => (l === line ? to : l))
      turned.push({ from: line, to, into: same?.key ?? null })
      cleared.push(...gone.map((what) => ({ key: line.key, what, was: line[what] })))
    }
    const seen = asMain(from, now, main.unit, (its.find((l) => unitOf(from, l)!.factor !== 1) ?? its[0]!).unitId)
    const mine = before.seen.find((s) => s.productId === main.product)
    const [was, more] = [totalOf(from, its), mine ? totalOf(mine, before.lines.filter((l) => l.productId === main.product)) : 0]
    const all = withTotal(mine ? both(mine, seen, now) : seen, now, main.unit, lines.filter((l) => l.productId === main.product), was === null || more === null ? null : was + more)
    // That the goods in hand have not expired was said of the one before.
    const inDate = before.inDate && { ...before.inDate, items: before.inDate.items.filter((i) => i.productId !== from.productId) }
    return { ...before, inDate, lines, seen: before.seen.flatMap((s) => (s.productId === from.productId ? (mine ? [] : [all]) : s === mine ? [all] : [s])) }
  }, cart) : cart
  return { cart: next, turned, cleared, tooMany }
}

type Product = ProductOnDay['product']
/** Sold as what it was seen as, something of the main one would not be looked at: it may be a drug, or have one in it, and nobody saw that. */
function isStricter(now: Product, was: Product) {
  if (isPlain(now)) return false
  if ((now.needsPharmacist && !was.needsPharmacist) || (now.namedLikeDrug && !was.namedLikeDrug)) return true
  return now.kind === null || now.kind === 'drug' || now.legalClass !== null ? !(was.kind === 'drug' && now.legalClass !== null && now.legalClass === was.legalClass) : isPlain(was)
}
/** What is known of drugs, also by the numbers of those that the data do not have any more: what is in the main one is in them. */
const asOfMain = (drugs: DrugFacts, mainOf: (id: number) => number): DrugFacts => ({
  ...drugs, inProduct: (id) => drugs.inProduct(mainOf(id)), ofTopic: (code, id) => drugs.ofTopic(code, mainOf(id)), ...(drugs.ofPatientTopic && { ofPatientTopic: (code, id) => drugs.ofPatientTopic!(code, mainOf(id)) }),
})

/** For a bill that may have been sold, or is being paid, and so stays as it is: what the set does not have any more, as it was seen, with its lots. Nobody finds these. One that is a drug by now is not sold as something else, nor one of which nobody can tell any more what is in it. */
export function standIns<Its extends { products: ReadonlyMap<number, ProductOnDay>; lots: readonly LotInShop[]; drugs?: DrugFacts | null | undefined }>(cart: Cart, names: ReadonlyMap<number, string>, day: Its, mains: Mains): Its {
  const { products, lots, drugs } = day
  // Of what was seen as a thing without any drug in it nobody asked what is in it. When there may be one in the main one, that is stricter.
  const plain = new Set(cart.seen.flatMap((s) => (isPlain(s.product) ? [s.productId] : [])))
  const mainOf = (id: number) => (products.has(id) ? id : plain.has(id) ? 0 : drugs?.inProduct(id).known === 'not_here' ? mainIn(mains, id)?.product ?? id : id)
  const all = mains.size ? cart.seen.flatMap(({ productId: id, product, units }): ProductOnDay[] => {
    const main = products.has(id) ? undefined : products.get(mainIn(mains, id)?.product ?? 0)
    if (!main) return []
    const isDrugNow = isStricter(main.product, product)
    // Once whoever sells accepted that it waits, it was seen so. It does no longer when the main one does not, and all that is in it is known.
    const isUnknown = product.hasIngredient === true && !!drugs && drugs.inProduct(mainOf(id)).known !== 'complete'
    return [{
      id, tradeName: names.get(id) ?? main.tradeName, nameTh: null, genericName: null, otherNames: [], strengthText: null, dosageForm: product.dosageForm ?? null, timesSold: null, stock: null, cost: null, isStandIn: true,
      cannotSellBecause: isDrugNow ? ['named_like_drug'] : isUnknown ? ['not_confirmed'] : [], product: { ...product, namedLikeDrug: product.namedLikeDrug || isDrugNow, needsPharmacist: isUnknown || (product.needsPharmacist && main.product.needsPharmacist) }, units: units.map((u) => ({ ...u, barcodes: [] })),
    }]
  }) : []
  if (!all.length) return day
  const its = new Map(all.map((each) => [each.id, each]))
  return { ...day, ...(drugs && { drugs: asOfMain(drugs, mainOf) }), products: new Map([...products, ...its]), lots: [...lots, ...cart.seen.flatMap((s) => (its.has(s.productId) ? s.lots : []))] }
}
