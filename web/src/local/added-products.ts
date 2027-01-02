import type { ProductToSell } from '@pharmaflow/rules'
import { isObject, isQuantity, notFor, type Cart, type CartLine } from './cart'
import type { Drugs } from './drug-data'
import { isAdded, isNew, uuidOf, type Added, type InShop, type NewProduct } from './new-product'
import { keyOf, nameKeys } from './products'
import type { ProductInShop } from './sale-data'
import { compare, plainly, strengthsIn, type Strengths } from './strength'

// The products that somebody added on this device, among those of the server (test/scenarios/POS-03.md, from S29 on).

/** What the ingredients are called, as far as this device has data of drugs. */
export const drugNames = (drugs: Drugs | null | undefined): ReadonlySet<string> => new Set(drugs?.data.ingredients.flatMap(({ nameEn, nameTh, otherNames }) => [nameEn, nameTh ?? '', ...otherNames].flatMap(nameKeys)))
/** Whether a name is one of those, with or without a strength, as the server tells it. */
export const isLikeDrug = (name: string, names: ReturnType<typeof drugNames>) => nameKeys(name).some((key) => names.has(key))

const noDrug: Omit<ProductToSell, 'isForSale' | 'dosageForm' | 'baseUnit' | 'bottleMl'> = { kind: 'other', needsPharmacist: false, namedLikeDrug: false, isInfantFormula: null, legalClass: null, hasIngredient: null }
/** As the server makes it (AddFromTill in internal/modules/catalog). */
export const asProduct = ({ id, name, unit, satang, barcode, by, at, drug }: NewProduct, real: Added['real'] = null, hides: Added['hides'] = [], drugs: Added['drugs'] = [], plain: Added['plain'] = []): ProductInShop => ({
  id, fingerprint: uuidOf(id), tradeName: name, nameTh: null, genericName: null, otherNames: [], strengthText: null, dosageForm: null, bottleMl: null, labelKey: null, cannotSellBecause: drugs.length ? ['named_like_drug'] : [], timesSold: null, product: { ...noDrug, ...(drug && { kind: 'drug', legalClass: drug.class }), namedLikeDrug: drugs.length > 0 },
  units: [{ id, name: unit, factor: 1, retiredAt: null, barcodes: barcode === null ? [] : [{ barcode, isConfirmed: true }], prices: [{ kind: 'retail', minQty: 1, satang, isTotal: false, isCancelled: false, startsAt: 0 }] }],
  added: { id, name, unit, satang, barcode, by, at, ...(drug && { drug }), real, hides, drugs, plain },
})

const plainKinds = ['medical_supply', 'supplement', 'food', 'cosmetic', 'household', 'other']
/** Surely no drug, and nothing that has in it what a drug has. */
export const isPlain = ({ kind, needsPharmacist, namedLikeDrug, legalClass, hasIngredient }: ProductInShop['product']) =>
  kind !== null && plainKinds.includes(kind) && !needsPharmacist && !namedLikeDrug && legalClass === null && (hasIngredient === false || (hasIngredient === null && kind !== 'supplement'))
/** What the server made of one whose class somebody said with their PIN, and it is that and confirmed: no other drug. */
const isMadeOf = ({ tillId, product }: ProductInShop, { id, drug }: NewProduct) => !!drug && tillId === uuidOf(id) && isOfClass(product, drug.class)
export const isOfClass = ({ kind, legalClass, needsPharmacist, namedLikeDrug }: ProductInShop['product'], its: string | null) => kind === 'drug' && its !== null && legalClass === its && !needsPharmacist && !namedLikeDrug

