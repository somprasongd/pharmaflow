import { mayBeDrug, type ProductToSell } from '@pharmaflow/rules'
import type { BillReturnable, BillReturnedPayment, BillReturnLine, BillReturnPaid, SalesScope } from '@/api/api.gen.schemas'
import { getGetMeUrl } from '@/api/org'
import { getSendOfflineReturnsUrl } from '@/api/sale'
import { comesTo, inCoins } from '@/ui/return-money'
import { askServer } from './ask'
import { inOrder, isBill, isOf, type BillContent, type KeptBill } from './bill'
import { isOnServer } from './bill-store'
import { isObject, isWhole } from './cart'
import { isTime, thaiDay, thaiTime } from './clock'
import { eventsFirst, forAnswer, mostReturns } from './event-first'
import { give, type Left } from './event-give'
import { isSameHere } from './origin'
import { formKey, isSame, type ProductInShop, type SaleSet, type SetInfo, type Till } from './sale-data'
import { isAnswered, keepNumber, nextPlace, seriesTables } from './series-store'
import { addRow, isUnknown, join, overOf, rowFrom, rowsOf, shiftsOf, type Gave, type HereNow, type ShiftRow } from './shift'
import { cutFirst } from './shift-cut'
import { goingOf, hereNow, shiftStore } from './shift-store'
import type { Failed, Store } from './store'
import { unlockStore } from './unlock-store'

// Gives money back for goods of a bill of this very device while it has no server, and sends that later (test/scenarios/BIL-03.md, from S97 on, and OFF-01.md, from S423 on). The customer has the money
// at once, so it refuses whatever this device does not know for sure. return-store.ts is for when there is a server. Nothing here goes into a log: the reason may say something about health.

/** The server takes no longer ones. */
const [mostLines, mostWays, longestReason] = [1000, 10, 200]
/** How often it looks whether a bill or a return keeps others back while the server is there, and after how many times those go without it. That is longer than bill-send.ts waits before it tries once more. */
const [look, looks] = [60_000, 6]
/** In satang, where the shop does not round. As smallestCoin of internal/modules/sale/returns.go. */
const smallestCoin = 25

/** maySell: whether what comes back of this lot may be sold again. pharmacist: only when a pharmacist who may dispense gives it back. */
export interface LotHere { lotId: number; expiresOn: string | null; soldQty: number; returnedQty: number; leftQty: number; maySell: 'yes' | 'pharmacist' | 'no' }
/** As BillReturnable, by what this device knows. lots: empty when it does not know from which. returnedNoLotQty: what came back and is of none of lots. */
export interface LineHere extends Pick<BillReturnable, 'line'> { qtyBase: number; netSatang: number; returnedNoLotQty: number; leftQty: number; lots: LotHere[] }
/** One return that this device made of a bill. isSent: the server that is there now has it. isKept: only for people. over: what became of the shift that cash of it is of, or null, also when none of it is cash. staffId: who pressed. A way or an amount of payments is null when nobody knows. */
export interface GivenHere { at: number; staffId: number; amountSatang: number; isVoid: boolean; isSent: boolean; isKept: boolean; over: ReturnType<typeof overOf>; payments: BillReturnPaid[] }
/** What a page shows before somebody gives anything back. */
export interface ReturnableHere { bill: KeptBill; paidSatang: number; cashStepSatang: number; lines: LineHere[]; returns: GivenHere[] }
/** returnedSatang: what this very device gave back of it, with the server or without. Null: nothing. serverId: its billId on the server that is there now. Missing: nobody knows it, or that server has it not. */
export interface BillHere { bill: KeptBill; returnedSatang: number | null; serverId?: number }
/** Who looks. salesScope: whose bills they see. While nobody knows it is their own. */
export interface Viewer { staffId: number; salesScope?: SalesScope | undefined }
/** One that does not say who sold it is of nobody. */
const sees = ({ staffId, salesScope }: Viewer, { content }: KeptBill) => salesScope === 'all' || content.seller === staffId
/** id: a UUID (newKey), and the same one when somebody presses again, so that it is there once. bill: its id here. isOpen: whether staffId still has the screen. amountSatang: what the screen showed, with or without what the
 *  cash was raised by. A line may be there once for each lot and condition. lotId null: nobody knows. */
