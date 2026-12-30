import type { ProductToSell } from '@pharmaflow/rules'
import type { KeptBill } from '@/local/bill'
import type { LabelsHere } from '@/local/label-store'
import { isOfShop, type DrugLabel, type LabelLineField } from '@/local/label-words'
import { numbersIn } from '@/local/new-product'
import type { ProductInShop, SaleSet } from '@/local/sale-data'
import { isNoDrug } from './sale-words'

// Which text a label of a sold drug gets, and what it lacks (test/scenarios/LBL-01.md). Nothing here makes up a dose, or takes one from anywhere but the label itself.

export type Texts = Record<LabelLineField, string>
/** months: null: only the years are known. */
export type Age = { years: number; months: number | null }
/** What a label needs of a bill that was sold, or of a cart, which has no number yet. */
export interface ToLabel { content: Partial<Pick<KeptBill['content'], 'shop' | 'soldAt'>> & { no?: string | null; lines: readonly Pick<KeptBill['content']['lines'][number], 'product' | 'name' | 'unitName' | 'qty' | 'newProduct'>[] } }
/** product: as it is sold now. Undefined: it is not here, or has another name than in the bill, so nothing of it is said of what was sold. isOfLaw: the law says what has to be on it, or nobody knows. */
export interface SoldDrug { at: number; line: ToLabel['content']['lines'][number]; product: ProductInShop | undefined; isOfLaw: boolean }

/** Also what may be a drug. */
export const drugsIn = ({ content: { lines } }: ToLabel, { products }: Pick<SaleSet, 'products'>) => lines.flatMap((line, at): SoldDrug[] => {
  const its = products.find(({ id }) => id === numbersIn({ unit: 0, ...line }).product)
  if (its && isNoDrug(its.product as Partial<ProductToSell>)) return []
  const product = its?.tradeName === line.name ? its : undefined
  return [{ at, line, product, isOfLaw: product?.product.legalClass !== 'general' }]
})

export function textsOf(label: DrugLabel | undefined): Texts {
  const of = (field: LabelLineField) => (label?.lines ?? []).flatMap((line) => (line.field === field ? [line.text.trim()] : [])).join(' ')
  return { used_for: of('used_for'), dose: of('dose'), frequency: of('frequency'), meal: of('meal'), warning: of('warning') }
}

/** In months: below it nobody gets a label for adults. */
const childUntil = 12 * 12
/** maybe: somebody has to look. no: it is never offered. */
function fitOf(label: DrugLabel, { years, months }: Age): 'yes' | 'maybe' | 'no' {
  const { audience, minAgeMonths: from, maxAgeMonths: below } = label
  const [least, most] = [years * 12 + (months ?? 0), years * 12 + (months ?? 11)]
  const isChild = least < childUntil
  if (most < (from ?? 0) || least >= (below ?? Infinity)) return 'no'
  if (isChild ? audience === 'adult' : audience === 'child' && below === null) return 'no'
  if (least < (from ?? 0) || most >= (below ?? Infinity)) return 'maybe'
  if (!isChild || from !== null || below !== null) return 'yes'
  // It does not say for whom it is, so how much and how often may be that of an adult. What the shop wrote does not say why, also when it is for children.
  const { dose, frequency } = textsOf(label)
  return isOfShop(label) || (audience === 'any' && (dose || frequency)) ? 'maybe' : 'yes'
}

/** What may be chosen for somebody of this age. null: nobody knows it. undefined: what is typed is no age, so it may be that of a child: nothing is chosen for them, and what is only for some is not offered. auto: the usual one that a pharmacist chose for them, or else the only one that is for the product and for them. None while this device does not know what they chose: what is here may be for others. isLeftOut: there are others, for another age. */
export function choicesOf(here: LabelsHere | undefined, age: Age | null | undefined) {
  const { labels, toChoose, chosen: told = [] } = here?.is === 'known' ? here : { labels: [], toChoose: [] }
  const chosen = told ?? []
  const mayBeUsed = (label: DrugLabel) => (age === undefined ? !isForSome(label) : !age || fitOf(label, age) !== 'no')
  const isChosen = ({ code }: DrugLabel) => chosen.some((its) => its.code === code)
  const [exact, unsure] = [labels, toChoose].map((some) => [...some.filter(isChosen), ...some.filter((label) => !isChosen(label))].filter(mayBeUsed)) as [DrugLabel[], DrugLabel[]]
  // The age comes first. What was chosen for adults is not chosen for a child. While nobody knows the age only what was chosen for anybody counts, and a label that is only for some comes up only when there is no other. One that is only for a symptom is for a person to choose, and then so is any other.
  const whom = !age ? 'any' : age.years * 12 + (age.months ?? 0) < childUntil ? 'child' : 'adult'
  const mine = chosen.filter(({ code, audience }) => (audience === 'any' || audience === whom) && [...exact, ...unsure].some((label) => label.code === code))
  const usual = mine.filter(({ symptom }) => symptom === null)
  const its = usual.find(({ audience }) => audience === whom) ?? usual[0]
  const [only, ...others] = mine.length ? [...exact, ...unsure].filter(({ code }) => code === its?.code) : exact
  const isForThem = (label: DrugLabel) => (age ? fitOf(label, age) === 'yes' && (mine.length > 0 || !isChosen(label)) : !mine.length || !isForSome(label) || exact.length + unsure.length === 1)
  return { exact, unsure, auto: told && only && !others.length && age !== undefined && isForThem(only) ? only : undefined, isLeftOut: exact.length + unsure.length < labels.length + toChoose.length }
}
/** Whether the screen has to say that nobody knows the age: it is only for some, it has a dose, or there is one for children too. */
export const asksAge = (label: DrugLabel, here: LabelsHere) => isForSome(label) || label.hasDose || (here.is === 'known' && [...here.labels, ...here.toChoose].some(({ audience }) => audience === 'child'))
/** Whether it is only for some, so that the age matters. */
export const isForSome = ({ audience, minAgeMonths, maxAgeMonths }: DrugLabel) => audience !== 'any' || minAgeMonths !== null || maxAgeMonths !== null
