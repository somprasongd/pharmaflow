import type { Backorder, BackorderLot, BackorderMain, BackorderWhy, LotUnfit } from '@/api/api.gen.schemas'
import { formatDate } from '@/ui/dates'
import { productName, UNKNOWN } from '@/ui/unknown'

/** Where somebody goes on. */
type Next = 'choose' | 'receive' | 'held' | 'no day'
/** Why goods that were sold still wait for a lot, what to do about it, and where. */
export const whys: Record<BackorderWhy, [what: string, next: string, ...to: Next[]]> = {
  merged: ['สินค้านี้รวมเข้ากับสินค้าอื่นแล้ว', 'ตัวหลักยังไม่มีของเหลือในระบบ ถ้ามีใบส่งของที่ยังไม่ได้คีย์ ให้คีย์รับเข้าที่ตัวหลัก'],
  not_received: ['ในระบบไม่มีของสินค้านี้เหลือ', 'ถ้ามีใบส่งของที่ยังไม่ได้คีย์ ให้คีย์รับเข้า', 'receive'],
  only_held: ['ที่เหลืออยู่ถูกกักหรือรอทำลาย', 'ให้คนที่ปรับสต็อกได้ดูที่หน้าของที่กัก หรือคีย์ใบส่งของที่ยังไม่ได้คีย์', 'held', 'receive'],
  undone_by_hand: ['คนถอนออกจาก Lot ที่มีแล้ว', 'โปรแกรมจึงไม่ปิดให้ด้วย Lot นั้นอีก ดูของแล้วเลือก Lot หรือคีย์ใบส่งของที่ยังไม่ได้คีย์', 'choose', 'receive'],
  named_other_lot: ['คนขายบอกว่าหยิบ Lot อื่น', 'ดูของหรือถามคนขาย แล้วเลือก Lot', 'choose'],
  named_lot_was_held: ['คนขายบอก Lot นี้เอง แต่ตอนบิลมาถึง Lot ถูกกักอยู่', 'ดูของหรือถามคนขายว่าใช่ Lot นี้ แล้วเลือก Lot', 'choose'],
  box_day_differs: ['วันบนกล่องที่คนขายใส่ ไม่ตรงกับ Lot ที่มี', 'ดูของหรือถามคนขาย แล้วเลือก Lot · ถ้าคีย์วันของ Lot ผิด แก้ได้จากใบรับของ Lot นั้น', 'choose'],
  lot_day_unknown: ['คนขายใส่วันบนกล่องไว้ แต่ Lot ที่มีไม่ทราบวันหมดอายุ', 'ดูที่กล่องแล้วเติมวันของ Lot ก่อน หรือเลือก Lot ถ้าแน่ใจ', 'choose', 'no day'],
  expired_before_sale: ['Lot ที่มีหมดอายุก่อนวันที่ขาย', 'ถ้ามีใบส่งของที่ยังไม่ได้คีย์ ให้คีย์รับเข้า หรือเลือก Lot ถ้าแน่ใจว่าขาย Lot นั้นไป', 'choose', 'receive'],
  received_after_sale: ['ของที่มีรับเข้าหลังวันที่ขาย', 'ถ้าของมาถึงก่อนแต่ลงวันที่รับทีหลัง ให้เลือก Lot นั้น', 'choose'],
  not_enough: ['มีของที่ใช้ได้ไม่ครบจำนวน', 'เลือก Lot เท่าที่มี แล้วคีย์ใบส่งของที่ยังไม่ได้คีย์', 'choose', 'receive'],
  fits_now: ['มี Lot ที่ใช้ได้แล้ว', 'เลือก Lot ที่ขายไป', 'choose'],
}
/** A server that is newer than this page may have another reason. */
export const whyOf = (why: BackorderWhy) => whys[why] as (typeof whys)[BackorderWhy] | undefined ?? [`${UNKNOWN}เหตุ`, 'โหลดหน้าใหม่ แล้วดูอีกครั้ง']

/** So much of another product, in its own unit. */
export const mainText = (main: BackorderMain) => `${productName(main)} ${main.qty.toLocaleString('en-US')} ${main.baseUnit}`

/** Why the program does not take this lot by itself. */
export function unfitText(why: LotUnfit, { soldAt, boxExpiresOn }: Backorder, { receivedOn, recordedOn }: BackorderLot) {
  const words: Record<LotUnfit, string> = {
    undone_by_hand: 'คนถอนรายการนี้ออกจาก Lot นี้ หรือ Lot ที่เลขและวันหมดอายุเหมือนกันแล้ว',
    named_other_lot: 'คนขายบอกว่าหยิบ Lot อื่น',
    named_lot_was_held: 'คนขายบอก Lot นี้เอง แต่ตอนบิลมาถึง Lot ถูกกักอยู่',
    box_day_differs: `วันหมดอายุไม่ตรงกับบนกล่องที่คนขายใส่ (${formatDate(boxExpiresOn)})`,
    lot_day_unknown: `ไม่ทราบวันหมดอายุของ Lot นี้ แต่คนขายใส่วันบนกล่องไว้ (${formatDate(boxExpiresOn)})`,
    expired_before_sale: `หมดอายุก่อนวันที่ขาย (${formatDate(soldAt)})`,
    received_after_sale: `${receivedOn ? `รับเข้าเมื่อ ${formatDate(receivedOn)}` : `ไม่ทราบวันที่รับ เข้าระบบเมื่อ ${formatDate(recordedOn)}`} หลังวันที่ขาย (${formatDate(soldAt)})`,
  }
  return words[why] as string | undefined ?? `${UNKNOWN}เหตุ โหลดหน้าใหม่ก่อนเลือก`
}
