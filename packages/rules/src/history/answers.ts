// What the person who takes the drug answered (docs/design/02-flows-rules.md section 1, POS-05). What nobody asked, what that
// person does not know, and what cannot be read never count as none.
import { isObject, isWhole } from '../price/line-price'

/** ingredientId: of this project. code: of drugref.warning_topic. group: a drug group. text: as it was said, when nothing fits. Nobody reads anything into it. */
export type Named = { ingredientId: number } | { group: string } | { text: string }
export type Condition = { code: string } | { text: string }
/** months: beside the years, 0 to 11. null: only the years were said. */
interface Yes { age: { years: number; months: number | null }; allergies: { these: readonly Named[] }; conditions: { these: readonly Condition[] }; g6pd: object; pregnancy: object; breastfeeding: object; medicines: { these: readonly Named[] } }
export type Topic = keyof Yes
/** unknown: asked, and that person does not know or does not say. Everybody has an age, so it is never none. */
export type Answer<T extends Topic> = ({ is: 'yes' } & Yes[T]) | { is: T extends 'age' ? never : 'none' } | { is: 'unknown' } | { is: 'not_asked' }
export type Answers = { readonly [T in Topic]: Answer<T> } & { /** Missing: not asked. */ readonly warfarin?: OfWarfarin }
/** What is asked of whoever takes warfarin alone (gates/warfarin.ts). It is no topic: nobody else is asked, and nothing says that it is missing. hundredths: 250 is an INR of 2.50. */
export interface OfWarfarin { bleeding: Said3; headInjury: Said3; inr: { is: 'yes'; hundredths: number } | { is: 'unknown' } | { is: 'not_asked' } }
type Said3 = Answer<'g6pd'>['is']

export const topics: readonly Topic[] = ['age', 'allergies', 'conditions', 'g6pd', 'pregnancy', 'breastfeeding', 'medicines']
const notAsked = { is: 'not_asked' } as const
export const nothingAsked: Answers = { age: notAsked, allergies: notAsked, conditions: notAsked, g6pd: notAsked, pregnancy: notAsked, breastfeeding: notAsked, medicines: notAsked }

/** What this device can look up. One that is not in it was not checked. groups: topics of allergies, which count only there. Nothing here knows a
 *  group of drugs that somebody takes. */
export interface KnownCodes { ingredients: ReadonlySet<number>; groups: ReadonlySet<string>; conditions: ReadonlySet<string> }
/** unmatched: there is an answer, and something in it is only words or a code that this device does not know. */
export interface Gap { topic: Topic; why: 'not_asked' | 'unknown' | 'unmatched' }

export type Raw = Record<string, unknown>
const has = (x: unknown, ...fields: string[]): x is Raw => isObject(x) && Object.keys(x as Raw).length === fields.length && fields.every((f) => Object.hasOwn(x as Raw, f))
export const isText = (x: unknown): x is string => typeof x === 'string' && /[^\s\p{C}]/u.test(x)
const fields: Partial<Record<Topic, readonly string[]>> = { allergies: ['ingredientId', 'group', 'text'], conditions: ['code', 'text'], medicines: ['ingredientId', 'group', 'text'] }
const isOneOf = (names: readonly string[], x: unknown) => names.some((f) => has(x, f) && (f === 'ingredientId' ? isWhole(x[f] as number, 1) : isText(x[f])))
const isKnown = (all: unknown, code: unknown) => all instanceof Set && all.has(code)
const isUpTo = (most: number, x: unknown) => isWhole(x as number, 0) && (x as number) <= most

/** Right in all of its fields, and with no others. */
export function isAnswer(topic: Topic, x: unknown): boolean {
  const names = fields[topic]
  if (has(x, 'is')) return x.is === 'unknown' || x.is === 'not_asked' || (x.is === 'none' && topic !== 'age') || (x.is === 'yes' && topic !== 'age' && !names)
  if (topic === 'age') return has(x, 'is', 'years', 'months') && x.is === 'yes' && isUpTo(150, x.years) && (x.months === null || isUpTo(11, x.months))
  return !!names && has(x, 'is', 'these') && x.is === 'yes' && Array.isArray(x.these) && x.these.length > 0 && Array.from(x.these, (each) => isOneOf(names, each)).every(Boolean)
}

export type Codes = KnownCodes | null | undefined
export const fits = (topic: Topic, each: Raw, codes: Codes) => isKnown(codes?.ingredients, each.ingredientId) || (topic === 'allergies' && isKnown(codes?.groups, each.group)) || isKnown(codes?.conditions, each.code)

