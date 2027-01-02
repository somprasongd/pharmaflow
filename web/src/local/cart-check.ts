import { checkSale, leftOf, mayBeSaid, priceLines, rulesVersion, takeLots, type Approval, type CheckedSale, type Finding, type InDateItem, type LotInShop, type PricedLine, type SaleBill, type SaleFacts, type SaleLine, type TakenLots } from '@pharmaflow/rules'
import { better, did, isNotKept, isSeller, isWhole, isWorse, lookAt, lotsFor, numbersOf, overrideOf, productFields, refuse, sawOf, sayInDate, takenBy, toPrice, unitOf, withoutOld, type Around, type Cart, type Did, type Given, type Seen } from './cart'
import { lotsOf } from './named-lots'
import { forRules, mayBeFor } from './prescription'

// What a cart costs, what it takes and what stops it, with what the device knows now (test/scenarios/POS-02.md, from S40 on).

/** Something is not as the seller saw it. It has to be accepted before payment. */
export type Change =
  /** Nothing can be accepted here: the line has to go. */
  | { what: 'gone'; productId: number; unitId: number }
  /** A field of the product, or a topic of the shop that its price goes by. */
  | { what: 'product'; productId: number; field: string; from: unknown; to: unknown }
  | { what: 'unit'; productId: number; unitId: number; field: 'name' | 'factor'; from: string | number; to: string | number }
  /** The normal price of the line, for what is in the cart now: other quantities are no change of the shop. */
  | { what: 'price'; productId: number; key: number; from: Pick<PricedLine, 'totalSatang'>; to: PricedLine; /** Nobody knows what it came to, so only the new amount is told. */ isUnsure?: true }
  /** There is not enough any more, or a day is not known any more. For the lines of the product, in their order. */
  | { what: 'lots'; productId: number; from: TakenLots; to: TakenLots }
  /** Somebody else gave this price or discount. key null: the discount of the bill. */
  | { what: 'given'; key: number | null; by: number }

/** What is taken for one line. */
export type Lots = NonNullable<TakenLots['lines']>[number]

/** Lines are in the order of the cart. */
export interface CheckedCart {
  /** The one to keep from here on. It has the lots that are shown now, unless they have to be accepted, and no answers that are too old. */
  cart: Cart
  /** What is to be sold, also with who gave which discount. It has the answers in it, which a bill that is kept or sent must not (ADR 0039). */
  bill: SaleBill
  checked: CheckedSale
  /** What it was checked with, to tell how much could be checked (coverageOf). It has data of the shop and no answers. */
  facts: SaleFacts
  /** Gates that are not approved. */
  stops: Finding[]
  /** Discounts over the ceiling that nobody approved. They stop nothing: the owner sees them later. */
  listed: Finding[]
  changes: Change[]
  /** Keys of lines that cost more than normal, by somebody who may not set prices. No gate sees that (POS-02/S9). */
  raised: number[]
  /** Of products of which there is not enough. The screen always shows them, or it looks as if there were none. */
  wrongLots: LotInShop[]
  /** The lots that the bill names for a line, by its key, in the base unit. Not in it: the bill names none (lotsOf). */
  lots: ReadonlyMap<number, Lots>
  /** null: this seller may not see costs, and nothing else here says anything about them. In it null is not known. */
  costs: { costSatang: number | null; profitSatang: number | null }[] | null
  /** This device has the cost of a product, and whoever sells this bill may see it. False says no more than that one of the two is not so. */
  knowsCosts: boolean
  /** As in Around: false, and no prescription can be put in now. */
  takesPrescriptions: boolean
  /** The rights that came in are those of whoever sells this bill. */
  isSeller: boolean
  mayPay: boolean
  /** Of which whoever sells may say that what is in hand has not expired (sayInDate). Empty: nothing waits for that, or somebody else sells. Not
   *  of a product with a lot that is held and has no known number: nobody can tell the boxes apart then. */
  inHand: InDateItem[]
  /** The lots of those that may not be sold, to compare with the box. sellable: how many of it may be, and only what is in hand beyond those may not. */
  heldLots: { productId: number; lotNo: string; expiresOn: string | null; sellable: number }[]
  /** Nothing else stops the bill, so that the same press may go on to the payment. */
  mayPayInDate: boolean
}

