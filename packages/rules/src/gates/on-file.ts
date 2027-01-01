// The parts of gates 6 to 8 that come from the file of who takes the drug (test/scenarios/SAF-06.md). The same rules look at it as at what somebody
// answers (docs/adr/0039-ask-history-while-selling.md item 10), and what they find is added to what the bill alone says, which stays as it is.
import { readable } from '../checks/drug-facts'
import { gapsOf, isAnswer } from '../history/answers'
import { asIfAnswered, fileTopics, tooOld, type FileGap, type FileTopic, type FileWhy } from '../history/on-file'
import { contentsIn, drugGates } from './drugs'
import { interactionGates } from './interactions'
import { patientGates } from './patient'
import { say, type Finding, type SaleBill, type SaleFacts } from './sale'
import { warfarinGate } from './warfarin'

const gatesOf: Record<FileTopic, readonly ((bill: SaleBill, facts: SaleFacts) => Finding[])[]> = { allergies: [drugGates], conditions: [patientGates], medicines: [drugGates, interactionGates, warfarinGate] }
/** What is only not known. It is said once for all of the file. */
const ofGaps = ['interaction_medicine_unmatched', 'interaction_medicine_unknown', 'patient_unknown', 'patient_ask']

const keyOf = ({ gate, outcome, because, by, ingredient, interaction: its, patient }: Finding) =>
  JSON.stringify([gate, outcome, because, by, ingredient?.id, its && [its.code, ...[its.inBill.id, its.other.id].toSorted((a, b) => a - b)], patient?.code])
/** What is not said yet, and of which lines. */
export const notSaid = (all: readonly Finding[], said: readonly Finding[]) => all.flatMap((f): Finding[] => {
  const same = said.filter((one) => keyOf(one) === keyOf(f) && (f.said ?? []).every((words) => one.said?.includes(words)))
  const lines = f.lines.filter((line) => !same.some((one) => one.lines.includes(line)))
  return lines.length ? [{ ...f, lines }] : []
})

/** ofBill: what the same gates say of the bill and its own answers. Without a file there is nothing to add. */
export function fileGates(bill: SaleBill, facts: SaleFacts, ofBill: readonly Finding[]): Finding[] {
  if ((bill.onFile ?? null) === null) return []
  const lines = contentsIn(bill, readable(facts.drugs)).flatMap((its, i) => (its ? [i] : []))
  const found: Finding[] = []
  const gaps = new Map<string, FileGap>()
  for (const topic of fileTopics) {
    const cannot = (why: FileWhy) => gaps.set(`${topic} ${why}`, { topic, why })
    const all = asIfAnswered(bill, topic, facts.today)
    if (typeof all === 'string') { cannot(all); continue }
    const look = (its: SaleBill) => gatesOf[topic].flatMap((gate) => gate(its, facts))
    const rest = all.length ? look({ ...bill, answers: { ...bill.answers, [topic]: { is: 'none' } } }) : []
    const answer = bill.answers?.[topic]
    const isDenied = answer?.is === 'none'
    // Whoever was asked now said what there is to know, whatever nobody asked before.
    const isAsked = isDenied || (isAnswer(topic, answer) && answer.is === 'yes')
    const warned = new Set<number>()
    for (const { on, isOld, bill: its } of all) {
      const from = notSaid(look(its), rest).filter(({ because }) => !ofGaps.includes(because))
      const why = gapsOf(its.answers, facts.codes).find((gap) => gap.topic === topic)?.why
      if (why && !from.some(({ because }) => because === 'allergy_unmatched')) cannot(why)
      for (const f of from) if (f.outcome !== 'unknown') f.lines.forEach((line) => warned.add(line))
      // Somebody may have stopped taking it since, so it only warns. Warfarin still stops: that hangs on what somebody says of today, as of bleeding.
      const now = notSaid(from, [...ofBill, ...found]).map((f) => (isOld && f.gate === 7 && topic === 'medicines' ? { ...f, gate: 8, ...say('warning', f.because, 'seller') } : f))
      found.push(...notSaid(now, [...ofBill, ...found]).map((f) => ({ ...f, onFile: { on, isDenied: isDenied && f.outcome !== 'unknown' } })))
    }
    if (isAsked) continue
    if (!all.length) cannot('not_asked')
    else if (topic === 'medicines' && all.every(({ isOld }) => isOld) && lines.some((line) => !warned.has(line))) cannot(tooOld)
  }
  return [...found, ...(gaps.size && lines.length ? [{ gate: 8, ...say('unknown', 'file_unknown', null), lines, fileGaps: [...gaps.values()] }] : [])]
}