/** What somebody named, to compare it. isAll false: there is more, which is only words, a code that this device does not know, or cannot be read. */
export interface Said { ingredientIds: number[]; groups: string[]; isAll: boolean
  /** Those of the rest, as they were said. null: it has no words that can be read. */
  unmatched: (string | null)[]
}
function saidOf(topic: 'allergies' | 'medicines', answers: Answers | null | undefined, codes: Codes): Said {
  const its: unknown = answers?.[topic]
  if (!isObject(its) || (its as Raw).is !== 'yes') return { ingredientIds: [], groups: [], isAll: true, unmatched: [] }
  // One part that cannot be read does not hide the others.
  const parts: unknown[] = Array.isArray((its as Raw).these) ? Array.from((its as { these: unknown[] }).these) : []
  const these = parts.filter((each): each is Raw => isOneOf(fields[topic]!, each))
  const known = these.filter((each) => fits(topic, each, codes))
  const all = <T>(field: string) => known.flatMap((each) => (Object.hasOwn(each, field) ? [each[field] as T] : []))
  const unmatched = [...these.filter((each) => !known.includes(each)).map(({ text }) => (isText(text) ? text : null)), ...(isAnswer(topic, its) ? [] : [null])]
  return { ingredientIds: all<number>('ingredientId'), groups: [...new Set(all<string>('group'))], isAll: !unmatched.length, unmatched }
}
export const allergiesIn = (answers: Answers | null | undefined, codes: Codes) => saidOf('allergies', answers, codes)
export const medicinesIn = (answers: Answers | null | undefined, codes: Codes) => saidOf('medicines', answers, codes)

/** What the person takes, one by one, as it was said: also what this device does not know. */
export function medicinesNamed(answers: Answers | null | undefined): Named[] {
  const its: unknown = answers?.medicines
  return isObject(its) && (its as Raw).is === 'yes' && Array.isArray((its as Raw).these) ? Array.from((its as { these: unknown[] }).these).filter((each): each is Named => isOneOf(fields.medicines!, each)) : []
}

/** The codes of what the person has, also those that this device does not know. One part that cannot be read does not hide the others. */
export function conditionsIn(answers: Answers | null | undefined): string[] {
  const its: unknown = answers?.conditions
  const parts: unknown[] = isObject(its) && (its as Raw).is === 'yes' && Array.isArray((its as Raw).these) ? Array.from((its as { these: unknown[] }).these) : []
  return parts.flatMap((each) => (isOneOf(['code'], each) ? [(each as { code: string }).code] : []))
}
/** In months, from the first and below the second. Of somebody who only said the years it may be any month of that year. null: not known. */
export function ageIn(answers: Answers | null | undefined): { from: number; below: number } | null {
  const its = answers?.age
  if (!its || !isAnswer('age', its) || its.is !== 'yes') return null
  const from = its.years * 12 + (its.months ?? 0)
  return { from, below: from + (its.months === null ? 12 : 1) }
}
export const isSo = (answers: Answers | null | undefined, topic: Topic) => isAnswer(topic, answers?.[topic]) && answers?.[topic].is === 'yes'

const nothingOfWarfarin: OfWarfarin = { bleeding: 'not_asked', headInjury: 'not_asked', inr: notAsked }
export const isOfWarfarin = (x: unknown): x is OfWarfarin => has(x, 'bleeding', 'headInjury', 'inr') && [x.bleeding, x.headInjury].every((is) => isAnswer('g6pd', { is }))
  && (isAnswer('age', x.inr) ? !has(x.inr, 'is', 'years', 'months') : has(x.inr, 'is', 'hundredths') && x.inr.is === 'yes' && isWhole(x.inr.hundredths as number, 1) && isUpTo(9999, x.inr.hundredths))
/** What cannot be read was not asked. */
export const warfarinIn = (answers: Answers | null | undefined) => (isOfWarfarin(answers?.warfarin) ? answers.warfarin : nothingOfWarfarin)
export const isAllAsked = ({ bleeding, headInjury, inr }: OfWarfarin) => ![bleeding, headInjury, inr.is].includes('not_asked')

/** What cannot be checked, and why. An older bill has no answers at all. */
export function gapsOf(answers: Answers | null | undefined, codes: Codes): Gap[] {
  return topics.flatMap((topic): Gap[] => {
    const its: unknown = (answers ?? nothingAsked)[topic] ?? notAsked
    if (!isAnswer(topic, its)) return [{ topic, why: 'unknown' }]
    const { is, these = [] } = its as { is: string; these?: readonly Raw[] }
    if (is === 'not_asked' || is === 'unknown') return [{ topic, why: is }]
    return these.every((each) => fits(topic, each, codes)) ? [] : [{ topic, why: 'unmatched' }]
  })
}
