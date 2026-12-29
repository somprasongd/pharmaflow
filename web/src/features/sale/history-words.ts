import { takesWarfarin, topics, type Answers, type KnownCodes, type SaleBill, type SaleFacts, type Topic } from '@pharmaflow/rules'
import type { Cart } from '@/local/cart'
import { searchIn, type Drugs } from '@/local/drug-data'
import type { SaleProduct } from '@/local/products'
import { english, isNumber } from '@/ui/scan'
import { topicsAsked } from './gate-words'
import { isNoDrug, nameInSale, nearWords } from './sale-words'
import type { Sale } from './use-sale'

// What the dialog that asks the history finds and says (test/scenarios/POS-05.md, from S12 on). Answers are about health: never in a log or a trouble.

export type Part = { ingredientId: number } | { group: string } | { code: string } | { text: string }
export const listTopics = ['allergies', 'conditions', 'medicines'] as const satisfies readonly Topic[]
export type ListTopic = (typeof listTopics)[number]
export const isList = (topic: Topic): topic is ListTopic => listTopics.some((each) => each === topic)

export const partsOf = (answers: Answers, topic: ListTopic): readonly Part[] => { const its = answers[topic]; return its.is === 'yes' ? its.these : [] }
export const isSamePart = (a: Part, b: Part) => JSON.stringify(a) === JSON.stringify(b)
export const withParts = (all: readonly Part[], more: readonly Part[]) => [...all, ...more.filter((part) => !all.some((each) => isSamePart(each, part)))]

/** Whether this device can look it up, as in gapsOf of the rules. That does not say that anything was checked. */
export function isMatched(part: Part, codes: KnownCodes | null | undefined) {
  if (!codes || 'text' in part) return false
  return 'code' in part ? codes.conditions.has(part.code) : 'group' in part ? codes.groups.has(part.group) : codes.ingredients.has(part.ingredientId)
}

/** Not every scanner is faster than a person or ends with Enter (use-scans.ts). Its digits may follow what stood there, and on a Thai keyboard they are letters. */
export const hasCode = (typed: string) => [typed, english(typed)].some((text) => isNumber(text) || /\d{8,}/.test(text))
export const codeWords = 'มีเลขเหมือน Barcode จึงไม่ใช้ และยังไม่ได้ใส่สินค้าในบิล'

export const isAnyAsked = ({ answers }: Pick<Cart, 'answers'>) => !!answers.warfarin || topics.some((topic) => answers[topic].is !== 'not_asked')
export const isOfSomebody = (cart: Cart) => isAnyAsked(cart) || !!cart.receiver || !!cart.buyer || !!cart.isForAnother

/** For the page to sell on, which others see too: how much was asked, and never what was answered. null: nothing to say. */
export function summaryOf(cart: Cart, codes: KnownCodes | null | undefined, hasDrug: boolean): string | null {
  const { answers, areAnswersCleared, lines } = cart
  const those = (is: string) => topics.filter((topic) => answers[topic].is === is)
  const [left, unknown] = [those('not_asked'), those('unknown').length]
  if (areAnswersCleared && !isAnyAsked(cart)) return 'คำตอบเดิมถูกล้างแล้ว ให้ซักประวัติใหม่'
  if (!isAnyAsked(cart)) return !lines.length && isOfSomebody(cart) ? 'ใส่เรื่องผู้รับยาไว้ก่อนเลือกสินค้า ยังไม่ได้ซักประวัติเรื่องใด' : hasDrug || isOfSomebody(cart) ? 'ยังไม่ได้ซักประวัติเรื่องใด' : null
  const unmatched = listTopics.flatMap((topic) => partsOf(answers, topic)).filter((part) => !isMatched(part, codes)).length
  return [
    !lines.length && 'ถามไว้ก่อนเลือกสินค้า', `ถามแล้ว ${topics.length - left.length} จาก ${topics.length} เรื่อง`, left.length && `ยังไม่ได้ถาม ${left.map((topic) => topicsAsked[topic]).join(', ')}`,
    unknown && `ไม่ทราบ ${unknown} เรื่อง`, unmatched && `จับคู่ไม่ได้ ${unmatched} รายการ`,
  ].filter(Boolean).join(' · ')
}

