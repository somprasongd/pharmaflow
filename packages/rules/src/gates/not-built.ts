// The gates that have no code yet. A bill that they may be about says so, or drugs would be sold without them and nobody
// would know. Whoever builds one takes its number away here.
import { isDrugOrHerbal, linesOf, mayBeControlled, mayBeDrug, mayBeSpecial, mayHaveIngredient } from './kind'
import { say, type Finding, type ProductToSell, type SaleBill, type SaleFacts } from './sale'

const notBuilt: [gates: number[], about: (p: ProductToSell) => boolean][] = [
  [[5], mayBeSpecial],
  // drugs.ts looks for allergies and for the same drug twice. Still without rules: interactions, G6PD, pregnancy, breastfeeding, age and diseases,
  // and what a file of a customer says. So all three stay.
  [[6, 7, 8], mayHaveIngredient],
  [[26], mayBeControlled],
  // These do not look yet at what is in a product, so any drug may be tramadol or warfarin.
  [[10, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 27], mayBeDrug],
]

const one = (gate: number, lines: number[], by: 'nobody' | null = 'nobody') => ({ gate, ...say('unknown', 'not_built', by), lines })

export function notBuiltGates(bill: SaleBill, { isOnCredit }: SaleFacts): Finding[] {
  // Without a drug it is only told, or nobody could buy calcium until these gates are there.
  const by = bill.lines.some((l) => isDrugOrHerbal(l.product)) ? 'nobody' : null
  const ofLines = notBuilt.flatMap(([gates, about]) => {
    const lines = linesOf(bill, about)
    return lines.length ? gates.map((gate) => one(gate, lines, by)) : []
  })
  return isOnCredit === false ? ofLines : [...ofLines, one(13, [])]
}
