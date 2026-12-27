// The gates that have no code yet. A bill that they may be about says so, or drugs would be sold without them and nobody
// would know. Whoever builds one takes its number away here.
import { linesOf, mayBeControlled, mayBeDrug, mayBeSpecial } from './kind'
import { say, type Finding, type ProductToSell, type SaleBill, type SaleFacts } from './sale'

/** Allergies and interactions are about what is in a product, whatever its kind. */
function mayHaveIngredient(p: ProductToSell) {
  return isDrugOrHerbal(p) || (p.kind === 'supplement' ? p.hasIngredient !== false : p.hasIngredient === true)
}

const isDrugOrHerbal = (p: ProductToSell) => mayBeDrug(p) || p.kind === 'herbal'

const notBuilt: [gates: number[], about: (p: ProductToSell) => boolean][] = [
  [[5], mayBeSpecial],
  [[6, 7, 8], mayHaveIngredient],
  [[9, 26], mayBeControlled],
  // Nothing here says yet what is in a product, so any drug may be tramadol or warfarin.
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
