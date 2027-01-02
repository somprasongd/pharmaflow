import { isAnswer, isOfWarfarin, nothingAsked, priceLines, takeLots, topics, warfarinIn, type Answer, type Answers, type InDateItem, type LineOfBill, type LotInShop, type OfWarfarin, type PickedLot, type PricedLine, type ProductToSell, type SaleBill, type SaleFacts, type SaleLine, type ShopPrice, type TakenLots, type Topic } from '@pharmaflow/rules'
import { plainText } from '@/ui/answers'
import { isMade, isSealed, sealedFields, type PrescriptionOfCart, type SealedPrescription } from './prescription'

// The bill that is being sold (test/scenarios/POS-02.md, from S40 on). It is plain data that can be kept and read again, and
// every action gives a new one. It holds what people chose and what they saw. Amounts, lots and gates are in cart-check.ts.
// It also has names and answers about health (test/scenarios/POS-05.md), so it never goes into a log or an error.

export interface UnitForSale { id: number; name: string; factor: number; retiredAt: number | null; prices: readonly ShopPrice[] }
/** cost: only on a device that may have it. It never gets into the cart. */
export interface ProductForSale { id: number; product: ProductToSell; units: readonly UnitForSale[]; cost: SaleLine['cost'] }

type OfThePerson = 'seesCost' | 'ceiling' | 'sellerPinAt'
/** What this device knows now. person: whose rights these are. For a bill of somebody else they count for nothing. */
export interface Around extends Omit<SaleFacts, OfThePerson> {
  products: ReadonlyMap<number, ProductForSale>
  person: Pick<SaleFacts, OfThePerson> & { id: number }
  /** By the number of the lot here: that on the box. Only to show: no cart and no bill has it. Not in it: not known. */
  lotNos?: ReadonlyMap<number, string> | undefined
  /** For how many hours after the last change of a bill its answers stay, 24 at most. Not known, or no such number: 24. */
  answersHours?: number | null
  /** As in SaleSettings. Anything but true: no prescription goes into a bill, and one that is in the cart counts for nothing. */
  takesPrescriptions?: boolean | undefined
}

/** price: for one of the unit. share: hundredths of a percent. off: satang for the whole line. */
export type LineDiscount = { price: number } | { share: number } | { off: number }
export type BillDiscount = NonNullable<SaleBill['discount']>
/** by: who gave it. okBy: who sold on with it, after seeing whose it is. */
export interface Given<How> { how: How; by: number; okBy: number }

export interface CartLine {
  /** Never used again in this cart. */
  key: number
  productId: number
  unitId: number
  quantity: number
  given: Given<LineDiscount> | null
  /** In the base unit, for the whole quantity. */
  picked: readonly PickedLot[] | null
  newLotExpiresOn: string | null
  /** The product of this device that it is or may be (withWas in added-products.ts). */
  was?: number
  /** What so many of the unit came to on the screen when its product became the same as another one. among: how many of the unit all lines had then, as a price may go by that. isOther: it was another amount than from then on. */
  saw?: { unitId: number; quantity: number; among: number; satang: number | null; isOther: boolean } | undefined
}

export const topicNames = ['drugBulkPrice', 'drugItemDiscount', 'drugBillDiscount'] as const
/** How many of the unit of a line are in all of them, as priceLines counts. */
export const amongOf = (lines: readonly CartLine[], { productId, unitId }: CartLine) => lines.reduce((n, l) => (l.productId === productId && l.unitId === unitId ? n + l.quantity : n), 0)
/** What whoever sells saw a line of these come to. Null: nobody knows. seen: when nothing was noted of it. */
export function sawOf(line: CartLine, lines: readonly CartLine[], seen: number | null) {
  const { saw, unitId, quantity } = line
  if (!saw) return seen
  return saw.unitId === unitId && saw.quantity === quantity && saw.among === amongOf(lines, line) ? saw.satang : saw.isOther ? null : seen
}
/** What the device knew about a product when it was put in, or when somebody last accepted what changed. */
export interface Seen {
  productId: number
  at: number
  today: string
  topics: Pick<SaleFacts, (typeof topicNames)[number]>
  product: ProductToSell
  units: readonly UnitForSale[]
  lots: readonly LotInShop[]
}

/** numbers: a fingerprint of the numbers on the boxes that were compared, as the cart never has the numbers. Missing: nothing was held. */
export interface SaidItem extends InDateItem { numbers?: string }

/** Of the file of a customer. In memory alone, as the names in a cart: neither is kept on the device with it. */
export interface CustomerOfBill { key: string; name: string }

/** Who takes the drug or buys it. key null: without a file. name null: nobody said it. */
interface Person { key: string | null; name: string | null; isForAnother: boolean }

