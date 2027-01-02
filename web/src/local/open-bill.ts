import type { KeptBill } from './bill'
import { notAsked, withoutOldAnswers, type Around, type Cart, type CartLine } from './cart'
import { readCart } from './cart-read'
import { cartKeeper, hasMoved, readKept, type LeftCart, type NotMoved, type SoldCart, type WaitingRow } from './cart-store'
import { goesWith, type Mark } from './forget'
import { isSameHere, type Here } from './origin'
import { withPrints, type How } from './label-print'
import type { LabelLineField } from './label-words'
import type { OtherPaid } from './paid'
import { newKey } from './new-key'
import { numbersIn } from './new-product'
import { isSame, type SaleSet } from './sale-data'
import { isFailed } from './store'

// The bill that is being sold, while the page to sell on is away because the screen is locked, and whether it is being paid
// (test/scenarios/POS-01.md, S39 and S40). It may have answers about health in it, so all of it is in memory alone and never in a log.
// cart-store.ts keeps the rest of it on this device, for when the page is closed.

/** names: of its products, also of those that this device does not have any more. hadCustomer: as in cart-store.ts. */
export interface OpenBill { cart: Cart; names: ReadonlyMap<number, string>; round?: string | undefined; hadCustomer?: boolean }
/** How a payment ended. back: nothing was sold, and the bill goes on. */
export type Paid = 'sold' | 'back'
/** A bill that is kept, for whoever is there to see. again: it was kept before, and is not sold twice. otherwise: it was kept before with other goods,
 *  and what is in the cart is not sold. left: a page that was closed kept it, and nobody saw it. isMore: something else came into the cart while nobody knew that it was sold.
 *  isLess: something of the bill went out of the cart then. taker: who takes the drug, for the labels (test/scenarios/LBL-01.md, S13). As the answers it is in memory alone, and it goes as soon as this was seen or the page to sell on goes, as when the screen is locked. Missing: nobody said.
 *  isOfOther: somebody chose another customer since, or none, and the bill stays with the one it was paid with (POS-04/S26). Not said when nobody knows, as after this page was closed.
 *  isOtherPrescription: somebody changed the prescription since, took it out or put one in, and the bill stays with what it was paid with. 'unsure': it is not the one in the cart, and this page did not see that payment, so nobody can tell whether somebody changed it. */
export interface JustSold { bill: KeptBill; how: 'sold' | 'again' | 'otherwise' | 'left'; isMore: boolean; isLess: boolean; isOfOther: boolean; isOtherPrescription?: true | 'unsure'; taker?: Taker; labels?: { draft: LabelDraft } }
export interface Taker { name: string | null; age: { years: number; months: number | null } | null }
/** What somebody typed or chose in the labels before the payment (LBL-01, S26). In memory alone and never in a log, as the answers. Missing: they did not touch it. signer: '' for nobody. picks: by line, the code of a label or '' for none.
 *  edits, wroteFor: by line, label and field, the text, and the age and the name that were typed then. A line is the key of it in the cart, and its place in the bill after the payment.
 *  ticked: by line and label, the warnings of the central data that somebody put in and no pharmacist checked, and the age then.
 *  unsure: products of which a text went, as nobody can tell which line it is of. */
export interface LabelDraft { name?: string | undefined; years?: string | undefined; months?: string | undefined; signer?: string; picks: Readonly<Record<number, string>>; edits: Readonly<Record<string, Partial<Record<LabelLineField, string>>>>; wroteFor: Readonly<Record<string, readonly [age: string, name: string]>>; ticked?: Readonly<Record<string, { age: string; unchecked: readonly string[] }>>; unsure?: readonly number[] }

