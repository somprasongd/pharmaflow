// What the file of who takes the drug says of that person (docs/design/06-offline-printing.md section 2). It is no answer of the bill: it may add a warning,
// takes none away, and never counts as asked. It is about health, so it stays in memory, and never goes into a bill, a log or what is sent (ADR 0039).
import type { SaleBill } from '../gates/sale'
import { dayNumber, isDay } from '../lots/take-lots'
import { isObject } from '../price/line-price'
import { written } from '../written'
import { fits, isAnswer, type Answer, type Codes, type Gap, type Raw } from './answers'

export const fileTopics = ['allergies', 'conditions', 'medicines'] as const
export type FileTopic = (typeof fileTopics)[number]
/** One time that somebody was asked. on: that Thai day. null: not known. */
export interface AskedOnFile<T extends FileTopic> { on: string | null; answer: Answer<T> }
/** usable: with a consent that holds. Nothing else is looked at, whatever comes with it. */
export type FileState = 'usable' | 'no_consent' | 'withdrawn' | 'expired' | 'state_unknown'
/** All that counts of each topic, so an allergy stays here after somebody said none later. Empty: nobody was ever asked. null: this device does not have it, as without a network. */
export type OnFile = { readonly state: FileState } & { readonly [T in FileTopic]: readonly AskedOnFile<T>[] | null }

/** old: what somebody takes, asked too long ago to say that there is nothing else. */
export type FileWhy = Gap['why'] | Exclude<FileState, 'usable'> | 'not_here' | 'old'
export interface FileGap { topic: FileTopic; why: FileWhy }

export const tooOld: FileWhy = 'old'
/** docs/design/02-flows-rules.md section 1. */
const mostDays = 90
/** Also when nobody can tell. A day that is still to come comes from a wrong clock. */
function isOld(on: string | null, today: string) {
  const days = on !== null && isDay(today) ? dayNumber(today) - dayNumber(on) : NaN
  return !(days >= 0 && days <= mostDays)
}

const closed: readonly unknown[] = ['no_consent', 'withdrawn', 'expired'] satisfies FileState[]
/** The bill as if that person had answered now what is on file, for each time, the newest first. Or why there is nothing to compare. */
export function asIfAnswered(bill: SaleBill, topic: FileTopic, today: string): FileWhy | { on: string | null; isOld: boolean; bill: SaleBill }[] {
  const file: unknown = bill.onFile
  const { state, [topic]: all } = (isObject(file) ? file : {}) as Record<string, unknown>
  if (state !== 'usable') return closed.includes(state) ? (state as FileWhy) : 'state_unknown'
  if (!Array.isArray(all)) return 'not_here'
  return Array.from(all as unknown[], (each) => {
    const { on, answer } = (isObject(each) ? each : {}) as Record<string, unknown>
    const day = isDay(on) ? (on as string) : null
    // What cannot be read is no answer, and not one that nobody asked for. Of allergies it may hide one, so it counts as one that nobody can compare.
    // With a yes the gates do that by themselves, and still tell what of it can be read.
    const isYes = isObject(answer) && (answer as Record<string, unknown>).is === 'yes'
    const its = topic === 'allergies' && !isYes && !isAnswer(topic, answer) ? { is: 'yes', these: [] } : (answer ?? {})
    return { on: day, isOld: isOld(day, today), bill: { ...bill, answers: { ...bill.answers, [topic]: its } } }
  }).toSorted((a, b) => ((a.on ?? '') < (b.on ?? '') ? 1 : (a.on ?? '') > (b.on ?? '') ? -1 : 0))
}

const theseIn = (answer: unknown): unknown[] => (isObject(answer) && Array.isArray((answer as Record<string, unknown>).these) ? (answer as { these: unknown[] }).these : [])
/** In writing, each thing of a file that nobody can compare, but for what the bill says too. An approval holds as long as there is no other. */
export function unmatchedOnFile(bill: SaleBill, codes: Codes, today: string): string[] {
  return (bill.onFile ?? null) === null ? [] : fileTopics.flatMap((topic) => {
    const all = asIfAnswered(bill, topic, today)
    const said = theseIn(bill.answers?.[topic]).map(written)
    const its = typeof all === 'string' ? [] : all.flatMap((each) => theseIn(each.bill.answers?.[topic]))
    return its.filter((each) => !(isObject(each) && fits(topic, each as Raw, codes)) && !said.includes(written(each))).map((each) => String(written(['on file', topic, each])))
  })
}
