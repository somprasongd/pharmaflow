import { reasonsToSend, type Proven } from './approval'
import { formKey, onDay, type ProductInShop, type SaleSet, type SetInfo, type Till } from './sale-data'
import { lotsOf } from './named-lots'
import { contentOf, inOrder, isBill, isOf, isSameSale, nextNumber, numberOf, codeOf, soldFrom, states, type AroundSale, type KeptBill, type Stuck } from './bill'
import { isWhole } from './cart'
import { checkCart, type CheckedCart } from './cart-check'
import { isTime } from './clock'
import { cashFor, isOtherWay, isSameCash, longestReference, mostPayments, type OtherPaid } from './paid'
import { isOfDevice, isOfOther, originOf, originTables, troublesOf, type Trouble } from './origin'
import { isSame, type TillRow } from './sale-store'
import { toSendWith } from './prescription'
import { dropSeries, isAnswered, isGiven, keepNumber, lastNumberOf, seriesTables } from './series-store'
import { addRow, join, noteApart, openOf, rowFrom, rowsOf, shiftsOf } from './shift'
import { cutRow, dueOf, isCutBy } from './shift-cut'
import { withAdded } from './added-products'
import type { AddedRow } from './new-product'
import type { Failed, Store } from './store'

// Finishes a sale on this device, without the server (test/scenarios/OFF-01.md, from S90 on). bill-send.ts sends it. Nothing here
// goes into a log: it says what somebody bought.

/** may_not_pay: the cart was not ready. number_unknown: there is no series of numbers yet, and series-pull.ts says why. other_till: also when somebody
 *  had to sign in and no set came since, as nobody knows yet which server the bill would be of. data_changed: what the
 *  shop sells, or to what it rounds cash, changed since the cart was checked. lots_changed: another bill took them, a new set has fewer, or
 *  something else is to be said of them now, such as that one is in quarantine. With both read the data
 *  and check the cart again. unreadable: it was finished before, and what was kept of it is damaged. */
type Because = 'may_not_pay' | 'money_short' | 'bill_wrong' | 'data_changed' | 'lots_changed' | 'number_unknown' | 'other_till' | 'unreadable'
/** Only sold is a sale: with anything else take no money, print nothing and keep the cart. isAgain: this event was finished before, with the
 *  same goods for the same money. sold_otherwise: it was finished before with others, which bill has, and what is in the cart is not sold. */
export type Sold = { is: 'sold'; bill: KeptBill; isAgain: boolean } | { is: 'sold_otherwise'; bill: KeptBill } | { is: 'refused'; because: Because } | Failed
/** set and around: what the page sold from, and what checked was made with. code: of the device that is signed in, as GET /api/me says it. tendered: what the buyer gave in cash, in satang.
 *  others: what came in other ways. Whoever is at the device saw that it did. approvals: what people approved, also what does not hold any more. round: see roundOf in open-bill.ts. */
export interface Sale { set: Till; code: string; around: AroundSale; checked: CheckedCart; tendered: number; others?: readonly OtherPaid[]; approvals?: readonly Proven[]; round?: string | undefined }

