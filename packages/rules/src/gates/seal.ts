// What a bill was when somebody approved it. It finds a bill that changed after that. It does not prove who approved: it
// has no secret, so whoever controls the browser can write one. The PIN and the check on the server do that (issue 41).
import type { TakenLots } from '../lots/take-lots'
import type { PricedBill } from '../price/bill-discount'
import { written } from '../written'
import type { Finding, SaleBill } from './sale'

/** Facts around a line that nobody chose. What follows from the prices is in the answer. A cost would be told to all. */
const notOfTheBill = ['prices', 'unitRetiredAt', 'cost']

/**
 * The bill in writing with every field that it has, also those that these rules do not know, and what the gates said. It
 * has names and answers about health in it, so it never goes into a log or off this device. null: something in it cannot be written.
 */
export function sealOf(bill: SaleBill, priced: PricedBill, taken: TakenLots, findings: readonly Finding[]): string | null {
  const lines = bill.lines.map((line) => Object.fromEntries(Object.entries(line).filter(([field]) => !notOfTheBill.includes(field))))
  // Gate 14 is not the same for everybody who looks at the bill.
  return written([{ ...bill, lines }, priced, taken, findings.filter((f) => f.gate !== 14)])
}
