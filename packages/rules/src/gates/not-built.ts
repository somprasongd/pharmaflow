// The gates that have no code yet. A bill that they may be about says so, or drugs would be sold without them and nobody
// would know. Whoever builds one takes its number away here.
import { regulatedIn } from './law'
import { say, type Finding, type SaleBill, type SaleFacts, type SaleLine } from './sale'

/** Where the shop does not sell it, gate 25 says so. */
const ofTramadol = (line: SaleLine, facts: SaleFacts) => facts.sellsTramadol === true && regulatedIn(line, facts).hasTramadol
const ofWarfarin = (line: SaleLine, facts: SaleFacts) => regulatedIn(line, facts).hasWarfarin

const notBuilt: [gates: number[], about: (line: SaleLine, facts: SaleFacts) => boolean][] = [
  [[16, 17, 18, 19, 20, 21, 22, 23, 27], ofTramadol],
  [[24], ofWarfarin],
]

const one = (gate: number, lines: number[]) => ({ gate, ...say('unknown', 'not_built', 'nobody'), lines })

/** Tramadol and warfarin stop whatever they are in. */
export function notBuiltGates(bill: SaleBill, facts: SaleFacts): Finding[] {
  const ofLines = notBuilt.flatMap(([gates, about]) => {
    const lines = bill.lines.flatMap((line, i) => (about(line, facts) ? [i] : []))
    return lines.length ? gates.map((gate) => one(gate, lines)) : []
  })
  return facts.isOnCredit === false ? ofLines : [...ofLines, one(13, [])]
}
