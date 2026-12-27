import type { CannotSell } from '@/api/api.gen.schemas'
import { withDigits } from '@/ui/answers'
import { codeOf, inOtherLayout } from '@/ui/scan'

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
  /** As the server says it. */
  cannotSellBecause: readonly CannotSell[]
  /** In the base unit, on the day of the sale: whoever fills this in knows what day it is. */
  stock: { sellable: number; expired: number; keptApart: number } | null
  /** Only for the order. */
  timesSold: number | null
  units: readonly SaleUnit[]
}
export interface SaleUnit { id: number; name: string; factor: number; barcodes: readonly { barcode: string; isConfirmed: boolean }[] }

export interface Hit {
  product: SaleProduct
  /** The name is only like what was typed, or nobody can compare the strengths. The screen has to say so: it may be another drug. */
  isNear: boolean
  stock: 'in' | 'out' | 'unknown'
  /** Null: not known. */
  hasExpired: boolean | null
  hasKeptApart: boolean | null
}
/** searched: what was typed, or what it is in the other layout of the keyboard when only that finds something. */
export interface Found { hits: Hit[]; isMore: boolean; searched: string }

type Refusal = 'suspended' | 'not_in_shop' | 'barcode_not_confirmed'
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
const units: Record<string, string> = { มก: 'mg', มิลลิกรัม: 'mg', มคก: 'mcg', ไมโครกรัม: 'mcg', ug: 'mcg', ก: 'g', กรัม: 'g', gm: 'g', มล: 'ml', มิลลิลิตร: 'ml', ซีซี: 'ml', cc: 'ml' }
const numberAndUnit = /(\d)\s*(มก|มิลลิกรัม|มคก|ไมโครกรัม|ug|กรัม|ก|gm|มล|มิลลิลิตร|ซีซี|cc|mg|mcg|g|ml|l|iu|%)(?![a-z\u0e00-\u0e7f])\.?/g

/** Text in one way of writing, so that what looks the same is the same. */
const plainly = (text: string) => withDigits(text.normalize('NFC')).toLowerCase()
  .replace(/[\u200b-\u200d\ufeff]/g, '').replace(/[µμ]/g, 'u').replace(/\s+/g, ' ')
  // Thai marks have no order on the screen, but one in the text: the vowel, then the tone, and ำ after both.
  .replace(/เเ/g, 'แ').replace(/\u0e33/g, '\u0e4d\u0e32').replace(/\u0e32([\u0e48-\u0e4b])/g, '$1\u0e32')
  .replace(/[\u0e31\u0e34-\u0e3a\u0e47-\u0e4e]{2,}/g, (marks) => [...marks].toSorted().join(''))
  // 1,000 mg is 1000mg, and 1,5 stays.
  .replace(/(?<=\d),(?=\d{3}(?!\d))/g, '').replace(numberAndUnit, (_, digit: string, unit: string) => digit + (units[unit] ?? unit))

