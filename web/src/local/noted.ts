import { isToSee, type Finding } from '@pharmaflow/rules'
import type { CheckedCart } from './cart-check'

// Which warnings whoever sells took note of with the button to pay (test/scenarios/POS-02.md, S114). It has what somebody said about health
// in it, so it is in memory alone: never kept on the device and never in a log.

/** one: all that the warning says, but for the products that it is about. */
interface Note { one: string; products: readonly number[] }
/** Of one bill. by: who sold it then. Nobody else saw them. */
export interface Noted { by: number | null; notes: readonly Note[] }
export const nothingNoted: Noted = { by: null, notes: [] }

/** Of products and not of lines, which move when something else goes out of the bill. */
const noteOf = ({ cart }: CheckedCart, { lines, ...rest }: Finding): Note => ({ one: JSON.stringify(rest), products: lines.map((i) => cart.lines[i]!.productId) })

/** What somebody still has to take note of. A warning of fewer products than before says nothing new. */
export function newIn(result: CheckedCart, { by, notes }: Noted): Finding[] {
  const isKnown = (f: Finding) => {
    const { one, products } = noteOf(result, f)
    return by === result.cart.sellerId && notes.some((n) => n.one === one && products.every((id) => n.products.includes(id)))
  }
  return result.checked.findings.filter((f) => isToSee(f) && !isKnown(f))
}

/** After the press. result: what was on the screen. */
export const withNoted = (result: CheckedCart, was: Noted): Noted => {
  const { sellerId } = result.cart
  const fresh = newIn(result, was).map((f) => noteOf(result, f))
  return fresh.length ? { by: sellerId, notes: [...(was.by === sellerId ? was.notes : []), ...fresh] } : was
}
