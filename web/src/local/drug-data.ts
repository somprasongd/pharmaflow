import type { Interaction, InteractionFacts, KnownCodes } from '@pharmaflow/rules'
import { ConditionInSetKind, IngredientsKnown, PatientTopicKind, type AllergyTopic, type AllergyWarning, type ConditionInSet, type DrugData, type DrugSet, type IngredientInSet, type InteractionCase, type InteractionGap, type InteractionRule, type InteractionsInSet, type PatientTopic, type PatientWarning, type ProductDrugs, type WarnedIngredient } from '@/api/api.gen.schemas'
import { isWhole } from './cart'
import { catalogueOf, type Near } from './products'
import { fields, id, is, list, NotRight, orNull, text, yesOrNo, type Read } from './read'

// What a device checks drugs with: how it has to look, and how to look something up in it (test/scenarios/OFF-01.md, from S86 on).
// The server sends it in this form (GET /api/sale-set/drugs). What it means for a sale is for the gates (packages/rules).

/** version: another one when the data is. centralVersion: of the central data, for a bill to say what it was checked with. */
export interface Drugs extends Omit<DrugSet, 'data'> { data: KeptData }
/** What was not in the first form of the set. null: the server sent none, as an older one. Missing: an older page kept it, and left out what it did not know. Neither says that there are none. */
type LaterPart = keyof typeof laterParts
export type KeptData = Omit<DrugData, LaterPart> & { [Part in LaterPart]?: DrugData[Part] | null }
type SentSet = Omit<Drugs, 'data'> & { data: KeptData | null }

const oneOf = <T extends string>(all: Record<string, T>) => is<T>((x) => Object.values<unknown>(all).includes(x))
const product = fields<ProductDrugs>({ id, ingredientsKnown: oneOf(IngredientsKnown), ingredientIds: list(id), area: orNull(text), isChecked: yesOrNo })
const ingredient = fields<IngredientInSet>({ id, mergedIds: list(id), nameEn: text, nameTh: orNull(text), otherNames: list(text), isGroup: yesOrNo, hasSources: yesOrNo })
const warningFields = {
  code: text, drugsTh: text, severity: text, messageTh: text, adviceTh: text, isChecked: yesOrNo,
  warnsAgainst: list(fields<WarnedIngredient>({ ingredientId: id, areas: list(text), isNamedInSource: yesOrNo })),
}
const topicFields = { code: text, nameTh: text, notCoveredIngredientIds: list(id) }
const topic = fields<AllergyTopic>({ ...topicFields, warnings: list(fields<AllergyWarning>(warningFields)) })
const patientTopic = fields<PatientTopic>({
  ...topicFields, kind: oneOf(PatientTopicKind),
  // No trimester at all would be a warning for nobody.
  warnings: list(fields<PatientWarning>({ ...warningFields, minAgeMonths: orNull(id), maxAgeMonths: orNull(id), trimesters: orNull(is((x) => Array.isArray(x) && x.length > 0 && x.every((each) => [1, 2, 3].includes(each)))), isForFertile: yesOrNo })),
})
const condition = fields<ConditionInSet>({ code: text, nameTh: text, kind: oneOf(ConditionInSetKind) })
const orLeftOut = <T>(read: Read<T>): Read<T | undefined> => (x) => (x === undefined ? undefined : read(x))
const interactionCase = fields<InteractionCase>({
  pairs: list(is((x) => Array.isArray(x) && x.length === 2 && x.every((each) => isWhole(each, 1)) && x[0] !== x[1])), areasA: list(text), areasB: list(text), appliesTh: orNull(text), isNamedInSource: yesOrNo,
  severity: orLeftOut(text), effectTh: orLeftOut(text), managementTh: orLeftOut(text),
})
const interactions = fields<InteractionsInSet>({
  rules: list(fields<InteractionRule>({ code: text, severity: text, effectTh: text, managementTh: text, isChecked: yesOrNo, cases: list(interactionCase) })),
  gaps: list(fields<InteractionGap>({ saidTh: text, ingredientIds: list(id) })),
})
const orNone = <T>(read: Read<T>): Read<T | null> => (x) => (x === undefined ? null : read(x))
/** One that is added here is asked for by a device that kept the set without it (drug-store.ts). */
const laterParts = { interactions: orNone(interactions), patientTopics: orNone(list(patientTopic)) }
/** An older page kept it. */
export const lacksPart = (its: KeptData) => Object.keys(laterParts).some((part) => its[part as LaterPart] === undefined)
const data = fields<KeptData>({ products: list(product), ingredients: list(ingredient), allergyTopics: list(topic), knowsGroupMembers: yesOrNo, conditions: list(condition), ...laterParts })
const all = fields<SentSet>({ shopId: id, deviceId: id, version: text, centralVersion: is((x) => isWhole(x, 0)), data: orNull(data) })

