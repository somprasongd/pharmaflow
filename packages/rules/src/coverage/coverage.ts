// How much of a bill could be checked at all (test/scenarios/SAF-04.md): of each drug, and of each subject. It only reads what the gates for drugs
// say, stops nothing, and is no part of what they find. It may tell that somebody answered something, so it never goes into a bill or a log (ADR 0039).
import { contentsOf, patientsIn, readable } from '../checks/drug-facts'
import { gapsOf, type Answers, type Gap, type Topic } from '../history/answers'
import { drugGates } from '../gates/drugs'
import { interactionGates } from '../gates/interactions'
import { linesOf, mayBeDrug } from '../gates/kind'
import { patientGates } from '../gates/patient'
import type { Finding, SaleBill, SaleFacts } from '../gates/sale'

export type Subject = 'allergies' | 'duplicates' | 'interactions' | 'patient'
/** all: with everything that the data should have, so never while something of it is missing. none: nothing could be compared. */
export type Checked = 'all' | 'part' | 'none'
export interface DrugCovered {
  productId: number; checked: Checked
  /** false: no pharmacist checked what is in it. */
  isConfirmed: boolean
  /** Those of which not all could be checked, whatever nobody asked yet. */
  lacks: readonly Subject[]
}
export interface SubjectCovered {
  subject: Subject
  /** Of the drugs together. Also not all as long as an answer is missing. */
  checked: Checked
  /** Which answers are missing for it, and why. */
  gaps: readonly Gap[]
  /** What the data do not have, as the gates say it. */
  why: readonly Finding[]
}
export interface Coverage {
  /** Each drug once, and what may be one. */
  drugs: readonly DrugCovered[]
  subjects: readonly SubjectCovered[]
  /** Why nothing, or not all, of a drug could be compared, whatever the subject. */
  contents: readonly Finding[]
  /** What to ask first, as a drug of the bill has a warning about it. */
  ask: readonly Topic[]
  /** Of gates 6 to 8. An approval does not take it away. */
  isWarned: boolean
}

const asked: Record<Subject, readonly Topic[]> = { allergies: ['allergies'], duplicates: ['medicines'], interactions: ['medicines'], patient: ['age', 'conditions', 'g6pd', 'pregnancy', 'breastfeeding'] }
const ofContents = ['no_drug_data', 'not_in_drug_data', 'ingredients_unknown', 'ingredients_partial']
const subjectOf = ({ because }: Finding): Subject => (because.startsWith('interaction_') ? 'interactions' : because.startsWith('patient_') ? 'patient' : because === 'same_group' ? 'duplicates' : 'allergies')

/** Something that could not be checked, and that this tells of a bill with a drug: it is about at least one. What is only about other products is told where it is found. */
export const isOfCoverage = ({ gate, outcome, because, by, lines }: Finding, bill: SaleBill) =>
  gate !== null && gate >= 6 && gate <= 8 && outcome === 'unknown' && by === null && because !== 'not_built' && lines.some((i) => mayBeDrug(bill.lines[i]!.product))

/** As if whoever takes the drug had everything of which nobody knows yet. So what the data lack is told before somebody asks, and no answer of none makes it look
 *  worse. Only an allergy to an ingredient brings a gap of its own: which others it crosses to. */
function asIfAll({ answers }: SaleBill, { drugs, codes }: SaleFacts, missing: readonly Topic[]): Answers {
  const its = readable(drugs)
  const diseases = (its && patientsIn(its)?.topics.filter(({ kind }) => kind === 'disease')) ?? []
  const yes = { is: 'yes' } as const
  const all: Answers = {
    age: { ...yes, years: 0, months: null }, g6pd: yes, pregnancy: yes, breastfeeding: yes, medicines: { ...yes, these: [{ text: '?' }] },
    allergies: { ...yes, these: [...(codes?.groups ?? [])].map((group) => ({ group })) }, conditions: { ...yes, these: diseases.map(({ code }) => ({ code })) },
  }
  return { ...answers, ...Object.fromEntries(missing.map((topic) => [topic, all[topic]])) }
}

/** null: no drug is in the bill. Only of a bill that checkSale could read. */
export function coverageOf(bill: SaleBill, facts: SaleFacts): Coverage | null {
  const lines = linesOf(bill, mayBeDrug)
  if (!lines.length) return null
  const gaps = gapsOf(bill.answers, facts.codes)
  const gates = (its: SaleBill) => [...drugGates(its, facts), ...interactionGates(its, facts), ...patientGates(its, facts)]
  const now = gates(bill)
  const lacking = gates({ ...bill, answers: asIfAll(bill, facts, gaps.flatMap(({ topic, why }) => (why === 'unmatched' ? [] : [topic]))) }).filter((f) => isOfCoverage(f, bill) && !f.ask)
  const contents = lacking.filter(({ because }) => ofContents.includes(because))
  const drugs = [...new Set(lines.map((i) => bill.lines[i]!.productId))].map((productId): DrugCovered => {
    const its = contentsOf(readable(facts.drugs), productId, bill.lines.find((l) => l.productId === productId)!.product.hasIngredient)
    const isIn = (all: readonly Finding[]) => all.some((f) => f.lines.some((i) => bill.lines[i]!.productId === productId))
    const lacks = (Object.keys(asked) as Subject[]).filter((subject) => its.gap || isIn(lacking.filter((f) => subjectOf(f) === subject)) || gaps.some(({ topic, why }) => why === 'unmatched' && asked[subject].includes(topic)))
    return { productId, isConfirmed: its.isConfirmed, lacks, checked: its.gap && !its.ingredients.length ? 'none' : lacks.length ? 'part' : 'all' }
  })
  const isAlone = new Set(bill.lines.map(({ productId }) => productId)).size === 1
  const subjects = (Object.keys(asked) as Subject[]).map((subject): SubjectCovered => {
    const its = gaps.filter(({ topic }) => asked[subject].includes(topic))
    const why = lacking.filter((f) => !contents.includes(f) && subjectOf(f) === subject)
    const isNothing = drugs.every(({ checked }) => checked === 'none') || why.some(({ because }) => because === 'interaction_no_data' || because === 'patient_no_data')
      // Two products are compared with each other, whatever somebody answers.
      || (its.length === asked[subject].length && (isAlone || !asked[subject].includes('medicines')))
    return { subject, gaps: its, why, checked: isNothing ? 'none' : its.length || drugs.some(({ lacks }) => lacks.includes(subject)) ? 'part' : 'all' }
  })
  return { drugs, subjects, contents, ask: now.flatMap((f) => f.ask ?? []), isWarned: now.some(({ outcome }) => outcome !== 'unknown') }
}
