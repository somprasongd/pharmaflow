// The part of gate 8 about what the person who takes the drug was asked (docs/adr/0039-ask-history-while-selling.md). It does
// not stop a sale: whoever sells says once that it was seen, and with herbs alone it is only told. What the answers mean for the drugs has no rules yet (issue 339).
import { gapsOf } from '../history/answers'
import { isDrugOrHerbal, linesOf, mayBeDrug } from './kind'
import { say, type Finding, type SaleBill, type SaleFacts } from './sale'

export function askedGate(bill: SaleBill, { codes }: SaleFacts): Finding[] {
  const lines = linesOf(bill, isDrugOrHerbal)
  const by = linesOf(bill, mayBeDrug).length ? 'seller' : null
  const gaps = lines.length ? gapsOf(bill.answers, codes) : []
  return gaps.length ? [{ gate: 8, ...say('unknown', 'history_incomplete', by), lines, gaps }] : []
}
