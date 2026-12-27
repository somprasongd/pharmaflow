import { checkSale, priceLine, rulesVersion, takeLots, whatStops, type Approval, type CheckedSale, type Finding, type LotInShop, type PricedLine, type SaleBill, type SaleFacts, type SaleLine, type TakenLots } from '@pharmaflow/rules'
import { isWhole, lookAt, lotsFor, overrideOf, productFields, refuse, toPrice, unitOf, type Around, type Cart, type CartLine, type Did, type Given, type Seen } from './cart'

// What a cart costs, what it takes and what stops it, with what the device knows now (test/scenarios/POS-02.md, from S40 on).

/** Something is not as the seller saw it. It has to be accepted before payment. */
export type Change =
  /** Nothing can be accepted here: the line has to go. */
  | { what: 'gone'; productId: number; unitId: number }
  /** A field of the product, or a topic of the shop that its price goes by. */
  | { what: 'product'; productId: number; field: string; from: unknown; to: unknown }
  | { what: 'unit'; productId: number; unitId: number; field: 'name' | 'factor'; from: string | number; to: string | number }
  /** The normal price of the line, for the quantity that it has now. */
  | { what: 'price'; productId: number; key: number; from: PricedLine; to: PricedLine }
  /** There is not enough any more, or a day is not known any more. For the lines of the product, in their order. */
  | { what: 'lots'; productId: number; from: TakenLots; to: TakenLots }
  /** Somebody else gave this price or discount. key null: the discount of the bill. */
  | { what: 'given'; key: number | null; by: number }

/** Lines are in the order of the cart. */
export interface CheckedCart {
  /** What is to be sold, also with who gave which discount. An approval holds for that too. */
  bill: SaleBill
  checked: CheckedSale
  /** Gates that are not approved. */
  stops: Finding[]
  changes: Change[]
  /** Keys of lines that cost more than normal, by somebody who may not set prices. No gate sees that (POS-02/S9). */
  raised: number[]
  /** Of products of which there is not enough. The screen always shows them, or it looks as if there were none. */
  wrongLots: LotInShop[]
  /** null: this seller may not see costs, and nothing else here says anything about them. In it null is not known. */
  costs: { costSatang: number | null; profitSatang: number | null }[] | null
  /** The rights that came in are those of whoever sells this bill. */
  isSeller: boolean
  mayPay: boolean
}

export function checkCart(cart: Cart, around: Around, approvals: readonly Approval[] = []): CheckedCart {
  const { products: _, person: { id, seesCost, ceiling, sellerPinAt }, ...shop } = around
  const isSeller = id === cart.sellerId
  const lots = lotsFor(around.lots, new Set(cart.lines.map((l) => l.productId)), cart.lines.flatMap((l) => l.picked?.map((p) => p.lotId) ?? []))
  const facts: SaleFacts = { ...shop, lots, ...(isSeller ? { seesCost: seesCost === true, ceiling, sellerPinAt } : { seesCost: false, ceiling: null, sellerPinAt: null }) }
  const bill = billOf(cart, around, facts.seesCost)
  const checked = checkSale(bill, facts)
  const stops = whatStops(bill, facts, approvals)
  const { changes, wrongLots } = compare(cart, around)
  const raised = cart.lines.filter(({ given }, i) => {
    const its = checked.priced?.lines[i]
    const isMore = its?.totalSatang && its.normal.totalSatang !== null && its.totalSatang > its.normal.totalSatang
    return given && isMore && ![given.by, given.okBy].some((who) => maySetPrice(who, around))
  }).map((l) => l.key)
  return { bill, checked, stops, changes, raised, wrongLots, costs: facts.seesCost ? costsOf(bill, checked) : null, isSeller, mayPay: isSeller && !stops.length && !changes.length && !raised.length }
}

/** shown: the changes that whoever accepts them saw. When something changed again since, that has to be seen first. */
export function acceptChanges(cart: Cart, around: Around, shown: readonly Change[]): Did {
  const { changes } = compare(cart, around)
  if (around.person.id !== cart.sellerId || !isSame(changes, shown)) return refuse(cart, 'changed_again')
  const gone = new Set(changes.flatMap((c) => (c.what === 'gone' ? [c.productId] : [])))
  const ok = <How>(given: Given<How> | null) => given && { ...given, okBy: cart.sellerId }
  const seen = cart.seen.map((s) => (gone.has(s.productId) ? s : lookAt(around, s.productId)!))
  return { cart: { ...cart, seen, discount: ok(cart.discount), lines: cart.lines.map((l) => ({ ...l, given: ok(l.given) })) }, cleared: [], refused: null }
}

type LineOfCart = SaleLine & { givenBy: number | null }

function billOf(cart: Cart, around: Around, seesCost: boolean): SaleBill & { discountBy: number | null } {
  const lines = cart.lines.map((line): LineOfCart => {
    const now = lookAt(around, line.productId)
    const isHere = now && unitOf(now, line)
    // What the device does not have any more is still shown, and cannot be sold.
    const its = isHere ? now : cart.seen.find((s) => s.productId === line.productId)!
    const price = toPrice(its, line)
    return {
      productId: line.productId, product: isHere ? its.product : { ...its.product, isForSale: false }, unitRetiredAt: price.unitRetiredAt, prices: price.prices, quantity: line.quantity,
      baseUnits: unitOf(its, line)!.factor, overrideSatang: overrideOf(line.given?.how, price), picked: line.picked, newLotExpiresOn: line.newLotExpiresOn,
      cost: seesCost ? (around.products.get(line.productId)?.cost ?? null) : null, givenBy: line.given?.by ?? null,
    }
  })
  return { id: cart.id, rulesVersion, sellerId: cart.sellerId, receiver: null, isMember: false, discount: cart.discount?.how ?? null, discountBy: cart.discount?.by ?? null, lines }
}