export interface Cart {
  version: 1
  id: string
  sellerId: number
  nextKey: number
  lines: readonly CartLine[]
  discount: Given<BillDiscount> | null
  seen: readonly Seen[]
  /** Who takes the drug, and who buys it when that is somebody else. They stay when the answers go. */
  receiver: string | null
  buyer: string | null
  isForAnother: boolean | null
  /** Whose file it is: of who takes the drug, and of who buys it when that is somebody else. null: none was chosen. */
  customer: CustomerOfBill | null
  buyerCustomer: CustomerOfBill | null
  /** Of who takes the drug. */
  answers: Answers
  /** Of whom they were given. Nobody but byTheSeller writes it, and areOfAnother says whether the screen has to warn. */
  askedOf: Person | 'several' | null
  /** What whoever buys had said of themselves before the bill was for somebody else. It is not checked with, and comes back with them. null: they had said nothing. */
  ownAnswers: Pick<Cart, 'answers' | 'askedOf'> | null
  /** It goes with the answers once the bill is for somebody else, and not when who buys and who takes change places: it says itself whose it is. It stays when its drugs go, for those that come in their place. */
  prescription: PrescriptionOfCart | null
  /** There was one, and it went without anybody taking it out. The screen has to say it. */
  isPrescriptionGone: boolean
  /** When somebody last changed the bill or an answer. null: not known. */
  changedAt: number | null
  /** Whoever sells said that what is in hand of these has not expired (SaleBill in the rules, which say whether it still counts). null: nobody did. */
  inDate: { by: number; on: string; items: readonly SaidItem[] } | null
  /** They were too old and went, or they and the names went with the last product, and nobody has asked since. The screen has to say it. */
  areAnswersCleared: boolean
}

/** not_the_seller: whoever is at the device has to take the bill over first (sellAs). Otherwise it would be in the name of another.
 *  no_right: to a price above normal (give.ts). right_unknown: this device does not know. */
export type Refusal = 'not_the_seller' | 'no_right' | 'right_unknown' | 'not_here' | 'no_such_line' | 'quantity_wrong' | 'discount_wrong' | 'lots_wrong' | 'day_wrong' | 'answer_wrong' | 'prescription_wrong' | 'prescription_not_taken' | 'changed_again'
type Clears = 'given' | 'picked' | 'newLotExpiresOn'
/** What somebody chose that does not hold any more. The screen has to say it. key null: the discount of the bill. */
export type Cleared = { key: number; what: Clears; was: CartLine[Clears] } | { key: null; what: 'discount'; was: Cart['discount'] }
/** into: the line on which the one that was changed went, which the screen has to say. refused: nothing changed, and why. */
export interface Did { cart: Cart; cleared: Cleared[]; into: number | null; refused: Refusal | null }

export const did = (cart: Cart, cleared: Cleared[] = []): Did => ({ cart, cleared, into: null, refused: null })
export const refuse = (cart: Cart, refused: Refusal): Did => ({ cart, cleared: [], into: null, refused })

export const isWhole = (n: unknown, least: number, most = Number.MAX_SAFE_INTEGER): n is number => Number.isSafeInteger(n) && (n as number) >= least && (n as number) <= most
export const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x)
/** Four digits, as in the field where a quantity is typed (entry.ts). */
export const isQuantity = (n: unknown) => isWhole(n, 1, 9999)
const has = (how: object, name: string, least: number, most?: number) => Object.keys(how).length === 1 && isWhole((how as Record<string, unknown>)[name], least, most)
export const isLineDiscount = (how: unknown) => isObject(how) && (has(how, 'price', 1) || has(how, 'share', 1, 9999) || has(how, 'off', 1))
export const isBillDiscount = (how: unknown) => isObject(how) && (has(how, 'satang', 1) || has(how, 'share', 1, 10_000))

/** A bill of which nobody was asked anything, as one that was kept before there were answers. */
export const notAsked = { receiver: null, buyer: null, isForAnother: null, customer: null, buyerCustomer: null, answers: nothingAsked, askedOf: null as Cart['askedOf'], ownAnswers: null, prescription: null, isPrescriptionGone: false, changedAt: null, areAnswersCleared: false }
export const newCart = (id: string, { person }: Around): Cart => ({ version: 1, id, sellerId: person.id, nextKey: 1, lines: [], discount: null, seen: [], inDate: null, ...notAsked })

/** Somebody else sells on. What the one before gave stays in that name, but nobody else looked at the boxes. */
export const sellAs = (cart: Cart, { person, today }: Around): Cart => ({ ...withoutBoxes(cart, today), sellerId: person.id })
/** A day that allows a box to be sold counts only for who read it, and on that day. One that has passed forbids it, and stays until somebody types another. */
const allows = ({ newLotExpiresOn: day }: CartLine, today: string) => day !== null && day >= today
const withoutBoxes = (cart: Cart, today: string): Cart => ({ ...cart, inDate: null, lines: cart.lines.map((l) => (allows(l, today) ? { ...l, newLotExpiresOn: null } : l)) })

export const isAsked = ({ answers }: Cart) => !!answers.warfarin || topics.some((topic) => answers[topic].is !== 'not_asked')
const [hour, slip] = [3_600_000, 5 * 60_000]
const noPrescription = ({ prescription, isPrescriptionGone }: Cart) => ({ prescription: null, isPrescriptionGone: isPrescriptionGone || !!prescription })
/** The goods go on as another bill. What was sealed was for the one before. */
export const renumbered = (cart: Cart, id: string): Cart => ({ ...cart, id, ...noPrescription(cart) })
/** The same cart, unless nobody changed it for too long. A clock may go back a little (clock.ts). Further back nobody can tell how old the answers are, and they go too. */
export function withoutOldAnswers(cart: Cart, { at, answersHours }: Pick<Around, 'at' | 'answersHours'>): Cart {
  const hasAnswers = isAsked(cart) || !!cart.ownAnswers
  if (!hasAnswers && !cart.prescription) return cart
  const age = isWhole(at, 0) && cart.changedAt !== null ? at - cart.changedAt : NaN
  const isNew = age >= -slip && age <= (isWhole(answersHours, 1, 24) ? answersHours : 24) * hour
  return isNew ? cart : { ...cart, answers: nothingAsked, askedOf: null, ownAnswers: null, ...noPrescription(cart), areAnswersCleared: cart.areAnswersCleared || hasAnswers }
}
const dayOf = (at: number) => Math.floor((at + 7 * hour) / (24 * hour))
/** Without what does not count any more: answers that are too old, and the days on boxes that somebody looked at on another day in Thailand. */
export function withoutOld(was: Cart, around: Pick<Around, 'at' | 'answersHours' | 'today'>): Cart {
  const cart = withoutOldAnswers(was, around)
  const isOld = cart.lines.some((l) => allows(l, around.today)) && (cart.changedAt === null || dayOf(cart.changedAt) !== dayOf(around.at))
  return isOld ? withoutBoxes(cart, around.today) : cart
}

