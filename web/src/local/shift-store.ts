import { isBill, isLastNumber, inOrder, numberOf, type KeptBill } from './bill'
import { isWhole } from './cart'
import { isTime } from './clock'
import { originOf, originTables } from './origin'
import { formKey, type SetInfo, type Till } from './sale-data'
import { isSame, type TillRow } from './sale-store'
import { dropSeries, isAnswered, isGiven, keepNumber, lastNumberOf, seriesTables } from './series-store'
import { addRow, floatOf, join, netOf, openOf, rowFrom, rowsOf, shiftsOf, type HereNow, type What } from './shift'
import type { Failed, openStore, Store } from './store'

// The shift of this device: whether one is open, its cash, and what is to be sent of it (test/scenarios/PAY-03.md, from S41 on). A bill opens
// one by itself in bill-store.ts. No page counts or closes one yet (issue 444). Nothing here goes into a log: it says how much money there is.

/** floatSatang: what was in the drawer at first. Null: not known, and never 0 for that. */
export interface Shift { id: string; openedAt: number; staffId: number; isByProgram: boolean; floatSatang: number | null }
/** left_out: no shift is open though something was sold, as none could be opened then. unread: something of the shifts that is here cannot be read. */
export type ShiftSeen = { is: 'open'; shift: Shift } | { is: 'none' | 'left_out' | 'unread' }
/** not_open: also when another tab closed it since. */
type Because = 'is_open' | 'not_open' | 'other_till' | 'number_unknown' | 'wrong'
type Added = { is: 'added'; shiftId: string } | { is: 'refused'; because: Because } | Failed
/** id: a UUID (newKey), and the same one when somebody presses again, so that it is there once. shiftId: the one that whoever pressed saw. Null: to open one. */
export interface ToAdd { till: Till; id: string; shiftId: string | null; staffId: number; at: number; what: What }

const refused = (because: Because) => ({ is: 'refused' as const, because })
const isRight = ({ staffId, at, what }: ToAdd) => isWhole(staffId, 1) && isTime(at) &&
  (what.kind === 'open' ? what.amountSatang === null || isWhole(what.amountSatang, 0) : isWhole(what.amountSatang, what.kind === 'cash_in' || what.kind === 'cash_out' ? 1 : 0)) &&
  !((what.kind === 'cash_in' || what.kind === 'cash_out') && !what.reason.trim())

const isThere = (result: unknown) => result === 'ok' || result === 'kept'

