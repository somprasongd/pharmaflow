import type { ProductToSell } from '@pharmaflow/rules'
import type { CannotSell } from '@/api/api.gen.schemas'
import { codeOf, inOtherLayout } from '@/ui/scan'
import { compare, plainly, squeezed, strengthsIn, type Strengths } from './strength'

// Finds the products of this shop in memory, by name and by barcode, with or without a server (docs/design/02-flows-rules.md
// section 8). It knows no screen, storage or clock.

/** Null: not known. Also those that this shop does not sell, so that a scan can say why. */
export interface SaleProduct {
  id: number
  tradeName: string
  nameTh: string | null
  genericName: string | null
  otherNames: readonly string[]
  strengthText: string | null
  /** What tells whether it is a drug, or has in it what a drug has. */
  product?: Pick<ProductToSell, 'kind' | 'needsPharmacist' | 'namedLikeDrug' | 'hasIngredient'>
  /** Two products may differ in nothing else that is known. */
  dosageForm: string | null
  /** As the server says it. needs_update: it says something that this page does not know, so the program has to be renewed first. */
  cannotSellBecause: readonly (CannotSell | 'needs_update')[]
  /** In the base unit, on the day of the sale: whoever fills this in knows what day it is. */
  stock: { sellable: number; expired: number; keptApart: number } | null
  /** Only for the order. */
  timesSold: number | null
  units: readonly SaleUnit[]
}
export interface SaleUnit { id: number; name: string; factor: number; barcodes: readonly { barcode: string; isConfirmed: boolean }[] }

export interface Hit {
  product: SaleProduct
  /** Empty: it is what was typed. Otherwise it is only near, and the screen has to say so and why: it may be another drug. */
  nearBecause: Near[]
  stock: 'in' | 'out' | 'unknown'
  /** Null: not known. */
  hasExpired: boolean | null
  hasKeptApart: boolean | null
}
/** One letter of the name is another, the strength is another one, nobody can tell whether it is, or the keyboard was in the other language. */
export type Near = 'name' | 'strength_differs' | 'strength_unclear' | 'other_layout'
/** searched: what was typed, or what it is in the other layout of the keyboard when only that finds something. isTooLong: nothing was searched.
 *  stopped: this shop does not sell it now, so it is no hit. What is only near is here when there is no hit. Without them it would look as if the shop did not have it. */
export interface Found { hits: Hit[]; isMore: boolean; searched: string; isTooLong: boolean; stopped: Hit[] }

type Refusal = 'needs_update' | 'suspended' | 'not_in_shop' | 'barcode_not_confirmed'
/** because: why it cannot be added with this barcode. Empty: it can. What else the product lacks is for the gates of the sale. */
export interface Place { product: SaleProduct; unit: SaleUnit; because: Refusal[] }
export type Scanned =
  | { is: 'found'; place: Place }
  /** Somebody has to choose, also when only one of them can be sold. */
  | { is: 'choose'; places: Place[] }
  | { is: 'refused'; place: Place }
  | { is: 'unknown'; code: string }

/** Typing mistakes are only looked for in words of this many letters: in a short one another letter is another word. */
const longEnough = 6
/** As in the list of products. */
const longest = 100

/** The words of a name without its strengths and without the signs around them. */
const bareWords = (rest: string) => rest.split(' ').map((word) => word.replace(/^[,;+/()[\]-]+|[,;+/()[\]-]+$/g, '')).filter(Boolean)
const bareOf = (rest: string) => squeezed(bareWords(rest).join(' '))
/** The same for two names that differ only in capitals and spaces, and once more without the strength. */
export const nameKeys = (name: string) => [squeezed(plainly(name).trim()), bareOf(strengthsIn(plainly(name)).rest)].filter(Boolean)
/** As it is written, in small letters. */
const lettersOf = (text: string) => text.trim().toLowerCase().replace(/\s+/g, ' ')
/** begins: finds it where a word begins, which is after anything but a letter, a digit or a Thai mark. bare: all but the strengths. */
interface Typed { letters: string; typed: string; bare: string; words: { text: string; whole?: RegExp; begins: RegExp }[]; strengths: Strengths[] }
function read(typed: string): Typed {
  const plain = plainly(typed)
  const { strengths, rest } = strengthsIn(plain)
  // b1 is not b12, and another number is never a typing mistake.
  const words = [...new Set(bareWords(rest))].filter((word) => /[\p{L}\p{N}]/u.test(word)).map((text) => {
    const hasNumber = /\d/.test(text)
    const pattern = text.replace(/[$()*+.?[\\\]^{|}/]/g, String.raw`\$&`) + (hasNumber ? String.raw`(?!\d|[.,]\d)` : '')
    return { text, begins: new RegExp(String.raw`(?<![\p{L}\p{M}\p{N}])${pattern}`, 'u'), ...(hasNumber && { whole: new RegExp(pattern) }) }
  })
  return { letters: lettersOf(typed), typed: squeezed(plain.trim()), bare: bareOf(rest), words, strengths }
}

