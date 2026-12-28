// What a product is: gate 2 (docs/adr/0038-saving-a-drug-is-enough-to-sell-it.md), and which lines the gates for drugs are about.
import { isAsDrug, isKnownKind } from '../price/line-price'
import { perLine, say, type Finding, type ProductToSell, type SaleBill } from './sale'

/** What a class says cannot be relied on while a pharmacist still has to look. */
const isSettled = (p: ProductToSell) => p.needsPharmacist === false && p.namedLikeDrug === false

const isClass = (p: ProductToSell, ...these: string[]) => isSettled(p) && these.includes(p.legalClass ?? '')

export const mayBeDrug = (p: ProductToSell) => isAsDrug(p) || !isKnownKind(p.kind) || p.legalClass !== null

export const isDrugOrHerbal = (p: ProductToSell) => mayBeDrug(p) || p.kind === 'herbal'

/** Allergies and interactions are about what is in a product, whatever its kind. */
export const mayHaveIngredient = (p: ProductToSell) => isDrugOrHerbal(p) || (p.kind === 'supplement' ? p.hasIngredient !== false : p.hasIngredient === true)

/** The same foods as in price/line-override.ts. */
const mayBeInfantFormula = (p: ProductToSell) => p.isInfantFormula === true || (p.isInfantFormula !== false && p.kind === 'food')

/** Surely neither a drug nor anything else that has to be as careful with. */
export const isPlain = (p: ProductToSell) => !isDrugOrHerbal(p) && p.hasIngredient === false && !mayBeInfantFormula(p)

/** A dangerous or specially controlled drug, or what may be one. */
export const mayBeControlled = (p: ProductToSell) => mayBeDrug(p) && !isClass(p, 'general')

/** Of what may be one, and is not surely, gate 2 stops the bill. */
export const isSpecial = (p: ProductToSell) => isClass(p, 'special')

export const linesOf = (bill: SaleBill, is: (p: ProductToSell) => boolean) => bill.lines.flatMap(({ product }, i) => (is(product) ? [i] : []))

export const notForSale = (bill: SaleBill) => perLine(null, bill.lines.map((l) => (l.product.isForSale === true ? [] : [say('blocked', 'not_for_sale', 'nobody')])))

export function kindGate(bill: SaleBill): Finding[] {
  return perLine(2, bill.lines.map(({ product: p }) => {
    const isDrug = p.kind === 'drug'
    const hasNoClass = isDrug && [null, undefined, 'unknown'].includes(p.legalClass) // unknown is a class of the central data: somebody has to look it up
    // The database keeps a class for drugs only.
    const hasRule = isDrug ? hasNoClass || ['general', 'dangerous', 'special'].includes(p.legalClass ?? '') : p.legalClass === null
    return [
      ...(isKnownKind(p.kind) ? [] : [say('unknown', 'kind_not_known_here', 'nobody')]),
      // Anybody may say that it is no drug, unless it looks like one.
      ...((p.kind ?? null) === null ? [say('blocked', 'kind_unknown', isSettled(p) ? 'seller' : 'pharmacist')] : []),
      ...(p.namedLikeDrug === false ? [] : [say('blocked', 'named_like_drug', 'pharmacist')]),
      ...(p.needsPharmacist === false ? [] : [say('blocked', 'waits_for_pharmacist', 'pharmacist')]),
      ...(hasNoClass ? [say('blocked', 'class_unknown', 'pharmacist')] : []),
      // Narcotics and psychotropics: the document says nothing about selling them.
      ...(hasRule ? [] : [say('unknown', 'class_without_rule', 'nobody')]),
    ]
  }))
}