export interface ToReturnHere {
  till: Till; id: string; bill: string; staffId: number; at: number; isOpen: () => boolean
  asks: { reason: string; amountSatang: number; isVoid: boolean; lines: BillReturnLine[]; payments: BillReturnedPayment[] }
}
/** needs_server: it is not a bill of this device, or one that this person does not see, or came back with the server before, so only the server knows what is left. server_there: ask that one. look_first: nobody knows yet what became of a return that may be of this bill.
 *  amount_unknown: nobody can tell from the bill what it comes to. amount_changed: amountSatang is what is right, before its cash is raised. other: this id has another return, or one that was paid otherwise, and was is what is kept of it. */
export type Because = 'needs_server' | 'server_there' | 'look_first' | 'amount_unknown' | 'amount_changed' | 'too_many' | 'not_whole' | 'may_not_sell' | 'no_right' | 'locked' | 'other_till' | 'number_unknown' | 'other' | 'wrong'
type Refused = { is: 'refused'; because: Because; line?: number; amountSatang?: number; was?: { amountSatang: number; cashSatang: number; lines: Gave['lines'] } }
/** Only returned is a return: the money may be given now, amountSatang of it. With anything else give none. */
/** over: what became of the shift that its cash is of, when it was kept before. */
export type ReturnedHere = { is: 'returned'; amountSatang: number; isAgain: boolean; over?: ReturnType<typeof overOf> | undefined } | Refused | Failed
const refused = (because: Because, more: Omit<Refused, 'is' | 'because'> = {}): Refused => ({ is: 'refused', because, ...more })
const sumOf = (all: readonly number[]) => all.reduce((sum, n) => sum + n, 0)

/** What the customer paid, and the net of each line, as price of internal/modules/sale/returns.go. Null: the bill does not say all, or it does not add up. */
function pricesOf({ total, rounding = 0, payments, cash, lines }: BillContent) {
  const paid: unknown[] = Array.isArray(payments) ? payments.map((p) => p.amount) : [cash?.amount]
  const nets = lines.map((l) => (isWhole(l.total, 0) && isWhole(l.discount ?? 0, 0, l.total) ? l.total - (l.discount ?? 0) : NaN))
  const isRight = paid.every((n) => isWhole(n, 0)) && lines.every((l) => isWhole(l.qty * l.factor, 1)) && sumOf(nets) === total && sumOf(paid as number[]) === total + rounding
  return isRight ? { paidSatang: total + rounding, nets } : null
}
/** In what ways the money of a return went back. The text of it may be damaged. */
function waysIn({ text, gave }: ShiftRow): BillReturnPaid[] {
  let its: unknown
  try { its = JSON.parse(text) } catch { /* Not known. */ }
  const ways: unknown[] = isObject(its) && Array.isArray(its.payments) ? its.payments : []
  const isKnown = ways.every((p) => isObject(p) && typeof p.method === 'string' && isWhole(p.amountSatang, 1)) && sumOf(ways.map((p) => (p as { amountSatang: number }).amountSatang)) === gave!.amountSatang
  return isKnown ? (ways as BillReturnPaid[]) : [{ method: null, channel: null, amountSatang: null }]
}
const isRight = ({ staffId, at, asks: { reason, amountSatang, lines, payments } }: ToReturnHere) =>
  isWhole(staffId, 1) && isTime(at) && isWhole([...reason.trim()].length, 1, longestReason) && isWhole(lines.length, 1, mostLines) && lines.every((l) => isWhole(l.line, 1) && isWhole(l.qty, 1)) &&
  new Set(lines.map((l) => `${l.line} ${l.lotId} ${l.condition}`)).size === lines.length && payments.length <= mostWays && payments.every((p) => isWhole(p.amountSatang, 1)) && sumOf(payments.map((p) => p.amountSatang)) === amountSatang
