// The gates that have no code yet. A bill that they may be about says so, or drugs would be sold without them and nobody
// would know. Whoever builds one takes its number away here.
import { isDrugOrHerbal, mayHaveIngredient } from './kind'
import { regulatedIn, takesWarfarin } from './law'
import { say, type Finding, type SaleBill, type SaleFacts, type SaleLine } from './sale'

/** Before anything is sold to somebody who takes it, a pharmacist asks of bleeding, of a blow to the head and of the INR, and nobody else may press that
 *  (docs/design/02-flows-rules.md section 11, docs/adr/0040-block-warn-or-review-later.md). There is no place to say so yet. */
const ofWarfarinUser = ({ product }: SaleLine, facts: SaleFacts, bill: SaleBill) => mayHaveIngredient(product) && takesWarfarin(bill, facts) !== null
/** Where the shop does not sell it, gate 25 says so. */
const ofTramadol = (line: SaleLine, facts: SaleFacts) => facts.sellsTramadol === true && regulatedIn(line, facts).hasTramadol
const ofWarfarin = (line: SaleLine, facts: SaleFacts) => regulatedIn(line, facts).hasWarfarin

const notBuilt: [gates: number[], about: (line: SaleLine, facts: SaleFacts, bill: SaleBill) => boolean][] = [
  [[8], ofWarfarinUser],
  [[16, 17, 18, 19, 20, 21, 22, 23, 27], ofTramadol],
  [[24], ofWarfarin],
]

const one = (gate: number, lines: number[], by: 'nobody' | null = 'nobody') => ({ gate, ...say('unknown', 'not_built', by), lines })

export function notBuiltGates(bill: SaleBill, facts: SaleFacts): Finding[] {
  // Without a drug it is only told, or nobody could buy calcium until these gates are there. Tramadol and warfarin stop whatever they are in.
  const by = bill.lines.some((l) => isDrugOrHerbal(l.product)) ? 'nobody' : null
  const ofLines = notBuilt.flatMap(([gates, about]) => {
    const lines = bill.lines.flatMap((line, i) => (about(line, facts, bill) ? [i] : []))
    return lines.length ? gates.map((gate) => one(gate, lines, about === ofTramadol || about === ofWarfarin ? 'nobody' : by)) : []
  })
  return facts.isOnCredit === false ? ofLines : [...ofLines, one(13, [])]
}
