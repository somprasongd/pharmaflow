import type { KeptBill } from '@/local/bill'
import type { Sold } from '@/local/bill-store'
import { bahtOf, satangOf } from '@/ui/money'
import { failures, inBrowser, type Told } from './till-words'

// What the page to pay on says (test/scenarios/PAY-01.md).

/** What people hand over for this: the next whole number of each note. Fewest first. */
export function likelyAmounts(total: number) {
  const all = [20, 50, 100, 500, 1000].map((baht) => Math.ceil(total / (baht * 100)) * baht * 100)
  return [...new Set(all)].filter((each) => each > total).toSorted((a, b) => a - b)
}

/** What the buyer gave in cash for a bill that is kept, and got back. Null: nobody can say, as what is kept here is damaged. */
export function moneyOf({ content: { payments, cash } }: Pick<KeptBill, 'content'>) {
  // What is kept here may be anything.
  const given = (cash ? [cash] : Array.isArray(payments) ? payments : []) as ({ method?: unknown; tendered?: unknown; change?: unknown } | null)[]
  const all = given.every((each) => typeof each === 'object' && each !== null) ? given.filter((each) => cash || each!.method === 'cash') : []
  const sum = (of: 'tendered' | 'change') => (all.length ? all.reduce<number | null>((n, each) => { const its = each![of]; return n === null || typeof its !== 'number' ? null : n + its }, 0) : null)
  return { tendered: sum('tendered'), change: sum('change') }
}

/** In satang. Nobody gives so much more than it costs. It is a code of a scanner that sends no Enter, or a digit too many. */
const tooMuch = 1_000_000
/** What the buyer gave, or why that does not pay the bill. */
export function readTendered(typed: string, total: number): { tendered: number } | { wrong: string } {
  const tendered = satangOf(typed)
  if (tendered === null) return { wrong: `ใส่จำนวนเงินที่รับ เช่น ${bahtOf(total)}` }
  if (tendered === undefined) return { wrong: 'อ่านจำนวนเงินไม่ได้ ใส่เป็นบาท เช่น 100 หรือ 100.50' }
  if (tendered < total) return { wrong: `ขาด ${bahtOf(total - tendered)}` }
  return tendered - total > tooMuch ? { wrong: 'มากกว่ายอดเกิน 10,000 บาท ใส่จำนวนใหม่ ถ้าเป็นเลขที่ยิง ของนั้นยังไม่ได้ใส่ในบิล' } : { tendered }
}

/** Why there is no bill, or that nobody knows whether there is. can: press again with the same money, which never makes a second bill. */
export interface NoBill { kind: Told['kind']; title: string; text: string; canRetry: boolean }
/** unsure: no answer came. */
export type Unsold = Exclude<Sold, { is: 'sold' | 'sold_otherwise' }> | 'unsure'
const no = (text: string, canRetry = true): NoBill => ({ kind: 'block', title: 'ยังไม่ได้ขาย อย่าเพิ่งรับเงิน', text, canRetry })
const unknown = (text: string, canRetry = true): NoBill => ({ kind: 'unknown', title: 'ไม่รู้ว่าบิลนี้ขายแล้วหรือยัง', text, canRetry })
/** isUnsure: it is not known how the last payment of this bill ended (open-bill.ts). */
export function whyNoBill(its: Unsold, isUnsure: boolean): NoBill {
  const ask = 'อย่าเพิ่งรับหรือคืนเงิน ลองรับเงินบิลนี้อีกครั้งเพื่อดูผล ถ้าขายไปแล้วจะได้บิลเดิม ไม่ขายซ้ำ'
  if (its === 'unsure') return unknown(ask)
  if (its.is === 'failed') {
    const { title, text, can } = failures[its.because]
    return (isUnsure ? unknown : no)([isUnsure && ask, title, text].filter(Boolean).join(' · '), can !== 'load')
  }
  switch (its.because) {
    case 'data_changed': case 'lots_changed': return no(`${its.because === 'data_changed' ? 'ข้อมูลของสินค้าในบิลนี้เพิ่งเปลี่ยน' : 'Lot ของสินค้าในบิลนี้เพิ่งเปลี่ยน อาจถูกบิลอื่นขายไป หรือถูกกัก'} แต่หน้าขายยังไม่ได้อ่านข้อมูลใหม่ รอสักครู่แล้วลองอีกครั้ง ถ้ายังเป็นอยู่ให้โหลดหน้าใหม่`)
    case 'number_unknown': return no('เครื่องนี้ยังไม่มีชุดเลขบิล โปรแกรมกำลังขอจากเซิร์ฟเวอร์ รอสักครู่แล้วลองอีกครั้ง')
    case 'other_till': return (isUnsure ? unknown : no)('เบราว์เซอร์นี้เปลี่ยนเครื่องหรือสาขา หรือเพิ่งเข้าใช้ร้านใหม่และยังไม่ได้ข้อมูลขาย กลับไปที่บิลแล้วรอข้อมูลของเครื่องนี้', false)
    case 'money_short': return no('เงินที่รับไม่พอกับยอด ใส่จำนวนใหม่')
    case 'may_not_pay': return no('ผลตรวจของบิลนี้ยังไม่ผ่าน กลับไปที่บิลแล้วกดไปรับเงินใหม่ จะเห็นว่าติดอะไร', false)
    case 'bill_wrong': return no('โปรแกรมคิดบิลนี้ไม่ลงตัว กลับไปเริ่มบิลใหม่แล้วใส่ของอีกครั้ง ถ้ายังเป็นอยู่ให้แจ้งเจ้าของร้าน', false)
    case 'unreadable': return unknown(`บิลนี้เคยเก็บไว้แล้ว แต่อ่านไม่ได้ ถามลูกค้าและนับเงินก่อน ถ้ายังไม่ได้รับเงิน กลับไปที่บิลแล้วรับเงินเป็นบิลใหม่ ถ้ารับแล้วอย่ารับซ้ำ ให้เอาของออกจากตะกร้า ${inBrowser}`, false)
  }
}
