import type { BillReturn, BillReturnable, BillReturnedPayment, BillReturnLine } from '@/api/api.gen.schemas'

// What a customer gets back (test/scenarios/BIL-03.md, S41 to S48, S57 to S59 and S99), for the page of bills and for a device without its server.

/** What of a bill counts for its money: see BillReturns in api/openapi.yaml. */
interface Back { paidSatang: number | null; cashStepSatang: number; returns: readonly Pick<BillReturn, 'amountSatang'>[] }
type Sold = Pick<BillReturnable, 'line' | 'qtyBase' | 'netSatang' | 'returnedNoLotQty'> & { lots: readonly { returnedQty: number }[] }

/** Null: nobody knows of one of them. */
export const refundedOf = (returns: Back['returns']) => returns.reduce<number | null>((sum, { amountSatang }) => (sum === null || amountSatang === null ? null : sum + amountSatang), 0)
/** What the customer gets when these come back too, in satang, just as comesTo of internal/modules/sale/returns.go. Null: nobody knows. */
export function comesTo({ lines, paidSatang, returns }: Pick<Back, 'paidSatang' | 'returns'> & { lines: readonly Sold[] }, parts: readonly Pick<BillReturnLine, 'line' | 'qty'>[]): number | null {
  const refunded = refundedOf(returns)
  if (paidSatang === null || refunded === null) return null
  let [sum, isAll] = [0, true]
  for (const { line, qtyBase, netSatang, lots, returnedNoLotQty = 0 } of lines) {
    if (!qtyBase || netSatang === null) return null
    const back = lots.reduce((n, { returnedQty }) => n + returnedQty, returnedNoLotQty) + parts.reduce((n, p) => n + (p.line === line ? p.qty : 0), 0)
    sum += Number((BigInt(netSatang) * BigInt(back)) / BigInt(qtyBase)) // rounded down
    isAll &&= back === qtyBase
  }
  return Math.max(0, (isAll || sum > paidSatang ? paidSatang : sum) - refunded) // the cash of before may have been raised by more
}
/** The same money with its cash raised by up, so that there are coins for it, just as cashUp of internal/modules/sale/returns.go. Never more in all than they paid. */
export function inCoins(payments: readonly BillReturnedPayment[], { paidSatang, cashStepSatang: step, returns }: Back) {
  const [cash, all] = [payments.filter(({ method }) => method === 'cash'), payments].map((some) => some.reduce((sum, { amountSatang }) => sum + amountSatang, 0)) as [number, number]
  const [off, refunded] = [cash % step, refundedOf(returns)]
  const up = off && paidSatang !== null && refunded !== null ? Math.max(0, Math.min(step - off, paidSatang - refunded - all)) : 0
  const first = payments.findIndex(({ method }) => method === 'cash')
  return { up, payments: payments.map((each, i) => (i === first ? { ...each, amountSatang: each.amountSatang + up } : each)) }
}
