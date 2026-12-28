// The part of gate 8 about what the person who takes the drug was asked (docs/adr/0039-ask-history-while-selling.md). It does
// not stop a sale and nobody has to say that it was seen (docs/adr/0040-block-warn-or-review-later.md). What the answers mean for the drugs is in drugs.ts.
import { gapsOf } from '../history/answers'
import { isDrugOrHerbal, linesOf } from './kind'
import { say, type Finding, type SaleBill, type SaleFacts } from './sale'

export function askedGate(bill: SaleBill, { codes }: SaleFacts): Finding[] {
  const lines = linesOf(bill, isDrugOrHerbal)
  const gaps = lines.length ? gapsOf(bill.answers, codes) : []
  return gaps.length ? [{ gate: 8, ...say('unknown', 'history_incomplete', null), lines, gaps }] : []
}
