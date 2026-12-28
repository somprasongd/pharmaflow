// Gate 6, what somebody is allergic to, and of gate 8 the same drug twice: what is in the products against what the person who
// takes them answered (docs/design/02-flows-rules.md section 1). A match is of the same ingredient, or of a list of what to avoid.
// Nobody here guesses that two drugs are of one group. What is said here may tell what somebody answered, so it never goes
// into a bill or a log (ADR 0039).
import { contentsOf, gapsOfTopic, readable, type Contents, type Ingredient, type NotKnown } from '../checks/drug-facts'
import { allergiesIn, medicinesIn } from '../history/answers'
import { isDrugOrHerbal, linesOf, mayBeDrug, mayHaveIngredient } from './kind'
import { perLine, say, type Finding, type SaleBill, type SaleFacts } from './sale'

const notKnown: Record<NotKnown, string> = { no_data: 'no_drug_data', not_here: 'not_in_drug_data', unknown: 'ingredients_unknown', partial: 'ingredients_partial' }
const notChecked: Record<string, string> = { no_warnings: 'allergy_no_warnings', no_sources: 'allergy_no_sources', area_unknown: 'allergy_area_unknown', other_area: 'allergy_other_area' }

const about = ({ id, nameEn: name }: Ingredient, isChecked: boolean) => ({ ingredient: { id, name }, isChecked })

export function drugGates(bill: SaleBill, facts: SaleFacts): Finding[] {
  const drugs = readable(facts.drugs)
  const all = bill.lines.map(({ productId, product }) => {
    const its = contentsOf(drugs, productId, product.hasIngredient)
    return mayHaveIngredient(product) || its.ingredients.length ? { productId, ...its } : null
  })
  const mainOf = (ids: readonly number[]) => ids.map((id) => drugs?.ingredient(id)?.id ?? null)
  const [allergies, medicines] = [allergiesIn(bill.answers, facts.codes), medicinesIn(bill.answers, facts.codes)]
  const allergic = mainOf(allergies.ingredientIds)
  // Words, or what this device does not know, may be about any drug. A bill without a drug or a herbal is only told, as with the gates that are not built.
  const isUnmatched = !allergies.isAll || allergic.includes(null) || (!drugs && allergies.groups.length > 0)
  const unmatched = bill.lines.some((l) => isDrugOrHerbal(l.product)) ? say('blocked', 'allergy_unmatched', 'pharmacist') : say('unknown', 'allergy_unmatched', null)

  /** What the data say to avoid for each topic. */
  function ofTopics({ productId, ingredients, isConfirmed }: { productId: number } & Contents) {
    return allergies.groups.flatMap((group) => {
      const { warnings, gaps } = drugs?.ofTopic(group, productId) ?? { warnings: [], gaps: [] }
      return [
        ...ingredients.flatMap((i) => {
          const its = warnings.filter((w) => w.ingredientId === i.id)
          return its.length ? [{ ...say('blocked', 'allergy_topic', 'pharmacist'), ...about(i, isConfirmed && its.every((w) => w.warning.isChecked)) }] : []
        }),
        ...gapsOfTopic(gaps).map((why) => say('unknown', notChecked[why] ?? 'allergy_not_covered', null)),
      ]
    })
  }

  const allergy = perLine(6, all.map((its) => (!its ? [] : [
    ...(its.gap ? [say('unknown', notKnown[its.gap], null)] : []),
    ...(isUnmatched ? [unmatched] : []),
    ...its.ingredients.filter((i) => allergic.includes(i.id)).map((i) => ({ ...say('blocked', 'allergy', 'pharmacist'), ...about(i, its.isConfirmed) })),
    // Nothing says yet which ingredients are of one group (issue 356).
    ...(allergic.length && its.ingredients.some((i) => !allergic.includes(i.id)) ? [say('unknown', 'cross_allergy_unknown', null)] : []),
    ...ofTopics(its),
  ])))

  const taken = mainOf(medicines.ingredientIds)
  const by = linesOf(bill, mayBeDrug).length ? 'seller' : null
  const twice = [...new Map(all.flatMap((its) => its?.ingredients ?? []).map((i) => [i.id, i])).values()].flatMap((i): Finding[] => {
    const lines = all.flatMap((its, n) => (its?.ingredients.some(({ id }) => id === i.id) ? [n] : []))
    const isInBill = new Set(lines.map((n) => all[n]!.productId)).size > 1
    const why = [...(isInBill ? ['duplicate_in_bill'] : []), ...(taken.includes(i.id) ? ['duplicate_with_medicine'] : [])]
    const told = i.isGroup ? why.slice(0, 1).map(() => say('unknown', 'same_group', null)) : why.map((because) => say('warning', because, by))
    return told.map((one) => ({ gate: 8, ...one, lines, ...about(i, lines.every((n) => all[n]!.isConfirmed)) }))
  })
  return [...allergy, ...twice]
}
