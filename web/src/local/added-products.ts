import type { ProductToSell } from '@pharmaflow/rules'
import type { Cart } from './cart'
import type { Drugs } from './drug-data'
import { isAdded, uuidOf, type Added, type NewProduct } from './new-product'
import { keyOf, nameKeys } from './products'
import type { ProductInShop } from './sale-data'

// The products that somebody added on this device, among those of the server (test/scenarios/POS-03.md, from S29 on).

/** What the ingredients are called, as far as this device has data of drugs. */
export const drugNames = (drugs: Drugs | null | undefined): ReadonlySet<string> => new Set(drugs?.data.ingredients.flatMap(({ nameEn, nameTh, otherNames }) => [nameEn, nameTh ?? '', ...otherNames].flatMap(nameKeys)))
/** Whether a name is one of those, with or without a strength, as the server tells it. */
export const isLikeDrug = (name: string, names: ReturnType<typeof drugNames>) => nameKeys(name).some((key) => names.has(key))

const noDrug: Omit<ProductToSell, 'isForSale' | 'dosageForm' | 'baseUnit' | 'bottleMl'> = { kind: 'other', needsPharmacist: false, namedLikeDrug: false, isInfantFormula: null, legalClass: null, hasIngredient: null }
/** As the server makes it (AddFromTill in internal/modules/catalog). */
export const asProduct = ({ id, name, unit, satang, barcode, by, at }: NewProduct, real: Added['real'] = null, hides: Added['hides'] = []): ProductInShop => ({
  id, fingerprint: uuidOf(id), tradeName: name, nameTh: null, genericName: null, otherNames: [], strengthText: null, dosageForm: null, bottleMl: null, labelKey: null, cannotSellBecause: [], timesSold: null, product: noDrug,
  units: [{ id, name: unit, factor: 1, retiredAt: null, barcodes: barcode === null ? [] : [{ barcode, isConfirmed: true }], prices: [{ kind: 'retail', minQty: 1, satang, isTotal: false, isCancelled: false, startsAt: 0 }] }],
  added: { id, name, unit, satang, barcode, by, at, real, hides },
})

const plainKinds = ['medical_supply', 'supplement', 'food', 'cosmetic', 'household', 'other']
/** Surely no drug, and nothing that has in it what a drug has. */
const isPlain = ({ kind, needsPharmacist, namedLikeDrug, legalClass, hasIngredient }: ProductInShop['product']) =>
  kind !== null && plainKinds.includes(kind) && !needsPharmacist && !namedLikeDrug && legalClass === null && (hasIngredient === false || (hasIngredient === null && kind !== 'supplement'))
/** Only other shops sell it. The server takes a bill of the new product all the same, and a person looks at it later. */
const isElsewhere = ({ cannotSellBecause: why, product }: ProductInShop) => why.length > 0 && why.every((each) => each === 'not_in_shop') && isPlain(product)
/** Those of the server with those that were added here. One that nobody can read is left out, and takes nothing else with it. */
export function withAdded(products: readonly ProductInShop[], rows: readonly unknown[]): readonly ProductInShop[] {
  const right = rows.filter(isAdded)
  if (!right.length) return products
  /** null: of more than one, so nobody knows of which. */
  const byKey = new Map<string, Added['real']>()
  const elsewhere = new Map<string, number[]>()
  for (const its of products) {
    try {
      const { id, tillId, units } = its
      const base = units.find(({ factor, retiredAt }) => factor === 1 && retiredAt === null)
      const keys = [...(tillId && base ? [{ key: tillId, unit: base.id, isSure: true }] : []), ...units.flatMap((unit) => unit.barcodes.map(({ barcode, isConfirmed }) => ({ key: keyOf(barcode), unit: unit.id, isSure: isConfirmed })))]
      const isOut = isElsewhere(its)
      for (const { key, unit, isSure } of keys) {
        if (isOut) elsewhere.set(key, [...(elsewhere.get(key) ?? []), id])
        else if (isSure) byKey.set(key, byKey.has(key) && byKey.get(key)?.product !== id ? null : { product: id, unit })
      }
    } catch { /* onDay leaves this one out too. */ }
  }
  return [...products, ...right.map((row) => {
    const keys = [uuidOf(row.id), ...(row.barcode === null ? [] : [keyOf(row.barcode)])]
    return asProduct(row, keys.map((key) => byKey.get(key)).find((real) => !!real) ?? null, keys.flatMap((key) => elsewhere.get(key) ?? []))
  })]
}
/** Those that can be found: of a new product and the one of the server only one. */
export function shownOf<Its extends Pick<ProductInShop, 'id' | 'added'>>(products: ReadonlyMap<number, Its>): Its[] {
  const all = [...products.values()]
  const isReplaced = ({ added }: Its) => !!added?.real && products.has(added.real.product)
  const hidden = new Set(all.flatMap((its) => (isReplaced(its) ? [its.id] : (its.added?.hides ?? []))))
  return all.filter(({ id }) => !hidden.has(id))
}

/** The cart with what the server made of a new product. What was seen of it stays, so whoever sells has to accept another price first (compare in cart-check.ts). */
export function withReal(cart: Cart, products: ReadonlyMap<number, Pick<ProductInShop, 'added'>>): Cart {
  return cart.seen.reduce((now, { productId }) => {
    const real = products.get(productId)?.added?.real
    if (!real || !products.has(real.product) || now.seen.some((s) => s.productId === real.product)) return now
    return {
      ...now, lines: now.lines.map((l) => (l.productId === productId ? { ...l, productId: real.product, unitId: real.unit } : l)),
      seen: now.seen.map((s) => (s.productId === productId ? { ...s, productId: real.product, units: s.units.map((u) => ({ ...u, id: real.unit })) } : s)),
    }
  }, cart)
}
