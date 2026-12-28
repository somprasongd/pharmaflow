import type { PersonToUnlock } from '@/api/api.gen.schemas'
import type { Tried, unlockStore } from '@/local/unlock-store'
import type { Refusal } from '@/ui/attempt'

// What a screen says when this device looks at a PIN by itself (test/scenarios/OFF-01.md, from S247 on). Whether a PIN that is looked at later was right is in none of it.

/** isAway: the server does not answer, or does not know of a lock yet, so it is not asked. */
export interface Own { isAway: boolean; people: PersonToUnlock[]; unlock: (staffId: number, pin: string) => Promise<Tried> }
/** Null: nothing says why, there is just nobody. */
export type Why = Exclude<Awaited<ReturnType<ReturnType<typeof unlockStore>['now']>>, { is: 'open' }> | { is: 'no_series' } | null

const online = 'ต่อกับเซิร์ฟเวอร์ให้ได้ก่อน'
const others = 'ระหว่างนี้คนอื่นใช้เครื่องนี้ได้'
const words = {
  no_data: ['เครื่องนี้ไม่มีข้อมูลสำหรับปลดล็อกเอง', `${online} แล้วใส่ PIN หนึ่งครั้ง เครื่องจะเก็บไว้ใช้ครั้งต่อไป`],
  expired: ['ข้อมูลสำหรับปลดล็อกในเครื่องนี้ครบอายุแล้ว', `ดูว่าวันและเวลาของเครื่องนี้ถูกหรือไม่ แล้ว${online}`],
  no_role: ['วันนี้ไม่มีบทบาทที่ใช้เครื่องนี้ได้แล้ว', `ให้เจ้าของดูวันสุดท้ายของบทบาทเมื่อต่อเซิร์ฟเวอร์ได้ ${others}`],
  no_pin: ['เครื่องนี้ยังไม่มีข้อมูล PIN ของคนนี้', `ตั้งหรือใส่ PIN เมื่อต่อเซิร์ฟเวอร์ได้ ${others}`],
  go_online: ['ต้องใส่ PIN กับเซิร์ฟเวอร์ก่อน', `รอจนต่อเซิร์ฟเวอร์ได้แล้วใส่ PIN ที่จอล็อก ${others}`],
  no_series: ['เครื่องนี้ยังไม่มีชุดเลขบิล จึงขายไม่ได้', `${online} แล้วเปิดหน้าขายหนึ่งครั้ง`],
} as const
const cannot = {
  newer_page: 'หน้านี้เป็นรุ่นเก่า โหลดหน้าใหม่แล้วลองอีกครั้ง', no_answer: 'ที่เก็บข้อมูลของเครื่องนี้ไม่ตอบ ปิดแท็บอื่นของโปรแกรมแล้วลองอีกครั้ง',
  no_room: 'ที่เก็บข้อมูลของเครื่องนี้เต็ม ลบไฟล์อื่นในเครื่องแล้วลองอีกครั้ง', storage: 'อ่านหรือเขียนที่เก็บข้อมูลของเครื่องนี้ไม่ได้ โหลดหน้าใหม่แล้วลองอีกครั้ง', crypto: `เบราว์เซอร์ที่เปิดหน้านี้เข้ารหัส PIN ไม่ได้ ${online}`,
}
/** Why, and what to do about it. */
export const whyNot = (why: Why): readonly [string, string] =>
  why === null ? ['ไม่มีใครปลดล็อกเครื่องนี้เองได้ตอนนี้', `คนที่ยังไม่มี PIN ไม่มีบทบาทวันนี้ หรือต้องใส่ PIN กับเซิร์ฟเวอร์ ${online}`]
    : why.is === 'cannot' ? ['เครื่องนี้ปลดล็อกเองไม่ได้', cannot[why.because]] : words[why.is]

/** For the pad. */
export function refusalOf(tried: Exclude<Tried, { is: 'open' }>): Refusal {
  if (tried.is === 'wrong') return { code: 'wrong_pin', message: `PIN ไม่ถูกต้อง ใส่ได้อีก ${tried.left} ครั้งก่อนพัก` }
  if (tried.is === 'paused') return { code: 'pin_paused', message: 'ใส่ PIN ผิดหลายครั้ง จึงพักไว้ก่อน', retryAfterSeconds: Math.max(1, Math.ceil((tried.until - Date.now()) / 1000)) }
  return { code: tried.is, message: whyNot(tried).join(' · ') }
}
