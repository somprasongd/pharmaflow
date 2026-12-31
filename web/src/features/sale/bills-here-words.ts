import type { KeptBill } from '@/local/bill'
import { thaiDay } from '@/local/clock'
import { newKey } from '@/local/new-key'
import type { Because, LineHere, ReturnableHere, returnHereStore, ToReturnHere } from '@/local/return-here'
import type { Failed } from '@/local/store'
import { withDigits } from '@/ui/answers'
import { bahtOf } from '@/ui/money'
import type { Goods, Paid, ToGive } from '@/ui/return-money'
import { noLot, type Outcome, type Returns } from '@/ui/return-told'
import { failures } from './till-words'

// A bill of this device and what comes back of it, as the dialog that gives goods back takes them (test/scenarios/BIL-03.md, from S111 on).

/** With the last digits of the number of a bill, as they are read out from a receipt. */
export const endsWith = (typed: string) => { const its = withDigits(typed).replace(/\s/g, '').toUpperCase(); return ({ no }: KeptBill) => no.toUpperCase().endsWith(its) }

const atServer = 'ต่อเซิร์ฟเวอร์แล้วคืนที่หน้าบิล'
/** What whoever gives money back can do about it. */
export const whyNot: Record<Because, string> = {
  needs_server: `เครื่องนี้ไม่รู้ว่าบิลนี้เหลือคืนได้เท่าไร ${atServer}`, server_there: 'ต่อเซิร์ฟเวอร์ได้แล้ว ปิดหน้าต่างนี้ แล้วคืนที่หน้าบิล',
  look_first: 'มีการคืนที่ยังไม่รู้ผล และอาจเป็นของบิลนี้ ต่อเซิร์ฟเวอร์แล้วดูผลที่หน้าบิลก่อน', amount_unknown: `เครื่องนี้คิดเงินคืนของบิลนี้ไม่ได้ ${atServer}`,
  amount_changed: 'ยอดคืนเปลี่ยนไป ดูยอดใหม่ก่อน', too_many: 'มากกว่าที่เหลือคืนได้ อาจมีคนคืนจากอีกหน้าต่าง ดูจำนวนใหม่แล้วลองอีกครั้ง', not_whole: 'ของที่เหลือในบิลเปลี่ยนไป ดูของใหม่แล้วลองอีกครั้ง',
  may_not_sell: 'เครื่องนี้ให้ขายต่อไม่ได้ เลือกสภาพของเป็นอย่างอื่น', no_right: 'เครื่องนี้ไม่ทราบว่าคนที่เปิดจออยู่คืนเงินได้ ล็อกจอแล้วให้คนที่มีสิทธิ์คืนเงินใส่ PIN', locked: 'จอล็อกไปก่อน เปิดบิลนี้ใหม่แล้วลองอีกครั้ง',
  other_till: 'เบราว์เซอร์นี้เปลี่ยนสาขาหรือเครื่องไปแล้ว โหลดหน้านี้ใหม่', number_unknown: 'ไม่ทราบเลขลำดับของเครื่องนี้ ต่อเซิร์ฟเวอร์แล้วเปิดหน้าขายหนึ่งครั้ง แล้วลองใหม่',
  other: 'ข้อมูลที่จะเก็บไม่ถูกต้อง โหลดหน้านี้ใหม่แล้วลองอีกครั้ง', wrong: 'ข้อมูลที่จะเก็บไม่ถูกต้อง โหลดหน้านี้ใหม่แล้วลองอีกครั้ง',
}
export const whyFailed = ({ because }: Failed) => `${failures[because].title} ${failures[because].text}`

export const goodsIn = ({ content }: KeptBill): Goods[] => content.lines.map(({ name, unitName, qty, factor, total }, i) => ({ line: i + 1, name, unitName, qty, qtyBase: qty * factor, totalSatang: total }))
export const paidIn = ({ content: { payments, cash } }: KeptBill): Paid[] => payments?.map(({ method, channel, amount }) => ({ method, channel, amountSatang: amount })) ?? (cash ? [{ method: 'cash', channel: null, amountSatang: cash.amount }] : [])

/** Whether somebody with a box in hand can tell which of them it is of. This device knows the day of a lot and not its number. */
const canTell = ({ lots, leftQty }: LineHere) => lots.length > 0 && lots.reduce((sum, l) => sum + l.leftQty, 0) === leftQty && (lots.length === 1 || (lots.every((l) => l.expiresOn) && new Set(lots.map((l) => l.expiresOn)).size === lots.length))
export function toGive({ lines, ...its }: ReturnableHere, at: number): ToGive {
  return { ...its, lines: lines.map((l) => ({
    line: l.line, why: null, lacksQty: 0, qtyBase: l.qtyBase, netSatang: l.netSatang, ...(canTell(l) && l.returnedNoLotQty > 0 && { returnedNoLotQty: l.returnedNoLotQty }),
    lots: canTell(l) ? l.lots.map(({ lotId, expiresOn, soldQty, returnedQty, leftQty }) => ({ lotId, lotNo: null, expiresOn, isExpired: expiresOn !== null && expiresOn < thaiDay(at), soldQty, returnedQty, leftQty }))
      : [{ lotId: noLot, lotNo: null, expiresOn: null, isExpired: false, soldQty: l.qtyBase, returnedQty: l.qtyBase - l.leftQty, leftQty: l.leftQty }],
  })) }
}
export const maySellOf = ({ lines }: ReturnableHere, mayDispense: boolean) => (line: number, lotId: number) => {
  const may = lines.find((l) => l.line === line)?.lots.find((l) => l.lotId === lotId)?.maySell
  return may === 'yes' || (may === 'pharmacist' && mayDispense)
}

/** The dialog asks this device as it asks the server. */
export function returnsHere(store: Pick<ReturnType<typeof returnHereStore>, 'giveBack' | 'isKept'>, { till, bill, isOpen }: Pick<ToReturnHere, 'till' | 'bill' | 'isOpen'>): Returns {
  const its: ReturnType<Returns['store']> = {
    till: async () => ({ shopId: till.shopId, deviceId: till.deviceId }),
    giveBack: async ({ id, staffId, at, asks }): Promise<Outcome> => {
      const { reason, amountSatang, isVoid, payments } = asks
      const lines = asks.lines.map((l) => (l.lotId === noLot ? { ...l, lotId: null } : l))
      const is = await store.giveBack({ till, id, bill, staffId, at, isOpen, asks: { reason, amountSatang, isVoid, lines, payments } })
      if (is.is === 'returned') return { is: 'returned', no: '', amountSatang: is.amountSatang, over: is.over }
      if (is.is === 'failed') return { is: 'unknown', because: is.because === 'no_answer' ? 'here_no_answer' : is.because }
      const { because, line, amountSatang: right, was } = is
      return { is: 'refused', because: { code: because === 'amount_changed' ? because : `here_${because}`, message: was ? `ใบนี้คืนไปแล้วครั้งหนึ่ง คืนเงิน ${bahtOf(was.amountSatang)} บาท เป็นเงินสด ${bahtOf(was.cashSatang)} บาท ปิดหน้าต่างนี้แล้วดูใบคืนของบิล` : whyNot[because], ...(line !== undefined && { line }), ...(right !== undefined && { amountSatang: right }) } }
    },
    standing: async (id) => { const is = await store.isKept(id); return typeof is === 'boolean' ? { as: is ? 'waits' : 'none' } : { is: 'failed' } },
    // It is there with the bill, for whoever comes next.
    see: async () => 1,
  }
  return { isHere: true, store: () => its, untold: undefined, failed: undefined, newKey }
}
