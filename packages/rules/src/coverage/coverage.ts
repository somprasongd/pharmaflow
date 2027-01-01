// How much of a bill could be checked at all (test/scenarios/SAF-04.md): of each drug, and of each subject. It only reads what the gates for drugs
// say, stops nothing, and is no part of what they find. It may tell that somebody answered something, so it never goes into a bill or a log (ADR 0039).
import { patientsIn, readable } from '../checks/drug-facts'
import { gapsOf, type Answers, type Gap, type Topic } from '../history/answers'
import { contentsIn, drugGates, productsIn } from '../gates/drugs'
import { interactionGates } from '../gates/interactions'
import { linesOf, mayBeDrug } from '../gates/kind'
import { notBuiltGates } from '../gates/not-built'
import { fileGates, notSaid } from '../gates/on-file'
import { patientGates } from '../gates/patient'
import type { Finding, SaleBill, SaleFacts } from '../gates/sale'
import { warfarinGate } from '../gates/warfarin'

export type Subject = 'allergies' | 'duplicates' | 'interactions' | 'patient'
/** all: with everything that the data should have, so never while something of it is missing. none: nothing could be compared. */
export type Checked = 'all' | 'part' | 'none'
export interface DrugCovered {
  productId: number; checked: Checked
  /** false: no pharmacist checked what is in it. */
  isConfirmed: boolean
  /** A gate that is about it has no rules yet, or a pharmacist has to look at it as the person takes warfarin, so it is never all checked. */
  isUnbuilt: boolean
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
  /** How many things about the drugs nobody here can judge for this person: answers that nothing matches, and what the data or a document warn about. */
  undecided: number
  /** Something was compared for every subject, nothing was found, and nothing is undecided, whatever the reason. */
  isNoneFound: boolean
}

const asked: Record<Subject, readonly Topic[]> = { allergies: ['allergies'], duplicates: ['medicines'], interactions: ['medicines'], patient: ['age', 'conditions', 'g6pd', 'pregnancy', 'breastfeeding'] }
/** Of one product with another, or with what somebody takes. */
const ofPairs: readonly Subject[] = ['duplicates', 'interactions']
const ofContents = ['no_drug_data', 'not_in_drug_data', 'ingredients_unknown', 'ingredients_partial']
/** The data have nothing about it, so no warning of theirs can be missed. Every other reason may hide one, also a reason that is new: put it here only when it cannot. */
const hidesNothing = [...ofContents, 'cross_allergy_unknown', 'allergy_no_warnings', 'allergy_no_sources', 'interaction_no_data', 'interaction_no_sources', 'patient_no_data', 'patient_no_warnings', 'patient_no_sources']
const mayHide = (f: Finding) => isLacking(f) && !f.ask && !hidesNothing.includes(f.because)
const subjectOf = ({ because }: Finding): Subject => (because.startsWith('interaction_') ? 'interactions' : because.startsWith('patient_') ? 'patient' : because === 'same_group' ? 'duplicates' : 'allergies')

const isOfWarfarin = ({ because }: Finding) => because.startsWith('warfarin_')
const isLacking = ({ gate, outcome, because, by }: Finding) => gate !== null && gate >= 6 && gate <= 8 && outcome === 'unknown' && by === null && !['not_built', 'warfarin_unknown', 'file_unknown'].includes(because)
/** Something that could not be checked, and that this tells of a bill with a drug: it is about at least one. What is only about other products is told where it is found. */
export const isOfCoverage = (f: Finding, bill: SaleBill) => isLacking(f) && f.lines.some((i) => mayBeDrug(bill.lines[i]!.product))

