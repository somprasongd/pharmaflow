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
export const asProduct = ({ id, name, unit, satang, barcode, by, at }: NewProduct, real: Added['real'] = null): ProductInShop => ({
  id, fingerprint: uuidOf(id), tradeName: name, nameTh: null, genericName: null, otherNames: [], strengthText: null, dosageForm: null, bottleMl: null, labelKey: null, cannotSellBecause: [], timesSold: null, product: noDrug,
  units: [{ id, name: unit, factor: 1, retiredAt: null, barcodes: barcode === null ? [] : [{ barcode, isConfirmed: true }], prices: [{ kind: 'retail', minQty: 1, satang, isTotal: false, isCancelled: false, startsAt: 0 }] }],
  added: { id, name, unit, satang, barcode, by, at, real },
})

/** Those of the server with those that were added here. One that nobody can read is left out, and takes nothing else with it. */
export function withAdded(products: readonly ProductInShop[], rows: readonly unknown[]): readonly ProductInShop[] {
  const right = rows.filter(isAdded)
  if (!right.length) return products
  const [byTill, byCode] = [new Map<string, Added['real']>(), new Map<string, Added['real']>()]
  for (const { id, tillId, units } of products) {
    const base = units.find(({ factor, retiredAt }) => factor === 1 && retiredAt === null)
    if (tillId && base) byTill.set(tillId, { product: id, unit: base.id })
    for (const unit of units) for (const { barcode } of unit.barcodes) byCode.set(keyOf(barcode), { product: id, unit: unit.id })
  }
  return [...products, ...right.map((row) => asProduct(row, byTill.get(uuidOf(row.id)) ?? (row.barcode === null ? null : byCode.get(keyOf(row.barcode))) ?? null))]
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
