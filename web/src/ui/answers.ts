import type { Problem } from '@/api/api.gen.schemas'

// What the server says and what somebody types, in the way that every screen reads them.

/** Thai digits as the others. */
export const withDigits = (text: string) => text.replace(/[๐-๙]/g, (digit) => `${digit.charCodeAt(0) - 0x0e50}`)

// The same as in internal/modules/org/text.go, where it says why. DI: what Unicode says to show nothing for.
const invisible = /[\p{DI}\u2800\uFFF9-\uFFFB]/gu
const am = /(?:\u0E4D([\u0E48-\u0E4B]*)\u0E32|\u0E33)([\u0E48-\u0E4B]*)/g
const early = /([\u0E48-\u0E4C]+)([\u0E31\u0E34-\u0E3A\u0E47\u0E4D]+)/g
/** What somebody typed on one line, as the server keeps it. Only to compare: the server decides. */
export const plainText = (typed: string) => typed.replace(invisible, '').normalize('NFC').replace(am, (_, inside = '', after = '') => `${inside}${after}\u0E33`).replace(early, '$2$1').replaceAll('\u0E40\u0E40', '\u0E41').trim().replace(/\s+/g, ' ')

/** most: as the server takes it (internal/modules/label). Nothing is cut off as somebody types or pastes, because nobody would see what is not there any more. */
export const tooLong = (words: string, most = 300) => { const n = [...plainText(words)].length; return n > most ? `ยาว ${n} ตัวอักษร เกินไป ${n - most} ช่องนี้ใส่ได้ไม่เกิน ${most}` : undefined }

/** Null: left empty, so nobody knows. Undefined: not a number that can be kept. */
export function countOf(typed: string): number | null | undefined {
  const text = withDigits(typed.trim())
  return text ? (/^\d{1,9}$/.test(text) ? Number(text) : undefined) : null
}

/** After it nobody knows whether the server did it. */
export const inTime = () => AbortSignal.timeout(10_000)

export const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
/**
 * Whether a field stays as typed when what the server has now is loaded. before: what the form had from the server, and
 * everything that was sent since and not answered. Whoever goes back to the old value after that takes back what may be there now.
 */
export const staysTyped = (typed: unknown, now: unknown, before: unknown[]) => !same(typed, now) && before.some((each) => !same(typed, each))

/** A refusal is an error here, with what the server said as the cause, so what was loaded before outlives it. */
export async function loaded<Answer extends { status: number; data: unknown }>(asked: Promise<Answer>): Promise<Extract<Answer, { status: 200 }>['data']> {
  // What the browser says when nothing answers is in English.
  const answer = await asked.catch(() => undefined)
  if (answer?.status !== 200) {
    const problem = (answer?.data ?? {}) as Partial<Problem>
    throw new Error(problem.message || 'ติดต่อเซิร์ฟเวอร์ไม่ได้', { cause: problem })
  }
  return answer.data
}
/** What came of something that was sent. isUnsure: nobody knows whether the server did it. */
export function resultOf(answer?: { status: number; data: unknown }) {
  const problem = (answer?.data ?? {}) as Partial<Problem>
  const isDone = !!answer && answer.status < 300
  return { isDone, isUnsure: !isDone && (!answer || answer.status >= 500 || !problem.message), problem }
}
export const problemOf = (error: Error | null) => (error?.cause ?? {}) as Partial<Problem>

/** As long as a barcode is. The server knows whether it is one. */
export const isLikeBarcode = (typed: string) => /^(\d{8}|\d{12,14})$/.test(typed.replace(/\s/g, ''))