const nameKey = (name: string) => plainText(name).toLowerCase().replaceAll(' ', '')
/** What stands before a name, as nameKey has it: it makes no two names longer, nearer or other ones. No name begins with a vowel that stands behind or above its letter, so that what comes before it is no title. */
const title = /^(นางสาว|น\.ส\.|นาง|นาย|เด็กชาย|เด็กหญิง|ด\.ช\.|ด\.ญ\.)(?![\u0E30-\u0E3A\u0E47-\u0E4E])/
/** One name with a slip in it corrected: at most two letters are other ones, and a third of the shorter name. Somebody of the same family may be as near, so the page still compares it with the paper (isPrescribedToAnother). */
function isNearName(one: string, other: string) {
  const [a, b] = [one, other].map((name) => [...nameKey(name).replace(title, '')]) as [string[], string[]]
  let row = [...b.keys(), b.length]
  for (const [i, letter] of a.entries()) {
    const next = [i + 1]
    for (const [j, its] of b.entries()) next.push(Math.min(row[j + 1]! + 1, next[j]! + 1, row[j]! + (its === letter ? 0 : 1)))
    row = next
  }
  return a.length > 0 && row.at(-1)! <= Math.min(2, a.length / 3, b.length / 3)
}
const takerIn = (cart: Cart): Person => ({ key: cart.customer?.key ?? null, name: cart.receiver?.trim() || null, isForAnother: !!cart.isForAnother })
const buyerIn = (cart: Cart): Person => ({ key: cart.buyerCustomer?.key ?? null, name: cart.buyer?.trim() || null, isForAnother: false })
/** A name may get its file later, and whoever had no name may get one (POS-04/S12), but not by going to the place of the other one. Nobody else is the same one. */
const isOf = (was: Cart['askedOf'], now: Person) => was !== null && was !== 'several' && (was.key !== null ? was.key === now.key : was.isForAnother === now.isForAnother && (was.name === null || (now.name !== null && nameKey(was.name) === nameKey(now.name))))
/** The prescription names another one than who takes the drug. A name that nobody knows is no other one. */
export const isPrescribedToAnother = ({ prescription, receiver }: Cart) => !!prescription?.patientName && !!receiver?.trim() && nameKey(prescription.patientName) !== nameKey(receiver)
/** Some of the answers were not given of who takes the drug now. */
export const areOfAnother = (cart: Cart) => isAsked(cart) && cart.askedOf !== null && !isOf(cart.askedOf, takerIn(cart))
/** Whoever takes the drug while an answer changes is who it is of. With the first name or file that somebody gets, they are nobody else any more. */
function withAskedOf(cart: Cart, was: Cart): Cart {
  const [taker, buyer, { askedOf, ownAnswers: own }] = [takerIn(cart), buyerIn(cart), cart]
  const [isTaker, isBuyer] = [askedOf === null || isOf(askedOf, taker), !!cart.isForAnother && isOf(askedOf, buyer)]
  const isMixed = !isTaker && cart.answers !== was.answers
  return { ...cart, askedOf: !isAsked(cart) ? null : isTaker ? taker : isMixed ? 'several' : isBuyer ? buyer : askedOf, ownAnswers: own && { ...own, askedOf: isOf(own.askedOf, buyer) ? buyer : own.askedOf } }
}

const typedOf = ({ key, name }: Person) => (key === null ? name : null)
/** However somebody else came to take the drug, the prescription is not theirs. Between buying for oneself and for another it stays when it names its patient (POS-02/S193), or while nobody was named or asked anything.
 *  One that names its patient also stays while somebody corrects the name that they typed, as long as that is near the one that it came to (POS-07/S191). Whoever buys is held to their name in the same way, for when they take the drug themselves (S193). */