/** All of it is right, or none is taken. where: such as .data.products.3.area. data null: the device has this version. */
export function readDrugs(x: unknown): { its: SentSet; where: null } | { its: null; where: string } {
  try {
    const its = all(x)
    if (its.data) fits(its.data)
    return { its, where: null }
  } catch (e) {
    if (!(e instanceof NotRight)) throw e
    return { its: null, where: e.where }
  }
}

function once(name: string, each: readonly (readonly (number | string)[])[], field: string) {
  const seen = new Set<number | string>()
  for (const [i, codes] of each.entries()) for (const code of codes) {
    if (seen.has(code)) throw new NotRight(`.data.${name}.${i}.${field}`)
    seen.add(code)
  }
}
/** What is right alone, and not together. */
function fits({ products, ingredients, allergyTopics, conditions, interactions: its, patientTopics }: KeptData) {
  once('products', products.map((p) => [p.id]), 'id')
  once('ingredients', ingredients.map((i) => [i.id, ...i.mergedIds]), 'id')
  once('conditions', conditions.map((c) => [c.code]), 'code')
  const main = new Set(ingredients.map((i) => i.id))
  const areHere = (ids: readonly number[], where: string) => { if (!ids.every((each) => main.has(each))) throw new NotRight(`.data.${where}`) }
  for (const [i, { ingredientsKnown: known, ingredientIds: ids }] of products.entries()) {
    areHere(ids, `products.${i}.ingredientIds`)
    // Of none and of unknown there is nothing, and complete with nothing would look as if there were no drug in it.
    if (known !== 'partial' && (known === 'complete') !== ids.length > 0) throw new NotRight(`.data.products.${i}.ingredientIds`)
  }
  for (const [name, topics] of [['allergyTopics', allergyTopics], ['patientTopics', patientTopics ?? []]] as const) {
    once(name, topics.map((t) => [t.code]), 'code')
    for (const [i, { warnings, notCoveredIngredientIds }] of topics.entries()) {
      areHere(notCoveredIngredientIds, `${name}.${i}.notCoveredIngredientIds`)
      for (const [w, { warnsAgainst }] of warnings.entries()) for (const [a, { ingredientId }] of warnsAgainst.entries()) areHere([ingredientId], `${name}.${i}.warnings.${w}.warnsAgainst.${a}.ingredientId`)
    }
  }
  for (const [i, { warnings }] of (patientTopics ?? []).entries()) for (const [w, { minAgeMonths: from, maxAgeMonths: below }] of warnings.entries()) {
    if (from !== null && below !== null && from >= below) throw new NotRight(`.data.patientTopics.${i}.warnings.${w}.maxAgeMonths`)
  }
  if (!its) return
  once('interactions.rules', its.rules.map((r) => [r.code]), 'code')
  for (const [i, { cases }] of its.rules.entries()) for (const [c, { pairs }] of cases.entries()) for (const [p, pair] of pairs.entries()) areHere(pair, `interactions.rules.${i}.cases.${c}.pairs.${p}`)
  for (const [i, { ingredientIds }] of its.gaps.entries()) areHere(ingredientIds, `interactions.gaps.${i}.ingredientIds`)
}

/** What an answer may name and this device can look up. A gene is the result of a test and not a disease, so it is not in conditions. */
export const codesOf = ({ ingredients, allergyTopics, conditions }: KeptData): KnownCodes => ({
  ingredients: new Set(ingredients.flatMap((i) => [i.id, ...i.mergedIds])),
  groups: new Set(allergyTopics.map((t) => t.code)),
  conditions: new Set(conditions.filter((c) => c.kind === 'disease').map((c) => c.code)),
})

