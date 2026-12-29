// Gate 7, a drug that must not be given to who takes it, and of gate 8 every other warning about that person (docs/design/02-flows-rules.md section 1,
// test/scenarios/SAF-05.md): age, pregnancy, breastfeeding, G6PD and diseases against what is in the products. What a warning says comes from the data,
// never from here. It tells what somebody answered, so it never goes into a bill or a log (ADR 0039).
import { gapsOfTopic, patientsIn, readable, type PatientTopic, type PatientWarning } from '../checks/drug-facts'
import { ageIn, conditionsIn, gapsOf, isSo, topics as questions, type Topic } from '../history/answers'
import { contentsIn, productsIn } from './drugs'
import { levelOf } from './interactions'
import { isDrugOrHerbal, linesOf } from './kind'
import { say, type Finding, type SaleBill, type SaleFacts } from './sale'

interface Found { warning: PatientWarning; topic: string; isFertile: boolean; lines: Set<number>; ingredients: Map<number, string>; isConfirmed: boolean }

const states: readonly string[] = ['g6pd', 'pregnancy', 'breastfeeding'] satisfies Topic[]
const notChecked: Record<string, string> = { no_warnings: 'patient_no_warnings', no_topic: 'patient_no_warnings', no_sources: 'patient_no_sources', area_unknown: 'patient_area_unknown', other_area: 'patient_other_area' }

const inOrder = (its: Iterable<number>) => [...new Set(its)].toSorted((x, y) => x - y)

/** Which question is about it. null: none, as for a gene. */
const questionOf = ({ code, kind }: PatientTopic) => (kind === 'age' ? 'age' : kind === 'disease' ? 'conditions' : kind === 'state' && states.includes(code) ? (code as Topic) : null)

function sayOf({ warning: { severity, isChecked }, isFertile }: Found, hasDrug: boolean) {
  // Nobody asks who may become pregnant, and nobody here guesses it.
  if (isFertile) return { gate: 8, ...say('warning', 'patient_fertile', null) }
  if (severity === 'caution' || severity === 'inform') return { gate: 8, ...say('warning', severity === 'caution' ? 'patient_caution' : 'patient_inform', null) }
  if (severity === 'stop' && isChecked === true) return hasDrug ? { gate: 7, ...say('blocked', 'patient_stop', 'pharmacist') } : { gate: 8, ...say('warning', 'patient_stop', 'seller') }
  return { gate: 8, ...say('warning', severity === 'stop' ? 'patient_stop_unchecked' : severity === 'avoid' ? 'patient_avoid' : 'patient_level_unknown', 'seller') }
}

export function patientGates(bill: SaleBill, facts: SaleFacts): Finding[] {
  const drugs = readable(facts.drugs)
  if (!drugs) return [] // drugs.ts says so, and also what is not known of a product
  const products = productsIn(contentsIn(bill, drugs)).filter((p) => p.ingredients.length > 0)
  if (!products.length) return []
  const why = new Map<string, number[]>()
  const cannot = (because: string, lines: readonly number[]) => why.set(because, [...(why.get(because) ?? []), ...lines])
  const found = new Map<string, Found>()
  const ask = new Map<Topic, readonly number[]>()

  const { answers } = bill
  const hasDrug = linesOf(bill, isDrugOrHerbal).length > 0
  const gaps = gapsOf(answers, facts.codes).filter(({ topic }) => topic !== 'allergies' && topic !== 'medicines')
  const age = ageIn(answers)
  const data = patientsIn(drugs)
  if (!data) cannot('patient_no_data', products.flatMap((p) => p.lines))
  else {
    const ofAge = data.topics.filter((t) => t.kind === 'age').map((t) => t.code)
    // One that the data do not have comes back as a gap.
    const said = new Set([...states.filter((code) => isSo(answers, code as Topic)), ...(age ? (ofAge.length ? ofAge : ['age']) : []), ...conditionsIn(answers)])
    const topics = new Map([...[...said].map((code) => ({ code, nameTh: '', kind: '' })), ...data.topics].map((t) => [t.code, t]))
    for (const p of products) for (const [code, topic] of topics) {
      const its = data.ask(code, p.productId)
      const isSaid = said.has(code)
      for (const { warning, ingredientId } of its.warnings) {
        const { minAgeMonths: from, maxAgeMonths: below } = warning
        const isOfAge = !age || ((from === null || from < age.below) && (below === null || below > age.from))
        if (!(isSaid ? isOfAge : code === 'pregnancy' && warning.isForFertile)) continue
        const one = found.get(warning.code) ?? { warning, topic: topic.nameTh, isFertile: !isSaid, lines: new Set(), ingredients: new Map(), isConfirmed: true }
        p.lines.forEach((line) => one.lines.add(line))
        one.ingredients.set(ingredientId, p.ingredients.find((i) => i.id === ingredientId)?.nameEn ?? '')
        one.isConfirmed &&= p.isConfirmed
        found.set(warning.code, one)
      }
      if (isSaid) for (const gap of gapsOfTopic(its.gaps)) cannot(notChecked[gap] ?? 'patient_not_covered', p.lines)
      else {
        const question = questionOf(topic)
        const isOpen = gaps.some((g) => g.topic === question && g.why !== 'unmatched')
        // The data do know of something, and with no question nothing else would say so. That there is nothing yet is no news of any bill.
        if (!question) for (const because of gapsOfTopic(its.gaps).map((gap) => notChecked[gap] ?? 'patient_not_covered')) if (because === 'patient_other_area' || because === 'patient_not_covered') cannot(because, p.lines)
        if (its.warnings.length && !question) cannot('patient_no_question', p.lines)
        else if (its.warnings.length && question && isOpen) ask.set(question, [...(ask.get(question) ?? []), ...p.lines])
        // Of a bill with a drug or a herbal askedGate says it.
        else if (!hasDrug && isOpen && gapsOfTopic(its.gaps).length) cannot('patient_unknown', p.lines)
      }
    }
  }
  // It may be any disease.
  if (!hasDrug && gaps.some((g) => g.why === 'unmatched')) cannot('patient_unknown', products.flatMap((p) => p.lines))

  const rankOf = ({ isFertile, warning: { severity } }: Found) => (isFertile ? -1 : levelOf(severity))
  return [
    ...[...found.values()].toSorted((x, y) => rankOf(y) - rankOf(x)).map((one): Finding => {
      const { warning: { code, severity, messageTh: message, adviceTh: advice, isChecked, minAgeMonths: from, maxAgeMonths: below, trimesters }, topic, lines, ingredients, isConfirmed } = one
      return {
        ...sayOf(one, hasDrug), lines: inOrder(lines), isChecked: isChecked === true && isConfirmed,
        patient: { code, severity, topic, message, advice, ages: from === null && below === null ? null : { from, below }, trimesters, ingredients: inOrder(ingredients.keys()).map((id) => ({ id, name: ingredients.get(id)! })) },
      }
    }),
    ...(ask.size ? [{ gate: 8, ...say('unknown', 'patient_ask', null), lines: inOrder([...ask.values()].flat()), ask: questions.filter((q) => ask.has(q)) }] : []),
    ...[...why].map(([because, lines]): Finding => ({ gate: 8, ...say('unknown', because, null), lines: inOrder(lines) })),
  ]
}
