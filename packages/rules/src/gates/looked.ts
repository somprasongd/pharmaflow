// What a bill says that this device looked at, for the gates that the server cannot look at itself (test/scenarios/BIL-01.md, from S197 on).
// It goes by the products and by what data there are, and never by an answer or by what was found: bills are never deleted (ADR 0039).
import { contentsOf, interactionsIn, patientsIn, readable } from '../checks/drug-facts'
import { isAnswer, topics } from '../history/answers'
import { linesOf, mayBeControlled, mayHaveIngredient } from './kind'
import { regulatedIn } from './law'
import { prescriptionOf } from './prescription'
import type { SaleBill, SaleFacts } from './sale'

/** gates: of 5, 6, 7, 8, 10, 25 and 26, as claimable in internal/modules/sale/gates.go. known: how many ingredients this device knows to be in it. */
export interface LookedLine { gates: number[]; known: number }
/** lines: as those of the bill. null: nothing that may have an ingredient. asked: how many of the topics, whatever the answers were. */
export interface Looked { lines: (LookedLine | null)[]; asked: 'all' | 'some' | 'none' }

/** null: nothing in the bill may have an ingredient, so there was nothing to ask. */
export function lookedAt(bill: SaleBill, facts: SaleFacts): Looked | null {
  if (!linesOf(bill, mayHaveIngredient).length) return null
  const drugs = readable(facts.drugs)
  const hasRest = !!drugs && !!interactionsIn(drugs) && !!patientsIn(drugs)
  const hasPrescription = prescriptionOf(bill) !== null
  const lines = bill.lines.map((line) => {
    if (!mayHaveIngredient(line.product)) return null
    const { ingredients, gap } = contentsOf(drugs, line.productId, line.product.hasIngredient)
    const [isKnown, isLawKnown, isControlled] = [gap === null, regulatedIn(line, facts).isAllKnown, mayBeControlled(line.product)]
    const looked: [gate: number, is: boolean][] = [[5, isControlled], [6, isKnown], [7, isKnown && hasRest], [8, isKnown && hasRest], [10, hasPrescription && line.isPrescribed === true], [25, isLawKnown], [26, isControlled && isLawKnown]]
    return { gates: looked.flatMap(([gate, is]) => (is ? [gate] : [])), known: ingredients.length }
  })
  const asked = topics.filter((topic) => isAnswer(topic, bill.answers?.[topic]) && bill.answers[topic].is !== 'not_asked').length // what cannot be read was not asked
  return { lines, asked: asked === topics.length ? 'all' : asked ? 'some' : 'none' }
}