/** What is not on the server yet, of all that this browser sold. This is the one place that says it. */
export interface Queue {
  /** What goes next, in order, and then what did not get through before and may now. Empty as long as it is not known whose browser this is, or of which series. */
  ready: KeptBill[]
  /** The time that the server said last. */
  at: number
  /** Bills of this till that go by themselves. elsewhere: those of another one that wait. They only go when somebody signs in as that again,
   *  which nobody can once it was revoked. */
  waiting: number; elsewhere: number
  /** Those of another one that a server had before it was restored, until somebody was told. The backup may be from before them. */
  sentElsewhere: number
  /** Of any till. Somebody has to look at each of these. isSeen: the server has it, and somebody here was told. old_server: it has a prescription, and the server of now
   *  would keep that in the bill. It goes by itself once the server can take it. */
  stuck: { no: string; why: Stuck | 'old_server'; isSeen: boolean }[]
  /** Nobody can read these. otherServer: all from before the server had another database, also those that the old one had. Nobody can tell whether
   *  that was a restore, so none of them goes (origin.ts). */
  unreadable: number; otherServer: number
  /** Those of another installation, until somebody was told. They stay here, and nothing has to be done. unsent: how many of them that one never got. */
  left: { all: number; unsent: number }
  /** All that no server is known to have, of any till, but for those that somebody was told of, as in left and sentElsewhere. For the sign-in screen. */
  unsent: number
  /** How many bills have, only here, why somebody went past a gate. That goes when this browser leaves the shop account (sale-store.ts). */
  withReasons: number
  /** The same of the prescriptions. */
  withPrescriptions: number
  /** Why the last one did not get through. Null: the server answered since, or none was sent yet. */
  because: Trouble | null
  /** Another number each time that one did not get through, also for the same reason. */
  times: number
  /** Only this is worth telling whoever sells. What waits goes by itself. */
  needsPeople: boolean
  /** Somebody had to sign in, and no set came since: nothing is sold until then (other_till). */
  isOut: boolean
}

const longest = 30 * 86_400_000
const isOver = (then: unknown, now: number) => isWhole(then, 0) && now - then > longest
const isEvent = (id: string) => /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id)
const refused = <Why extends string>(because: Why) => ({ is: 'refused' as const, because })

const isPaid = ({ method, channel, amount, reference }: OtherPaid) => isOtherWay(method) && !!channel.trim() && isWhole(amount, 1) && (reference === null || reference.length <= longestReference)

/** It keeps those, and people find them there. */
export const isOnServer = ({ why }: { why?: Stuck | 'old_server' | undefined }) => why === 'kept' || why === 'other'

/** What the gates of the stock say, without that there is too little: a sale before this one may be why. */
const ofLots = ({ checked: { findings } }: CheckedCart) => findings.flatMap(({ gate, because, outcome, lines }) => ((gate === 11 || gate === 12) && because !== 'short' ? lines.map((i) => `${gate} ${outcome} ${because} ${i}`) : []))

/** Nothing that is wrong with the shifts keeps the shop from selling: then the bill is kept without one, and the page says so (shift-store.ts). */
async function withShift(keep: (isWithShift: boolean) => Promise<Sold>) {
  const is = await keep(true)
  return is.is === 'failed' && is.because === 'storage' ? keep(false) : is
}

