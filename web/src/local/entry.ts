import { withDigits } from '@/ui/answers'
import { codeIn, codeOf, english, isNumber } from '@/ui/scan'

// What somebody typed or scanned in the field of the sale: how many, and of what.

export type Entry =
  /** code: for scan() of the products. */
  | { is: 'code'; quantity: number; code: string }
  /** words: for search(). Empty after 3* alone: the quantity is for what comes next. */
  | { is: 'words'; quantity: number; words: string }
  /** A * came after something that is no quantity, such as a barcode. Nobody knows how many, so nothing is added. */
  | { is: 'wrong_quantity'; typed: string }

/** What stands before a * that is there for a quantity, right or wrong. In "gauze 3*3" the * is a part of the name. */
const beforeStar = /^[\d.,+\-\s]*(?=\*)/

/** isScan: what stands there, or what comes after the *, came from a scanner. */
export function readEntry(typed: string, isScan = false): Entry {
  // The * of a Thai keyboard is ๕, and the digits before it are letters, or digits when they came of the keys at the side.
  const [, keys = '', after = ''] = /^([^\s*๕]+)๕(.*)$/s.exec(typed.trim()) ?? []
  const number = [english(keys), keys].find((each) => /^[\d.,+-]*\d[\d.,+-]*$/.test(each))
  const text = number ? `${number}*${after}` : typed.trim()
  const before = beforeStar.exec(withDigits(text))?.[0]
  const rest = before === undefined ? text : text.slice(before.length + 1).trim()
  // Four digits at most: a barcode has eight or more, and what a scanner sent only half of has too many too.
  if (before !== undefined && (!/^[1-9]\d{0,3}$/.test(before.trim()) || beforeStar.test(withDigits(rest)))) return { is: 'wrong_quantity', typed }
  // Another ๕ before a code may be a *, or a 5. Nobody can tell how many that is.
  const last = rest.slice(rest.lastIndexOf('๕') + 1)
  if (last !== rest && (isScan ? codeIn(last) : isNumber(codeOf(last)))) return { is: 'wrong_quantity', typed }
  const quantity = before === undefined ? 1 : Number(before)
  const scanned = isScan ? codeIn(rest) : undefined
  const code = scanned ?? codeOf(rest, isScan)
  return scanned || isNumber(code) ? { is: 'code', quantity, code: code.replace(/[\s()]/g, '') } : { is: 'words', quantity, words: rest }
}