export function checkCart(was: Cart, around: Around, approvals: readonly Approval[] = []): CheckedCart {
  const cart = withoutOld(was, around)
  const { products: _, lotNos, person: { seesCost, sellerPinAt }, ...shop } = around
  const isTheirs = isSeller(cart, around)
  const lots = lotsFor(around.lots, new Set(cart.lines.map((l) => l.productId)), cart.lines.flatMap((l) => l.picked?.map((p) => p.lotId) ?? []))
  const facts: SaleFacts = { ...shop, lots, ...(isTheirs ? { seesCost: seesCost === true, ceiling: ceilingNow(around), sellerPinAt } : { seesCost: false, ceiling: null, sellerPinAt: null }) }
  // Somebody who compared another number than there is now did not compare this one.
  const stillSaid = (said: Cart['inDate']) => said && { ...said, items: said.items.filter(({ held, numbers }) => !held.length || numbers === numbersOf(held, around)).map(({ numbers: _n, ...its }) => its) }
  const bill = { ...billOf(cart, around, facts.seesCost), inDate: stillSaid(cart.inDate) }
  const checked = checkSale(bill, facts)
  const { stops, listed } = leftOf(bill, facts, approvals)
  const { changes, wrongLots } = compare(cart, around)
  const named = lotsOf({ bill, checked }, { lots, today: around.today })?.picks ?? []
  const taken = new Map(cart.lines.flatMap(({ key }, i) => (named[i] ? [[key, named[i].map((p) => ({ ...p, expiresOn: lots.find(({ id }) => id === p.lotId)?.expiresOn ?? null }))] as const] : [])))
  const raised = cart.lines.filter(({ given }, i) => {
    const its = checked.priced?.lines[i]
    const isMore = its?.totalSatang && its.normal.totalSatang !== null && its.totalSatang > its.normal.totalSatang
    return given && isMore && ![given.by, given.okBy].some((who) => maySetPrice(who, around))
  }).map((l) => l.key)
  const isElseRight = isTheirs && !changes.length && !raised.length
  const inHand = isTheirs ? mayBeSaid(bill, checked.findings, facts).filter(({ held }) => held.every(({ lotId }) => lotNos?.has(lotId))) : []
  const heldLots = inHand.flatMap(({ productId, held }) => held.map(({ lotId }) => {
    const { expiresOn, sellable } = lots.find(({ id }) => id === lotId)!
    return { productId, lotNo: lotNos!.get(lotId)!, expiresOn, sellable: expiresOn !== null && expiresOn < around.today ? 0 : sellable }
  }))
  const isLast = () => !leftOf({ ...bill, inDate: stillSaid(sayInDate(cart, around, inHand).cart.inDate) }, facts, approvals).stops.length
  return {
    cart: isTheirs ? better(cart, around) : cart, bill, checked, facts, stops, listed, changes, raised, wrongLots, lots: taken, costs: facts.seesCost ? costsOf(bill, checked) : null,
    knowsCosts: facts.seesCost === true && [...around.products.values()].some(({ cost }) => cost),
    takesPrescriptions: !!around.takesPrescriptions, isSeller: isTheirs, mayPay: isElseRight && !stops.length, inHand, heldLots, mayPayInDate: isElseRight && inHand.length > 0 && isLast(),
  }
}

