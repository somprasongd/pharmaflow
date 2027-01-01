// Every gate before payment at once (docs/design/02-flows-rules.md section 1), and what still stops the bill after somebody
// approved it. No answer means that a sale is safe.
import { takeLots, type TakenLots } from '../lots/take-lots'
import { priceBill, type PricedBill } from '../price/bill-discount'
import { isText } from '../history/answers'
import { isObject, isWhole } from '../price/line-price'
import { askedGate } from './asked'
import { interactionGates } from './interactions'
import { kindGate, notForSale } from './kind'
import { drugGates } from './drugs'
import { lawGates } from './law'
import { limitGate } from './limit'
import { costGate, discountGate, toldOf } from './money'
import { namesGate } from './names'
import { notBuiltGates } from './not-built'
import { fileGates } from './on-file'
import { patientGates } from './patient'
import { isPharmacistHere, mayDo, pharmacistGates } from './pharmacist'
import { say, type Finding, type SaleBill, type SaleFacts } from './sale'
import { sealOf, whyLost, type Seal } from './seal'
import { stockGates } from './stock'
import { warfarinGate } from './warfarin'

export interface CheckedSale {
  /** The worst of what was found. nothing_found: no warning from the data that there is. */
  outcome: 'blocked' | 'unknown' | 'warning' | 'nothing_found'
  /** In the order of the document. */
  findings: Finding[]
  /** What the gates went by, for the screen. null: the bill cannot be read. */
  priced: PricedBill | null
  taken: TakenLots | null
  /** What an approval is for (seal.ts). null: it cannot be approved. */
  seal: Seal | null
}

/** Somebody approved these gates of the bill that had this seal. Each of them holds or is lost by itself (whyLost). */
export interface Approval {
  seal: Seal; staffId: number; gates: readonly number[]
  /** Why, in the words of that person. Gates 6 and 7 need it. It may tell what somebody answered, so it is kept and sent as an answer is (ADR 0039). */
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
  const ofDrugs = [...drugGates(bill, facts), ...interactionGates(bill, facts), ...patientGates(bill, facts)]
  const ofWarfarin = warfarinGate(bill, facts)
  const findings = [...notForSale(bill), ...shiftGate(facts), ...kindGate(bill), ...pharmacistGates(bill, facts), ...ofDrugs, ...fileGates(bill, facts, [...ofDrugs, ...ofWarfarin]), ...lawGates(bill, facts), ...limitGate(bill, facts), ...askedGate(bill, facts), ...ofWarfarin, ...namesGate(bill), ...stockGates(bill, facts, toTake), ...costGate(bill, facts, told), ...discountGate(priced, told, facts), ...notBuiltGates(bill, facts)]
    .toSorted((a, b) => (a.gate ?? 0) - (b.gate ?? 0))
  const outcome = (['blocked', 'unknown', 'warning'] as const).find((o) => findings.some((f) => f.outcome === o)) ?? 'nothing_found'
  return { outcome, findings, priced, taken, seal: sealOf(bill, facts, priced, taken, findings) }
}

/** What nobody approved, of a bill as it is now. */
export interface Left {
  /** Has to be put right or approved before payment. Empty: go on. */
  stops: Finding[]
  /** Discounts that the owner gets to see later. An approval takes them off, and nobody has to give one. */
  listed: Finding[]
}

export function leftOf(bill: SaleBill, facts: SaleFacts, approvals: readonly Approval[]): Left {
  const { findings, seal } = checkSale(bill, facts)
  const all = Array.isArray(approvals) ? (approvals as Approval[]).filter((a) => isObject(a) && Array.isArray(a.gates)) : []
  const left = findings.filter((f) => f.by !== null && !all.some((a) => a.gates.includes(f.gate!) && mayRelease(a, f, facts) && whyLost(a.seal, seal, f.gate!) === null))
  return { stops: left.filter((f) => f.outcome !== 'warning'), listed: left.filter((f) => f.outcome === 'warning' && f.gate === 15) }
}
export const whatStops = (...of: Parameters<typeof leftOf>) => leftOf(...of).stops

/** The other gates are not approved: something in the bill or around it has to change. */
function mayRelease({ staffId, reason }: Approval, { gate, outcome, by }: Finding, facts: SaleFacts) {
  if (gate === 15) return by !== 'nobody' && mayDo(staffId, facts.staff, 'mayExceedDiscount')
  return outcome === 'blocked' && (gate === 4 || gate === 8 || ((gate === 6 || gate === 7) && isText(reason) && mayDo(staffId, facts.staff, 'mayOverrideSafety'))) && isPharmacistHere(staffId, facts)
}

/** Gate 1. It stops nothing: a shift that is not open begins with the payment, with an amount in the drawer that nobody knows. */
function shiftGate({ needsShift, isShiftOpen }: SaleFacts): Finding[] {
  if (needsShift === false || isShiftOpen === true) return []
  return [{ gate: 1, ...(isShiftOpen === false ? say('warning', 'shift_closed', null) : say('unknown', 'shift_unknown', null)), lines: [] }]
}

const isRight = (bill: SaleBill) =>
  isObject(bill) && typeof bill.id === 'string' && bill.id !== '' && isWhole(bill.rulesVersion, 1) && isWhole(bill.sellerId, 1) && Array.isArray(bill.lines) && bill.lines.length > 0 && [...bill.lines].every((l) => isObject(l) && isObject(l.product))
