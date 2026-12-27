// What a bill was when somebody approved it. It finds a bill that changed after that. It does not prove who approved: it
// has no secret, so whoever controls the browser can write one. The PIN and the check on the server do that (issue 41).
import type { TakenLots } from '../lots/take-lots'
import type { PricedBill } from '../price/bill-discount'
import type { Finding, SaleBill } from './sale'

/** Facts around a line that nobody chose. What follows from the prices is in the answer. A cost would be told to all. */
const notOfTheBill = ['prices', 'unitRetiredAt', 'cost']

/**
 * The bill in writing with every field that it has, also those that these rules do not know, and what the gates said. It
 * has the name of the receiver in it, so it never goes into a log. null: something in it cannot be written.
 */
export function sealOf(bill: SaleBill, priced: PricedBill, taken: TakenLots, findings: readonly Finding[]): string | null {
  const lines = bill.lines.map((line) => Object.fromEntries(Object.entries(line).filter(([field]) => !notOfTheBill.includes(field))))
  // Gate 14 is not the same for everybody who looks at the bill.
  return written([{ ...bill, lines }, priced, taken, findings.filter((f) => f.gate !== 14)])
}

/** Two values that differ never look the same, as with JSON alone, for which NaN is null and undefined is nothing. */
function written(x: unknown): string | null {
  if (typeof x === 'number') return Object.is(x, -0) ? '-0' : String(x)
  if (x === undefined) return 'undefined'
  if (x === null || typeof x === 'string' || typeof x === 'boolean') return JSON.stringify(x)
  if (Array.isArray(x)) return joined(Array.from(x, written), '[', ']')
  if (Object.prototype.toString.call(x) !== '[object Object]') return null
  const fields = Object.entries(x).toSorted(([a], [b]) => (a < b ? -1 : 1))
  return joined(fields.map(([name, value]) => joined([JSON.stringify(name), written(value)], '', '', ':')), '{', '}')
}

const joined = (all: (string | null)[], start: string, end: string, between = ',') => (all.includes(null) ? null : start + all.join(between) + end)