function withTheirPaper(cart: Cart, was: Cart): Cart {
  const [before, after, bought, buys, paper] = [takerIn(was), takerIn(cart), buyerIn(was), buyerIn(cart), cart.prescription]
  if (!paper) return cart
  const held = (its: Pick<PrescriptionOfCart, 'of' | 'ofBuyer'>, isRenamed: boolean): Cart =>
    (!isRenamed && paper.of === its.of && paper.ofBuyer === its.ofBuyer ? cart : { ...cart, prescription: { ...paper, ...its, ...(isRenamed && { renamed: (paper.renamed ?? 0) + 1 }) } })
  const typed = typedOf(after)
  const isTurned = before.isForAnother !== after.isForAnother && (before.key === null || before.key !== after.key)
  const buyer = paper.ofBuyer === undefined ? typedOf(bought) : paper.ofBuyer
  if (isTurned) {
    const isTheirs = !!paper.patientName || (was.isForAnother === null && before.name === null && !isAsked(was))
    const isOther = !after.isForAnother && (paper.ofBuyer === null || (buyer !== null && typed !== null && !isNearName(buyer, typed)))
    if (!isTheirs || isOther) return { ...cart, ...noPrescription(cart) }
    if (!after.isForAnother) return held({ of: buyer ?? typed ?? undefined, ofBuyer: undefined }, buyer !== null && typed !== null && nameKey(buyer) !== nameKey(typed))
    return was.customer || !bought.name ? held({ of: paper.of, ofBuyer: paper.of }, false) : cart
  }
  const [isNear, isCorrected] = [typed !== null && paper.of !== undefined && isNearName(paper.of, typed), !isOf(before, after)]
  if (isCorrected && !(before.key === null && isNear && paper.patientName)) return { ...cart, ...noPrescription(cart) }
  const isBuyerNear = typedOf(bought) !== null && typedOf(buys) !== null && buyer !== null && isNearName(buyer, buys.name!)
  return held({ of: typed === null || isNear ? paper.of : typed, ofBuyer: isOf(bought, buys) ? paper.ofBuyer : isBuyerNear ? buyer : null }, isCorrected)
}

/** Something of who takes the drug that the page keeps beside the cart, such as what stood in a list before a slip. Nothing can be kept without whose it is. */
export interface Aside<Its> { of: Person; its: Its }
/** null: what is in the answers now is of another one. */
export const putAside = <Its>(cart: Cart, its: Its): Aside<Its> | null => (areOfAnother(cart) ? null : { of: takerIn(cart), its })
/** It, while it is of who takes the drug now: also with the first name or file that they get, and from then on for that one alone. null: somebody else takes it, or the questions began anew (only that gives nothingAsked itself). */
export function stillAside<Its>(aside: Aside<Its> | null, cart: Cart): Aside<Its> | null {
  const of = takerIn(cart)
  if (!aside || cart.answers === nothingAsked || !isOf(aside.of, of)) return null
  return JSON.stringify(of) === JSON.stringify(aside.of) ? aside : { ...aside, of }
}

/** Every action goes through here. now: the cart to go on with, without what is too old, or a change would keep it. */
function byTheSeller(cart: Cart, around: Around, act: (now: Cart) => Did): Did {
  if (!isSeller(cart, around)) return refuse(cart, 'not_the_seller')
  const now = withoutOld(cart, around)
  const d = act(now)
  return d.refused ? refuse(cart, d.refused) : { ...d, cart: { ...withTheirPaper(withAskedOf(d.cart, now), now), changedAt: around.at } }
}

/** One of the topics of the history (docs/design/02-flows-rules.md section 1). A code that this device does not know is taken: the gates say so. */
export function setAnswer<T extends Topic>(cart: Cart, around: Around, topic: T, answer: Answer<T>): Did {
  return byTheSeller(cart, around, (now) => (topics.includes(topic) && isAnswer(topic, answer) ? did({ ...now, answers: { ...now.answers, [topic]: answer }, areAnswersCleared: now.areAnswersCleared && answer.is === 'not_asked' }) : refuse(now, 'answer_wrong')))
}

/** What is asked of whoever takes warfarin: one of the three, or more. It goes with the other answers. */
export function setWarfarin(cart: Cart, around: Around, its: Partial<OfWarfarin>): Did {
  return byTheSeller(cart, around, (now) => {
    const warfarin = { ...warfarinIn(now.answers), ...its }
    return isOfWarfarin(warfarin) ? did({ ...now, answers: { ...now.answers, warfarin } }) : refuse(now, 'answer_wrong')
  })
}

