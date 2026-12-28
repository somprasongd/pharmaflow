// What a buyer pays in cash when the shop rounds it down (docs/design/02-flows-rules.md section 2). It is no part of the price: the total
// of the bill, its lines and the VAT stay as they are.
import { isWhole } from './line-price'

/** In satang. A newer server may have more, and those are not known here. */
const steps = [25, 50, 100]

export interface CashToRound {
  /** Of the bill. */
  totalSatang: number
  /** All that is paid in other ways together. */
  otherSatang: number
  /** What the shop set. Anything but one of the steps: it does not round. */
  stepSatang: number | null | undefined
}
/** roundingSatang goes into the bill, and is below 0 when less is paid. All payments together are the total with it. */
export interface RoundedCash { cashSatang: number; roundingSatang: number }

/** Null: it cannot be told, as the amounts are wrong or the other ways pay more than the total. */
export function roundCash({ totalSatang, otherSatang, stepSatang }: CashToRound): RoundedCash | null {
  if (!isWhole(totalSatang, 0) || !isWhole(otherSatang, 0) || otherSatang > totalSatang) return null
  const owed = totalSatang - otherSatang
  const off = steps.includes(stepSatang ?? 0) ? owed % stepSatang! : 0
  return off === 0 || off === owed ? { cashSatang: owed, roundingSatang: 0 } : { cashSatang: owed - off, roundingSatang: -off }
}
