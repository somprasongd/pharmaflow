// Gate 6, what somebody is allergic to, and of gate 8 the same drug twice and what nobody checked: what is in the products against what the person who
// takes them answered (docs/design/02-flows-rules.md section 1). A match is of the same ingredient, or of a list of what to avoid.
// Nobody here guesses that two drugs are of one group. What is said here may tell what somebody answered, so it never goes
// into a bill or a log (ADR 0039).
import { contentsOf, gapsOfTopic, isDraft, readable, type DrugFacts, type Ingredient, type NotKnown } from '../checks/drug-facts'
import { allergiesIn, medicinesIn } from '../history/answers'
import { isDrugOrHerbal, linesOf, mayBeDrug, mayHaveIngredient } from './kind'
import { perLine, say, type Finding, type SaleBill, type SaleFacts } from './sale'

const notKnown: Record<NotKnown, string> = { no_data: 'no_drug_data', not_here: 'not_in_drug_data', unknown: 'ingredients_unknown', partial: 'ingredients_partial' }
const notChecked: Record<string, string> = { no_warnings: 'allergy_no_warnings', no_sources: 'allergy_no_sources', area_unknown: 'allergy_area_unknown', other_area: 'allergy_other_area' }

const about = ({ id, nameEn: name }: Ingredient, isChecked: boolean) => ({ ingredient: { id, name }, isChecked })

/** What is in each line. null: surely nothing that a drug could have in it. */
export const contentsIn = (bill: SaleBill, drugs: DrugFacts | null) => bill.lines.map(({ productId, product }) => {
  const its = contentsOf(drugs, productId, product.hasIngredient)
  return mayHaveIngredient(product) || its.ingredients.length || !its.isAgreed ? { productId, ...its } : null
})

/** Each product once, with all of its lines. */
export const productsIn = (all: ReturnType<typeof contentsIn>) => [...new Set(all.flatMap((its) => its?.productId ?? []))]
  .map((id) => ({ ...all.find((its) => its?.productId === id)!, lines: all.flatMap((its, n) => (its?.productId === id ? [n] : [])) }))

export function drugGates(bill: SaleBill, facts: SaleFacts): Finding[] {
  const drugs = readable(facts.drugs)
  const all = contentsIn(bill, drugs)
  const mainOf = (ids: readonly number[]) => ids.map((id) => drugs?.ingredient(id)?.id ?? null)
  const [allergies, medicines] = [allergiesIn(bill.answers, facts.codes), medicinesIn(bill.answers, facts.codes)]
  const allergic = mainOf(allergies.ingredientIds)
  // Either may be about any drug. Words only warn, with what was said. A code that nobody can look up, or what cannot be read, stops
  // (docs/adr/0040-block-warn-or-review-later.md). A bill without a drug or a herbal is only told.
  const inWords = allergies.unmatched.filter((words) => words !== null)
  const isUnreadable = allergies.unmatched.includes(null) || allergic.includes(null) || (!drugs && allergies.groups.length > 0)
  const isAllergic = !allergies.isAll || allergic.length > 0 || allergies.groups.length > 0
  const parts = [...(isUnreadable ? [{ ...say('blocked', 'allergy_unmatched', 'pharmacist'), said: [null] }] : []), ...(inWords.length ? [{ ...say('warning', 'allergy_unmatched', 'seller'), said: inWords }] : [])]
  const unmatched = bill.lines.some((l) => isDrugOrHerbal(l.product)) || !parts.length ? parts : [{ ...say('unknown', 'allergy_unmatched', null), said: parts.flatMap(({ said }) => said) }]

  // The same thing twice in a bill without a drug is only told, or it would be asked too often. What is about the person who takes it is
  // asked in every bill (test/scenarios/POS-02.md, S98).
  const byOfTwice = linesOf(bill, mayBeDrug).length ? 'seller' : null
  /** What the data say to avoid for the topics that somebody named. */
  const ofTopics = all.map((its) => {
    const said = !its || !drugs ? [] : allergies.groups.map((group) => drugs.ofTopic(group, its.productId))
    const avoid = (its?.ingredients ?? []).flatMap((i) => {
      const warnings = said.flatMap((one) => one.warnings).filter((w) => w.ingredientId === i.id)
      return warnings.length ? [{ i, isChecked: warnings.some((w) => w.warning.isChecked) }] : []
    })
    return {
      stops: avoid.filter((a) => a.isChecked).map(({ i }) => ({ ...say('blocked', 'allergy_topic', 'pharmacist'), ...about(i, its!.isConfirmed) })),
      // What no pharmacist checked only warns (docs/adr/0037-unchecked-drug-content-is-usable.md).
      warns: avoid.filter((a) => !a.isChecked).map(({ i }) => ({ ...say('warning', 'allergy_topic_unchecked', 'seller'), ...about(i, false) })),
      gaps: gapsOfTopic(said.flatMap((one) => one.gaps)).map((why) => say('unknown', notChecked[why] ?? 'allergy_not_covered', null)),
    }
  })

  const allergy = perLine(6, all.map((its, n) => {
    if (!its) return []
    const { stops, warns, gaps } = ofTopics[n]!
    const hits = its.ingredients.filter((i) => allergic.includes(i.id))
    // What is found says itself that nobody checked what it goes by.
    const isNothingFound = !hits.length && !stops.length && !warns.length
    return [
      ...(its.gap ? [say('unknown', notKnown[its.gap], null)] : []),
      ...unmatched,
      ...hits.map((i) => ({ ...say('blocked', 'allergy', 'pharmacist'), ...about(i, its.isConfirmed) })),
      // Nothing says yet which ingredients are of one group (issue 356).
      ...(allergic.length && its.ingredients.some((i) => !allergic.includes(i.id)) ? [say('unknown', 'cross_allergy_unknown', null)] : []),
      ...(isAllergic && isNothingFound && isDraft(its) ? [say('warning', 'ingredients_unchecked', null)] : []),
      ...stops, ...gaps,
    ]
  }))

  const taken = mainOf(medicines.ingredientIds)
  const twice = [...new Map(all.flatMap((its) => its?.ingredients ?? []).map((i) => [i.id, i])).values()].flatMap((i): Finding[] => {
    const lines = all.flatMap((its, n) => (its?.ingredients.some(({ id }) => id === i.id) ? [n] : []))
    const isInBill = new Set(lines.map((n) => all[n]!.productId)).size > 1
    const why = [...(isInBill ? ['duplicate_in_bill'] : []), ...(taken.includes(i.id) ? ['duplicate_with_medicine'] : [])]
    const told = i.isGroup ? why.slice(0, 1).map(() => say('unknown', 'same_group', null)) : why.map((because) => say('warning', because, because === 'duplicate_in_bill' ? byOfTwice : 'seller'))
    return told.map((one) => ({ gate: 8, ...one, lines, ...about(i, lines.every((n) => all[n]!.isConfirmed)) }))
  })
  return [...allergy, ...perLine(8, ofTopics.map((its) => its.warns)), ...twice]
}
