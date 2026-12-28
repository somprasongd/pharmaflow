import { roundCash } from '@pharmaflow/rules'
import type { CheckedCart } from './cart-check'

// How a bill is paid, in cash and in other ways (test/scenarios/PAY-01.md, from S40 on). The server checks the same (BIL-01/S72).

const otherWays = ['promptpay', 'transfer', 'card', 'other'] as const
export type OtherWay = (typeof otherWays)[number]
export const isOtherWay = (method: string): method is OtherWay => (otherWays as readonly string[]).includes(method)

/** amount: in satang. channel: as the shop calls it. */
export interface OtherPaid { method: OtherWay; channel: string; amount: number; reference: string | null }
/** The server takes no more for one bill, and cash is one of them. */
export const mostPayments = 10
/** Of a reference, in letters. */
export const longestReference = 100

interface ToCount { checked: Pick<CheckedCart, 'checked'>; around: { cashRounding?: number | null } }
/** What is left for cash, rounded as the shop does. null: the other ways pay more than the total, or something is no amount. */
export const cashFor = ({ checked, around }: ToCount, others: readonly { amount: number }[]) =>
  roundCash({ totalSatang: checked.checked.priced?.totalSatang ?? NaN, otherSatang: others.reduce((n, { amount }) => n + amount, 0), stepSatang: around.cashRounding })
/** Whether as much is paid in cash with what is known now. */
export const isSameCash = (was: ToCount, now: ToCount, others: readonly { amount: number }[]) => JSON.stringify(cashFor(was, others)) === JSON.stringify(cashFor(now, others))
