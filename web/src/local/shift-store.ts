import { isBill, isLastNumber, inOrder, numberOf, type KeptBill } from './bill'
import { isObject, isWhole } from './cart'
import { isTime } from './clock'
import { isOfOther, isSameHere, originOf, originTables, type Here } from './origin'
import { formKey, type SetInfo, type Till } from './sale-data'
import { isSame, type TillRow } from './sale-store'
import { isAnswered, keepNumber, nextPlace, seriesTables } from './series-store'
import { addRow, floatOf, isApart, isBegin, isUnknown, join, laterIn, netOf, openOf, rowFrom, rowsOf, shiftsOf, unreadOf, type HereNow, type ShiftRow, type What } from './shift'
import { cutFirst, dueOf, isCutBy, type Due } from './shift-cut'
import { cashNow, laterFor, waitsOf } from './shift-later'
import type { Dexie } from 'dexie'
import type { Failed, openStore, Store } from './store'

// The shift of this device: whether one is open, its cash, and what is to be sent of it (test/scenarios/PAY-03.md, from S41 on). A bill opens
// one by itself in bill-store.ts, and people do the rest in shift-dialog.tsx. Nothing here goes into a log: it says how much money there is.

/** floatSatang: what was in the drawer at first. Null: not known, and never 0 for that. cut: this one went on by itself after that one was cut, and staffId is null. due: when it is cut, or people are told to close it (shift-cut.ts). */
export interface Shift { id: string; openedAt: number; staffId: number | null; isByProgram: boolean; floatSatang: number | null; cut?: { shiftId: string; at: number }; due?: { at: number; mode: Due['mode'] } }
/** left_out: no shift is open though something was sold since the last one, as none could be opened then. unread: something of the shifts that is here cannot be read. */
export type ShiftSeen = { is: 'open'; shift: Shift } | { is: 'none' | 'left_out' | 'unread' }
/** reason null: nobody can read it. */
interface Moved { id: string; kind: 'cash_in' | 'cash_out'; amountSatang: number; reason: string | null; staffId: number; at: number }
/** isCounted: the float comes of a count. isShort: some of moved cannot be read. expectedSatang: how much there should be. Null: not known, as the float is not (no_float), or as something of the shift is gone (gap).
 *  netSatang: the same without the float. mark: see netOf. unsent: how much of what happened to the shifts of this device the server does not have.
 *  unknownReturns: how many returns of this device the server did not answer yet, of any shift. Their cash is not in the sums.
 *  returnedSatang: what of netSatang went back to customers in cash. Not there: nothing. Null as netSatang: a return may be gone.
 *  uncounted: the shifts that were cut and nobody closed or counted since. openedAt null: nobody can read it. cutSatang: only while there are any, how much there should have been when the last one was cut. Null: not known.
 *  Whoever may not see that gets none of these sums, nor a float that comes of a count: with what they counted it says the same. */
export interface ShiftView { seen: ShiftSeen; isCounted: boolean; moved: Moved[]; isShort: boolean; mark: string; unsent: number; unknownReturns: number; uncounted: { id: string; openedAt: number | null; cutAt: number }[]; netSatang?: number | null; returnedSatang?: number | null; expectedSatang?: number | null; cutSatang?: number | null; because?: 'no_float' | 'gap' }
/** not_open: also when another tab closed it since, or when nobody can read whether it is. changed: there is more in the shift than whoever closes it saw. waits: another one was cut and waits, so only the whole drawer can be counted, for both. */
type Because = 'is_open' | 'waits' | 'not_open' | 'changed' | 'other_till' | 'number_unknown' | 'wrong'
/** expectedSatang: only of a count during a shift, and for whoever may see it: how much there should have been. Null: not known. */
export type Added = { is: 'added'; shiftId: string; expectedSatang?: number | null } | { is: 'refused'; because: Because } | Failed
/** id: a UUID (newKey), and the same one when somebody presses again, so that it is there once. shiftId: the one that whoever pressed saw. Null: to open one, also anew when it cannot be read whether one is.
 *  mark: only to close it or to count for one that was cut, that of what they saw. */
export interface ToAdd { seesExpected?: boolean; mark?: string; till: Till; id: string; shiftId: string | null; staffId: number; at: number; what: What }

const refused = (because: Because) => ({ is: 'refused' as const, because })
const isRight = ({ staffId, at, what }: ToAdd) => isWhole(staffId, 1) && isTime(at) &&
  (what.kind === 'open' ? what.amountSatang === null || isWhole(what.amountSatang, 0) : isWhole(what.amountSatang, what.kind === 'cash_in' || what.kind === 'cash_out' ? 1 : 0)) &&
  !((what.kind === 'cash_in' || what.kind === 'cash_out') && !what.reason.trim()) &&
  !((what.kind === 'close' || what.kind === 'settle') && !isWhole(what.removedSatang ?? 0, 0, what.amountSatang))

