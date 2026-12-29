import { isPharmacistHere, wholeOf, whyLost, type Approval, type Finding, type Lost, type Seal } from '@pharmaflow/rules'
import { approvedText, isInTime, type Proof, type Proven, type ToApprove } from './approval'
import type { Around, Cart } from './cart'
import { checkCart, type CheckedCart } from './cart-check'
import type { TriedToApprove } from './unlock-store'

// Somebody confirms a bill with a PIN before payment (test/scenarios/POS-02.md, from S69 on). What an approval is for has
// the answers about health in it (seal.ts), so it stays in memory: it is never kept on the device and never in a log.

/** proof: the PIN is right, and only then. Null: it was for nothing that is approved. pausedSeconds: after too many wrong ones. cannot: nobody knows
 *  whether it is right, and why in words, when somebody can do something about it. */
export type PinAnswer = { proof: Proof | null } | 'wrong' | 'cannot' | { cannot: string } | { pausedSeconds: number }
/** its: what the PIN is for. Null: it approves nothing, as in toApprove. */
export type CheckPin = (staffId: number, pin: string, its: ToApprove | null, signal: AbortSignal) => Promise<PinAnswer>
/** What a screen may say of it. now: by the clock that until goes by. */
export function answerOf(its: TriedToApprove<Proof | null>, now = Date.now()): PinAnswer {
  if (its.is === 'paused') return { pausedSeconds: Math.max(1, Math.ceil((its.until - now) / 1000)) }
  return its.is === 'approved' ? { proof: its.proof } : its.is === 'wrong' ? 'wrong' : 'cannot'
}

/** All of a result that is shown or acted on, and what is in the drugs. The time in it goes on without changing anything. It has the name of the receiver in it: never log it. */
export const contentOf = ({ checked: { seal, findings }, stops, listed, changes, raised, wrongLots, isSeller, mayPay, inHand, mayPayInDate }: CheckedCart) => JSON.stringify([seal?.whole, seal?.drugs, findings, stops, listed, changes, raised, wrongLots, isSeller, mayPay, inHand, mayPayInDate])

/** Everything that somebody may still approve, whether it stops the bill or not. */
export const openOf = ({ stops, listed }: Pick<CheckedCart, 'stops' | 'listed'>) => [...stops, ...listed]
/** Those of these gates that somebody can release. A discount without an amount is for nobody. */
export const waiting = (stops: readonly Finding[], ...gates: number[]) => stops.filter((f) => f.by !== 'nobody' && gates.includes(f.gate ?? 0))
export const isIn = (all: readonly Finding[], f: Finding) => all.some((each) => JSON.stringify(each) === JSON.stringify(f))

export const withDuty = <Its extends Around>(around: Its, ids: readonly number[]): Its =>
  ids.length ? { ...around, onDuty: [...new Set([...(Array.isArray(around.onDuty) ? (around.onDuty as number[]) : []), ...ids])] } : around

/** pins: when each person last gave a PIN for a bill of their own on this device. Nobody else's counts for whoever sells now. */
export function withPins<Its extends Around>(around: Its, pins: Readonly<Record<number, number>>): Its {
  const { at, person } = around
  const [mine, before] = [pins[person.id], person.sellerPinAt]
  // The other one may be newer. One that is later than now is of a clock that was wrong.
  if (mine === undefined || (before !== null && before > mine && before <= at)) return around
  return { ...around, person: { ...person, sellerPinAt: mine } }
}

/** Whoever goes past what a drug may do to the person who takes it says why: an allergy, or two that must not be taken together. */
export const gatesWithReason: readonly number[] = [6, 7]
/** What a pharmacist confirms. */
export const gatesOfDrugs: readonly number[] = [4, ...gatesWithReason, 8]

/** The same as in the rules (isText): not only spaces. Of health too: it stays with the approval, and is never kept or logged. */
export const isReason = (words: string) => /[^\s\p{C}]/u.test(words)

