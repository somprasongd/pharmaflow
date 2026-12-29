// Gate 5, a specially controlled drug without a prescription, and gate 25, tramadol in a shop that does not sell it
// (docs/design/02-flows-rules.md section 1, docs/design/04-legal.md section 6). Nobody can skip them. not-built.ts and limit.ts ask here what is in a product.
import { contentsOf, readable } from '../checks/drug-facts'
import { medicinesNamed } from '../history/answers'
import { isSpecial, mayBeControlled } from './kind'
import { perLine, say, type Finding, type SaleBill, type SaleFacts, type SaleLine } from './sale'

/** By the number that the project gave each (docs/adr/0025-ingredient-is-the-link.md), which gates_test.go of the server compares with the central data.
 *  A device has the number of the row in the database of its shop: the same, unless that database counted on after an update that failed. So the
 *  register has to call it this too, or nobody can tell which one it is. */
const [tramadol, warfarin, dextromethorphan] = [{ id: 752, nameEn: 'Tramadol' }, { id: 788, nameEn: 'Warfarin' }, { id: 221, nameEn: 'Dextromethorphan' }]
/** Those of the list of the notice whose liquids are limited (docs/design/04-legal.md section 6). Not in the central data: Carbinoxamine, Dexchlorpheniramine. */
const antihistamines = [
  { id: 95, nameEn: 'Brompheniramine' }, { id: 155, nameEn: 'Chlorpheniramine' }, { id: 203, nameEn: 'Cyproheptadine' }, { id: 238, nameEn: 'Dimenhydrinate' }, { id: 242, nameEn: 'Diphenhydramine' },
  { id: 252, nameEn: 'Doxylamine' }, { id: 355, nameEn: 'Hydroxyzine' }, { id: 605, nameEn: 'Promethazine' }, { id: 764, nameEn: 'Triprolidine' },
]

/** What the data say is in a product counts also when no pharmacist checked it, as this is the law (docs/adr/0037-unchecked-drug-content-is-usable.md). */
export function regulatedIn({ productId, product }: SaleLine, facts: SaleFacts) {
  const drugs = readable(facts.drugs)
  const { ingredients, gap } = contentsOf(drugs, productId, product.hasIngredient)
  /** Also when it was merged into another one. null: this device cannot tell. */
  const has = ({ id, nameEn }: typeof tramadol) => {
    const main = drugs?.ingredient(id)
    return main?.nameEn === nameEn ? ingredients.some((i) => i.id === main.id) : ingredients.length ? null : false
  }
  const [ofTramadol, ofWarfarin, ofDextromethorphan, ofAntihistamines] = [has(tramadol), has(warfarin), has(dextromethorphan), antihistamines.map(has)]
  return {
    hasTramadol: ofTramadol === true, hasWarfarin: ofWarfarin === true, hasDextromethorphan: ofDextromethorphan === true, hasAntihistamine: ofAntihistamines.includes(true),
    hasNoData: !drugs, isAllKnown: gap === null && ![ofTramadol, ofWarfarin, ofDextromethorphan, ...ofAntihistamines].includes(null),
  }
}

/** Its two names in the central data, in whatever else was typed: a strength, other drugs, or Thai words, which have no spaces between them. */
const spaced = (name: string) => [...name].join('\\s*')
const isCalledWarfarin = new RegExp(`(?<![a-z])${spaced('warfarin')}(?![a-z])|${spaced('วาร์ฟาริน')}`, 'u')
/** Whether the person who takes the drugs of this bill said so, however it was put in. unknown: a number that this device cannot look up, so nobody
 *  can tell that it is another one. A brand that matches nothing is only told, as any other words are (docs/design/02-flows-rules.md, gate 8). */
export function takesWarfarin({ answers }: SaleBill, { drugs }: SaleFacts): 'yes' | 'unknown' | null {
  const all = medicinesNamed(answers).map((each) => {
    if ('text' in each) return isCalledWarfarin.test(each.text.normalize('NFKC').replace(/\p{Cf}/gu, '').toLowerCase()) ? 'yes' : null
    if (!('ingredientId' in each)) return null
    const its = readable(drugs)?.ingredient(each.ingredientId)
    return !its ? 'unknown' : its.nameEn === warfarin.nameEn ? 'yes' : null
  })
  return all.find((is) => is === 'yes') ?? all.find((is) => is) ?? null
}

export function lawGates(bill: SaleBill, facts: SaleFacts): Finding[] {
  const { sellsTramadol } = facts
  return [
    // No bill can have a prescription yet. Gate 10, which looks at what one lacks, has to come together with it.
    ...perLine(5, bill.lines.map(({ product }) => (isSpecial(product) ? [say('blocked', 'no_prescription', 'nobody')] : []))),
    ...perLine(25, bill.lines.map((line) => {
      const { hasTramadol, hasNoData, isAllKnown } = regulatedIn(line, facts)
      if (hasTramadol) return sellsTramadol === true ? [] : [say('blocked', sellsTramadol === false ? 'tramadol_not_sold' : 'tramadol_not_ready', 'nobody')]
      // Neither is ever in a general drug: tramadol by docs/design/04-legal.md section 6, and every product with warfarin in the central data is a
      // dangerous drug, which gates_test.go of the server looks at. A pharmacist sees this before the PIN for gate 4, or sells it. It is also said for gate 26,
      // which is about the same drugs, so that there is one thing to read and not two.
      return !isAllKnown && mayBeControlled(line.product) ? [say('warning', hasNoData ? 'regulated_no_data' : 'tramadol_unknown', 'seller')] : []
    })),
  ]
}
