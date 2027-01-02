import { useRef, useState, type KeyboardEvent as KeyPressed } from 'react'
import { flushSync } from 'react-dom'
import { isLikeBarcode } from './answers'
import { quickestPerson } from './dialog'
import { usePaused } from './use-paused'

// A scanner presses the keys of an English keyboard. When the computer is set to Thai, other letters come of the same keys.

// Thai Kedmanee as Windows has it (kbdth0.dll, th-t-k0-windows in CLDR 38) and macOS (Thai.keylayout, th-t-k0-osx). They only
// differ in - and _: Windows has them on 3 and `, macOS the other way round. No barcode has a `, so both are a 3 here.
const layouts: [english: string, thai: string][] = [
  ['1234567890-=', 'ๅ/-ภถุึคตจขช'], ['3', '_'], ['qwertyuiop[]\\', 'ๆไำพะัีรนยบลฃ'], ["asdfghjkl;'", 'ฟหกดเ้่าสวง'], ['zxcvbnm,./', 'ผปแอิืทมใฝ'],
  // With Shift.
  ['!@#$%^&*()_+', '+๑๒๓๔ู฿๕๖๗๘๙'], ['QWERTYUIOP{}|', '๐"ฎฑธํ๊ณฯญฐ,ฅ'], ['ASDFGHJKL:"', 'ฤฆฏโฌ็๋ษศซ.'], ['ZXCVBNM<>?', '()ฉฮฺ์?ฒฬฦ'],
]
const keyOf = new Map(layouts.flatMap(([english, thai]) => [...thai].map((letter, i) => [letter, english[i] ?? ''] as const)))
const thaiOf = new Map(layouts.flatMap(([english, thai]) => [...english].map((key, i) => [key, thai[i] ?? ''] as const)))

/** The last digit of a barcode says whether the others are right. */
const isChecked = (code: string) => [...code].toReversed().reduce((sum, digit, i) => sum + Number(digit) * (i % 2 ? 3 : 1), 0) % 10 === 0

/** The keys that were pressed. A space for what no key gives. */
export const english = (text: string) => [...text].map((letter) => keyOf.get(letter) ?? ' ').join('')

/**
 * What somebody meant who typed words with the keyboard in the other language, or undefined when no letters say in which it
 * was. Numbers stay: they came of the number keys at the side.
 */
export function inOtherLayout(typed: string) {
  const isThai = /[\u0e00-\u0e7f]/.test(typed)
  if (isThai === /[a-z]/i.test(typed)) return undefined
  return typed.replace(/\S+/g, (word) => (/^[\d.,]+$/.test(word) ? word : [...word].map((letter) => (isThai ? keyOf : thaiOf).get(letter) ?? letter).join('')))
}

/** A code that is not all digits. In small letters it may be a word. */
export const isLetterCode = (code: string) => /^(?=.*[A-Z])(?=.*\d)[A-Z\d][A-Z\d./_-]{4,}[A-Z\d]$/.test(code)

/** What a slow scanner may have sent. Somebody may type such a number of a prescription too, so it is only to be looked at. */
export const isLikeCode = (run: string) => [run, english(run)].some((its) => /\d{8,}/.test(its) || isLetterCode(its))

/** All digits, also in groups or with brackets. A short one may be a name. */
export const isNumber = (typed: string) => /^\d{6,}$/.test(typed.replace(/[\s()]/g, ''))

/**
 * What the scanner read, when what stands there came of a Thai keyboard and is surely a code. Otherwise what stands there: it
 * may be a word. isScan: it came faster than a person types, or the field takes nothing but codes.
 */
export function codeOf(typed: string, isScan = false) {
  const text = typed.trim()
  const code = english(text)
  const isSure = isScan ? /^\d{6,}$/.test(code) || isLetterCode(code) : isLikeBarcode(code) && !code.includes(' ') && isChecked(code)
  return isSure ? code : text
}