/** One row of what was found. isNear: it is not what was typed, so nobody gets it without going there. */
export interface Option { key: string; title: string; about: string; isNear: boolean; adds: readonly Part[] }
const most = 8
const plain = (text: string) => text.toLowerCase().replace(/\s/g, '')
const one = <T>(all: readonly T[]) => (all.length === 1 ? all[0] : undefined)
const keyOf = (adds: readonly Part[]) => adds.map((part) => JSON.stringify(part)).toSorted().join()
const namesOfDrug = ({ nameEn, nameTh, otherNames }: { nameEn: string; nameTh: string | null; otherNames: readonly string[] }) => [nameEn, nameTh ?? nameEn, ...otherNames]
/** One topic may name more than one. The data has the English word only in the code, such as allergy_penicillin. Whole names: a short one is in many words. */
const namesOfTopic = ({ code, nameTh }: { code: string; nameTh: string }) => [nameTh, ...nameTh.replace(/^แพ้/, '').split('หรือ'), ...code.split('_').slice(1)]
/** Whether it is the whole name, or the first whole words of it as a brand without its strength is. Spaces make no other name. */
function isNamed(typed: string, names: readonly (string | null)[]) {
  const letters = [...plain(typed.normalize('NFKC'))].map((each) => each.replace(/[\\^$.*+?()[\]{}|/]/, String.raw`\$&`))
  const begins = new RegExp(`^${letters.join('\\s*')}(?![\\p{L}\\p{M}\\p{N}])`, 'u')
  return names.some((name) => name && begins.test(name.normalize('NFKC').toLowerCase().trim()))
}