/** Whether text begins with word, but for one letter: another, one too many, one too few, or two in the wrong order. */
function beginsLike(text: string, word: string) {
  let i = 0
  while (i < word.length && text[i] === word[i]) i++
  const rest = word.slice(i + 1)
  return text.startsWith(rest, i) || text.startsWith(rest, i + 1) || text.startsWith(word.slice(i), i + 1)
    || (text[i] === word[i + 1] && text[i + 1] === word[i] && text.startsWith(word.slice(i + 2), i + 2))
}
const backwards = (text: string) => [...text].toReversed().join('')
/** Whether word is somewhere in text, but for one letter. One half of it is then there as it is, unless the two in the middle changed places. */
function isLike(text: string, word: string) {
  const half = word.length >> 1
  const [left, right] = [word.slice(0, half), word.slice(half)]
  if (text.includes(left.slice(0, -1) + right[0] + left.at(-1) + right.slice(1))) return true
  for (let at = text.indexOf(left); at >= 0; at = text.indexOf(left, at + 1)) if (beginsLike(text.slice(at + half, at + word.length + 1), right)) return true
  for (let at = text.indexOf(right); at >= 0; at = text.indexOf(right, at + 1)) if (beginsLike(backwards(text.slice(Math.max(0, at - half - 1), at)), backwards(left))) return true
  return false
}

interface Indexed { product: SaleProduct; isStopped: boolean; codes: Set<string>; name: string; text: string; /** The trade name, the Thai one and any other of its own, to the letter. */ full: string[]; /** The same in one way of writing. */ close: string[]; /** Each of these, as it is and with the strength. */ named: string[]; /** The same without their strengths. */ bare: string[]; /** Where a word may begin with what was typed. */ own: string; strength: Strengths[]; inNames: Strengths[][] }

/** Undefined: it is not what was typed. */
function matchOf({ text, named, strength, inNames }: Indexed, { typed, words, strengths }: Typed): Near[] | undefined {
  // Whoever typed all of a name wants that one, also when the strength beside it is written in another way: 0.9 % and 0.9 g/100 mL.
  if (named.includes(typed)) return []
  const near = new Set<Near>()
  for (const { text: word, whole } of words) {
    if (whole ? whole.test(text) : text.includes(word)) continue
    if (whole || word.length < longEnough || !isLike(text, word)) return undefined
    near.add('name')
  }
  const isNamed = words.some(({ text: word }) => word.length > 1)
  for (const each of strengths) {
    const verdict = compare(each, strength, inNames)
    if (verdict === 'same') continue
    if (!isNamed && verdict !== 'part') return undefined // with only a strength everything would be shown
    near.add(verdict === 'differs' ? 'strength_differs' : 'strength_unclear')
  }
  return [...near]
}

type Strength = NonNullable<Strengths['all']>[number]
const isEqual = (a: Strength, b: Strength) => (a.unit && b.unit ? a.sort === b.sort && a.size === b.size : a.value === b.value)
/** Whether the product has no strength but those that were typed. The size of the bottle does not count. 0.5 g in the name and 500 mg beside it are one. */
function isAll({ strength, inNames }: Indexed, typed: Strengths[]) {
  const own = [strength, ...inNames.slice(0, 2)].flat()
  const known = own.length ? own : inNames.flat()
  const [there, wanted] = [known, typed].map((each) => each.flatMap(({ all }) => all ?? [])) as [Strength[], Strength[]]
  return known.every(({ text, all }) => all ?? typed.some((each) => text && each.text === text))
    && there.every((each) => each.sort === 'volume' || there.some((other) => isEqual(each, other) && wanted.some((one) => isEqual(other, one))))
}

