import { useMemo, useState, useSyncExternalStore } from 'react'
import type { Cart } from '@/local/cart'
import type { CheckedCart } from '@/local/cart-check'
import { thaiTime } from '@/local/clock'
import { spotsOf } from '@/local/label-print'
import { takerOf, type OpenBills } from '@/local/open-bill'
import type { SaleSet } from '@/local/sale-data'
import { wordsOf } from './gate-words'
import { drugsIn, type ToLabel } from './label-choice'
import { LabelDialog, type LabelDialogProps } from './label-dialog'
import type { Sale } from './use-sale'

// The labels of what is in the cart, before the payment (test/scenarios/LBL-01.md, from S25 on). Always of the cart as it is now.

const linesOf = ({ lines }: Pick<Cart, 'lines'>, { products }: SaleSet, names?: ReadonlyMap<number, string>): ToLabel['content']['lines'] => lines.map(({ productId, unitId, quantity }) => {
  const its = products.find(({ id }) => id === productId)
  return { product: productId, unit: unitId, name: its?.tradeName ?? names?.get(productId) ?? '', unitName: its?.units.find(({ id }) => id === unitId)?.name ?? '', qty: quantity }
})
/** The lines that have a label. */
export const drugKeysOf = (cart: Cart, set: SaleSet): ReadonlySet<number> => new Set(drugsIn({ content: { lines: linesOf(cart, set) } }, set).map(({ at }) => cart.lines[at]!.key))

/** Those that somebody on the page can do nothing about by the goods or the money alone: the law, the shop, or a pharmacist who did not confirm it yet. */
const ofGoodsOrMoney = [11, 12, 13, 14, 15]
const whyNotYet = ({ cart, stops }: CheckedCart, key: number) => [...new Set(stops
  .filter(({ by, gate, lines }) => (by === 'pharmacist' || by === 'nobody') && !ofGoodsOrMoney.includes(gate ?? 0) && (!lines.length || lines.some((i) => cart.lines[i]?.key === key)))
  .map((f) => wordsOf(f, true).title))].join(' · ')

/** only: the key of the one line that it is opened for. */
export function CartLabels({ sale: { cart, names, result }, set, bills, only, now, ...rest }: Pick<LabelDialogProps, 'set' | 'now' | 'by' | 'focusAfter' | 'onClose' | 'children'> & { sale: Sale; bills: OpenBills; only: number | undefined }) {
  const [soldAt] = useState(() => thaiTime(now()))
  const isAsked = ({ key }: Cart['lines'][number]) => only === undefined || key === only
  const lines = useMemo(() => cart.lines.filter(({ key }) => only === undefined || key === only), [cart, only])
  const bill = useMemo((): ToLabel => ({ id: cart.id, content: { no: null, soldAt, shop: set.shop, lines: linesOf({ lines }, set, names) } }), [cart.id, lines, names, set, soldAt])
  const draft = useSyncExternalStore(bills.watch, () => bills.draftOf(cart.id))
  const round = useSyncExternalStore(bills.watch, () => bills.roundOf(cart.id))
  const spots = spotsOf(linesOf(cart, set)).filter((_, i) => isAsked(cart.lines[i]!))
  return <LabelDialog {...rest} bill={bill} set={set} now={now} taker={takerOf(cart)} labels={{ keys: lines.map(({ key }) => key), spots, round, isNamed: !!cart.receiver, draft }} onDraft={(next) => bills.keepDraft(cart.id, next)} whyNotYet={(key) => whyNotYet(result, key)} />
}