/** Finds in what this device has, also without a server. data null: only in words. */
export function finderOf(data: Drugs['data'] | null) {
  const inDrugs = data && searchIn(data)
  const ingredients = new Map(data?.ingredients.flatMap((i) => [i.id, ...i.mergedIds].map((id) => [id, i] as const)))
  const nameOfIngredient = (id: number) => { const its = ingredients.get(id); return its ? [its.nameEn, its.nameTh].filter(Boolean).join(' · ') : `ตัวยาเลข ${id}` }
  // The result of a test is no disease (codesOf in drug-data.ts).
  const conditions = data?.conditions.filter(({ kind }) => kind === 'disease') ?? []

  function nameOf(part: Part) {
    if ('text' in part) return part.text
    if ('ingredientId' in part) return nameOfIngredient(part.ingredientId)
    return 'code' in part ? (conditions.find(({ code }) => code === part.code)?.nameTh ?? part.code) : `หัวข้อ ${data?.allergyTopics.find(({ code }) => code === part.group)?.nameTh ?? part.group}`
  }

  /** What is in a product. Its own name goes with it unless all of that is known, so that it is never taken for checked. */
  function ofProduct(product: SaleProduct, isNear: boolean, near: string, { drugs }: Sale['around']): Option[] {
    const its = drugs?.inProduct(product.id)
    const ids = its?.ingredients.map(({ id }) => id) ?? []
    // The two sets come apart, and either may be older: contentsOf in the rules.
    const isAgreed = product.product?.hasIngredient === (its?.known !== 'none')
    if ((its?.known === 'none' && isAgreed) || (!ids.length && product.product && isNoDrug(product.product))) return []
    const isAll = isAgreed && its?.known === 'complete' && ids.length > 0
    const names = ids.map(nameOfIngredient).join(', ')
    const about = [isAll ? `สินค้า มีตัวยา ${names}` : ids.length ? `สินค้า ทราบตัวยาไม่ครบ มี ${names} และจะใส่ชื่อสินค้าไว้ด้วย` : 'สินค้า ไม่ทราบตัวยา จะใส่เป็นชื่อสินค้า', ids.length && !its?.isConfirmed && 'ตัวยายังไม่ตรวจ', near]
    return [{ key: `p${product.id}`, title: nameInSale(product), about: about.filter(Boolean).join(' · '), isNear, adds: [...ids.map((ingredientId) => ({ ingredientId })), ...(isAll ? [] : [{ text: nameInSale(product) }])] }]
  }

  /** Those that are what was typed come first, and the words as they are last. With nothing typed: the short lists. first: what Enter takes of an allergy, null when
   *  somebody has to choose. One drug warns of less than another, or than its group, so nothing is guessed (test/scenarios/POS-07.md, S37). */
  function find(topic: ListTopic, typed: string, { catalogue, around }: Pick<Sale, 'catalogue' | 'around'>): { options: Option[]; isMore: boolean; first?: string | null } {
    if (hasCode(typed)) return { options: [], isMore: false }
    const isAllergy = topic === 'allergies'
    const isTyped = (names: readonly string[]) => names.some((name) => plain(name) === plain(typed))
    const list = topic === 'conditions' ? conditions : isAllergy ? (data?.allergyTopics ?? []) : []
    const these = list.filter((its) => plain(its.nameTh).includes(plain(typed)) || (isAllergy && isTyped(namesOfTopic(its))))
    const listed = these.map(({ code, nameTh }): Option => ({ key: code, title: nameTh, about: isAllergy ? 'หัวข้อแพ้ยา' : '', isNear: false, adds: [isAllergy ? { group: code } : { code }] }))
    if (!typed) return { options: listed, isMore: false }
    function look(upTo: number) {
      const [drugs, products] = topic === 'conditions' ? [] : [inDrugs?.(typed, upTo), catalogue.search(typed, upTo)]
      return { isMore: !!drugs?.isMore || !!products?.isMore, named: [
        ...(drugs?.hits ?? []).map(({ ingredient: { id }, nearBecause }): Option => ({ key: `i${id}`, title: nameOfIngredient(id), about: ['ตัวยา', nearBecause.length && nearWords({ nearBecause })].filter(Boolean).join(' · '), isNear: nearBecause.length > 0, adds: [{ ingredientId: id }] })),
        ...[...(products?.hits ?? []), ...(products?.stopped.slice(0, upTo) ?? [])].flatMap(({ product, nearBecause }) => ofProduct(product, nearBecause.length > 0, nearBecause.length ? nearWords({ nearBecause }) : '', around)),
      ] }
    }
    const { named, isMore } = look(most)
    const all = [...listed, ...named].toSorted((a, b) => Number(a.isNear) - Number(b.isNear))
    const options = [...all, { key: 'text', title: `ใส่ตามที่พิมพ์: ${typed}`, about: unmatchedWords(topic), isNear: false, adds: [{ text: typed }] }]
    if (!isAllergy) return { options, isMore }
    const whole = [...(data?.ingredients ?? []).filter((i) => isTyped(namesOfDrug(i))).map(({ id }) => ({ ingredientId: id })), ...these.filter((its) => isTyped(namesOfTopic(its))).map(({ code }) => ({ group: code }))]
    const setsIn = (rows: readonly Option[]) => [...new Map(rows.filter(({ isNear }) => !isNear).map(({ adds }) => [keyOf(adds), adds])).values()]
    // Only the first ones are shown, and what is not may be another drug.
    const only = (sets = setsIn(named)) => one(sets.length === 1 ? setsIn(look(Infinity).named) : sets)
    const taken = whole.length ? whole : these.length ? one(listed)?.adds : (only() ?? (all.length ? undefined : [{ text: typed }]))
    if (!taken) return { options, isMore, first: null }
    const names = taken.flatMap((part) => ('ingredientId' in part && ingredients.has(part.ingredientId) ? namesOfDrug(ingredients.get(part.ingredientId)!) : [])).map(plain)
    const adds = withParts(taken, (data?.allergyTopics ?? []).filter((its) => namesOfTopic(its).some((name) => names.includes(plain(name)))).map(({ code }) => ({ group: code })))
    const same = options.find((option) => keyOf(option.adds) === keyOf(adds))
    return same ? { options, isMore, first: same.key } : { options: [{ key: 'all', title: adds.map(nameOf).join(' และ '), about: 'ใส่ทุกอย่างนี้พร้อมกัน', isNear: false, adds }, ...options], isMore, first: 'all' }
  }
  /** Whether somebody has to choose, as something with warfarin has this name. The rules know its own name in words. It looks itself, whatever the screen shows by then. */
  function mayBeWarfarin(typed: string, { catalogue, around: { drugs } }: Pick<Sale, 'catalogue' | 'around'>) {
    const isWarfarin = (these: readonly Part[]) => takesWarfarin({ answers: { medicines: { is: 'yes', these } } } as unknown as SaleBill, { drugs } as SaleFacts) === 'yes'
    const { hits, stopped } = catalogue.search(typed, Infinity)
    return !isWarfarin([{ text: typed }]) && (
      [...hits, ...stopped].some(({ product: p }) => isNamed(typed, [nameInSale(p), p.tradeName, p.nameTh]) && isWarfarin(drugs?.inProduct(p.id).ingredients.map(({ id }) => ({ ingredientId: id })) ?? []))
      || !!inDrugs?.(typed, Infinity).hits.some(({ ingredient: i }) => isNamed(typed, [i.nameEn, i.nameTh, ...i.otherNames]) && isWarfarin([{ ingredientId: i.id }]))
    )
  }
  return { nameOf, find, mayBeWarfarin }
}
export type Finder = ReturnType<typeof finderOf>
export const unmatchedWords = (topic: ListTopic) => `จับคู่กับ${topic === 'conditions' ? 'รายการโรค' : 'ตัวยา'}ไม่ได้ เครื่องจะเตือนแต่ตรวจให้ไม่ได้`
