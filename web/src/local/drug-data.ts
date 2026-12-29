import type { KnownCodes } from '@pharmaflow/rules'
import { ConditionInSetKind, IngredientsKnown, type AllergyTopic, type AllergyWarning, type ConditionInSet, type DrugData, type DrugSet, type IngredientInSet, type ProductDrugs, type WarnedIngredient } from '@/api/api.gen.schemas'
import { isWhole } from './cart'
import { catalogueOf, type Near } from './products'
import { fields, id, is, list, NotRight, orNull, text, yesOrNo } from './read'

// What a device checks drugs with: how it has to look, and how to look something up in it (test/scenarios/OFF-01.md, from S86 on).
// The server sends it in this form (GET /api/sale-set/drugs). What it means for a sale is for the gates (packages/rules).

/** version: another one when the data is. centralVersion: of the central data, for a bill to say what it was checked with. */
export interface Drugs extends DrugSet { data: DrugData }

const oneOf = <T extends string>(all: Record<string, T>) => is<T>((x) => Object.values<unknown>(all).includes(x))
const product = fields<ProductDrugs>({ id, ingredientsKnown: oneOf(IngredientsKnown), ingredientIds: list(id), area: orNull(text), isChecked: yesOrNo })
const ingredient = fields<IngredientInSet>({ id, mergedIds: list(id), nameEn: text, nameTh: orNull(text), otherNames: list(text), isGroup: yesOrNo, hasSources: yesOrNo })
const warning = fields<AllergyWarning>({
  code: text, drugsTh: text, severity: text, messageTh: text, adviceTh: text, isChecked: yesOrNo,
  warnsAgainst: list(fields<WarnedIngredient>({ ingredientId: id, areas: list(text), isNamedInSource: yesOrNo })),
})
const topic = fields<AllergyTopic>({ code: text, nameTh: text, warnings: list(warning), notCoveredIngredientIds: list(id) })
const condition = fields<ConditionInSet>({ code: text, nameTh: text, kind: oneOf(ConditionInSetKind) })
const data = fields<DrugData>({ products: list(product), ingredients: list(ingredient), allergyTopics: list(topic), knowsGroupMembers: yesOrNo, conditions: list(condition) })
const all = fields<DrugSet>({ shopId: id, deviceId: id, version: text, centralVersion: is((x) => isWhole(x, 0)), data: orNull(data) })