export function shiftStore({ db, inOne, watch }: Store) {
  const [origin, numbers, shifts] = [originTables(db), seriesTables(db), shiftsOf(db)]
  const [sale, bills] = [db.table<TillRow, string>('sale'), db.table<KeptBill, string>('bills')]
  const all = [sale, bills, shifts, origin.server, numbers.held, numbers.numbers, db.table('events')]

  /** Null: nobody knows whose browser this is now. Not async, as in origin.ts. */
  const whose = () => Promise.all([sale.get('till'), db.table<SetInfo, string>('sale').get(formKey), originOf(origin)]).then(([till, info, from]): HereNow | null =>
    (!till || !info || !from || from.isOut ? null : { shopId: till.shopId, deviceId: till.deviceId, installation: from.installation, deviceAddedAt: from.deviceAddedAt, epoch: info.epoch, setAt: info.serverTime }))

  return {
    now: () => inOne('r', all, async (): Promise<ShiftSeen> => {
      const here = await whose()
      if (!here) return { is: 'none' }
      const { rows, damaged } = await rowsOf(db, here)
      // It may be one that opened or closed a shift. Of the others only the cash is not known then.
      if (damaged.some((r) => !['count', 'cash_in', 'cash_out'].includes(r.kind))) return { is: 'unread' }
      const open = openOf(rows)
      if (open) return { is: 'open', shift: { id: open.shiftId, openedAt: open.at, staffId: open.staffId, isByProgram: open.isByProgram === true, floatSatang: floatOf(rows, open) } }
      const last = (await numbers.numbers.toArray()).filter((n) => isSame(n, here) && isLastNumber(n) && n.n > 0).toSorted(inOrder).at(-1)
      const bill = last && (await bills.where('[shopId+deviceId+no]').equals([here.shopId, here.deviceId, numberOf(last)]).first())
      return { is: isBill(bill) && bill.isNoShift ? 'left_out' : 'none' }
    }),
    /** What bills and people put into the drawer in this shift and took out, without what was there at first. satang null: something of it is gone or
     *  cannot be read, so say that it is not known. Only for whoever may see how much there should be (docs/design/03, section 3). */
    net: (shiftId: string) => inOne('r', all, async (): Promise<{ satang: number | null } | { is: 'refused'; because: 'not_open' }> => {
      const here = await whose()
      const rows = here ? (await rowsOf(db, here)).rows : []
      const open = openOf(rows)
      return open?.shiftId === shiftId ? { satang: await netOf(db, rows, open) } : { is: 'refused', because: 'not_open' }
    }),
    /** What somebody did at this device, when the shift is still as they saw it, or nothing. */
    add: (its: ToAdd) => inOne('rw', all, async (): Promise<Added> => {
      if (!isRight(its)) return refused('wrong')
      const { till, id, what, shiftId, ...by } = its
      const [here, before] = [await whose(), await shifts.get(id)]
      if (!here || !isSame(here, till)) return refused('other_till')
      if (before) return { is: 'added', shiftId: before.shiftId }
      const { rows } = await rowsOf(db, here)
      const open = openOf(rows)
      if (what.kind === 'open' ? open : !open || open.shiftId !== shiftId) return refused(what.kind === 'open' ? 'is_open' : 'not_open')
      const last = await lastNumberOf(numbers, here)
      if (!last) return refused('number_unknown')
      const next = { series: last.series, seq: last.seq + 1 }
      if (await isGiven(db, here, next)) { await dropSeries(numbers, here); return refused('number_unknown') }
      const row = rowFrom(here, next, { ...by, id, ...(open && { shiftId: open.shiftId }) }, what)
      if (!row) return refused('wrong')
      if (open && what.kind === 'count' && floatOf(rows, open) === null) {
        const net = await netOf(db, rows, open)
        row.floatSatang = net === null ? null : what.amountSatang - net
      }
      await addRow(db, rows, row)
      if (open) await join(db, open)
      await keepNumber(numbers, here, { ...last, ...next })
      return { is: 'added', shiftId: row.shiftId }
    }),
    /** Whenever now may say something else. */
    watch: (tell: () => void) => watch(['shifts', 'numbers', 'sale', 'server'], tell),

    /** What the server that is there now did not get yet of this very device, in the order in which it happened, and then what is damaged here: its text may not be. As bills it waits until the server said which series this device uses. */
    toSend: () => inOne('r', all, async () => {
      const here = await whose()
      if (!here || !(await isAnswered(numbers, here, here.epoch))) return []
      const { rows, damaged } = await rowsOf(db, here)
      return [...rows, ...damaged.filter((r) => isSame(r, here) && typeof r.text === 'string')].filter((r) => r.sentTo !== here.epoch).map(({ id, text }) => ({ id, text, epoch: here.epoch }))
    }),
    /** results: what the server said of each of sent. Gives those that it does not have. All of them stay here, as the server may be restored. */
    answered: (sent: readonly { id: string; epoch: string }[], results: readonly unknown[]) => inOne('rw', [shifts], async () => {
      for (const [i, { id, epoch }] of sent.entries()) if (isThere(results[i])) await shifts.update(id, { sentTo: epoch })
      return sent.flatMap(({ id }, i) => (isThere(results[i]) ? [] : [id]))
    }),
    /** Whenever some may go. */
    watchEvents: (tell: () => void) => watch(['shifts', 'series', 'sale', 'server'], tell),
  }
}

/** For a page that shows it: at the beginning, and whenever it may not be the same. Gives what stops it. */
export function watchShift(opened: ReturnType<typeof openStore>, tell: (its: ShiftSeen) => void) {
  const store = shiftStore(opened)
  let last = 0
  return store.watch(() => {
    const its = ++last
    void store.now().then((now) => { if (its === last && !(now.is === 'failed' && now.because !== 'storage')) tell(now.is === 'failed' ? { is: 'unread' } : now) })
  })
}
