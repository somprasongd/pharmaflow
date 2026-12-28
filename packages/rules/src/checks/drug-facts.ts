// What this device knows of what is in a product (docs/design/06-offline-printing.md section 2). Whoever sells gives it: lookIn of
// web/src/local/drug-data.ts. What it does not know never counts as nothing.
import { isObject } from '../price/line-price'

/** isGroup: such as insulin. Two of it are not the same drug twice. */
export interface Ingredient { id: number; nameEn: string; isGroup: boolean }
export interface DrugFacts {
  /** Also by the number of one that was merged into it. null: this device does not know it. */
  ingredient: (id: number) => Ingredient | null
  /** known: none and complete say all, and nothing else does. isConfirmed: by a pharmacist. */
  inProduct: (productId: number) => { known: string; ingredients: readonly Ingredient[]; isConfirmed: boolean }
  /** What the data say that somebody who is allergic to this should not get, of what is in the product. gaps: why not all of it was checked. */
  ofTopic: (code: string, productId: number) => { warnings: readonly { warning: { isChecked: boolean }; ingredientId: number }[]; gaps: readonly { why: string }[] }
}

/** Why not all that is in a product is known. */
export type NotKnown = 'no_data' | 'not_here' | 'unknown' | 'partial'
/** gap: null when all of it is known. */
export interface Contents { ingredients: readonly Ingredient[]; isConfirmed: boolean; gap: NotKnown | null }

/** null: this device has no data of drugs, or nothing that can be asked. */
export const readable = (x: unknown): DrugFacts | null => (isObject(x) && ['ingredient', 'inProduct', 'ofTopic'].every((ask) => typeof (x as Record<string, unknown>)[ask] === 'function') ? (x as DrugFacts) : null)

/** hasIngredient: as the set to sell with says it, which may be newer. */
export function contentsOf(drugs: DrugFacts | null, productId: number, hasIngredient: boolean | null): Contents {
  if (!drugs) return { ingredients: [], isConfirmed: false, gap: 'no_data' }
  const { known, ingredients, isConfirmed } = drugs.inProduct(productId)
  const isAll = known === 'none' ? hasIngredient !== true : known === 'complete' && ingredients.length > 0
  return { ingredients, isConfirmed, gap: isAll ? null : known === 'not_here' || known === 'partial' ? known : 'unknown' }
}

/** Those of the topic that nobody could check, but for what contentsOf says too. */
export const gapsOfTopic = (gaps: readonly { why: string }[]) => gaps.map(({ why }) => why).filter((why) => !['not_here', 'unknown', 'partial'].includes(why))