/** Whoever is at the counter buys, and only takes the drug when it is for themselves. So they change places here, with their name, their file and what they said of themselves (POS-04/S14). */
function turned(now: Cart, isForAnother: boolean | null): Cart {
  if (!!isForAnother === !!now.isForAnother) return { ...now, isForAnother }
  const { customer, receiver, buyer, buyerCustomer, answers, askedOf, ownAnswers } = now
  const buys = buyerIn(now)
  if (isForAnother) {
    // Two names without a file are of two already.
    const goes = (customer || !buys.name) && { customer: null, receiver: null, buyerCustomer: customer, buyer: receiver }
    return { ...now, isForAnother, ...goes, ownAnswers: isAsked(now) && !areOfAnother(now) ? { answers, askedOf } : null }
  }
  const own = ownAnswers && isOf(ownAnswers.askedOf, buys) ? ownAnswers : buys.name !== null && { answers: nothingAsked, areAnswersCleared: now.areAnswersCleared || isAsked(now) }
  return { ...now, ...own, isForAnother, ownAnswers: null, customer: buyerCustomer, receiver: buyer, buyerCustomer: null, buyer: null }
}
/** A name that is not as it is in the bill goes where it says, also when they change places. That of a file stays. */
export function setNames(cart: Cart, around: Around, { receiver, buyer, isForAnother }: Pick<Cart, 'receiver' | 'buyer' | 'isForAnother'>): Did {
  const isRight = [receiver, buyer].every(isName) && isYesNo(isForAnother)
  return byTheSeller(cart, around, (now) => {
    if (!isRight) return refuse(now, 'answer_wrong')
    const next = turned(now, isForAnother)
    return did({ ...next, receiver: next.customer?.name ?? (receiver === now.receiver ? next.receiver : receiver), buyer: next.buyerCustomer?.name ?? (buyer === now.buyer ? next.buyer : buyer) })
  })
}
/** For somebody else. What is in the bill stays, and no answer went that the screen would have to say (areAnswersCleared). A prescription did: nobody pressed for that. */
export const askAnew = (cart: Cart, around: Around, isForAnother: boolean | null = null) => byTheSeller(cart, around, (now) => did({
  ...now, ...notAsked, ...noPrescription(now), isForAnother,
  // Whoever it is said for just now stays.
  ...(isForAnother && now.buyer && { buyerCustomer: now.buyerCustomer, buyer: now.buyer, ownAnswers: now.ownAnswers }), ...(isForAnother === false && now.customer && { customer: now.customer, receiver: now.receiver }),
}))
/** The same people, and none of what was said before. */
export const askAgain = (cart: Cart, around: Around) => byTheSeller(cart, around, (now) => did({ ...now, answers: nothingAsked, ...noPrescription(now) }))
/** Whoever sells says that the answers are of who takes the drug now. Without a name nobody knows who that is. */
export const areOfThisOne = (cart: Cart, around: Around) => byTheSeller(cart, around, (now) => did(takerIn(now).name === null ? now : { ...now, askedOf: takerIn(now) }))
/** The one who takes the drug, or who buys it for them (test/scenarios/POS-04.md). key null: a name that somebody typed, without a file. The first one who takes it may be who was asked just now,
 *  so what they said stays. After that another one, or none, is somebody else, and nothing of the one before may stay. Who buys changes nothing of that. The same file in both places: they buy for themselves. */
export function setCustomer(cart: Cart, around: Around, its: { key: string | null; name: string } | null, isBuyer = false): Did {
  return byTheSeller(cart, around, (now) => {
    const [file, name] = [its && its.key !== null ? { key: its.key, name: its.name } : null, its?.name ?? null]
    const isSelf = !!file && file.key === (isBuyer ? now.customer : now.buyerCustomer)?.key
    if (isSelf) return did(isBuyer ? { ...now, buyer: null, buyerCustomer: null, ownAnswers: null, isForAnother: false } : turned(now, false))
    if (isBuyer) return did({ ...now, buyer: name, buyerCustomer: file })
    const isSame = now.customer ? now.customer.key === file?.key : !!its || !now.receiver
    const buys = now.isForAnother && { isForAnother: true, buyer: now.buyer, buyerCustomer: now.buyerCustomer, ownAnswers: now.ownAnswers }
    return did({ ...now, ...(!isSame && { ...notAsked, ...noPrescription(now) }), ...buys, customer: file, receiver: name })
  })
}
/** The only way in. its: as prescription.ts sealed it for this bill just now, or the one of the cart. keys: of the lines that it is for, which may change without another seal. null: there is none, and somebody knows. */
export function setPrescription(cart: Cart, around: Around, its: SealedPrescription | null, keys: readonly number[] = []): Did {
  return byTheSeller(cart, around, (now) => {
    if (its === null) return did({ ...now, prescription: null, isPrescriptionGone: false })
    if (!around.takesPrescriptions) return refuse(now, 'prescription_not_taken')
    const isSame = () => sealedFields.every((name) => now.prescription?.[name] === its[name])
    if (!isSealed(its) || its.billId !== now.id || !(isMade(its) || isSame())) return refuse(now, 'prescription_wrong')
    const isHere = keys.every((key) => now.lines.some((l) => l.key === key))
    return isHere ? did({ ...now, prescription: { ...its, keys: [...new Set(keys)] }, isPrescriptionGone: false }) : refuse(now, 'no_such_line')
  })
}
const isFor = ({ prescription }: Cart, { key }: CartLine) => !!prescription?.keys.includes(key)
/** Also for every line that becomes another product by itself: whoever said what it is for saw the one before, so that has to be said again. */
export const notFor = ({ prescription: its }: Pick<Cart, 'prescription'>, ...gone: readonly Pick<CartLine, 'key'>[]) => its && { ...its, keys: its.keys.filter((each) => !gone.some(({ key }) => key === each)) }
export const isName = (x: unknown) => x === null || typeof x === 'string'
export const isYesNo = (x: unknown) => x === null || typeof x === 'boolean'

/** The same again goes on its line, unless somebody gave a price or a lot there. */
export function addProduct(cart: Cart, around: Around, productId: number, unitId: number, quantity = 1): Did {
  return byTheSeller(cart, around, (now) => {
    if (!isQuantity(quantity)) return refuse(now, 'quantity_wrong')
    const seen = seenWith(better(now, around), around, productId, unitId)
    if (!seen) return refuse(now, 'not_here')
    const same = plainOf(now, productId, unitId)
    if (same) return setQuantity(now, around, same.key, same.quantity + quantity)
    const line: CartLine = { key: now.nextKey, productId, unitId, quantity, given: null, picked: null, newLotExpiresOn: null }
    return did({ ...now, nextKey: now.nextKey + 1, lines: [...now.lines, line], seen })
  })
}

