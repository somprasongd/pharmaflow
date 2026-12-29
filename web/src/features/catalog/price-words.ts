import type { PriceType, ProductPrice, ProductPrices, RetailState, UnitPrices } from '@/api/api.gen.schemas'
import { formatDateTime } from '@/ui/dates'
import { bahtOf } from '@/ui/money'
import { UNKNOWN } from '@/ui/unknown'

/** One price of a unit is told from the others by these two. */
export type Which = { priceType: PriceType; minQty: number }
export const same = (a: Which) => (b: Which) => a.priceType === b.priceType && a.minQty === b.minQty

export const nameOf = ({ priceType, minQty }: Which, unit: string) => (priceType === 'member' ? 'ราคาสมาชิก' : minQty === 1 ? 'ราคาปลีก' : `ราคาซื้อตั้งแต่ ${minQty.toLocaleString('en-US')} ${unit}`)

/** Without an amount the price ends, which is not 0. */
export function amountOf({ minQty, priceSatang, isTotal }: Pick<ProductPrice, 'minQty' | 'priceSatang' | 'isTotal'>, unit: string) {
  if (priceSatang === null) return 'เลิกใช้'
  return isTotal ? `${minQty.toLocaleString('en-US')} ${unit} รวม ${bahtOf(priceSatang)} บาท` : `${unit}ละ ${bahtOf(priceSatang)} บาท`
}

export const whoSet = ({ setBy, setAt }: ProductPrice) => `โดย ${setBy ?? UNKNOWN} เมื่อ ${formatDateTime(setAt)}`
/** Since when it holds too, when that was not at once. */
export function whoAndSince(price: ProductPrice) {
  const begins = formatDateTime(price.startsAt)
  return begins === formatDateTime(price.setAt) ? whoSet(price) : `${whoSet(price)} · มีผลตั้งแต่ ${begins}`
}

/** Whether a sale uses such a price. The server says what this product uses. */
export const isUsedBy = ({ usesMember, usesQuantity }: ProductPrices) => ({ priceType, minQty }: Which) => (priceType === 'member' ? usesMember : minQty === 1 || usesQuantity)
export type PriceKnown = 'some' | 'none' | 'unknown'
/** Whether somebody can buy it at any price now, in any unit. No sale knows a member yet, so a price for members does not count. */
export function priceKnown(of?: ProductPrices): PriceKnown {
  if (!of?.units) return 'unknown'
  return of.units.some(({ now }) => now.some((each) => each.priceSatang !== null && each.priceType === 'retail' && isUsedBy(of)(each))) ? 'some' : 'none'
}

/** When the first price that priceKnown would count begins. Null: none is to come. */
export const priceStart = (of?: ProductPrices) =>
  of?.units?.flatMap(({ later }) => later).filter((each) => each.priceSatang !== null && each.priceType === 'retail' && isUsedBy(of)(each)).map(({ startsAt }) => startsAt).toSorted((a, b) => Date.parse(a) - Date.parse(b))[0] ?? null
/** What came with the product. Not every way to a product brings it. */
export const priceInList = (state?: RetailState): PriceKnown => (!state ? 'unknown' : state.hasPrice ? 'some' : 'none')

/** Every unit is counted in it. */
export const baseOf = (units: UnitPrices[]) => units.find(({ isBase }) => isBase)?.name ?? UNKNOWN