/** shown: the changes that whoever accepts them saw. When something changed again since, that has to be seen first. */
export function acceptChanges(cart: Cart, around: Around, shown: readonly Change[]): Did {
  if (!isSeller(cart, around)) return refuse(cart, 'not_the_seller')
  const { changes } = compare(cart, around)
  if (!isSame(changes, shown)) return refuse(cart, 'changed_again')
  const gone = new Set(changes.flatMap((c) => (c.what === 'gone' ? [c.productId] : [])))
  const ok = <How>(given: Given<How> | null) => given && { ...given, okBy: cart.sellerId }
  const now = withoutOld(cart, around)
  const seen = cart.seen.map((s) => (gone.has(s.productId) ? s : (lookAt(around, s.productId) ?? s)))
  return did({
    ...now, changedAt: around.at, seen, discount: ok(cart.discount),
    // Of a product with a unit that is gone nobody was told yet what its other lines come to.
    lines: now.lines.map((l) => ({ ...l, given: ok(l.given), saw: gone.has(l.productId) ? l.saw : undefined })),
  })
}

function billOf(cart: Cart, around: Around, seesCost: boolean): SaleBill {
  const all = cart.lines.map((line) => {
    const now = lookAt(around, line.productId)
    const isHere = now && unitOf(now, line)
    // What the device does not have any more is still shown, and cannot be sold.
    const its = isHere ? now : cart.seen.find((s) => s.productId === line.productId)!
    return { line, isHere, its, price: toPrice(its, line) }
  })
  const normal = priceLines(all.map((one) => one.price))
  const given = around.takesPrescriptions && cart.prescription?.billId === cart.id ? cart.prescription : null
  const prescribed = all.flatMap(({ line, its }) => (given?.keys.includes(line.key) && mayBeFor(given, its.product) ? [line] : []))
  const lines = all.map(({ line, isHere, its, price }, i): SaleLine => {
    return {
      productId: line.productId, unitId: line.unitId, product: isHere ? its.product : { ...its.product, isForSale: false }, unitRetiredAt: price.unitRetiredAt, prices: price.prices, quantity: line.quantity,
      baseUnits: unitOf(its, line)!.factor, overrideSatang: overrideOf(line.given?.how, normal[i]!, line.quantity), picked: line.picked, newLotExpiresOn: line.newLotExpiresOn,
      cost: seesCost ? (around.products.get(line.productId)?.cost ?? null) : null, givenBy: line.given?.by ?? null,
      ...(prescribed.includes(line) && { isPrescribed: true }),
    }
  })
  const { receiver, buyer, isForAnother, customer, buyerCustomer, answers, inDate } = cart
  return { id: cart.id, rulesVersion, sellerId: cart.sellerId, receiver, buyer, isForAnother, ...(customer && { customer: customer.key }), ...(buyerCustomer && { buyerCustomer: buyerCustomer.key }), answers, inDate, ...(given && prescribed.length && { prescription: forRules(given) }), isMember: false, discount: cart.discount?.how ?? null, discountBy: cart.discount?.by ?? null, lines }
}

const isSame = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