/** Whether the strength beside the name is what was typed and another one, such as 500/125 mg for 500. 500-125 mg may be that too. */
function hasMore({ strength }: Indexed, typed: Strengths[]) {
  const there = strength.flatMap(({ text, all }) => all ?? strengthsIn(text.replaceAll('-', '/')).strengths.flatMap((each) => each.all ?? []))
  const wanted = typed.flatMap(({ all }) => all ?? [])
  const isTyped = (each: Strength) => wanted.some((one) => isEqual(each, one))
  return there.some(isTyped) && there.some((each) => each.sort !== 'volume' && !isTyped(each))
}

/** From the strength that is the one of the name to another one. */
const verdicts = ['same', 'part', 'unclear', 'differs'] as const
/** 0: the trade name or the Thai one is what was typed, to the letter. Of more than one with that name the strength beside it decides, by less than 1. 1: it is, but for a space or a sign. 2: it is without its strength, and all of the strength is, if one was typed.
 *  3: the name is, but it has a strength that was not typed, or there is more in it. 4: every word begins one in the trade name or the strength. 5: it is anywhere else, such as in the name of the drug, which other brands and mixtures have too. */
function rankOf(product: Indexed, { letters, typed, bare, words, strengths }: Typed, nearBecause: Near[]) {
  const { full, close, named, own, strength, inNames } = product
  const [isWhole, isBare] = [named.includes(typed), !nearBecause.length && product.bare.includes(bare)]
  if (close.includes(typed) && !hasMore(product, strengths)) {
    const furthest = Math.max(0, ...strengths.map((each) => verdicts.indexOf(compare(each, strength, []))))
    return (full.includes(letters) ? 0 : 1) + furthest / verdicts.length
  }
  if (strengths.length ? isBare && isAll(product, strengths) : isWhole) return 2
  if (isWhole || (isBare && !strengths.length)) return 3
  if (nearBecause.length || !strengths.every((each) => compare(each, strength, inNames.slice(0, 1)) === 'same')) return 5
  return words.every(({ begins }) => begins.test(own)) ? 4 : 5
}

type Match = Indexed & { nearBecause: Near[]; rank: number }
const isSold = (each: Match) => !each.isStopped
function lookFor(products: Iterable<Indexed>, typed: Typed) {
  const all: Match[] = []
  for (const each of typed.words.length || typed.strengths.length ? products : []) {
    const nearBecause = matchOf(each, typed)
    if (nearBecause) all.push({ ...each, nearBecause, rank: rankOf(each, typed, nearBecause) })
  }
  return all
}
/** What the same keys give in the other language. A letter alone is in nearly every name, so that finds nothing. */
function lookInOther(products: Iterable<Indexed>, typed: string) {
  const searched = inOtherLayout(typed.trim())
  const other = searched && read(searched)
  if (!other || (other.words.length && other.words.every(({ text }) => text.length < 2))) return undefined
  return { searched, all: lookFor(products, other).map((each): Match => ({ ...each, nearBecause: ['other_layout', ...each.nearBecause] })) }
}

/** Null: not known, also when it is no number that a stock can have. */
const isSome = (count?: number) => (typeof count === 'number' && count >= 0 ? count > 0 : null)
export const stockOf = ({ stock }: SaleProduct) => ({ true: 'in', false: 'out', null: 'unknown' } as const)[`${isSome(stock?.sellable)}`]
const places = { in: 0, unknown: 1, out: 2 }
const hitOf = (product: SaleProduct, nearBecause: Near[]): Hit =>
  ({ product, nearBecause, stock: stockOf(product), hasExpired: isSome(product.stock?.expired), hasKeptApart: isSome(product.stock?.keptApart) })

const isStopped = (why: CannotSell | 'needs_update') => why === 'suspended' || why === 'not_in_shop'
/** The search still shows one that needs an update, or it would look as if the shop did not have it. */
export const isRefused = (why: CannotSell | 'needs_update') => why === 'needs_update' || isStopped(why)
/** Zeros in front make no other barcode, as in the database (catalog.gtin). */
export const keyOf = (code: string) => (/^(\d{8}|\d{12,14})$/.test(code) ? code.padStart(14, '0') : code.toUpperCase())

/** Reads every product once. After that change() takes only those that are new or not the same any more.
 *  areOthersOwn: the other names are names of the thing itself, as those of an ingredient are. Those of a product are what is in it. */
