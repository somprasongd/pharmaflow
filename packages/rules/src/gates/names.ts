// Gate 9: who gets a dangerous or specially controlled drug, for the label, and who buys it, for the books of the law. It is
// only told, as the owner ordered (docs/adr/0039-ask-history-while-selling.md).
import { isText } from '../history/answers'
import { linesOf, mayBeControlled } from './kind'
import { say, type Finding, type SaleBill } from './sale'

export function namesGate(bill: SaleBill): Finding[] {
  const lines = linesOf(bill, mayBeControlled)
  if (!lines.length) return []
  const missing = [...(isText(bill.receiver) ? [] : ['no_receiver']), ...(bill.isForAnother === true && !isText(bill.buyer) ? ['no_buyer'] : [])]
  return missing.map((because) => ({ gate: 9, ...say('warning', because, null), lines }))
}
