import { isNoWorse, isToSee, pairOf, type Finding, type Seal, type SeenPair } from '@pharmaflow/rules'
import type { CheckedCart } from './cart-check'
import { isSamePaper, type PrescriptionSaid } from './prescription'

// Which warnings whoever sells took note of with the button to pay (test/scenarios/POS-02.md, S114). It has what somebody said about health
// in it, so it is in memory alone: never kept on the device and never in a log.

/** one: all that the warning says, but for the products that it is about. pair: the same of a pair or of who takes the drug. isUnchecked: nobody checked what it goes by. paper: the prescription that lacks these. */
interface Note { one: string; lacks: readonly string[]; paper: PrescriptionSaid | null; products: readonly number[]; isUnchecked: boolean; pair: SeenPair | null }
/** Of one bill. by: who sold it then. Nobody else saw them. who: for whom the drugs were, with their answers. null: nobody can tell. */
export interface Noted { by: number | null; notes: readonly Note[]; who: Pick<Seal, 'answers' | 'isForAnother' | 'receiver' | 'buyer' | 'customers'> | null }
export const nothingNoted: Noted = { by: null, notes: [], who: null }

/** After each change of the bill. Of somebody else, or with other answers, all of it is forgotten, also when the warnings say the same and
 *  when it is changed back. A name that was missing may still come, as with an approval (whyLost). */
export function stillNoted(was: Noted, now: Noted['who']): Noted {
  if (!was.notes.length) return was
  const { who } = was
  const isSame = who && now && who.answers === now.answers && who.isForAnother === now.isForAnother && (!who.customers || who.customers === now.customers) && (['receiver', 'buyer'] as const).every((its) => who[its] === null || who[its] === now[its])
  return isSame ? { ...was, who: now } : nothingNoted
}

/** Of products and not of lines, which move when something else goes out of the bill. */
const noteOf = ({ cart }: CheckedCart, f: Finding): Note => {
  const { lines, isChecked, lacks = [], ...rest } = f
  const products = lines.map((i) => cart.lines[i]!.productId)
  return { one: JSON.stringify(rest), lacks, paper: lacks.length ? cart.prescription : null, products, isUnchecked: isChecked === false, pair: pairOf(f, products) }
}
/** The same, or less of it. */
const says = (was: Note, now: Note) => (was.pair && now.pair ? isNoWorse(was.pair, now.pair)
  : was.one === now.one && now.lacks.every((its) => was.lacks.includes(its)) && (!now.paper || (!!was.paper && isSamePaper(was.paper, now.paper))) && (was.isUnchecked || !now.isUnchecked) && now.products.every((id) => was.products.includes(id)))

/** What somebody still has to take note of. A warning of fewer products than before says nothing new (test/scenarios/SAF-03.md, S17). */
export function newIn(result: CheckedCart, { by, notes }: Pick<Noted, 'by' | 'notes'>): Finding[] {
  const isKnown = (f: Finding) => {
    const now = noteOf(result, f)
    return by === result.cart.sellerId && notes.some((was) => says(was, now))
  }
  return result.checked.findings.filter((f) => isToSee(f) && !isKnown(f))
}

/** After the press. result: what was on the screen. */
export const withNoted = (result: CheckedCart, was: Noted): Noted => {
  const { sellerId } = result.cart
  const fresh = newIn(result, was).map((f) => noteOf(result, f))
  return fresh.length ? { by: sellerId, who: result.checked.seal, notes: [...(was.by === sellerId ? was.notes : []), ...fresh] } : was
}
