import type { ExpiringLot, ExpiringLotPage, ExpiryGroup, HeldLot, LotMove } from '@/api/api.gen.schemas'
import { formatDate, formatDateTime } from '@/ui/dates'
import { UNKNOWN } from '@/ui/unknown'

export const groups: [ExpiryGroup, string][] = [['expired', 'หมดอายุแล้ว'], ['within30', 'ภายใน 30 วัน'], ['within60', 'ภายใน 60 วัน'], ['within90', 'ภายใน 90 วัน'], ['unknown', 'ไม่ทราบวันหมดอายุ']]
/** The product whose lots are shown. Its name is never in the address. */
export const productIn = (search: string) => Number(/^[1-9]\d{0,14}$/.exec(new URLSearchParams(search).get('product') ?? '')?.[0] ?? 0) || undefined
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
export const quantities = ({ isExpired, sellable, quarantined, toDestroy, baseUnit }: Pick<ExpiringLot, 'isExpired' | 'sellable' | 'quarantined' | 'toDestroy' | 'baseUnit'>) =>
  ([[isExpired ? 'ยังไม่ได้กัก' : 'ขายได้', sellable], ['กัก', quarantined], ['รอทำลาย', toDestroy]] as const)
    .filter(([, qty]) => qty > 0).map(([name, qty]) => `${name} ${qty.toLocaleString('en-US')} ${baseUnit}`)

const parts: Record<string, string> = { sellable: 'ขายได้', quarantined: 'กัก', to_destroy: 'รอทำลาย' }
/** It was apart when its receipt was corrected. What was said of it before is with the lot of the receipt that was. */
export const isOfCorrection = ({ from, to, document }: LotMove) => from === null && to !== 'sellable' && document.startsWith('purchase.goods_receipt_line:')
/** Where some of a lot went, and from where. */
export const wayOf = (move: LotMove) => isOfCorrection(move) ? `แก้ใบรับ → ${parts[move.to ?? ''] ?? UNKNOWN}` : wayIn(move)
const wayIn = ({ from, to }: LotMove) => `${from === null ? 'นอกร้าน' : parts[from] ?? UNKNOWN} → ${to === null ? 'ออกจากร้าน' : parts[to] ?? UNKNOWN}`
export const conditionOf = (condition: string) => ({ sellable: 'ขายต่อได้', unchecked: 'ยังไม่ตรวจ', unsellable: 'ขายต่อไม่ได้' })[condition] ?? UNKNOWN
/** Also for who may not open its bill. */
export const isOfReturn = ({ document }: LotMove) => document.startsWith('sale.sale_return_line:')
const OTHERS = 'เหตุอื่นที่ไม่ได้แสดง'
/** One of the causes, when nobody can tell which of them it was. */
const causeOf = (move: LotMove) => {
  const { reason, customerReturn: back } = move
  return isOfReturn(move) ? `ใบคืน${back ? ` ${back.no}` : ''} สภาพที่ลงไว้: ${back ? conditionOf(back.condition) : UNKNOWN}` : `“${reason || UNKNOWN}”`
}
/** What is known of a lot that speaks against selling it again, and what is not known. moves: all that were loaded, hasMore: there are others. */
export function toReadFirst({ baseUnit, expiresOn, isExpired, sameLotMoves, hasMoreSameLotMoves }: HeldLot, moves: LotMove[], hasMore: boolean) {
  // What is sure of goods from before a correction counts as if nobody had corrected the receipt.
  const seen = [...new Map(moves.flatMap((move) => (move.origin?.isSure ? move.origin.causes : [move])).map((move) => [move.id, move])).values()]
  const unsure = seen.flatMap(({ origin }) => (origin ? [`แยกไว้ตั้งแต่ก่อนแก้ใบรับ ไม่แน่ว่าด้วยเหตุใด ที่อาจใช่: ${[...new Set(origin.causes.map(causeOf)), ...(origin.hasMore ? [OTHERS] : [])].join(', ')} ให้ดูของก่อน`] : []))
  const back = (['ขายต่อไม่ได้', UNKNOWN, 'ยังไม่ตรวจ'] as const).flatMap((words) => {
    const its = seen.flatMap(({ customerReturn: from, qty }) => (from && conditionOf(from.condition) === words ? [`${from.no} ${qty.toLocaleString('en-US')} ${baseUnit}`] : []))
    return its.length ? [`ใบคืนลงสภาพไว้ว่า${words}: ${its.join(', ')}`] : []
  })
  // What another lot with the same number was kept apart for, which may be so of this one too. What this one has of it already is told above.
  const told = new Set(seen.flatMap(({ id, origin }) => [id, ...(origin?.causes.map((cause) => cause.id) ?? [])]))
  const same = sameLotMoves?.flatMap((move) => move.origin?.causes ?? [move]).filter(({ id, to }) => !told.has(id) && (to === 'quarantined' || to === 'to_destroy'))
  const hasOthers = hasMoreSameLotMoves || sameLotMoves?.some(({ origin }) => origin?.hasMore)
  const sameWhy = [...new Set(same?.map(causeOf)), ...(hasOthers ? [OTHERS] : [])]
  const recalled = seen.find(({ from, reason }) => from === 'sellable' && reason.includes('เรียกคืน'))
  return [
    ...(isExpired ? ['Lot นี้หมดอายุแล้ว ไม่มีใครปล่อยได้'] : []),
    ...back,
    ...(recalled ? [`เคยแยกไว้ด้วยเหตุ “${recalled.reason}”`] : []),
    ...(sameWhy.length ? [`อีก Lot หนึ่งที่เลขและวันหมดอายุเดียวกันถูกกักหรือรอทำลาย หรือเคยถูกกักก่อนใบรับถูกยกเลิก ด้วยเหตุ: ${sameWhy.join(', ')} ของนี้อาจมีเหตุเดียวกัน ให้ดูของก่อน`] : []),
    ...new Set(unsure),
    ...(seen.some((move) => isOfCorrection(move) && !move.origin) ? [`แยกไว้ตั้งแต่ก่อนแก้ใบรับ ${UNKNOWN}เหตุเดิม อาจเป็นของที่ถูกเรียกคืนหรือใบคืนลงว่าขายต่อไม่ได้ ให้ดูของก่อน`] : []),
    ...(seen.some((move) => isOfReturn(move) && !move.customerReturn) ? [`มีของจากใบคืนที่${UNKNOWN}สภาพ เพราะคุณเปิดบิลนั้นไม่ได้`] : []),
    ...(expiresOn === null ? [`${UNKNOWN}วันหมดอายุ ดูวันที่กล่องก่อน`] : []),
    ...(hasMore ? ['ยังมีการย้ายก่อนหน้านี้ที่ไม่ได้ดู กด “ดูครั้งก่อนหน้า” ที่ Lot นี้ก่อนปล่อย'] : []),
  ]
}

export const movedWhat = (move: LotMove, unit: string) => `${wayOf(move)} ${move.qty.toLocaleString('en-US')} ${unit}`
export const movedBy = ({ at, byName }: LotMove) => `${formatDateTime(at)} · ${byName ?? `${UNKNOWN}ว่าใคร หรือโปรแกรมทำ`}`
