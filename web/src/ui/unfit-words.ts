import type { Backorder, BackorderLot, LotUnfit } from '@/api/api.gen.schemas'
import { formatDate } from './dates'
import { UNKNOWN } from './unknown'

/** Why the program does not take a lot by itself for what was sold before it came in: for who chooses one, and for who looks at that afterwards. */
export function unfitText(why: LotUnfit, { soldAt, boxExpiresOn }: Pick<Backorder, 'soldAt' | 'boxExpiresOn'>, { receivedOn, recordedOn }: Pick<BackorderLot, 'receivedOn' | 'recordedOn'>) {
  const words: Record<LotUnfit, string> = {
    undone_by_hand: 'คนถอนรายการนี้ออกจาก Lot นี้ หรือ Lot ที่เลขและวันหมดอายุเหมือนกันแล้ว',
    named_other_lot: 'คนขายบอกว่าหยิบ Lot อื่น',
    named_lot_was_held: 'คนขายบอก Lot นี้เอง แต่ตอนบิลมาถึง Lot ถูกกักอยู่',
    box_day_differs: `วันหมดอายุไม่ตรงกับบนกล่องที่คนขายใส่ (${formatDate(boxExpiresOn)})`,
    lot_day_unknown: `ไม่ทราบวันหมดอายุของ Lot นี้ แต่คนขายใส่วันบนกล่องไว้ (${formatDate(boxExpiresOn)})`,
    expired_before_sale: `หมดอายุก่อนวันที่ขาย (${formatDate(soldAt)})`,
    received_after_sale: `${receivedOn ? `รับเข้าเมื่อ ${formatDate(receivedOn)}` : `ไม่ทราบวันที่รับ เข้าระบบเมื่อ ${formatDate(recordedOn)}`} หลังวันที่ขาย (${formatDate(soldAt)})`,
  }
  return words[why] as string | undefined ?? `${UNKNOWN}เหตุ โหลดหน้าใหม่ แล้วดูอีกครั้ง`
}