interface Word {
  text: string
  /** Of a word with a number: 5 is not in 25, 500 or 1.5. */
  whole?: RegExp
  /** The unit of a strength, and '' for a number alone. */
  unit?: string
}
function wordsOf(typed: string): Word[] {
  // para500 is two words, and b12 is one.
  const all = plainly(typed).replace(/([a-z]{3,}|[\u0e00-\u0e7f]{2,})(?=\d)/g, '$1 ').split(' ').map((word) => word.replace(/^[,;+/()[\]-]+|[,;+/()[\]-]+$/g, ''))
  return [...new Set(all)].filter((word) => /[\p{L}\p{N}]/u.test(word)).map((text) => {
    if (!/\d/.test(text)) return { text }
    const whole = new RegExp(`${/^\d/.test(text) ? String.raw`(?<!\d|\d[.,]|(?<![a-z\u0e00-\u0e7f])\.)` : ''}${text.replace(/[$()*+.?[\\\]^{|}/-]/g, String.raw`\$&`)}${/\d$/.test(text) ? String.raw`(?!\d|[.,]\d)` : ''}`)
    return { text, whole, unit: /^[\d.,]+([a-z%]*)/.exec(text)?.[1] }
  })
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

interface Indexed { product: SaleProduct; name: string; text: string; strength: string }

/** 1/2 mg is not 2 mg, and 5/160 mg is two strengths. */
const fraction = /(?<!\d)[1-9]\/([2-9]|10)(?!\d)/

/** Undefined: it is not what was typed. */
function matchOf({ text, strength }: Indexed, words: Word[]): 'same' | 'near' | undefined {
  let isNamed = false
  let isNear = false
  for (const { text: word, whole, unit } of words) {
    if (unit !== undefined && fraction.test(strength) && strength !== word) isNear = true
    else if (whole ? whole.test(text) : text.includes(word)) isNamed ||= unit === undefined
    else if (unit !== undefined) {
      // Another strength is another drug. Without one, or in other units, nobody can tell.
      if (unit ? [...strength.matchAll(/\d([a-z%]+)/g)].some(([, its]) => its === unit) : /\d/.test(strength)) return undefined
      isNear = true
    } else if (!whole && word.length >= longEnough && isLike(text, word)) isNamed = isNear = true
    else return undefined
  }
  if (!isNear) return 'same'
  return isNamed ? 'near' : undefined // with only a strength everything would be shown
}

const isStopped = (why: CannotSell) => why === 'suspended' || why === 'not_in_shop'
function lookFor(products: Iterable<Indexed>, searched: string) {
  const words = wordsOf(searched)
  const all: (Indexed & { isNear: boolean })[] = []
  for (const each of words.length ? products : []) {
    const match = each.product.cannotSellBecause.some(isStopped) ? undefined : matchOf(each, words)
    if (match) all.push({ ...each, isNear: match === 'near' })
  }
  return { searched, all, isExact: all.some(({ isNear }) => !isNear) }
}

const stockOf = ({ stock }: SaleProduct) => (!stock ? 'unknown' : stock.sellable > 0 ? 'in' : 'out')
const places = { in: 0, unknown: 1, out: 2 }
const hitOf = (product: SaleProduct, isNear: boolean): Hit =>
  ({ product, isNear, stock: stockOf(product), hasExpired: product.stock && product.stock.expired > 0, hasKeptApart: product.stock && product.stock.keptApart > 0 })

/** Zeros in front make no other barcode, as in the database (catalog.gtin). */
const keyOf = (code: string) => (/^(\d{8}|\d{12,14})$/.test(code) ? code.padStart(14, '0') : code.toUpperCase())

/** Reads every product once. After that change() takes only those that are new or not the same any more. */
export function catalogueOf(products: Iterable<SaleProduct>) {
  const indexed = new Map<number, Indexed>()
  const byCode = new Map<string, Place[]>()

  function remove(id: number) {
    for (const { barcodes } of indexed.get(id)?.product.units ?? []) for (const { barcode } of barcodes) {
      const left = byCode.get(keyOf(barcode))?.filter((place) => place.product.id !== id)
      if (left?.length) byCode.set(keyOf(barcode), left)
      else byCode.delete(keyOf(barcode))
    }
    indexed.delete(id)
  }
  function add(product: SaleProduct) {
    remove(product.id)
    const [name, strength] = [plainly(product.tradeName), plainly(product.strengthText ?? '')]
    indexed.set(product.id, { product, name, strength, text: [name, ...[product.nameTh, product.genericName, ...product.otherNames].map((each) => plainly(each ?? '')), strength].join('\n') })
    for (const unit of product.units) for (const key of new Set(unit.barcodes.map(({ barcode }) => keyOf(barcode)))) {
      const because: Refusal[] = product.cannotSellBecause.filter(isStopped)
      if (!unit.barcodes.some(({ barcode, isConfirmed }) => isConfirmed && keyOf(barcode) === key)) because.push('barcode_not_confirmed')
      byCode.set(key, [...(byCode.get(key) ?? []), { product, unit, because }])
    }
  }
  function change(changed: Iterable<SaleProduct>, gone: Iterable<number> = []) {
    for (const id of gone) remove(id)
    for (const product of changed) add(product)
  }

  /** What a barcode is on. Only the whole number counts. code: from readEntry. */
  function scan(code: string): Scanned {
    const [place, ...others] = byCode.get(keyOf(code)) ?? []
    if (!place) return { is: 'unknown', code }
    if (others.length) return { is: 'choose', places: [place, ...others] }
    return { is: place.because.length ? 'refused' : 'found', place }
  }

  function search(typed: string, most = 50): Found {
    const onCode = byCode.get(keyOf(codeOf(typed).replace(/\s/g, '')))?.filter(({ because }) => !because.length)
    if (onCode?.length) return { hits: [...new Set(onCode.map(({ product }) => product))].slice(0, most).map((product) => hitOf(product, false)), isMore: false, searched: typed }
    const asTyped = lookFor(indexed.values(), typed)
    const other = asTyped.isExact ? undefined : inOtherLayout(typed.trim())
    const inOther = other && other.length > 1 ? lookFor(indexed.values(), other) : undefined
    const { all, searched } = inOther?.isExact || (inOther && !asTyped.all.length && inOther.all.length) ? inOther : asTyped
    all.sort((a, b) => Number(a.isNear) - Number(b.isNear) || places[stockOf(a.product)] - places[stockOf(b.product)]
      || (b.product.timesSold ?? -1) - (a.product.timesSold ?? -1) || (a.name < b.name ? -1 : a.name > b.name ? 1 : a.product.id - b.product.id))
    return { hits: all.slice(0, most).map(({ product, isNear }) => hitOf(product, isNear)), isMore: all.length > most, searched }
  }

  change(products)
  return { change, scan, search }
}
export type Catalogue = ReturnType<typeof catalogueOf>