export function takerOf({ receiver, answers }: Partial<Cart>): Taker | undefined {
  const age = answers?.age.is === 'yes' ? { years: answers.age.years, months: answers.age.months } : null
  return receiver || age ? { name: receiver ?? null, age } : undefined
}
/** Whose files are in a cart or a bill. */
const filesOf = (customer: string | undefined, buyer: string | undefined) => `${customer ?? ''} ${buyer ?? ''}`
const isAnyAsked = ({ answers }: Cart) => Object.values(answers).some((its) => !('is' in its) || its.is !== 'not_asked')
type Line = Pick<CartLine, 'key' | 'productId' | 'unitId' | 'was'>
/** Which one of now the line is, in the same cart. */
const byKey = (_: readonly Line[], now: readonly Line[]) => (line: Line) => now.find((l) => l.key === line.key && l.productId === line.productId)
/** The same where the lines have other keys: by its goods, and its place among those that are the same. With another number of them nobody can tell. */
const byPlace = (was: readonly Line[], now: readonly Line[]) => (line: Line) => {
  const [before, after] = [was, now].map((all) => all.filter((l) => l.productId === line.productId && l.unitId === line.unitId))
  return before!.length === after!.length ? after![before!.indexOf(line)] : undefined
}
/** What it is for, where the lines have other keys. One of which nobody can tell is not on it any more. */
function prescribedAgain({ prescription: its, lines }: Cart, now: readonly Line[]) {
  return its && { ...its, keys: lines.flatMap((line) => (its.keys.includes(line.key) ? (byPlace(lines, now)(line)?.key ?? []) : [])) }
}
/** What a bill says of its prescription, and its goods, with the keys of the lines: those tell the lines apart also when others came or went since. */
function paperOf({ prescription: its, lines }: Cart) {
  const on = lines.filter(({ key }) => its?.keys.includes(key))
  return { says: on.length ? `${its!.seal} ${on.map((l) => lines.indexOf(l) + 1).join()}` : '', goods: lines.map((l) => l.productId).join(), seal: its?.seal, on: on.map(({ key }) => key), keys: lines.map(({ key }) => key) }
}
/** Goods that only came or went are no other prescription. paid: of each payment of this bill that this page knows of. */
function isOtherPaper(cart: Cart, { lines, prescribed }: KeptBill['content'], paid: readonly ReturnType<typeof paperOf>[]): JustSold['isOtherPrescription'] {
  // One that went by itself nobody changed, nor did anybody when only the page was closed.
  if (!cart.prescription && cart.isPrescriptionGone) return undefined
  const [now, says, goods] = [paperOf(cart), prescribed ? `${prescribed.seal} ${prescribed.lines.join()}` : '', lines.map((l) => numbersIn(l).product).join()]
  const then = paid.findLast((each) => each.says === says && each.goods === goods)
  if (!then) return now.says === says ? undefined : 'unsure'
  const isChanged = (!!says && now.seal !== then.seal) || now.keys.some((key) => now.on.includes(key) !== then.on.includes(key))
  return isChanged || undefined
}
/** What was typed for a drug goes with that drug, or goes away. */
function withLines(draft: LabelDraft, was: readonly Line[], now: readonly Line[], how: typeof byKey): LabelDraft {
  const to = new Map(was.map((line) => [line.key, how(was, now)(line)?.key]))
  const [picks, edits, wroteFor, ticked] = [draft.picks, draft.edits, draft.wroteFor, draft.ticked ?? {}].map((all) => Object.fromEntries(Object.entries(all).flatMap(([id, its]) => {
    const [key, ...rest] = id.split(' ')
    const at = to.get(Number(key))
    return at === undefined ? [] : [[[at, ...rest].join(' '), its]]
  }))) as [LabelDraft['picks'], LabelDraft['edits'], LabelDraft['wroteFor'], NonNullable<LabelDraft['ticked']>]
  const typed = new Set(Object.keys({ ...draft.picks, ...draft.edits }).map((id) => Number(id.split(' ')[0])))
  // One that is sold as another by now is told at that one.
  const gone = was.filter(({ key }) => typed.has(key) && to.get(key) === undefined).map(({ key, productId }) => now.find((l) => l.key === key && l.was === productId)?.productId ?? productId)
  return { ...draft, picks, edits, wroteFor, ticked, unsure: [...(draft.unsure ?? []), ...gone].filter((id) => now.some(({ productId }) => productId === id)) }
}
/** The one place that says whether what is of the labels is still of this person, as the cart changes: not once the answers were too old. Another age may be of the same one, and the dialog asks to read it again.
 *  It cannot see that somebody asks a new one of whom nothing was known: that says it itself (dropDraft). name: that somebody typed in the labels. */
function isSamePerson(name: string | undefined, was: Cart, now: Cart, answersHours: Around['answersHours']) {
  if (was === now) return true
  // Whoever changes the bill clears them first, and what they answer then is new.
  if (withoutOldAnswers(was, { at: now.changedAt ?? NaN, answersHours }) !== was) return false
  if (was.customer && was.customer.key !== now.customer?.key) return false
  const typed = name?.trim()
  if (was.receiver !== now.receiver && (was.receiver || (typed && typed !== now.receiver))) return false
  // Nobody said yet: the dialog shows it as whoever buys.
  return !!was.isForAnother === !!now.isForAnother && !(now.areAnswersCleared && isAnyAsked(was) && !isAnyAsked(now))
}
/** What was typed, for the same person and these drugs. */
function draftAfter(draft: LabelDraft, was: Cart, now: Cart, answersHours: Around['answersHours'], how = byKey): LabelDraft | null {
  if (was === now) return draft
  if (!isSamePerson(draft.name, was, now, answersHours)) return null
  const isNamed = was.receiver !== now.receiver
  const isAged = JSON.stringify(was.answers.age) !== JSON.stringify(now.answers.age)
  return { ...withLines(draft, was.lines, now.lines, how), ...(isNamed && { name: undefined }), ...(isAged && { years: undefined, months: undefined }) }
}

/** Why a payment sold nothing, or that nobody knows, in words for whoever comes after the page to pay on went away. */
export interface Unsaid { kind: 'block' | 'warn' | 'unknown'; title: string; text: string }