/** As if whoever takes the drug had everything of which nobody knows yet. So what the data lack is told before somebody asks, and no answer of none makes it look
 *  worse. Only an ingredient that somebody names can bring a gap of its own: which others an allergy crosses to, and what no document says of a drug that is taken. */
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
  const ofBill = gates(bill)
  const ofWarfarin = warfarinGate(bill, facts)
  const ofFile = fileGates(bill, facts, [...ofBill, ...ofWarfarin])
  const now = [...ofBill, ...ofFile.filter((f) => !isOfWarfarin(f))]
  const fileGaps = ofFile.flatMap((f) => f.fileGaps ?? [])
  // What somebody has, and nobody can compare, whoever said it.
  const unmatched = new Set<Topic>([...gaps, ...fileGaps].flatMap(({ topic, why }) => (why === 'unmatched' ? [topic] : [])))
  if (ofFile.some(({ because }) => because === 'allergy_unmatched')) unmatched.add('allergies')
  const ofAll = gates({ ...bill, answers: asIfAll(bill, facts, gaps.flatMap(({ topic, why }) => (why === 'unmatched' ? [] : [topic]))) }).filter((f) => isLacking(f) && !f.ask)
  const everywhere = [...ofAll, ...notSaid(ofFile.filter(isLacking), ofAll)]
  const lacking = everywhere.filter((f) => isOfCoverage(f, bill))
  const unbuilt = [...notBuiltGates(bill, facts).filter((f) => f.lines.length), ...ofWarfarin, ...ofFile.filter(isOfWarfarin)]
  const products = productsIn(contentsIn(bill, readable(facts.drugs)))
  const contents = lacking.filter(({ because }) => ofContents.includes(because))
  const drugs = [...new Set(lines.map((i) => bill.lines[i]!.productId))].map((productId): DrugCovered => {
    const its = products.find((p) => p.productId === productId)!
    // Nobody can compare it with something in the bill of which not all is known, whatever that is.
    const isBlind = products.some((p) => p !== its && p.gap)
    const isIn = (all: readonly Finding[]) => all.some((f) => f.lines.some((i) => bill.lines[i]!.productId === productId))
    const lacks = (Object.keys(asked) as Subject[]).filter((subject) => its.gap || (isBlind && ofPairs.includes(subject)) || isIn(lacking.filter((f) => subjectOf(f) === subject)) || asked[subject].some((topic) => unmatched.has(topic)))
    const isUnbuilt = isIn(unbuilt)
    return { productId, isConfirmed: its.isConfirmed, isUnbuilt, lacks, checked: its.gap && !its.ingredients.length ? 'none' : lacks.length || isUnbuilt ? 'part' : 'all' }
  })
  const isAlone = products.filter((p) => p.ingredients.length).length < 2
  const subjects = (Object.keys(asked) as Subject[]).map((subject): SubjectCovered => {
    const its = gaps.filter(({ topic }) => asked[subject].includes(topic))
    const why = lacking.filter((f) => !contents.includes(f) && subjectOf(f) === subject)
    const isNothing = drugs.every(({ checked }) => checked === 'none') || why.some(({ because }) => because === 'interaction_no_data' || because === 'patient_no_data')
      // Two products are compared with each other, whatever somebody answers.
      || (its.length === asked[subject].length && (isAlone || !ofPairs.includes(subject)))
    return { subject, gaps: its, why, checked: isNothing ? 'none' : its.length || fileGaps.some(({ topic }) => asked[subject].includes(topic)) || drugs.some(({ lacks }) => lacks.includes(subject)) || (ofPairs.includes(subject) && everywhere.some((f) => subjectOf(f) === subject)) ? 'part' : 'all' }
  })
  const [ask, isWarned] = [now.flatMap((f) => f.ask ?? []), now.some(({ outcome }) => outcome !== 'unknown')]
  const undecided = unmatched.size + now.filter((f) => mayHide(f) && isOfCoverage(f, bill)).length
  // Any drug may be the one that somebody is allergic to, or takes already. Of the other answers ask says whether a warning is about them.
  const isOpen = undecided > 0 || unbuilt.length > 0 || ask.length > 0 || fileGaps.length > 0 || gaps.some(({ topic }) => topic === 'allergies' || topic === 'medicines') || everywhere.some(mayHide)
  return { drugs, subjects, contents, ask, isWarned, undecided, isNoneFound: !isWarned && !isOpen && subjects.every(({ checked }) => checked !== 'none') }
}