/** All of it is right, or none is taken. where: such as .data.products.3.area. data null: the device has this version. */
export function readDrugs(x: unknown): { its: DrugSet; where: null } | { its: null; where: string } {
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
function fits({ products, ingredients, allergyTopics, conditions }: DrugData) {
  once('products', products.map((p) => [p.id]), 'id')
  once('ingredients', ingredients.map((i) => [i.id, ...i.mergedIds]), 'id')
  once('allergyTopics', allergyTopics.map((t) => [t.code]), 'code')
  once('conditions', conditions.map((c) => [c.code]), 'code')
  const main = new Set(ingredients.map((i) => i.id))
  const areHere = (ids: readonly number[], where: string) => { if (!ids.every((each) => main.has(each))) throw new NotRight(`.data.${where}`) }
  for (const [i, { ingredientsKnown: known, ingredientIds: ids }] of products.entries()) {
    areHere(ids, `products.${i}.ingredientIds`)
    // Of none and of unknown there is nothing, and complete with nothing would look as if there were no drug in it.
    if (known !== 'partial' && (known === 'complete') !== ids.length > 0) throw new NotRight(`.data.products.${i}.ingredientIds`)
  }
  for (const [i, { warnings, notCoveredIngredientIds }] of allergyTopics.entries()) {
    areHere(notCoveredIngredientIds, `allergyTopics.${i}.notCoveredIngredientIds`)
    for (const [w, { warnsAgainst }] of warnings.entries()) for (const [a, { ingredientId }] of warnsAgainst.entries()) areHere([ingredientId], `allergyTopics.${i}.warnings.${w}.warnsAgainst.${a}.ingredientId`)
  }
}

/** What an answer may name and this device can look up. A gene is the result of a test and not a disease, so it is not in conditions. */
export const codesOf = ({ ingredients, allergyTopics, conditions }: DrugData): KnownCodes => ({
  ingredients: new Set(ingredients.flatMap((i) => [i.id, ...i.mergedIds])),
  groups: new Set(allergyTopics.map((t) => t.code)),
  conditions: new Set(conditions.filter((c) => c.kind === 'disease').map((c) => c.code)),
})

/** not_here: the set to sell with has it and this one does not, so nothing of it can be checked. */
export interface InProduct { known: IngredientsKnown | 'not_here'; ingredients: IngredientInSet[]; /** Null: not known. */ area: string | null; /** By a pharmacist. False: it still counts, and the screen has to say that nobody checked it (docs/adr/0038-saving-a-drug-is-enough-to-sell-it.md). */ isConfirmed: boolean }
/** no_warnings: there are none for this topic yet, against anything. no_sources: no document was read about it. other_area: the warnings are for other forms than this one. not_covered: a document says
 *  something that is not in the warnings yet. ingredientId null: about the product or the topic. */
export interface NotLooked { why: 'not_here' | 'no_topic' | 'no_warnings' | 'unknown' | 'partial' | 'no_sources' | 'area_unknown' | 'other_area' | 'not_covered'; ingredientId: number | null }
export interface OfTopic {
  /** none: it cannot be checked. part: not all of it was. Only with all, and without a warning, nothing was found in the data that there is. */
  checked: 'all' | 'part' | 'none'
  /** What is in the product, as in InProduct. Whether a warning is checked is in the warning. */
  isConfirmed: boolean
  /** Those that count for this product, also when not all is checked. */
  warnings: { warning: AllergyWarning; ingredientId: number }[]
  gaps: NotLooked[]
}

/** To look things up. It says what the data has, and nothing of what somebody may be given. */
export function lookIn({ products, ingredients, allergyTopics, knowsGroupMembers }: DrugData) {
  const byId = new Map(ingredients.flatMap((i) => [i.id, ...i.mergedIds].map((each) => [each, i] as const)))
  const [its, topics] = [new Map(products.map((p) => [p.id, p])), new Map(allergyTopics.map((t) => [t.code, t]))]

  return {
    /** False: for somebody who is allergic to an ingredient, nobody can tell whether another one crosses over. That cannot be checked. */
    knowsGroupMembers,
    /** Also by the number of one that was merged into it. */
    ingredient: (ingredientId: number) => byId.get(ingredientId) ?? null,

    inProduct(productId: number): InProduct {
      const p = its.get(productId)
      if (!p) return { known: 'not_here', ingredients: [], area: null, isConfirmed: false }
      return { known: p.ingredientsKnown, ingredients: p.ingredientIds.map((each) => byId.get(each)!), area: p.area, isConfirmed: p.isChecked }
    },

    /** What the warnings of an allergy topic say of a product. The topic is what somebody is allergic to: never one that was guessed from an ingredient. */
    ofTopic(code: string, productId: number): OfTopic {
      const [p, about] = [its.get(productId), topics.get(code)]
      const nothing = (why: NotLooked['why']): OfTopic => ({ checked: 'none', isConfirmed: p?.isChecked === true, warnings: [], gaps: [{ why, ingredientId: null }] })
      if (!p) return nothing('not_here')
      if (!about) return nothing('no_topic')
      if (!about.warnings.length) return nothing('no_warnings')
      if (p.ingredientsKnown === 'unknown') return nothing('unknown')
      const [warnings, gaps]: [OfTopic['warnings'], NotLooked[]] = [[], p.ingredientsKnown === 'partial' ? [{ why: 'partial', ingredientId: null }] : []]
      let isSome = false
      for (const { id: ingredientId, hasSources } of p.ingredientIds.map((each) => byId.get(each)!)) {
        const against = about.warnings.flatMap((w) => w.warnsAgainst.filter((a) => a.ingredientId === ingredientId).map(({ areas }) => ({ warning: w, areas })))
        const counting = against.filter(({ areas }) => p.area === null || areas.includes(p.area))
        warnings.push(...counting.map((w) => ({ warning: w.warning, ingredientId })))
        if (hasSources || counting.length) isSome = true
        if (!hasSources) gaps.push({ why: 'no_sources', ingredientId })
        if (against.length && p.area === null) gaps.push({ why: 'area_unknown', ingredientId })
        if (against.length && !counting.length) gaps.push({ why: 'other_area', ingredientId })
        if (about.notCoveredIngredientIds.includes(ingredientId)) gaps.push({ why: 'not_covered', ingredientId })
      }
      return { checked: !gaps.length ? 'all' : isSome ? 'part' : 'none', isConfirmed: p.isChecked, warnings, gaps }
    },
  }
}

/** Finds an ingredient by any of its names, as products are found (products.ts). Reads all of them once. */
export function searchIn({ ingredients }: DrugData) {
  const [byId, found] = [new Map(ingredients.map((i) => [i.id, i])), catalogueOf(ingredients.map((i) => ({
    id: i.id, tradeName: i.nameEn, nameTh: i.nameTh, genericName: null, otherNames: i.otherNames, strengthText: null, dosageForm: null, cannotSellBecause: [], stock: null, timesSold: null, units: [],
  })), { areOthersOwn: true })]
  /** nearBecause: empty when it is what was typed. Otherwise the screen has to say so, as it may be another drug. */
  return (typed: string, most?: number): { hits: { ingredient: IngredientInSet; nearBecause: Near[] }[]; isMore: boolean; searched: string; isTooLong: boolean } => {
    const { hits, ...rest } = found.search(typed, most)
    return { ...rest, hits: hits.map(({ product: { id: its }, nearBecause }) => ({ ingredient: byId.get(its)!, nearBecause })) }
  }
}
