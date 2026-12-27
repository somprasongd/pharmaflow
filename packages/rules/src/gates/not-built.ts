// The gates that have no code yet. A bill that they may be about says so, or drugs would be sold without them and nobody
// would know. Whoever builds one takes its number away here.
import { linesOf, mayBeControlled, mayBeDrug, mayBeSpecial } from './kind'
import { say, type Finding, type ProductToSell, type SaleBill, type SaleFacts } from './sale'

const notBuilt: [gates: number[], about: (p: ProductToSell) => boolean][] = [
  [[5], mayBeSpecial],
  // Allergies and interactions are also about herbal products.
  [[6, 7, 8], (p) => mayBeDrug(p) || p.kind === 'herbal'],
  [[9, 26], mayBeControlled],
  // Nothing here says yet what is in a product, so any drug may be tramadol or warfarin.
  [[10, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 27], mayBeDrug],
]

const one = (gate: number, lines: number[]) => ({ gate, ...say('unknown', 'not_built', 'nobody'), lines })

export function notBuiltGates(bill: SaleBill, { isOnCredit }: SaleFacts): Finding[] {
  const ofLines = notBuilt.flatMap(([gates, about]) => {
    const lines = linesOf(bill, about)
    return lines.length ? gates.map((gate) => one(gate, lines)) : []
  })
  return isOnCredit === false ? ofLines : [...ofLines, one(13, [])]
}