/** What each one that is not in the set any more is sold as: by its number in the shop, and by the one that this device made. */
export type Mains = ReadonlyMap<number | string, InShop>
/** One is left out when its unit is not there, or is another one than the server said, and when it is the same as two. Nobody guesses then. */
export function mainsOf(products: readonly ProductInShop[]): Mains {
  const all = products.flatMap((each) => {
    // One that is damaged takes no other with it.
    try { return (each.replaces ?? []).flatMap((its) => (each.units.some((u) => u.id === its.unitId && u.factor === its.factor) ? [{ ...its, main: each.id }] : [])) } catch { return [] }
  })
  if (!all.length) return new Map()
  const here = new Set(products.filter(isObject).map(({ id }) => id))
  const isOne = ({ productId, tillId }: (typeof all)[number]) => !here.has(productId) && all.filter((its) => its.productId === productId || (tillId && its.tillId === tillId)).length === 1
  return new Map(all.filter(isOne).flatMap(({ productId, tillId, unitId, main }) => [productId, ...(tillId ? [tillId] : [])].map((key) => [key, { product: main, unit: unitId }] as const)))
}
export const mainIn = (mains: Mains, id: number) => mains.get(isNew(id) ? uuidOf(id) : id)
/** Only other shops sell it. The server takes a bill of the new product all the same, and a person looks at it later. */
const isElsewhere = ({ cannotSellBecause: why, product }: ProductInShop) => why.length > 0 && why.every((each) => each === 'not_in_shop') && isPlain(product)
/** Those of the server with those that were added here. One that nobody can read is left out, and takes nothing else with it. */
export function withAdded(products: readonly ProductInShop[], rows: readonly unknown[]): readonly ProductInShop[] {
  const right = rows.filter(isAdded)
  if (!right.length) return products
  const mains = mainsOf(products)
  /** null: of more than one, so nobody knows of which. */
  const byKey = new Map<string, Added['real']>()
  const elsewhere = new Map<string, number[]>()
  const drugs = new Map<string, InShop[]>()
  const plains = new Map<string, number[]>()
  for (const its of products) {
    try {
      const { id, tillId, units } = its
      const base = units.find(({ factor, retiredAt }) => factor === 1 && retiredAt === null)
      const keys = [...(tillId && base ? [{ key: tillId, unit: base.id, isSure: true }] : []), ...units.flatMap((unit) => unit.barcodes.map(({ barcode, isConfirmed }) => ({ key: keyOf(barcode), unit: unit.id, isSure: isConfirmed })))]
      const isOut = isElsewhere(its)
      for (const { key, unit, isSure } of keys) {
        if (!isPlain(its.product)) drugs.set(key, [...(drugs.get(key) ?? []), { product: id, unit }])
        else if (key !== tillId) plains.set(key, [...(plains.get(key) ?? []), id])
        if (isOut) elsewhere.set(key, [...(elsewhere.get(key) ?? []), id])
        else if (isSure) byKey.set(key, byKey.has(key) && byKey.get(key)?.product !== id ? null : { product: id, unit })
      }
    } catch { /* onDay leaves this one out too. */ }
  }
  return [...products, ...right.map((row) => {
    // Somebody said what it is, so neither its barcode nor another shop says anything else.
    const main = mainIn(mains, row.id)
    const inShop = main && products.filter(isObject).find(({ id }) => id === main.product)?.product
    if (main && inShop) return asProduct(row, main, [], isPlain(inShop) || isOfClass(inShop, row.drug?.class ?? null) ? [] : [main])
    const keys = [uuidOf(row.id), ...(row.barcode === null ? [] : [keyOf(row.barcode)])]
    // What the server made of this one is what the shop says that it is. Another product is not, and takes no class away.
    const made = row.drug && products.find(({ tillId }) => tillId === uuidOf(row.id))?.id
    const plain = row.drug ? [...new Set(keys.flatMap((key) => plains.get(key) ?? []))].filter((id) => id !== made) : []
    const real = keys.map((key) => byKey.get(key)).find((each) => !!each && !plain.includes(each.product)) ?? null
    // Also the real one: a bill that has both keeps both lines (withReal).
    const own = row.drug && products.find((its) => its.id === real?.product && isMadeOf(its, row))?.id
    const like = keys.flatMap((key) => drugs.get(key) ?? []).filter(({ product }, i, all) => product !== own && all.findIndex((each) => each.product === product) === i)
    return asProduct(row, real, keys.flatMap((key) => elsewhere.get(key) ?? []), like, plain)
  })]
}
/** Those that can be found: of a new product and the one of the server only one. */
export function shownOf<Its extends Pick<ProductInShop, 'id' | 'added'> & { isStandIn?: true }>(products: ReadonlyMap<number, Its>): Its[] {
  const all = [...products.values()].filter(({ isStandIn }) => !isStandIn)
  const isReplaced = ({ added }: Its) => !!added?.real && products.has(added.real.product)
  const hidden = new Set(all.flatMap((its) => [...(isReplaced(its) ? [its.id] : (its.added?.hides ?? [])), ...(its.added?.plain ?? [])]))
  return all.filter(({ id }) => !hidden.has(id))
}

