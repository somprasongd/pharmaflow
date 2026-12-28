// Gate 5, a specially controlled drug without a prescription, and gate 25, tramadol in a shop that does not sell it
// (docs/design/02-flows-rules.md section 1, docs/design/04-legal.md section 6). Nobody can skip them. not-built.ts asks here what is in a product.
import { contentsOf, readable } from '../checks/drug-facts'
import { isSpecial, mayBeControlled } from './kind'
import { perLine, say, type Finding, type SaleBill, type SaleFacts, type SaleLine } from './sale'

/** By the number that the project gave each (docs/adr/0025-ingredient-is-the-link.md), which gates_test.go of the server compares with the central data.
 *  A device has the number of the row in the database of its shop: the same, unless that database counted on after an update that failed. So the
 *  register has to call it this too, or nobody can tell which one it is. */
const [tramadol, warfarin] = [{ id: 752, nameEn: 'Tramadol' }, { id: 788, nameEn: 'Warfarin' }]

/** What the data say is in a product counts also when no pharmacist checked it, as this is the law (docs/adr/0037-unchecked-drug-content-is-usable.md). */
export function regulatedIn({ productId, product }: SaleLine, facts: SaleFacts) {
  const drugs = readable(facts.drugs)
  const { ingredients, gap } = contentsOf(drugs, productId, product.hasIngredient)
  /** Also when it was merged into another one. null: this device cannot tell. */
  const has = ({ id, nameEn }: typeof tramadol) => {
    const main = drugs?.ingredient(id)
    return main?.nameEn === nameEn ? ingredients.some((i) => i.id === main.id) : ingredients.length ? null : false
  }
  const [hasTramadol, hasWarfarin] = [has(tramadol), has(warfarin)]
  return { hasTramadol: hasTramadol === true, hasWarfarin: hasWarfarin === true, isAllKnown: gap === null && hasTramadol !== null && hasWarfarin !== null }
}

export function lawGates(bill: SaleBill, facts: SaleFacts): Finding[] {
  const { sellsTramadol } = facts
  return [
    // No bill can have a prescription yet. Gate 10, which looks at what one lacks, has to come together with it.
    ...perLine(5, bill.lines.map(({ product }) => (isSpecial(product) ? [say('blocked', 'no_prescription', 'nobody')] : []))),
    ...perLine(25, bill.lines.map((line) => {
      const { hasTramadol, isAllKnown } = regulatedIn(line, facts)
      if (hasTramadol) return sellsTramadol === true ? [] : [say('blocked', sellsTramadol === false ? 'tramadol_not_sold' : 'tramadol_not_ready', 'nobody')]
      // Neither is ever in a general drug: tramadol by docs/design/04-legal.md section 6, and every product with warfarin in the central data is a
      // dangerous drug, which gates_test.go of the server looks at. A pharmacist sees this before the PIN for gate 4, or sells it.
      return !isAllKnown && mayBeControlled(line.product) ? [say('warning', 'tramadol_unknown', 'seller')] : []
    })),
  ]
}