/** A price for one stays, whatever the quantity (POS-02/S9). An amount off the line, lots and a box were for the old one. */
export function setQuantity(cart: Cart, around: Around, key: number, quantity: number): Did {
  return onLine(cart, around, key, (line, now) => {
    if (!isQuantity(quantity)) return refuse(now, 'quantity_wrong')
    if (quantity === line.quantity) return did(now)
    const isMore = quantity > line.quantity
    return change(now, line, { quantity }, ['picked', ...(line.given && 'off' in line.given.how ? ['given' as const] : []), ...(isMore ? ['newLotExpiresOn' as const] : [])], !isMore)
  })
}

/** Then it goes on the line that has the same already, as when it is added again. */
export function setUnit(cart: Cart, around: Around, key: number, unitId: number): Did {
  return onLine(cart, around, key, (line, now) => {
    if (line.unitId === unitId) return did(now)
    const seen = seenWith(now, around, line.productId, unitId)
    if (!seen) return refuse(now, 'not_here')
    const [d, same] = [change({ ...now, seen }, line, { unitId }, ['given', 'picked', 'newLotExpiresOn'], true), plainOf(now, line.productId, unitId)]
    if (!same) return d
    const quantity = same.quantity + line.quantity
    if (!isQuantity(quantity)) return refuse(now, 'quantity_wrong')
    // Together they are on the prescription only when both were.
    return { ...d, into: same.key, cart: { ...d.cart, prescription: notFor(now, line, ...(isFor(now, line) ? [] : [same])), lines: d.cart.lines.filter((l) => l.key !== key).map((l) => (l === same ? { ...l, quantity } : l)) } }
  })
}

/** What comes into an empty bill may be for somebody else. */
function withoutPerson(cart: Cart): Cart {
  const { receiver, buyer, isForAnother, answers, areAnswersCleared } = cart
  const wasAsked = [receiver, buyer, isForAnother].some((x) => x !== null) || topics.some((topic) => answers[topic].is !== 'not_asked')
  return { ...cart, ...notAsked, ...noPrescription(cart), inDate: null, areAnswersCleared: areAnswersCleared || wasAsked }
}

export function removeLine(cart: Cart, around: Around, key: number): Did {
  return onLine(cart, around, key, (line, its) => {
    const lines = its.lines.filter((l) => l !== line)
    const now = lines.length ? its : withoutPerson(its)
    const isLeft = ({ productId }: { productId: number }) => lines.some((l) => l.productId === productId)
    // What comes back later may be other boxes.
    return withoutAmount({ ...now, lines, prescription: notFor(now, line), seen: now.seen.filter(isLeft), inDate: now.inDate && { ...now.inDate, items: now.inDate.items.filter(isLeft) } }, [])
  })
}

/** null: the normal price again. Whether the seller may do so is for givePrice (give.ts) and the gates. */
export function setPrice(cart: Cart, around: Around, key: number, how: LineDiscount | null): Did {
  return onLine(cart, around, key, (line, now) => {
    if (how === null) return change(now, line, { given: null })
    if (!isLineDiscount(how)) return refuse(now, 'discount_wrong')
    const here = lookAt(around, line.productId)
    if (!here || !unitOf(here, line)) return refuse(now, 'not_here')
    const same = now.lines.filter((l) => l.productId === line.productId && l.unitId === line.unitId)
    const normal = priceLines(same.map((l) => toPrice(here, l)))[same.indexOf(line)]!
    if ((overrideOf(how, normal, line.quantity) ?? 0) < 1) return refuse(now, 'discount_wrong')
    return change(now, line, { given: givenBy(now, how) })
  })
}

export function setBillDiscount(cart: Cart, around: Around, how: BillDiscount | null): Did {
  return byTheSeller(cart, around, (now) => (how !== null && !isBillDiscount(how) ? refuse(now, 'discount_wrong') : did({ ...now, discount: how && givenBy(now, how) })))
}

/** Lots that may not be sold are taken here too: the gates stop them and say why. */
export function pickLots(cart: Cart, around: Around, key: number, picked: readonly PickedLot[] | null): Did {
  return onLine(cart, around, key, (line, now) => {
    const here = lookAt(around, line.productId)
    const unit = here && unitOf(here, line)
    if (!unit) return refuse(now, 'not_here')
    if (picked !== null) {
      const isRight = picked.every((p) => isWhole(p.lotId, 1) && isWhole(p.quantity, 1)) && new Set(picked.map((p) => p.lotId)).size === picked.length
      if (!isRight || picked.reduce((n, p) => n + p.quantity, 0) !== line.quantity * unit.factor) return refuse(now, 'lots_wrong')
    }
    return change(now, line, { picked: picked && picked.map(({ lotId, quantity }) => ({ lotId, quantity })) })
  })
}

/** The last day on the box in hand, such as 2026-12-31. The gates say when it is past or no day. */
export function setBoxDay(cart: Cart, around: Around, key: number, newLotExpiresOn: string | null): Did {
  return onLine(cart, around, key, (line, now) => {
    if (newLotExpiresOn !== null && typeof newLotExpiresOn !== 'string') return refuse(now, 'day_wrong')
    return change(now, line, { newLotExpiresOn })
  })
}

