// Every gate before payment at once (docs/design/02-flows-rules.md section 1), and what still stops the bill after somebody
// approved it. No answer means that a sale is safe.
import { takeLots, type TakenLots } from '../lots/take-lots'
import { priceBill, type PricedBill } from '../price/bill-discount'
import { isText } from '../history/answers'
import { isObject, isWhole } from '../price/line-price'
import { askedGate } from './asked'
import { kindGate, notForSale } from './kind'
import { drugGates } from './drugs'
import { costGate, discountGate, toldOf } from './money'
import { namesGate } from './names'
import { notBuiltGates } from './not-built'
import { isPharmacistHere, mayDo, pharmacistGates } from './pharmacist'
import { say, type Finding, type SaleBill, type SaleFacts } from './sale'
import { sealOf } from './seal'
import { stockGates } from './stock'

export interface CheckedSale {
  /** The worst of what was found. nothing_found: no warning from the data that there is. */
  outcome: 'blocked' | 'unknown' | 'warning' | 'nothing_found'
  /** In the order of the document. */
  findings: Finding[]
  /** What the gates went by, for the screen. null: the bill cannot be read. */
  priced: PricedBill | null
  taken: TakenLots | null
  /** What an approval is for (seal.ts). null: it cannot be approved. */
  seal: string | null
}

/** Somebody approved these gates of the bill that had this seal. */
export interface Approval {
  seal: string; staffId: number; gates: readonly number[]
  /** Why, in the words of that person. Gate 6 needs it. It may tell what somebody answered, so it is kept and sent as an answer is (ADR 0039). */
  reason?: string
}

export function checkSale(bill: SaleBill, facts: SaleFacts): CheckedSale {
  if (!isRight(bill) || !isObject(facts)) return { outcome: 'unknown', findings: [{ gate: null, ...say('unknown', 'wrong_input', 'nobody'), lines: [] }], priced: null, taken: null, seal: null }
  const { lines, isMember, discount } = bill
  const { today, lots } = facts
  const toPrice = { ...facts, lines, isMember, discount }
  const priced = priceBill(toPrice)
  const told = toldOf(toPrice, priced)
  const toTake = lines.map(({ productId, quantity, baseUnits, picked }) => ({ productId, quantity: isWhole(quantity, 1) && isWhole(baseUnits, 1) ? quantity * baseUnits : NaN, picked }))
  const taken = takeLots({ today, lots, lines: toTake })
  const findings = [...notForSale(bill), ...shiftGate(facts), ...kindGate(bill), ...pharmacistGates(bill, facts), ...drugGates(bill, facts), ...askedGate(bill, facts), ...namesGate(bill), ...stockGates(bill, facts, toTake), ...costGate(bill, facts, told), ...discountGate(priced, told), ...notBuiltGates(bill, facts)]
    .toSorted((a, b) => (a.gate ?? 0) - (b.gate ?? 0))
  const outcome = (['blocked', 'unknown', 'warning'] as const).find((o) => findings.some((f) => f.outcome === o)) ?? 'nothing_found'
  return { outcome, findings, priced, taken, seal: sealOf(bill, priced, taken, findings) }
}

/** What has to be put right or approved before payment. Empty: go on. Warnings do not stop, but the screen shows them. Those of gate 8 have to be seen by somebody first. */
export function whatStops(bill: SaleBill, facts: SaleFacts, approvals: readonly Approval[]): Finding[] {
  const { findings, seal } = checkSale(bill, facts)
  const ofThis = Array.isArray(approvals) ? (approvals as Approval[]).filter((a) => isObject(a) && seal !== null && a.seal === seal && Array.isArray(a.gates)) : []
  return findings.filter((f) => (f.outcome !== 'warning' || f.gate === 8) && f.by !== null && !ofThis.some((a) => a.gates.includes(f.gate!) && mayRelease(a, f, bill, facts, findings)))
}

/** The other gates are not approved: something in the bill or around it has to change. */
function mayRelease({ staffId, gates, reason }: Approval, { gate, outcome, because }: Finding, { sellerId }: SaleBill, facts: SaleFacts, findings: readonly Finding[]) {
  // Whoever sells saw the warnings and that not all was asked, or a pharmacist approved the whole bill: all that waits for somebody, and this.
  // The rest of gate 8 has no rules yet, and nobody skips that.
  if (because === 'history_incomplete' || (gate === 8 && outcome === 'warning')) return staffId === sellerId || (isPharmacistHere(staffId, facts) && findings.every((f) => f.outcome !== 'blocked' || (f.gate !== 4 && f.gate !== 6 && f.gate !== 15) || gates.includes(f.gate)))
  if (outcome !== 'blocked') return false
  if (gate === 4) return isPharmacistHere(staffId, facts)
  if (gate === 6) return isPharmacistHere(staffId, facts) && isText(reason)
  return gate === 15 && mayDo(staffId, facts.staff, 'mayExceedDiscount')
}

/** Gate 1. */
function shiftGate({ needsShift, isShiftOpen }: SaleFacts): Finding[] {
  if (needsShift === false || isShiftOpen === true) return []
  return [{ gate: 1, ...(isShiftOpen === false ? say('blocked', 'shift_closed', 'seller') : say('unknown', 'shift_unknown', 'seller')), lines: [] }]
}

const isRight = (bill: SaleBill) =>
  isObject(bill) && typeof bill.id === 'string' && bill.id !== '' && isWhole(bill.rulesVersion, 1) && isWhole(bill.sellerId, 1) && Array.isArray(bill.lines) && bill.lines.length > 0 && [...bill.lines].every((l) => isObject(l) && isObject(l.product))
