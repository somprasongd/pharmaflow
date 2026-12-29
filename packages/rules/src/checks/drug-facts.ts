// What this device knows of what is in a product (docs/design/06-offline-printing.md section 2). Whoever sells gives it: lookIn of
// web/src/local/drug-data.ts. What it does not know never counts as nothing.
import { isObject } from '../price/line-price'

/** isGroup: such as insulin. Two of it are not the same drug twice. */
export interface Ingredient { id: number; nameEn: string; isGroup: boolean }
/** One rule about two ingredients, as drugref.interaction_pair has it. severity: stop, avoid, caution, separate or inform. A severity or a text that
 *  the pair has itself goes before that of its interaction. sides: in any order, each with the areas where the drug has to work for the rule to count. */
export interface Interaction {
  code: string; severity: string; effect: string; management: string
  /** Which forms it is about, in words. null: the data say nothing of it. */
  applies: string | null
  /** By a pharmacist of the shop. */
  isChecked: boolean
  sides: readonly { ingredientId: number; areas: readonly string[] }[]
}
export interface InteractionFacts {
  /** Every rule about the two, whichever comes first, and by the number of the main ingredient. Empty: the data have none. */
  between: (a: number, b: number) => readonly Interaction[]
  /** Why not finding a rule about it does not say all. hasSources false: no document was read to find any. notCovered: what documents say of it together
   *  with something, in words, that is in no rule (drugref.interaction_gap). */
  gapsOf: (ingredientId: number) => { hasSources: boolean; notCovered: readonly string[] }
}
/** One warning about who takes the drug, as drugref.warning has it. The texts come from the data as they are. */
export interface PatientWarning {
  code: string; severity: string; messageTh: string; adviceTh: string
  /** By a pharmacist of the shop. */
  isChecked: boolean
  /** From the first on, and below the second. null: there is no end on that side. */
  minAgeMonths: number | null; maxAgeMonths: number | null
  /** 1 to 3. null: all of them, or it is not about pregnancy. */
  trimesters: readonly number[] | null
  /** Also for somebody who may become pregnant. */
  isForFertile: boolean
}
/** kind: age, disease, gene or state, which is G6PD, pregnancy and breastfeeding. */
export interface PatientTopic { code: string; nameTh: string; kind: string }
export interface DrugFacts {
  /** Also by the number of one that was merged into it. null: this device does not know it. */
  ingredient: (id: number) => Ingredient | null
  /** known: none and complete say all, and nothing else does. isConfirmed: by a pharmacist. */
  inProduct: (productId: number) => { known: string; ingredients: readonly Ingredient[]; isConfirmed: boolean; /** Where it works, as in drugref.dosage_form. null or missing: not known. */ area?: string | null }
  /** What the data say that somebody who is allergic to this should not get, of what is in the product. gaps: why not all of it was checked. */
  ofTopic: (code: string, productId: number) => { warnings: readonly { warning: { isChecked: boolean }; ingredientId: number }[]; gaps: readonly { why: string }[] }
  /** What somebody can be or have that the data may warn about. Missing: this device has no data of it, as with the next one. */
  patientTopics?: readonly PatientTopic[] | null
  /** Every warning of the topic for where the product works, whatever its age and trimester. gaps: as in ofTopic. other_area: some are for other forms, and may be the ones that count. */
  ofPatientTopic?: (code: string, productId: number) => { warnings: readonly { warning: PatientWarning; ingredientId: number }[]; gaps: readonly { why: string }[] }
  /** Missing: this device has no data of them, so nothing can be told. */
  interactions?: InteractionFacts | null
}

/** Why not all that is in a product is known. */
export type NotKnown = 'no_data' | 'not_here' | 'unknown' | 'partial'
/** gap: null when all of it is known. isAgreed false: the set to sell with says something else. */
export interface Contents { ingredients: readonly Ingredient[]; isConfirmed: boolean; isAgreed: boolean; gap: NotKnown | null; area: string | null }

/** null: this device has no data of drugs, or nothing that can be asked. */
export const readable = (x: unknown): DrugFacts | null => (isObject(x) && ['ingredient', 'inProduct', 'ofTopic'].every((ask) => typeof (x as Record<string, unknown>)[ask] === 'function') ? (x as DrugFacts) : null)

/** null: this device has none, or nothing that can be asked. */
export const interactionsIn = ({ interactions: its }: DrugFacts) => (its && typeof its.between === 'function' && typeof its.gapsOf === 'function' ? its : null)

/** null: this device has nothing about patients, or nothing that can be asked. */
export const patientsIn = ({ patientTopics: topics, ofPatientTopic: ask }: DrugFacts) => (Array.isArray(topics) && typeof ask === 'function' ? { topics: topics as readonly PatientTopic[], ask } : null)

/** What each says of having an ingredient at all, as the set to sell with has it. */
const hasOne = new Map<string, boolean | null>([['none', false], ['partial', true], ['complete', true], ['unknown', null]])

/**
 * hasIngredient: as the set to sell with says it. The two come apart, and either may be older. Where they do not agree not all is known,
 * and what is known is still compared.
 */
export function contentsOf(drugs: DrugFacts | null, productId: number, hasIngredient: boolean | null): Contents {
  if (!drugs) return { ingredients: [], isConfirmed: false, isAgreed: true, gap: 'no_data', area: null }
  const { known, ingredients, isConfirmed, area = null } = drugs.inProduct(productId)
  const isAgreed = !hasOne.has(known) || hasOne.get(known) === hasIngredient
  const isAll = isAgreed && (known === 'none' || (known === 'complete' && ingredients.length > 0))
  return { ingredients, isConfirmed, isAgreed, area, gap: isAll ? null : known === 'not_here' || known === 'partial' ? known : ingredients.length ? 'partial' : 'unknown' }
}

/** What is known of it was checked by no pharmacist. */
export const isDraft = ({ isConfirmed, gap }: Contents) => !isConfirmed && (gap === null || gap === 'partial')

/** Those of the topic that nobody could check, but for what contentsOf says too. */
export const gapsOfTopic = (gaps: readonly { why: string }[]) => gaps.map(({ why }) => why).filter((why) => !['not_here', 'unknown', 'partial'].includes(why))