const cashIn = (payments: readonly BillReturnedPayment[]) => sumOf(payments.map((p) => (p.method === 'cash' ? p.amountSatang : 0)))
/** Those of a lot first, or the server would take what is of no lot from it before. */
const inOrderOfLots = (lines: readonly BillReturnLine[]) => lines.toSorted((a, b) => Number(a.lotId === null) - Number(b.lotId === null))
/** Of what somebody pressed before, or something else with its id. */
const isSameReturn = ({ gave, amountSatang }: ShiftRow, { bill, asks }: ToReturnHere) => gave?.bill === bill && gave.amountSatang === asks.amountSatang && amountSatang === cashIn(asks.payments) && gave.isVoid === asks.isVoid &&
  gave.lines.length === asks.lines.length && inOrderOfLots(asks.lines).every((l, i) => { const g = gave.lines[i]!; return g.line === l.line && g.qty === l.qty && g.condition === l.condition && (l.lotId === null || g.lotId === l.lotId) })
/** What is left of each lot of a line, as takeOfflineReturn of internal/modules/sale/offline_return.go counts it, by test/cases/return-lots.json: what is of no lot is of the first ones that have some. */
function lotsLeft(sold: readonly { lot: number; qty: number }[], back: readonly { lotId: number | null; qty: number }[]) {
  const left = new Map(sold.toSorted((a, b) => a.lot - b.lot).map((p) => [p.lot, p.qty]))
  for (const { lotId, qty } of back) {
    let rest = qty
    for (const lot of lotId === null ? [...left.keys()] : [lotId]) { const [some, had] = [Math.min(rest, left.get(lot) ?? 0), left.get(lot) ?? 0]; left.set(lot, had - some); rest -= some }
  }
  return left
}
/** Also when it only says that it does not know who asks. */
export const isServerThere = () => askServer(getGetMeUrl(), { cache: 'no-store', signal: AbortSignal.timeout(forAnswer) }).then(({ status }) => status > 0 && status < 500)

const body = (returns: string[]) => ({ clock: thaiTime(Date.now()), returns })

