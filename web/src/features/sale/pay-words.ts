import type { KeptBill } from '@/local/bill'
import type { Sold } from '@/local/bill-store'
import { isObject, isWhole } from '@/local/cart'
import { cashFor, isOtherWay, mostPayments, type OtherPaid } from '@/local/paid'
import type { PayChannel } from '@/local/sale-data'
import { bahtOf, satangOf } from '@/ui/money'
import { UNKNOWN } from '@/ui/unknown'
import { failures, inBrowser, type Told } from './till-words'
import type { ToPay } from './use-sale'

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

/** The rest of how a bill that is kept was paid. hasCash: also when nobody can say, and then moneyOf does not know the amount. rounding: null when nobody knows. */
export function waysOf({ content: { payments, cash, rounding } }: Pick<KeptBill, 'content'>) {
  // What is kept here may be anything.
  const all: unknown = cash ? [] : payments
  const isRead = Array.isArray(all) && all.every((each) => isObject(each) && typeof each.method === 'string')
  const others = isRead ? (all as Record<string, unknown>[]).filter(({ method }) => method !== 'cash') : []
  return {
    others: others.map(({ channel, amount, reference }) => ({ channel: typeof channel === 'string' && channel.trim() ? channel : `ช่องทาง${UNKNOWN}`, amount: isWhole(amount, 0) ? amount : null, reference: typeof reference === 'string' ? reference : null })),
    hasCash: !others.length || others.length < (all as unknown[]).length, rounding: cash ? 0 : isWhole(rounding, -99, 0) ? rounding : null,
  }
}

/** Whether this holds what may be the number of a card: 13 to 19 digits, of which the last one is right (Luhn), in groups with anything but letters between them, also next
 *  to other groups. One in ten other numbers of that length is right too, so nobody may be stopped for it. Not found: one that touches other digits or letters. */
export function isLikeCard(typed: string) {
  const plain = typed.replace(/[๐-๙]/g, (digit) => `${digit.charCodeAt(0) - 0x0e50}`)
  const groups = plain.match(/[\p{L}\p{M}\p{N}]+/gu) ?? []
  return groups.some((_, from) => {
    let digits = ''
    for (const group of groups.slice(from)) {
      digits += group
      if (/\D/.test(group) || digits.length > 19) return false
      const sum = [...digits].toReversed().reduce((n, digit, i) => n + (i % 2 ? [0, 2, 4, 6, 8, 1, 3, 5, 7, 9][Number(digit)]! : Number(digit)), 0)
      if (digits.length >= 13 && sum % 10 === 0) return true
    }
    return false
  })
}

/** One way to pay on the page, with what stands in its fields. */
export interface TypedPaid { key: number; channel: PayChannel; amount: string; reference: string }
/** What stands on the page. left: for cash and before it is rounded, below 0 when the others are too much. cash: what to take in it. null: none is needed, or it cannot be told. */
export function readPaid(bill: ToPay, typed: readonly TypedPaid[], given: string | null) {
  const total = bill.checked.checked.priced?.totalSatang ?? 0
  const others = typed.map(({ channel: { method, name }, amount, reference }): OtherPaid => ({ method: isOtherWay(method) ? method : 'other', channel: name, amount: satangOf(amount) ?? 0, reference: isLikeCard(reference) ? null : reference.trim() || null }))
  const left = total - others.reduce((n, { amount }) => n + amount, 0)
  const rounded = cashFor(bill, others)
  const cash = rounded && (left || !others.length) ? rounded : null
  const read = cash ? (given === null ? { tendered: cash.cashSatang } : readTendered(given, cash.cashSatang)) : { tendered: 0 }
  const empty = others.find(({ amount }) => !amount)
  const wrongOther = left < 0 ? `เกินยอดไป ${bahtOf(-left)} วิธีอื่นไม่มีเงินทอน แก้ยอดให้พอดี`
    : empty ? `ใส่ยอดที่รับทาง ${empty.channel} หรือเอารายการออก`
      : others.length + (cash ? 1 : 0) > mostPayments ? `บิลหนึ่งใบจ่ายได้ไม่เกิน ${mostPayments} รายการ เอาออกบ้าง` : null
  return { total, others, left, cash, tendered: 'tendered' in read ? read.tendered : 0, wrongOther, wrong: wrongOther ?? ('wrong' in read ? read.wrong : null) }
}

/** The money that somebody typed on a page to pay on that went away with nothing sold. isTheirs: of whoever uses the device now. Nobody else hears how much it was. */
export const takenWords = (all: readonly Pick<OtherPaid, 'channel' | 'amount'>[], isTheirs: boolean): Pick<NoBill, 'title' | 'text'> => ({
  title: 'เงินที่ลูกค้าโอนหรือรูดแล้ว อย่ารับซ้ำ',
  text: `หน้ารับเงินของบิลนี้ปิดไปก่อนเก็บบิล ${isTheirs ? `ที่ใส่ไว้: ${all.map(({ channel, amount }) => `${channel} ${bahtOf(amount)}`).join(' · ')} ถ้าเงินเข้าแล้ว ให้ใส่รายการเดิมที่หน้ารับเงิน` : 'และมีรายการที่ไม่ใช่เงินสดใส่ไว้ ถามคนที่รับเงินก่อน'}`,
})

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
    case 'data_changed': case 'lots_changed': return no(`${its.because === 'data_changed' ? 'ข้อมูลของสินค้าในบิลนี้ หรือการปัดเศษของร้านเพิ่งเปลี่ยน' : 'Lot ของสินค้าในบิลนี้เพิ่งเปลี่ยน อาจถูกบิลอื่นขายไป หรือถูกกัก'} แต่หน้าขายยังไม่ได้อ่านข้อมูลใหม่ รอสักครู่แล้วลองอีกครั้ง ถ้ายังเป็นอยู่ให้โหลดหน้าใหม่`)
    case 'number_unknown': return no('เครื่องนี้ยังไม่มีชุดเลขบิล โปรแกรมกำลังขอจากเซิร์ฟเวอร์ รอสักครู่แล้วลองอีกครั้ง')
    case 'other_till': return (isUnsure ? unknown : no)('เบราว์เซอร์นี้เปลี่ยนเครื่องหรือสาขา หรือเพิ่งเข้าใช้ร้านใหม่และยังไม่ได้ข้อมูลขาย กลับไปที่บิลแล้วรอข้อมูลของเครื่องนี้', false)
    case 'money_short': return no('เงินที่รับไม่พอกับยอด ใส่จำนวนใหม่')
    case 'may_not_pay': return no('ผลตรวจของบิลนี้ยังไม่ผ่าน กลับไปที่บิลแล้วกดไปรับเงินใหม่ จะเห็นว่าติดอะไร', false)
    case 'bill_wrong': return no('โปรแกรมคิดบิลนี้ไม่ลงตัว กลับไปเริ่มบิลใหม่แล้วใส่ของอีกครั้ง ถ้ายังเป็นอยู่ให้แจ้งเจ้าของร้าน', false)
    case 'unreadable': return unknown(`บิลนี้เคยเก็บไว้แล้ว แต่อ่านไม่ได้ ถามลูกค้าและนับเงินก่อน ถ้ายังไม่ได้รับเงิน กลับไปที่บิลแล้วรับเงินเป็นบิลใหม่ ถ้ารับแล้วอย่ารับซ้ำ ให้เอาของออกจากตะกร้า ${inBrowser}`, false)
  }
}