function reasonIn(text: string) {
  try { const its: unknown = JSON.parse(text); return isObject(its) && typeof its.reason === 'string' ? its.reason : null } catch { return null }
}
/** What goes to the server that is there now, also what is damaged here: its text may not be. */
export const goingOf = ({ rows, damaged }: { rows: ShiftRow[]; damaged: ShiftRow[] }, here: HereNow | null) => (here ? [...rows, ...damaged.filter((r) => isSame(r, here) && typeof r.text === 'string')].filter((r) => r.text && r.sentTo !== here.epoch) : [])
/** In a transaction with sale and server. Null: nobody knows whose browser this is now. Not async, as in origin.ts. */
export const hereNow = (db: Dexie) => Promise.all([db.table<TillRow, string>('sale').get('till'), db.table<SetInfo, string>('sale').get(formKey), originOf(originTables(db))]).then(([till, info, from]): HereNow | null =>
  (!till || !info || !from || from.isOut ? null : { shopId: till.shopId, deviceId: till.deviceId, installation: from.installation, deviceAddedAt: from.deviceAddedAt, epoch: info.epoch, setAt: info.serverTime }))
const isMoved = (kind: ShiftRow['kind']) => kind === 'cash_in' || kind === 'cash_out'
const sumOf = (float: number | null, net: number | null) => (float === null || net === null ? null : float + net)

const isThere = (result: unknown) => result === 'ok' || result === 'kept'

