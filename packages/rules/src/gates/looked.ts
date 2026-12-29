// What a bill says that this device looked at, for the gates that the server cannot look at itself (test/scenarios/BIL-01.md, from S197 on).
// It goes by the products and by what data there are, and never by an answer or by what was found: bills are never deleted (ADR 0039).
import { interactionsIn, patientsIn, readable } from '../checks/drug-facts'
import { isAnswer, topics } from '../history/answers'
import { linesOf, mayBeControlled, mayHaveIngredient } from './kind'
import type { SaleBill, SaleFacts } from './sale'

/** gates: of 5, 6, 7, 8, 25 and 26, as claimable in internal/modules/sale/gates.go. asked: how many of the topics, whatever the answers were. */
export interface Looked { gates: number[]; asked: 'all' | 'some' | 'none' }

/** null: nothing in the bill may have an ingredient, so there was nothing to ask. */
export function lookedAt(bill: SaleBill, facts: SaleFacts): Looked | null {
  if (!linesOf(bill, mayHaveIngredient).length) return null
  const drugs = readable(facts.drugs)
  const [hasPairs, hasPatients, isControlled] = [!!drugs && !!interactionsIn(drugs), !!drugs && !!patientsIn(drugs), linesOf(bill, mayBeControlled).length > 0]
  const looked: [gate: number, is: boolean][] = [[5, isControlled], [6, !!drugs], [7, hasPairs && hasPatients], [8, hasPairs && hasPatients], [25, !!drugs], [26, isControlled && !!drugs]]
  const asked = topics.filter((topic) => isAnswer(topic, bill.answers?.[topic]) && bill.answers[topic].is !== 'not_asked').length // what cannot be read was not asked
  return { gates: looked.flatMap(([gate, is]) => (is ? [gate] : [])), asked: asked === topics.length ? 'all' : asked ? 'some' : 'none' }
}