/** Both with one press. lotId: all of the line is from that one. null: the rule chooses. Not given: as it was. */
export function setLot(cart: Cart, around: Around, key: number, lotId: number | null | undefined, day: string | null): Did {
  if (lotId === undefined) return setBoxDay(cart, around, key, day)
  const line = cart.lines.find((l) => l.key === key)
  const factor = line && around.products.get(line.productId)?.units.find(({ id }) => id === line.unitId)?.factor
  const picked = pickLots(cart, around, key, lotId === null ? null : [{ lotId, quantity: (line?.quantity ?? NaN) * (factor ?? NaN) }])
  return picked.refused ? picked : setBoxDay(picked.cart, around, key, day)
}

/** One press for all of these, which are the ones on the screen. What was said of others today stays. */
export function sayInDate(cart: Cart, around: Around, items: readonly InDateItem[]): Did {
  return byTheSeller(cart, around, (now) => {
    const [by, on] = [now.sellerId, around.today]
    const before = now.inDate?.by === by && now.inDate.on === on ? now.inDate.items : []
    return did({ ...now, inDate: { by, on, items: [...before.filter((was) => !items.some((is) => is.productId === was.productId)), ...items.map((its) => (its.held.length ? { ...its, numbers: numbersOf(its.held, around) } : its))] } })
  })
}

/** A fingerprint (FNV-1a) of the numbers on the boxes of these lots: another one tells that somebody corrected a number since. */
export function numbersOf(held: readonly PickedLot[], { lotNos }: Pick<Around, 'lotNos'>) {
  let mark = 0x811c9dc5
  for (const char of JSON.stringify(held.map(({ lotId }) => [lotId, lotNos?.get(lotId) ?? null]))) mark = Math.imul(mark ^ char.codePointAt(0)!, 0x01000193)
  return (mark >>> 0).toString(36)
}

export const isSeller = (cart: Cart, { person }: Around) => person.id === cart.sellerId
export const plainOf = ({ lines }: Cart, productId: number, unitId: number) => lines.find((l) => l.productId === productId && l.unitId === unitId && !l.given && !l.picked && l.newLotExpiresOn === null)
const givenBy = <How>({ sellerId }: Cart, how: How): Given<How> => ({ how, by: sellerId, okBy: sellerId })

/** now: the cart to go on with. */
function onLine(cart: Cart, around: Around, key: number, act: (line: CartLine, now: Cart) => Did): Did {
  return byTheSeller(cart, around, (now) => {
    const line = now.lines.find((l) => l.key === key)
    return line ? act(line, better(now, around)) : refuse(now, 'no_such_line')
  })
}

function change(cart: Cart, line: CartLine, to: Partial<CartLine>, clears: Clears[] = [], isLess = false): Did {
  const cleared = clears.flatMap((what): Cleared[] => (line[what] === null ? [] : [{ key: line.key, what, was: line[what] }]))
  const next: CartLine = { ...line, ...Object.fromEntries(clears.map((what) => [what, null])), ...to }
  const now = { ...cart, lines: cart.lines.map((l) => (l === line ? next : l)) }
  return isLess ? withoutAmount(now, cleared) : did(now, cleared)
}

/** An amount off the whole bill was for more than there is now. A share still means the same, but not for whoever comes after an empty bill. */
function withoutAmount(cart: Cart, cleared: Cleared[]): Did {
  const { discount } = cart
  return discount && ('satang' in discount.how || !cart.lines.length) ? did({ ...cart, discount: null }, [...cleared, { key: null, what: 'discount', was: discount }]) : did(cart, cleared)
}

/** What was seen stays as it was when the same product comes again. Otherwise a new price would come in with it unsaid. */
function seenWith(cart: Cart, around: Around, productId: number, unitId: number): Cart['seen'] | null {
  const now = lookAt(around, productId)
  const unit = now && unitOf(now, { unitId })
  if (!unit) return null
  const seen = cart.seen.find((s) => s.productId === productId)
  if (!seen) return [...cart.seen, now]
  return unitOf(seen, { unitId }) ? cart.seen : cart.seen.map((s) => (s === seen ? { ...s, units: [...s.units, unit] } : s))
}

export const unitOf = (seen: Pick<Seen, 'units'>, { unitId }: Pick<CartLine, 'unitId'>) => seen.units.find((u) => u.id === unitId)

// Only these fields get into the cart and out of it, so a cost beside them in the data of the device does not. A new field
// of the rules does not compile until it is here.
const namesOf = <T>(all: Record<keyof T, true>) => Object.keys(all) as (keyof T)[]
export const productFields = namesOf<ProductToSell>({ kind: true, needsPharmacist: true, namedLikeDrug: true, isInfantFormula: true, legalClass: true, hasIngredient: true, isForSale: true, dosageForm: true, baseUnit: true, bottleMl: true })
/** Those that a cart of an older page does not have in what was seen. Missing is not another value, so it is no change (test/scenarios/POS-07.md, S23). */
const laterFields = ['dosageForm', 'baseUnit', 'bottleMl'] as const satisfies (keyof ProductToSell)[]
export const isNotKept = (product: ProductToSell, field: string) => laterFields.some((name) => name === field && product[name] === undefined)
const priceFields = namesOf<ShopPrice>({ kind: true, minQty: true, satang: true, isTotal: true, isCancelled: true, startsAt: true })
export const unitFields = namesOf<UnitForSale>({ id: true, name: true, factor: true, retiredAt: true, prices: true })
const lotFields = namesOf<LotInShop>({ id: true, productId: true, expiresOn: true, sellable: true, quarantined: true, toDestroy: true })
const pick = <T>(from: T, fields: readonly (keyof T)[]) => Object.fromEntries(fields.map((name) => [name, from[name]])) as T

