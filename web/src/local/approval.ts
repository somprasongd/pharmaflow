import { whyLost, type Approval, type Seal } from '@pharmaflow/rules'
import type { CheckedCart } from './cart-check'
import { numbersFor } from './new-product'
import { prescribedIn } from './prescription'

// What people approved with their PIN, as the server compares it with the bill (test/scenarios/OFF-01.md, from S279 on, and BIL-01.md, from S170 on).
// internal/modules/sale/approvals.go reads it, and test/cases/sent-bill.json holds both to the same. Bills are never deleted there, so no
// answer, name, warning or reason may get in here (ADR 0039). Why somebody went past a gate goes next to the bill, and the server keeps it apart.

/** event: the event_id of the PIN. content: the very text whose hash that is sealed for. It goes with the bill as it is. at: when, as in ToApprove. isDuty: this device put them on duty with it. */
export interface Proof extends ToApprove { event: string }
export interface Proven extends Approval { proof: Proof }
/** Before the PIN. at: the time by which the bill is sold, which the server compares the two by. isDuty: whoever gives it also goes on duty with it, or neither comes of it. */
export interface ToApprove { content: string; at: number; isDuty?: true }
/** In a bill. gates: those of content for which it still holds. */
export interface SentApproval { event: string; staff: number; gates: number[]; content: string }

/** Next to a bill, and no part of it. Of health, so it is here only until the server has the bill. code: of one that is ready. text: typed. */
export interface SentReason { event: string; gates: number[]; code: string | null; text: string | null }
/** Whoever goes past what a drug may do to the person who takes it says why: an allergy, or two that must not be taken together. */
export const gatesWithReason: readonly number[] = [6, 7]
/** Why a pharmacist goes past one of them, in one press. A pharmacist writes them (docs/design/02-flows-rules.md section 1), and none has: never make one up. The server
 *  keeps the code, which never gets other words. */
export const readyReasons: readonly { code: string; words: string }[] = []

/** The server reads no more of one bill. */
export const mostApprovals = 10
/** And counts none that is older than this when the bill is sold, or so much later than that: the time goes back once the server says that this device was ahead. */
export const [longestApproved, mostAhead] = [24 * 3_600_000, 5 * 60_000]
/** at: the time by which the bill is sold now. */
export const isInTime = ({ proof }: Proven, at: number) => at - proof.at <= longestApproved && proof.at - at <= mostAhead

type Sold = Pick<CheckedCart, 'cart' | 'bill' | 'checked'>
export const discountOf = ({ cart: { discount } }: Sold) =>
  discount && { satang: 'satang' in discount.how ? discount.how.satang : null, share: 'share' in discount.how ? discount.how.share : null, by: discount.by }
export const overrideOf = ({ cart, bill }: Sold, i: number) => {
  const override = bill.lines[i]!.overrideSatang
  return { override, overrideBy: override === null ? null : (cart.lines[i]!.given?.by ?? null) }
}

/** Each field is named here, and the server cannot read it with one more or one less. */
export function approvedText(its: Sold, staffId: number, gates: readonly number[]) {
  const { bill, checked } = its
  const prescribed = prescribedIn(bill)
  const lines = bill.lines.map((l, i) => ({ ...numbersFor(l.productId, l.unitId), factor: l.baseUnits, qty: l.quantity, ...overrideOf(its, i) }))
  return JSON.stringify({ billEvent: bill.id, staff: staffId, gates, seller: bill.sellerId, lines, discount: discountOf(its), total: checked.priced?.totalSatang ?? null, ...(prescribed && { prescribed }) })
}

/** What the bill says, with this seal. The last ones when there are too many: a sale never waits for that. */
export const toSend = (approvals: readonly Proven[], now: Seal | null): SentApproval[] =>
  holding(approvals, now).map(({ staffId, held, proof }) => ({ event: proof.event, staff: staffId, gates: held, content: proof.content }))
/** Why, for the gates of those that still hold. */
export const reasonsToSend = (approvals: readonly Proven[], now: Seal | null, ready = readyReasons): SentReason[] =>
  holding(approvals, now).flatMap(({ held, proof, reason }) => {
    const [gates, code] = [held.filter((gate) => gatesWithReason.includes(gate)), ready.find(({ words }) => words === reason)?.code ?? null]
    return gates.length && reason ? [{ event: proof.event, gates, code, text: code === null ? reason : null }] : []
  })
const holding = (approvals: readonly Proven[], now: Seal | null) =>
  approvals.map((a) => ({ ...a, held: a.gates.filter((gate) => whyLost(a.seal, now, gate) === null) })).filter(({ proof, held }) => proof && held.length).slice(-mostApprovals)