/** Of what a page that was closed left. missing: the goods that did not come back. others: how many more bills there are. areWaiting: they are with those that were put aside.
 *  latest: nobody could read what was left, and this is the last bill that was sold here, if that can be read. */
export interface LeftOut { missing: readonly string[]; isDiscountGone: boolean; others: number; areWaiting?: boolean; latest?: KeptBill | null }
/** For the bill that comes back. waited: somebody put it aside, and this page does not know what was answered. partly: some of it was sold before, in the bill with this number. */
export interface Words { unsold: Unsaid; unsure: Unsaid; waited: Unsaid; partly: (no: string, goods: readonly string[]) => Unsaid }

export interface Taken { id: string; by: number; all: readonly Pick<OtherPaid, 'channel' | 'amount'>[] }

/** What this page alone knows of a bill that it put aside, with names and answers about health: never kept, and never in a log. mark: see Waits. isListed: it was seen among those that wait. */
interface Aside { till: Here; mark: string; cart: Cart; labels: LabelDraft | null; taken: Taken | null; unsaid: (Unsaid & { id: string }) | null; isListed: boolean }
/** A bill that may have been sold, and that somebody took all goods out of. asked: how much, and when. This page does not know it of one that a closed page left. */
export interface Doubt { till: Here; id: string; asked: { at: number; total: number | null } | undefined }

/** Rounds that are over, at once and also when the store cannot be written, so that a cart that comes back is in none of them. */
const overKey = 'pharmaflow-rounds-over'
const over = (): unknown[] => { try { const its: unknown = JSON.parse(localStorage.getItem(overKey) ?? '[]'); return Array.isArray(its) ? its : [] } catch { return [] } }
const mostOver = 300

const hasCustomer = ({ customer, buyerCustomer }: Cart) => !!(customer ?? buyerCustomer)

