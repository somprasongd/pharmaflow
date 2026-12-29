// Gates 3 and 4: a pharmacist for dangerous and specially controlled drugs.
import { dayNumber, isDay } from '../lots/take-lots'
import { isObject, isWhole } from '../price/line-price'
import { linesOf, mayBeControlled } from './kind'
import { say, type DutyFacts, type Finding, type Post, type SaleBill, type SaleFacts, type Staff } from './sale'

const halfHour = 30 * 60_000

/** docs/design/04-legal.md section 4: a substitute is notified before the first day, and stays 60 days at most. */
function holds(post: Post, today: string) {
  if (!isObject(post) || !isDay(today) || !isDay(post.startsOn) || post.startsOn > today) return false
  const { type, startsOn, endsOn, notifiedOn } = post
  if (endsOn !== null && (!isDay(endsOn) || endsOn < today)) return false
  if (type === 'in_charge') return true
  return type === 'substitute' && endsOn !== null && dayNumber(endsOn) - dayNumber(startsOn) < 60 && notifiedOn !== null && isDay(notifiedOn) && notifiedOn < startsOn
}

/** May hand over such drugs here and now: a pharmacist, on duty on this device, in charge of this shop or standing in. */
export function isPharmacistHere(id: number, { staff, onDuty, posts, today }: DutyFacts) {
  return mayDo(id, staff, 'mayDispense') && Array.isArray(onDuty) && onDuty.includes(id) && Array.isArray(posts) && posts.some((p: Post) => holds(p, today) && p.staffId === id)
}

export function mayDo(id: number, staff: SaleFacts['staff'], right: Exclude<keyof Staff, 'id'>) {
  const these = Array.isArray(staff) ? staff.filter((s) => isObject(s) && s.id === id) : []
  return these.length === 1 && these[0][right] === true
}

export function pharmacistGates(bill: SaleBill, facts: SaleFacts): Finding[] {
  const lines = linesOf(bill, mayBeControlled)
  if (!lines.length) return []
  const { onDuty, posts, at, sellerPinAt, asksPinAgain } = facts
  const duty = !Array.isArray(onDuty) ? say('unknown', 'duty_unknown', 'pharmacist')
    : !onDuty.length ? say('blocked', 'nobody_on_duty', 'pharmacist')
    : !Array.isArray(posts) ? say('unknown', 'posts_unknown', 'pharmacist')
    : onDuty.some((id) => isPharmacistHere(id, facts)) ? null
    : say('blocked', 'nobody_in_charge_on_duty', 'pharmacist')
  const isPinNew = sellerPinAt !== null && isWhole(sellerPinAt, 0) && isWhole(at, sellerPinAt) && at - sellerPinAt <= halfHour
  const seller = !isPharmacistHere(bill.sellerId, facts) ? say('blocked', 'needs_pharmacist', 'pharmacist')
    : asksPinAgain !== true || isPinNew ? null
    : say('blocked', 'pin_too_old', 'pharmacist')
  return [...(duty ? [{ gate: 3, ...duty, lines }] : []), ...(seller ? [{ gate: 4, ...seller, lines }] : [])]
}