/** not_here: the set to sell with has it and this one does not, so nothing of it can be checked. */
export interface InProduct { known: IngredientsKnown | 'not_here'; ingredients: IngredientInSet[]; /** Null: not known. */ area: string | null; /** By a pharmacist. False: it still counts, and the screen has to say that nobody checked it (docs/adr/0038-saving-a-drug-is-enough-to-sell-it.md). */ isConfirmed: boolean }
/** no_data: this device has nothing about patients (KeptData). no_warnings: there are none for this topic yet, against anything. no_sources: no document was read about it. other_area: the warnings are for other forms than this one. About a patient also when only some are: what counts may be for another age or trimester. not_covered: a document says
 *  something that is not in the warnings yet. ingredientId null: about the product or the topic. */
export interface NotLooked { why: 'not_here' | 'no_data' | 'no_topic' | 'no_warnings' | 'unknown' | 'partial' | 'no_sources' | 'area_unknown' | 'other_area' | 'not_covered'; ingredientId: number | null }
export interface OfTopic<W = AllergyWarning> {
  /** none: it cannot be checked. part: not all of it was. Only with all, and without a warning, nothing was found in the data that there is. */
  checked: 'all' | 'part' | 'none'
  /** What is in the product, as in InProduct. Whether a warning is checked is in the warning. */
  isConfirmed: boolean
  /** Those that count for this product, also when not all is checked. */
  warnings: { warning: W; ingredientId: number }[]
  gaps: NotLooked[]
}

/** Of a pair, whichever comes first. */
const keyOf = (a: number, b: number) => (a < b ? `${a} ${b}` : `${b} ${a}`)
function add<K, T>(lists: Map<K, T[]>, key: K, ...more: T[]) {
  const known = lists.get(key)
  if (known) known.push(...more)
  else lists.set(key, more)
}
/** For gates 7 and 8 (packages/rules). Null: this device has no data of them. mainOf: also of one that was merged. */
function interactionsOf(its: InteractionsInSet | null | undefined, mainOf: (id: number) => number | undefined): InteractionFacts | null {
  if (!its) return null
  const [byPair, notCovered] = [new Map<string, Interaction[]>(), new Map<number, string[]>()]
  for (const { code, isChecked, cases, ...rule } of its.rules) for (const { pairs, areasA, areasB, appliesTh, isNamedInSource, severity = rule.severity, effectTh = rule.effectTh, managementTh = rule.managementTh } of cases) for (const [a = 0, b = 0] of pairs) {
    add(byPair, keyOf(a, b), { code, severity, effect: effectTh, management: managementTh, applies: appliesTh, isChecked, sides: [{ ingredientId: a, areas: areasA }, { ingredientId: b, areas: areasB }] })
    // A document was read about both, also when nothing more is said of them. Not when it is about another drug like one of them.
    if (isNamedInSource) for (const each of [a, b]) add(notCovered, each)
  }
  for (const { saidTh, ingredientIds } of its.gaps) for (const each of ingredientIds) add(notCovered, each, saidTh)
  return {
    between(a, b) {
      const [one, other] = [mainOf(a), mainOf(b)]
      return (one !== undefined && other !== undefined && byPair.get(keyOf(one, other))) || []
    },
    gapsOf(ingredientId) {
      const said = notCovered.get(mainOf(ingredientId) ?? 0)
      return { hasSources: said !== undefined, notCovered: said ?? [] }
    },
  }
}