export function catalogueOf(products: Iterable<SaleProduct>, { areOthersOwn = false } = {}) {
  const indexed = new Map<number, Indexed>()
  const byCode = new Map<string, Place[]>()

  function remove(id: number) {
    // Not the numbers that the product has now: somebody may have changed the object since.
    for (const key of indexed.get(id)?.codes ?? []) {
      const left = byCode.get(key)?.filter((place) => place.product.id !== id)
      if (left?.length) byCode.set(key, left)
      else byCode.delete(key)
    }
    indexed.delete(id)
  }
  function add(product: SaleProduct) {
    remove(product.id)
    // Everything is read before anything is kept, so a product with wrong data leaves nothing behind.
    const written = [product.tradeName, product.nameTh ?? '', product.genericName ?? '', ...product.otherNames]
    const names = written.map(plainly)
    const [name = ''] = names
    const parts = names.map(strengthsIn)
    const ofItself = areOthersOwn ? names.length : 2
    const itsNames = names.slice(0, ofItself).map((each) => each.trim()).filter(Boolean)
    const strength = plainly(product.strengthText ?? '')
    const stopped = product.cannotSellBecause.filter(isRefused)
    const found = product.units.flatMap((unit) => [...new Set(unit.barcodes.map(({ barcode }) => keyOf(barcode)))].map((key): [string, Place] => {
      const isConfirmed = unit.barcodes.some((each) => each.isConfirmed && keyOf(each.barcode) === key)
      return [key, { product, unit, because: isConfirmed ? stopped : [...stopped, 'barcode_not_confirmed'] }]
    }))
    indexed.set(product.id, {
      product, name, isStopped: stopped.some(isStopped), codes: new Set(found.map(([key]) => key)), text: [...names, strength].join('\n'),
      full: written.slice(0, ofItself).map(lettersOf), close: itsNames.map(squeezed), named: itsNames.flatMap((each) => [squeezed(each), squeezed(`${each} ${strength}`.trim())]),
      bare: parts.slice(0, ofItself).map(({ rest }) => bareOf(rest)).filter(Boolean), own: `${name}\n${strength}`,
      strength: strengthsIn(strength).strengths, inNames: parts.map(({ strengths }) => strengths),
    })
    for (const [key, place] of found) byCode.set(key, [...(byCode.get(key) ?? []), place])
  }
  /** Gives back those whose data is wrong. They are not found any more, and all others are. */
  function change(changed: Iterable<SaleProduct>, gone: Iterable<number> = []) {
    for (const id of gone) remove(id)
    const wrong: SaleProduct[] = []
    for (const product of changed) try { add(product) } catch { wrong.push(product) }
    return wrong
  }

  /** What a barcode is on. Only the whole number counts. code: from readEntry. */
  function scan(code: string): Scanned {
    const [place, ...others] = byCode.get(keyOf(code)) ?? []
    if (!place) return { is: 'unknown', code }
    if (others.length) return { is: 'choose', places: [place, ...others] }
    return { is: place.because.length ? 'refused' : 'found', place }
  }

  function search(typed: string, most = 50): Found {
    if (typed.trim().length > longest) return { hits: [], isMore: false, searched: typed, isTooLong: true, stopped: [] }
    const onCode = byCode.get(keyOf(codeOf(typed).replace(/\s/g, '')))?.filter(({ because }) => !because.length)
    if (onCode?.length) return { hits: [...new Set(onCode.map(({ product }) => product))].slice(0, most).map((product) => hitOf(product, [])), isMore: false, searched: typed, isTooLong: false, stopped: [] }
    const asTyped = lookFor(indexed.values(), read(typed))
    const other = asTyped.some(isSold) ? undefined : lookInOther(indexed.values(), typed)
    const { all: found, searched } = other && (!asTyped.length || other.all.some(isSold)) ? other : { all: asTyped, searched: typed }
    found.sort((a, b) => a.nearBecause.length - b.nearBecause.length || a.rank - b.rank || places[stockOf(a.product)] - places[stockOf(b.product)]
      || (b.product.timesSold ?? -1) - (a.product.timesSold ?? -1) || (a.name < b.name ? -1 : a.name > b.name ? 1 : a.product.id - b.product.id))
    const all = found.filter(isSold)
    const stopped = found.filter((each) => each.isStopped && (!all.length || each.nearBecause.every((why) => why === 'other_layout'))).map(({ product, nearBecause }) => hitOf(product, nearBecause))
    return { hits: all.slice(0, most).map(({ product, nearBecause }) => hitOf(product, nearBecause)), isMore: all.length > most, searched, isTooLong: false, stopped }
  }

  /** wrong: those of the first ones whose data is wrong. */
  const wrong = change(products)
  return { change, scan, search, wrong }
}
export type Catalogue = ReturnType<typeof catalogueOf>