export function billStore({ db, inOne, watch }: Store) {
  const [tables, origin] = [seriesTables(db), originTables(db)]
  const [rows, products, lots, bills] = [db.table<TillRow, string>('sale'), db.table<ProductInShop, number>('products'), db.table<SaleSet['lots'][number], number>('lots'), db.table<KeptBill, string>('bills')]
  const added = db.table<AddedRow, number>('added')

  /** What is kept now, when the cart would still be the same with it. Other products may have changed. Of the lots only that counts which somebody
   *  has to see first, as when one was put in quarantine since: how many there are changes all day. */
  async function stillSo({ checked, around, set, others }: Pick<Sale, 'checked' | 'around' | 'set'> & { others: readonly OtherPaid[] }) {
    const info = await db.table<SetInfo, string>('sale').get(formKey)
    const ids = checked.cart.lines.map((l) => l.productId)
    const its = withAdded((await products.bulkGet(ids)).filter((p) => p !== undefined), (await added.bulkGet(ids)).filter((p) => p !== undefined))
    if (!info) return refused('data_changed')
    const sold = await soldFrom(bills, set.shopId, info.epoch)
    // All of them at once, as one after the other takes much longer.
    const here = (await lots.toArray()).filter((l) => ids.includes(l.productId)).map((l) => ({ ...l, sellable: Math.max(0, l.sellable - (sold.get(l.id) ?? 0)) }))
    const day = onDay({ settings: info.settings, products: its, lots: here }, around.today)
    const standIns = new Map(ids.flatMap((id) => { const each = around.products.get(id); return each?.isStandIn ? [[id, each] as const] : [] }))
    const now = { ...around, ...day, products: new Map([...standIns, ...day.products]), lots: [...day.lots, ...around.lots.filter((l) => standIns.has(l.productId))] }
    const again = checkCart(checked.cart, now)
    const isPrescribedAnew = again.bill.prescription?.seal !== checked.bill.prescription?.seal
    if (now.needsShift !== around.needsShift || isPrescribedAnew || again.changes.some((c) => c.what !== 'lots') || !isSameCash({ checked, around }, { checked, around: now }, others)) return refused('data_changed')
    const before = new Set(ofLots(checked))
    return ofLots(again).every((one) => before.has(one)) ? { is: 'same' as const, info, sold } : refused('lots_changed')
  }

  const ofQueue = [rows, bills, tables.held, origin.server]
  /** Whose browser this is, and of which server. mayGo: both are sure, and the server said which series this device uses now. */
  async function whose() {
    const [till = null, info, from] = await Promise.all([rows.get('till'), db.table<SetInfo, string>('sale').get(formKey), originOf(origin)])
    return { till, from, epoch: info?.epoch ?? from?.epoch ?? '', at: info?.serverTime ?? 0, takes: info?.settings.takesPrescriptions === true, mayGo: !!till && !!info && !!from && !from.isOut && (await isAnswered(tables, till, info.epoch)) }
  }

  /** Bills that were sent long ago, but none of which goods came back since, or whose return still has to go. What is here of their returns says no more than how much it was.
   *  Not together with the mark, as nothing that is wrong with the shifts keeps a bill from being marked. */
  const dropOver = (at: number) => inOne('rw', [bills, origin.server, shiftsOf(db)], async () => {
    const [here, from] = [Date.now(), await originOf(origin)]
    if (!from || from.isOut) return
    const old = await bills.where('state').anyOf(['settled', 'sent']).filter((b) => (b.epoch === from.epoch ? b.state === 'settled' : isOfOther(b, from)) && isOver(b.sentAt, at) && isOver(b.sentHere, here)).primaryKeys()
    if (!old.length) return
    const returns = await shiftsOf(db).filter((r) => !!r.gave && old.includes(r.gave.bill)).toArray()
    const held = new Set(returns.filter((r) => r.sentTo === undefined || (r.sentTo !== from.epoch && !isOfOther(r, from)) || !isOver(r.at, at) || !isOver(r.at, here)).map((r) => r.gave!.bill))
    await bills.bulkDelete(old.filter((id) => !held.has(id)))
    await shiftsOf(db).bulkPut(returns.filter((r) => !held.has(r.gave!.bill)).map((r) => ({ ...r, text: '', gave: { ...r.gave!, lines: [] } })))
  })

  type Whose = Awaited<ReturnType<typeof whose>>
  const isHeld = ({ takes }: Whose, bill: KeptBill) => !!bill.prescription && !takes
  const isBillOf = ({ till, from, epoch, mayGo }: Whose, bill: KeptBill) => mayGo && isSame(bill, till) && isOfDevice(bill, from) && isOf(bill, epoch)

  return {
    /** The number, the bill and what it takes of the lots, or nothing. When no shift is open, or a time of the shop cuts the one that is, that is one more of these, and goes just before the bill. */
    sell: ({ set, code, around, checked, tendered, others = [], approvals = [], round }: Sale) => withShift((isWithShift) => inOne('rw', [rows, products, added, lots, bills, tables.held, tables.numbers, origin.server, db.table('events'), ...(isWithShift ? [shiftsOf(db)] : [])], async (): Promise<Sold> => {
      const { id } = checked.bill
      // Before all else: what it took may be why the cart is not ready any more.
      const before = await bills.get(id)
      if (before && !isBill(before)) return refused('unreadable')
      if (before && !isSame(before, set)) return refused('other_till')
      if (before) return isSameSale(before, checked) ? { is: 'sold', bill: before, isAgain: true } : { is: 'sold_otherwise', bill: before }
      const till = await rows.get('till')
      const from = await originOf(origin)
      if (!till || !isSame(till, set) || from?.isOut) return refused('other_till')
      const given = await lastNumberOf(tables, set)
      if (!given) return refused('number_unknown')
      // Somebody signed in as another device, and its set did not come yet.
      if (codeOf(given.series) !== code) return refused('other_till')
      const total = checked.checked.priced?.totalSatang
      if (!checked.mayPay || !isWhole(total, 0)) return refused('may_not_pay')
      const cash = cashFor({ checked, around }, others)
      if (!cash || !others.every(isPaid) || others.length + (cash.cashSatang ? 1 : 0) > mostPayments) return refused('bill_wrong')
      if (!isWhole(tendered, cash.cashSatang)) return refused('money_short')
      if (!isEvent(id) || !isTime(around.at)) return refused('bill_wrong')
      const same = await stillSo({ around, checked, set, others })
      if (same.is !== 'same') return same
      const { info, sold } = same

      const its = lotsOf(checked, around)
      const seen = new Map(around.lots.flatMap((l) => (around.products.get(l.productId)?.isStandIn ? [[l.id, l] as const] : [])))
      // The set has no lots any more of what is another product by now.
      const here = (await lots.bulkGet(its?.took.map((t) => t.lotId) ?? [])).map((l, i) => l ?? seen.get(its!.took[i]!.lotId))
      if (!its || its.took.some(({ lotId, quantity }, i) => (here[i]?.sellable ?? 0) - (sold.get(lotId) ?? 0) < quantity)) return refused('lots_changed')

      const days = new Map(around.lots.map((l) => [l.id, l.expiresOn]))
      if (here.some((l) => l!.expiresOn !== days.get(l!.id))) return refused('data_changed')

      const device = { ...set, installation: from?.installation, deviceAddedAt: from?.deviceAddedAt, epoch: info.epoch, setAt: info.serverTime }
      const kept = isWithShift ? await rowsOf(db, device) : { rows: [], damaged: [] }
      const [due, isOpen] = [isWithShift ? await dueOf(db, kept) : null, openOf(kept.rows)]
      const open = isCutBy(due, around.at) ? null : isOpen
      const next = { series: given.series, seq: given.seq + 1 }
      const last = nextNumber(isWithShift && !open ? { ...given, ...next } : given, around.at)
      const no = numberOf(last)
      // The last number is damaged when something has this place or a later one, or a bill such a number. ':' comes after every digit.
      const [place, { series, period }] = [[set.shopId, set.deviceId], last]
      const later = bills.where('[shopId+deviceId+no]').between([...place, no], [...place, `RX-${period}-${series}-:`])
      if ((await isGiven(db, set, next)) || (await later.count())) {
        await dropSeries(tables, set)
        return refused('number_unknown')
      }
      const [reasons, prescription] = [reasonsToSend(approvals, checked.checked.seal), toSendWith(checked)]
      const bill: KeptBill = { id, shopId: set.shopId, deviceId: set.deviceId, series: last.series, seq: last.seq, no, epoch: info.epoch, soldWith: { epoch: info.epoch, at: info.serverTime }, state: 'waiting', content: contentOf(checked, around, info.shop, no, { others, cash, tendered }, its.picks, approvals), took: its.took, sentAt: null, ...(!isWithShift && { isNoShift: true }), ...(round && { round }), ...(reasons.length && { reasons }), ...(prescription && { prescription }) }
      if (isWithShift) {
        const shift = open ?? (isCutBy(due, around.at) ? cutRow(device, next, due, around.at) : rowFrom(device, next, { staffId: around.person.id, at: around.at }, { kind: 'open', amountSatang: null, isByProgram: true })!)
        if (!open) await addRow(db, kept.rows, shift)
        await join(db, shift)
      } else await noteApart(db, device, bill)
      await bills.add(bill)
      await keepNumber(tables, set, last) // whoever watches the set hears this, and reads the lots again
      return { is: 'sold', bill, isAgain: false }
    })),

    /** Of this till, in their order: those of a series after all of the one before. unreadable: the ids of those that nobody can read, of any till. They stay. */
    list: (who: Till) => inOne('r', [bills], async () => {
      const all: unknown[] = await bills.toArray()
      const unreadable = all.flatMap((b) => (isBill(b) ? [] : [(b as { id: string }).id]))
      return { bills: all.filter(isBill).filter((b) => isSame(b, who)).toSorted(inOrder), unreadable }
    }),

    queue: () => inOne('r', ofQueue, async (): Promise<Queue> => {
      const its = await whose()
      const { till, from, epoch, at, mayGo } = its
      const [all, known, others, { because, times }, some] = await Promise.all([bills.count(), bills.where('state').anyOf(states).count(), epoch ? bills.where('epoch').notEqual(epoch).count() : 0, troublesOf(origin), bills.where('state').anyOf(['waiting', 'again', 'stuck']).toArray()])
      const left = { all: 0, unsent: 0, seen: 0 }
      if (others) await bills.where('epoch').notEqual(epoch).filter((b) => isOfOther(b, from)).each((b) => {
        if (b.isLeft) { left.seen++; return }
        left.all++
        if (b.state !== 'sent' && b.state !== 'settled' && !isOnServer(b)) left.unsent++
      })
      const otherServer = others - left.all - left.seen
      const open = some.filter((b) => isBill(b) && isOf(b, epoch))
      const [mine, unreadable] = [open.filter((b) => !till || (isSame(b, till) && isOfDevice(b, from))).toSorted(inOrder), all - known + some.filter((b) => !isBill(b)).length]
      const held = mine.filter((b) => isHeld(its, b))
      const [going, stuck] = [mine.filter((b) => b.state !== 'stuck' && !held.includes(b)), open.filter((b) => b.state === 'stuck' || held.includes(b))]
      const away = open.filter((b) => b.state !== 'stuck' && !mine.includes(b))
      const [elsewhere, sentElsewhere] = [away.filter((b) => b.state === 'waiting').length, away.filter((b) => b.state === 'again' && !b.isLeft).length]
      const once = mine.filter((b) => b.state === 'stuck' && !held.includes(b) && (b.why === 'not_kept' || b.why === 'server_error'))
      return {
        ready: mayGo ? [...going, ...once] : [], at, waiting: going.length, elsewhere, sentElsewhere, stuck: stuck.map((b) => ({ no: b.no, why: held.includes(b) ? 'old_server' : (b.why ?? 'not_kept'), isSeen: b.isSeen ?? false })), unreadable, otherServer, left: { all: left.all, unsent: left.unsent }, unsent: all - known + some.filter((b) => !isOnServer(b) && !(b.isLeft && (isOfOther(b, from) || away.includes(b)))).length, because, times,
        withReasons: some.filter((b) => !!b.reasons && !isOnServer(b)).length, withPrescriptions: some.filter((b) => !!b.prescription && !isOnServer(b)).length,
        needsPeople: stuck.some((b) => !b.isSeen) || unreadable + otherServer + left.all + elsewhere + sentElsewhere > 0 || because === 'revoked',
        isOut: from?.isOut === true,
      }
    }),
    /** What is kept of this bill. Null: nothing of this till that can be read, so nobody knows more than before. */
    find: (who: Till, id: string) => inOne('r', [bills], async () => { const bill = await bills.get(id); return { bill: isBill(bill) && isSame(bill, who) ? bill : null } }).then((its) => ('bill' in its ? its.bill : null)),
    /** Just before it is sent, as somebody may have signed in as another device, or the server been restored, since queue, or another tab had it sent, and then its prescription is not here any more. One that goes again
     *  is counted before it goes, as another tab may send it too, and this one may be closed before the answer. */
    isNext: (bill: KeptBill) => inOne(bill.state === 'again' ? 'rw' : 'r', ofQueue, async () => {
      const [its, now] = [await whose(), await bills.get(bill.id)]
      const isNext = isBillOf(its, bill) && now?.state === bill.state && now.epoch === bill.epoch && !isHeld(its, bill) && !now.prescription === !bill.prescription
      if (isNext && bill.state === 'again') await bills.update(bill.id, { tries: (now.tries ?? 0) + 1 })
      return isNext
    }),
    /** Whether it may be sent once more, though the server has it. */
    isOurs: (bill: KeptBill) => inOne('r', ofQueue, async () => isBillOf(await whose(), bill)),
    /** Whether the bills of this browser, and what happened to its shifts, may go now. Null: it has none. */
    isReady: () => inOne('r', [...ofQueue, shiftsOf(db)], async () => ((await bills.count()) || (await shiftsOf(db).count()) ? (await whose()).mayGo : null)),
    /** Somebody was told of those that the server has and could not record. Those that are only here go on being told. */
    see: () => inOne('rw', [bills], () => bills.where('state').equals('stuck').filter(isOnServer).modify({ isSeen: true })),
    /** Somebody was told of those of another installation. */
    seeLeft: () => inOne('rw', [bills, origin.server], async () => { const from = await originOf(origin); return bills.filter((b) => isOfOther(b, from)).modify({ isLeft: true }) }),
    /** Somebody was told of those in sentElsewhere. */
    seeSent: () => inOne('rw', ofQueue, async () => { const { till, from, epoch } = await whose(); return bills.where('state').equals('again').filter((b) => isOf(b, epoch) && !(isSame(b, till) && isOfDevice(b, from))).modify({ isLeft: true }) }),
    note: (because: Trouble | null) => inOne('rw', [origin.server], async () => { const was = await troublesOf(origin); if (because || was.because) await origin.server.put({ key: 'trouble', because, times: was.times + (because ? 1 : 0) }) }),
    /** Whenever queue may say something else. */
    watch: (tell: () => void) => watch(['bills', 'sale', 'series', 'server'], tell),

    /** sent: the server has it. waiting: it has to be sent again, as after the server was restored. settled: sent, and it was off the lots there
     *  before, unless it was tried more than once since a restore, as then the server may have it only from one of those. Bills that were sent
     *  more than 30 days before go now, and no others ever do. at: by the clock of the server. Either clock may be wrong once, so that of this
     *  device, which nobody has to give, has to say so too. Those of another database than the one of now stay, as nobody knows whether the
     *  server has them. But what another installation had goes too, settled or not, as no set of that one comes any more. epoch: when it is not of that one any more, what is told here was said by the server before.
     *  One that is stuck again after it was not has to be told again. */
    mark: (who: Till, id: string, state: 'waiting' | 'sent' | 'settled' | 'stuck', at: number, { why, epoch, serverId }: { why?: Stuck; epoch?: string | undefined; serverId?: number | undefined } = {}) => inOne('rw', [bills, origin.server], async (): Promise<{ is: 'marked' } | { is: 'refused'; because: 'no_such_bill' | 'other_till' | 'other_server' } | Failed> => {
      const bill = await bills.get(id)
      if (!bill) return refused('no_such_bill')
      if (!isSame(bill, who)) return refused('other_till')
      if (epoch !== undefined && epoch !== bill.epoch) return refused('other_server')
      // Another tab had it sent meanwhile, and what went with it is gone.
      if (why === 'server_error' && (bill.state === 'sent' || bill.state === 'settled' || (bill.state === 'stuck' && isOnServer(bill)))) return { is: 'marked' }
      const [here, isSent] = [Date.now(), state === 'sent' || state === 'settled']
      const its = state === 'settled' && (bill.tries ?? 0) > 1 ? 'sent' : state
      // Once the server has all of it, why somebody went past a gate is there and nowhere here, and so is the prescription.
      const hasAll = isSent || isOnServer({ why })
      if (its !== 'sent' || bill.state !== 'settled') await bills.update(id, { state: its, why, ...(hasAll && { reasons: undefined, prescription: undefined }), ...(serverId !== undefined && { serverId }), sentAt: isSent ? at : null, sentHere: isSent ? here : undefined, isSeen: bill.state === 'stuck' && state === 'stuck' ? bill.isSeen : undefined })
      return { is: 'marked' }
    }).then(async (is) => { if (is.is === 'marked') await dropOver(at); return is }),
  }
}