/** Made once, above the lock. There is one page to sell on at a device, so there is one bill, and those that wait (test/scenarios/POS-08.md). */
export function openBills() {
  let its: (Here & OpenBill) | null = null
  type Attempt = { id: string; isOld: boolean; round: string }
  let paying: Attempt | null = null
  /** Payments that did not end yet. isOld: somebody began another one of the same bill since. */
  const attempts = new Set<Attempt>()
  /** What somebody typed on the page to pay on that did not come in cash. In memory alone, and gone once it was seen, paid or thrown away. */
  let taken: Taken | null = null
  let labels: { id: string; draft: LabelDraft } | null = null
  let hours: Around['answersHours']
  /** By the id of a cart: another one each time that somebody else takes the drug of it. What was printed in one goes only with a bill that was sold in the same, also when the rest could not be deleted. */
  const rounds = new Map<string, string>()
  const roundOf = (id: string) => { const round = rounds.get(id) ?? newKey(); rounds.set(id, round); return round }
  /** Those in which something may have been printed: only these are noted as over. */
  const mayHavePrints = new Set<string>()
  /** Carts of which the labels that go could not be deleted yet. */
  const unsettled = new Map<string, How>()
  /** Not what is being paid: that may be sold in a moment. */
  function settle(id: string, how = unsettled.get(id)) {
    unsettled.delete(id)
    const failed = () => { unsettled.set(id, how) }
    void withPrints((prints) => prints.settle(id, () => [rounds.get(id), ...[...attempts].flatMap((each) => (each.id === id ? [each.round] : []))], how)).then((did) => { if (isFailed(did)) failed() }, failed)
  }
  /** Of a cart that is not sold like that. name: somebody was named, and all printed for them or for nobody stays. isOld: nobody else came, and only the answers were too old. */
  function endRound(id: string, { name, isOld }: { name?: string; isOld?: boolean } = {}) {
    const from = rounds.get(id)
    if (from && mayHavePrints.has(from)) try { localStorage.setItem(overKey, JSON.stringify([...over(), from].slice(-mostOver))) } catch { /* It is written with the cart too. */ }
    rounds.delete(id)
    settle(id, from && name !== undefined ? { from, to: roundOf(id), name } : isOld ? 'old' : undefined)
  }
  const sold = new Set<string>()
  const unsure = new Set<string>()
  let last: JustSold | null = null
  /** Of bills that went with their device. Nobody sees again what came of them, but for whoever still has the page open that took the money. */
  const forgotten = new Set<string>()
  /** Lines of a bill that went as somebody signed in as another device. The next page tells it. */
  const none = { lines: 0, isUnsure: false }
  let lost = none
  /** The same once a page has told it, until somebody closes that. */
  let gone: typeof none | null = null
  /** The bill that had nothing in it last. What still comes of it is not for the next customer, who gets the same number. */
  let emptied: string | null = null
  const asked = new Map<string, Doubt['asked']>()
  /** At each payment of this bill the name for the labels, by whose files were in it, and its prescription. In memory alone. */
  let paidFor: { id: string; names: Map<string, string | null>; papers: ReturnType<typeof paperOf>[] } | null = null
  /** Told beside each bill after it, until somebody closes it, it is known what came of it, or another one is sold. */
  let doubts: readonly Doubt[] = []
  let unsaid: (Unsaid & { id: string }) | null = null
  const watchers = new Set<() => void>()
  const tell = () => { for (const watcher of watchers) watcher() }
  const disk = cartKeeper(tell)
  /** For which shop and device it was asked what a closed page left. Until then nothing is kept on the device. */
  let brought: { till: Here; isDone: boolean; done: Promise<void> } | null = null
  /** Those of a closed page that are told after the one that is told now. */
  let untold: SoldCart[] = []
  /** The cart with this id has goods in it that this bill sold before. word: says so once the page was closed, until the last of them is out. */
  let follows: { id: string; bill: KeptBill; word?: Unsaid } | null = null
  const inBoth = ({ lines }: Cart) => { const all = follows?.bill.content.lines; return lines.filter((l) => all?.some((one) => [l.productId, l.was].includes(numbersIn(one).product))).map((l) => l.productId) }
  /** The bill that came back without the customer that somebody chose, until there is one again or somebody saw it. */
  let lostCustomer: string | null = null
  const hadCustomer = (cart: Cart) => hasCustomer(cart) || lostCustomer === cart.id
  const toDisk = (here: Here, { cart, names }: OpenBill) => disk.keep(here, { cart, names, hadCustomer: hadCustomer(cart), round: cart.lines.length ? roundOf(cart.id) : undefined }, follows?.id === cart.id && inBoth(cart).length ? follows.bill.id : undefined)
  let leftOut: LeftOut | null = null
  let words: Words | null = null
  /** null: nobody can read which they are. */
  let waiting: readonly WaitingRow[] | null = []
  const asides = new Map<string, Aside>()
  let stopWatching: (() => void) | undefined
  /** The bill that is being put aside, or makes room for another one. */
  let moving: string | null = null
  /** Another one each time that something else came on the screen because of that. how: swapped is both. next: for the empty bill
   *  after it, as long as the page has the same number for one (page). Never one of before: what was sold, renumbered or forgotten with that would be the bill of the next customer. */
  let turn: { how: 'put' | 'back' | 'swapped' | null; page: string | null; next: string } = { how: null, page: null, next: '' }
  const hearWaiting = (rows: readonly WaitingRow[] | null) => {
    waiting = rows
    // Another tab may have thrown it away, or sold it. One that was put aside just now may not be among them yet.
    for (const [id, known] of rows ? asides : []) {
      const isThere = rows!.some((r) => r.id === id && r.waits?.mark === known.mark)
      if (isThere) known.isListed = true
      else if (known.isListed) asides.delete(id)
    }
    tell()
  }
  /** How often the data of this device went from this browser. */
  let forgets = 0
  const left = ({ cart: { id, lines } }: OpenBill) => ({ lines: lines.length, isUnsure: unsure.has(id) || paying?.id === id })
  const stateOf = (id: string) => (sold.has(id) ? 'sold' : paying?.id === id ? 'paying' : moving === id ? 'moving' : null)
  /** What is not over yet. Until then the page is not loaded again. */
  const now = () => (last ? 'sold' : paying ? 'paying' : its ? 'open' : null)
  function tellNext() {
    const [was, open] = [untold.shift(), its]
    if (!was) return
    const { open: then } = readKept(was.row, null)
    its = then && { ...brought!.till, ...then }
    bills.tellSold(was.bill, follows?.bill.id === was.bill.id ? 'otherwise' : 'left')
    sold.add(was.bill.id)
    its = open
    tell()
  }
  /** word: beside it, unless it is worse. */
  function show(till: Here, { cart: back, names }: OpenBill, { row, isUnsure, after }: LeftCart, all: Words, word: Unsaid | null) {
    const cart = { ...back, isPrescriptionGone: !back.prescription && !!row.hadPrescription }
    its = { ...till, cart, names }
    if (!rounds.has(cart.id) && row.round && !over().includes(row.round)) { rounds.set(cart.id, row.round); mayHavePrints.add(row.round) }
    if (isUnsure) unsure.add(cart.id)
    // Not that of a cart that went with another installation.
    follows = after && { id: cart.id, bill: after }
    const again = follows ? inBoth(cart) : []
    if (follows && again.length) follows.word = all.partly(follows.bill.no, again.map((id) => names.get(id) ?? ''))
    const says = isUnsure ? all.unsure : follows?.word ? null : word
    unsaid = says && { ...says, id: cart.id }
    lostCustomer = row.hadCustomer && !hasCustomer(cart) ? cart.id : null
  }
  async function bringBack(mine: NonNullable<typeof brought>, { products }: Pick<SaleSet, 'products'>, all: Words) {
    // What this page has itself comes first.
    if (now()) return
    const before = forgets
    const found = await disk.open(mine.till)
    if (before !== forgets || brought !== mine || now()) return
    if ('is' in found) { leftOut = { missing: [], isDiscountGone: false, others: 0, latest: found.latest }; return }
    const { sold: unseen, open, others, areWaiting } = found
    const back = open && readKept(open.row, products)
    if (back?.open) show(mine.till, back.open, open!, all, all.unsold)
    if (back?.missing.length || back?.isDiscountGone || others) leftOut = { missing: back?.missing ?? [], isDiscountGone: !!back?.isDiscountGone, others, areWaiting }
    untold = unseen
    tellNext()
  }
  const bills = {
    now,
    /** Whether something is lost when this page is closed now. What is kept on the device comes back. */
    wouldGo: () => (last !== null && !disk.has(last.bill.id)) || (its !== null && !disk.isKept(its.cart)),
    whyNotKept: disk.trouble,
    /** What a page that was closed left comes here. Once for a shop and a device, before the page to sell on begins a bill. words: of the bill that comes back. */
    bringBack(set: Here & Pick<SaleSet, 'products'>, all: Words) {
      words = all
      const { shopId, deviceId, installation, deviceAddedAt } = set
      if (brought && isSameHere(brought.till, set)) {
        // The set before may not have said it yet.
        brought.till.installation ??= installation
        brought.till.deviceAddedAt ??= deviceAddedAt
        return brought.done
      }
      const mine = { till: { shopId, deviceId, installation, deviceAddedAt }, isDone: false, done: Promise.resolve() }
      brought = mine
      for (const [id, { till }] of asides) if (!isSameHere(till, set)) asides.delete(id)
      doubts = doubts.filter(({ till }) => isSameHere(till, set))
      waiting = []
      // The numbers are the same, so nobody said that it goes (forget).
      if (its && isSame(its, set) && !isSameHere(its, set)) {
        gone = left(its)
        forgotten.add(its.cart.id)
        its = null
      }
      return (mine.done = bringBack(mine, set, all).finally(() => {
        mine.isDone = true
        // For as long as the program is open: what is here of a bill goes with it, also while the screen is locked.
        stopWatching?.()
        stopWatching = disk.watch(() => brought!.till, hearWaiting)
        tell()
      }))
    },
    isBrought: (till: Here) => !!brought?.isDone && isSameHere(brought.till, till),
    leftOut: () => leftOut,
    seeLeftOut() { leftOut = null; tell() },
    /** With nothing in it there is no bill to go on with. Returns how many lines went with the bill of another shop or device.
     *  isUnsure: the same for whether nobody knows that those were not sold. */
    keep({ shopId, deviceId, installation, deviceAddedAt }: Here, { cart, names }: OpenBill) {
      const here = { shopId, deviceId, installation, deviceAddedAt }
      const [before, followed, drafted, whose] = [now(), follows, labels?.draft, rounds.get(cart.id)]
      for (const id of unsettled.keys()) settle(id)
      if (!cart.lines.length || hasCustomer(cart)) lostCustomer = null
      const cartBefore = its?.cart.id === cart.id ? its.cart : cart
      const isStill = (was: Cart) => isSamePerson(labels?.id === cart.id ? labels.draft.name : undefined, was, cart, hours)
      if (cart.lines.length && !isStill(cartBefore)) endRound(cart.id, { isOld: isStill({ ...cartBefore, answers: notAsked.answers, prescription: null }) })
      else if (cart.receiver && cartBefore.receiver !== cart.receiver) endRound(cart.id, { name: cart.receiver })
      if (labels) {
        const draft = labels.id === cart.id && cart.lines.length ? (its?.cart.id === cart.id ? draftAfter(labels.draft, its.cart, cart, hours) : labels.draft) : null
        labels = draft && { id: cart.id, draft }
      }
      // With the last of it out, what comes next is for somebody else.
      if (!cart.lines.length) {
        for (const id of new Set([cart.id, its?.cart.id ?? cart.id])) if (rounds.has(id)) endRound(id)
        emptied = cart.id
        if (unsaid?.id === cart.id) unsaid = null
        if (taken?.id === cart.id) taken = null
      }
      if (follows?.id === cart.id && !inBoth(cart).length) follows = null
      // Another bill began as its goods went out (use-sale.ts), and not as it was sold.
      const was = !cart.lines.length && its?.cart.id !== cart.id && its && isSameHere(its, here) ? its.cart.id : null
      if (was && unsure.has(was) && last?.bill.id !== was) doubts = [...doubts, { till: here, id: was, asked: asked.get(was) }]
      const went = its && !isSameHere(its, here) ? left(its) : lost
      if (went.lines) gone = went
      its = cart.lines.length && !sold.has(cart.id) && !forgotten.has(cart.id) && !disk.isAside(cart.id) ? { ...here, cart, names } : null
      lost = none
      if (cart.lines.length && last?.how === 'otherwise' && cart.id !== last.bill.id && (follows?.id !== cart.id || follows.bill.id !== last.bill.id)) follows = { id: cart.id, bill: last.bill }
      if (brought && !sold.has(cart.id) && !forgotten.has(cart.id)) toDisk(here, { cart, names })
      if (now() !== before || went.lines || follows !== followed || labels?.draft !== drafted || rounds.get(cart.id) !== whose) tell()
      return went
    },
    /** null: there is none of this shop and this device. wrong: where it cannot be read. */
    of(here: Here): OpenBill | { wrong: string } | null {
      if (!its || !isSameHere(its, here)) return null
      const { cart, wrong } = readCart(its.cart)
      return cart ? { cart, names: its.names } : { wrong }
    },
    /** What the next page tells of another device stays. */
    clear() { if (its) endRound(its.cart.id); its = null; void disk.drop(); tell() },
    /** Somebody wants the page without what is in the cart. False: it may come back, so nothing was thrown away. */
    async throwAway() {
      if (its && !(await disk.throwAway(its.cart.id))) return false
      if (its) endRound(its.cart.id)
      its = null
      tell()
      return true
    },
    waiting: () => waiting,
    /** Who takes the drug or buys it, of a bill that waits. null: no name was given, or this page does not know. seesCustomers: without it nobody reads a name that is of a file. */
    nameOfWaiting({ id, waits }: WaitingRow, seesCustomers = false) {
      const known = asides.get(id)
      if (!known || known.mark !== waits?.mark) return null
      const { receiver, customer, buyer, buyerCustomer } = known.cart
      const [name, file] = receiver?.trim() ? [receiver, customer] : [buyer?.trim() || null, buyerCustomer]
      return file && !seesCustomers ? 'มีลูกค้า' : name
    },
    turn: () => turn,
    /** For an empty bill. id: the one that the page has for it. */
    freeId: (id: string) => (turn.page === id ? turn.next : id),
    /** Whoever holds on to answers has to look whether they are too old. */
    ageWaiting(around: Around) {
      hours = around.answersHours
      for (const [id, known] of asides) {
        const cart = withoutOldAnswers(known.cart, around)
        if (cart !== known.cart) endRound(id, { isOld: true })
        known.labels &&= draftAfter(known.labels, known.cart, cart, hours)
        known.cart = cart
      }
    },
    /** Puts what is on the screen aside, and brings back the bill with this id, if one is given. Both or neither. null: it is done, also on the disk.
     *  What was found, confirmed or noted does not go with it: it is checked again. page: see freeId. */
    async move(open: OpenBill, id: string | null, by: number, at: number, products: SaleSet['products'], page: string): Promise<NotMoved | 'busy' | null> {
      const [own, mine, before] = [open.cart.id, brought, forgets]
      const isOpen = open.cart.lines.length > 0
      if (!mine || !words || moving !== null || stateOf(own) || (!isOpen && id === null)) return 'busy'
      if (isOpen && unsure.has(own)) return 'unsure'
      const mark = newKey()
      moving = own
      tell()
      const did = await disk.move(mine.till, isOpen ? { ...open, hadCustomer: hadCustomer(open.cart), round: roundOf(own), after: follows?.id === own ? follows.bill.id : undefined } : null, { by, at, mark }, id, products)
      moving = null
      const isGone = before !== forgets || brought !== mine
      if (isGone || !hasMoved(did)) { tell(); return isGone || hasMoved(did) ? 'other_till' : did }
      const { put, back } = did
      // At once: whoever opens the list now must not see the one before.
      waiting = waiting && [...(put ? [put] : []), ...waiting.filter((r) => r.id !== id && r.id !== put?.id)]
      if (isOpen) {
        asides.set(own, { till: mine.till, mark, cart: open.cart, labels: labels?.id === own ? labels.draft : null, taken: taken?.id === own ? taken : null, unsaid: unsaid?.id === own ? unsaid : null, isListed: false })
        if (unsaid?.id === own) unsaid = null
      }
      its = taken = follows = labels = lostCustomer = null
      if (back) {
        const { row: { id: whose, waits }, its: { open: { cart, names }, missing, isDiscountGone } } = back
        // Another tab may have had it since, and asked somebody else.
        const mayBe = asides.get(whose)
        const known = mayBe?.mark === waits?.mark ? mayBe : undefined
        asides.delete(whose)
        if (!known) rounds.delete(whose)
        const { receiver, buyer, isForAnother, customer, buyerCustomer, answers, askedOf, ownAnswers, changedAt, areAnswersCleared } = known?.cart ?? cart
        const itsCart = { ...cart, receiver, buyer, isForAnother, customer, buyerCustomer, answers, askedOf, ownAnswers, prescription: prescribedAgain(known?.cart ?? cart, cart.lines), changedAt, areAnswersCleared }
        show(mine.till, { cart: itsCart, names }, back, words, known ? known.unsaid : waits?.isLeft ? words.unsold : words.waited)
        taken = known?.taken ?? null
        // Its lines were counted again.
        const draft = known?.labels && draftAfter(known.labels, known.cart, itsCart, hours, byPlace)
        labels = draft ? { id: whose, draft } : null
        if (missing.length || isDiscountGone) leftOut = { missing, isDiscountGone, others: 0 }
      }
      turn = { how: !back ? 'put' : isOpen ? 'swapped' : 'back', page, next: newKey() }
      tell()
      return null
    },
    /** What was answered in it goes too. null: it is gone. */
    async discard(id: string) {
      const why = await disk.discard(id)
      if (!why) { endRound(id); asides.delete(id); waiting = waiting && waiting.filter((r) => r.id !== id); tell() }
      return why
    },
    gone: () => gone,
    seeGone() { gone = null; lost = none; tell() },
    /** Nobody knows whether what is in the cart was sold. */
    isOpenUnsure: () => !!its && left(its).isUnsure,
    /** The goods in the cart go on as another bill, as nobody can read the one with this number. */
    renumber(id: string, next: string) { if (paidFor?.id === id) paidFor.id = next; if (taken?.id === id) taken = { ...taken, id: next }; if (follows?.id === id) follows = { ...follows, id: next }; if (labels?.id === id) labels = { ...labels, id: next }; if (lostCustomer === id) lostCustomer = next; rounds.set(next, roundOf(id)); void withPrints((prints) => prints.renumber(id, next)) },
    /** The data of a device goes from this browser (forget.ts), and with it what is here of that device. */
    forget(mark: Mark) {
      if (brought && goesWith(mark, brought.till)) { forgets++; leftOut = null; waiting = [] }
      untold = untold.filter(({ bill }) => !goesWith(mark, bill))
      for (const [id, { till }] of asides) if (goesWith(mark, till)) asides.delete(id)
      doubts = doubts.filter(({ till }) => !goesWith(mark, till))
      if (!mark.but) { lost = none; gone = null }
      if (its && goesWith(mark, its)) {
        forgotten.add(its.cart.id)
        paidFor = null
        if (mark.but) lost = left(its)
        if (unsaid?.id === its.cart.id) unsaid = null
        taken = null
        its = labels = null
      }
      if (last && goesWith(mark, last.bill)) last = null
      tell()
    },
    /** The page to sell on goes away. */
    leave() { if (last && forgotten.has(last.bill.id)) { last = null; tell() } },

    /** Until open ends, or somebody says that it is over, the bill is not changed and not paid again. What it ends with counts, also when no page is there. */
    async pay(id: string, open: (round: string) => Promise<Paid>, what?: Doubt['asked']) {
      if (stateOf(id)) return
      asked.set(id, what)
      if (paidFor?.id !== id) paidFor = { id, names: new Map(), papers: [] }
      if (its?.cart.id === id) {
        paidFor.names.set(filesOf(its.cart.customer?.key, its.cart.buyerCustomer?.key), its.cart.receiver)
        paidFor.papers.push(paperOf(its.cart))
      }
      const mine = { id, isOld: false, round: roundOf(id) }
      for (const each of attempts) if (each.id === id) each.isOld = true
      attempts.add(mine)
      unsaid = null
      taken = null
      if (emptied === id) emptied = null
      paying = mine
      tell()
      try {
        if (await open(mine.round) !== 'sold') return
        sold.add(id)
        if (its?.cart.id === id) its = null
      } finally {
        attempts.delete(mine)
        settle(id, unsettled.has(id) ? undefined : 'same')
        if (paying === mine) paying = null
        tell()
      }
    },
    /** Somebody sees that the page to pay on is gone, and it never said how it ended. When it still says sold, that counts.
     *  isUnsold: that page itself says that nothing was sold. */
    comeBack(isUnsold = false) { if (paying && !isUnsold) unsure.add(paying.id); paying = null; tell() },
    /** Each time that something else is typed. Told only once no page to pay on is there. */
    take(id: string, by: number, all: Taken['all']) { taken = all.length ? { id, by, all: all.map(({ channel, amount }) => ({ channel, amount })) } : null },
    takenOf: (id: string) => (taken?.id === id && !stateOf(id) ? taken : null),
    seeTaken() { taken = null; tell() },
    /** No answer came to a payment of this bill, so it may have been sold. */
    doubt(id: string) { unsure.add(id) },
    isUnsure: (id: string) => unsure.has(id),
    doubts: () => doubts,
    seeDoubt(id: string) { doubts = doubts.filter((d) => d.id !== id); tell() },
    /** For a page that is gone. It stays until the bill is paid again, or has nothing in it. */
    leaveWord(id: string, { kind, title, text }: Unsaid) { if (kind !== 'unknown') bills.seeDoubt(id); if (forgotten.has(id) || emptied === id || (its && its.cart.id !== id)) return; unsaid = { id, kind, title, text }; tell() },
    lostCustomer: () => lostCustomer,
    /** Also for when the program opens again. */
    seeLostCustomer() { lostCustomer = null; if (its && brought) toDisk(its, its); tell() },
    wordOf: (id: string) => (unsaid?.id === id ? unsaid : null),
    /** Whether goods in it may have been sold: nobody knows that of this bill, or it goes on after one that sold some. Then the numbers of its products stay, as only those tell which. */
    mayBeSold: (id: string) => unsure.has(id) || follows?.id === id || (last?.how === 'otherwise' && last.bill.id !== id),
    /** Which goods in the cart were sold before. It stays when the bill goes to the payment and comes back. */
    soldBefore: (id: string) => (follows?.id === id ? (follows.word ?? null) : null),

    /** As soon as it is kept, before the payment ends, also when no page is there. It stays until somebody saw it: they have to give the change.
     *  isHere: the page that took the money is still open. */
    tellSold(bill: KeptBill, as: JustSold['how'], isHere = true) {
      if (!isHere && forgotten.has(bill.id)) return
      // The page that is gone took other money than whoever began to take it again since, and it is that which counts.
      const how = as === 'sold' && !isHere && [...attempts].some(({ id, isOld }) => id === bill.id && isOld) ? 'again' : as
      if (taken?.id === bill.id && how !== 'otherwise') taken = null
      const cart = its?.cart.id === bill.id ? its.cart : undefined
      const files = filesOf(bill.content.customer, bill.content.buyerCustomer)
      const isUnlike = !!cart?.lines.length && how !== 'otherwise' && filesOf(cart.customer?.key, cart.buyerCustomer?.key) !== files
      const paid = paidFor?.id === bill.id ? paidFor.names : undefined
      const isOfOther = isUnlike && (!!paid?.has(files) || !!(cart.customer ?? cart.buyerCustomer))
      const taker = !cart || how === 'otherwise' ? undefined : takerOf(isUnlike ? { receiver: paid?.get(files) ?? null } : cart)
      const here = cart?.lines.map((l) => ({ product: l.productId, unit: l.unitId, qty: l.quantity })) ?? []
      // Of the bill itself it is known now. Any other one that is sold here is for the next customer.
      doubts = how === 'otherwise' || how === 'left' || doubts.some(({ id }) => id === bill.id) ? doubts.filter(({ id }) => id !== bill.id) : []
      const lines = bill.content.lines.map((l) => ({ ...l, ...numbersIn(l) }))
      type Goods = Pick<(typeof lines)[number], 'product' | 'unit' | 'qty'>
      const count = (all: readonly Goods[], { product, unit }: Goods) => all.reduce((n, l) => (l.product === product && l.unit === unit ? n + l.qty : n), 0)
      const hasMore = (these: readonly Goods[], those: readonly Goods[]) => how !== 'otherwise' && these.some((l) => count(these, l) > count(those, l))
      // A cart with nothing in it is not here. Somebody took all of it out only when they had the bill back before.
      const isCompared = here.length > 0 || (unsure.has(bill.id) && !forgotten.has(bill.id))
      // Something may have gone out of the cart or come in since.
      const draft = labels?.id === bill.id && how !== 'otherwise' && !isUnlike && withLines(labels.draft, cart?.lines ?? [], lines.map((l, key) => ({ key, productId: l.product, unitId: l.unit })), byPlace)
      const isOtherPrescription = how === 'again' && cart?.lines.length ? isOtherPaper(cart, bill.content, paidFor?.id === bill.id ? paidFor.papers : []) : undefined
      last = { bill, how, isMore: hasMore(here, lines), isLess: isCompared && hasMore(lines, here), isOfOther, ...(isOtherPrescription && { isOtherPrescription }), ...(taker && { taker }), ...(draft && { labels: { draft } }) }
      tell()
    },
    /** A payment of it that nobody knew the end of did sell it. The page to sell on is still there. */
    tellFound(bill: KeptBill) { bills.tellSold(bill, 'again'); sold.add(bill.id); if (its?.cart.id === bill.id) its = null; tell() },
    justSold: () => last,
    draftOf: (id: string) => (labels?.id === id ? labels.draft : undefined),
    /** Only before the payment. */
    keepDraft(id: string, draft: LabelDraft) { if (!sold.has(id) && !forgotten.has(id)) labels = { id, draft }; tell() },
    /** Somebody else takes the drug. */
    dropDraft() { labels = null; if (its) endRound(its.cart.id); tell() },
    /** For whoever prints labels of it. */
    roundOf(id: string) { const round = roundOf(id); mayHavePrints.add(round); return round },
    forgetTaker() { if (last?.taker || last?.labels) { const { taker: _, labels: __, ...rest } = last; last = rest; tell() } },
    see() { paidFor = null; if (last) void disk.drop(last.bill.id); last = null; tellNext(); tell() },
    stateOf,
    watch(watcher: () => void) { watchers.add(watcher); return () => { watchers.delete(watcher) } },
  }
  return bills
}
export type OpenBills = ReturnType<typeof openBills>