function compare(cart: Cart, around: Around): Pick<CheckedCart, 'changes' | 'wrongLots'> {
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
    // The name of the smallest unit is told once, with the unit that is sold.
    const isRenamed = !gone.length && units.some((unitId) => {
      const both = [unitOf(seen, { unitId })!, unitOf(now, { unitId })!]
      return both.every((u) => u.factor === 1) && isSame(both.map((u) => u.name.trim()), [was['baseUnit'], is['baseUnit']])
    })
    for (const field of Object.keys(is)) if (!isSame(was[field], is[field]) && !isNotKept(seen.product, field) && !(field === 'baseUnit' && isRenamed)) changes.push({ what: 'product', productId, field, from: was[field], to: is[field] })
    if (gone.length) continue
    for (const unitId of units) {
      const [old, its] = [unitOf(seen, { unitId })!, unitOf(now, { unitId })!]
      for (const field of ['name', 'factor'] as const) if (!isSame(old[field], its[field])) changes.push({ what: 'unit', productId, unitId, field, from: old[field], to: its[field] })
    }
    const [before, after] = [seen, now].map((its) => priceLines(lines.map((line) => toPrice(its, line))))
    for (const [i, line] of lines.entries()) {
      const [old, to] = [before![i]!, after![i]!]
      const from = line.saw ? { totalSatang: sawOf(line, lines, old.totalSatang === to.totalSatang ? to.totalSatang : null) } : old
      if (from.totalSatang !== to.totalSatang || (from === old && from.totalSatang === null && !isSame(from, to))) changes.push({ what: 'price', productId, key: line.key, from, to, ...(line.saw && from.totalSatang === null && { isUnsure: true }) })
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
const isShort = (taken: TakenLots) => !taken.lines && taken.why === 'short'
/** The rule names them by place, whatever the lines are. */
function wrongOf({ lots, today }: Seen) {
  const all = takeLots({ today, lots, lines: [] })
  return 'wrongLots' in all ? all.wrongLots.map((i) => lots[i]!) : []
}

/** The right to go over the ceiling is also the one to change a price (docs/design/03-screens-permissions.md section 3). */
const maySetPrice = (who: number, around: Around) => rightToPrice(who, around) === true
/** null: this device does not know. */
export function rightToPrice(who: number, { staff }: Around): boolean | null {
  const these = Array.isArray(staff) ? (staff as SaleFacts['staff']).filter((s) => s?.id === who) : []
  const right: unknown = these.length === 1 ? these[0]!.mayExceedDiscount : null
  return typeof right === 'boolean' ? right : null
}

/** What whoever is at the device takes off alone: nothing without that right, whatever they are. null: this device does not know, which counts as nothing. */
export function ceilingNow(around: Around): Around['person']['ceiling'] {
  const right = rightToPrice(around.person.id, around)
  return right ? around.person.ceiling : right === null ? null : 0
}

/** What a line of the bill came to after every discount, with VAT. null: not known, also while the bill has no amount. */
export function soldOf(priced: CheckedSale['priced'], line: number) {
  const its = priced?.totalSatang == null ? undefined : priced.lines[line]
  return its?.totalSatang == null ? null : its.totalSatang - (its.shareSatang ?? 0)
}
/** The only place that says what is left of it. Not known as well: a cost that no number here holds exactly. */
export function marginOf(cost: bigint | null, soldSatang: number | null) {
  const costSatang = Number(cost)
  if (cost === null || !isWhole(costSatang, 0)) return { costSatang: null, profitSatang: null }
  return { costSatang, profitSatang: soldSatang === null ? null : soldSatang - costSatang }
}
/** What the server compares with what was paid (below in internal/modules/sale/check.go, test/cases/line-cost.json): costs are of one of the base unit, as text. The server rounded
 *  each to 6 decimals, so half of the last one for each belongs to it, and less than a satang is nothing. null: one of them is not known. */
export function costOfLots(taken: readonly Pick<Lots[number], 'lotId' | 'quantity'>[], costs: ReadonlyMap<number, string | null>) {
  let twice = 0n // in halves of a millionth of a satang
  for (const { lotId, quantity } of taken) {
    const [, whole, part = ''] = /^(\d+)(?:\.(\d{1,6}))?$/.exec(costs.get(lotId) ?? '') ?? []
    if (whole === undefined) return null
    twice += (2n * BigInt(`${whole}${part.padEnd(6, '0')}`) + 1n) * BigInt(quantity)
  }
  return twice / 2_000_000n
}

/** Of a cost in the set, which has none now. Rounded up, so that a profit is below 0 just when gate 14 says so. What lots cost: costOfLots. */
function costsOf({ lines }: SaleBill, { priced }: CheckedSale): CheckedCart['costs'] {
  return lines.map(({ cost, quantity, baseUnits }, i) => {
    if (!cost || !isWhole(cost.satang, 0) || !isWhole(cost.baseUnits, 1) || !isWhole(baseUnits, 1)) return marginOf(null, null)
    const per = BigInt(cost.baseUnits)
    return marginOf((BigInt(cost.satang) * BigInt(quantity) * BigInt(baseUnits) + per - 1n) / per, soldOf(priced, i))
  })
}