/** What comes of the PIN of this person. approval null: the bill would not be as it was seen. */
function tryAs(cart: Cart, around: Around, staffId: number, was: CheckedCart, approvals: readonly Approval[], reason: string) {
  const { bill, checked: { priced, taken, findings } } = was
  const isOwn = staffId === cart.sellerId
  const pinned = isOwn ? withPins(around, { [staffId]: around.at }) : around
  const onDuty = withDuty(pinned, [staffId])
  const goesOnDuty = waiting(was.stops, 3, ...gatesOfDrugs).length > 0 && !isPharmacistHere(staffId, around) && isPharmacistHere(staffId, onDuty)
  const now = goesOnDuty ? onDuty : pinned
  const { checked: { seal, findings: left } } = now === around ? was : checkCart(cart, now)
  // Gate 4 may go as well when it only waited for the PIN of whoever sells.
  const isAsSeen = seal?.whole === was.checked.seal?.whole || (priced && taken && seal?.whole === wholeOf(bill, priced, taken, findings.filter((f) => f.gate !== 3 && !(isOwn && f.gate === 4))))
  const all: Approval | null = isAsSeen && seal ? { seal, staffId, gates: [...gatesOfDrugs, 15], reason } : null
  const after = checkCart(cart, now, all ? [...approvals, all] : approvals)
  const confirms = openOf(was).filter((f) => !isIn(openOf(after), f))
  // Only what this PIN releases, which is what the panel says: not what somebody else confirmed, nor what this person may not.
  const gates = all?.gates.filter((gate) => waiting(left, gate).length && waiting(confirms, gate).length) ?? []
  const approval: Approval | null = all && { seal: all.seal, staffId, gates, ...(gates.some((gate) => gatesWithReason.includes(gate)) && { reason }) }
  return { goesOnDuty, approval, mayPay: after.mayPay, confirms }
}

export interface Approver {
  staffId: number
  goesOnDuty: boolean
  /** What does not stop the bill any more after it, with a reason where one is needed, and the discounts that the owner does not have to see then. */
  confirms: readonly Finding[]
  /** One PIN is not enough: the pharmacist goes on duty with it, and then has to see what changed. */
  isTwice: boolean
  /** The bill still cannot be paid after it, whatever the reason. */
  isNotAll: boolean
}

/** Who can release something that waits for a person, by what this device knows now. was: of this cart, with these approvals. */
export function approversOf(cart: Cart, around: Around, was: CheckedCart, approvals: readonly Approval[] = []): Approver[] {
  if (!was.isSeller || !waiting(openOf(was), 3, ...gatesOfDrugs, 15).length || !Array.isArray(around.staff)) return []
  return [...new Set((around.staff as Around['staff']).map((s) => s?.id))].filter((id) => typeof id === 'number').flatMap((staffId) => {
    const { goesOnDuty, approval, mayPay, confirms } = tryAs(cart, around, staffId, was, approvals, 'any')
    return waiting(confirms, 3, ...gatesOfDrugs, 15).length ? [{ staffId, goesOnDuty, confirms, isTwice: !approval, isNotAll: !mayPay }] : []
  })
}

/** approval without a proof: it is for no gate, as the PIN only put somebody on duty. */
export interface Approved { refused: 'changed' | 'not_allowed' | 'no_reason' | null; goesOnDuty: boolean; approval: Proven | (Approval & { proof: null }) | null }

/** Before the PIN of this person: what it is sealed for. shown: as in approveAs. Null: it approves nothing, as when somebody only goes on duty with it. */
export function toApprove(cart: Cart, around: Around, staffId: number, shown: CheckedCart, approvals: readonly Approval[] = []): ToApprove | null {
  const gates = tryAs(cart, around, staffId, shown, approvals, 'any').approval?.gates ?? []
  return gates.length ? { content: approvedText(shown, staffId, gates), at: around.at } : null
}

/** After the PIN was right. shown: what was on the screen when that person began with it, and only that is confirmed. proof: of the PIN, which counts only for
 *  the very bill that it was sealed for. Null: there is none, and then nothing is approved. reason: gates 6 and 7 need one. */