const isSame = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

function compare(cart: Cart, around: Around): { changes: Change[]; wrongLots: LotInShop[] } {
  const changes: Change[] = []
  const wrong = new Map<string, LotInShop>()
  for (const seen of cart.seen) {
    const { productId } = seen
    const lines = cart.lines.filter((l) => l.productId === productId)
    const now = lookAt(around, productId)
    const units = [...new Set(lines.map((l) => l.unitId))]
    const gone = units.filter((unitId) => !now || !unitOf(now, { unitId }))
    changes.push(...gone.map((unitId): Change => ({ what: 'gone', productId, unitId })))
    if (!now) continue
    const [was, is] = [fieldsOf(seen), fieldsOf(now)]
    for (const field of Object.keys(is)) if (!isSame(was[field], is[field])) changes.push({ what: 'product', productId, field, from: was[field], to: is[field] })
    if (gone.length) continue
    for (const unitId of units) {
      const [old, its] = [unitOf(seen, { unitId })!, unitOf(now, { unitId })!]
      for (const field of ['name', 'factor'] as const) if (!isSame(old[field], its[field])) changes.push({ what: 'unit', productId, unitId, field, from: old[field], to: its[field] })
    }
    for (const line of lines) {
      const [from, to] = [priceLine(toPrice(seen, line)), priceLine(toPrice(now, line))]
      if (from.totalSatang !== to.totalSatang || (from.totalSatang === null && !isSame(from, to))) changes.push({ what: 'price', productId, key: line.key, from, to })
    }
    const [from, to] = [takenBy(seen, lines), takenBy(now, lines)]
    if (isWorse(from, to)) changes.push({ what: 'lots', productId, from, to })
    // Also when what somebody picked cannot be read.
    if (isShort(to) || isShort(takenBy(now, lines.map((l) => ({ ...l, picked: null }))))) for (const lot of wrongOf(now)) wrong.set(JSON.stringify(lot), lot)
  }
  for (const { given, key } of [...cart.lines, { given: cart.discount, key: null }]) if (given && given.okBy !== cart.sellerId) changes.push({ what: 'given', key, by: given.by })
  return { changes, wrongLots: [...wrong.values()] }
}

const fieldsOf = ({ product, topics }: Seen): Record<string, unknown> => ({ ...Object.fromEntries(productFields.map((name) => [name, product[name]])), ...topics })
const takenBy = (its: Seen, lines: readonly CartLine[]) =>
  takeLots({ today: its.today, lots: its.lots, lines: lines.map((l) => ({ productId: l.productId, quantity: l.quantity * unitOf(its, l)!.factor, picked: l.picked })) })
/** Other lots that are as good are only shown: other tills sell too, and who is asked all the time stops reading. */
function isWorse(from: TakenLots, to: TakenLots) {
  if (to.lines) return to.lines.some((lots, i) => lots.some((l) => l.expiresOn === null) && from.lines?.[i]?.every((l) => l.expiresOn !== null))
  if (to.why === 'wrong_input') return from.lines !== null || from.why !== to.why
  const were = !from.lines && from.why === 'short' ? from.short : []
  return to.short.some((s) => !were.some((w) => w.line === s.line && w.lotId === s.lotId))
}
const isShort = (taken: TakenLots) => !taken.lines && taken.why === 'short'
/** The rule names them by place, whatever the lines are. */
function wrongOf({ lots, today }: Seen) {
  const all = takeLots({ today, lots, lines: [] })
  return 'wrongLots' in all ? all.wrongLots.map((i) => lots[i]!) : []
}

/** The right to go over the ceiling is also the one to change a price (docs/design/03-screens-permissions.md section 3). */
function maySetPrice(who: number, { staff }: Around) {
  const these = Array.isArray(staff) ? (staff as SaleFacts['staff']).filter((s) => s?.id === who) : []
  return these.length === 1 && these[0]!.mayExceedDiscount === true
}

/** Rounded up, so that a profit is below 0 just when gate 14 says that it costs less than it did. */
function costsOf({ lines }: SaleBill, { priced }: CheckedSale): CheckedCart['costs'] {
  return lines.map(({ cost, quantity, baseUnits }, i) => {
    if (!cost || !isWhole(cost.satang, 0) || !isWhole(cost.baseUnits, 1) || !isWhole(baseUnits, 1)) return { costSatang: null, profitSatang: null }
    const per = BigInt(cost.baseUnits)
    const costSatang = Number((BigInt(cost.satang) * BigInt(quantity) * BigInt(baseUnits) + per - 1n) / per)
    if (!isWhole(costSatang, 0)) return { costSatang: null, profitSatang: null }
    const its = priced?.totalSatang == null ? null : priced.lines[i]!
    return { costSatang, profitSatang: its && its.totalSatang !== null ? its.totalSatang - (its.shareSatang ?? 0) - costSatang : null }
  })
}
