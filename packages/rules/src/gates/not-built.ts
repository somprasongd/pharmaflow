// The gates that have no code yet. A bill that they may be about says so, or drugs would be sold without them and nobody
// would know. Whoever builds one takes its number away here.
import { isDrugOrHerbal, mayHaveIngredient } from './kind'
import { regulatedIn } from './law'
import { say, type Finding, type SaleBill, type SaleFacts, type SaleLine } from './sale'

const ofIngredient = ({ product }: SaleLine) => mayHaveIngredient(product)
/** Where the shop does not sell it, gate 25 says so. */
const ofTramadol = (line: SaleLine, facts: SaleFacts) => facts.sellsTramadol === true && regulatedIn(line, facts).hasTramadol
const ofWarfarin = (line: SaleLine, facts: SaleFacts) => regulatedIn(line, facts).hasWarfarin

const notBuilt: [gates: number[], about: (line: SaleLine, facts: SaleFacts) => boolean][] = [
  // drugs.ts looks for allergies and for the same drug twice, and interactions.ts for interactions. All three stay. 7 goes with the next job of issue 61, when
  // the server sends the interactions to the device and the panel lets a pharmacist go past gate 7. 6 and 8 still have no rules for
  // G6PD, pregnancy, breastfeeding, age and diseases, nor for what a file of a customer says.
  [[6, 7, 8], ofIngredient],
  [[16, 17, 18, 19, 20, 21, 22, 23, 27], ofTramadol],
  [[24], ofWarfarin],
]

const one = (gate: number, lines: number[], by: 'nobody' | null = 'nobody') => ({ gate, ...say('unknown', 'not_built', by), lines })

export function notBuiltGates(bill: SaleBill, facts: SaleFacts): Finding[] {
  // Without a drug it is only told, or nobody could buy calcium until these gates are there. Tramadol and warfarin stop whatever they are in.
  const by = bill.lines.some((l) => isDrugOrHerbal(l.product)) ? 'nobody' : null
  const ofLines = notBuilt.flatMap(([gates, about]) => {
    const lines = bill.lines.flatMap((line, i) => (about(line, facts) ? [i] : []))
    return lines.length ? gates.map((gate) => one(gate, lines, about === ofTramadol || about === ofWarfarin ? 'nobody' : by)) : []
  })
  return facts.isOnCredit === false ? ofLines : [...ofLines, one(13, [])]
}