export function shiftStore({ db, inOne, watch }: Store) {
  const [origin, numbers, shifts] = [originTables(db), seriesTables(db), shiftsOf(db)]
  const [sale, bills] = [db.table<TillRow, string>('sale'), db.table<KeptBill, string>('bills')]
  const all = [sale, bills, shifts, origin.server, numbers.held, numbers.numbers, db.table('events')]

  const whose = () => hereNow(db)

  async function look(): Promise<{ here: HereNow | null; seen: ShiftSeen; rows: ShiftRow[]; damaged: ShiftRow[]; open: ShiftRow | null } & Pick<ShiftView, 'unsent' | 'unknownReturns' | 'uncounted'>> {
    const here = await whose()
    const { rows, damaged } = here ? await rowsOf(db, here) : { rows: [], damaged: [] }
    const [open, due] = [openOf(rows), await dueOf(db, { rows, damaged })]
    const uncounted = waitsOf(rows).map((cut) => ({ id: cut.shiftId, openedAt: rows.find((r) => isBegin(r) && r.shiftId === cut.shiftId)?.at ?? null, cutAt: cut.at }))
    const as = (seen: ShiftSeen) => ({ here, seen, rows, damaged, open, unsent: goingOf({ rows, damaged }, here).length, unknownReturns: [...rows, ...damaged].filter(isUnknown).length, uncounted })
    if (!here) return as({ is: 'none' })
    if (unreadOf(rows, damaged).length) return as({ is: 'unread' })
    if (open) return as({ is: 'open', shift: { id: open.shiftId, openedAt: open.at, staffId: open.staffId, isByProgram: open.isByProgram === true, floatSatang: floatOf(rows, open), ...(open.cut && { cut: open.cut }), ...(due && { due: { at: due.at, mode: due.mode } }) } })
    const last = (await numbers.numbers.toArray()).filter((n) => isSame(n, here) && isLastNumber(n) && n.n > 0).toSorted(inOrder).at(-1)
    const bill = last && (await bills.where('[shopId+deviceId+no]').equals([here.shopId, here.deviceId, numberOf(last)]).first())
    return as({ is: isBill(bill) && bill.isNoShift && (await isApart(db, bill)) ? 'left_out' : 'none' })
  }

  /** The shift that goes on after it. Null: it was not cut. Not async, as in origin.ts. */
  const cutIfDue = (here: HereNow, kept: Awaited<ReturnType<typeof rowsOf>>, now: number) => dueOf(db, kept)
    .then((due) => (isCutBy(due, now) ? nextPlace(db, numbers, here) : null))
    .then((place) => (place ? cutFirst(db, here, kept, place, now) : null)).then((its) => its && its.open!.shiftId)

  return {
    now: () => inOne('r', all, () => look().then(({ seen }) => seen)),
    /** returns: how many the server that is there now does not have yet. */
    waits: () => inOne('r', all, () => look().then(({ seen, rows, damaged, here }) => ({ seen, returns: goingOf({ rows, damaged }, here).filter((r) => r.kind === 'return').length }))),
    /** For the dialog of the shift. seesExpected: whoever looks may see how much there should be (docs/design/03, section 3). */
    view: (seesExpected: boolean) => inOne('r', all, async (): Promise<ShiftView> => {
      const { here: _, seen, rows, damaged, open, ...waits } = await look()
      if (seen.is !== 'open' || !open) return { seen, isCounted: false, moved: [], isShort: false, mark: '', ...waits }
      const { net, mark, cutSatang } = await cashNow(db, rows, open)
      const [{ floatSatang }, given] = [seen.shift, open.amountSatang]
      const its = {
        mark, ...waits, isCounted: given === null && floatSatang !== null, isShort: damaged.some((r) => isMoved(r.kind) && r.shiftId === open.shiftId),
        moved: rows.flatMap(({ id, shiftId, kind, amountSatang, text, staffId, at, later }): Moved[] => (shiftId !== open.shiftId ? [] : kind === 'cash_in' || kind === 'cash_out' ? [{ id, kind, amountSatang: amountSatang!, reason: reasonIn(text), staffId: staffId!, at }]
          : later?.removedSatang ? [{ id, kind: 'cash_out', amountSatang: later.removedSatang, reason: 'นำออกตอนนับเงินทั้งลิ้นชัก', staffId: staffId!, at }] : [])),
      }
      if (!seesExpected) return { ...its, seen: { is: 'open', shift: { ...seen.shift, floatSatang: given } } }
      const expectedSatang = sumOf(floatSatang, net)
      const returnedSatang = net === null ? null : rows.reduce((sum, r) => sum + (r.kind === 'return' && !isUnknown(r) && r.shiftId === open.shiftId ? r.amountSatang! : 0), 0)
      return { ...its, seen, netSatang: net, ...(returnedSatang !== 0 && { returnedSatang }), expectedSatang, ...(waits.uncounted.length > 0 && { cutSatang }), ...(expectedSatang === null && { because: net === null ? 'gap' : 'no_float' }) }
    }),
    /** What bills and people put into the drawer in this shift and took out, without what was there at first. satang null: something of it is gone or
     *  cannot be read, so say that it is not known. Only for whoever may see how much there should be (docs/design/03, section 3). */
    net: (shiftId: string) => inOne('r', all, async (): Promise<{ satang: number | null } | { is: 'refused'; because: 'not_open' }> => {
      const here = await whose()
      const rows = here ? (await rowsOf(db, here)).rows : []
      const open = openOf(rows)
      return open?.shiftId === shiftId ? { satang: (await netOf(db, rows, open)).satang } : { is: 'refused', because: 'not_open' }
    }),
    /** For a page that is open at a time of the shop. Nothing happens when another tab, or a sale, was first. */
    cut: (now: number) => inOne('rw', all, async () => {
      const here = await whose()
      return { isCut: !!here && (await cutIfDue(here, await rowsOf(db, here), now)) !== null }
    }),
    /** What somebody did at this device, when the shift is still as they saw it, or nothing. One that is to be cut first is, and then it goes into the next one, but for a count: nobody counted for the one that waits then. */
    add: (its: ToAdd) => inOne('rw', all, async (): Promise<Added> => {
      if (!isRight(its)) return refused('wrong')
      const { till, id, what, shiftId: seenId, seesExpected, mark, ...by } = its
      const [here, before] = [await whose(), await shifts.get(id)]
      if (!here || !isSame(here, till)) return refused('other_till')
      if (before) return { is: 'added', shiftId: before.shiftId }
      const kept = await rowsOf(db, here)
      const cut = what.kind !== 'open' && openOf(kept.rows)?.shiftId === seenId ? await cutIfDue(here, kept, by.at) : null
      const isAll = what.kind === 'close' || what.kind === 'settle'
      const isCount = isAll || what.kind === 'count'
      // What was counted, and what the screen showed then, is of the shift before.
      if (cut && isCount) return refused('not_open')
      const [{ rows, damaged }, shiftId] = [cut ? await rowsOf(db, here) : kept, cut ?? seenId]
      const isUnread = unreadOf(rows, damaged).length > 0
      const [open, isAnew] = [isAll && isUnread ? null : openOf(rows), what.kind === 'open' && isUnread]
      if (what.kind === 'open' ? open && !isAnew : !open || open.shiftId !== shiftId) return refused(what.kind === 'open' ? 'is_open' : 'not_open')
      const waits = waitsOf(rows)
      if (what.kind === 'settle' && !waits.length) return refused('not_open')
      if ((what.kind === 'count' || what.kind === 'close') && waits.length) return refused('waits')
      const [float, { net, mark: now, cutSatang }] = open && isCount ? [floatOf(rows, open), await cashNow(db, rows, open)] : [null, { net: null, mark: '', cutSatang: null }]
      const expected = sumOf(what.kind === 'settle' ? cutSatang : float, net)
      if (isAll) {
        if ((mark !== undefined && mark !== now) || (seesExpected && what.kind === 'close' && (what.shownExpectedSatang !== expected || what.shownCashSatang !== net))) return refused('changed')
        if (seesExpected && expected !== null && expected !== what.amountSatang && !what.reason?.trim()) return refused('wrong')
      }
      const place = await nextPlace(db, numbers, here)
      if (!place) return refused('number_unknown')
      const { last, next } = place
      // The float is what was counted without the cash of the shift so far, and the cash of these is still in the drawer. So the server has to know which they are (PAY-03/S150).
      const waiting = what.kind === 'count' && float === null ? rows.filter((r) => isUnknown(r) && r.shiftId === shiftId).map((r) => r.id) : []
      const row = rowFrom(here, next, { ...by, id, ...(open && what.kind !== 'open' && { shiftId: open.shiftId }) }, what.kind === 'count' && waiting.length ? { ...what, unknownReturns: waiting } : what.kind === 'settle' ? { ...what, ...laterFor(rows, open!) } : what)
      if (!row) return refused('wrong')
      if (open && isCount && what.kind !== 'close' && (float === null || laterIn([row], open))) row.floatSatang = net === null ? null : what.amountSatang - net
      await addRow(db, rows, row, ...(isAnew ? [damaged.map((r) => r.id)] : []))
      if (open && what.kind !== 'open') await join(db, open)
      await keepNumber(numbers, here, { ...last, ...next })
      return { is: 'added', shiftId: row.shiftId, ...(seesExpected && what.kind === 'count' && { expectedSatang: expected }) }
    }),
    /** Whenever now may say something else. */
    watch: (tell: () => void) => watch(['shifts', 'numbers', 'sale', 'server', 'bills'], tell),

    /** How many no server is known to have, of any till, also once somebody has to sign in. left: those of another installation, which this one never takes, until somebody was told. Should the other one come back, they count again. returns: how many of all are returns that nobody knows the outcome of. Not there: none. */
    unsent: () => inOne('r', [shifts, origin.server], async () => {
      const from = await originOf(origin)
      const waiting = await shifts.filter((r) => typeof r.sentTo !== 'string' || (!!r.text && !!from?.epoch && isSameHere(r, from as Here) && r.sentTo !== from.epoch)).toArray()
      const left = waiting.filter((r) => isOfOther(r, from))
      const seen = left.filter((r) => r.isLeft).length
      const returns = waiting.filter((r) => isUnknown(r) && !(r.isLeft && left.includes(r))).length
      return { all: waiting.length - seen, left: left.length - seen, ...(returns > 0 && { returns }) }
    }),
    seeLeft: () => inOne('rw', [shifts, origin.server], async () => { const from = await originOf(origin); return shifts.filter((r) => isOfOther(r, from)).modify({ isLeft: true }) }),
    /** What the server that is there now did not get yet of this very device, in the order in which it happened, and then what is damaged here (goingOf). As bills it waits until the server said which series this device uses. */
    toSend: () => inOne('r', all, async () => {
      const here = await whose()
      if (!here || !(await isAnswered(numbers, here, here.epoch))) return []
      return goingOf(await rowsOf(db, here), here).filter((r) => r.kind !== 'return').map(({ id, series, seq, text }) => ({ id, series, seq, text, epoch: here.epoch }))
    }),
    /** results: what the server said of each of sent. Gives those that it does not have. All of them stay here, as the server may be restored. */
    answered: (sent: readonly { id: string; epoch: string }[], results: readonly unknown[]) => inOne('rw', [shifts], async () => {
      for (const [i, { id, epoch }] of sent.entries()) if (isThere(results[i])) await shifts.update(id, { sentTo: epoch, isKept: results[i] === 'kept' || undefined })
      return sent.flatMap(({ id }, i) => (isThere(results[i]) ? [] : [id]))
    }),
    /** Whenever some may go. */
    watchEvents: (tell: () => void) => watch(['shifts', 'series', 'sale', 'server'], tell),
  }
}

/** For a page that shows it, and how many returns wait to be sent, when that can be read: at the beginning, and whenever it may not be the same. Gives what stops it. */
export function watchShift(opened: ReturnType<typeof openStore>, tell: (its: ShiftSeen, returns?: number) => void) {
  const store = shiftStore(opened)
  let last = 0
  const stop = store.watch(() => {
    const its = ++last
    void store.waits().then((now) => {
      if (its !== last) return
      if ('seen' in now) tell(now.seen, now.returns)
      else if (now.because === 'storage') tell({ is: 'unread' })
    })
  })
  // What is still being read when it stops is told to nobody.
  return () => { last++; stop() }
}