export function returnHereStore(opened: Store) {
  const { db, inOne, watch } = opened
  const [bills, shifts, numbers, sale] = [db.table<KeptBill, string>('bills'), shiftsOf(db), seriesTables(db), db.table<SetInfo, string>('sale')]
  const [lots, products] = [db.table<SaleSet['lots'][number], number>('lots'), db.table<ProductInShop, number>('products')]
  const all = [sale, bills, shifts, lots, products, db.table('server'), numbers.held, numbers.numbers, db.table('events')]

  /** In a transaction. What of this bill can come back here, by the day of at. One that they may not see is as one that is not here. */
  async function returnable(here: HereNow, { rows, damaged }: Awaited<ReturnType<typeof rowsOf>>, id: string, at: number, by: Viewer): Promise<ReturnableHere | Refused> {
    const bill: unknown = await bills.get(id)
    // Of a bill that the server has otherwise nobody here knows what was sold.
    if (!isBill(bill) || !isSameHere(bill, here) || !isOf(bill, here.epoch) || bill.why === 'other' || !sees(by, bill)) return refused('needs_server')
    if (damaged.some((r) => !['open', 'cut', 'count', 'cash_in', 'cash_out', 'close', 'unused'].includes(r.kind))) return refused('needs_server')
    if (rows.some((r) => r.back?.no?.startsWith(`RF-${bill.no}-`))) return refused('needs_server')
    if (rows.some((r) => isUnknown(r) && (r.back?.billNo ?? bill.no) === bill.no)) return refused('look_first')
    const [prices, info] = [pricesOf(bill.content), await sale.get(formKey)]
    const step = info?.settings.cashRounding
    if (!prices || step === undefined) return refused('amount_unknown')
    const before = rows.flatMap((r) => (r.gave?.bill === id ? [{ ...r.gave, at: r.at, staffId: r.staffId, isSent: r.sentTo === here.epoch, isKept: r.isKept === true, over: r.amountSatang ? overOf(rows, r) : null, payments: waysIn(r) }] : []))
    const backOf = (line: number) => before.flatMap((g) => g.lines.filter((l) => l.line === line))
    // After a restore the server may have given the number to another lot.
    const isKnown = (bill.soldWith?.epoch ?? null) === here.epoch
    const ids = [...new Set(bill.content.lines.flatMap(({ picked }) => picked?.map((p) => p.lot) ?? []))]
    const [now, goods] = [await lots.bulkGet(ids), await products.bulkGet(bill.content.lines.map((l) => l.product))]
    const lines = bill.content.lines.map(({ picked, qty, factor }, i): LineHere => {
      const [line, qtyBase, its] = [i + 1, qty * factor, goods[i]?.product]
      const back = sumOf(backOf(line).map((l) => l.qty))
      const leftQty = qtyBase - back
      const known = isKnown && picked && sumOf(picked.map((p) => p.qty)) === qtyBase && new Set(picked.map((p) => p.lot)).size === picked.length ? picked : []
      const rest = lotsLeft(known, backOf(line))
      const ofLots = known.map(({ lot: lotId, qty: soldQty }): LotHere => {
        const [lot, returnedQty] = [now.find((each) => each?.id === lotId), soldQty - rest.get(lotId)!]
        const isGood = lot && (lot.expiresOn === null || lot.expiresOn >= thaiDay(at)) && !lot.quarantined && !lot.toDestroy
        return { lotId, expiresOn: lot?.expiresOn ?? null, soldQty, returnedQty, leftQty: soldQty - returnedQty, maySell: !isGood ? 'no' : its && !mayBeDrug(its as ProductToSell) ? 'yes' : 'pharmacist' }
      })
      return { line, qtyBase, netSatang: prices.nets[i]!, returnedNoLotQty: back - sumOf(ofLots.map((l) => l.returnedQty)), leftQty, lots: ofLots }
    })
    return { bill, paidSatang: prices.paidSatang, cashStepSatang: step || smallestCoin, lines, returns: before.map(({ at: then, staffId, amountSatang, isVoid, isSent, isKept, over, payments }) => ({ at: then, staffId: staffId!, amountSatang, isVoid, isSent, isKept, over, payments })) }
  }

  const keep = (its: ToReturnHere, rights: readonly string[], salesScope?: SalesScope) => inOne('rw', all, async (): Promise<ReturnedHere> => {
    const { till, id, staffId, at, isOpen, asks: { reason, amountSatang, isVoid, lines: asked, payments } } = its
    const [here, was] = [await hereNow(db), await shifts.get(id)]
    if (was) return isSameReturn(was, its) ? { is: 'returned', amountSatang, isAgain: true, over: overOf(here ? (await rowsOf(db, here)).rows : [], was) ?? undefined } : refused('other', was.gave && { was: { amountSatang: was.gave.amountSatang, cashSatang: was.amountSatang ?? 0, lines: was.gave.lines } })
    if (!here || !isSame(here, till)) return refused('other_till')
    const kept = await rowsOf(db, here)
    const { rows } = kept
    const data = await returnable(here, kept, its.bill, at, { staffId, salesScope })
    if ('is' in data) return data
    const lines: BillReturnLine[] = []
    for (const { line, lotId: said, qty, condition } of inOrderOfLots(asked)) {
      const of = data.lines[line - 1]
      if (!of) return refused('wrong', { line })
      const lot = said === null && of.lots.length === 1 ? of.lots[0] : of.lots.find((l) => l.lotId === said)
      if (said !== null && !lot) return refused('wrong', { line })
      const alike = lines.filter((l) => l.line === line)
      if (sumOf(alike.map((l) => l.qty)) + qty > of.leftQty || (lot && sumOf(alike.flatMap((l) => (l.lotId === lot.lotId ? [l.qty] : []))) + qty > lot.leftQty)) return refused('too_many', { line })
      if (condition === 'sellable' && !(lot?.maySell === 'yes' || (lot?.maySell === 'pharmacist' && rights.includes('dispense-controlled')))) return refused('may_not_sell', { line })
      lines.push({ line, lotId: lot?.lotId ?? null, qty, condition })
    }
    if (isVoid && sumOf(lines.map((l) => l.qty)) !== sumOf(data.lines.map((l) => l.leftQty))) return refused('not_whole')
    const worth = comesTo(data, lines)
    if (worth === null) return refused('amount_unknown')
    const [cash, up] = [cashIn(payments), amountSatang - worth]
    const before = [{ method: 'cash' as const, channel: null, amountSatang: cash - up }, { method: 'transfer' as const, channel: null, amountSatang: amountSatang - cash }]
    if (up && (up < 0 || cash < up || inCoins(before, data).up !== up)) return refused('amount_changed', { amountSatang: worth })

    const place = await nextPlace(db, numbers, here)
    if (!place) return refused('number_unknown')
    // The last thing that is asked: from here on it is kept, or nothing is.
    if (!isOpen()) return refused('locked')
    let { open, place: { last, next } } = await cutFirst(db, here, kept, place, at)
    if (!open) {
      open = rowFrom(here, next, { staffId, at }, { kind: 'open', amountSatang: null, isByProgram: true })!
      await addRow(db, rows, open)
      next = { ...next, seq: next.seq + 1 }
    }
    const { setAt, ...device } = here
    const { id: billEventId, no: billNo } = data.bill
    const text = JSON.stringify({ eventId: id, billEventId, billNo, ...next, at: thaiTime(at), staffId, epoch: here.epoch, setAt: new Date(setAt).toISOString(), reason: reason.trim(), amountSatang, isVoid, lines, payments })
    await addRow(db, rows, { ...device, ...next, id, shiftId: open.shiftId, at, staffId, kind: 'return', amountSatang: cash, text, gave: { bill: its.bill, no: billNo, amountSatang, isVoid, lines } })
    await join(db, open)
    await keepNumber(numbers, here, { ...last, ...next })
    return { is: 'returned', amountSatang, isAgain: false }
  })

  const events = eventsFirst(opened, new AbortController().signal, forAnswer)
  const { answered } = shiftStore(opened)
  const unlocks = unlockStore(opened)

  /** What keeps others back now, and what they waited for long enough. */
  let holds: string[] = []
  const passed = new Set<string>()
  // A return waits until the server that is there now has its bill, or this device has not, and for the bills before it. The first one goes first. One that is damaged goes too, as that server keeps it for people.
  const toSend = () => inOne('r', all, async () => {
    const here = await hereNow(db)
    if (!here || !(await isAnswered(numbers, here, here.epoch))) return []
    const going = goingOf(await rowsOf(db, here), here).filter((r) => r.kind === 'return')
    if (!going.length) { holds = []; return [] }
    const sold = new Map((await bills.bulkGet(going.flatMap((r) => (typeof r.gave?.bill === 'string' ? [r.gave.bill] : [])))).map((b) => [b?.id, b]))
    const waiting = (await bills.where('state').anyOf(['waiting', 'again']).toArray()).filter((b) => isBill(b) && isSameHere(b, here) && isOf(b, here.epoch) && !passed.has(b.id))
    const isHeld = (r: ShiftRow) => waiting.some((b) => inOrder(b, r) < 0)
    const ready = going.filter((r) => { const b = sold.get(r.gave?.bill); return !isHeld(r) && (!b || !isBill(b) || (isOf(b, here.epoch) && (b.state === 'sent' || b.state === 'settled' || isOnServer(b)))) }).toSorted((a, b) => Number(passed.has(a.id)) - Number(passed.has(b.id)))
    holds = going.some(isHeld) ? waiting.toSorted(inOrder).map((b) => b.id) : ready.length > 1 && !passed.has(ready[0]!.id) ? [ready[0]!.id] : []
    return ready.map(({ id, series, seq, text }) => ({ id, series, seq, text, epoch: here.epoch }))
  })

  return {
    /** The bills of this device that they may see, the last one first. unreadable: how many nobody can read, of any device. */
    list: (who: Till, by: Viewer) => inOne('r', all, async (): Promise<{ bills: BillHere[]; unreadable: number }> => {
      const [here, kept]: [HereNow | null, unknown[]] = [await hereNow(db), await bills.toArray()]
      const returned = new Map<string, number>()
      for (const { kind, gave, back } of here ? (await rowsOf(db, here)).rows : []) {
        const of = kind !== 'return' ? undefined : (gave?.bill ?? back?.no?.replace(/^RF-(.*)-\d+$/, '$1'))
        if (of) returned.set(of, (returned.get(of) ?? 0) + (gave ?? back)!.amountSatang)
      }
      const good = kept.filter(isBill)
      const ours = good.filter((b) => isSame(b, who) && sees(by, b)).toSorted((a, b) => inOrder(b, a))
      const sumBack = ({ id, no }: KeptBill) => (returned.has(id) || returned.has(no) ? (returned.get(id) ?? 0) + (returned.get(no) ?? 0) : null)
      return { bills: ours.map((bill) => ({ bill, returnedSatang: sumBack(bill), ...(here && isOf(bill, here.epoch) && bill.state !== 'again' && bill.serverId !== undefined && { serverId: bill.serverId }) })), unreadable: kept.length - good.length }
    }),
    /** What can come back of a bill of this device. at: now, by the clock that bills are sold by. */
    look: (bill: string, at: number, by: Viewer) => inOne('r', all, async () => { const here = await hereNow(db); return here ? returnable(here, await rowsOf(db, here), bill, at, by) : refused('needs_server') }),
    /** The one way to give money back without the server. */
    giveBack: async (its: ToReturnHere): Promise<ReturnedHere> => {
      if (!isRight(its)) return refused('wrong')
      const was = await inOne('r', [shifts], async () => ({ row: await shifts.get(its.id) }))
      if ('is' in was) return was
      // What is kept already is only told again.
      if (was.row) return keep(its, [])
      if (await isServerThere()) return refused('server_there')
      const who = await unlocks.now(its.staffId)
      return who.is === 'open' && who.person.rights.includes('refund') ? keep(its, who.person.rights, who.person.salesScope) : refused('no_right')
    },

    /** Whether a return with this id is here, so nobody gives the money twice nor for nothing. */
    isKept: (id: string) => inOne('r', [shifts], async () => (await shifts.get(id)) !== undefined),
    /** For event-first.ts, which sends the events before them by itself. */
    events: { toSend, answered, body, watchEvents: () => () => {} },
    // For event-send.ts.
    toSend,
    give: async (some: { id: string; series: string; seq: number; text: string; epoch: string }[], signal: AbortSignal): Promise<Left> => {
      const left: string[] = []
      for (let i = 0; i < some.length; i += mostReturns) {
        const these = some.slice(i, i + mostReturns)
        const trouble = await events.before({ ...these.toSorted(inOrder).at(-1)!, content: { approvals: [] } })
        if (trouble) return trouble === 'server_error' ? 'busy' : 'later'
        const its = await give(getSendOfflineReturnsUrl(), { answered, body }, these, signal)
        if (typeof its === 'string') return its
        left.push(...its)
      }
      return left
    },
    answered,
    watchEvents: (tell: () => void) => {
      const stop = watch(['shifts', 'bills', 'series', 'sale', 'server'], tell)
      let held = { by: '', times: 0 }
      const looking = setInterval(() => void (async () => {
        const [by = ''] = holds
        // While the server is away nothing gets through, and that says nothing of what is first.
        held = by && (await isServerThere()) ? { by, times: held.by === by ? held.times + 1 : 0 } : { by: '', times: 0 }
        if (held.times < looks) return
        for (const id of holds) passed.add(id)
        tell()
      })(), look)
      return () => { clearInterval(looking); stop() }
    },
  }
}
