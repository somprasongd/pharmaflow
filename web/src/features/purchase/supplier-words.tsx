import type { LicenseFilter, LicenseStatus, Supplier } from '@/api/api.gen.schemas'
import { StatusBadge } from '@/ui/notice'
import { UNKNOWN } from '@/ui/unknown'

type Badge = [kind: 'done' | 'warn' | 'unknown', text: string]
// Nothing is stopped by them, so they warn and do not look like a stop.
const badges: Record<LicenseStatus, Badge> = {
  valid: ['done', 'ใช้ได้'], expired: ['warn', 'หมดอายุ'], missing: ['warn', 'ไม่มีเลขใบอนุญาต'], expiry_unknown: ['unknown', 'ไม่ทราบวันหมดอายุ'],
}

/** What is known about the licences. One that a newer server knows and this page does not is unknown, never good. */
export function LicenseBadge({ status }: { status: LicenseStatus }) {
  const [kind, text] = badges[status] ?? ['unknown', UNKNOWN]
  return <StatusBadge kind={kind}>{text}</StatusBadge>
}

export const Retired = () => <span className="inline-flex min-h-7 items-center rounded-sm border border-input bg-card px-2 font-display text-sm font-semibold text-foreground">เลิกใช้แล้ว</span>

/** Paid at once is known, and not the same as a number of days that nobody knows. */
export const creditOf = (days: number | null) => (days === null ? UNKNOWN : days === 0 ? 'เงินสด' : `${days} วัน`)

/** Why a supplier in use is in the pending work, and what ends that. */
export const pendingBecause = ({ licenseStatus }: Pick<Supplier, 'licenseStatus'>): [title: string, until: string] | undefined => {
  if (licenseStatus === 'missing') return ['ผู้ขายนี้ไม่มีเลขใบอนุญาต', 'เพิ่มใบอนุญาต']
  if (licenseStatus === 'expiry_unknown') return ['ไม่ทราบวันหมดอายุใบอนุญาตของผู้ขายนี้', 'เพิ่มเลขเดิมพร้อมวันหมดอายุ']
  if (licenseStatus === 'expired') return ['ใบอนุญาตของผู้ขายนี้หมดอายุแล้ว', 'เพิ่มใบใหม่']
  return undefined
}

export const licenseFilters: [LicenseFilter | '', string][] = [['', 'ทุกสถานะ'], ['incomplete', 'ไม่มีเลข หรือไม่ทราบวันหมดอายุ'], ['expired', 'หมดอายุ']]
export type Filters = { license: LicenseFilter | ''; retired: boolean }

/** Anybody can type an address, so what the page has no choice for does not count. */
export function filtersIn(search: string): Filters {
  const typed = new URLSearchParams(search)
  return { license: licenseFilters.find(([license]) => license === typed.get('license'))?.[0] ?? '', retired: typed.get('retired') === 'true' }
}

/** With the question mark, or nothing without a filter. */
export function searchOf({ license, retired }: Filters) {
  const search = new URLSearchParams({ ...(license && { license }), ...(retired && { retired: 'true' }) }).toString()
  return search && `?${search}`
}