const onlyUnits = (units: readonly UnitForSale[]) => units.map((u) => ({ ...pick(u, unitFields), prices: Array.isArray(u.prices) ? (u.prices as ShopPrice[]).map((p) => (isObject(p) ? pick(p, priceFields) : p)) : u.prices }))
/** With the fields that are named here and no others, for what is kept on the disk. */
export const onlySeen = ({ productId, at, today, topics: its, product, units, lots }: Seen): Seen =>
  ({ productId, at, today, topics: pick(its, topicNames), product: pick(product, productFields), units: onlyUnits(units), lots: lots.map((l) => (isObject(l) ? pick(l, lotFields) : l)) })
const hows = new Set(['price', 'share', 'off', 'satang'])
export const onlyGiven = <How extends object>(given: Given<How> | null): Given<How> | null => given && { how: Object.fromEntries(Object.entries(given.how).filter(([name]) => hows.has(name))) as How, by: given.by, okBy: given.okBy }

/** undefined: this device does not have it any more, or not in a form that can be read. */
export function lookAt(around: Around, productId: number): Seen | undefined {
  const its = around.products.get(productId)
  if (!isObject(its) || !isObject(its.product) || !Array.isArray(its.units) || !its.units.every(isObject)) return undefined
  return {
    productId, at: around.at, today: around.today, topics: pick(around, topicNames) as Seen['topics'], product: pick(its.product as unknown as ProductToSell, productFields),
    units: onlyUnits(its.units as unknown as UnitForSale[]),
    lots: Array.isArray(around.lots) ? lotsFor(around.lots, new Set([productId])) : [], // the gates say that the list is wrong
  }
}

/** Those of these products, those with the same number as one of them, and those of which nobody can tell. */
export function lotsFor(lots: readonly LotInShop[], products: ReadonlySet<number>, picked: Iterable<number> = []): readonly LotInShop[] {
  if (!Array.isArray(lots)) return lots
  const all = lots as LotInShop[]
  const ids = new Set([...picked, ...all.flatMap((l) => (isObject(l) && products.has(l.productId) ? [l.id] : []))])
  return all.filter((l) => !isObject(l) || !isWhole(l.productId, 1) || products.has(l.productId) || ids.has(l.id)).map((l) => (isObject(l) ? pick(l, lotFields) : l))
}

/** For the rules. Customers are not here yet, so nobody is a member. */
export function toPrice(seen: Seen, line: CartLine): LineOfBill {
  const { retiredAt, prices } = unitOf(seen, line)!
  return { productId: line.productId, unitId: line.unitId, product: seen.product, unitRetiredAt: retiredAt, prices, quantity: line.quantity, isMember: false, drugBulkPrice: seen.topics.drugBulkPrice, at: seen.at }
}

/**
 * The price for one that the rules take. It is rounded up, so nobody gives more than was asked. normal: what the line costs
 * among the others of the bill, for so many. null: there is no such price.
 */
export function overrideOf(how: LineDiscount | undefined, { totalSatang }: PricedLine, of: number): number | null {
  if (!how) return null
  if ('price' in how) return how.price
  if (totalSatang === null) return null
  const [total, whole, quantity] = [BigInt(totalSatang), 10_000n, BigInt(of)]
  const left = 'share' in how ? total * (whole - BigInt(how.share)) : (total - BigInt(how.off)) * whole
  const each = left <= 0n ? 0n : (left + whole * quantity - 1n) / (whole * quantity)
  return each * quantity < total ? Number(each) : null // rounded up it may be no less than the normal price
}

export const takenBy = (its: Seen, lines: readonly CartLine[]) =>
  takeLots({ today: its.today, lots: its.lots, lines: lines.map((l) => ({ productId: l.productId, quantity: l.quantity * unitOf(its, l)!.factor, picked: l.picked })) })

/** Other lots that are as good are only shown: other tills sell too, and who is asked all the time stops reading. */
export function isWorse(from: TakenLots, to: TakenLots) {
  if (to.lines) return to.lines.some((lots, i) => lots.some((l) => l.expiresOn === null) && from.lines?.[i]?.every((l) => l.expiresOn !== null))
  if (to.why === 'wrong_input') return from.lines !== null || from.why !== to.why
  const were = !from.lines && from.why === 'short' ? from.short : []
  return to.short.some((s) => !were.some((w) => w.line === s.line && w.lotId === s.lotId))
}

/** With lots that are as good or better as the ones that were seen, so that it is told when they get worse after that. The same for what an older page did not keep. */
export function better(cart: Cart, around: Around): Cart {
  const seen = cart.seen.map((was) => {
    const lines = cart.lines.filter((l) => l.productId === was.productId)
    const now = lookAt(around, was.productId)
    if (!now || lines.some((l) => !unitOf(now, l))) return was
    const missing = laterFields.filter((name) => isNotKept(was.product, name) && now.product[name] !== undefined)
    const s = missing.length ? { ...was, product: { ...was.product, ...pick(now.product, missing) } } : was
    const [from, to] = [takenBy(s, lines), takenBy(now, lines)]
    return JSON.stringify(from) === JSON.stringify(to) || isWorse(from, to) ? s : { ...s, lots: now.lots, today: now.today }
  })
  return seen.some((s, i) => s !== cart.seen[i]) ? { ...cart, seen } : cart
}