export function approveAs(cart: Cart, around: Around, staffId: number, shown: CheckedCart, proof: Proof | null, approvals: readonly Approval[] = [], reason = ''): Approved {
  const now = checkCart(cart, around, approvals)
  const refuse = (refused: Approved['refused']) => ({ refused, goesOnDuty: false, approval: null })
  if (contentOf(now) !== contentOf(shown)) return refuse('changed')
  const its = approversOf(cart, around, now, approvals).find((a) => a.staffId === staffId)
  if (!its) return refuse('not_allowed')
  if (waiting(its.confirms, ...gatesWithReason).length && !isReason(reason)) return refuse('no_reason')
  const { goesOnDuty, approval } = tryAs(cart, around, staffId, now, approvals, reason.trim())
  if (!approval?.gates.length) return proof ? refuse('changed') : { refused: null, goesOnDuty, approval: approval && { ...approval, proof: null } }
  return proof && approvedText(now, staffId, approval.gates) === proof.content ? { refused: null, goesOnDuty, approval: { ...approval, proof } } : refuse('changed')
}

/** Why the last approval of each does not hold any more. The two are lost one without the other. null: it was not lost. unsure: it does not count, and
 *  not because of the bill. time: isInTime. */
export interface Losses { drugs: Lost | 'time' | 'unsure' | null; discount: Lost | 'time' | 'unsure' | null }
export const noLosses: Losses = { drugs: null, discount: null }

/** The approvals without the gates that they do not hold for any more. The same ones, when that is none. at: the time by which the bill is sold now. */
export function stillHeld(approvals: readonly Proven[], now: Seal | null, before: Losses, at: number): { approvals: readonly Proven[]; lost: Losses } {
  const lostBy = (its: Proven, gate: number): Lost | 'time' | null => (isInTime(its, at) ? whyLost(its.seal, now, gate) : 'time')
  const gone = approvals.flatMap((its) => its.gates.flatMap((gate) => { const why = lostBy(its, gate); return why ? [{ why, isDiscount: gate === 15 }] : [] }))
  if (!gone.length) return { approvals, lost: before }
  const held = approvals.map((a) => ({ ...a, gates: a.gates.filter((gate) => lostBy(a, gate) === null) })).filter((a) => a.gates.length)
  // While that of somebody else holds, nothing is lost.
  const last = (isDiscount: boolean, was: Losses['drugs']) => (has(held, isDiscount) ? null : gone.findLast((g) => g.isDiscount === isDiscount)?.why ?? was)
  return { approvals: held, lost: { drugs: last(false, before.drugs), discount: last(true, before.discount) } }
}
const has = (approvals: readonly Approval[], isDiscount: boolean) => approvals.some((a) => a.gates.some((gate) => (gate === 15) === isDiscount))

/** Whoever went off duty confirms no drug any more, also when they come back. onDuty: as in Around. When that is not known nothing goes. */
export function withoutLeft(approvals: readonly Proven[], onDuty: unknown): readonly Proven[] {
  const isLeft = ({ staffId, gates }: Proven) => Array.isArray(onDuty) && !onDuty.includes(staffId) && gates.some((gate) => gatesOfDrugs.includes(gate))
  return approvals.some(isLeft) ? approvals.map((a) => (isLeft(a) ? { ...a, gates: a.gates.filter((gate) => !gatesOfDrugs.includes(gate)) } : a)).filter((a) => a.gates.length) : approvals
}

/** For a gate that waits although there is an approval that holds for the bill: whoever gave it may not any more, such as when their post ended. */
export const lossesNow = (approvals: readonly Approval[], { drugs, discount }: Losses): Losses =>
  ({ drugs: drugs ?? (has(approvals, false) ? 'unsure' : null), discount: discount ?? (has(approvals, true) ? 'unsure' : null) })

/** What changed while somebody gave a PIN. around: something else than the lots, such as a price, the day or who is on duty. */
export type Changed = 'lots' | 'around'
export const changedBy = (was: CheckedCart['checked']['taken'], is: CheckedCart['checked']['taken']): Changed => (JSON.stringify(was) === JSON.stringify(is) ? 'around' : 'lots')
