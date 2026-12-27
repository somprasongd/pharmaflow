// What a line costs when somebody set another price for it (docs/design/02-flows-rules.md section 2, step 2), and what may
// not cost less at all. Whoever approves a discount changes nothing here: no approval comes in.
import { isAsDrug, isWhole, type LineToPrice, type PricedLine, type ProductToPrice, type Source } from './line-price'

export interface LineToCharge extends LineToPrice {
  /** For one of the unit, whatever the quantity is or becomes. null: nobody set one. */
  overrideSatang: number | null
  /** Whether the shop opened a lower price of one drug. Anything but true counts as closed. */
  drugItemDiscount: boolean | undefined
}

/** Why a product gets no discount from the seller. unknown: it may be formula for infants, and nobody said. */
export type NoDiscount = 'infant_formula' | 'drug' | 'infant_formula_unknown'

/** normal is what the line costs without the override. */
export type ChargedLine =
  /** discountSatang is what the override takes off. null: the normal price is not known, so nobody can tell. */
  | { totalSatang: number; from: Source | 'override'; overrideSatang: number | null; discountSatang: number | null; normal: PricedLine }
  | { totalSatang: null; why: 'no_price' | 'wrong_input'; normal: PricedLine }
  | { totalSatang: null; why: 'no_discount'; because: NoDiscount; normal: PricedLine }

/** isOpen: the shop opened this discount for drugs. */
export function noDiscount(product: ProductToPrice, isOpen: boolean | undefined): NoDiscount | null {
  if (product.isInfantFormula === true) return 'infant_formula'
  if (isAsDrug(product) && isOpen !== true) return 'drug'
  // Such formula is food, and so may be what has no kind yet.
  return product.isInfantFormula !== false && (product.kind ?? 'food') === 'food' ? 'infant_formula_unknown' : null
}

/** normal: what it costs among the other lines of its bill (bill-lines.ts). */
export function chargeLine(line: LineToCharge, normal: PricedLine): ChargedLine {
  if (normal.totalSatang === null && normal.why === 'wrong_input') return { ...normal, normal }
  const { overrideSatang } = line
  if (overrideSatang === null) return normal.totalSatang === null ? { ...normal, normal } : { totalSatang: normal.totalSatang, from: normal.from, overrideSatang, discountSatang: 0, normal }

  // A shop cannot set a price of 0 either.
  const total = isWhole(overrideSatang, 1) ? BigInt(overrideSatang) * BigInt(line.quantity) : 0n
  if (!isWhole(Number(total), 1)) return { totalSatang: null, why: 'wrong_input', normal }
  const totalSatang = Number(total)
  const discountSatang = normal.totalSatang === null ? null : Math.max(0, normal.totalSatang - totalSatang)
  // Without a normal price nobody can tell that this is not less.
  const because = discountSatang === 0 ? null : noDiscount(line.product, line.drugItemDiscount)
  return because ? { totalSatang: null, why: 'no_discount', because, normal } : { totalSatang, from: 'override', overrideSatang, discountSatang, normal }
}