/**
 * The code in keys that came as fast as from a scanner, or undefined when there is none. A scanner may be set to send a few
 * signs before the digits, such as # or ]E0. With a letter in them the last digit has to be right: it may be another code.
 */
export function codeIn(keys: string) {
  const text = keys.replace(/\s/g, '')
  const read = /[\u0e00-\u0e7f]/.test(text) ? english(text) : codeOf(text, true)
  const [, mark = '', digits = ''] = /^(\][A-Z]\d|\D{0,3})(\d+)$/i.exec(read) ?? []
  if (isLikeBarcode(digits) && (!/[A-Z]/i.test(mark) || isChecked(digits))) return digits
  return isLetterCode(read) ? read : undefined
}

export type Keys = { text: string; at: number }
export const noKeys: Keys = { text: '', at: -Infinity }
/** The keys that came so fast after each other that no person typed them, with this one. within: for a slower scanner. */
export function keysWith(last: Keys, { key, timeStamp: at, ctrlKey, metaKey, altKey }: KeyboardEvent, within = quickestPerson): Keys {
  if (key === 'Shift') return last // it belongs to the capital letter after it
  if (key.length > 1 || ctrlKey || metaKey || altKey) return { text: '', at }
  return { text: (at - last.at < within ? last.text : '') + key, at }
}

/**
 * For a field to scan in, and to search in by typing. After an Enter the next scan takes the place of what stands there.
 * onEnter: true when it took the code, and the field is empty again. isWords: nobody should scan in it. isCode: q came from a
 * scanner or is a number, so it is nothing that somebody would call a product.
 */
export function useScanField({ onEnter, isWords, start = '' }: { onEnter?: (code: string) => boolean; isWords?: boolean; start?: string } = {}) {
  const [typed, setTyped] = useState(start)
  const [scanned, setScanned] = useState('')
  const keys = useRef(noKeys)
  const paused = usePaused(typed)
  const read = (text: string) => (isWords ? text.trim() : codeOf(text))
  const q = read(paused)
  // Not every scanner ends with Enter.
  if (q !== paused && paused === typed.trim()) setTyped(q)

  function change(text: string) {
    setTyped(text)
    setScanned(keys.current.text.trim().length >= 6 ? text : '')
  }
  function onKeyDown({ nativeEvent: event, currentTarget: input }: Pick<KeyPressed<HTMLInputElement>, 'nativeEvent' | 'currentTarget'>) {
    const last = keys.current
    keys.current = keysWith(last, event)
    if (event.key !== 'Enter') return
    event.preventDefault()
    const text = input.value.trim()
    const isScan = event.timeStamp - last.at < quickestPerson && last.text.trim() === text
    const code = isWords ? text : codeOf(text, isScan)
    const isTaken = !!onEnter?.(code)
    // At once, so that the next scan does not follow this one.
    flushSync(() => { setTyped(isTaken ? '' : code); if (isScan) setScanned(code) })
    if (!isTaken && !isWords) input.select()
  }
  return { q, typed, setTyped: change, onKeyDown, isCode: q !== '' && (q === read(scanned) || isNumber(q)) }
}

/** Not every scanner is faster than a person or ends with Enter (use-scans.ts). Its digits may follow what stood there, and on a Thai keyboard they are letters. */
export const hasCode = (typed: string) => [typed, english(typed)].some((text) => isNumber(text) || /\d{8,}/.test(text))

/** In milliseconds. Nobody types a code on a button and then presses it at once. */
export const afterStray = 500
/** For the keys of a dialog that may be open without the page to sell on, which keeps slow scanners away: whether this one comes too soon after a letter or a digit. */
export function useStray() {
  const last = useRef(-Infinity)
  return ({ key, timeStamp }: { key: string; timeStamp: number }) => {
    if (key.length === 1 && key !== ' ') last.current = timeStamp
    return timeStamp - last.current < afterStray
  }
}
