import type { ExpiringLot, ExpiringLotPage, ExpiryGroup, HeldLot, LotMove } from '@/api/api.gen.schemas'
import { formatDate } from '@/ui/dates'
import { UNKNOWN } from '@/ui/unknown'

export const groups: [ExpiryGroup, string][] = [['expired', 'หมดอายุแล้ว'], ['within30', 'ภายใน 30 วัน'], ['within60', 'ภายใน 60 วัน'], ['within90', 'ภายใน 90 วัน'], ['unknown', 'ไม่ทราบวันหมดอายุ']]
export const nameOf = (group: ExpiryGroup) => groups.find(([id]) => id === group)?.[1]
export const groupIn = (search: string): ExpiryGroup => groups.find(([id]) => id === new URLSearchParams(search).get('group'))?.[0] ?? 'within30'

/** The group was not the same while these pages came, so together they may lack a lot. */
export function hasChanged(group: ExpiryGroup, pages: ExpiringLotPage[]) {
  const last = pages.at(-1)
  return !!last && (pages.some(({ version, asOf }) => version !== last.version || formatDate(asOf) !== formatDate(last.asOf))
    || (!last.next && pages.flatMap(({ lots }) => lots).length !== last.counts[group]))
}

/** Whether it has expired is for the server to say. Null: nobody knows the last day. */
export function daysText({ isExpired, daysLeft }: ExpiringLot) {
  if (daysLeft === null) return null
  if (isExpired) return `หมดอายุแล้ว ${-daysLeft} วัน`
  return daysLeft === 0 ? 'ใช้ได้ถึงวันนี้' : `เหลือ ${daysLeft} วัน`
}

/** Every part that there is, never as one number. What has expired is not sold, also when nobody has put it aside yet. */
export const quantities = ({ isExpired, sellable, quarantined, toDestroy, baseUnit }: ExpiringLot) =>
  ([[isExpired ? 'ยังไม่ได้กัก' : 'ขายได้', sellable], ['กัก', quarantined], ['รอทำลาย', toDestroy]] as const)
    .filter(([, qty]) => qty > 0).map(([name, qty]) => `${name} ${qty.toLocaleString('en-US')} ${baseUnit}`)

const parts: Record<string, string> = { sellable: 'ขายได้', quarantined: 'กัก', to_destroy: 'รอทำลาย' }
/** Where some of a lot went, and from where. */
export const wayOf = ({ from, to }: LotMove) => `${from === null ? 'นอกร้าน' : parts[from] ?? UNKNOWN} → ${to === null ? 'ออกจากร้าน' : parts[to] ?? UNKNOWN}`
export const conditionOf = (condition: string) => ({ sellable: 'ขายต่อได้', unchecked: 'ยังไม่ตรวจ', unsellable: 'ขายต่อไม่ได้' })[condition] ?? UNKNOWN
/** Also for who may not open its bill. */
export const isOfReturn = ({ document }: LotMove) => document.startsWith('sale.sale_return_line:')
/** What is known of a lot that speaks against selling it again, and what is not known. */
export const toReadFirst = ({ moves, hasMoreMoves, baseUnit }: HeldLot) => [
  ...moves.flatMap(({ customerReturn: back, qty }) => (back?.condition === 'unsellable' ? [`ใบคืน ${back.no} ลงไว้ว่าขายต่อไม่ได้ ${qty.toLocaleString('en-US')} ${baseUnit}`] : [])),
  ...(moves.some((move) => isOfReturn(move) && !move.customerReturn) ? [`มีของจากใบคืนที่${UNKNOWN}สภาพ เพราะคุณเปิดบิลนั้นไม่ได้`] : []),
  ...(hasMoreMoves ? ['ยังมีการย้ายก่อนหน้านี้ที่ไม่ได้ดู กด “ดูครั้งก่อนหน้า” ที่ Lot นี้ก่อนปล่อย'] : []),
]
