import type { BillPayMethod } from '@/api/api.gen.schemas'
import { bahtOf } from './money'
import { UNKNOWN } from './unknown'

// How pages for people show what a device sent. It can send any number and any name, so nothing here takes one for right.

export const satang = (n: number | null) => (n === null ? UNKNOWN : !Number.isSafeInteger(n) ? 'มากเกินกว่าจะแสดง' : n < 0 ? `-${bahtOf(-n)}` : bahtOf(n))
/** What somebody or a device called something, or nothing. What turns the direction is taken out, and a script from right to left stays apart from what is around it. */
export const called = (name: string | null) => {
  const text = (name ?? '').replace(/[\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/g, '').trim()
  return /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]/u.test(text) ? `\u2068${text}\u2069` : text
}
export const count = (n: number) => n.toLocaleString('en-US')
export const methods: [BillPayMethod, string][] = [['cash', 'เงินสด'], ['promptpay', 'พร้อมเพย์'], ['transfer', 'โอน'], ['card', 'บัตร'], ['other', 'อื่น ๆ']]
