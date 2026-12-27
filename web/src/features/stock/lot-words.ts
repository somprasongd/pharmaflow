import type { ExpiringLot, ExpiringLotPage, ExpiryGroup } from '@/api/api.gen.schemas'
import { formatDate } from '@/ui/dates'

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