type Known = ReadonlyMap<number, Pick<ProductInShop, 'id' | 'tillId' | 'tradeName' | 'nameTh' | 'strengthText' | 'units' | 'added' | 'replaces'>>
/** The barcode is of a drug by now, and the server made something else of it before. */
const isMoved = ({ real, drugs }: Added) => !!real && drugs.length > 0 && drugs.every(({ product }) => product !== real.product)
/** The same name, in the same size or where nobody said which one: soap of 50 g is not that of 100 g. */
const isSameName = (name: string, { tradeName, nameTh, strengthText }: Pick<ProductInShop, 'tradeName' | 'nameTh' | 'strengthText'>) => [tradeName, nameTh ?? ''].some((other) => {
  const [mine, its] = [nameKeys(name), nameKeys(other)]
  const [size, itsSize] = [name, strengthText ?? other].map((text) => strengthsIn(plainly(text)).strengths) as [Strengths[], Strengths[]]
  return mine[0] === its[0] || (mine.at(-1) === its.at(-1) && (!size.length || !itsSize.length || size.every((each) => compare(each, itsSize, []) === 'same')))
})
/** Each line that changed since before with the number of the product of this device that it is, or may be: by what the server says, the barcode, or else the name. So it is known again under its other number (inBoth in open-bill.ts).
 *  Not once its barcode went to a drug, unless it may have been sold. All other lines stay the same objects: whoever asks which one changed looks at that. */
export function withWas(cart: Cart, before: Cart, products: Known, mayBeSold: boolean): Cart {
  const rows = [...products.values()].flatMap(({ added }) => added ?? [])
  const wasOf = ({ productId, was }: CartLine) => {
    const its = products.get(productId)
    if (was !== undefined || !its || isNew(productId)) return was
    const replaced = its.replaces?.flatMap(({ productId: id, tillId }) => [id, ...rows.filter((row) => uuidOf(row.id) === tillId).map((row) => row.id)]).find((id) => cart.lines.some((l) => l.productId === id))
    if (replaced !== undefined) return replaced
    const codes = its.units.flatMap(({ barcodes }) => barcodes.map(({ barcode }) => keyOf(barcode)))
    const may = rows.filter((row) => mayBeSold || !isMoved(row) || row.real!.product !== productId)
    const sure = may.filter((row) => its.tillId === uuidOf(row.id) || (row.barcode !== null && codes.includes(keyOf(row.barcode))))
    const all = sure.length ? sure : may.filter((row) => isSameName(row.name, its))
    return (all.find(({ id }) => cart.lines.some((l) => l.productId === id)) ?? all[0])?.id
  }
  const lines = cart.lines.map((l) => { const was = before.lines.includes(l) ? l.was : wasOf(l); return was === l.was ? l : { ...l, was: was! } })
  return lines.some(({ was }, i) => was !== cart.lines[i]!.was) ? { ...cart, lines } : cart
}

function turned(cart: Cart, products: Known, from: number, to: InShop, was: number): Cart {
  // More than a line can have stays as it was, and the page says so (turnReal in use-sale.ts).
  const countOf = ({ unitId, quantity }: CartLine) => { const n = quantity * (products.get(from)?.units.find(({ id }) => id === unitId)?.factor ?? 1); return isQuantity(n) ? n : quantity }
  return {
    ...cart, prescription: notFor(cart, ...cart.lines.filter((l) => l.productId === from)),
    lines: cart.lines.map((l) => (l.productId === from ? { ...l, productId: to.product, unitId: to.unit, quantity: countOf(l), was } : l)),
    seen: cart.seen.flatMap((s) => (s.productId !== from ? [s] : cart.seen.some((its) => its.productId === to.product) ? [] : [{ ...s, productId: to.product, units: s.units.slice(0, 1).map((u) => ({ ...u, id: to.unit })) }])),
  }
}
/** The cart with what the server made of a new product. What was seen of it stays, so whoever sells has to accept another price first (compare in cart-check.ts).
 *  What was put in before the barcode went to a drug is the new product again, which is not sold (asProduct). So is a drug that somebody stated, when the shop has no drug with its barcode any more, and that is sold. */
export function withReal(cart: Cart, products: Known): Cart {
  return [...products.values()].reduce((before, { id, added }) => {
    const now = (added?.plain ?? []).reduce((its, plain) => (its.lines.some((l) => l.productId === plain && l.was === id) ? turned(its, products, plain, { product: id, unit: id }, id) : its), before)
    const real = added?.real
    if (!real || !products.has(real.product)) return now
    if (isMoved(added)) return now.lines.some((l) => l.productId === real.product && l.was === id) ? turned(now, products, real.product, { product: id, unit: id }, id) : now
    const mayTurn = added.drugs.every(({ product }) => product === real.product) && !now.seen.some((s) => s.productId === real.product)
    return mayTurn && now.seen.some((s) => s.productId === id) ? turned(now, products, id, real, id) : now
  }, cart)
}