/** To look things up. It says what the data has, and nothing of what somebody may be given. */
export function lookIn({ products, ingredients, allergyTopics, knowsGroupMembers, interactions: pairs, patientTopics }: KeptData) {
  const byId = new Map(ingredients.flatMap((i) => [i.id, ...i.mergedIds].map((each) => [each, i] as const)))
  const its = new Map(products.map((p) => [p.id, p]))

  /** isOneEnough: a warning that counts says all, whatever the others are for. */
  const askIn = <W extends AllergyWarning>(given: readonly { code: string; warnings: W[]; notCoveredIngredientIds: number[] }[] | null | undefined, isOneEnough: boolean) => {
    const topics = new Map(given?.map((t) => [t.code, t]))
    return (code: string, productId: number): OfTopic<W> => {
      const [p, about] = [its.get(productId), topics.get(code)]
      const nothing = (why: NotLooked['why']): OfTopic<W> => ({ checked: 'none', isConfirmed: p?.isChecked === true, warnings: [], gaps: [{ why, ingredientId: null }] })
      if (!p) return nothing('not_here')
      if (!given) return nothing('no_data')
      if (!about) return nothing('no_topic')
      if (!about.warnings.length) return nothing('no_warnings')
      if (p.ingredientsKnown === 'unknown') return nothing('unknown')
      const [warnings, gaps]: [OfTopic<W>['warnings'], NotLooked[]] = [[], p.ingredientsKnown === 'partial' ? [{ why: 'partial', ingredientId: null }] : []]
      let isSome = false
      for (const { id: ingredientId, hasSources } of p.ingredientIds.map((each) => byId.get(each)!)) {
        const against = about.warnings.flatMap((w) => w.warnsAgainst.filter((a) => a.ingredientId === ingredientId).map(({ areas }) => ({ warning: w, areas })))
        const counting = against.filter(({ areas }) => p.area === null || areas.includes(p.area))
        warnings.push(...counting.map((w) => ({ warning: w.warning, ingredientId })))
        if (hasSources || counting.length) isSome = true
        if (!hasSources) gaps.push({ why: 'no_sources', ingredientId })
        if (against.length && p.area === null) gaps.push({ why: 'area_unknown', ingredientId })
        if (isOneEnough ? against.length && !counting.length : counting.length < against.length) gaps.push({ why: 'other_area', ingredientId })
        if (about.notCoveredIngredientIds.includes(ingredientId)) gaps.push({ why: 'not_covered', ingredientId })
      }
      return { checked: !gaps.length ? 'all' : isSome ? 'part' : 'none', isConfirmed: p.isChecked, warnings, gaps }
    }
  }

  return {
    /** False: for somebody who is allergic to an ingredient, nobody can tell whether another one crosses over. That cannot be checked. */
    knowsGroupMembers,
    interactions: interactionsOf(pairs, (ingredientId) => byId.get(ingredientId)?.id),
    /** Also by the number of one that was merged into it. */
    ingredient: (ingredientId: number) => byId.get(ingredientId) ?? null,

    inProduct(productId: number): InProduct {
      const p = its.get(productId)
      if (!p) return { known: 'not_here', ingredients: [], area: null, isConfirmed: false }
      return { known: p.ingredientsKnown, ingredients: p.ingredientIds.map((each) => byId.get(each)!), area: p.area, isConfirmed: p.isChecked }
    },

    /** What the warnings of an allergy topic say of a product. The topic is what somebody is allergic to: never one that was guessed from an ingredient. */
    ofTopic: askIn(allergyTopics, true),
    /** Those to ask of, also by kind: whoever knows an age needs all of the kind age. Null: this device has no data of them. */
    patientTopics: patientTopics?.map(({ code, nameTh, kind }) => ({ code, nameTh, kind })) ?? null,
    /** The same of what somebody has or is. Every warning for its area is here, also one for another age or trimester: only who knows the answers can tell. */
    ofPatientTopic: askIn(patientTopics, false),
  }
}

/** Finds an ingredient by any of its names, as products are found (products.ts). Reads all of them once. */
export function searchIn({ ingredients }: Pick<DrugData, 'ingredients'>) {
  const [byId, found] = [new Map(ingredients.map((i) => [i.id, i])), catalogueOf(ingredients.map((i) => ({
    id: i.id, tradeName: i.nameEn, nameTh: i.nameTh, genericName: null, otherNames: i.otherNames, strengthText: null, dosageForm: null, cannotSellBecause: [], stock: null, timesSold: null, units: [],
  })), { areOthersOwn: true })]
  /** nearBecause: empty when it is what was typed. Otherwise the screen has to say so, as it may be another drug. */
  return (typed: string, most?: number): { hits: { ingredient: IngredientInSet; nearBecause: Near[] }[]; isMore: boolean; searched: string; isTooLong: boolean } => {
    const { hits, ...rest } = found.search(typed, most)
    return { ...rest, hits: hits.map(({ product: { id: its }, nearBecause }) => ({ ingredient: byId.get(its)!, nearBecause })) }
  }
}
